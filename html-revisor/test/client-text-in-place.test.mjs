// Text in place: with the box open on a text scope, its text edits where it sits on the page,
// contenteditable="plaintext-only", and saves through the html PUT. A file of its own, so it
// runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const EDITABLE = 'contenteditable';

function press(tab, target, key, init = {}) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

// What the browser fires as you type: beforeinput, then the DOM changes, then input.
function edit(tab, el, html) {
  el.innerHTML = html;
  el.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
}

function beforeInput(tab, el, inputType) {
  const e = new tab.window.Event('beforeinput', { bubbles: true, cancelable: true });
  e.inputType = inputType;
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

const inPage = (tab) => tab.document.getElementById('hrv-in-page');

test('the box open on a text scope puts its text in place; a list, an image, or a closed box does not', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const p = tab.el('p');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only');
    assert.ok(!tab.tucked().querySelector('textarea.hrv-text'), 'the box holds no markdown field');
    tab.edit('ul');
    assert.equal(p.hasAttribute(EDITABLE), false, 'one element at a time');
    assert.equal(tab.el('ul').hasAttribute(EDITABLE), false, 'a list holds blocks: it edits as markdown');
    tab.edit('li');
    assert.equal(tab.el('li').getAttribute(EDITABLE), 'plaintext-only', 'an item of text is a text scope');
    tab.edit('pre');
    assert.equal(tab.el('pre').getAttribute(EDITABLE), 'plaintext-only');
    tab.edit('img');
    assert.equal(tab.el('pre').hasAttribute(EDITABLE), false);
    tab.done();
    assert.equal(tab.document.querySelectorAll(`[${EDITABLE}]`).length, 0, 'closed, nothing is editable');
    tab.close();
  }));

test('typing in place saves the html; the element stays under the caret, the markdown field follows, and the page takes the file\'s HTML on close', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p:nth-of-type(2)');
    const p = tab.el('p:nth-of-type(2)');
    const id = p.getAttribute('data-hrv');
    const strong = p.querySelector('strong').getAttribute('data-hrv');
    edit(tab, p, `Second <strong${strong ? ` data-hrv="${strong}"` : ''}>bold</strong> <b>new</b> paragraph&nbsp;`);
    await until(() => tab.hint() === 'saved');
    assert.match(s.read('page.html'), /Second <strong>bold<\/strong> <strong>new<\/strong> paragraph<\/p>/);
    assert.ok(tab.el(`[data-hrv="${id}"]`) === p, 'the same element: the caret stays where it is');
    assert.equal(p.getAttribute(EDITABLE), 'plaintext-only');
    assert.equal(tab.content().value, 'Second **bold** **new** paragraph', 'the markdown, at ⌘/, follows the page');
    tab.done();
    await until(() => tab.el(`[data-hrv="${id}"]`) !== p);
    const now = tab.el(`[data-hrv="${id}"]`);
    assert.equal(now.innerHTML, 'Second <strong>bold</strong> <strong>new</strong> paragraph', 'the page shows what the file holds');
    assert.equal(now.hasAttribute(EDITABLE), false);
    await until(() => s.announcements().length === 1);
    assert.deepEqual(s.announcements()[0].revision, { before: 'Second **bold** paragraph', after: 'Second **bold** **new** paragraph' });
    tab.close();
  }));

test('directive mode edits nothing: a click on a text scope shows the box with focus in the directive, the text as it was, no tag, and ⌘/ does nothing', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    assert.ok(tab.box());
    assert.ok(tab.document.activeElement === tab.field(), 'the directive takes focus');
    assert.equal(tab.el('p').hasAttribute(EDITABLE), false, 'the text is not in place');
    assert.ok(tab.layer.querySelector('.hrv-editing').hidden, 'no editing tag');
    press(tab, tab.field(), '/', { metaKey: true });
    assert.equal(inPage(tab), null, '⌘/ puts no markdown in the page');
    assert.equal(tab.el('p').hasAttribute(EDITABLE), false);
    tab.open('ul');
    assert.equal(inPage(tab), null, 'a scope that holds blocks keeps its markdown out of the page');
    assert.ok(tab.layer.querySelector('.hrv-editing').hidden);
    tab.close();
  }));

test('a click in the text keeps the box where it is; a link there goes nowhere', () =>
  withServer(async (s) => {
    s.write('link.html', '<p>see <a href="other.html">the other page</a> now</p><p>next</p>');
    const tab = await openTab(s, 'link.html');
    tab.edit('p');
    const box = tab.tucked();
    const link = tab.el('a');
    const click = new tab.window.Event('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    assert.ok(tab.tucked() === box, 'the same box, on the paragraph');
    assert.ok(click.defaultPrevented, 'the link doesn\'t go');
    assert.match(tab.tucked().getAttribute('aria-label'), /^p /);
    tab.close();
  }));

test('Enter adds a line in a paragraph and a pre, and none in an item', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('li');
    const li = tab.el('li');
    assert.ok(beforeInput(tab, li, 'insertLineBreak'));
    assert.ok(beforeInput(tab, li, 'insertParagraph'));
    assert.equal(beforeInput(tab, li, 'insertText'), false, 'typing goes on');
    assert.ok(press(tab, li, 'Enter'));
    for (const tag of ['p', 'pre']) {
      tab.edit(tag);
      const el = tab.el(tag);
      assert.equal(beforeInput(tab, el, 'insertLineBreak'), false, tag);
      assert.equal(press(tab, el, 'Enter'), false, tag);
    }
    tab.close();
  }));

