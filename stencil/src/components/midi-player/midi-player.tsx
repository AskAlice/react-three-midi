import { Component, Element, Event, EventEmitter, Method, Prop, Watch } from '@stencil/core';
import {
  createMidiPlayer,
  type MidiBeat,
  type MidiEvent,
  type MidiEventInput,
  // Under another name: in the generated types, `MidiPlayer` is this element's own interface,
  // and a method declared to return that name would be typed as returning the element.
  type MidiPlayer as Player,
  type MidiPlayerState,
  type NoteSpec,
} from '../../midi';
import { playersChanged } from '../../utils/link';
import { parkPlayerStore, unparkPlayerStore } from '../../utils/store';
import { reloadPlan, type Reloaded } from '../shared';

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
  /** Start again from the top when the end is reached, or from `loop-start` when `loop-end` is set. */
  @Prop() loop = false;
  /** Start of the loop region in milliseconds. Only used together with `loop-end`; 0 when left out. */
  @Prop({ mutable: true }) loopStart?: number;
  /**
   * End of the loop region in milliseconds: while `loop` is on, playback goes round between
   * `loop-start` and here instead of through the whole piece. It may lie beyond the last note.
   */
  @Prop({ mutable: true }) loopEnd?: number;
  /**
   * Try to start as soon as the sources are loaded: when the element appears, and again when
   * `midi` or `audio` is changed to another URL. A new `bpm` alone leaves a paused player paused.
   * Browsers may refuse without a click.
   */
  @Prop() autoplay = false;

  /** Fires whenever the player state changes (playing, duration, status, error...). */
  @Event() midiState!: EventEmitter<MidiPlayerState>;
  /** Fires for every noteOn and noteOff, from the file or from a live input. */
  @Event() midiNote!: EventEmitter<MidiEvent>;
  /** Fires on every beat while a tempo is known: from the MIDI, or from `bpm` with audio alone. */
  @Event() midiBeat!: EventEmitter<MidiBeat>;

  private readonly player = createMidiPlayer();
  private offs: Array<() => void> = [];
  private changed = new Set<Reloaded>();
  private regionPending = false;
  /** Nothing has been loaded yet since the element entered the document. */
  private fresh = true;
  /** Counts the loads, and the times the element left the document, so that an old load can tell it is one. */
  private loads = 0;
  /** A load that `autoplay` applies to is on its way. */
  private starting = false;

  /** The player itself (a `MidiPlayer`, as `createMidiPlayer()` returns), for subscribing to events from a script. */
  @Method() async getPlayer(): Promise<Player> {
    return this.player;
  }

  /** Starts playback. Resolves to false when the browser refused to without a click. */
  @Method() async play(): Promise<boolean> {
    return this.player.play();
  }

  /** Stops the clock where it is. */
  @Method() async pause(): Promise<void> {
    this.player.pause();
  }

  /** Plays when paused, pauses when playing. */
  @Method() async toggle(): Promise<boolean> {
    return this.player.toggle();
  }

  /** Pauses and goes back to the start. */
  @Method() async stop(): Promise<void> {
    this.player.stop();
  }

  /** Jumps to a position in milliseconds. */
  @Method() async seek(ms: number): Promise<void> {
    this.player.seek(ms);
  }

  /**
   * Loops between two times in milliseconds while `loop` is on, like the `loop-start` and
   * `loop-end` attributes. Rejects with a RangeError unless 0 <= start < end.
   */
  @Method() async setLoopRegion(start: number, end: number): Promise<void> {
    this.player.setLoopRegion(start, end);
    // Kept in the properties too, so that a later change of one of them starts from here.
    this.loopStart = start;
    this.loopEnd = end;
  }

  /** Goes back to looping the whole piece. */
  @Method() async clearLoopRegion(): Promise<void> {
    this.player.clearLoopRegion();
    this.loopStart = undefined;
    this.loopEnd = undefined;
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
      this.player.onBeat((beat) => this.midiBeat.emit(beat)),
    ];
    this.applyOffset();
    this.applyLoop();
    this.applyRegion();
    this.fresh = true;
    // A tempo alone is worth loading: with audio only, it is what the beats are counted by.
    if (this.midi || this.bpm != null) this.reload('midi');
    if (this.audio) this.reload('audio');
    // Elements that point here with a selector may have been waiting for this player.
    playersChanged();
  }

  disconnectedCallback(): void {
    for (const off of this.offs) off();
    this.offs = [];
    // A load that is still on its way must not start anything when it arrives.
    this.loads++;
    this.starting = false;
    // Elements that point here with a selector let go now, before the player is emptied: what
    // they hold down is ended on this player, and not carried over to the one that comes next.
    playersChanged();
    // Disposed before the store is parked, so that the last thing the store hears is the player
    // at rest. The other way round, whatever still shows the store would say "playing" for good.
    this.player.dispose();
    parkPlayerStore(this.player);
  }

  // One watcher for each: a script may have set the other on the player itself (`player.loop`,
  // `player.offset`), and a change of this attribute is no reason to put that back.
  @Watch('offset')
  applyOffset(): void {
    this.player.offset = Number(this.offset) || 0;
  }

  @Watch('loop')
  applyLoop(): void {
    this.player.loop = this.loop;
  }

  // Both ends usually change in the same turn. Waiting for the turn to finish keeps a start
  // that has moved from being judged against the end it is about to leave behind.
  @Watch('loopStart')
  @Watch('loopEnd')
  regionChanged(): void {
    if (this.regionPending) return;
    this.regionPending = true;
    queueMicrotask(() => {
      this.regionPending = false;
      this.applyRegion();
    });
  }

  private applyRegion(): void {
    // A removed attribute arrives as null.
    const end = this.loopEnd as number | null | undefined;
    if (end === undefined || end === null) {
      this.player.clearLoopRegion();
      return;
    }
    try {
      this.player.setLoopRegion(Number(this.loopStart ?? 0), Number(end));
    } catch (error) {
      // An attribute cannot throw at whoever wrote it, so say it where they will look.
      this.player.clearLoopRegion();
      console.error('<midi-player> loop-start / loop-end:', error);
    }
  }

  @Watch('midi')
  @Watch('audio')
  @Watch('bpm')
  sourceChanged(_value: unknown, _previous: unknown, name: string): void {
    this.reload(name as Reloaded);
  }

  /**
   * Loads what changed and leaves the rest alone, so a new tempo does not restart the audio.
   * Attributes set in the same turn are loaded together.
   */
  private reload(what: Reloaded): void {
    const first = this.changed.size === 0;
    this.changed.add(what);
    if (!first) return;
    queueMicrotask(() => {
      const changed = this.changed;
      this.changed = new Set();
      if (!this.offs.length) return; // removed from the document in the meantime
      const { sources, play } = reloadPlan(changed, this.fresh, {
        midi: this.midi,
        audio: this.audio,
        bpm: this.bpm,
        autoplay: this.autoplay,
      });
      this.fresh = false;
      if (play) this.starting = true;
      const load = ++this.loads;
      this.player
        .load(sources)
        .then(() => {
          // Only the newest load starts the music, and only while the element is in the document:
          // an older one resolves too, when it is overtaken or the player is disposed, and
          // starting the player then would run its clock with nothing loaded, for good.
          if (load !== this.loads || !this.starting) return;
          this.starting = false;
          return this.player.play();
        })
        .catch(() => {
          // Reported through player state, which <midi-gate> and the midiState event expose.
          if (load === this.loads) this.starting = false;
        });
    });
  }
}
