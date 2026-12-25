use midi_core::event::{decode_message, Event, Kind};
use midi_core::filter::Filter;
use midi_core::notes::{note_name, parse_note};
use midi_core::parse::{parse, ParseError};
use midi_core::timeline::{Timeline, Track};
use midi_core::Player;

// ---- a minimal Standard MIDI File writer --------------------------------------------------

fn vlq(mut value: u32) -> Vec<u8> {
    let mut bytes = vec![(value & 0x7f) as u8];
    value >>= 7;
    while value > 0 {
        bytes.insert(0, (value & 0x7f) as u8 | 0x80);
        value >>= 7;
    }
    bytes
}

fn tempo(bpm: f64) -> Vec<u8> {
    let us = (60_000_000.0 / bpm).round() as u32;
    vec![0xff, 0x51, 0x03, (us >> 16) as u8, (us >> 8) as u8, us as u8]
}

fn text(meta: u8, value: &str) -> Vec<u8> {
    [vec![0xff, meta], vlq(value.len() as u32), value.as_bytes().to_vec()].concat()
}

const END: [u8; 3] = [0xff, 0x2f, 0x00];

fn track(events: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let body: Vec<u8> = events.iter().flat_map(|(delta, message)| [vlq(*delta), message.clone()].concat()).collect();
    [b"MTrk".to_vec(), (body.len() as u32).to_be_bytes().to_vec(), body].concat()
}

fn smf(format: u16, division: u16, tracks: &[Vec<(u32, Vec<u8>)>]) -> Vec<u8> {
    let mut bytes = [b"MThd".to_vec(), 6u32.to_be_bytes().to_vec(), format.to_be_bytes().to_vec()].concat();
    bytes.extend((tracks.len() as u16).to_be_bytes());
    bytes.extend(division.to_be_bytes());
    for events in tracks {
        bytes.extend(track(events));
    }
    bytes
}

fn drums() -> Vec<u8> {
    std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../public/media/drums.mid")).unwrap()
}

fn notes(timeline: &Timeline) -> Vec<(Kind, u8, f64)> {
    timeline.events.iter().filter(|e| e.kind != Kind::Meta).map(|e| (e.kind, e.a, e.time)).collect()
}

// ---- parser ----------------------------------------------------------------------------------

#[test]
fn reads_the_demo_drum_loop() {
    let timeline = parse(&drums(), None).unwrap();
    assert_eq!(timeline.format, 0);
    assert_eq!(timeline.ticks_per_beat, 96);
    assert_eq!(timeline.bpm, 120.0);
    assert_eq!(timeline.duration, 384500.0);
    let count = |kind, note| timeline.events.iter().filter(|e| e.kind == kind && e.a == note).count();
    assert_eq!(count(Kind::NoteOn, 36), 277);
    assert_eq!(count(Kind::NoteOff, 36), 277);
    assert_eq!(count(Kind::NoteOn, 40), 164);
    assert_eq!(count(Kind::NoteOn, 41), 92);
    assert_eq!(count(Kind::NoteOn, 42), 12);
    // Its track name is a single NUL byte, which must not surface as a name.
    assert_eq!(timeline.tracks, vec![Track { name: String::new(), note_count: 545 }]);
}

#[test]
fn applies_a_tempo_override_exactly() {
    // 174 bpm on a 96-tick file is 139.2 ticks per beat at 120: not representable in the header.
    let timeline = parse(&drums(), Some(174.0)).unwrap();
    assert_eq!(timeline.bpm, 174.0);
    assert!((timeline.duration - 384500.0 * 120.0 / 174.0).abs() < 1e-6);
    assert_eq!(parse(&drums(), Some(0.0)).unwrap_err(), ParseError::BadTempo(0.0));
}

