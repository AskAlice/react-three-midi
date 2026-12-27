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
    std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../examples/shared/drums.mid")).unwrap()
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
fn plays_out_the_end_before_a_clock_stops_or_starts_over() {
    let held = |player: &Player| player.scheduler.active_notes();

    // Stopping: the frame at 1540 saw the snare go down; its note-off at 1550 ends the piece.
    let mut player = beat();
    for ms in [0.0, 1490.0, 1540.0] {
        player.advance(ms, 0.0, true, false);
    }
    assert_eq!(held(&player), vec![38]);
    player.scheduler.play_out(&player.timeline, 1550.0, 0.0);
    assert_eq!(player.advance(1550.0, 0.0, false, false), 10.0);
    assert_eq!(fired_times(&player), vec![1550.0]);
    assert!(held(&player).is_empty());

    // Starting over: the end of one round and the downbeat of the next arrive together, in order.
    let mut player = beat();
    for ms in [0.0, 1490.0, 1540.0] {
        player.advance(ms, 0.0, true, true);
    }
    player.scheduler.play_out(&player.timeline, 1550.0, 0.0);
    player.advance(0.0, 0.0, true, true);
    assert_eq!(fired_times(&player), vec![1550.0, 0.0]);
    assert_eq!(held(&player), vec![36]);

    // An offset that delays events past the end does not lose them.
    let mut player = beat();
    player.scheduler.resync(&player.timeline, 0.0, -48.0);
    for ms in [0.0, 1500.0, 1540.0] {
        player.advance(ms, -48.0, true, false);
    }
    player.scheduler.play_out(&player.timeline, 1550.0, -48.0);
    player.advance(1550.0, -48.0, false, false);
    assert_eq!(fired_times(&player), vec![1500.0, 1550.0]);
    assert!(held(&player).is_empty());

    // Nor does a delay longer than a frame may be late. The frame at 1540 looked at 940; all
    // that the delay still holds back plays at the end, and the frame covers the 10 ms it moved.
    let mut player = beat();
    player.scheduler.resync(&player.timeline, 0.0, -600.0);
    for ms in [0.0, 400.0, 800.0, 1200.0, 1540.0] {
        player.advance(ms, -600.0, true, false);
    }
    player.scheduler.play_out(&player.timeline, 1550.0, -600.0);
    assert_eq!(player.advance(1550.0, -600.0, false, false), 10.0);
    assert_eq!(fired_times(&player), vec![1000.0, 1050.0, 1500.0, 1550.0]);
    assert!(held(&player).is_empty());
    // The clock standing at the end afterwards is no jump back: nothing plays a second time.
    assert_eq!(player.scheduler.cursor(), player.timeline.events.len());
    player.advance(1550.0, -600.0, true, false);
    assert!(player.scheduler.fired.is_empty());
    assert_eq!(player.scheduler.cursor(), player.timeline.events.len());

    // After a stall there is nothing to play out: what lay in between is skipped.
    let mut player = beat();
    for ms in [0.0, 400.0] {
        player.advance(ms, 0.0, true, false);
    }
    player.scheduler.play_out(&player.timeline, 1550.0, 0.0);
    player.advance(1550.0, 0.0, false, false);
    assert!(player.scheduler.fired.is_empty());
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

// ---- looping a region ---------------------------------------------------------------------------------

const ON: Kind = Kind::NoteOn;
const OFF: Kind = Kind::NoteOff;

/// Two bars of 1000 ms with something on every edge of the region [500, 1000): a hat (42) just
/// before it, a snare (38) from its start to its end, a pad (60) held across the end, and a
/// kick (36) that starts on the end.
fn phrase() -> Player {
    let mut player = Player::default();
    player.set_timeline(Timeline::from_events(vec![
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 0.0, 0, 36, 100) },
        Event { duration: 20.0, ..Event::note(Kind::NoteOn, 470.0, 0, 42, 100) },
        Event { duration: 500.0, ..Event::note(Kind::NoteOn, 500.0, 0, 38, 100) },
        Event { duration: 300.0, ..Event::note(Kind::NoteOn, 900.0, 0, 60, 100) },
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 1000.0, 0, 36, 100) },
        Event { duration: 50.0, ..Event::note(Kind::NoteOn, 1500.0, 0, 38, 100) },
    ]));
    player.scheduler.resync(&player.timeline, 0.0, 0.0);
    player
}

