// HTML edits: a text scope's content as the tab edited it in place, cleaned by the allowlist,
// keeping IDs and threads. domain/html-edits.mjs, and textScope in domain/scopes.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../domain/canonical.mjs';
import { normalize } from '../domain/format.mjs';
import { cleanEdit, saveHTML, saveAttributes } from '../domain/html-edits.mjs';
import { textScope, svgLabel, scopeElements } from '../domain/scopes.mjs';
import { collectDirectives } from '../domain/directives.mjs';
import { revise } from '../domain/revision.mjs';
import { baseOf } from '../domain/bases.mjs';
import { random, SEEDS } from './roundtrip-lib.mjs';

const AUTHOR = '@AI';

// The allowlist on inner HTML, as the tab sends it: what the scope holds after.
function cleaned(html, opts) {
  const { document } = { document: parse('<body><p></p></body>') };
  const holder = document.querySelector('p');
  holder.innerHTML = html;
  return cleanEdit(holder, AUTHOR, opts).innerHTML.replaceAll('&#160;', '&nbsp;');
}

test('the allowlist: what a browser adds comes off, and what you typed stays', () => {
  const cases = [
    ['words only', 'words only'],
    ['a <b>bold</b> and <i>it</i>', 'a <strong>bold</strong> and <em>it</em>'],
    ['<strong><em>both</em></strong> <a href="x.html">a link</a> <code>code</code>', '<strong><em>both</em></strong> <a href="x.html">a link</a> <code>code</code>'],
    ['trailing space&nbsp;', 'trailing space'],
    ['  spaces at the edges ', 'spaces at the edges'],
    ['&nbsp;leading', 'leading'],
    ['two&nbsp; spaces', 'two  spaces'],
    ['10&nbsp;km', '10&nbsp;km'],
    ['line<br>', 'line'],
    ['line<br><br>', 'line'],
    ['<strong>x<br></strong>', '<strong>x</strong>'],
    ['one<div>two</div>', 'one<br>two'],
    ['one<div>two</div><div>three</div>', 'one<br>two<br>three'],
    ['<div>first</div>', 'first'],
    ['one<br><div>two</div>', 'one<br>two'],
    ['a <span style="font-weight: bold">b</span> c', 'a b c'],
    ['a <span class="k">b</span> c', 'a <span class="k">b</span> c'],
    ['a <font color="red">b</font>', 'a b'],
    ['a <em style="color: red">b</em>', 'a <em>b</em>'],
    ['a <!-- @AI: not here --> b', 'a  b'],
    ['a <!-- plain --> b', 'a <!-- plain --> b'],
  ];
  for (const [given, want] of cases) assert.equal(cleaned(given), want, given);
});

test('in a pre, whitespace renders: a <br> or a <div> is a newline, and &nbsp; stays', () => {
  assert.equal(cleaned('one<br>two', { pre: true }), 'one\ntwo');
  assert.equal(cleaned('one<div>two</div>', { pre: true }), 'one\ntwo');
  assert.equal(cleaned('a&nbsp; b', { pre: true }), 'a&nbsp; b');
});

test('cleaning is idempotent, and a cleaned scope saves as it reads', () => {
  const inputs = ['a&nbsp;&nbsp;b&nbsp;', '<b>x</b><div>y<br></div>', 'a <span style="x">b</span><br>', '&nbsp;', 'x<div><div>y</div></div>z'];
  for (const html of inputs) {
    const once = cleaned(html);
    assert.equal(cleaned(once), once, html);
  }
});

// What a browser might hand back from text edited in place: words, spaces, &nbsp;, inline
// markup, its own b, div, styled span and font, and line breaks.
function browserish(r, depth = 0) {
  const word = () => r.pick(['alpha', 'beta', 'gamma', 'δέλτα', '10']);
  const piece = () => {
    const inner = () => (depth < 2 ? browserish(r, depth + 1) : word());
    return r.pick([
      word, word, () => ' ', () => '&nbsp;', () => '<br>',
      () => `<b>${inner()}</b>`, () => `<em>${inner()}</em>`, () => `<div>${inner()}</div>`,
      () => `<span style="color: red">${inner()}</span>`, () => `<font face="x">${inner()}</font>`,
    ])();
  };
  return r.times(1, 5, piece).join('');
}
const words = (html) => {
  const { document } = { document: parse('<body><p></p></body>') };
  const p = document.querySelector('p');
  p.innerHTML = html;
  return p.textContent.split(/[\s ]+/).filter(Boolean);
};

