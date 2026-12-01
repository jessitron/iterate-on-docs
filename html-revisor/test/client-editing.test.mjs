// The editing tag: the scope you edit wears a tag at its top-left, by the pencil, that says
// how you edit it, "Text" (in place) or "Markdown" (in the page), and, when it can switch, the
// key that does: "⌘/ markdown" or "⌘/ text". A click on the key switches too. Switching keeps
// the edit going; only Escape, or a click elsewhere, ends it. Revert sits on the tag. A file of
// its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until, commitAll } from './client-lib.mjs';

const EDITABLE = 'contenteditable';
const HIDDEN = 'data-hrv-in-markdown';
const inPage = (tab) => tab.document.getElementById('hrv-in-page');
const tag = (tab) => tab.layer.querySelector('.hrv-editing');
const said = (tab) => [...(tag(tab)?.children ?? [])].filter((c) => !c.hidden).map((c) => c.textContent);
const switchKey = (tab) => tab.layer.querySelector('.hrv-editing .hrv-switch');

function press(tab, target, key, init = {}) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

test('the directive box holds no Content field: no markdown, no In page, no Render, no Revert', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('ul');
    assert.ok(!tab.box().querySelector('textarea.hrv-text'));
    assert.deepEqual([...tab.box().querySelectorAll('.hrv-label')].map((l) => l.firstChild.textContent), ['Directive']);
    const buttons = [...tab.box().querySelectorAll('button')].map((b) => b.textContent);
    for (const name of ['In page', 'Render', 'Revert']) assert.ok(!buttons.includes(name), name);
    tab.close();
  }));

test('a text scope says Text and ⌘/ markdown; ⌘/ puts its markdown in the page, and ⌘/ brings the text back, the edit going on', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    assert.deepEqual(said(tab), ['Text', '⌘/ markdown', '⌘\\']);
    assert.equal(tag(tab).getAttribute('data-for'), tab.idOf('p'));

    assert.ok(press(tab, p, '/', { metaKey: true }));
    const field = inPage(tab);
    assert.ok(field, 'the markdown is in the page');
    assert.ok(tab.document.activeElement === field, 'focus in the markdown');
    assert.ok(tab.tucked(), 'the edit goes on');
    assert.deepEqual(said(tab), ['Markdown', '⌘/ text', '⌘\\']);

    tab.type('First *paragraph*', field);
    assert.ok(press(tab, field, '/', { metaKey: true }));
    assert.ok(!inPage(tab));
    assert.ok(tab.tucked(), 'the edit goes on');
    assert.deepEqual(said(tab), ['Text', '⌘/ markdown', '⌘\\']);
    await until(() => tab.el('p em'));
    const now = tab.el('p');
    assert.equal(now.getAttribute(EDITABLE), 'plaintext-only', 'its text is in place');
    assert.ok(tab.document.activeElement === now, 'the caret in the text');
    tab.close();
  }));

// Jess saw a first switch go blank and a second show the markdown. Here, after an edit in place
// whose answer the text held, one ⌘/ shows the markdown, with focus in it.
test('one ⌘/ after typing in place shows the typed markdown in the page, focus in it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    p.innerHTML = 'First paragraph, typed';
    p.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
    await until(() => tab.hint() === 'saved');
    press(tab, p, '/', { metaKey: true });
    const field = inPage(tab);
    assert.ok(field, 'the first press shows the markdown');
    assert.equal(field.value, 'First paragraph, typed');
    assert.ok(tab.document.activeElement === field, 'focus in the markdown');
    const shown = tab.el(`[data-hrv="${tab.idOf('p')}"]`);
    assert.ok(field.nextSibling === shown && shown.hasAttribute(HIDDEN), 'it stands in for the element the answer made');
    tab.close();
  }));

test('a click on the key switches, as ⌘/ does', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    tab.click(switchKey(tab));
    assert.ok(inPage(tab));
    assert.deepEqual(said(tab), ['Markdown', '⌘/ text', '⌘\\']);
    tab.click(switchKey(tab));
    assert.ok(!inPage(tab));
    assert.ok(tab.tucked());
    assert.deepEqual(said(tab), ['Text', '⌘/ markdown', '⌘\\']);
    tab.close();
  }));

