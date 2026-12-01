// Edit mode, where a page opens: a click on an editable scope puts it in its editing state (a
// text scope's caret in place, any other scope's markdown in the page), and the box opens
// tucked out of sight, with no pencil beside it: the editing tag's ✎ ⌘\, or ⌘\, shows the box in
// directive mode. A click on a scope that isn't editable opens the box. A file of its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const EDITABLE = 'contenteditable';
const HIDDEN = 'data-hrv-in-markdown';
const inPage = (tab) => tab.document.getElementById('hrv-in-page');

function edit(tab, el, html) {
  el.innerHTML = html;
  el.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
}

test('a click on a text scope puts the caret in it, with no box in sight, and no pencil at its edge', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    const before = s.read('page.html');
    tab.open('p');
    const p = tab.el('p');
    assert.equal(tab.box(), null, 'no box in sight');
    assert.ok(tab.tucked(), 'its box is open, tucked');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only');
    assert.ok(tab.document.activeElement === p, 'the text takes focus');
    assert.ok(tab.marker('p') === null, 'no directive, no pencil: the tag\'s ✎ ⌘\\ leaves one');
    assert.equal(s.read('page.html'), before, 'a click changes nothing in the file');
    tab.close();
  }));

test('typing in place saves; Escape is Done: the Announcement comes, and the pencil goes', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    edit(tab, p, 'First paragraph, typed');
    await until(() => s.read('page.html').includes('First paragraph, typed'));
    const key = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
    key.key = 'Escape';
    p.dispatchEvent(key);
    assert.equal(tab.tucked(), null);
    assert.ok(tab.marker('p') === null, 'no directive, no pencil');
    assert.equal(tab.el('p').hasAttribute(EDITABLE), false);
    await until(() => s.announcements().length === 1);
    assert.deepEqual(s.announcements()[0].revision, { before: 'First paragraph', after: 'First paragraph, typed' });
    tab.close();
  }));

test('in edit mode, a directive\'s marker is ⌘\\ on its element: directive mode, the box in sight, focus in the directive', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    await until(() => s.read('page.html').includes('<!-- @AI: say more -->'));
    tab.done();
    assert.ok(tab.marker('p'), 'the directive keeps its marker');
    tab.key('m');
    assert.equal(tab.mode(), 'edit mode');
    tab.open('h1');
    assert.ok(tab.tucked(), 'editing the heading');
    tab.click(tab.marker('p'));
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(tab.box(), 'the box is in sight');
    assert.match(tab.box().querySelector('.hrv-what').textContent, /^p /, 'on the paragraph');
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    assert.match(tab.box().textContent, /say more/, 'the paragraph\'s thread');
    assert.equal(tab.el('h1').hasAttribute(EDITABLE), false, 'the heading\'s edit ends');
    assert.equal(tab.el('p').hasAttribute(EDITABLE), false, 'directive mode edits nothing');
    tab.close();
  }));

test('in edit mode, the marker of the scope you edit is ⌘\\ too', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    tab.done();
    tab.key('m');
    tab.open('p');
    assert.ok(tab.tucked());
    tab.click(tab.marker('p'));
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(tab.box());
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    tab.close();
  }));

test('a click on a link in a paragraph puts the caret in the paragraph; the link goes nowhere', () =>
  withServer(async (s) => {
    s.write('link.html', '<p>see <a href="other.html">the other page</a> now</p><p>next</p>');
    const tab = await openTab(s, 'link.html', { mode: 'edit' });
    const click = new tab.window.Event('click', { bubbles: true, cancelable: true });
    tab.el('a').dispatchEvent(click);
    assert.ok(click.defaultPrevented, 'the link doesn\'t go');
    const p = tab.el('p');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only', 'the paragraph is in place');
    assert.ok(tab.document.activeElement === p);
    assert.match(tab.tucked().querySelector('.hrv-what').textContent, /^p /, 'the box is the paragraph\'s');
    tab.key('\\', { metaKey: true });
    const bar = [...tab.box().querySelectorAll('.hrv-up-step')].map((b) => b.textContent);
    assert.deepEqual(bar, ['a', 'p'], 'the bar starts at the link, so you can step in to it');
    tab.close();
  }));

test('a click on a list puts its markdown in the page; Escape there closes the box and shows the list', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.click(tab.el('ul'));
    const ul = tab.el('ul');
    const field = inPage(tab);
    assert.ok(field, 'the markdown is in the page');
    assert.ok(ul.hasAttribute(HIDDEN));
    assert.ok(tab.document.activeElement === field);
    assert.equal(tab.box(), null);
    assert.ok(tab.marker('ul') === null, 'no pencil');
    const key = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
    key.key = 'Escape';
    field.dispatchEvent(key);
    assert.equal(tab.tucked(), null, 'Done');
    assert.equal(inPage(tab), null);
    assert.equal(ul.hasAttribute(HIDDEN), false);
    tab.close();
  }));

test('⌘/ in the text puts its markdown in the page, and back, with the box still tucked', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    assert.ok(tab.key('/', { metaKey: true }, tab.el('p')));
    const field = inPage(tab);
    assert.ok(field);
    assert.ok(tab.tucked(), 'still tucked');
    assert.ok(tab.key('/', { metaKey: true }, field));
    assert.equal(inPage(tab), null);
    assert.equal(tab.el('p').getAttribute(EDITABLE), 'plaintext-only', 'the text is back in place');
    assert.ok(tab.tucked());
    tab.close();
  }));

test('⌘> in the text steps out: the box shows, on the scope around it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('li');
    assert.ok(tab.key('>', { metaKey: true, shiftKey: true, code: 'Period' }, tab.el('li')));
    assert.ok(tab.box(), 'in sight');
    assert.match(tab.box().querySelector('.hrv-what').textContent, /^ul/);
    tab.close();
  }));

test('a click on a scope that isn\'t editable opens the box, in sight', () =>
  withServer(async (s) => {
    s.write('shapes.html', '<p>words</p><hr><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg>');
    const tab = await openTab(s, 'shapes.html', { mode: 'edit' });
    tab.open('hr');
    assert.ok(tab.box());
    assert.ok(tab.document.activeElement === tab.field());
    tab.open('rect');
    assert.ok(tab.box());
    assert.match(tab.box().querySelector('.hrv-what').textContent, /^rect/);
    tab.close();
  }));

test('a click on another scope while you edit one is Done on the first', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('h1');
    tab.open('p');
    assert.equal(tab.el('h1').hasAttribute(EDITABLE), false);
    assert.equal(tab.el('p').getAttribute(EDITABLE), 'plaintext-only');
    assert.equal(tab.layer.querySelector('.hrv-editing').getAttribute('data-for'), tab.idOf('p'), 'the tag moves');
    assert.equal(tab.layer.querySelectorAll('.hrv-box').length, 1);
    tab.close();
  }));

test('a scope you edit counts as no directive', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    assert.match(tab.count(), /^0 directives/, 'tucked, the box is no directive');
    edit(tab, tab.el('p'), 'First paragraph, typed');
    await until(() => s.read('page.html').includes('First paragraph, typed'));
    tab.key('\\', { metaKey: true });
    assert.match(tab.count(), /^0 directives/, 'the box open with an empty field is no directive');
    assert.ok(tab.docket().classList.contains('hrv-none'));
    tab.close();
  }));
