/**
 * Neural browser-demo command simulator.
 *
 * This is the ONLY command execution environment in browser demo mode. It
 * interprets a small, fixed set of commands against the static sample project
 * in sampleProject.js. It never spawns processes, never touches a real
 * filesystem, and has no network access. Pure functions, no DOM.
 */

import {
  PROJECT_DIR,
  DEMO_USER,
  FILES,
  FILE_MTIME,
  GIT,
  VERSIONS,
  isDirectory,
  isFile,
  listDirectory,
} from './sampleProject.js';

/** Marks messages about demo limitations (as opposed to real shell errors). */
export const DEMO_MARKER = '[demo]';

/** Human-readable list of supported commands (used by `help` and the AI prompt). */
export const SUPPORTED_COMMANDS = [
  'pwd',
  'ls [-a] [-l] [-1] [path...]',
  'cd [dir]',
  'cat <file...>',
  'find [path...] [-name <glob>] [-iname <glob>] [-type f|d] [-maxdepth <n>]',
  'grep [-r] [-n] [-i] [-l] [-c] [-v] [-E] [--include=<glob>] <pattern> [path...]',
  'echo [-n] [text...]',
  'clear',
  'git status [-s] [-b]',
  'git log [--oneline] [-n <count>]',
  'git --version',
  'python --version (also python3)',
  'node --version',
  'help',
];

