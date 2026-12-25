/**
 * Adapter from Node's (req, res) to the framework-agnostic demo AI handler.
 * Used by the Vercel function (api/ai.js) and the local demo dev server
 * (vite.demo.config.js).
 */

import { MAX_BODY_BYTES } from './handler.js';

/** Read the request body as text, stopping once it exceeds `limit` bytes. */
export async function readBody(req, limit = MAX_BODY_BYTES) {
  // Hosts such as Vercel read the stream before the function runs and expose a
  // lazily parsed `req.body` (which throws on malformed JSON).
  if (req.readableEnded) {
    let body;
    try {
      body = req.body;
    } catch {
      return { text: 'invalid', tooLarge: false }; // handler answers 400
    }
    if (body === undefined || body === null) return { text: '', tooLarge: false };
    const text = Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body);
    return { text, tooLarge: Buffer.byteLength(text) > limit };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return { text: '', tooLarge: true };
    chunks.push(chunk);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), tooLarge: false };
}

/** Best-effort client IP (Vercel sets x-forwarded-for). */
export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim();
  return req.socket?.remoteAddress || 'unknown';
}

export async function handleNodeRequest(req, res, handle) {
  let result;
  try {
    const { text, tooLarge } = await readBody(req);
    result = await handle({
      method: req.method,
      ip: clientIp(req),
      origin: req.headers.origin,
      host: req.headers['x-forwarded-host'] || req.headers.host,
      rawBody: text,
      tooLarge,
    });
  } catch {
    result = { status: 500, body: { error: 'Unexpected server error.' }, headers: {} };
  }
  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [name, value] of Object.entries(result.headers || {})) res.setHeader(name, value);
  res.end(JSON.stringify(result.body));
}
