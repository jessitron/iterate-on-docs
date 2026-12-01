// The client in the tab (client-lib.mjs): threads, the docket, and focus. The sync engine's
// tests are in client-sync.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withServer, openTab, until, reply } from './client-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('the tab: typing in the box saves the directive into the file', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    assert.ok(tab.box(), 'a box opens');
    tab.type('say more');
    await until(() => s.read('page.html').includes('<!-- @AI: say more -->'));
    tab.done();
    assert.equal(tab.box(), null);
    assert.ok(tab.marker('p'), 'the paragraph has a marker');
    tab.close();
  }));

test('the tab: a click on a table row, between its cells, picks the table; a row has an ID and is no scope', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'demo.html');
    assert.ok(tab.idOf('tbody tr'), 'the row has an ID');
    tab.open('tbody tr');
    tab.type('on the table');
    await until(() => s.read('demo.html').includes('<!-- @AI: on the table -->'));
    tab.done();
    assert.ok(tab.marker('table'), 'the table has the marker');
    assert.equal(tab.marker('tbody tr'), null, 'the row has none');
    tab.close();
  }));

test('the tab: a reply to a closed box turns its marker to the bubble, without a reload', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    tab.done();
    await until(() => s.read('page.html').includes('<!-- @AI: add a diagram -->'));
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    await until(() => tab.marker('p').classList.contains('hrv-answered'));
    tab.close();
  }));

// The turns of the file's thread on the paragraph, in order.
const turnsInFile = (text) => [...text.matchAll(/<!-- (@AI|@Human): (.*?) -->/g)].map((m) => [m[1], m[2]]);

test('a reply to the open box joins its thread; what you add after it is one new turn', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    assert.equal(tab.label(), 'Directive');
    tab.type('add a diagram');
    await until(() => s.read('page.html').includes('<!-- @AI: add a diagram -->'));
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    await until(() => tab.turns().length === 2);
    assert.deepEqual(tab.turns(), [['you', 'add a diagram'], ['agent', 'Added one.']]);
    assert.equal(tab.field().value, '', 'what you sent went up into the thread');
    assert.equal(tab.label(), 'You');
    assert.ok(tab.button('Resolve'), 'Resolve shows once there is a thread');
    assert.equal(tab.message(), '', 'no notice to close the box');
    tab.type('and a caption');
    await until(() => s.read('page.html').includes('and a caption'));
    tab.done();
    await until(() => s.announcements().length === 1);
    assert.deepEqual(turnsInFile(s.read('page.html')), [['@AI', 'add a diagram'], ['@Human', 'Added one.'], ['@AI', 'and a caption']]);
    assert.deepEqual(s.announcements()[0].directive, { before: '', after: 'and a caption' }, 'Done tells what you added since the reply');
    tab.close();
  }));

test('Done after a reply came into the open box, with nothing added, announces nothing new', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    tab.done();
    await until(() => s.announcements().length === 1);
    tab.open('p');
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    await until(() => tab.turns().at(-1)[1] === 'Added one.');
    tab.done();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(s.announcements().length, 1);
    tab.close();
  }));

test('a turn typed before the tab heard of a reply is refused, and what was past the sent turn goes after the reply, once', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    await until(() => s.read('page.html').includes('<!-- @AI: add a diagram -->'));
    tab.deafen();
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    tab.type('add a diagram with arrows');
    await until(() => tab.turns().length === 2);
    assert.equal(tab.field().value, 'with arrows');
    await until(() => s.read('page.html').includes('with arrows'));
    assert.deepEqual(turnsInFile(s.read('page.html')), [['@AI', 'add a diagram'], ['@Human', 'Added one.'], ['@AI', 'with arrows']]);
    assert.equal(tab.message(), '');
    tab.close();
  }));

test('a closed box whose last turn was refused for a reply sends what is left, then Done announces it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    await until(() => s.read('page.html').includes('<!-- @AI: add a diagram -->'));
    tab.deafen();
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    tab.type('add a diagram with arrows');
    tab.done();
    await until(() => s.announcements().length === 1);
    assert.deepEqual(turnsInFile(s.read('page.html')), [['@AI', 'add a diagram'], ['@Human', 'Added one.'], ['@AI', 'with arrows']]);
    assert.deepEqual(s.announcements()[0].directive, { before: '', after: 'with arrows' });
    assert.equal(tab.message(), '');
    tab.close();
  }));