#[test]
fn handles_running_status_and_note_on_with_velocity_zero() {
    let file = smf(
        0,
        480,
        &[vec![(0, vec![0x90, 60, 100]), (480, vec![62, 90]), (480, vec![60, 0]), (0, vec![62, 0]), (0, END.to_vec())]],
    );
    let timeline = parse(&file, None).unwrap();
    assert_eq!(
        notes(&timeline),
        vec![(Kind::NoteOn, 60, 0.0), (Kind::NoteOn, 62, 500.0), (Kind::NoteOff, 60, 1000.0), (Kind::NoteOff, 62, 1000.0)]
    );
    assert_eq!(timeline.events[0].duration, 1000.0);
    assert_eq!(timeline.events[1].duration, 500.0);
}

#[test]
fn follows_tempo_changes() {
    let file = smf(
        0,
        480,
        &[vec![(0, tempo(120.0)), (480, vec![0x90, 60, 100]), (0, tempo(60.0)), (480, vec![0x80, 60, 0]), (0, END.to_vec())]],
    );
    let timeline = parse(&file, None).unwrap();
    assert_eq!(notes(&timeline).iter().map(|n| n.2).collect::<Vec<_>>(), vec![500.0, 1500.0]);
}

#[test]
fn merges_format_1_tracks_under_one_tempo_map() {
    let file = smf(
        1,
        96,
        &[
            vec![(0, text(0x03, "Conductor")), (0, tempo(60.0)), (96, tempo(120.0)), (0, END.to_vec())],
            vec![(0, text(0x03, "Bass")), (0, vec![0x91, 36, 100]), (96, vec![0x81, 36, 0]), (96, vec![0x91, 38, 100]), (0, END.to_vec())],
            vec![(48, vec![0x92, 72, 80]), (0, END.to_vec())],
        ],
    );
    let timeline = parse(&file, None).unwrap();
    assert_eq!(timeline.format, 1);
    assert_eq!(timeline.bpm, 60.0);
    assert_eq!(timeline.tracks.iter().map(|t| (t.name.as_str(), t.note_count)).collect::<Vec<_>>(), vec![("Conductor", 0), ("Bass", 2), ("", 1)]);
    let ons: Vec<_> = timeline.events.iter().filter(|e| e.kind == Kind::NoteOn).map(|e| (e.track, e.channel, e.a, e.time)).collect();
    // First beat at 60 bpm lasts 1000 ms, the second at 120 bpm lasts 500 ms.
    assert_eq!(ons, vec![(1, 1, 36, 0.0), (2, 2, 72, 500.0), (1, 1, 38, 1500.0)]);
}

#[test]
fn times_format_2_tracks_independently() {
    let file = smf(
        2,
        96,
        &[
            vec![(0, tempo(60.0)), (96, vec![0x90, 60, 100]), (0, END.to_vec())],
            vec![(0, tempo(240.0)), (96, vec![0x90, 72, 100]), (0, END.to_vec())],
        ],
    );
    let timeline = parse(&file, None).unwrap();
    let ons: Vec<_> = timeline.events.iter().filter(|e| e.kind == Kind::NoteOn).map(|e| (e.a, e.time)).collect();
    assert_eq!(ons, vec![(72, 250.0), (60, 1000.0)]);
}

#[test]
fn decodes_the_other_channel_messages_and_meta_payloads() {
    let file = smf(
        0,
        96,
        &[vec![
            (0, text(0x06, "Verse")),
            (0, vec![0xb3, 7, 100]),
            (0, vec![0xc3, 12]),
            (0, vec![0xe3, 0x00, 0x40]),
            (0, vec![0xe3, 0x7f, 0x7f]),
            (0, vec![0xd3, 55]),
            (0, vec![0xa3, 60, 33]),
            (0, [vec![0xf0], vlq(3), vec![0x7e, 0x7f, 0xf7]].concat()),
            (0, END.to_vec()),
        ]],
    );
    let timeline = parse(&file, None).unwrap();
    let e = &timeline.events;
    assert_eq!((e[0].kind, e[0].a, timeline.data(&e[0])), (Kind::Meta, 0x06, &b"Verse"[..]));
    assert_eq!((e[1].kind, e[1].channel, e[1].a, e[1].b), (Kind::ControlChange, 3, 7, 100));
    assert_eq!((e[2].kind, e[2].b), (Kind::ProgramChange, 12));
    assert_eq!((e[3].b, e[4].b), (0, 8191));
    assert_eq!((e[5].kind, e[5].b), (Kind::ChannelAftertouch, 55));
    assert_eq!((e[6].kind, e[6].a, e[6].b), (Kind::NoteAftertouch, 60, 33));
    assert_eq!((e[7].kind, timeline.data(&e[7]).len()), (Kind::Sysex, 3));
}