const C = {
  dir: '\x1b[1;34m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  reset: '\x1b[0m',
};

/** Real tools the demo deliberately does not provide. */
const READ_ONLY_TOOLS = new Set([
  'rm', 'rmdir', 'mv', 'cp', 'mkdir', 'touch', 'ln', 'chmod', 'chown', 'del',
  'dd', 'mkfs', 'shutdown', 'reboot', 'halt', 'poweroff', 'tee', 'truncate',
]);
const UNAVAILABLE_TOOLS = new Set([
  'npm', 'npx', 'yarn', 'pnpm', 'pip', 'pip3', 'pytest', 'flask', 'docker',
  'cargo', 'go', 'mvn', 'gradle', 'make', 'curl', 'wget', 'ssh', 'sudo', 'apt',
  'apt-get', 'brew', 'kill', 'ps', 'top', 'htop', 'vim', 'vi', 'nano', 'less',
  'more', 'head', 'tail', 'wc', 'sort', 'uniq', 'sed', 'awk', 'xargs', 'tree',
  'which', 'whoami', 'env', 'export', 'tar', 'zip', 'unzip', 'bash', 'sh',
  'zsh', 'powershell', 'pwsh', 'code', 'open', 'source', 'history', 'man',
]);

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Resolve `target` against `cwd` into a normalised absolute path. */
export function normalizePath(cwd, target) {
  let path = String(target ?? '');
  if (path === '~' || path.startsWith('~/')) {
    path = PROJECT_DIR + path.slice(1);
  } else if (!path.startsWith('/')) {
    path = `${cwd === '/' ? '' : cwd}/${path}`;
  }
  const parts = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function exists(path) {
  return isDirectory(path) || isFile(path);
}

function basename(path) {
  if (path === '/') return '/';
  return path.slice(path.lastIndexOf('/') + 1);
}

function relativePath(from, to) {
  const a = from === '/' ? [] : from.slice(1).split('/');
  const b = to === '/' ? [] : to.slice(1).split('/');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => '..');
  const rel = [...up, ...b.slice(i)].join('/');
  return rel || '.';
}

/**
 * Resolve a `cd` target for the Terminal's directory tracking
 * (mirrors the desktop `resolve_path` command). Throws a string on error.
 */
export function resolvePath(current, target) {
  let t = String(target ?? '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1);
  }
  const base = current && current !== '.' ? current : PROJECT_DIR;
  if (!t || t === '.') return base;
  const resolved = normalizePath(base, t);
  if (isFile(resolved)) throw `Path is not a directory: ${resolved}`;
  if (!isDirectory(resolved)) throw `Path does not exist: ${t}`;
  return resolved;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const UNSUPPORTED_OPERATORS = {
  '|': 'pipes (|) are not supported in the browser demo',
  '&': 'background jobs (&) are not supported in the browser demo',
  '>': 'output redirection (>) is not supported: the demo filesystem is read-only',
  '>>': 'output redirection (>>) is not supported: the demo filesystem is read-only',
  '<': 'input redirection (<) is not supported in the browser demo',
  '`': 'command substitution is not supported in the browser demo',
  '$(': 'command substitution is not supported in the browser demo',
};

function envFor(cwd) {
  return { HOME: PROJECT_DIR, PWD: cwd, USER: DEMO_USER, SHELL: '/bin/bash' };
}

/**
 * Split a command line into words and operators.
 * Returns { tokens } or { error, syntax: true }.
 */
function tokenize(line, env) {
  const tokens = [];
  let word = null; // { value, glob }
  const start = () => { if (!word) word = { value: '', glob: false }; };
  const flush = () => { if (word) { tokens.push({ type: 'word', ...word }); word = null; } };
  const readVar = (i) => {
    // i points at '$'
    let j = i + 1;
    let name = '';
    if (line[j] === '{') {
      const close = line.indexOf('}', j);
      if (close === -1) return null;
      name = line.slice(j + 1, close);
      j = close + 1;
    } else {
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) name += line[j++];
    }
    if (!name) return { value: '$', next: i + 1 };
    return { value: env[name] ?? '', next: j };
  };

  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (/\s/.test(c)) { flush(); i++; continue; }

    if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close === -1) return { error: 'syntax error: unterminated quoted string', syntax: true };
      start(); word.value += line.slice(i + 1, close); i = close + 1; continue;
    }
    if (c === '"') {
      start();
      let j = i + 1;
      let closed = false;
      while (j < line.length) {
        const d = line[j];
        if (d === '"') { closed = true; j++; break; }
        if (d === '\\' && j + 1 < line.length && '"\\$`'.includes(line[j + 1])) { word.value += line[j + 1]; j += 2; continue; }
        if (d === '`' || (d === '$' && line[j + 1] === '(')) {
          return { error: UNSUPPORTED_OPERATORS[d === '`' ? '`' : '$('] };
        }
        if (d === '$') { const v = readVar(j); if (!v) return { error: 'syntax error: bad substitution', syntax: true }; word.value += v.value; j = v.next; continue; }
        word.value += d; j++;
      }
      if (!closed) return { error: 'syntax error: unterminated quoted string', syntax: true };
      i = j; continue;
    }
    if (c === '\\') { start(); if (i + 1 < line.length) word.value += line[i + 1]; i += 2; continue; }

    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '>>' || two === '$(') {
      flush(); tokens.push({ type: 'op', value: two }); i += 2; continue;
    }
    if ('|&;><`'.includes(c)) { flush(); tokens.push({ type: 'op', value: c }); i++; continue; }
    if (c === '$') { const v = readVar(i); if (!v) return { error: 'syntax error: bad substitution', syntax: true }; start(); word.value += v.value; i = v.next; continue; }

    start();
    if (c === '*' || c === '?') word.glob = true;
    word.value += c;
    i++;
  }
  flush();
  return { tokens };
}

/**
 * Parse a command line into segments joined by &&, || or ;.
 * Returns { segments: [{ connector, argv: [{ value, glob }] }] } or { error, syntax? }.
 */
function parse(line, cwd) {
  const result = tokenize(line, envFor(cwd));
  if (result.error) return result;
  const segments = [];
  let current = { connector: null, argv: [] };
  for (const token of result.tokens) {
    if (token.type === 'word') { current.argv.push(token); continue; }
    if (UNSUPPORTED_OPERATORS[token.value]) return { error: UNSUPPORTED_OPERATORS[token.value] };
    // && || ;
    if (current.argv.length === 0) return { error: `syntax error near unexpected token \`${token.value}'`, syntax: true };
    segments.push(current);
    current = { connector: token.value, argv: [] };
  }
  if (current.argv.length > 0) segments.push(current);
  else if (current.connector && current.connector !== ';') {
    return { error: `syntax error: unexpected end of input after \`${current.connector}'`, syntax: true };
  }
  return { segments };
}