fn fired(player: &Player) -> Vec<(Kind, u8, f64)> {
    player.scheduler.fired.iter().map(|&i| &player.timeline.events[i as usize]).map(|e| (e.kind, e.a, e.time)).collect()
}

/// Plays the frames at these positions, looping, and returns everything they fired.
fn run(player: &mut Player, positions: &[f64], offset: f64) -> Vec<(Kind, u8, f64)> {
    let mut seen = Vec::new();
    for &ms in positions {
        player.advance(ms, offset, true, true);
        seen.extend(fired(player));
    }
    seen
}

#[test]
fn sets_and_removes_a_loop_region() {
    let mut player = phrase();
    assert_eq!(player.scheduler.loop_region(), None);
    player.scheduler.set_loop(500.0, 1000.0);
    assert_eq!(player.scheduler.loop_region(), Some((500.0, 1000.0)));
    // A new timeline keeps it: the region belongs to the player.
    player.set_timeline(Timeline::default());
    assert_eq!(player.scheduler.loop_region(), Some((500.0, 1000.0)));
    for (start, end) in [(f64::NAN, f64::NAN), (500.0, f64::NAN), (1000.0, 500.0), (500.0, 500.0), (0.0, f64::INFINITY)] {
        player.scheduler.set_loop(500.0, 1000.0);
        player.scheduler.set_loop(start, end);
        assert_eq!(player.scheduler.loop_region(), None, "{start}..{end}");
    }

    // The same through the WebAssembly interface.
    let handle = midi_core::mc_new();
    unsafe {
        midi_core::mc_set_loop(handle, 500.0, 1000.0);
        assert_eq!((*handle).scheduler.loop_region(), Some((500.0, 1000.0)));
        midi_core::mc_set_loop(handle, f64::NAN, f64::NAN);
        assert_eq!((*handle).scheduler.loop_region(), None);
        midi_core::mc_drop(handle);
    }
}

#[test]
fn restarts_a_loop_region_from_its_start() {
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 900.0, 990.0], 0.0);
    // The clock went back to the start of the region, a little late: the downbeat there survives.
    player.advance(505.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);
    // And on time: an event exactly at the start fires on the frame of the wrap.
    run(&mut player, &[900.0, 990.0], 0.0);
    player.advance(500.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);

    // With a region, the top of the piece is no longer where a lap starts: going back there is
    // a jump like any other, which replays nothing.
    player.advance(5.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    player.advance(60.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(OFF, 36, 50.0)]);

    // Neither is a jump back that lands further into the region than a frame can be late.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1500.0);
    run(&mut player, &[0.0, 400.0, 800.0, 1200.0, 1450.0], 0.0);
    player.advance(1100.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    player.advance(1210.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(OFF, 60, 1200.0)]);

    // Without the region the loop is the whole piece again, and its start is 0.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.set_loop(f64::NAN, f64::NAN);
    run(&mut player, &[0.0, 400.0, 500.0, 900.0, 990.0], 0.0);
    player.advance(505.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    player.advance(5.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 36, 0.0)]);
}

#[test]
fn plays_out_a_loop_region_up_to_its_end() {
    // The frame at 990 left the snare and the pad held. The snare ends on the line and ends;
    // the kick that starts on the line is not part of this lap; the pad is cut by the wrap.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 900.0, 990.0], 0.0);
    assert_eq!(player.scheduler.active_notes(), vec![38, 60]);
    let version = player.scheduler.held_version;
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    assert_eq!(player.advance(503.0, 0.0, true, true), 10.0);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0), (ON, 38, 500.0)]);
    assert_eq!(player.scheduler.active_notes(), vec![38]);
    assert!(!player.scheduler.is_note_on(60, None));
    assert_ne!(player.scheduler.held_version, version);
    // Nothing of it comes again in the lap that follows.
    assert_eq!(run(&mut player, &[700.0, 950.0], 0.0), vec![(ON, 60, 900.0)]);

    // What a slow last frame had not reached yet comes first, in order.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 880.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    assert_eq!(player.advance(500.0, 0.0, true, true), 120.0);
    assert_eq!(fired(&player), vec![(ON, 60, 900.0), (OFF, 38, 1000.0), (ON, 38, 500.0)]);

    // A region may end beyond the last event: all of the piece is played out, and the lap
    // starts with whatever sits at the start of the region.
    let mut player = phrase();
    player.scheduler.set_loop(1000.0, 2000.0);
    run(&mut player, &[0.0, 400.0, 800.0, 1200.0, 1520.0], 0.0);
    player.scheduler.play_out(&player.timeline, 2000.0, 0.0);
    assert_eq!(player.advance(1004.0, 0.0, true, true), 480.0);
    assert_eq!(fired(&player), vec![(OFF, 38, 1550.0), (OFF, 38, 1000.0), (ON, 36, 1000.0)]);

    // After a stall there is nothing to play out, as at the end of the piece: what lay between
    // 900 and the end is skipped, and the lap starts as usual.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1500.0);
    run(&mut player, &[0.0, 400.0, 800.0, 900.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1500.0, 0.0);
    assert_eq!(player.advance(520.0, 0.0, true, true), 0.0);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);
}

