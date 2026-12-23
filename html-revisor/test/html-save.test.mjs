// The HTML PUT: a text scope's inner HTML, as the tab edited it in place, saved through the
// server. A file of its own, so it runs beside the other acceptance tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../domain/format.mjs';
import { withServer, idOf, announcements } from './acceptance-lib.mjs';

test('an html PUT cleans what the browser added, keeps the directive, and answers as a markdown save does', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const p = idOf(document, 'p:nth-of-type(2)');
    const strong = document.querySelector(`[data-hrv="${p}"] strong`).getAttribute('data-hrv');
    await s.put('page.html', { id: p, base: bases[p], directive: 'tighten' });
    const html = `Second <strong${strong ? ` data-hrv="${strong}"` : ''}>bold</strong> <b>new</b> paragraph&nbsp;<br>`;
    const res = await s.put('page.html', { id: p, base: bases[p], html });
    assert.equal(res.status, 200);
    const answer = await res.json();
    assert.equal(answer.id, p);
    assert.deepEqual(answer.spill, []);
    assert.match(answer.html, new RegExp(`^<p data-hrv="${p}">Second <strong>bold</strong> <strong>new</strong> paragraph</p>$`));
    assert.equal(answer.markdowns[p], 'Second **bold** **new** paragraph');
    assert.ok(answer.bases[p] && answer.bases[p] !== bases[p], 'a new base for the scope');
    assert.ok(Array.isArray(answer.notices), 'your own save is seen');
    const file = s.read('page.html');
    assert.match(file, /<!-- @AI: tighten -->\n {6}Second <strong>bold<\/strong> <strong>new<\/strong> paragraph\n/);
    assert.equal(file, normalize(file));
    assert.deepEqual((await s.page('page.html')).directives, { [p]: 'tighten' });
  }));

test('an html PUT on content that changed on disk is refused, and writes nothing', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const p = idOf(document, 'p');
    s.write('page.html', s.read('page.html').replace('First paragraph', 'First paragraph, changed'));
    const before = s.read('page.html');
    const res = await s.put('page.html', { id: p, base: bases[p], html: 'mine' });
    assert.equal(res.status, 412);
    assert.equal((await res.json()).ok, false);
    assert.equal(s.read('page.html'), before);
  }));

test('an html PUT refuses a scope that isn\'t a text scope, blank text, and a malformed body', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const ul = idOf(document, 'ul');
    const p = idOf(document, 'p');
    const before = s.read('page.html');
    assert.equal((await s.put('page.html', { id: ul, base: bases[ul], html: '<li>x</li>' })).status, 400);
    assert.equal((await s.put('page.html', { id: p, base: bases[p], html: '&nbsp;<br>' })).status, 400);
    assert.equal((await s.put('page.html', { id: p, base: bases[p], html: 'x', markdown: 'y' })).status, 400);
    assert.equal((await s.put('page.html', { id: p, base: bases[p], markdown: 'x', paragraphs: true })).status, 400);
    assert.equal((await s.put('page.html', { id: p, base: bases[p], html: 'x', spill: ['3'] })).status, 400);
    assert.equal(s.read('page.html'), before);
  }));

test('a pre edited in place keeps its newlines; a <br> the browser put there is one', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const pre = idOf(document, 'pre');
    const answer = await (await s.put('page.html', { id: pre, base: bases[pre], html: '  line one<br>    line two\n  line three' })).json();
    assert.equal(answer.ok, true);
    assert.match(s.read('page.html'), /<pre data-hrv="\d+">  line one\n {4}line two\n {2}line three<\/pre>/);
  }));

test('Done after html saves announces the revision as markdown, from before the first to after the last', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const p = idOf(document, 'p');
    const session = 'h1';
    const one = await (await s.put('page.html', { id: p, base: bases[p], html: 'First <em>paragraph</em>', session })).json();
    const two = await (await s.put('page.html', { id: p, base: one.bases[p], html: 'First <em>paragraph</em>, again', session })).json();
    await s.done('page.html', { id: p, session, directive: '', saw: two.bases[p] });
    await s.waitForLog('\n\\{', 1);
    const [said] = announcements(s.stdout);
    assert.deepEqual(said.revision, { before: 'First paragraph', after: 'First *paragraph*, again' });
    assert.equal(said.version, two.bases[p]);
  }));
