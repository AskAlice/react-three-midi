import { noteNumber, type MidiPlayer } from '../midi';

export { playerStore } from './store';

/**
 * The player a component should follow: the nearest `<midi-player>` ancestor, or the one a CSS
 * selector points at (the `player` attribute of every component).
 */
export async function findPlayer(host: HTMLElement, selector?: string): Promise<MidiPlayer> {
  const element = (selector ? document.querySelector(selector) : host.closest('midi-player')) as (HTMLElement & { getPlayer(): Promise<MidiPlayer> }) | null;
  if (!element) {
    throw new Error(
      `<${host.localName}> needs a <midi-player>: put it inside one, or set its "player" attribute to a CSS selector that finds one.`,
    );
  }
  await customElements.whenDefined('midi-player');
  return element.getPlayer();
}

/** For components that look for their player without blocking their own load. */
export function reportMissingPlayer(error: unknown): void {
  console.error(error);
}

export interface Pad {
  name: string;
  note: number;
  color: string;
}

const COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff', '#ff8a5c', '#7be0ff'];

/**
 * Reads a pad list such as `"Kick:36, Snare:40, Tom:41:#3ee6d0"`: a name, a note (a number,
 * a pitch like C2 or a drum name like kick) and optionally a colour.
 */
export function parsePads(spec: string): Pad[] {
  return spec
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const [name, note = name, color] = part.split(':').map((piece) => piece.trim());
      return { name, note: noteNumber(/^\d+$/.test(note) ? Number(note) : note), color: color || COLORS[index % COLORS.length] };
    });
}

export function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
