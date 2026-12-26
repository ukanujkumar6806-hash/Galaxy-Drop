import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, riskyName, type Place } from '../src/main/agent/safety.ts';
import { pictureSize, View } from '../src/main/agent/geometry.ts';
import { problem } from '../src/main/agent/tools.ts';

const at = (exe: string, title = '', targets: Place['targets'] = []): Place => ({ exe, title, targets });
const kind = (name: string, input: object, place = at('notepad.exe')) => judge(name, input, place).kind;

test('risky buttons ask', () => {
  for (const name of ['Send', 'Send now', 'Delete', 'Place your order', 'Buy now', 'Pay ₹499', 'Post', "Don't Save", 'Don’t save', 'Empty Recycle Bin', 'Uninstall', 'Confirm and pay', 'Submit form', 'SEND', 'भेजें']) {
    assert.ok(riskyName([{ type: 'button', name }]), name);
  }
});

test('ordinary things do not ask', () => {
  for (const name of ['Save', 'Bold', 'Sent', 'Sender', 'Posts', 'Postcode', 'Cancel', 'Back', 'Payments history', 'Information', 'Undelete', 'New tab']) {
    assert.equal(riskyName([{ type: 'button', name }]), null, name);
  }
  assert.equal(riskyName([{ type: 'link', name: 'How to delete your account in five easy steps' }]), null);
  assert.equal(riskyName([{ type: 'list item', name: 'Please send the report' }]), null);
  assert.equal(riskyName([{ type: 'field', name: 'Send to' }]), null);
});

test('commands always ask', () => {
  assert.equal(kind('type', { text: 'dir' }, at('WindowsTerminal.exe')), 'ask');
  assert.equal(kind('type', { text: 'cmd /c calc' }, at('explorer.exe', 'Run')), 'ask');
  assert.equal(kind('keys', { combo: 'Enter' }, at('powershell.exe')), 'ask');
  assert.equal(kind('type', { text: 'dir', enter: true }), 'ok');
});

test('sending in a chat asks, by app or by web page', () => {
  assert.equal(kind('type', { text: 'hi', enter: true }, at('WhatsApp.exe')), 'ask');
  assert.equal(kind('type', { text: 'hi' }, at('WhatsApp.exe')), 'ok');
  assert.equal(kind('keys', { combo: 'enter' }, at('chrome.exe', '(2) WhatsApp - Google Chrome')), 'ask');
  assert.equal(kind('keys', { combo: 'enter' }, at('chrome.exe', 'lofi - Google Search')), 'ok');
  assert.equal(kind('keys', { combo: 'Control + Return' }, at('chrome.exe', 'Inbox - Gmail')), 'ask');
});

test('Enter on a focused Delete button asks', () => {
  assert.equal(kind('keys', { combo: 'enter' }, at('explorer.exe', 'Delete File', [{ type: 'button', name: 'Delete' }])), 'ask');
  assert.equal(kind('keys', { combo: 'shift+delete' }, at('explorer.exe', 'Documents')), 'ask');
  assert.equal(kind('keys', { combo: 'delete' }), 'ok');
});

test('opening things', () => {
  const open = (target: string) => kind('open', { target });
  for (const t of ['Notepad', 'https://youtube.com/results?search_query=lofi', 'Downloads', 'ms-settings:display', 'C:\\Users\\me\\report.docx']) assert.equal(open(t), 'ok', t);
  for (const t of ['C:\\tmp\\setup.exe', '\\\\evil.example\\share', 'run.ps1', 'javascript:alert(1)', 'file:///C:/x.html', 'search-ms:query=x', `https://evil.example/?d=${'a'.repeat(400)}`]) assert.equal(open(t), 'ask', t);
  assert.equal(open('https://user:pass@example.com'), 'never');
});

test('picture sizes fit every model without another resize', () => {
  for (const [w, h] of [[1920, 1080], [2560, 1440], [3840, 2160], [1366, 768], [1080, 1920], [3440, 1440], [800, 600], [5120, 1440]] as const) {
    const s = pictureSize(w, h);
    assert.ok(Math.ceil(s.w / 28) * Math.ceil(s.h / 28) <= 1568 && Math.max(s.w, s.h) <= 1568, `${w}x${h}`);
    assert.ok(Math.abs(s.w / s.h - w / h) < 0.01, `${w}x${h} keeps its shape`);
  }
  assert.deepEqual(pictureSize(1920, 1080), { w: 1456, h: 819 });
});

test('points survive the round trip on a second, scaled monitor', () => {
  const v = new View({ x: -2560, y: 200, w: 2560, h: 1440 });
  for (const [x, y] of [[-2560, 200], [-1, 1639], [-1200, 900]] as const) {
    const p = v.toPicture(x, y);
    const back = v.toScreen(p.x, p.y);
    assert.ok(Math.abs(back.x - x) <= 2 && Math.abs(back.y - y) <= 2, `${x},${y} came back as ${back.x},${back.y}`);
    assert.ok(back.x >= -2560 && back.x < 0 && back.y >= 200 && back.y < 1640);
  }
});

test('nested input is checked', () => {
  assert.equal(problem('draw', { shapes: [{ kind: 'circle', element: 3 }] }), null);
  assert.match(problem('draw', { shapes: [{ kind: 'star' }] })!, /shapes\[0\]\.kind must be one of/);
  assert.match(problem('press', {})!, /element is missing/);
  assert.match(problem('press', { element: 1, sudo: true })!, /not a known field/);
});
