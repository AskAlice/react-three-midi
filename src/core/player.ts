import { AudioData, getAudioContext, getElementSource, type AnalyserOptions } from './audio.js';
import { createMatcher, type MidiFilter } from './filter.js';
import { decodeMidiMessage } from './input.js';
import { parseNote, type NoteSpec } from './notes.js';
import { loadMidi, type MidiLoadable } from './timeline.js';
import type { MidiEvent, MidiEventInput, MidiFrame, MidiTick, MidiTimeline } from './types.js';

/** A URL, a Blob / File, or an `<audio>` / `<video>` element you already have. */
export type AudioSource = string | URL | Blob | HTMLMediaElement;

export interface MidiSources {
  /** `null` unloads the current timeline, `undefined` leaves it alone. */
  midi?: MidiLoadable | null;
  /** `null` detaches the current audio, `undefined` leaves it alone. */
  audio?: AudioSource | null;
  /**
   * Play SMF bytes at this constant tempo and ignore the tempo events in the file. The value is
   * remembered for later loads; `null` goes back to the file's own tempo.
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
  /** Speed multiplier. Applies to the audio element, or to the built-in clock without audio. */
  playbackRate?: number;
  /**
   * Bring your own clock: a function returning the current position in milliseconds, e.g.
   * `() => Tone.getTransport().seconds * 1000` or `() => howl.seek() * 1000`. The player then
   * only follows; `play()`, `pause()` and `seek()` do nothing.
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
  /** Names of the connected live MIDI inputs. */
  inputs: string[];
}

export interface MidiSubscribeOptions {
  /** Called on every frame in which nothing matched. */
  fallback?: (tick: MidiTick) => void;
}

interface Subscription {
  match: (event: MidiEvent) => boolean;
  callback: (frame: MidiFrame) => void;
  fallback: ((tick: MidiTick) => void) | undefined;
  hits: MidiEvent[];
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const noop = (): void => {};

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

function report(error: unknown): void {
  // One broken handler must not stop every other visual from updating.
  console.error('[midi] error in event handler:', error);
}

/**
 * Keeps a MIDI timeline in sync with a clock (an audio element, a built-in timer, or your own
 * function) and tells subscribers which events happened since the previous frame.
 */
export class MidiPlayer {
  /** Spectrum and waveform of the playing audio. */
  readonly audio: AudioData;
  /** See `MidiPlayerOptions.offset`. */
  offset: number;
  /** See `MidiPlayerOptions.maxCatchUp`. */
  maxCatchUp: number;
  /** Increases whenever the set of held notes changes. */
  activeNotesVersion = 0;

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
  private position = 0;
  private wallStart = 0;

  private cursor = 0;
  private lastTime = NaN;
  private lastWall = 0;
  private frameCount = 0;
  private liveQueue: MidiEvent[] = [];
  private readonly held = new Map<number, number>();

  private readonly subs = new Set<Subscription>();
  private readonly frameListeners = new Set<(tick: MidiTick) => void>();
  private readonly stateListeners = new Set<(state: MidiPlayerState) => void>();
  private state: MidiPlayerState;

  private autoUpdate: boolean;
  private raf: number | null = null;
  private loadToken = 0;
  private inputCleanup: (() => void) | null = null;

  constructor(options: MidiPlayerOptions = {}) {
    this.offset = options.offset ?? 0;
    this.maxCatchUp = options.maxCatchUp ?? 500;
    this.clock = options.clock ?? null;
    this.bpm = options.bpm ?? undefined;
    this.rate = options.playbackRate ?? 1;
    this.autoUpdate = options.autoUpdate ?? true;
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
      inputs: [],
    };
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
    for (const listener of this.stateListeners) listener(this.state);
    this.syncLoop();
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

  get duration(): number {
    return this.state.duration;
  }

  get loop(): boolean {
    return this.state.loop;
  }

