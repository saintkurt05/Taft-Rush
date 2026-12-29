// Minimal, strict stand-ins for the browser. The 2D context throws wherever a real
// canvas throws (or silently draws nothing), so rendering bugs surface in Node.
import { readFileSync, existsSync } from 'node:fs';

const bad = (name, args) => { throw new Error(`ctx.${name}: bad argument in (${args.map(String).join(', ')})`); };
const finite = (name, args) => { for (const a of args) if (typeof a === 'number' && !Number.isFinite(a)) bad(name, args); };

class FakeGradient {
  addColorStop(offset, color) {
    if (!(offset >= 0 && offset <= 1)) bad('addColorStop', [offset, color]);
    checkColor(color);
  }
}
function checkColor(c) {
  if (typeof c !== 'string' || c === '' || /NaN|undefined|null|Infinity/.test(c)) throw new Error(`bad colour: ${c}`);
}

const PLAIN = ['beginPath', 'closePath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'rect',
  'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'translate', 'rotate',
  'scale', 'transform', 'setTransform', 'resetTransform', 'setLineDash', 'drawImage', 'putImageData'];

export class FakeContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.depth = 0;
    this.calls = 0;
    this.stack = [];
    this.v = { globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif' };
  }
  save() { this.depth++; this.stack.push({ ...this.v }); }
  restore() {
    if (this.depth === 0) throw new Error('ctx.restore without a matching save');
    this.depth--; this.v = this.stack.pop();
  }
  get globalAlpha() { return this.v.globalAlpha; }
  set globalAlpha(a) { if (!Number.isFinite(a)) throw new Error(`globalAlpha = ${a}`); if (a >= 0 && a <= 1) this.v.globalAlpha = a; }
  get fillStyle() { return this.v.fillStyle; }
  set fillStyle(c) { if (typeof c !== 'object') checkColor(c); this.v.fillStyle = c; }
  get strokeStyle() { return this.v.strokeStyle; }
  set strokeStyle(c) { if (typeof c !== 'object') checkColor(c); this.v.strokeStyle = c; }
  get font() { return this.v.font; }
  set font(f) { if (/NaN|undefined/.test(f)) throw new Error(`font = ${f}`); this.v.font = f; }
  set shadowBlur(_) { throw new Error('shadowBlur is banned by the contract'); }
  set filter(_) { throw new Error('ctx.filter is banned by the contract'); }
  arc(...a) { this.calls++; finite('arc', a); if (a[2] < 0) bad('arc', a); }
  ellipse(...a) { this.calls++; finite('ellipse', a); if (a[2] < 0 || a[3] < 0) bad('ellipse', a); }
  roundRect(...a) { this.calls++; finite('roundRect', a); for (const r of [a[4] ?? 0].flat()) if (!(r >= 0)) bad('roundRect', a); }
  createLinearGradient(...a) { finite('createLinearGradient', a); return new FakeGradient(); }
  createRadialGradient(...a) { finite('createRadialGradient', a); if (a[2] < 0 || a[5] < 0) bad('createRadialGradient', a); return new FakeGradient(); }
  createPattern() { return {}; }
  createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  getImageData(_x, _y, w, h) { return this.createImageData(w, h); }
  measureText(t) { return { width: String(t).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }; }
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
}
for (const name of PLAIN) {
  FakeContext.prototype[name] = function (...a) { this.calls++; finite(name, a); };
}

class FakeTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  hears(type) { return (this.listeners.get(type)?.size ?? 0) > 0; }
  deliver(type, event) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) typeof fn === 'function' ? fn.call(this, event) : fn.handleEvent(event);
    this[`on${type}`]?.(event);
  }
}

