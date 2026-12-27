import { AudioData, getAudioContext, getElementSource, type AnalyserOptions } from './audio';
import { MidiCore } from './core';
import { createEnvelope } from './envelope';
import { compileFilter, parseNote, type CompiledFilter, type MidiFilter } from './filter';
import { cachedMatcher } from './match';
import { createScope, type MidiScope, type MidiScopeOptions } from './scope';
import { loadSource, resolveSource, toRaw, type MidiLoadable } from './sources';
import { createTempoMap, type MidiBeat, type MusicalTime, type TempoMap } from './tempo';
import type { MidiEvent, MidiEventInput, MidiFrame, MidiTick, MidiTimeline, MidiUpcoming, NoteSpec } from './types';

/** A URL, a Blob / File, or an `<audio>` / `<video>` element you already have. */
export type AudioSource = string | URL | Blob | HTMLMediaElement;

export interface MidiSources {
  /** `null` unloads the current timeline, `undefined` leaves it alone. */
  midi?: MidiLoadable | null;
  /** `null` detaches the current audio, `undefined` leaves it alone. */
  audio?: AudioSource | null;
  /**
   * Play SMF bytes at this constant tempo and ignore the tempo events in the file. The value is
   * remembered for later loads; `null` goes back to the file's own tempo. It is also the tempo
   * of the bars and beats when nothing loaded says one: audio alone, or hand-written events.
   */
  bpm?: number | null;
}

export interface MidiPlayerOptions extends MidiSources {
  /**
   * Milliseconds added to the clock before events are looked up. Positive values fire events
   * early, which compensates for audio output latency or a lead-in in the audio file.
   */
  offset?: number;
  loop?: boolean;
  /** Start of the loop region in milliseconds. Default 0. Only used together with `loopEnd`. */
  loopStart?: number;
  /** End of the loop region in milliseconds: see `setLoopRegion()`. Without it the whole piece loops. */
  loopEnd?: number;
  /** Speed multiplier. Applies to the audio element, or to the built-in clock without audio. */
  playbackRate?: number;
  /**
   * Bring your own clock: a function returning the current position in milliseconds, e.g.
   * `() => Tone.getTransport().seconds * 1000` or `() => howl.seek() * 1000`. The player then
   * only follows; `play()`, `pause()` and `seek()` do nothing, and a loop region is ignored.
   */
  clock?: () => number;
  /** Run an internal requestAnimationFrame loop while there is something to do. Default true. */
  autoUpdate?: boolean;
  /**
   * When the clock jumps forward by more than this many milliseconds (a seek, or the tab was in
   * the background), the events in between are skipped instead of fired all at once. Default 500.
   */
  maxCatchUp?: number;
  /**
   * `false` leaves the audio element untouched (no Web Audio graph, no spectrum data).
   * An AnalyserNode lets you supply one that is already wired into your own graph.
   */
  analyser?: boolean | AnalyserOptions | AnalyserNode;
  /** Set on audio elements the player creates. Needed for spectrum data from another origin. */
  crossOrigin?: 'anonymous' | 'use-credentials' | null;
}

export interface MidiPlayerState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: Error | null;
  playing: boolean;
  /** The browser refused to start audio without a user gesture. Call `play()` from a click. */
  blocked: boolean;
  ended: boolean;
  /** Milliseconds: the longer of the audio and the MIDI timeline. */
  duration: number;
  hasMidi: boolean;
  hasAudio: boolean;
  loop: boolean;
  /** Start of the loop region in milliseconds, or null when the whole piece loops. */
  loopStart: number | null;
  /** End of the loop region in milliseconds, or null when the whole piece loops. */
  loopEnd: number | null;
  /** Names of the connected live MIDI inputs. */
  inputs: string[];
}

export interface MidiSubscribeOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
}

interface Subscription {
  filter: CompiledFilter;
  callback: (frame: MidiFrame) => void;
  fallback: ((tick: MidiTick) => void) | undefined;
}

/** The most beats `onBeat` reports in one frame: see `takeBeats()`. */
const MAX_BEATS_PER_FRAME = 1000;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const noop = (): void => {};

/**
 * A clock that counts in seconds lands a hair off when it is sent to a time in milliseconds, so
 * a position this many milliseconds before the start of a loop region still counts as being on
 * it. The same allowance as in the core's scheduler.
 */
const SLACK = 1;

/** Index of the first event whose time is >= `time`. */
function lowerBound(events: MidiEvent[], time: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid].time < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Why an element cannot play, in the words `state.error` uses. */
function audioError(element: HTMLMediaElement): Error {
  const detail = element.error?.message || `media error ${element.error?.code ?? 'unknown'}`;
  return new Error(`Could not load audio: ${detail}`);
}

function report(error: unknown): void {
  // One broken handler must not stop every other visual from updating.
  console.error('[midi] error in event handler:', error);
}

/**
 * The events that a filter's own code (a predicate, a `test`) lets through. One that throws has
 * not matched, and does not cost the subscriber the rest of its frame.
 */
function passing(events: MidiEvent[], test: (event: MidiEvent) => boolean): MidiEvent[] {
  const kept: MidiEvent[] = [];
  for (const event of events) {
    try {
      if (test(event)) kept.push(event);
    } catch (error) {
      report(error);
    }
  }
  return kept;
}

/**
 * Keeps a MIDI timeline in sync with a clock (an audio element, a built-in timer, or your own
 * function) and tells subscribers which events happened since the previous frame.
 *
 * The clock, the audio and the subscriptions live here; the MIDI itself (parsing, filters,
 * and working out each frame what has been reached) is the Rust core's job.
 */
export class MidiPlayer {
  /** Spectrum and waveform of the playing audio. */
  readonly audio: AudioData;
  private readonly core = new MidiCore();
  private catchUp: number;