// ---------------------------------------------------------------------------
// Globs
// ---------------------------------------------------------------------------

function globToRegExp(glob, flags = '') {
  let src = '';
  for (const ch of glob) {
    if (ch === '*') src += '[^/]*';
    else if (ch === '?') src += '[^/]';
    else src += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${src}$`, flags);
}

/** Expand unquoted * and ? in the final path component, like the shell would. */
function expandGlobs(argv, cwd) {
  const out = [];
  for (const word of argv) {
    if (!word.glob) { out.push(word.value); continue; }
    const value = word.value;
    const slash = value.lastIndexOf('/');
    const dirPart = slash === -1 ? '' : value.slice(0, slash + 1);
    const pattern = slash === -1 ? value : value.slice(slash + 1);
    if (/[*?]/.test(dirPart)) { out.push(value); continue; }
    const dir = normalizePath(cwd, dirPart || '.');
    if (!isDirectory(dir)) { out.push(value); continue; }
    const re = globToRegExp(pattern);
    const matches = listDirectory(dir)
      .filter((e) => re.test(e.name) && (pattern.startsWith('.') || !e.name.startsWith('.')))
      .map((e) => dirPart + e.name);
    if (matches.length) out.push(...matches);
    else out.push(value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const ok = (stdout = '') => ({ stdout, stderr: '', code: 0 });
const fail = (stderr, code = 1, stdout = '') => ({ stdout, stderr, code });
const demoLimit = (message) => fail(`${DEMO_MARKER} ${message}\n`, 126);

function splitFlags(args, allowed) {
  // Returns { flags: Set, rest: [], bad } for short flags like -la
  const flags = new Set();
  const rest = [];
  for (const arg of args) {
    if (arg.startsWith('-') && arg.length > 1 && !arg.startsWith('--')) {
      for (const ch of arg.slice(1)) {
        if (!allowed.includes(ch)) return { bad: `-${ch}` };
        flags.add(ch);
      }
    } else if (arg.startsWith('--')) {
      return { bad: arg };
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

function inRepo(cwd) {
  return cwd === GIT.root || cwd.startsWith(`${GIT.root}/`);
}

function fileSize(path) {
  return new TextEncoder().encode(FILES[path]).length;
}

function longEntry(name, path) {
  const dir = isDirectory(path);
  const perms = dir ? 'drwxr-xr-x' : '-rw-r--r--';
  const size = String(dir ? 4096 : fileSize(path)).padStart(5);
  const label = dir ? `${C.dir}${name}${C.reset}` : name;
  return `${perms} 1 ${DEMO_USER} ${DEMO_USER} ${size} ${FILE_MTIME} ${label}`;
}

function parseGitLog(args) {
  let oneline = false;
  let max = Infinity;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--oneline') oneline = true;
    else if (a === '-n' || a === '--max-count') {
      const n = Number(args[i + 1]);
      if (!Number.isInteger(n) || n < 0) return { bad: `${a} needs a number` };
      max = n; i++;
    } else if (/^-n\d+$/.test(a)) max = Number(a.slice(2));
    else if (/^-\d+$/.test(a)) max = Number(a.slice(1));
    else if (/^--max-count=\d+$/.test(a)) max = Number(a.split('=')[1]);
    else return { bad: a };
  }
  return { oneline, max };
}

function parseFind(args) {
  const paths = [];
  let i = 0;
  while (i < args.length && !args[i].startsWith('-')) paths.push(args[i++]);
  const preds = { name: null, iname: null, type: null, maxdepth: Infinity };
  while (i < args.length) {
    const a = args[i];
    const v = args[i + 1];
    if (a === '-name' || a === '-iname') {
      if (v === undefined) return { bad: `missing argument to \`${a}'` };
      preds[a.slice(1)] = v; i += 2;
    } else if (a === '-type') {
      if (v !== 'f' && v !== 'd') return { bad: `-type ${v ?? ''}`.trim() };
      preds.type = v; i += 2;
    } else if (a === '-maxdepth') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) return { bad: '-maxdepth needs a number' };
      preds.maxdepth = n; i += 2;
    } else {
      return { bad: a };
    }
  }
  return { paths: paths.length ? paths : ['.'], preds };
}

