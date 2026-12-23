// HTML edits: a scope's new content as HTML, from text edited where it sits on the page, and
// the agent's replace. Tier II, pure functions over a DOM. A browser editing text adds what the
// file doesn't want (&nbsp;, placeholder <br>s, <div>s, style), so the edited HTML goes through
// an allowlist (cleanEdit) before it lands. A backstop for correctness, not security: the file is
// yours, and so is the tab.
import { canonicalize, VOID } from './canonical.mjs';
import { ID, elementById, assignIds, reconcile } from './identity.mjs';
import { allComments, isTurn, REPLY, pinTurns, repinTurns } from './directives.mjs';
import { isBlock, meaningful, scopeElements, textScope, svgLabel } from './scopes.mjs';

const idOf = (el) => el.getAttribute(ID);
const NBSP = ' ';

// ---- The allowlist ------------------------------------------------------

// Content a browser edited, made into content the file takes, in place in holder (an element
// holding the scope's new children). pre: the scope is a pre, whose whitespace renders. Phrasing
// only: a block the browser made (a div or p on Enter) gives up its tag, and a line break stands
// where it began. b and i become strong and em. An element with no ID is the browser's: its
// style comes off, and a span or font left bare gives up its tag. The <br>s that end it
// are placeholders and go. An &nbsp; beside whitespace or at an edge of a line is the browser's
// stand-in for a space a block would collapse, and becomes one; between two words it stays.
// Turns (directives, replies) come out: the served page has none, and the scope's own stay on it.
export function cleanEdit(holder, author, { pre = false } = {}) {
  for (const c of allComments(holder)) if (isTurn(c, author) || isTurn(c, REPLY)) c.remove();
  canonicalize(holder);
  unwrapBlocks(holder, pre);
  for (const el of [...holder.querySelectorAll('*')]) {
    if (el.hasAttribute(ID)) continue;
    el.removeAttribute('style');
    if (el.localName === 'font' || (el.localName === 'span' && el.attributes.length === 0)) el.replaceWith(...el.childNodes);
  }
  if (pre) for (const br of [...holder.querySelectorAll('br')]) br.replaceWith(holder.ownerDocument.createTextNode('\n'));
  if (!pre) spacesForNbsp(holder);
  dropPlaceholder(holder);
  if (!pre) trimEdges(holder);
  return holder;
}

// Each block inside, innermost first, gives up its tag; a line break goes where it began, unless
// it began the content or a line already.
function unwrapBlocks(holder, pre) {
  const blocks = [...holder.querySelectorAll('*')].filter(isBlock).reverse();
  for (const el of blocks) {
    const before = previousContent(el, holder);
    if (before && !(before.nodeType === 1 && before.localName === 'br')) {
      el.before(pre ? holder.ownerDocument.createTextNode('\n') : holder.ownerDocument.createElement('br'));
    }
    el.replaceWith(...el.childNodes);
  }
}

// What comes before node within holder, past whitespace and up through parents: null at the start.
function previousContent(node, holder) {
  for (let n = node; n && n !== holder; n = n.parentNode) {
    for (let p = n.previousSibling; p; p = p.previousSibling) if (meaningful(p)) return p;
  }
  return null;
}

// The <br>s that end the content: the browser's placeholder for an empty last line, and the
// line break before it. A block draws no empty line at its end, so they go.
function dropPlaceholder(holder) {
  for (let last = holder; ; ) {
    const end = [...last.childNodes].filter(meaningful).at(-1);
    if (!end || end.nodeType !== 1) return;
    if (end.localName === 'br') end.remove();
    else last = end;
  }
}

// Whitespace at the start and end of a block draws nothing, and the file has none there: the
// content reads as the file will.
function trimEdges(holder) {
  const edge = (pick, strip) => {
    for (let n = holder; n; ) {
      const kids = [...n.childNodes].filter((c) => c.nodeType !== 8);
      const at = pick(kids);
      if (!at) return;
      if (at.nodeType === 3) {
        at.data = strip(at.data);
        if (at.data !== '') return;
        at.remove();
        continue;
      }
      if (at.nodeType !== 1 || VOID.has(at.localName)) return;
      n = at;
    }
  };
  edge((k) => k[0], (s) => s.replace(/^[ \t\n\r\f]+/, ''));
  edge((k) => k.at(-1), (s) => s.replace(/[ \t\n\r\f]+$/, ''));
}

