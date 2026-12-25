/**
 * Browser-demo replacement for Tauri's `invoke` and `listen`.
 *
 * Loaded by src/services/tauriClient.js ONLY when the app is built in demo mode
 * (`vite --mode demo`). The desktop build never includes this file.
 *
 * - Terminal commands run in the in-browser simulator (simulator.js). No real
 *   shell or host process is ever started.
 * - AI requests go to the demo server (`POST /api/ai`), which holds the
 *   provider key. No key is present in the browser.
 * - Accounts, history, preferences and API-key settings are disabled.
 */

import { execute, isSupported, resolvePath, DEMO_MARKER } from './simulator.js';
import { validateCommand, isInteractiveCommand, redactSensitive } from './safety.js';
import { PROJECT_DIR, getProjectContext } from './sampleProject.js';
import { AI_LIMITS } from './limits.js';

/** Max AI requests per browser session (the server enforces its own limit too). */
export const SESSION_AI_LIMIT = 40;
const SESSION_COUNT_KEY = 'neural_demo_ai_requests';
const STREAM_DELAY_MS = 12;
const START_DELAY_MS = 30;

// ---------- Events (stand-in for Tauri's event API) ----------

const listeners = new Map(); // event name -> Set<handler>

export async function listen(event, handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(handler);
  return () => listeners.get(event)?.delete(handler);
}

