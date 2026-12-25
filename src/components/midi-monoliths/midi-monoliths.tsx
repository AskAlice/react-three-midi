import { Component, Element, h, Prop, Watch } from '@stencil/core';
import { createEnvelope, type MidiEnvelope, type MidiPlayer } from '../../midi';
import { KitScene } from '../../scenes/kit-scene';
import { findPlayer, parsePads, reportMissingPlayer } from '../../utils/player';

/** One block per note, raised on every hit, inside a ring that follows the audio spectrum. */
@Component({ tag: 'midi-monoliths', styleUrl: 'midi-monoliths.css', shadow: true })
export class MidiMonoliths {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** The blocks, as `"Kick:36, Snare:40:#ffd23f"`: name, note and optionally a colour. */
  @Prop() notes = 'Kick:kick, Snare:snare';
  /** How long a block takes to settle after a hit, in milliseconds. */
  @Prop() decay = 320;
  /** Turn the blocks slowly. */
  @Prop() spin = true;

  private canvas!: HTMLCanvasElement;
  private midi?: MidiPlayer;
  private scene?: KitScene;
  private envelopes: MidiEnvelope[] = [];
  private stopFrames?: () => void;
  private observer?: ResizeObserver;
  private loaded = false;
  private run = 0;

  componentDidLoad(): void {
    this.loaded = true;
    this.start();
  }

  // The first connect comes before there is a canvas and is left to componentDidLoad. Later
  // ones mean the element was moved in the document, and the scene is built again.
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
      const scene = (this.scene = new KitScene(this.canvas));
      this.follow();
      // One envelope per block, read here in the render loop: nothing re-renders per frame.
      this.stopFrames = midi.onFrame(({ dt }) => scene.render(this.envelopes.map((envelope) => envelope.current), midi.audio.frequency, dt));
      this.observer = new ResizeObserver(() => scene.resize());
      this.observer.observe(this.host);
    }, reportMissingPlayer);
  }

  private stop(): void {
    this.run++;
    this.observer?.disconnect();
    this.observer = undefined;
    this.stopFrames?.();
    this.stopFrames = undefined;
    for (const envelope of this.envelopes) envelope.dispose();
    this.envelopes = [];
    this.scene?.dispose();
    this.scene = undefined;
  }

  @Watch('notes')
  @Watch('decay')
  follow(): void {
    if (!this.midi || !this.scene) return;
    for (const envelope of this.envelopes) envelope.dispose();
    const pads = parsePads(this.notes);
    const midi = this.midi;
    this.envelopes = pads.map((pad) => createEnvelope(midi, pad.note, { decay: this.decay }));
    this.scene.setColors(pads.map((pad) => pad.color));
    this.scene.spin = this.spin;
  }

  @Watch('spin')
  applySpin(): void {
    if (this.scene) this.scene.spin = this.spin;
  }

  render() {
    return <canvas ref={(element) => (this.canvas = element as HTMLCanvasElement)} aria-label="Coloured blocks that jump with the drums" />;
  }
}
