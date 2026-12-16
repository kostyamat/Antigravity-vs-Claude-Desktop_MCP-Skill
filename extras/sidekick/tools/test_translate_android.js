'use strict';
// node tools/test_translate_android.js - translate-android.js: what is taken from a strings.xml, what a translation must keep, how the
// target file is built, and a whole job (a batch, then the proofreading pass, then the files) with the API faked.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-'));
process.env.API_SPEND_DIR = dir;
process.env.LOCALAPPDATA = dir;
const t = require('./translate-android');

const XML = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
    <!-- the main screen -->
    <string name="app_name" translatable="false">wDSP Pro</string>
    <string name="save">Save</string>
    <string name="hello">Hello, %1$s! You have <b>%2$d</b> new</string>
    <string name="ref">@string/save</string>
    <string name="quote">Don\\'t stop</string>
    <string-array name="modes">
        <item>Off</item>
        <item>On</item>
    </string-array>
    <plurals name="tracks">
        <item quantity="one">%d track</item>
        <item quantity="other">%d tracks</item>
    </plurals>
</resources>
`;

(async () => {
  try {
    // What is a unit: strings, array items, plurals; never a non-translatable one or a bare reference.
    const units = t.parse(XML);
    assert.deepStrictEqual(units.map(u => u.key), ['save', 'hello', 'quote', 'modes[0]', 'modes[1]', 'tracks']);
    assert.deepStrictEqual(units[5].plural, { one: '%d track', other: '%d tracks' });
    assert.deepStrictEqual(t.tokens('Hello, %1$s! <b>%2$d</b> {n} 100%%'), ['%%', '%1$s', '%2$d', '</b>', '<b>', '{n}']);
    assert.deepStrictEqual(['uk', 'pt-rBR', 'b+sr+Latn', 'zh-rCN', 'UK', 'uk_UA', '../x'].map(t.validQualifier), [true, true, true, true, false, false, false]);
    assert.deepStrictEqual(['uk', 'pt-rBR', 'de'].map(t.languageName), ['Ukrainian', 'Brazilian Portuguese', 'German']);

    // What a translation must keep, and Android's escaping done for the model.
    assert.strictEqual(t.refuse('Hello, %1$s!', 'Pryvit, %1$s!'), '');
    assert.match(t.refuse('Hello, %1$s!', 'Pryvit!'), /placeholders or tags differ/);
    assert.match(t.refuse('A <b>b</b>', 'A b'), /differ/);
    assert.strictEqual(t.refuse('Save', '  '), 'empty');
    assert.strictEqual(t.escapeValue(`Don't "stop" & go < 5`), `Don\\'t \\"stop\\" &amp; go &lt; 5`);
    assert.strictEqual(t.escapeValue(`Don\\'t &amp; <b>x</b>`), `Don\\'t &amp; <b>x</b>`, 'what is escaped already is left');
    assert.strictEqual(t.refusePlural({ one: '%d track', other: '%d tracks' }, { one: '%d trek', few: '%d treky', many: '%d trekiv', other: '%d treka' }), '');
    assert.match(t.refusePlural({ other: '%d tracks' }, { one: 'trek' }), /no "other" form/);
    assert.match(t.refusePlural({ other: '%d tracks' }, { other: 'treky' }), /lost a placeholder/);
    assert.match(t.refusePlural({ other: '%d tracks' }, { other: '%d t', lots: '%d t' }), /unknown quantity/);
    const acc = t.accept(units, 'Here:\n' + JSON.stringify({ save: 'Zberehty', hello: 'Pryvit, %1$s!', quote: "Ne spyniai's", 'modes[0]': 'Vymk', tracks: { one: '%d trek', few: '%d treky', other: '%d treka' } }));
    assert.deepStrictEqual(acc.taken, { save: 'Zberehty', quote: "Ne spyniai\\'s", 'modes[0]': 'Vymk', tracks: { one: '%d trek', few: '%d treky', other: '%d treka' } });
    assert.deepStrictEqual(acc.refused.map(r => r.key), ['hello', 'modes[1]']);
    assert.strictEqual(t.accept(units, 'sorry').refused.length, 6);

    // The target file: the source's structure; what has no translation is left out; plurals get the language's own forms.
    const built = t.build(XML, Object.assign({}, acc.taken, { 'modes[1]': 'Uvimk' }));
    assert.strictEqual(built, `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
    <!-- the main screen -->
    <string name="save">Zberehty</string>
    <string name="quote">Ne spyniai\\'s</string>
    <string-array name="modes">
        <item>Vymk</item>
        <item>Uvimk</item>
    </string-array>
    <plurals name="tracks">
        <item quantity="one">%d trek</item>
        <item quantity="few">%d treky</item>
        <item quantity="other">%d treka</item>
    </plurals>