test('working: your turn is last and its box closed; the box shows the agent working, and the field adds a turn', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    assert.ok(!tab.marker('p').classList.contains('hrv-working'), 'the pencil while you write');
    tab.done();
    const working = () => tab.marker('p').classList.contains('hrv-working');
    assert.ok(working(), 'closed, the agent has it');
    assert.equal(tab.marker('p').getAttribute('aria-label'), 'Agent working on: add a diagram');
    await until(() => s.announcements().length === 1);

    tab.open('p');
    assert.deepEqual(tab.turns(), [['you', 'add a diagram'], ['agent', 'working']]);
    assert.ok(tab.layer.querySelector('.hrv-box .hrv-turn.hrv-agent .hrv-dots'), 'the agent\'s turn shows the squares');
    assert.ok(tab.layer.querySelector('.hrv-box .hrv-head .hrv-icon').classList.contains('hrv-icon-working'));
    assert.equal(tab.field().value, '', 'what you sent stays as you wrote it; the field is your next turn');
    assert.equal(tab.label(), 'You');
    assert.ok(tab.button('Resolve'));
    assert.ok(!working(), 'open, it is the pencil again');
    tab.type('and a caption');
    await until(() => s.read('page.html').includes('and a caption'));
    assert.match(s.read('page.html'), /<!-- @AI: add a diagram\nand a caption -->/);
    tab.done();
    await until(() => s.announcements().length === 2);
    assert.deepEqual(s.announcements()[1].directive, { before: 'add a diagram', after: 'add a diagram\nand a caption' });
    assert.ok(working());

    await reply(s, 'page.html', tab.idOf('p'), 'Added both.');
    await until(() => tab.marker('p').classList.contains('hrv-answered'));
    assert.ok(!working(), 'the reply ends it');
    tab.open('p');
    assert.deepEqual(tab.turns(), [['you', 'add a diagram\nand a caption'], ['agent', 'Added both.']]);
    assert.ok(!tab.layer.querySelector('.hrv-box .hrv-head .hrv-icon').classList.contains('hrv-icon-working'));
    tab.close();
  }));

test('replies off: a closed box shows no agent working, and reopened, the field holds the directive to edit in place', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('add a diagram');
    tab.done();
    await until(() => s.announcements().length === 1);
    assert.ok(!tab.marker('p').classList.contains('hrv-working'), 'the pencil: nobody has it yet');
    assert.equal(tab.marker('p').getAttribute('aria-label'), 'add a diagram');

    tab.open('p');
    assert.equal(tab.layer.querySelector('.hrv-box .hrv-thread'), null, 'no thread');
    assert.equal(tab.label(), 'Directive');
    assert.equal(tab.field().value, 'add a diagram');
    assert.ok(!tab.button('Resolve'));
    tab.type('add a table');
    await until(() => s.read('page.html').includes('<!-- @AI: add a table -->'));
    assert.ok(!s.read('page.html').includes('add a diagram'), 'edited in place, not a second turn');
    tab.done();
    await until(() => s.announcements().length === 2);
    assert.deepEqual(s.announcements()[1].directive, { before: 'add a diagram', after: 'add a table' });
    tab.close();
  }, { replies: false }));

