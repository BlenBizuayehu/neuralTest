// Regression guards: the browser demo can never execute real commands, never
// ships provider secrets to the browser, and never leaks into the desktop build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

function filesUnder(dir, filter) {
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const name of readdirSync(abs)) {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) out.push(...filesUnder(rel, filter));
    else if (filter(rel)) out.push(rel);
  }
  return out;
}

const isRuntimeJs = (p) => p.endsWith('.js') && !p.endsWith('.test.js');
const demoRuntimeFiles = [...filesUnder('src/demo', isRuntimeJs), ...filesUnder('api', isRuntimeJs)];

test('demo and API runtime files exist', () => {
  for (const f of ['src/demo/simulator.js', 'src/demo/demoTransport.js', 'src/demo/safety.js', 'src/demo/sampleProject.js', 'api/ai.js', 'api/_lib/handler.js', 'api/_lib/prompts.js', 'api/_lib/node.js']) {
    assert.ok(demoRuntimeFiles.some((p) => p.replaceAll('\\', '/') === f), f);
  }
});

test('demo and API code only import local modules (no process, fs or Tauri access)', () => {
  for (const file of demoRuntimeFiles) {
    const src = read(file);
    const specifiers = [...src.matchAll(/\bimport\s*(?:[^'"()]*?\bfrom\s*)?\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of specifiers) {
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${file} imports "${spec}"`);
    }
    assert.doesNotMatch(src, /child_process|\brequire\s*\(|\beval\s*\(|new Function\s*\(|process\.binding|@tauri-apps/, file);
  }
});

test('desktop path is preserved: Tauri is used unless built in demo mode', () => {
  const client = read('src/services/tauriClient.js');
  assert.match(client, /const DEMO_MODE = import\.meta\.env\.MODE === 'demo';/);
  assert.match(client, /import\('@tauri-apps\/api\/core'\)/);
  assert.match(client, /import\('@tauri-apps\/api\/event'\)/);
  assert.equal((client.match(/demoTransport/g) || []).length, 1, 'demo transport is referenced from exactly one place');
  for (const fn of ['getInvoke', 'getListen']) {
    const body = client.slice(client.indexOf(`async function ${fn}()`));
    assert.match(body, /^async function \w+\(\) \{\s+if \(DEMO_MODE\) \{/, `${fn} checks DEMO_MODE first`);
  }
});

test('desktop Vite config is not the demo config', () => {
  assert.doesNotMatch(read('vite.config.js'), /demo/i);
  assert.match(read('vite.demo.config.js'), /--mode demo/);
});

test('no provider credentials or provider URLs in frontend code', () => {
  const frontend = filesUnder('src', (p) => /\.(jsx?|css|html)$/.test(p) && !p.endsWith('.test.js'));
  for (const file of frontend) {
    const src = read(file);
    assert.doesNotMatch(src, /GROQ_API_KEY|gsk_[A-Za-z0-9]{10,}|api\.groq\.com|VITE_GROQ/, file);
  }
});

const bundleText = (dir) => filesUnder(dir, (p) => p.endsWith('.js')).map(read).join('\n');

test('desktop bundle (dist/) contains no demo code', { skip: !existsSync(join(root, 'dist')) && 'dist/ not built' }, () => {
  const js = bundleText('dist');
  assert.ok(js.length > 0);
  for (const marker of ['Not executed: this AI-generated command', 'simulated, read-only sandbox', 'neural_demo_ai_requests', '/api/ai']) {
    assert.ok(!js.includes(marker), `desktop bundle contains "${marker}"`);
  }
});

test('demo bundle (dist-demo/) has the simulator but no secrets', { skip: !existsSync(join(root, 'dist-demo')) && 'dist-demo/ not built' }, () => {
  const js = bundleText('dist-demo');
  assert.ok(js.includes('Not executed: this AI-generated command'));
  assert.doesNotMatch(js, /gsk_[A-Za-z0-9]{10,}|api\.groq\.com|GROQ_API_KEY|SMTP_PASSWORD/);
});
