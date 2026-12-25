import { Component, Element, Event, EventEmitter, Method, Prop, Watch } from '@stencil/core';
import {
  createMidiPlayer,
  type MidiEvent,
  type MidiEventInput,
  type MidiPlayer,
  type MidiPlayerState,
  type MidiSources,
  type NoteSpec,
} from '../../midi';
import { parkPlayerStore, unparkPlayerStore } from '../../utils/store';

/**
 * Owns one player: loads a MIDI file and its audio, keeps them in sync, and makes the player
 * available to the components inside it. It renders nothing of its own.
 *
 * ```html
 * <midi-player midi="drums.mid" audio="song.mp3" bpm="174">
 *   <midi-transport></midi-transport>
 * </midi-player>
 * ```
 */
@Component({ tag: 'midi-player', shadow: false })
export class MidiPlayerComponent {
  @Element() host!: HTMLElement;

  /** URL of a Standard MIDI File. */
  @Prop() midi?: string;
  /** URL of the audio the MIDI belongs to. Without it the player keeps time itself. */
  @Prop() audio?: string;
  /** Play the file at this constant tempo and ignore the tempo inside it. */
  @Prop() bpm?: number;
  /** Milliseconds added to the clock before events are looked up; negative delays them. */
  @Prop() offset = 0;
  /** Start again from the top when the end is reached. */
  @Prop() loop = false;
  /** Try to start as soon as the sources are loaded. Browsers may refuse without a click. */
  @Prop() autoplay = false;

  /** Fires whenever the player state changes (playing, duration, status, error...). */
  @Event() midiState!: EventEmitter<MidiPlayerState>;
  /** Fires for every noteOn and noteOff, from the file or from a live input. */
  @Event() midiNote!: EventEmitter<MidiEvent>;

  private readonly player = createMidiPlayer();
  private offs: Array<() => void> = [];
  private changed = new Set<'midi' | 'audio'>();

  /** The player itself, for subscribing to events from a script. */
  @Method() async getPlayer(): Promise<MidiPlayer> {
    return this.player;
  }

  @Method() async play(): Promise<boolean> {
    return this.player.play();
  }

  @Method() async pause(): Promise<void> {
    this.player.pause();
  }

  @Method() async toggle(): Promise<boolean> {
    return this.player.toggle();
  }

  /** Jumps to a position in milliseconds. */
  @Method() async seek(ms: number): Promise<void> {
    this.player.seek(ms);
  }

  /** Injects an event as if it had just been played. */
  @Method() async trigger(event: MidiEventInput | NoteSpec): Promise<void> {
    this.player.trigger(event);
  }

  connectedCallback(): void {
    if (this.offs.length) return;
    unparkPlayerStore(this.player);
    this.offs = [
      this.player.subscribe((state) => this.midiState.emit(state)),
      this.player.on({ type: ['noteOn', 'noteOff'] }, ({ events }) => {
        for (const event of events) this.midiNote.emit(event);
      }),
    ];
    this.applySettings();
    if (this.midi) this.reload('midi');
    if (this.audio) this.reload('audio');
  }

  disconnectedCallback(): void {
    for (const off of this.offs) off();
    this.offs = [];
    parkPlayerStore(this.player);
    this.player.dispose();
  }

  @Watch('offset')
  @Watch('loop')
  applySettings(): void {
    this.player.offset = Number(this.offset) || 0;
    this.player.loop = this.loop;
  }

  @Watch('midi')
  @Watch('audio')
  @Watch('bpm')
  sourceChanged(_value: unknown, _previous: unknown, name: string): void {
    this.reload(name === 'audio' ? 'audio' : 'midi');
  }

  /**
   * Loads what changed and leaves the rest alone, so a new tempo does not restart the audio.
   * Attributes set in the same turn are loaded together.
   */
  private reload(what: 'midi' | 'audio'): void {
    const first = this.changed.size === 0;
    this.changed.add(what);
    if (!first) return;
    queueMicrotask(() => {
      const changed = this.changed;
      this.changed = new Set();
      if (!this.offs.length) return; // removed from the document in the meantime
      const sources: MidiSources = {};
      if (changed.has('midi')) {
        sources.midi = this.midi || null;
        sources.bpm = this.bpm ?? null;
      }
      if (changed.has('audio')) sources.audio = this.audio || null;
      this.player
        .load(sources)
        .then(() => {
          if (this.autoplay) return this.player.play();
        })
        .catch(() => {
          // Reported through player state, which <midi-gate> and the midiState event expose.
        });
    });
  }
}
