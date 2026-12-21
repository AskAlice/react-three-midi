//! A sorted list of events with their playback times, however it was produced.

use crate::event::{Event, Kind, NO_TRACK};
use std::collections::{HashMap, VecDeque};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Track {
    pub name: String,
    pub note_count: u32,
}

#[derive(Clone, Debug)]
pub struct Timeline {
    /// All events, sorted by time.
    pub events: Vec<Event>,
    /// Payload bytes of meta and sysex events.
    pub blob: Vec<u8>,
    /// Milliseconds from the start to the last event.
    pub duration: f64,
    /// SMF format (0, 1 or 2), or -1 when the timeline did not come from a file.
    pub format: i32,
    /// Ticks per quarter note, or -1 when unknown (SMPTE timing, hand-written events).
    pub ticks_per_beat: i32,
    /// Tempo at the start, or NaN when unknown.
    pub bpm: f64,
    pub tracks: Vec<Track>,
}

impl Default for Timeline {
    fn default() -> Timeline {
        Timeline { events: Vec::new(), blob: Vec::new(), duration: 0.0, format: -1, ticks_per_beat: -1, bpm: f64::NAN, tracks: Vec::new() }
    }
}

impl Timeline {
    /// Builds a timeline from events in any order. A note-on with a duration gets its
    /// note-off generated, so give either durations or explicit note-offs, not both.
    pub fn from_events(mut events: Vec<Event>) -> Timeline {
        let mut offs = Vec::new();
        for event in &events {
            if event.kind == Kind::NoteOn && event.duration.is_finite() {
                offs.push(Event {
                    time: event.time + event.duration,
                    duration: f64::NAN,
                    kind: Kind::NoteOff,
                    b: 0,
                    ..event.clone()
                });
            }
        }
        events.extend(offs);
        events.sort_by(|a, b| a.time.total_cmp(&b.time));
        pair_notes(&mut events);
        let duration = events.last().map_or(0.0, |event| event.time);
        Timeline { events, duration, ..Timeline::default() }
    }

    /// Index of the first event whose time is >= `time`.
    pub fn lower_bound(&self, time: f64) -> usize {
        self.events.partition_point(|event| event.time < time)
    }

    pub fn data(&self, event: &Event) -> &[u8] {
        let start = event.data_start as usize;
        self.blob.get(start..start + event.data_len as usize).unwrap_or(&[])
    }
}

/// Sets `duration` on each note-on that has a matching note-off. Expects events sorted by time.
pub fn pair_notes(events: &mut [Event]) {
    let mut open: HashMap<u32, VecDeque<usize>> = HashMap::new();
    for index in 0..events.len() {
        let event = &events[index];
        let track = if event.track == NO_TRACK { 0 } else { event.track as u32 };
        let key = (track << 11) | ((event.channel as u32 & 0x0f) << 7) | event.a as u32;
        match event.kind {
            Kind::NoteOn => open.entry(key).or_default().push_back(index),
            Kind::NoteOff => {
                if let Some(start) = open.get_mut(&key).and_then(|queue| queue.pop_front()) {
                    events[start].duration = events[index].time - events[start].time;
                }
            }
            _ => {}
        }
    }
}
