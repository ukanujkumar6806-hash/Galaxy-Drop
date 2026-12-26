import type { OverlayMessage } from '../shared/types.ts';
import { $, swoop } from './api.ts';
import { keepOn, lay } from './drawing.ts';

const pointer = $('#pointer');
const shapes = $<SVGSVGElement>('#shapes');
const labels = $('#labels');

function point(x: number, y: number) {
  if (pointer.hidden) {
    // Appear in place, instead of flying in from the corner.
    pointer.style.transition = 'none';
    pointer.hidden = false;
    pointer.style.transform = `translate(${x}px, ${y}px)`;
    void pointer.offsetWidth;
    pointer.style.transition = '';
  }
  pointer.style.transform = `translate(${x}px, ${y}px)`;
}

function ring(x: number, y: number) {
  const r = document.createElement('div');
  r.className = 'ring';
  r.style.left = `${x}px`;
  r.style.top = `${y}px`;
  r.addEventListener('animationend', () => r.remove());
  document.body.append(r);
}

function stroke(d: string, name: string) {
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  p.setAttribute('class', name);
  p.setAttribute('pathLength', '1');
  shapes.append(p);
}

function onMessage(m: OverlayMessage) {
  if (m.type === 'pointer') {
    point(m.x, m.y);
    if (m.effect === 'press') setTimeout(() => ring(m.x, m.y), 110);
  } else if (m.type === 'shapes') {
    shapes.replaceChildren();
    labels.replaceChildren();
    const screen = { w: innerWidth, h: innerHeight };
    for (const s of m.shapes) {
      const { path, label } = lay(s, screen);
      if (s.kind === 'pointer') point(s.x + s.w / 2, s.y + s.h / 2);
      if (path) {
        stroke(path, 'under');
        stroke(path, 'over');
      }
      if (label) {
        const el = document.createElement('div');
        el.className = 'label';
        el.textContent = label.text;
        labels.append(el);
        const { width: w, height: h } = el.getBoundingClientRect();
        const at = keepOn({ x: label.x - w / 2, y: label.anchor === 'below' ? label.y : label.y - h, w, h }, screen);
        el.style.left = `${at.x}px`;
        el.style.top = `${at.y}px`;
      }
    }
  } else if (m.type === 'clear') {
    shapes.replaceChildren();
    labels.replaceChildren();
    pointer.hidden = true;
  }
}
swoop.on('overlay', onMessage);