</resources>
`);
    assert.ok(!t.build(XML, acc.taken).includes('string-array'), 'a half-translated array is left out whole');
    assert.deepStrictEqual(t.existing(built), { save: 'Zberehty', quote: "Ne spyniai\\'s", 'modes[0]': 'Vymk', 'modes[1]': 'Uvimk', tracks: { one: '%d trek', few: '%d treky', other: '%d treka' } });

    // The standing rules are in the prompt, with the glossary; the proofreader has the same rules and answers only what it changes.
    const p = t.PROMPT('German', 'de', { keep: ['wDSP'], terms: { track: 'a song, not a path' }, de: { Save: 'Sichern' } });
    assert.match(p, /into German \(Android resource folder values-de\)/);
    assert.match(p, /shortest natural wording/);
    assert.match(p, /abbreviations that are standard among its speakers/);
    assert.match(p, /Do not translate what speakers themselves say in English/);
    assert.match(p, /Keep list \(never translated, written exactly so\): CoD OS, [^\n]*\bACC\b[^\n]*\.\n/);
    assert.match(p, /What these words mean in this app: "track": a song, not a path\.\nFixed translations for German: "Save" -> "Sichern"\./);
    assert.doesNotMatch(p, /CYRILLIC/);
    assert.match(t.PROMPT('Serbian', 'sr', null), /CYRILLIC alphabet/);
    assert.doesNotMatch(t.PROMPT('Serbian (Latin)', 'b+sr+Latn', null), /CYRILLIC/);
    // Owner #8231: values-sr in Latin letters is refused; Cyrillic, keep names alone, and b+sr+Latn pass.
    const su = [{ key: 'a', text: 'Bluetooth settings' }];
    assert.equal(t.accept(su, JSON.stringify({ a: 'Bluetooth podešavanja' }), 'sr').refused.length, 1);
    assert.equal(t.accept(su, JSON.stringify({ a: 'Bluetooth \u043f\u043e\u0434\u0435\u0448\u0430\u0432\u0430\u045a\u0430' }), 'sr').refused.length, 0);
    assert.equal(t.accept(su, JSON.stringify({ a: 'Bluetooth podešavanja' }), 'b+sr+Latn').refused.length, 0);
    assert.equal(t.accept([{ key: 'b', text: 'USB' }], JSON.stringify({ b: 'USB' }), 'sr').refused.length, 0);
    assert.match(t.PROOF('German', 'de'), /^You are the proofreader[\s\S]*ONLY the keys you change[^\n]*answer \{\}\.$/);

    // A whole job: two languages, one of them half done already; a batch, then the proofreading batch, then the files.
    const res = path.join(dir, 'app', 'res');
    fs.mkdirSync(path.join(res, 'values'), { recursive: true });
    fs.mkdirSync(path.join(res, 'values-de'), { recursive: true });
    const source = path.join(res, 'values', 'strings.xml');
    fs.writeFileSync(source, XML);
    fs.writeFileSync(path.join(res, 'values-de', 'strings.xml'), '<resources>\n    <string name="save">Sichern</string>\n    <string name="gone">Old</string>\n</resources>\n');
    assert.throws(() => t.plan({ source, langs: ['uk', 'UKR'] }), /not Android resource qualifiers: UKR/);
    assert.throws(() => t.plan({ source: path.join(res, 'values-de', 'strings.xml'), langs: ['uk'] }), /must be RES\/values/);
    const { job, report } = t.plan({ source, langs: ['uk', 'de'], proof: true });
    assert.deepStrictEqual([report.units, report.langs, report.strings, report.requests, job.model, job.kept.de], [6, 2, 11, 2, 'claude-haiku-5-5', { save: 'Sichern' }]);
    assert.ok(report.batchUsd > 0 && Math.abs(report.directUsd - report.batchUsd * 2) < 1e-12, 'a batch is half the price');

    const sent = [];
    let ready = false;
    const tr = (q, body) => Object.fromEntries(Object.entries(body).map(([k, v]) => [k,
      k === 'hello' && q === 'uk' ? 'lost the placeholders' : typeof v === 'object' ? { one: q + ' %d', other: q + ' %d x' } : v.replace(/[A-Z]?[a-z]+/, w => q + '-' + w)]));
    const call = async (method, url, body) => {
      if (method === 'POST') { sent.push(body.requests); ready = false; return JSON.stringify({ id: 'batch_' + sent.length }); }
      if (/results$/.test(url)) {
        return sent[sent.length - 1].map(r => {
          const q = /values-([\w+-]+)\)/.exec(r.params.system)[1], body = JSON.parse(r.params.messages[0].content);
          const proof = /^You are the proofreader/.test(r.params.system);
          const answer = proof ? (q === 'uk' ? { save: 'uk-Sv', hello: 'x' } : {}) : tr(q, body);
          return JSON.stringify({ custom_id: r.custom_id, result: { type: 'succeeded', message: { content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 100, output_tokens: 50 }, stop_reason: 'end_turn' } } });
        }).join('\n');
      }
      return JSON.stringify(ready ? { processing_status: 'ended', results_url: url + '/results' } : { processing_status: 'in_progress', request_counts: { processing: 2 } });
    };
    const log = [];
    const deps = { call, log: s => log.push(s), wait: false };
    assert.strictEqual(await t.advance(job, deps), false, 'started, not ready: comes back at once');
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0].map(r => [r.custom_id, Object.keys(JSON.parse(r.params.messages[0].content)).length]), [['uk-0', 6], ['de-0', 5]], 'German is asked only for what it lacks');
    assert.match(log[0], /still being worked on .*Collect it later: --collect android-/);
    // a later session collects it from the state file
    const later = () => JSON.parse(fs.readFileSync(path.join(dir, 'translate-batches', job.id + '.json'), 'utf8'));
    ready = true;
    assert.strictEqual(await t.advance(later(), deps), false, 'translated; the proofreading batch is started');
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(JSON.parse(sent[1][0].params.messages[0].content).save, { en: 'Save', t: 'uk-Save' });
    assert.ok(!('hello' in JSON.parse(sent[1][0].params.messages[0].content)), 'a refused translation is not proofread');
    ready = true;
    assert.strictEqual(await t.advance(later(), deps), true);
    const uk = fs.readFileSync(path.join(res, 'values-uk', 'strings.xml'), 'utf8'), de = fs.readFileSync(path.join(res, 'values-de', 'strings.xml'), 'utf8');
    assert.match(uk, /<string name="save">uk-Sv<\/string>/, 'the proofreader\'s change is in');
    assert.ok(!uk.includes('name="hello"') && !uk.includes('app_name'), 'a broken translation and a non-translatable string are left out');
    assert.match(uk, /<item quantity="one">uk %d<\/item>\n\s+<item quantity="other">uk %d x<\/item>/);
    assert.match(de, /<string name="save">Sichern<\/string>\n\s+<string name="hello">de-Hello, %1\$s! You have <b>%2\$d<\/b> new<\/string>/, 'what was there is kept, the rest added');
    assert.ok(!de.includes('gone'), 'a string the source no longer has is dropped');
    const out = log.join('\n');
    assert.match(out, /1 translation\(s\) NOT written[\s\S]*uk hello: placeholders or tags differ/);
    assert.match(out, /used 400 in \/ 200 out tokens: [\d.]+ USD at the batch price; the proofreader changed 1 string\(s\)/);
    assert.strictEqual(await t.advance(later(), deps), true, 'collecting a finished job again writes nothing new');
    assert.strictEqual(sent.length, 2);

    // A source other than strings.xml goes to the file of the same name and never touches values-<q>/strings.xml (#8701).
    const voice = path.join(res, 'values', 'strings_voice.xml');
    fs.writeFileSync(voice, '<resources>\n    <string name="yes">Yes</string>\n</resources>\n');
    const ukBefore = fs.readFileSync(path.join(res, 'values-uk', 'strings.xml'), 'utf8');
    const vjob = t.plan({ source: voice, langs: ['uk'] }).job;
    vjob.done = { uk: { yes: 'uk-Yes' } };
    t.write(vjob, () => {});
    assert.match(fs.readFileSync(path.join(res, 'values-uk', 'strings_voice.xml'), 'utf8'), /<string name="yes">uk-Yes<\/string>/);
    assert.strictEqual(fs.readFileSync(path.join(res, 'values-uk', 'strings.xml'), 'utf8'), ukBefore, 'strings.xml is left alone');
    // Translated only with the lead's approval (owner via the head lead, 13.12.2026): none in the repository -> refused at --go;
    // the dry run still answers; the file is found from any depth of the app's tree.
    fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
    assert.strictEqual(t.approval(voice), null, 'no approval file: refused');
    assert.match(t.REFUSED, /write en\/uk\/ru only; ask the head lead for approval/);
    fs.writeFileSync(path.join(dir, '.agents', 'TRANSLATE_APPROVED'), 'versionName 1.2.3, lead ledger #8853\n');
    assert.strictEqual(t.repoOf(voice), dir);
    assert.match(t.approval(voice).text, /1\.2\.3/);
    const cli = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'translate-android.js'), '--to', 'de', voice], { encoding: 'utf8' });
    assert.match(cli.stdout, /dry run/, 'the dry run needs no approval');
    fs.rmSync(path.join(dir, '.agents', 'TRANSLATE_APPROVED'));
    const go = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'translate-android.js'), '--to', 'de', '--go', voice], { encoding: 'utf8' });
    assert.match(go.stdout + go.stderr, /only after its lead approves it/, '--go without approval is refused');
    // (1) 16.12.2026, NetworkBurst: '<string-array' was taken for '<string' (\b between g and -), the element swallowed the next ones
    // and the tags inside got backslash-escaped quotes (name=\"...\"). A self-closing <string .../> is no element either.
    const ARR = '<resources>\n    <string name="empty" />\n    <string-array name="lines">\n        <item>One</item>\n        <item>Two</item>\n    </string-array>\n' +
      '    <string name="after">After</string>\n    <plurals name="bands">\n        <item quantity="one">%d band</item>\n        <item quantity="other">%d bands</item>\n    </plurals>\n</resources>\n';
    assert.deepStrictEqual(t.parse(ARR).map(u => u.key), ['lines[0]', 'lines[1]', 'after', 'bands'], 'an array is an array; a self-closing string is nothing');
    const ident = t.accept(t.parse(ARR), JSON.stringify({ 'lines[0]': 'Eins', 'lines[1]': 'Zwei', after: 'Danach', bands: { one: '%d Band', other: '%d Bänder' } }), 'de');
    const arrBuilt = t.build(ARR, ident.taken);
    assert.ok(!arrBuilt.includes(String.fromCharCode(92, 34)), "no backslash-escaped quote anywhere: " + arrBuilt);
    assert.match(arrBuilt, /<string-array name="lines">\n\s+<item>Eins<\/item>\n\s+<item>Zwei<\/item>\n\s+<\/string-array>\n\s+<string name="after">Danach<\/string>\n\s+<plurals name="bands">/);

    // (2) a request that was cut or answered in non-JSON is asked again, directly and in small parts; what still fails is named.
    const rjob = { langs: ['fr'], glossary: null, model: 'claude-haiku-5-5', done: { fr: { after: 'Après' } },
      refused: [{ q: 'fr', key: 'lines[0]', why: 'the request failed or was cut' }, { q: 'fr', key: 'lines[1]', why: 'the answer was not JSON' },
        { q: 'fr', key: 'bands', why: 'placeholders or tags differ: x / y' }] };
    const asked = [];
    const rcall = async (method, url, body) => {
      assert.strictEqual(url, '/v1/messages', 'the retry is direct');
      const keys = Object.keys(JSON.parse(body.messages[0].content)); asked.push(keys);
      return JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ 'lines[0]': 'Un', 'lines[1]': 'Deux' }) }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' });
    };
    const rlog = [];
    await t.retry(rjob, t.parse(ARR), rcall, s => rlog.push(s));
    assert.deepStrictEqual(asked, [['lines[0]', 'lines[1]']], 'only the cut and non-JSON ones are asked again, not a placeholder refusal');
    assert.deepStrictEqual(rjob.done.fr, { after: 'Après', 'lines[0]': 'Un', 'lines[1]': 'Deux' });
    assert.deepStrictEqual(rjob.refused.map(r => r.key), ['bands'], 'the placeholder refusal stays refused');
    assert.ok(rjob.rtin === 10 && rjob.rtout === 5, 'the retry is counted at the direct price');
    assert.match(rlog.join('\n'), /2 translation\(s\) whose request was cut or not JSON were asked again: 2 came through/);

    // (3) one approval covers every string file of the app, each once, for APPROVAL_HOURS from its first use.
    fs.writeFileSync(path.join(dir, '.agents', 'TRANSLATE_APPROVED'), 'versionName 2.0, lead ledger #10843\n');
    const src = path.join(res, 'values', 'strings.xml');
    let ap = t.approval(src);
    assert.ok(t.useApproval(ap, src, 'job-a'), 'the first file starts');
    assert.ok(t.useApproval(t.approval(voice), voice, 'job-b'), 'a second file of the same app starts under the same approval');
    assert.strictEqual(t.useApproval(t.approval(src), src, 'job-c'), false, 'the same file twice under one approval: refused');
    assert.match(t.approval(src).text, /2\.0/, 'the approval is still there after two files');
    assert.strictEqual(t.approval(src, Date.now() + (t.APPROVAL_HOURS + 1) * 3600e3), null, 'past its hours it is used up');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'TRANSLATE_APPROVED')), '...and deleted');
    console.log('ok translate-android');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
