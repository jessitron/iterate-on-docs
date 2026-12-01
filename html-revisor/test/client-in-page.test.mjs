// Markdown in the page: ⌘/ puts the open box's markdown field into the page, in place of its
// element. The box holds no field for it. ⌘/ again brings a text scope's text back in place;
// Escape or ⌘↵ ends the edit. The editing tag says which (client-editing.test.mjs). A file of
// its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const HIDDEN = 'data-hrv-in-markdown';

// A key on target. Gives true when the tab took it.
function press(tab, target, key, init = {}) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

const inPage = (tab) => tab.document.getElementById('hrv-in-page');

test('⌘/ puts the markdown field in the page before its element, which hides; ⌘/ again takes it out of the document', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const p = tab.el('p');
    assert.ok(press(tab, tab.field(), '/', { metaKey: true }), 'the box takes ⌘/');
    const field = inPage(tab);
    assert.ok(field, 'the field is in the page');
    assert.ok(field.nextSibling === p, 'the field sits where its element is');
    assert.ok(p.hasAttribute(HIDDEN), 'the element hides');
    assert.ok(tab.document.activeElement === field, 'focus goes to the field');
    assert.equal(field.value, 'First paragraph');
    assert.ok(tab.tucked(), 'the box stays open, for the directive');
    assert.equal(tab.el('h1').hasAttribute(HIDDEN), false, 'the rest of the page doesn\'t change');

    assert.ok(press(tab, field, '/', { ctrlKey: true }), 'the field takes Ctrl-/ in the page');
    assert.ok(!inPage(tab));
    assert.ok(!field.isConnected, 'out of the document');
    assert.equal(p.hasAttribute(HIDDEN), false, 'the element shows');
    assert.equal(field.style.getPropertyValue('display'), '', 'it takes off the element\'s look');
    assert.ok(tab.tucked(), 'the box stays open');
    tab.close();
  }));

test('typing in the page saves through the markdown PUT; the answer\'s element hides behind the field, and shows on ⌘/', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    const id = tab.idOf('p');
    const field = tab.content();
    assert.ok(field);
    tab.type('First paragraph, **edited**', field);
    await until(() => tab.el(`[data-hrv="${id}"] strong`));
    assert.match(s.read('page.html'), /First paragraph, <strong>edited<\/strong>/);
    const p = tab.el(`[data-hrv="${id}"]`);
    assert.ok(p.hasAttribute(HIDDEN), 'the new element hides too');
    assert.ok(field.nextSibling === p, 'the field stays in its place');
    assert.equal(tab.document.querySelectorAll('#hrv-in-page').length, 1);
    await until(() => tab.hint() === 'saved');
    press(tab, field, '/', { metaKey: true });
    assert.equal(p.hasAttribute(HIDDEN), false);
    assert.equal(p.innerHTML, 'First paragraph, <strong>edited</strong>', 'it renders from the saved markdown');
    tab.close();
  }));

test('Escape and ⌘↵ in the page end the edit and close the box; the element shows', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('ul');
    const ul = tab.el('ul');
    let field = inPage(tab);
    assert.ok(field, 'a list edits as its markdown in the page');
    assert.equal(field.value, '- one\n- two');
    let heard = false;
    tab.document.addEventListener('keydown', () => { heard = true; });
    assert.ok(press(tab, field, 'Escape'));
    assert.equal(heard, false, 'the page\'s own shortcuts don\'t hear the field\'s keys');
    assert.ok(!inPage(tab));
    assert.ok(!tab.box(), 'the box closes');
    assert.equal(ul.hasAttribute(HIDDEN), false);

    tab.edit('ul');
    field = tab.content();
    assert.ok(press(tab, field, 'Enter', { metaKey: true }), '⌘↵ closes the box from the page');
    assert.ok(!tab.box());
    assert.ok(!inPage(tab), 'the field goes with the box');
    assert.equal(ul.hasAttribute(HIDDEN), false, 'the element shows');

    tab.edit('ul');
    tab.content();
    tab.open('h1');
    assert.ok(!inPage(tab), 'opening another box takes the field out of the page');
    assert.equal(ul.hasAttribute(HIDDEN), false);
    tab.close();
  }));

test('in the page, a content edit on an element that changed on disk is refused, and the field keeps your text', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('p');
    tab.content();
    s.write('page.html', s.read('page.html').replace('First paragraph', 'First paragraph, from an editor'));
    await until(() => tab.message() === 'this element changed; close the box to see it');
    const onDisk = s.read('page.html');
    tab.type('First paragraph, mine', inPage(tab));
    await until(() => tab.hint() === 'not saved');
    assert.match(tab.message(), /^this changed while your box was open/);
    assert.equal(s.read('page.html'), onDisk, 'the file is untouched');
    assert.equal(inPage(tab).value, 'First paragraph, mine');
    tab.done();
    await until(() => tab.el('p').textContent === 'First paragraph, from an editor');
    assert.equal(tab.el('p').hasAttribute(HIDDEN), false);
    tab.close();
  }));

test('a table cell\'s markdown stands in the page in a stand-in cell of its row; the row keeps its count of cells', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'demo.html');
    const td = tab.el('td');
    const row = td.parentNode;
    const cells = row.children.length;
    tab.edit('td');
    press(tab, tab.field(), '/', { metaKey: true });
    const field = inPage(tab);
    assert.ok(field, 'the field is in the page');
    const standIn = field.parentNode;
    assert.equal(standIn.localName, 'td');
    assert.ok(standIn.nextElementSibling === td, 'the stand-in sits just before the cell');
    assert.equal(standIn.hasAttribute('data-hrv'), false, 'the stand-in is the tool\'s, with no ID');
    assert.ok(td.hasAttribute(HIDDEN), 'the cell hides');
    assert.equal([...row.children].filter((c) => !c.hasAttribute(HIDDEN)).length, cells, 'the row shows as many cells as it had');
    press(tab, field, '/', { metaKey: true });
    assert.ok(!inPage(tab));
    assert.ok(!standIn.isConnected, 'the stand-in leaves with the field');
    assert.equal(td.hasAttribute(HIDDEN), false);
    tab.close();
  }));
