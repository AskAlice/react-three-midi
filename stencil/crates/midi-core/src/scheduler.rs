//! Decides, once per frame, which events have been reached, and keeps track of held notes.

use crate::event::{Event, Kind};
use crate::filter::{Filter, Set128};
use crate::timeline::Timeline;
use std::ops::Range;

/// A clock that counts in seconds lands a hair off when it is sent to a time in milliseconds,
/// so a position this many milliseconds before the start of a loop region still counts as
/// being on it.
const SLACK: f64 = 1.0;

pub struct Scheduler {
    /// Clock jumps larger than this many milliseconds skip the events in between.
    pub max_catch_up: f64,
    cursor: usize,
    last_time: f64,
    /// Where the clock itself stood in the previous frame, without the offset. A lap is told by
    /// the clock going back; `last_time` goes back as well when the offset is made smaller.
    last_position: f64,
    /// Set by `turn`, for the `advance` that follows it.
    turned: bool,
    held: [Set128; 16],
    /// Increases whenever the set of held notes changes.
    pub held_version: u32,
    /// Indices of the events of the current frame. Indices at or beyond the timeline's length
    /// refer to `live`, the events injected by hand or from a keyboard.
    pub fired: Vec<u32>,
    pub live: Vec<Event>,
    queued: Vec<Event>,
    /// What `play_out` reached, waiting to be delivered by the next `advance`.
    played_out: Vec<u32>,
    played_out_delta: f64,
    /// The loop region `[start, end)` in milliseconds, for playback that goes round between
    /// two times instead of over the whole piece. It belongs to the player and not to the
    /// timeline, so `reset` keeps it.
    region: Option<(f64, f64)>,
    /// The events at exactly the end of the region that a `play_out` towards it found there.
    /// The next `advance` knows whether the clock went round, and with that which of them are due.
    line: Range<usize>,
    filters: Vec<Option<Filter>>,
    matches: Vec<Vec<u32>>,
}

impl Default for Scheduler {
    fn default() -> Scheduler {
        Scheduler {
            max_catch_up: 500.0,
            cursor: 0,
            last_time: f64::NAN,
            last_position: f64::NAN,
            turned: false,
            held: [Set128::default(); 16],
            held_version: 0,
            fired: Vec::new(),
            live: Vec::new(),
            queued: Vec::new(),
            played_out: Vec::new(),
            played_out_delta: 0.0,
            region: None,
            line: 0..0,
            filters: Vec::new(),
            matches: Vec::new(),
        }
    }
}

impl Scheduler {
    /// Sets the loop region `[start, end)`, in milliseconds of timeline. Anything other than
    /// two finite numbers with `start < end` removes it; NaN is the usual way to say "none".
    /// The region is only used by frames that are advanced with `looping`, and by a `play_out`
    /// towards exactly its end.
    pub fn set_loop(&mut self, start: f64, end: f64) {
        self.region = (start.is_finite() && end.is_finite() && start < end).then_some((start, end));
    }

    /// The loop region `(start, end)`, if one is set.
    pub fn loop_region(&self) -> Option<(f64, f64)> {
        self.region
    }

    /// Index of the next event of the timeline that has not been delivered: everything before
    /// it has played or was skipped by a jump. Looking ahead starts here, so that an event is
    /// never both announced and already delivered.
    pub fn cursor(&self) -> usize {
        self.cursor
    }

    /// Points the scheduler at a position without firing anything, so the next frame continues
    /// from exactly there. With a look-ahead offset, events in the first `offset` milliseconds
    /// of the piece have no earlier moment to fire in, so at the very start they are kept. The
    /// start of a loop region is such a start as well.
    pub fn resync(&mut self, timeline: &Timeline, position: f64, offset: f64) {
        let time = position + offset;
        self.cursor = if position > 0.0 {
            match self.region {
                Some((start, _)) if (position - start).abs() < SLACK => timeline.lower_bound(time.min(start)),
                _ => timeline.lower_bound(time),
            }
        } else {
            0
        };
        self.last_time = time;
        self.last_position = position;
        self.turned = false;
        self.clear_held();
    }

    /// Forgets the position, for when the timeline is replaced or removed.
    ///
    /// Live events that wait for the next frame are kept: they do not belong to the timeline,
    /// and a key pressed while a file was loading is still a key pressed. So are `fired` and
    /// what the filters matched: the timeline may be replaced from inside a callback of the
    /// frame they describe, while the rest of that frame is still being handed out.
    pub fn reset(&mut self) {
        self.cursor = 0;
        self.last_time = f64::NAN;
        self.last_position = f64::NAN;
        self.turned = false;
        self.played_out.clear();
        self.played_out_delta = 0.0;
        self.line = 0..0;
        self.clear_held();
    }

