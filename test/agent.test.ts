import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent, type Control, type Desktop, type Stage, type WindowInfo } from '../src/main/agent/agent.ts';
import { TurnCut, type Conversation, type Part, type ToolCall, type ToolResult, type TurnEnd, type TurnOptions } from '../src/main/providers/types.ts';

const notepad: WindowInfo = { hwnd: 1, title: 'Untitled - Notepad', exe: 'notepad.exe', blocked: false, x: 0, y: 0, w: 1920, h: 1080 };

class FakeDesktop implements Desktop {
  log: string[] = [];
  live = false;
  window: WindowInfo = notepad;
  items: Control[] = [];
  under_: { type: string; name: string; password?: boolean }[] = [];
  focus: { type: string; name: string; password?: boolean; text?: string } = { type: 'field', name: 'Text editor' };
  watching = false;
  snapshot = 0;
  slow = 0;
  begin() { this.live = true; }
  abort() { this.live = false; this.log.push('abort'); }
  async watch(on: boolean) { this.watching = on; }
  async screen() { return { x: 0, y: 0, w: 1920, h: 1080 }; }
  async capture() { return 'jpeg'; }
  async controls() { return { snapshot: ++this.snapshot, window: this.window, items: this.items, truncated: false }; }
  async target() { return this.window; }
  async under() { return this.under_; }
  async focused() { return this.focus; }
  async locate(n: number) { const c = this.items.find((i) => i.n === n); if (!c) throw new Error(`there is no element ${n}`); return { x: c.x + c.w / 2, y: c.y + c.h / 2 }; }
  private async did(what: string) {
    if (!this.live) throw new Error('stopped');
    if (this.slow) await sleep(this.slow);
    if (!this.live) throw new Error('stopped');
    this.log.push(what);
  }
  press(n: number) { return this.did(`press ${n}`); }
  click(x: number, y: number) { return this.did(`click ${x},${y}`); }
  type(text: string, soft: boolean) { return this.did(`type ${text}${soft ? ' (soft)' : ''}`); }
  key(combo: string) { return this.did(`key ${combo}`); }
  scroll(_x: number, _y: number, dx: number, dy: number) { return this.did(`scroll ${dx},${dy}`); }
  drag() { return this.did('drag'); }
  async open(target: string) { await this.did(`open ${target}`); return `Opened ${target}.`; }
}

type Step = (o: TurnOptions, given: { results: ToolResult[]; said: string }) => Promise<TurnEnd> | TurnEnd;
class Script implements Conversation {
  steps: Step[];
  given: { results: ToolResult[]; said: string }[] = [];
  private now: { results: ToolResult[]; said: string } = { results: [], said: '' };
  constructor(...steps: Step[]) { this.steps = steps; }
  private words(parts: Part[]) { return parts.map((p) => (p.type === 'text' ? p.text : '[picture]')).join('\n'); }
  user(parts: Part[]) { this.now.said += this.words(parts); }
  results(results: ToolResult[], then: Part[]) { this.now.results = results; this.now.said += this.words(then); }
  async turn(o: TurnOptions) {
    const given = this.now;
    this.given.push(given);
    this.now = { results: [], said: '' };
    const step = this.steps.shift();
    if (!step) throw new Error('script ran out');
    return step(o, given);
  }
}
const calls = (...list: [string, unknown][]): Step => (o) => {
  const made: ToolCall[] = list.map(([name, input], i) => ({ id: `c${i}`, name, input }));
  made.forEach(o.onCall);
  return { text: '', calls: made, stop: 'calls' };
};
const says = (text: string): Step => () => ({ text, calls: [], stop: 'done' });
const hang: Step = (o) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted'))));

function setup(script: Script, askAlways = false) {
  const desktop = new FakeDesktop();
  const states: string[] = [];
  let ended = () => {};
  const end = new Promise<void>((r) => (ended = r));
  const seen = new Map<string, () => void>();
  const stage: Stage = {
    state(phase, text) {
      states.push(`${phase}: ${text}`);
      seen.get(phase)?.();
      if (phase === 'idle') ended();
    },
    pointer() {}, shapes(s) { states.push(`shapes: ${JSON.stringify(s)}`); }, caption() {}, clear() {},
  };
  const agent = new Agent({ desktop, stage, start: () => script, askAlways: () => askAlways });
  return { desktop, states, agent, end, reaches: (phase: string) => new Promise<void>((r) => seen.set(phase, r)) };
}

