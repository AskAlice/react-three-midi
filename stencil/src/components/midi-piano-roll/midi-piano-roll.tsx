import { Component, Element, h, Host, Prop, State, Watch } from '@stencil/core';
import { noteName, type MidiPlayer, type MidiScope, type MidiTick, type MidiTimeline, type TempoMap } from '../../midi';
import { followPlayer, type PlayerElement } from '../../utils/link';
import { playerStore } from '../../utils/player';
import { beatGrid, countdown, firstBeatFrom, nextNote, showsHint, toError, unreadableMidi, type BeatGrid } from '../shared';

const AHEAD = 4000; // milliseconds of music visible to the right of the playhead
const BEHIND = 1200;
const TRACK_COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff', '#ff8a5c', '#7be0ff'];
/** One bit per semitone of the octave: set for the black keys. */
const BLACK_KEYS = 0b010101001010;
/** Beat lines closer together than this many pixels are left out, and only the bar lines drawn. */
const MIN_BEAT_GAP = 7;
/** How far past what is needed the beat grid is worked out, so that it is rarely worked out again. */
const GRID_MARGIN = 60000;

/**
 * A scrolling piano roll of whatever the player has loaded, with bar and beat lines when a tempo
 * is known. Any MIDI file can be opened or dropped on it, with or without its audio, and a MIDI
 * keyboard can be connected to play along.
 *
 * It is 240 pixels high until the page says otherwise: give it a `height`, or let a grid or
 * flex container stretch it. It fills whatever box it is given.
 */
@Component({ tag: 'midi-piano-roll', styleUrl: 'midi-piano-roll.css', shadow: true })
export class MidiPianoRoll {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** How the part that is loaded at the start is described. */
  @Prop() name = 'MIDI part';
  @State() info = '';
  @State() listening = false;
  /** True once the player has been found: until then the buttons have nothing to work on. */
  @State() ready = false;
  /** What is said when no note is in view, such as "First note in 0:17". */
  @State() hint = '';

  private canvas?: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null = null;
  private midi?: MidiPlayer;
  private element?: PlayerElement;
  private scope?: MidiScope;
  private fileInput?: HTMLInputElement;
  private unlink?: () => void;
  private low = 48;
  private high = 72;
  private described: MidiTimeline | null = null;
  /** The part that was loaded from a file opened here, and the name of that file. Any other part is the page's own. */
  private opened?: { timeline: MidiTimeline; name: string };
  /** Length of the longest note, which is how far back a note that still shows can have begun. */
  private longest = 0;
  private firstNote = Infinity;
  private noteCount = 0;
  /** Velocity of each note held on the keyboard, 0 when it is not. */
  private readonly live = new Uint8Array(128);
  private disconnectKeyboard?: () => void;
  private loaded = false;

  // What the last drawing showed. A frame in which none of it changed draws nothing.
  private dirty = true;
  private drawnAt = NaN;
  private grid: BeatGrid | null = null;
  private gridTempo: TempoMap | null = null;
  private gridUntil = 0;
  // The note the hint counts down to, and the position it was looked up from.
  private hintFrom = NaN;
  private hintTime: number | null = null;

  componentDidLoad(): void {
    this.loaded = true;
    this.start();
  }

  // The first connect comes before there is a canvas and is left to componentDidLoad. Later
  // ones mean the element was moved in the document, and it follows its player again.
  connectedCallback(): void {
    if (this.loaded) this.start();
  }

  disconnectedCallback(): void {
    this.stop();
  }

  @Watch('player')
  playerChanged(): void {
    if (this.loaded) this.start();
  }

  private start(): void {
    this.stop();
    this.unlink = followPlayer(
      this.host,
      this.player,
      (midi, element) => {
        if (!this.host.isConnected) return;
        this.release();
        this.midi = midi;
        this.element = element;
        // Everything subscribed through the scope goes with it when the element leaves.
        const scope = (this.scope = midi.scope());
        const store = playerStore(midi);
        const observer = new ResizeObserver(() => this.resize());
        observer.observe(this.host);
        scope.add(() => observer.disconnect());
        scope.add(store.onChange('status', () => this.describe()));
        scope.add(
          store.onChange('error', (error) => {
            if (error) this.info = `That file could not be read. ${error.message}`;
          }),
        );
        // Whether the hint may show depends on these, and a paused player moves no clock to draw by.
        const redraw = (): void => void (this.dirty = true);
        for (const key of ['playing', 'blocked', 'error'] as const) scope.add(store.onChange(key, redraw));
        scope.onFrame(this.frame);
        // Notes played by hand arrive through the same `on()` as the file's.
        scope.on(
          (event) => event.live === true && (event.type === 'noteOn' || event.type === 'noteOff'),
          ({ events }) => {
            for (const event of events) {
              const note = event.note as number;
              if (event.type === 'noteOff') this.live[note] = 0;
              else {
                this.live[note] = Math.max(1, event.velocity ?? 100);
                // Grow the visible range so the played note is on screen.
                this.low = Math.min(this.low, note);
                this.high = Math.max(this.high, note);
              }
            }
            this.dirty = true;
          },
        );
        this.ready = true;
        this.described = null;
        this.describe();
        this.resize();
      },
      (error) => {
        // No player, or none any more: nothing to show, and nothing for the buttons to work on.
        this.release();
        this.midi = undefined;
        this.element = undefined;
        this.described = null;
        this.ready = false;
        this.hint = '';
        this.info = error.message;
        const canvas = this.canvas;
        this.context?.clearRect(0, 0, canvas?.clientWidth ?? 0, canvas?.clientHeight ?? 0);
      },
    );
  }

