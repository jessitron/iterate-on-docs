// Scopes: what you can pick in a page. Tier II, pure functions over a DOM: the kinds of
// element, which elements are editable scopes, and which are small enough to edit as markdown.
//
// A scope is any element you can pick to leave a directive on: the ones here, plus every hr and
// an svg with all inside it (identity.mjs gives those IDs). An editable scope also edits its whole
// content as markdown: any block element, plus links, images, spans, and svg <text> labels, such as
// a section, a list, one list item, a table, one cell (Jess, 2026-10-12, F2 in
// SCOPES-DESIGN.html#scopes). Other inline elements, like strong, belong to their block.
// scopeElements and pickable name the editable kind. to-markdown.mjs writes an editable scope as
// markdown and from-markdown.mjs reads it back; scope-report.mjs shows both for each one.
// test/scopes.test.mjs.
import { trimAscii, IGNORED_ATTRS } from './canonical.mjs';

// ---- Kinds of element ---------------------------------------------------

// Not shown, so never a scope of either kind. In markdown it is a token like ⟦svg⟧, so saving keeps it.
export const HIDDEN = new Set('head script style template title meta link noscript'.split(' '));

// Shown, but not text. Inside prose it is a token: ⟦svg⟧.
export const NONPROSE = new Set(
  'svg img picture video audio canvas iframe embed object math input button select textarea meter progress hr'.split(' '),
);

// Flow content. Everything else is phrasing. svg and img are not here: inside a sentence they are tokens.
const BLOCK = new Set(
  `address article aside blockquote body details dialog div dl dd dt fieldset figcaption figure
   footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary
   table caption colgroup thead tbody tfoot tr th td ul`.split(/\s+/),
);

// Block by name, or because it holds a block (E3: a link wrapping a card).
export function holdsBlocks(el) {
  return [...el.children].some((c) => BLOCK.has(c.localName) || (!NONPROSE.has(c.localName) && holdsBlocks(c)));
}
export const isBlock = (el) => BLOCK.has(el.localName) || holdsBlocks(el);

// Inline elements whose markdown is the element itself: [text](href), ![alt](src).
export const INLINE_SCOPES = new Set(['a', 'img']);

// Elements whose markdown is the syntax itself: a list's content is its - lines.
export const MARKDOWN_ITSELF = new Set(['ul', 'ol', 'table']);

export const meaningful = (n) => n.nodeType === 1 || (n.nodeType === 3 && trimAscii(n.data) !== '');

// ---- Editable scopes ----------------------------------------------------

// Every block element is an editable scope; so are links, images, spans, and svg <text> labels (D6).
// hr and the rest of an svg are scopes that don't edit, so they aren't here.
const TABLE_ROWS = new Set(['thead', 'tbody', 'tfoot', 'tr']);
// Inline elements you can pick, decided per element (Jess, 2026-10-12). strong: no. span: yes,
// and it edits its content, like a block (Jess, 2026-10-13). Not inside a pre: those spans are
// highlighting, and the pre is the scope. Not a span that fills its parent: every click would
// land on it, and the parent, a link or a paragraph, could not be picked.
const PICKABLE_INLINE = new Set([...INLINE_SCOPES, 'span']);
const pickableInline = (el) =>
  PICKABLE_INLINE.has(el.localName) &&
  !isBlock(el) &&
  (el.localName !== 'span' || (!el.closest('pre') && [...el.parentNode.childNodes].filter(meaningful).length > 1));

// An agent's mark: this element and all inside it can't be picked. It stays an editable scope
// here, with an ID and its markdown in its parent's. The client holds the rule; the reports show it.
export const noRevise = (el) => el.closest('[data-no-revise]') !== null;