test('runs a batch in order, then reports', async () => {
  const script = new Script(calls(['open', { target: 'Notepad' }], ['type', { text: 'milk' }], ['keys', { combo: 'ctrl+s' }]), says('Your list is ready.'));
  const { desktop, states, agent, end } = setup(script);
  agent.submit('write a shopping list');
  await end;
  assert.deepEqual(desktop.log, ['open Notepad', 'type milk', 'key ctrl+s']);
  assert.equal(states.at(-1), 'idle: Your list is ready.');
  assert.match(script.given[0]!.said, /Request: write a shopping list/);
  assert.equal(script.given[1]!.results.length, 3);
  assert.equal(desktop.watching, false);
});

test('starts acting while the model is still writing', async () => {
  let ranEarly = false;
  const s = setup(new Script(async (o) => {
    const one = { id: 'a', name: 'keys', input: { combo: 'win' } };
    o.onCall(one);
    await sleep(20);
    ranEarly = s.desktop.log.includes('key win');
    return { text: '', calls: [one], stop: 'calls' };
  }, says('ok')));
  s.agent.submit('open start');
  await s.end;
  assert.ok(ranEarly);
});

test('turns picture points into screen points', async () => {
  const { desktop, agent, end } = setup(new Script(calls(['click', { x: 728, y: 410 }]), says('ok')));
  agent.submit('click the middle');
  await end;
  const [x, y] = desktop.log[0]!.replace('click ', '').split(',').map(Number);
  assert.ok(Math.abs(x! - 960) <= 1 && Math.abs(y! - 541) <= 1, desktop.log[0]);
});

test('after a failed step, the rest of the batch is skipped and the model is told', async () => {
  const script = new Script(calls(['click', { x: 9999, y: 5 }], ['type', { text: 'oops' }]), says('ok'));
  const { desktop, agent, end } = setup(script);
  agent.submit('go');
  await end;
  assert.deepEqual(desktop.log, []);
  assert.match(script.given[1]!.results[0]!.text, /outside the screenshot/);
  assert.match(script.given[1]!.results[1]!.text, /Skipped/);
});

test('bad input is refused before anything runs', async () => {
  const script = new Script(calls(['click', { x: '10', y: 5 }]), calls(['format_disk', {}]), calls(['type', '{"text": "half']), says('ok'));
  const { desktop, agent, end } = setup(script);
  agent.submit('go');
  await end;
  assert.deepEqual(desktop.log, []);
  assert.match(script.given[1]!.results[0]!.text, /x must be a number/);
  assert.match(script.given[2]!.results[0]!.text, /no tool called/);
  assert.match(script.given[3]!.results[0]!.text, /must be an object/);
});

const sendButton: Control = { n: 1, type: 'button', name: 'Send', x: 100, y: 100, w: 80, h: 30 };

test('asks before pressing Send, even if the model did not say it was risky', async () => {
  for (const yes of [true, false]) {
    const script = new Script(calls(['press', { element: 1 }]), says('ok'));
    const s = setup(script);
    s.desktop.items = [sendButton];
    const asked = s.reaches('approval');
    s.agent.submit('send it');
    await asked;
    assert.deepEqual(s.desktop.log, []);
    assert.equal(s.desktop.watching, false, 'the person may use the mouse to answer');
    s.agent.pause();
    s.agent.answer(yes);
    await s.end;
    assert.deepEqual(s.desktop.log, yes ? ['press 1'] : []);
    if (!yes) assert.match(script.given[1]!.results[0]!.text, /said no/);
  }
});

test('a click by coordinates on Send asks too', async () => {
  const s = setup(new Script(calls(['click', { x: 50, y: 50 }]), says('ok')));
  s.desktop.under_ = [{ type: 'other', name: '' }, { type: 'button', name: 'Send message' }];
  const asked = s.reaches('approval');
  s.agent.submit('go');
  await asked;
  s.agent.answer(false);
  await s.end;
  assert.deepEqual(s.desktop.log, []);
});

test('never types into a password field', async () => {
  const script = new Script(calls(['type', { text: 'hunter2' }]), says('Please type your password.'));
  const s = setup(script);
  s.desktop.focus = { type: 'field', name: 'Password', password: true };
  s.agent.submit('log me in');
  await s.end;
  assert.deepEqual(s.desktop.log, []);
  assert.match(script.given[1]!.results[0]!.text, /password field/);
});