  private stop(): void {
    this.unlink?.();
    this.unlink = undefined;
    this.release();
  }

  /** Lets go of the player that was followed, and of the keyboard that played into it. */
  private release(): void {
    this.scope?.dispose();
    this.scope = undefined;
    this.disconnectKeyboard?.();
    this.disconnectKeyboard = undefined;
    this.live.fill(0);
    this.listening = false;
    this.dirty = true;
  }

  private describe(): void {
    const midi = this.midi;
    if (!midi) return;
    const timeline = midi.timeline;
    if (!timeline) {
      if (!this.described && midi.getState().status === 'loading') this.info = 'Loading the part.';
      return;
    }
    if (timeline === this.described) return;
    this.described = timeline;
    const notes = midi.eventsBetween(0, Infinity, 'noteOn');
    let low = 127;
    let high = 0;
    let longest = 0;
    for (const event of notes) {
      low = Math.min(low, event.note as number);
      high = Math.max(high, event.note as number);
      longest = Math.max(longest, event.duration ?? 120);
    }
    if (low > high) [low, high] = [48, 72];
    this.low = Math.max(0, low - 2);
    this.high = Math.min(127, high + 2);
    this.longest = longest;
    this.noteCount = notes.length;
    this.firstNote = notes.length ? notes[0].time : Infinity;
    this.hintFrom = NaN;
    this.dirty = true;

    // A file's name is for the part that came out of that file. Whatever is loaded after it, or
    // in another player, goes by the name the page gave.
    const parts = [this.opened?.timeline === timeline ? this.opened.name : this.name];
    if (timeline.format !== null) parts.push(`format ${timeline.format}`);
    const tracks = timeline.tracks.length || 1;
    parts.push(`${tracks} ${tracks === 1 ? 'track' : 'tracks'}`, `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`);
    if (timeline.bpm) parts.push(`${Math.round(timeline.bpm)} bpm`);
    const names = timeline.tracks.map((track) => track.name).filter(Boolean);
    this.info = parts.join(', ') + (names.length ? `. ${names.slice(0, 8).join(', ')}` : '');
  }

  private resize(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    // Both read before either is written: the box must not be measured half resized.
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    this.context = canvas.getContext('2d');
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    // Sizing a canvas empties it: draw at once, or the roll would blink while it is resized.
    if (this.midi) this.draw(this.midi.time + this.midi.offset);
  }

  private readonly frame = ({ time }: MidiTick): void => {
    const midi = this.midi;
    if (!midi) return;
    // The roll shows what is being played, which is where the player looks events up.
    const now = time + midi.offset;
    if (!this.dirty && now === this.drawnAt && midi.tempo === this.gridTempo) return;
    this.draw(now);
  };

