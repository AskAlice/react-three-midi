export interface AnalyserOptions {
  /** Power of two between 32 and 32768. Default 2048. */
  fftSize?: number;
  /** 0-1. Default 0.8, the Web Audio default. */
  smoothingTimeConstant?: number;
  minDecibels?: number;
  maxDecibels?: number;
}

type AudioContextCtor = typeof AudioContext;

let sharedContext: AudioContext | null = null;

/** The AudioContext shared by every player on the page, created on first use. */
export function getAudioContext(): AudioContext | null {
  if (sharedContext) return sharedContext;
  const scope = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Ctor) return null;
  sharedContext = new Ctor();
  return sharedContext;
}

// A media element can be captured by createMediaElementSource only once, ever. Remember the
// node so an element handed to a second player (or to the same one after dispose) keeps working.
const elementSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

export function getElementSource(context: AudioContext, element: HTMLMediaElement): MediaElementAudioSourceNode | null {
  const known = elementSources.get(element);
  if (known) return known.context === context ? known : null;
  try {
    const node = context.createMediaElementSource(element);
    elementSources.set(element, node);
    return node;
  } catch {
    // Captured elsewhere, by code we do not know about.
    return null;
  }
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Read-only view of the playing audio. The buffers are refreshed at most once per frame no
 * matter how many components read them, and are all zeros until audio is flowing.
 */
export class AudioData {
  private node: AnalyserNode | null = null;
  private freq = new Uint8Array(1024);
  private wave = new Uint8Array(1024);
  private freqStamp = -1;
  private waveStamp = -1;
  private freqAt = 0;
  private waveAt = 0;

  constructor(private readonly frame: () => number) {}

  /** The underlying AnalyserNode, once audio has been started. */
  get analyser(): AnalyserNode | null {
    return this.node;
  }

  /** @internal */
  attach(node: AnalyserNode | null): void {
    this.node = node;
    const bins = node ? node.frequencyBinCount : this.freq.length;
    if (bins !== this.freq.length) {
      this.freq = new Uint8Array(bins);
      this.wave = new Uint8Array(bins);
    }
    if (!node) {
      this.freq.fill(0);
      this.wave.fill(0);
    }
  }

  private stale(stamp: number, at: number): boolean {
    return stamp !== this.frame() || now() - at > 12;
  }

  /** Frequency spectrum, one byte (0-255) per bin, low frequencies first. */
  get frequency(): Uint8Array {
    if (this.node && this.stale(this.freqStamp, this.freqAt)) {
      this.node.getByteFrequencyData(this.freq);
      this.freqStamp = this.frame();
      this.freqAt = now();
    }
    return this.freq;
  }

  /** Time-domain waveform, one byte per sample, 128 is silence. */
  get waveform(): Uint8Array {
    if (this.node && this.stale(this.waveStamp, this.waveAt)) {
      this.node.getByteTimeDomainData(this.wave);
      this.waveStamp = this.frame();
      this.waveAt = now();
    }
    return this.wave;
  }

  /** Overall loudness 0-1 (RMS of the waveform). */
  get level(): number {
    if (!this.node) return 0;
    const wave = this.waveform;
    let sum = 0;
    for (let i = 0; i < wave.length; i++) {
      const sample = (wave[i] - 128) / 128;
      sum += sample * sample;
    }
    return Math.sqrt(sum / wave.length);
  }

  /** Average energy 0-1 between two frequencies, e.g. `band(20, 150)` for bass. */
  band(lowHz: number, highHz: number): number {
    if (!this.node) return 0;
    const data = this.frequency;
    const hzPerBin = this.node.context.sampleRate / this.node.fftSize;
    const from = Math.max(0, Math.floor(lowHz / hzPerBin));
    const to = Math.min(data.length - 1, Math.ceil(highHz / hzPerBin));
    if (to < from) return 0;
    let sum = 0;
    for (let i = from; i <= to; i++) sum += data[i];
    return sum / (to - from + 1) / 255;
  }
}
