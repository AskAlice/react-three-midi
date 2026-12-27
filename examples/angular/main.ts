// Angular's just-in-time compiler: this example is served by Vite rather than the Angular CLI.
import '@angular/compiler';
import { afterNextRender, Component, computed, DestroyRef, Directive, ElementRef, effect, inject, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { createMidiPlayer } from 'react-three-midi';
import { injectMidiAction, injectMidiPlayer, injectMidiSnapshot, provideMidiPlayer } from 'react-three-midi/angular';
import '../shared/demo.css';
import { KIT_PANEL, kitStage } from '../shared/kitReactions';
import { createKitScene, KIT_LABEL } from '../shared/kitScene';
import { attachLiveCode } from '../shared/livecode';
import {
  curtainState,
  DRUMS,
  drawWithPlayer,
  drumPad,
  formatBar,
  formatTime,
  reloadSong,
  SEEK_STEP,
  seekText,
  song,
  spaceToggles,
  startMusic,
  toggleMusic,
} from '../shared/song';

// `<button [drumPad]="36">` plays the note while the pad is held, by pointer or by key, and keeps aria-pressed.
class DrumPadDirective {
  /** The MIDI note the pad plays. */
  note = 0;
  private readonly element: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly player = injectMidiPlayer();
  private readonly destroyRef = inject(DestroyRef);

  ngOnInit(): void {
    this.destroyRef.onDestroy(drumPad(this.element.nativeElement, this.player, this.note));
  }
}

// In an Angular CLI project these are the usual `@Directive({...})` and `@Component({...})` on
// exported classes. Calling the decorators as functions keeps this file free of any decorator
// build setup.
const DrumPad = Directive({ selector: '[drumPad]', inputs: ['note: drumPad'] })(DrumPadDirective);

class KitComponent {
  readonly player = injectMidiPlayer();

  // A signal with playing, time, bar, beat, activeNotes... read in the template as midi().playing
  readonly midi = injectMidiSnapshot();

  // Ordinary Angular state, driven by MIDI events. It stops when this component is destroyed.
  readonly hits = signal(DRUMS.map(() => 0));

  // What lies over the scene until the music plays: all of it read from the snapshot.
  readonly started = signal(false);
  readonly starting = signal(true);
  readonly failure = signal<Error | null>(null);
  readonly curtain = computed(() =>
    this.failure() ? 'error' : curtainState(this.midi(), { started: this.started(), starting: this.starting() }),
  );
  readonly message = computed(() => (this.failure() ?? this.midi().error)?.message ?? '');

  readonly drums = DRUMS.map((drum, index) => ({ ...drum, index }));
  readonly label = KIT_LABEL;
  readonly step = SEEK_STEP;
  readonly formatTime = formatTime;
  readonly formatBar = formatBar;
  readonly seekText = seekText;
  readonly max = Math.max;
  readonly min = Math.min;
  readonly round = Math.round;

  constructor() {
    injectMidiAction({ note: DRUMS.map((drum) => drum.note) }, ({ events }) => {
      this.hits.update((hits) => {
        const next = [...hits];
        for (const event of events) next[DRUMS.findIndex((drum) => drum.note === event.note)]++;
        return next;
      });
    });
    effect(() => {
      if (this.midi().playing) this.started.set(true);
    });

    const host: ElementRef<HTMLElement> = inject(ElementRef);
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      destroyRef.onDestroy(spaceToggles(this.player));
      let scene: ReturnType<typeof createKitScene>;
      try {
        scene = createKitScene(host.nativeElement.querySelector('canvas') as HTMLCanvasElement);
      } catch (error) {
        // No WebGL: say so, rather than leave an empty page.
        this.failure.set(error instanceof Error ? error : new Error(String(error)));
        this.starting.set(false);
        return;
      }
      // The page draws, and advances the player right before it does.
      const stopDrawing = drawWithPlayer(this.player, scene.render);
      // What the notes do to the scene is the code in the panel (../shared/kitReactions.js): it is
      // the only thing that moves the blocks. The panel runs it, and again after every edit.
      const panel = attachLiveCode(this.player, kitStage(scene), KIT_PANEL);
      // The open panel covers part of the canvas: the scene moves over into what is left.
      scene.avoid(panel.element);
      destroyRef.onDestroy(() => {
        panel.dispose();
        stopDrawing();
        scene.dispose();
      });
      startMusic(this.player).then(() => this.starting.set(false));
    });
  }

  toggle(): void {
    toggleMusic(this.player);
  }

  start(): void {
    startMusic(this.player);
  }

  retry(): void {
    reloadSong(this.player);
  }

  seek(event: Event): void {
    this.player.seek(Number((event.target as HTMLInputElement).value));
  }
}

const Kit = Component({
  selector: 'app-kit',
  imports: [DrumPad],
  template: `
    <main>
      <h1 class="visually-hidden">Drum monoliths, with Angular</h1>
      <canvas class="stage" role="img" [attr.aria-label]="label"></canvas>
      <a class="back" href="../../">All examples</a>
      <div class="strip">
        <div class="transport">
          <button type="button" class="key" [class.on]="midi().playing" (click)="toggle()">
            {{ midi().playing ? 'Pause' : 'Play' }}
          </button>
          <span class="clock">{{ formatTime(midi().time) }} / {{ formatTime(midi().duration) }}</span>
          <span class="beat" [class.down]="midi().beat === 1" title="Bar and beat">{{ formatBar(midi().bar, midi().beat) }}</span>
          <input
            class="seek"
            type="range"
            aria-label="Position in the track"
            [attr.aria-valuetext]="seekText(midi().time, midi().duration)"
            min="0"
            [max]="max(1, round(midi().duration))"
            [step]="step"
            [value]="min(midi().time, midi().duration)"
            (input)="seek($event)"
          />
        </div>
        <div class="pads" role="group" aria-label="Drum pads">
          @for (drum of drums; track drum.note) {
            <button
              type="button"
              class="pad"
              [class.lit]="midi().activeNotes.includes(drum.note)"
              [style.--pad-color]="drum.color"
              [attr.aria-label]="drum.name + ' pad'"
              [drumPad]="drum.note"
            >
              <span class="pad-name">{{ drum.name }}</span>
              <span class="pad-count">{{ hits()[drum.index] }}</span>
            </button>
          }
        </div>
      </div>
      @switch (curtain()) {
        @case ('error') {
          <div class="curtain" data-state="error" role="alert">
            <p class="curtain-title">{{ failure() ? 'The scene could not be drawn' : 'The track could not be loaded' }}</p>
            <p class="curtain-detail">{{ message() }}</p>
            @if (!failure()) {
              <button type="button" class="key" (click)="retry()">Try again</button>
            }
          </div>
        }
        @case ('loading') {
          <div class="curtain" data-state="loading" role="status"><p>Loading the track</p></div>
        }
        @case ('blocked') {
          <div class="curtain" data-state="blocked">
            <button type="button" class="start" (click)="start()">Start the music</button>
            <p>Your browser plays sound only after a click.</p>
          </div>
        }
        @case ('start') {
          <div class="curtain" data-state="start">
            <button type="button" class="start" (click)="start()">Start the music</button>
          </div>
        }
      }
    </main>
  `,
})(KitComponent);

const player = createMidiPlayer(song);
const application = bootstrapApplication(Kit, { providers: [provideMidiPlayer(player)] });
application.catch((error) => console.error(error));

// On a hot reload the old page is taken down whole: the panel and the scene with the component, then the player.
if (import.meta.hot) {
  import.meta.hot.dispose(async () => {
    (await application.catch(() => null))?.destroy();
    player.dispose();
  });
}
