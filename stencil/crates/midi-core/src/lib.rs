//! MIDI processing for the browser: parsing, timelines, filters and frame scheduling.
//!
//! The crate has no dependencies. The functions at the bottom of this file are its
//! WebAssembly interface: a plain C ABI over one `Player` handle, with results exposed as
//! pointers into linear memory so the JavaScript side reads them without copying or
//! serialising. `src/midi/core.ts` is the only caller.

pub mod event;
pub mod filter;
pub mod notes;
pub mod parse;
pub mod scheduler;
pub mod timeline;

use event::{decode_message, Event, Kind};
use filter::{Filter, Set128};
use scheduler::Scheduler;
use timeline::Timeline;

/// Everything one JavaScript player owns on this side.
#[derive(Default)]
pub struct Player {
    pub timeline: Timeline,
    pub scheduler: Scheduler,
    pending: Vec<Event>,
    error: String,
    columns: Columns,
    scratch: Vec<u8>,
    live_packed: Vec<i32>,
}

/// The timeline laid out column by column, which is what typed arrays want.
#[derive(Default)]
struct Columns {
    times: Vec<f64>,
    durations: Vec<f64>,
    ticks: Vec<u32>,
    data_start: Vec<u32>,
    data_len: Vec<u32>,
    tracks: Vec<u16>,
    b: Vec<i16>,
    kinds: Vec<u8>,
    channels: Vec<u8>,
    a: Vec<u8>,
}

impl Player {
    pub fn set_timeline(&mut self, timeline: Timeline) {
        let events = &timeline.events;
        self.columns = Columns {
            times: events.iter().map(|e| e.time).collect(),
            durations: events.iter().map(|e| e.duration).collect(),
            ticks: events.iter().map(|e| e.tick).collect(),
            data_start: events.iter().map(|e| e.data_start).collect(),
            data_len: events.iter().map(|e| e.data_len).collect(),
            tracks: events.iter().map(|e| e.track).collect(),
            b: events.iter().map(|e| e.b).collect(),
            kinds: events.iter().map(|e| e.kind as u8).collect(),
            channels: events.iter().map(|e| e.channel).collect(),
            a: events.iter().map(|e| e.a).collect(),
        };
        self.timeline = timeline;
        self.scheduler.reset();
    }

    pub fn advance(&mut self, position: f64, offset: f64, running: bool, looping: bool) -> f64 {
        let delta = self.scheduler.advance(&self.timeline, position, offset, running, looping);
        self.live_packed.clear();
        for event in &self.scheduler.live {
            self.live_packed.extend([event.kind as i32, event.channel as i32, event.a as i32, event.b as i32]);
        }
        delta
    }
}

// ------------------------------------------------------------------------------------------------
// WebAssembly interface

/// # Safety
/// Every function below trusts its caller to pass a handle returned by `mc_new` that has not
/// been dropped, and pointer / length pairs that lie inside linear memory.
unsafe fn player<'a>(handle: *mut Player) -> &'a mut Player {
    &mut *handle
}

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

#[no_mangle]
pub extern "C" fn mc_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn mc_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

#[no_mangle]
pub extern "C" fn mc_new() -> *mut Player {
    Box::into_raw(Box::default())
}

#[no_mangle]
pub unsafe extern "C" fn mc_drop(handle: *mut Player) {
    drop(Box::from_raw(handle));
}

/// Parses a Standard MIDI File. `bpm` <= 0 keeps the file's own tempo. Returns 0, or 1 with
/// the reason available through `mc_error_ptr` / `mc_error_len`.
#[no_mangle]
pub unsafe extern "C" fn mc_load_smf(handle: *mut Player, ptr: *const u8, len: usize, bpm: f64) -> i32 {
    let player = player(handle);
    // NaN means "no override"; anything else is validated by the parser.
    match parse::parse(bytes(ptr, len), if bpm.is_nan() { None } else { Some(bpm) }) {
        Ok(timeline) => {
            player.set_timeline(timeline);
            0
        }
        Err(error) => {
            player.error = error.message().to_owned();
            1
        }
    }
}

