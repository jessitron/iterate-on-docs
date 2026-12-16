// The tab: client.js run in a page made of linkedom, against a real server on a copy of the
// fixtures. No browser: the tab has no layout, so a test checks what the box, the markers, and
// the docket say and what reaches the file, not where anything sits.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parseHTML } from '../vendor/linkedom.mjs';
import './dom-inspect.mjs';   // a failing assert on a node prints one line, not the tree
import { createServer } from '../server.mjs';
import { agentEdit as agentChange } from './acceptance-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientSource = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');
export const FAST = 10;   // how much faster the tab's timers run than a browser's

// The agent's change through the server, as change.mjs makes it, on the innermost element of
// page.html that holds from (a string or a regex). Only such a change wears a mark; an edit to
// the file, s.write, wears none.
export async function agentEdit(s, from, to) {
  const { document } = parseHTML(s.read('page.html'));
  const holds = (el) => (typeof from === 'string' ? el.outerHTML.includes(from) : from.test(el.outerHTML));
  const holder = [...document.querySelectorAll('[data-hrv]')].filter(holds).at(-1);
  await agentChange(`${s.base}/page.html`, holder.getAttribute('data-hrv'), from, to);
}

// A server on a fresh copy of the fixtures, in this process. s.down = true makes the tab's
// fetches fail as a browser's do when the server is stopped. Replies are on unless
// { replies: false }: most tests here are of the thread. { telemetry: true } has the tab record
// spans, which tab.spans() reads.
export async function withServer(fn, { replies = true, telemetry = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-client-'));
  fs.cpSync(path.join(here, 'fixtures'), dir, { recursive: true });
  const server = createServer({ root: dir, author: '@AI', replies, telemetry });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const log = console.log;
  const lines = [];
  console.log = (line) => lines.push(String(line));   // the server's lines: Announcements and conflicts
  try {
    await fn({
      dir, base, down: false,
      announcements: () => lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)),
      read: (name) => fs.readFileSync(path.join(dir, name), 'utf8'),
      write: (name, text) => fs.writeFileSync(path.join(dir, name), text),
    });
  } finally {
    console.log = log;
    // Close the sockets too: one a PUT used just before the end otherwise holds close() for 3 s.
    await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// An EventSource over fetch: the tab hears the server's live notices.
function eventSourceFor(base, streams) {
  return class {
    constructor(url) {
      this.listeners = {};
      this.abort = new AbortController();
      streams.push(this);
      fetch(base + url, { headers: { Accept: 'text/event-stream' }, signal: this.abort.signal }).then(async (res) => {
        let buffer = '';
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk;
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const event = block.match(/^event: (.*)$/m)?.[1];
            const data = block.match(/^data: (.*)$/m)?.[1];
            if (event) this.heard = true;   // the server's first event says it has the stream
            (this.listeners[event] ?? []).forEach((f) => f({ data }));
          }
        }
      }).catch(() => {});
    }
    addEventListener(type, f) { (this.listeners[type] ??= []).push(f); }
    close() { this.abort.abort(); }
  };
}

