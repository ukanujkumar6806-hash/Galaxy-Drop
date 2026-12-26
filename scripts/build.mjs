// Bundles the app into dist/. Pass --dev to keep the output readable.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const dev = process.argv.includes('--dev');
const common = { bundle: true, minify: !dev, sourcemap: dev ? 'inline' : false, logLevel: 'warning', legalComments: 'eof' };
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/ui', { recursive: true });
const node = { ...common, platform: 'node', target: 'node22', format: 'cjs', external: ['electron', 'sherpa-onnx-node'], define: { 'import.meta.url': 'undefined' } };
await Promise.all([
  build({ ...node, entryPoints: { main: 'src/main/main.ts', 'voice-process': 'src/main/voice-process.ts', preload: 'src/preload/preload.ts' }, outdir: 'dist', outExtension: { '.js': '.cjs' } }),
  build({ ...common, platform: 'browser', target: 'chrome140', format: 'iife', entryPoints: ['src/ui/bar.ts', 'src/ui/overlay.ts', 'src/ui/settings.ts', 'src/ui/mic-worklet.js'], outdir: 'dist/ui' }),
]);
for (const f of ['bar', 'overlay', 'settings']) for (const ext of ['html', 'css']) cpSync(`src/ui/${f}.${ext}`, `dist/ui/${f}.${ext}`);