#[test]
fn supports_smpte_division_and_riff_wrappers() {
    // 25 frames per second, 40 ticks per frame: one tick is exactly one millisecond.
    let file = smf(0, ((256 - 25) << 8) | 40, &[vec![(0, tempo(30.0)), (250, vec![0x90, 60, 100]), (0, END.to_vec())]]);
    let timeline = parse(&file, None).unwrap();
    assert_eq!(timeline.ticks_per_beat, -1);
    assert!(timeline.bpm.is_nan());
    assert!((timeline.events.iter().find(|e| e.kind == Kind::NoteOn).unwrap().time - 250.0).abs() < 1e-9);

    let inner = smf(0, 96, &[vec![(0, vec![0x90, 60, 100]), (0, END.to_vec())]]);
    let size = inner.len() as u32;
    let riff = [b"RIFF".to_vec(), (size + 12).to_le_bytes().to_vec(), b"RMIDdata".to_vec(), size.to_le_bytes().to_vec(), inner].concat();
    assert_eq!(parse(&riff, None).unwrap().events[0].a, 60);
}

#[test]
fn survives_truncation_and_rejects_other_data() {
    let file = smf(0, 96, &[vec![(0, vec![0x90, 60, 100]), (96, vec![0x80, 60, 0]), (0, END.to_vec())]]);
    for cut in 1..file.len() {
        let _ = parse(&file[..cut], None); // must never panic
    }
    assert_eq!(parse(&file[..file.len() - 6], None).unwrap().events[0].a, 60);
    assert_eq!(parse(&[1; 16], None).unwrap_err(), ParseError::NotMidi);
    assert_eq!(parse(&[], None).unwrap_err(), ParseError::NotMidi);
    assert_eq!(parse(b"MThd\0\0\0\x06\0\0\0\0\0\x60", None).unwrap_err(), ParseError::NoTracks);
}

#[test]
fn survives_chunk_sizes_that_overflow() {
    // Sizes near the 32-bit limit must end the scan, not wrap around and restart it. The wrap
    // itself only happens in the 32-bit WebAssembly build, which tests/sources.test.ts covers.
    let inner = smf(0, 96, &[vec![(0, vec![0x90, 60, 100]), (0, END.to_vec())]]);
    for size in [0xffff_fff8u32, 0xffff_ffff, 0x7fff_ffff] {
        let riff = [b"RIFF".to_vec(), vec![0; 4], b"RMIDLIST".to_vec(), size.to_le_bytes().to_vec(), inner.clone()].concat();
        let _ = parse(&riff, None);

        let mut long_header = inner.clone();
        long_header[4..8].copy_from_slice(&size.to_be_bytes());
        assert_eq!(parse(&long_header, None).unwrap_err(), ParseError::NoTracks);

        let mut long_track = inner.clone();
        long_track[18..22].copy_from_slice(&size.to_be_bytes());
        assert_eq!(parse(&long_track, None).unwrap().events[0].a, 60);
    }
}

#[test]
fn never_panics_on_garbage() {
    // A cheap deterministic fuzz: corrupt every byte of a valid file in a few ways.
    let file = parse_fixture();
    let mut state = 0x2545f491u32;
    for index in 0..file.len() {
        for _ in 0..8 {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            let mut copy = file.clone();
            copy[index] = state as u8;
            copy[(index + 7) % file.len()] ^= (state >> 8) as u8;
            let _ = parse(&copy, None);
        }
    }
}