export class FakeElement extends FakeTarget {
  constructor(tag = 'div', id = '') {
    super();
    this.tagName = tag.toUpperCase(); this.id = id;
    this.children = []; this.attributes = {}; this.dataset = {};
    this.parentElement = null; this.nodeType = 1; this.text = ''; this.hidden = false; this.disabled = false; this.inert = false;
    this.clientWidth = 390; this.clientHeight = 844; this.offsetWidth = 390; this.offsetHeight = 844;
    this.width = 300; this.height = 150;
    this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, getPropertyValue(k) { return this[k] ?? ''; } };
    const set = this.classes = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)),
      contains: (c) => set.has(c),
      toggle: (c, on = !set.has(c)) => { on ? set.add(c) : set.delete(c); return on; },
    };
  }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes.clear(); for (const c of v.split(/\s+/)) if (c) this.classes.add(c); }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.text = String(v); this.children = []; }
  set innerHTML(html) { this.textContent = ''; parseInto(this, html); }
  getContext() { return (this.ctx ??= new FakeContext(this)); }
  getBoundingClientRect() { return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight, x: 0, y: 0 }; }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'id') this.id = v;
    else if (k === 'class') this.className = v;
    else if (k === 'hidden') this.hidden = true;
    else if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  hasAttribute(k) { return k in this.attributes; }
  toggleAttribute(k, on = !(k in this.attributes)) { on ? this.setAttribute(k, '') : this.removeAttribute(k); return on; }
  append(...n) { for (const c of n) this.appendChild(c); }
  appendChild(n) { n.parentElement = this; this.children.push(n); return n; }
  removeChild(n) { this.children = this.children.filter((c) => c !== n); return n; }
  remove() { this.parentElement?.removeChild(this); }
  get firstChild() { return this.children[0] ?? null; }
  matches(selector) {
    return selector.split(',').some((s) => {
      const m = s.trim().match(/^([\w-]*)((?:[.#][\w-]+|\[[^\]]+\])*)$/);
      if (!m) throw new Error(`fake DOM: unsupported selector ${s}`);
      if (m[1] && m[1].toUpperCase() !== this.tagName) return false;
      return (m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) ?? []).every((part) => {
        if (part[0] === '.') return this.classes.has(part.slice(1));
        if (part[0] === '#') return this.id === part.slice(1);
        const [, k, v] = part.match(/^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
        return k in this.attributes && (v === undefined || this.attributes[k] === v);
      });
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  contains(n) { for (; n; n = n.parentElement) if (n === this) return true; return false; }
  get visible() { return !this.hidden && (this.parentElement?.visible ?? true); }
  get offsetParent() { return this.visible ? this.parentElement : null; }
  focus() { if (this.visible) document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = document.body; }
  click() { fire(this, 'click', { detail: 1 }); }
  setPointerCapture() {} releasePointerCapture() {} hasPointerCapture() { return false; }
  animate() { return { cancel() {}, finished: Promise.resolve() }; }
}

const VOID = new Set(['meta', 'link', 'br', 'img', 'input', 'hr']);
/** Just enough of an HTML parser for this project's own markup. */
function parseInto(root, html) {
  let node = root;
  const clean = html.replace(/<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, '').replace(/(<script[^>]*>)[\s\S]*?<\/script>/g, '$1</script>');
  for (const m of clean.matchAll(/<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/g)) {
    if (m[5]) { if (node.children.length === 0) node.text += m[5].trim(); continue; }
    if (m[1]) {
      if (node.tagName !== m[1].toUpperCase()) throw new Error(`index.html: </${m[1]}> closes <${node.tagName.toLowerCase()}>`);
      node = node.parentElement;
      continue;
    }
    const el = new FakeElement(m[2]);
    for (const a of m[3].matchAll(/([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g)) el.setAttribute(a[1], a[2] ?? a[3] ?? a[4] ?? '');
    node.appendChild(el);
    if (!m[4] && !VOID.has(m[2])) node = el;
  }
  if (node !== root) throw new Error(`index.html: <${node.tagName.toLowerCase()}> is never closed`);
}

export function makeStorage() {
  const map = new Map();
  return {
    failing: false,
    getItem(k) { if (this.failing) throw new Error('SecurityError'); return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (this.failing) throw new Error('QuotaExceededError'); map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}

/** Install globals, with a document parsed from the real index.html. */
export function installDom() {
  const htmlUrl = new URL('../index.html', import.meta.url);
  const html = existsSync(htmlUrl) ? readFileSync(htmlUrl, 'utf8') : '';
  const page = new FakeElement('document');
  parseInto(page, html);
  const frames = [];
  const storage = makeStorage();
  const win = new FakeTarget();
  const doc = new FakeTarget();
  Object.assign(doc, {
    hidden: false, visibilityState: 'visible', body: page.querySelector('body') ?? page, documentElement: page.querySelector('html') ?? page,
    activeElement: page.querySelector('body') ?? page, fonts: { ready: Promise.resolve() },
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (t) => ({ textContent: t }),
    createDocumentFragment: () => new FakeElement('fragment'),
    getElementById: (id) => page.querySelector(`#${id}`),
    querySelector: (sel) => page.querySelector(sel),
    querySelectorAll: (sel) => page.querySelectorAll(sel),
  });
  Object.assign(win, {
    innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, document: doc, localStorage: storage,
    visualViewport: Object.assign(new FakeTarget(), { width: 390, height: 844, scale: 1 }),
    matchMedia: () => Object.assign(new FakeTarget(), { matches: false, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '', touchAction: 'none', overflowY: 'visible' }),
  });
  const raf = (fn) => { frames.push(fn); return frames.length; };
  win.requestAnimationFrame = raf;
  win.cancelAnimationFrame = () => {};
  const globals = {
    window: win, document: doc, localStorage: storage, requestAnimationFrame: raf, cancelAnimationFrame: () => {},
    devicePixelRatio: 3, innerWidth: 390, innerHeight: 844, matchMedia: win.matchMedia, visualViewport: win.visualViewport,
    getComputedStyle: win.getComputedStyle,
    addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win),
    Path2D: class { constructor() { for (const n of ['moveTo', 'lineTo', 'arc', 'rect', 'closePath', 'ellipse', 'roundRect', 'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'addPath']) this[n] = (...a) => finite(`Path2D.${n}`, a); } },
  };
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  return {
    win, doc, storage,
    /** Run the RAF callbacks queued so far, once, at time `ms`. */
    pump(ms) { const batch = frames.splice(0); for (const fn of batch) fn(ms); return batch.length; },
  };
}

let stamp = 0;
/** Dispatch with bubbling: element, document, window. */
export function fire(el, type, props = {}) {
  const event = {
    type, target: el, currentTarget: el, timeStamp: (stamp += 8), cancelable: true, defaultPrevented: false, stopped: false,
    button: 0, buttons: 1, isPrimary: true, pointerId: 1, pointerType: 'touch', repeat: false,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; },
    ...props,
  };
  const path = [];
  for (let n = el; n; n = n.parentElement) path.push(n);
  for (const node of new Set([...path, globalThis.document, globalThis.window])) {
    if (node && !event.stopped) node.deliver(type, event);
  }
  return event;
}

/** Press a key the way a browser does: the focused element gets it, and a button turns it into a click. */
export function pressKey(key) {
  const down = fire(document.activeElement, 'keydown', { key });
  const target = document.activeElement;
  const button = target.tagName === 'BUTTON' && target.visible;
  if (key === 'Enter' && button && !down.defaultPrevented) fire(target, 'click', { detail: 0 });
  const up = fire(document.activeElement, 'keyup', { key });
  if (key === ' ' && button && !down.defaultPrevented && !up.defaultPrevented && document.activeElement === target) fire(target, 'click', { detail: 0 });
}
