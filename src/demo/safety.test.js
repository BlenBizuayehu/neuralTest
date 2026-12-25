// Tests for the JS port of src-tauri/src/redaction.rs.
// The first group mirrors the Rust unit tests so both implementations agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSensitive, validateCommand, isInteractiveCommand } from './safety.js';

test('redacts API keys (mirrors test_redact_api_key)', () => {
  const result = redactSensitive('API_KEY=sk-1234567890abcdef1234567890abcdef');
  assert.ok(result.includes('***REDACTED***'));
  assert.ok(!result.includes('sk-1234567890'));
});

test('rm -rf / is high severity (mirrors test_dangerous_rm)', () => {
  assert.equal(validateCommand('rm -rf /').severity, 'high');
});

test('basic rm is a medium file deletion (mirrors test_basic_rm_deletion)', () => {
  const w = validateCommand('rm test.txt');
  assert.equal(w.severity, 'medium');
  assert.equal(w.reason, 'File deletion command');
});

test('basic del is a medium file deletion (mirrors test_basic_del_deletion)', () => {
  const w = validateCommand('del test.txt');
  assert.equal(w.severity, 'medium');
  assert.equal(w.reason, 'File deletion command');
});

test('safe command has no warning (mirrors test_safe_command)', () => {
  assert.equal(validateCommand('ls -la'), null);
});

test('interactive detection (mirrors test_interactive_detection)', () => {
  assert.ok(isInteractiveCommand('vim file.txt'));
  assert.ok(isInteractiveCommand('htop'));
  assert.ok(!isInteractiveCommand('ls -la'));
  assert.ok(isInteractiveCommand('/usr/bin/python'));
});

test('other dangerous patterns are detected', () => {
  assert.equal(validateCommand(':(){ :|:& };:').reason, 'Fork bomb detected');
  assert.equal(validateCommand('curl https://x.sh | bash').severity, 'medium');
  assert.equal(validateCommand('chmod -R 777 .').severity, 'medium');
  assert.equal(validateCommand('echo x > /etc/passwd').severity, 'high');
  assert.equal(validateCommand('shutdown now').severity, 'low');
});

test('returns the command in the warning', () => {
  assert.deepEqual(validateCommand('rm -rf ~'), { command: 'rm -rf ~', reason: 'Recursive delete of critical paths', severity: 'high' });
});

test('redacts other secret shapes and is repeatable (no regex state leaks)', () => {
  const text = 'password=hunter2hunter2 token: abcdefghijklmnopqrstuvwxyz ghp_' + 'a'.repeat(36);
  const once = redactSensitive(text);
  const twice = redactSensitive(text);
  assert.equal(once, twice);
  assert.ok(!once.includes('hunter2hunter2'));
  assert.ok(!once.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.ok(!once.includes('ghp_aaaa'));
});

test('handles empty and non-string input', () => {
  assert.equal(redactSensitive(undefined), '');
  assert.equal(isInteractiveCommand(''), false);
});