test('the docket counts new replies in a second row, steps through them, and rings green when one comes', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    const row2 = () => tab.layer.querySelector('.hrv-docket-main.hrv-row2').textContent;
    const stacked = () => tab.docket().classList.contains('hrv-stacked');
    for (const selector of ['h1', 'p', 'li']) {
      tab.open(selector);
      tab.type('look here');
      tab.done();
    }
    await until(() => s.announcements().length === 3);
    assert.ok(!stacked(), 'no new replies: one row');
    await reply(s, 'page.html', tab.idOf('li'), 'Looked.');
    await until(stacked);
    assert.equal(row2(), '1 new reply');
    assert.ok(tab.docket().classList.contains('hrv-arrived'), 'a green ring');
    await reply(s, 'page.html', tab.idOf('h1'), 'Seen.');
    await until(() => row2() === '2 new replies');
    const [up, down] = [...tab.layer.querySelectorAll('.hrv-step.hrv-row2')];
    assert.equal(down.title, 'Next new reply');
    tab.click(down);
    assert.equal(tab.steppedTo(), 'h1', 'the first new reply in the page');
    tab.click(down);
    assert.equal(tab.steppedTo(), 'li', 'the paragraph, with no reply, is skipped');
    tab.click(down);
    assert.equal(tab.steppedTo(), 'h1', 'wraps around');
    tab.click(up);
    assert.equal(tab.steppedTo(), 'li');
    const row = tab.layer.querySelector('.hrv-docket-main.hrv-row2');
    assert.equal(row.title, 'First new reply');
    const mode = tab.mode();
    tab.click(row);
    assert.equal(tab.steppedTo(), 'h1', 'a click on the row: the first new reply');
    assert.equal(tab.mode(), mode, 'the mode stays');
    await until(() => !tab.docket().classList.contains('hrv-arrived'), 3000);
    tab.open('li');
    tab.type('thanks');
    assert.equal(row2(), '1 new reply', 'a turn takes it off the second row');
    tab.close();
  }));

test('the docket names the mode; a click on it, or m, switches it, and ⌥↓ steps in both', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html', { mode: 'edit' });
    const html = tab.document.documentElement;
    assert.equal(tab.mode(), 'edit mode', 'a page opens in edit mode');
    assert.equal(html.getAttribute('data-hrv-mode'), 'edit');
    assert.ok(tab.key('m'));
    assert.equal(tab.mode(), 'directive mode');
    assert.equal(html.getAttribute('data-hrv-mode'), 'directive');
    tab.open('p');
    tab.type('look here');
    tab.done();
    assert.ok(tab.key('ArrowDown', { altKey: true }));
    assert.equal(tab.steppedTo(), 'p', 'directive mode, it steps');
    tab.click(tab.layer.querySelector('.hrv-docket-main'));
    assert.equal(tab.mode(), 'edit mode', 'a click on the docket switches back');
    const steps = tab.steps();
    assert.ok(tab.key('ArrowDown', { altKey: true }));
    assert.equal(tab.steps(), steps + 1, 'edit mode, it steps too');
    assert.ok(!tab.key('m', { metaKey: true }), '⌘M is the browser\'s');
    const typing = tab.document.createElement('input');
    tab.document.body.appendChild(typing);
    assert.ok(!tab.key('m', {}, typing), 'an input keeps its m');
    assert.equal(tab.mode(), 'edit mode');
    tab.close();
  }));

test('switching the mode closes the box', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('h1');
    tab.type('look here');
    tab.click(tab.layer.querySelector('.hrv-docket-main'));
    assert.equal(tab.box(), null);
    assert.ok(tab.marker('h1'), 'the directive stays');
    tab.close();
  }));

const WIDGET = `<html><head><title>t</title></head><body>
  <p>Words.</p>
  <section data-no-revise><label>Name <input type="text"></label><p>Inside <a href="#x">a link</a>.</p></section>
</body></html>`;

test('data-no-revise: a click in the element is the page\'s, with no box and no focus taken', () =>
  withServer(async (s) => {
    s.write('widget.html', WIDGET);
    const tab = await openTab(s, 'widget.html');
    let heard = 0;
    tab.document.body.addEventListener('click', () => heard++);
    const clicks = ['section', 'section input', 'section a'].map((selector) => {
      const e = new tab.window.Event('click', { bubbles: true, cancelable: true });
      tab.el(selector).dispatchEvent(e);
      return e;
    });
    assert.equal(heard, 3, 'the page hears each click');
    assert.ok(clicks.every((e) => !e.defaultPrevented), 'the click keeps its natural effect');
    assert.equal(tab.box(), null, 'no box opens');
    tab.el('section input').focus();
    tab.click(tab.el('section input'));
    assert.ok(tab.document.activeElement === tab.el('section input'), 'focus stays in the input');
    tab.close();
  }));