    /// Forgets the live events that wait for the next frame, for when the player is let go of.
    pub fn drop_live(&mut self) {
        self.queued.clear();
    }

    /// The offset is about to change by `change` milliseconds. Looking less far ahead is not
    /// the clock going back: what has been played stays played, the notes that are down stay
    /// down, and the next frames wait for the music to get back to where it was. Looking
    /// further ahead needs nothing: the next frame plays what that passes over. A change larger
    /// than `max_catch_up` is left to be a jump, as it is for the clock.
    pub fn shift_offset(&mut self, change: f64) {
        if change < 0.0 && -change <= self.max_catch_up {
            self.last_time += change;
        }
    }

    /// Says that the caller has just turned the clock round, at the end of the piece or of the
    /// loop region, and that the `advance` that follows starts a lap. Only the caller knows:
    /// a clock that was stopped just past the end is turned round without running, and where it
    /// lands may lie ahead of where a stall began, which looks like playback carrying on.
    pub fn turn(&mut self) {
        self.turned = true;
    }

    /// Reaches for what is left of the timeline, in the frame in which a clock that ends at
    /// `end` gets there. Without this the last notes of a pattern, and the note-off that ends
    /// it, would never play: the clock stops or starts over before a frame gets to them. That
    /// includes events an offset delays past the end. The events are delivered by the `advance`
    /// that follows, ahead of its own.
    ///
    /// When `end` is the end of the loop region, only what belongs to this lap is reached: the
    /// events before `end`, and the note-offs at exactly `end`. A note that ends on the line
    /// ends; a note that starts on it belongs to the next lap. Should the `advance` that follows
    /// show that the clock did not go round after all, it delivers everything on the line.
    pub fn play_out(&mut self, timeline: &Timeline, end: f64, offset: f64) {
        let events = &timeline.events;
        if events.is_empty() {
            return;
        }
        let bounded = self.region.is_some_and(|(_, region_end)| region_end == end);
        // Measured where the events are looked up, like every other frame. An offset that delays
        // events leaves more of them for this frame, but it does not make the frame a jump.
        let time = end + offset;
        let previous = self.last_time;
        // Only when playback got here by itself. After a seek or a stall the events in between
        // are skipped, as everywhere else. (False for NaN as well.)
        if !(time >= previous && time - previous <= self.max_catch_up) {
            return;
        }
        while self.cursor < events.len() && !(bounded && events[self.cursor].time >= end) {
            track_held(&mut self.held, &mut self.held_version, &events[self.cursor]);
            self.played_out.push(self.cursor as u32);
            self.cursor += 1;
        }
        if bounded {
            let on_the_line = events[self.cursor..].iter().take_while(|event| event.time == end).count();
            self.line = self.cursor..self.cursor + on_the_line;
        }
        self.played_out_delta += time - previous;
        self.last_time = time;
        // The clock got to the end: from here, a position before it is the clock gone back.
        self.last_position = end;
    }

