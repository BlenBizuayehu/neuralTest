import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execute, isSupported, resolvePath, normalizePath, DEMO_MARKER } from './simulator.js';
import { PROJECT_DIR } from './sampleProject.js';

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const run = (cmd, cwd = PROJECT_DIR) => {
  const r = execute(cmd, cwd);
  return { ...r, out: plain(r.stdout), err: plain(r.stderr) };
};

describe('paths', () => {
  test('normalizePath handles relative, absolute, ~ and ..', () => {
    assert.equal(normalizePath(PROJECT_DIR, 'tests'), `${PROJECT_DIR}/tests`);
    assert.equal(normalizePath(PROJECT_DIR, '../..'), '/home');
    assert.equal(normalizePath('/', '../../..'), '/');
    assert.equal(normalizePath('/home', '~/docs'), `${PROJECT_DIR}/docs`);
    assert.equal(normalizePath(PROJECT_DIR, '/home/demo/./task-api/'), PROJECT_DIR);
  });

  test('resolvePath (Terminal cd) resolves directories and rejects others', () => {
    assert.equal(resolvePath(PROJECT_DIR, 'tests'), `${PROJECT_DIR}/tests`);
    assert.equal(resolvePath(`${PROJECT_DIR}/tests`, '..'), PROJECT_DIR);
    assert.equal(resolvePath('/home', '~'), PROJECT_DIR);
    assert.equal(resolvePath(PROJECT_DIR, '"docs"'), `${PROJECT_DIR}/docs`);
    assert.equal(resolvePath('.', ''), PROJECT_DIR);
    assert.throws(() => resolvePath(PROJECT_DIR, 'nope'), (e) => e === 'Path does not exist: nope');
    assert.throws(() => resolvePath(PROJECT_DIR, 'app.py'), (e) => String(e).startsWith('Path is not a directory'));
  });
});

describe('commands', () => {
  test('pwd', () => {
    assert.equal(run('pwd').out, `${PROJECT_DIR}\n`);
  });

  test('ls hides dotfiles unless -a, supports -l and paths', () => {
    assert.ok(!run('ls').out.includes('.env.example'));
    assert.ok(run('ls -a').out.includes('.env.example'));
    const long = run('ls -la tests').out;
    assert.match(long, /^total \d+/);
    assert.match(long, /-rw-r--r-- 1 demo demo +\d+ .* test_app\.py/);
    assert.equal(run('ls -1 tests').out, 'conftest.py\ntest_app.py\n');
    const missing = run('ls nope');
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.err, "ls: cannot access 'nope': No such file or directory\n");
  });

  test('cat prints files and reports errors like a shell', () => {
    assert.ok(run('cat requirements.txt').out.startsWith('flask==3.0.3'));
    const r = run('cat nope.txt tests');
    assert.equal(r.exitCode, 1);
    assert.equal(r.err, 'cat: nope.txt: No such file or directory\ncat: tests: Is a directory\n');
  });

  test('find with -name, -type and -maxdepth', () => {
    assert.equal(run('find . -name "*.py" -maxdepth 1').exitCode, 0);
    assert.equal(run('find . -maxdepth 1 -name "*.py"').out, './app.py\n./config.py\n./models.py\n');
    assert.equal(run('find tests -type f').out, 'tests/conftest.py\ntests/test_app.py\n');
    assert.equal(run('find . -type d').out, '.\n./docs\n./tests\n');
    assert.equal(run('find nope').err, "find: 'nope': No such file or directory\n");
  });

  test('grep: plain, recursive, line numbers, ignore-case, include, exit codes', () => {
    assert.equal(run('grep flask requirements.txt').out, 'flask==3.0.3\n');
    assert.equal(run('grep -rn TODO .').out,
      './app.py:27:    # TODO: validate title length before saving\n./models.py:17:    """In-memory task storage. TODO: replace with SQLite."""\n');
    assert.equal(run('grep -ril todo --include=*.py').out, 'app.py\nmodels.py\n');
    assert.equal(run('grep -c def models.py').out, '5\n');
    const none = run('grep zzz app.py');
    assert.equal(none.exitCode, 1);
    assert.equal(none.err, '');
    assert.equal(run('grep x tests').err, 'grep: tests: Is a directory\n');
  });

  test('echo with quotes, -n and variables', () => {
    assert.equal(run('echo "hello   world"').out, 'hello   world\n');
    assert.equal(run("echo -n 'a b'").out, 'a b');
    assert.equal(run('echo $USER in $PWD').out, `demo in ${PROJECT_DIR}\n`);
  });

  test('git status (long and short, relative to cwd) and outside the repo', () => {
    const long = run('git status').out;
    assert.match(long, /On branch main/);
    assert.match(long, /modified: {3}app\.py/);
    assert.equal(run('git status -s', `${PROJECT_DIR}/tests`).out, ' M ../app.py\n M ../models.py\n?? ../docs/\n');
    const outside = run('git status', '/home');
    assert.equal(outside.exitCode, 128);
    assert.match(outside.err, /not a git repository/);
  });

  test('git log, --oneline and -n', () => {
    const lines = run('git log --oneline -n 2').out.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^a41c9e2 \(HEAD -> main, origin\/main\) Add PATCH endpoint/);
    assert.match(run('git log -1').out, /^commit a41c9e2f/);
    assert.equal(run('git log --oneline').out.trim().split('\n').length, 6);
  });

  test('versions and help', () => {
    assert.equal(run('python --version').out, 'Python 3.12.3\n');
    assert.equal(run('python3 -V').out, 'Python 3.12.3\n');
    assert.equal(run('node --version').out, 'v20.16.0\n');
    assert.match(run('help').out, /SIMULATED/);
  });

  test('glob expansion', () => {
    assert.equal(run('ls *.py').out, 'app.py  config.py  models.py\n');
    assert.equal(run('ls tests/*.py').out, 'tests/conftest.py  tests/test_app.py\n');
    assert.equal(run('ls "*.py"').exitCode, 2, 'quoted globs are not expanded');
  });

  test('chaining with &&, || and ; (cd persists within the line only)', () => {
    assert.equal(run('cd tests && pwd').out, `${PROJECT_DIR}/tests\n`);
    assert.equal(run('cd nope && pwd').out, '');
    assert.equal(run('cd nope || echo fallback').out, 'fallback\n');
    assert.equal(run('cat nope; echo after').out, 'after\n');
    assert.equal(execute('cd tests', PROJECT_DIR).cwd, `${PROJECT_DIR}/tests`);
  });
});

