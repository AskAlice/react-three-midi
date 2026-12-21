//! Compiled event filters. A filter is a handful of bit sets, so matching is a few ANDs.

use crate::event::{Event, Kind, NO_CHANNEL, NO_TRACK};

/// A set of numbers 0-127.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Set128([u64; 2]);

impl Set128 {
    pub fn insert(&mut self, value: u8) {
        if value < 128 {
            self.0[(value >> 6) as usize] |= 1 << (value & 63);
        }
    }

    pub fn remove(&mut self, value: u8) -> bool {
        let had = self.contains(value);
        if had {
            self.0[(value >> 6) as usize] &= !(1 << (value & 63));
        }
        had
    }

    pub fn contains(&self, value: u8) -> bool {
        value < 128 && self.0[(value >> 6) as usize] & (1 << (value & 63)) != 0
    }

    pub fn is_empty(&self) -> bool {
        self.0 == [0, 0]
    }

    pub fn clear(&mut self) {
        self.0 = [0, 0];
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Filter {
    /// Bit per `Kind`; 0 matches every kind.
    pub kinds: u16,
    /// Only channel messages (no meta, no sysex).
    pub channel_only: bool,
    pub notes: Option<Set128>,
    /// Inclusive note range; (0, 127) is no restriction.
    pub note_range: (u8, u8),
    /// Bit per channel; 0 matches every channel.
    pub channels: u16,
    /// Empty matches every track.
    pub tracks: Vec<u16>,
    pub controllers: Option<Set128>,
    pub metas: Option<Set128>,
    /// Inclusive velocity range; (0, 127) is no restriction.
    pub velocity: (u8, u8),
}

impl Default for Filter {
    fn default() -> Filter {
        Filter {
            kinds: 0,
            channel_only: false,
            notes: None,
            note_range: (0, 127),
            channels: 0,
            tracks: Vec::new(),
            controllers: None,
            metas: None,
            velocity: (0, 127),
        }
    }
}

impl Filter {
    pub fn kind(mut self, kind: Kind) -> Filter {
        self.kinds |= 1 << kind as u16;
        self
    }

    pub fn note(mut self, note: u8) -> Filter {
        self.notes.get_or_insert_with(Set128::default).insert(note);
        self
    }

    pub fn matches(&self, event: &Event) -> bool {
        if self.kinds != 0 && self.kinds & (1 << event.kind as u16) == 0 {
            return false;
        }
        if self.channel_only && matches!(event.kind, Kind::Meta | Kind::Sysex) {
            return false;
        }
        if let Some(metas) = &self.metas {
            if event.kind != Kind::Meta || !metas.contains(event.a) {
                return false;
            }
        }
        if let Some(notes) = &self.notes {
            if !event.kind.has_note() || !notes.contains(event.a) {
                return false;
            }
        }
        if self.note_range != (0, 127)
            && !(event.kind.has_note() && event.a >= self.note_range.0 && event.a <= self.note_range.1)
        {
            return false;
        }
        if self.channels != 0 && (event.channel == NO_CHANNEL || self.channels & (1 << (event.channel & 15)) == 0) {
            return false;
        }
        if !self.tracks.is_empty() && (event.track == NO_TRACK || !self.tracks.contains(&event.track)) {
            return false;
        }
        if let Some(controllers) = &self.controllers {
            if event.kind != Kind::ControlChange || !controllers.contains(event.a) {
                return false;
            }
        }
        if self.velocity != (0, 127) {
            let is_note = matches!(event.kind, Kind::NoteOn | Kind::NoteOff);
            if !is_note || event.b < self.velocity.0 as i16 || event.b > self.velocity.1 as i16 {
                return false;
            }
        }
        true
    }
}