/// Starts a hand-written timeline: follow with `mc_push_event` calls and `mc_finish_events`.
#[no_mangle]
pub unsafe extern "C" fn mc_begin_events(handle: *mut Player) {
    player(handle).pending.clear();
}

/// `duration` NaN means none; `channel` and `track` below 0 mean none.
#[no_mangle]
pub unsafe extern "C" fn mc_push_event(handle: *mut Player, time: f64, kind: u32, channel: i32, a: u32, b: i32, duration: f64, track: i32) {
    let Some(kind) = Kind::from_u8(kind as u8) else { return };
    player(handle).pending.push(Event {
        duration,
        track: u16::try_from(track).unwrap_or(event::NO_TRACK),
        channel: u8::try_from(channel).unwrap_or(event::NO_CHANNEL),
        a: a as u8,
        b: b as i16,
        ..Event::new(kind, time)
    });
}

#[no_mangle]
pub unsafe extern "C" fn mc_finish_events(handle: *mut Player) {
    let player = player(handle);
    let events = std::mem::take(&mut player.pending);
    player.set_timeline(Timeline::from_events(events));
}

/// Removes the timeline. Live events that wait for the next frame are kept: see `mc_drop_live`.
#[no_mangle]
pub unsafe extern "C" fn mc_clear(handle: *mut Player) {
    player(handle).set_timeline(Timeline::default());
}

/// Forgets the live events that wait for the next frame, for when the player is disposed.
#[no_mangle]
pub unsafe extern "C" fn mc_drop_live(handle: *mut Player) {
    player(handle).scheduler.drop_live();
}

