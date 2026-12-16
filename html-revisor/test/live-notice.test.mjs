// Acceptance tests of the live notice: the event stream that tells an open tab its page changed.
// Many check that nothing more comes for a while, so they sit in a file of their own and run
// beside acceptance.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fingerprint } from '../domain/bases.mjs';
import { createServer } from '../server.mjs';
import { here, withServer, idOf, directAndAnnounce, agentEdit } from './acceptance-lib.mjs';

// How long none() listens. No condition can show that a notice won't come, so this is a length,
// the longest a notice takes: the file's watcher waits 100 ms for quiet, then reads. Write to
// notice measured 112 ms at p50, 124 at p90, and 206 at most with five suites running beside it.
// Too short a wait won't fail a test: it lets a broken server pass.
const NO_NOTICE_MS = 250;

// Open a page's event stream, as the tab's EventSource does. next() resolves to the next
// notice, the data of a change event (next('notices'): of a notices event); none() checks that
// nothing more comes.
async function listen(s, name) {
  const abort = new AbortController();
  const res = await fetch(s.base + name, { headers: { Accept: 'text/event-stream' }, signal: abort.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const notices = [];
  let wake = () => {};
  (async () => {
    let buffer = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event) notices.push({ event, ...JSON.parse(data) });
        wake();
      }
    }
  })().catch(() => {});
  let read = 0;
  const stream = {
    async next(kind = 'change', ms = 2000) {
      const until = Date.now() + ms;
      while (read >= notices.length) {
        if (Date.now() > until) assert.fail(`no notice in ${ms} ms; had ${JSON.stringify(notices)}`);
        await new Promise((r) => { wake = r; setTimeout(r, 20); });
      }
      const { event, ...notice } = notices[read++];
      assert.equal(event, kind);
      return notice;
    },
    async none() {
      await new Promise((r) => setTimeout(r, NO_NOTICE_MS));
      assert.deepEqual(notices.slice(read), [], 'no more notices');
    },
    close: () => abort.abort(),
  };
  return stream;
}

// The page's state as the tab fetches it after a notice.
const stateOf = async (s, name) => {
  const res = await fetch(s.base + name, { headers: { Accept: 'application/json' } });
  assert.equal(res.status, 200);
  return res.json();
};

test('live notice: the stream opens with the version the page served', () =>
  withServer(async (s) => {
    const { version } = await s.page('page.html');
    const tab = await listen(s, 'page.html');
    assert.deepEqual(await tab.next(), { version, cause: 'connect' });
    await tab.none();
    tab.close();
  }));

test('live notice: a save goes to every open tab once, with the version its answer names', () =>
  withServer(async (s) => {
    const { document, bases } = await s.page('page.html');
    const p = idOf(document, 'p');
    const tabs = [await listen(s, 'page.html'), await listen(s, 'page.html')];
    for (const tab of tabs) await tab.next();
    const answer = await (await s.put('page.html', { id: p, base: bases[p], directive: 'shorter' })).json();
    for (const tab of tabs) {
      assert.deepEqual(await tab.next(), { version: answer.after, cause: 'directive', id: p });
    }
    // A save that changes nothing writes nothing, and says nothing.
    await s.put('page.html', { id: p, base: bases[p], directive: 'shorter' });
    // Nor is the server's own write news again when the watcher sees it.
    await Promise.all(tabs.map((tab) => tab.none()));
    tabs.forEach((tab) => tab.close());
  }));

test('live notice: a reply goes to the tab, and the state it fetches holds the thread', () =>
  withServer(async (s) => {
    const { id, announced } = await directAndAnnounce(s, 'page.html', 'p', 'add a diagram');
    const tab = await listen(s, 'page.html');
    await tab.next();
    const answer = await (await s.put('page.html', { id, thread: announced.thread, reply: 'Added one.' })).json();
    assert.deepEqual(await tab.next(), { version: answer.after, cause: 'reply', id });
    const state = await stateOf(s, 'page.html');
    const page = await s.page('page.html');
    assert.deepEqual(state, { version: page.version, directives: page.directives, threads: page.threads, bases: page.bases, notices: page.notices });
    assert.deepEqual(state.threads[id], [{ prefix: '@AI', text: 'add a diagram' }, { prefix: '@Human', text: 'Added one.' }]);
    await tab.none();
    tab.close();
  }));