#[test]
fn plays_out_everything_when_the_clock_does_not_go_round() {
    // The piece itself still ends as before, region or not.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    for ms in [0.0, 400.0, 800.0, 1200.0, 1540.0] {
        player.advance(ms, 0.0, true, false);
    }
    player.scheduler.play_out(&player.timeline, 1550.0, 0.0);
    assert_eq!(player.advance(1550.0, 0.0, false, false), 10.0);
    assert_eq!(fired(&player), vec![(OFF, 38, 1550.0)]);
    assert!(player.scheduler.active_notes().is_empty());

    // A clock that stops on the line instead of starting over (the loop was switched off)
    // ends there with everything on it, in the order of the timeline, and none of it twice.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 900.0, 990.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    assert_eq!(player.advance(1000.0, 0.0, false, false), 10.0);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0), (ON, 36, 1000.0)]);
    assert_eq!(player.scheduler.active_notes(), vec![36, 60]);
    player.advance(1060.0, 0.0, true, false);
    assert_eq!(fired(&player), vec![(OFF, 36, 1050.0)]);
}

#[test]
fn keeps_a_look_ahead_offset_inside_the_loop_region() {
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.resync(&player.timeline, 0.0, 100.0);
    let before = run(&mut player, &[0.0, 400.0, 800.0, 899.0], 100.0);
    assert_eq!(before.last(), Some(&(ON, 60, 900.0)));
    // 100 ms ahead of 900 and of 950 lie the end of the snare, the kick and its end. They are
    // on or beyond the line, so none of them is delivered early.
    assert_eq!(run(&mut player, &[900.0, 950.0], 100.0), vec![]);
    // The wrap ends the snare, and gives the new lap its downbeat although the look-ahead is
    // already past it.
    player.scheduler.play_out(&player.timeline, 1000.0, 100.0);
    assert_eq!(player.advance(504.0, 100.0, true, true), 50.0);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0), (ON, 38, 500.0)]);

    // A clock that counts in seconds can land a hair before the start. That is still the wrap.
    assert_eq!(run(&mut player, &[800.0, 950.0], 100.0), vec![(ON, 60, 900.0)]);
    player.advance(499.999_999_9, 100.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);

    // The region only matters while looping: without it the offset reaches across the line.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.resync(&player.timeline, 0.0, 100.0);
    for ms in [0.0, 400.0, 800.0, 899.0] {
        player.advance(ms, 100.0, true, false);
    }
    player.advance(900.0, 100.0, true, false);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0), (ON, 36, 1000.0)]);
}

#[test]
fn keeps_a_delaying_offset_inside_the_loop_region() {
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.resync(&player.timeline, 0.0, -48.0);
    let before = run(&mut player, &[0.0, 400.0, 800.0, 940.0], -48.0);
    assert_eq!(before.last(), Some(&(ON, 38, 500.0)));
    // The pad at 900 is still 8 ms away when the clock reaches the end: it is not lost, and
    // the snare ends. The kick on the line stays out.
    player.scheduler.play_out(&player.timeline, 1000.0, -48.0);
    assert_eq!(player.advance(502.0, -48.0, true, true), 60.0);
    assert_eq!(fired(&player), vec![(ON, 60, 900.0), (OFF, 38, 1000.0)]);
    assert!(player.scheduler.active_notes().is_empty());
    // The lap continues at the first event of the region. The hat that lies before it, which
    // the delay would otherwise still reach, is not part of the loop.
    assert_eq!(run(&mut player, &[540.0], -48.0), vec![]);
    assert_eq!(run(&mut player, &[550.0], -48.0), vec![(ON, 38, 500.0)]);
    assert_eq!(player.scheduler.active_notes(), vec![38]);
}

