import { contextBridge, ipcRenderer } from 'electron';

// The windows can only use these named doors into the app.
const incoming = ['bar', 'overlay', 'settings', 'mic'] as const;
const outgoing = ['submit', 'stop', 'resume', 'answer', 'typing', 'mic', 'mic-failed', 'sound', 'height', 'hide', 'settings', 'link'] as const;
const questions = ['settings:get', 'settings:set', 'key:set', 'models', 'voice:download'] as const;

contextBridge.exposeInMainWorld('swoop', {
  on(channel: (typeof incoming)[number], listener: (value: unknown) => void) {
    if (incoming.includes(channel)) ipcRenderer.on(channel, (_e, value) => listener(value));
  },
  send(channel: (typeof outgoing)[number], value?: unknown) {
    if (outgoing.includes(channel)) ipcRenderer.send(channel, value);
  },
  ask(channel: (typeof questions)[number], value?: unknown) {
    if (questions.includes(channel)) return ipcRenderer.invoke(channel, value);
    return Promise.reject(new Error('unknown question'));
  },
});
