/**
 * Vercel serverless function: POST /api/ai
 *
 * Server-side proxy for the Neural browser demo's live AI features.
 * Environment variables (set in Vercel, never in frontend code):
 *   GROQ_API_KEY         required. Use a free-tier key with billing DISABLED.
 *   GROQ_MODEL           optional, default openai/gpt-oss-120b
 *   DEMO_ALLOWED_ORIGIN  optional, comma-separated extra origins (e.g. a custom domain)
 *
 * Rate limits are in-memory and best-effort; see api/_lib/handler.js.
 */

import { createAiHandler, createRateLimiter } from './_lib/handler.js';
import { handleNodeRequest } from './_lib/node.js';

function allowedOrigins(env) {
  const origins = (env.DEMO_ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (host) origins.push(`https://${host}`);
  }
  return [...new Set(origins)];
}

// Module scope: shared by requests served by the same warm instance.
const limiter = createRateLimiter();
const handle = createAiHandler({
  apiKey: process.env.GROQ_API_KEY,
  model: process.env.GROQ_MODEL,
  limiter,
  allowedOrigins: allowedOrigins(process.env),
});

export default function handler(req, res) {
  return handleNodeRequest(req, res, handle);
}