#[test]
fn plays_on_when_nobody_moves_the_clock_at_the_end_of_the_region() {
    // A clock the player cannot move (or does not) runs past the end. From there on events are
    // due as usual, including the ones the look-ahead was kept from.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.resync(&player.timeline, 0.0, 100.0);
    run(&mut player, &[0.0, 400.0, 800.0, 950.0], 100.0);
    assert_eq!(run(&mut player, &[1000.0], 100.0), vec![(OFF, 38, 1000.0), (ON, 36, 1000.0), (OFF, 36, 1050.0)]);
    assert_eq!(run(&mut player, &[1150.0], 100.0), vec![(OFF, 60, 1200.0)]);
}

#[test]
fn keeps_the_look_ahead_window_when_playback_is_sent_to_the_start_of_the_region() {
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    player.scheduler.resync(&player.timeline, 500.0, 100.0);
    assert_eq!(run(&mut player, &[500.0], 100.0), vec![(ON, 38, 500.0)]);

    // Anywhere else, and without a region, what the look-ahead has passed is skipped as before.
    let mut player = phrase();
    player.scheduler.resync(&player.timeline, 500.0, 100.0);
    assert_eq!(run(&mut player, &[500.0, 700.0], 100.0), vec![]);
}

#[test]
fn waits_out_a_smaller_offset_without_playing_anything_twice() {
    let held = |player: &Player| player.scheduler.active_notes();

    // Looping with 60 ms of look-ahead, 460 ms into the lap: the music is at 520, the snare is down.
    let mut player = beat();
    player.scheduler.resync(&player.timeline, 0.0, 60.0);
    let mut seen = Vec::new();
    for ms in [0.0, 200.0, 460.0] {
        player.advance(ms, 60.0, true, true);
        seen.extend(fired_times(&player));
    }
    assert_eq!(seen, vec![0.0, 50.0, 500.0]);
    assert_eq!(held(&player), vec![38]);
    let version = player.scheduler.held_version;
    // The offset goes down to 20, which puts the music back at 496. That is not the clock
    // going back: nothing since the start of the lap plays again, and the snare stays down.
    player.scheduler.shift_offset(-40.0);
    player.advance(476.0, 20.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    assert_eq!(held(&player), vec![38]);
    assert_eq!(player.scheduler.held_version, version);
    // Nor is the snare struck again when the music gets back to 500: only its end is left.
    assert_eq!(player.advance(540.0, 20.0, true, true), 64.0);
    assert_eq!(fired_times(&player), vec![550.0]);

    // Looking further ahead needs no telling: the next frame plays what that passes over.
    player.scheduler.shift_offset(100.0);
    player.advance(900.0, 120.0, true, true);
    assert_eq!(fired_times(&player), vec![1000.0]);
    assert_eq!(held(&player), vec![36]);

    // A change larger than the catch-up limit is a jump like any other: held notes are let go,
    // and playback goes on from where the music now is.
    player.scheduler.shift_offset(-600.0);
    player.advance(916.0, -480.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    assert!(held(&player).is_empty());
    player.advance(990.0, -480.0, true, true);
    assert_eq!(fired_times(&player), vec![500.0]);

    // Such a jump early in a lap is still no lap: the clock did not go back.
    let mut player = beat();
    player.scheduler.resync(&player.timeline, 0.0, 600.0);
    player.advance(100.0, 600.0, true, true);
    assert_eq!(fired_times(&player), vec![0.0, 50.0, 500.0, 550.0]);
    player.scheduler.shift_offset(-600.0);
    player.advance(116.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    player.advance(132.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());

    // The same through the WebAssembly interface.
    let handle = midi_core::mc_new();
    unsafe {
        midi_core::mc_begin_events(handle);
        midi_core::mc_push_event(handle, 0.0, 0, 0, 36, 100, f64::NAN, -1);
        midi_core::mc_push_event(handle, 500.0, 0, 0, 38, 100, f64::NAN, -1);
        midi_core::mc_finish_events(handle);
        midi_core::mc_resync(handle, 0.0, 60.0);
        midi_core::mc_advance(handle, 0.0, 60.0, 1, 1);
        midi_core::mc_advance(handle, 460.0, 60.0, 1, 1);
        assert_eq!(midi_core::mc_cursor(handle), 2);
        midi_core::mc_shift_offset(handle, -40.0);
        midi_core::mc_advance(handle, 476.0, 20.0, 1, 1);
        assert_eq!(midi_core::mc_fired_len(handle), 0);
        assert_eq!(midi_core::mc_cursor(handle), 2);
        assert_eq!(midi_core::mc_is_note_on(handle, 38, -1), 1);
        midi_core::mc_drop(handle);
    }
}

#[test]
fn starts_a_lap_when_told_that_the_clock_was_turned_round() {
    // A clock that was stopped just past the end of the region, before a frame saw it get
    // there. The frame that notices plays the lap out, puts the clock back and says so; it is
    // not running, and yet the lap starts: its first events wait for playback to go on.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 900.0, 990.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.scheduler.turn();
    player.advance(504.0, 0.0, false, true);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0)]);
    assert!(player.scheduler.active_notes().is_empty());
    assert_eq!(player.timeline.events[player.scheduler.cursor()].time, 500.0);
    player.advance(504.0, 0.0, false, true);
    assert!(player.scheduler.fired.is_empty());
    player.advance(520.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);
    // It was said for one frame only.
    player.advance(540.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());

    // A stall from before the region to past its end. There is nothing to play out, and the
    // clock lands ahead of where the stall began: playback carrying on, by the numbers, but a
    // lap all the same.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 100.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.scheduler.turn();
    player.advance(650.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);
    // Not told, the same frame is a jump, which skips what lies before where it lands.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 100.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.advance(650.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());

    // The same when the clock lands no further on than a frame may be late: it is a lap, and
    // not playback carrying on through the hat that lies before the region.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 100.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.scheduler.turn();
    assert_eq!(player.advance(550.0, 0.0, true, true), 0.0);
    assert_eq!(fired(&player), vec![(ON, 38, 500.0)]);

    // A caller that plays the lap out and says nothing more is understood as before: a clock
    // that stands before the end it was just played out to has gone back, also when that is
    // further on than the frame before.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 510.0], 0.0);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.advance(520.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(ON, 60, 900.0), (OFF, 38, 1000.0), (ON, 38, 500.0)]);

    // Landing further into the lap than a frame may be late is a jump, turned or not.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1500.0);
    run(&mut player, &[0.0, 100.0], 0.0);
    player.scheduler.turn();
    player.advance(1100.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());
    assert_eq!(player.timeline.events[player.scheduler.cursor()].time, 1200.0);

    // A seek in between takes the word back: playback goes on from where it was sent.
    let mut player = phrase();
    player.scheduler.set_loop(500.0, 1000.0);
    run(&mut player, &[0.0, 400.0, 500.0, 600.0], 0.0);
    player.scheduler.turn();
    player.scheduler.resync(&player.timeline, 600.0, 0.0);
    player.advance(610.0, 0.0, true, true);
    assert!(player.scheduler.fired.is_empty());

    // The same through the WebAssembly interface.
    let handle = midi_core::mc_new();
    unsafe {
        midi_core::mc_begin_events(handle);
        midi_core::mc_push_event(handle, 500.0, 0, 0, 38, 100, f64::NAN, -1);
        midi_core::mc_finish_events(handle);
        midi_core::mc_set_loop(handle, 500.0, 1000.0);
        midi_core::mc_resync(handle, 0.0, 0.0);
        midi_core::mc_advance(handle, 100.0, 0.0, 1, 1);
        midi_core::mc_play_out(handle, 1000.0, 0.0);
        midi_core::mc_turn(handle);
        midi_core::mc_advance(handle, 650.0, 0.0, 1, 1);
        assert_eq!(midi_core::mc_fired_len(handle), 1);
        midi_core::mc_drop(handle);
    }
}

