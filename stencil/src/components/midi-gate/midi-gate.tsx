import { Component, Element, h, Host, Prop, State, Watch } from '@stencil/core';
import type { MidiPlayer } from '../../midi';
import { followPlayer, queryAround, type PlayerElement } from '../../utils/link';
import { playerStore } from '../../utils/player';
import { gateView, toError, type GateView } from '../shared';

/** The element that has keyboard focus, looked for inside shadow roots too. */
function focused(): Element | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/**
 * Covers the page while there is a reason to: the track is loading, or the music has to be
 * started with a click, because the browser refused to play without one or because nothing
 * has started it yet. When the sources could not be loaded it says why.
 *
 * It is a modal dialog: while it is up, nothing behind it can be reached. Escape closes it.
 */
@Component({ tag: 'midi-gate', styleUrl: 'midi-gate.css', shadow: true })
export class MidiGate {
  @Element() host!: HTMLElement;
  /** CSS selector of the player to start, when this element is not inside one. */
  @Prop() player?: string;
  /** Text on the button. */
  @Prop() label = 'Start the music';
  /**
   * CSS selector of what gets keyboard focus once the visitor has closed the gate, when focus was
   * nowhere before it opened. Default: the `<midi-transport>` of the same `<midi-player>`.
   */
  @Prop() returnFocus?: string;
  /** Changes when a player has been found, so that the element draws itself again. */
  @State() found = 0;
  @State() started = false;
  @State() dismissed = false;
  /** Why `play()` failed, when it did for another reason than the browser wanting a click. */
  @State() failure: Error | null = null;

  private midi?: MidiPlayer;
  private element?: PlayerElement;
  private store?: ReturnType<typeof playerStore>;
  private offs: Array<() => void> = [];
  private unlink?: () => void;
  private dialog?: HTMLDialogElement;
  private startButton?: HTMLButtonElement;
  private closeButton?: HTMLButtonElement;
  private view: GateView = 'closed';
  private shown: GateView = 'closed';
  /** The visitor did something in the gate, so where focus goes next is theirs to expect. */
  private acted = false;
  /** Close events still to come from this element closing the dialog itself. */
  private closing = 0;

  // Runs on every connect, so the element still works after being moved in the document.
  // Nothing waits for it: <midi-player> only finishes loading once its children have, so a
  // child that made its own load wait for the player would wait forever.
  connectedCallback(): void {
    this.find();
  }

  disconnectedCallback(): void {
    this.unfollow();
    // Out of the document a dialog is no longer modal, but would still count as open.
    this.shut();
    this.shown = 'closed';
  }

  private unfollow(): void {
    this.unlink?.();
    this.unlink = undefined;
    this.unsubscribe();
  }

  private unsubscribe(): void {
    for (const off of this.offs) off();
    this.offs = [];
  }

  @Watch('player')
  find(): void {
    this.unfollow();
    this.unlink = followPlayer(
      this.host,
      this.player,
      (midi, element) => {
        this.unsubscribe();
        if (midi !== this.midi) {
          this.started = false;
          this.dismissed = false;
          this.failure = null;
        }
        this.midi = midi;
        this.element = element;
        const store = (this.store = playerStore(midi));
        if (store.state.playing) this.started = true;
        this.offs = [
          store.onChange('playing', (playing) => {
            if (!playing) return;
            this.started = true;
            this.failure = null;
          }),
          // A player that was emptied starts from the beginning: the next track is a first play again.
          store.onChange('status', (status) => {
            if (status !== 'idle') return;
            this.started = false;
            this.dismissed = false;
            this.failure = null;
          }),
          // News comes up even when the gate was closed by hand before.
          store.onChange('error', (error) => {
            if (error) this.dismissed = false;
          }),
          store.onChange('blocked', (blocked) => {
            if (blocked) this.dismissed = false;
          }),
        ];
        this.found++;
      },
      () => {
        // No player, or none any more: nothing to cover the page for.
        this.unsubscribe();
        this.midi = undefined;
        this.element = undefined;
        this.store = undefined;
        this.failure = null;
        this.found++;
      },
    );
  }

