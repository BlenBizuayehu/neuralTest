/**
 * Browser-demo safety rules, ported from src-tauri/src/redaction.rs.
 *
 * Shared by the in-browser demo transport and the demo AI API so both apply the
 * same danger checks and secret redaction as the desktop app. Pure functions,
 * no DOM or Node APIs.
 */

// Sensitive data patterns (redaction.rs SENSITIVE_PATTERNS)
const SENSITIVE_PATTERNS = [
  /(api[_-]?key|apikey)\s*[=:]\s*["']?[A-Za-z0-9\-_]{16,}["']?/gi,
  /AKIA[0-9A-Z]{16}/g,
  /(aws[_-]?secret|secret[_-]?key)\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}["']?/gi,
  /(password|passwd|pwd|secret)\s*[=:]\s*["']?[^\s"']{8,}["']?/gi,
  /eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g,
  /-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
  /bearer\s+[A-Za-z0-9\-_.]+/gi,
  /gh[pousr]_[A-Za-z0-9_]{36,}/g,
  /xox[baprs]-[0-9A-Za-z-]+/g,
  /(token|auth)\s*[=:]\s*["']?[A-Za-z0-9\-_]{20,}["']?/gi,
];

// Dangerous command patterns (redaction.rs DANGEROUS_PATTERNS): [regex, reason, severity]
const DANGEROUS_PATTERNS = [
  [/rm\s+(-[rRf]+\s+)*(\/|\/\*|\.\.|~\/|~)/, 'Recursive delete of critical paths', 'high'],
  [/^rm\s+[^-].*/i, 'File deletion command', 'medium'],
  [/^del\s+.+/i, 'File deletion command', 'medium'],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/, 'Fork bomb detected', 'high'],
  [/curl\s+[^|]+\|\s*(ba)?sh/, 'Piping curl to shell is risky', 'medium'],
  [/wget\s+[^|]+\|\s*(ba)?sh/, 'Piping wget to shell is risky', 'medium'],
  [/dd\s+.*of=\/dev\/(sd[a-z]|nvme|hd[a-z])/, 'Direct disk write detected', 'high'],
  [/chmod\s+(-R\s+)?777/, 'Setting world-writable permissions', 'medium'],
  [/mkfs\s+/, 'Filesystem format command', 'high'],
  [/format\s+[a-z]:/i, 'Disk format command', 'high'],
  [/>\s*\/etc\/(passwd|shadow|sudoers)/, 'Overwriting system files', 'high'],
  [/(shutdown|reboot|halt|poweroff)\s/i, 'System shutdown/reboot command', 'low'],
];

// Interactive commands (redaction.rs is_interactive_command)
const INTERACTIVE_COMMANDS = [
  'vim', 'vi', 'nano', 'emacs', 'less', 'more', 'htop', 'top',
  'ssh', 'telnet', 'ftp', 'python', 'node', 'irb', 'ghci',
];

/** Replace secrets with ***REDACTED*** before text is sent to the AI. */
export function redactSensitive(text) {
  let result = String(text ?? '');
  for (const pattern of SENSITIVE_PATTERNS) {
    result = result.replace(pattern, '***REDACTED***');
  }
  return result;
}

/** Returns { command, reason, severity } for a dangerous command, or null. */
export function validateCommand(command) {
  for (const [pattern, reason, severity] of DANGEROUS_PATTERNS) {
    if (pattern.test(command)) {
      return { command, reason, severity };
    }
  }
  return null;
}

/** True when the first word is an interactive program (needs a real TTY). */
export function isInteractiveCommand(command) {
  const firstWord = String(command ?? '').trim().split(/\s+/)[0] || '';
  const base = firstWord.split('/').pop();
  return INTERACTIVE_COMMANDS.includes(base);
}