test('lines typed in a paragraph save as <br>s while you edit, and as paragraphs in a div at Done, announced as one revision', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const p = tab.el('p');
    const id = p.getAttribute('data-hrv');
    edit(tab, p, 'One\ntwo');
    await until(() => tab.hint() === 'saved');
    assert.match(s.read('page.html'), /One<br>\s*two/);
    assert.ok(tab.el(`[data-hrv="${id}"]`) === p, 'the p stays under the caret');
    tab.done();
    await until(() => tab.el(`div[data-hrv="${id}"]`));
    assert.deepEqual([...tab.el(`div[data-hrv="${id}"]`).children].map((c) => [c.localName, c.textContent]), [['p', 'One'], ['p', 'two']]);
    await until(() => s.announcements().length === 1);
    assert.equal(s.announcements()[0].revision.after, 'One\n\ntwo');
    tab.close();
  }));

test('Done on the keystroke, and the paragraph opened again before the answer: the lines still become paragraphs', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    const real = tab.context.fetch;
    tab.context.fetch = async (...args) => {
      const res = await real(...args);
      await new Promise((r) => setTimeout(r, 50));
      return res;
    };
    tab.edit('p');
    const p = tab.el('p');
    const id = p.getAttribute('data-hrv');
    edit(tab, p, 'One\ntwo');
    tab.done();
    tab.edit(`[data-hrv="${id}"]`);
    assert.equal(p.hasAttribute(EDITABLE), false, 'no text in place until the answer');
    await until(() => tab.el(`div[data-hrv="${id}"]`));
    assert.match(s.read('page.html'), /<p[^>]*>One<\/p>\s*<p[^>]*>two<\/p>/);
    tab.close();
  }));

test('keys in the text: Escape closes the box; ⌘/ swaps text and markdown', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const p = tab.el('p');
    edit(tab, p, 'First paragraph, typed');
    assert.ok(press(tab, p, '/', { metaKey: true }), '⌘/ in the text');
    const field = inPage(tab);
    assert.ok(field, 'the markdown goes in the page');
    assert.equal(p.hasAttribute(EDITABLE), false, 'the text isn\'t in place behind the field');
    await until(() => field.value === 'First paragraph, typed');   // the field takes the save's markdown
    assert.ok(press(tab, field, '/', { metaKey: true }));
    assert.equal(inPage(tab), null);
    assert.equal(tab.el('p').getAttribute(EDITABLE), 'plaintext-only', 'the text is back in place');
    assert.ok(press(tab, tab.el('p'), 'Escape'));
    assert.equal(tab.box(), null);
    tab.close();
  }));

test('a markdown edit in the page swaps the element in, and at ⌘/ the new one is in place', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const id = tab.idOf('p');
    const old = tab.el('p');
    const field = tab.content();
    tab.type('First *paragraph*', field);
    await until(() => tab.el(`[data-hrv="${id}"]`) !== old);
    press(tab, field, '/', { metaKey: true });
    const now = tab.el(`[data-hrv="${id}"]`);
    assert.equal(now.innerHTML, 'First <em>paragraph</em>');
    assert.equal(now.getAttribute(EDITABLE), 'plaintext-only');
    edit(tab, now, 'First <em>paragraph</em>, then more');
    await until(() => tab.content().value === 'First *paragraph*, then more');   // the last edit was in the page: the field follows it
    assert.match(s.read('page.html'), /First <em>paragraph<\/em>, then more/);
    tab.close();
  }));

test('in place, an edit on an element that changed on disk is refused, and the text keeps your words until the box closes', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const p = tab.el('p');
    s.write('page.html', s.read('page.html').replace('First paragraph', 'First paragraph, from an editor'));
    await until(() => tab.message() === 'this element changed; close the box to see it');
    const onDisk = s.read('page.html');
    edit(tab, p, 'First paragraph, mine');
    await until(() => tab.hint() === 'not saved');
    assert.match(tab.message(), /^this changed while your box was open/);
    assert.equal(s.read('page.html'), onDisk);
    assert.equal(p.textContent, 'First paragraph, mine');
    tab.done();
    await until(() => tab.el('p').textContent === 'First paragraph, from an editor');
    tab.close();
  }));

test('blank text saves nothing', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('h1');
    const before = s.read('page.html');
    edit(tab, tab.el('h1'), '&nbsp;<br>');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.read('page.html'), before);
    tab.close();
  }));
