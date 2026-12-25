/**
 * Demo AI request handler (framework-agnostic, unit-testable).
 *
 * Holds the Groq key server-side, validates and size-limits every request,
 * applies best-effort rate limits, calls Groq with prompts ported from ai.rs,
 * and returns only normalised JSON. The key and raw provider errors are never
 * included in responses.
 *
 * RATE-LIMIT LIMITATIONS: limits are kept in this process's memory. On
 * serverless hosts each warm instance has its own counters, and counters reset
 * on cold starts, so a determined client can exceed them. They slow casual
 * abuse; they are not a hard quota. Use a free-tier Groq key with no billing
 * enabled so the worst case is an exhausted quota, never a bill.
 */

import { redactSensitive } from '../../src/demo/safety.js';
import { PROJECT_DIR, getProjectContext, isDirectory } from '../../src/demo/sampleProject.js';
import { AI_LIMITS } from '../../src/demo/limits.js';
import { nlToCmdPrompts, explainPrompts, analyzeErrorPrompts } from './prompts.js';

export const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_MODEL = 'openai/gpt-oss-120b';
export const MAX_BODY_BYTES = AI_LIMITS.bodyBytes;
export const LIMITS = AI_LIMITS;
const AI_TIMEOUT_MS = 15000;
const ACTIONS = new Set(['nl_to_cmd', 'explain_command', 'analyze_error']);

// ---------- Rate limiting (best-effort, in memory) ----------

/**
 * Fixed-window limiter: at most `perKey` requests per key and `global`
 * requests overall in each `windowMs`.
 */
export function createRateLimiter({ perKey = 20, global = 300, windowMs = 10 * 60 * 1000, maxKeys = 10000, now = Date.now } = {}) {
  const keys = new Map(); // key -> { count, resetAt }
  let globalWindow = { count: 0, resetAt: 0 };

  return {
    /** Returns { allowed: true } or { allowed: false, retryAfterSeconds }. */
    check(key) {
      const t = now();
      if (t >= globalWindow.resetAt) globalWindow = { count: 0, resetAt: t + windowMs };
      if (keys.size > maxKeys) {
        for (const [k, v] of keys) if (t >= v.resetAt) keys.delete(k);
        if (keys.size > maxKeys) keys.clear();
      }
      let entry = keys.get(key);
      if (!entry || t >= entry.resetAt) {
        entry = { count: 0, resetAt: t + windowMs };
        keys.set(key, entry);
      }
      if (entry.count >= perKey) {
        return { allowed: false, retryAfterSeconds: Math.ceil((entry.resetAt - t) / 1000) };
      }
      if (globalWindow.count >= global) {
        return { allowed: false, retryAfterSeconds: Math.ceil((globalWindow.resetAt - t) / 1000) };
      }
      entry.count++;
      globalWindow.count++;
      return { allowed: true };
    },
  };
}

// ---------- Helpers ----------

const reply = (status, body, headers = {}) => ({ status, body, headers });
const error = (status, message, headers) => reply(status, { error: message }, headers);

/** First `{` to last `}` (extract_json_from_text in ai.rs). */
export function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start !== -1 && end >= start ? text.slice(start, end + 1) : text;
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);

function cleanCommand(cmd) {
  return cmd.trim().replace(/^```+/, '').replace(/```+$/, '').trim();
}

function normalize(action, parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (action === 'nl_to_cmd') {
    if (!Array.isArray(parsed.commands)) return null;
    const commands = parsed.commands
      .filter((c) => typeof c === 'string')
      .map((c) => cleanCommand(c).slice(0, 500))
      .filter(Boolean)
      .slice(0, 3);
    return {
      commands,
      warning: str(parsed.warning, 500),
      explanation: str(parsed.explanation, 3000),
    };
  }
  if (action === 'explain_command') {
    if (typeof parsed.summary !== 'string') return null;
    const parts = Array.isArray(parsed.parts) ? parsed.parts : [];
    return {
      summary: parsed.summary.slice(0, 3000),
      parts: parts
        .filter((p) => p && typeof p.token === 'string' && typeof p.explain === 'string')
        .slice(0, 40)
        .map((p) => ({ token: p.token.slice(0, 200), explain: p.explain.slice(0, 1500) })),
    };
  }
  // analyze_error
  if (typeof parsed.explanation !== 'string') return null;
  const fix = typeof parsed.fix === 'string' && parsed.fix.trim() ? cleanCommand(parsed.fix).slice(0, 500) : null;
  const fixes = Array.isArray(parsed.fixes)
    ? parsed.fixes.filter((f) => typeof f === 'string' && f.trim()).map((f) => cleanCommand(f).slice(0, 500)).slice(0, 3)
    : [];
  const confidence = ['high', 'medium', 'low'].includes(parsed.confidence) ? parsed.confidence : 'medium';
  return {
    explanation: parsed.explanation.slice(0, 3000),
    fix,
    fixes: fix && fixes.length === 0 ? [fix] : fixes,
    confidence,
  };
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { problem: 'Request body must be a JSON object.' };
  const { action } = body;
  if (!ACTIONS.has(action)) return { problem: 'Unknown action.' };

  const cwd = typeof body.cwd === 'string' && body.cwd.length <= LIMITS.cwd && isDirectory(body.cwd) ? body.cwd : PROJECT_DIR;
  const context = getProjectContext(cwd);

  if (action === 'nl_to_cmd') {
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return { problem: 'Please describe what you want to do.' };
    if (text.length > LIMITS.text) return { problem: `Requests are limited to ${LIMITS.text} characters in the demo.` };
    return { prompts: nlToCmdPrompts({ text: redactSensitive(text), context }) };
  }

  const command = typeof body.command === 'string' ? body.command.trim() : '';
  if (!command) return { problem: 'A command is required.' };
  if (command.length > LIMITS.command) return { problem: `Commands are limited to ${LIMITS.command} characters in the demo.` };

  if (action === 'explain_command') {
    return { prompts: explainPrompts({ command: redactSensitive(command), context }) };
  }

  const stderr = typeof body.stderr === 'string' ? body.stderr.slice(-LIMITS.stderr) : '';
  const exitCode = Number.isInteger(body.exitCode) ? body.exitCode : 1;
  return {
    prompts: analyzeErrorPrompts({
      command: redactSensitive(command),
      stderr: redactSensitive(stderr),
      exitCode,
      context,
    }),
  };
}