  private currentTimeline: MidiTimeline | null = null;
  private mediaElement: HTMLMediaElement | null = null;
  private ownsElement = false;
  private objectUrl: string | null = null;
  private elementListeners: Array<[string, () => void]> = [];
  private readonly analyserOption: boolean | AnalyserOptions | AnalyserNode;
  private readonly crossOrigin: MidiPlayerOptions['crossOrigin'];
  private analyserNode: AnalyserNode | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private wiredElement: HTMLMediaElement | null = null;

  private readonly clock: (() => number) | null;
  private bpm: number | undefined;
  private rate: number;
  private offsetMs = 0;
  private stepping = false;
  private position = 0;
  private wallStart = 0;

  private loopRegion: { start: number; end: number } | null = null;
  // `undefined` until someone asks, and again whenever the timeline or the bpm changes.
  private tempoMap: TempoMap | null | undefined;

  // Where the previous frame was, and the next beat to play. The core keeps its own count for
  // the notes; this one is for the beats, the frame's delta and looking ahead, by the same rules.
  private beatCursor = -1; // -1: not worked out yet
  private lastTime = NaN;
  private lastPosition = 0;
  private wasRunning = false;
  private lastWall = 0;
  private frameCount = 0;

  private readonly subs = new Set<Subscription>();
  private readonly beatListeners = new Set<(beat: MidiBeat) => void>();
  private readonly frameListeners = new Set<(tick: MidiTick) => void>();
  private readonly stateListeners = new Set<(state: MidiPlayerState) => void>();
  private state: MidiPlayerState;

  private autoUpdating: boolean;
  private raf: number | null = null;
  private loadToken = 0;
  private midiPending = false;
  private inputCleanup: (() => void) | null = null;

  constructor(options: MidiPlayerOptions = {}) {
    this.catchUp = options.maxCatchUp ?? 500;
    this.core.maxCatchUp = this.catchUp;
    this.offset = options.offset ?? 0;
    this.clock = options.clock ?? null;
    this.bpm = options.bpm ?? undefined;
    this.rate = options.playbackRate ?? 1;
    this.autoUpdating = options.autoUpdate ?? true;
    this.analyserOption = options.analyser ?? true;
    this.crossOrigin = options.crossOrigin;
    this.audio = new AudioData(() => this.frameCount);
    this.state = {
      status: 'idle',
      error: null,
      playing: this.clock !== null,
      blocked: false,
      ended: false,
      duration: 0,
      hasMidi: false,
      hasAudio: false,
      loop: options.loop ?? false,
      loopStart: null,
      loopEnd: null,
      inputs: [],
    };
    if (options.loopEnd !== undefined) this.setLoopRegion(options.loopStart ?? 0, options.loopEnd);
    if (options.midi !== undefined || options.audio !== undefined) {
      // Failures are reported through `state.error`; `load()` rejects for callers who await it.
      this.load({ midi: options.midi, audio: options.audio }).catch(noop);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // State

  /** Current state snapshot. A new object is created whenever something changes. */
  getState = (): MidiPlayerState => this.state;

  /** Calls `listener` after every state change. Returns the unsubscribe function. */
  subscribe = (listener: (state: MidiPlayerState) => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  private setState(patch: Partial<MidiPlayerState>): void {
    let changed = false;
    for (const key in patch) {
      if (patch[key as keyof MidiPlayerState] !== this.state[key as keyof MidiPlayerState]) changed = true;
    }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.stateListeners) {
      // State changes in the middle of a frame too: a listener that throws must not end it.
      try {
        listener(this.state);
      } catch (error) {
        report(error);
      }
    }
    this.syncLoop();
  }

  /** See `MidiPlayerOptions.maxCatchUp`. */
  get maxCatchUp(): number {
    return this.catchUp;
  }

  set maxCatchUp(ms: number) {
    this.catchUp = ms;
    this.core.maxCatchUp = ms;
  }

  /** Increases whenever the set of held notes changes. */
  get activeNotesVersion(): number {
    return this.core.heldVersion;
  }

  /** The loaded timeline, if any. */
  get timeline(): MidiTimeline | null {
    return this.currentTimeline;
  }

  /** The audio element in use, if any. */
  get element(): HTMLMediaElement | null {
    return this.mediaElement;
  }

  /** Transport position in milliseconds. */
  get time(): number {
    if (this.clock) return this.clock();
    if (this.mediaElement) return this.mediaElement.currentTime * 1000;
    return this.state.playing ? this.position + (now() - this.wallStart) * this.rate : this.position;
  }

  /** Milliseconds: the longer of the audio and the MIDI timeline. */
  get duration(): number {
    return this.state.duration;
  }

  /** Start over at the end: of the whole piece, or of the loop region when one is set. */
  get loop(): boolean {
    return this.state.loop;
  }

  set loop(value: boolean) {
    this.setState({ loop: value });
    this.syncLoopRegion();
  }

  /**
   * Loops between two times (ms) instead of the whole piece, while `loop` is on. Throws
   * RangeError unless 0 <= start < end and both are finite.
   *
   * `end` may lie beyond `duration`: without audio the clock then runs on to it, so a pattern
   * whose last note ends early still loops on the bar. Seeking outside the region is allowed;
   * playback goes on from there and turns round when it next reaches `end`. With a `clock` of
   * your own the region is ignored, because the player cannot move that clock.
   */
  setLoopRegion(start: number, end: number): void {
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end)) {
      throw new RangeError(`A loop region needs 0 <= start < end in milliseconds, got ${start} and ${end}.`);
    }
    this.loopRegion = { start, end };
    this.setState({ loopStart: start, loopEnd: end });
    this.syncLoopRegion();
  }

  /** Goes back to looping the whole piece. */
  clearLoopRegion(): void {
    this.loopRegion = null;
    this.setState({ loopStart: null, loopEnd: null });
    this.syncLoopRegion();
  }

