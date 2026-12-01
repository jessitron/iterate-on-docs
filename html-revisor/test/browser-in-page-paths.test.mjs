// Every way to put a section's markdown in the page, in Chrome: the field shows, painted, with
// the markdown in it and focus in it, and the page around it holds still. Jess saw the switch to
// markdown go blank once on a section holding a heading and paragraphs; these are the paths
// she could have taken.
import assert from 'node:assert/strict';
import { browserTest, withBrowser, open, idOf, clickId, look, focused, painted, until } from './browser-lib.mjs';

const FIELD = 'textarea#hrv-in-page';
const sel = (id) => `[data-hrv="${id}"]`;
const SECTION = 'section#story';

async function fieldShows(page, id, starts) {
  await until(() => page.locator(FIELD).count(), 2000).catch(() => {});
  const [f, el] = await look(page, [FIELD, sel(id)]);
  assert.ok(f, 'the markdown field is in the page');
  assert.ok(f.visible && f.inViewport, `the field shows: ${JSON.stringify(f.rect)}`);
  assert.ok(f.rect.height >= 20, `the field has height: ${f.rect.height}`);
  assert.ok(f.value.startsWith(starts), `the field holds the markdown: ${JSON.stringify(f.value.slice(0, 60))}`);
  assert.equal(el.visible, false, 'the element hides');
  assert.ok(await painted(page, f.rect), 'the field is painted, not blank');
  assert.equal(await focused(page), '#hrv-in-page', 'focus is in the field');
  return f;
}

// Where the heading after the section sits: the page below moves only as the field grows.
const below = (page) => look(page, 'section.part:nth-of-type(2) h2');

// Click inside the section's padding, on no child.
async function clickSection(page, id) {
  const box = await page.locator(sel(id)).boundingBox();
  await page.mouse.click(box.x + 4, box.y + 4);
}

browserTest('edit mode: a click on a paragraph, ⌘> to the section, ⌘/', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, SECTION);
    await clickId(page, await idOf(page, `${SECTION} p`));
    await page.keyboard.press('Meta+Shift+Period');
    await until(() => page.evaluate(() => document.querySelector('#hrv-layer .hrv-editing')?.getAttribute('data-for')).then((f) => f === id));
    if (!(await page.locator(FIELD).count())) await page.keyboard.press('Meta+/');
    await fieldShows(page, id, '## A section');
  }));

browserTest('edit mode: a click on the section puts its markdown in the page, and the page below holds', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, SECTION);
    const [was, sectionWas] = await look(page, ['section.part:nth-of-type(2) h2', sel(id)]);
    await clickSection(page, id);
    const f = await fieldShows(page, id, '## A section');
    assert.ok(Math.abs(f.rect.y - sectionWas.rect.y) <= 4, `the field sits where the section was: ${f.rect.y} vs ${sectionWas.rect.y}`);
    const now = await below(page);
    assert.ok(Math.abs(now.rect.y - was.rect.y) <= f.rect.height - sectionWas.rect.height + 4 && now.rect.y >= was.rect.y - 4,
      `the page below moves no more than the field grew: ${was.rect.y} → ${now.rect.y}`);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(FIELD).count(), 0, 'Esc ends the edit');
    assert.ok((await look(page, sel(id))).visible, 'the section shows again');
  }));

browserTest('directive mode: a click on the section, ⌘\\ to edit mode', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html', { mode: 'directive' });
    const id = await idOf(page, SECTION);
    await clickSection(page, id);
    await page.waitForSelector('#hrv-layer .hrv-box');
    await page.keyboard.press('Meta+Backslash');
    await fieldShows(page, id, '## A section');
  }));

browserTest('edit mode: a click on the section\'s paragraph, the tag\'s key, then ⌘>', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, `${SECTION} p`);
    await clickId(page, id);
    await page.waitForSelector('#hrv-layer .hrv-editing .hrv-switch:not([hidden])');
    await page.click('#hrv-layer .hrv-editing .hrv-switch');
    await fieldShows(page, id, 'Its first paragraph');
    await page.keyboard.press('Meta+Shift+Period');
    await fieldShows(page, await idOf(page, SECTION), '## A section');
  }));

browserTest('edit mode: a paragraph, ⌘/ twice fast, then once more: the markdown shows', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, `${SECTION} p`);
    await clickId(page, id);
    await page.keyboard.press('Meta+/');
    await page.keyboard.press('Meta+/');
    await until(() => page.evaluate((s) => document.querySelector(s).getAttribute('contenteditable') === 'plaintext-only', sel(id)));
    assert.ok((await look(page, sel(id))).visible, 'back in text, the paragraph shows');
    await page.keyboard.press('Meta+/');
    await fieldShows(page, id, 'Its first paragraph');
  }));