#[test]
fn reports_how_far_it_has_delivered() {
    let mut player = phrase();
    assert_eq!(player.scheduler.cursor(), 0);
    player.advance(0.0, 0.0, true, false);
    assert_eq!(player.scheduler.cursor(), 1);
    player.advance(480.0, 0.0, true, false);
    assert_eq!(player.scheduler.cursor(), 3);
    // A seek passes what lies before it; an event exactly there is still to come.
    player.scheduler.resync(&player.timeline, 900.0, 0.0);
    assert_eq!(player.scheduler.cursor(), 5);
    assert_eq!(player.timeline.events[5].time, 900.0);
    // Nothing is delivered while paused, so nothing is passed either.
    player.advance(900.0, 0.0, false, false);
    assert_eq!(player.scheduler.cursor(), 5);

    // Round a loop region: the snare's end on the line is delivered without being passed, and
    // the new lap continues after the snare at the start of the region.
    player.scheduler.set_loop(500.0, 1000.0);
    player.advance(990.0, 0.0, true, true);
    assert_eq!(player.scheduler.cursor(), 6);
    player.scheduler.play_out(&player.timeline, 1000.0, 0.0);
    player.advance(500.0, 0.0, true, true);
    assert_eq!(fired(&player), vec![(OFF, 38, 1000.0), (ON, 38, 500.0)]);
    assert_eq!(player.scheduler.cursor(), 5);

    // A new timeline starts from the top.
    player.set_timeline(Timeline::default());
    assert_eq!(player.scheduler.cursor(), 0);

    // The same through the WebAssembly interface.
    let handle = midi_core::mc_new();
    unsafe {
        midi_core::mc_begin_events(handle);
        midi_core::mc_push_event(handle, 0.0, 0, 0, 36, 100, 50.0, -1);
        midi_core::mc_push_event(handle, 500.0, 0, 0, 38, 100, f64::NAN, -1);
        midi_core::mc_finish_events(handle);
        assert_eq!(midi_core::mc_cursor(handle), 0);
        midi_core::mc_advance(handle, 100.0, 0.0, 1, 0);
        assert_eq!(midi_core::mc_cursor(handle), 2);
        midi_core::mc_drop(handle);
    }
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
fn keeps_live_events_when_the_timeline_is_replaced() {
    // A key pressed while a file was loading is still a key pressed.
    let mut player = beat();
    player.scheduler.push_live(Event::note(Kind::NoteOn, 0.0, 0, 60, 100));
    player.scheduler.push_live(Event::note(Kind::NoteOff, 0.0, 0, 60, 0));
    player.set_timeline(Timeline::from_events(vec![Event::note(Kind::NoteOn, 0.0, 0, 36, 100)]));
    player.scheduler.resync(&player.timeline, 0.0, 0.0);
    player.advance(1.0, 0.0, true, false);
    assert_eq!(player.scheduler.fired, vec![0, 1, 2]);
    assert_eq!(player.scheduler.live.iter().map(|event| (event.kind, event.a)).collect::<Vec<_>>(), vec![(ON, 60), (OFF, 60)]);

    // They go when the player is let go of, which says so itself.
    player.scheduler.push_live(Event::note(Kind::NoteOn, 0.0, 0, 62, 100));
    player.set_timeline(Timeline::default());
    player.scheduler.drop_live();
    player.advance(2.0, 0.0, true, false);
    assert!(player.scheduler.fired.is_empty());
    assert!(player.scheduler.live.is_empty());

    // The same through the WebAssembly interface.
    let handle = midi_core::mc_new();
    unsafe {
        midi_core::mc_push_live(handle, 0, 0, 60, 100);
        midi_core::mc_clear(handle);
        midi_core::mc_advance(handle, 0.0, 0.0, 1, 0);
        assert_eq!(midi_core::mc_live_len(handle), 1);
        midi_core::mc_push_live(handle, 0, 0, 60, 100);
        midi_core::mc_clear(handle);
        midi_core::mc_drop_live(handle);
        midi_core::mc_advance(handle, 16.0, 0.0, 1, 0);
        assert_eq!(midi_core::mc_live_len(handle), 0);
        midi_core::mc_drop(handle);
    }
}

#[test]
fn leaves_the_last_frame_readable_when_the_timeline_is_replaced() {
    // The timeline may be removed from inside a callback of a frame, while the rest of that
    // frame is still being handed out: what the frame reached has to stay where it is.
    let mut player = beat();
    let kick = player.scheduler.add_filter(Filter::default().kind(Kind::NoteOn).note(36));
    let any = player.scheduler.add_filter(Filter::default());
    player.scheduler.push_live(Event::note(Kind::NoteOn, 0.0, 0, 72, 100));
    player.advance(0.0, 0.0, true, false);
    let count = player.timeline.events.len() as u32;
    assert_eq!(player.scheduler.fired, vec![0, count]);
    player.set_timeline(Timeline::default());
    assert_eq!(player.scheduler.fired, vec![0, count]);
    assert_eq!(player.scheduler.matches(kick), &[0]);
    assert_eq!(player.scheduler.matches(any), &[0, count]);
    assert_eq!(player.scheduler.live.len(), 1);
    // Until the next frame, which has nothing to do with the old timeline.
    player.advance(16.0, 0.0, true, false);
    assert!(player.scheduler.fired.is_empty());
    assert!(player.scheduler.matches(any).is_empty());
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