  /** The loop region while it applies: `loop` is on and the clock is one the player can move. */
  private region(): { start: number; end: number } | null {
    return this.state.loop && !this.clock ? this.loopRegion : null;
  }

  /**
   * Tells the core's scheduler and the audio element how to loop. The scheduler gets the region
   * only while it applies. An element can loop the whole piece by itself, but a region is
   * turned round by `update()`.
   */
  private syncLoopRegion(): void {
    const region = this.region();
    if (region) this.core.setLoop(region.start, region.end);
    else this.core.clearLoop();
    if (this.mediaElement) this.mediaElement.loop = this.state.loop && !this.loopRegion;
  }

  /** The tempo map of what is loaded, or null when no tempo is known. */
  get tempo(): TempoMap | null {
    if (this.tempoMap === undefined) this.tempoMap = createTempoMap(this.currentTimeline, this.bpm);
    return this.tempoMap;
  }

  /** Bars and beats at a time (default: now, where notes are being played: time + offset). */
  getMusicalTime(ms: number = this.time + this.offset): MusicalTime | null {
    return this.tempo?.at(ms) ?? null;
  }

  /** Milliseconds at which a bar (and a beat in it, both from 1) starts, or null without a tempo. */
  timeAt(bar: number, beat?: number): number | null {
    return this.tempo?.timeOf(bar, beat) ?? null;
  }

  /** The bars and beats have to be worked out again, and with them the next beat to play. */
  private forgetTempo(): void {
    this.tempoMap = undefined;
    this.beatCursor = -1;
  }

  /** See `MidiPlayerOptions.offset`. It may be changed while playing: nothing is played twice for it, and held notes stay held. */
  get offset(): number {
    return this.offsetMs;
  }

  set offset(value: number) {
    const change = value - this.offsetMs;
    this.offsetMs = value;
    // Looking less far ahead is not the clock going back: what has been played stays played, the
    // notes that are down stay down, and the scheduler waits for the music to get back to where
    // it was. Looking further ahead needs nothing: the next frame plays what that passes over.
    // A change larger than `maxCatchUp` is left to be a jump, as it is for the clock. The core
    // decides the same for the notes.
    if (change < 0 && -change <= this.catchUp) this.lastTime += change;
    this.core.shiftOffset(change);
  }

  /** Speed multiplier. Throws RangeError unless it is positive. */
  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(value: number) {
    if (!(value > 0)) throw new RangeError(`playbackRate must be positive, got ${value}.`);
    if (!this.mediaElement && this.state.playing) {
      this.position = this.time;
      this.wallStart = now();
    }
    this.rate = value;
    if (this.mediaElement) this.mediaElement.playbackRate = value;
  }

  // ---------------------------------------------------------------------------------------------
  // Loading

  /**
   * Loads a MIDI source and / or attaches audio. Resolves once the timeline is ready; rejects
   * (and sets `state.error`) when the MIDI cannot be fetched or parsed.
   */
  async load(sources: MidiSources): Promise<this> {
    // Only another MIDI load replaces one that is still fetching; attaching audio does not.
    const loadsMidi = sources.midi !== undefined;
    const token = loadsMidi ? ++this.loadToken : this.loadToken;
    if (loadsMidi) this.midiPending = true;
    if (sources.bpm !== undefined) {
      this.bpm = sources.bpm ?? undefined;
      this.forgetTempo();
    }
    this.setState({ status: 'loading', error: null });
    try {
      if (sources.audio !== undefined) this.setAudio(sources.audio);
      if (sources.midi !== undefined) {
        const source = sources.midi === null ? null : await resolveSource(sources.midi);
        if (token !== this.loadToken) return this; // a newer load() or dispose() took over
        this.midiPending = false;
        if (source === null) {
          this.core.clear();
          this.currentTimeline = null;
        } else {
          // A source that fails to parse leaves the previous timeline in place.
          this.currentTimeline = loadSource(this.core, source, this.bpm);
        }
        this.forgetTempo();
        this.resync();
      }
      this.setState({
        // An audio error that arrived while the MIDI was loading keeps its "error" status,
        // and attaching audio while the MIDI is still on its way does not end the loading.
        status: this.state.status === 'loading' && !this.midiPending ? 'ready' : this.state.status,
        hasMidi: this.currentTimeline !== null,
        duration: this.computeDuration(),
      });
      return this;
    } catch (error) {
      if (token === this.loadToken) {
        if (loadsMidi) this.midiPending = false;
        this.setState({ status: 'error', error: error instanceof Error ? error : new Error(String(error)) });
      }
      throw error;
    }
  }

  private computeDuration(): number {
    const audio = this.mediaElement && Number.isFinite(this.mediaElement.duration) ? this.mediaElement.duration * 1000 : 0;
    return Math.max(audio, this.currentTimeline?.duration ?? 0);
  }

