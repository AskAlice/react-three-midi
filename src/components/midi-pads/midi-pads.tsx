import { Component, Element, h, Host, Prop, State, Watch } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { findPlayer, parsePads, playerStore, reportMissingPlayer, type Pad } from '../../utils/player';

/**
 * One pad per note: it lights up while the note sounds, counts how often it was played, and
 * plays the note itself when pressed.
 */
@Component({ tag: 'midi-pads', styleUrl: 'midi-pads.css', shadow: true })
export class MidiPads {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** The pads, as `"Kick:36, Snare:40"`. Notes may be numbers, pitches (C2) or drum names (kick). */
  @Prop() notes = 'Kick:kick, Snare:snare';
  @State() pads: Pad[] = [];
  @State() hits: Record<number, number> = {};

  private midi?: MidiPlayer;
  private store?: ReturnType<typeof playerStore>;
  private off?: () => void;
  private run = 0;
  /** The `notes` value the pads and their counts belong to. */
  private counted?: string;
  /** Notes this element is holding down, as opposed to notes the song is playing. */
  private readonly pressed = new Set<number>();

  // Runs on every connect, so the element still works after being moved in the document.
  // Nothing waits for it: <midi-player> only finishes loading once its children have, so a
  // child that made its own load wait for the player would wait forever.
  connectedCallback(): void {
    const run = ++this.run;
    findPlayer(this.host, this.player).then((midi) => {
      if (run !== this.run) return;
      this.midi = midi;
      this.store = playerStore(midi);
      this.follow();
    }, reportMissingPlayer);
  }

  disconnectedCallback(): void {
    this.run++;
    for (const note of [...this.pressed]) this.release(note);
    this.off?.();
    this.off = undefined;
  }

  @Watch('notes')
  follow(): void {
    if (!this.midi) return;
    this.off?.();
    // The counts start over for a new set of pads, not when the element is merely moved.
    if (this.counted !== this.notes) {
      this.counted = this.notes;
      this.pads = parsePads(this.notes);
      this.hits = {};
    }
    this.off = this.midi.on({ note: this.pads.map((pad) => pad.note) }, ({ events }) => {
      const hits = { ...this.hits };
      for (const event of events) hits[event.note as number] = (hits[event.note as number] ?? 0) + 1;
      this.hits = hits;
    });
  }

  private press(note: number): void {
    if (!this.midi) return;
    this.pressed.add(note);
    this.midi.trigger({ type: 'noteOn', note });
  }

  /** Ends a note this element started. The pointer merely passing over a pad ends nothing. */
  private release(note: number): void {
    if (this.pressed.delete(note)) this.midi?.trigger({ type: 'noteOff', note });
  }

  render() {
    const active = this.store?.state.activeNotes ?? [];
    return (
      <Host>
        {this.pads.map((pad) => {
          const count = this.hits[pad.note] ?? 0;
          return (
            <button
              type="button"
              class={{ pad: true, lit: active.includes(pad.note) }}
              style={{ '--pad-color': pad.color }}
              aria-label={`${pad.name}, played ${count} times. Press to play it yourself.`}
              onPointerDown={() => this.press(pad.note)}
              onPointerUp={() => this.release(pad.note)}
              onPointerLeave={() => this.release(pad.note)}
              onPointerCancel={() => this.release(pad.note)}
            >
              <span class="pad-name">{pad.name}</span>
              <span class="pad-count">{count}</span>
            </button>
          );
        })}
      </Host>
    );
  }
}
