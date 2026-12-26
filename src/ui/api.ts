import type { BarState, OverlayMessage, ProviderId, Settings } from '../shared/types.ts';

export interface SettingsView {
  settings: Settings;
  defaults: Partial<Record<ProviderId, string>>;
  hasKey: Record<ProviderId, boolean>;
  voice: { installed: boolean; downloading: number | null };
  version: string;
}
interface Incoming {
  bar: BarState;
  overlay: OverlayMessage;
  settings: { downloading: number };
  mic: { on: boolean; device?: string };
}
interface Bridge {
  on<K extends keyof Incoming>(channel: K, listener: (value: Incoming[K]) => void): void;
  send(channel: string, value?: unknown): void;
  ask(channel: 'settings:get'): Promise<SettingsView>;
  ask(channel: 'settings:set', change: Partial<Settings>): Promise<SettingsView>;
  ask(channel: 'key:set', value: { provider: ProviderId; key: string }): Promise<SettingsView>;
  ask(channel: 'models'): Promise<{ models?: string[]; error?: string }>;
  ask(channel: 'voice:download'): Promise<{ ok?: true; error?: string }>;
}
export const swoop = (window as unknown as { swoop: Bridge }).swoop;
export const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector(selector) as T;