  private setAudio(source: AudioSource | null): void {
    this.releaseAudio();
    if (source === null) {
      this.setState({ hasAudio: false, playing: this.clock !== null, duration: this.computeDuration() });
      return;
    }
    let element: HTMLMediaElement;
    if (typeof HTMLMediaElement !== 'undefined' && source instanceof HTMLMediaElement) {
      element = source;
      this.ownsElement = false;
    } else {
      if (typeof Audio === 'undefined') {
        throw new Error('Audio playback needs a browser. Run without `audio`, or drive the player with `clock`.');
      }
      element = new Audio();
      this.ownsElement = true;
      if (this.crossOrigin) element.crossOrigin = this.crossOrigin;
      element.preload = 'auto';
      if (typeof Blob !== 'undefined' && source instanceof Blob) {
        this.objectUrl = URL.createObjectURL(source);
        element.src = this.objectUrl;
      } else {
        element.src = String(source);
      }
    }
    element.loop = this.state.loop && !this.loopRegion;
    element.playbackRate = this.rate;

    const listen = (type: string, handler: () => void): void => {
      element.addEventListener(type, handler);
      this.elementListeners.push([type, handler]);
    };
    listen('play', () => this.setState({ playing: true, ended: false, blocked: false }));
    listen('pause', () => {
      // With a clock of your own the element does not keep the time: the player goes on.
      if (this.clock) return;
      // An element pauses itself when it ends; a loop region then starts over (see "ended").
      if (!(element.ended && this.region())) this.setState({ playing: false });
    });
    listen('ended', () => {
      if (this.clock) return;
      // Only reached with a region when its end lies beyond the audio, or playback was moved
      // past it: the loop goes on from its start.
      const region = this.region();
      if (region) {
        element.currentTime = region.start / 1000;
        element.play().catch(noop);
        return;
      }
      this.setState({ playing: false, ended: true });
    });
    listen('durationchange', () => this.setState({ duration: this.computeDuration() }));
    listen('error', () => {
      // An element that fails after it was asked to play goes on saying it is not paused, and
      // the clock would be reported as running while it stands still. With a clock of your own
      // the element is not what keeps time, and pausing it would stop a player that can go on.
      if (!this.clock) this.haltElement(element);
      this.setState({ status: 'error', error: audioError(element), playing: this.clock !== null });
    });

    this.mediaElement = element;
    this.resync();
    this.setState({
      hasAudio: true,
      // An element that was handed over after it failed may still say it is not paused.
      playing: this.clock !== null || (!element.paused && !element.error),
      ended: false,
      blocked: false,
      duration: this.computeDuration(),
    });
  }