// The elements of the editable scopes nested in el, nearest first. The rule behind scopesWithin
// (scope-report.mjs) and scopeElements.
export function pickable(el) {
  return [...el.children].flatMap((c) => {
    if (HIDDEN.has(c.localName)) return [];
    if (c.localName === 'text' && c.closest('svg')) return [c];
    if (pickableInline(c)) return [c];
    if (c.localName === 'hr') return [];
    if (TABLE_ROWS.has(c.localName)) return pickable(c); // pick a cell or the table, not a row
    if (isBlock(c)) return [c];
    return pickable(c);
  });
}

// Body and every editable scope inside it, in document order, 4 KB or not. The formatter gives
// each one an element ID.
export function scopeElements(document) {
  const walk = (el) => [el, ...pickable(el).flatMap(walk)];
  return walk(document.querySelector('body'));
}

// ---- Text scopes --------------------------------------------------------

// A text scope is an editable scope whose text edits where it sits on the page: one of these
// blocks, holding phrasing content only (text, inline markup, br, img), and no svg, field, or
// other shown thing that isn't text. client.js holds the same rule, to know where to edit in place;
// the server holds this one, and refuses an HTML save anywhere else.
export const TEXT_SCOPE_TAGS = new Set('p h1 h2 h3 h4 h5 h6 li dt dd td th pre figcaption caption'.split(' '));

// A link is a text scope too when it is a scope of its own: no text scope holds it. A link in a
// paragraph edits with the paragraph.
export function textScope(el) {
  const link = el.localName === 'a';
  if ((!TEXT_SCOPE_TAGS.has(el.localName) && !link) || !editable(el) || el.closest('svg') || noRevise(el)) return false;
  if (!phrasingOnly(el)) return false;
  if (!link) return true;
  for (let a = el.parentElement; a; a = a.parentElement) if (textScope(a)) return false;
  return true;
}

// ---- Where an editable scope edits ---------------------------------------

// These answer for an editable scope: an element scopeElements finds, under the 4 KB limit, not
// body. client.js holds the same rules (isTextScope, canGoInPage, canSwitch), and a tab test
// holds the two copies to the same answers.

// Its markdown can go in the page: ⌘/ puts the markdown field where the element sits, and the
// element hides. In a table row the field sits in a stand-in cell. An svg's insides can't hold
// a field: an svg label's text edits in a field over it.
export function markdownInPage(el) {
  return editable(el) && !el.closest('svg') && !noRevise(el);
}

// It switches between its text in place and its markdown in the page, both ways, and the edit goes on.
export function switchesPlace(el) {
  return textScope(el) && markdownInPage(el);
}

const phrasingOnly = (el) =>
  [...el.querySelectorAll('*')].every((d) => !BLOCK.has(d.localName) && (!NONPROSE.has(d.localName) || d.localName === 'img'));

// An svg label: a <text> holding only text. Its text edits in a field laid over it on the page,
// and saves as an edit in place does (html-edits.mjs). A <text> with <tspan>s in it edits as markdown.
export function svgLabel(el) {
  return el.localName === 'text' && !!el.closest('svg') && el.children.length === 0 && editable(el) && !noRevise(el);
}

// ---- Size ---------------------------------------------------------------

// An element of 4 KB of HTML or more doesn't edit as markdown (Jess, 2026-10-17): nobody edits a
// page's worth of text in a box, and rendering it is what made saves slow. It is a scope and not
// an editable one: it keeps its ID and takes directives. Its size leaves out element IDs and comments, so a
// directive can't push it over.
export const EDIT_LIMIT = 4096;
export const editable = (el) => htmlSize(el, EDIT_LIMIT) < EDIT_LIMIT;

// About how many characters of HTML el is, counting no further than limit.
function htmlSize(el, limit) {
  let size = 0;
  const walk = (n) => {
    if (size >= limit) return;
    if (n.nodeType === 3) size += n.data.length;
    if (n.nodeType !== 1) return;
    size += 2 * n.localName.length + 5; // <x></x>
    for (const a of n.attributes) if (!IGNORED_ATTRS.has(a.name)) size += a.name.length + a.value.length + 4; // x=""
    for (const c of n.childNodes) walk(c);
  };
  walk(el);
  return size;
}