  private draw(now: number): void {
    const { canvas, context, midi } = this;
    if (!canvas || !context || !midi) return;
    this.dirty = false;
    this.drawnAt = now;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const { low, high } = this;
    const rowHeight = height / (high - low + 1);
    const pxPerMs = width / (AHEAD + BEHIND);
    const playheadX = (width * BEHIND) / (AHEAD + BEHIND);
    const windowStart = now - BEHIND;
    const windowEnd = now + AHEAD;

    context.clearRect(0, 0, width, height);

    // Lanes: the black keys are a shade darker, every C is labelled.
    context.font = '12px Bahnschrift, "DIN Alternate", sans-serif';
    context.textBaseline = 'middle';
    for (let note = low; note <= high; note++) {
      const y = (high - note) * rowHeight;
      context.fillStyle = (BLACK_KEYS >> (note % 12)) & 1 ? 'rgba(10, 0, 20, 0.55)' : 'rgba(48, 0, 93, 0.35)';
      context.fillRect(0, y, width, rowHeight - 1);
      if (note % 12 === 0 && rowHeight >= 7) {
        context.fillStyle = '#a892c4';
        context.fillText(noteName(note), 6, y + rowHeight / 2);
      }
    }

    // Bars and beats. The grid is worked out when the tempo changes, not on every frame.
    const tempo = midi.tempo;
    if (tempo !== this.gridTempo || (tempo && windowEnd > this.gridUntil)) {
      this.gridTempo = tempo;
      this.gridUntil = Math.max(midi.duration, windowEnd) + GRID_MARGIN;
      this.grid = tempo ? beatGrid(tempo, this.gridUntil) : null;
    }
    const grid = this.grid;
    if (grid) {
      const { times, labels } = grid;
      let index = firstBeatFrom(times, windowStart);
      const beatGap = index + 1 < times.length ? (times[index + 1] - times[index]) * pxPerMs : Infinity;
      context.textBaseline = 'alphabetic';
      for (; index < times.length && times[index] <= windowEnd; index++) {
        const x = Math.round(playheadX + (times[index] - now) * pxPerMs);
        const bar = labels[index];
        if (bar) {
          context.fillStyle = 'rgba(255, 105, 180, 0.42)';
          context.fillRect(x, 0, 1, height);
          context.fillStyle = '#a892c4';
          context.fillText(bar, x + 5, height - 8);
        } else if (beatGap >= MIN_BEAT_GAP) {
          context.fillStyle = 'rgba(255, 105, 180, 0.16)';
          context.fillRect(x, 0, 1, height);
        }
      }
    }

    // Notes in view. A long note that began before the window is still found: the search
    // starts as far back as the longest note is long.
    const notes = midi.eventsBetween(windowStart - this.longest, windowEnd, 'noteOn');
    let visible = 0;
    for (const note of notes) {
      const length = note.duration ?? 120;
      if (note.time + length < windowStart) continue;
      visible++;
      const sounding = note.time <= now && now < note.time + length;
      context.globalAlpha = sounding ? 1 : 0.35 + (0.5 * (note.velocity ?? 100)) / 127;
      context.fillStyle = sounding ? '#ffffff' : TRACK_COLORS[(note.track ?? note.channel ?? 0) % TRACK_COLORS.length];
      context.fillRect(
        playheadX + (note.time - now) * pxPerMs,
        (high - (note.note as number)) * rowHeight + 1,
        Math.max(3, length * pxPerMs - 1),
        Math.max(2, rowHeight - 3),
      );
    }
    context.globalAlpha = 1;

    // Notes played by hand light up their whole lane.
    for (let note = low; note <= high; note++) {
      const velocity = this.live[note];
      if (!velocity) continue;
      context.fillStyle = `rgba(255, 210, 63, ${0.25 + (0.6 * velocity) / 127})`;
      context.fillRect(0, (high - note) * rowHeight, width, rowHeight - 1);
    }

    context.fillStyle = '#ffd23f';
    context.fillRect(playheadX - 1, 0, 2, height);

    this.updateHint(now, windowEnd, visible > 0);
  }

  /**
   * With nothing in view, says how long until there is. The demo song's drums come in after
   * twenty seconds, and a roll that is empty until then looks broken.
   */
  private updateHint(now: number, windowEnd: number, visible: boolean): void {
    const midi = this.midi;
    let hint = '';
    if (midi && this.described && !visible && showsHint(midi.getState(), midi.time)) {
      if (this.noteCount === 0) {
        this.hintTime = null;
        hint = 'This part has no notes.';
      } else {
        // Looked up once per stretch of silence: it stays right until playback gets there, or goes back.
        if (!(now >= this.hintFrom && (this.hintTime === null || this.hintTime >= windowEnd))) {
          this.hintFrom = now;
          this.hintTime = nextNote(midi, windowEnd, this.described.duration)?.time ?? null;
        }
        if (this.hintTime !== null) hint = `${now < this.firstNote ? 'First' : 'Next'} note in ${countdown(this.hintTime - now)}`;
      }
    }
    if (hint !== this.hint) this.hint = hint;
  }

  /** Goes to a second before the note the hint is about. */
  private skipAhead(button: HTMLElement): void {
    const midi = this.midi;
    if (!midi || this.hintTime === null) return;
    // The seek brings notes into view, which takes the hint and its button out of the page. A
    // button that has keyboard focus would take that along and leave it nowhere, so focus moves
    // first, to what the visitor is most likely to want next: play and pause.
    if (this.host.shadowRoot?.activeElement === button) this.moveFocus();
    midi.seek(Math.max(0, this.hintTime - midi.offset - 1000));
  }