fn parse_fixture() -> Vec<u8> {
    smf(
        1,
        96,
        &[
            vec![(0, text(0x03, "T")), (0, tempo(90.0)), (0, END.to_vec())],
            vec![(0, vec![0x90, 60, 100]), (96, vec![62, 90]), (480, vec![0x80, 60, 0]), (0, [vec![0xf0], vlq(2), vec![1, 0xf7]].concat()), (0, END.to_vec())],
        ],
    )
}

// ---- timelines, notes, messages ----------------------------------------------------------------

#[test]
fn builds_a_timeline_from_loose_events() {
    let timeline = Timeline::from_events(vec![
        Event { duration: 100.0, ..Event::note(Kind::NoteOn, 500.0, 0, 38, 100) },
        Event::note(Kind::NoteOn, 0.0, 0, 36, 100),
        Event { a: 1, b: 64, channel: 0, ..Event::new(Kind::ControlChange, 250.0) },
    ]);
    let seen: Vec<_> = timeline.events.iter().map(|e| (e.time, e.kind, e.a)).collect();
    assert_eq!(seen, vec![(0.0, Kind::NoteOn, 36), (250.0, Kind::ControlChange, 1), (500.0, Kind::NoteOn, 38), (600.0, Kind::NoteOff, 38)]);
    assert_eq!(timeline.duration, 600.0);
    assert_eq!(timeline.format, -1);
}

#[test]
fn releases_a_repeated_note_before_striking_it_again() {
    let on = |time: f64, duration: f64| Event { duration, ..Event::note(Kind::NoteOn, time, 0, 36, 100) };
    // Out of order on purpose: what happens at 100 ms must not depend on the order given.
    let timeline = Timeline::from_events(vec![on(100.0, 100.0), on(0.0, 100.0), on(300.0, 0.0)]);
    let seen: Vec<_> = timeline.events.iter().map(|e| (e.time, e.kind)).collect();
    assert_eq!(
        seen,
        vec![
            (0.0, Kind::NoteOn),
            (100.0, Kind::NoteOff),
            (100.0, Kind::NoteOn),
            (200.0, Kind::NoteOff),
            (300.0, Kind::NoteOn),
            (300.0, Kind::NoteOff),
        ]
    );
    let lengths: Vec<_> = timeline.events.iter().filter(|e| e.kind == Kind::NoteOn).map(|e| e.duration).collect();
    assert_eq!(lengths, vec![100.0, 100.0, 0.0]);

    let mut player = Player::default();
    player.set_timeline(timeline);
    player.scheduler.resync(&player.timeline, 0.0, 0.0);
    player.advance(150.0, 0.0, true, false);
    assert!(player.scheduler.is_note_on(36, None), "the second note is held from 100 to 200 ms");
    player.advance(350.0, 0.0, true, false);
    assert!(!player.scheduler.is_note_on(36, None), "a note without length does not stay held");
}

#[test]
fn reads_note_names() {
    for (name, note) in [("C4", 60), ("c2", 36), ("F#3", 54), ("Bb3", 58), ("C-1", 0), ("G9", 127), ("kick", 36), ("closedHat", 42), ("40", 40), (" snare ", 38), ("E♭2", 39)] {
        assert_eq!(parse_note(name), Some(note), "{name}");
    }
    for name in ["H2", "snaer", "128", "C", "", "A10", "1.5", "C#"] {
        assert_eq!(parse_note(name), None, "{name}");
    }
    assert_eq!(note_name(60), "C4");
    assert_eq!(note_name(36), "C2");
}

