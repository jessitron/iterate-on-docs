// The client's sync engine in the tab (client-lib.mjs): what a save's answer does to the page,
// the box, and the docket, what the tab does when the file changes under it, and two tabs on
// one page. These pin what the client does today, ahead of moving it into tiers. Each test names
// the line of README's "Manual client checklist" it stands for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withServer, openTab, until, commitAll } from './client-lib.mjs';

const HELD = 'this element changed; close the box to see it';

// Checklist: "Typing in the markdown changes the file within about half a second, and the
// page when the save answers."
test('a markdown save puts the answer\'s HTML in the page, and the box stays on the element', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    const id = tab.idOf('p');
    tab.type('First paragraph, **edited**', tab.content());
    assert.equal(tab.hint(), 'saving…');
    await until(() => tab.el(`[data-hrv="${id}"] strong`));
    assert.match(s.read('page.html'), /First paragraph, <strong>edited<\/strong>/);
    assert.equal(tab.el('p').innerHTML, 'First paragraph, <strong>edited</strong>', 'the HTML the server wrote, not the markdown');
    assert.equal(tab.idOf('p'), id, 'the paragraph keeps its ID');
    assert.equal(tab.layer.querySelector('.hrv-box').getAttribute('aria-label'), 'p · First paragraph, edited', 'the header reads the new text');
    await until(() => tab.hint() === 'saved');
    tab.type('First paragraph, **edited** twice', tab.content());
    await until(() => s.read('page.html').includes('twice'));
    assert.equal(s.read('page.html').split('First paragraph').length - 1, 1, 'the second save replaces the first');
    assert.equal(tab.message(), '');
    tab.close();
  }));

// Checklist: "Type a list's markdown into one sentence: the list becomes a paragraph, the box
// stays open on it, and the list's own directive moves to it."
test('a list typed into a sentence: the box, the directive, and the next save follow the ID that holds it now', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('ul');
    const listId = tab.idOf('ul');
    tab.type('tidy this');
    await until(() => s.read('page.html').includes('<!-- @AI: tidy this -->'));
    tab.type('one and two', tab.content());
    await until(() => !tab.el('ul'));
    const holder = [...tab.document.querySelectorAll('p')].at(-1);
    assert.equal(holder.textContent.trim(), 'one and two');
    const id = holder.getAttribute('data-hrv');
    assert.ok(tab.box() || tab.tucked(), 'the box stays open');
    assert.equal(tab.layer.querySelector('.hrv-box').getAttribute('aria-label'), 'p · one and two');
    assert.notEqual(id, listId, 'the paragraph is a new element, with an ID of its own');
    assert.equal(tab.layer.querySelector(`.hrv-marker[data-for="${listId}"]`), null, 'no marker on the old ID');
    assert.ok(tab.layer.querySelector(`.hrv-marker[data-for="${id}"]`), 'the directive\'s marker is on the paragraph');
    assert.match(s.read('page.html'), new RegExp(`<p data-hrv="${id}">\\s*<!-- @AI: tidy this -->\\s*one and two`));
    tab.type('tidy this, please');
    await until(() => s.read('page.html').includes('<!-- @AI: tidy this, please -->'));
    tab.type('one and two and three', tab.content());
    await until(() => s.read('page.html').includes('one and two and three'));
    assert.doesNotMatch(s.read('page.html'), /one and two</, 'the next save replaced the paragraph, not added one');
    assert.equal(tab.message(), '');
    tab.close();
  }));

// Checklist: "With a box open on an element, edit that element in the file on disk: the docket
// says to close the box to see it, and the page holds still. Type a directive: it saves, and the
// content on disk stays. Edit the text or its markdown: the docket says it wasn't saved, the box's footer says
// `not saved`, and the box keeps your text. Close the box: the change shows."
test('the open box\'s element changed on disk: the swap waits for the box; a directive saves, a content edit is refused', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    const p = tab.el('p');
    s.write('page.html', s.read('page.html').replace('First paragraph', 'First paragraph, from an editor'));
    await until(() => tab.message() === HELD);
    assert.equal(tab.el('p').textContent, 'First paragraph', 'nothing changes under the box');
    tab.type('say more');
    await until(() => s.read('page.html').includes('<!-- @AI: say more -->'));
    assert.match(s.read('page.html'), /<!-- @AI: say more -->\s*First paragraph, from an editor/, 'the content on disk stays');
    const onDisk = s.read('page.html');
    tab.type('First paragraph, mine', tab.content());
    await until(() => tab.hint() === 'not saved');
    assert.match(tab.message(), /^this changed while your box was open/);
    assert.equal(s.read('page.html'), onDisk, 'the file is untouched');
    assert.equal(tab.content().value, 'First paragraph, mine');
    tab.done();
    await until(() => tab.el('p').textContent === 'First paragraph, from an editor');
    assert.ok(tab.el('p') === p, 'the same element: only its content changed');
    tab.close();
  }));

