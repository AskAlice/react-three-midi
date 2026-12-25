//! Decides, once per frame, which events have been reached, and keeps track of held notes.

use crate::event::{Event, Kind};
use crate::filter::{Filter, Set128};
use crate::timeline::Timeline;

pub struct Scheduler {
    /// Clock jumps larger than this many milliseconds skip the events in between.
    pub max_catch_up: f64,
    cursor: usize,
    last_time: f64,
    held: [Set128; 16],
    /// Increases whenever the set of held notes changes.
    pub held_version: u32,
    /// Indices of the events of the current frame. Indices at or beyond the timeline's length
    /// refer to `live`, the events injected by hand or from a keyboard.
    pub fired: Vec<u32>,
    pub live: Vec<Event>,
    queued: Vec<Event>,
    filters: Vec<Option<Filter>>,
    matches: Vec<Vec<u32>>,
}

impl Default for Scheduler {
    fn default() -> Scheduler {
        Scheduler {
            max_catch_up: 500.0,
            cursor: 0,
            last_time: f64::NAN,
            held: [Set128::default(); 16],
            held_version: 0,
            fired: Vec::new(),
            live: Vec::new(),
            queued: Vec::new(),
            filters: Vec::new(),
            matches: Vec::new(),
        }
    }
}

impl Scheduler {
    /// Points the scheduler at a position without firing anything, so the next frame continues
    /// from exactly there. With a look-ahead offset, events in the first `offset` milliseconds
    /// of the piece have no earlier moment to fire in, so at the very start they are kept.
    pub fn resync(&mut self, timeline: &Timeline, position: f64, offset: f64) {
        let time = position + offset;
        self.cursor = if position > 0.0 { timeline.lower_bound(time) } else { 0 };
        self.last_time = time;
        self.clear_held();
    }

    /// Forgets the position, for when the timeline is replaced or removed.
    pub fn reset(&mut self) {
        self.cursor = 0;
        self.last_time = f64::NAN;
        self.queued.clear();
        self.clear_held();
    }

    /// Advances to `position` and fills `fired`. Returns the milliseconds of timeline covered
    /// since the previous frame (0 across pauses and jumps).
    pub fn advance(&mut self, timeline: &Timeline, position: f64, offset: f64, running: bool, looping: bool) -> f64 {
        let time = position + offset;
        let previous = self.last_time;
        let events = &timeline.events;
        let mut delta = 0.0;
        self.fired.clear();
        self.live.clear();

        // Comparisons with NaN are false, which makes the first frame a jump.
        let continuous = running && time >= previous && time - previous <= self.max_catch_up;
        if continuous {
            delta = time - previous;
        } else if time != previous {
            // The clock jumped (external seek, loop restart, long stall): pick up from here
            // without replaying. A loop restart is picked up from the very start, so a
            // downbeat at 0 survives.
            let wrapped = running && looping && time < previous && position < self.max_catch_up;
            self.cursor = if wrapped { 0 } else { timeline.lower_bound(time) };
            self.clear_held();
        }
        if running {
            while self.cursor < events.len() && events[self.cursor].time <= time {
                self.fired.push(self.cursor as u32);
                self.cursor += 1;
            }
        }
        self.last_time = time;

        for mut event in self.queued.drain(..) {
            event.time = position;
            self.fired.push((events.len() + self.live.len()) as u32);
            self.live.push(event);
        }

        for matches in self.matches.iter_mut() {
            matches.clear();
        }
        for &index in &self.fired {
            let event = match events.get(index as usize) {
                Some(event) => event,
                None => &self.live[index as usize - events.len()],
            };
            let channel = (event.channel & 15) as usize;
            match event.kind {
                Kind::NoteOn => {
                    self.held[channel].insert(event.a);
                    self.held_version = self.held_version.wrapping_add(1);
                }
                Kind::NoteOff => {
                    if self.held[channel].remove(event.a) {
                        self.held_version = self.held_version.wrapping_add(1);
                    }
                }
                _ => {}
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
