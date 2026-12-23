// ⌘/ in Chrome: a scope's text in place and its markdown in the page, and the switch between
// them, as a person sees it. Which scopes switch is a rule the domain holds (scopes.test.mjs);
// these check what needs layout, paint, and focus.
import assert from 'node:assert/strict';
import { browserTest, withBrowser, open, idOf, clickId, look, focused, painted, until } from './browser-lib.mjs';

const FIELD = 'textarea#hrv-in-page';
const sel = (id) => `[data-hrv="${id}"]`;

// The field stands where the element was, and a person can see and type in it.
async function fieldShows(page, markdown) {
  const f = await look(page, FIELD);
  assert.ok(f, 'the markdown field is in the page');
  assert.ok(f.visible && f.inViewport, `the field shows: ${JSON.stringify(f)}`);
  assert.ok(f.rect.height >= 10, `the field has height: ${f.rect.height}`);
  if (markdown !== undefined) assert.equal(f.value, markdown);
  assert.ok(f.value.trim(), 'the field holds the markdown');
  assert.equal(await focused(page), '#hrv-in-page', 'focus is in the field');
  assert.ok(await painted(page, f.rect), 'the field is painted, not blank');
  return f;
}

// The text edits in place: the element shows, contenteditable, and focus is in it. In directive
// mode a click gives focus to the directive.
async function textInPlace(page, id, focus = sel(id)) {
  await until(() => page.evaluate((s) => document.querySelector(s)?.getAttribute('contenteditable') === 'plaintext-only', sel(id)));
  const el = await look(page, sel(id));
  assert.ok(el.visible, 'the element shows');
  assert.equal(await page.locator(FIELD).count(), 0, 'no field in the page');
  assert.equal(await focused(page), focus, 'focus is where the next key goes');
}

// Directive mode edits nothing: there the click opens the box, and ⌘\ to edit mode puts the
// text in place.
for (const mode of ['edit', 'directive']) {
  browserTest(`a cell holding code switches to its markdown and back with ⌘/, in edit mode${mode === 'directive' ? ' reached by ⌘\\ from directive mode' : ''}, and the table keeps its rows`, () =>
    withBrowser(async ({ page, s }) => {
      await open(page, s, 'switching.html', { mode });
      const id = await idOf(page, 'td#rich');
      const table = await look(page, 'table');
      const after = await look(page, 'section.part:nth-of-type(2) > p:last-of-type');
      await clickId(page, id);
      if (mode === 'directive') {
        await page.waitForSelector('#hrv-layer .hrv-box:not(.hrv-tucked)');
        assert.equal(await focused(page), 'textarea.hrv-directive', 'directive mode: focus in the directive');
        assert.equal(await page.locator(`${sel(id)}[contenteditable]`).count(), 0, 'directive mode: the text is not in place');
        await page.keyboard.press('Meta+Backslash');
      }
      await textInPlace(page, id);
      const cell = await look(page, sel(id));
      await page.keyboard.press('Meta+/');
      const f = await fieldShows(page, 'One whose text edits in place: a `p` or a `td`, holding phrasing alone.');
      assert.ok(await page.evaluate((s) => !!document.querySelector(s).closest('td'), FIELD), 'the field sits in the cell');
      assert.ok(f.rect.x >= cell.rect.x && f.rect.right <= cell.rect.right + 1, `the field sits where the cell was: ${JSON.stringify([f.rect, cell.rect])}`);
      // The cell keeps its column, and the text its inset: the field fills the cell and wears its padding.
      const standIn = await look(page, '#hrv-stand-in');
      for (const k of ['x', 'width']) assert.ok(Math.abs(standIn.rect[k] - cell.rect[k]) <= 1, `the cell keeps its ${k}: ${cell.rect[k]} → ${standIn.rect[k]}`);
      assert.ok(Math.abs(f.rect.x - (cell.rect.x + 1)) <= 1, `the field fills the cell to its border: ${f.rect.x} vs ${cell.rect.x}`);
      const pads = await page.evaluate(({ c, fld }) => [c, fld].map((s) => getComputedStyle(document.querySelector(s)).paddingLeft), { c: sel(id), fld: FIELD });
      assert.equal(pads[1], pads[0], 'the field wears the cell\'s padding');
      const table2 = await look(page, 'table');
      assert.ok(Math.abs(table2.rect.width - table.rect.width) <= 4, `the table keeps its width: ${table.rect.width} → ${table2.rect.width}`);
      const after2 = await look(page, 'section.part:nth-of-type(2) > p:last-of-type');
      assert.ok(Math.abs(after2.rect.y - after.rect.y) <= 30, `the page below moves little: ${after.rect.y} → ${after2.rect.y}`);
      const tag = await look(page, '#hrv-layer .hrv-editing-mode');
      assert.equal(tag.text, 'Markdown');

      await page.keyboard.press('Meta+ArrowDown');   // the end of the markdown; End scrolls the page on a Mac
      await page.keyboard.type(' **More.**');
      const saved = new RegExp(`<td data-hrv="${id}"[^>]*>\\s*One whose[^<]*<code[^>]*>p</code>[^]*?alone\\. <strong[^>]*>More\\.</strong>\\s*</td>`);
      await until(() => saved.test(s.read('switching.html')), 4000).catch(() => {
        assert.match(s.read('switching.html').match(/<td[^>]*id="rich"[^]*?<\/td>/)[0], saved, 'the save went to the cell');
      });

      await page.keyboard.press('Meta+/');
      await textInPlace(page, id);
      assert.match(await page.locator(sel(id)).innerText(), /More\./, 'the cell shows the save');
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate((s) => document.querySelector(s).hasAttribute('contenteditable'), sel(id)), false, 'Esc ends the edit');
    }));
}

// The formatter breaks a long paragraph or cell onto lines of its own, indented. Chrome edits a
// contenteditable element with white-space: pre-wrap, and those breaks would show.
for (const [what, selector] of [['a long paragraph', 'p#long'], ['a long cell', 'td#rich']]) {
  browserTest(`${what} keeps its size and place when its text goes in place`, () =>
    withBrowser(async ({ page, s }) => {
      await open(page, s, 'switching.html');
      const id = await idOf(page, selector);
      const before = await look(page, sel(id));
      await clickId(page, id);
      await textInPlace(page, id);
      const now = await look(page, sel(id));
      for (const k of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(now.rect[k] - before.rect[k]) <= 2, `its ${k} holds: ${JSON.stringify([before.rect, now.rect])}`);
      }
    }));
}

// A heading's markdown is its text, so the field and the text in place would look alike but
// for the tag. The field wears a tint of its own.
browserTest('a plain heading looks different with its markdown in the page than with its text in place', () =>
  withBrowser(async ({ page, s }) => {
    await open(page, s, 'switching.html');
    const id = await idOf(page, 'section.part:nth-of-type(2) h2');
    await clickId(page, id);
    await textInPlace(page, id);
    const text = await look(page, sel(id));
    await page.keyboard.press('Meta+/');
    const f = await fieldShows(page, 'A table');
    assert.notEqual(f.background, text.background, `the field's background differs from the text's: ${f.background}`);
    assert.notEqual(f.background, 'rgba(0, 0, 0, 0)', 'the field is tinted');
  }));
