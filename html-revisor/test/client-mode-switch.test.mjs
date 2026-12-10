// Switching the mode: ⌘\ (Ctrl+\ off a Mac) from anywhere, m outside a text field, or a click
// on the docket. Directive mode edits nothing. The open box stays on its element across a
// switch, one box session: to directive mode its element leaves its editing state and the box
// shows; to edit mode its element goes into its editing state and the box tucks behind the
// pencil. A file of its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const EDITABLE = 'contenteditable';
const HIDDEN = 'data-hrv-in-markdown';
const inPage = (tab) => tab.document.getElementById('hrv-in-page');
const tag = (tab) => tab.layer.querySelector('.hrv-editing');

function edit(tab, el, html) {
  el.innerHTML = html;
  el.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
}

const modeKey = (tab, target, init = { metaKey: true }) => tab.key('\\', init, target);

test('a page opens in directive mode; the box\'s Edit at its top right goes to edit mode', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'directive' });
    assert.equal(tab.document.documentElement.getAttribute('data-hrv-mode'), 'directive');
    tab.open('p');
    const edit = tab.box().querySelector('.hrv-head .hrv-to-edit');
    assert.equal(edit.textContent, 'Edit ⌘\\', 'the button names its key');
    tab.click(edit);
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(tab.tucked(), 'the box tucks');
    assert.equal(tab.el('p').getAttribute(EDITABLE), 'plaintext-only', 'the paragraph edits in place');
    tab.close();
  }));

test('a scope with no editing state shows no Edit', () =>
  withServer(async (s) => {
    s.write('shapes.html', '<p>words</p><hr>');
    const tab = await openTab(s, 'shapes.html');
    tab.open('hr');
    assert.equal(tab.box().querySelector('.hrv-to-edit'), null);
    tab.close();
  }));

test('⌘\\ switches the mode with nothing open, and the docket names the mode and the key', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    assert.equal(tab.mode(), 'edit mode');
    const key = () => tab.layer.querySelector('.hrv-docket .hrv-mode-key');
    assert.equal(key().textContent, '⌘\\ directive mode', 'the key, and the mode it goes to');
    assert.ok(key().classList.contains('hrv-switch'), 'styled as the editing tag\'s key');
    assert.match(tab.layer.querySelector('.hrv-docket-main').title, /Click, ⌘\\, or m, for directive mode/);
    assert.ok(modeKey(tab), 'the tool takes ⌘\\');
    assert.equal(tab.mode(), 'directive mode');
    assert.equal(key().textContent, '⌘\\ edit mode');
    assert.match(tab.layer.querySelector('.hrv-docket-main').title, /Click, ⌘\\, or m, for edit mode/);
    assert.equal(tab.box(), null, 'nothing opens');
    tab.click(key());
    assert.equal(tab.mode(), 'edit mode', 'a click on the key switches, once');
    tab.click(key());
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(modeKey(tab, tab.document.body, { ctrlKey: true }), 'Ctrl+\\ too');
    assert.equal(tab.mode(), 'edit mode');
    assert.equal(tab.key('\\'), false, 'a bare \\ is the page\'s');
    assert.equal(tab.mode(), 'edit mode');
    tab.close();
  }));

// The box, the markdown field, and an image's or label's field keep their keys from the page;
// ⌘\ reaches the tool from them in the capture phase, which linkedom lacks. The tab presses ⌘\
// on the body or the text in place; browser-mode-switch.test.mjs presses it in each field.
test('⌘\\ works from the text in place, where m types', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    assert.equal(tab.key('m', {}, p), false, 'm in the text types');
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(modeKey(tab, p), 'from the text in place');
    assert.equal(tab.mode(), 'directive mode');
    tab.close();
  }));

test('edit to directive while typing in place: the edit saves, the text leaves place, the box shows on it with focus in the directive', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    edit(tab, p, 'First paragraph, typed');
    modeKey(tab, p);
    assert.equal(p.hasAttribute(EDITABLE), false, 'the text is not in place');
    assert.ok(tab.box(), 'the box in sight');
    assert.equal(tab.tucked(), null);
    assert.match(tab.box().getAttribute('aria-label'), /^p · First paragraph/, 'on the same element');
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    assert.ok(tag(tab).hidden, 'no editing tag');
    await until(() => s.read('page.html').includes('First paragraph, typed'));
    tab.type('tighten this');
    tab.done();
    await until(() => s.announcements().length === 1);
    const said = JSON.stringify(s.announcements()[0]);
    assert.match(said, /First paragraph, typed/, 'one Done carries the edit');
    assert.match(said, /tighten this/, 'and the directive');
    tab.close();
  }));

test('edit to directive with the markdown in the page: the field leaves, the element shows, the box shows on it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('ul');
    assert.ok(inPage(tab));
    modeKey(tab);
    assert.equal(inPage(tab), null);
    assert.equal(tab.el('ul').hasAttribute(HIDDEN), false, 'the list shows');
    assert.match(tab.box().getAttribute('aria-label'), /^ul/);
    assert.ok(tab.document.activeElement === tab.field());
    tab.close();
  }));

