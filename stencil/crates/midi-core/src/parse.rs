//! Standard MIDI File parser: formats 0, 1 and 2, tempo maps, SMPTE timing, running status,
//! RIFF-wrapped files. Tolerates truncated tracks.

use crate::event::{Event, Kind, NO_CHANNEL};
use crate::timeline::{pair_notes, Timeline, Track};
use std::fmt;

#[derive(Debug, PartialEq)]
pub enum ParseError {
    NotMidi,
    NoTracks,
    BadTempo(f64),
}

impl ParseError {
    /// A fixed message per variant: formatting numbers would pull the float printer into
    /// the WebAssembly module for the sake of one error.
    pub fn message(&self) -> &'static str {
        match self {
            ParseError::NotMidi => "Not a MIDI file: no \"MThd\" header found.",
            ParseError::NoTracks => "MIDI file contains no tracks.",
            ParseError::BadTempo(_) => "bpm must be a positive number.",
        }
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}

const DEFAULT_US_PER_BEAT: f64 = 500_000.0; // 120 bpm, the SMF default
const META_TEMPO: u8 = 0x51;
const META_TRACK_NAME: u8 = 0x03;
const META_END_OF_TRACK: u8 = 0x2f;

fn u16_at(bytes: &[u8], at: usize) -> u32 {
    ((bytes[at] as u32) << 8) | bytes[at + 1] as u32
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    (u16_at(bytes, at) << 16) | u16_at(bytes, at + 2)
}

/// Text of a meta event: UTF-8 when valid, Latin-1 otherwise, without NUL padding.
pub fn decode_text(data: &[u8]) -> String {
    let text = match std::str::from_utf8(data) {
        Ok(text) => text.to_owned(),
        Err(_) => data.iter().map(|&byte| byte as char).collect(),
    };
    text.replace('\0', "").trim().to_owned()
}

/// Unwraps RIFF-MIDI (.rmi) and skips any junk in front of the header chunk.
fn find_header(mut bytes: &[u8]) -> Result<(&[u8], usize), ParseError> {
    if bytes.len() >= 20 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"RMID" {
        // Sizes come from the file and `usize` is 32 bits in WebAssembly, so every offset
        // built from one is checked: a wrapped offset would loop forever or index out of range.
        let mut at: usize = 12;
        while let Some(body) = at.checked_add(8).filter(|&body| body <= bytes.len()) {
            let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
            if &bytes[at..at + 4] == b"data" {
                let end = body.saturating_add(size).min(bytes.len());
                bytes = &bytes[body..end];
                break;
            }
            match body.checked_add(size).and_then(|next| next.checked_add(size & 1)) {
                Some(next) => at = next,
                None => break,
            }
        }
    }
    if bytes.len() < 14 {
        return Err(ParseError::NotMidi);
    }
    let limit = (bytes.len() - 14).min(1024);
    (0..=limit).find(|&at| &bytes[at..at + 4] == b"MThd").map(|at| (bytes, at)).ok_or(ParseError::NotMidi)
}

struct Raw {
    event: Event,
    us_per_beat: f64, // > 0 only on tempo events
}

