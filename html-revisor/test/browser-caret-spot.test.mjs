// The caret keeps its place in Chrome: a click that opens markdown in the page puts it at the
// words clicked, and ⌘/ keeps it at the words it was at. client-caret-spot.test.mjs has the
// table of texts; here are real clicks, real carets, and saves that answer late.
import assert from 'node:assert/strict';
import { browserTest, withBrowser, open, idOf, until } from './browser-lib.mjs';

const FIELD = 'textarea#hrv-in-page';
const sel = (id) => `[data-hrv="${id}"]`;

// Click just before a word the element shows.
async function clickBefore(page, selector, word) {
  const at = await page.evaluate(([q, w]) => {
    const walker = document.createTreeWalker(document.querySelector(q), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf(w);
      if (i < 0) continue;
      n.parentElement.scrollIntoView({ block: 'nearest' });
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + 1);
      const r = range.getBoundingClientRect();
      return { x: r.left + 1, y: r.top + r.height / 2 };
    }
    return null;
  }, [selector, word]);
  await page.mouse.click(at.x, at.y);
}

// The text with | at the caret, in the field or the text in place.
const inField = (page) => page.evaluate((q) => {
  const f = document.querySelector(q);
  return f && document.activeElement === f ? `${f.value.slice(0, f.selectionStart)}|${f.value.slice(f.selectionEnd)}` : null;
}, FIELD);
const inText = (page, id) => page.evaluate((q) => {
  const el = document.querySelector(q), s = getSelection();
  if (!el?.isContentEditable || !el.contains(s.focusNode)) return null;
  const before = document.createRange();
  before.setStart(el, 0);
  before.setEnd(s.focusNode, s.focusOffset);
  return `${before}|${el.textContent.slice(String(before).length)}`;
}, sel(id));

// Hold each PUT's answer, so ⌘/ comes before it.
const slowSaves = (page) => page.route('**/*', async (route) => {
  if (route.request().method() !== 'PUT') return route.continue();
  const response = await route.fetch();
  await new Promise((r) => setTimeout(r, 300));
  await route.fulfill({ response });
});

browserTest('⌘/ keeps the caret at the word it was at, to markdown and back', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, '#story p');
    await clickBefore(page, sel(id), 'words');
    await page.keyboard.press('Meta+/');
    assert.equal(await inField(page), 'Its first paragraph, with **bold** |words in it.');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Meta+/');
    assert.equal(await inText(page, id), 'Its first paragraph, with bold w|ords in it.');
    await page.click('#hrv-layer .hrv-editing button:has-text("markdown")');
    assert.equal(await inField(page), 'Its first paragraph, with **bold** w|ords in it.', 'a click on the tag\'s key does the same');
  }));

browserTest('⌘/ right after typing keeps the caret at the typed word, once the save answers', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    await slowSaves(page);
    const id = await idOf(page, '#story p');
    await clickBefore(page, sel(id), 'words');
    await page.keyboard.type('new ');
    await page.keyboard.press('Meta+/');
    await until(async () => (await inField(page)) === 'Its first paragraph, with **bold** new |words in it.');
    await page.keyboard.type('er ');
    await page.keyboard.press('Meta+/');
    await until(async () => (await inText(page, id)) === 'Its first paragraph, with bold new er |words in it.');
  }));

browserTest('a click on a scope that holds blocks opens its markdown with the caret at the words clicked', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    await clickBefore(page, 'ul > li', 'with a list');
    assert.equal(await inField(page), 'An item |with a list\n- inside');
  }));

browserTest('a click below an open field lands at the word clicked, though closing the field moves the page', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, '#long');
    await clickBefore(page, '#story p', 'words');
    await page.keyboard.press('Meta+/');
    await page.keyboard.type('\n\n\n\n\n\n');
    await clickBefore(page, sel(id), 'breaks it');
    assert.match(await inText(page, id), /formatter \|breaks it/);
  }));

browserTest('directive mode: ⌘\\ to edit mode puts the caret where the click that opened the box landed', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html', { mode: 'directive' });
    const id = await idOf(page, '#story p');
    await clickBefore(page, sel(id), 'words');
    await page.keyboard.type('a directive');
    await page.keyboard.press('Meta+Backslash');
    assert.equal(await inText(page, id), 'Its first paragraph, with bold |words in it.');
    // Back and forth: the caret is where you left it, not where you first clicked.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Meta+Backslash');
    await page.keyboard.press('Meta+Backslash');
    assert.equal(await inText(page, id), 'Its first paragraph, with bold w|ords in it.');
    // A box opened by a click on another element has a spot of its own.
    await page.keyboard.press('Escape');
    await page.keyboard.press('m');
    await clickBefore(page, 'ul > li', 'with a list');
    await page.keyboard.press('Meta+Backslash');
    assert.equal(await inField(page), 'An item |with a list\n- inside', 'markdown in the page too');
  }));