// Checklist: "Edit a different element on disk: it shows without a reload. Type a directive on
// it: it saves."
test('another element changed on disk shows without a reload, and a directive on it saves', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    const p = tab.el('p');
    s.write('page.html', s.read('page.html').replace('Title', 'Title, from an editor'));
    await until(() => tab.el('h1').textContent === 'Title, from an editor');
    assert.equal(tab.message(), '');
    assert.ok(tab.el('p') === p, 'the rest of the page stays as it was');
    tab.open('h1');
    tab.type('say more');
    await until(() => tab.hint() === 'saved');
    assert.match(s.read('page.html'), /<!-- @AI: say more -->\s*Title, from an editor/);
    tab.close();
  }));

// Checklist: "Add `<!-- @AI: … -->` to an element on disk: its marker shows without a reload.
// Delete it: the marker goes."
test('a directive added on disk shows its marker without a reload, and deleting it takes the marker away', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    const page = s.read('page.html');
    s.write('page.html', page.replace('>First paragraph', '><!-- @AI: from the agent -->First paragraph'));
    await until(() => tab.marker('p'));
    assert.equal(tab.marker('p').getAttribute('aria-label'), 'Agent working on: from the agent');
    assert.equal(tab.count(), '1 directive');
    assert.equal(tab.message(), '', 'a directive is no content change: no reload notice');
    tab.open('p');
    assert.deepEqual(tab.turns(), [['you', 'from the agent'], ['agent', 'working']], 'the box opens on it');
    tab.done();
    s.write('page.html', page);
    await until(() => !tab.marker('p'));
    assert.equal(tab.count(), '0 directives');
    tab.close();
  }));

// The README's Live notice: "A change on disk to the open box's directive alone waits until the
// box closes."
test('the open box\'s directive changed on disk: the docket says so, and it shows when the box closes', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    await until(() => tab.hint() === 'saved');
    s.write('page.html', s.read('page.html').replace('@AI: say more', '@AI: say less'));
    await until(() => tab.message() === 'this directive changed on disk; close the box to see it');
    assert.equal(tab.field().value, 'say more', 'nothing changes under your typing');
    tab.done();
    await until(() => tab.marker('p').getAttribute('aria-label') === 'Agent working on: say less');
    assert.equal(tab.message(), '');
    assert.ok(s.read('page.html').includes('<!-- @AI: say less -->'), 'Done writes nothing over it');
    tab.close();
  }));

// Checklist: "While writing a new directive, Clear (or emptying the text, or `⌥⌘⌫` in the box)
// removes the directive and the marker. Clear shows only when there is a directive, in both
// boxes, and its tooltip names the hotkey. Clear leaves the box open with the markdown as
// you left it, and `⌘Z` brings the directive back."
// ⌘Z is the browser's undo of typeOver's execCommand; linkedom has neither, so it isn't here.
test('Clear, and ⌥⌘⌫, take the directive and its marker away and leave the box open', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    const clear = () => tab.button('Clear');
    assert.ok(clear().hidden, 'no directive, no Clear');
    assert.equal(clear().title, 'Clear the directive (⌥⌘⌫)');
    tab.type('First paragraph, edited', tab.content());
    const ways = {
      Clear: () => tab.click(clear()),
      '⌥⌘⌫': () => {
        const e = new tab.window.Event('keydown', { bubbles: true, cancelable: true });
        Object.assign(e, { key: 'Backspace', altKey: true, metaKey: true });
        tab.field().dispatchEvent(e);
      },
    };
    for (const [how, clearIt] of Object.entries(ways)) {
      tab.type('say more');
      assert.ok(!clear().hidden, `${how}: Clear shows`);
      await until(() => s.read('page.html').includes('<!-- @AI: say more -->'));
      clearIt();
      assert.equal(tab.field().value, '', `${how}: the field empties`);
      assert.equal(tab.marker('p'), null, `${how}: the marker goes`);
      assert.ok(clear().hidden, `${how}: Clear hides`);
      await until(() => !s.read('page.html').includes('@AI'));
      assert.ok(tab.box() || tab.tucked(), `${how}: the box stays open`);
      assert.equal(tab.content().value, 'First paragraph, edited', `${how}: the markdown as you left it`);
    }
    tab.close();
  }));