#[test]
fn decodes_keyboard_messages() {
    assert_eq!(decode_message(&[0x99, 36, 127]), Some((Kind::NoteOn, 9, 36, 127)));
    assert_eq!(decode_message(&[0x90, 60, 0]), Some((Kind::NoteOff, 0, 60, 0)));
    assert_eq!(decode_message(&[0xb0, 1, 127]), Some((Kind::ControlChange, 0, 1, 127)));
    assert_eq!(decode_message(&[0xe0, 0, 0]), Some((Kind::PitchBend, 0, 0, -8192)));
    assert_eq!(decode_message(&[0xc5, 9]), Some((Kind::ProgramChange, 5, 0, 9)));
    for ignored in [&[0xf8][..], &[0xfe], &[], &[0x40, 1, 2], &[0xf0, 1, 0xf7]] {
        assert_eq!(decode_message(ignored), None);
    }
}

// ---- filters ---------------------------------------------------------------------------------------

#[test]
fn filters_match_by_kind_note_channel_track_and_velocity() {
    let on = |note| Event::note(Kind::NoteOn, 0.0, 0, note, 100);
    let off = |note| Event::note(Kind::NoteOff, 0.0, 0, note, 0);
    let kick = Filter::default().kind(Kind::NoteOn).note(36);
    assert!(kick.matches(&on(36)));
    assert!(!kick.matches(&off(36)));
    assert!(!kick.matches(&on(37)));
    assert!(Filter::default().matches(&off(1)));

    let range = Filter { note_range: (36, 48), ..Filter::default() };
    assert_eq!([35, 36, 48, 49].map(|n| range.matches(&on(n))), [false, true, true, false]);

    let channel_nine = Filter { channels: 1 << 9, ..Filter::default() };
    assert!(channel_nine.matches(&Event::note(Kind::NoteOn, 0.0, 9, 36, 1)));
    assert!(!channel_nine.matches(&on(36)));
    assert!(!channel_nine.matches(&Event::new(Kind::Meta, 0.0)));

    let track_two = Filter { tracks: vec![2], ..Filter::default() };
    assert!(track_two.matches(&Event { track: 2, ..on(1) }));
    assert!(!track_two.matches(&on(1)));

    let loud = Filter { velocity: (101, 127), ..Filter::default() };
    assert!(!loud.matches(&on(36)));
    assert!(loud.matches(&Event::note(Kind::NoteOn, 0.0, 0, 36, 120)));

    let channel_only = Filter { channel_only: true, ..Filter::default() };
    assert!(!channel_only.matches(&Event::new(Kind::Meta, 0.0)));
    assert!(channel_only.matches(&on(1)));
}

// ---- scheduling, through the same Player the WebAssembly interface drives ------------------------

fn beat() -> Player {
    let mut player = Player::default();
    player.set_timeline(Timeline::from_events(vec![
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 0.0, 0, 36, 100) },
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 500.0, 0, 38, 100) },
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 1000.0, 0, 36, 64) },
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 1500.0, 0, 38, 100) },
    ]));
    player.scheduler.resync(&player.timeline, 0.0, 0.0);
    player
}

fn fired_times(player: &Player) -> Vec<f64> {
    player.scheduler.fired.iter().map(|&i| player.timeline.events[i as usize].time).collect()
}

#[test]
fn delivers_each_event_exactly_once() {
    let mut player = beat();
    let kick = player.scheduler.add_filter(Filter::default().kind(Kind::NoteOn).note(36));
    let mut kicks = Vec::new();
    for ms in [0.0, 16.0, 32.0, 484.0, 500.0, 516.0, 1000.0, 1000.0, 1016.0, 1500.0, 1600.0] {
        player.advance(ms, 0.0, true, false);
        kicks.extend(player.scheduler.matches(kick).iter().map(|&i| player.timeline.events[i as usize].time));
    }
    assert_eq!(kicks, vec![0.0, 1000.0]);
}

