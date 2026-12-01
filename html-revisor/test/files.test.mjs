// The filesystem gateway's file watch. fs.watch on macOS drops a write now and then (watchFile
// in interface/files.mjs says when), so a poll backs it up. These stand in a watch that hears
// nothing, as fs.watch does in its gap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchFile } from '../interface/files.mjs';

const deaf = () => ({ on() {}, close() {} });

async function inDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-revisor-watch-'));
  try {
    await fn(path.join(dir, 'page.html'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Resolves on the next call of the watch's onChange, or fails after ms.
function calls() {
  let wake = () => {};
  let count = 0;
  return {
    onChange: () => { count++; wake(); },
    count: () => count,
    next: (ms) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no onChange in ${ms} ms`)), ms);
      wake = () => { clearTimeout(t); resolve(); };
    }),
  };
}

test('a write the watch doesn\'t hear, the poll does; a rename over the file too', () =>
  inDir(async (file) => {
    fs.writeFileSync(file, 'one');
    const heard = calls();
    const stop = watchFile(file, heard.onChange, { quietMs: 5, pollMs: 20, watch: deaf });
    await heard.next(1000);   // once at the start, for a write before the watch
    fs.writeFileSync(file, 'two, longer');
    await heard.next(1000);
    fs.writeFileSync(`${file}.tmp`, 'three');
    fs.renameSync(`${file}.tmp`, file);
    await heard.next(1000);
    stop();
    const after = heard.count();
    fs.writeFileSync(file, 'four, after the stop');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(heard.count(), after, 'stopped: no more calls');
  }));
