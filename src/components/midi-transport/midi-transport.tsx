import { Component, Element, h, Host, Listen, Prop, State } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { findPlayer, formatTime, playerStore, reportMissingPlayer } from '../../utils/player';

/** Play / pause, a clock and a seek bar for the surrounding `<midi-player>`. Space toggles playback. */
@Component({ tag: 'midi-transport', styleUrl: 'midi-transport.css', shadow: true })
export class MidiTransport {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to control, when this element is not inside one. */
  @Prop() player?: string;
  @State() ready = false;

  private midi!: MidiPlayer;
  private store!: ReturnType<typeof playerStore>;

  // Not awaited by Stencil on purpose: <midi-player> only finishes loading once its children
  // have, so a child that made its own load wait for the player would wait forever.
  componentWillLoad(): void {
    findPlayer(this.host, this.player).then((midi) => {
      this.midi = midi;
      this.store = playerStore(midi);
      this.ready = true;
    }, reportMissingPlayer);
  }

  @Listen('keydown', { target: 'window' })
  onKey(event: KeyboardEvent): void {
    const target = event.composedPath()[0] as HTMLElement | undefined;
    if (event.code !== 'Space' || !this.ready || target?.closest?.('button, input, select, textarea')) return;
    event.preventDefault();
    this.midi.toggle();
  }

  render() {
    if (!this.ready) return <Host />;
    const { playing, time, duration } = this.store.state;
    return (
      <Host>
        <button type="button" class="key" aria-pressed={playing ? 'true' : 'false'} onClick={() => this.midi.toggle()}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <span class="clock">
          {formatTime(time)} / {formatTime(duration)}
        </span>
        <input
          class="seek"
          type="range"
          aria-label="Position in the track"
          min="0"
          max={Math.max(1, Math.round(duration))}
          step="100"
          value={Math.min(time, duration)}
          onInput={(event) => this.midi.seek(Number((event.target as HTMLInputElement).value))}
        />
      </Host>
    );
  }
}