function parseGrep(args) {
  const flags = new Set();
  let include = null;
  const rest = [];
  for (const a of args) {
    if (a.startsWith('--include=')) include = a.slice('--include='.length);
    else if (a.startsWith('--')) return { bad: a };
    else if (a.startsWith('-') && a.length > 1 && rest.length === 0) {
      for (const ch of a.slice(1)) {
        if (!'rRnilvcE'.includes(ch)) return { bad: `-${ch}` };
        flags.add(ch === 'R' ? 'r' : ch);
      }
    } else rest.push(a);
  }
  if (rest.length === 0) return { bad: 'a search pattern is required' };
  const [pattern, ...paths] = rest;
  if (paths.length === 0 && !flags.has('r')) return { bad: 'reading from standard input' };
  return { flags, include, pattern, paths };
}

const COMMANDS = {
  pwd: {
    validate: () => null,
    run: (_args, ctx) => ok(`${ctx.cwd}\n`),
  },

  cd: {
    validate: (args) => (args.length > 1 ? 'cd accepts a single directory' : null),
    run: (args, ctx) => {
      const target = args[0] ?? '~';
      const resolved = normalizePath(ctx.cwd, target);
      if (isFile(resolved)) return fail(`bash: cd: ${target}: Not a directory\n`);
      if (!isDirectory(resolved)) return fail(`bash: cd: ${target}: No such file or directory\n`);
      ctx.cwd = resolved;
      return ok();
    },
  },

  ls: {
    validate: (args) => {
      const r = splitFlags(args, 'al1');
      return r.bad ? `ls option ${r.bad} is not supported in the browser demo` : null;
    },
    run: (args, ctx) => {
      const { flags, rest } = splitFlags(args, 'al1');
      const all = flags.has('a');
      const long = flags.has('l');
      const onePerLine = flags.has('1') || long;
      const targets = rest.length ? rest : ['.'];
      let stdout = '';
      let stderr = '';
      const fileTargets = [];
      const dirTargets = [];
      for (const t of targets) {
        const p = normalizePath(ctx.cwd, t);
        if (isFile(p)) fileTargets.push({ t, p });
        else if (isDirectory(p)) dirTargets.push({ t, p });
        else stderr += `ls: cannot access '${t}': No such file or directory\n`;
      }
      const render = (entries) => {
        if (long) return entries.map((e) => longEntry(e.name, e.path)).join('\n') + (entries.length ? '\n' : '');
        const names = entries.map((e) => (isDirectory(e.path) ? `${C.dir}${e.name}${C.reset}` : e.name));
        if (!names.length) return '';
        return onePerLine ? `${names.join('\n')}\n` : `${names.join('  ')}\n`;
      };
      if (fileTargets.length) stdout += render(fileTargets.map(({ t, p }) => ({ name: t, path: p })));
      dirTargets.forEach(({ t, p }, idx) => {
        let entries = listDirectory(p);
        if (!all) entries = entries.filter((e) => !e.name.startsWith('.'));
        if (all) {
          const parent = p === '/' ? '/' : normalizePath(p, '..');
          entries = [{ name: '.', path: p }, { name: '..', path: parent }, ...entries];
        }
        const multiple = targets.length > 1;
        if (multiple) stdout += `${fileTargets.length || idx ? '\n' : ''}${t}:\n`;
        if (long) {
          const blocks = entries.reduce((sum, e) => sum + (isDirectory(e.path) ? 4 : Math.ceil(fileSize(e.path) / 4096) * 4), 0);
          stdout += `total ${blocks}\n`;
        }
        stdout += render(entries);
      });
      return { stdout, stderr, code: stderr ? 2 : 0 };
    },
  },

  cat: {
    validate: (args) => {
      if (args.some((a) => a.startsWith('-') && a !== '-')) return 'cat options are not supported in the browser demo';
      if (args.length === 0 || args.includes('-')) return 'cat cannot read from standard input in the browser demo';
      return null;
    },
    run: (args, ctx) => {
      let stdout = '';
      let stderr = '';
      for (const t of args) {
        const p = normalizePath(ctx.cwd, t);
        if (isDirectory(p)) stderr += `cat: ${t}: Is a directory\n`;
        else if (isFile(p)) stdout += FILES[p];
        else stderr += `cat: ${t}: No such file or directory\n`;
      }
      return { stdout, stderr, code: stderr ? 1 : 0 };
    },
  },

  find: {
    validate: (args) => {
      const r = parseFind(args);
      return r.bad ? `find ${r.bad} is not supported in the browser demo` : null;
    },
    run: (args, ctx) => {
      const { paths, preds } = parseFind(args);
      const nameRe = preds.name !== null ? globToRegExp(preds.name) : null;
      const inameRe = preds.iname !== null ? globToRegExp(preds.iname, 'i') : null;
      let stdout = '';
      let stderr = '';
      const visit = (abs, shown, depth) => {
        const dir = isDirectory(abs);
        const name = depth === 0 ? basename(shown.replace(/\/+$/, '') || shown) : basename(abs);
        const matches = (!nameRe || nameRe.test(name))
          && (!inameRe || inameRe.test(name))
          && (!preds.type || (preds.type === 'd') === dir);
        if (matches) stdout += `${shown}\n`;
        if (dir && depth < preds.maxdepth) {
          for (const child of listDirectory(abs)) {
            visit(child.path, `${shown.replace(/\/+$/, '')}/${child.name}`, depth + 1);
          }
        }
      };
      for (const p of paths) {
        const abs = normalizePath(ctx.cwd, p);
        if (!exists(abs)) { stderr += `find: '${p}': No such file or directory\n`; continue; }
        visit(abs, p, 0);
      }
      return { stdout, stderr, code: stderr ? 1 : 0 };
    },
  },

  grep: {
    validate: (args) => {
      const r = parseGrep(args);
      return r.bad ? `grep ${r.bad} is not supported in the browser demo` : null;
    },
    run: (args, ctx) => {
      const { flags, include, pattern, paths } = parseGrep(args);
      const reFlags = flags.has('i') ? 'i' : '';
      let re;
      try {
        re = new RegExp(pattern, reFlags);
      } catch {
        re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), reFlags);
      }
      const includeRe = include ? globToRegExp(include) : null;
      const recursive = flags.has('r');
      const files = []; // { abs, shown }
      let stderr = '';
      const targets = paths.length ? paths : ['.'];
      const implicitDot = paths.length === 0;
      for (const t of targets) {
        const abs = normalizePath(ctx.cwd, t);
        if (isFile(abs)) { files.push({ abs, shown: t }); continue; }
        if (isDirectory(abs)) {
          if (!recursive) { stderr += `grep: ${t}: Is a directory\n`; continue; }
          const walk = (dir, shown) => {
            for (const child of listDirectory(dir)) {
              const childShown = shown ? `${shown.replace(/\/+$/, '')}/${child.name}` : child.name;
              if (child.type === 'dir') walk(child.path, childShown);
              else if (!includeRe || includeRe.test(child.name)) files.push({ abs: child.path, shown: childShown });
            }
          };
          walk(abs, implicitDot ? '' : t);
          continue;
        }
        stderr += `grep: ${t}: No such file or directory\n`;
      }
      const showNames = recursive || files.length > 1;
      let stdout = '';
      let matched = false;
      for (const { abs, shown } of files) {
        const lines = FILES[abs].replace(/\n$/, '').split('\n');
        let count = 0;
        lines.forEach((line, idx) => {
          const hit = re.test(line) !== flags.has('v');
          if (!hit) return;
          count++;
          if (flags.has('l') || flags.has('c')) return;
          const prefix = `${showNames ? `${C.cyan}${shown}${C.reset}:` : ''}${flags.has('n') ? `${C.green}${idx + 1}${C.reset}:` : ''}`;
          stdout += `${prefix}${line}\n`;
        });
        if (count) matched = true;
        if (flags.has('l') && count) stdout += `${shown}\n`;
        if (flags.has('c')) stdout += `${showNames ? `${shown}:` : ''}${count}\n`;
      }
      return { stdout, stderr, code: stderr ? 2 : matched ? 0 : 1 };
    },
  },

  echo: {
    validate: () => null,
    run: (args) => {
      let noNewline = false;
      const words = [...args];
      while (words[0] === '-n' || words[0] === '-e') {
        if (words.shift() === '-n') noNewline = true;
      }
      return ok(words.join(' ') + (noNewline ? '' : '\n'));
    },
  },

  clear: {
    validate: (args) => (args.length ? 'clear takes no arguments' : null),
    run: () => ok(),
  },

  git: {
    validate: (args) => {
      const [sub, ...rest] = args;
      if (sub === '--version' && rest.length === 0) return null;
      if (sub === 'status') {
        return rest.every((a) => ['-s', '--short', '-b', '--branch', '-sb'].includes(a))
          ? null
          : `git status ${rest.join(' ')} is not supported in the browser demo`;
      }
      if (sub === 'log') {
        const r = parseGitLog(rest);
        return r.bad ? `git log ${r.bad} is not supported in the browser demo` : null;
      }
      return `'git${sub ? ` ${sub}` : ''}' is not available in the browser demo (only git status and git log)`;
    },
    run: (args, ctx) => {
      const [sub, ...rest] = args;
      if (sub === '--version') return ok('git version 2.43.0\n');
      if (!inRepo(ctx.cwd)) return fail('fatal: not a git repository (or any of the parent directories): .git\n', 128);
      const rel = (p) => relativePath(ctx.cwd, normalizePath(GIT.root, p)) + (p.endsWith('/') ? '/' : '');

      if (sub === 'status') {
        const short = rest.some((a) => a === '-s' || a === '--short' || a === '-sb');
        const branch = rest.some((a) => a === '-b' || a === '--branch' || a === '-sb');
        if (short) {
          let out = branch ? `## ${GIT.branch}...${GIT.upstream}\n` : '';
          out += GIT.modified.map((f) => ` ${C.red}M${C.reset} ${rel(f)}\n`).join('');
          out += GIT.untracked.map((f) => `${C.red}??${C.reset} ${rel(f)}\n`).join('');
          return ok(out);
        }
        return ok([
          `On branch ${GIT.branch}`,
          `Your branch is up to date with '${GIT.upstream}'.`,
          '',
          'Changes not staged for commit:',
          '  (use "git add <file>..." to update what will be committed)',
          '  (use "git restore <file>..." to discard changes in working directory)',
          ...GIT.modified.map((f) => `\t${C.red}modified:   ${rel(f)}${C.reset}`),
          '',
          'Untracked files:',
          '  (use "git add <file>..." to include in what will be committed)',
          ...GIT.untracked.map((f) => `\t${C.red}${rel(f)}${C.reset}`),
          '',
          'no changes added to commit (use "git add" and/or "git commit -a")',
          '',
        ].join('\n'));
      }

      // log
      const { oneline, max } = parseGitLog(rest);
      const commits = GIT.commits.slice(0, max);
      const deco = `(${C.cyan}HEAD -> ${GIT.branch}${C.reset}, ${C.red}${GIT.upstream}${C.reset})`;
      if (oneline) {
        return ok(commits.map((c, i) => `${C.yellow}${c.hash.slice(0, 7)}${C.reset} ${i === 0 ? `${deco} ` : ''}${c.message}\n`).join(''));
      }
      return ok(commits.map((c, i) => [
        `${C.yellow}commit ${c.hash}${C.reset}${i === 0 ? ` ${deco}` : ''}`,
        `Author: ${c.author}`,
        `Date:   ${c.date}`,
        '',
        `    ${c.message}`,
        '',
      ].join('\n')).join('\n'));
    },
  },

  python: {
    validate: (args) => (args.length === 1 && ['--version', '-V'].includes(args[0])
      ? null
      : 'only `python --version` is supported in the browser demo'),
    run: () => ok(`${VERSIONS.python}\n`),
  },

  node: {
    validate: (args) => (args.length === 1 && ['--version', '-v'].includes(args[0])
      ? null
      : 'only `node --version` is supported in the browser demo'),
    run: () => ok(`${VERSIONS.node}\n`),
  },

  help: {
    validate: () => null,
    run: () => ok([
      'Neural browser demo: commands run in a SIMULATED, read-only sandbox in your browser.',
      'Nothing executes on a real machine. Files come from a sample Flask project.',
      '',
      'Supported commands:',
      ...SUPPORTED_COMMANDS.map((c) => `  ${c}`),
      '',
      'Chain commands with &&, || or ;. Pipes and redirection are not supported.',
      '',
      'AI features (live):',
      '  /<request>     Ask the AI for a command, e.g. /find all python files',
      '  ✨ AI button    Chat and explain commands',
      '  ? on a block   Explain a command or its output',
      '',
    ].join('\n')),
  },
};
COMMANDS.python3 = COMMANDS.python;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function segmentProblem(argv) {
  const [prog, ...rest] = argv.map((w) => w.value);
  const command = COMMANDS[prog];
  if (!command) return `'${prog}' is not available in the browser simulator`;
  return command.validate(rest);
}

