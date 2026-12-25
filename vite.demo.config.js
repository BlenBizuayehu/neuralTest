/**
 * Vite config for the Neural BROWSER DEMO (not used by the Tauri desktop app,
 * which keeps using vite.config.js).
 *
 *   npm run dev:demo      dev server with the demo AI API at /api/ai
 *   npm run build:demo    production build into dist-demo/
 *   npm run preview:demo  serve dist-demo/ locally, with /api/ai
 *
 * Builds in mode "demo", which switches src/services/tauriClient.js to the
 * in-browser simulator (src/demo/). Only GROQ_* variables are read from .env,
 * and only on the Node side: they are never exposed to browser code.
 */

import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { createAiHandler, createRateLimiter } from './api/_lib/handler.js';
import { handleNodeRequest } from './api/_lib/node.js';

function demoAiApi(env) {
  const handle = createAiHandler({
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_MODEL,
    limiter: createRateLimiter(),
  });
  const mount = (server) => {
    server.middlewares.use('/api/ai', (req, res) => handleNodeRequest(req, res, handle));
  };
  return { name: 'neural-demo-ai-api', configureServer: mount, configurePreviewServer: mount };
}

export default defineConfig(({ mode }) => {
  if (mode !== 'demo') {
    throw new Error('vite.demo.config.js must be run with --mode demo');
  }
  const env = loadEnv(mode, process.cwd(), 'GROQ_');
  return {
    plugins: [react(), demoAiApi(env)],
    build: {
      outDir: 'dist-demo',
      emptyOutDir: true,
    },
    server: { port: 1430 },
    preview: { port: 1431 },
  };
});
