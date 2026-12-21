import { Component, Element, h, Host, Prop, State } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { findPlayer, playerStore, reportMissingPlayer } from '../../utils/player';

/**
 * Covers the page with a start button until the music is playing, because browsers only allow
 * sound after a click. Shows the reason instead when the sources could not be loaded.
 */
@Component({ tag: 'midi-gate', styleUrl: 'midi-gate.css', shadow: true })
export class MidiGate {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to start, when this element is not inside one. */
  @Prop() player?: string;
  /** Text on the button. */
  @Prop() label = 'Start the music';
  @State() ready = false;
  @State() started = false;

  private midi!: MidiPlayer;
  private store!: ReturnType<typeof playerStore>;
  private off?: () => void;

  // Not awaited by Stencil on purpose: <midi-player> only finishes loading once its children
  // have, so a child that made its own load wait for the player would wait forever.
  componentWillLoad(): void {
    findPlayer(this.host, this.player).then((midi) => {
      this.midi = midi;
      this.store = playerStore(midi);
      this.started = this.store.state.playing;
      this.off = this.store.onChange('playing', (playing) => {
        if (playing) this.started = true;
      });
      this.ready = true;
    }, reportMissingPlayer);
  }

  disconnectedCallback(): void {
    this.off?.();
  }

  render() {
    if (!this.ready) return <Host hidden />;
    const { error } = this.store.state;
    if (error) {
      return (
        <Host role="alert">
          <p>The track could not be loaded. {error.message}</p>
        </Host>
      );
    }
    if (this.started) return <Host hidden />;
    return (
      <Host>
        <button type="button" class="start" onClick={() => this.midi.play()}>
          {this.label}
        </button>
        <p>
          <slot>Browsers only play sound after a click.</slot>
        </p>
      </Host>
    );
  }
}
