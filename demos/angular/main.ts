// Angular's just-in-time compiler: this demo is served by Vite rather than the Angular CLI.
import '@angular/compiler';
import { afterNextRender, Component, DestroyRef, ElementRef, effect, inject, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { createMidiPlayer } from 'react-three-midi';
import {
  injectMidiAction,
  injectMidiEnvelope,
  injectMidiPlayer,
  injectMidiSnapshot,
  provideMidiPlayer,
} from 'react-three-midi/angular';
import '../shared/demo.css';
import { createKitScene, KIT_COLORS } from '../shared/kitScene';
import { DRUMS, formatTime, song } from '../shared/song';

class KitComponent {
  readonly player = injectMidiPlayer();

  // A signal with playing, time, duration, activeNotes... read in the template as midi().playing
  readonly midi = injectMidiSnapshot();

  // Ordinary Angular state, driven by MIDI events. Both stop when this component is destroyed.
  readonly hits = signal(DRUMS.map(() => 0));
  readonly started = signal(false);
  readonly drums = DRUMS.map((drum, index) => ({ ...drum, index, color: KIT_COLORS[index] }));
  readonly formatTime = formatTime;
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

    // One envelope per drum, read in the render loop rather than through signals.
    const envelopes = DRUMS.map((drum) => injectMidiEnvelope(drum.note, { decay: 320 }));
    const host: ElementRef<HTMLElement> = inject(ElementRef);
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const scene = createKitScene(host.nativeElement.querySelector('canvas') as HTMLCanvasElement);
      const stop = this.player.onFrame(() =>
        scene.render(envelopes.map((envelope) => envelope.current), this.player.audio.frequency),
      );
      destroyRef.onDestroy(() => {
        stop();
        scene.dispose();
      });
      this.player.play();
    });
  }

  seek(event: Event): void {
    this.player.seek(Number((event.target as HTMLInputElement).value));
  }
}

// In an Angular CLI project this is the usual `@Component({...}) export class KitComponent`.
// Calling the decorator as a function keeps this file free of any decorator build setup.
const Kit = Component({
  selector: 'app-kit',
  template: `
    <canvas class="stage" style="width: 100%; height: 100%"></canvas>
    <a class="back" href="../../">All demos</a>
    <div class="strip">
      <div class="transport">
        <button type="button" class="key" [attr.aria-pressed]="midi().playing" (click)="player.toggle()">
          {{ midi().playing ? 'Pause' : 'Play' }}
        </button>
        <span class="clock">{{ formatTime(midi().time) }} / {{ formatTime(midi().duration) }}</span>
        <input
          class="seek"
          type="range"
          aria-label="Position in the track"
          min="0"
          [max]="max(1, round(midi().duration))"
          step="100"
          [value]="min(midi().time, midi().duration)"
          (input)="seek($event)"
        />
      </div>
      <div class="pads">
        @for (drum of drums; track drum.note) {
          <button
            type="button"
            class="pad"
            [class.lit]="midi().activeNotes.includes(drum.note)"
            [style.--pad-color]="drum.color"
            [attr.aria-label]="drum.name + ', played ' + hits()[drum.index] + ' times. Press to play it yourself.'"
            (pointerdown)="player.trigger({ type: 'noteOn', note: drum.note })"
            (pointerup)="player.trigger({ type: 'noteOff', note: drum.note })"
          >
            <span class="pad-name">{{ drum.name }}</span>
            <span class="pad-count">{{ hits()[drum.index] }}</span>
          </button>
        }
      </div>
    </div>
    @if (midi().error; as error) {
      <div class="curtain" role="alert"><p>The track could not be loaded. {{ error.message }}</p></div>
    } @else if (!started()) {
      <div class="curtain">
        <button type="button" class="start" (click)="player.play()">Start the music</button>
        <p>Browsers only play sound after a click.</p>
      </div>
    }
  `,
})(KitComponent);

const player = createMidiPlayer(song);
bootstrapApplication(Kit, { providers: [provideMidiPlayer(player)] }).catch((error) => console.error(error));
