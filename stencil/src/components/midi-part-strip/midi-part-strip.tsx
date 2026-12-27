import { Component, Element, h, Prop, State, Watch } from '@stencil/core';
import type { MidiPlayer, MidiScope } from '../../midi';
import { followPlayer } from '../../utils/link';
import { formatTime, playerStore, type Pad } from '../../utils/player';
import { barLines, positionText, readPads, seekByKey } from '../shared';

/**
 * Draws every note of the loaded part on one lane per pad, start to finish, with the bar lines
 * when a tempo is known, the loop region when one is set, and a playhead. Click or drag in it
 * to go somewhere; with the keyboard, the arrow keys go bar by bar.
 */
@Component({ tag: 'midi-part-strip', styleUrl: 'midi-part-strip.css', shadow: true })
export class MidiPartStrip {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** The lanes, top to bottom, as `"Kick:36, Snare:40"`. */
  @Prop() notes = 'Kick:kick, Snare:snare';
  @State() summary = '';

  private canvas?: HTMLCanvasElement;
  private seeker?: HTMLElement;
  private playhead?: HTMLElement;
  private midi?: MidiPlayer;
  private scope?: MidiScope;
  private loaded = false;
  private unlink?: () => void;
  private pads: Pad[] = [];
  /** The `notes` value the pads were read from, and why it could not be read when it could not. */
  private parsed?: string;
  private problem = '';
  // What the last drawing was made for: the playhead and the pointer go by the same numbers.
  private width = 0;
  private duration = 0;
  private shownX = NaN;
  private shownSecond = NaN;
  private dragging = false;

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

  @Watch('notes')
  notesChanged(): void {
    this.draw();
  }

  private start(): void {
    this.stop();
    this.unlink = followPlayer(
      this.host,
      this.player,
      (midi) => {
        if (!this.host.isConnected) return;
        this.release();
        this.midi = midi;
        // Everything subscribed through the scope goes with it when the element leaves.
        const scope = (this.scope = midi.scope());
        const store = playerStore(midi);
        const observer = new ResizeObserver(() => this.draw());
        observer.observe(this.host);
        scope.add(() => observer.disconnect());
        const redraw = (): void => this.draw();
        for (const key of ['status', 'duration', 'loop', 'loopStart', 'loopEnd'] as const) scope.add(store.onChange(key, redraw));
        scope.onFrame(({ time }) => this.place(time));
        this.draw();
      },
      () => {
        // No player, or none any more: the part that was drawn is not there to seek in.
        this.release();
        this.midi = undefined;
        const canvas = this.canvas;
        canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
        this.duration = 0;
        this.shownX = NaN;
        this.shownSecond = NaN;
        this.place(0);
        this.summary = '';
      },
    );
  }

  private stop(): void {
    this.unlink?.();
    this.unlink = undefined;
    this.release();
  }

  /** Lets go of the player that was followed. */
  private release(): void {
    this.scope?.dispose();
    this.scope = undefined;
    this.dragging = false;
  }