  private start(): void {
    this.acted = true;
    this.midi?.play().catch((error) => {
      this.failure = toError(error);
      this.dismissed = false;
    });
  }

  private dismiss(): void {
    this.acted = true;
    this.failure = null;
    this.dismissed = true;
  }

  private shut(): void {
    if (!this.dialog?.open) return;
    this.closing++;
    this.dialog.close();
  }

  /**
   * The dialog closed. When that was not this element's doing, it was the visitor's: Escape.
   * The event arrives a moment after the closing, by which time the dialog may be up again.
   */
  private closed(): void {
    if (this.closing > 0) {
      this.closing--;
      return;
    }
    if (this.dialog?.open || this.view === 'closed') return;
    this.dismiss();
  }

  componentDidRender(): void {
    this.sync();
  }

  /** Opens and closes the dialog to match what there is to show, and looks after focus. */
  private sync(): void {
    const dialog = this.dialog;
    if (!dialog || !this.host.isConnected) return;
    const view = this.view;
    const changed = view !== this.shown;
    this.shown = view;
    if (view === 'closed') {
      this.shut();
      if (changed) this.handBack();
      return;
    }
    if (!dialog.open) {
      this.acted = false;
      // Modal: the page behind it is out of reach of the pointer, the keyboard and screen readers.
      try {
        dialog.showModal();
      } catch {
        // No modal dialogs here: it still covers the page, as a plain one.
        dialog.setAttribute('open', '');
      }
    }
    // What can be done now gets focus when it appears, as when the start button follows the loading text.
    const primary = view === 'start' ? this.startButton : view === 'error' ? this.closeButton : undefined;
    if (changed && primary && (dialog === focused() || !dialog.contains(focused()))) primary.focus();
  }

  /**
   * Closing the dialog puts focus back where it was. On a page that has just loaded that is
   * nowhere, which would leave a keyboard user at the top of the document after pressing the
   * start button; they are taken to the transport instead.
   */
  private handBack(): void {
    if (!this.acted) return;
    this.acted = false;
    const current = focused();
    if (current && current !== document.body && current !== document.documentElement) return;
    // Looked for as the player is: from inside a shadow root too.
    const target = this.returnFocus ? queryAround(this.host, this.returnFocus) : this.element?.querySelector('midi-transport');
    const element = target as (HTMLElement & { setFocus?: () => Promise<void> }) | null | undefined;
    if (typeof element?.setFocus === 'function') element.setFocus().catch(() => {});
    else element?.focus?.();
  }

  render() {
    const state = this.store ? this.store.state : null;
    // A failed start is shown like a failed load, with its own reason.
    const error = this.failure ?? state?.error ?? null;
    const view = (this.view = gateView({
      state: state && { status: state.status, error, playing: state.playing, blocked: state.blocked },
      started: this.started,
      dismissed: this.dismissed,
    }));
    const title = view === 'error' ? (this.failure ? 'The music could not be started.' : 'The track could not be loaded.') : '';
    return (
      <Host hidden={view === 'closed'}>
        <dialog
          ref={(element) => (this.dialog = element)}
          data-view={view}
          role={view === 'error' ? 'alertdialog' : undefined}
          aria-label={view === 'error' ? title : view === 'loading' ? 'Loading the track' : this.label}
          aria-describedby={view === 'closed' ? undefined : 'about'}
          onClose={() => this.closed()}
        >
          {view === 'loading' ? (
            <p id="about" class="wait" role="status">
              Loading the track…
            </p>
          ) : null}
          {view === 'start' ? (
            <button type="button" class="start" autofocus ref={(element) => (this.startButton = element)} onClick={() => this.start()}>
              {this.label}
            </button>
          ) : null}
          {view === 'start' ? (
            <p id="about">
              <slot>Browsers only play sound after a click.</slot>
            </p>
          ) : null}
          {view === 'error' ? <p class="title">{title}</p> : null}
          {view === 'error' ? (
            <p id="about" class="reason">
              {error?.message}
            </p>
          ) : null}
          {view === 'error' ? (
            <button type="button" class="close" autofocus ref={(element) => (this.closeButton = element)} onClick={() => this.dismiss()}>
              Close
            </button>
          ) : null}
        </dialog>
      </Host>
    );
  }
}
