import type { ProviderId, Settings } from '../shared/types.ts';
import { $, swoop, type SettingsView } from './api.ts';

const keyPages: Partial<Record<ProviderId, [string, string]>> = {
  anthropic: ['https://platform.claude.com/settings/keys', 'Claude Console'],
  openai: ['https://platform.openai.com/api-keys', 'OpenAI'],
  google: ['https://aistudio.google.com/apikey', 'Google AI Studio'],
  openrouter: ['https://openrouter.ai/keys', 'OpenRouter'],
};
const pick = (id: string) => $<HTMLSelectElement>(`#${id}`);
const key = $<HTMLInputElement>('#key');
const url = $<HTMLInputElement>('#url');
const model = pick('model');
let view: SettingsView;

const note = (id: string, text: string, bad = false) => {
  $(id).textContent = text;
  $(id).classList.toggle('bad', bad);
};
const link = (address: string, text: string) => {
  const a = document.createElement('a');
  a.dataset.link = address;
  a.tabIndex = 0;
  a.setAttribute('role', 'link');
  a.textContent = text;
  return a;
};

function draw(next: SettingsView) {
  view = next;
  const s = view.settings;
  pick('provider').value = s.provider;
  pick('speed').value = s.speed;
  pick('ask').value = s.ask;
  $<HTMLInputElement>('#startWithWindows').checked = s.startWithWindows;
  $<HTMLInputElement>('#visibleInRecordings').checked = s.visibleInRecordings;
  $('#shortcut').textContent = readable(s.shortcut);

  const local = s.provider === 'local';
  $('#key-line').hidden = local;
  $('#url-line').hidden = !local;
  url.value = s.localUrl;
  const saved = view.hasKey[s.provider];
  key.placeholder = saved ? 'Saved. Paste a new key to replace it.' : 'Paste your key';
  const page = keyPages[s.provider];
  if (page) $('#key-note').replaceChildren('Kept on this PC, locked with your Windows account. ', link(page[0], `Get a key from ${page[1]}`));
  choices([]);

  const { installed, downloading } = view.voice;
  $('#download').hidden = installed || downloading !== null;
  $('#progress').hidden = downloading === null;
  if (downloading !== null) $<HTMLProgressElement>('#progress').value = downloading;
  note('#voice-note', installed ? 'Ready. Works offline, in English.' : 'Needed once, to turn your voice into text on this PC. English only for now.');
  $('#version').textContent = `Swoop ${view.version}. Free and open source, MIT licence.`;
}

/** Fills the model list. The chosen and the default model are always offered. */
function choices(found: string[]) {
  const s = view.settings;
  const usual = view.defaults[s.provider];
  const chosen = s.models[s.provider] || usual || '';
  const all = [...new Set([chosen, usual, ...found].filter((m): m is string => !!m))];
  model.replaceChildren(...all.map((m) => new Option(m === usual ? `${m} (recommended)` : m, m, false, m === chosen)));
  if (all.length === 0) model.append(new Option('No models found yet', ''));
}

async function loadModels() {
  const p = view.settings.provider;
  if (p !== 'local' && !view.hasKey[p]) return note('#model-note', 'Save a key to see every model you can use.');
  note('#model-note', 'Checking the connection');
  const { models, error } = await swoop.ask('models');
  if (view.settings.provider !== p) return;
  if (error) return note('#model-note', error, true);
  choices(models!);
  note('#model-note', p === 'openai' || p === 'local' || p === 'openrouter' ? 'Connected. The model must be able to see images.' : 'Connected.');
  if (p === 'local' && !view.settings.models.local && models![0]) void set({ models: { ...view.settings.models, local: models![0] } }, false);
}

async function set(change: Partial<Settings>, reload = true) {
  draw(await swoop.ask('settings:set', change));
  if (reload) void loadModels();
}

