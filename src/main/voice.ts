// Downloads the speech model once, and runs the voice process.

import { net, utilityProcess, type UtilityProcess } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FromVoice } from './voice-engine.ts';

const NAME = 'sherpa-onnx-moonshine-base-en-int8';
const DOWNLOAD = {
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${NAME}.tar.bz2`,
  sha256: '21870cecaa2e44e4e2bf63e02d1072bed183ccd10284871353bd9d24dad14e5e',
  size: 250807309,
};

export class Voice {
  private readonly folder: string;
  private readonly o: { folder: string; vad: string; script: string; helper: string[]; emit(m: FromVoice): void };
  private child: UtilityProcess | null = null;
  private ready = false;
  downloading: number | null = null;

  constructor(o: { folder: string; vad: string; script: string; helper: string[]; emit(m: FromVoice): void }) {
    this.o = o;
    this.folder = join(o.folder, NAME);
  }

  get installed() {
    return existsSync(join(this.folder, 'tokens.txt'));
  }
  get running() {
    return this.ready;
  }

  start() {
    if (this.child || !this.installed) return;
    const child = utilityProcess.fork(this.o.script, [], { serviceName: 'Swoop voice' });
    this.child = child;
    child.on('message', (m: FromVoice) => {
      if (m.type === 'ready') this.ready = true;
      this.o.emit(m);
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = false;
      this.o.emit({ type: 'failed', message: 'Voice stopped working. Turn the microphone on again.' });
    });
    child.postMessage({ type: 'start', model: this.folder, vad: this.o.vad });
  }

  sound(samples: Float32Array) {
    // While the model is still loading, these wait in line, so the first words are not lost.
    this.child?.postMessage({ type: 'sound', samples });
  }
  reset() {
    this.child?.postMessage({ type: 'reset' });
  }

  async download(progress: (part: number) => void): Promise<void> {
    if (this.downloading !== null) return;
    this.downloading = 0;
    const archive = join(this.o.folder, 'voice.download');
    const unpacked = join(this.o.folder, 'voice.unpacking');
    try {
      mkdirSync(this.o.folder, { recursive: true });
      const response = await net.fetch(DOWNLOAD.url);
      if (!response.ok || !response.body) throw new Error(`The download failed (${response.status}). Try again later.`);
      const total = Number(response.headers.get('content-length')) || DOWNLOAD.size;
      const hash = createHash('sha256');
      const file = createWriteStream(archive);
      let got = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        got += chunk.length;
        if (!file.write(chunk)) await new Promise((r) => file.once('drain', r));
        const part = Math.min(0.97, got / total);
        if (part - this.downloading > 0.01) progress((this.downloading = part));
      }
      await new Promise<void>((resolve, reject) => file.end((e?: Error | null) => (e ? reject(e) : resolve())));
      if (hash.digest('hex') !== DOWNLOAD.sha256) throw new Error('The download was damaged. Try again.');
      progress((this.downloading = 0.98));
      rmSync(unpacked, { recursive: true, force: true });
      mkdirSync(unpacked, { recursive: true });
      const [file0, ...args] = this.o.helper;
      await promisify(execFile)(file0!, [...args, 'unpack', archive, unpacked], { windowsHide: true });
      rmSync(this.folder, { recursive: true, force: true });
      renameSync(join(unpacked, NAME), this.folder);
    } finally {
      this.downloading = null;
      rmSync(archive, { force: true });
      rmSync(unpacked, { recursive: true, force: true });
    }
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.ready = false;
    child?.kill();
  }
}
