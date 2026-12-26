// Drives the real helper .exe against real Windows programs.
// On Windows: node test/helper.live.mjs
// On Linux: HELPER_RUNNER=wine node test/helper.live.mjs (needs a display)
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const exe = process.env.HELPER_EXE ?? 'helper/target/x86_64-pc-windows-gnu/release/swoop-helper.exe';
const runner = process.env.HELPER_RUNNER;
const [cmd, args] = runner ? [runner, [exe]] : [exe, []];
// Programs the helper opens would keep an inherited stderr open for ever.
const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
child.stderr.on('data', (d) => process.stdout.write(`  [helper] ${d}`));
const waiting = new Map();
const events = [];
let next = 1;
let epoch = 1;
createInterface({ input: child.stdout }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.event) return events.push(m);
  const w = waiting.get(m.id);
  waiting.delete(m.id);
  if (m.error) w.reject(new Error(m.error));
  else w.resolve(m.ok);
});
const call = (name, extra = {}) =>
  new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, cmd: name, epoch, ...extra }) + '\n');
  });
const timed = async (label, p) => {
  const t = performance.now();
  const r = await p;
  console.log(`  ${label}: ${(performance.now() - t).toFixed(0)} ms`);
  return r;
};
let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
};
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(100);
  }
};
const shot = (m, extra = {}) =>
  call('capture', { x: m.x, y: m.y, w: m.w, h: m.h, outW: Math.min(1456, m.w), outH: Math.round((Math.min(1456, m.w) * m.h) / m.w), ...extra });

setTimeout(() => {
  console.log('FAIL took too long');
  child.kill();
  process.exit(1);
}, 90_000).unref();

await until(() => events.some((e) => e.event === 'ready'), 20_000);
await call('hello');
const monitors = await call('monitors');
console.log('monitors', JSON.stringify(monitors));
const screen = monitors[0];

await check('takes a screenshot', async () => {
  const s = await timed('screenshot', shot(screen));
  const jpeg = Buffer.from(s.jpeg, 'base64');
  assert.equal(jpeg.subarray(0, 2).toString('hex'), 'ffd8');
  console.log(`  ${s.w}x${s.h}, ${Math.round(jpeg.length / 1024)} KB, ${s.ms} ms inside the helper`);
});

await check('opens Notepad and finds its window', async () => {
  await call('launch', { target: 'notepad.exe' });
  const w = await until(async () => {
    const t = await call('target');
    return t?.exe?.toLowerCase() === 'notepad.exe' && t;
  });
  assert.match(w.title, /notepad/i);
  assert.equal(w.blocked, false);
});

await check('reads the controls', async () => {
  const e = await timed('controls', call('elements'));
  console.log('  ' + e.items.slice(0, 12).map((i) => `${i.n}:${i.type}:${i.name}`).join(' | '));
  assert.ok(Array.isArray(e.items));
});

if (process.platform === 'win32') {
  await check('opens a menu by pressing it by name, and reads what is in it', async () => {
    const e = await call('elements');
    const file = e.items.find((i) => i.type === 'menu item' && i.name === 'File');
    assert.ok(file, 'no File menu in the list');
    const pressed = await call('press', { n: file.n, snapshot: e.snapshot });
    const open = await until(async () => {
      const now = await call('elements');
      return now.items.some((i) => i.type === 'menu item' && /^Save/.test(i.name)) && now;
    }, 5000);
    const save = open.items.find((i) => /^Save/.test(i.name));
    console.log(`  pressed: ${pressed.how}. In the menu: ${open.items.filter((i) => i.type === 'menu item').map((i) => i.name).join(' | ')}`);
    const { chain } = await call('element_at', { x: Math.round(save.x + save.w / 2), y: Math.round(save.y + save.h / 2) });
    assert.ok(chain.some((c) => c.name === save.name), `under the point: ${JSON.stringify(chain)}`);
    await call('key', { combo: 'esc', times: 2 });
  });
}

await check('types text that lands in the window', async () => {
  const before = await shot(screen);
  await timed('type 44 characters', call('type', { text: 'Milk, eggs, bread. ₹250 naïve\nSecond line 😀' }));
  const after = await shot(screen, { settleMin: 80, settleMax: 1200, settleExpect: 500 });
  assert.notEqual(before.jpeg, after.jpeg);
  if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from(after.jpeg, 'base64'));
});

await check('selects all and copies what it typed', async () => {
  await call('key', { combo: 'ctrl+a' });
  const s = await call('selection');
  console.log('  selection: ' + JSON.stringify(s));
  if (process.platform === 'win32') assert.equal(s.text.replace(/\r/g, ''), 'Milk, eggs, bread. ₹250 naïve\nSecond line 😀');
});

await check('moves the pointer to the exact pixel', async () => {
  for (const [x, y] of [[0, 0], [333, 555], [screen.w - 1, screen.h - 1], [Math.floor(screen.w / 2) + 1, Math.floor(screen.h / 2) + 1]]) {
    await call('move', { x: screen.x + x, y: screen.y + y });
    const at = await call('cursor');
    assert.deepEqual([at.x, at.y], [screen.x + x, screen.y + y]);
  }
});