pick('provider').addEventListener('change', () => void set({ provider: pick('provider').value as ProviderId }));
url.addEventListener('change', () => void set({ localUrl: url.value.trim() }));
model.addEventListener('change', () => void swoop.ask('settings:set', { models: { ...view.settings.models, [view.settings.provider]: model.value } }).then((v) => (view = v)));
for (const id of ['speed', 'ask'] as const) pick(id).addEventListener('change', () => void swoop.ask('settings:set', { [id]: pick(id).value }));
for (const id of ['startWithWindows', 'visibleInRecordings'] as const) {
  const box = $<HTMLInputElement>(`#${id}`);
  box.addEventListener('change', () => void swoop.ask('settings:set', { [id]: box.checked }));
}
pick('microphone').addEventListener('change', () => void swoop.ask('settings:set', { microphone: pick('microphone').value }));

const saveKey = async () => {
  const value = key.value.trim();
  if (!value) return key.focus();
  try {
    draw(await swoop.ask('key:set', { provider: view.settings.provider, key: value }));
    key.value = '';
    void loadModels();
  } catch (e) {
    note('#key-note', reason(e), true);
  }
};
$('#save-key').addEventListener('click', () => void saveKey());
key.addEventListener('keydown', (e) => e.key === 'Enter' && void saveKey());

const reason = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

$('#download').addEventListener('click', async () => {
  $('#download').hidden = true;
  $('#progress').hidden = false;
  note('#voice-note', 'Downloading');
  const { error } = await swoop.ask('voice:download');
  const next = await swoop.ask('settings:get');
  view.voice = next.voice;
  $('#progress').hidden = true;
  $('#download').hidden = next.voice.installed;
  note('#voice-note', error ?? 'Ready. Works offline, in English.', !!error);
});
swoop.on('settings', ({ downloading }) => {
  $<HTMLProgressElement>('#progress').value = downloading;
  note('#voice-note', downloading >= 0.98 ? 'Unpacking' : `Downloading, ${Math.round(downloading * 100)}%`);
});

// --------------------------------------------------------------- shortcut

const readable = (keys: string) => keys.replace('Control', 'Ctrl').replace('Super', 'Win').split('+').join(' + ');
const recorder = $<HTMLButtonElement>('#shortcut');
const codes: Record<string, string> = { Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backquote: '`', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Insert: 'Insert', Home: 'Home', End: 'End' };
const stopRecording = () => {
  recorder.classList.remove('recording');
  recorder.textContent = readable(view.settings.shortcut);
};
recorder.addEventListener('click', () => {
  recorder.classList.add('recording');
  recorder.textContent = 'Press the keys you want';
});
recorder.addEventListener('blur', stopRecording);
recorder.addEventListener('keydown', (e) => {
  if (!recorder.classList.contains('recording')) return;
  e.preventDefault();
  if (e.key === 'Escape') return stopRecording();
  const last = codes[e.code] ?? e.code.match(/^(?:Key|Digit)(.)$/)?.[1] ?? e.code.match(/^F\d+$/)?.[0];
  if (!last) return;
  const held = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d/.test(last)) return note('#shortcut-note', 'Include Ctrl, Alt or Win.', true);
  swoop.ask('settings:set', { shortcut: [...held, last].join('+') }).then(
    (v) => {
      view = v;
      stopRecording();
      note('#shortcut-note', 'Saved.');
    },
    (err) => {
      stopRecording();
      note('#shortcut-note', reason(err), true);
    },
  );
});

for (const event of ['click', 'keydown'] as const) {
  document.addEventListener(event, (e) => {
    const address = (e.target as HTMLElement).closest<HTMLElement>('[data-link]')?.dataset.link;
    if (address && (e.type === 'click' || (e as KeyboardEvent).key === 'Enter')) swoop.send('link', address);
  });
}

async function microphones() {
  const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  pick('microphone').replaceChildren(new Option('Windows default', ''), ...list.map((d, i) => new Option(d.label || `Microphone ${i + 1}`, d.deviceId, false, d.deviceId === view.settings.microphone)));
}

void swoop.ask('settings:get').then((v) => {
  draw(v);
  void loadModels();
  void microphones();
  navigator.mediaDevices.addEventListener('devicechange', () => void microphones());
});
