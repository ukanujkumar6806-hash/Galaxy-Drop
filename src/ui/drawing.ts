// Works out where each drawn shape goes. No DOM here, so it can be tested.
import type { Shape } from '../shared/types.ts';

export interface Drawn {
  path: string | null;
  label: { text: string; x: number; y: number; anchor: 'above' | 'below' } | null;
}
const f = (n: number) => n.toFixed(1);

export function lay(s: Shape, screen: { w: number; h: number }): Drawn {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const roomBelow = (y: number) => y < screen.h - 90;
  let path: string | null = null;
  let at = { x: cx, y: cy, anchor: 'below' as 'above' | 'below' };

  if (s.kind === 'circle') {
    // A loop that overshoots its start a little, as a hand-drawn one does.
    const rx = Math.max(20, (s.w / 2) * 1.12 + 10);
    const ry = Math.max(20, (s.h / 2) * 1.2 + 10);
    const p = (deg: number, grow = 1) => {
      const a = (deg * Math.PI) / 180;
      return `${f(cx + rx * grow * Math.cos(a))} ${f(cy + ry * grow * Math.sin(a))}`;
    };
    path = `M${p(-115, 1.07)}A${f(rx)} ${f(ry)} 0 0 1 ${p(20)}A${f(rx)} ${f(ry)} 0 0 1 ${p(155)}A${f(rx)} ${f(ry)} 0 0 1 ${p(262)}`;
    at = roomBelow(cy + ry) ? { x: cx, y: cy + ry + 12, anchor: 'below' } : { x: cx, y: cy - ry - 14, anchor: 'above' };
  } else if (s.kind === 'box') {
    const [x, y, w, h, r] = [s.x - 5, s.y - 5, Math.max(24, s.w + 10), Math.max(24, s.h + 10), 8];
    path = `M${f(x + r)} ${f(y)}h${f(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${f(h - 2 * r)}a${r} ${r} 0 0 1 -${r} ${r}h${f(-(w - 2 * r))}a${r} ${r} 0 0 1 -${r} -${r}v${f(-(h - 2 * r))}a${r} ${r} 0 0 1 ${r} -${r}z`;
    at = roomBelow(y + h) ? { x: cx, y: y + h + 10, anchor: 'below' } : { x: cx, y: y - 10, anchor: 'above' };
  } else if (s.kind === 'arrow') {
    // Comes from whichever side has more room, so it always fits.
    const dx = cx > screen.w / 2 ? -1 : 1;
    const dy = cy > screen.h / 2 ? -1 : 1;
    const tip = { x: cx + dx * 8, y: cy + dy * 8 };
    const tail = { x: cx + dx * 96, y: cy + dy * 84 };
    const bend = { x: cx + dx * 22, y: cy + dy * 72 };
    const angle = Math.atan2(tip.y - bend.y, tip.x - bend.x);
    const barb = (turn: number) => `${f(tip.x - 20 * Math.cos(angle + turn))} ${f(tip.y - 20 * Math.sin(angle + turn))}`;
    path = `M${f(tail.x)} ${f(tail.y)}Q${f(bend.x)} ${f(bend.y)} ${f(tip.x)} ${f(tip.y)}M${barb(0.5)}L${f(tip.x)} ${f(tip.y)}L${barb(-0.5)}`;
    at = { x: tail.x, y: tail.y + dy * 10, anchor: dy > 0 ? 'below' : 'above' };
  } else if (s.kind === 'pointer') {
    at = roomBelow(cy + 34) ? { x: cx + 10, y: cy + 36, anchor: 'below' } : { x: cx, y: cy - 12, anchor: 'above' };
  }
  return { path, label: s.text ? { text: s.text, ...at } : null };
}

/** Keeps a label's box on the screen. */
export function keepOn(box: { x: number; y: number; w: number; h: number }, screen: { w: number; h: number }) {
  return { x: Math.max(8, Math.min(box.x, screen.w - box.w - 8)), y: Math.max(8, Math.min(box.y, screen.h - box.h - 8)) };
}