function emit(event, payload) {
  for (const handler of [...(listeners.get(event) ?? [])]) {
    try {
      handler({ event, payload });
    } catch (e) {
      console.error(`[demo] listener for ${event} failed:`, e);
    }
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- Simulated execution ----------

let nextCommandId = 1;

/** Commands proposed by the AI in this session (proposals and fixes). */
const aiCommands = new Set();

function rememberAiCommands(commands) {
  for (const cmd of commands) {
    if (typeof cmd === 'string' && cmd.trim()) aiCommands.add(cmd.trim());
  }
}

function linesOf(text) {
  return text ? text.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [];
}

async function streamResult(id, command, result) {
  await delay(START_DELAY_MS);
  emit('command_started', { id, command_text: command, timestamp: new Date().toISOString() });
  for (const line of linesOf(result.stdout)) {
    emit('command_stdout', { id, chunk: line });
    await delay(STREAM_DELAY_MS);
  }
  for (const line of linesOf(result.stderr)) {
    emit('command_stderr', { id, chunk: line });
  }
  emit('command_exit', { id, exit_code: result.exitCode });
}

function runCommand({ command, cwd, generatedByAi, force }) {
  const text = String(command ?? '').trim();
  const workingDir = cwd && cwd !== '.' ? cwd : PROJECT_DIR;
  const fromAi = Boolean(generatedByAi) || aiCommands.has(text);
  const support = isSupported(text, workingDir);

  // Same order of checks as the desktop `run_command`.
  if (!force) {
    const warning = validateCommand(text);
    if (warning) {
      throw `SECURITY_WARNING:${warning.reason}:${warning.severity}:${warning.command}`;
    }
  }
  if (isInteractiveCommand(text) && !support.supported) {
    throw 'Interactive commands are not supported in this terminal. Use a proper terminal emulator.';
  }

  const id = nextCommandId++;
  const timestamp = new Date().toISOString();

  // AI-generated commands are validated against the simulator BEFORE execution.
  const result = fromAi && !support.supported
    ? {
        stdout: '',
        stderr: `${DEMO_MARKER} Not executed: this AI-generated command is outside the browser simulator's supported set (${support.reason}). It would run in the Neural desktop app. Type \`help\` to see what the demo supports.\n`,
        exitCode: 126,
      }
    : execute(text, workingDir);

  streamResult(id, text, result);
  return { id, command_text: text, timestamp };
}

// ---------- Live AI via the demo server ----------

const stripAnsi = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

/** Keep the start of long text (prompts, "Explain Output" requests). */
export function clipStart(text, max) {
  const s = stripAnsi(text);
  const marker = '\n…[truncated for the demo]';
  return s.length > max ? s.slice(0, max - marker.length) + marker : s;
}

/** Keep the end of long error output, where the actual error usually is. */
export function clipEnd(text, max) {
  const s = stripAnsi(text);
  const marker = '[truncated for the demo]…\n';
  return s.length > max ? marker + s.slice(s.length - (max - marker.length)) : s;
}

function sessionCount() {
  try {
    return Number(globalThis.sessionStorage?.getItem(SESSION_COUNT_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function bumpSessionCount() {
  try {
    globalThis.sessionStorage?.setItem(SESSION_COUNT_KEY, String(sessionCount() + 1));
  } catch {
    // storage unavailable: the server-side limit still applies
  }
}

async function callAi(action, payload) {
  if (sessionCount() >= SESSION_AI_LIMIT) {
    throw `The demo's AI limit for this browser session (${SESSION_AI_LIMIT} requests) has been reached. The simulated terminal still works.`;
  }
  bumpSessionCount();
  let response;
  try {
    response = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch {
    throw 'Could not reach the demo AI service. Check your connection and try again.';
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // fall through
  }
  if (!response.ok) {
    throw data?.error || `The demo AI service returned an error (${response.status}).`;
  }
  return data;
}

function annotateUnsupported(response, cwd) {
  const commands = Array.isArray(response.commands) ? response.commands : [];
  rememberAiCommands(commands);
  const problems = commands
    .map((cmd) => ({ cmd, check: isSupported(cmd, cwd) }))
    .filter(({ check }) => !check.supported);
  if (problems.length === 0) return response;
  const note = `Not runnable in the browser simulator (${problems[0].check.reason}). This command would run in the Neural desktop app.`;
  return { ...response, warning: response.warning ? `${response.warning} ${note}` : note };
}

async function nlToCmd({ text, cwd }) {
  const warning = validateCommand(text);
  if (warning) {
    return {
      commands: [],
      warning: warning.reason,
      explanation: 'The request contains potentially dangerous patterns.',
    };
  }
  const workingDir = cwd || PROJECT_DIR;
  const response = await callAi('nl_to_cmd', { text: clipStart(text, AI_LIMITS.text), cwd: workingDir });
  return annotateUnsupported(response, workingDir);
}

async function analyzeError({ stderr, exitCode, command, cwd }) {
  if (String(stderr).includes(DEMO_MARKER)) {
    // Demo limitation, not a real error: answer locally and save AI quota.
    return {
      explanation: 'This is a limitation of the browser demo, not an error in your command. The demo runs a small set of simulated commands against a read-only sample project; type `help` to see them. The full Neural desktop app runs real commands in your own terminal.',
      fix: null,
      fixes: [],
      confidence: 'high',
    };
  }
  const analysis = await callAi('analyze_error', {
    stderr: clipEnd(stderr, AI_LIMITS.stderr),
    exitCode,
    command: clipStart(command, AI_LIMITS.command),
    cwd: cwd || PROJECT_DIR,
  });
  rememberAiCommands([analysis.fix, ...(analysis.fixes ?? [])]);
  return analysis;
}

// ---------- invoke ----------

const ACCOUNTS_DISABLED = 'Accounts are disabled in the browser demo.';

const handlers = {
  // Paths & context
  get_home_directory: () => PROJECT_DIR,
  find_project_root: () => PROJECT_DIR,
  resolve_path: ({ current, target }) => resolvePath(current, target),
  get_context: ({ cwd }) => getProjectContext(cwd || PROJECT_DIR),

  // Execution (simulated)
  run_command: (args) => runCommand(args),
  kill_command: () => {
    throw 'Process not found or already completed';
  },
  get_running_commands: () => [],

  // AI (live, via demo server)
  nl_to_cmd: (args) => nlToCmd(args),
  explain_command: ({ command, cwd }) => callAi('explain_command', { command: clipStart(command, AI_LIMITS.command), cwd: cwd || PROJECT_DIR }),
  analyze_error: (args) => analyzeError(args),
  is_ai_configured: () => true,
  set_api_key: () => null,
  set_gemini_api_key: () => null,
  set_openai_api_key: () => null,
  set_groq_api_key: () => null,
  set_ai_provider: () => null,
  set_ai_model: () => null,
  clear_api_key: () => {
    throw 'AI keys are managed by the demo server and cannot be changed here.';
  },

  // History & preferences (disabled)
  get_history: () => [],
  get_sessions: () => [],
  get_session_content: () => [],
  get_suggestions_for_command: () => [],
  debug_get_command_count: () => 0,
  debug_get_session_count: () => 0,
  debug_get_recent_commands: () => [],
  get_preference: () => null,
  set_preference: () => null,
  get_all_preferences: () => [],

  // Security helpers
  validate_command: ({ command }) => validateCommand(command),
  is_interactive_command: ({ command }) => isInteractiveCommand(command),
  redact_sensitive: ({ text }) => redactSensitive(text),

  // Accounts (disabled)
  register: () => { throw ACCOUNTS_DISABLED; },
  login: () => { throw ACCOUNTS_DISABLED; },
  verify_email: () => { throw ACCOUNTS_DISABLED; },
  request_password_reset: () => { throw ACCOUNTS_DISABLED; },
  verify_reset_code: () => { throw ACCOUNTS_DISABLED; },
  reset_password: () => { throw ACCOUNTS_DISABLED; },
  delete_user: () => { throw ACCOUNTS_DISABLED; },
  is_authenticated: () => false,
};

/** Drop-in for Tauri's invoke(cmd, args). Rejects with a string, like Tauri. */
export async function invoke(cmd, args = {}) {
  const handler = handlers[cmd];
  if (!handler) throw `"${cmd}" is not available in the browser demo.`;
  return handler(args);
}

/** Test helper: reset per-session state. */
export function __resetForTests() {
  nextCommandId = 1;
  aiCommands.clear();
  listeners.clear();
}
