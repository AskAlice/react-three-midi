import type { MidiEventInput } from './types.js';

/**
 * Decodes one raw MIDI message, as delivered by Web MIDI's `midimessage` event, into an event
 * without a time. Returns null for messages that carry nothing to act on (clock, active sensing).
 */
export function decodeMidiMessage(data: ArrayLike<number> | null | undefined): MidiEventInput | null {
  if (!data || data.length === 0) return null;
  const status = data[0];
  if (status < 0x80) return null;
  if (status === 0xf0) return { type: 'sysex', data: Uint8Array.from(data).subarray(1) };
  if (status > 0xf0) return null;
  const kind = status >> 4;
  const channel = status & 0x0f;
  const a = (data[1] ?? 0) & 0x7f;
  const b = (data[2] ?? 0) & 0x7f;
  switch (kind) {
    case 0x8:
      return { type: 'noteOff', channel, note: a, velocity: b };
    case 0x9:
      return { type: b === 0 ? 'noteOff' : 'noteOn', channel, note: a, velocity: b };
    case 0xa:
      return { type: 'noteAftertouch', channel, note: a, value: b };
    case 0xb:
      return { type: 'controlChange', channel, controller: a, value: b };
    case 0xc:
      return { type: 'programChange', channel, value: a };
    case 0xd:
      return { type: 'channelAftertouch', channel, value: a };
    default:
      return { type: 'pitchBend', channel, value: ((b << 7) | a) - 8192 };
  }
}
