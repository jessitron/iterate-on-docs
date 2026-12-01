// Rich edits in place: in a text scope edited where it sits, ⌘B and ⌘I mark the selection
// strong or em, and take the mark off; the browser's own formatting is refused. The tab has no
// execCommand, so the new content is set and an input fires, as client.js does without one.
// A file of its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

function press(tab, target, key, init = { metaKey: true }) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

function beforeInput(tab, el, inputType) {
  const e = new tab.window.Event('beforeinput', { bubbles: true, cancelable: true });
  e.inputType = inputType;
  el.dispatchEvent(e);
  return e.defaultPrevented;
}

// The inner HTML without IDs.
const bare = (el) => el.innerHTML.replace(/ data-hrv="[^"]*"/g, '');

test('⌘B marks the selection strong, and it saves; the selection stays on the marked text', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    tab.select(p.firstChild, 6, p.firstChild, 15);
    assert.ok(press(tab, p, 'b'), 'the browser does nothing with it');
    assert.equal(bare(p), 'First <strong>paragraph</strong>');
    assert.equal(tab.selected(), 'paragraph');
    await until(() => s.read('page.html').includes('First <strong>paragraph</strong></p>'));
    tab.close();
  }));

test('⌘I marks the selection em, across a mark\'s edge; Ctrl works too', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p:nth-of-type(2)');
    const p = tab.el('p:nth-of-type(2)');
    const strong = p.querySelector('strong');
    tab.select(p.firstChild, 0, strong.firstChild, 2);
    assert.ok(press(tab, p, 'i', { ctrlKey: true }));
    assert.equal(bare(p), '<em>Second </em><strong><em>bo</em>ld</strong> paragraph');
    assert.equal(tab.selected(), 'Second …bo');
    await until(() => s.read('page.html').includes('<em>Second </em><strong'));
    tab.close();
  }));

test('⌘B in bold takes the mark off: a selection splits it, a caret unwraps the run', () =>
  withServer(async (s) => {
    s.write('bold.html', '<p>a <strong>bold words here</strong> b</p>');
    const tab = await openTab(s, 'bold.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    const text = p.querySelector('strong').firstChild;
    tab.select(text, 5, text, 10);
    press(tab, p, 'b');
    assert.equal(bare(p), 'a <strong>bold </strong>words<strong> here</strong> b');
    assert.equal(tab.selected(), 'words');
    tab.select(p.querySelector('strong').firstChild, 2);
    press(tab, p, 'b');
    assert.equal(bare(p), 'a bold words<strong> here</strong> b');
    await until(() => s.read('bold.html').includes('a bold words<strong> here</strong> b'));
    tab.close();
  }));

test('⌘B over bold and plain marks it all, as one strong', () =>
  withServer(async (s) => {
    s.write('mixed.html', '<p>one <strong>two</strong> three</p>');
    const tab = await openTab(s, 'mixed.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    tab.select(p.firstChild, 0, p.lastChild, 6);
    press(tab, p, 'b');
    assert.equal(bare(p), '<strong>one two three</strong>');
    tab.close();
  }));

test('a caret outside a mark, or ⌘B outside the text, changes nothing', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    tab.select(p.firstChild, 3);
    press(tab, p, 'b');
    assert.equal(bare(p), 'First paragraph');
    tab.select(tab.el('h1').firstChild, 0, tab.el('h1').firstChild, 5);
    press(tab, p, 'b');
    assert.equal(bare(tab.el('h1')), 'Title');
    tab.close();
  }));

test('formatBold and formatItalic, should a browser send them, mark the text; every other format is refused', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    tab.select(p.firstChild, 0, p.firstChild, 5);
    assert.ok(beforeInput(tab, p, 'formatItalic'));
    assert.equal(bare(p), '<em>First</em> paragraph');
    for (const t of ['formatUnderline', 'formatStrikeThrough', 'formatFontColor', 'formatJustifyCenter', 'formatSuperscript']) {
      assert.ok(beforeInput(tab, p, t), t);
    }
    assert.equal(bare(p), '<em>First</em> paragraph');
    assert.equal(beforeInput(tab, p, 'insertText'), false, 'typing goes on');
    assert.equal(beforeInput(tab, p, 'insertFromPaste'), false, 'paste is plaintext-only\'s: it lands as text');
    tab.close();
  }));

