import { Component, Element, Event, EventEmitter, h, Prop, Watch } from '@stencil/core';
import { noteNumber } from '../../midi';
import { NightWalk } from '../../scenes/night-walk';
import { findPlayer } from '../../utils/player';

/**
 * The night walk: a walker on a wire landscape, among crystals, under stars. Three drums
 * recolour her and reshape the terrain; the audio spectrum drives the rest.
 */
@Component({ tag: 'midi-night-walk', styleUrl: 'midi-night-walk.css', shadow: true })
export class MidiNightWalk {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to follow, when this element is not inside one. */
  @Prop() player?: string;
  /** Folder that holds the `scifi`, `crystal` and `weaver` model folders. */
  @Prop() assets = 'assets';
  /** Draw the walker's body as wire. */
  @Prop() wireframe = true;
  /** Let the camera travel with the walker instead of watching her walk away. */
  @Prop() cameraKeepsPace = true;
  /** Show a second walker beside the first. */
  @Prop() secondWalker = false;
  /** The note that recolours her body. A number, a pitch (C2) or a drum name. */
  @Prop() kick: string | number = 36;
  /** The note that recolours her dress and reshapes the terrain. */
  @Prop() snare: string | number = 40;
  /** The note that recolours her hair. */
  @Prop() tom: string | number = 41;

  /** Fires once the scene is drawing. */
  @Event() sceneReady!: EventEmitter<void>;

  private canvas!: HTMLCanvasElement;
  private scene?: NightWalk;
  private observer?: ResizeObserver;

  async componentDidLoad(): Promise<void> {
    const player = await findPlayer(this.host, this.player);
    if (!this.host.isConnected) return;
    this.scene = new NightWalk({
      canvas: this.canvas,
      player,
      assets: this.assets.replace(/\/$/, ''),
      kick: noteNumber(this.kick),
      snare: noteNumber(this.snare),
      tom: noteNumber(this.tom),
    });
    this.apply();
    this.observer = new ResizeObserver(() => this.scene?.resize());
    this.observer.observe(this.host);
    this.sceneReady.emit();
  }

  disconnectedCallback(): void {
    this.observer?.disconnect();
    this.scene?.dispose();
    this.scene = undefined;
  }

  @Watch('wireframe')
  @Watch('cameraKeepsPace')
  @Watch('secondWalker')
  apply(): void {
    if (!this.scene) return;
    this.scene.wireframe = this.wireframe;
    this.scene.cameraKeepsPace = this.cameraKeepsPace;
    this.scene.secondWalker = this.secondWalker;
  }

  render() {
    return <canvas ref={(element) => (this.canvas = element as HTMLCanvasElement)} aria-label="A figure walking across a glowing wire landscape" />;
  }
}