test('data-no-revise: a click there leaves an open box open', () =>
  withServer(async (s) => {
    s.write('widget.html', WIDGET);
    const tab = await openTab(s, 'widget.html');
    tab.open('body > p');
    tab.click(tab.el('section input'));
    assert.ok(tab.box(), 'the box stays');
    tab.close();
  }));

test('data-no-revise: hovering the element shows no crop marks, and the cursor stays the page\'s', () =>
  withServer(async (s) => {
    s.write('widget.html', WIDGET);
    const tab = await openTab(s, 'widget.html');
    tab.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 });
    const hover = (selector) => tab.el(selector).dispatchEvent(new tab.window.Event('mouseover', { bubbles: true }));
    const marks = () => tab.layer.querySelector('.hrv-crop:not(.hrv-selected)').style.display;
    hover('body > p');
    assert.equal(marks(), 'block', 'an element outside it shows marks');
    hover('section a');
    assert.equal(marks(), 'none', 'one inside it shows none');
    const css = fs.readFileSync(path.join(here, '..', 'client.css'), 'utf8');
    assert.match(css, /:not\(\[data-no-revise\], \[data-no-revise\] \*, input, textarea, select, label:has\(input, textarea, select\)\) \{ cursor: copy/, 'the copy cursor skips it');
    assert.match(css, /:where\(.*\[data-no-revise\].*\{ cursor: auto; \}/, 'and does not inherit into it from a parent');
    tab.close();
  }));

const LINKS = `<html><head><title>t</title></head><body>
  <h1 id="top">Links</h1>
  <p><a id="hash" href="#top">here</a> <a id="named" href="links.html#top">here by name</a></p>
  <p><a id="page" href="other.html">another page</a> <a id="place" href="other.html#top">a place there</a></p>
  <p><a id="site" href="https://example.com/#top">another site</a></p>
</body></html>`;

// A click with these keys. The event comes back to show what became of it.
const clickWith = (tab, selector, keys) => {
  const e = new tab.window.Event('click', { bubbles: true, cancelable: true });
  Object.assign(e, keys);
  tab.el(selector).dispatchEvent(e);
  return e;
};

test('Cmd- or Ctrl-click on a link to a place in this page moves this tab there', () =>
  withServer(async (s) => {
    s.write('links.html', LINKS);
    for (const keys of [{ metaKey: true }, { ctrlKey: true }]) {
      for (const link of ['#hash', '#named']) {
        const tab = await openTab(s, 'links.html');
        assert.ok(clickWith(tab, link, keys).defaultPrevented, 'no new tab');
        assert.equal(tab.location.href, `${s.base}/links.html#top`);
        tab.close();
      }
    }
  }));

test('Cmd-click on a link to another page or site is the browser\'s, and so is Shift-Cmd-click', () =>
  withServer(async (s) => {
    s.write('links.html', LINKS);
    const tab = await openTab(s, 'links.html');
    const clicks = [
      clickWith(tab, '#page', { metaKey: true }),
      clickWith(tab, '#place', { metaKey: true }),
      clickWith(tab, '#site', { metaKey: true }),
      clickWith(tab, '#hash', { metaKey: true, shiftKey: true }),
    ];
    assert.ok(clicks.every((e) => !e.defaultPrevented), 'the browser opens these');
    assert.equal(tab.location.href, `${s.base}/links.html`);
    tab.close();
  }));

test('Cmd-click to a place in this page leaves an open box open', () =>
  withServer(async (s) => {
    s.write('links.html', LINKS);
    const tab = await openTab(s, 'links.html');
    tab.open('h1');
    clickWith(tab, '#hash', { metaKey: true });
    assert.ok(tab.box(), 'the box stays');
    tab.close();
  }));