  private draw(): void {
    const { canvas, midi } = this;
    if (!canvas || !midi) return;
    if (this.parsed !== this.notes) {
      this.parsed = this.notes;
      const { pads, error } = readPads(this.notes);
      if (error) console.error(`<midi-part-strip> cannot read notes="${this.notes}":`, error);
      this.problem = error ? ` The lanes could not be read: ${error.message}` : '';
      this.pads = pads;
    }
    const pads = this.pads;
    const timeline = midi.timeline;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    // The strip spans the whole track: audio that runs on after the last note is part of it.
    const duration = Math.max(timeline?.duration ?? 0, midi.duration);
    this.width = width;
    this.duration = duration;
    this.shownX = NaN;
    this.shownSecond = NaN;
    this.place(midi.time);
    if (!timeline) {
      this.summary = midi.getState().status === 'loading' ? 'Loading the part.' : '';
      return;
    }
    // A part without length has every note at its start; nothing is divided by it.
    const scale = duration > 0 ? width / duration : 0;
    const style = getComputedStyle(this.host);
    const line = style.getPropertyValue('--line').trim() || 'rgba(255, 105, 180, 0.28)';
    const amber = style.getPropertyValue('--amber').trim() || '#ffd23f';

    const { loop, loopStart, loopEnd } = midi.getState();
    if (loop && loopStart !== null && loopEnd !== null) {
      const from = Math.min(width, loopStart * scale);
      const to = Math.min(width, loopEnd * scale);
      context.fillStyle = amber;
      context.globalAlpha = 0.14;
      context.fillRect(from, 0, Math.max(1, to - from), height);
      context.globalAlpha = 0.7;
      context.fillRect(from, 0, 1, height);
      context.fillRect(Math.max(from, to - 1), 0, 1, height);
      context.globalAlpha = 1;
    }

    context.fillStyle = line;
    for (const time of barLines(midi.tempo, duration, width)) context.fillRect(Math.round(time * scale), 0, 1, height);

    const lanes = new Int16Array(128).fill(-1);
    pads.forEach((pad, index) => {
      if (lanes[pad.note] === -1) lanes[pad.note] = index;
    });
    const laneHeight = height / Math.max(1, pads.length);
    const inset = Math.min(5, laneHeight / 4);
    let count = 0;
    for (const event of timeline.events) {
      if (event.type !== 'noteOn') continue;
      count++;
      const lane = lanes[event.note as number] ?? -1;
      if (lane === -1) continue;
      context.fillStyle = pads[lane].color;
      context.fillRect(event.time * scale, lane * laneHeight + inset, 1.5, laneHeight - 2 * inset);
    }
    const tempo = timeline.bpm ? `, at ${Math.round(timeline.bpm)} beats a minute` : '';
    const lanesText = pads.length ? ` ${pads.map((pad) => pad.name).join(', ')}, top to bottom.` : '';
    this.summary = `${count} ${count === 1 ? 'note' : 'notes'} over ${formatTime(timeline.duration)}${tempo}.${lanesText}${this.problem}`;
  }

  /** Moves the playhead, and tells the seek control where it is. Does nothing while neither has changed. */
  private place(time: number): void {
    const { playhead, seeker, duration } = this;
    if (!playhead || !seeker) return;
    const here = Math.min(Math.max(0, time), duration);
    const x = duration > 0 ? Math.round((here / duration) * this.width * 2) / 2 : -1;
    if (x !== this.shownX) {
      this.shownX = x;
      playhead.style.transform = `translateX(${Math.max(0, x)}px)`;
      playhead.hidden = x < 0;
    }
    const second = Math.floor(here / 1000);
    if (second !== this.shownSecond) {
      this.shownSecond = second;
      seeker.setAttribute('aria-valuemax', String(Math.round(duration / 1000)));
      seeker.setAttribute('aria-valuenow', String(Math.floor(here / 1000)));
      seeker.setAttribute('aria-valuetext', positionText(here, duration));
      if (duration > 0) seeker.removeAttribute('aria-disabled');
      else seeker.setAttribute('aria-disabled', 'true');
    }
  }

  private seekTo(ms: number): void {
    if (!this.midi) return;
    this.midi.seek(ms);
    this.place(ms);
  }

  private seekToPointer(event: PointerEvent): void {
    const seeker = this.seeker;
    if (!seeker || !(this.duration > 0)) return;
    const box = seeker.getBoundingClientRect();
    if (!(box.width > 0)) return;
    this.seekTo(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * this.duration);
  }

  private pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !(this.duration > 0)) return;
    this.dragging = true;
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // Without capture the drag simply ends at the edge of the strip.
    }
    this.seekToPointer(event);
  }

  private keyDown(event: KeyboardEvent): void {
    if (!this.midi || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = seekByKey(event.key, this.midi.time, this.duration, this.midi.tempo);
    if (target === null) return;
    event.preventDefault();
    this.seekTo(target);
  }

  render() {
    return [
      <div class="track">
        <canvas ref={(element) => (this.canvas = element)} role="img" aria-label={`Every note of the part. ${this.summary}`} />
        <div
          class="seek"
          ref={(element) => (this.seeker = element)}
          role="slider"
          tabindex="0"
          aria-label="Position in the part"
          aria-valuemin="0"
          onPointerDown={(event) => this.pointerDown(event)}
          onPointerMove={(event) => this.dragging && this.seekToPointer(event)}
          onPointerUp={() => (this.dragging = false)}
          onPointerCancel={() => (this.dragging = false)}
          onLostPointerCapture={() => (this.dragging = false)}
          onKeyDown={(event) => this.keyDown(event)}
        >
          <div class="playhead" hidden ref={(element) => (this.playhead = element)} />
        </div>
      </div>,
      <p part="caption">
        <slot /> {this.summary}
      </p>,
    ];
  }
}
