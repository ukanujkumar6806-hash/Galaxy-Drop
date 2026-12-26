import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, protocol, screen, session, shell, Tray, type IpcMainEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BarState, OverlayMessage, ProviderId, Settings, Shape } from '../shared/types.ts';
import { Agent, type Stage } from './agent/agent.ts';
import { systemPrompt } from './agent/prompt.ts';
import { tools } from './agent/tools.ts';
import { Helper } from './helper.ts';
import { converse, defaultModels, explain, listModels, modelFor, needsKey } from './providers/index.ts';
import { Store } from './settings.ts';
import type { FromVoice } from './voice-engine.ts';
import { Voice } from './voice.ts';
import { WindowsDesktop } from './windows-desktop.ts';
import { saysGoOn, saysNo, saysStop, saysYes } from './words.ts';

const here = __dirname;
const resources = app.isPackaged ? process.resourcesPath : join(here, '..', 'resources');
/** How long the microphone stays on with nobody talking. */
const QUIET_LIMIT = 30_000;
const BAR_WIDTH = 580;

protocol.registerSchemesAsPrivileged([{ scheme: 'swoop', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
// Swoop only talks to the AI the person chose. This stops Chromium's own background requests.
for (const off of ['disable-background-networking', 'disable-component-update', 'disable-domain-reliability']) app.commandLine.appendSwitch(off);
if (!app.requestSingleInstanceLock()) app.exit(0);

void app.whenReady().then(() => {
  const store = new Store(app.getPath('userData'));
  // SWOOP_HELPER lets a developer run the helper another way, for example through Wine.
  const helperCommand: string[] = app.isPackaged
    ? [join(resources, 'swoop-helper.exe')]
    : process.env.SWOOP_HELPER
      ? JSON.parse(process.env.SWOOP_HELPER)
      : [join(here, '..', 'helper', 'target', 'x86_64-pc-windows-gnu', 'release', 'swoop-helper.exe')];
  const helper = new Helper(helperCommand);

  protocol.handle('swoop', (request) => {
    const name = new URL(request.url).pathname.slice(1);
    if (!/^[a-z-]+\.(html|js|css|svg)$/.test(name)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(join(here, 'ui', name)).toString());
  });

  // ---------------------------------------------------------------- windows

  const prefs = { preload: join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false };
  const floating = { frame: false, transparent: true, resizable: false, movable: true, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, backgroundColor: '#00000000' };

  const bar = new BrowserWindow({ ...floating, width: BAR_WIDTH, height: 84, title: 'Swoop', webPreferences: prefs });
  bar.setAlwaysOnTop(true, 'screen-saver', 1);
  void bar.loadURL('swoop://app/bar.html');
  bar.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    hideBar();
  });

  const overlays = new Map<number, BrowserWindow>();
  const makeOverlays = () => {
    for (const w of overlays.values()) w.destroy();
    overlays.clear();
    for (const d of screen.getAllDisplays()) {
      const w = new BrowserWindow({ ...floating, ...d.bounds, focusable: false, movable: false, enableLargerThanScreen: true, title: 'Swoop drawing', webPreferences: prefs });
      w.setAlwaysOnTop(true, 'screen-saver', 0);
      w.setIgnoreMouseEvents(true);
      w.setContentProtection(!store.settings.visibleInRecordings);
      w.on('show', () => w.setContentProtection(!store.settings.visibleInRecordings));
      void w.loadURL('swoop://app/overlay.html');
      overlays.set(d.id, w);
    }
  };
  makeOverlays();
  for (const change of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.on(change as 'display-added', makeOverlays);

  let settingsWindow: BrowserWindow | null = null;
  const openSettings = () => {
    if (settingsWindow) {
      settingsWindow.show();
      settingsWindow.focus();
      return;
    }
    // The bar floats above everything, so it would cover part of the settings.
    const barWasOpen = bar.isVisible() && !agent.busy;
    if (barWasOpen) {
      setMic(false);
      bar.hide();
    }
    settingsWindow = new BrowserWindow({ width: 660, height: 760, minWidth: 480, minHeight: 480, title: 'Swoop settings', autoHideMenuBar: true, show: false, icon: join(resources, 'icon.png'), webPreferences: prefs });
    settingsWindow.setMenu(null);
    void settingsWindow.loadURL('swoop://app/settings.html');
    settingsWindow.once('ready-to-show', () => settingsWindow?.show());
    settingsWindow.on('closed', () => {
      settingsWindow = null;
      if (barWasOpen && !quitting) showBar();
    });
  };

  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
  });
  // Otherwise Chromium downloads a dictionary from Google.
  session.defaultSession.setSpellCheckerEnabled(false);
  // Only the bar may use the microphone. Nothing else gets any permission.
  const mayListen = (contents: Electron.WebContents | null, permission: string) => permission === 'media' && (contents === bar.webContents || contents === settingsWindow?.webContents);
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) => done(mayListen(contents, permission) && !(details as { mediaTypes?: string[] }).mediaTypes?.includes('video')));
  session.defaultSession.setPermissionCheckHandler((contents, permission) => mayListen(contents, permission));

  // -------------------------------------------------------------------- bar

  const state: BarState = { phase: 'idle', text: '', tone: 'plain', task: '', mic: 'off', heard: '', ready: false, shortcut: store.settings.shortcut };
  const show = (change: Partial<BarState> = {}) => {
    Object.assign(state, change);
    state.ready = !needsKey(store.settings.provider) || store.key(store.settings.provider) !== '';
    if (!bar.isDestroyed()) bar.webContents.send('bar', state);
  };
  bar.webContents.on('did-finish-load', () => show());

  const placeBar = (height: number) => {
    const area = screen.getDisplayNearestPoint(bar.isVisible() ? bar.getBounds() : screen.getCursorScreenPoint()).workArea;
    const old = bar.getBounds();
    // Grow upwards from wherever the person dragged it.
    const x = bar.isVisible() ? old.x : Math.round(area.x + (area.width - BAR_WIDTH) / 2);
    const bottom = bar.isVisible() ? old.y + old.height : area.y + area.height - 24;
    bar.setBounds({ x, y: Math.round(bottom - height), width: BAR_WIDTH, height: Math.round(height) });
  };
  const showBar = () => {
    if (!bar.isVisible()) {
      placeBar(bar.getBounds().height);
      bar.show();
    }
    bar.focus();
  };
  const hideBar = () => {
    setMic(false);
    show({ text: '', tone: 'plain', heard: '', task: '' });
    toOverlays({ type: 'clear' });
    bar.hide();
  };

  const physical = (r: Electron.Rectangle) => (process.platform === 'win32' ? screen.dipToScreenRect(null, r) : r);
  let dodging: NodeJS.Timeout | undefined;
  const desktop = new WindowsDesktop(helper, {
    rect() {
      if (!bar.isVisible()) return { x: 0, y: 0, w: 0, h: 0 };
      const r = physical(bar.getBounds());
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    async dodge(x, y) {
      const r = this.rect();
      if (x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) return;
      // Let the click fall through the bar to whatever is behind it.
      bar.setIgnoreMouseEvents(true);
      clearTimeout(dodging);
      dodging = setTimeout(() => bar.setIgnoreMouseEvents(false), 700);
      await new Promise((r2) => setTimeout(r2, 30));
    },
  });

  // ---------------------------------------------------------------- drawing

  const toOverlays = (m: OverlayMessage) => {
    for (const w of overlays.values()) {
      if (m.type !== 'clear' && !w.isVisible()) w.showInactive();
      w.webContents.send('overlay', m);
    }
    if (m.type === 'clear') for (const w of overlays.values()) w.hide();
  };
  /** Screen pixels to one overlay's own pixels. */
  const onDisplay = (x: number, y: number) => {
    const dip = process.platform === 'win32' ? screen.screenToDipPoint({ x, y }) : { x, y };
    const d = screen.getDisplayNearestPoint({ x: Math.round(dip.x), y: Math.round(dip.y) });
    return { window: overlays.get(d.id), x: dip.x - d.bounds.x, y: dip.y - d.bounds.y, scale: process.platform === 'win32' ? d.scaleFactor : 1 };
  };
  let fade: NodeJS.Timeout | undefined;

  const stage: Stage = {
    state(phase, text, tone = 'plain') {
      show({ phase, text, tone });
      lastSign = Date.now();
      clearTimeout(fade);
      if (phase === 'idle') fade = setTimeout(() => toOverlays({ type: 'clear' }), 12_000);
      // An approval has to be seen, wherever the bar was.
      if (phase === 'approval' && !bar.isVisible()) bar.showInactive();
    },
    pointer(x, y, effect) {
      const at = onDisplay(x, y);
      if (!at.window) return;
      if (!at.window.isVisible()) at.window.showInactive();
      at.window.webContents.send('overlay', { type: 'pointer', x: at.x, y: at.y, effect } satisfies OverlayMessage);
    },
    shapes(shapes) {
      const byWindow = new Map<BrowserWindow, Shape[]>();
      for (const w of overlays.values()) byWindow.set(w, []);
      for (const s of shapes) {
        const at = onDisplay(s.x, s.y);
        if (at.window) byWindow.get(at.window)!.push({ ...s, x: at.x, y: at.y, w: s.w / at.scale, h: s.h / at.scale });
      }
      for (const [w, list] of byWindow) {
        if (list.length > 0 && !w.isVisible()) w.showInactive();
        w.webContents.send('overlay', { type: 'shapes', shapes: list } satisfies OverlayMessage);
      }
    },
    caption: (text) => show({ text }),
    clear: () => toOverlays({ type: 'clear' }),
  };

  const agent = new Agent({
    desktop,
    stage,
    start: () => converse(store.settings, store.key(store.settings.provider), { system: systemPrompt, tools }),
    askAlways: () => store.settings.ask === 'every',
  });

  const submit = (text: string) => {
    text = text.trim();
    if (!text) return;
    if (!state.ready) {
      show({ text: 'Choose an AI first.', tone: 'error' });
      openSettings();
      return;
    }
    if (!modelFor(store.settings)) {
      show({ text: 'Pick a model in Settings first.', tone: 'error' });
      openSettings();
      return;
    }
    show({ task: agent.busy ? state.task : text, heard: '' });
    agent.submit(text);
  };

  helper.on('user', (kind) => {
    if (kind === 'esc2') agent.stop();
    else agent.pause(kind === 'mouse' ? 'You have the mouse.' : 'You are typing.');
  });

  // ------------------------------------------------------------------ voice

  let lastSign = Date.now();
  let wantMic = false;
  const voice = new Voice({
    folder: join(app.getPath('userData'), 'voice'),
    vad: join(resources, 'silero_vad.onnx'),
    script: join(here, 'voice-process.cjs'),
    helper: helperCommand,
    emit: (m) => heard(m),
  });
  const setMic = (on: boolean) => {
    wantMic = on && voice.installed;
    if (on && !voice.installed) show({ mic: 'missing' });
    else if (!wantMic) {
      voice.reset();
      show({ mic: 'off', heard: '' });
    } else {
      if (state.mic === 'off') voice.reset();
      voice.start();
      show({ mic: voice.running ? 'on' : 'loading' });
    }
    lastSign = Date.now();
    bar.webContents.send('mic', { on: wantMic, device: store.settings.microphone });
  };
  const heard = (m: FromVoice) => {
    if (m.type === 'failed') {
      wantMic = false;
      bar.webContents.send('mic', { on: false });
      show({ mic: 'off', heard: '', ...(state.phase === 'idle' && { text: m.message, tone: 'error' as const }) });
      return;
    }
    if (!wantMic) return;
    lastSign = Date.now();
    if (m.type === 'ready') show({ mic: 'on' });
    else if (m.type === 'speech') show({ mic: 'hearing' });
    else if (m.type === 'partial') {
      show({ heard: m.text });
      // Do not wait for the end of the sentence to stop.
      if (state.phase !== 'idle' && saysStop(m.text)) agent.stop();
    } else {
      show({ mic: 'on', heard: '' });
      if (m.text) spoken(m.text);
    }
  };
  const spoken = (text: string) => {
    if (state.phase === 'approval') {
      if (saysYes(text)) agent.answer(true);
      else if (saysNo(text)) agent.answer(false);
      else submit(text);
    } else if (state.phase === 'paused' && saysGoOn(text)) agent.resume();
    else if (saysStop(text)) agent.stop();
    else submit(text);
  };
  setInterval(() => {
    if (wantMic && state.phase === 'idle' && Date.now() - lastSign > QUIET_LIMIT) setMic(false);
  }, 5_000);

  // -------------------------------------------------------- messages from UI

  const fromBar = (channel: string, listener: (value: any) => void) =>
    ipcMain.on(channel, (e: IpcMainEvent, value) => {
      if (e.sender === bar.webContents) listener(value);
    });
  fromBar('submit', (text) => typeof text === 'string' && submit(text.slice(0, 8000)));
  fromBar('stop', () => agent.stop());
  fromBar('resume', () => agent.resume());
  fromBar('answer', (yes) => agent.answer(yes === true));
  fromBar('typing', () => agent.pause('Paused while you type.'));
  fromBar('mic', (on) => setMic(on === true));
  fromBar('mic-failed', () => {
    setMic(false);
    show({ text: 'Swoop could not use the microphone. Check Windows Settings, Privacy, Microphone.', tone: 'error' });
  });
  fromBar('sound', (samples) => samples instanceof Float32Array && wantMic && voice.sound(samples));
  fromBar('height', (h) => typeof h === 'number' && h > 20 && h < 700 && placeBar(h));
  fromBar('hide', () => (agent.busy ? agent.stop() : hideBar()));
  fromBar('settings', openSettings);
  ipcMain.on('link', (_e, url) => {
    if (typeof url === 'string' && links.has(url)) void shell.openExternal(url);
  });

  const describe = () => ({
    settings: store.settings,
    defaults: defaultModels,
    hasKey: Object.fromEntries((['anthropic', 'openai', 'google', 'openrouter', 'local'] as ProviderId[]).map((p) => [p, store.key(p) !== ''])),
    voice: { installed: voice.installed, downloading: voice.downloading },
    version: app.getVersion(),
  });
  ipcMain.handle('settings:get', describe);
  ipcMain.handle('settings:set', (_e, change: Partial<Settings>) => {
    if (change.shortcut && change.shortcut !== store.settings.shortcut && !bindShortcut(change.shortcut)) {
      bindShortcut(store.settings.shortcut);
      throw new Error('Another app already uses that shortcut.');
    }
    store.update(change);
    if ('provider' in change || 'models' in change || 'speed' in change || 'localUrl' in change) agent.reset();
    if ('startWithWindows' in change && app.isPackaged) app.setLoginItemSettings({ openAtLogin: store.settings.startWithWindows, args: ['--hidden'] });
    if ('visibleInRecordings' in change) protect();
    show({ shortcut: store.settings.shortcut });
    return describe();
  });
  ipcMain.handle('key:set', (_e, { provider, key }: { provider: ProviderId; key: string }) => {
    store.setKey(provider, String(key));
    agent.reset();
    show({ text: '', tone: 'plain' });
    return describe();
  });
  ipcMain.handle('models', async () => {
    try {
      return { models: await listModels(store.settings, store.key(store.settings.provider)) };
    } catch (e) {
      return { error: explain(e) };
    }
  });
  ipcMain.handle('voice:download', async () => {
    try {
      await voice.download((part) => settingsWindow?.webContents.send('settings', { downloading: part }));
      if (state.mic === 'missing') show({ mic: 'off' });
      return { ok: true };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });

  // --------------------------------------------------------- shortcut, tray

  const protect = () => {
    for (const w of [bar, ...overlays.values()]) w.setContentProtection(!store.settings.visibleInRecordings);
  };
  // Windows can forget this when a window is hidden and shown again.
  bar.on('show', protect);
  const summon = () => {
    if (agent.busy) agent.stop();
    else if (bar.isVisible() && bar.isFocused()) hideBar();
    else {
      showBar();
      setMic(true);
    }
  };
  const bindShortcut = (keys: string): boolean => {
    globalShortcut.unregisterAll();
    try {
      return globalShortcut.register(keys, summon);
    } catch {
      return false;
    }
  };

  let quitting = false;
  const tray = new Tray(nativeImage.createFromPath(join(resources, process.platform === 'win32' ? 'icon.ico' : 'icon.png')));
  tray.setToolTip('Swoop');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Ask Swoop', click: () => (showBar(), setMic(true)) },
      { label: 'Settings', click: openSettings },
      { type: 'separator' },
      { label: 'Quit Swoop', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => (showBar(), setMic(true)));
  app.on('second-instance', () => (showBar(), setMic(true)));
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
    agent.stop();
    globalShortcut.unregisterAll();
    voice.stop();
    helper.close();
  });

  const greet = () => {
    // The bar and overlays belong to this process, so the helper looks past them.
    void helper.call('hello', { ownPids: [process.pid] }).then(() => desktop.warmUp(), (e) => dialog.showErrorBox('Swoop', e.message));
  };
  helper.start();
  greet();
  helper.on('restarted', greet);
  protect();
  if (!bindShortcut(store.settings.shortcut)) show({ text: `Another app already uses ${store.settings.shortcut}. Pick a new shortcut in Settings.`, tone: 'error' });

  if (!process.argv.includes('--hidden')) {
    bar.webContents.once('did-finish-load', () => {
      showBar();
      if (!state.ready) openSettings();
    });
  }
});

const links = new Set([
  'https://platform.claude.com/settings/keys',
  'https://platform.openai.com/api-keys',
  'https://aistudio.google.com/apikey',
  'https://openrouter.ai/keys',
  'https://ollama.com/download',
  'ms-settings:privacy-microphone',
]);
