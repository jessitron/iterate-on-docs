// Stepping up: the box's bar names the element you hit, then each scope that holds it. A click
// on one, or ⌘> and ⌘<, moves the box there. A file of its own, so it runs beside the other
// tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const HIDDEN = 'data-hrv-in-markdown';

function press(tab, target, key, init = {}) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

const up = (tab, target = tab.field()) => press(tab, target, '>', { metaKey: true, shiftKey: true, code: 'Period' });
const down = (tab, target = tab.field()) => press(tab, target, '<', { metaKey: true, shiftKey: true, code: 'Comma' });
const bar = (tab) => tab.layer.querySelector('.hrv-box .hrv-up');
const steps = (tab) => [...bar(tab).querySelectorAll('.hrv-up-step')].map((b) => b.textContent);
const at = (tab) => bar(tab).querySelector('[aria-current]')?.textContent;
const stepTo = (tab, name) => [...bar(tab).querySelectorAll('.hrv-up-step')].find((b) => b.textContent === name);
const what = (tab) => tab.box().querySelector('.hrv-what').textContent;
const turnsInFile = (text) => [...text.matchAll(/<!-- @AI: (.*?) -->/g)].map((m) => m[1]);

const NESTED = `<html><head><title>t</title></head><body>
  <section>
    <h2>Pipeline</h2>
    <svg viewBox="0 0 100 40"><g class="box"><rect width="40" height="20"></rect><text x="4" y="14">Ingest</text></g></svg>
    <table><tbody><tr><td>Ana</td><td>Ben</td></tr></tbody></table>
  </section>
</body></html>`;

test('the bar names what you hit, then each scope that holds it; a click on one moves the box there, and ⌘> and ⌘< step', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('li');
    assert.deepEqual(steps(tab), ['li', 'ul'], 'body is no step');
    assert.equal(at(tab), 'li');
    tab.click(stepTo(tab, 'ul'));
    assert.equal(what(tab), 'ul · one two');
    assert.deepEqual(steps(tab), ['li', 'ul'], 'the bar keeps what you hit');
    assert.equal(at(tab), 'ul');
    assert.equal(up(tab), true, 'the box takes ⌘> at the outermost too');
    assert.equal(at(tab), 'ul', 'nothing past it');
    assert.ok(down(tab), 'the box takes ⌘<');
    assert.equal(what(tab), 'li · one');
    assert.ok(up(tab));
    assert.equal(at(tab), 'ul');

    tab.open('h1');
    assert.equal(bar(tab).hidden, true, 'nothing holds h1 but body: no bar');
    tab.close();
  }));

test('⌘> and ⌘< by the key or by the comma and period keys, Ctrl off a Mac; ⌘. ⌘, and ⌥⌘↑ are not steps', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('li');
    assert.ok(press(tab, tab.field(), ':', { metaKey: true, shiftKey: true, code: 'Period' }), 'a layout whose ⇧. is no >');
    assert.equal(at(tab), 'ul');
    assert.ok(press(tab, tab.field(), '<', { metaKey: true, code: 'IntlBackslash' }), 'a layout with a < key of its own');
    assert.equal(at(tab), 'li');
    assert.ok(press(tab, tab.field(), '>', { ctrlKey: true, shiftKey: true, code: 'Period' }), 'Ctrl+>');
    assert.equal(at(tab), 'ul');
    press(tab, tab.field(), '<', { ctrlKey: true, shiftKey: true, code: 'Comma' });
    assert.equal(at(tab), 'li');
    for (const [key, init] of [['.', { metaKey: true, code: 'Period' }], [',', { metaKey: true, code: 'Comma' }],
      ['ArrowUp', { metaKey: true, altKey: true }], ['>', { shiftKey: true, code: 'Period' }]]) {
      press(tab, tab.field(), key, init);
      assert.equal(at(tab), 'li', `${key} ${JSON.stringify(init)} is no step`);
    }
    tab.close();
  }));

test('in an svg the bar climbs text, g, svg, then the section; from a cell it skips the row', () =>
  withServer(async (s) => {
    s.write('nested.html', NESTED);
    const tab = await openTab(s, 'nested.html');
    tab.open('svg text');
    assert.deepEqual(steps(tab), ['text', 'g', 'svg', 'section']);
    up(tab);
    up(tab);
    assert.equal(at(tab), 'svg');
    assert.ok(tab.box().getAttribute('aria-label').startsWith('svg'), 'the box is the svg\'s');
    tab.open('td');
    assert.equal(steps(tab).includes('tr'), false, 'a row is no scope');
    assert.equal(steps(tab)[0], 'td');
    assert.equal(steps(tab).at(-1), 'section');
    assert.ok(steps(tab).includes('table'));
    tab.close();
  }));

test('a directive you write in the box goes with it on a step; the one its element had stays', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('li');
    tab.type('keep me');
    await until(() => turnsInFile(s.read('page.html')).includes('keep me'));
    tab.done();
    await until(() => tab.marker('li'));

    tab.open('li');
    tab.type('widen this');
    await until(() => s.read('page.html').includes('widen this'));
    up(tab);
    assert.equal(at(tab), 'ul');
    assert.equal(tab.field().value, 'widen this', 'the field carries it');
    await until(() => turnsInFile(s.read('page.html')).length === 2);
    assert.deepEqual(turnsInFile(s.read('page.html')), ['widen this', 'keep me'], 'the li keeps its own, and loses the one written for the ul');
    tab.done();
    await until(() => tab.marker('ul'));
    assert.ok(tab.marker('li'), 'the li keeps its marker');
    tab.close();
  }));

test('a step with the markdown in the page renders the one you leave and puts the new one\'s markdown in the page', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.edit('li');
    press(tab, tab.field(), '/', { metaKey: true });
    const field = tab.document.getElementById('hrv-in-page');
    assert.equal(field.value, 'one');
    assert.ok(up(tab, field), 'the field in the page takes ⌘>');
    const now = tab.document.getElementById('hrv-in-page');
    assert.ok(now, 'the new box\'s field is in the page');
    assert.equal(now.value, '- one\n- two');
    assert.ok(now.nextSibling === tab.el('ul'), 'in the ul\'s place');
    assert.ok(tab.el('ul').hasAttribute(HIDDEN));
    assert.equal(tab.document.querySelectorAll(`[${HIDDEN}]`).length, 1, 'the li shows again, inside the hidden ul');
    assert.ok(down(tab, now));
    assert.equal(tab.document.getElementById('hrv-in-page').value, 'one', 'and back in');
    tab.close();
  }));

test('hovering a step shows its element\'s crop marks; the steps take no Tab stop', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 });
    tab.open('li');
    const marks = () => tab.layer.querySelector('.hrv-crop:not(.hrv-selected)').style.display;
    stepTo(tab, 'ul').dispatchEvent(new tab.window.Event('mouseover', { bubbles: true }));
    assert.equal(marks(), 'block');
    assert.equal(stepTo(tab, 'ul').getAttribute('tabindex'), '-1');
    tab.close();
  }));
