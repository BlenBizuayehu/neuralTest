import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Minimal browser globals for the transport (Node has no sessionStorage).
const storage = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
};

const { invoke, listen, SESSION_AI_LIMIT, clipStart, clipEnd, __resetForTests } = await import('./demoTransport.js');
const { PROJECT_DIR } = await import('./sampleProject.js');
const { AI_LIMITS } = await import('./limits.js');

let fetchCalls;
function mockFetch(responder) {
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    fetchCalls.push({ url, body });
    const { status = 200, json } = responder(body);
    return { ok: status >= 200 && status < 300, status, json: async () => json };
  };
}

beforeEach(() => {
  __resetForTests();
  storage.clear();
  fetchCalls = [];
  mockFetch(() => { throw new Error('fetch should not be called'); });
});

/** Run a command and collect its events until command_exit. */
async function runAndCollect(args) {
  const events = [];
  let resolveExit;
  const exited = new Promise((r) => { resolveExit = r; });
  for (const name of ['command_started', 'command_stdout', 'command_stderr', 'command_exit']) {
    await listen(name, ({ payload }) => {
      events.push({ name, ...payload });
      if (name === 'command_exit') resolveExit();
    });
  }
  const handle = await invoke('run_command', { cwd: PROJECT_DIR, ...args });
  await exited;
  const stdout = events.filter((e) => e.name === 'command_stdout').map((e) => e.chunk).join('');
  const stderr = events.filter((e) => e.name === 'command_stderr').map((e) => e.chunk).join('');
  const exit = events.find((e) => e.name === 'command_exit');
  return { handle, events, stdout, stderr, exitCode: exit.exit_code };
}

test('run_command returns a handle, then streams started → output → exit', async () => {
  const r = await runAndCollect({ command: 'pwd' });
  assert.deepEqual(Object.keys(r.handle).sort(), ['command_text', 'id', 'timestamp']);
  assert.equal(r.events[0].name, 'command_started');
  assert.equal(r.events.at(-1).name, 'command_exit');
  assert.ok(r.events.every((e) => e.id === r.handle.id));
  assert.equal(r.stdout, `${PROJECT_DIR}\n`);
  assert.equal(r.exitCode, 0);
});

test('command ids are unique per run', async () => {
  const a = await runAndCollect({ command: 'pwd' });
  const b = await runAndCollect({ command: 'pwd' });
  assert.notEqual(a.handle.id, b.handle.id);
});

test('dangerous commands raise the desktop SECURITY_WARNING format; forcing still cannot modify anything', async () => {
  await assert.rejects(invoke('run_command', { command: 'rm -rf /', cwd: PROJECT_DIR }), (e) => e === 'SECURITY_WARNING:Recursive delete of critical paths:high:rm -rf /');
  const forced = await runAndCollect({ command: 'rm -rf /', force: true });
  assert.equal(forced.exitCode, 126);
  assert.match(forced.stderr, /read-only, so nothing was changed/);
});

test('interactive commands are refused unless the simulator supports the exact form', async () => {
  await assert.rejects(invoke('run_command', { command: 'vim app.py', cwd: PROJECT_DIR }), /Interactive commands are not supported/);
  await assert.rejects(invoke('run_command', { command: 'python', cwd: PROJECT_DIR }), /Interactive commands are not supported/);
  const version = await runAndCollect({ command: 'python --version' });
  assert.equal(version.stdout, 'Python 3.12.3\n');
});

test('AI-generated commands outside the supported set are NOT executed', async () => {
  const r = await runAndCollect({ command: 'ls | wc -l', generatedByAi: true });
  assert.equal(r.exitCode, 126);
  assert.match(r.stderr, /^\[demo\] Not executed: this AI-generated command/);
  assert.match(r.stderr, /pipes/);
  assert.equal(r.stdout, '');
});

test('AI-generated commands inside the supported set run in the simulator', async () => {
  const r = await runAndCollect({ command: 'git log --oneline -n 1', generatedByAi: true });
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /a41c9e2/);
});

test('AI fixes are validated before execution even when the UI does not flag them as AI', async () => {
  mockFetch(() => ({ json: { explanation: 'Missing package', fix: 'pip install flask', fixes: [], confidence: 'high' } }));
  await invoke('analyze_error', { stderr: 'ModuleNotFoundError', exitCode: 1, command: 'pytest', cwd: PROJECT_DIR });
  // Terminal's "Run this fix" passes generatedByAi = false.
  const r = await runAndCollect({ command: 'pip install flask', generatedByAi: false });
  assert.match(r.stderr, /Not executed: this AI-generated command/);
});

test('nl_to_cmd adds a warning when the AI suggests an unsupported command', async () => {
  mockFetch(() => ({ json: { commands: ['npm start'], warning: null, explanation: 'Starts the app' } }));
  const res = await invoke('nl_to_cmd', { text: 'start the app', cwd: PROJECT_DIR });
  assert.deepEqual(res.commands, ['npm start']);
  assert.match(res.warning, /Not runnable in the browser simulator/);
  assert.deepEqual(fetchCalls[0].body, { action: 'nl_to_cmd', text: 'start the app', cwd: PROJECT_DIR });
});

