// A failing assert on a linkedom node throws at once with a short message (dom-inspect.mjs).
// Before it, assert walked the whole cyclic tree to print its diff, and the file ran until the
// process was killed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { equal } from 'node:assert/strict';
import util from 'node:util';
import { parseHTML } from '../vendor/linkedom.mjs';
import './dom-inspect.mjs';

const page = () => parseHTML(`<html><body>${'<section><p class="x">some words here</p><ul><li>a</li><li>b</li></ul></section>'.repeat(200)}</body></html>`).document;

// The walk these guard against ran for minutes, until killed. The short output is what shows
// there's no walk; the time is a backstop with room for a loaded machine. At 50 ms it failed
// at 124 ms with two other suites running.
const QUICK_MS = 2000;

function quick(fn) {
  const t = Date.now();
  let thrown = null;
  try { fn(); } catch (e) { thrown = e; }
  return { ms: Date.now() - t, thrown };
}

test('util.inspect gives a node one short line', () => {
  const document = page();
  const p = document.querySelector('p');
  const { ms } = quick(() => util.inspect(p));
  const said = util.inspect(p);
  assert.ok(ms < QUICK_MS, `${ms} ms`);
  assert.ok(said.length < 200, said);
  assert.match(said, /^<p class="x"> "some words here" #\d+$/);
  assert.match(util.inspect(document), /^#document #\d+$/);
  assert.match(util.inspect(p.firstChild), /^#text "some words here" #\d+$/);
});

test('a failing assert.equal on a node throws at once, with a short message', () => {
  const p = page().querySelector('p');
  for (const [name, fn] of [
    ['equal', () => assert.equal(p, null, 'no p')],
    ['equal, no message', () => assert.equal(p, null)],
    ['named import', () => equal(p, null)],
    ['deepEqual in an array', () => assert.deepEqual([p], [])],
    ['deepEqual in an object', () => assert.deepEqual({ document: p.ownerDocument, conflict: null }, { conflict: 'x' })],
  ]) {
    const { ms, thrown } = quick(fn);
    assert.ok(thrown instanceof assert.AssertionError, `${name}: throws`);
    assert.ok(ms < QUICK_MS, `${name}: ${ms} ms`);
    assert.ok(thrown.message.length < 1000, `${name}: ${thrown.message.length} chars`);
  }
});

test('equal and deepEqual on nodes still compare which node it is', () => {
  const document = page();
  const [a, b] = document.querySelectorAll('p');
  assert.equal(a, a);
  assert.deepEqual([a, b], [a, b]);
  assert.throws(() => assert.equal(a, b), assert.AssertionError);
  assert.throws(() => assert.deepEqual([a], [b]), assert.AssertionError);
  assert.notEqual(a, b);
});