    /// Advances to `position` and fills `fired`. Returns the milliseconds of timeline covered
    /// since the previous frame (0 across pauses and jumps).
    ///
    /// A lap starts when the clock goes back to the start of the loop while `running` and
    /// `looping`, or when `turn` said so. It is the position that is looked at, not the time
    /// with the offset: a smaller offset moves that back too, and is no lap.
    ///
    /// With `looping` and a loop region `[start, end)`: a jump back to `start` is the start of
    /// another lap, and while `position` is before `end` nothing at or beyond `end` is fired,
    /// however far a look-ahead offset reaches.
    pub fn advance(&mut self, timeline: &Timeline, position: f64, offset: f64, running: bool, looping: bool) -> f64 {
        let time = position + offset;
        let previous = self.last_time;
        let events = &timeline.events;
        let region = if looping { self.region } else { None };
        let turned = std::mem::take(&mut self.turned);
        let went_back = position < self.last_position;
        // What `play_out` reached comes first; its notes are already accounted for.
        let mut delta = std::mem::take(&mut self.played_out_delta);
        self.fired.clear();
        self.fired.append(&mut self.played_out);
        // Then what it found on the line at the end of the loop region. When the clock went
        // back for another lap, the notes that end there end, and the rest belongs to a lap
        // that starts elsewhere. When it did not (the loop was switched off, or nobody moved
        // the clock), playback carries on across the line and everything on it is due.
        let line = std::mem::take(&mut self.line);
        let next_lap = turned || (looping && went_back);
        for index in line.clone() {
            let Some(event) = events.get(index) else { break };
            if !next_lap || event.kind == Kind::NoteOff {
                track_held(&mut self.held, &mut self.held_version, event);
                self.fired.push(index as u32);
            }
        }
        if !next_lap {
            self.cursor = self.cursor.max(line.end);
        }
        let played_out = self.fired.len();
        self.live.clear();

        // Comparisons with NaN are false, which makes the first frame a jump.
        let continuous = !turned && running && time >= previous && time - previous <= self.max_catch_up;
        if continuous {
            delta += time - previous;
        } else if turned || time != previous {
            // The clock jumped (external seek, loop restart, long stall): pick up from here
            // without replaying. A loop restart is picked up from the very start of the loop,
            // so a downbeat there survives: the start of the piece, or of the loop region.
            let near_start = match region {
                Some((start, _)) => position > start - SLACK && position - start < self.max_catch_up,
                None => position < self.max_catch_up,
            };
            let wrapped = (turned || (running && looping && went_back)) && near_start;
            self.cursor = match region {
                _ if !wrapped => timeline.lower_bound(time),
                Some((start, _)) if start > 0.0 => timeline.lower_bound(start),
                _ => 0,
            };
            self.clear_held();
        }
        if running {
            // Inside a loop region, what lies at or beyond its end is not part of this lap. A
            // look-ahead offset would otherwise reach across the line before the clock does.
            let limit = match region {
                Some((_, end)) if position < end => end,
                _ => f64::INFINITY,
            };
            while self.cursor < events.len() && events[self.cursor].time <= time && events[self.cursor].time < limit {
                self.fired.push(self.cursor as u32);
                self.cursor += 1;
            }
        }
        self.last_time = time;
        self.last_position = position;

        for mut event in self.queued.drain(..) {
            event.time = position;
            self.fired.push((events.len() + self.live.len()) as u32);
            self.live.push(event);
        }

        for matches in self.matches.iter_mut() {
            matches.clear();
        }
        for (nth, &index) in self.fired.iter().enumerate() {
            let event = match events.get(index as usize) {
                Some(event) => event,
                None => &self.live[index as usize - events.len()],
            };
            if nth >= played_out {
                track_held(&mut self.held, &mut self.held_version, event);
            }
            for (id, filter) in self.filters.iter().enumerate() {
                if filter.as_ref().is_some_and(|filter| filter.matches(event)) {
                    self.matches[id].push(index);
                }
            }
        }
        delta
    }

    /// Injects an event as if it had just been played. It is delivered with the next frame.
    pub fn push_live(&mut self, event: Event) {
        self.queued.push(event);
    }

    pub fn add_filter(&mut self, filter: Filter) -> usize {
        let id = match self.filters.iter().position(Option::is_none) {
            Some(free) => free,
            None => {
                self.filters.push(None);
                self.matches.push(Vec::new());
                self.filters.len() - 1
            }
        };
        self.filters[id] = Some(filter);
        self.matches[id].clear();
        id
    }

    pub fn filter_mut(&mut self, id: usize) -> Option<&mut Filter> {
        self.filters.get_mut(id).and_then(Option::as_mut)
    }

    pub fn remove_filter(&mut self, id: usize) {
        if let Some(slot) = self.filters.get_mut(id) {
            *slot = None;
            self.matches[id].clear();
        }
    }

    /// Indices of this frame's events that matched the filter.
    pub fn matches(&self, id: usize) -> &[u32] {
        self.matches.get(id).map_or(&[], Vec::as_slice)
    }

    pub fn is_note_on(&self, note: u8, channel: Option<u8>) -> bool {
        match channel {
            Some(channel) => self.held[(channel & 15) as usize].contains(note),
            None => self.held.iter().any(|set| set.contains(note)),
        }
    }

    /// Note numbers held on any channel, ascending.
    pub fn active_notes(&self) -> Vec<u8> {
        (0..128u8).filter(|&note| self.is_note_on(note, None)).collect()
    }

    fn clear_held(&mut self) {
        if self.held.iter().any(|set| !set.is_empty()) {
            for set in self.held.iter_mut() {
                set.clear();
            }
            self.held_version = self.held_version.wrapping_add(1);
        }
    }
}

/// Keeps the set of held notes in step with an event that is being delivered.
fn track_held(held: &mut [Set128; 16], version: &mut u32, event: &Event) {
    let channel = (event.channel & 15) as usize;
    match event.kind {
        Kind::NoteOn => {
            held[channel].insert(event.a);
            *version = version.wrapping_add(1);
        }
        Kind::NoteOff => {
            if held[channel].remove(event.a) {
                *version = version.wrapping_add(1);
            }
        }
        _ => {}
    }
}