test('with execCommand, the marks go in through insertHTML in a host made richly editable for the call', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    const calls = [];
    tab.document.execCommand = (name, ui, html) => {
      calls.push([name, html, p.getAttribute('contenteditable')]);
      p.innerHTML = html;
      p.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
      return true;
    };
    tab.select(p.firstChild, 0, p.firstChild, 5);
    press(tab, p, 'b');
    assert.deepEqual(calls.map(([n, h, e]) => [n, h.replace(/ data-hrv="[^"]*"/g, ''), e]), [['insertHTML', '<strong>First</strong> paragraph', 'true']]);
    assert.equal(p.getAttribute('contenteditable'), 'plaintext-only');
    await until(() => s.read('page.html').includes('<strong>First</strong> paragraph</p>'));
    tab.close();
  }));

const ask = (tab) => tab.layer.querySelector('.hrv-link-ask input');

function answer(tab, value, key = 'Enter') {
  const input = ask(tab);
  input.value = value;
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  e.key = key;
  input.dispatchEvent(e);
}

test('⌘K asks for an address under the text; Enter links the selection, and it saves', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    tab.select(p.firstChild, 6, p.firstChild, 15);
    assert.ok(press(tab, p, 'k'));
    assert.ok(ask(tab), 'the field');
    assert.ok(tab.document.activeElement === ask(tab), 'focus in it');
    assert.ok(tab.tucked(), 'the box stays open');
    answer(tab, ' other.html#top ');
    assert.equal(ask(tab), null);
    assert.ok(tab.document.activeElement === p, 'focus back in the text');
    assert.equal(bare(p), 'First <a href="other.html#top">paragraph</a>');
    assert.equal(tab.selected(), 'paragraph');
    await until(() => /First <a data-hrv="[^"]+" href="other\.html#top">paragraph<\/a><\/p>/.test(s.read('page.html')));
    tab.close();
  }));

test('⌘K in a link shows its address; Enter changes it, and an empty one takes the link off', () =>
  withServer(async (s) => {
    s.write('link.html', '<p>see <a href="old.html">the page</a> now</p>');
    const tab = await openTab(s, 'link.html', { mode: 'edit' });
    tab.open('p');
    const p = tab.el('p');
    const text = () => p.querySelector('a').firstChild;
    tab.select(text(), 0, text(), 3);
    press(tab, p, 'k');
    assert.equal(ask(tab).value, 'old.html');
    answer(tab, 'new.html');
    assert.equal(bare(p), 'see <a href="new.html">the page</a> now');
    tab.select(text(), 4, text(), 8);
    press(tab, p, 'k');
    answer(tab, '');
    assert.equal(bare(p), 'see the page now');
    await until(() => s.read('link.html').includes('see the page now'));
    tab.close();
  }));

test('⌘K: Escape leaves the text as it was; a caret, or a selection across a mark\'s edge, makes no link', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('p:nth-of-type(2)');
    const p = tab.el('p:nth-of-type(2)');
    const before = bare(p);
    tab.select(p.firstChild, 0, p.firstChild, 6);
    press(tab, p, 'k');
    answer(tab, 'x.html', 'Escape');
    assert.equal(ask(tab), null);
    assert.equal(bare(p), before);
    assert.ok(tab.tucked(), 'Escape in the field leaves the box open');
    tab.select(p.firstChild, 2);
    press(tab, p, 'k');
    assert.equal(ask(tab), null, 'a caret asks nothing');
    tab.select(p.firstChild, 0, p.querySelector('strong').firstChild, 2);
    press(tab, p, 'k');
    answer(tab, 'x.html');
    assert.equal(bare(p), before);
    tab.close();
  }));
