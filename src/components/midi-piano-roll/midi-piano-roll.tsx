import { Component, Element, h, Host, Prop, State } from '@stencil/core';
import { noteName, type MidiEvent, type MidiPlayer, type MidiTimeline } from '../../midi';
import { findPlayer, playerStore, reportMissingPlayer } from '../../utils/player';

const AHEAD = 4000; // milliseconds of music visible to the right of the playhead
const BEHIND = 1200;
const TRACK_COLORS = ['#ff69b4', '#ffd23f', '#3ee6d0', '#9d7bff', '#ff8a5c', '#7be0ff'];

/**
 * A scrolling piano roll of whatever the player has loaded. Any MIDI file can be opened or
 * dropped on it, with or without its audio, and a MIDI keyboard can be connected to play along.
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

  private canvas!: HTMLCanvasElement;
  private midi!: MidiPlayer;
  private notes: MidiEvent[] = [];
  private low = 48;
  private high = 72;
  private described: MidiTimeline | null = null;
  private currentName = '';
  private readonly live = new Map<number, number>();
  private offs: Array<() => void> = [];
  private disconnectKeyboard?: () => void;
  private loaded = false;
  private run = 0;

  componentDidLoad(): void {
    this.loaded = true;
    this.currentName = this.name;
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

  private start(): void {
    this.stop();
    const run = this.run;
    findPlayer(this.host, this.player).then((midi) => {
      if (run !== this.run || !this.host.isConnected) return;
      this.midi = midi;
      const store = playerStore(midi);
      const observer = new ResizeObserver(() => this.resize());
      observer.observe(this.host);
      this.offs = [
        () => observer.disconnect(),
        store.onChange('status', () => this.describe()),
        store.onChange('error', (error) => {
          if (error) this.info = `That file could not be read. ${error.message}`;
        }),
        midi.onFrame(({ time }) => this.draw(time)),
        // Notes played by hand arrive through the same `on()` as the file's.
        midi.on(
          (event) => event.live === true && (event.type === 'noteOn' || event.type === 'noteOff'),
          ({ events }) => {
            for (const event of events) {
              const note = event.note as number;
              if (event.type === 'noteOff') this.live.delete(note);
              else {
                this.live.set(note, event.velocity ?? 100);
                // Grow the visible range so the played note is on screen.
                this.low = Math.min(this.low, note);
                this.high = Math.max(this.high, note);
              }
            }
          },
        ),
      ];
      this.resize();
      this.describe();
    }, reportMissingPlayer);
  }

  private stop(): void {
    this.run++;
    for (const off of this.offs) off();
    this.offs = [];
    this.disconnectKeyboard?.();
    this.disconnectKeyboard = undefined;
    this.live.clear();
    this.listening = false;
  }

  private describe(): void {
    const timeline = this.midi.timeline;
    if (!timeline || timeline === this.described) return;
    this.described = timeline;
    this.notes = timeline.events.filter((event) => event.type === 'noteOn');
    let low = 127;
    let high = 0;
    for (const event of this.notes) {
      low = Math.min(low, event.note as number);
      high = Math.max(high, event.note as number);
    }
    if (low > high) [low, high] = [48, 72];
    this.low = Math.max(0, low - 2);
    this.high = Math.min(127, high + 2);

    const parts = [this.currentName];
    if (timeline.format !== null) parts.push(`format ${timeline.format}`);
    parts.push(`${timeline.tracks.length || 1} ${timeline.tracks.length === 1 ? 'track' : 'tracks'}`, `${this.notes.length} notes`);
    if (timeline.bpm) parts.push(`${Math.round(timeline.bpm)} bpm`);
    const names = timeline.tracks.map((track) => track.name).filter(Boolean);
    this.info = parts.join(', ') + (names.length ? `. ${names.slice(0, 8).join(', ')}` : '');
  }

  private resize(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.canvas.clientWidth * ratio);
    this.canvas.height = Math.round(this.canvas.clientHeight * ratio);
    (this.canvas.getContext('2d') as CanvasRenderingContext2D).setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /** Index of the first note that starts at or after `time`. */
  private firstNoteFrom(time: number): number {
    let from = 0;
    let to = this.notes.length;
    while (from < to) {
      const middle = (from + to) >>> 1;
      if (this.notes[middle].time < time) from = middle + 1;
      else to = middle;
    }
    return from;
  }

  private draw(time: number): void {
    const context = this.canvas.getContext('2d') as CanvasRenderingContext2D;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const { low, high } = this;
    const rowHeight = height / (high - low + 1);
    const pxPerMs = width / (AHEAD + BEHIND);
    const playheadX = (width * BEHIND) / (AHEAD + BEHIND);
    const xOf = (ms: number): number => playheadX + (ms - time) * pxPerMs;
    const yOf = (note: number): number => (high - note) * rowHeight;

    context.clearRect(0, 0, width, height);

    // Lanes: the black keys are a shade darker, every C is labelled.
    context.font = '12px Bahnschrift, "DIN Alternate", sans-serif';
    context.textBaseline = 'middle';
    for (let note = low; note <= high; note++) {
      const black = [1, 3, 6, 8, 10].includes(note % 12);
      context.fillStyle = black ? 'rgba(10, 0, 20, 0.55)' : 'rgba(48, 0, 93, 0.35)';
      context.fillRect(0, yOf(note), width, rowHeight - 1);
      if (note % 12 === 0 && rowHeight >= 7) {
        context.fillStyle = '#a892c4';
        context.fillText(noteName(note), 6, yOf(note) + rowHeight / 2);
      }
    }

    // Notes in view. A long note that began before the window is found by starting a little early.
    const windowStart = time - BEHIND;
    for (let index = this.firstNoteFrom(windowStart - 20000); index < this.notes.length; index++) {
      const note = this.notes[index];
      if (note.time > time + AHEAD) break;
      const length = note.duration ?? 120;
      if (note.time + length < windowStart) continue;
      const sounding = note.time <= time && time < note.time + length;
      context.globalAlpha = sounding ? 1 : 0.35 + (0.5 * (note.velocity ?? 100)) / 127;
      context.fillStyle = sounding ? '#ffffff' : TRACK_COLORS[(note.track ?? note.channel ?? 0) % TRACK_COLORS.length];
      context.fillRect(xOf(note.time), yOf(note.note as number) + 1, Math.max(3, length * pxPerMs - 1), Math.max(2, rowHeight - 3));
    }
    context.globalAlpha = 1;

    // Notes played by hand light up their whole lane.
    for (const [note, velocity] of this.live) {
      if (note < low || note > high) continue;
      context.fillStyle = `rgba(255, 210, 63, ${0.25 + (0.6 * velocity) / 127})`;
      context.fillRect(0, yOf(note), width, rowHeight - 1);
    }

    context.fillStyle = '#ffd23f';
    context.fillRect(playheadX - 1, 0, 2, height);
  }

  /** Any MIDI file can replace the loaded part. Without audio the player keeps time itself. */
  private async open(files: FileList | null | undefined): Promise<void> {
    const list = Array.from(files ?? []);
    const midi = list.find((file) => /\.(mid|midi|rmi|kar)$/i.test(file.name) || file.type.includes('midi'));
    const audio = list.find((file) => file.type.startsWith('audio/') && file !== midi);
    if (!midi && !audio) {
      this.info = 'Drop a MIDI file (.mid), optionally together with the audio that belongs to it.';
      return;
    }
    this.midi.pause();
    if (midi) this.currentName = midi.name;
    try {
      // `bpm: null` drops any tempo override, so the new file plays at its own tempo.
      await this.midi.load(midi ? { midi, audio: audio ?? null, bpm: null } : { audio });
      this.midi.seek(0);
      await this.midi.play();
    } catch {
      // The reason is in player state and already on screen.
    }
  }

  private async toggleKeyboard(): Promise<void> {
    if (this.disconnectKeyboard) {
      this.disconnectKeyboard();
      this.disconnectKeyboard = undefined;
      this.live.clear();
      this.listening = false;
      return;
    }
    try {
      this.disconnectKeyboard = await this.midi.connectInput();
      this.listening = true;
      const names = this.midi.getState().inputs;
      this.info = names.length
        ? `Listening to ${names.join(', ')}. Play something.`
        : 'No MIDI device found yet. Plug one in and it is picked up automatically.';
    } catch (error) {
      this.info = `MIDI input is not available here. ${(error as Error).message}`;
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
        <canvas ref={(element) => (this.canvas = element as HTMLCanvasElement)} aria-label="Piano roll of the loaded MIDI part" />
        <p class="info" aria-live="polite">
          {this.info}
        </p>
        <div class="actions">
          <label class="key file">
            Open a MIDI file
            <input
              type="file"
              accept=".mid,.midi,.rmi,.kar,audio/midi,audio/*"
              multiple
              onChange={(event) => this.open((event.target as HTMLInputElement).files)}
            />
          </label>
          <button type="button" class="key" onClick={() => this.toggleKeyboard()}>
            {this.listening ? 'Disconnect the keyboard' : 'Connect a keyboard'}
          </button>
        </div>
      </Host>
    );
  }
}