fn parse_track(bytes: &[u8], start: usize, end: usize, track: u16, blob: &mut Vec<u8>) -> Vec<Raw> {
    let mut events = Vec::new();
    let mut at = start;
    let mut tick: u32 = 0;
    let mut running: u8 = 0;

    fn vlq(bytes: &[u8], at: &mut usize, end: usize) -> u32 {
        let mut value: u32 = 0;
        for _ in 0..4 {
            if *at >= end {
                break;
            }
            let byte = bytes[*at];
            *at += 1;
            value = (value << 7) | (byte & 0x7f) as u32;
            if byte & 0x80 == 0 {
                break;
            }
        }
        value
    }

    while at < end {
        tick = tick.wrapping_add(vlq(bytes, &mut at, end));
        if at >= end {
            break;
        }
        let mut status = bytes[at];
        if status & 0x80 != 0 {
            at += 1;
        } else if running != 0 {
            status = running;
        } else {
            break; // data byte with no status to apply it to: the track is corrupt from here on
        }

        if status == 0xff {
            if at >= end {
                break;
            }
            let meta_type = bytes[at];
            at += 1;
            let length = vlq(bytes, &mut at, end) as usize;
            let data = &bytes[at.min(end)..at.saturating_add(length).min(end)];
            at = at.saturating_add(length);
            let mut event = Event { tick, track, a: meta_type, channel: NO_CHANNEL, ..Event::new(Kind::Meta, 0.0) };
            event.data_start = blob.len() as u32;
            event.data_len = data.len() as u32;
            blob.extend_from_slice(data);
            let mut us_per_beat = 0.0;
            if meta_type == META_TEMPO && data.len() >= 3 {
                let us = ((data[0] as u32) << 16) | ((data[1] as u32) << 8) | data[2] as u32;
                us_per_beat = if us == 0 { DEFAULT_US_PER_BEAT } else { us as f64 };
            }
            events.push(Raw { event, us_per_beat });
            if meta_type == META_END_OF_TRACK {
                break;
            }
        } else if status == 0xf0 || status == 0xf7 {
            let length = vlq(bytes, &mut at, end) as usize;
            let data = &bytes[at.min(end)..at.saturating_add(length).min(end)];
            let mut event = Event { tick, track, ..Event::new(Kind::Sysex, 0.0) };
            event.data_start = blob.len() as u32;
            event.data_len = data.len() as u32;
            blob.extend_from_slice(data);
            events.push(Raw { event, us_per_beat: 0.0 });
            at = at.saturating_add(length);
        } else if status >= 0xf0 {
            break; // system common / realtime bytes do not belong in a file
        } else {
            running = status;
            let kind = status >> 4;
            let one_byte = kind == 0xc || kind == 0xd;
            if at + if one_byte { 1 } else { 2 } > end {
                break;
            }
            let a = bytes[at] & 0x7f;
            let b = if one_byte { 0 } else { (bytes[at + 1] & 0x7f) as i16 };
            at += if one_byte { 1 } else { 2 };
            let mut event = Event { tick, track, channel: status & 0x0f, ..Event::new(Kind::NoteOn, 0.0) };
            match kind {
                0x8 => (event.kind, event.a, event.b) = (Kind::NoteOff, a, b),
                // A note-on with velocity 0 is how many files and keyboards say "note off".
                0x9 => (event.kind, event.a, event.b) = (if b == 0 { Kind::NoteOff } else { Kind::NoteOn }, a, b),
                0xa => (event.kind, event.a, event.b) = (Kind::NoteAftertouch, a, b),
                0xb => (event.kind, event.a, event.b) = (Kind::ControlChange, a, b),
                0xc => (event.kind, event.b) = (Kind::ProgramChange, a as i16),
                0xd => (event.kind, event.b) = (Kind::ChannelAftertouch, a as i16),
                _ => (event.kind, event.b) = (Kind::PitchBend, ((b << 7) | a as i16) - 8192),
            }
            events.push(Raw { event, us_per_beat: 0.0 });
        }
    }
    events
}

/// How ticks become milliseconds.
#[derive(Clone, Copy)]
enum Timing {
    /// Ticks per quarter note; the tempo decides the rest.
    Beats { resolution: f64, fixed_us_per_beat: Option<f64> },
    /// SMPTE: a fixed number of ticks per second, tempo plays no part.
    Smpte { ticks_per_second: f64 },
}

/// Fills in `time` for events sorted by tick. Each time is computed from the start of its
/// tempo segment rather than accumulated event by event, so rounding never adds up.
fn assign_times(events: &mut [Raw], timing: Timing) {
    let mut us_per_beat = DEFAULT_US_PER_BEAT;
    let mut segment_tick: u32 = 0;
    let mut segment_time = 0.0;
    for raw in events.iter_mut() {
        let ticks = raw.event.tick.wrapping_sub(segment_tick) as f64;
        raw.event.time = segment_time
            + match timing {
                Timing::Smpte { ticks_per_second } => ticks * 1000.0 / ticks_per_second,
                Timing::Beats { resolution, fixed_us_per_beat } => {
                    ticks * fixed_us_per_beat.unwrap_or(us_per_beat) / (resolution * 1000.0)
                }
            };
        if let Timing::Beats { fixed_us_per_beat: None, .. } = timing {
            if raw.us_per_beat > 0.0 {
                us_per_beat = raw.us_per_beat;
                segment_tick = raw.event.tick;
                segment_time = raw.event.time;
            }
        }
    }
}

