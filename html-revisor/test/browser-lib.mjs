// The browser: client.js in Jess's installed Google Chrome, headless, driven by playwright-core,
// against a real server on a copy of the fixtures. For what the tab (client-lib.mjs) can't see:
// layout, paint, real focus, contenteditable, and real keys. A test here checks what a person
// sees: an element shows, its text fits, focus is where the next key goes.
//
// No Chrome, or no playwright-core (deploy's copy in iterate-on-docs has no node_modules), and
// each test skips with the reason.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/Applications/Google Chrome.app';

async function loadPlaywright() {
  if (process.platform === 'darwin' && !fs.existsSync(CHROME)) return { why: `no Google Chrome at ${CHROME}` };
  try {
    return { chromium: (await import('playwright-core')).chromium };
  } catch {
    return { why: 'no playwright-core: run npm install' };
  }
}
const loaded = await loadPlaywright();

// One Chrome for the file, launched on the first test and closed after the last.
let browserP = null;
function browser() {
  browserP ??= loaded.chromium.launch({ channel: 'chrome', headless: true });
  return browserP;
}
after(async () => { if (browserP) await (await browserP).close(); });

// test(), but skipped with the reason when there is no Chrome to drive.
export function browserTest(name, fn) {
  if (loaded.why) return test(name, { skip: loaded.why }, () => {});
  return test(name, fn);
}

// A server on a fresh copy of the fixtures (GET rewrites a page in place), and a page in Chrome.
// fn gets { page, s }; s.read(name) reads the copy. extra: { name: path } adds files to the copy.
// A failing test saves a screenshot to a temp dir and prints its path.
export async function withBrowser(fn, { extra = {}, viewport = { width: 1100, height: 800 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-browser-'));
  fs.cpSync(path.join(here, 'fixtures'), dir, { recursive: true });
  for (const [name, from] of Object.entries(extra)) fs.copyFileSync(from, path.join(dir, name));
  const server = createServer({ root: dir, author: '@AI' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const log = console.log;
  console.log = () => {};   // the server's Announcements
  const context = await (await browser()).newContext({ viewport });
  const page = await context.newPage();
  const s = { dir, base, read: (name) => fs.readFileSync(path.join(dir, name), 'utf8') };
  try {
    await fn({ page, s });
  } catch (err) {
    const shot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-shot-')), 'failure.png');
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    process.stderr.write(`browser test failed; screenshot: ${shot}\n`);
    throw err;
  } finally {
    console.log = log;
    await context.close();
    await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Open a page and wait for the client's layer. A page opens in directive mode; the browser
// files test editing, so open switches to edit mode (m) unless { mode: 'directive' }.
export async function open(page, s, name, { mode = 'edit' } = {}) {
  await page.goto(`${s.base}/${name}`);
  await page.waitForSelector('#hrv-layer .hrv-docket');
  if (mode === 'edit') await page.keyboard.press('m');
}

// The element's ID in the served page, found by a selector.
export const idOf = (page, selector) => page.locator(selector).first().getAttribute('data-hrv');

// Click an element by its ID, at a point inside its text: the middle of its first line.
export async function clickId(page, id) {
  const el = page.locator(`[data-hrv="${id}"]`);
  const box = await el.boundingBox();
  if (!box) throw new Error(`[data-hrv="${id}"] has no box to click`);
  await page.mouse.click(box.x + Math.min(box.width / 2, 40), box.y + Math.min(box.height / 2, 10));
}

// What a person would see of an element: its box, whether it shows, and whether its text fits.
// selector is a CSS selector, the first match; given an array, it measures each in the same
// frame, so a tag that moves between two looks can't tear them apart.
export function look(page, selector) {
  return page.evaluate((sels) => [].concat(sels).map((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    let hidden = false;
    for (let a = el; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) hidden = true;
    }
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right },
      visible: !hidden && r.width > 0 && r.height > 0,
      inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
      fits: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1,
      lines: Math.round(r.height / lh),
      text: el.textContent,
      value: 'value' in el ? el.value : undefined,
      background: cs.backgroundColor,
      focused: document.activeElement === el,
    };
  }), selector).then((all) => (Array.isArray(selector) ? all : all[0]));
}

// The selector of the focused element, as far as a test needs it: its data-hrv, its id, or its
// tag and class.
export const focused = (page) => page.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'body';
  if (a.getAttribute('data-hrv')) return `[data-hrv="${a.getAttribute('data-hrv')}"]`;
  return a.id ? '#' + a.id : a.localName + (a.className ? '.' + a.className.split(' ')[0] : '');
});

// Whether a region of the page holds paint beyond one flat color: a blank region is one color.
export async function painted(page, rect) {
  const shot = await page.screenshot({ clip: { x: rect.x, y: rect.y, width: Math.max(1, rect.width), height: Math.max(1, rect.height) } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const colors = new Set();
    for (let i = 0; i < d.length && colors.size < 3; i += 4) colors.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
    return colors.size > 1;
  }, shot.toString('base64'));
}

export async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${check}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
