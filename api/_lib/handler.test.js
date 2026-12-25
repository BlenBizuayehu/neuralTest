import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createAiHandler, createRateLimiter, GROQ_API_URL, DEFAULT_MODEL, MAX_BODY_BYTES, extractJson } from './handler.js';
import { handleNodeRequest, readBody, clientIp } from './node.js';

const KEY = 'gsk_test_SECRET_KEY_123456789';

function setup({ content = '{"commands":["ls -la"],"warning":null,"explanation":"Lists files"}', status = 200, throwError, limiter, allowedOrigins, apiKey = KEY, model } = {}) {
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (throwError) throw throwError;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({ choices: [{ message: { content } }] }),
    };
  };
  const handle = createAiHandler({
    apiKey,
    model,
    limiter: limiter ?? createRateLimiter(),
    allowedOrigins,
    fetchImpl,
    log: (m) => logs.push(m),
  });
  const send = (body, extra = {}) => handle({
    method: 'POST',
    ip: '1.2.3.4',
    origin: 'https://demo.example',
    rawBody: typeof body === 'string' ? body : JSON.stringify(body),
    ...extra,
  });
  return { send, calls, logs };
}

const nl = { action: 'nl_to_cmd', text: 'list all files', cwd: '/home/demo/task-api' };

describe('request validation', () => {
  test('only POST', async () => {
    const { send } = setup();
    const r = await send(nl, { method: 'GET' });
    assert.equal(r.status, 405);
  });

  test('origin allow-list', async () => {
    const { send } = setup({ allowedOrigins: ['https://neural.vercel.app'] });
    assert.equal((await send(nl)).status, 403);
    assert.equal((await send(nl, { origin: undefined })).status, 403);
    assert.equal((await send(nl, { origin: 'https://neural.vercel.app' })).status, 200);
  });

  test('same-host origin is accepted (Vercel aliases), other sites are refused', async () => {
    const { send } = setup({ allowedOrigins: ['https://neural.vercel.app'] });
    const alias = 'neural-team.vercel.app';
    assert.equal((await send(nl, { origin: `https://${alias}`, host: alias })).status, 200);
    assert.equal((await send(nl, { origin: 'https://evil.example', host: alias })).status, 403);
    assert.equal((await send(nl, { origin: `http://${alias}`, host: alias })).status, 403, 'HTTPS only');
    assert.equal((await send(nl, { origin: undefined, host: alias })).status, 403);
    assert.equal((await send(nl, { origin: `https://${alias}`, host: undefined })).status, 403);
  });

  test('size limits', async () => {
    const { send, calls } = setup();
    assert.equal((await send(nl, { tooLarge: true })).status, 413);
    assert.equal((await send('x'.repeat(MAX_BODY_BYTES + 1))).status, 413);
    assert.equal((await send({ ...nl, text: 'a'.repeat(2001) })).status, 400);
    assert.equal((await send({ action: 'explain_command', command: 'a'.repeat(301) })).status, 400);
    assert.equal(calls.length, 0);
  });

  test('malformed input is rejected without calling the provider', async () => {
    const { send, calls } = setup();
    for (const body of ['not json', '[]', { action: 'delete_everything' }, { action: 'nl_to_cmd', text: '   ' }, { action: 'explain_command' }, { action: 'nl_to_cmd', text: 5 }]) {
      assert.equal((await send(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(calls.length, 0);
  });

  test('missing key gives 503 (after validation)', async () => {
    const { send } = setup({ apiKey: '' });
    assert.equal((await send(nl)).status, 503);
    assert.equal((await send('bad')).status, 400);
  });
});

describe('provider call', () => {
  test('sends the ported prompt to Groq with the key only in the Authorization header', async () => {
    const { send, calls } = setup();
    const r = await send(nl);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { commands: ['ls -la'], warning: null, explanation: 'Lists files' });
    const [{ url, init, body }] = calls;
    assert.equal(url, GROQ_API_URL);
    assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(body.model, DEFAULT_MODEL);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.max_tokens, 1024);
    const system = body.messages[0].content;
    assert.match(system, /Active Shell: Bash/);
    assert.match(system, /BROWSER DEMO ENVIRONMENT/);
    assert.match(system, /git log \[--oneline\]/);
    assert.match(system, /Type: Python/);
    assert.match(system, /Working Directory: \/home\/demo\/task-api/);
    assert.ok(!init.body.includes(KEY), 'key must not be in the request body');
    assert.equal(body.messages[1].content, 'list all files');
  });

  test('non gpt-oss models do not get reasoning_effort', async () => {
    const { send, calls } = setup({ model: 'llama-3.3-70b-versatile' });
    await send(nl);
    assert.equal(calls[0].body.model, 'llama-3.3-70b-versatile');
    assert.equal('reasoning_effort' in calls[0].body, false);
  });

  test('secrets are redacted before reaching the provider', async () => {
    const { send, calls } = setup();
    await send({ ...nl, text: 'connect with password=SuperSecret99' });
    assert.ok(!calls[0].body.messages[1].content.includes('SuperSecret99'));
    assert.match(calls[0].body.messages[1].content, /\*\*\*REDACTED\*\*\*/);
  });

  test('unknown cwd falls back to the sample project', async () => {
    const { send, calls } = setup();
    await send({ ...nl, cwd: '/etc' });
    assert.match(calls[0].body.messages[0].content, /Working Directory: \/home\/demo\/task-api/);
  });

  test('JSON wrapped in prose or code fences is extracted and commands are cleaned', async () => {
    const content = 'Sure! ```json\n{"commands":["```git status```", 42, ""],"warning":null,"explanation":"x"}\n```';
    const { send } = setup({ content });
    const r = await send(nl);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.commands, ['git status']);
  });

  test('explain_command normalisation', async () => {
    const { send, calls } = setup({ content: '{"summary":"Shows status","parts":[{"token":"git","explain":"VCS"},{"bad":1}]}' });
    const r = await send({ action: 'explain_command', command: 'git status' });
    assert.deepEqual(r.body, { summary: 'Shows status', parts: [{ token: 'git', explain: 'VCS' }] });
    assert.match(calls[0].body.messages[1].content, /^Explain this command: git status/);
  });

  test('analyze_error uses typo mode for not-found errors and debug mode otherwise', async () => {
    const typo = setup({ content: '{"explanation":"Typo","fix":"git status","confidence":"high"}' });
    const r = await typo.send({ action: 'analyze_error', command: 'gti status', stderr: 'gti: command not found', exitCode: 127 });
    assert.deepEqual(r.body, { explanation: 'Typo', fix: 'git status', fixes: ['git status'], confidence: 'high' });
    assert.match(typo.calls[0].body.messages[0].content, /Command Line Autocorrect tool/);

    const debug = setup({ content: '{"explanation":"Root cause","fix":null,"confidence":"certain"}' });
    const d = await debug.send({ action: 'analyze_error', command: 'grep x tests', stderr: 'grep: tests: Is a directory', exitCode: 2 });
    assert.equal(d.body.confidence, 'medium', 'unknown confidence values are normalised');
    assert.equal(d.body.fix, null);
    assert.match(debug.calls[0].body.messages[0].content, /root cause analysis/);
    assert.match(debug.calls[0].body.messages[0].content, /"fix": "which npm"/);
  });

  test('long stderr is truncated to the last 2000 characters', async () => {
    const { send, calls } = setup({ content: '{"explanation":"x","fix":null,"confidence":"low"}' });
    await send({ action: 'analyze_error', command: 'cat x', stderr: `${'a'.repeat(2500)}END`, exitCode: 1 });
    const user = calls[0].body.messages[1].content;
    assert.ok(user.includes('END'));
    assert.ok(!user.includes('a'.repeat(2001)));
  });
});

describe('provider failures never leak details or the key', () => {
  const cases = [
    ['provider 401', { status: 401 }, 502],
    ['provider 500', { status: 500 }, 502],
    ['provider 429', { status: 429 }, 429],
    ['timeout', { throwError: Object.assign(new Error('t'), { name: 'TimeoutError' }) }, 504],
    ['network', { throwError: new TypeError(`fetch failed ${KEY}`) }, 502],
    ['empty content', { content: '' }, 502],
    ['not JSON', { content: 'I cannot help with that' }, 502],
    ['wrong shape', { content: '{"foo":1}' }, 502],
  ];
  for (const [name, options, expected] of cases) {
    test(name, async () => {
      const { send, logs } = setup(options);
      const r = await send(nl);
      assert.equal(r.status, expected);
      assert.equal(typeof r.body.error, 'string');
      assert.ok(!JSON.stringify(r).includes(KEY));
      assert.ok(!logs.join(' ').includes(KEY));
    });
  }
});

describe('rate limiting (best-effort, in memory)', () => {
  test('per-key limit with Retry-After, independent keys, window reset', async () => {
    let t = 0;
    const limiter = createRateLimiter({ perKey: 2, global: 100, windowMs: 60000, now: () => t });
    const { send } = setup({ limiter });
    assert.equal((await send(nl)).status, 200);
    assert.equal((await send(nl)).status, 200);
    const limited = await send(nl);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers['Retry-After'], '60');
    assert.equal((await send(nl, { ip: '5.6.7.8' })).status, 200);
    t = 60000;
    assert.equal((await send(nl)).status, 200);
  });

  test('global limit across keys', () => {
    const limiter = createRateLimiter({ perKey: 10, global: 3, windowMs: 1000, now: () => 0 });
    assert.deepEqual(['a', 'b', 'c'].map((k) => limiter.check(k).allowed), [true, true, true]);
    assert.equal(limiter.check('d').allowed, false);
  });

  test('invalid requests do not consume quota', async () => {
    const limiter = createRateLimiter({ perKey: 1, global: 100, now: () => 0 });
    const { send } = setup({ limiter });
    await send('bad json');
    assert.equal((await send(nl)).status, 200);
  });
});

