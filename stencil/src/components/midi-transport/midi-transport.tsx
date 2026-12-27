import { Component, Element, h, Host, Listen, Method, Prop, State, Watch } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { ancestors, followPlayer, type PlayerElement } from '../../utils/link';
import { formatTime, playerStore } from '../../utils/player';
import { barBeat, claimKey, nearestToFocus, positionText, seekStep, usesSpace } from '../shared';

/** Every transport that is in a document: a key press is for one of them. */
const transports = new Set<MidiTransport>();

/** The element in the document itself that holds a node: the node, or the outermost shadow host around it. */
function inDocument(node: Node): Node {
  for (let root = node.getRootNode(); root instanceof ShadowRoot; root = node.getRootNode()) node = root.host;
  return node;
}

/** Sorts the transports as they come in the page. */
function byPageOrder(a: MidiTransport, b: MidiTransport): number {
  const position = inDocument(a.host).compareDocumentPosition(inDocument(b.host));
  return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : position & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
}

/**
 * Play / pause, a clock, the bar and beat when a tempo is known, and a seek bar for the
 * surrounding `<midi-player>`.
 *
 * Space toggles playback, unless it was pressed in a field, on a button or on anything else that
 * uses the key itself. One press is for one player: on a page with several, the transport that
 * keyboard focus is in or nearest to answers (being inside its `<midi-player>` counts), and with
 * focus nowhere in particular the first transport on the page does. A transport that is not
 * displayed does not answer, and neither does one with the `no-shortcut` attribute, which is how a
 * page keeps the key for itself. A key pressed in a transport with `no-shortcut`, or in its
 * `<midi-player>`, is not passed on to the transport of another player either.
 */
@Component({ tag: 'midi-transport', styleUrl: 'midi-transport.css', shadow: true })
export class MidiTransport {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to control, when this element is not inside one. */
  @Prop() player?: string;
  /**
   * Leaves the Space key alone: this transport then only plays and pauses when its button is
   * pressed, and Space pressed in it or in its player starts no other player.
   */
  @Prop() noShortcut = false;
  /** Changes when another player has been found, so that the element draws itself again. */
  @State() found = 0;
  /** Why there is no player to control, when there is none. */
  @State() missing = '';

  private midi?: MidiPlayer;
  private element?: PlayerElement;
  private store?: ReturnType<typeof playerStore>;
  private button?: HTMLButtonElement;
  private unfollow?: () => void;

  /** Moves keyboard focus to the play button. */
  @Method() async setFocus(): Promise<void> {
    this.button?.focus();
  }

  // Runs on every connect, so the element still works after being moved in the document.
  // Nothing waits for it: <midi-player> only finishes loading once its children have, so a
  // child that made its own load wait for the player would wait forever.
  connectedCallback(): void {
    transports.add(this);
    this.follow();
  }

  disconnectedCallback(): void {
    transports.delete(this);
    this.unfollow?.();
    this.unfollow = undefined;
  }

  @Watch('player')
  follow(): void {
    this.unfollow?.();
    this.unfollow = followPlayer(
      this.host,
      this.player,
      (midi, element) => {
        this.midi = midi;
        this.element = element;
        this.store = playerStore(midi);
        this.missing = '';
        this.found++;
      },
      (error) => {
        this.midi = undefined;
        this.element = undefined;
        this.store = undefined;
        this.missing = error.message;
        this.found++;
      },
    );
  }

  /** Whether the Space key may be for this transport: it has a player, is on screen, and was not told to leave the key alone. */
  private takesKeys(): boolean {
    return !this.noShortcut && this.midi !== undefined && this.host.getClientRects().length > 0;
  }

  /**
   * How near this transport lies to where a key was pressed: how many steps outwards from there
   * the transport is reached, or the player it controls. -1 when the key was pressed in neither.
   */
  private stepsFrom(path: readonly unknown[]): number {
    if (this.midi === undefined) return -1;
    const host = path.indexOf(this.host);
    const element = this.element ? path.indexOf(this.element) : -1;
    if (host < 0) return element;
    return element < 0 ? host : Math.min(host, element);
  }

  @Listen('keydown', { target: 'window' })
  onKey(event: KeyboardEvent): void {
    // Shift+Space scrolls the page back up, and is left to.
    if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    // Every transport on the page hears the key. The first to hear it decides for all of them
    // which one it is for, so that one press never reaches two players, or one player twice.
    if (!claimKey(event)) return;
    const path = event.composedPath();
    if (usesSpace(path)) return;
    // Space where a player has the shortcut switched off must not start some other player: only
    // another transport of the same player may still answer. That holds for the transport, or
    // the player, nearest to where the key was pressed: a player with its own transport inside
    // the element of one that has the key switched off still gets its key.
    let keeper: MidiTransport | undefined;
    let keptAt = Infinity;
    let heardAt = Infinity;
    for (const transport of transports) {
      const steps = transport.stepsFrom(path);
      if (steps < 0) continue;
      if (transport.noShortcut) {
        if (steps < keptAt) [keeper, keptAt] = [transport, steps];
      } else if (transport.takesKeys() && steps < heardAt) heardAt = steps;
    }
    const kept = keeper && keptAt <= heardAt ? keeper.midi : undefined;
    const listening = [...transports]
      .filter((transport) => transport.takesKeys() && (kept === undefined || transport.midi === kept))
      .sort(byPageOrder);
    const chosen = nearestToFocus(
      listening.map((transport) => ({ transport, chains: [ancestors(transport.host), ancestors(transport.element)] })),
      path,
    );
    if (!chosen) return;
    // Also while the key is held down: the repeats would scroll the page.
    event.preventDefault();
    if (!event.repeat) chosen.transport.toggle();
  }

  private toggle(): void {
    this.midi?.toggle().catch(() => {
      // Why it would not play is in player state, which is on screen.
    });
  }

  render() {
    const state = this.store?.state;
    const playing = state?.playing ?? false;
    const duration = state?.duration ?? 0;
    const time = Math.min(state?.time ?? 0, duration);
    const position = barBeat(state?.bar ?? 0, state?.beat ?? 0);
    const loading = !state || state.status === 'loading';
    const error = state?.error ?? null;
    return (
      <Host>
        <button
          type="button"
          class={{ key: true, playing }}
          disabled={!state}
          ref={(element) => (this.button = element)}
          onClick={() => this.toggle()}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <span class="clock">
          {formatTime(state?.time ?? 0)} / {formatTime(duration)}
        </span>
        {error ? (
          <span class="aside problem" role="status" title={error.message}>
            Not loaded
          </span>
        ) : this.missing ? (
          <span class="aside problem" role="status" title={this.missing}>
            No player
          </span>
        ) : loading ? (
          <span class="aside" role="status">
            Loading…
          </span>
        ) : position ? (
          <span class="aside bars">
            <span aria-hidden="true">{position}</span>
            <span class="unseen">
              bar {state?.bar}, beat {state?.beat}
            </span>
          </span>
        ) : null}
        <input
          class="seek"
          type="range"
          aria-label="Position in the track"
          aria-valuetext={positionText(time, duration)}
          min="0"
          max={Math.max(1, Math.round(duration))}
          step={seekStep(duration)}
          value={time}
          disabled={!state || duration <= 0}
          onInput={(event) => this.midi?.seek(Number((event.target as HTMLInputElement).value))}
        />
      </Host>
    );
  }
}
