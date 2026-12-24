// A page with hotkeys of its own, in Chrome: a key the page takes does the page's thing and
// nothing of the tool's, wherever the page listens. In Chrome because the test tab runs no page
// scripts and can't scroll.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browserTest, withBrowser, open } from './browser-lib.mjs';

// A directive at the top, and a page that listens for one key, on the window or the document.
const html = (on, key) => `<!DOCTYPE html>
<html><head><title>Keys</title></head><body>
<p id="top"><!-- @AI: look here -->The top.</p>
<div style="height:3000px"></div>
<p id="low">Down here.</p>
<div style="height:3000px"></div>
<script>
window.heard = 0;
${on}.addEventListener('keydown', function (e) {
  if (e.key === '${key}') { e.preventDefault(); window.heard++; }
});
</script>
</body></html>
`;

async function withPage(on, key, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-keys-'));
  const file = path.join(dir, 'keys.html');
  fs.writeFileSync(file, html(on, key));
  try {
    await withBrowser(async ({ page, s }) => {
      await open(page, s, 'keys.html', { mode: 'directive' });   // edit mode would press m
      await page.evaluate(() => document.querySelector('#low').scrollIntoView({ block: 'center' }));
      await fn(page);
    }, { extra: { 'keys.html': file } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const look = (page) => page.evaluate(() => ({
  y: Math.round(scrollY), heard: window.heard, mode: document.documentElement.getAttribute('data-hrv-mode'),
}));

for (const on of ['window', 'document']) {
  browserTest(`page keys: the page's own d, on the ${on}, doesn't step to a directive`, () =>
    withPage(on, 'd', async (page) => {
      const before = await look(page);
      await page.keyboard.press('d');
      await page.waitForTimeout(600);   // a smooth scroll would be under way
      const after = await look(page);
      assert.equal(after.heard, 1, 'the page heard it');
      assert.equal(after.y, before.y, 'the page stays where it was');
    }));
}

browserTest('page keys: the page\'s own m doesn\'t switch the mode', () =>
  withPage('window', 'm', async (page) => {
    const before = await look(page);
    await page.keyboard.press('m');
    const after = await look(page);
    assert.equal(after.heard, 1);
    assert.equal(after.mode, before.mode);
  }));

browserTest('page keys: d still steps to a directive when the page takes some other key', () =>
  withPage('window', 'x', async (page) => {
    const before = await look(page);
    await page.keyboard.press('d');
    await page.waitForFunction((y) => scrollY < y - 1000, before.y, { timeout: 5000 });
  }));
