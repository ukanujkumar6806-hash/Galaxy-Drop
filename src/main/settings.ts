import { safeStorage } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaults, type ProviderId, type Settings } from '../shared/types.ts';

function read<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
function write(file: string, value: unknown) {
  // Write beside it, then swap, so a crash never leaves half a file.
  writeFileSync(`${file}.new`, JSON.stringify(value, null, 2));
  renameSync(`${file}.new`, file);
}

export class Store {
  private readonly file: string;
  private readonly keyFile: string;
  settings: Settings;
  private readonly keys: Partial<Record<ProviderId, string>>;

  constructor(folder: string) {
    mkdirSync(folder, { recursive: true });
    this.file = join(folder, 'settings.json');
    this.keyFile = join(folder, 'keys.json');
    this.settings = { ...defaults, ...read<Partial<Settings>>(this.file) };
    this.keys = read(this.keyFile) ?? {};
  }

  update(change: Partial<Settings>) {
    this.settings = { ...this.settings, ...change };
    write(this.file, this.settings);
  }

  /** Keys are locked with the person's Windows account and never leave the main process. */
  key(provider: ProviderId): string {
    const locked = this.keys[provider];
    if (!locked) return '';
    try {
      return safeStorage.decryptString(Buffer.from(locked, 'base64'));
    } catch {
      return '';
    }
  }

  setKey(provider: ProviderId, key: string) {
    if (key) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not lock the key, so it was not saved.');
      this.keys[provider] = safeStorage.encryptString(key.trim()).toString('base64');
    } else delete this.keys[provider];
    write(this.keyFile, this.keys);
  }
}