/// Parses a Standard MIDI File. `bpm` plays the file at a constant tempo and ignores the
/// tempo events inside it, which loops exported without tempo information need.
pub fn parse(input: &[u8], bpm: Option<f64>) -> Result<Timeline, ParseError> {
    let (bytes, header) = find_header(input)?;
    if let Some(bpm) = bpm {
        if !(bpm > 0.0) {
            return Err(ParseError::BadTempo(bpm));
        }
    }
    let header_length = u32_at(bytes, header + 4) as usize;
    let format = u16_at(bytes, header + 8) as i32;
    let division = u16_at(bytes, header + 12);
    let mut at = (header + 8).saturating_add(header_length);

    // Division is ticks per quarter note, or (high bit set) SMPTE frames and ticks per frame.
    let smpte = division & 0x8000 != 0;
    let mut ticks_per_beat = -1;
    let timing = if smpte {
        let fps = 256 - (division >> 8);
        let frames = if fps == 29 { 29.97 } else { fps as f64 };
        Timing::Smpte { ticks_per_second: frames * ((division & 0xff).max(1)) as f64 }
    } else {
        let resolution = if division == 0 { 96 } else { division };
        ticks_per_beat = resolution as i32;
        Timing::Beats { resolution: resolution as f64, fixed_us_per_beat: bpm.map(|bpm| 60_000_000.0 / bpm) }
    };

    let mut blob = Vec::new();
    let mut per_track: Vec<Vec<Raw>> = Vec::new();
    while let Some(start) = at.checked_add(8).filter(|&start| start <= bytes.len()) {
        let length = u32_at(bytes, at + 4) as usize;
        let end = start.saturating_add(length).min(bytes.len());
        if &bytes[at..at + 4] == b"MTrk" {
            per_track.push(parse_track(bytes, start, end, per_track.len() as u16, &mut blob));
        }
        at = start.saturating_add(length);
    }
    if per_track.is_empty() {
        return Err(ParseError::NoTracks);
    }

    let tracks: Vec<Track> = per_track
        .iter()
        .map(|track| Track {
            name: track
                .iter()
                .find(|raw| raw.event.kind == Kind::Meta && raw.event.a == META_TRACK_NAME)
                .map(|raw| {
                    let start = raw.event.data_start as usize;
                    decode_text(&blob[start..start + raw.event.data_len as usize])
                })
                .unwrap_or_default(),
            note_count: track.iter().filter(|raw| raw.event.kind == Kind::NoteOn).count() as u32,
        })
        .collect();

    let mut raws: Vec<Raw>;
    if format == 2 {
        // Format 2 tracks are independent sequences, each with its own tempo.
        for track in per_track.iter_mut() {
            assign_times(track, timing);
        }
        raws = per_track.into_iter().flatten().collect();
        raws.sort_by(|a, b| a.event.time.total_cmp(&b.event.time));
    } else {
        // Formats 0 and 1 share one tempo map across every track.
        raws = per_track.into_iter().flatten().collect();
        raws.sort_by_key(|raw| raw.event.tick);
        assign_times(&mut raws, timing);
    }

    let first_tempo = raws.iter().find(|raw| raw.us_per_beat > 0.0 && raw.event.time == 0.0).map(|raw| 60_000_000.0 / raw.us_per_beat);
    let mut events: Vec<Event> = raws.into_iter().map(|raw| raw.event).collect();
    pair_notes(&mut events);

    Ok(Timeline {
        duration: events.last().map_or(0.0, |event| event.time),
        events,
        blob,
        format,
        ticks_per_beat,
        bpm: if smpte { f64::NAN } else { bpm.or(first_tempo).unwrap_or(120.0) },
        tracks,
    })
}