#[no_mangle]
pub unsafe extern "C" fn mc_error_ptr(handle: *mut Player) -> *const u8 {
    player(handle).error.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn mc_error_len(handle: *mut Player) -> usize {
    player(handle).error.len()
}

// Timeline facts

#[no_mangle]
pub unsafe extern "C" fn mc_event_count(handle: *mut Player) -> usize {
    player(handle).timeline.events.len()
}

#[no_mangle]
pub unsafe extern "C" fn mc_duration(handle: *mut Player) -> f64 {
    player(handle).timeline.duration
}

#[no_mangle]
pub unsafe extern "C" fn mc_format(handle: *mut Player) -> i32 {
    player(handle).timeline.format
}

#[no_mangle]
pub unsafe extern "C" fn mc_ticks_per_beat(handle: *mut Player) -> i32 {
    player(handle).timeline.ticks_per_beat
}

#[no_mangle]
pub unsafe extern "C" fn mc_bpm(handle: *mut Player) -> f64 {
    player(handle).timeline.bpm
}

#[no_mangle]
pub unsafe extern "C" fn mc_track_count(handle: *mut Player) -> usize {
    player(handle).timeline.tracks.len()
}

#[no_mangle]
pub unsafe extern "C" fn mc_track_note_count(handle: *mut Player, track: usize) -> u32 {
    player(handle).timeline.tracks.get(track).map_or(0, |track| track.note_count)
}

#[no_mangle]
pub unsafe extern "C" fn mc_track_name_ptr(handle: *mut Player, track: usize) -> *const u8 {
    player(handle).timeline.tracks.get(track).map_or(std::ptr::null(), |track| track.name.as_ptr())
}

#[no_mangle]
pub unsafe extern "C" fn mc_track_name_len(handle: *mut Player, track: usize) -> usize {
    player(handle).timeline.tracks.get(track).map_or(0, |track| track.name.len())
}

/// Pointer to one column of the timeline: 0 times (f64), 1 durations (f64), 2 ticks (u32),
/// 3 data start (u32), 4 data length (u32), 5 tracks (u16), 6 b (i16), 7 kinds (u8),
/// 8 channels (u8), 9 a (u8), 10 the payload blob (u8, length from `mc_blob_len`).
#[no_mangle]
pub unsafe extern "C" fn mc_column(handle: *mut Player, column: u32) -> *const u8 {
    let player = player(handle);
    let columns = &player.columns;
    match column {
        0 => columns.times.as_ptr().cast(),
        1 => columns.durations.as_ptr().cast(),
        2 => columns.ticks.as_ptr().cast(),
        3 => columns.data_start.as_ptr().cast(),
        4 => columns.data_len.as_ptr().cast(),
        5 => columns.tracks.as_ptr().cast(),
        6 => columns.b.as_ptr().cast(),
        7 => columns.kinds.as_ptr(),
        8 => columns.channels.as_ptr(),
        9 => columns.a.as_ptr(),
        10 => player.timeline.blob.as_ptr(),
        _ => std::ptr::null(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn mc_blob_len(handle: *mut Player) -> usize {
    player(handle).timeline.blob.len()
}

// Scheduling

#[no_mangle]
pub unsafe extern "C" fn mc_set_max_catch_up(handle: *mut Player, ms: f64) {
    player(handle).scheduler.max_catch_up = ms;
}

#[no_mangle]
pub unsafe extern "C" fn mc_resync(handle: *mut Player, position: f64, offset: f64) {
    let player = player(handle);
    player.scheduler.resync(&player.timeline, position, offset);
}

/// Call when the offset changes by `change` milliseconds, before the next `mc_advance`. Made
/// smaller by no more than the catch-up limit, nothing is played twice and held notes stay held.
#[no_mangle]
pub unsafe extern "C" fn mc_shift_offset(handle: *mut Player, change: f64) {
    player(handle).scheduler.shift_offset(change);
}

/// Call between `mc_play_out` and `mc_advance` in the frame that turned the clock round to the
/// start of the loop: that `mc_advance` then starts a lap, also while paused.
#[no_mangle]
pub unsafe extern "C" fn mc_turn(handle: *mut Player) {
    player(handle).scheduler.turn();
}

/// Sets the loop region `[start, end)` in milliseconds, for playback that goes round between
/// two times instead of over the whole piece. Anything other than two finite numbers with
/// `start < end` removes it: pass NaN for both to say "no region". The region is kept when the
/// timeline is replaced, and is only used by frames advanced with `looping`.
#[no_mangle]
pub unsafe extern "C" fn mc_set_loop(handle: *mut Player, start: f64, end: f64) {
    player(handle).scheduler.set_loop(start, end);
}

/// Call before `mc_advance` in the frame in which a clock that ends at `end` reaches it, so
/// that the last events of the timeline are delivered before the clock stops or starts over.
/// When `end` is the end of the loop region, only this lap's events are: those before `end`,
/// and the note-offs at exactly `end`.
#[no_mangle]
pub unsafe extern "C" fn mc_play_out(handle: *mut Player, end: f64, offset: f64) {
    let player = player(handle);
    player.scheduler.play_out(&player.timeline, end, offset);
}

/// Advances one frame. Returns the timeline milliseconds covered; the events reached are
/// then available through `mc_fired_*`, `mc_live_*` and `mc_matches_*` until the next call.
#[no_mangle]
pub unsafe extern "C" fn mc_advance(handle: *mut Player, position: f64, offset: f64, running: u32, looping: u32) -> f64 {
    player(handle).advance(position, offset, running != 0, looping != 0)
}

/// Index of the next event of the timeline that has not been delivered. Whoever looks ahead
/// starts here, and so never lists an event that has already played.
#[no_mangle]
pub unsafe extern "C" fn mc_cursor(handle: *mut Player) -> usize {
    player(handle).scheduler.cursor()
}

#[no_mangle]
pub unsafe extern "C" fn mc_fired_ptr(handle: *mut Player) -> *const u32 {
    player(handle).scheduler.fired.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn mc_fired_len(handle: *mut Player) -> usize {
    player(handle).scheduler.fired.len()
}

/// This frame's live events, four i32 each: kind, channel, a, b.
#[no_mangle]
pub unsafe extern "C" fn mc_live_ptr(handle: *mut Player) -> *const i32 {
    player(handle).live_packed.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn mc_live_len(handle: *mut Player) -> usize {
    player(handle).scheduler.live.len()
}

#[no_mangle]
pub unsafe extern "C" fn mc_push_live(handle: *mut Player, kind: u32, channel: i32, a: u32, b: i32) {
    let Some(kind) = Kind::from_u8(kind as u8) else { return };
    player(handle).scheduler.push_live(Event {
        channel: u8::try_from(channel).unwrap_or(event::NO_CHANNEL),
        a: a as u8,
        b: b as i16,
        ..Event::new(kind, 0.0)
    });
}

/// Queues a raw MIDI message as a keyboard sends it. Returns 1 when it was an event.
#[no_mangle]
pub unsafe extern "C" fn mc_push_live_raw(handle: *mut Player, ptr: *const u8, len: usize) -> i32 {
    match decode_message(bytes(ptr, len)) {
        Some((kind, channel, a, b)) => {
            player(handle).scheduler.push_live(Event { channel, a, b, ..Event::new(kind, 0.0) });
            1
        }
        None => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn mc_held_version(handle: *mut Player) -> u32 {
    player(handle).scheduler.held_version
}

/// `channel` below 0 means any channel.
#[no_mangle]
pub unsafe extern "C" fn mc_is_note_on(handle: *mut Player, note: u32, channel: i32) -> i32 {
    player(handle).scheduler.is_note_on(note as u8, u8::try_from(channel).ok()) as i32
}

/// Writes the held note numbers, ascending, into a buffer readable through `mc_scratch_ptr`.
#[no_mangle]
pub unsafe extern "C" fn mc_active_notes(handle: *mut Player) -> usize {
    let player = player(handle);
    player.scratch = player.scheduler.active_notes();
    player.scratch.len()
}

#[no_mangle]
pub unsafe extern "C" fn mc_scratch_ptr(handle: *mut Player) -> *const u8 {
    player(handle).scratch.as_ptr()
}

// Filters

#[no_mangle]
pub unsafe extern "C" fn mc_filter_new(handle: *mut Player) -> usize {
    player(handle).scheduler.add_filter(Filter::default())
}

#[no_mangle]
pub unsafe extern "C" fn mc_filter_remove(handle: *mut Player, id: usize) {
    player(handle).scheduler.remove_filter(id);
}

/// Narrows a filter. `field`: 0 kind, 1 note, 2 channel, 3 track, 4 controller, 5 meta type,
/// 6 channel messages only, 7 lowest note, 8 highest note, 9 lowest velocity, 10 highest velocity.
#[no_mangle]
pub unsafe extern "C" fn mc_filter_add(handle: *mut Player, id: usize, field: u32, value: u32) {
    let Some(filter) = player(handle).scheduler.filter_mut(id) else { return };
    let byte = value.min(127) as u8;
    match field {
        0 => filter.kinds |= 1 << (value & 15),
        1 => filter.notes.get_or_insert_with(Set128::default).insert(byte),
        2 => filter.channels |= 1 << (value & 15),
        3 => filter.tracks.push(value as u16),
        4 => filter.controllers.get_or_insert_with(Set128::default).insert(byte),
        5 => filter.metas.get_or_insert_with(Set128::default).insert(byte),
        6 => filter.channel_only = true,
        7 => filter.note_range.0 = byte,
        8 => filter.note_range.1 = byte,
        9 => filter.velocity.0 = byte,
        10 => filter.velocity.1 = byte,
        _ => {}
    }
}

#[no_mangle]
pub unsafe extern "C" fn mc_matches_ptr(handle: *mut Player, id: usize) -> *const u32 {
    player(handle).scheduler.matches(id).as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn mc_matches_len(handle: *mut Player, id: usize) -> usize {
    player(handle).scheduler.matches(id).len()
}

// Note names

/// Note number for a UTF-8 name such as "C4" or "kick", or -1.
#[no_mangle]
pub unsafe extern "C" fn mc_parse_note(ptr: *const u8, len: usize) -> i32 {
    std::str::from_utf8(bytes(ptr, len)).ok().and_then(notes::parse_note).map_or(-1, |note| note as i32)
}