// Checklist: "In a committed page, Revert shows on the editing tag only after you change a
// scope. Clicking it puts the committed markdown back and saves. Delete a list item, then Revert
// the list: the item returns."
// ⌘Z taking the revert back is the browser's undo, out of the tab's reach.
test('Revert shows once a scope differs from the commit, and puts the committed markdown back', () =>
  withServer(async (s) => {
    commitAll(s.dir);
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    const revert = () => tab.button('Revert');
    assert.ok(revert().hidden, 'as committed, no Revert');
    tab.type('First paragraph, edited', tab.content());
    assert.ok(!revert().hidden, 'changed, Revert shows');
    await until(() => s.read('page.html').includes('First paragraph, edited'));
    tab.click(revert());
    assert.equal(tab.content().value, 'First paragraph');
    assert.ok(revert().hidden);
    await until(() => !s.read('page.html').includes('edited') && tab.el('p').textContent === 'First paragraph');
    tab.done();

    tab.open('ul');
    assert.equal(tab.content().value, '- one\n- two');
    tab.type('- one', tab.content());
    await until(() => !s.read('page.html').includes('>two</li>'));
    tab.click(revert());
    await until(() => s.read('page.html').includes('>two</li>'));
    // The file holds it before the save's answer reaches the tab.
    await until(() => tab.document.querySelectorAll('li').length === 2);
    assert.deepEqual([...tab.document.querySelectorAll('li')].map((li) => li.textContent), ['one', 'two'], 'the item returns');
    tab.close();
  }));

// The tab's save markdown spans, once count of them have been posted.
const markdownSaves = (tab, count) => until(async () => {
  const saves = (await tab.spans()).filter((span) => span.name === 'save markdown');
  return saves.length >= count && saves;
});

test('a save that carries a Revert says so; the saves around it say not', () =>
  withServer(async (s) => {
    commitAll(s.dir);
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('First paragraph, edited', tab.content());
    await until(() => tab.hint() === 'saved');
    tab.click(tab.button('Revert'));
    await until(() => tab.hint() === 'saved');
    tab.type('First paragraph, again', tab.content());
    await until(() => tab.hint() === 'saved');
    const saves = await markdownSaves(tab, 3);
    assert.deepEqual(saves.map((span) => span.attributes['hrv.reverted']), [false, true, false]);
    assert.equal(saves[1].text['hrv.markdown.before'], 'First paragraph, edited', 'what Revert threw away');
    assert.equal(saves[1].text['hrv.markdown.after'], 'First paragraph', 'the committed scope');
    for (const { attributes, text } of await tab.spans()) {
      assert.ok(!/First|paragraph/.test(JSON.stringify(attributes)), 'the page\'s words are in text, not in attributes');
      for (const name in text) assert.equal(attributes[`${name}.length`], text[name].length);
    }
    tab.close();
  }, { telemetry: true }));

test('a Revert joins a save still waiting: one save, marked, that counts it as an edit', () =>
  withServer(async (s) => {
    commitAll(s.dir);
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('First paragraph, edited', tab.content());
    tab.click(tab.button('Revert'));
    await until(() => tab.hint() === 'saved');
    const saves = await markdownSaves(tab, 1);
    assert.equal(saves.length, 1);
    assert.equal(saves[0].attributes['hrv.reverted'], true);
    assert.equal(saves[0].attributes['hrv.edits'], 2);
    tab.close();
  }, { telemetry: true }));

