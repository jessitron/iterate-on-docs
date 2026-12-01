// A node:test reporter for the end of a run: one line per failing test, its file and line, its
// name, and the first line of its message. npm test runs it after the spec reporter, so the
// names are the last lines of the output, where `tail` and ./deploy's log show them. A parent
// that failed only because a subtest did is left out; the subtest's line names it.
// node --test runs every .mjs under test/, so this file also counts as one test, as each -lib does.
export default async function* failures(source) {
  const failed = [];
  for await (const { type, data } of source) {
    if (type !== 'test:fail') continue;
    const error = data.details?.error;
    if (error?.failureType === 'subtestsFailed') continue;
    const cause = error?.cause ?? error;
    const message = String(cause?.message ?? cause ?? '').split('\n')[0];
    const file = data.file ? data.file.replace(`${process.cwd()}/`, '') : '';
    failed.push(`  ${file}${data.line ? `:${data.line}` : ''} ${data.name}: ${message}`);
  }
  if (failed.length) yield `\nFailed (${failed.length}):\n${failed.join('\n')}\n`;
}