test('the allowlist, on generated browser output: idempotent, the words in order, nothing the file refuses', () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const given = browserish(random(seed));
    const once = cleaned(given);
    assert.equal(cleaned(once), once, `seed ${seed}: ${given}`);
    assert.deepEqual(words(once), words(given), `seed ${seed}: the words stay`);
    assert.doesNotMatch(once, /<(b|i|div|font)[ >]|style=|<span>|<br>$/, `seed ${seed}: ${once}`);
    const text = once.replaceAll('<br>', '\n').replace(/<[^>]+>/g, '').replaceAll('&nbsp;', ' ');
    assert.doesNotMatch(text, /(^|\s) | ($|\s)/, `seed ${seed}: no &nbsp; at an edge or beside a space: ${once}`);
  }
});

test('text scopes: a block of phrasing content; not a list, an item holding a list, an svg, or a field', () => {
  const document = parse(`<body>
    <p>text <strong>bold</strong> <a href="x">link</a> <img src="i.png" alt="i"></p>
    <h2>Heading</h2>
    <ul><li>item</li><li>item <ul><li>nested</li></ul></li></ul>
    <table><tr><td>cell</td></tr></table>
    <pre><span class="k">code</span></pre>
    <div>bare div</div>
    <p>with <svg><text>label</text></svg></p>
    <p>a field <input></p>
    <blockquote><p>quoted</p></blockquote>
    <nav><a href="y">alone</a> <a href="z"><strong>bold</strong> link</a> <a href="w"><div>card</div></a></nav>
    <ul><li><a href="v">in item</a></li><li><a href="u">over</a><ul><li>list</li></ul></li></ul>
  </body>`);
  const kinds = scopeElements(document).filter(textScope).map((e) => e.localName + ':' + e.textContent.trim().slice(0, 6));
  assert.deepEqual(kinds, ['p:text b', 'h2:Headin', 'li:item', 'li:nested', 'td:cell', 'pre:code', 'p:quoted',
    'a:alone', 'a:bold l', 'li:in ite', 'a:over', 'li:list']);
});

test('an svg label is a <text> holding text alone', () => {
  const document = parse('<body><svg><text>plain</text><text>two <tspan>lines</tspan></text><g><text>in g</text></g></svg><p><text>no svg</text></p></body>');
  assert.deepEqual([...document.querySelectorAll('text')].filter(svgLabel).map((e) => e.textContent), ['plain', 'in g']);
});

test('an svg label saves its text as an edit in place does; an element in it is refused', () => {
  const document = page('<svg viewBox="0 0 10 10"><text x="5" y="5" text-anchor="middle"><!-- @AI: shorter -->Ingest</text></svg>');
  const text = document.querySelector('text');
  const id = text.getAttribute('data-hrv');
  assert.ok(saveHTML(text, 'Ingest &amp; store', AUTHOR).el);
  const now = document.querySelector(`[data-hrv="${id}"]`);
  assert.equal(now.textContent.trim(), 'Ingest & store');
  assert.equal(now.getAttribute('text-anchor'), 'middle');
  assert.equal(collectDirectives(document, AUTHOR)[id], 'shorter');
  assert.match(saveHTML(now, 'a <tspan>b</tspan>', AUTHOR).refused, /text alone/);
});

