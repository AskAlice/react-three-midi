//! Note names: pitches like "C4" and General MIDI drum names like "kick".

/// General MIDI percussion map (channel 10), lower-cased.
const DRUMS: &[(&str, u8)] = &[
    ("kick2", 35),
    ("kick", 36),
    ("sidestick", 37),
    ("snare", 38),
    ("clap", 39),
    ("snare2", 40),
    ("lowfloortom", 41),
    ("closedhat", 42),
    ("highfloortom", 43),
    ("pedalhat", 44),
    ("lowtom", 45),
    ("openhat", 46),
    ("lowmidtom", 47),
    ("highmidtom", 48),
    ("crash", 49),
    ("hightom", 50),
    ("ride", 51),
    ("china", 52),
    ("ridebell", 53),
    ("tambourine", 54),
    ("splash", 55),
    ("cowbell", 56),
    ("crash2", 57),
    ("ride2", 59),
];

const NAMES: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

fn parse_pitch(text: &str) -> Option<u8> {
    let mut chars = text.chars();
    let semitone = match chars.next()?.to_ascii_lowercase() {
        'c' => 0,
        'd' => 2,
        'e' => 4,
        'f' => 5,
        'g' => 7,
        'a' => 9,
        'b' => 11,
        _ => return None,
    };
    let rest = chars.as_str();
    let (accidental, octave) = match rest.chars().next()? {
        '#' | '♯' => (1, &rest[rest.chars().next()?.len_utf8()..]),
        'b' | '♭' => (-1, &rest[rest.chars().next()?.len_utf8()..]),
        _ => (0, rest),
    };
    let digits = octave.strip_prefix('-').unwrap_or(octave);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    // Scientific pitch notation: C4 is middle C, note 60.
    let note = (octave.parse::<i32>().ok()? + 1) * 12 + semitone + accidental;
    u8::try_from(note).ok().filter(|note| *note <= 127)
}

/// A pitch name ("C4", "F#2", "Bb3"), a drum name ("kick") or digits ("40").
pub fn parse_note(spec: &str) -> Option<u8> {
    let text = spec.trim();
    if let Some(note) = parse_pitch(text) {
        return Some(note);
    }
    let lower = text.to_ascii_lowercase();
    if let Some(&(_, note)) = DRUMS.iter().find(|(name, _)| *name == lower) {
        return Some(note);
    }
    if !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()) {
        return text.parse::<u8>().ok().filter(|note| *note <= 127);
    }
    None
}

/// 60 -> "C4".
pub fn note_name(note: u8) -> String {
    format!("{}{}", NAMES[(note % 12) as usize], (note / 12) as i32 - 1)
}
