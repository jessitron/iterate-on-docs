// A spill: markdown saved into a scope makes HTML the file can't hold inside the scope's element,
// as a <p> typed in a paragraph. settle reads the save back the way the file will, and the next
// save from the same box replaces the scope and its spill together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../domain/canonical.mjs';
import { ID, assignIds, elementById } from '../domain/identity.mjs';
import { scopeElements } from '../domain/scopes.mjs';
import { scopeMarkdown } from '../domain/to-markdown.mjs';
import { saveMarkdown, settle, spillOf, spillIds, holderOf } from '../domain/markdown-edits.mjs';

const page = '<html><head></head><body><h1>T</h1><p>one</p><p>two</p></body></html>';

// One save as the server makes it: read the file, save, settle, write. Returns the file and the
// box's next ID and spill.
function save(html, id, markdown, spill = []) {
  const document = parse(html);
  assignIds(document);
  const el = elementById(document, id);
  const saved = saveMarkdown(el, markdown, spillOf(el, spill));
  const settled = settle(document, saved);
  const holder = holderOf(settled.nodes, id, new Set(scopeElements(settled.document)));
  return { html: serialize(settled.document), id: holder, spill: spillIds(settled.nodes, holder), nodes: settled.nodes };
}

const bare = (html) => html.replace(/ data-hrv(-next)?="\d+"/g, '');
const texts = (html) => [...parse(html).querySelectorAll('p')].map((p) => p.textContent.trim());

function start() {
  const document = parse(page);
  assignIds(document);
  return { html: serialize(document), id: document.querySelector('p').getAttribute(ID) };
}

test('a <p> in a paragraph’s markdown settles as the file reads it: three paragraphs, and the box spills into two', () => {
  const { html, id } = start();
  const once = save(html, id, 'I edited a <p>, with newlines');
  assert.deepEqual(texts(once.html), ['I edited a', ', with newlines', '', 'two']);
  assert.equal(once.id, id, 'the paragraph keeps its ID');
  assert.equal(once.spill.length, 2);
  assert.equal(serialize(parse(once.html)), once.html, 'what the file holds reads back the same');
});

test('two saves in a row with a <p>: the second replaces the first one’s split', () => {
  const { html, id } = start();
  const once = save(html, id, 'I edited a <p>, with newlines');
  const twice = save(once.html, once.id, 'I edited a <p>, with newlines, and got', once.spill);
  assert.deepEqual(texts(twice.html), ['I edited a', ', with newlines, and got', '', 'two']);
  const fixed = save(twice.html, twice.id, 'I edited a `<p>`', twice.spill);
  assert.deepEqual(texts(fixed.html), ['I edited a <p>', 'two']);
  assert.deepEqual(fixed.spill, [], 'no spill once the markdown fits');
});

test('a <p> at the start leaves the paragraph empty, and it still holds the box', () => {
  const { html, id } = start();
  const once = save(html, id, '<p>x');
  assert.deepEqual(texts(once.html), ['', 'x', '', 'two']);
  assert.equal(once.id, id);
  const twice = save(once.html, once.id, 'x', once.spill);
  assert.deepEqual(texts(twice.html), ['x', 'two']);
});

test('markdown that fits leaves the document alone: settle does no read-back', () => {
  const document = parse(page);
  assignIds(document);
  const saved = saveMarkdown(document.querySelector('p'), 'plain *text*');
  const settled = settle(document, saved);
  assert.equal(settled.document, document);
  assert.deepEqual(settled.nodes, saved);
});

test('a spill that is not beside the scope is none: the server answers 412', () => {
  const { html, id } = start();
  const document = parse(html);
  const el = elementById(document, id);
  assert.equal(spillOf(el, ['1']), null, 'the body is not a sibling');
  assert.equal(spillOf(el, [id]), null, 'nor is the scope itself');
  assert.deepEqual(spillOf(el, []), []);
});

test('a list typed under a paragraph’s text is a list beside it, and the paragraph keeps its ID', () => {
  const { html, id } = start();
  const once = save(html, id, 'one\nmore\n* a\n* b');
  assert.match(once.html, /<p[^>]*>one<br>\s*more<\/p>\s*<ul[^>]*>\s*<li[^>]*>a<\/li>\s*<li[^>]*>b<\/li>\s*<\/ul>\s*<p[^>]*>two/);
  assert.equal(once.id, id);
  const twice = save(once.html, once.id, 'one\n* a\n* b\n* c', once.spill);
  assert.equal(parse(twice.html).querySelectorAll('ul').length, 1, 'the next save replaces the list');
  assert.equal(parse(twice.html).querySelectorAll('li').length, 3);
  const back = save(twice.html, twice.id, 'one', twice.spill);
  assert.equal(bare(back.html), bare(html), 'the list deleted, the file is as it was');
  assert.equal(back.id, id);
});

test('a blank line in a paragraph’s markdown starts a paragraph that wears its class, not its id', () => {
  const document = parse('<body><p class="lead" id="x">one</p></body>');
  const nodes = saveMarkdown(document.querySelector('p'), 'one\n\ntwo');
  assert.deepEqual(nodes.map((n) => [n.localName, n.className, n.id, n.textContent]), [['p', 'lead', 'x', 'one'], ['p', 'lead', '', 'two']]);
});

test('every keystroke saved on the way to a list gives the same file as one save at the end', () => {
  for (const whole of ['one\n- a\n- b\n\nafter', '- a\n- b\n\nafter', '# one\n\n- a', '> one\n\nafter', '1. a\n2. b', 'one\n\n## two\n\nthree', '| a |\n| --- |\n| b |\n\nafter']) {
    const { html, id } = start();
    let at = { html, id, spill: [] };
    for (let n = 1; n <= whole.length; n++) if (whole.slice(0, n).trim()) at = save(at.html, at.id, whole.slice(0, n), at.spill);
    assert.equal(bare(at.html), bare(save(html, id, whole).html), JSON.stringify(whole));
  }
});

test('text that looks like a list stays text, saved unchanged or edited', () => {
  for (const html of ['<p>a<br>* b<br>- c<br>1. d</p>', '<p>a<br><br>b</p>']) {
    const p = parse(`<body>${html}</body>`).querySelector('p');
    const inner = p.innerHTML;
    const [saved, ...rest] = saveMarkdown(p, scopeMarkdown(p));
    assert.equal(saved.innerHTML, inner);
    assert.equal(rest.length, 0);
  }
  const p = parse('<body><p>a<br>* b<br>- c<br>1. d</p></body>').querySelector('p');
  assert.equal(saveMarkdown(p, `${scopeMarkdown(p)} more`).length, 1);
});
