// Return in a paragraph's text in place, in Chrome: the browser puts the newline in, so the tab
// tests, which set the content themselves, can't see what it makes.
import assert from 'node:assert/strict';
import { browserTest, withBrowser, open, idOf, clickId, until } from './browser-lib.mjs';

const PAGE = 'switching.html';

// Edit the section's first paragraph with the caret at its end.
async function editParagraph(page, s) {
  await open(page, s, PAGE);
  const id = await idOf(page, 'section#story p');
  await clickId(page, id);
  await page.evaluate((i) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(`[data-hrv="${i}"]`));
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }, id);
  return id;
}
const scope = (page, id) => page.locator(`[data-hrv="${id}"]`);
const paragraphs = (page, id) => scope(page, id).locator('> p').allTextContents().then((all) => all.map((t) => t.trim()));
const split = (page, id) => until(() => page.locator(`div[data-hrv="${id}"]`).count(), 4000);

browserTest('Return adds a line that shows, the caret on it; Esc makes the lines paragraphs in a div', () =>
  withBrowser(async ({ page, s }) => {
    const id = await editParagraph(page, s);
    const before = await scope(page, id).boundingBox();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second line');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Third');
    const during = await scope(page, id).boundingBox();
    assert.ok(during.height > before.height * 1.8, `it grew: ${before.height} to ${during.height}`);
    await until(() => /<br>\s*Second line/.test(s.read(PAGE)), 4000);
    await page.keyboard.type(' line');
    await page.keyboard.press('Escape');
    await split(page, id);
    const made = await paragraphs(page, id);
    assert.equal(made.length, 3);
    assert.deepEqual(made.slice(1), ['Second line', 'Third line']);
    assert.match(s.read(PAGE), /<p[^>]*>Second line<\/p>\s*<p[^>]*>Third line<\/p>\s*<\/div>/);
  }));

browserTest('a line typed stays one through ⌘B on another word', () =>
  withBrowser(async ({ page, s }) => {
    const id = await editParagraph(page, s);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second line');
    await page.keyboard.press('Alt+Shift+ArrowLeft');
    await page.keyboard.press('Meta+b');
    await page.keyboard.press('Escape');
    await split(page, id);
    const made = await paragraphs(page, id);
    assert.equal(made.length, 2);
    assert.equal(made[1], 'Second line');
    assert.match(s.read(PAGE), /Second <strong[^>]*>line<\/strong>/);
  }));

for (const [key, name] of [['Meta+/', '⌘/'], ['Meta+Backslash', '⌘\\']]) {
  browserTest(`${name} on the keystroke completes the edit too`, () =>
    withBrowser(async ({ page, s }) => {
      const id = await editParagraph(page, s);
      await page.keyboard.press('Enter');
      await page.keyboard.type('Second line');
      await page.keyboard.press(key);
      await split(page, id);
      assert.equal((await paragraphs(page, id)).at(-1), 'Second line');
      if (key !== 'Meta+/') return;
      await until(async () => /\n\nSecond line$/.test(await page.locator('#hrv-in-page').inputValue()), 4000);
    }));
}

// Type a list at the end of the markdown in the page.
async function typeList(page) {
  await page.locator('#hrv-in-page').waitFor();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('\n* apples\n* pears', { delay: 15 });
}

browserTest('a list typed in one paragraph’s markdown is a list, hidden behind the field until the edit ends', () =>
  withBrowser(async ({ page, s }) => {
    const id = await editParagraph(page, s);
    await page.keyboard.press('Meta+/');
    await typeList(page);
    await until(() => /<li[^>]*>pears<\/li>/.test(s.read(PAGE)), 4000);
    const list = page.locator('section#story ul');
    await until(async () => (await list.count()) === 1 && (await list.locator('li').count()) === 2);
    assert.equal(await list.isVisible(), false, 'the field shows it already');
    await page.keyboard.press('Escape');
    await until(() => list.isVisible());
    assert.equal(await scope(page, id).isVisible(), true);
    assert.doesNotMatch(s.read(PAGE), /\* apples/);
  }));

browserTest('the text back in place after a list, edited, and the markdown again: the list stays', () =>
  withBrowser(async ({ page, s }) => {
    await editParagraph(page, s);
    await page.keyboard.press('Meta+/');
    await typeList(page);
    await until(() => /<li[^>]*>pears<\/li>/.test(s.read(PAGE)), 4000);
    await page.keyboard.press('Meta+/');
    await page.keyboard.type('Zed');
    await until(() => /Zed/.test(s.read(PAGE)), 4000);
    await page.keyboard.press('Meta+/');
    await until(async () => /Zed/.test(await page.locator('#hrv-in-page').inputValue()), 4000);
    await page.keyboard.type('Yak');
    await until(() => /ZedYak|YakZed/.test(s.read(PAGE)), 4000);
    await page.keyboard.press('Escape');
    assert.equal((s.read(PAGE).match(/<li[^>]*>pears<\/li>/g) || []).length, 1);
  }));
