import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createReadStream, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const researchFiles = new Set(['multi-fp32.onnx', 'multi-optimized.onnx', 'multi-linear-int8.onnx', 'multi-ensemble.onnx',
  'model.json', 'parity.json', 'parity-ensemble.json', 'ridge.json']);
const runtimeFiles = new Set(['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']);

export default defineConfig({
  plugins: [react(), {
    name: 'local-eyecontrol-research',
    configureServer(server) {
      server.middlewares.use('/__eye_research', (req, res, next) => {
        const local = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
        if (!local.has(req.socket.remoteAddress ?? '') ||
            !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '') ||
            req.headers['sec-fetch-site'] === 'cross-site') {
          res.statusCode = 403;
          res.end();
          return;
        }
        const name = (req.url ?? '').split('?')[0].slice(1);
        const file = researchFiles.has(name)
          ? resolve(__dirname, '../EyeControl_ML_Lab/models/phase2_website_private', name)
          : name.startsWith('ort/') && runtimeFiles.has(name.slice(4))
            ? resolve(__dirname, 'node_modules/onnxruntime-web/dist', name.slice(4))
            : null;
        if (!file || !existsSync(file)) { next(); return; }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Type', file.endsWith('.mjs') ? 'text/javascript' :
          file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.json')
            ? 'application/json' : 'application/octet-stream');
        const stream = createReadStream(file);
        stream.on('error', () => res.destroy());
        stream.pipe(res);
      });
    },
  }],
  server: {
    port: 5173,
    host: true,
    // COOP/COEP are required for SharedArrayBuffer used by MediaPipe WASM.
    // Note: These headers will block cross-origin iframes (YouTube embeds).
    // The ExplorePage video embeds use youtube-nocookie.com which is exempt
    // from COEP in modern Chrome. If embeds are blocked, remove these two lines
    // and reload. MediaPipe will fall back to the non-SharedArrayBuffer WASM path.
    headers: {
      'Cross-Origin-Embedder-Policy': 'credentialless',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // Exclude Playwright browser spec files from Vitest — run those with: npx playwright test
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.spec.ts'],
  },
});
