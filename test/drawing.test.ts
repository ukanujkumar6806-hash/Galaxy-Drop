import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepOn, lay } from '../src/ui/drawing.ts';

const screen = { w: 1920, h: 1080 };
test('arrows stay on the screen, whichever corner they point at', () => {
  for (const [x, y] of [[5, 5], [1915, 5], [5, 1075], [1915, 1075], [960, 540]] as const) {
    const { path, label } = lay({ kind: 'arrow', x, y, w: 0, h: 0, text: 'here' }, screen);
    const n = path!.match(/-?\d+(\.\d+)?/g)!.map(Number);
    for (let i = 0; i < n.length; i += 2) assert.ok(n[i]! >= -12 && n[i]! <= 1932 && n[i + 1]! >= -12 && n[i + 1]! <= 1092, `${x},${y}: ${n[i]},${n[i + 1]}`);
    assert.ok(label);
  }
});
test('labels are kept on the screen', () => {
  assert.deepEqual(keepOn({ x: -40, y: 1070, w: 200, h: 40 }, screen), { x: 8, y: 1032 });
});
test('a circle goes around the whole control', () => {
  const n = lay({ kind: 'circle', x: 100, y: 100, w: 80, h: 30 }, screen).path!.match(/A([\d.]+) ([\d.]+)/)!.slice(1).map(Number);
  assert.ok(n[0]! > 40 * 1.1 && n[1]! > 15 * 1.1);
});
