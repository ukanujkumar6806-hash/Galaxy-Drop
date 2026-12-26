// Runs the whole app against real programs, with a pretend AI server.
// On Windows: node test/app.live.mjs
// On Linux: SWOOP_HELPER='["wine","helper/.../swoop-helper.exe"]' node test/app.live.mjs (needs a display)
// SHOTS=folder also saves pictures of each step.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const { _electron } = createRequire(import.meta.url)('playwright');
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

// ---------------------------------------------------------- pretend AI server
const seen = [];
let script = [];
const server = createServer(async (req, res) => {
  if (req.url.endsWith('/models')) return res.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'list', data: [{ id: 'pretend-vl', object: 'model' }, { id: 'nomic-embed-text', object: 'model' }] }));
  let raw = '';
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  seen.push({ body, at: Date.now() });
  const step = script.shift();
  let reply = step;
  if (typeof step === 'function') {
    try {
      reply = step(body);
    } catch (e) {
      reply = `The test failed: ${e.message.slice(0, 600)}`;
    }
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (reply?.hang) return;
  if (typeof reply === 'string') chunk({ content: reply });
  else for (const [index, [name, input]] of reply.entries()) chunk({ tool_calls: [{ index, id: `c${seen.length}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
  chunk({}, typeof reply === 'string' ? 'stop' : 'tool_calls');
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const lastText = (body) => body.messages.filter((m) => m.role !== 'system').slice(-6).map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '[picture]').join('\n'))).join('\n');

// ------------------------------------------------------------------- the app
const data = mkdtempSync(join(tmpdir(), 'swoop-test-'));
writeFileSync(join(data, 'settings.json'), JSON.stringify({ provider: 'local', localUrl: `http://127.0.0.1:${server.address().port}/v1`, models: { local: 'pretend-vl' } }));
const app = await _electron.launch({
  executablePath: process.env.SWOOP_EXE ?? createRequire(import.meta.url)('electron'),
  args: [...(process.env.SWOOP_EXE ? [] : [resolve('.')]), `--user-data-dir=${data}`, ...(process.platform === 'linux' ? ['--no-sandbox', '--enable-transparent-visuals', '--disable-gpu'] : []), ...(process.env.MIC_WAV ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${process.env.MIC_WAV}%noloop`] : [])],
  env: { ...process.env },
});
app.process().stderr.on('data', (d) => process.env.VERBOSE && process.stdout.write(`  [app] ${d}`));
app.process().stdout.on('data', (d) => process.stdout.write(`  [app] ${d}`));
const page = async (name) => {
  for (let i = 0; i < 100; i++) {
    const p = app.windows().find((w) => w.url().endsWith(`${name}.html`));
    if (p) return p;
    await sleep(100);
  }
  throw new Error(`no ${name} window`);
};
const bar = await page('bar');
const overlay = await page('overlay');
const problems = [];
for (const [n, p] of [['bar', bar], ['overlay', overlay]]) {
  p.on('pageerror', (e) => problems.push(`${n}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && problems.push(`${n}: ${m.text()}`));
}
const snap = async (name) => {
  if (!shots) return;
  const file = resolve(shots, `${name}.png`);
  try {
    if (process.platform !== 'win32') return void execFileSync('import', ['-window', 'root', file]);
    // Swoop hides itself from pictures of the screen, so let it be seen for a moment.
    const visible = (on) => bar.evaluate((v) => window.swoop.ask('settings:set', { visibleInRecordings: v }), on);
    await visible(true);
    await sleep(300);
    execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($m).CopyFromScreen(0,0,0,0,$m.Size); $m.Save('${file}')`]);
    await visible(false);
    await sleep(200);
    return file;
  } catch (e) {
    console.log(`  no picture of ${name}: ${e.message.slice(0, 200)}`);
  }
};
/** What a person sees: how much of the bar's place is bar, and how much is drawn elsewhere. */
const visibleParts = (file) =>
  app.evaluate(({ BrowserWindow, nativeImage, screen }, path) => {
    const picture = nativeImage.createFromPath(path);
    const { width } = picture.getSize();
    const k = width / screen.getPrimaryDisplay().size.width;
    const r = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Swoop').getBounds();
    const p = picture.toBitmap();
    const like = (i, red, green, blue) => Math.abs(p[i] - blue) < 10 && Math.abs(p[i + 1] - green) < 10 && Math.abs(p[i + 2] - red) < 10;
    let [ink, inside, coral] = [0, 0, 0];
    for (let i = 0; i < p.length; i += 4) {
      const x = ((i / 4) % width) / k;
      const y = Math.floor(i / 4 / width) / k;
      if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
        inside++;
        if (like(i, 0x15, 0x17, 0x1c)) ink++;
      } else if (like(i, 0xff, 0x6a, 0x3d)) coral++;
    }
    return { bar: ink / inside, drawn: coral };
  }, file);
const text = () => bar.locator('#text').textContent();
const phase = () => bar.evaluate(() => document.body.dataset.phase);
const until = async (what, fn, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}. Bar: ${await phase()} "${await text()}"`);
    await sleep(40);
  }
};
const ask = async (request, ...steps) => {
  script = steps;
  seen.length = 0;
  await bar.locator('#input').fill(request);
  await bar.locator('#input').press('Enter');
};
let failures = 0;
let afterTyping = null;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.message}`);
    await snap(`fail-${failures}`);
    await bar.evaluate(() => window.swoop.send('stop')).catch(() => {});
    await sleep(500);
  }
};

await sleep(2500); // The helper starts.
await snap('1-ready');
const only = process.env.ONLY_VOICE ? async () => {} : check;
await only('opens Notepad, types, and reports back', async () => {
  const t = Date.now();
  await ask('Open Notepad and write a shopping list', [['open', { target: 'Notepad' }], ['type', { text: 'Shopping list\n- milk\n- eggs\n- bread' }]], (body) => (assert.match(lastText(body), /(Opened\. )?"Untitled - Notepad".* in front/), 'Your shopping list is in Notepad.'));
  await until('the answer', async () => (await text()) === 'Your shopping list is in Notepad.');
  console.log(`  took ${Date.now() - t} ms, with no AI thinking time`);
  assert.match(lastText(seen[0].body), /Request: Open Notepad and write a shopping list/);
  assert.match(lastText(seen[1].body), /Front window: "\*?Untitled - Notepad" \(notepad\.exe\)/i);
  const image = seen[1].body.messages.at(-1).content.find((p) => p.type === 'image_url');
  if (shots) writeFileSync(join(shots, 'what-the-ai-sees.jpg'), Buffer.from(image.image_url.url.split(',')[1], 'base64'));
  afterTyping = image.image_url.url;
  if (process.platform === 'win32') {
    // Windows must leave Swoop's own bar out of what the AI sees.
    const covered = await app.evaluate(({ BrowserWindow, nativeImage, screen }, url) => {
      const picture = nativeImage.createFromDataURL(url);
      const k = picture.getSize().width / screen.getPrimaryDisplay().size.width;
      const r = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Swoop').getBounds();
      const part = picture.crop({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.width * k), height: Math.round(r.height * k) }).toBitmap();
      let ink = 0;
      for (let i = 0; i < part.length; i += 4) if (Math.abs(part[i] - 0x1c) < 6 && Math.abs(part[i + 1] - 0x17) < 6 && Math.abs(part[i + 2] - 0x15) < 6) ink++;
      return ink / (part.length / 4);
    }, afterTyping);
    console.log(`  bar in the AI's picture: ${(covered * 100).toFixed(1)}%`);
    assert.ok(covered < 0.2, 'the AI can see the bar');
  }
  await snap('2-done');
});
await only('draws on the screen', async () => {
  await ask('Where is the File menu?', [['draw', { shapes: [{ kind: 'circle', x: 420, y: 208, w: 26, h: 14, text: 'File menu' }, { kind: 'arrow', x: 700, y: 400, text: 'You can type here' }], answer: 'It is at the top left of Notepad.' }]]);
  await until('the answer', async () => (await text()) === 'It is at the top left of Notepad.');
  // The picture sent straight after typing must already show all of the text, or a
  // real AI would think it had failed and type it again. This one was taken at rest.
  const atRest = seen[0].body.messages.findLast((m) => Array.isArray(m.content)).content.find((p) => p.type === 'image_url').image_url.url;
  const missing = await app.evaluate(({ nativeImage }, [a, b]) => {
    const [p, q] = [a, b].map((u) => nativeImage.createFromDataURL(u).toBitmap());
    let n = 0;
    for (let i = 0; i < p.length * 0.75; i += 4) if (q[i] < 90 && p[i] > 200) n++; // Ink that was not there yet, above Swoop's own bar.
    return n;
  }, [afterTyping, atRest]);
  if (shots) writeFileSync(join(shots, 'at-rest.jpg'), Buffer.from(atRest.split(',')[1], 'base64'));
  assert.ok(missing < 30, `the AI saw a half-finished screen (${missing} dark pixels missing)`);
  assert.equal(await overlay.locator('#shapes .over').count(), 2);
  assert.equal(await overlay.locator('.label').count(), 2);
  await sleep(700);
  const file = await snap('3-drawing');
  if (process.platform === 'win32') {
    const seenByPerson = await visibleParts(file);
    console.log(`  a person sees: bar ${(seenByPerson.bar * 100).toFixed(0)}%, ${seenByPerson.drawn} pixels of drawing`);
    assert.ok(seenByPerson.bar > 0.4, 'the bar is not on the screen');
    assert.ok(seenByPerson.drawn > 300, 'the drawing is not on the screen');
  }
});
await only('asks before something risky, and "Don’t allow" stops it', async () => {
  await ask('Clear the note', [['keys', { combo: 'ctrl+a', confirm: 'Delete everything in this note' }]], (b) => (assert.match(lastText(b), /said no/), 'OK, I left it.'));
  await until('the question', async () => (await phase()) === 'approval');
  assert.equal(await text(), 'Delete everything in this note?');
  await sleep(300);
  await snap('4-approval');
  await bar.locator('#no').click();
  await until('the answer', async () => (await text()) === 'OK, I left it.');
});
await only('"Allow" goes ahead', async () => {
  await ask('Clear the note', [['keys', { combo: 'ctrl+a', confirm: 'Delete everything in this note' }], ['keys', { combo: 'delete' }], ['type', { text: 'Empty now' }]], 'Cleared.');
  await until('the question', async () => (await phase()) === 'approval');
  await bar.locator('#yes').click();
  await until('the answer', async () => (await text()) === 'Cleared.');
});
await only('Stop works while the AI is thinking', async () => {
  await ask('Something slow', { hang: true });
  await until('work', async () => seen.length === 1);
  await snap('5-working');
  await bar.locator('#stop').click();
  await until('the stop', async () => (await text()) === 'Stopped.', 1500);
  assert.equal(await phase(), 'idle');
});
await only('new words change the task while it works', async () => {
  await ask('Write one', { hang: true }, (b) => (assert.match(lastText(b), /just added to the request: make it two/), 'Two it is.'));
  await until('work', async () => seen.length === 1);
  await bar.locator('#input').fill('make it two');
  await until('the pause', async () => (await phase()) === 'paused');
  await bar.locator('#input').press('Enter');
  await until('the answer', async () => (await text()) === 'Two it is.');
});
if (process.platform === 'linux' && !process.env.NO_PERSON) {
  await only('the person moving the mouse pauses it, Continue goes on', async () => {
    execFileSync('xdotool', ['mousemove', '900', '300']); // Away from the bar, where moving is allowed.
    await ask('Write a long text', [['type', { text: 'word '.repeat(10) }], ['wait', { seconds: 10 }]], 'Finished.');
    await sleep(1200);
    for (let i = 0; i < 12; i++) execFileSync('xdotool', ['mousemove_relative', '--', '9', '6']);
    await until('the pause', async () => (await phase()) === 'paused', 3000);
    await snap('6-paused');
    await bar.locator('#yes').click();
    await until('the answer', async () => (await text()) === 'Finished.');
  });
}
if (process.env.VOICE === '1') {
  // The microphone plays a recording: a request, then "Stop" while it is being worked on.
  await check('downloads and unpacks the voice files', async () => {
    const t = Date.now();
    assert.deepEqual(await bar.evaluate(() => window.swoop.ask('voice:download')), { ok: true });
    console.log(`  took ${((Date.now() - t) / 1000).toFixed(0)} s`);
  });
  await check('does what is said, and "Stop" stops it', async () => {
    script = [{ hang: true }];
    seen.length = 0;
    const heard = [];
    await bar.exposeFunction('note', (t) => heard.push(t));
    await bar.evaluate(() => new MutationObserver(() => window.note(document.querySelector('#heard').textContent)).observe(document.querySelector('#heard'), { childList: true }));
    await bar.locator('#mic').click();
    await until('the request', async () => seen.length === 1, 25_000);
    console.log('  heard:', lastText(seen[0].body).match(/Request: (.*)/)[1]);
    console.log('  live words:', heard.filter(Boolean).length, 'updates');
    assert.match(lastText(seen[0].body), /open notepad and write a shopping list/i);
    await snap('9-listening');
    await until('the stop', async () => (await text()) === 'Stopped.', 12_000);
    await bar.locator('#mic').click();
    await until('the microphone to turn off', async () => (await bar.locator('#mic').getAttribute('aria-pressed')) === 'false');
  });
}
await only('a server that is not there gives a clear message', async () => {
  await bar.evaluate(() => 0);
  server.closeAllConnections();
  server.close();
  await ask('hello');
  await until('the message', async () => /could not reach the AI/.test(await text()), 20_000);
});
await only('settings open and load', async () => {
  await bar.locator('#settings').click();
  const settings = await page('settings');
  settings.on('pageerror', (e) => problems.push(`settings: ${e.message}`));
  await settings.waitForSelector('#provider');
  await sleep(1500);
  assert.equal(await settings.locator('#provider').inputValue(), 'local');
  await snap('7-settings');
  await settings.selectOption('#provider', 'anthropic');
  await sleep(500);
  assert.equal(await settings.locator('#model').inputValue(), 'claude-opus-5-6');
  if (shots) await settings.screenshot({ path: join(shots, '8-settings-claude.png'), fullPage: true });
});
if (process.platform === 'win32') {
  await only('locks a saved key with the Windows account', async () => {
    const view = await bar.evaluate(() => window.swoop.ask('key:set', { provider: 'openai', key: 'pretend-key-123' }));
    assert.equal(view.hasKey.openai, true);
    assert.ok(!readFileSync(join(data, 'keys.json'), 'utf8').includes('pretend-key-123'));
  });
}
await check('no errors in any window', async () => assert.deepEqual(problems, []));
// Programs it opened can hold its output open, so do not wait for ever.
const gone = new Promise((r) => app.process().once('exit', () => r(true)));
void app.close();
if (!(await Promise.race([gone, sleep(5000)]))) failures++, console.log('FAIL the app did not quit');
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
