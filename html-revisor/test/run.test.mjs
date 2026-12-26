// ./run: which .be it takes settings from. The server is a stand-in that prints what it was given.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const runFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'run');
const standIn = `console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(),
  on: process.env.HRV_TELEMETRY, to: process.env.OTEL_EXPORTER_OTLP_ENDPOINT }));`;

// files: path → text, in a new directory. run and a stand-in server go in tool.
function layout(tool, files) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hrv run ')));
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
    fs.writeFileSync(path.join(top, name), text);
  };
  for (const [name, text] of Object.entries(files)) put(name, text);
  put(path.join(tool, 'server.mjs'), standIn);
  fs.copyFileSync(runFile, path.join(top, tool, 'run'));
  fs.chmodSync(path.join(top, tool, 'run'), 0o755);
  return top;
}

const be = (where) => `echo hello from .be\nexport HRV_TELEMETRY=1\nexport OTEL_EXPORTER_OTLP_ENDPOINT=${where}\n`;
// NODE_OPTIONS from npm test names a file by a relative path, which the stand-in would look for in its own directory.
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OTEL_|HRV_|GIT_|NODE_OPTIONS)/.test(k)));

function start(top, tool, { env = {}, args = [] } = {}) {
  const ran = spawnSync(path.join(top, tool, 'run'), args, { cwd: top, env: { ...clean, ...env }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);   // so stdout holds the server's words alone
}

test('run takes .be from beside it, and keeps the directory and arguments you gave', () => {
  const top = layout('tool', { 'tool/.be': be('http://own') });
  assert.deepEqual(start(top, 'tool', { args: ['a b.html', '--port', '0'] }),
    { args: ['a b.html', '--port', '0'], cwd: top, on: '1', to: 'http://own' });
});

test('inside a plugin, run takes the .be at the plugin root', () => {
  const top = layout('plugin/html-revisor', { 'plugin/.claude-plugin/plugin.json': '{}', 'plugin/.be': be('http://plugin') });
  assert.equal(start(top, 'plugin/html-revisor').to, 'http://plugin');
});

test('run leaves alone a .be in a parent directory that is no plugin', () => {
  const top = layout('parent/tool', { 'parent/.be': be('http://stranger') });
  assert.equal(start(top, 'parent/tool').on, undefined);
});

test('with no .be, the environment stands', () => {
  const top = layout('tool', {});
  assert.equal(start(top, 'tool').on, undefined);
});

test('telemetry set in full in the environment wins over .be; a stray endpoint does not', () => {
  const top = layout('tool', { 'tool/.be': be('http://own') });
  const OTEL_EXPORTER_OTLP_ENDPOINT = 'http://mine';
  assert.equal(start(top, 'tool', { env: { HRV_TELEMETRY: '1', OTEL_EXPORTER_OTLP_ENDPOINT } }).to, 'http://mine');
  assert.equal(start(top, 'tool', { env: { OTEL_EXPORTER_OTLP_ENDPOINT } }).to, 'http://own');
});

test('in a worktree, run takes the main checkout\'s .be', () => {
  const top = layout('main', {});
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: path.join(top, 'main'), env: clean, stdio: 'pipe' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'x');
  git('worktree', 'add', '-q', '../tree');
  fs.writeFileSync(path.join(top, 'main', '.be'), be('http://main'));
  assert.equal(start(top, 'tree').to, 'http://main');
});