test('directive to edit: the text goes in place with the caret, the box tucks, and the directive written stays', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    modeKey(tab);
    const p = tab.el('p');
    assert.equal(tab.mode(), 'edit mode');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only');
    assert.ok(tab.document.activeElement === p, 'the caret in the text');
    assert.ok(tab.tucked(), 'the box tucked');
    assert.ok(tab.marker('p'), 'behind the pencil');
    assert.equal(tab.field().value, 'say more', 'the directive stays');
    assert.deepEqual([tag(tab).hidden, tag(tab).querySelector('.hrv-editing-mode').textContent], [false, 'Text']);
    tab.click(tab.marker('p'));
    assert.equal(tab.field().value, 'say more');
    tab.done();
    await until(() => s.read('page.html').includes('say more'));
    assert.equal((s.read('page.html').match(/say more/g) || []).length, 1, 'the directive once');
    tab.close();
  }));

test('directive to edit: a list\'s markdown goes in the page, an image opens its popover, an hr keeps its box in sight', () =>
  withServer(async (s) => {
    s.write('mixed.html', '<p>x</p><ul><li>one</li><li>two</li></ul><p><img src="pic.svg" alt="pic"></p><hr><p>y</p>');
    const tab = await openTab(s, 'mixed.html');
    tab.open('ul');
    modeKey(tab);
    assert.ok(inPage(tab), 'the list\'s markdown in the page');
    assert.ok(tab.document.activeElement === inPage(tab));
    assert.ok(tab.tucked());
    modeKey(tab);
    tab.open('img');
    modeKey(tab);
    assert.ok(tab.layer.querySelector('.hrv-image-ask'), 'the image\'s popover');
    modeKey(tab);
    assert.equal(tab.layer.querySelector('.hrv-image-ask'), null, 'the popover goes');
    tab.open('hr');
    modeKey(tab);
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(tab.box(), 'an hr has no editing state: its box stays in sight');
    tab.close();
  }));

test('m and a click on the docket switch with a box open too, and keep it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    tab.click(tab.layer.querySelector('.hrv-docket-main'));
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(tab.box(), 'the box shows on the paragraph');
    tab.document.activeElement.blur?.();
    tab.key('m');
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(tab.tucked(), 'and tucks again');
    tab.close();
  }));

// Directive mode, the box open on an element: a click on that element, where no smaller scope
// is, is ⌘\ there, with the caret where the click landed (browser-mode-switch.test.mjs).
test('directive mode, the box on a paragraph: a click on it switches to edit mode there, one session', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    const p = tab.el('p');
    tab.click(p);
    assert.equal(tab.mode(), 'edit mode');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only', 'the text in place');
    assert.ok(tab.document.activeElement === p, 'the caret in the text');
    assert.ok(tab.tucked(), 'the box tucked');
    assert.equal(tab.box(), null);
    assert.equal(tab.field().value, 'say more', 'the directive stays');
    assert.equal(tag(tab).hidden, false, 'the editing tag');
    edit(tab, p, 'First paragraph, typed');
    await until(() => s.read('page.html').includes('First paragraph, typed'));
    tab.done();
    await until(() => s.announcements().length === 1);
    const said = JSON.stringify(s.announcements()[0]);
    assert.match(said, /First paragraph, typed/, 'one Done carries the edit');
    assert.match(said, /say more/, 'and the directive');
    tab.close();
  }));

test('directive mode, the box on a list: a click on an item moves the box there in directive mode; a second click edits it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('ul');
    const li = tab.el('li');
    tab.click(li);
    assert.equal(tab.mode(), 'directive mode', 'the mode stays');
    assert.match(tab.box().getAttribute('aria-label'), /^li/, 'the box on the item');
    assert.equal(li.hasAttribute(EDITABLE), false, 'nothing edits');
    tab.click(li);
    assert.equal(tab.mode(), 'edit mode');
    assert.equal(li.getAttribute(EDITABLE), 'plaintext-only');
    assert.ok(tab.tucked());
    tab.close();
  }));

test('directive mode, the box on a list: a click on the list itself puts its markdown in the page', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('ul');
    tab.click(tab.el('ul'));
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(inPage(tab), 'the list\'s markdown in the page');
    assert.ok(tab.tucked());
    tab.close();
  }));

test('directive mode: a click on the image its box is on opens its popover; on the hr its box is on, nothing changes', () =>
  withServer(async (s) => {
    s.write('mixed.html', '<p>x</p><p><img src="pic.svg" alt="pic"></p><hr><p>y</p>');
    const tab = await openTab(s, 'mixed.html');
    tab.open('img');
    tab.click(tab.el('img'));
    assert.equal(tab.mode(), 'edit mode');
    assert.ok(tab.layer.querySelector('.hrv-image-ask'), 'the image\'s popover');
    modeKey(tab);
    tab.open('hr');
    tab.click(tab.el('hr'));
    assert.equal(tab.mode(), 'directive mode', 'the mode stays');
    assert.ok(tab.box(), 'the box in sight');
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    tab.close();
  }));