// Open a page in a tab: GET it, parse it, and run client.js on it. The tab's fetches go to the
// server; its localStorage is a Map that a second tab can share. A page opens in directive
// mode, where most tests here open a box with a click; { mode: 'edit' } switches (m).
export async function openTab(s, name, { storage = new Map(), mode = 'directive' } = {}) {
  const html = await (await fetch(`${s.base}/${name}`)).text();
  const window = parseHTML(html);
  const { document } = window;
  // What linkedom leaves out, that the client calls.
  const proto = window.HTMLElement.prototype;
  const scrolled = [];
  proto.scrollIntoView = function () { scrolled.push(this); };
  proto.setSelectionRange ??= function () {};
  proto.select ??= function () {};
  // Focus, as a browser keeps it: only a focusable element takes it, the one it leaves hears
  // blur, and a focused element taken out of the page leaves it on the body.
  let focused = null;
  proto.focus = function () {
    if (focused === this || !this.matches('a[href], button, input, select, textarea, [tabindex], [contenteditable]')) return;
    const was = focused;
    focused = null;
    was?.dispatchEvent(new window.Event('blur'));
    focused = this;
    this.dispatchEvent(new window.Event('focus'));
  };
  Object.defineProperty(document, 'activeElement', { get: () => (focused?.isConnected ? focused : document.body) });
  document.execCommand = () => false;
  // A selection, as a browser keeps one: one range, its ends a node and an offset. linkedom's
  // Range has no ends, so the tab gives it some, once: tabs share linkedom's prototype.
  const Range = document.createRange().constructor.prototype;
  const selectContents = Range.selectNodeContents;
  if (!Range.setStart) Object.assign(Range, {
    setStart(node, offset) { Object.assign(this, { startContainer: node, startOffset: offset }); },
    setEnd(node, offset) { Object.assign(this, { endContainer: node, endOffset: offset }); },
    collapse(toStart) {
      if (toStart) this.setEnd(this.startContainer, this.startOffset);
      else this.setStart(this.endContainer, this.endOffset);
    },
    selectNodeContents(node) {
      selectContents.call(this, node);
      this.setStart(node, 0);
      this.setEnd(node, node.nodeType === 3 ? node.data.length : node.childNodes.length);
    },
  });
  if (!('collapsed' in Range)) Object.defineProperty(Range, 'collapsed', {
    get() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; },
  });
  let range = null;
  window.getSelection = () => ({
    get rangeCount() { return range ? 1 : 0; },
    getRangeAt: () => range,
    removeAllRanges() { range = null; },
    addRange(r) { range = r; },
  });
  Object.assign(window.Node, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 });
  const streams = [];
  const beacons = [];
  const timers = new Set();
  // A plain object: setting href records where the tab went, and the tab stays where it is.
  const location = { pathname: '/' + name, origin: s.base, href: `${s.base}/${name}` };
  Object.defineProperty(document, 'baseURI', { get: () => location.href });
  const context = {
    window, document, Node: window.Node, Element: window.Element, Event: window.Event,
    location,
    URL,
    navigator: { platform: 'MacIntel', sendBeacon: (url, blob) => { beacons.push(blob); return true; } },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (f) => setTimeout(f, 0),
    // Chrome's words when nothing answers.
    fetch: (url, options) => (s.down ? Promise.reject(new TypeError('Failed to fetch')) : fetch(s.base + url, options)),
    EventSource: eventSourceFor(s.base, streams),
    // The tab's clock runs fast: its waits (the 400 ms save, the 2 s green ring) take a tenth.
    setTimeout: (f, ms) => { const t = setTimeout(() => { timers.delete(t); f(); }, (ms ?? 0) / FAST); timers.add(t); return t; },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    crypto, performance, Blob, Uint8Array, JSON,
  };
  Object.assign(window, { scrollX: 0, scrollY: 0, innerHeight: 800, EventSource: context.EventSource });
  vm.createContext(context);
  vm.runInContext(clientSource, context);
  const layer = document.getElementById('hrv-layer');
  const el = (selector) => document.querySelector(selector);
  const tab = {
    window, document, layer, el, location,
    context,   // the script's globals: a test can stand in its own getComputedStyle
    // The element the docket last stepped to: its tag. No layout, so no tip shows.
    steppedTo: () => scrolled.at(-1)?.localName,
    steps: () => scrolled.length,
    idOf: (selector) => el(selector).getAttribute('data-hrv'),
    box: () => layer.querySelector('.hrv-box:not(.hrv-tucked)'),   // in sight
    tucked: () => layer.querySelector('.hrv-box.hrv-tucked'),       // open out of sight, in edit mode
    field: () => layer.querySelector('.hrv-box textarea.hrv-directive'),
    // The open box's markdown field, in the page, where it edits: ⌘/ puts it there when it
    // isn't. Null with no box open, or when the scope's markdown can't stand in the page.
    // Directive mode edits nothing, so in directive mode ⌘\ switches to edit mode first, and
    // the box tucks; the tab is in edit mode after.
    content() {
      let box = layer.querySelector('.hrv-box');
      if (!box) return null;
      if (tab.mode() === 'directive mode') {
        tab.key('\\', { metaKey: true });
        box = layer.querySelector('.hrv-box');
      }
      if (!document.getElementById('hrv-in-page')) tab.key('/', { metaKey: true }, box);
      return document.getElementById('hrv-in-page');
    },
    marker: (selector) => layer.querySelector(`.hrv-marker[data-for="${tab.idOf(selector)}"]`),
    turns: () => [...layer.querySelectorAll('.hrv-box .hrv-turn')].map((t) => [t.querySelector('.hrv-who').textContent, t.querySelector('.hrv-says').textContent]),
    docket: () => layer.querySelector('.hrv-docket'),
    count: () => layer.querySelector('.hrv-docket .hrv-count').textContent,
    mode: () => layer.querySelector('.hrv-docket .hrv-mode').textContent,
    // A key pressed with nothing focused, as the page hears it; whether the tool took it.
    key(key, init = {}, target = document.body) {
      const e = new window.Event('keydown', { bubbles: true, cancelable: true });
      Object.assign(e, { key }, init);
      target.dispatchEvent(e);
      return e.defaultPrevented;
    },
    message: () => layer.querySelector('.hrv-docket-msg').textContent,
    hint: () => layer.querySelector('.hrv-box .hrv-hint').textContent,   // the box's footer
    label: () => layer.querySelector('.hrv-box textarea.hrv-directive').previousElementSibling.firstChild.textContent,
    click(node) { node.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })); },
    open(selector) { tab.click(el(selector)); },
    // The box open on this element, tucked, with the element in its editing state: a click in
    // directive mode, then ⌘\ to edit mode. Unlike a click in edit mode, it edits the element
    // itself and not the text scope around it. The tab is in edit mode after; the box's
    // buttons and field are in the tab's reach though it is out of sight. A click on the
    // element the box is already on switches to edit mode itself.
    edit(selector) {
      if (tab.mode() === 'edit mode') tab.key('\\', { metaKey: true });
      tab.open(selector);
      if (tab.mode() === 'directive mode') tab.key('\\', { metaKey: true });
    },
    type(text, field = tab.field()) {
      field.value = text;
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    // Select from one text offset to another, as a drag would; end defaults to a caret.
    select(startNode, startOffset, endNode = startNode, endOffset = startOffset) {
      const r = document.createRange();
      r.setStart(startNode, startOffset);
      r.setEnd(endNode, endOffset);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(r);
    },
    // The selected text, as the tab's range holds it.
    selected() {
      const r = window.getSelection().getRangeAt(0);
      if (!r || r.startContainer.nodeType !== 3 || r.endContainer.nodeType !== 3) return null;
      if (r.startContainer === r.endContainer) return r.startContainer.data.slice(r.startOffset, r.endOffset);
      return r.startContainer.data.slice(r.startOffset) + '…' + r.endContainer.data.slice(0, r.endOffset);
    },
    // A button in the box, or on the editing tag (Revert).
    button(text) { return [...layer.querySelectorAll('.hrv-box button, .hrv-editing button')].find((b) => b.textContent === text); },
    done() { tab.click(tab.button('Done')); },
    // The spans the tab has posted so far, oldest batch first.
    spans: async () => (await Promise.all(beacons.map((b) => b.text()))).flatMap((body) => JSON.parse(body)),
    connected: () => until(() => streams.some((e) => e.heard)),
    // The tab stops hearing live notices, as when one is on its way while the tab saves.
    deafen() { streams.forEach((e) => e.close()); },
    close() { streams.forEach((e) => e.close()); timers.forEach((t) => clearTimeout(t)); },
  };
  await tab.connected();
  if (mode === 'edit') tab.key('m');
  return tab;
}

// Make the server's root a repository and commit everything in it, as it stands: Revert's ground.
export function commitAll(dir) {
  const run = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'ignore' });
  run('init', '-q');
  run('add', '.');
  run('commit', '-q', '-m', 'turn');
}

// ms is how long to wait. A message there would make the wait endless, so it is refused.
export async function until(check, ms = 3000) {
  if (typeof ms !== 'number') throw new TypeError(`until waits ms, not ${JSON.stringify(ms)}`);
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${check}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// The agent's reply, as reply.mjs sends it. The thread base comes from a stale try's answer,
// as an agent that read the Announcement late would get it.
export async function reply(s, name, id, text) {
  const put = (thread) => fetch(`${s.base}/${name}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, thread, reply: text }),
  }).then((res) => res.json());
  const stale = await put('none');
  const landed = await put(stale.thread);
  assert.ok(landed.ok, JSON.stringify(landed));
  return landed;
}
