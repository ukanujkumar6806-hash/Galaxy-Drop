// The real computer, as the agent loop sees it.

import { setTimeout as sleep } from 'node:timers/promises';
import type { Desktop, Settle } from './agent/agent.ts';
import type { Rect } from './agent/geometry.ts';
import { findApp, findWindow, looksLikePlace, looksLikeSite, nickname, type App, type OpenWindow } from './apps.ts';
import type { Helper } from './helper.ts';

export class WindowsDesktop implements Desktop {
  private readonly helper: Helper;
  /** Gets Swoop's bar out of the way of a click, and says where the bar is. */
  private readonly bar: { rect(): Rect; dodge(x: number, y: number): Promise<void> };
  private apps: Promise<App[]> | null = null;

  constructor(helper: Helper, bar: { rect(): Rect; dodge(x: number, y: number): Promise<void> }) {
    this.helper = helper;
    this.bar = bar;
  }

  /** Reads the list of apps ahead of time, so the first "open" is quick. */
  warmUp() {
    this.apps = this.helper.call<App[]>('apps').catch(() => []);
  }

  begin() {
    this.helper.epoch++;
  }
  abort() {
    void this.helper.call('abort').catch(() => {});
  }
  async watch(on: boolean) {
    const r = this.bar.rect();
    await this.helper.call('watch', { on, bar: [r.x, r.y, r.w, r.h] });
  }
  async screen() {
    const [monitors, window] = await Promise.all([this.helper.call<(Rect & { primary: boolean })[]>('monitors'), this.helper.call<Rect | null>('target')]);
    const main = monitors.find((m) => m.primary) ?? monitors[0];
    if (!main) throw new Error('No screen was found.');
    if (!window) return main;
    const [cx, cy] = [window.x + window.w / 2, window.y + window.h / 2];
    return monitors.find((m) => cx >= m.x && cy >= m.y && cx < m.x + m.w && cy < m.y + m.h) ?? main;
  }
  async capture(area: Rect, size: { w: number; h: number }, settle?: Settle) {
    const { jpeg } = await this.helper.call('capture', {
      ...{ x: area.x, y: area.y, w: area.w, h: area.h, outW: size.w, outH: size.h },
      ...(settle && { settleMin: settle.min, settleMax: settle.max, settleExpect: settle.expect }),
    });
    return jpeg as string;
  }
  controls() {
    return this.helper.call('elements', { limit: 120 });
  }
  target() {
    return this.helper.call('target');
  }
  async under(x: number, y: number) {
    return (await this.helper.call('element_at', { x, y })).chain;
  }
  async focused() {
    // Leave Swoop's own bar first, so this is the control that typing will land in.
    await this.helper.call('focus_target');
    return this.helper.call('selection');
  }
  locate(n: number, snapshot: number) {
    return this.helper.call('locate', { n, snapshot });
  }
  async press(n: number, snapshot: number) {
    const at = await this.locate(n, snapshot);
    await this.bar.dodge(at.x, at.y);
    await this.helper.call('press', { n, snapshot });
  }
  async click(x: number, y: number, o: { button?: string; count?: number; modifiers?: string }) {
    await this.bar.dodge(x, y);
    await this.helper.call('click', { x, y, ms: 90, ...o });
  }
  async type(text: string, softNewlines: boolean) {
    await this.helper.call('type', { text, softNewlines }, 60_000);
  }
  async key(combo: string, times = 1) {
    await this.helper.call('key', { combo, times });
  }
  async scroll(x: number, y: number, dx: number, dy: number) {
    await this.bar.dodge(x, y);
    await this.helper.call('scroll', { x, y, dx, dy });
  }
  async drag(x: number, y: number, x2: number, y2: number) {
    await this.bar.dodge(x, y);
    await this.bar.dodge(x2, y2);
    await this.helper.call('drag', { x, y, x2, y2 });
  }

  async open(target: string) {
    target = target.trim();
    if (looksLikeSite(target)) target = `https://${target}`;
    const before = await this.helper.call<{ hwnd: number } | null>('target');
    if (looksLikePlace(target) || /^[a-z]:\\/i.test(target)) {
      await this.launch(target);
    } else {
      const open = findWindow(target, await this.helper.call<OpenWindow[]>('windows'));
      if (open) {
        await this.helper.call('activate', { hwnd: open.hwnd });
        return `"${open.title}" was already open and is now in front.`;
      }
      const known = nickname(target);
      if (!this.apps) this.warmUp();
      const app = known ? null : findApp(target, await this.apps!);
      if (known) await this.launch(known);
      else if (app) await this.launch(`shell:AppsFolder\\${app.id}`);
      else throw new Error(`No app called "${target}" was found on this PC. Try the Start menu search, or its website.`);
    }
    // Later steps in the same batch type into it, so wait until it is in front.
    const end = Date.now() + 6000;
    while (Date.now() < end) {
      await sleep(60);
      const now = await this.helper.call<{ hwnd: number; title: string } | null>('target');
      if (now && now.hwnd !== before?.hwnd) {
        await sleep(200);
        return `Opened. "${now.title}" is in front.`;
      }
    }
    return 'Asked Windows to open it, but no new window has come to the front yet.';
  }

  private launch(target: string) {
    // explorer.exe starts Store apps and shell folders; the rest goes straight to Windows.
    return /^shell:/i.test(target) ? this.helper.call('launch', { target: 'explorer.exe', args: target }) : this.helper.call('launch', { target });
  }
}