test('an attributes save sets an image\'s alt and src in place, a new one last; others are refused', () => {
  const document = page('<p>see <img src="a.png" class="pic"></p><a href="x.html">x</a><p>text</p>');
  const img = document.querySelector('img');
  assert.ok(saveAttributes(img, { src: 'b.png', alt: 'a cat' }).el);
  assert.deepEqual([...img.attributes].map((a) => [a.name, a.value]), [['data-hrv', img.getAttribute('data-hrv')], ['src', 'b.png'], ['class', 'pic'], ['alt', 'a cat']]);
  assert.ok(saveAttributes(img, { alt: '' }).el, 'an empty alt is an alt');
  assert.equal(img.getAttribute('alt'), '');
  assert.match(saveAttributes(img, { src: ' ' }).refused, /src can't be empty/);
  assert.match(saveAttributes(img, { class: 'x' }).refused, /takes alt and src/);
  assert.match(saveAttributes(img, {}).refused, /takes alt and src/);
  assert.ok(saveAttributes(document.querySelector('a'), { href: 'y.html' }).el);
  assert.match(saveAttributes(document.querySelector('a'), { href: '' }).refused, /href can't be empty/);
  assert.match(saveAttributes(document.querySelector('p:last-of-type'), { alt: 'x' }).refused, /img and a scopes/);
});

// A page with IDs, as the server reads it.
function page(body) {
  return parse(normalize(`<!DOCTYPE html><html><head></head><body>${body}</body></html>`));
}

test('an edit in place keeps the scope\'s tag, attributes, ID, and directive; inner elements keep theirs', () => {
  const document = page('<p class="lead"><!-- @AI: tighten --><a href="/x" class="ext">link</a> and <strong>bold</strong> text</p>');
  const p = document.querySelector('p');
  const a = p.querySelector('a');
  const pid = p.getAttribute('data-hrv'), aid = a.getAttribute('data-hrv');
  // The tab sends inner HTML with its IDs; the browser put a style on the link as it edited.
  const saved = saveHTML(p, `<a data-hrv="${aid}" href="/x" class="ext" style="color: red">the link</a> and <b>bold</b> words&nbsp;<br>`, AUTHOR);
  assert.ok(saved.el, saved.refused);
  const now = document.querySelector(`[data-hrv="${pid}"]`);
  assert.equal(now.getAttribute('class'), 'lead');
  const link = now.querySelector('a');
  assert.equal(link.getAttribute('data-hrv'), aid);
  assert.deepEqual([...link.attributes].map((x) => x.name), ['data-hrv', 'href', 'class'], 'the link keeps the file\'s attributes, in order');
  assert.equal(collectDirectives(document, AUTHOR)[pid], 'tighten');
  const file = serialize(document);
  assert.match(file, /<a data-hrv="\d+" href="\/x" class="ext">the link<\/a> and <strong>bold<\/strong> words\n/);
  assert.equal(file, normalize(file), 'what it writes is in canonical form');
});

test('an ID from elsewhere, or written twice, comes off; a link the edit left without its ID gets it back', () => {
  const document = page('<p>one <a href="/a">a</a></p><p>two <a href="/b">b</a></p>');
  const [p1, p2] = document.querySelectorAll('p');
  const other = p2.querySelector('a').getAttribute('data-hrv');
  const own = p1.querySelector('a').getAttribute('data-hrv');
  saveHTML(p1, `one <a href="/a">a!</a> <a data-hrv="${other}" href="/b">b</a>`, AUTHOR);
  const links = [...document.querySelectorAll('p')[0].querySelectorAll('a')].map((a) => a.getAttribute('data-hrv'));
  assert.equal(links[0], own, 'the link left without an ID pairs with its own');
  assert.notEqual(links[1], other, 'another scope\'s ID comes off');
  assert.equal(document.querySelectorAll(`[data-hrv="${other}"]`).length, 1);
});

test('an edit in place refuses what isn\'t a text scope, and blank text', () => {
  const document = page('<ul><li>one</li></ul><p>words</p>');
  assert.ok(saveHTML(document.querySelector('ul'), 'x', AUTHOR).refused);
  assert.ok(saveHTML(document.querySelector('p'), '&nbsp;<br>', AUTHOR).refused);
});

test('revise takes an html change: base checked, the answer a markdown save\'s', () => {
  const text = normalize('<!DOCTYPE html><html><head></head><body><h1>Title</h1><p>Some <em>text</em></p></body></html>');
  const document = parse(text);
  const p = document.querySelector('p');
  const id = p.getAttribute('data-hrv');
  const stale = revise(text, { id, base: 'nope', html: 'x' }, 'html', AUTHOR);
  assert.equal(stale.conflict?.why, 'changed on disk');
  const done = revise(text, { id, base: baseOf(p, AUTHOR), html: 'Some <em>more</em> text' }, 'html', AUTHOR);
  assert.equal(done.wrote, true);
  assert.equal(done.contentBefore, 'Some *text*');
  assert.equal(done.answer.id, id);
  assert.deepEqual(done.answer.spill, []);
  assert.match(done.written, /<p data-hrv="\d+">Some <em>more<\/em> text<\/p>/);
  const h1 = document.querySelector('h1');
  const refused = revise(text, { id: h1.getAttribute('data-hrv'), base: baseOf(h1, AUTHOR), html: '   ' }, 'html', AUTHOR);
  assert.ok(refused.refused);
});

// A p in a page, edited to html, the edit complete: the scope after, without element IDs.
function finished(p, html, paragraphs = true) {
  const document = parse(normalize(`<body>${p}</body>`));
  const el = document.querySelector('body > *');
  const id = el.getAttribute('data-hrv');
  const saved = saveHTML(el, html, AUTHOR, { paragraphs });
  if (saved.refused) return saved;
  assert.equal(saved.el.getAttribute('data-hrv'), id, 'the scope keeps its ID');
  const ids = [...saved.el.querySelectorAll('[data-hrv]')].map((e) => e.getAttribute('data-hrv'));
  assert.equal(new Set([id, ...ids]).size, ids.length + 1, 'no ID twice');
  return saved.el.outerHTML.replace(/ data-hrv="\d+"/g, '');
}

test('a completed edit makes each line typed in a p a paragraph in a div', () => {
  const cases = [
    ['<p>x</p>', 'one\ntwo', '<div><p>one</p><p>two</p></div>'],
    ['<p>x</p>', 'one\n\n two \n', '<div><p>one</p><p>two</p></div>'],
    ['<p>x</p>', 'one\n', '<p>one</p>'],
    ['<p>x</p>', 'one<br>two', '<p>one<br>two</p>'],
    ['<p>x</p>', 'one<br>two\nthree', '<div><p>one<br>two</p><p>three</p></div>'],
    ['<p>x</p>', 'a <b>b\nc</b> d', '<div><p>a <strong>b</strong></p><p><strong>c</strong> d</p></div>'],
    ['<p>x</p>', '<strong>a\n</strong>b', '<div><p><strong>a</strong></p><p>b</p></div>'],
    ['<p class="lede" id="top">x</p>', 'one\ntwo', '<div id="top"><p class="lede">one</p><p class="lede">two</p></div>'],
  ];
  for (const [p, html, want] of cases) assert.equal(finished(p, html), want, html);
  assert.ok(finished('<p>x</p>', '\n\n').refused, 'blank lines alone are no text');
  assert.equal(finished('<h2>x</h2>', 'one\ntwo').startsWith('<h2>'), true, 'only a p splits');
  assert.equal(finished('<p>x</p>', 'one\ntwo', false).startsWith('<p>'), true, 'only a completed edit splits');
});

test('the div takes the directive, and markup cut in two keeps its ID on the first piece', () => {
  const document = parse(normalize('<body><p><!-- @AI: tighten -->see <a href="x.html">the page</a></p></body>'));
  const p = document.querySelector('p');
  const link = p.querySelector('a').getAttribute('data-hrv');
  const { el } = saveHTML(p, `see <a href="x.html" data-hrv="${link}">the\npage</a>`, AUTHOR, { paragraphs: true });
  assert.deepEqual(collectDirectives(document, AUTHOR), { [el.getAttribute('data-hrv')]: 'tighten' });
  const links = [...el.querySelectorAll('a')];
  assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute('href')]), [['the', 'x.html'], ['page', 'x.html']]);
  assert.equal(links[0].getAttribute('data-hrv'), link);
  assert.notEqual(links[1].getAttribute('data-hrv'), link);
});