test('edit mode: Cmd-click to a place in this page scrolls there, as in directive mode', () =>
  withServer(async (s) => {
    s.write('links.html', LINKS);
    const tab = await openTab(s, 'links.html', { mode: 'edit' });
    assert.ok(clickWith(tab, '#hash', { metaKey: true }).defaultPrevented);
    assert.match(tab.location.href, /#/);
    tab.close();
  }));

test('a marker click sets where the docket steps from, as a click on its element does', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    for (const selector of ['h1', 'p', 'li']) {
      tab.open(selector);
      tab.type('look here');
      tab.done();
    }
    tab.click(tab.marker('h1'));
    assert.ok(tab.box(), 'the marker opens a box');
    const [, down] = [...tab.layer.querySelectorAll('.hrv-step:not(.hrv-row2)')];
    tab.click(down);
    assert.equal(tab.steppedTo(), 'p', 'the next directive after the heading');
    tab.close();
  }));

// A dialog gives focus back to what opened it, so Tab goes on from the element, not the top.
// assert.ok, not equal, on elements: a failing equal prints the whole linkedom tree and hangs.
test('Done, Esc, and Cmd-Enter give focus back to the element, which keeps no tabindex after', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    const key = (init) => {
      const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
      Object.assign(e, init);
      tab.field().dispatchEvent(e);
    };
    const closers = {
      Done: () => tab.done(),
      Esc: () => key({ key: 'Escape' }),
      'Cmd-Enter': () => key({ key: 'Enter', metaKey: true }),
    };
    for (const [how, close] of Object.entries(closers)) {
      tab.open('ul');   // a list: a click on a text scope gives the caret to its text instead
      assert.ok(tab.document.activeElement === tab.field(), 'the box has focus');
      close();
      assert.equal(tab.box(), null);
      assert.ok(tab.document.activeElement === tab.el('ul'), `${how}: focus is on the list`);
      tab.open('h1');
      assert.equal(tab.el('ul').hasAttribute('tabindex'), false, `${how}: the list leaves no tabindex`);
      tab.done();
      assert.ok(tab.document.activeElement === tab.el('h1'));
    }
    tab.close();
  }));

test('a link takes focus back as it is, and an element the save replaces keeps it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'demo.html');
    const link = 'a[href="other.html"]';
    tab.open(link);
    tab.done();
    assert.ok(tab.document.activeElement === tab.el(link));
    assert.equal(tab.el(link).getAttribute('tabindex'), null, 'a link needs none');
    tab.open('h1');
    tab.type('A new title', tab.content());
    tab.done();
    await until(() => s.read('demo.html').includes('A new title') && tab.el('h1').textContent.includes('A new title'));
    assert.ok(tab.document.activeElement === tab.el('h1'), 'the new heading has focus');
    tab.close();
  }));

test('a reply stays new through opening the box and reloading, until you add a turn or Resolve', () =>
  withServer(async (s) => {
    const storage = new Map();
    const tab = await openTab(s, 'page.html', { storage });
    tab.open('p');
    tab.type('add a diagram');
    tab.done();
    await until(() => s.announcements().length === 1);
    await reply(s, 'page.html', tab.idOf('p'), 'Added one.');
    const isNew = (t) => t.marker('p').classList.contains('hrv-answered');
    await until(() => isNew(tab));
    tab.open('p');
    tab.done();
    assert.ok(isNew(tab), 'opening the box leaves it new');
    tab.close();
    const again = await openTab(s, 'page.html', { storage });
    assert.ok(isNew(again), 'a reload too');
    assert.equal(storage.size, 0, 'the browser keeps nothing');
    again.open('p');
    again.type('and a caption');
    assert.ok(!isNew(again), 'a turn of yours makes it yours to wait on');
    again.type('');
    assert.ok(isNew(again), 'emptying the turn brings it back');
    again.click(again.button('Resolve'));
    assert.equal(again.marker('p'), null, 'Resolve ends the thread');
    again.close();
  }));

