// The end-to-end baseline: boots the real app against fake Supabase, Meta, AI and
// Kora, plays test/e2e/scenario.js, and checks every message and database write
// matches test/e2e/baseline.json exactly.
// After an intended change, inspect the diff (node test/e2e/compare.js ...) and
// refresh the baseline with: npm run baseline:update
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('food ordering flow matches the recorded baseline', { timeout: 300000 }, () => {
  const out = path.join(os.tmpdir(), 'delivagh-baseline-' + process.pid + '.json');
  execFileSync(process.execPath, [path.join(root, 'test/e2e/harness.js'), root, out], { cwd: root, stdio: 'pipe' });
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'test/e2e/baseline.json'), 'utf8'));
  const actual = JSON.parse(fs.readFileSync(out, 'utf8'));
  fs.unlinkSync(out);

  const firstDiff = expected.log.findIndex((e, i) => JSON.stringify(e) !== JSON.stringify(actual.log[i]));
  if (firstDiff !== -1 || expected.log.length !== actual.log.length) {
    const i = firstDiff === -1 ? Math.min(expected.log.length, actual.log.length) : firstDiff;
    const step = [...expected.log.slice(0, i)].reverse().find(e => e.kind === 'step');
    assert.fail(`event ${i} differs (in "${step ? step.note : 'start'}")\n expected: ${JSON.stringify(expected.log[i]).slice(0, 300)}\n actual:   ${JSON.stringify(actual.log[i]).slice(0, 300)}`);
  }
  assert.deepStrictEqual(actual.finalDb, expected.finalDb, 'final database differs');
  assert.deepStrictEqual(actual.unexpected, [], 'the app called a host the test does not fake');
});
