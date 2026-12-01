// A linkedom node prints as one short line: an element as its start tag and the start of its
// text, `#document`, or `#text "…"`, with a number that tells two nodes apart.
//
// Without this, a failing assert.equal or deepEqual that holds a node hangs the file: assert
// builds its diff with util.inspect, customInspect off and depth 1000, so it walks linkedom's
// cyclic tree, synchronously, past --test-timeout and the heap cap, until the process is killed.
// Node 25 builds that diff even when the assert has a message. So two things here:
//   - an inspect hook on linkedom's classes, for console.log and util.inspect;
//   - assert's comparisons, wrapped: each operand's nodes (at the top, or in arrays and plain
//     objects) stand as their one-line names before assert sees them. A name holds the node's
//     identity, so equal and deepEqual on nodes compare which node it is, as `===` does.
// linkedom's classes are shared by every document it makes, and node:assert is one object per
// process, so one import covers the process. The tab's lib and the acceptance lib import it.
import { parseHTML } from '../vendor/linkedom.mjs';
import assert from 'node:assert';
import { syncBuiltinESMExports } from 'node:module';

const INSPECT = Symbol.for('nodejs.util.inspect.custom');
const TEXT = 60;
const ids = new WeakMap();
let next = 1;

function clip(s) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > TEXT ? t.slice(0, TEXT) + '…' : t;
}

export function describe(node) {
  if (!ids.has(node)) ids.set(node, next++);
  const n = ` #${ids.get(node)}`;
  switch (node.nodeType) {
    case 1: {
      let attrs = Array.from(node.attributes || [], (a) => ` ${a.name}="${clip(a.value)}"`).join('');
      if (attrs.length > 80) attrs = attrs.slice(0, 80) + '…';
      const text = clip(node.textContent || '');
      return `<${node.localName}${attrs}>${text ? ` ${JSON.stringify(text)}` : ''}${n}`;
    }
    case 3: return `#text ${JSON.stringify(clip(node.data))}${n}`;
    case 8: return `#comment ${JSON.stringify(clip(node.data))}${n}`;
    case 9: return `#document${n}`;
    case 11: return `#document-fragment${n}`;
    default: return `#node ${node.nodeType}${n}`;
  }
}

// The class at the root of each node's chain, below Object: every node shares one.
const { document } = parseHTML('<!doctype html><html><body><p>x</p></body></html>');
const roots = new Set();
for (const node of [document, document.body, document.body.firstChild.firstChild, document.createComment('x'), document.createDocumentFragment()]) {
  let proto = Object.getPrototypeOf(node);
  while (Object.getPrototypeOf(proto) && Object.getPrototypeOf(proto) !== Object.prototype) proto = Object.getPrototypeOf(proto);
  roots.add(proto);
}
for (const proto of roots) {
  Object.defineProperty(proto, INSPECT, {
    value() { return typeof this.nodeType === 'number' ? describe(this) : `[${this.constructor?.name}]`; },
    configurable: true,
  });
}

export function isNode(v) {
  if (!v || typeof v !== 'object' || typeof v.nodeType !== 'number') return false;
  for (let p = Object.getPrototypeOf(v); p; p = Object.getPrototypeOf(p)) if (roots.has(p)) return true;
  return false;
}

// The value with its nodes named: nodes at the top, or in arrays and plain objects, a few deep.
// Anything else stays as it is, and a value with no node in it comes back the same object.
function named(v, depth = 0) {
  if (isNode(v)) return describe(v);
  if (depth > 6 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const out = v.map((x) => named(x, depth + 1));
    return out.some((x, i) => x !== v[i]) ? out : v;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  let changed = false;
  const out = {};
  for (const k of Object.keys(v)) {
    out[k] = named(v[k], depth + 1);
    if (out[k] !== v[k]) changed = true;
  }
  return changed ? out : v;
}

const COMPARE = ['equal', 'notEqual', 'strictEqual', 'notStrictEqual', 'deepEqual', 'notDeepEqual',
  'deepStrictEqual', 'notDeepStrictEqual', 'partialDeepStrictEqual'];
for (const target of new Set([assert, assert.strict])) {
  for (const name of COMPARE) {
    const original = target[name];
    if (typeof original !== 'function' || original.hrvNamed) continue;
    const wrapped = function (actual, expected, ...rest) {
      return original.call(this, named(actual), named(expected), ...rest);
    };
    wrapped.hrvNamed = true;
    Object.defineProperty(wrapped, 'name', { value: name });
    target[name] = wrapped;
  }
}
syncBuiltinESMExports();