// A literal <p> typed in a paragraph's markdown is raw HTML, and a paragraph can't hold one:
// the file splits it into paragraphs. The box goes on editing all of them, so each later save
// replaces them instead of adding a copy beside them.
test('a <p> typed in the markdown splits the paragraph; the next saves replace the split, not copy it', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    const content = () => tab.content();
    const paragraphs = () => (s.read('page.html').match(/<p[ >]/g) ?? []).length;
    const before = paragraphs();
    const saves = ['I edited a <p>, with newlines', 'I edited a <p>, with newlines, and', 'I edited a <p>, with newlines, and got'];
    for (const text of saves) {
      tab.type(text, content());
      await until(() => s.read('page.html').includes(text.split('<p>')[1] + '</p>'));
    }
    assert.equal(s.read('page.html').split(', with newlines').length - 1, 1, 'one copy of the text after the <p>');
    assert.equal(paragraphs(), before + 2, 'the split made two more paragraphs, once');
    const shown = () => [...tab.document.querySelectorAll('p')].map((p) => p.textContent.trim());
    await until(() => shown().includes(', with newlines, and got'));
    assert.deepEqual(shown(), ['I edited a', ', with newlines, and got', '', 'Second bold paragraph'], 'the tab shows one copy too');
    tab.type('I edited a paragraph', content());
    await until(() => s.read('page.html').includes('I edited a paragraph'));
    assert.equal(paragraphs(), before, 'markdown without the <p> puts back one paragraph');
    await until(() => shown()[0] === 'I edited a paragraph');
    assert.deepEqual(shown(), ['I edited a paragraph', 'Second bold paragraph'], 'and so does the tab');
    assert.ok(tab.box() || tab.tucked(), 'the box stays open');
    tab.close();
  }));

const CHECKLIST = `<html><head><title>t</title></head><body>
  <p>Words.</p>
  <ul><li><label><input type="checkbox"> Buy milk</label></li><li><label><input type="checkbox" checked> Walk dog</label></li></ul>
  <form><input name="store" value="Kroger"><textarea name="why"></textarea></form>
</body></html>`;

test('fields: a text field and a textarea save their values when they change, and a form submits nowhere', () =>
  withServer(async (s) => {
    s.write('list.html', CHECKLIST);
    const tab = await openTab(s, 'list.html');
    const [store, why] = [tab.el('input[name=store]'), tab.el('textarea')];
    const click = new tab.window.Event('click', { bubbles: true, cancelable: true });
    store.dispatchEvent(click);
    assert.ok(!click.defaultPrevented, 'the click keeps its natural effect');
    assert.equal(tab.box(), null, 'no box opens');
    store.value = 'Aldi';
    store.dispatchEvent(new tab.window.Event('change', { bubbles: true }));
    await until(() => /name="store" value="Aldi"/.test(s.read('list.html')));
    why.value = 'out of <milk>';
    why.dispatchEvent(new tab.window.Event('change', { bubbles: true }));
    await until(() => /<textarea[^>]*>out of &lt;milk><\/textarea>/.test(s.read('list.html')));
    const submit = new tab.window.Event('submit', { bubbles: true, cancelable: true });
    tab.el('form').dispatchEvent(submit);
    assert.ok(submit.defaultPrevented, 'the page stays');
    tab.close();
  }));

test('fields: ticking a checkbox saves checked into the file, and a click opens no directive box', () =>
  withServer(async (s) => {
    s.write('list.html', CHECKLIST);
    const tab = await openTab(s, 'list.html');
    const [milk, dog] = [tab.el('li:nth-child(1) input'), tab.el('li:nth-child(2) input')];
    const click = new tab.window.Event('click', { bubbles: true, cancelable: true });
    milk.dispatchEvent(click);
    assert.ok(!click.defaultPrevented, 'the click keeps its natural effect');
    assert.equal(tab.box(), null, 'no box opens');
    milk.checked = true;
    milk.dispatchEvent(new tab.window.Event('change', { bubbles: true }));
    await until(() => /<input[^>]*\bchecked\b[^>]*> Buy milk/.test(s.read('list.html')));
    dog.checked = false;
    dog.dispatchEvent(new tab.window.Event('change', { bubbles: true }));
    await until(() => !/\bchecked\b[^>]*> Walk dog/.test(s.read('list.html')));
    milk.checked = false;
    milk.dispatchEvent(new tab.window.Event('change', { bubbles: true }));
    await until(() => !/\bchecked\b/.test(s.read('list.html')), 3000);
    tab.close();
  }));