test('live notice: an edit that goes around the server is one notice, also when saved by rename', () =>
  withServer(async (s) => {
    await s.page('page.html');
    const tab = await listen(s, 'page.html');
    await tab.next();
    const edited = s.read('page.html').replace('First paragraph', 'First paragraph, edited');
    s.write('page.html', edited.slice(0, 100));   // a write in two parts, as an editor might
    s.write('page.html', edited);
    assert.deepEqual(await tab.next(), { version: fingerprint(edited), cause: 'disk' });
    await tab.none();
    // An editor's atomic save: write a new file beside it, rename it over the page.
    const again = edited.replace('Second', 'The second');
    fs.writeFileSync(path.join(s.dir, '.page.html.tmp'), again);
    fs.renameSync(path.join(s.dir, '.page.html.tmp'), path.join(s.dir, 'page.html'));
    assert.deepEqual(await tab.next(), { version: fingerprint(again), cause: 'disk' });
    // Another file in the directory is not this page's news.
    s.write('other.html', s.read('other.html') + '\n');
    await tab.none();
    tab.close();
  }));

test('live notice: the state is what GET would serve, and fetching it writes nothing', () =>
  withServer(async (s) => {
    const tab = await listen(s, 'messy.html');
    const { version: before } = await tab.next();
    const onDisk = s.read('messy.html');
    const state = await stateOf(s, 'messy.html');
    assert.equal(s.read('messy.html'), onDisk, 'the state GET leaves the file as it was');
    assert.equal(state.version, before);
    await tab.none();
    // The page's GET formats the file, and that write is a notice too.
    const page = await s.page('messy.html');
    assert.notEqual(page.version, before);
    assert.deepEqual(await tab.next(), { version: page.version, cause: 'format' });
    assert.deepEqual(state.bases, page.bases, 'numbered as the format numbers them');
    assert.deepEqual(state.directives, page.directives);
    tab.close();
  }));

test('live notice: a stream needs an html page that is there', () =>
  withServer(async (s) => {
    for (const name of ['nope.html', 'pic.svg']) {
      const res = await fetch(s.base + name, { headers: { Accept: 'text/event-stream' } });
      assert.equal(res.status, 404, name);
    }
  }));

