// The client's copy of the scope rules answers as the domain does, for every element with an ID
// on the fixtures and the frozen pages: which are editable scopes, which are text scopes, whose
// markdown can go in the page, and which switch between the two. The domain's rules have their
// own table in scopes.test.mjs; this holds client.js to them, until the server tells the tab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withServer, openTab } from './client-lib.mjs';
import { parse } from '../domain/canonical.mjs';
import { scopeElements, editable, textScope, markdownInPage, switchesPlace } from '../domain/scopes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FROZEN = ['SCOPES-DESIGN.html', 'OVERVIEW.html', 'DESIGN.html', 'mintlify-animal-fables.html'];

// The domain's answers for each ID in the file as the server wrote it.
function domainAnswers(html) {
  const document = parse(html);
  const scopes = new Set(scopeElements(document));
  const answers = {};
  for (const el of document.querySelectorAll('[data-hrv]')) {
    const scope = scopes.has(el) && el.localName !== 'body' && editable(el);
    answers[el.getAttribute('data-hrv')] = {
      editable: scope,
      textScope: scope && textScope(el),
      markdownInPage: scope && markdownInPage(el),
      switchesPlace: scope && switchesPlace(el),
    };
  }
  return answers;
}

test('the client answers where each scope edits as the domain does, on every page', () =>
  withServer(async (s) => {
    for (const name of FROZEN) fs.copyFileSync(path.join(here, 'pages', name), path.join(s.dir, name));
    const pages = fs.readdirSync(s.dir).filter((n) => n.endsWith('.html'));
    for (const name of pages) {
      const tab = await openTab(s, name, { mode: 'edit' });
      const rules = tab.layer.hrvRules;
      const want = domainAnswers(s.read(name));
      const differ = [];
      for (const [id, answer] of Object.entries(want)) {
        const got = Object.fromEntries(Object.keys(answer).map((k) => [k, !!rules[k](id)]));
        if (JSON.stringify(got) !== JSON.stringify(answer)) differ.push(`${id}: client ${JSON.stringify(got)}, domain ${JSON.stringify(answer)}`);
      }
      tab.close();
      assert.ok(Object.keys(want).length > 1, `${name} has elements with IDs`);
      assert.deepEqual(differ, [], `${name}: the client and the domain disagree`);
    }
  }));