await check('abort stops a long action part way', async () => {
  const typing = call('type', { text: 'x'.repeat(6000) });
  await sleep(120);
  const t = performance.now();
  await call('abort');
  await assert.rejects(typing, /stopped/);
  console.log(`  stopped ${(performance.now() - t).toFixed(0)} ms after abort`);
  await assert.rejects(call('click', { x: 5, y: 5 }), /stopped/);
  epoch++;
  await call('move', { x: 400, y: 400 });
});

await check('refuses an old element number', async () => {
  const e = await call('elements');
  await assert.rejects(call('press', { n: 1, snapshot: e.snapshot - 1 }), /newest/);
  await assert.rejects(call('press', { n: 9999, snapshot: e.snapshot }), /no element/);
});

await check('its own input is not mistaken for the person', async () => {
  await call('watch', { on: true });
  await sleep(200);
  events.length = 0;
  await call('move', { x: 700, y: 500, ms: 150 });
  await call('key', { combo: 'end' });
  await call('click', { x: 700, y: 500 });
  await sleep(300);
  assert.deepEqual(events.filter((e) => e.event === 'user'), []);
});
epoch++;

if (process.env.PERSON) {
  // A script that moves the real mouse and presses real keys, from outside the helper.
  const { execFileSync } = await import('node:child_process');
  await check('notices the person taking the mouse, and stops', async () => {
    events.length = 0;
    const typing = call('type', { text: 'y'.repeat(8000) }).then(() => 'finished', (e) => e.message);
    await sleep(80);
    execFileSync('xdotool', Array.from({ length: 12 }, (_, i) => ['mousemove', '--sync', String(620 + i * 9), String(420 + i * 6)]).flat());
    assert.equal(await typing, 'stopped');
    assert.ok(events.some((e) => e.kind === 'mouse'));
    epoch++;
  });
  await check('notices Esc twice', async () => {
    events.length = 0;
    execFileSync('xdotool', ['key', '--delay', '80', 'Escape', 'Escape']);
    await until(() => events.some((e) => e.kind === 'esc2'), 1500);
    epoch++;
  });
}

await call('watch', { on: false });
epoch++;
await check('switches between windows', async () => {
  await call('launch', { target: 'winver.exe' });
  await until(async () => (await call('windows')).length >= 2);
  const list = await call('windows');
  console.log('  ' + list.map((w) => `${w.exe}:${w.title}`).join(' | '));
  const pad = list.find((w) => w.exe.toLowerCase() === 'notepad.exe');
  await call('activate', { hwnd: pad.hwnd });
  assert.equal((await call('target')).hwnd, pad.hwnd);
});
if (process.platform === 'win32') {
  const form = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'test/form.ps1'], { stdio: 'ignore' });
  const read = async () => {
    const e = await call('elements');
    return { ...e, named: (name) => e.items.find((i) => i.name === name) };
  };
  await check('reads and presses the controls of a form', async () => {
    const window = await until(async () => (await call('windows')).find((w) => w.title === 'Swoop test form'), 15_000);
    await call('activate', { hwnd: window.hwnd });
    const e = await read();
    console.log('  ' + e.items.map((i) => `${i.type}:${i.name}${i.password ? ':hidden' : ''}`).join(' | '));
    assert.equal(e.named('Email').value, 'sam@example.com');
    assert.equal(e.named('Remember me').on, false);
    assert.equal(e.named('Not yet').disabled, true);
    await assert.rejects(call('press', { n: e.named('Not yet').n, snapshot: e.snapshot }), /greyed out/);
    await call('press', { n: e.named('Remember me').n, snapshot: e.snapshot });
    await until(async () => (await read()).named('Remember me').on === true, 3000);
    const again = await read();
    await call('press', { n: again.named('Send').n, snapshot: again.snapshot });
    await until(async () => (await call('target')).title === 'Swoop test form: sent', 3000);
  });
  await check('recognises a password field and never reads it', async () => {
    const e = await read();
    const field = e.named('Password');
    assert.equal(field.password, true);
    assert.ok(!JSON.stringify(e.items).includes('secret-words'));
    await call('click', { x: Math.round(field.x + field.w / 2), y: Math.round(field.y + field.h / 2) });
    await call('key', { combo: 'ctrl+a' });
    const focused = await call('selection');
    assert.equal(focused.password, true);
    assert.equal(focused.text, '');
  });
  form.kill();
}
await check('lists apps without failing', async () => {
  const apps = await timed('apps', call('apps'));
  console.log(`  ${apps.length} apps`);
  if (process.platform === 'win32') assert.ok(apps.length > 10);
});

console.log(failures ? `${failures} failed` : 'all passed');
child.stdin.end();
await new Promise((r) => child.once('exit', r));
process.exit(failures ? 1 : 0);