test('ask-every-time mode asks for harmless steps', async () => {
  const s = setup(new Script(calls(['keys', { combo: 'end' }]), says('ok')), true);
  const asked = s.reaches('approval');
  s.agent.submit('go');
  await asked;
  s.agent.answer(true);
  await s.end;
  assert.deepEqual(s.desktop.log, ['key end']);
});

test('when the person takes the mouse, it stops at once, waits, then looks again', async () => {
  const script = new Script(calls(['type', { text: 'one' }], ['type', { text: 'two' }]), says('finished'));
  const s = setup(script);
  s.desktop.slow = 40;
  s.agent.submit('go');
  await sleep(20);
  s.agent.pause();
  await sleep(120);
  assert.deepEqual(s.desktop.log, ['abort']);
  assert.equal(script.given.length, 1, 'nothing is sent while paused');
  s.agent.resume();
  await s.end;
  assert.match(script.given[1]!.results[0]!.text, /stepped in/);
  assert.match(script.given[1]!.results[1]!.text, /Skipped/);
});

test('words said while it works change the task, and it is told what already ran', async () => {
  const script = new Script(async (o) => {
    o.onCall({ id: 'a', name: 'type', input: { text: 'milk' } });
    return hang(o, { results: [], said: '' });
  }, says('Added eggs.'));
  const s = setup(script);
  s.agent.submit('write milk');
  await sleep(30);
  s.agent.submit('and eggs');
  await s.end;
  assert.match(script.given[1]!.said, /already run: Type "milk"/);
  assert.match(script.given[1]!.said, /just added to the request: and eggs/);
});

test('stop ends everything, in every phase', async () => {
  for (const phase of ['thinking', 'acting', 'approval', 'paused']) {
    const script = new Script(phase === 'thinking' ? hang : calls(['press', { element: 1 }], ['type', { text: 'no' }]), says('never'));
    const s = setup(script);
    s.desktop.items = [phase === 'approval' ? sendButton : { ...sendButton, name: 'Bold' }];
    s.desktop.slow = 50;
    s.agent.submit('go');
    await sleep(20);
    if (phase === 'paused') s.agent.pause();
    s.agent.stop();
    await s.end;
    assert.equal(s.states.at(-1), 'idle: Stopped.', phase);
    assert.ok(!s.desktop.log.some((l) => l.startsWith('press') || l.startsWith('type')), phase);
    assert.equal(script.given.length, 1, phase);
    assert.equal(s.agent.busy, false);
  }
});

test('a dropped connection carries on instead of repeating what ran', async () => {
  const script = new Script(async (o) => {
    o.onCall({ id: 'a', name: 'type', input: { text: 'once' } });
    throw new TurnCut('dropped');
  }, says('ok'));
  const s = setup(script);
  s.agent.submit('go');
  await s.end;
  assert.deepEqual(s.desktop.log, ['type once']);
  assert.match(script.given[1]!.said, /cut off.*already run: Type "once"/s);
});

test('a drawing with an answer ends the task in one step', async () => {
  const script = new Script(calls(['draw', { shapes: [{ kind: 'circle', element: 1, text: 'Here' }], answer: 'It is top left.' }]));
  const s = setup(script);
  s.desktop.items = [{ ...sendButton, name: 'Font size' }];
  s.agent.submit('where is font size');
  await s.end;
  assert.equal(s.states.at(-1), 'idle: It is top left.');
  assert.ok(s.states.includes('shapes: [{"kind":"circle","text":"Here","x":100,"y":100,"w":80,"h":30}]'));
  assert.equal(script.given.length, 1);
});

test('text in a chat app keeps line breaks from sending it', async () => {
  const s = setup(new Script(calls(['type', { text: 'hi\nthere' }]), says('ok')));
  s.desktop.window = { ...notepad, exe: 'slack.exe', title: 'general - Slack' };
  s.agent.submit('go');
  await s.end;
  assert.deepEqual(s.desktop.log, ['type hi\nthere (soft)']);
});

test('admin windows are explained, not clicked in vain', async () => {
  const script = new Script(calls(['click', { x: 5, y: 5 }]), says('ok'));
  const s = setup(script);
  s.desktop.window = { ...notepad, blocked: true };
  s.agent.submit('go');
  await s.end;
  assert.match(script.given[1]!.results[0]!.text, /administrator/);
  assert.deepEqual(s.desktop.log, []);
});