test('nl_to_cmd leaves supported suggestions unchanged', async () => {
  mockFetch(() => ({ json: { commands: ['find . -name "*.py"'], warning: null, explanation: 'Finds Python files' } }));
  const res = await invoke('nl_to_cmd', { text: 'find python files', cwd: PROJECT_DIR });
  assert.equal(res.warning, null);
});

test('nl_to_cmd short-circuits dangerous requests without calling the AI', async () => {
  const res = await invoke('nl_to_cmd', { text: 'rm -rf /', cwd: PROJECT_DIR });
  assert.deepEqual(res.commands, []);
  assert.equal(res.warning, 'Recursive delete of critical paths');
  assert.equal(fetchCalls.length, 0);
});

test('analyze_error answers demo limitations locally (no AI quota used)', async () => {
  const res = await invoke('analyze_error', { stderr: '[demo] npm: not available', exitCode: 126, command: 'npm i', cwd: PROJECT_DIR });
  assert.match(res.explanation, /limitation of the browser demo/);
  assert.equal(res.fix, null);
  assert.equal(fetchCalls.length, 0);
});

test('long "Explain Output" text and stderr are clipped to the server limits, ANSI stripped', async () => {
  mockFetch(() => ({ json: { commands: [], warning: null, explanation: 'ok' } }));
  const output = `\x1b[1;34mdocs\x1b[0m ${'x'.repeat(5000)}`;
  await invoke('nl_to_cmd', { text: `Explain this terminal output for the command 'ls':\n\n${output}`, cwd: PROJECT_DIR });
  const sent = fetchCalls[0].body.text;
  assert.ok(sent.length <= AI_LIMITS.text);
  assert.ok(!sent.includes('\x1b'));
  assert.ok(sent.endsWith('[truncated for the demo]'));
  assert.ok(Buffer.byteLength(JSON.stringify(fetchCalls[0].body)) <= AI_LIMITS.bodyBytes);

  mockFetch(() => ({ json: { explanation: 'x', fix: null, fixes: [], confidence: 'low' } }));
  await invoke('analyze_error', { stderr: `${'noise\n'.repeat(1000)}fatal: the real error`, exitCode: 1, command: 'git x', cwd: PROJECT_DIR });
  const stderr = fetchCalls[1].body.stderr;
  assert.ok(stderr.length <= AI_LIMITS.stderr);
  assert.ok(stderr.endsWith('fatal: the real error'), 'keeps the end of the error output');
});

test('clip helpers leave short text unchanged', () => {
  assert.equal(clipStart('short', 10), 'short');
  assert.equal(clipEnd('short', 10), 'short');
  assert.equal(clipStart('a'.repeat(100), 50).length, 50);
  assert.equal(clipEnd('a'.repeat(100), 50).length, 50);
});

test('server errors surface as readable strings', async () => {
  mockFetch(() => ({ status: 429, json: { error: 'Demo AI limit reached.' } }));
  await assert.rejects(invoke('explain_command', { command: 'ls', cwd: PROJECT_DIR }), (e) => e === 'Demo AI limit reached.');
});

test('per-session AI limit stops requests before they reach the server', async () => {
  storage.set('neural_demo_ai_requests', String(SESSION_AI_LIMIT));
  await assert.rejects(invoke('explain_command', { command: 'ls', cwd: PROJECT_DIR }), /AI limit for this browser session/);
  assert.equal(fetchCalls.length, 0);
});

test('accounts, key changes and unknown commands are disabled', async () => {
  await assert.rejects(invoke('login', { email: 'a@b.c', password: 'x' }), /Accounts are disabled/);
  await assert.rejects(invoke('register', {}), /Accounts are disabled/);
  await assert.rejects(invoke('clear_api_key'), /managed by the demo server/);
  await assert.rejects(invoke('some_new_command'), /not available in the browser demo/);
  assert.equal(await invoke('is_ai_configured'), true);
  assert.equal(await invoke('set_groq_api_key', { key: 'x' }), null);
});

test('paths, context and history stubs', async () => {
  assert.equal(await invoke('get_home_directory'), PROJECT_DIR);
  assert.equal(await invoke('resolve_path', { current: PROJECT_DIR, target: 'tests' }), `${PROJECT_DIR}/tests`);
  assert.equal((await invoke('get_context', { cwd: PROJECT_DIR })).project_type, 'Python');
  assert.equal((await invoke('get_context', { cwd: '/home' })).project_type, null);
  assert.deepEqual(await invoke('get_history', { limit: 50, offset: 0 }), []);
  assert.deepEqual(await invoke('get_session_content', { sessionId: 'x' }), []);
  assert.equal(await invoke('debug_get_command_count'), 0);
});