  set loop(value: boolean) {
    if (this.mediaElement) this.mediaElement.loop = value;
    this.setState({ loop: value });
  }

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
    const token = ++this.loadToken;
    if (sources.bpm !== undefined) this.bpm = sources.bpm ?? undefined;
    this.setState({ status: 'loading', error: null });
    try {
      if (sources.audio !== undefined) this.setAudio(sources.audio);
      if (sources.midi !== undefined) {
        const timeline = sources.midi === null ? null : await loadMidi(sources.midi, { bpm: this.bpm });
        if (token !== this.loadToken) return this; // a newer load() or dispose() took over
        this.currentTimeline = timeline;
        this.resync();
      }
      this.setState({
        // An audio error that arrived while the MIDI was loading keeps its "error" status.
        status: this.state.status === 'loading' ? 'ready' : this.state.status,
        hasMidi: this.currentTimeline !== null,
        duration: this.computeDuration(),
      });
      return this;
    } catch (error) {
      if (token === this.loadToken) {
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
    element.loop = this.state.loop;
    element.playbackRate = this.rate;

    const listen = (type: string, handler: () => void): void => {
      element.addEventListener(type, handler);
      this.elementListeners.push([type, handler]);
    };
    listen('play', () => this.setState({ playing: true, ended: false, blocked: false }));
    listen('pause', () => this.setState({ playing: false }));
    listen('ended', () => this.setState({ playing: false, ended: true }));
    listen('durationchange', () => this.setState({ duration: this.computeDuration() }));
    listen('error', () => {
      const detail = element.error?.message || `media error ${element.error?.code ?? 'unknown'}`;
      this.setState({ status: 'error', error: new Error(`Could not load audio: ${detail}`) });
    });

    this.mediaElement = element;
    this.resync();
    this.setState({
      hasAudio: true,
      playing: this.clock !== null || !element.paused,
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
      if (this.state.duration > 0 && this.position >= this.state.duration) this.position = 0;
      this.wallStart = now();
      this.setState({ playing: true, ended: false });
      return true;
    }
    try {
      await element.play();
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
      throw error;
    }
  }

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

  /** Jumps to a position in milliseconds. Events in between are not fired. */
  seek(ms: number): void {
    if (this.clock) return;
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
    const sub: Subscription = { match: createMatcher(filter), callback, fallback: options.fallback, hits: [] };
    this.subs.add(sub);
    this.syncLoop();
    return () => {
      this.subs.delete(sub);
      this.syncLoop();
    };
  }

  /** Calls `listener` on every frame, after the event callbacks. Returns the unsubscribe function. */
  onFrame(listener: (tick: MidiTick) => void): () => void {
    this.frameListeners.add(listener);
    this.syncLoop();
    return () => {
      this.frameListeners.delete(listener);
      this.syncLoop();
    };
  }

  /**
   * Injects an event as if it had just been played: from a keyboard handler, a WebSocket,
   * a test. It is delivered on the next frame, like every other event.
   */
  trigger(input: MidiEventInput | NoteSpec): void {
    const raw: MidiEventInput = typeof input === 'object' ? input : { note: input };
    const { note: noteSpec, ...rest } = raw;
    const event: MidiEvent = { ...rest, type: raw.type ?? 'noteOn', time: 0, live: true };
    const note = noteSpec === undefined ? null : parseNote(noteSpec);
    if (note !== null) event.note = note;
    if (event.type === 'noteOn' || event.type === 'noteOff') {
      if (note === null) throw new TypeError(`trigger(): ${String(noteSpec)} is not a MIDI note.`);
      event.channel ??= 0;
      event.velocity ??= event.type === 'noteOn' ? 100 : 0;
    }
    this.liveQueue.push(event);
  }

  /** True while the note is held, on the given channel or on any. */
  isNoteOn(note: NoteSpec, channel?: number): boolean {
    const number = parseNote(note);
    if (number === null) return false;
    if (channel !== undefined) return this.held.has((channel << 7) | number);
    for (const key of this.held.keys()) if ((key & 0x7f) === number) return true;
    return false;
  }

  /** Note numbers currently held on any channel, ascending. */
  getActiveNotes(): number[] {
    const notes = new Set<number>();
    for (const key of this.held.keys()) notes.add(key & 0x7f);
    return [...notes].sort((a, b) => a - b);
  }

  /**
   * Points the scheduler at a position without firing anything, so the next frame continues
   * from exactly there. Without this, events in the first frame after a seek would be lost.
   */
  private resync(position: number = this.time): void {
    const time = position + this.offset;
    // With a look-ahead, events in the first `offset` milliseconds of the piece have no earlier
    // moment to fire in, so at the very start they are kept and fire with the first frame.
    this.cursor = this.currentTimeline && position > 0 ? lowerBound(this.currentTimeline.events, time) : 0;
    this.lastTime = time;
    this.clearHeld();
  }

  private clearHeld(): void {
    if (this.held.size === 0) return;
    this.held.clear();
    this.activeNotesVersion++;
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

    // The built-in clock has to notice the end of the timeline itself.
    if (!this.clock && !this.mediaElement && this.state.playing) {
      const duration = this.state.duration;
      if (duration > 0 && this.time >= duration) {
        if (this.state.loop) {
          this.position = 0;
          this.wallStart = wall;
        } else {
          this.position = duration;
          this.setState({ playing: false, ended: true });
        }
      }
    }

    const position = this.time;
    const time = position + this.offset;
    const previous = this.lastTime;
    const running = this.state.playing;
    const fired: MidiEvent[] = [];
    const events = this.currentTimeline?.events;
    let delta = 0;

    if (events) {
      const continuous = running && time >= previous && time - previous <= this.maxCatchUp;
      if (continuous) {
        delta = time - previous;
      } else if (time !== previous) {
        // The clock jumped (external seek, loop restart, long stall): pick up from here without
        // replaying. A loop restart is picked up from the very start, so a downbeat at 0 survives.
        const wrapped = running && this.state.loop && time < previous && position < this.maxCatchUp;
        this.cursor = wrapped ? 0 : lowerBound(events, time);
        this.clearHeld();
      }
      if (running) {
        while (this.cursor < events.length && events[this.cursor].time <= time) fired.push(events[this.cursor++]);
      }
    }
    this.lastTime = time;

    if (this.liveQueue.length) {
      for (const event of this.liveQueue) {
        event.time = position;
        fired.push(event);
      }
      this.liveQueue = [];
    }

    for (const event of fired) {
      if (event.type === 'noteOn') {
        this.held.set(((event.channel ?? 0) << 7) | (event.note ?? 0), event.velocity ?? 0);
        this.activeNotesVersion++;
      } else if (event.type === 'noteOff') {
        if (this.held.delete(((event.channel ?? 0) << 7) | (event.note ?? 0))) this.activeNotesVersion++;
      }
    }

    const tick: MidiTick = { time: position, delta, dt };
    if (fired.length) {
      for (const sub of this.subs) {
        for (const event of fired) if (sub.match(event)) sub.hits.push(event);
      }
    }
    for (const sub of this.subs) {
      try {
        if (sub.hits.length) {
          const hits = sub.hits;
          sub.hits = [];
          sub.callback({ event: hits[hits.length - 1], events: hits, time: position, delta, dt });
        } else if (sub.fallback) {
          sub.fallback(tick);
        }
      } catch (error) {
        report(error);
      }
    }
    for (const listener of this.frameListeners) {
      try {
        listener(tick);
      } catch (error) {
        report(error);
      }
    }
  }

  /** Turns the internal requestAnimationFrame loop on or off. */
  setAutoUpdate(enabled: boolean): void {
    this.autoUpdate = enabled;
    this.syncLoop();
  }

  private readonly step = (): void => {
    this.raf = null;
    this.update();
    this.syncLoop();
  };

  private syncLoop(): void {
    const wanted =
      this.autoUpdate &&
      typeof requestAnimationFrame === 'function' &&
      (this.subs.size > 0 || this.frameListeners.size > 0 || this.state.playing);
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
      const event = decodeMidiMessage(message.data);
      if (event) this.trigger(event);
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
      if (this.inputCleanup === disconnect) this.inputCleanup = null;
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
    this.currentTimeline = null;
    this.position = 0;
    this.lastTime = NaN;
    this.liveQueue = [];
    this.clearHeld();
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

export function createMidiPlayer(options?: MidiPlayerOptions): MidiPlayer {
  return new MidiPlayer(options);
}
