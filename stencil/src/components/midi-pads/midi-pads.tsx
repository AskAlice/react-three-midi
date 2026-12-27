import { Component, Element, h, Host, Prop, State, Watch } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { followPlayer } from '../../utils/link';
import { playerStore, type Pad } from '../../utils/player';
import { readPads } from '../shared';

/** How long a pad sounds when it was pressed by something that only says "click", such as a screen reader. */
const TAP = 160;

/**
 * One pad per note: it lights up while the note sounds, counts how often it was played, and
 * plays the note itself while it is held down, with the pointer or with Enter or Space.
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
  /** Notes this element is holding down, as opposed to notes the song is playing. */
  @State() held: number[] = [];
  /** Why the `notes` could not be read, when they could not. */
  @State() problem = '';
  /** Changes when a player has been found or lost, so that the pads are drawn from its notes and not from the last one's. */
  @State() found = 0;

  private midi?: MidiPlayer;
  private store?: ReturnType<typeof playerStore>;
  private off?: () => void;
  private unlink?: () => void;
  /** The `notes` value the pads and their counts belong to. */
  private counted?: string;
  /** Set by a key press, for telling its click from one that came without any key or pointer. */
  private keyed = false;
  private readonly taps = new Set<ReturnType<typeof setTimeout>>();
  /** Whether the page gave the element a role or a name of its own, which are then left alone. */
  private named?: boolean;

  // Runs on every connect, so the element still works after being moved in the document.
  // Nothing waits for it: <midi-player> only finishes loading once its children have, so a
  // child that made its own load wait for the player would wait forever.
  connectedCallback(): void {
    this.named ??= this.host.hasAttribute('role') || this.host.hasAttribute('aria-label') || this.host.hasAttribute('aria-labelledby');
    this.read();
    this.find();
  }

  disconnectedCallback(): void {
    this.unlink?.();
    this.unlink = undefined;
    this.releaseAll();
    this.off?.();
    this.off = undefined;
  }

  @Watch('player')
  find(): void {
    this.unlink?.();
    this.unlink = followPlayer(
      this.host,
      this.player,
      (midi) => {
        if (midi !== this.midi) this.releaseAll();
        this.midi = midi;
        this.store = playerStore(midi);
        this.follow();
        this.found++;
      },
      () => {
        // The notes this element holds are ended on the player they were started on.
        this.releaseAll();
        this.midi = undefined;
        this.store = undefined;
        this.follow();
        this.found++;
      },
    );
  }

  @Watch('notes')
  notesChanged(): void {
    this.read();
    this.follow();
  }

  /** Reads the pads. A list that cannot be read is reported and shown, and leaves no pads. */
  private read(): void {
    // The counts start over for a new set of pads, not when the element is merely moved.
    if (this.counted === this.notes) return;
    this.counted = this.notes;
    this.releaseAll();
    const { pads, error } = readPads(this.notes);
    if (error) console.error(`<midi-pads> cannot read notes="${this.notes}":`, error);
    this.problem = error ? error.message : '';
    this.pads = pads;
    this.hits = {};
  }

  private follow(): void {
    this.off?.();
    this.off = undefined;
    if (!this.midi || !this.pads.length) return;
    this.off = this.midi.on({ note: this.pads.map((pad) => pad.note) }, ({ events }) => {
      const hits = { ...this.hits };
      for (const event of events) hits[event.note as number] = (hits[event.note as number] ?? 0) + 1;
      this.hits = hits;
    });
  }

  private press(note: number): void {
    if (!this.midi || this.held.includes(note)) return;
    this.held = [...this.held, note];
    this.midi.trigger({ type: 'noteOn', note });
  }

  /** Ends a note this element started. The pointer merely passing over a pad ends nothing. */
  private release(note: number): void {
    if (!this.held.includes(note)) return;
    this.held = this.held.filter((other) => other !== note);
    this.midi?.trigger({ type: 'noteOff', note });
  }

  private releaseAll(): void {
    for (const tap of this.taps) clearTimeout(tap);
    this.taps.clear();
    for (const note of this.held) this.release(note);
  }

  private pointerDown(event: PointerEvent, note: number): void {
    if (event.button !== 0) return;
    // Captured, the pad hears the pointer let go wherever it has wandered to, so the note
    // cannot be left sounding.
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // A pointer that is already gone: its pointerup or pointercancel ends the note as usual.
    }
    this.press(note);
  }

  private keyDown(event: KeyboardEvent, note: number): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    this.keyed = true;
    if (!event.repeat) this.press(note);
  }

  private keyUp(event: KeyboardEvent, note: number): void {
    if (event.key === 'Enter' || event.key === ' ') this.release(note);
  }

  /** A key that is let go somewhere else must not leave its note sounding here. */
  private blur(note: number): void {
    this.keyed = false;
    this.release(note);
  }

  /**
   * Pointers and keys have played their note by the time they click. A click that comes with
   * neither is from something that can only say "activate": a screen reader, a switch, a
   * script. It gets a short note.
   */
  private click(event: MouseEvent, note: number): void {
    const keyed = this.keyed;
    this.keyed = false;
    if (event.detail !== 0 || keyed || this.held.includes(note)) return;
    this.press(note);
    const tap = setTimeout(() => {
      this.taps.delete(tap);
      this.release(note);
    }, TAP);
    this.taps.add(tap);
  }

  render() {
    const active = this.store?.state.activeNotes ?? [];
    return (
      <Host role={this.named ? undefined : 'group'} aria-label={this.named ? undefined : 'Pads'}>
        {this.problem ? (
          <p class="problem" role="alert">
            {this.problem}
          </p>
        ) : null}
        {this.pads.map((pad) => {
          const held = this.held.includes(pad.note);
          return (
            // The name is the pad's alone: a count in it would have a screen reader say the
            // name again on every hit. The counts are read out below instead.
            <button
              type="button"
              class={{ pad: true, lit: active.includes(pad.note), held }}
              style={{ '--pad-color': pad.color }}
              aria-pressed={held ? 'true' : 'false'}
              onPointerDown={(event) => this.pointerDown(event, pad.note)}
              onPointerUp={() => this.release(pad.note)}
              onPointerCancel={() => this.release(pad.note)}
              onLostPointerCapture={() => this.release(pad.note)}
              onKeyDown={(event) => this.keyDown(event, pad.note)}
              onKeyUp={(event) => this.keyUp(event, pad.note)}
              onBlur={() => this.blur(pad.note)}
              onClick={(event) => this.click(event, pad.note)}
            >
              <span class="pad-name">{pad.name}</span>
              <span class="pad-count" aria-hidden="true">
                {this.hits[pad.note] ?? 0}
              </span>
            </button>
          );
        })}
        {this.pads.length ? (
          <p class="unseen">Played so far: {this.pads.map((pad) => `${pad.name} ${this.hits[pad.note] ?? 0}`).join(', ')}.</p>
        ) : null}
      </Host>
    );
  }
}
