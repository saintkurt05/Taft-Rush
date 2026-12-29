import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const LEAD = ['config.js', 'state.js', 'projection.js'];
const EXPORTS = {
  'engine.js': ['initEngine', 'start', 'step'],
  'input.js': ['initInput'],
  'world.js': ['initWorld', 'resetWorld', 'updateWorld', 'drawBackground', 'collect', 'drawForeground'],
  'spawner.js': ['initSpawner', 'resetSpawner', 'updateSpawner', 'collect', 'isPatternSolvable'],
  'items.js': ['initItems', 'resetItems', 'updateItems', 'collect', 'registerNearMiss', 'activatePower'],
  'audio.js': ['initAudio', 'setMuted'],
  'ui.js': ['initUI', 'updateUI', 'drawOverlay'],
};
const SYSTEMS = Object.keys(EXPORTS);
const sources = () => readdirSync(new URL('src/', root)).filter((f) => f.endsWith('.js'));
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
const importsOf = (src) => [...code(src).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);

test('every system imports in plain Node without touching browser globals', async () => {
  const touched = [];
  for (const name of ['window', 'document', 'localStorage', 'AudioContext', 'requestAnimationFrame']) {
    Object.defineProperty(globalThis, name, { configurable: true, get() { touched.push(name); return undefined; } });
  }
  for (const f of [...LEAD, ...SYSTEMS]) {
    await import(new URL(`src/${f}`, root));
    assert.deepEqual(touched, [], `${f} read browser globals at import time`);
  }
});

for (const [file, names] of Object.entries(EXPORTS)) {
  test(`${file} exports the contract`, async () => {
    const mod = await import(new URL(`src/${file}`, root));
    for (const n of names) assert.equal(typeof mod[n], 'function', `${file} must export function ${n}`);
    if (file === 'spawner.js') assert.ok(Array.isArray(mod.PATTERNS) && mod.PATTERNS.length > 0);
  });
}

test('systems import only the lead files, and there are no cycles', () => {
  const graph = new Map(sources().map((f) => [f, importsOf(read(`src/${f}`)).map((s) => {
    assert.match(s, /^\.\/[\w-]+\.js$/, `${f} imports ${s}`);
    return s.slice(2);
  })]));
  for (const f of SYSTEMS) for (const dep of graph.get(f)) assert.ok(LEAD.includes(dep), `${f} must not import ${dep}`);
  const done = new Set();
  const visit = (f, trail) => {
    assert.ok(!trail.includes(f), `cycle: ${[...trail, f].join(' > ')}`);
    if (done.has(f)) return;
    for (const dep of graph.get(f) ?? []) visit(dep, [...trail, f]);
    done.add(f);
  };
  for (const f of graph.keys()) visit(f, []);
});

test('no unfinished markers, network assets, or banned canvas effects', () => {
  for (const p of [...sources().map((f) => `src/${f}`), 'index.html', 'styles.css']) {
    const text = read(p);
    assert.doesNotMatch(text, /\b(TODO|FIXME|XXX|HACK)\b/, p);
    const urls = (text.match(/(?:https?:)?\/\/[a-z0-9-]+\.[a-z][^\s"'`)<]*/gi) ?? []).filter((u) => !u.includes('www.w3.org/'));
    assert.deepEqual(urls, [], `${p} references the network`);
    assert.doesNotMatch(code(text), /\bshadowBlur\b|\bctx\.filter\b/, p);
  }
});

test('no long dashes in visible text', () => {
  for (const f of sources()) assert.doesNotMatch(code(read(`src/${f}`)), /[\u2013\u2014]/, f);
  assert.doesNotMatch(read('index.html').replace(/<!--[\s\S]*?-->/g, ''), /[\u2013\u2014]|&[mn]dash;/, 'index.html');
});

test('only contract events are emitted or subscribed to', async () => {
  const { EVENTS } = await import('./sim.js');
  for (const f of sources()) {
    const src = code(read(`src/${f}`));
    for (const m of src.matchAll(/\b(?:emit|on)\(\s*(['"`])([^'"`]+)\1(\s*\+\s*(\w+))?/g)) {
      let names = [m[2]];
      if (m[3]) { // 'prefix:' + r inside for (const r of ['a', 'b'])
        const list = src.slice(0, m.index).match(new RegExp(`const ${m[4]} of \\[([^\\]]+)\\]\\)[^;]*$`));
        assert.ok(list, `${f}: cannot resolve the event name ${m[0]}`);
        names = [...list[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((n) => m[2] + n[1]);
      }
      for (const name of names) assert.ok(Object.hasOwn(EVENTS, name), `${f} uses unknown event "${name}"`);
    }
  }
});

test('only the engine handles requests and changes mode (audio may click along)', () => {
  for (const f of sources().filter((n) => n !== 'engine.js')) {
    if (f !== 'audio.js') assert.doesNotMatch(code(read(`src/${f}`)), /\bon\(\s*['"`]request:/, f);
    assert.doesNotMatch(code(read(`src/${f}`)), /\bstate\.mode\s*=[^=]/, `${f} must not set state.mode`);
  }
});

test('every element id the code looks up exists once in index.html', () => {
  const ids = [...read('index.html').matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
  for (const f of sources()) {
    for (const m of code(read(`src/${f}`)).matchAll(/getElementById\(\s*['"`]([^'"`$]+)['"`]\s*\)/g)) {
      assert.ok(ids.includes(m[1]), `${f} looks up #${m[1]}`);
    }
  }
});

test('index.html loads local module, stylesheet and a mobile viewport', () => {
  const html = read('index.html');
  assert.match(html, /<script[^>]+type=["']module["'][^>]*src=["']\.?\/?src\/main\.js["']/);
  assert.match(html, /<link[^>]+href=["']\.?\/?styles\.css["']/);
  assert.match(html, /<meta[^>]+name=["']viewport["'][^>]+width=device-width/);
});