#[test]
fn delivers_a_slow_frame_in_one_batch_and_skips_long_jumps() {
    let mut player = beat();
    player.scheduler.max_catch_up = 5000.0;
    player.advance(0.0, 0.0, true, false);
    player.advance(1600.0, 0.0, true, false);
    assert_eq!(fired_times(&player), vec![50.0, 500.0, 550.0, 1000.0, 1050.0, 1500.0, 1550.0]);

    let mut player = beat();
    let on = player.scheduler.add_filter(Filter::default().kind(Kind::NoteOn));
    let mut seen = Vec::new();
    for ms in [0.0, 1400.0, 1500.0, 100.0, 600.0] {
        // 0 -> 1400 jumps more than max_catch_up (500): 500 and 1000 are skipped.
        // Going back to 100 replays nothing, and playback resumes from there.
        player.advance(ms, 0.0, true, false);
        seen.extend(player.scheduler.matches(on).iter().map(|&i| player.timeline.events[i as usize].time));
    }
    assert_eq!(seen, vec![0.0, 1500.0, 500.0]);
}

#[test]
fn applies_the_offset_and_reports_delta() {
    let mut player = beat();
    player.scheduler.resync(&player.timeline, 0.0, 300.0);
    assert_eq!(player.advance(0.0, 300.0, true, false), 0.0);
    assert_eq!(fired_times(&player), vec![0.0, 50.0]); // the downbeat is not lost to the look-ahead
    assert_eq!(player.advance(190.0, 300.0, true, false), 190.0);
    assert!(fired_times(&player).is_empty());
    player.advance(210.0, 300.0, true, false);
    assert_eq!(fired_times(&player), vec![500.0]);
}

#[test]
fn fires_nothing_while_paused_and_resumes_after_a_seek() {
    let mut player = beat();
    assert_eq!(player.advance(0.0, 0.0, false, false), 0.0);
    assert!(player.scheduler.fired.is_empty());
    player.advance(0.0, 0.0, true, false);
    assert_eq!(fired_times(&player), vec![0.0]);
    // Seek: resync to the target, then the first frame arrives a little later.
    player.scheduler.resync(&player.timeline, 995.0, 0.0);
    player.advance(1011.0, 0.0, true, false);
    assert_eq!(fired_times(&player), vec![1000.0]);
}

#[test]
fn restarts_a_loop_from_the_top() {
    let mut player = beat();
    player.advance(0.0, 0.0, true, true);
    player.advance(400.0, 0.0, true, true);
    player.advance(5.0, 0.0, true, true); // wrapped
    assert_eq!(fired_times(&player), vec![0.0]);
}

#[test]
fn tracks_held_notes_and_live_events() {
    let mut player = beat();
    let any = player.scheduler.add_filter(Filter::default());
    player.advance(0.0, 0.0, true, false);
    assert_eq!(player.scheduler.active_notes(), vec![36]);
    assert!(player.scheduler.is_note_on(36, None));
    assert!(!player.scheduler.is_note_on(36, Some(5)));
    let version = player.scheduler.held_version;
    player.advance(60.0, 0.0, true, false);
    assert!(player.scheduler.active_notes().is_empty());
    assert_ne!(player.scheduler.held_version, version);

    player.scheduler.push_live(Event::note(Kind::NoteOn, 0.0, 0, 60, 100));
    assert!(player.scheduler.live.is_empty());
    player.advance(70.0, 0.0, true, false);
    let count = player.timeline.events.len() as u32;
    assert_eq!(player.scheduler.fired, vec![count]);
    assert_eq!(player.scheduler.matches(any), &[count]);
    assert_eq!((player.scheduler.live[0].a, player.scheduler.live[0].time), (60, 70.0));
    assert_eq!(player.scheduler.active_notes(), vec![60]);
}

#[test]
fn reuses_filter_slots() {
    let mut player = beat();
    let first = player.scheduler.add_filter(Filter::default());
    let second = player.scheduler.add_filter(Filter::default().kind(Kind::NoteOff));
    player.scheduler.remove_filter(first);
    assert_eq!(player.scheduler.add_filter(Filter::default().kind(Kind::NoteOn)), first);
    player.advance(0.0, 0.0, true, false);
    assert_eq!(player.scheduler.matches(first).len(), 1);
    assert!(player.scheduler.matches(second).is_empty());
    assert!(player.scheduler.matches(99).is_empty());
}
