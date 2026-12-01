// Scopes that edit in a field of their own in edit mode: an svg label edits in a field laid over
// it, an image's alt and src in a popover under it, and a link that is its own scope edits its
// text in place and its address with ⌘K. A file of its own, so it runs beside the other tab tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until } from './client-lib.mjs';

const SVG = '<p>before</p><svg viewBox="0 0 100 40"><rect width="40" height="20"></rect>' +
  '<text x="50" y="20" text-anchor="middle" font-size="10">Ingest</text><text x="4" y="30">two <tspan>lines</tspan></text></svg>';

const labelField = (tab) => tab.layer.querySelector('.hrv-label-ask');
const imageField = (tab, name) => tab.layer.querySelector(`.hrv-image-ask input[name="${name}"]`);

function key(tab, target, k, init = {}) {
  const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
  Object.assign(e, { key: k }, init);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

test('a click on an svg label lays a field over it, holding its text; Enter saves and closes the box', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    tab.open('text');
    const field = labelField(tab);
    assert.ok(field, 'the field over the label');
    assert.equal(field.value, 'Ingest');
    assert.equal(tab.box(), null, 'no box in sight');
    assert.ok(tab.tucked());
    assert.ok(tab.el('text').hasAttribute('data-hrv-relabel'), 'the label hides under the field');
    assert.ok(tab.document.activeElement === field);
    field.value = 'Ingest & store';
    assert.ok(key(tab, field, 'Enter'));
    assert.equal(labelField(tab), null);
    assert.equal(tab.tucked(), null, 'Enter is Done');
    assert.equal(tab.el('text').hasAttribute('data-hrv-relabel'), false);
    await until(() => s.read('svg.html').includes('text-anchor="middle" font-size="10">Ingest &amp; store</text>'));
    await until(() => s.announcements().length === 1);
    assert.deepEqual(s.announcements()[0].revision, { before: 'Ingest', after: 'Ingest & store' });
    await until(() => tab.el('svg text').textContent === 'Ingest & store');
    tab.close();
  }));

test('Escape in a label\'s field closes the box with the label as it was', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    const before = s.read('svg.html');
    tab.open('text');
    labelField(tab).value = 'never mind';
    key(tab, labelField(tab), 'Escape');
    assert.equal(labelField(tab), null);
    assert.equal(tab.tucked(), null);
    assert.equal(tab.el('text').textContent, 'Ingest');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.read('svg.html'), before);
    assert.equal(s.announcements().length, 0);
    tab.close();
  }));

test('a click away from a label\'s field saves it', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    tab.open('text');
    labelField(tab).value = 'Store';
    tab.open('p');
    assert.equal(labelField(tab), null);
    await until(() => s.read('svg.html').includes('>Store</text>'));
    assert.equal(tab.el('p').getAttribute('contenteditable'), 'plaintext-only', 'the click edits what it landed on');
    tab.close();
  }));

test('the label\'s field takes its type at its drawn size, and grows from its anchor', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    const style = { 'font-size': '10px', 'font-family': 'Georgia', 'font-weight': '700', 'text-anchor': 'middle', fill: 'rgb(1, 2, 3)' };
    tab.context.getComputedStyle = () => ({ getPropertyValue: (p) => style[p] ?? '' });
    const label = tab.el('text');
    label.getBoundingClientRect = () => ({ left: 100, right: 160, top: 50, bottom: 70, width: 60, height: 20 });
    label.getScreenCTM = () => ({ a: 2, b: 0 });   // the drawing is drawn at twice its size
    tab.open('text');
    const field = labelField(tab);
    assert.match(field.style.getPropertyValue('font'), /700 20px Georgia/);
    assert.equal(field.style.getPropertyValue('color'), 'rgb(1, 2, 3)');
    assert.equal(field.style.getPropertyValue('text-align'), 'center');
    const center = () => parseFloat(field.style.getPropertyValue('left')) + parseFloat(field.style.getPropertyValue('width')) / 2;
    assert.equal(center(), 130, 'centered on the label');
    const width = parseFloat(field.style.getPropertyValue('width'));
    field.value = 'Ingest, then store it all';
    field.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
    assert.ok(parseFloat(field.style.getPropertyValue('width')) > width, 'it grows');
    assert.equal(center(), 130, 'from the middle');
    style['text-anchor'] = 'end';
    field.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
    assert.equal(parseFloat(field.style.getPropertyValue('left')) + parseFloat(field.style.getPropertyValue('width')), 160, 'an end anchor grows leftward');
    tab.close();
  }));

test('a shape, or a label holding a tspan, opens the box', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html', { mode: 'edit' });
    tab.open('rect');
    assert.ok(tab.box(), 'a shape opens the box');
    assert.equal(labelField(tab), null);
    tab.open('text:nth-of-type(2)');
    assert.ok(tab.box(), 'so does a label with a tspan');
    assert.match(tab.box().querySelector('.hrv-what').textContent, /^text /);
    assert.equal(labelField(tab), null);
    tab.close();
  }));

test('in directive mode a label opens the box, as before', () =>
  withServer(async (s) => {
    s.write('svg.html', SVG);
    const tab = await openTab(s, 'svg.html');
    tab.open('text');
    assert.ok(tab.box());
    assert.equal(labelField(tab), null);
    tab.close();
  }));