test('a scope that holds blocks edits as markdown alone: no key, ⌘/ keeps it, and Escape ends it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('ul');
    const field = inPage(tab);
    assert.ok(field);
    assert.deepEqual(said(tab), ['Markdown', '⌘\\']);
    assert.ok(press(tab, field, '/', { metaKey: true }), 'the field takes ⌘/');
    assert.ok(inPage(tab) === field, 'the markdown stays');
    assert.ok(tab.tucked(), 'the edit goes on');
    assert.ok(press(tab, field, 'Escape'));
    assert.ok(!tab.tucked());
    assert.ok(!tag(tab), 'the tag goes with the edit');
    assert.equal(tab.el('ul').hasAttribute(HIDDEN), false);
    tab.close();
  }));

test('directive mode wears no tag; ⌘\\ to edit mode puts it back, and ⌘/ works from it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    assert.ok(!tag(tab) || tag(tab).hidden, 'directive mode edits nothing');
    tab.edit('p');
    assert.ok(tab.tucked(), 'the box tucked');
    assert.deepEqual(said(tab), ['Text', '⌘/ markdown', '⌘\\']);
    tab.edit('ul');
    assert.ok(inPage(tab));
    assert.deepEqual(said(tab), ['Markdown', '⌘\\']);
    press(tab, inPage(tab), '/', { metaKey: true });
    assert.ok(inPage(tab), 'the markdown stays');
    tab.close();
  }));

test('the tag\'s pencil is ⌘\\: titled, it takes you to directive mode, the box in sight on the scope, focus in the directive', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const pencil = tag(tab).querySelector('.hrv-to-directive');
    assert.ok(pencil.querySelector('.hrv-icon'), 'the pencil the markers wear');
    assert.equal(pencil.title, 'Leave a directive (⌘\\)');
    assert.ok(tab.marker('p') === null, 'no pencil marker beside the scope you edit');
    tab.click(pencil);
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(tab.box(), 'the box in sight');
    assert.match(tab.box().querySelector('.hrv-what').textContent, /^p /, 'on the paragraph');
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    assert.ok(tag(tab).hidden, 'directive mode wears no tag');
    tab.close();
  }));

test('a table cell edits its text in place, and switches to its markdown and back', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'demo.html', { mode: 'edit' });
    tab.open('td');
    assert.equal(tab.el('td').getAttribute(EDITABLE), 'plaintext-only');
    assert.deepEqual(said(tab), ['Text', '⌘/ markdown', '⌘\\']);
    press(tab, tab.el('td'), '/', { metaKey: true });
    assert.ok(inPage(tab));
    assert.deepEqual(said(tab), ['Markdown', '⌘/ text', '⌘\\']);
    press(tab, inPage(tab), '/', { metaKey: true });
    assert.ok(!inPage(tab));
    assert.equal(tab.el('td').getAttribute(EDITABLE), 'plaintext-only');
    tab.close();
  }));

test('an svg label says Text, with no key; an image in its popover wears no tag', () =>
  withServer(async (s) => {
    s.write('svg.html', '<p>x</p><svg viewBox="0 0 100 40"><text x="10" y="20">Ingest</text></svg><p><img src="pic.svg" alt="a drawing"></p>');
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    tab.open('text');
    assert.deepEqual(said(tab), ['Text', '⌘\\']);
    tab.open('img');
    assert.ok(tab.layer.querySelector('.hrv-image-ask'), 'the popover');
    assert.ok(tag(tab).hidden, 'no tag');
    tab.close();
  }));

test('Revert sits on the tag once the scope differs from its commit; in text it saves the committed markdown and stays in text', () =>
  withServer(async (s) => {
    commitAll(s.dir);
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const revert =() => [...tag(tab).querySelectorAll('button')].find((b) => b.textContent === 'Revert');
    assert.equal(revert().hidden, true, 'nothing to revert yet');
    const p = tab.el('p');
    p.innerHTML = 'First paragraph, edited';
    p.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
    await until(() => s.read('page.html').includes('First paragraph, edited'));
    await until(() => !revert().hidden);
    tab.click(revert());
    await until(() => !s.read('page.html').includes('edited') && tab.el('p').textContent === 'First paragraph');
    assert.ok(!inPage(tab), 'still in text');
    assert.equal(tab.el('p').getAttribute(EDITABLE), 'plaintext-only');
    assert.ok(tab.tucked(), 'the edit goes on');
    await until(() => revert().hidden);
    tab.close();
  }));
