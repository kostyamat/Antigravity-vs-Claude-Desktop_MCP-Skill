'use strict';
// Useful tools the bridge OFFERS and never installs (owner, 13.12.2026: "the bridge does not install such things itself ... make the Claudes
// on the other end install this tool if the owner allows it. Not by default"). At session start, for the project folder, one line per tool
// that fits the project and is missing: the session asks the owner once; on yes it sets the tool up and uses it, on no it writes his answer
// to <project>/.agents/tool-offers.json and the offer is never shown again. A tool already there gets one short line on how it is used.
//
//   linesFor(cwd) → [line …]         (never throws)
// To add a tool: one entry in OFFERS (id, fits, present, ask, use).

const fs = require('fs');
const path = require('path');

const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return ''; } };
const exists = f => { try { return fs.existsSync(f); } catch (_) { return false; } };
const anyOf = (dir, names) => names.map(n => path.join(dir, n)).filter(exists);

const OFFERS = [{
  id: 'junit',
  name: 'JUnit unit tests',
  fits: dir => anyOf(dir, ['settings.gradle', 'settings.gradle.kts']).length > 0,
  present: dir => anyOf(dir, ['app/build.gradle', 'app/build.gradle.kts', 'build.gradle', 'build.gradle.kts', 'gradle/libs.versions.toml'])
    .some(f => /junit/i.test(read(f))),
  ask: 'This Android project has no unit tests (JUnit). Ask the owner once, in plain words: may I add JUnit 4 through Gradle ' +
    '(testImplementation "junit:junit:4.13.2") and put the pure logic (parsers, rules, decisions, tables) under tests that run before ' +
    'every hand-over? On yes: add it, write the first tests, run `gradlew :app:test<Variant>UnitTest`. On no: write his answer to ' +
    '.agents/tool-offers.json as {"junit": "no: <his words>"} and do not ask again.',
  use: 'JUnit is set up here: keep the pure logic under tests and run `gradlew :app:test<Variant>UnitTest` before every hand-over; ' +
    'name the result (classes, failures).',
}];

function answers(dir) {
  try { return JSON.parse(read(path.join(dir, '.agents', 'tool-offers.json')) || '{}') || {}; } catch (_) { return {}; }
}

function linesFor(cwd, offers = OFFERS) {
  const out = [];
  try {
    const dir = path.resolve(String(cwd || process.cwd()));
    const said = answers(dir);
    for (const o of offers) {
      if (!o.fits(dir)) continue;
      if (o.present(dir)) { out.push(`🧪 ${o.use}`); continue; }
      if (said[o.id]) continue;                               // the owner answered: never asked again
      out.push(`🧰 Offer (${o.name}): ${o.ask}`);
    }
  } catch (_) {}
  return out;
}

module.exports = { linesFor, OFFERS, answers };
