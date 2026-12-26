// Entry point of the voice process.
import type {} from 'electron';
import { VoiceEngine, type FromVoice } from './voice-engine.ts';

const send = (m: FromVoice) => process.parentPort.postMessage(m);
let engine: VoiceEngine | null = null;

process.parentPort.on('message', ({ data }) => {
  if (data.type === 'start') {
    try {
      engine = new VoiceEngine({ model: data.model, vad: data.vad, emit: send });
      send({ type: 'ready' });
    } catch (e) {
      send({ type: 'failed', message: (e as Error).message });
    }
  } else if (data.type === 'sound') engine?.accept(data.samples);
  else if (data.type === 'reset') engine?.reset();
});
