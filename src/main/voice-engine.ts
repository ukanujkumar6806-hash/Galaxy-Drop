// Turns microphone sound into words, on this PC. Runs in its own process so
// that it never makes the app stutter.

import { createRequire } from 'node:module';
import { join } from 'node:path';

const RATE = 16_000;
const WINDOW = 512;
/** Sound kept from before speech was noticed. Without it "stop" becomes "top". */
const LEAD = RATE * 0.35;

export type FromVoice =
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'speech' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string };

/** Words speech models invent when they hear only a noise. */
const NOISE = /^(you|thank you|thanks|thanks for watching|bye|uh|um|hmm|mm|oh|ah|the|okay okay|\W*)$/i;
export const isNoise = (text: string) => NOISE.test(text.trim().replace(/[.!?,]+$/, ''));

export class VoiceEngine {
  private readonly recognizer: any;
  private readonly vad: any;
  private readonly emit: (m: FromVoice) => void;
  private rest = new Float32Array(0);
  /** The current stretch of sound, from a little before the person began. */
  private heard: Float32Array[] = [];
  private length = 0;
  private speaking = false;
  private lastPartial = 0;

  constructor(o: { model: string; vad: string; emit(m: FromVoice): void; sherpa?: any }) {
    const sherpa = o.sherpa ?? createRequire(import.meta.url ?? __filename)('sherpa-onnx-node');
    this.emit = o.emit;
    this.recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        moonshine: {
          preprocessor: join(o.model, 'preprocess.onnx'),
          encoder: join(o.model, 'encode.int8.onnx'),
          uncachedDecoder: join(o.model, 'uncached_decode.int8.onnx'),
          cachedDecoder: join(o.model, 'cached_decode.int8.onnx'),
        },
        tokens: join(o.model, 'tokens.txt'),
        numThreads: 2,
        provider: 'cpu',
      },
    });
    this.vad = new sherpa.Vad(
      { sileroVad: { model: o.vad, threshold: 0.5, minSpeechDuration: 0.15, minSilenceDuration: 0.6, maxSpeechDuration: 25, windowSize: WINDOW }, sampleRate: RATE, numThreads: 1, provider: 'cpu' },
      30,
    );
    this.words(new Float32Array(RATE)); // The first run is slow. Get it over with now.
  }

  private words(samples: Float32Array): string {
    const stream = this.recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples });
    this.recognizer.decode(stream);
    return String(this.recognizer.getResult(stream).text ?? '').trim();
  }

  private joined(): Float32Array {
    const all = new Float32Array(this.length);
    let at = 0;
    for (const piece of this.heard) {
      all.set(piece, at);
      at += piece.length;
    }
    return all;
  }

  accept(samples: Float32Array): void {
    let buffer = new Float32Array(this.rest.length + samples.length);
    buffer.set(this.rest);
    buffer.set(samples, this.rest.length);
    while (buffer.length >= WINDOW) {
      this.window(buffer.slice(0, WINDOW));
      buffer = buffer.subarray(WINDOW) as Float32Array<ArrayBuffer>;
    }
    this.rest = buffer.slice();
  }

  private window(samples: Float32Array): void {
    this.vad.acceptWaveform(samples);
    this.heard.push(samples);
    this.length += samples.length;
    if (this.vad.isDetected()) {
      if (!this.speaking) {
        this.speaking = true;
        this.lastPartial = this.length;
        this.emit({ type: 'speech' });
      } else if (this.length - this.lastPartial > RATE * 0.5) {
        this.lastPartial = this.length;
        this.emit({ type: 'partial', text: this.words(this.joined()) });
      }
    } else if (!this.speaking) {
      while (this.length - this.heard[0]!.length >= LEAD) this.length -= this.heard.shift()!.length;
    }
    if (!this.vad.isEmpty()) {
      while (!this.vad.isEmpty()) this.vad.pop();
      const text = this.words(this.joined());
      this.speaking = false;
      this.heard = [];
      this.length = 0;
      this.emit({ type: 'final', text: isNoise(text) ? '' : text });
    }
  }

  reset(): void {
    this.vad.reset();
    this.rest = new Float32Array(0);
    this.heard = [];
    this.length = 0;
    this.speaking = false;
  }
}
