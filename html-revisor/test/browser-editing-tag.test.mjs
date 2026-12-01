// The editing tag in Chrome: what it says, and that a person can read it.
import assert from 'node:assert/strict';
import { browserTest, withBrowser, open, idOf, clickId, look, focused } from './browser-lib.mjs';

const TAG = '#hrv-layer .hrv-editing';
const PENCIL = `${TAG} .hrv-to-directive`;

browserTest('a text scope open in edit mode wears a tag: Text, ⌘/ markdown, and ✎ ⌘\\ on one line, unclipped', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, 'section#story p');
    await clickId(page, id);
    await page.waitForSelector(`${TAG}[data-for="${id}"]:not([hidden])`);
    await page.waitForTimeout(50);   // the tag repositions on a frame
    const [tag, mode, key, pencil, icon] = await look(page,
      [TAG, `${TAG} .hrv-editing-mode`, `${TAG} .hrv-switch`, PENCIL, `${PENCIL} .hrv-icon`]);
    assert.ok(tag.visible && tag.inViewport, 'the tag shows');
    assert.equal(mode.text, 'Text');
    assert.equal(key.text, '⌘/ markdown');
    assert.equal(pencil.text, '⌘\\');
    assert.ok(icon.visible && icon.rect.width > 0, 'the pencil shows');
    for (const [name, part] of [['mode', mode], ['key', key], ['pencil', pencil]]) {
      assert.ok(part.visible, `${name} shows`);
      assert.equal(part.lines, 1, `${name} sits on one line: ${JSON.stringify(part.rect)}`);
      assert.ok(part.fits, `${name}'s text fits its box`);
      assert.ok(part.rect.x >= tag.rect.x && part.rect.right <= tag.rect.right + 0.5 &&
        part.rect.y >= tag.rect.y - 0.5 && part.rect.bottom <= tag.rect.bottom + 0.5, `${name} sits inside the tag, unclipped: ${JSON.stringify([part.rect, tag.rect])}`);
    }
    assert.ok(icon.rect.x >= pencil.rect.x && icon.rect.right <= pencil.rect.right + 0.5, 'the pencil inside its button');
    assert.equal(await page.locator(`#hrv-layer .hrv-marker[data-for="${id}"]`).count(), 0, 'no pencil marker beside the scope');
  }));

browserTest('a click on the tag\'s ✎ ⌘\\ is ⌘\\: directive mode, the box in sight, focus in the directive', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, 'section#story p');
    await clickId(page, id);
    await page.waitForSelector(`${PENCIL}:not([hidden])`);
    await page.waitForTimeout(50);
    await page.click(PENCIL);
    await page.waitForSelector('#hrv-layer .hrv-box:not(.hrv-tucked)');
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-hrv-mode')), 'directive');
    assert.equal(await focused(page), 'textarea.hrv-directive', 'focus in the directive');
    assert.equal(await page.locator(`[data-hrv="${id}"][contenteditable]`).count(), 0, 'the text leaves place');
  }));