// The text in order, each text node with where it starts; a <br> is a line's edge.
function spacesForNbsp(holder) {
  const runs = [];
  let text = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) {
        runs.push({ node: c, at: text.length });
        text += c.data;
      } else if (c.nodeType === 1 && c.localName === 'br') text += '\n';
      else if (c.nodeType === 1 && c.localName === 'img') text += 'x';
      else if (c.nodeType === 1) walk(c);
    }
  };
  walk(holder);
  const edge = (ch) => ch === undefined || /[ \t\n\r\f ]/.test(ch);
  for (const { node, at } of runs) {
    const chars = [...node.data];
    let changed = false;
    // chars of a text node are UTF-16 code units in text; [...] splits by code point, so index by unit.
    let unit = at;
    for (let k = 0; k < chars.length; k++) {
      if (chars[k] === NBSP && (edge(text[unit - 1]) || edge(text[unit + 1]))) {
        chars[k] = ' ';
        changed = true;
      }
      unit += chars[k].length;
    }
    if (changed) node.data = chars.join('');
  }
}

// ---- Content that keeps its IDs and threads ----------------------------

// root takes old's place, with old's ID. Inside it, an ID that was inside old and is written
// once stays on its element; any other ID (from elsewhere in the page, made up, or written
// twice) comes off, and the element is new. Elements left without their ID take it back where
// they pair with old's own (reconcile, as a markdown save does). Each thread stays with its
// element, or moves to root when its element is gone. Gives the elements that kept an ID from
// inside old, by ID, with the ones they replace.
export function takePlace(document, old, root, author) {
  const id = idOf(old);
  const inside = new Map([...old.querySelectorAll(`[${ID}]`)].map((e) => [idOf(e), e]));
  const stated = statedIds(root, inside);
  reconcile([old], [root]);
  const claimed = new Set([id, ...stated.values()]);
  for (const e of [...root.querySelectorAll(`[${ID}]`)]) if (!stated.has(e) && claimed.has(idOf(e))) e.removeAttribute(ID);
  for (const [e, kept] of stated) e.setAttribute(ID, kept);
  root.setAttribute(ID, id);
  const byId = new Map([root, ...root.querySelectorAll(`[${ID}]`)].map((e) => [idOf(e), e]));
  const pins = pinTurns(document, author);
  old.replaceWith(root);
  repinTurns(pins, (owner) => byId.get(idOf(owner)) ?? root, author);
  return new Map([...byId].filter(([k]) => inside.has(k)).map(([k, e]) => [e, inside.get(k)]));
}

// The IDs kept: each element in root whose ID was inside the scope and is written once.
function statedIds(root, inside) {
  const els = [...root.querySelectorAll(`[${ID}]`)];
  const count = new Map();
  for (const e of els) count.set(idOf(e), (count.get(idOf(e)) ?? 0) + 1);
  return new Map(els.filter((e) => inside.has(idOf(e)) && count.get(idOf(e)) === 1).map((e) => [e, idOf(e)]));
}

// ---- Text edited in place -----------------------------------------------

// Set a text scope's content to html, its inner HTML as the tab edited it, cleaned (cleanEdit).
// An svg label takes its text the same way. The scope keeps its tag, attributes, ID, and threads;
// an element inside that kept its ID, or pairs with one that had it, keeps its attributes as the
// file had them: editing text in place changes no attribute. Gives the scope's new element, or
// {refused}: a scope whose text doesn't edit in place, or content with no text left.
// paragraphs: the edit is complete, and each newline typed in a p ends a paragraph (inParagraphs).
export function saveHTML(el, html, author, { paragraphs = false } = {}) {
  const document = el.ownerDocument;
  if (el.localName === 'body' || !(textScope(el) || svgLabel(el)) || !scopeElements(document).includes(el)) {
    return { refused: 'an edit in place takes a text scope (a block holding only text and inline markup) or an svg label' };
  }
  if (svgLabel(el)) {
    const holder = el.cloneNode(false);
    holder.innerHTML = html;
    if (holder.children.length) return { refused: 'an svg label takes text alone' };
  }
  let root = el.cloneNode(false);
  root.innerHTML = html;
  const split = paragraphs && el.localName === 'p' ? inParagraphs(root, author) : null;
  if (split) root = split;
  else cleanEdit(root, author, { pre: el.localName === 'pre' });
  if (root.textContent.trim() === '' && !root.querySelector('img')) return { refused: 'an edit in place needs text: to empty a scope, edit its markdown' };
  const kept = takePlace(document, el, root, author);
  for (const [now, was] of kept) sameAttributes(now, was);
  assignIds(document);
  return { el: elementById(document, idOf(root)) };
}

