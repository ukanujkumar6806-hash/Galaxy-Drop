// Draws resources/icon.png and icon.ico from icon.svg. Needs Playwright's Chromium.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const svg = readFileSync('resources/icon.svg', 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage();
const pngs = [];
for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256, 512]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  pngs.push([size, await page.screenshot({ omitBackground: true })]);
}
await browser.close();
writeFileSync('resources/icon.png', pngs.at(-1)[1]);
const inIco = pngs.filter(([s]) => s <= 256);
const head = Buffer.alloc(6 + 16 * inIco.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(inIco.length, 4);
let at = head.length;
inIco.forEach(([size, png], i) => {
  const o = 6 + 16 * i;
  head.writeUInt8(size % 256, o);
  head.writeUInt8(size % 256, o + 1);
  head.writeUInt16LE(1, o + 4);
  head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(png.length, o + 8);
  head.writeUInt32LE(at, o + 12);
  at += png.length;
});
writeFileSync('resources/icon.ico', Buffer.concat([head, ...inIco.map(([, png]) => png)]));
