// Where the caret goes when the text under it changes from what the page shows to its markdown,
// or back: client.js's offsetIn, on made-up texts. browser-caret-spot.test.mjs clicks and types.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab } from './client-lib.mjs';

// The page's text and its markdown, the caret written as | in each.
const CASES = [
  ['a word past bold', 'Some bold wo|rds here.', 'Some **bold** wo|rds here.'],
  ['a word in bold', 'Some bo|ld words here.', 'Some **bo|ld** words here.'],
  ['a word that repeats', 'the cat and the d|og and the cat', '**the** cat and the d|og and the cat'],
  ['a word its own link address holds', 'Read the docs. The do|cs help.', 'Read the [docs](docs/docs.html "docs"). The do|cs help.'],
  ['a word its own tag holds', 'A no|te here', 'A <span class="note">no|te</span> here'],
  ['a word an image\'s alt text holds', 'A pi|c here', '![pic](pic.svg) A pi|c here'],
  ['past punctuation', 'One, two.| Three', '*One*, two.| Three'],
  ['before punctuation', 'One (|two)', '**One** (|two)'],
  ['an escaped character', 'snake_ca|se name', 'snake\\_ca|se name'],
  ['an entity', 'write &lt|; now', 'write &amp;lt|; now'],
  ['a tag shown in code', 'the <di|v> tag', 'the `<di|v>` tag'],
  ['a list item', 'one\n    two\n    th|ree\n  ', '- one\n- two\n- th|ree'],
  ['the end', 'Some bold|', 'Some **bold**|'],
  ['accents', 'un café no|ir', 'un **café** no|ir'],
];
const split = (marked) => ({ text: marked.replace('|', ''), at: marked.indexOf('|') });

test('the caret goes to the same place in the markdown as in the page\'s text, and back', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'switching.html', { mode: 'edit' });
    const go = (from, fromMarkdown, to, toMarkdown) => {
      const at = tab.layer.hrvOffsetIn({ ...split(from), markdown: fromMarkdown }, split(to).text, toMarkdown);
      return `${split(to).text.slice(0, at)}|${split(to).text.slice(at)}`;
    };
    for (const [what, page, markdown] of CASES) {
      assert.equal(go(page, false, markdown, true), markdown, `${what}: to markdown`);
      assert.equal(go(markdown, true, page, false).trimEnd(), page.trimEnd(), `${what}: to text`);
    }
    assert.equal(go('new w|ord', false, 'other text', true), 'other text|', 'no word shared: the end');
    assert.equal(go('one typed| two', false, 'one two', true), 'one| two', 'a word not there yet: beside its neighbor');
    tab.close();
  }));
