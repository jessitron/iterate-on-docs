// The saves of scopes that edit outside a text field in the box: an image's alt and src and a
// link's href (the attributes PUT), and an svg label's text (the html PUT). A file of its own,
// so it runs beside the other acceptance tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../domain/format.mjs';
import { withServer, idOf, announcements } from './acceptance-lib.mjs';

test('an attributes PUT sets an image\'s alt and src, keeps its directive, and answers as an html save does', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const img = idOf(document, 'img');
    await s.put('page.html', { id: img, base: bases[img], directive: 'a better picture' });
    const res = await s.put('page.html', { id: img, base: bases[img], attributes: { alt: 'a drawing', src: 'other.svg' } });
    assert.equal(res.status, 200);
    const answer = await res.json();
    assert.equal(answer.id, img);
    assert.deepEqual(answer.spill, []);
    assert.equal(answer.html, `<img data-hrv="${img}" src="other.svg" alt="a drawing">`);
    assert.equal(answer.markdowns[img], '![a drawing](other.svg)');
    assert.ok(answer.bases[img] && answer.bases[img] !== bases[img]);
    assert.ok(Array.isArray(answer.notices), 'your own save is seen');
    const file = s.read('page.html');
    assert.match(file, /<!-- @AI: a better picture -->\n {4}<img data-hrv="\d+" src="other.svg" alt="a drawing">\n/);
    assert.equal(file, normalize(file));
  }));

test('an attributes PUT on content that changed on disk is refused; a wrong name, a blank src, or a malformed body is 400', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const img = idOf(document, 'img');
    const p = idOf(document, 'p');
    const before = s.read('page.html');
    assert.equal((await s.put('page.html', { id: img, base: bases[img], attributes: { class: 'x' } })).status, 400);
    assert.equal((await s.put('page.html', { id: img, base: bases[img], attributes: { src: '' } })).status, 400);
    assert.equal((await s.put('page.html', { id: p, base: bases[p], attributes: { alt: 'x' } })).status, 400);
    assert.equal((await s.put('page.html', { id: img, base: bases[img], attributes: ['alt'] })).status, 400);
    assert.equal((await s.put('page.html', { id: img, base: bases[img], attributes: { alt: 'x' }, html: 'y' })).status, 400);
    assert.equal(s.read('page.html'), before);
    s.write('page.html', before.replace('alt="pic"', 'alt="changed"'));
    const stale = await s.put('page.html', { id: img, base: bases[img], attributes: { alt: 'mine' } });
    assert.equal(stale.status, 412);
    assert.match(s.read('page.html'), /alt="changed"/);
  }));

test('Done after an attributes save announces the image\'s markdown before and after', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const img = idOf(document, 'img');
    const session = 'i1';
    const one = await (await s.put('page.html', { id: img, base: bases[img], attributes: { alt: 'a drawing' }, session })).json();
    await s.done('page.html', { id: img, session, directive: '', saw: one.bases[img] });
    await s.waitForLog('\n\\{', 1);
    const [said] = announcements(s.stdout);
    assert.deepEqual(said.revision, { before: '![pic](pic.svg)', after: '![a drawing](pic.svg)' });
  }));

test('a link that is its own scope edits in place: its text through the html PUT, its href through attributes', () =>
  withServer(async (s) => {
    s.write('nav.html', '<nav><a href="one.html" class="ext">One</a> <a href="two.html">Two</a></nav>');
    const { document, bases } = await s.page('nav.html');
    const a = idOf(document, 'a');
    const text = await (await s.put('nav.html', { id: a, base: bases[a], html: 'The <em>first</em>' })).json();
    assert.equal(text.ok, true);
    const href = await (await s.put('nav.html', { id: a, base: text.bases[a], attributes: { href: 'first.html' } })).json();
    assert.equal(href.ok, true);
    assert.match(s.read('nav.html'), /<a data-hrv="\d+" href="first.html" class="ext">The <em>first<\/em><\/a>/);
  }));

test('an svg label takes its text through the html PUT; a label holding a tspan is refused', () =>
  withServer(async (s) => {
    s.write('svg.html', '<svg viewBox="0 0 100 40"><text x="50" y="20" text-anchor="middle">Ingest</text><text x="4" y="30">two <tspan>lines</tspan></text></svg>');
    const { document, bases } = await s.page('svg.html');
    const label = idOf(document, 'text');
    const answer = await (await s.put('svg.html', { id: label, base: bases[label], html: 'Ingest &amp; store' })).json();
    assert.equal(answer.ok, true);
    assert.equal(answer.markdowns[label], 'Ingest & store');
    assert.match(s.read('svg.html'), /<text data-hrv="\d+" x="50" y="20" text-anchor="middle">Ingest &amp; store<\/text>/);
    const two = idOf(document, 'text:nth-of-type(2)');
    assert.equal((await s.put('svg.html', { id: two, base: bases[two], html: 'one line' })).status, 400);
  }));