/**
 * Can the simulator run this command line as written?
 * Returns { supported: true } or { supported: false, reason }.
 */
export function isSupported(line, cwd = PROJECT_DIR) {
  const text = String(line ?? '').trim();
  if (!text) return { supported: false, reason: 'empty command' };
  const parsed = parse(text, cwd);
  if (parsed.error) return { supported: false, reason: parsed.error };
  for (const seg of parsed.segments) {
    const reason = segmentProblem(seg.argv);
    if (reason) return { supported: false, reason };
  }
  return { supported: true };
}

/**
 * Execute a command line against the simulated filesystem.
 * Returns { stdout, stderr, exitCode, cwd }. Never throws for user input.
 */
export function execute(line, cwd = PROJECT_DIR) {
  const ctx = { cwd: isDirectory(cwd) ? cwd : PROJECT_DIR };
  const text = String(line ?? '').trim();
  if (!text) return { stdout: '', stderr: '', exitCode: 0, cwd: ctx.cwd };

  const parsed = parse(text, ctx.cwd);
  if (parsed.error) {
    return parsed.syntax
      ? { stdout: '', stderr: `bash: ${parsed.error}\n`, exitCode: 2, cwd: ctx.cwd }
      : { stdout: '', stderr: `${DEMO_MARKER} ${parsed.error}.\n`, exitCode: 126, cwd: ctx.cwd };
  }

  let stdout = '';
  let stderr = '';
  let code = 0;
  for (const seg of parsed.segments) {
    if (seg.connector === '&&' && code !== 0) continue;
    if (seg.connector === '||' && code === 0) continue;

    const [prog, ...rawArgs] = seg.argv;
    const name = prog.value;
    let result;
    const command = COMMANDS[name];
    if (!command) {
      if (READ_ONLY_TOOLS.has(name)) {
        result = demoLimit(`${name}: the demo filesystem is read-only, so nothing was changed.`);
      } else if (UNAVAILABLE_TOOLS.has(name)) {
        result = demoLimit(`${name}: not available in the browser demo. Commands here are simulated; type \`help\` to see what is supported.`);
      } else {
        result = fail(`${name}: command not found\n`, 127);
      }
    } else {
      const reason = command.validate(rawArgs.map((w) => w.value));
      if (reason) {
        result = demoLimit(`${reason}. Type \`help\` to see what is supported.`);
      } else {
        result = command.run(expandGlobs(rawArgs, ctx.cwd), ctx);
      }
    }
    stdout += result.stdout;
    stderr += result.stderr;
    code = result.code;
  }
  return { stdout, stderr, exitCode: code, cwd: ctx.cwd };
}
