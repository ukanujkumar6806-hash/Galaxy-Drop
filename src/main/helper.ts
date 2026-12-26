// Talks to swoop-helper.exe, one JSON object per line.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';

export type UserInput = 'mouse' | 'key' | 'esc' | 'esc2';

export class Helper extends EventEmitter<{ user: [UserInput]; restarted: [] }> {
  private readonly command: string[];
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  private nextId = 1;
  private crashes: number[] = [];
  private closing = false;
  epoch = 1;

  constructor(command: string[]) {
    super();
    this.command = command;
  }

  start(): void {
    const [file, ...args] = this.command;
    const child = spawn(file!, args, { stdio: 'pipe', windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.event === 'user') this.emit('user', m.kind);
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error));
      else w.resolve(m.ok);
    });
    child.stderr.on('data', (d) => console.error(`helper: ${d}`));
    child.stdin.on('error', () => {});
    const gone = () => {
      if (this.child !== child) return;
      this.child = null;
      for (const w of this.waiting.values()) w.reject(new Error('Swoop lost contact with its Windows helper.'));
      this.waiting.clear();
      if (this.closing) return;
      // Come back by itself, but not in an endless crash loop.
      this.crashes = [...this.crashes.filter((t) => Date.now() - t < 60_000), Date.now()];
      if (this.crashes.length <= 3) {
        this.start();
        this.emit('restarted');
      }
    };
    child.once('exit', gone);
    child.once('error', gone);
  }

  call<T = any>(cmd: string, extra: object = {}, timeout = 20_000): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('The Windows helper is not running. Restart Swoop.'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('Windows took too long to answer.'));
      }, timeout);
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.child.stdin.write(`${JSON.stringify({ id, cmd, epoch: this.epoch, ...extra })}\n`);
    });
  }

  close(): void {
    this.closing = true;
    this.child?.stdin.end();
  }
}