test('a Revert whose save failed stays marked when a later edit retries it', () =>
  withServer(async (s) => {
    commitAll(s.dir);
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('First paragraph, edited', tab.content());
    await until(() => tab.hint() === 'saved');
    s.down = true;
    tab.click(tab.button('Revert'));
    await until(() => tab.message().includes('save failed'));
    s.down = false;
    tab.type('First paragraph', tab.content());
    await until(() => tab.hint() === 'saved');
    const saves = await markdownSaves(tab, 3);
    assert.ok(saves[1].error, 'the save that failed');
    assert.deepEqual(saves.map((span) => span.attributes['hrv.reverted']), [false, true, true]);
    tab.close();
  }, { telemetry: true }));

// Checklist: "Opening a second box commits and closes the first."
test('opening a second box commits the first: its Done goes out after its save, and the box moves', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    tab.type('say more');
    tab.open('h1');
    assert.equal(tab.layer.querySelectorAll('.hrv-box').length, 1);
    assert.equal(tab.layer.querySelector('.hrv-box').getAttribute('aria-label'), 'h1 · Title');
    assert.ok(tab.marker('p').classList.contains('hrv-working'), 'the first box\'s turn is the agent\'s');
    await until(() => s.announcements().length === 1);
    assert.ok(s.read('page.html').includes('<!-- @AI: say more -->'), 'its save landed before its Done');
    assert.equal(s.announcements()[0].id, tab.idOf('p'));
    assert.deepEqual(s.announcements()[0].directive, { before: '', after: 'say more' });
    tab.close();
  }));

// Checklist: "With two tabs on one page, a directive typed in one shows its marker in the other."
test('two tabs: a directive typed in one shows its marker in the other, and the other can add to it', () =>
  withServer(async (s) => {
    const one = await openTab(s, 'page.html');
    const two = await openTab(s, 'page.html');
    one.open('p');
    one.type('say more');
    await until(() => two.marker('p'));
    assert.equal(two.marker('p').getAttribute('aria-label'), 'Agent working on: say more');
    assert.equal(two.count(), '1 directive');
    assert.equal(two.message(), '', 'a directive is no reason to reload');
    one.done();
    two.open('p');
    assert.deepEqual(two.turns(), [['you', 'say more'], ['agent', 'working']]);
    two.type('and a caption');
    await until(() => s.read('page.html').includes('<!-- @AI: say more\nand a caption -->'));
    two.done();
    await until(() => one.marker('p').getAttribute('aria-label') === 'Agent working on: say more\nand a caption');
    one.close();
    two.close();
  }));

// A markdown save in one tab shows in the other, as an edit on disk does, and a save there on
// that element lands.
test('two tabs: a markdown save in one shows in the other, which can save on it', () =>
  withServer(async (s) => {
    const one = await openTab(s, 'page.html');
    const two = await openTab(s, 'page.html');
    one.open('p');
    one.type('First paragraph, edited', one.content());
    await until(() => two.el('p').textContent === 'First paragraph, edited');
    assert.equal(two.message(), '');
    two.open('p');
    assert.equal(two.content().value, 'First paragraph, edited', 'its markdown came too');
    two.type('say more');
    await until(() => two.hint() === 'saved');
    assert.match(s.read('page.html'), /<!-- @AI: say more -->\s*First paragraph, edited/);
    one.close();
    two.close();
  }));

// Checklist: "Stopping the server and typing shows `save failed: ...` on the docket; restarting
// and typing again saves and clears it."
// The tab's live notices go on through this; a stopped server would end them too.
test('server down: "save failed", then typing again once it is back saves the latest text', () =>
  withServer(async (s) => {
    const tab = await openTab(s, 'page.html');
    tab.open('p');
    s.down = true;
    tab.type('say more');
    await until(() => tab.message().startsWith('save failed'));
    assert.equal(tab.message(), 'save failed: Failed to fetch');
    assert.ok(tab.docket().classList.contains('hrv-error'));
    assert.equal(tab.hint(), '⌘↵ or esc to close', 'the footer goes back to the hint');
    tab.type('say more, please');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tab.message(), 'save failed: Failed to fetch', 'still down');
    s.down = false;
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!s.read('page.html').includes('@AI'), 'nothing retries until you type');
    tab.type('say more, please, now');
    await until(() => tab.hint() === 'saved');
    assert.ok(s.read('page.html').includes('<!-- @AI: say more, please, now -->'));
    assert.equal(tab.message(), '', 'the error clears');
    assert.ok(!tab.docket().classList.contains('hrv-error'));
    tab.close();
  }));