// A p whose text holds newlines, as a div with a p for each line, cleaned; null when fewer than
// two lines hold anything. The div stands for the scope: it takes the id attribute, and takePlace
// gives it the element ID and the thread. Each p wears the rest of the p's attributes, so a class
// styles each one as it styled the one. A <br> the file had stays a line break in its paragraph.
function inParagraphs(p, author) {
  const document = p.ownerDocument;
  const made = linesOf([...p.cloneNode(true).childNodes]).map((nodes) => {
    const one = p.cloneNode(false);
    one.removeAttribute(ID);
    one.removeAttribute('id');
    one.append(...nodes);
    return cleanEdit(one, author);
  }).filter((one) => one.textContent.trim() !== '' || one.querySelector('img'));
  if (made.length < 2) return null;
  const div = document.createElement('div');
  if (p.hasAttribute('id')) div.setAttribute('id', p.getAttribute('id'));
  div.append(...made);
  return div;
}

// The nodes in lines, cut at each newline in their text. An element a newline cuts goes on in
// the next line as a copy: the first piece with anything in it keeps its IDs.
function linesOf(nodes) {
  const lines = [[]];
  for (const n of nodes) {
    const [first, ...rest] = cutAtNewlines(n);
    lines.at(-1).push(...first);
    lines.push(...rest);
  }
  return lines;
}

function cutAtNewlines(n) {
  if (n.nodeType === 3) {
    return n.data.split('\n').map((text) => (text === '' ? [] : [n.ownerDocument.createTextNode(text)]));
  }
  if (n.nodeType !== 1) return [[n]];
  const lines = linesOf([...n.childNodes]);
  if (lines.length === 1) return [[n]];
  let cut = false;
  return lines.map((line) => {
    if (line.length === 0) return [];
    const piece = n.cloneNode(false);
    if (cut) for (const name of [ID, 'id']) piece.removeAttribute(name);
    cut = true;
    piece.append(...line);
    return [piece];
  });
}

// ---- Attributes ---------------------------------------------------------

// The attributes a scope's own editor sets, by tag: an image's popover, and a link's address
// when the link is a text scope (⌘K in it). Everything else on the element stays as it is.
export const EDITABLE_ATTRIBUTES = { img: ['alt', 'src'], a: ['href'] };

// Set some of a scope's attributes: attributes is {name: value}, every name in
// EDITABLE_ATTRIBUTES for its tag. An attribute it has keeps its place; a new one goes last.
// alt may be empty (an image the page describes elsewhere); src and href may not. Gives the
// element, or {refused}.
export function saveAttributes(el, attributes) {
  const allowed = EDITABLE_ATTRIBUTES[el.localName];
  if (!allowed || !scopeElements(el.ownerDocument).includes(el)) {
    return { refused: `attributes save on ${Object.keys(EDITABLE_ATTRIBUTES).join(' and ')} scopes` };
  }
  const names = Object.keys(attributes);
  const wrong = names.find((n) => !allowed.includes(n) || typeof attributes[n] !== 'string');
  if (!names.length || wrong) return { refused: `a ${el.localName} takes ${allowed.join(' and ')}, as strings` };
  const blank = names.find((n) => n !== 'alt' && attributes[n].trim() === '');
  if (blank) return { refused: `${blank} can't be empty` };
  const order = [...el.attributes].map((a) => [a.name, a.value]);
  for (const n of names) {
    const at = order.find(([name]) => name === n);
    if (at) at[1] = attributes[n];
    else order.push([n, attributes[n]]);
  }
  for (const [name] of order) el.removeAttribute(name);
  for (const [name, value] of order.reverse()) el.setAttribute(name, value);
  return { el };
}

// now takes was's attributes, in was's order (linkedom puts a new attribute first).
function sameAttributes(now, was) {
  for (const a of [...now.attributes]) now.removeAttribute(a.name);
  for (const a of [...was.attributes].reverse()) now.setAttribute(a.name, a.value);
}
