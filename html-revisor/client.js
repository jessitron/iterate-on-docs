// html-revisor client. Directives live in the file on disk; this script edits them through PUT,
// and tells the server when a box closes (Done) through POST. An event stream from the server
// tells it when the file changes, and it catches up (Live notice).
(function () {
  'use strict';

  var directives = {};      // id -> text, the full current set: each element's open turn
  var threads = {};         // id -> [{prefix, text}], the settled turns of each thread with a reply
  var markdowns = {};       // id -> markdown of each editable scope, as the server last saw it
  var committed = {};       // id -> markdown of each editable scope at the file's last commit, for Revert
  var edits = {};           // id -> markdown typed for an editable scope in this tab, not yet answered
  var htmls = {};           // id -> inner HTML of a text scope as you edited it in place, not yet answered
  var attrs = {};           // id -> {name: value}: an image's alt and src, or a link's href, as you set them, not yet answered
  var spills = {};          // id -> {session, ids}: the other elements a box's last save made, which its next save replaces
  var bases = {};           // id -> base: the element's content as the server last saw it
  var markers = {};         // id -> marker element
  var box = null;           // the open directive box, if any
  var boxId = null;         // id of the element the open box is for
  var boxTucked = false;    // the open box is out of sight: you edit its element in edit mode, and ⌘\ shows it
  var boxOpened = null;     // what the open box opened with: {session, directive}
  var boxSent = '';         // the open turn the box opened on: sent, so it shows in the thread, and the field adds to it
  var saveTimer = null;
  var saving = false;       // a PUT is in flight
  var unsent = [];          // changes not yet sent, oldest first: {kind: 'directive'|'markdown'|'done', id}
  var version = null;       // fingerprint of the file as this tab last saw it
  var shown = null;         // the version of the file whose content the page shows; catching up starts from it
  var inFlight = null;      // the change the PUT in flight carries
  var savedDirectives = {}; // id -> directive text as the file on disk holds it
  var boxBehind = false;    // the file changed the open box's directive; it catches up when the box closes
  var boxHeld = false;      // the file changed content the open box is on; it swaps in when the box closes
  var heldBases = {};       // id -> true: elements whose base stays as the tab had it until the box closes
  // id -> true: elements held for a box now closed. The page shows their old content until the
  // catch-up behind Done swaps the new in, so a save's answer that lands first, as when Done
  // follows a keystroke, leaves their bases old. Taking its bases made the swap look done.
  var staleBases = {};
  var boxMovedTo = null;    // the ID the open box's directive landed on, its own element being gone
  var boxRefused = null;    // why the open box's saves of a kind stopped: {markdown?: text, directive?: text}
  var notices = [];         // [{id, kind}]: what changed since you last saw it, in document order
  var acking = {};          // id (or 'all') -> acks of it on their way to the server

  try {
    var data = document.getElementById('hrv-directives');
    directives = JSON.parse(data.textContent) || {};
    for (var d0 in directives) savedDirectives[d0] = directives[d0];
    version = data.getAttribute('data-version');
    shown = version;
    threads = JSON.parse(document.getElementById('hrv-threads').textContent) || {};
    bases = JSON.parse(document.getElementById('hrv-bases').textContent) || {};
    markdowns = JSON.parse(document.getElementById('hrv-markdown').textContent) || {};
    committed = JSON.parse(document.getElementById('hrv-committed').textContent) || {};
    notices = JSON.parse(document.getElementById('hrv-notices').textContent) || [];
  } catch (e) {
    directives = directives || {};
  }

  // Replies: an agent answers in the page, so a turn you send is its to work on. Off, you and the
  // agent take turns, and the box edits the directive in place.
  var replying = !!document.querySelector('#hrv-directives[data-replies]');

  var layer = document.createElement('div');
  layer.id = 'hrv-layer';
  document.body.appendChild(layer);

  // ---- helpers ----

  function hasText(id) {
    return typeof directives[id] === 'string' && directives[id].trim() !== '';
  }

  // An open thread: a directive, or turns the agent has answered. Resolve ends it.
  function hasThread(id) {
    return hasText(id) || !!threads[id];
  }

  // A reply is the agent's turn; the prefix names who the words are for.
  var REPLY = '@Human';

  // What was said last on the element: your open turn, or the thread's last turn.
  function lastSaid(id) {
    if (hasText(id)) return { text: directives[id], reply: false };
    var turn = threads[id] && threads[id][threads[id].length - 1];
    return turn ? { text: turn.text, reply: turn.prefix === REPLY } : null;
  }

  // A new reply: the agent spoke last, so it's your turn. It stays new until you add a turn or
  // Resolve; opening the box changes nothing. The file says it, so a reload and every tab agree.
  function isNewReply(id) {
    var said = lastSaid(id);
    return !!said && said.reply;
  }

  // Working: replies are on, your turn is the last one, and its box is closed, so the agent has
  // it. The file says it; the agent's reply ends it.
  function isWorking(id) {
    return replying && hasText(id) && id !== boxId;
  }

  // Your open turn as the file will hold it: the turn the box opened on, then what the field adds.
  function joinTurn(sent, added) {
    return sent.trim() && added.trim() ? sent + '\n' + added : sent.trim() ? sent : added;
  }

  function elementFor(id) {
    return document.querySelector('[data-hrv="' + id + '"]');
  }

  function inLayer(node) {
    return node instanceof Node && layer.contains(node);
  }

  // An agent marks an element data-no-revise: it and all inside it stay the page's. The tool
  // leaves their hover and their clicks alone.
  function noRevise(node) {
    return node instanceof Element && !!node.closest('[data-no-revise]');
  }

  // The scope a click picks: the nearest element with an ID, never html or body, and none in a
  // data-no-revise element. A table row has an ID, for its notice, and is no scope: a click on it
  // picks the table. A field is no scope either: a click in it types.
  function targetElement(node) {
    if (!(node instanceof Element) || noRevise(node) || isField(node)) return null;
    var el = node.closest('[data-hrv]:not(tr)');
    if (!el || el === document.documentElement || el === document.body) return null;
    return el;
  }

  var SPACE = /[ \t\n\r\f]+/g;   // the whitespace HTML collapses; not U+00A0

  // Whether the element is an editable scope, one that edits as markdown; the server sent the
  // markdown of each one. Every element targetElement finds is a scope and takes a directive.
  function isScope(id) {
    return typeof markdowns[id] === 'string';
  }

  // A text scope: an editable scope whose text edits where it sits on the page. One of these
  // blocks, holding phrasing content only: text, inline markup, br, img. The rule is textScope in
  // domain/scopes.mjs, which refuses an html save anywhere else; these lists are its.
  var TEXT_SCOPE = /^(p|h[1-6]|li|dt|dd|td|th|pre|figcaption|caption)$/;
  var BLOCK_TAGS = ('address article aside blockquote body details dialog div dl dd dt fieldset figcaption figure ' +
    'footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary ' +
    'table caption colgroup thead tbody tfoot tr th td ul').split(' ');
  var NONPROSE_TAGS = 'svg picture video audio canvas iframe embed object math input button select textarea meter progress hr'.split(' ');
  // A link is one too when no text scope holds it: a link in a paragraph edits with the paragraph.
  function isTextScope(id) {
    var el = elementFor(id);
    var link = !!el && el.localName === 'a';
    if (!el || !isScope(id) || !(link || TEXT_SCOPE.test(el.localName)) || el.closest('svg') || noRevise(el)) return false;
    var phrasing = Array.prototype.every.call(el.querySelectorAll('*'), function (d) {
      return BLOCK_TAGS.indexOf(d.localName) < 0 && NONPROSE_TAGS.indexOf(d.localName) < 0;
    });
    if (!phrasing || !link) return phrasing;
    for (var a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (a.hasAttribute('data-hrv') && isTextScope(a.getAttribute('data-hrv'))) return false;
    }
    return true;
  }

  // An svg label: a <text> holding text alone, an editable scope. In edit mode its text edits in
  // a field laid over it (askLabel). The rule is svgLabel in domain/scopes.mjs.
  function isLabel(id) {
    var el = elementFor(id);
    return !!el && isScope(id) && el.localName === 'text' && !!el.closest('svg') && el.children.length === 0 && !noRevise(el);
  }

  // An image: in edit mode, its alt and src edit in a popover under it (askImage).
  function isImage(id) {
    var el = elementFor(id);
    return !!el && isScope(id) && el.localName === 'img' && !noRevise(el);
  }

  // Where the layer's origin sits in the document. Zero unless body is positioned.
  function layerOrigin() {
    var r = layer.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY };
  }

  function isHidden(rect) {
    return rect.width === 0 && rect.height === 0;
  }

  // The html-revisor icon, for every UI element the tool adds.
  function icon() {
    var span = document.createElement('span');
    span.className = 'hrv-icon';
    return span;
  }

  // ---- crop marks ----

  // How far outside the element's box its crop marks sit, from client.css.
  var cropGap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hrv-crop-gap')) || 4;

  function makeCrop(className) {
    var crop = document.createElement('div');
    crop.className = className;
    crop.style.display = 'none';
    layer.appendChild(crop);
    return crop;
  }

  // Cover the element's box plus the gap, kept inside the document so it adds no scrolling.
  function positionCrop(crop, el) {
    var rect = el ? el.getBoundingClientRect() : null;
    if (!rect || isHidden(rect)) { crop.style.display = 'none'; return; }
    var doc = document.documentElement;
    var o = layerOrigin();
    var x = rect.left + window.scrollX, y = rect.top + window.scrollY;
    var right = Math.min(x + rect.width + cropGap, Math.max(doc.scrollWidth, x + rect.width));
    var bottom = Math.min(y + rect.height + cropGap, Math.max(doc.scrollHeight, y + rect.height));
    var left = Math.max(0, x - cropGap), top = Math.max(0, y - cropGap);
    crop.style.display = 'block';
    crop.style.left = left - o.x + 'px';
    crop.style.top = top - o.y + 'px';
    crop.style.width = right - left + 'px';
    crop.style.height = bottom - top + 'px';
  }

  // ---- hover ----

  var hovered = null;
  var flashed = null;       // the element the docket just stepped to; its marks show for a moment
  // The mode: directive mode, where a page opens, or edit mode. In directive mode a click
  // opens the box on any scope, and the box's Edit ⌘\ switches to edit mode; in edit mode a click
  // on an editable scope edits it, and its tag's ✎ ⌘\ switches back (setDirecting).
  var directing = true;
  var hoverCrop = makeCrop('hrv-crop');
  var selectedCrop = makeCrop('hrv-crop hrv-selected');

  // The open box's element shows its heavier marks instead.
  function positionHover() {
    var el = flashed || hovered;
    positionCrop(hoverCrop, el && el !== elementFor(boxId) ? el : null);
  }

  function setHover(el) {
    if (el === hovered) return;
    hovered = el;
    positionHover();
  }

  // Over a marker, a check tile, or a scope on the box's bar, its element shows crop marks too.
  document.addEventListener('mouseover', function (e) {
    if (!inLayer(e.target)) { setHover(targetElement(e.target)); return; }
    var marker = e.target.closest('.hrv-marker, .hrv-seen, .hrv-up-step');
    setHover(marker ? elementFor(marker.getAttribute('data-for')) : null);
  }, true);

  document.addEventListener('mouseout', function (e) {
    if (!e.relatedTarget) setHover(null);
  }, true);

  // ---- markers ----

  // Each marker sits outside its element's box and flush against it: it never covers what it
  // marks, and a gap would make it read as a neighbor's. It covers the crop mark at that corner.
  // Its pencil tip points down-right at the element. The first choice is the left side,
  // top-aligned with the element's first line; with no room there, above the top-left corner.
  // A marker that would land on one already placed steps outward, further left or further up.
  // Inner elements go first, so a section and its first paragraph show two markers side by side.
  // A notice's check tile is one more such tile, next after its element's marker.
  var TILE = 20, STEP = TILE + 2;

  function overlaps(a, b) {
    return a.x < b.x + TILE && b.x < a.x + TILE && a.y < b.y + TILE && b.y < a.y + TILE;
  }

  function markerSpot(rect, placed) {
    var x = rect.left + window.scrollX, y = rect.top + window.scrollY;
    var spot = { x: x - TILE, y: y };
    var dx = -STEP, dy = 0;
    if (spot.x < 2) {
      spot = { x: Math.max(2, x - TILE / 2), y: y - TILE };
      dx = 0; dy = -STEP;
    }
    for (var i = 0; i < 20 && placed.some(function (p) { return overlaps(p, spot); }); i++) {
      if (spot.x + dx < 2 || spot.y + dy < 2) break;
      spot = { x: spot.x + dx, y: spot.y + dy };
    }
    return { x: Math.max(2, spot.x), y: Math.max(2, spot.y) };
  }

  // A notice's check tile places the same way, as a marker: beside its element's marker, the
  // marker nearest, or alone in the marker's spot.
  function positionMarkers() {
    var o = layerOrigin();
    var els = [];
    function add(tile, id, second) {
      var el = shownAs(id);
      var rect = el && el.getBoundingClientRect();
      if (!rect || isHidden(rect)) { tile.style.display = 'none'; return; }
      els.push({ tile: tile, el: el, rect: rect, second: second });
    }
    for (var id in markers) add(markers[id], id, false);
    for (var n in noticeMarks) add(noticeMarks[n].tile, n, true);
    // Later in the document first, so a child places before its parent; an element's marker
    // before its check tile.
    els.sort(function (a, b) {
      if (a.el === b.el) return a.second ? 1 : -1;
      return a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
    });
    var placed = [];
    els.forEach(function (m) {
      var spot = markerSpot(m.rect, placed);
      placed.push(spot);
      var marker = m.tile;
      marker.style.display = 'block';
      marker.style.left = spot.x - o.x + 'px';
      marker.style.top = spot.y - o.y + 'px';
    });
    positionTip();
  }

  // Our own tooltip, in the material: what was said last, beside the marker under the pointer.
  var tip = document.createElement('div');
  tip.className = 'hrv-tip';
  tip.style.display = 'none';
  layer.appendChild(tip);
  var tipId = null;
  var tipOfNotice = false;   // the tip is beside a check tile, and says what the change is for

  function showTip(id, ofNotice) {
    tipId = id;
    tipOfNotice = !!ofNotice;
    positionTip();
  }

  function hideTip() {
    tipId = null;
    tip.style.display = 'none';
  }

  var SEEN = 'Seen: take this mark off';

  // What the agent said its change to the element is for, if it said.
  function becauseOf(id) {
    for (var i = 0; i < notices.length; i++) if (notices[i].id === id) return notices[i].because || '';
    return '';
  }

  // A tip from stepping stays until the next click.
  document.addEventListener('mousedown', hideTip, true);

  // Above the marker, left edges aligned; below it with no room above. Kept inside the window.
  function positionTip() {
    var marker = tipId && (tipOfNotice ? noticeMarks[tipId] && noticeMarks[tipId].tile : markers[tipId]);
    var because = tipId && tipOfNotice && becauseOf(tipId);
    var said = tipId && (tipOfNotice ? because && { text: because, reply: true } : lastSaid(tipId));
    if (!marker || marker.style.display === 'none' || !said) { hideTip(); return; }
    tip.textContent = said.text;
    tip.className = 'hrv-tip' + (said.reply ? ' hrv-tip-reply' : '');
    tip.style.display = 'block';
    var o = layerOrigin();
    var m = marker.getBoundingClientRect();
    var viewW = document.documentElement.clientWidth;
    var width = tip.offsetWidth, height = tip.offsetHeight;
    var left = Math.max(8, Math.min(m.left, viewW - width - 8));
    var top = m.top - height - 6;
    if (top < 8) top = m.bottom + 6;
    tip.style.left = left + window.scrollX - o.x + 'px';
    tip.style.top = top + window.scrollY - o.y + 'px';
  }

  // ---- notices ----

  // Content that changed since you last saw it wears green crop marks, and a check tile placed
  // as a marker is (positionMarkers), beside the element's marker when it has one. Clicking the
  // tile acks the notice:
  // the mark goes at once, and the server's answer is the truth. An element the tab doesn't have
  // (new on disk, shown after a reload) wears none; one whose content changed on disk wears its
  // mark over what the tab still shows.
  var noticeMarks = {};     // id -> {crop, tile}

  // Take the server's notices, less any ack still on its way.
  var heardNotices = notices;   // the server's last word
  function syncNotices(list) {
    heardNotices = list;
    notices = acking.all ? [] : list.filter(function (n) { return !beingAcked(n.id); });
    var wanted = {};
    notices.forEach(function (n) { if (elementFor(n.id)) wanted[n.id] = true; });
    for (var id in noticeMarks) {
      if (wanted[id]) continue;
      noticeMarks[id].crop.remove();
      noticeMarks[id].tile.remove();
      delete noticeMarks[id];
    }
    for (var w in wanted) {
      if (!noticeMarks[w]) noticeMarks[w] = noticeMark(w);
      // With the agent's words, our tip says both; the browser's own tooltip would cover it.
      var because = becauseOf(w), tile = noticeMarks[w].tile;
      tile.title = because ? '' : SEEN;
      tile.setAttribute('aria-label', because ? because + ' ' + SEEN : SEEN);
    }
    positionNotices();
    positionMarkers();
    updateDocket();
  }

  function noticeMark(id) {
    var tile = document.createElement('div');
    tile.className = 'hrv-seen';
    tile.setAttribute('data-for', id);
    tile.addEventListener('mouseenter', function () { showTip(id, true); });
    tile.addEventListener('mouseleave', hideTip);
    tile.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      ackNotice(id);
    });
    layer.appendChild(tile);
    return { crop: makeCrop('hrv-crop hrv-notice'), tile: tile };
  }

  // The crop marks; the tiles place with the markers (positionMarkers).
  function positionNotices() {
    for (var id in noticeMarks) positionCrop(noticeMarks[id].crop, elementFor(id));
  }

  // The marked elements the tab has, inner first: what the docket counts and steps through.
  function noticeElements() {
    return Object.keys(noticeMarks).map(elementFor).filter(Boolean)
      .sort(function (a, b) { return innerFirst(a, b) ? -1 : 1; });
  }

  // Whether a comes before b among the changes: in document order, except an element comes after
  // every element inside it. You read the changed parts, then the change around them.
  function innerFirst(a, b) {
    if (a.contains(b)) return false;
    if (b.contains(a)) return true;
    return follows(a, b);
  }

  // An ack takes its element's mark and every mark inside it.
  function beingAcked(id) {
    if (acking[id]) return true;
    var el = elementFor(id);
    return !!el && Object.keys(acking).some(function (a) {
      var around = elementFor(a);
      return !!around && around !== el && around.contains(el);
    });
  }

  // Ack: you've seen it. id 'all' acks every notice. It takes its turn with the saves.
  function ackNotice(id) {
    acking[id] = (acking[id] || 0) + 1;
    syncNotices(heardNotices);
    unsent.push({ kind: 'ack', id: id });
    saveNow();
  }

  function sendAck(change) {
    var failed = false;
    fetch(location.pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ack: change.id })
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      settleAck(change.id);
      syncNotices(data.notices || []);
    }).catch(function (err) {
      // The mark comes back: the server hasn't seen the ack.
      failed = 'ack failed: ' + (err && err.message ? err.message : err);
      settleAck(change.id);
      syncNotices(heardNotices);
      showProblem(failed);
    }).then(function () {
      saving = false;
      if (!failed) saveNow();
    });
  }

  function settleAck(id) {
    if (--acking[id] <= 0) delete acking[id];
  }

  // ---- directive box placement ----
  // The box opens beside its element, never over it: below, above, right, or left, the first
  // with room in the viewport. The side it gets stays while it still fits, so the box doesn't
  // flip as the element grows under typing. When no side fits (a tall element, a narrow screen),
  // the box pins to the viewport edge farthest from the visible part of the element.
  // Along the other axis it starts at the element's edge, shifts to stay in view, and keeps
  // overlapping the element's span so the notch can point at it.

  var BOX_MARGIN = 8;   // between the box and the viewport edge
  var BOX_GAP = 16;     // between the element and the box: the crop gap, the notch, air
  var NOTCH_END = 12;   // the notch stays this far from the box's corners

  // The box is 320px wide and its fields grow to 240px, until you drag the grip in its corner:
  // across for width, down for field height. The directive then holds that height even when short.
  // The dragged size holds for every box, across reloads; a double-click on the grip goes back.
  var BOX_WIDTH = 320, FIELD_MAX = 240;
  var SIZE_KEY = 'hrv-box-size';
  var boxSize = readBoxSize();

  function readBoxSize() {
    try { return JSON.parse(localStorage.getItem(SIZE_KEY)) || null; } catch (e) { return null; }
  }

  function saveBoxSize() {
    try {
      if (boxSize) localStorage.setItem(SIZE_KEY, JSON.stringify(boxSize));
      else localStorage.removeItem(SIZE_KEY);
    } catch (e) { /* storage off: the size holds for this tab only */ }
  }

  function applyBoxSize() {
    if (!box) return;
    box.classList.toggle('hrv-sized', !!boxSize);
    box.style.setProperty('--hrv-field-max', (boxSize ? boxSize.field : FIELD_MAX) + 'px');
    box.querySelectorAll('textarea').forEach(fit);
    positionBox();
  }

  function grip() {
    var g = document.createElement('span');
    g.className = 'hrv-grip';
    g.title = 'Drag to resize the box. Double-click for the usual size.';
    var start = null;
    g.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      var field = boxSize ? boxSize.field : FIELD_MAX;
      start = { x: e.clientX, y: e.clientY, width: box.offsetWidth, field: field };
    });
    g.addEventListener('pointermove', function (e) {
      if (!start) return;
      var vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
      boxSize = {
        width: Math.round(clamp(start.width + e.clientX - start.x, 240, vw - 2 * BOX_MARGIN)),
        field: Math.round(clamp(start.field + e.clientY - start.y, 56, vh * 0.8))
      };
      applyBoxSize();
    });
    function end() {
      if (!start) return;
      start = null;
      saveBoxSize();
    }
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
    g.addEventListener('dblclick', function () {
      boxSize = null;
      saveBoxSize();
      applyBoxSize();
    });
    return g;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(n, hi));
  }

  // The middle of the overlap of [a0,a1] and [b0,b1], or of [a0,a1] if they don't meet.
  function overlapMiddle(a0, a1, b0, b1) {
    var lo = Math.max(a0, b0), hi = Math.min(a1, b1);
    return lo <= hi ? (lo + hi) / 2 : (a0 + a1) / 2;
  }

  function positionBox() {
    if (!box || boxTucked) return;
    var el = shownAs(boxId);
    if (!el) return;
    var r = el.getBoundingClientRect();
    if (isHidden(r)) return;
    var vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    var m = BOX_MARGIN, g = BOX_GAP;
    var w = Math.min(boxSize ? boxSize.width : BOX_WIDTH, vw - 2 * m);
    box.style.width = w + 'px';
    var h = box.offsetHeight;

    var fits = {
      below: r.bottom + g + h <= vh - m,
      above: r.top - g - h >= m,
      right: r.right + g + w <= vw - m,
      left: r.left - g - w >= m
    };
    var side = fits[box.hrvSide] ? box.hrvSide : null;
    ['below', 'above', 'right', 'left'].forEach(function (s) {
      if (!side && fits[s]) side = s;
    });
    var pointing = side;   // which side of the element the box is on, for the notch
    if (side) box.hrvSide = side;
    else {
      var visTop = clamp(r.top, 0, vh), visBottom = clamp(r.bottom, 0, vh);
      pointing = (visTop + visBottom) / 2 > vh / 2 ? 'above' : 'below';
    }

    var left, top;
    if (pointing === 'below' || pointing === 'above') {
      left = clamp(r.left, m, vw - m - w);
      left = clamp(left, r.left - w + 2 * NOTCH_END, r.right - 2 * NOTCH_END);
      if (!side) top = pointing === 'above' ? m : vh - m - h;
      else top = side === 'below' ? r.bottom + g : r.top - g - h;
      box.style.setProperty('--hrv-notch',
        clamp(overlapMiddle(r.left, r.right, Math.max(0, left), Math.min(vw, left + w)) - left, NOTCH_END, w - NOTCH_END) + 'px');
    } else {
      left = side === 'right' ? r.right + g : r.left - g - w;
      top = clamp(r.top, m, vh - m - h);
      top = clamp(top, r.top - h + 2 * NOTCH_END, r.bottom - 2 * NOTCH_END);
      box.style.setProperty('--hrv-notch',
        clamp(overlapMiddle(r.top, r.bottom, Math.max(0, top), Math.min(vh, top + h)) - top, NOTCH_END, h - NOTCH_END) + 'px');
    }
    box.setAttribute('data-side', pointing);

    var origin = layer.getBoundingClientRect();
    box.style.left = left - origin.left + 'px';
    box.style.top = top - origin.top + 'px';
  }

  function positionAll() {
    positionMarkers();
    positionNotices();
    positionBox();
    positionEditing();
    positionCrop(selectedCrop, box ? shownAs(boxId) : null);
    positionHover();
  }

  var frame = 0;
  function schedulePosition() {
    if (frame) return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      positionAll();
    });
  }

  // Make the marker match the thread: a pencil, or a bubble for a new reply.
  // A marker added or removed can move the others. In edit mode a click on one is ⌘\ on its
  // element: directive mode, its box in sight, focus in the directive.
  function syncMarker(id) {
    if (hasThread(id)) {
      var marker = markers[id];
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'hrv-marker';
        marker.setAttribute('data-for', id);
        // Focus stays where it is until the click: an image's or a label's field saves and goes
        // as the box shows, not as a click away.
        marker.addEventListener('mousedown', function (e) { e.preventDefault(); });
        marker.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          hideTip();
          current = id;
          if (!directing) setDirecting(true);
          openBox(id);
        });
        marker.addEventListener('mouseenter', function () { showTip(id); });
        marker.addEventListener('mouseleave', hideTip);
        layer.appendChild(marker);
        markers[id] = marker;
      }
      var fresh = isNewReply(id), working = isWorking(id);
      marker.classList.toggle('hrv-answered', fresh);
      marker.classList.toggle('hrv-working', working);
      var said = lastSaid(id);
      marker.setAttribute('aria-label', said ? (fresh ? 'New reply: ' : working ? 'Agent working on: ' : '') + said.text : 'Directive');
    } else if (markers[id]) {
      markers[id].remove();
      delete markers[id];
    }
    positionMarkers();
  }

  window.addEventListener('scroll', schedulePosition, { passive: true });
  window.addEventListener('resize', schedulePosition);
  if (window.ResizeObserver) new ResizeObserver(schedulePosition).observe(document.body);

  // ---- the docket ----

  // Bottom right of the window. It counts the directives, steps through them in document order,
  // and holds a save error or the stale-file warning. Rows below it count new replies and
  // changes (the notices). It names the mode, then the key that switches it and the mode it
  // goes to, "⌘\ directive mode"; a click on its first row switches it, as ⌘\ and m do. A click on a row below goes to that row's first.
  var current = null;       // id of the element last stepped to or clicked
  var problem = null;       // the save error or stale warning the docket shows, if any
  var flashTimer = null;

  var docket = document.createElement('div');
  docket.className = 'hrv-docket';
  var docketMsg = document.createElement('div');
  docketMsg.className = 'hrv-docket-msg';
  var docketMain = document.createElement('div');
  docketMain.className = 'hrv-docket-main';
  var docketCount = document.createElement('span');
  docketCount.className = 'hrv-count';
  var docketMode = document.createElement('span');
  docketMode.className = 'hrv-mode';
  docketMain.appendChild(icon());
  docketMain.appendChild(docketCount);
  docketMain.appendChild(docketMode);
  // The key that switches, and the mode it goes to, as the editing tag's key says where it goes.
  var docketModeKey = button();
  docketModeKey.className = 'hrv-btn hrv-quiet hrv-switch hrv-mode-key';
  docketModeKey.addEventListener('mousedown', function (e) { e.preventDefault(); });
  docketModeKey.addEventListener('click', function (e) {
    e.stopPropagation();
    setDirecting(!directing);
  });
  docketMain.appendChild(docketModeKey);
  docketMain.addEventListener('click', function () { setDirecting(!directing); });
  docket.appendChild(docketMsg);
  docket.appendChild(docketMain);
  docket.appendChild(stepButton('↑', 'Previous directive (⌥↑)', -1));
  docket.appendChild(stepButton('↓', 'Next directive (⌥↓)', 1));
  // The second row counts new replies, threads where the agent spoke last, and steps through
  // them. A click on it goes to the first. It shows only when there is one.
  var repliesMain = document.createElement('div');
  repliesMain.className = 'hrv-docket-main hrv-row2';
  var replyIcon = document.createElement('span');
  replyIcon.className = 'hrv-icon-reply';
  var repliesCount = document.createElement('span');
  repliesMain.appendChild(replyIcon);
  repliesMain.appendChild(repliesCount);
  repliesMain.title = 'First new reply';
  repliesMain.addEventListener('click', function () {
    current = null;
    step(1, isNewReply);
  });
  docket.appendChild(repliesMain);
  docket.appendChild(stepButton('↑', 'Previous new reply', -1, isNewReply)).classList.add('hrv-row2');
  docket.appendChild(stepButton('↓', 'Next new reply', 1, isNewReply)).classList.add('hrv-row2');
  // The third row counts the notices, content changed since you last saw it, steps through
  // them, goes to the first on a click, and acks them all with its check. It shows only when there is one.
  var changesMain = document.createElement('div');
  changesMain.className = 'hrv-docket-main hrv-row3';
  var changesIcon = document.createElement('span');
  changesIcon.className = 'hrv-icon-changes';
  var changesCount = document.createElement('span');
  var seenAll = document.createElement('div');
  seenAll.className = 'hrv-seen-all';
  seenAll.title = 'Seen all: take every mark off';
  seenAll.addEventListener('click', function (e) {
    e.stopPropagation();
    ackNotice('all');
  });
  changesMain.appendChild(changesIcon);
  changesMain.appendChild(changesCount);
  changesMain.appendChild(seenAll);
  changesMain.title = 'First change (c)';
  changesMain.addEventListener('click', firstChange);
  docket.appendChild(changesMain);
  docket.appendChild(stepButton('↑', 'Previous change', -1, null, noticeElements)).classList.add('hrv-row3');
  docket.appendChild(stepButton('↓', 'Next change', 1, null, noticeElements)).classList.add('hrv-row3');
  layer.appendChild(docket);

  // source: the elements to step through, when not the directives'.
  function stepButton(arrow, title, dir, only, source) {
    var b = document.createElement('div');
    b.className = 'hrv-step';
    b.textContent = arrow;
    b.title = title;
    b.addEventListener('click', function () {
      flipping = source === noticeElements;
      step(dir, only, source);
    });
    return b;
  }

  function newReplyCount() {
    return Object.keys(markers).filter(isNewReply).length;
  }

  function updateDocket() {
    var n = directiveCount(), r = newReplyCount(), c = noticeElements().length;
    docketCount.textContent = n + (n === 1 ? ' directive' : ' directives');
    docketMode.textContent = directing ? DIRECTIVE_MODE : EDIT_MODE;
    docketModeKey.textContent = modeKey() + ' ' + (directing ? EDIT_MODE : DIRECTIVE_MODE);
    repliesCount.textContent = r + (r === 1 ? ' new reply' : ' new replies');
    changesCount.textContent = c + (c === 1 ? ' change' : ' changes');
    docketMsg.textContent = problem || '';
    docketMain.title = directing
      ? 'Directive mode: a click leaves a directive. Click, ' + modeKey() + ', or m, for edit mode'
      : 'Edit mode: a click edits. Click, ' + modeKey() + ', or m, for directive mode';
    docket.className = 'hrv-docket' + (n === 0 ? ' hrv-none' : '') + (r > 0 || c > 0 ? ' hrv-stacked' : '') +
      (r > 0 ? ' hrv-replying' : '') + (c > 0 ? ' hrv-changing' : '') +
      (directing ? ' hrv-directing' : '') + (problem ? ' hrv-error' : '') + (arrived ? ' hrv-arrived' : '');
  }

  // A reply just came: the docket takes a green ring for 2 s, since its element may be off screen.
  var arrived = false;
  var arrivedTimer = null;
  function replyArrived() {
    arrived = true;
    clearTimeout(arrivedTimer);
    arrivedTimer = setTimeout(function () {
      arrived = false;
      updateDocket();
    }, 2000);
    updateDocket();
  }

  var problemIsNotice = false;   // the docket shows a notice, not an error

  function showProblem(text, isNotice) {
    problem = text;
    problemIsNotice = !!(text && isNotice);
    updateDocket();
  }

  // What the docket says when the file changed under the open box: its element's content, or its
  // directive on disk. Either shows when the box closes, so nothing changes under your typing.
  // A save of the box's that stopped says so first, and a directive that landed elsewhere next.
  function notice() {
    if (boxRefused) return boxRefused.markdown || boxRefused.directive;
    if (boxMovedTo && elementFor(boxMovedTo)) return 'this element is gone; your directive is on the ' + elementFor(boxMovedTo).localName + ' around it';
    if (boxHeld) return 'this element changed; close the box to see it';
    if (boxBehind) return 'this directive changed on disk; close the box to see it';
    return null;
  }

  // A notice takes the docket's message unless an error holds it.
  function showNotice() {
    if (problem && !problemIsNotice) return;
    showProblem(notice(), true);
  }

  // Elements with open threads, in document order; only those that pass only(id), if given.
  function directiveElements(only) {
    var els = [];
    for (var id in markers) {
      var el = elementFor(id);
      if (el && hasThread(id) && (!only || only(id))) els.push(el);
    }
    return els.sort(function (a, b) { return follows(a, b) ? -1 : 1; });
  }

  function follows(a, b) {
    return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  // Scroll the next (dir 1) or previous (dir -1) directive's element to the middle of the window
  // and show its crop marks for a moment. Its marker's tip shows what it says, until the next click,
  // so you can read through the directives without opening each one. Wraps around at the ends.
  // only narrows the steps, to new replies for the docket's second row. source() gives other
  // elements to step through, the notices' for the third row, whose tip is beside the check
  // tile and says what the agent said the change is for, when it said.
  // An element that fits the window scrolls to its middle. A taller one scrolls to its top, with
  // room above for its crop marks, so you see where it starts and not its middle.
  var SCROLL_ROOM = 48;
  function scrollToShow(el) {
    var rect = el.getBoundingClientRect();
    if (rect.height <= window.innerHeight - 2 * SCROLL_ROOM) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    window.scrollTo({ top: rect.top + window.scrollY - SCROLL_ROOM, behavior: 'smooth' });
  }

  function step(dir, only, source) {
    var els = source ? source() : directiveElements(only);
    if (!els.length) return;
    var before = source === noticeElements ? innerFirst : follows;
    var from = current !== null && elementFor(current);
    var target = null;
    if (dir > 0) {
      for (var i = 0; i < els.length && !target; i++) if (!from || before(from, els[i])) target = els[i];
      target = target || els[0];
    } else {
      for (var j = els.length - 1; j >= 0 && !target; j--) if (!from || before(els[j], from)) target = els[j];
      target = target || els[els.length - 1];
    }
    closeBox('step');
    current = target.getAttribute('data-hrv');
    scrollToShow(target);
    flashed = target;
    positionHover();
    showTip(current, !!source);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () {
      flashed = null;
      positionHover();
    }, 2000);
  }

  // Switch between edit mode and directive mode. The open box stays open on its element, the
  // same box session, so the directive in it and the edits made stay one Done. To directive
  // mode: the element leaves its editing state, its last edit saved, and the box shows beside
  // it, focus in the directive. To edit mode: the element goes into its editing state, as a
  // click would put it, and the box tucks out of sight; an element with no editing state
  // keeps its box in sight. The cursor rule is the one place the mode reaches the page: an
  // attribute on the html element.
  var EDIT_MODE = 'edit mode', DIRECTIVE_MODE = 'directive mode';
  // ⌘\ (Ctrl+\ off a Mac) switches the mode from anywhere, typing or not; m does outside a text field.
  function modeKey() { return MAC ? '⌘\\' : 'Ctrl+\\'; }
  // spot: where a click landed (spotUnder), for the caret; with none, the caret goes to the spot
  // the box holds (hrvSpot): the click that opened it, or where the caret was as you left edit
  // mode. With neither, it goes at the end.
  function setDirecting(on, spot) {
    directing = on;
    document.documentElement.setAttribute('data-hrv-mode', on ? 'directive' : 'edit');
    if (box) {
      if (on) toDirecting();
      else toEditing(spot);
    }
    updateDocket();
  }

  // Whether the element has an editing state for edit mode to put it in.
  function hasEditingState(id) {
    return isTextScope(id) || isImage(id) || isLabel(id) || canGoInPage(id);
  }

  function toDirecting() {
    box.hrvSpot = caretSpot() || box.hrvSpot;
    if (ask) ask.commit();   // an image's or a label's field saves and goes
    if (inPage) leavePage();
    finishText();
    if (saveTimer) saveNow();   // the last edit goes out as the element leaves its editing state
    seatText();
    if (boxTucked) {
      boxTucked = false;
      box.classList.remove('hrv-tucked');
      syncMarker(boxId);
    }
    var el = elementFor(boxId), r = el && el.getBoundingClientRect();
    if (r && (r.bottom < 0 || r.top > window.innerHeight)) scrollToShow(el);
    positionBox();
    var ta = box.querySelector('textarea.hrv-directive');
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
    schedulePosition();
  }

  function toEditing(spot) {
    var id = boxId;
    if (!hasEditingState(id)) return;
    spot = spot || box.hrvSpot;
    boxTucked = true;
    box.classList.add('hrv-tucked');
    syncMarker(id);
    seatText();
    if (textEl) caretInText(spot);
    else if (isImage(id)) askImage();
    else if (isLabel(id)) askLabel();
    else switchPlace(spot);
    schedulePosition();
  }

  function isModeKey(e) {
    return e.key === '\\' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
  }

  // ⌘\ in capture, so it reaches here from the box, the markdown field, and an image's or a
  // label's field, which keep their keys from the page.
  document.addEventListener('keydown', function (e) {
    if (!isModeKey(e) || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    setDirecting(!directing);
  }, true);

  // m switches the mode, unless you're typing somewhere or hold a modifier: a page key, as c and
  // d are. A page can have hotkeys of its own, and those win: the page keys listen on the window,
  // where a key arrives after the page's scripts have heard it, and leave one the page took
  // (preventDefault).
  window.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.key !== 'm' || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.isComposing) return;
    var t = e.target;
    if (t instanceof Element && (t.isContentEditable || t.closest('input, textarea, select'))) return;
    e.preventDefault();
    setDirecting(!directing);
  });

  // ⌥↓ and ⌥↑ step, unless the reader is typing somewhere.
  document.addEventListener('keydown', function (e) {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var t = e.target;
    if (t instanceof Element && (t.isContentEditable || t.closest('input, textarea, select'))) return;
    e.preventDefault();
    step(e.key === 'ArrowDown' ? 1 : -1);
  });

  // Flipping through changes: a click on the changes row or its arrows, or c, starts it. Then ↓ and n
  // go to the next change, ↑ and p to the previous, space takes the mark off, and Enter takes it
  // off and goes to the next. Escape, a click anywhere else, or no changes left ends it, and the
  // page has its keys back. With no box open, c starts at the first change and d steps to the
  // next directive. None of these with a modifier held, while you type in the page, or when the
  // page took the key.
  var flipping = false;
  document.addEventListener('click', function (e) {
    if (!(e.target instanceof Element && e.target.closest('.hrv-row3'))) flipping = false;
  }, true);

  // c, or a click on the changes row: the first change, and flipping starts.
  function firstChange() {
    flipping = true;
    current = null;
    step(1, null, noticeElements);
  }

  window.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || box || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    var t = e.target;
    if (t instanceof Element && (t.isContentEditable || t.closest('input, textarea, select'))) return;
    var changes = noticeElements().length > 0;
    if (!changes) flipping = false;
    var key = e.key;
    if (key === 'c' && changes) {
      firstChange();
    } else if (key === 'd' && directiveCount() > 0) {
      flipping = false;
      step(1);
    } else if (!flipping) {
      return;
    } else if (key === 'Escape') {
      flipping = false;
      return;
    } else if (key === 'ArrowDown' || key === 'n') {
      step(1, null, noticeElements);
    } else if (key === 'ArrowUp' || key === 'p') {
      step(-1, null, noticeElements);
    } else if (key === ' ') {
      ackCurrent();
    } else if (key === 'Enter') {
      ackCurrent();
      step(1, null, noticeElements);
    } else {
      return;
    }
    e.preventDefault();
  });

  function ackCurrent() {
    if (current !== null && noticeMarks[current]) ackNotice(current);
  }

  // ---- telemetry ----

  // When the server has telemetry on, the client records spans for its saves and posts them to
  // the server, which sends them on with its own. No SDK: a span is a plain object, and the
  // server makes an OTel span with the same IDs and times. Off, startSpan returns null and
  // nothing is recorded.
  var tracing = !!document.querySelector('#hrv-directives[data-telemetry]');
  var finished = [];        // ended spans, not yet posted
  var flushTimer = null;

  function randomHex(bytes) {
    var a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }

  function clock() { return performance.timeOrigin + performance.now(); }

  // A span without a parent starts a trace. kind 'client' marks a span that a server span continues.
  function startSpan(name, parent, attributes, kind) {
    if (!tracing) return null;
    return {
      name: name, kind: kind,
      traceId: parent ? parent.traceId : randomHex(16), spanId: randomHex(8),
      parentSpanId: parent ? parent.spanId : undefined,
      start: clock(), attributes: attributes || {}, events: []
    };
  }

  // A moment in a span. Honeycomb draws it as a dot on the span's bar.
  function addEvent(span, name, attributes) {
    if (span && !span.end) span.events.push({ name: name, time: clock(), attributes: attributes || {} });
  }

  // Honeycomb caps a string attribute at 64 KB; the length attribute beside it keeps the full count.
  function capped(s) { return s.length > 50000 ? s.slice(0, 50000) : s; }

  // Ending a span twice keeps the first end.
  function endSpan(span, error) {
    if (!span || span.end) return;
    span.end = clock();
    if (error) span.error = String(error);
    finished.push(span);
    if (!flushTimer) flushTimer = setTimeout(flushSpans, 2000);
  }

  function flushSpans() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (finished.length === 0) return;
    var body = JSON.stringify(finished);
    finished = [];
    navigator.sendBeacon('/.hrv/spans', new Blob([body], { type: 'application/json' }));
  }
  // A tab going away may not fire pagehide; hidden is the last moment it reliably sees.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushSpans();
  });
  window.addEventListener('pagehide', flushSpans);

  // ---- saving ----

  // The docket counts open threads: a directive, or turns the agent answered.
  function directiveCount() {
    return Object.keys(markers).filter(hasThread).length;
  }

  // Mark a change to send. A change already waiting sends the latest value, once. Each change
  // is a trace, from when it goes out until its answer is applied; the edits before that are times.
  // session names the box it came from.
  function addUnsent(kind, id, session) {
    var now = clock();
    for (var i = 0; i < unsent.length; i++) {
      if (unsent[i].kind === kind && unsent[i].id === id) {
        unsent[i].lastEdit = now;
        return unsent[i].edits++;
      }
    }
    unsent.push({ kind: kind, id: id, session: session, edits: 1, firstEdit: now, lastEdit: now });
  }

  // The span for a change going out: how long it waited, and the scope's content before and after.
  function startSave(change) {
    var span = startSpan('save ' + change.kind, null, { 'hrv.change.kind': change.kind, 'hrv.scope.id': change.id });
    if (!span) return null;
    var a = span.attributes, el = elementFor(change.id);
    a['hrv.box.session'] = change.session;
    a['hrv.edits'] = change.edits;
    a['hrv.wait.ms'] = span.start - change.firstEdit;
    a['hrv.quiet.ms'] = span.start - change.lastEdit;
    if (el) {
      a['hrv.element'] = el.localName;
      a['hrv.html.before'] = capped(el.outerHTML);
      a['hrv.html.before.length'] = el.outerHTML.length;
    }
    if (change.kind === 'html' || change.kind === 'attributes') a['hrv.directive'] = capped(savedDirectives[change.id] || '');
    if (change.kind === 'resolve' || change.kind === 'field' || change.kind === 'html' || change.kind === 'attributes') return span;
    var markdown = change.kind === 'markdown';
    if (markdown) a['hrv.reverted'] = !!change.reverted;
    var before = (markdown ? markdowns[change.id] : savedDirectives[change.id]) || '';
    var after = (markdown ? edits[change.id] : directives[change.id]) || '';
    a['hrv.' + change.kind + '.before'] = capped(before);
    a['hrv.' + change.kind + '.before.length'] = before.length;
    a['hrv.' + change.kind + '.after'] = capped(after);
    a['hrv.' + change.kind + '.after.length'] = after.length;
    // The scope's directive once this save lands, so every save shows what was asked of the scope.
    a['hrv.directive'] = capped(markdown ? savedDirectives[change.id] || '' : after);
    return span;
  }

  // A directive save carries the replies the tab has seen on the element, so the server refuses
  // one typed before a reply came in, instead of writing it again after the reply. It carries the
  // element's ancestors too, for where it lands if the element is gone. A save from a box names
  // its session, which Done names too.
  function bodyFor(change) {
    var body = { id: change.id, base: bases[change.id] || '' };
    if (change.kind === 'resolve') body.resolve = true;
    else if (change.kind === 'field') body.field = fieldValue(elementFor(change.id));
    else if (change.kind === 'html') {
      body.html = htmls[change.id];
      if (splitting[change.id]) body.paragraphs = true;
    }
    else if (change.kind === 'attributes') body.attributes = attrs[change.id];
    else body[change.kind] = change.kind === 'markdown' ? edits[change.id] : (directives[change.id] || '');
    if (change.kind === 'directive') {
      body.replies = repliesSeen(change.id);
      body.ancestors = ancestorIds(change.id);
    }
    if (change.session && /^(directive|markdown|html|attributes)$/.test(change.kind)) body.session = change.session;
    var spill = spills[change.id];
    if (change.kind === 'markdown' && spill && spill.session === change.session) body.spill = spill.ids;
    return body;
  }

  // The IDs of the element's ancestors, nearest first; not a table row, which is no scope.
  function ancestorIds(id) {
    var ids = [], el = elementFor(id);
    for (var a = el && el.parentNode; a && a.nodeType === 1; a = a.parentNode) {
      if (a.hasAttribute('data-hrv') && a.localName !== 'tr') ids.push(a.getAttribute('data-hrv'));
    }
    return ids;
  }

  function repliesSeen(id) {
    return (threads[id] || []).filter(function (t) { return t.prefix === REPLY; }).length;
  }

  // A markdown save answers with the HTML that replaced the scope. The page takes it, and the
  // markdown of the scopes around it. Elements the edit deleted take their directives with them.
  // If the scope's own element went (a list typed into a paragraph), its ID moves to the one
  // that holds it now, and so do its directive, the box, and changes not yet sent.
  // A save can make elements beside the scope's own (a <p> typed in a paragraph splits it): the
  // box's next save replaces them too, so the page takes its HTML in place of all of them.
  function applyScope(id, data, session, sent) {
    var el = elementFor(id);
    var focused = el && el.contains(document.activeElement);
    var spot = focused && el === textEl ? caretSpot() : null;   // the caret goes to the new element
    delete heldHtml[id];   // what this answer holds is newer
    if (el) replaceRun([el].concat((sent || []).map(elementFor).filter(Boolean)), fragmentFor(el, data.html));
    for (var k in data.markdowns) markdowns[k] = data.markdowns[k];
    if (data.id && data.id !== id) moveId(id, data.id);
    if (focused) returnFocus(elementFor(data.id || id));   // focus came back here on close
    delete spills[id];
    if (data.id && data.spill && data.spill.length) spills[data.id] = { session: session, ids: data.spill };
    for (var d in markers) {
      if (!elementFor(d)) {
        delete directives[d];
        delete threads[d];
        syncMarker(d);
      }
    }
    if (box && !elementFor(boxId)) dropBox();
    else if (box) {
      seatInPage();   // the field in the page stands in for the new element too
      seatText();     // and the text in place is the new element's
      if (spot && textEl) caretInText(spot);
      box.setAttribute('aria-label', describe(elementFor(boxId)));
      box.hrvSyncActions();   // a scope that moved to a new ID has no commit to revert to
      syncBar();
    }
    updateDocket();
    schedulePosition();
  }

  // An html save answers as a markdown save does, but the page you type in can't change under
  // the caret: while its text is in place, the answer waits (heldHtml), and the page takes it
  // when the text leaves place (seatText). The markdown comes now, and the markdown field
  // follows the page until you type in the field.
  function tookHtml(id, data) {
    for (var k in data.markdowns) markdowns[k] = data.markdowns[k];
    heldHtml[id] = data;
    var c = box && boxId === id && box.hrvContent;
    if (c && !fieldTyped && typeof markdowns[id] === 'string') {
      var spot = inPage ? caretSpot() : null;   // a new value sends the caret to the end
      c.field.value = markdowns[id];
      if (inPage) caretInField(spot);
      fit(c.field);
      box.hrvSyncActions();
    }
    takeHeld();
  }

  // The fragment goes where the first of the elements was; they and everything between them go.
  function replaceRun(els, fragment) {
    var first = els[0], last = els[0];
    els.forEach(function (e) {
      if (e.parentNode !== first.parentNode) return;
      if (first.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING) first = e;
      if (last.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) last = e;
    });
    while (first !== last && first.nextSibling && first.nextSibling !== last) first.parentNode.removeChild(first.nextSibling);
    if (first !== last) last.remove();
    first.replaceWith(fragment);
  }

  // A template parses as HTML, where an SVG <text> is an unknown element that doesn't draw.
  // Inside an SVG, parse in the parent's context so new elements land in its namespace.
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function fragmentFor(el, html) {
    var parent = el.parentNode;
    if (parent && parent.namespaceURI === SVG_NS) {
      var range = document.createRange();
      range.selectNode(el);
      return range.createContextualFragment(html);
    }
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    return tpl.content;
  }

  function moveId(from, to) {
    if (hasText(from) && !hasText(to)) directives[to] = directives[from];
    if (threads[from] && !threads[to]) threads[to] = threads[from];
    delete directives[from];
    delete threads[from];
    if (boxId === from) boxId = to;
    syncMarker(from);
    syncMarker(to);
    if (from in edits) edits[to] = edits[from];
    delete edits[from];
    if (from in htmls) htmls[to] = htmls[from];
    delete htmls[from];
    if (from in attrs) attrs[to] = attrs[from];
    delete attrs[from];
    unsent.forEach(function (c) { if (c.id === from) c.id = to; });
    if (current === from) current = to;
  }

  // One PUT at a time, one change per PUT. When a PUT ends, the next change goes out.
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (saving || unsent.length === 0) return;
    saving = true;
    var change = unsent.shift();
    if (change.kind === 'done') return sendDone(change);
    if (change.kind === 'refresh') return refresh(change);
    if (change.kind === 'ack') return sendAck(change);
    var failed = false, unreachable = false;
    var fromBox = !!box;   // a save made while a box is open reports in the box
    inFlight = change;
    change.span = startSave(change);
    var put = startSpan('PUT', change.span, { 'hrv.queued': unsent.length }, 'client');
    var apply = null;
    var headers = { 'Content-Type': 'application/json' };
    if (put) headers.traceparent = '00-' + put.traceId + '-' + put.spanId + '-01';
    var body = bodyFor(change);
    fetch(location.pathname, {
      method: 'PUT',
      headers: headers,
      body: JSON.stringify(body)
    }).then(function (res) {
      if (put) put.attributes['http.response.status_code'] = res.status;
      endSpan(put);
      apply = startSpan('apply', change.span);
      if (res.ok || res.status === 412) return res.json();
      return res.text().then(function (t) {
        throw new Error(t || ('HTTP ' + res.status));
      });
    }).then(function (data) {
      if (!data.ok && typeof data.replies === 'number') {
        // A reply came in before this turn landed: catch up first, then send what's left of it.
        unsent.unshift({ kind: 'refresh', target: null, retry: { id: change.id, text: body.directive } });
        return;
      }
      if (!data.ok) {
        failed = 'conflict: ' + data.error;
        refused(change, data.error);
        return;
      }
      // An element held for the open box keeps the base the box opened on, so no content save
      // lands on content the box doesn't show.
      for (var id in data.bases) if (!heldBases[id] && !staleBases[id]) bases[id] = data.bases[id];
      if (change.kind === 'directive') savedDirectives[change.id] = body.directive;
      if (change.kind === 'directive' && data.from) landedOn(change.id, data);
      if (change.kind === 'resolve') savedDirectives[change.id] = '';
      if (change.kind === 'markdown') applyScope(change.id, data, change.session, body.spill);
      if (body.paragraphs) delete splitting[change.id];
      if (change.kind === 'html' || change.kind === 'attributes') tookHtml(change.id, data);
      if (data.notices) syncNotices(data.notices);
      if (change.span && typeof data.html === 'string') {
        change.span.attributes['hrv.html.after'] = capped(data.html);
        change.span.attributes['hrv.html.after.length'] = data.html.length;
      }
      // The file changed since this tab last saw it: catch up on what else changed. The page
      // shows the save's file only when the save was the one change since what it showed.
      if (data.before !== version) addRefresh(null);
      if (data.before === shown && !boxHeld) shown = data.after;
      version = data.after;
      showProblem(notice(), true);
      // A newer edit, waiting or queued, keeps the box at "saving…".
      // A catch-up waiting is no save: the notice of this very save queues one.
      if (fromBox && box && !saveTimer && !unsent.some(function (c) { return c.kind !== 'refresh'; })) boxStatus('saved');
    }).catch(function (err) {
      failed = 'save failed: ' + (err && err.message ? err.message : err);
      endSpan(put, failed);
      addUnsent(change.kind, change.id, change.session); // a later edit retries it
      if (change.reverted) markReverted(change.id);
      boxStatus('');
      showProblem(failed);
      unreachable = true;
    }).then(function () {
      endSpan(apply);
      endSpan(change.span, failed);
      saving = false;
      inFlight = null;
      takeHeld();   // an answer that came after its text left place waited only for its own save to end
      // No answer: the next edit tries again. A refusal is an answer: the queue goes on.
      if (!unreachable) saveNow();
    });
  }

  // A save the server refused can't land on a retry while the box stays open: the content it
  // started from is held until the box closes. So the box's saves of that kind stop, the docket
  // says why once, and what you typed stays in the field to copy. Your directive still saves.
  // A save from no box (a field) says so and suggests a reload.
  function refused(change, error) {
    if (change.kind === 'html') delete splitting[change.id];
    var inBox = box && change.session && boxOpened && change.session === boxOpened.session;
    if (!inBox) {
      boxStatus('not saved');
      showProblem('not saved: ' + error + '. Reload to see the page as it is now');
      return;
    }
    boxRefused = boxRefused || {};
    var content = /^(markdown|html|attributes)$/.test(change.kind);
    boxRefused[content ? 'markdown' : change.kind] = content
      ? 'this changed while your box was open, so your content edit didn\'t save: copy it, then close the box to see the change'
      : 'this element is gone, and every one around it: your directive didn\'t save. Copy it, then reload';
    unsent = unsent.filter(function (c) { return !(c.id === change.id && (c.kind === change.kind || (content && /^(markdown|html|attributes)$/.test(c.kind)))); });
    boxStatus('not saved');
    showProblem(notice(), true);
  }

  // The open box's element is gone from the file, and its directive landed on the nearest element
  // around it: its marker shows there, and the docket says where.
  function landedOn(from, data) {
    directives[data.id] = data.directive;
    savedDirectives[data.id] = data.directive;
    syncMarker(data.id);
    if (box && boxId === from) boxMovedTo = data.id;
    updateDocket();
  }

  // Done: tell the server the box session ended, with the directive the box opened with and the
  // version of the element it showed. It goes out after the box's changes, so the server has
  // every one of them, and announces what the session did. Its span,
  // started when the box closed, ends with whether the server announced.
  function sendDone(change) {
    var span = change.span;
    var body = { id: change.id, session: change.opened.session, directive: change.opened.directive, saw: change.saw, ancestors: change.ancestors };
    var headers = { 'Content-Type': 'application/json' };
    if (span) headers.traceparent = '00-' + span.traceId + '-' + span.spanId + '-01';
    var failed = false;
    fetch(location.pathname, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body)
    }).then(function (res) {
      if (span) span.attributes['http.response.status_code'] = res.status;
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      if (span) span.attributes['hrv.announced'] = !!data.announced;
    }).catch(function (err) {
      // A lost Done is an Announcement not made; the page and the file are fine.
      failed = 'done failed: ' + (err && err.message ? err.message : err);
    }).then(function () {
      endSpan(span, failed);
      saving = false;
      saveNow();
    });
  }

  // ---- live notice ----

  // The server tells the tab of every change to the file: the tab's saves and other tabs',
  // the agent's replies, and edits that go around the server. Each notice names the file's
  // version after it; a version the tab holds already, its own save's, is no news. Otherwise
  // the tab fetches the page's state and catches up. The fetch takes its turn in the queue of
  // saves, so the state it reads includes the tab's saves before it, and an answer to one of them
  // can't land on top of it.
  function listen() {
    if (!window.EventSource) return;
    var events = new EventSource(location.pathname);
    events.addEventListener('change', function (e) {
      var heard;
      try { heard = JSON.parse(e.data); } catch (err) { return; }
      if (heard.version === version) return;
      addRefresh(heard.version);
      if (!saving && !saveTimer) saveNow();
    });
    // An ack, from this tab or another: the notices now.
    events.addEventListener('notices', function (e) {
      var heard;
      try { heard = JSON.parse(e.data); } catch (err) { return; }
      syncNotices(heard.notices || []);
    });
  }

  // Queue a catch-up to the version named, or to whatever the file holds when version is null.
  // One waits at a time, aimed at the newest.
  function addRefresh(target) {
    for (var i = 0; i < unsent.length; i++) {
      if (unsent[i].kind === 'refresh') {
        if (unsent[i].target !== null) unsent[i].target = target;
        return;
      }
    }
    unsent.push({ kind: 'refresh', target: target });
  }

  function refresh(change) {
    if (change.target !== null && change.target === version) {
      saving = false;
      return saveNow();
    }
    var span = startSpan('refresh', null, { 'hrv.version.before': version || '', 'hrv.version.target': change.target || '' }, 'client');
    var headers = { Accept: 'application/json' };
    if (span) headers.traceparent = '00-' + span.traceId + '-' + span.spanId + '-01';
    var failed = false;
    // since: the version the page shows, so the answer carries what to swap in.
    fetch(location.pathname + '?since=' + encodeURIComponent(shown || 'none'), { headers: headers, cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (state) {
      var caught = applyState(state, change.retry);
      if (span) {
        span.attributes['hrv.swapped'] = caught.swapped;
        span.attributes['hrv.held'] = caught.held;
        span.attributes['hrv.updated'] = caught.updated;
      }
    }).catch(function (err) {
      // The next notice, or the next save's answer, tries again.
      failed = 'refresh failed: ' + (err && err.message ? err.message : err);
    }).then(function () {
      endSpan(span, failed);
      saving = false;
      saveNow();
    });
  }

  // A change for id waits to go out: the state from the server doesn't have it yet.
  function waiting(id) {
    return unsent.some(function (c) { return c.id === id && c.kind !== 'done' && c.kind !== 'ack'; });
  }

  // Take the file's content and threads, so the page, markers, and the docket match it. Content
  // first: the swaps (swapIn) put in what changed, so a new element's directive finds it. A
  // reply turns its marker to the bubble, a directive the agent removed takes its marker away. A
  // thread that changed under the open box shows in the box, and the field keeps what you typed
  // past what the file had (turnInBox). The box's directive changed on disk waits until the box
  // closes, so nothing changes under the user's typing, and so does an element with a change of
  // the tab's waiting to go out. retry is a turn the server refused because a reply came in
  // first: {id, text}.
  function applyState(state, retry) {
    var swapped = swapIn(state);
    var ids = {}, updated = 0, later = false, came = false;
    [directives, threads, state.directives, state.threads].forEach(function (m) {
      for (var k in m) ids[k] = true;
    });
    for (var id in ids) {
      var there = !!elementFor(id);   // an element new to the file shows after a reload
      var directive = there ? state.directives[id] : undefined;
      var thread = there ? state.threads[id] : undefined;
      var threadNow = JSON.stringify(thread || null) !== JSON.stringify(threads[id] || null);
      if (thread && extendsThread(thread, threads[id] || []) && (id === boxId || !waiting(id))) came = true;
      if (id === boxId) {
        if (threadNow) {
          turnInBox(thread, directive || '');
          updated++;
        } else if (!boxMovedTo && (directive || '') !== (savedDirectives[id] || '')) boxBehind = true;
        continue;
      }
      var retried = retry && retry.id === id;
      if (!retried && !threadNow && (directive || '') === (directives[id] || '')) continue;
      if (waiting(id)) { later = true; continue; }
      var left = retried ? pastSent(retry.text, savedDirectives[id] || '') : '';
      if (directive) directives[id] = directive;
      else delete directives[id];
      savedDirectives[id] = directive || '';
      if (thread) threads[id] = thread;
      else delete threads[id];
      if (retried) sendLeft(id, left, directive || '');
      syncMarker(id);
      updated++;
    }
    version = state.version;
    if (state.notices) syncNotices(state.notices);
    if (later) addRefresh(null);
    if (came) replyArrived();
    updateDocket();
    showNotice();
    schedulePosition();
    return { swapped: swapped.count, held: swapped.held, updated: updated };
  }

  // ---- swapping in content the tab didn't save ----

  // The state's swaps: [{id, html}], the outermost elements whose content changed since the
  // version the page shows. In each, <!--hrv-keep N--> stands for an element the tab already has
  // unchanged, wherever it sits now: the tab puts that element itself there, so it stays the same
  // node, with the open box on it. A swap that would change the open box's element, or take it
  // out of the page, is held until the box closes; the docket says so. A swap the page already
  // shows (its base is the tab's) is no change. Bases and markdowns come from the state, except
  // for held elements and those around them, which keep the old: a content save there is
  // refused, as it was. Gives {count, held}.
  function swapIn(state) {
    var swaps = state.swaps || [];
    var kept = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-hrv]'), function (el) {
      if (!inLayer(el)) kept[el.getAttribute('data-hrv')] = el;
    });
    var boxEl = box ? elementFor(boxId) : null;
    var plans = [], held = [], lost = false;
    swaps.forEach(function (s) {
      var el = kept[s.id];
      if (!el) { lost = true; return; }
      if (bases[s.id] === state.bases[s.id]) return;
      var made = fragmentFor(el, s.html);
      var root = el === document.body ? bodyContent(made) : firstElement(made);
      if (!root) { lost = true; return; }
      if (boxEl && destroys(el, root, boxEl, kept)) { held.push(el); return; }
      plans.push({ el: el, root: root });
    });
    plans.forEach(function (p) { swapOne(p.el, p.root, kept); });
    if (plans.length) {
      seatInPage();
      seatText();
      syncBar();
    }
    // A page that lost track keeps its bases, so no save lands on content it doesn't show.
    var stale = keepBasesOf(held);
    for (var h in stale) heldBases[h] = true;
    if (!lost) staleBases = {};   // the page shows the state now
    if (state.bases && !lost) for (var id in state.bases) if (!heldBases[id]) bases[id] = state.bases[id];
    if (state.markdowns && !lost) for (var k in state.markdowns) if (!heldBases[k]) markdowns[k] = state.markdowns[k];
    if (held.length) boxHeld = true;
    else if (lost) shown = null;   // the page isn't the version it named: the next catch-up takes the whole body
    else if (state.swaps) shown = state.version;
    if (lost) addRefresh(null);
    if (plans.length) {
      if (hovered && !hovered.isConnected) hovered = null;
      if (flashed && !flashed.isConnected) flashed = null;
      if (box && boxEl) box.setAttribute('aria-label', describe(boxEl));
    }
    return { count: plans.length, held: held.length };
  }

  function firstElement(fragment) {
    for (var n = fragment.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) return n;
    return null;
  }

  // A browser's template drops a <body> tag and keeps what's in it; a parser that keeps it
  // gives the body element.
  function bodyContent(fragment) {
    var only = firstElement(fragment);
    return only && only.localName === 'body' ? only : fragment;
  }

  var KEEP = /^hrv-keep (\d+)$/;
  function keepOf(node) {
    var m = node.nodeType === 8 && KEEP.exec(node.data);
    return m ? m[1] : null;
  }

  function keepsIn(root) {
    var found = [];
    (function walk(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (keepOf(c)) found.push(c);
        else if (c.nodeType === 1) walk(c);
      }
    })(root);
    return found;
  }

  // The swap would change the box's element, or something in it, or leave it out of the page.
  function destroys(el, root, boxEl, kept) {
    if (el === boxEl || boxEl.contains(el)) return true;
    if (!el.contains(boxEl)) return false;
    return !keepsIn(root).some(function (c) {
      var k = kept[keepOf(c)];
      return k && k.contains(boxEl);
    });
  }

  // The swap's content goes in. Keeps become the tab's own elements. An element whose tag and
  // attributes are the same keeps its node and takes new children, and children already in
  // place don't move, so the page doesn't jump; body always does this.
  function swapOne(el, root, kept) {
    var children = root.nodeType === 1 && el !== document.body && !sameElement(el, root) ? null : Array.prototype.slice.call(root.childNodes);
    keepsIn(root).forEach(function (c) {
      if (children && c.parentNode === root) return;
      var k = kept[keepOf(c)];
      if (k) c.parentNode.replaceChild(k, c);
      else c.parentNode.removeChild(c);
    });
    if (!children) return el.parentNode.replaceChild(root, el);
    setChildren(el, children.map(function (c) { return keepOf(c) ? kept[keepOf(c)] : c; }).filter(Boolean));
  }

  // The tab's element a against the file's b. A tabindex the tab lent for focus (returnFocus)
  // isn't the file's, nor is the contenteditable of text in place.
  function sameElement(a, b) {
    var lent = a === document.activeElement && a.getAttribute('tabindex') === '-1' && !b.hasAttribute('tabindex') ? 1 : 0;
    if (a === textEl && !b.hasAttribute('contenteditable')) lent++;
    if (a.localName !== b.localName || a.attributes.length - lent !== b.attributes.length) return false;
    for (var i = 0; i < b.attributes.length; i++) {
      if (a.getAttribute(b.attributes[i].name) !== b.attributes[i].value) return false;
    }
    return true;
  }

  // The tool's own nodes in the body: the layer, and the scripts the server added.
  function isTool(node) {
    return node === layer || (node.nodeType === 1 && /^hrv-/.test(node.id || ''));
  }

  function setChildren(parent, nodes) {
    var wanted = new Set(nodes);
    Array.prototype.slice.call(parent.childNodes).forEach(function (n) {
      if (!wanted.has(n) && !isTool(n)) parent.removeChild(n);
    });
    var at = parent.firstChild;
    nodes.forEach(function (n) {
      if (at === n) { at = n.nextSibling; return; }
      parent.insertBefore(n, at);
    });
  }

  // The IDs whose base and markdown stay as the tab had them: in a held swap, and around it.
  function keepBasesOf(held) {
    var stale = {};
    held.forEach(function (el) {
      Array.prototype.forEach.call(el.querySelectorAll('[data-hrv]'), function (e) { stale[e.getAttribute('data-hrv')] = true; });
      for (var a = el; a && a.nodeType === 1; a = a.parentNode) if (a.hasAttribute('data-hrv')) stale[a.getAttribute('data-hrv')] = true;
    });
    return stale;
  }

  // The thread changed under the open box. It shows in the box. A reply after the turns the file
  // held settles them: they go up into the thread, and the field keeps what you typed past them,
  // to send as your next turn. Done then tells what you added since the reply.
  function turnInBox(thread, directive) {
    var ta = box.querySelector('textarea.hrv-directive');
    var grew = !!thread && extendsThread(thread, threads[boxId] || []);
    if (thread) threads[boxId] = thread;
    else delete threads[boxId];
    if (grew) {
      var left = pastSent(joinTurn(boxSent, ta.value), savedDirectives[boxId] || '');
      savedDirectives[boxId] = directive;
      boxOpened.directive = directive;
      boxSent = directive;
      if (left !== ta.value) {
        ta.value = left;
        fit(ta);
      }
      setDirective(boxId, joinTurn(boxSent, left));
      if (left.trim()) scheduleSave('directive', boxId);
    }
    box.hrvSyncActions();
    box.hrvShowThread();
    syncMarker(boxId);
  }

  function extendsThread(now, before) {
    return now.length > before.length && JSON.stringify(now.slice(0, before.length)) === JSON.stringify(before);
  }

  // What you typed past the turn the file held, sent: that turn is settled now, under a reply.
  function pastSent(typed, sent) {
    var s = sent.replace(/\s+$/, '');
    if (!s) return typed;
    if (typed.trim() === s.trim()) return '';
    if (typed.indexOf(s) === 0) return typed.slice(s.length).replace(/^\s+/, '');
    return typed;
  }

  // A closed box's turn the server refused, because a reply came first: what's left of it goes
  // out next, ahead of the box's Done, and Done tells what's new since the reply.
  function sendLeft(id, left, now) {
    var session = null;
    unsent.forEach(function (c) {
      if (c.kind !== 'done' || c.id !== id) return;
      c.opened.directive = now;
      session = c.opened.session;
    });
    if (!left.trim()) return;
    directives[id] = left;
    var t = clock();
    unsent.unshift({ kind: 'directive', id: id, session: session, edits: 1, firstEdit: t, lastEdit: t });
  }

  function scheduleSave(kind, id) {
    addUnsent(kind, id, boxOpened && boxOpened.session);
    boxStatus('saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  // ---- directive box ----

  var MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  var HINT = (MAC ? '⌘↵' : 'Ctrl+Enter') + ' or esc to close';
  // Clear's hotkey: Option-Command-Backspace (Ctrl+Alt+Backspace elsewhere). In a textarea,
  // ⌘⌫ and ⌥⌫ delete text, and the browser takes ⌘⇧⌫; nothing claims this one.
  var CLEAR_KEY = MAC ? '⌥⌘⌫' : 'Ctrl+Alt+Backspace';
  // ⌘/ (Ctrl+/ elsewhere) switches a scope between its text in place and its markdown in the page.
  var PLACE_KEY = MAC ? '⌘/' : 'Ctrl+/';
  var TEXT = 'Text', MARKDOWN = 'Markdown';
  // Stepping the box out to the scope that holds its element, and back in: ⌘> and ⌘<, which go
  // the way the bar's › points (Ctrl+> and Ctrl+< elsewhere). Chrome on a Mac takes ⌥⌘↑ and
  // ⌥⌘↓ to cycle focus through its toolbars, and ⌘, for its settings; neither Chrome's nor
  // macOS's shortcut lists name ⌘< or ⌘>.
  var UP_KEY = MAC ? '⌘>' : 'Ctrl+>', DOWN_KEY = MAC ? '⌘<' : 'Ctrl+<';
  var statusTimer = null;

  // The box footer's words: the hint, or the save status while one is current.
  function boxStatus(text) {
    if (!box) return;
    var hint = box.querySelector('.hrv-hint');
    clearTimeout(statusTimer);
    hint.textContent = text || HINT;
    hint.className = 'hrv-hint' + (text ? ' hrv-status' : '');
    if (text === 'saved') statusTimer = setTimeout(function () { boxStatus(''); }, 2000);
  }

  // What the header calls the element: its tag, then the start of its text.
  // An element with no text falls back to its alt, aria-label, or title.
  function describe(el) {
    var text = (el.textContent || '').replace(SPACE, ' ').trim() ||
      el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    if (text.length > 80) text = text.slice(0, 80);
    return el.localName + (text ? ' · ' + text : '');
  }

  // Grow a textarea to fit its text; CSS max-height caps it, and past that it scrolls.
  function fit(ta) {
    ta.style.height = '0px';
    ta.style.height = ta.scrollHeight + ta.offsetHeight - ta.clientHeight + 'px';
  }

  function setDirective(id, text) {
    if (text.trim() === '') delete directives[id];
    else directives[id] = text;
    syncMarker(id);
    updateDocket();
  }

  // Commit and close the open box: Done. by says what closed it, for telemetry: it goes on the
  // done span, and a close while a save is going is an event on that save's span too.
  function closeBox(by) {
    if (!box) return;
    if (ask) ask.commit();   // what the image's or label's field holds saves before Done
    finishText();
    var id = boxId;
    var ta = box.querySelector('textarea.hrv-directive');
    setDirective(boxId, joinTurn(boxSent, ta.value));
    var span = startSpan('done', null, {
      'hrv.box.session': boxOpened.session, 'hrv.scope.id': id, 'hrv.close.by': by, 'hrv.queued': unsent.length
    }, 'client');
    // saw: the version of the element the box showed, held or not. ancestors: where Done looks
    // for the directive when the element is gone.
    unsent.push({ kind: 'done', id: id, opened: boxOpened, saw: bases[id] || '', ancestors: ancestorIds(id), span: span });
    dropBox();
    if (by === 'done' || by === 'key' || by === 'resolve') returnFocus(elementFor(id));
    syncMarker(id);   // closed, a turn of yours is the agent's to work on
    var told = boxRefused || boxMovedTo;
    boxRefused = null;
    boxMovedTo = null;
    for (var h in heldBases) staleBases[h] = true;
    heldBases = {};
    // The file changed this element while the box was open: catch up, after the box's saves.
    if (boxBehind || boxHeld) {
      boxBehind = false;
      boxHeld = false;
      addRefresh(null);
    }
    if (told) showProblem(notice(), true);
    saveNow();
    if (inFlight) addEvent(inFlight.span, 'close box', { 'hrv.close.by': by, 'hrv.scope.id': id, 'hrv.pending': unsent.length });
  }

  // Focus goes back to the element the box was for, as a dialog gives it back to what opened it,
  // so Tab goes on from there. An element that can't take focus (a p, a section) holds
  // tabindex=-1 until focus leaves it, so the page keeps no mark.
  function returnFocus(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (document.activeElement === el) return;
    el.setAttribute('tabindex', '-1');
    el.addEventListener('blur', function drop() {
      el.removeAttribute('tabindex');
      el.removeEventListener('blur', drop);
    });
    el.focus({ preventScroll: true });
  }

  // Close the box without committing: its element is gone, and its directive with it.
  function dropBox() {
    clearTimeout(statusTimer);
    if (inPage) leavePage();
    dropAsk();
    var id = boxId, tucked = boxTucked;
    box.hrvEditing.remove();
    box.remove();
    box = null;
    boxId = null;
    boxTucked = false;
    boxOpened = null;
    boxSent = '';
    if (tucked) syncMarker(id);
    seatText();
    positionCrop(selectedCrop, null);
    positionHover();
  }

  // ---- markdown in the page ----
  // A scope's markdown edits in the page, where its element sits: ⌘/, or the key on the editing
  // tag, puts the open box's markdown field there. The element hides, and the field takes its
  // place, its size, and its font, and grows with the text. The box holds no field for it: out
  // of the page, the field is out of the document, and follows the text edited in place. ⌘/
  // again brings a text scope's text back in place, and the edit goes on; a scope that holds
  // blocks edits as markdown alone, so ⌘/ leaves it. Escape, ⌘↵, or a click away ends the
  // edit, and the element shows again, as the last save's answer made it. One editable scope
  // at a time: the rest of the page doesn't change. A row holds cells alone, so a cell's field
  // sits in a stand-in cell of the same tag and class, and the row keeps its count of cells. An
  // svg <text> can't hold the field: a label's text edits in a field over it (askLabel).
  var inPage = false;       // the open box's markdown field is in the page
  var standIn = null;       // the cell that holds the field in a row, while it stands in for a cell
  var HIDDEN = 'data-hrv-in-markdown';   // on the element the field stands in for; client.css hides it

  function isPlaceKey(e) {
    return e.key === '/' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
  }

  // The editable scope's markdown can go in the page, and whether it switches there and back
  // with its text in place. The rules are markdownInPage and switchesPlace in domain/scopes.mjs.
  function canGoInPage(id) {
    var el = elementFor(id);
    return !!el && isScope(id) && !el.closest('svg') && !noRevise(el);
  }

  function isCell(el) {
    return el.localName === 'td' || el.localName === 'th';
  }

  function canSwitch(id) {
    return isTextScope(id) && canGoInPage(id);
  }

  // Where the box's element shows: the field, while it stands in for the element.
  function shownAs(id) {
    return inPage && id === boxId ? box.hrvContent.field : elementFor(id);
  }

  // spot: where the caret goes, for a click; with none, it stays at the words it was at.
  function switchPlace(spot) {
    if (!box || !box.hrvContent || directing) return;   // directive mode edits nothing
    var field = box.hrvContent.field;
    spot = spot || caretSpot();
    if (inPage) {
      if (!isTextScope(boxId)) return;   // its blocks have no text to edit in place
      leavePage();
    } else {
      var el = elementFor(boxId);
      if (!canGoInPage(boxId)) return;
      finishText();
      wearElement(field, el);
      if (isCell(el)) {
        standIn = document.createElement(el.localName);
        ['class', 'style', 'colspan', 'rowspan'].forEach(function (a) {
          if (el.hasAttribute(a)) standIn.setAttribute(a, el.getAttribute(a));
        });
        standIn.id = 'hrv-stand-in';   // the tool's own: a swap leaves it be (isTool)
        // The table lays out its columns from its cells' content, and a field's isn't the
        // cell's: the stand-in holds the cell's width, so the columns stay put.
        standIn.style.setProperty('width', el.getBoundingClientRect().width + 'px');
        standIn.style.setProperty('box-sizing', 'border-box');
        standIn.appendChild(field);
      }
      field.id = 'hrv-in-page';
      inPage = true;
      seatInPage();
    }
    // The last edit goes out now, so the element, or the field that follows the text, shows it soon.
    if (saveTimer) saveNow();
    seatText();
    fit(field);
    box.hrvSyncActions();
    if (textEl) caretInText(spot);
    else {
      field.focus({ preventScroll: true });
      caretInField(spot);
    }
    schedulePosition();
  }

  // The field takes the element's box and type: its width, its height as the least, its margins
  // and padding, and its font, so the markdown sits where the text did. In a cell, the stand-in
  // cell has no padding (client.css), and the field takes the cell's padding and fills it, so the
  // text, the column, and the outline stay where they were with the text in place.
  var WORN = ['font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'letter-spacing',
    'color', 'text-align'];
  var SPACED = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left'];
  function wearElement(field, el) {
    var cs = getComputedStyle(el);
    var cell = isCell(el);
    WORN.concat(cell ? SPACED.slice(4) : SPACED).forEach(function (p) {
      var v = cs.getPropertyValue(p);
      if (v) field.style.setProperty(p, v);
    });
    var r = el.getBoundingClientRect();
    var width = cell ? el.clientWidth : r.width, height = cell ? el.clientHeight : r.height;
    var inline = /^inline/.test(cs.getPropertyValue('display') || '');
    field.style.setProperty('display', inline ? 'inline-block' : 'block');
    if (width) field.style.setProperty('width', (inline ? Math.max(width, 240) : width) + 'px');
    if (height) field.style.setProperty('min-height', height + 'px');
  }

  // The field sits just before its element, in its stand-in cell for a cell, and the element
  // hides. A save's answer and a swap put in a new element, or move nodes around the field; this
  // puts it back.
  function seatInPage() {
    if (!inPage) return;
    var field = box.hrvContent.field, el = elementFor(boxId);
    if (!el) return;
    var seat = standIn || field;
    var typing = document.activeElement === field;
    // The field holds the markdown of its spill too, so the spill hides with the element. A
    // spill can start before it, and the field goes before them all.
    var stoodFor = [el].concat(((spills[boxId] || {}).ids || []).map(elementFor).filter(function (e) {
      return e && e.parentNode === el.parentNode;
    }));
    var first = stoodFor.reduce(function (a, b) {
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a;
    });
    if (seat.nextSibling !== first) first.parentNode.insertBefore(seat, first);
    stoodFor.forEach(function (e) { e.setAttribute(HIDDEN, ''); });
    if (typing && document.activeElement !== field) field.focus({ preventScroll: true });
  }

  // The field leaves the document, and the element shows again.
  function leavePage() {
    var c = box.hrvContent;
    inPage = false;
    c.field.removeAttribute('id');
    c.field.removeAttribute('style');
    c.field.remove();
    if (standIn) standIn.remove();
    standIn = null;
    Array.prototype.forEach.call(document.querySelectorAll('[' + HIDDEN + ']'), function (el) {
      el.removeAttribute(HIDDEN);
    });
  }

  // Edit, then ⌘\, at the top right of the box: a click is ⌘\, edit mode, the box tucked.
  function toEditButton() {
    var b = button();
    b.className = 'hrv-btn hrv-quiet hrv-switch hrv-to-edit';
    b.title = 'Edit this element (' + modeKey() + ')';
    b.textContent = 'Edit ' + modeKey();
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      setDirecting(false);
    });
    return b;
  }

  // ---- the editing tag ----
  // The pencil the markers wear, then ⌘\: a click is ⌘\, directive mode with the box in sight.
  // Focus stays in what you edit until the switch takes it, so a field's blur closes nothing.
  function toDirectiveButton() {
    var b = button();
    b.className = 'hrv-btn hrv-quiet hrv-to-directive';
    b.title = 'Leave a directive (' + modeKey() + ')';
    b.appendChild(icon());
    b.appendChild(document.createTextNode(modeKey()));
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      setDirecting(true);
    });
    return b;
  }

  // The scope the open box is for wears a tag above its top-left corner: how you edit it,
  // "Text" (in place, or an svg label's field) or "Markdown" (in the page), then the key that
  // switches, "⌘/ markdown" or "⌘/ text", when it can, then the pencil and ⌘\, which leaves a
  // directive: directive mode. A click on either key does what it does. Revert sits at its end,
  // once the scope differs from its last commit. An image in its popover, which holds the
  // pencil and ⌘\ itself, an svg <text> that can't hold the field, or any scope in directive
  // mode, which edits nothing, shows no tag.
  function editingTag() {
    var tag = document.createElement('div');
    tag.className = 'hrv-editing';
    var mode = document.createElement('span');
    mode.className = 'hrv-editing-mode';
    var key = button();
    key.className = 'hrv-btn hrv-quiet hrv-switch';
    key.addEventListener('click', function (e) {
      e.stopPropagation();
      switchPlace();
    });
    var directive = toDirectiveButton();
    var revertButton = button();
    revertButton.className = 'hrv-btn hrv-quiet';
    revertButton.textContent = 'Revert';
    revertButton.title = 'Put back the content this had at the last commit';
    revertButton.addEventListener('click', function (e) {
      e.stopPropagation();
      revertScope();
    });
    // Focus stays in what you edit: the text in place keeps its caret through a click here.
    [key, revertButton].forEach(function (b) {
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    });
    tag.appendChild(mode);
    tag.appendChild(key);
    tag.appendChild(directive);
    tag.appendChild(revertButton);
    tag.hrvMode = mode;
    tag.hrvKey = key;
    tag.hrvRevert = revertButton;
    return tag;
  }

  function syncEditing() {
    var tag = box && box.hrvEditing;
    if (!tag) return;
    var c = box.hrvContent;
    var label = !!ask && isLabel(boxId);
    var mode = inPage ? MARKDOWN : textEl || label ? TEXT : '';
    var switches = !!c && (inPage ? isTextScope(boxId) : !ask && canGoInPage(boxId));
    tag.setAttribute('data-for', boxId);
    tag.hidden = directing || (!mode && !switches);
    tag.hrvMode.textContent = mode;
    tag.hrvMode.hidden = !mode;
    tag.hrvKey.hidden = !switches;
    tag.hrvKey.textContent = PLACE_KEY + ' ' + (inPage ? 'text' : 'markdown');
    tag.hrvKey.title = inPage ? 'Edit its text in place' : 'Edit its markdown in the page';
    tag.hrvRevert.hidden = tag.hidden || !c || typeof committed[boxId] !== 'string' || c.field.value === committed[boxId];
    schedulePosition();
  }

  // Put back the scope's markdown at its last commit. In the page, it types over the field, so
  // ⌘Z takes it back; with the text in place, the field out of the document saves it, and the
  // text shows it when the save answers.
  function revertScope() {
    if (!box || !box.hrvContent) return;
    var field = box.hrvContent.field;
    if (inPage) revert(field, boxId);
    else {
      setField(field, committed[boxId]);
      markReverted(boxId);
    }
  }

  // Above the scope's top-left corner, its left edge on the pencil's; right of the pencil when
  // the pencil sits above the corner; below the scope at the top of the page.
  function positionEditing() {
    var tag = box && box.hrvEditing;
    if (!tag || tag.hidden) return;
    var el = shownAs(boxId);
    var rect = el && el.getBoundingClientRect();
    if (!rect || isHidden(rect)) { tag.style.display = 'none'; return; }
    tag.style.display = '';
    var o = layerOrigin();
    var left = rect.left + window.scrollX, top = rect.top + window.scrollY;
    var x = left - TILE >= 2 ? left - TILE : left + TILE / 2 + 2;
    var y = top - tag.offsetHeight - 2;
    if (y < 2) y = rect.bottom + window.scrollY + 2;
    tag.style.left = x - o.x + 'px';
    tag.style.top = y - o.y + 'px';
  }

  // ---- text in place ----
  // With the box open on a text scope, its text edits where it sits: the element is
  // contenteditable="plaintext-only", so the browser keeps the caret, selection, undo,
  // spellcheck, and IME, pastes plain text, and leaves the inline markup alone. In edit mode the
  // click opens the box tucked away and puts the caret where it landed (openBox's spot); the
  // tag's ✎ ⌘\ shows the box in directive mode. Directive mode edits nothing: the
  // box shows, the directive takes focus, and the text stays as it was; a second click on it
  // switches to edit mode, the caret where it landed. A click in text in place moves the
  // caret, and the box stays. Each edit saves the element's inner HTML (an html PUT),
  // which the server cleans (domain/html-edits.mjs). Enter adds a line in a p, which becomes a
  // paragraph when the edit is complete (finishText), and in a pre; nowhere else. ⌘/ puts
  // the markdown in the page in its place, as for any scope, and ⌘/ again brings the text back.
  // Escape and ⌘↵ close the box. One element at a time: the rest of the page doesn't change.
  var textEl = null;        // the element whose text is in place
  var heldHtml = {};        // id -> the answer to an html save, for the page once its text leaves place
  var splitting = {};       // id -> true from the save that splits its lines into paragraphs until its answer
  var fieldTyped = false;   // you typed in the markdown field since the text was edited in place

  // The box's element is in place when it is a text scope and its markdown isn't in the page.
  // An element that leaves place takes the answer its last save held.
  function seatText() {
    var want = box && !directing && !inPage && !splitting[boxId] && isTextScope(boxId) ? elementFor(boxId) : null;
    if (textEl && textEl !== want) {
      textEl.removeAttribute('contenteditable');
      dropLinkAsk();
    }
    textEl = want;
    if (want && want.getAttribute('contenteditable') !== 'plaintext-only') {
      if (want.localName !== 'pre') collapseSpace(want);
      want.setAttribute('contenteditable', 'plaintext-only');
    }
    takeHeld();
    syncEditing();
  }

  // Chrome edits a plaintext-only element with white-space: pre-wrap, whatever the page says, so
  // the line breaks and indents the formatter puts in a long paragraph would show. Its text
  // takes the shape the page showed: each run of whitespace one space, none at its ends. The
  // element looks the same, and the server trims a save's edges as it is.
  function collapseSpace(el) {
    var walker = document.createTreeWalker(el, 5);   // NodeFilter.SHOW_ELEMENT | SHOW_TEXT
    var nodes = [];
    for (var n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    // A line's start, or a space just shown, swallows the next space; text, an image, or any
    // other element with a box of its own doesn't. An element that wraps text is neither.
    var edge = function (node) {
      return node.nodeType === 1 && node.localName === 'br' ? true : node.nodeType === 1 && !node.firstChild ? false : null;
    };
    var swallow = true;
    nodes.forEach(function (node) {
      var e = edge(node);
      if (e !== null) { swallow = e; return; }
      if (node.nodeType !== 3) return;
      var data = node.data.replace(SPACE, ' ');
      if (swallow && data.charAt(0) === ' ') data = data.slice(1);
      if (data) swallow = data.charAt(data.length - 1) === ' ';
      if (data !== node.data) node.data = data;
    });
    for (var i = nodes.length - 1; i >= 0; i--) {
      var node = nodes[i], e2 = edge(node);
      if (e2 === false) break;   // a space before an image at the end shows
      if (e2 === true || node.nodeType !== 3 || !node.data) continue;
      if (node.data.charAt(node.data.length - 1) === ' ') node.data = node.data.slice(0, -1);
      break;
    }
  }

  function takeHeld() {
    for (var id in heldHtml) {
      if ((textEl && textEl === elementFor(id)) || htmlPending(id)) continue;
      var data = heldHtml[id];
      delete heldHtml[id];
      applyScope(id, data);
    }
  }

  function htmlPending(id) {
    return (inFlight && inFlight.kind === 'html' && inFlight.id === id) ||
      unsent.some(function (c) { return c.kind === 'html' && c.id === id; });
  }

  function inText(node) {
    return !!textEl && node instanceof Node && textEl.contains(node);
  }

  document.addEventListener('input', function (e) {
    if (!inText(e.target)) return;
    schedulePosition();
    // Blank text is no save: to empty a scope, edit its markdown.
    if (textEl.textContent.replace(SPACE, '').replace(/ /g, '') === '' && !textEl.querySelector('img')) return;
    htmls[boxId] = draftHtml(textEl);
    fieldTyped = false;
    if (boxRefused && boxRefused.markdown) return boxStatus('not saved');
    scheduleSave('html', boxId);
  });

  // Enter in a p types a newline into its text. The file's own whitespace went as the text came
  // in place (collapseSpace), so a newline there is one you typed, and a <br> is the file's.
  // While you edit, each save sends the newlines as <br>s, and the p stays one element under the
  // caret. When the edit is complete (the box closes, ⌘/, or ⌘\), one more save sends them as
  // newlines with paragraphs: true, and the server makes a div with a p for each line, with this
  // p's ID. Until its answer the text stays out of place: it's no p in the file any more.
  function draftHtml(el) {
    if (el.localName !== 'p' || el.textContent.indexOf('\n') < 0) return el.innerHTML;
    var copy = el.cloneNode(true);
    inOrder(copy).forEach(function (n) {
      if (n.nodeType !== 3 || n.data.indexOf('\n') < 0) return;
      n.data.split('\n').forEach(function (line, i) {
        if (i) n.parentNode.insertBefore(document.createElement('br'), n);
        if (line) n.parentNode.insertBefore(document.createTextNode(line), n);
      });
      n.remove();
    });
    return copy.innerHTML;
  }

  function finishText() {
    if (!textEl || !box || textEl !== elementFor(boxId) || textEl.localName !== 'p') return;
    if (textEl.textContent.indexOf('\n') < 0 || (boxRefused && boxRefused.markdown)) return;
    if (!/\S/.test(textEl.textContent) && !textEl.querySelector('img')) return;
    htmls[boxId] = textEl.innerHTML;
    splitting[boxId] = true;
    scheduleSave('html', boxId);
  }

  function takesLines(el) {
    return el.localName === 'p' || el.localName === 'pre';
  }

  // plaintext-only gives Enter as insertLineBreak. A heading, an item, or a cell takes no new
  // line for now. Formatting is ours (markText): formatBold and
  // formatItalic, should a browser send them, mark the text, and every other format* is refused.
  document.addEventListener('beforeinput', function (e) {
    if (!inText(e.target)) return;
    if (/^format/.test(e.inputType)) {
      e.preventDefault();
      if (MARK_INPUTS[e.inputType]) markText(MARK_INPUTS[e.inputType]);
      return;
    }
    if (takesLines(textEl)) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') e.preventDefault();
  });

  // ---- rich edits in place ----
  // ⌘B and ⌘I mark the selected text strong or em; with it all marked so already, they take the
  // mark off it. In a plaintext-only host Chrome formats nothing and sends no formatBold
  // beforeinput, so the keys come here. The marks are made on a copy of the element; its new
  // content goes in through execCommand('insertHTML'), so ⌘Z takes it back. insertHTML in a
  // plaintext-only host inserts the text alone, so the host is contenteditable="true" for the
  // call. With no execCommand (the test tab), the content is set and an input fires. The
  // selection comes back on the text it marked.
  var MARKS = { b: 'strong', i: 'em' };
  var MARK_INPUTS = { formatBold: 'strong', formatItalic: 'em' };

  function markKey(e) {
    return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && MARKS[e.key.toLowerCase()];
  }

  function markText(tag) {
    editSelection(function (copy, start, end, texts, collapsed) {
      var marked = function (t) { return !!markOf(t, tag, copy); };
      if (collapsed) {
        // A caret in a mark takes the mark off its whole run.
        var around = markOf(start.before || start.parent, tag, copy);
        if (!around) return false;
        unwrap(around);
        return true;
      }
      if (!texts.length) return false;
      var words = texts.filter(function (t) { return /\S/.test(t.data); });
      if (words.length && words.every(marked)) unmark(texts, tag, copy);
      else texts.forEach(function (t) { if (!marked(t)) wrapIn(t, tag); });
      mergeMarks(copy, tag);
      return true;
    });
  }

  // The selection in the text, where a field outside it can keep it: paths from the element.
  function selectionIn() {
    var sel = window.getSelection && window.getSelection();
    if (!textEl || !sel || !sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    if (!inText(r.startContainer) || !inText(r.endContainer)) return null;
    return { start: pathTo(r.startContainer, textEl), startOffset: r.startOffset,
      end: pathTo(r.endContainer, textEl), endOffset: r.endOffset, collapsed: r.collapsed };
  }

  // An edit to the selected text, made on a copy of the element: edit(copy, start, end, texts,
  // collapsed) gets the selection's ends, cut to the places before nodes, and the text nodes
  // between, and says whether it changed anything. The copy's content goes in (putContent),
  // and the selection comes back on the same texts. at: a selection kept (selectionIn).
  function editSelection(edit, at) {
    at = at || selectionIn();
    if (!at) return;
    var copy = textEl.cloneNode(true);
    var startNode = nodeAt(copy, at.start), endNode = nodeAt(copy, at.end);
    if (!startNode || !endNode) return;
    var end = cut(endNode, at.endOffset);   // the end first: cutting it leaves the start's place as it was
    var start = cut(startNode, at.startOffset);
    var texts = textsBetween(copy, start, end);
    if (!edit(copy, start, end, texts, at.collapsed)) return;
    var first = texts[0] && pathTo(texts[0], copy), last = texts.length && pathTo(texts[texts.length - 1], copy);
    putContent(copy.innerHTML);
    if (first) selectTexts(nodeAt(textEl, first), nodeAt(textEl, last));
  }

  // ⌘K links the selected text: a field under the text asks for the address. Enter wraps the
  // selection in <a href>; in a link already, the field holds its address, Enter changes it, and
  // an empty one takes the link off. Escape, or a click away, leaves the text as it was. A link
  // takes text from one parent: a selection across a mark's edge makes none.
  var linkAsk = null;       // the field asking for a link's address, while it shows

  function askLink() {
    var at = selectionIn();
    if (!at || at.collapsed) return;
    var link = linkAround(at);
    dropLinkAsk();
    var holder = document.createElement('div');
    holder.className = 'hrv-link-ask';
    var input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Link to: https://… or page.html#id';
    input.setAttribute('aria-label', 'Link address');
    input.value = link ? link.getAttribute('href') || '' : '';
    holder.appendChild(input);
    var el = textEl;
    var back = function () {
      dropLinkAsk();
      if (textEl !== el) return;
      el.focus({ preventScroll: true });
      var start = nodeAt(el, at.start), end = nodeAt(el, at.end);
      if (!start || !end || !document.createRange) return;
      var range = document.createRange();
      range.setStart(start, at.startOffset);
      range.setEnd(end, at.endOffset);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    };
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        back();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        var href = input.value.trim();
        back();
        if (textEl === el) linkText(href, at);
      }
    });
    input.addEventListener('blur', function () { if (linkAsk === holder) dropLinkAsk(); });
    layer.appendChild(holder);
    linkAsk = holder;
    var rect = el.getBoundingClientRect(), o = layerOrigin();
    holder.style.left = rect.left + window.scrollX - o.x + 'px';
    holder.style.top = rect.bottom + window.scrollY - o.y + 4 + 'px';
    input.focus();
  }

  function dropLinkAsk() {
    if (!linkAsk) return;
    var was = linkAsk;
    linkAsk = null;
    was.remove();
  }

  // The link the kept selection sits in, both ends, in the text as it is.
  function linkAround(at) {
    var a = markOf(nodeAt(textEl, at.start), 'a', textEl);
    return a && a === markOf(nodeAt(textEl, at.end), 'a', textEl) ? a : null;
  }

  function linkText(href, at) {
    editSelection(function (copy, start, end, texts) {
      var around = markOf(start.before || start.parent, 'a', copy);
      if (around && around === markOf(end.before || end.parent, 'a', copy)) {
        if (href) around.setAttribute('href', href);
        else unwrap(around);
        return true;
      }
      if (!href || !texts.length || start.parent !== end.parent) return false;
      var a = copy.ownerDocument.createElement('a');
      a.setAttribute('href', href);
      start.parent.insertBefore(a, start.before);
      while (a.nextSibling && a.nextSibling !== end.before) a.appendChild(a.nextSibling);
      Array.prototype.slice.call(a.querySelectorAll('a')).forEach(unwrap);   // no link in a link
      return true;
    }, at);
  }

  // ⌘K in a link that is a text scope of its own: the field asks for the link's own address.
  // Enter sets it (an attributes save); an empty one changes nothing, as the link is the scope.
  function askHostLink() {
    var el = textEl;
    dropLinkAsk();
    var holder = document.createElement('div');
    holder.className = 'hrv-link-ask';
    var input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Link to: https://… or page.html#id';
    input.setAttribute('aria-label', 'Link address');
    input.value = el.getAttribute('href') || '';
    holder.appendChild(input);
    var back = function () {
      dropLinkAsk();
      if (textEl === el) el.focus({ preventScroll: true });
    };
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        back();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        var href = input.value.trim();
        back();
        if (textEl !== el || !href || href === el.getAttribute('href')) return;
        el.setAttribute('href', href);
        setAttributes(el.getAttribute('data-hrv'), { href: href });
      }
    });
    input.addEventListener('blur', function () { if (linkAsk === holder) dropLinkAsk(); });
    layer.appendChild(holder);
    linkAsk = holder;
    var rect = el.getBoundingClientRect(), o = layerOrigin();
    holder.style.left = rect.left + window.scrollX - o.x + 'px';
    holder.style.top = rect.bottom + window.scrollY - o.y + 4 + 'px';
    input.focus();
  }

  // An attributes save: an image's alt and src, or a link's href. Changes waiting to go out
  // join it.
  function setAttributes(id, changed) {
    var waiting = unsent.some(function (c) { return c.kind === 'attributes' && c.id === id; });
    attrs[id] = waiting ? Object.assign(attrs[id] || {}, changed) : changed;
    if (boxRefused && boxRefused.markdown) return boxStatus('not saved');
    scheduleSave('attributes', id);
  }

  // ---- an image's attributes and an svg label's text ----
  // In edit mode an image or an svg label edits in a field of its own as its box opens tucked.
  // An image: a popover under it holds its alt and src. A label: a field laid over it at its
  // drawn size, in its font, aligned as its text-anchor says, and the label hides under it, so
  // you type into the drawing. Enter saves and closes the box, a click away saves and closes it
  // too, and Escape closes it with the element as it was. ⌘\, or the ✎ ⌘\ on the label's tag or
  // in the image's popover, saves what the field holds and shows the box. An image saves through the attributes PUT; a label through the html PUT,
  // its text escaped, as text edited in place does.
  var ask = null;           // {holder, commit}: the field an image or a label edits in, while it shows
  var RELABEL = 'data-hrv-relabel';   // on the label a field lies over; client.css hides it

  function dropAsk() {
    if (!ask) return;
    var was = ask;
    ask = null;
    was.holder.remove();
    Array.prototype.forEach.call(document.querySelectorAll('[' + RELABEL + ']'), function (el) {
      el.removeAttribute(RELABEL);
    });
    syncEditing();
  }

  // A field's keys stay away from the page. Focus leaving the holder for the page is a click away.
  function askKeys(holder, input) {
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        dropAsk();
        closeBox('key');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        closeBox('key');
      }
    });
    ['keyup', 'keypress'].forEach(function (type) {
      input.addEventListener(type, function (e) { e.stopPropagation(); });
    });
    input.addEventListener('blur', function () {
      setTimeout(function () {
        if (ask && ask.holder === holder && !holder.contains(document.activeElement)) closeBox('click away');
      }, 0);
    });
  }

  var IMAGE_FIELDS = [['alt', 'Alt text', 'What the image shows'], ['src', 'Source', 'picture.png or https://…']];

  function askImage() {
    var el = elementFor(boxId);
    dropAsk();
    var holder = document.createElement('div');
    holder.className = 'hrv-ask hrv-image-ask';
    var inputs = {};
    IMAGE_FIELDS.forEach(function (f) {
      var row = document.createElement('label');
      var name = document.createElement('span');
      name.textContent = f[1];
      var input = document.createElement('input');
      input.type = 'text';
      input.name = f[0];
      input.placeholder = f[2];
      input.value = el.getAttribute(f[0]) || '';
      row.appendChild(name);
      row.appendChild(input);
      holder.appendChild(row);
      askKeys(holder, input);
      inputs[f[0]] = input;
    });
    var foot = document.createElement('div');
    foot.className = 'hrv-ask-foot';
    foot.appendChild(toDirectiveButton());
    holder.appendChild(foot);
    ask = { holder: holder, commit: function () {
      var id = boxId, img = elementFor(id), changed = {}, any = false;
      dropAsk();
      if (!img) return;
      IMAGE_FIELDS.forEach(function (f) {
        var n = f[0], v = n === 'src' ? inputs[n].value.trim() : inputs[n].value;
        if ((n === 'src' && !v) || v === (img.getAttribute(n) || '')) return;
        changed[n] = v;
        any = true;
      });
      if (!any) return;
      for (var n in changed) img.setAttribute(n, changed[n]);
      setAttributes(id, changed);
    } };
    layer.appendChild(holder);
    var rect = el.getBoundingClientRect(), o = layerOrigin();
    holder.style.left = rect.left + window.scrollX - o.x + 'px';
    holder.style.top = rect.bottom + window.scrollY - o.y + 4 + 'px';
    inputs.alt.focus();
    syncEditing();
  }

  function askLabel() {
    var el = elementFor(boxId);
    dropAsk();
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'hrv-ask hrv-label-ask';
    input.setAttribute('aria-label', 'Label');
    var was = el.textContent;
    input.value = was;
    ask = { holder: input, commit: function () {
      var id = boxId, label = elementFor(id), text = input.value;
      dropAsk();
      if (!label || text === was || text.replace(SPACE, '') === '') return;
      label.textContent = text;
      htmls[id] = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      if (boxRefused && boxRefused.markdown) return boxStatus('not saved');
      scheduleSave('html', id);
    } };
    askKeys(input, input);
    input.addEventListener('input', function () { layOver(input, el); });
    layer.appendChild(input);
    layOver(input, el);
    el.setAttribute(RELABEL, '');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    syncEditing();
  }

  // The field takes the label's drawn type: its font at the size the drawing scales it to, and
  // its fill. It grows from the label's anchor: start at the left, middle from the center, end
  // at the right.
  var measure = null;
  function layOver(input, el) {
    var cs = getComputedStyle(el), r = el.getBoundingClientRect(), o = layerOrigin();
    var ctm = el.getScreenCTM ? el.getScreenCTM() : null;
    var scale = ctm ? Math.sqrt(ctm.a * ctm.a + ctm.b * ctm.b) : 1;
    var size = (parseFloat(cs.getPropertyValue('font-size')) || 16) * scale;
    var font = [cs.getPropertyValue('font-style'), cs.getPropertyValue('font-weight'), size + 'px', cs.getPropertyValue('font-family') || 'sans-serif'].filter(Boolean).join(' ');
    input.style.setProperty('font', font);
    var fill = cs.getPropertyValue('fill');
    if (/^(rgb|#)/.test(fill)) input.style.setProperty('color', fill);
    if (!measure) measure = document.createElement('canvas');
    var ctx = measure.getContext ? measure.getContext('2d') : null;
    if (ctx) ctx.font = font;
    var wide = ctx ? ctx.measureText(input.value).width : input.value.length * size * 0.6;
    var width = Math.max(wide, size * 2) + size / 2;
    var anchor = cs.getPropertyValue('text-anchor') || el.getAttribute('text-anchor') || 'start';
    var x = anchor === 'middle' ? r.left + r.width / 2 - width / 2 : anchor === 'end' ? r.right - width : r.left;
    input.style.setProperty('text-align', anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left');
    input.style.setProperty('width', width + 'px');
    input.style.setProperty('height', Math.max(r.height, size) + 'px');
    input.style.setProperty('left', x + window.scrollX - o.x + 'px');
    input.style.setProperty('top', r.top + window.scrollY - o.y + 'px');
  }

  // The new content in place of the old, as one edit the browser's undo takes back.
  function putContent(html) {
    var sel = window.getSelection && window.getSelection();
    var done = false;
    if (sel && document.createRange) {
      var all = document.createRange();
      all.selectNodeContents(textEl);
      sel.removeAllRanges();
      sel.addRange(all);
      textEl.setAttribute('contenteditable', 'true');
      try { done = document.execCommand('insertHTML', false, html); } catch (err) { done = false; }
      textEl.setAttribute('contenteditable', 'plaintext-only');
    }
    if (done) return;
    textEl.innerHTML = html;
    textEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function selectTexts(first, last) {
    var sel = window.getSelection && window.getSelection();
    if (!sel || !first || !last || first.nodeType !== 3 || last.nodeType !== 3) return;
    var range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, last.data.length);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function pathTo(node, root) {
    var path = [];
    for (var n = node; n && n !== root; n = n.parentNode) path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
    return path;
  }

  function nodeAt(root, path) {
    var n = root;
    for (var i = 0; i < path.length && n; i++) n = n.childNodes[path[i]];
    return n || null;
  }

  // A boundary as the place before a node: {parent, before}, before null at the parent's end.
  // A text node cut in two at offset gives its second half the place.
  function cut(node, offset) {
    if (node.nodeType !== 3) return { parent: node, before: node.childNodes[offset] || null };
    if (offset === 0) return { parent: node.parentNode, before: node };
    if (offset >= node.data.length) return { parent: node.parentNode, before: node.nextSibling };
    var tail = node.ownerDocument.createTextNode(node.data.slice(offset));
    node.data = node.data.slice(0, offset);
    node.parentNode.insertBefore(tail, node.nextSibling);
    return { parent: node.parentNode, before: tail };
  }

  // The nodes of root in document order, each before what it holds.
  function inOrder(root) {
    var out = [];
    (function walk(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) { out.push(c); walk(c); }
    })(root);
    return out;
  }

  // The text nodes from one boundary to the other.
  function textsBetween(root, start, end) {
    var nodes = inOrder(root);
    var at = function (b) {
      if (b.before) return nodes.indexOf(b.before);
      var last = b.parent.lastChild ? inOrder(b.parent).pop() : b.parent;
      return b.parent === root ? nodes.length : nodes.indexOf(last) + 1;
    };
    return nodes.slice(at(start), at(end)).filter(function (n) { return n.nodeType === 3 && n.data !== ''; });
  }

  // The mark around node, inside root: strong for b too, em for i.
  function markOf(node, tag, root) {
    for (var n = node; n && n !== root; n = n.parentNode) {
      if (n.nodeType === 1 && (n.localName === tag || n.localName === (tag === 'strong' ? 'b' : 'i'))) return n;
    }
    return null;
  }

  function wrapIn(node, tag) {
    var w = node.ownerDocument.createElement(tag);
    node.parentNode.insertBefore(w, node);
    w.appendChild(node);
  }

  function unwrap(el) {
    while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
    el.remove();
  }

  // Take the mark off texts. A mark whose texts sit right inside it splits around them, and
  // keeps its ID on the part before; any other gives up its tag.
  function unmark(texts, tag, root) {
    var marks = [];
    texts.forEach(function (t) { var m = markOf(t, tag, root); if (m && marks.indexOf(m) < 0) marks.push(m); });
    marks.forEach(function (m) {
      var mine = texts.filter(function (t) { return t.parentNode === m; });
      var all = texts.filter(function (t) { return m.contains(t); });
      if (mine.length !== all.length) return unwrap(m);
      var firstIn = mine[0], lastIn = mine[mine.length - 1];
      var after = m.cloneNode(false);
      after.removeAttribute('data-hrv');
      while (lastIn.nextSibling) after.appendChild(lastIn.nextSibling);
      var middle = [];
      for (var n = firstIn; n; n = n.nextSibling) middle.push(n);
      var next = m.nextSibling;
      middle.forEach(function (n) { m.parentNode.insertBefore(n, next); });
      if (after.firstChild) m.parentNode.insertBefore(after, next);
      if (!m.firstChild) m.remove();
    });
  }

  // Marks side by side, with nothing between, become one, keeping the first's attributes.
  function mergeMarks(root, tag) {
    Array.prototype.slice.call(root.querySelectorAll(tag)).forEach(function (m) {
      var prev = m.previousSibling;
      if (!m.parentNode || !prev || prev.nodeType !== 1 || prev.localName !== tag) return;
      while (m.firstChild) prev.appendChild(m.firstChild);
      m.remove();
    });
  }

  // Capture, so the page's own shortcuts don't hear keys typed in the text, as they don't hear
  // the box's.
  document.addEventListener('keydown', function (e) {
    if (!inText(e.target)) return;
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      closeBox('key');
    } else if (isPlaceKey(e)) {
      e.preventDefault();
      switchPlace();
    } else if (stepKey(e)) {
      e.preventDefault();
      stepScope(stepKey(e));
    } else if (markKey(e)) {
      e.preventDefault();
      markText(markKey(e));
    } else if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (textEl.localName === 'a') askHostLink();
      else askLink();
    } else if (e.key === 'Enter' && !takesLines(textEl)) {
      e.preventDefault();
    }
  }, true);

  // ---- the caret's spot ----
  // A spot is a place in a text: {text, at, markdown}, where text is an element's text as the
  // page has it or a scope's markdown, and at is an offset in it. The caret keeps its spot when
  // the text under it changes: a click opens markdown in the page, ⌘/ switches, a save's answer
  // comes. The two texts share their words, so the caret goes to the same word in the other one,
  // as far into it.
  var placed = null;        // {spot, text, at}: the spot the caret was last put for, and where it went

  // What markdown holds that the page doesn't show, for hideSyntax: an image, a tag, a link's
  // address, a stand-in, an entity. An escape or code comes first, and shows as it is.
  var SYNTAX = /\\[^\n]|(`+|~{3,})[^]*?\1|(!\[(?:\\.|[^\]\\])*\]\((?:<[^>]*>|[^\s()]*)(?:\s+"(?:\\.|[^"\\])*")?\)|<[^>]*>|\]\((?:<[^>]*>|[^\s()]*)(?:\s+"(?:\\.|[^"\\])*")?\)|⟦[^⟧]*⟧|&#?[a-zA-Z0-9]+;)/g;

  // The markdown with its syntax blank, each character in its place.
  function hideSyntax(md) {
    return md.replace(SYNTAX, function (all, ticks, syntax) { return syntax ? ' '.repeat(all.length) : all; });
  }

  // The words of a spot's text. An underscore parts them, since markdown escapes it.
  function wordsOf(text, markdown) {
    return Array.from((markdown ? hideSyntax(text) : text).matchAll(/[\p{L}\p{N}]+/gu), function (m) {
      return { word: m[0], start: m.index, end: m.index + m[0].length };
    });
  }

  // The words two texts share, in order, paired: their longest common subsequence.
  function pairWords(a, b) {
    var wide = b.length + 1;
    var longest = new Uint16Array((a.length + 1) * wide);
    for (var i = a.length - 1; i >= 0; i--) {
      for (var j = b.length - 1; j >= 0; j--) {
        longest[i * wide + j] = a[i].word === b[j].word ? longest[(i + 1) * wide + j + 1] + 1
          : Math.max(longest[(i + 1) * wide + j], longest[i * wide + j + 1]);
      }
    }
    var pairs = [];
    for (i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i].word === b[j].word) pairs.push([a[i++], b[j++]]);
      else if (longest[(i + 1) * wide + j] >= longest[i * wide + j + 1]) i++;
      else j++;
    }
    return pairs;
  }

  // The spot's offset in another text: by the nearest word both hold, past the characters
  // beside it that are the same in both. The end stays the end; with no word shared, it's the end.
  function offsetIn(spot, text, markdown) {
    if (!spot || !/\S/.test(spot.text.slice(spot.at))) return text.length;
    if (spot.text === text) return spot.at;
    var at = spot.at, near = null, least = Infinity;
    pairWords(wordsOf(spot.text, spot.markdown), wordsOf(text, markdown)).forEach(function (pair) {
      var away = Math.max(pair[0].start - at, at - pair[0].end, 0);
      if (away < least) { least = away; near = pair; }
    });
    if (!near) return text.length;
    var from = near[0], to = near[1];
    if (!least) return to.start + at - from.start;
    var same = function (i, j) {
      var c = spot.text.charAt(i), d = text.charAt(j);
      return c === d || (/\s/.test(c) && /\s/.test(d));
    };
    var n = 0;
    if (at > from.end) {
      while (n < least && same(from.end + n, to.end + n)) n++;
      return to.end + n;
    }
    while (n < least && same(from.start - 1 - n, to.start - 1 - n)) n++;
    return to.start - n;
  }

  // The element's text nodes, each with its place in the element's text. A newline parts them,
  // so words in two blocks, or on two sides of a mark, stay two.
  function textRuns(el) {
    var runs = [], at = 0;
    inOrder(el).forEach(function (n) {
      if (n.nodeType !== 3 || n.parentNode.closest('style, script, svg')) return;
      runs.push({ node: n, start: at, end: at + n.data.length });
      at += n.data.length + 1;
    });
    return runs;
  }

  function textOf(runs) {
    return runs.map(function (r) { return r.node.data; }).join('\n');
  }

  // The spot of a DOM position (a node and an offset in it) in the element's text, or null.
  function spotOf(el, node, offset) {
    if (!node || !el.contains(node)) return null;
    var runs = textRuns(el), text = textOf(runs), at = text.length;
    if (node.nodeType === 3) {
      var run = runs.filter(function (r) { return r.node === node; })[0];
      if (!run) return null;
      at = run.start + offset;
    } else {
      // Between an element's children: the start of the first text from there on.
      var child = node.childNodes[offset];
      var next = runs.filter(function (r) {
        if (child) return r.node === child || child.compareDocumentPosition(r.node) & Node.DOCUMENT_POSITION_FOLLOWING;
        return !node.contains(r.node) && node.compareDocumentPosition(r.node) & Node.DOCUMENT_POSITION_FOLLOWING;
      })[0];
      if (next) at = child ? next.start : Math.max(0, next.start - 1);
    }
    return { text: text, at: at, markdown: false };
  }

  // The spot under a click in the element. Take it before the page changes: a box that closes
  // can move what was under the point.
  function spotUnder(el, x, y) {
    if (document.caretPositionFromPoint) {
      var pos = document.caretPositionFromPoint(x, y);
      return pos && spotOf(el, pos.offsetNode, pos.offset);
    }
    var range = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
    return range ? spotOf(el, range.startContainer, range.startOffset) : null;
  }

  // The caret's spot in what you edit: the field in the page, or the text in place. A caret
  // that hasn't moved since it was put keeps the spot it was put for: a text that waits for a
  // save's answer may lack the word you were at, and the answer brings it.
  function caretSpot() {
    var spot = null;
    if (inPage) {
      var field = box.hrvContent.field;
      spot = { text: field.value, at: field.selectionEnd, markdown: true };
    } else if (textEl) {
      var sel = window.getSelection && window.getSelection();
      spot = sel && sel.focusNode ? spotOf(textEl, sel.focusNode, sel.focusOffset) : null;
    }
    return spot && placed && placed.text === spot.text && placed.at === spot.at ? placed.spot : spot;
  }

  function caretInField(spot) {
    var field = box.hrvContent.field;
    var at = offsetIn(spot, field.value, true);
    field.setSelectionRange(at, at);
    placed = spot && { spot: spot, text: field.value, at: at };
  }

  function caretInText(spot) {
    var runs = textRuns(textEl), text = textOf(runs);
    var at = offsetIn(spot, text, false);
    placed = spot && { spot: spot, text: text, at: at };
    var run = runs.filter(function (r) { return at >= r.start && at <= r.end; })[0];
    var sel = window.getSelection && window.getSelection();
    if (at === text.length || !run || !sel) return caretAtEnd(textEl);
    textEl.focus({ preventScroll: true });
    sel.collapse(run.node, at - run.start);
  }

  // The caret at the end of the element's text, where focus lands when the text comes back.
  function caretAtEnd(el) {
    el.focus({ preventScroll: true });
    var sel = window.getSelection && window.getSelection();
    if (!sel || !document.createRange) return;
    var range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // ---- stepping up ----
  // The box's bar names the element you hit, then each scope that holds it, out to the one
  // under body; a table row is no scope, so it isn't there. A click on one, or ⌘> and ⌘<,
  // moves the box to it: Done on the one you leave, a new box on the one you pick. The bar keeps
  // what you hit, so you can step back in. A directive you write in the box goes with it; the
  // directive its element had stays. With the markdown in the page, the new scope's markdown
  // goes in the page too, where it can.
  var boxHit = null;        // ID of the element the open box's bar starts from: the one you hit

  // The step a key asks for: 1 out (⌘>), -1 back in (⌘<), 0 none. ⌘ with the key itself, or
  // ⌘⇧ with the comma and period keys, where a layout gives the shifted key another name.
  function stepKey(e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return 0;
    if (e.key === '>' || (e.shiftKey && e.code === 'Period')) return 1;
    if (e.key === '<' || (e.shiftKey && e.code === 'Comma')) return -1;
    return 0;
  }

  // The scopes from el outward: el, then each element with an ID that holds it, short of body.
  function scopesOut(el) {
    var out = [];
    for (var a = el; a && a.nodeType === 1 && a !== document.body && a !== document.documentElement; a = a.parentNode) {
      if (a.hasAttribute('data-hrv') && a.localName !== 'tr') out.push(a);
    }
    return out;
  }

  // The bar's scopes. When a save took the element you hit away, the bar starts at the box's own.
  function boxScopes() {
    var at = elementFor(boxId), hit = elementFor(boxHit);
    if (!hit || !at.contains(hit)) {
      boxHit = boxId;
      hit = at;
    }
    return scopesOut(hit);
  }

  // dir 1 steps out to the scope that holds this one, -1 back in toward what you hit.
  function stepScope(dir) {
    if (!box) return;
    var scopes = boxScopes();
    var to = scopes[scopes.indexOf(elementFor(boxId)) + dir];
    if (to) moveBox(to.getAttribute('data-hrv'));
  }

  // What the directive field holds past what it opened with: what you wrote in this box.
  function draftOf(ta) {
    var start = box.hrvStart, now = ta.value;
    if (now.length <= start.length || now.slice(0, start.length) !== start) return '';
    var rest = now.slice(start.length).replace(/^[ \t]*\n/, '');
    return rest.trim() ? rest : '';
  }

  // Type into a field as the box does: its input handler saves.
  function setField(ta, text) {
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function moveBox(toId) {
    if (!box || toId === boxId || !elementFor(toId)) return;
    var hit = boxHit, wasInPage = inPage;
    var ta = box.querySelector('textarea.hrv-directive');
    var draft = draftOf(ta);
    if (draft) setField(ta, box.hrvStart);   // the element you leave keeps what it had
    closeBox('step');
    openBox(toId, hit);
    if (!box) return;
    if (draft) {
      var next = box.querySelector('textarea.hrv-directive');
      setField(next, joinTurn(next.value, draft));
      next.setSelectionRange(next.value.length, next.value.length);
    }
    if (wasInPage) switchPlace();
  }

  // The bar, as the page stands now: hidden when nothing holds the box's element.
  function syncBar() {
    var bar = box && box.hrvBar;
    if (!bar) return;
    var scopes = boxScopes();
    bar.textContent = '';
    bar.hidden = scopes.length < 2;
    scopes.forEach(function (el, i) {
      if (i) {
        var sep = document.createElement('span');
        sep.className = 'hrv-up-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '›';
        bar.appendChild(sep);
      }
      var id = el.getAttribute('data-hrv');
      var b = button();
      b.className = 'hrv-up-step';
      b.setAttribute('data-for', id);
      b.setAttribute('tabindex', '-1');   // the keys step; Tab stays on the fields
      b.textContent = el.localName;
      b.title = describe(el);
      if (id === boxId) b.setAttribute('aria-current', 'true');
      // The step takes the old box, and this button, out of the layer: a click handler that
      // hears it after would take it for a click on the page.
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        moveBox(id);
      });
      bar.appendChild(b);
    });
  }

  // Replace a field's text as if typed: it saves like typing, and the browser's undo takes it back.
  function typeOver(textArea, text) {
    textArea.focus();
    textArea.select();
    var typed = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
    if (!typed) {
      textArea.value = text;
      textArea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  // Empty the directive and leave the box open, so the edit goes on.
  function clearDirective(ta) {
    typeOver(ta, '');
  }

  // Put back the scope's markdown at the last commit. Typing over it saves; mark that save.
  function revert(textArea, id) {
    typeOver(textArea, committed[id]);
    markReverted(id);
  }

  function markReverted(id) {
    unsent.forEach(function (c) { if (c.kind === 'markdown' && c.id === id) c.reverted = true; });
  }

  // The turns, one block each: who said it, then what. A turn {working: true} is the agent's
  // while it works: three green squares and the word.
  function threadView(turns) {
    var view = document.createElement('div');
    view.className = 'hrv-thread';
    turns.forEach(function (turn) {
      var agent = turn.working || turn.prefix === REPLY;
      var div = document.createElement('div');
      div.className = 'hrv-turn' + (agent ? ' hrv-agent' : '');
      var who = document.createElement('span');
      who.className = 'hrv-who';
      who.textContent = agent ? 'agent' : 'you';
      var says = document.createElement('span');
      says.className = 'hrv-says';
      if (turn.working) {
        var dots = document.createElement('span');
        dots.className = 'hrv-dots';
        says.appendChild(dots);
        says.appendChild(document.createTextNode('working'));
      } else says.textContent = turn.text;
      div.appendChild(who);
      div.appendChild(says);
      view.appendChild(div);
    });
    return view;
  }

  // Resolve: the thread ends, directive and replies, and the box closes. It goes out after the
  // box's other changes.
  function resolveThread(ta) {
    var id = boxId;
    ta.value = '';
    boxSent = '';
    delete threads[id];
    addUnsent('resolve', id, boxOpened.session);
    closeBox('resolve');
  }

  // hit: the element the bar starts from, when it isn't the box's own (a step keeps it).
  // tucked: edit mode's click on an editable scope. The box opens out of sight, its session
  // running, and the scope is in its editing state: a text scope's text in place with the caret
  // where the click landed (spot), any other scope's markdown in the page, the caret at the
  // same words. The scope's
  // tag's ✎ ⌘\ shows the box, in directive mode. Otherwise focus goes to the directive.
  // Open on the same element, a tucked box stays tucked, and the edit goes on.
  function openBox(id, hit, spot, tucked) {
    if (box && boxId === id) {
      if (!boxTucked) box.querySelector('textarea.hrv-directive').focus();
      return;
    }
    closeBox('open other');
    var el = elementFor(id);
    if (!el) return;
    boxId = id;
    boxHit = hit || id;
    boxSent = replying ? directives[id] || '' : '';
    boxOpened = { session: randomHex(8), directive: directives[id] || '' };
    box = document.createElement('div');
    box.className = 'hrv-box';
    // A screen reader announces the box as a dialog named for its element, and each field by its label.
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', describe(el));

    // The head: the icon, and at the right Edit ⌘\, which puts the element in its editing
    // state: edit mode. An element with no editing state shows no Edit.
    var head = document.createElement('div');
    head.className = 'hrv-head';
    var headIcon = icon();
    head.appendChild(headIcon);
    if (hasEditingState(id)) head.appendChild(toEditButton());
    box.appendChild(head);
    var bar = document.createElement('div');
    bar.className = 'hrv-up';
    bar.title = 'Move the box out to what holds this (' + UP_KEY + ', ' + DOWN_KEY + ' back)';
    box.appendChild(bar);
    box.hrvBar = bar;

    // An editable scope's markdown field, which edits in the page (switchPlace); the box holds
    // none. The page shows each edit when the server answers the save; blank markdown is not
    // applied. A save can give the scope a new ID, so the handlers read boxId, not id.
    // Clear sits on the directive's label line and shows only when there is a directive.
    var textArea = null;
    if (isScope(id)) {
      textArea = document.createElement('textarea');
      textArea.className = 'hrv-text';
      textArea.setAttribute('aria-label', 'Markdown');
      textArea.value = markdowns[id];
      textArea.addEventListener('input', function () {
        fit(textArea);
        schedulePosition();
        syncActions();
        if (textArea.value.replace(SPACE, '') === '') return;
        edits[boxId] = textArea.value;
        fieldTyped = true;
        if (boxRefused && boxRefused.markdown) return boxStatus('not saved');
        scheduleSave('markdown', boxId);
      });
      box.hrvContent = { field: textArea };
      // The field is outside the box, so it takes the keys the box would: ⌘/ switches to the
      // text in place, Escape and ⌘↵ end the edit. Its keys stay away from the page's shortcuts.
      ['keydown', 'keyup', 'keypress'].forEach(function (type) {
        textArea.addEventListener(type, function (e) {
          if (!inPage) return;
          e.stopPropagation();
          if (type !== 'keydown') return;
          if (isPlaceKey(e)) {
            e.preventDefault();
            switchPlace();
          } else if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            closeBox('key');
          } else if (stepKey(e)) {
            e.preventDefault();
            stepScope(stepKey(e));
          }
        });
      });
    }

    // Once the agent has replied, the thread shows above your field, and what you type is your
    // next turn. The turns before it stay as written. Until then, the field is the directive.
    // A reply that comes in while the box is open joins the thread here (showThread).
    // A turn of yours the box opens on was sent when its box closed: it shows in the thread, the
    // agent's working on it, and the field adds a turn after it. With replies off, the field
    // holds the directive.
    var thread = null;
    var ta = document.createElement('textarea');
    ta.className = 'hrv-directive';
    ta.value = boxSent ? '' : directives[id] || '';
    box.hrvStart = ta.value;   // what the field opened with; past it is what you write here (draftOf)
    ta.addEventListener('input', function () {
      fit(ta);
      schedulePosition();
      syncActions();
      setDirective(boxId, joinTurn(boxSent, ta.value));
      if (boxRefused && boxRefused.directive) return boxStatus('not saved');
      scheduleSave('directive', boxId);
    });
    var clearButton = fieldAction('Clear', '', function () {
      clearDirective(ta);
    });
    var fieldLabel = label('Directive', clearButton);
    box.appendChild(fieldLabel);
    box.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        closeBox('key');
      } else if (e.key === 'Backspace' && e.altKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        clearDirective(ta);
      } else if (isPlaceKey(e)) {
        e.preventDefault();
        switchPlace();
      } else if (stepKey(e)) {
        e.preventDefault();
        stepScope(stepKey(e));
      } else {
        wrapTab(e);
      }
    });

    function syncActions() {
      clearButton.hidden = ta.value.trim() === '';
      syncEditing();
    }
    box.hrvSyncActions = syncActions;
    box.hrvEditing = editingTag();
    layer.appendChild(box.hrvEditing);
    syncActions();
    syncBar();

    var hint = document.createElement('div');
    hint.className = 'hrv-hint';
    hint.textContent = HINT;

    var done = button();
    done.className = 'hrv-btn hrv-done';
    done.textContent = 'Done';
    done.title = 'Close the box. Typing saves.';
    done.addEventListener('click', function () { closeBox('done'); });

    var row = document.createElement('div');
    row.className = 'hrv-row';
    row.appendChild(hint);
    var resolve = button();
    resolve.className = 'hrv-btn';
    resolve.textContent = 'Resolve';
    resolve.title = 'End the thread: remove the directive and its replies';
    resolve.addEventListener('click', function () { resolveThread(ta); });
    row.appendChild(done);

    // The thread as the tab holds it now: its turns above your field, your sent turn and the
    // agent working on it, the field's words, and Resolve beside Done. Scrolled to the end,
    // where the newest turn is. While the agent works, the box's icon is its three squares.
    function showThread() {
      var turns = (threads[boxId] || []).slice();
      if (boxSent.trim()) turns.push({ prefix: 'you', text: boxSent }, { working: true });
      var view = turns.length ? threadView(turns) : null;
      headIcon.classList.toggle('hrv-icon-working', !!boxSent.trim());
      if (thread) thread.remove();
      thread = view;
      if (view) box.insertBefore(view, fieldLabel);
      fieldLabel.firstChild.textContent = view ? 'You' : 'Directive';
      ta.setAttribute('aria-label', view ? 'Your turn' : 'Directive');
      ta.placeholder = view ? 'Add to the thread' : 'Directive for this element';
      clearButton.title = (view ? "Empty the turn you haven't sent" : 'Clear the directive') + ' (' + CLEAR_KEY + ')';
      if (view && !resolve.parentNode) row.insertBefore(resolve, done);
      if (!view && resolve.parentNode) resolve.remove();
      if (view) view.scrollTop = view.scrollHeight;
      schedulePosition();
    }
    box.hrvShowThread = showThread;
    showThread();

    box.appendChild(ta);
    box.appendChild(row);
    box.appendChild(grip());
    // Keep keystrokes in the box away from the page's own shortcuts.
    ['keydown', 'keyup', 'keypress'].forEach(function (type) {
      box.addEventListener(type, function (e) { e.stopPropagation(); });
    });
    boxTucked = !!tucked;
    box.hrvSpot = spot || null;   // for ⌘\ to edit mode (toEditing)
    if (boxTucked) box.classList.add('hrv-tucked');
    layer.appendChild(box);
    applyBoxSize();
    if (thread) thread.scrollTop = thread.scrollHeight;
    syncMarker(id);   // open, the marker is the pencil: you're writing
    // The box's height changes as its fields grow; placement measures it each time.
    if (window.ResizeObserver) new ResizeObserver(schedulePosition).observe(box);
    fieldTyped = false;
    seatText();
    positionBox();
    positionCrop(selectedCrop, el);
    positionHover();
    if (boxTucked) {
      if (textEl) return caretInText(spot);
      if (isImage(id)) return askImage();
      if (isLabel(id)) return askLabel();
      return switchPlace(spot);
    }
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  // A field's label line: its name, then its actions at the right.
  function label(text) {
    var div = document.createElement('div');
    div.className = 'hrv-label';
    div.textContent = text;
    var actions = Array.prototype.slice.call(arguments, 1);
    if (actions.length === 1) div.appendChild(actions[0]);
    else if (actions.length) {
      var group = document.createElement('span');
      group.className = 'hrv-actions';
      actions.forEach(function (a) { group.appendChild(a); });
      div.appendChild(group);
    }
    return div;
  }

  function fieldAction(text, title, onClick) {
    var b = button();
    b.className = 'hrv-btn hrv-quiet hrv-field-action';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  // A real button, so Tab stops on it and Enter and Space press it. type=button keeps it from
  // submitting a form on the page.
  function button() {
    var b = document.createElement('button');
    b.type = 'button';
    return b;
  }

  // Tab and Shift-Tab go round the box's fields and buttons in order, Clear,
  // Directive (You, in a thread), Resolve in a thread, Done, and wrap at the ends. Esc is the way out. A hidden action takes no stop.
  function wrapTab(e) {
    if (e.key !== 'Tab' || e.altKey || e.metaKey || e.ctrlKey) return;
    var stops = Array.prototype.filter.call(box.querySelectorAll('textarea, button:not([tabindex="-1"])'), function (s) {
      return !s.hidden;
    });
    var first = stops[0], last = stops[stops.length - 1];
    var at = document.activeElement;
    if (e.shiftKey ? at === first || !box.contains(at) : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }

  // ---- click handling ----

  // Where a ⌘-click (Ctrl-click elsewhere) goes when it lands on a link to a place in this page,
  // or null. A new tab of the same page is no use. Links to other pages keep the browser's new
  // tab, and Shift or Option keep their meanings.
  function placeInPage(e) {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return null;
    var link = e.target instanceof Element && e.target.closest('a[href]');
    if (!link) return null;
    var url = URL.parse(link.getAttribute('href'), document.baseURI);
    return url && url.hash && url.href.split('#')[0] === location.href.split('#')[0] ? url.href : null;
  }

  // A field (an input, textarea, or select; domain/fields.mjs says which) and its label are the
  // page's to click. A change to it, which the browser fires when a checkbox ticks or a text
  // field loses focus, saves its value into the file, a change like any other: it queues, one PUT
  // at a time, and the server announces it.
  var FIELD = 'input:not([type="button" i], [type="submit" i], [type="reset" i], [type="image" i], [type="hidden" i], [type="file" i], [type="password" i]), textarea, select';
  function isField(node) {
    if (!(node instanceof Element)) return false;
    var label = node.closest('label');
    return !!node.closest(FIELD) || !!(label && label.querySelector(FIELD));
  }

  // The field's value, in the shape the server takes.
  function fieldValue(el) {
    var type = (el.getAttribute('type') || '').toLowerCase();
    if (el.localName === 'input' && (type === 'checkbox' || type === 'radio')) return !!el.checked;
    if (el.localName === 'select' && el.multiple) {
      return Array.prototype.filter.call(el.options, function (o) { return o.selected; }).map(function (o) { return o.value; });
    }
    return el.value;
  }

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (inLayer(t) || !(t instanceof Element) || !t.matches(FIELD) || !t.hasAttribute('data-hrv')) return;
    addUnsent('field', t.getAttribute('data-hrv'), null);
    saveNow();
  });

  // A form's values go to the file, and nowhere else: Enter in a text field saves it, and the
  // page stays.
  document.addEventListener('submit', function (e) {
    if (!inLayer(e.target)) e.preventDefault();
  });

  // What a click on el edits in edit mode: the nearest text scope that holds it, so a link or a
  // span in a paragraph puts the caret in the paragraph; else el, when it is an editable scope
  // whose markdown can stand in the page. An image or an svg label is its own, in a paragraph or
  // not: it edits in a field of its own (askImage, askLabel). Else nothing, and the click opens the box.
  function editScope(el) {
    var hit = el.getAttribute('data-hrv');
    if (isImage(hit) || isLabel(hit)) return hit;
    var out = scopesOut(el);
    for (var i = 0; i < out.length; i++) {
      var id = out[i].getAttribute('data-hrv');
      if (isTextScope(id)) return id;
    }
    var own = el.getAttribute('data-hrv');
    return canGoInPage(own) ? own : null;
  }

  // Capture phase on document, so page handlers and link navigation lose.
  document.addEventListener('click', function (e) {
    if (inLayer(e.target) || noRevise(e.target) || isField(e.target)) return;
    // A click in text in place puts the caret there: no box moves, and no link goes anywhere.
    // An image there, in edit mode, opens its popover.
    var image = !directing && e.target instanceof Element && e.target.localName === 'img' && isImage(e.target.getAttribute('data-hrv'));
    if (inText(e.target) && !image) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    var place = placeInPage(e);
    if (place) {
      e.preventDefault();
      e.stopPropagation();
      location.href = place;   // same document: it scrolls, and saves on their way go on
      return;
    }
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var el = targetElement(e.target);
    if (!el) {
      closeBox('click away');
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    var hit = el.getAttribute('data-hrv');
    // Directive mode, on the element the box is open on, where no smaller scope is: ⌘\ there,
    // the caret where the click landed. An element with no editing state keeps its box.
    if (directing && box && hit === boxId && hasEditingState(hit)) {
      setDirecting(false, spotUnder(el, e.clientX, e.clientY));
      return;
    }
    var edit = directing ? null : editScope(el);
    current = edit || hit;
    openBox(current, hit, spotUnder(elementFor(current), e.clientX, e.clientY), !!edit);
  }, true);

  // The scope rules this script holds a copy of, for the tab test that holds them to the
  // domain's (client-scope-rules.test.mjs), until the server tells the tab.
  layer.hrvRules = { editable: isScope, textScope: isTextScope, markdownInPage: canGoInPage, switchesPlace: canSwitch };
  // And where a spot's caret goes in another text (client-caret-spot.test.mjs).
  layer.hrvOffsetIn = offsetIn;

  // ---- start ----

  for (var id in directives) syncMarker(id);
  for (var t in threads) syncMarker(t);
  syncNotices(notices);
  document.documentElement.setAttribute('data-hrv-mode', 'directive');
  updateDocket();
  listen();
})();