test('a click on an image opens a popover with its alt and src; Enter sets them', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('img');
    assert.equal(tab.box(), null);
    assert.ok(tab.tucked());
    assert.equal(imageField(tab, 'alt').value, 'pic');
    assert.equal(imageField(tab, 'src').value, 'pic.svg');
    assert.deepEqual([...tab.layer.querySelectorAll('.hrv-image-ask label span')].map((x) => x.textContent), ['Alt text', 'Source']);
    assert.ok(tab.document.activeElement === imageField(tab, 'alt'));
    imageField(tab, 'alt').value = 'a drawing';
    imageField(tab, 'src').value = ' other.svg ';
    key(tab, imageField(tab, 'src'), 'Enter');
    assert.equal(tab.layer.querySelector('.hrv-image-ask'), null);
    assert.equal(tab.tucked(), null);
    assert.equal(tab.el('img').getAttribute('src'), 'other.svg', 'the page shows it at once');
    await until(() => /<img data-hrv="\d+" src="other.svg" alt="a drawing">/.test(s.read('page.html')));
    await until(() => s.announcements().length === 1);
    assert.deepEqual(s.announcements()[0].revision, { before: '![pic](pic.svg)', after: '![a drawing](other.svg)' });
    tab.close();
  }));

test('Escape in the image popover changes nothing; an empty src is no change', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    const before = s.read('page.html');
    tab.open('img');
    imageField(tab, 'alt').value = 'gone';
    key(tab, imageField(tab, 'alt'), 'Escape');
    assert.equal(tab.tucked(), null);
    assert.equal(tab.el('img').getAttribute('alt'), 'pic');
    tab.open('img');
    imageField(tab, 'src').value = '';
    key(tab, imageField(tab, 'src'), 'Enter');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.read('page.html'), before);
    tab.close();
  }));

test('the popover\'s ✎ ⌘\\ is ⌘\\: it saves what the popover holds and shows the box in directive mode', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    tab.open('img');
    assert.ok(tab.marker('img') === null, 'no pencil marker');
    imageField(tab, 'alt').value = 'a drawing';
    const pencil = tab.layer.querySelector('.hrv-image-ask .hrv-to-directive');
    assert.equal(pencil.title, 'Leave a directive (⌘\\)');
    assert.equal(pencil.textContent, '⌘\\');
    assert.ok(pencil.querySelector('.hrv-icon'), 'the pencil the markers wear');
    tab.click(pencil);
    assert.equal(tab.mode(), 'directive mode');
    assert.ok(tab.box(), 'the box in sight');
    assert.ok(tab.document.activeElement === tab.field(), 'focus in the directive');
    assert.ok(tab.layer.querySelector('.hrv-image-ask') === null, 'the popover goes');
    await until(() => /alt="a drawing"/.test(s.read('page.html')));
    tab.close();
  }));

test('an image in a paragraph edited in place opens its own popover', () =>
  withServer(async (s) => {
    s.write('inline.html', '<p>see <img src="pic.svg" alt="pic"> here</p>');
    const tab = await openTab(s, 'inline.html', { mode: 'edit' });
    tab.open('p');
    assert.equal(tab.el('p').getAttribute('contenteditable'), 'plaintext-only');
    tab.open('img');
    assert.ok(imageField(tab, 'alt'), 'the popover');
    assert.equal(tab.el('p').hasAttribute('contenteditable'), false, 'the paragraph\'s box closed');
    assert.match(tab.tucked().querySelector('.hrv-what').textContent, /^img/);
    tab.close();
  }));

test('a link that is its own scope edits its text in place, and ⌘K its address', () =>
  withServer(async (s) => {
    s.write('nav.html', '<nav><a href="one.html">One</a> <a href="two.html">Two</a></nav><p>see <a href="x.html">x</a></p>');
    const tab = await openTab(s, 'nav.html', { mode: 'edit' });
    const click = new tab.window.Event('click', { bubbles: true, cancelable: true });
    const a = tab.el('a');
    a.dispatchEvent(click);
    assert.ok(click.defaultPrevented, 'the link doesn\'t go');
    assert.equal(a.getAttribute('contenteditable'), 'plaintext-only');
    a.innerHTML = 'The first';
    a.dispatchEvent(new tab.window.Event('input', { bubbles: true }));
    await until(() => s.read('nav.html').includes('href="one.html">The first</a>'));
    assert.ok(key(tab, a, 'k', { metaKey: true }));
    const input = tab.layer.querySelector('.hrv-link-ask input');
    assert.equal(input.value, 'one.html');
    input.value = 'first.html';
    key(tab, input, 'Enter');
    assert.equal(a.getAttribute('href'), 'first.html');
    await until(() => s.read('nav.html').includes('href="first.html">The first</a>'));
    assert.ok(tab.document.activeElement === a, 'the caret goes back to the link');
    key(tab, a, 'Escape');
    tab.el('p a').dispatchEvent(new tab.window.Event('click', { bubbles: true, cancelable: true }));
    assert.equal(tab.el('p').getAttribute('contenteditable'), 'plaintext-only', 'a link in a paragraph edits with it');
    tab.close();
  }));