describe('helpers and Node adapter', () => {
  test('extractJson', () => {
    assert.equal(extractJson('x {"a":{"b":1}} y'), '{"a":{"b":1}}');
    assert.equal(extractJson('none'), 'none');
  });

  test('clientIp prefers x-forwarded-for', () => {
    assert.equal(clientIp({ headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1' } }), '9.9.9.9');
    assert.equal(clientIp({ headers: { 'x-real-ip': '8.8.8.8' } }), '8.8.8.8');
    assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }), '127.0.0.1');
  });

  test('readBody streams small bodies and stops on oversized ones', async () => {
    const small = Object.assign(Readable.from([Buffer.from('{"a":1}')]), { headers: {} });
    assert.deepEqual(await readBody(small), { text: '{"a":1}', tooLarge: false });
    const big = Object.assign(Readable.from([Buffer.alloc(MAX_BODY_BYTES + 10, 'x')]), { headers: {} });
    assert.equal((await readBody(big)).tooLarge, true);
  });

  test('readBody handles hosts that pre-read the body (including malformed JSON)', async () => {
    assert.deepEqual(await readBody({ readableEnded: true, body: { a: 1 } }), { text: '{"a":1}', tooLarge: false });
    const throwing = { readableEnded: true, get body() { throw new Error('Invalid JSON'); } };
    assert.equal((await readBody(throwing)).text, 'invalid');
  });

  test('handleNodeRequest writes JSON with no-store and the handler status', async () => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(nl))]), {
      method: 'POST',
      headers: { origin: 'https://demo.example', 'x-forwarded-for': '1.1.1.1', host: 'internal', 'x-forwarded-host': 'demo.example' },
    });
    const headers = {};
    let ended;
    const res = { statusCode: 0, setHeader: (k, v) => { headers[k] = v; }, end: (b) => { ended = b; } };
    const { send } = setup();
    let seen;
    await handleNodeRequest(req, res, (input) => { seen = input; return send(JSON.parse(input.rawBody), { ip: input.ip }); });
    assert.equal(seen.ip, '1.1.1.1');
    assert.equal(seen.origin, 'https://demo.example');
    assert.equal(seen.host, 'demo.example', 'prefers x-forwarded-host');
    assert.equal(res.statusCode, 200);
    assert.equal(headers['Cache-Control'], 'no-store');
    assert.match(headers['Content-Type'], /application\/json/);
    assert.deepEqual(JSON.parse(ended).commands, ['ls -la']);
  });
});
