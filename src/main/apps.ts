// Finds what "open Word" means on this PC.

export interface App {
  name: string;
  id: string;
}
export interface OpenWindow {
  hwnd: number;
  title: string;
  exe: string;
}

const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Names people say that the Start menu does not use. */
const nicknames: Record<string, string> = {
  'file explorer': 'explorer.exe',
  explorer: 'explorer.exe',
  files: 'explorer.exe',
  'my computer': 'explorer.exe',
  'this pc': 'shell:MyComputerFolder',
  'recycle bin': 'shell:RecycleBinFolder',
  settings: 'ms-settings:',
  'windows settings': 'ms-settings:',
  'control panel': 'control.exe',
  'task manager': 'taskmgr.exe',
  calculator: 'calc.exe',
  notepad: 'notepad.exe',
  paint: 'mspaint.exe',
  downloads: 'shell:Downloads',
  documents: 'shell:Personal',
  desktop: 'shell:Desktop',
  pictures: 'shell:My Pictures',
  music: 'shell:My Music',
  videos: 'shell:My Video',
  wifi: 'ms-settings:network-wifi',
  'wi fi': 'ms-settings:network-wifi',
  bluetooth: 'ms-settings:bluetooth',
};
const also: Record<string, string> = { chrome: 'google chrome', edge: 'microsoft edge', 'vs code': 'visual studio code', vscode: 'visual studio code', word: 'word', excel: 'excel', powerpoint: 'powerpoint', teams: 'microsoft teams', store: 'microsoft store' };

function score(wanted: string, name: string): number {
  if (name === wanted) return 100;
  const words = name.split(' ');
  if (/\b(uninstall|readme|help|website|documentation|release notes)\b/.test(name) && !/\b(uninstall|readme|help|website|documentation)\b/.test(wanted)) return 0;
  if (name.startsWith(`${wanted} `)) return 80 - words.length;
  if (name.endsWith(` ${wanted}`)) return 75 - words.length;
  if (wanted.split(' ').every((w) => words.includes(w))) return 60 - words.length;
  if (wanted.length >= 4 && words.some((w) => w.startsWith(wanted))) return 40 - words.length;
  return 0;
}

export function findApp(target: string, apps: App[]): App | null {
  const wanted = plain(target.replace(/\.exe$/i, ''));
  if (!wanted) return null;
  const names = [wanted, also[wanted]].filter((n): n is string => !!n);
  let best: App | null = null;
  let top = 0;
  for (const app of apps) {
    const s = Math.max(...names.map((n) => score(n, plain(app.name))));
    if (s > top) [best, top] = [app, s];
  }
  return best;
}

export const nickname = (target: string): string | null => nicknames[plain(target)] ?? null;

/** An already open window for this app. A new one would hide the person's work. */
export function findWindow(target: string, windows: OpenWindow[]): OpenWindow | null {
  const wanted = plain(target.replace(/\.exe$/i, ''));
  const names = [wanted, also[wanted]].filter((n): n is string => !!n);
  return (
    windows.find((w) => names.includes(plain(w.exe.replace(/\.exe$/i, '')))) ??
    windows.find((w) => names.some((n) => plain(w.title) === n || plain(w.title).endsWith(` ${n}`))) ??
    null
  );
}

export const looksLikePlace = (target: string) => /^[a-z][a-z0-9+.-]+:/i.test(target) || /^\\\\/.test(target) || /^%\w+%/.test(target);
/** "youtube.com" without the https:// in front. */
export const looksLikeSite = (target: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|ai|dev|app|co|in|uk|gov|edu|me|tv|info)(\/\S*)?$/i.test(target);
