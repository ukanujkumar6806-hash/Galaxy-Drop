// Feeds real speech through the voice engine, in small pieces like a microphone.
// VOICE_MODEL=dir VAD_MODEL=file node test/voice.live.mjs a.wav b.wav
import { createRequire } from 'node:module';
import { VoiceEngine } from '../src/main/voice-engine.ts';
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
const log = [];
const t0 = Date.now();
const engine = new VoiceEngine({ model: process.env.VOICE_MODEL, vad: process.env.VAD_MODEL, sherpa, emit: (m) => log.push(m) });
console.log(`ready in ${Date.now() - t0} ms`);
const quiet = new Float32Array(16000).map(() => (Math.random() - 0.5) * 0.002);
for (const file of process.argv.slice(2)) {
  log.length = 0;
  const { samples } = sherpa.readWave(file);
  let worst = 0;
  const feed = (s) => {
    for (let i = 0; i < s.length; i += 1600) {
      const t = performance.now();
      engine.accept(s.slice(i, i + 1600));
      worst = Math.max(worst, performance.now() - t);
    }
  };
  feed(quiet); feed(samples); feed(quiet);
  const partials = log.filter((m) => m.type === 'partial');
  console.log(`${file.split('/').pop()}: ${log.filter((m) => m.type === 'final').map((m) => JSON.stringify(m.text)).join(' + ')}  (${partials.length} live updates, first "${partials[0]?.text ?? ''}", slowest step ${worst.toFixed(0)} ms)`);
}
log.length = 0;
engine.accept(new Float32Array(16000 * 5).map(() => (Math.random() - 0.5) * 0.05));
console.log('noise only:', JSON.stringify(log.filter((m) => m.type === 'final')));
