import type { BarState } from '../shared/types.ts';
import { $, swoop } from './api.ts';

const input = $<HTMLTextAreaElement>('#input');
const mic = $<HTMLButtonElement>('#mic');
let state: BarState | null = null;
/** True when starting to type is what paused the work. */
let pausedByTyping = false;

const readable = (keys: string) => keys.replace('Control', 'Ctrl').replace('Super', 'Win').split('+').join(' + ');

function draw(s: BarState) {
  const phaseChanged = state?.phase !== s.phase || state?.text !== s.text;
  state = s;
  const busy = s.phase !== 'idle';
  document.body.dataset.phase = s.phase;
  document.body.dataset.tone = s.tone;
  document.body.toggleAttribute('data-busy', busy);

  $('#panel').hidden = !s.text;
  $('#text').textContent = s.phase === 'approval' ? question(s.text) : s.text;
  $('#task').hidden = !s.task || !s.text;
  $('#task').textContent = s.task;
  $('#choices').hidden = s.phase !== 'approval' && s.phase !== 'paused';
  $('#no').hidden = s.phase === 'paused';
  $('#no').textContent = 'Don’t allow';
  $('#yes').textContent = s.phase === 'paused' ? 'Continue' : 'Allow';
  if (phaseChanged) $('#panel').scrollTop = 0;

  $('#heard').textContent = s.heard;
  input.placeholder = !s.ready
    ? 'Open Settings to connect an AI'
    : busy
      ? 'Add to the request'
      : s.mic === 'on' || s.mic === 'hearing'
        ? 'Listening. You can also type.'
        : s.mic === 'loading'
          ? 'Getting the microphone ready'
          : 'What should I do?';

  const listening = s.mic === 'on' || s.mic === 'hearing' || s.mic === 'loading';
  mic.dataset.mic = s.mic;
  mic.setAttribute('aria-pressed', String(listening));
  const label = s.mic === 'missing' ? 'Set up voice' : listening ? 'Turn the microphone off' : 'Turn the microphone on';
  mic.title = label;
  mic.setAttribute('aria-label', label);
  $('#grip').title = `Drag to move. ${readable(s.shortcut)} shows or hides Swoop.`;
}
const question = (what: string) => (/[?？]$/.test(what) ? what : `${what.replace(/\.$/, '')}?`);

swoop.on('bar', draw);

const send = () => {
  const text = input.value.trim();
  if (!text) return;
  pausedByTyping = false;
  input.value = '';
  swoop.send('submit', text);
};
$('#row').addEventListener('submit', (e) => (e.preventDefault(), send()));
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
input.addEventListener('input', () => {
  if (input.value && state?.phase === 'working') {
    pausedByTyping = true;
    swoop.send('typing');
  } else if (!input.value && pausedByTyping) {
    pausedByTyping = false;
    swoop.send('resume');
  }
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') swoop.send('hide');
});
addEventListener('focus', () => input.focus());

$('#yes').addEventListener('click', () => (state?.phase === 'paused' ? swoop.send('resume') : swoop.send('answer', true)));
$('#no').addEventListener('click', () => swoop.send('answer', false));
$('#stop').addEventListener('click', () => swoop.send('stop'));
$('#settings').addEventListener('click', () => swoop.send('settings'));
mic.addEventListener('click', () => (state?.mic === 'missing' ? swoop.send('settings') : swoop.send('mic', mic.getAttribute('aria-pressed') !== 'true')));

// The window is exactly as tall as what is in it.
new ResizeObserver(() => swoop.send('height', Math.ceil($('#bar').getBoundingClientRect().height) + 34)).observe($('#bar'));

// ------------------------------------------------------------- microphone

let sound: { context: AudioContext; stream: MediaStream } | null = null;
let turn = 0;

swoop.on('mic', ({ on, device }) => void (on ? listen(device) : hush()));

function hush() {
  turn++;
  sound?.stream.getTracks().forEach((t) => t.stop());
  void sound?.context.close();
  sound = null;
  mic.style.removeProperty('--level');
}

async function listen(device?: string) {
  hush();
  const mine = ++turn;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...(device && { deviceId: { ideal: device } }), channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const context = new AudioContext({ sampleRate: 16_000 });
    if (mine !== turn) {
      stream.getTracks().forEach((t) => t.stop());
      void context.close();
      return;
    }
    sound = { context, stream };
    await context.audioWorklet.addModule('mic-worklet.js');
    if (mine !== turn) return;
    const node = new AudioWorkletNode(context, 'swoop-mic', { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (mine !== turn) return;
      swoop.send('sound', data);
      let power = 0;
      for (const v of data) power += v * v;
      mic.style.setProperty('--level', Math.min(1, Math.sqrt(power / data.length) * 9).toFixed(2));
    };
    context.createMediaStreamSource(stream).connect(node);
    stream.getTracks()[0]?.addEventListener('ended', () => mine === turn && swoop.send('mic-failed'));
  } catch {
    if (mine === turn) swoop.send('mic-failed');
  }
}