// ---------- Handler ----------

/**
 * @param {object} options
 * @param {string} [options.apiKey]          Groq key (server-side only)
 * @param {string} [options.model]           Groq model id
 * @param {object} options.limiter           from createRateLimiter()
 * @param {string[]} [options.allowedOrigins] if non-empty, Origin must match one of
 *   these or be the HTTPS origin of the host the request was sent to (so every
 *   Vercel alias of the deployment works, while other sites are refused)
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.log]           receives short diagnostic strings (never secrets)
 * @returns {(req: {method, ip, origin, rawBody, tooLarge}) => Promise<{status, body, headers}>}
 */
export function createAiHandler({ apiKey, model, limiter, allowedOrigins = [], fetchImpl = globalThis.fetch, log = console.error }) {
  const groqModel = model || DEFAULT_MODEL;

  return async function handle({ method, ip, origin, host, rawBody, tooLarge }) {
    if (method !== 'POST') return error(405, 'Method not allowed.', { Allow: 'POST' });
    if (allowedOrigins.length) {
      const sameHost = Boolean(origin && host && origin === `https://${host}`);
      if (!allowedOrigins.includes(origin) && !sameHost) return error(403, 'Origin not allowed.');
    }
    if (tooLarge || (rawBody && rawBody.length > MAX_BODY_BYTES)) return error(413, 'Request is too large.');

    let body;
    try {
      body = JSON.parse(rawBody || '');
    } catch {
      return error(400, 'Request body must be valid JSON.');
    }
    const { problem, prompts } = validate(body);
    if (problem) return error(400, problem);

    if (!apiKey) return error(503, 'AI is not configured on this demo server.');

    const rate = limiter.check(ip || 'unknown');
    if (!rate.allowed) {
      return error(429, `Demo AI limit reached. Please try again in about ${Math.ceil(rate.retryAfterSeconds / 60)} minute(s).`, {
        'Retry-After': String(rate.retryAfterSeconds),
      });
    }

    const request = {
      model: groqModel,
      messages: [
        { role: 'system', content: prompts.system },
        { role: 'user', content: prompts.user },
      ],
      temperature: 0.3,
      max_tokens: 1024,
    };
    // gpt-oss models spend tokens on reasoning; keep it short so the JSON answer fits.
    if (groqModel.startsWith('openai/gpt-oss')) request.reasoning_effort = 'low';

    let providerResponse;
    try {
      providerResponse = await fetchImpl(GROQ_API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      });
    } catch (e) {
      const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      log(`[demo-ai] provider request failed: ${timedOut ? 'timeout' : e?.name || 'error'}`);
      return error(timedOut ? 504 : 502, timedOut ? 'The AI took too long to respond. Please try again.' : 'The AI service is unavailable. Please try again shortly.');
    }

    if (!providerResponse.ok) {
      log(`[demo-ai] provider returned HTTP ${providerResponse.status}`);
      if (providerResponse.status === 429) return error(429, "The demo's AI quota is temporarily used up. Please try again later.");
      return error(502, 'The AI service is unavailable. Please try again shortly.');
    }

    let content;
    try {
      const data = await providerResponse.json();
      content = data?.choices?.[0]?.message?.content;
    } catch {
      content = null;
    }
    if (typeof content !== 'string' || !content.trim()) {
      log('[demo-ai] provider returned an empty response');
      return error(502, 'The AI returned an empty response. Please try again.');
    }

    let parsed;
    try {
      parsed = JSON.parse(extractJson(content));
    } catch {
      parsed = null;
    }
    const result = normalize(body.action, parsed);
    if (!result) {
      log('[demo-ai] could not parse provider response as the expected JSON');
      return error(502, 'The AI returned an unexpected response. Please try again.');
    }
    return reply(200, result);
  };
}