describe('unsupported input never executes anything', () => {
  test('unknown commands are "command not found" (exit 127, triggers AI auto-correct)', () => {
    const r = run('gti status');
    assert.equal(r.exitCode, 127);
    assert.equal(r.err, 'gti: command not found\n');
  });

  test('known tools and write operations report a demo limitation', () => {
    for (const cmd of ['npm install', 'pip install flask', 'curl https://example.com', 'rm -rf /', 'mkdir x', 'python app.py']) {
      const r = run(cmd);
      assert.equal(r.exitCode, 126, cmd);
      assert.ok(r.err.startsWith(DEMO_MARKER), cmd);
      assert.ok(!r.err.toLowerCase().includes('not found'), `${cmd} must not look like a typo`);
    }
  });

  test('pipes, redirection and substitution are refused', () => {
    for (const cmd of ['ls | grep py', 'echo hi > out.txt', 'cat < app.py', 'echo $(whoami)', 'echo `id`', 'sleep 1 &']) {
      const r = run(cmd);
      assert.equal(r.exitCode, 126, cmd);
      assert.ok(r.err.startsWith(DEMO_MARKER), cmd);
    }
  });

  test('syntax errors look like bash', () => {
    assert.equal(run('echo "oops').err, 'bash: syntax error: unterminated quoted string\n');
    assert.equal(run('&& ls').exitCode, 2);
  });

  test('empty input is a no-op', () => {
    assert.deepEqual(execute('   '), { stdout: '', stderr: '', exitCode: 0, cwd: PROJECT_DIR });
  });
});

describe('isSupported (used to validate AI-generated commands)', () => {
  test('accepts supported commands and chains', () => {
    for (const cmd of ['ls -la', 'git log --oneline -n 5', 'grep -rn "TODO" --include="*.py" .', 'find . -name "*.py" -type f', 'cd tests && ls', 'python --version']) {
      assert.deepEqual(isSupported(cmd), { supported: true }, cmd);
    }
  });

  test('rejects anything outside the supported set, with a reason', () => {
    const cases = {
      'npm test': /not available in the browser simulator/,
      'ls | wc -l': /pipes/,
      'git push': /git push/,
      'ls -R': /ls option -R/,
      'find . -exec rm {} ;': /-exec/,
      'python app.py': /python --version/,
      'echo hi > f': /redirection/,
      'ls && npm start': /npm/,
      '': /empty/,
    };
    for (const [cmd, reason] of Object.entries(cases)) {
      const r = isSupported(cmd);
      assert.equal(r.supported, false, cmd);
      assert.match(r.reason, reason, cmd);
    }
  });
});
