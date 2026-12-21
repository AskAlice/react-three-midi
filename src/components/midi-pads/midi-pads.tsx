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

  // Not awaited by Stencil on purpose: <midi-player> only finishes loading once its children
  // have, so a child that made its own load wait for the player would wait forever.
  componentWillLoad(): void {
    findPlayer(this.host, this.player).then((midi) => {
      this.midi = midi;
      this.store = playerStore(midi);
      this.follow();
    }, reportMissingPlayer);
  }

  disconnectedCallback(): void {
    this.off?.();
  }

  @Watch('notes')
  follow(): void {
    if (!this.midi) return;
    this.off?.();
    this.pads = parsePads(this.notes);
    this.hits = {};
    this.off = this.midi.on({ note: this.pads.map((pad) => pad.note) }, ({ events }) => {
      const hits = { ...this.hits };
      for (const event of events) hits[event.note as number] = (hits[event.note as number] ?? 0) + 1;
      this.hits = hits;
    });
  }

  private release(note: number): void {
    if (this.midi?.isNoteOn(note)) this.midi.trigger({ type: 'noteOff', note });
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
              onPointerDown={() => this.midi?.trigger({ type: 'noteOn', note: pad.note })}
              onPointerUp={() => this.release(pad.note)}
              onPointerLeave={() => this.release(pad.note)}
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