  private releaseAudio(): void {
    const element = this.mediaElement;
    if (!element) return;
    for (const [type, handler] of this.elementListeners) element.removeEventListener(type, handler);
    this.elementListeners = [];
    if (this.sourceNode && this.wiredElement === element) {
      try {
        this.sourceNode.disconnect();
        // An element we were handed stays captured by its source node; keep it audible.
        if (!this.ownsElement) this.sourceNode.connect(this.sourceNode.context.destination);
      } catch {
        /* already disconnected */
      }
    }
    if (this.ownsElement) {
      element.pause();
      element.removeAttribute('src');
      element.load();
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.sourceNode = null;
    this.wiredElement = null;
    this.mediaElement = null;
    if (!(typeof AnalyserNode !== 'undefined' && this.analyserOption instanceof AnalyserNode)) this.audio.attach(null);
  }

  /** Routes the element through an analyser. Called once playback has been allowed to start. */
  private connectAudio(): void {
    const element = this.mediaElement;
    const option = this.analyserOption;
    if (!element || option === false || this.wiredElement === element) return;
    if (typeof AnalyserNode !== 'undefined' && option instanceof AnalyserNode) {
      this.audio.attach(option);
      this.wiredElement = element;
      return;
    }
    const context = getAudioContext();
    if (!context) return;
    const source = getElementSource(context, element);
    if (!source) return;
    if (!this.analyserNode) {
      const analyser = context.createAnalyser();
      const settings = typeof option === 'object' ? option : {};
      analyser.fftSize = settings.fftSize ?? 2048;
      if (settings.smoothingTimeConstant !== undefined) analyser.smoothingTimeConstant = settings.smoothingTimeConstant;
      if (settings.minDecibels !== undefined) analyser.minDecibels = settings.minDecibels;
      if (settings.maxDecibels !== undefined) analyser.maxDecibels = settings.maxDecibels;
      analyser.connect(context.destination);
      this.analyserNode = analyser;
    }
    try {
      source.disconnect();
    } catch {
      /* was not connected */
    }
    source.connect(this.analyserNode);
    this.sourceNode = source;
    this.wiredElement = element;
    this.audio.attach(this.analyserNode);
  }

  // ---------------------------------------------------------------------------------------------
  // Transport

  /**
   * Starts playback. Resolves to false when the browser blocked it (see `state.blocked`);
   * call it again from a click or key handler.
   */
  async play(): Promise<boolean> {
    if (this.clock) return true;
    const element = this.mediaElement;
    if (!element) {
      if (this.state.playing) return true;
      const region = this.region();
      const end = region && this.position < region.end ? region.end : this.state.duration;
      if (end > 0 && this.position >= end) {
        // From the top again, and in step: what lies at 0 plays on the first frame.
        this.position = 0;
        this.resync(0);
      }
      this.wallStart = now();
      this.setState({ playing: true, ended: false });
      return true;
    }
    // An element that has ended starts over when it is played: be in step with that.
    if (element.ended) this.resync(0);
    try {
      await this.startElement(element);
      if (this.mediaElement === element) {
        // Only now, with playback allowed, build the audio graph: creating an AudioContext
        // before the browser permits sound leaves it suspended and logs a warning.
        this.connectAudio();
        const context = this.analyserNode?.context as AudioContext | undefined;
        if (context?.state === 'suspended') context.resume().catch(noop);
      }
      this.setState({ blocked: false });
      return true;
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (this.mediaElement !== element || name === 'AbortError') return false; // superseded by pause() or load()
      if (name === 'NotAllowedError') {
        this.setState({ blocked: true, playing: false });
        return false;
      }
      // The audio cannot be played at all. Whatever the element announced when it was asked to
      // start, nothing is running.
      this.haltElement(element);
      this.setState({ playing: false });
      throw error;
    }
  }

  /**
   * `element.play()`, except that it always settles. A browser leaves that promise pending for
   * ever when the audio breaks after the element was asked to start (the file is cut short, the
   * connection drops), and also when it is asked again afterwards.
   */
  private startElement(element: HTMLMediaElement): Promise<void> {
    if (element.error) return Promise.reject(audioError(element));
    return new Promise<void>((resolve, reject) => {
      const failed = (): void => settle(() => reject(audioError(element)));
      const settle = (done: () => void): void => {
        element.removeEventListener('error', failed);
        done();
      };
      element.addEventListener('error', failed);
      // Asked inside a promise of its own, so that an element which throws is settled like one
      // which rejects.
      new Promise<void>((started) => started(element.play())).then(
        () => settle(resolve),
        (error: unknown) => settle(() => reject(error)),
      );
    });
  }

  /** Pauses an element that cannot play, so that it and the state agree that nothing is running. */
  private haltElement(element: HTMLMediaElement): void {
    try {
      if (!element.paused) element.pause();
    } catch {
      /* it is not playing either way */
    }
  }

  /** Stops the clock where it is. */
  pause(): void {
    if (this.clock) return;
    if (this.mediaElement) {
      this.mediaElement.pause();
      return;
    }
    this.position = this.time;
    this.setState({ playing: false });
  }

  /** Plays when paused, pauses when playing. */
  toggle(): Promise<boolean> {
    if (this.state.playing) {
      this.pause();
      return Promise.resolve(false);
    }
    return this.play();
  }

  /** Jumps to a position in milliseconds. Events in between are not fired. Anything that is not a finite number is ignored. */
  seek(ms: number): void {
    if (this.clock || !Number.isFinite(ms)) return;
    const target = Math.max(0, ms);
    if (this.mediaElement) {
      this.mediaElement.currentTime = target / 1000;
    } else {
      this.position = target;
      this.wallStart = now();
    }
    this.resync(target);
    this.setState({ ended: false });
  }

  /** Pauses and rewinds to the start. */
  stop(): void {
    this.pause();
    this.seek(0);
  }

  // ---------------------------------------------------------------------------------------------
  // Events

  /**
   * Calls `callback` once per frame in which at least one event matched `filter`.
   * Returns the unsubscribe function.
   *
   * ```js
   * player.on('kick', ({ event }) => flash(event.velocity / 127));
   * player.on({ note: ['C2', 'D2'], channel: 9 }, ({ events }) => ...);
   * ```
   */
  on(filter: MidiFilter, callback: (frame: MidiFrame) => void, options: MidiSubscribeOptions = {}): () => void {
    const sub: Subscription = { filter: compileFilter(this.core, filter), callback, fallback: options.fallback };
    this.subs.add(sub);
    this.syncLoop();
    return () => {
      if (!this.subs.delete(sub)) return;
      if (sub.filter.id !== null) this.core.removeFilter(sub.filter.id);
      this.syncLoop();
    };
  }

  /** Calls `listener` on every frame, after the event and beat callbacks. Returns the unsubscribe function. */
  onFrame(listener: (tick: MidiTick) => void): () => void {
    this.frameListeners.add(listener);
    this.syncLoop();
    return () => {
      this.frameListeners.delete(listener);
      this.syncLoop();
    };
  }

  /**
   * Calls back on every beat: the unit of the time signature, so an eighth note in 6/8. Returns
   * the unsubscribe function.
   *
   * Beats are found like notes, at `time + offset`: each one that playback passes is reported, in
   * order, and those a seek or a long stall jumps over are skipped. So are the beats of a frame
   * in which more than a thousand are due, which only a nonsense tempo or a very long catch-up
   * brings about. It needs a tempo: from the MIDI, or from the `bpm` option when there is only
   * audio. Without one it never calls.
   */
  onBeat(callback: (beat: MidiBeat) => void): () => void {
    // Nobody kept count while nobody listened: the next frame works out which beat comes next.
    if (this.beatListeners.size === 0) this.beatCursor = -1;
    this.beatListeners.add(callback);
    this.syncLoop();
    return () => {
      this.beatListeners.delete(callback);
      this.syncLoop();
    };
  }

  /**
   * A view of the player that remembers what is subscribed through it; its `dispose()` removes
   * all of that and leaves the player alone. See `MidiScope`.
   */
  scope(options: MidiScopeOptions = {}): MidiScope {
    return createScope(this, options, createEnvelope);
  }

  /**
   * Injects an event as if it had just been played: from a keyboard handler, a WebSocket,
   * a test. It is delivered on the next frame, like every other event.
   */
  trigger(input: MidiEventInput | NoteSpec): void {
    const event: MidiEventInput = typeof input === 'object' ? input : { note: input };
    const type = event.type ?? 'noteOn';
    if ((type === 'noteOn' || type === 'noteOff') && (event.note === undefined || parseNote(event.note) === null)) {
      throw new TypeError(`trigger(): ${String(event.note)} is not a MIDI note.`);
    }
    const raw = toRaw({ ...event, time: 0 });
    this.core.pushLive(raw.kind, raw.channel, raw.a, raw.b);
  }

  /** True while the note is held, on the given channel or on any. */
  isNoteOn(note: NoteSpec, channel?: number): boolean {
    const number = parseNote(note);
    return number !== null && this.core.isNoteOn(number, channel);
  }

  /** Note numbers currently held on any channel, ascending. */
  getActiveNotes(): number[] {
    return this.core.activeNotes();
  }

  // ---------------------------------------------------------------------------------------------
  // Looking ahead

  /** Events of the timeline with `from <= time < to`, in order. */
  eventsBetween(from: number, to: number, filter?: MidiFilter): MidiEvent[] {
    const events = this.currentTimeline?.events;
    const found: MidiEvent[] = [];
    if (!events) return found;
    const match = cachedMatcher(filter);
    for (let index = lowerBound(events, from); index < events.length && events[index].time < to; index++) {
      if (match(events[index])) found.push(events[index]);
    }
    return found;
  }

  /**
   * What is about to be played: events not yet reached, at most `windowMs` ahead, nearest first.
   *
   * It is measured from where notes are being played (`time + offset`) and starts where the
   * scheduler is, so an event is never both upcoming and already delivered. While looping, the
   * window carries on from the start of the loop, for as many laps as fit. Live events never
   * appear. Filters are compiled once and remembered, so this is fit for calling every frame;
   * keep an object filter in a constant.
   */
  upcoming(windowMs: number, filter?: MidiFilter): MidiUpcoming[] {
    const events = this.currentTimeline?.events;
    const found: MidiUpcoming[] = [];
    if (!events?.length || !(windowMs >= 0)) return found;
    const match = cachedMatcher(filter);
    const position = this.time;
    const now = position + this.offset;
    /** Adds an event; false once it lies beyond the window. */
    const take = (event: MidiEvent, delay: number): boolean => {
      if (delay > windowMs) return false;
      if (match(event)) found.push({ event, delay: Math.max(0, delay) });
      return true;
    };

    // The scheduler knows what it has delivered, unless the clock was moved since its last frame.
    const inStep = now >= this.lastTime && now - this.lastTime <= this.catchUp;
    let index = inStep ? this.core.cursor : lowerBound(events, now);

    const region = this.region();
    const whole = this.state.loop && this.state.duration > 0 ? { start: 0, end: this.state.duration } : null;
    const loop = region ?? whole;
    if (!loop) {
      // The built-in clock stops at the end of the piece and plays what is left there, which is
      // sooner than the time of an event that a negative offset holds back.
      const stops = !this.clock && !this.mediaElement && this.state.duration > 0;
      const endIn = stops ? Math.max(0, this.state.duration - position) : Infinity;
      while (index < events.length && take(events[index], Math.min(events[index].time - now, endIn))) index++;
      return found;
    }

    // What is left of this lap. Like the scheduler: a region stops short of its end, except for
    // the note-offs on it, and whatever has not played when the clock gets there plays then.
    // Judged by the last frame, as `update()` does: a clock that ran past the end since then is
    // about to be turned round.
    const inside = region !== null && this.lastPosition < region.end;
    const turn = inside ? region.end : this.state.duration;
    const wrapIn = Math.max(0, turn - position);
    for (; index < events.length && (inside ? events[index].time < turn : events[index].time <= turn); index++) {
      if (!take(events[index], Math.min(events[index].time - now, wrapIn))) return found;
    }
    const first = lowerBound(events, loop.start);
    const edge = region ? lowerBound(events, region.end) : events.length;
    const releases = (from: number, delay: number): boolean => {
      for (let at = from; at < events.length && events[at].time === region?.end; at++) {
        if (events[at].type === 'noteOff' && !take(events[at], delay)) return false;
      }
      return true;
    };
    // On this lap only those the scheduler has not been past: a note-off on the line may have
    // played before the region was set, or been skipped by a seek.
    if (inside && !releases(inStep ? Math.max(edge, index) : edge, wrapIn)) return found;
    // A window without end would never run out of laps: it gets the rest of this one.
    if (!Number.isFinite(windowMs)) return found;

    // Then lap after lap from the start of the loop. What the offset brings forward to before
    // the start of a lap plays as the lap begins.
    const length = loop.end - loop.start;
    for (let base = wrapIn; base <= windowMs; base += length) {
      const before = found.length;
      for (let at = first; at < (region ? edge : events.length) && events[at].time <= loop.end; at++) {
        const into = Math.min(length, Math.max(0, events[at].time - loop.start - this.offset));
        if (!take(events[at], base + into)) return found;
      }
      if (region && !releases(edge, base + length)) return found;
      // A lap that adds nothing means the laps after it add nothing either.
      if (found.length === before) break;
    }
    return found;
  }

  /**
   * Points the scheduler at a position without firing anything, so the next frame continues
   * from exactly there. Without this, events in the first frame after a seek would be lost.
   */
  private resync(position: number = this.time): void {
    this.core.resync(position, this.offset);
    this.beatCursor = -1; // worked out by the next frame, by the same rule
    this.lastTime = position + this.offset;
    this.lastPosition = position;
  }

  /** Index of the first beat at or after a time: where the beats continue after a jump. */
  private beatFrom(tempo: TempoMap, time: number): number {
    const index = Math.ceil(tempo.beatIndexAt(time));
    return index > 0 ? index : 0;
  }

  /**
   * The beat to continue with when it has not been worked out yet: by the rule the scheduler has
   * for notes after `resync()`. On from where the previous frame was, but at the very start, and
   * at the start of the loop region, the first beat is kept although a look-ahead is past it.
   */
  private nextBeat(tempo: TempoMap): number {
    if (!(this.lastPosition > 0) || !Number.isFinite(this.lastTime)) return 0;
    const region = this.region();
    const lapStart = region !== null && Math.abs(this.lastPosition - region.start) < SLACK;
    return this.beatFrom(tempo, lapStart ? Math.min(this.lastTime, region.start) : this.lastTime);
  }

  /**
   * The beat index that beats must stay short of in this frame, however far an offset looks
   * ahead. `bound` is the end of the loop region when playback is inside one.
   *
   * Without a region the limit is the end of the piece, where the clock turns round or stops:
   * a beat on that line is the first beat of the next lap when looping, and the last thing
   * played otherwise; one beyond it is never reached. A clock of your own has no such end, and
   * neither has a player with nothing but a tempo.
   */
  private beatStop(tempo: TempoMap, bound: number): number {
    if (bound !== Infinity) return tempo.beatIndexAt(bound);
    if (this.clock) return Infinity;
    // An element turns round, or stops, at the end of its audio, wherever the MIDI ends.
    const end = this.mediaElement ? this.mediaElement.duration * 1000 : this.state.duration;
    if (!(end > 0) || !Number.isFinite(end)) return Infinity;
    const last = tempo.beatIndexAt(end);
    return this.state.loop ? last : Math.floor(last) + 1;
  }

  /**
   * Adds the beats from the cursor up to `reached`, and short of `stop`, to those of the frame.
   *
   * Never more than `MAX_BEATS_PER_FRAME`. A tempo can be anything (a file may claim a quarter
   * note every microsecond, an option may be a slip of the keyboard), and counting the beats of
   * one frame must not take longer than the frame. Where more are due they are skipped, like
   * the beats a long stall jumps over, and counting goes on from the present.
   */
  private takeBeats(tempo: TempoMap, reached: number, stop: number, beats: MidiBeat[]): void {
    if (reached - this.beatCursor > MAX_BEATS_PER_FRAME) this.beatCursor = Math.ceil(reached);
    // Past the largest whole number a cursor could no longer be moved on by one.
    while (this.beatCursor <= reached && this.beatCursor < stop && this.beatCursor < Number.MAX_SAFE_INTEGER) {
      beats.push(tempo.beatAt(this.beatCursor++));
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Frame loop

  /**
   * Advances the player by one frame. Called automatically unless `autoUpdate` is off; call it
   * yourself from your own render loop (`useFrame`, `renderer.setAnimationLoop`, ...) otherwise.
   */
  update(): void {
    const wall = now();
    const dt = this.lastWall ? wall - this.lastWall : 0;
    this.lastWall = wall;
    this.frameCount++;

    // A player that nothing was loaded into (only a tempo to count beats by) has never been
    // pointed anywhere. Its own clock stands at a known place, so it begins in step there:
    // otherwise its first frame would count as a jump, and the first beat would be lost to it.
    if (Number.isNaN(this.lastTime) && !this.clock && !this.mediaElement) this.resync(this.position);

    // Beats are only worked out while someone listens for them.
    const tempo = this.beatListeners.size > 0 ? this.tempo : null;
    const beats: MidiBeat[] = tempo ? [] : NO_BEATS;
    let delta = 0;
    // Set when this frame turned the clock back to the start of the loop.
    let restarted = false;

    if (tempo && this.beatCursor < 0) this.beatCursor = this.nextBeat(tempo);

    // The end of the piece, or of the loop region. An element loops the whole piece by itself
    // and reports its own end, so it only needs help with a region; the built-in clock has to
    // notice everything. The frame that notices a pause looks as well: the clock may have been
    // stopped just past the end, before a frame saw it get there, and would stay outside the
    // loop (or past the end of the piece without having ended) if it were left there.
    if (!this.clock && (this.state.playing || this.wasRunning)) {
      const here = this.time;
      const region = this.region();
      // Playback moved past the region carries on to the end of the piece before it turns round.
      const inside = region !== null && this.lastPosition < region.end;
      const element = this.mediaElement;
      if (element) {
        if (inside && here >= region.end) {
          delta = this.playOut(region.end, tempo, beats);
          element.currentTime = region.start / 1000;
          restarted = true;
        }
      } else {
        const end = inside ? region.end : this.state.duration;
        if (end > 0 && here >= end) {
          // The frame that reaches the end is the last chance for what lies just before it.
          delta = this.playOut(end, tempo, beats);
          if (this.state.loop) {
            // Carry what the frame overshot into the next lap, or every lap would run a little long.
            const start = region ? region.start : 0;
            this.position = start + ((here - end) % ((region ? region.end : end) - start));
            this.wallStart = wall;
            restarted = true;
          } else {
            this.position = end;
            this.setState({ playing: false, ended: true });
          }
        }
      }
    }

    const position = this.time;
    const time = position + this.offset;
    const previous = this.lastTime;
    const running = this.state.playing;
    const region = this.region();
    const loopStart = region ? region.start : 0;
    // Inside a loop region nothing at or beyond its end plays before the clock gets there, not
    // even when an offset looks that far ahead: it belongs to what comes after the loop.
    const bound = region && position < region.end ? region.end : Infinity;
    // The core is told that the clock was turned round. It cannot tell by itself: the frame may
    // be one that only notices a pause, and where the clock lands may lie ahead of where a
    // stall began.
    if (restarted) this.core.turn();

    // One decision for the whole frame: did playback carry on from the previous frame, or did
    // the clock jump? The core makes it for the notes, by the same rules; here it is made for
    // the beats and for the frame's delta. The frame that notices a pause carries on up to where
    // the clock stopped, so what was played just before the pause is not lost.
    const moved = time - previous;
    const carriedOn = running || (this.wasRunning && moved > 0);
    const continuous = !restarted && carriedOn && moved >= 0 && moved <= this.catchUp;
    if (continuous) {
      delta += moved;
    } else if (restarted || time !== previous) {
      // The clock jumped (a seek, a loop restart, a long stall): pick up from here without
      // replaying. A loop that has just started over is picked up from its first moment, so a
      // downbeat there survives, whatever the offset. A lap is the clock going back; a smaller
      // offset moves `time` back as well, and must not be taken for one.
      const lapped =
        (restarted || (running && this.state.loop && position < this.lastPosition)) &&
        position >= loopStart - (region ? SLACK : 0) &&
        position - loopStart < this.catchUp;
      if (lapped) delta += Math.max(0, position - loopStart);
      this.beatCursor = tempo ? this.beatFrom(tempo, lapped ? loopStart : time) : -1;
    }
    // The notes. To the core, the frame that notices a pause is one more frame of playback.
    this.core.advance(position, this.offset, running || continuous, this.state.loop);
    if (tempo && (running || continuous)) {
      // Playback that a state listener started again in the middle of this frame (as the piece
      // ended, say) was pointed somewhere new after the beats were looked up at the top.
      if (this.beatCursor < 0) this.beatCursor = this.nextBeat(tempo);
      this.takeBeats(tempo, tempo.beatIndexAt(time), this.beatStop(tempo, bound), beats);
    }
    this.lastTime = time;
    this.lastPosition = position;
    this.wasRunning = running;

    const tick: MidiTick = { time: position, delta, dt };

    // Matching happened in the core; all that is left is handing each subscriber its events.
    const anything = this.core.firedCount > 0;
    let all: MidiEvent[] | null = null;
    for (const sub of this.subs) {
      try {
        let hits = NO_EVENTS;
        if (anything) {
          const { id, test } = sub.filter;
          hits = id === null ? (all ??= this.core.fired()) : this.core.matches(id);
          if (test && hits.length) hits = passing(hits, test);
        }
        if (hits.length) sub.callback({ event: hits[hits.length - 1], events: hits, time: position, delta, dt });
        else if (sub.fallback) sub.fallback(tick);
      } catch (error) {
        report(error);
      }
    }
    for (const beat of beats) {
      for (const listener of this.beatListeners) {
        try {
          listener(beat);
        } catch (error) {
          report(error);
        }
      }
    }
    for (const listener of this.frameListeners) {
      try {
        listener(tick);
      } catch (error) {
        report(error);
      }
    }
    // Everyone has had their events: a timeline that a callback removed need not be kept.
    this.core.endFrame();
  }

  /**
   * Plays what is left before `end`, in the frame in which the clock gets there. Without this
   * the last notes of a pattern, and the note-off that ends it, would never play: the clock stops
   * or starts over before a frame gets to them. That includes events an offset delays past the
   * end. Returns the milliseconds of timeline covered.
   *
   * The core reaches for the notes, which the `advance` that follows delivers: everything that
   * is left at the end of the piece, and at the end of a loop region what lies before it plus the
   * note-offs on it.
   */
  private playOut(end: number, tempo: TempoMap | null, beats: MidiBeat[]): number {
    const time = end + this.offset;
    const previous = this.lastTime;
    // Only when playback got here by itself. After a seek or a stall the events in between are
    // skipped, as everywhere else.
    if (!(time >= previous && time - previous <= this.catchUp)) return 0;
    this.core.playOut(end, this.offset);
    if (tempo) {
      // A beat on the line is the first beat of the next lap. When playback stops there instead,
      // it is the last thing played.
      const last = tempo.beatIndexAt(end);
      this.takeBeats(tempo, last, this.state.loop ? last : Infinity, beats);
    }
    this.lastTime = time;
    return time - previous;
  }

  /** Whether the player runs its own requestAnimationFrame loop. Change it with `setAutoUpdate()`. */
  get autoUpdate(): boolean {
    return this.autoUpdating;
  }

  /** Turns the internal requestAnimationFrame loop on or off. */
  setAutoUpdate(enabled: boolean): void {
    this.autoUpdating = enabled;
    this.syncLoop();
  }

  private readonly step = (): void => {
    this.raf = null;
    this.stepping = true;
    try {
      this.update();
    } finally {
      this.stepping = false;
      this.syncLoop();
    }
  };

  private syncLoop(): void {
    // A callback of this frame that pauses, unsubscribes or subscribes gets here too. The next
    // frame is asked for when the frame is over, by the loop itself: a callback may be running
    // somewhere the loop must stay out of (zone.js runs a frame in the zone that asked for it).
    if (this.stepping) return;
    const wanted =
      this.autoUpdating &&
      typeof requestAnimationFrame === 'function' &&
      (this.subs.size > 0 || this.beatListeners.size > 0 || this.frameListeners.size > 0 || this.state.playing);
    if (wanted && this.raf === null) this.raf = requestAnimationFrame(this.step);
    else if (!wanted && this.raf !== null) {
      cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Live input

  /**
   * Listens to MIDI keyboards, pads and controllers through Web MIDI and feeds what they send
   * to the same subscribers as the timeline. Asks the user for permission. Resolves to a
   * function that disconnects again.
   */
  async connectInput(options: { filter?: (input: MIDIInput) => boolean } = {}): Promise<() => void> {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      throw new Error('Web MIDI is not available in this browser.');
    }
    const access = await navigator.requestMIDIAccess();
    this.inputCleanup?.();

    const attached = new Set<MIDIInput>();
    const onMessage = (message: MIDIMessageEvent): void => {
      if (message.data) this.core.pushLiveRaw(message.data);
    };
    const refresh = (): void => {
      for (const input of access.inputs.values()) {
        const usable = input.state !== 'disconnected' && (options.filter?.(input) ?? true);
        if (usable && !attached.has(input)) {
          input.addEventListener('midimessage', onMessage);
          attached.add(input);
        } else if (!usable && attached.has(input)) {
          input.removeEventListener('midimessage', onMessage);
          attached.delete(input);
        }
      }
      this.setState({ inputs: [...attached].map((input) => input.name ?? input.id) });
    };
    access.addEventListener('statechange', refresh);
    refresh();

    const disconnect = (): void => {
      access.removeEventListener('statechange', refresh);
      for (const input of attached) input.removeEventListener('midimessage', onMessage);
      attached.clear();
      // Only the connection in use has inputs to report gone. One that a later `connectInput()`
      // replaced is called again when its owner lets go, and must leave the newer one's alone.
      if (this.inputCleanup !== disconnect) return;
      this.inputCleanup = null;
      this.setState({ inputs: [] });
    };
    this.inputCleanup = disconnect;
    return disconnect;
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * Stops playback and releases the audio element, the audio graph and live inputs.
   * Subscriptions stay registered (they belong to whoever made them), and the player can be
   * loaded again afterwards.
   */
  dispose(): void {
    this.loadToken++;
    this.midiPending = false;
    this.inputCleanup?.();
    this.releaseAudio();
    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch {
        /* already disconnected */
      }
      this.analyserNode = null;
    }
    this.core.clear();
    this.core.dropLive();
    this.currentTimeline = null;
    this.forgetTempo();
    this.position = 0;
    this.lastPosition = 0;
    this.lastTime = NaN;
    this.setState({
      status: 'idle',
      error: null,
      playing: this.clock !== null,
      blocked: false,
      ended: false,
      duration: 0,
      hasMidi: false,
      hasAudio: false,
      inputs: [],
    });
  }
}

const NO_EVENTS: MidiEvent[] = [];
const NO_BEATS: MidiBeat[] = [];

export function createMidiPlayer(options?: MidiPlayerOptions): MidiPlayer {
  return new MidiPlayer(options);
}