  /** Puts keyboard focus on the player's transport when it shows one, and on this element's own first control otherwise. */
  private moveFocus(): void {
    const transport: (HTMLElement & { setFocus?: () => Promise<void> }) | null | undefined = this.element?.querySelector('midi-transport');
    if (transport?.getClientRects().length && typeof transport.setFocus === 'function') transport.setFocus().catch(() => {});
    else this.fileInput?.focus();
  }

  /** Any MIDI file can replace the loaded part. Without audio the player keeps time itself. */
  private async open(files: FileList | null | undefined): Promise<void> {
    const player = this.midi;
    if (!player) {
      this.info = 'There is no player to open the file in yet.';
      return;
    }
    const list = Array.from(files ?? []);
    const midi = list.find((file) => /\.(mid|midi|rmi|kar)$/i.test(file.name) || file.type.includes('midi'));
    const audio = list.find((file) => file.type.startsWith('audio/') && file !== midi);
    if (!midi && !audio) {
      this.info = 'Drop a MIDI file (.mid), optionally together with the audio that belongs to it.';
      return;
    }
    let bytes: ArrayBuffer | undefined;
    if (midi) {
      // Read and checked before the player is touched: a file that turns out not to be MIDI
      // changes nothing, and what was playing plays on with its audio.
      let problem: Error | null;
      try {
        bytes = await midi.arrayBuffer();
        problem = unreadableMidi(bytes);
      } catch (error) {
        problem = toError(error);
      }
      if (problem) {
        this.info = `${midi.name} could not be read. ${problem.message}`;
        return;
      }
    }
    // The roll may have been taken off this player while the file was read, and again while it loads.
    if (player !== this.midi) return;
    player.pause();
    try {
      // `bpm: null` drops any tempo override, so the new file plays at its own tempo.
      await player.load(bytes ? { midi: bytes, audio: audio ?? null, bpm: null } : { audio });
      if (player !== this.midi) return;
      if (midi && player.timeline) {
        // Named only now that the roll is known to be on the player the file went into: a roll
        // that moved on while it loaded shows another part, which is not this file.
        this.opened = { timeline: player.timeline, name: midi.name };
        this.described = null;
        this.describe();
      }
      player.seek(0);
      await player.play();
    } catch {
      // The reason is in player state and already on screen.
    }
  }

  private async toggleKeyboard(): Promise<void> {
    if (this.disconnectKeyboard) {
      this.disconnectKeyboard();
      this.disconnectKeyboard = undefined;
      this.live.fill(0);
      this.dirty = true;
      this.listening = false;
      return;
    }
    const scope = this.scope;
    if (!scope) {
      this.info = 'There is no player to connect a keyboard to yet.';
      return;
    }
    try {
      // Through the scope, so the keyboard is let go of when the element leaves the page.
      const disconnect = await scope.connectInput();
      if (scope.disposed) return;
      this.disconnectKeyboard = disconnect;
      this.listening = true;
      const names = scope.getState().inputs;
      this.info = names.length
        ? `Listening to ${names.join(', ')}. Play something.`
        : 'No MIDI device found yet. Plug one in and it is picked up automatically.';
    } catch (error) {
      this.info = `MIDI input is not available here. ${toError(error).message}`;
    }
  }

  render() {
    return (
      <Host
        onDragOver={(event: DragEvent) => event.preventDefault()}
        onDrop={(event: DragEvent) => {
          event.preventDefault();
          this.open(event.dataTransfer?.files);
        }}
      >
        <canvas ref={(element) => (this.canvas = element)} role="img" aria-label="Piano roll of the loaded MIDI part" />
        <p class="info" aria-live="polite">
          {this.info}
        </p>
        {this.hint ? (
          <p class="hint">
            <span>{this.hint}</span>
            {this.hintTime !== null ? (
              <button type="button" class="key" onClick={(event) => this.skipAhead(event.currentTarget as HTMLElement)}>
                Skip to it
              </button>
            ) : null}
          </p>
        ) : null}
        <div class="actions">
          <label class={{ key: true, file: true, off: !this.ready }}>
            Open a MIDI file
            <input
              type="file"
              accept=".mid,.midi,.rmi,.kar,audio/midi,audio/*"
              multiple
              disabled={!this.ready}
              ref={(element) => (this.fileInput = element)}
              onChange={(event) => this.open((event.target as HTMLInputElement).files)}
            />
          </label>
          <button type="button" class="key" disabled={!this.ready} onClick={() => this.toggleKeyboard()}>
            {this.listening ? 'Disconnect the keyboard' : 'Connect a keyboard'}
          </button>
        </div>
      </Host>
    );
  }
}
