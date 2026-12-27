//! The event model shared by every part of the crate.

/// What an event is. The numbers are part of the WebAssembly interface.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    NoteOn = 0,
    NoteOff = 1,
    NoteAftertouch = 2,
    ControlChange = 3,
    ProgramChange = 4,
    ChannelAftertouch = 5,
    PitchBend = 6,
    Sysex = 7,
    Meta = 8,
}

impl Kind {
    pub fn from_u8(value: u8) -> Option<Kind> {
        Some(match value {
            0 => Kind::NoteOn,
            1 => Kind::NoteOff,
            2 => Kind::NoteAftertouch,
            3 => Kind::ControlChange,
            4 => Kind::ProgramChange,
            5 => Kind::ChannelAftertouch,
            6 => Kind::PitchBend,
            7 => Kind::Sysex,
            8 => Kind::Meta,
            _ => return None,
        })
    }

    /// True for the kinds whose `a` field is a note number.
    pub fn has_note(self) -> bool {
        matches!(self, Kind::NoteOn | Kind::NoteOff | Kind::NoteAftertouch)
    }
}

pub const NO_TICK: u32 = u32::MAX;
pub const NO_TRACK: u16 = u16::MAX;
pub const NO_CHANNEL: u8 = u8::MAX;

/// One MIDI event with its playback time.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// Milliseconds from the start of the timeline.
    pub time: f64,
    /// Milliseconds until the matching note-off (note-on only); NaN when there is none.
    pub duration: f64,
    /// Absolute position in ticks, or `NO_TICK`.
    pub tick: u32,
    /// Track index, or `NO_TRACK`.
    pub track: u16,
    pub kind: Kind,
    /// Channel 0-15, or `NO_CHANNEL` for meta and sysex events.
    pub channel: u8,
    /// Note number, controller number or meta type, depending on `kind`.
    pub a: u8,
    /// Velocity, controller value, program, pressure, or pitch bend (-8192..=8191).
    pub b: i16,
    /// Payload of meta and sysex events: a range in the timeline's blob.
    pub data_start: u32,
    pub data_len: u32,
}

impl Event {
    pub fn new(kind: Kind, time: f64) -> Event {
        Event {
            time,
            duration: f64::NAN,
            tick: NO_TICK,
            track: NO_TRACK,
            kind,
            channel: NO_CHANNEL,
            a: 0,
            b: 0,
            data_start: 0,
            data_len: 0,
        }
    }

    pub fn note(kind: Kind, time: f64, channel: u8, note: u8, velocity: u8) -> Event {
        Event { channel, a: note, b: velocity as i16, ..Event::new(kind, time) }
    }
}

/// Decodes one raw MIDI message as a keyboard sends it: (kind, channel, a, b).
/// Returns None for messages with nothing to act on (clock, active sensing, sysex).
pub fn decode_message(data: &[u8]) -> Option<(Kind, u8, u8, i16)> {
    let status = *data.first()?;
    if !(0x80..0xf0).contains(&status) {
        return None;
    }
    let channel = status & 0x0f;
    let a = data.get(1).copied().unwrap_or(0) & 0x7f;
    let b = (data.get(2).copied().unwrap_or(0) & 0x7f) as i16;
    Some(match status >> 4 {
        0x8 => (Kind::NoteOff, channel, a, b),
        // A note-on with velocity 0 is how many keyboards say "note off".
        0x9 => (if b == 0 { Kind::NoteOff } else { Kind::NoteOn }, channel, a, b),
        0xa => (Kind::NoteAftertouch, channel, a, b),
        0xb => (Kind::ControlChange, channel, a, b),
        0xc => (Kind::ProgramChange, channel, 0, a as i16),
        0xd => (Kind::ChannelAftertouch, channel, 0, a as i16),
        _ => (Kind::PitchBend, channel, 0, ((b << 7) | a as i16) - 8192),
    })
}