test('live notice: closing the server ends the streams and the watchers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-'));
  fs.cpSync(path.join(here, 'fixtures'), dir, { recursive: true });
  const server = createServer({ root: dir, author: '@AI' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/page.html`, { headers: { Accept: 'text/event-stream' } });
    const reader = res.body.getReader();
    await reader.read();
    // No closeAllConnections here: close() itself has to end the stream.
    await new Promise((r) => server.close(r));
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Notices: what changed since you last saw it ----

const postAck = (s, name, body) =>
  fetch(s.base + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('notices: an agent edit on disk is no notice', () =>
  withServer(async (s) => {
    const first = await s.page('page.html');
    const p = idOf(first.document, 'p');
    const tab = await listen(s, 'page.html');
    await tab.next();
    s.write('page.html', s.read('page.html').replace('First paragraph', 'First paragraph, edited').replace('</ul>', '<li>three</li></ul>'));
    assert.equal((await tab.next()).cause, 'disk');
    assert.deepEqual((await stateOf(s, 'page.html')).notices, []);
    assert.deepEqual((await s.page('page.html')).notices, [], 'a reload shows none');
    await agentEdit(s.base + 'page.html', p, 'edited', 'changed');
    assert.deepEqual((await stateOf(s, 'page.html')).notices, [{ id: p, kind: 'changed' }], 'the agent\'s change through the server shows');
    s.write('page.html', s.read('page.html').replace('changed', 'changed again').replace('>Title<', '>Heading<'));
    assert.deepEqual((await stateOf(s, 'page.html')).notices, [{ id: p, kind: 'changed' }], 'a disk edit leaves the mark there and adds none');
    tab.close();
  }));

test('notices: an agent change through the server is a notice in the state and the page, until an ack, which every tab hears', () =>
  withServer(async (s) => {
    const first = await s.page('page.html');
    assert.deepEqual(first.notices, [], 'the first load is what you saw');
    const p = idOf(first.document, 'p');
    const tabs = [await listen(s, 'page.html'), await listen(s, 'page.html')];
    for (const tab of tabs) await tab.next();
    await agentEdit(s.base + 'page.html', p, 'First paragraph', 'First paragraph, edited');
    for (const tab of tabs) assert.equal((await tab.next()).cause, 'agent');
    assert.deepEqual((await stateOf(s, 'page.html')).notices, [{ id: p, kind: 'changed' }]);
    assert.deepEqual((await s.page('page.html')).notices, [{ id: p, kind: 'changed' }], 'a reload shows it');
    const onDisk = s.read('page.html');
    const res = await postAck(s, 'page.html', { ack: p });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { notices: [] });
    assert.equal(s.read('page.html'), onDisk, 'an ack writes nothing');
    for (const tab of tabs) assert.deepEqual(await tab.next('notices'), { notices: [] });
    assert.deepEqual((await stateOf(s, 'page.html')).notices, []);
    await Promise.all(tabs.map((tab) => tab.none()));
    tabs.forEach((tab) => tab.close());
  }));

test('notices: ack all sees the page; a body that is neither ack nor Done is refused', () =>
  withServer(async (s) => {
    const { document } = await s.page('page.html');
    const url = s.base + 'page.html';
    await agentEdit(url, idOf(document, 'p'), 'First paragraph', 'Uno');
    await agentEdit(url, idOf(document, 'h1'), '>Title<', '>Heading<');
    await agentEdit(url, idOf(document, 'ul'), '</ul>', '<li>three</li></ul>');
    const { notices } = await stateOf(s, 'page.html');
    assert.deepEqual(notices.map((n) => n.kind), ['changed', 'changed', 'new']);
    assert.deepEqual(await (await postAck(s, 'page.html', { ack: 'all' })).json(), { notices: [] });
    assert.equal((await postAck(s, 'page.html', { ack: 7 })).status, 400);
    assert.equal((await postAck(s, 'page.html', { ack: '1', id: '1' })).status, 400);
  }));

test('notices: your directive takes the mark off its element and those around it; clearing one, or one written on disk, does not', () =>
  withServer(async (s) => {
    const loaded = await s.page('page.html');
    const url = s.base + 'page.html';
    await agentEdit(url, idOf(loaded.document, 'p'), 'First paragraph', 'Uno');
    await agentEdit(url, idOf(loaded.document, 'h1'), '>Title<', '>Heading<');
    await agentEdit(url, idOf(loaded.document, 'li'), '>one<', '>uno<');
    const page = await s.page('page.html');
    const [h1, p, li] = ['h1', 'p', 'li'].map((sel) => idOf(page.document, sel));
    assert.deepEqual(page.notices.map((n) => n.id), [h1, p, li]);
    const cleared = await (await s.put('page.html', { id: p, base: page.bases[p], directive: '' })).json();
    assert.equal(cleared.notices, undefined, 'clearing a directive is no ack');
    s.write('page.html', s.read('page.html').replace(`<li data-hrv="${li}">`, `<li data-hrv="${li}"><!-- @AI: on disk -->`));
    assert.deepEqual((await stateOf(s, 'page.html')).notices.map((n) => n.id), [h1, p, li], 'a directive written on disk is no ack');
    const answer = await (await s.put('page.html', { id: p, base: page.bases[p], directive: 'shorter' })).json();
    assert.deepEqual(answer.notices.map((n) => n.id), [h1, li]);
    assert.deepEqual((await stateOf(s, 'page.html')).notices.map((n) => n.id), [h1, li]);
  }));

test('notices: your markdown save is no notice, and takes the mark off the scope you edited', () =>
  withServer(async (s) => {
    const loaded = await s.page('page.html');
    const url = s.base + 'page.html';
    await agentEdit(url, idOf(loaded.document, 'p'), 'First paragraph', 'Uno');
    await agentEdit(url, idOf(loaded.document, 'h1'), '>Title<', '>Heading<');
    const page = await s.page('page.html');
    const [h1, p] = ['h1', 'p'].map((sel) => idOf(page.document, sel));
    assert.deepEqual(page.notices, [{ id: h1, kind: 'changed' }, { id: p, kind: 'changed' }]);
    const answer = await (await s.put('page.html', { id: p, base: page.bases[p], markdown: 'Mine now.' })).json();
    assert.deepEqual(answer.notices, [{ id: h1, kind: 'changed' }]);
    const li = idOf(page.document, 'li');
    const more = await (await s.put('page.html', { id: li, base: page.bases[li], markdown: 'one, more' })).json();
    assert.deepEqual(more.notices, [{ id: h1, kind: 'changed' }], 'an edit on an unmarked scope makes no notice');
    assert.deepEqual((await stateOf(s, 'page.html')).notices, [{ id: h1, kind: 'changed' }]);
  }));

