import { Component, Element, h, Prop, State } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { findPlayer, formatTime, parsePads, playerStore, reportMissingPlayer, type Pad } from '../../utils/player';

/** Draws every note of the loaded part on one lane per pad, start to finish. */
@Component({ tag: 'midi-part-strip', styleUrl: 'midi-part-strip.css', shadow: true })
export class MidiPartStrip {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** The lanes, top to bottom, as `"Kick:36, Snare:40"`. */
  @Prop() notes = 'Kick:kick, Snare:snare';
  @State() summary = '';

  private canvas!: HTMLCanvasElement;
  private midi?: MidiPlayer;
  private offs: Array<() => void> = [];
  private loaded = false;
  private run = 0;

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

  private start(): void {
    this.stop();
    const run = this.run;
    findPlayer(this.host, this.player).then((midi) => {
      if (run !== this.run || !this.host.isConnected) return;
      this.midi = midi;
      const store = playerStore(midi);
      const observer = new ResizeObserver(() => this.draw());
      observer.observe(this.host);
      this.offs = [store.onChange('status', () => this.draw()), () => observer.disconnect()];
      this.draw();
    }, reportMissingPlayer);
  }

  private stop(): void {
    this.run++;
    for (const off of this.offs) off();
    this.offs = [];
  }

  private draw(): void {
    const timeline = this.midi?.timeline;
    if (!timeline || !this.canvas) return;
    const pads: Pad[] = parsePads(this.notes);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    const context = this.canvas.getContext('2d') as CanvasRenderingContext2D;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const laneHeight = height / pads.length;
    let count = 0;
    for (const event of timeline.events) {
      if (event.type !== 'noteOn') continue;
      count++;
      const lane = pads.findIndex((pad) => pad.note === event.note);
      if (lane === -1) continue;
      context.fillStyle = pads[lane].color;
      context.fillRect((event.time / timeline.duration) * width, lane * laneHeight + 5, 1.5, laneHeight - 10);
    }
    const tempo = timeline.bpm ? `, at ${Math.round(timeline.bpm)} beats a minute` : '';
    this.summary = `${count} notes over ${formatTime(timeline.duration)}${tempo}. ${pads.map((pad) => pad.name).join(', ')}, top to bottom.`;
  }

  render() {
    return [
      <canvas ref={(element) => (this.canvas = element as HTMLCanvasElement)} role="img" aria-label={`Every note of the part. ${this.summary}`} />,
      <p part="caption">
        <slot /> {this.summary}
      </p>,
    ];
  }
}
