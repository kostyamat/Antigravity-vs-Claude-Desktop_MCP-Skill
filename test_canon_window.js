'use strict';
// node test_canon_window.js — what waits for the canon is shown only to the window that writes it, and a
// slice is cut after a compaction except in the windows named in sliceUnlimited. Runs on copies of the
// hooks in a temporary folder; the live board and its settings are not touched.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-canon-'));
const inbox = path.join(dir, 'inbox');
const project = path.join(dir, 'project');
fs.mkdirSync(inbox);
fs.mkdirSync(path.join(project, '.agents'), { recursive: true });
for (const f of ['board_brief.py', 'after_compact.py']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const settings = (canonReview, more) => fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ canonReview, ...more }));

const review = window => execFileSync('python', ['-c',
  'import sys; sys.path.insert(0, sys.argv[1]); import board_brief as b; sys.stdout.buffer.write("\\n".join(b.canon_review(sys.argv[2] or None)).encode("utf-8"))',
  dir, window], { encoding: 'utf8', env: { ...process.env, AGENT_BRIDGE_HOME: dir } }).trim();

settings({ window: 'local_writer', inbox });
assert.strictEqual(review('local_writer'), '', 'nothing waits, no line');
fs.writeFileSync(path.join(inbox, '2026-12-28-x.md'), '# a finding\n');
const shown = review('local_writer');
assert.match(shown, /2026-12-28-x\.md/, 'the writer sees the finding');
assert.match(shown, /refuse with a reason.*_done\/<year-month>\//, 'and is told to move the file');
assert.strictEqual(review('local_line'), '', 'a line sees nothing');
assert.strictEqual(review(''), '', 'a session with no window sees nothing');
settings({ inbox });
assert.strictEqual(review('local_writer'), '', 'no writer named, nobody is shown it');

// the whole SessionStart hook, on a board of its own
for (const f of ['bridge-db.js', 'sqlite.js']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
execFileSync('node', ['-e', 'require(process.argv[1]).getDb().close()', path.join(dir, 'bridge-db.js')]);
settings({ window: 'local_writer', inbox });
const started = window => JSON.parse(execFileSync('python', [path.join(dir, 'board_brief.py')], {
  encoding: 'utf8', cwd: project, input: JSON.stringify({ session_id: 'run-1' }),
  env: { ...process.env, AGENT_BRIDGE_HOME: dir, CLAUDE_CODE_HOST_SESSION_ID: window, AGENT_BRIDGE_COURIER: '', PYTHONIOENCODING: 'utf-8' },
})).hookSpecificOutput.additionalContext;
assert.match(started('local_writer'), /Canon review is waiting/, "the writer's start shows it");
assert.doesNotMatch(started('local_line'), /canon review|inbox/i, "a line's start says nothing of it");

fs.writeFileSync(path.join(project, '.agents', 'HANDOFF.md'), 'x'.repeat(8000) + 'END');
const compacted = window => JSON.parse(execFileSync('python', [path.join(dir, 'after_compact.py')], {
  encoding: 'utf8', cwd: project, input: '{}', env: { ...process.env, CLAUDE_CODE_HOST_SESSION_ID: window, AGENT_BRIDGE_COURIER: '' },
})).hookSpecificOutput.additionalContext;
settings({}, { sliceUnlimited: ['local_lead'] });
assert.match(compacted('local_line'), /cut it to 4 KB/, 'a line is told to cut');
assert.match(compacted('local_lead'), /xEND/, 'the named window gets its slice whole');
assert.doesNotMatch(compacted('local_lead'), /cut it to 4 KB/);

try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
console.log('canon window: all checks passed');
