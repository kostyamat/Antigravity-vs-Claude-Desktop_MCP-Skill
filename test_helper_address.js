'use strict';
// node test_helper_address.js — a helper's post that names nobody goes to its lead, and answers
// the lead's open question; a post that names someone, replies, or goes elsewhere is left alone.
const assert = require('assert');
const { toLead, quoteOf } = require('./helper-address');

const boss = { lead: 'c:/work/app', room: 'app-helper' };
const base = { boss, mine: 'gem-1', toSession: '', replyTo: null, namedRoom: '', square: false, roomName: 'App + helper',
               same: (a, b) => a === b };
const ask = (id, extra) => Object.assign({ id, fromSession: 'c:/work/app', toSession: 'gem-1', status: 'question' }, extra || {});
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok ' + name); };

t('to "all" in its own room, the lead waiting on #6227: to the lead, as the reply to #6227', () => {
  const r = toLead(Object.assign({}, base, { toSession: 'all', namedRoom: 'app-helper', recent: [ask(6227)] }));
  assert.deepStrictEqual(r, { toSession: 'c:/work/app', replyTo: 6227 });
});
t('the room named by its name works the same', () => {
  assert.strictEqual(toLead(Object.assign({}, base, { namedRoom: 'App + helper', recent: [] })).toSession, 'c:/work/app');
});
t('a question the helper already answered is not answered again', () => {
  const r = toLead(Object.assign({}, base, { recent: [ask(10), { id: 11, fromSession: 'gem-1', status: 'answer' }] }));
  assert.deepStrictEqual(r, { toSession: 'c:/work/app', replyTo: null });
});
t('the lead\'s question to another window is not this helper\'s to answer', () => {
  const r = toLead(Object.assign({}, base, { recent: [ask(12, { toSession: 'gem-2' })] }));
  assert.strictEqual(r.replyTo, null);
});
t('a named addressee, a reply, another room or the Square: left as written', () => {
  assert.strictEqual(toLead(Object.assign({}, base, { toSession: 'human/web' })), null);
  assert.strictEqual(toLead(Object.assign({}, base, { replyTo: 5 })), null);
  assert.strictEqual(toLead(Object.assign({}, base, { namedRoom: 'other-room' })), null);
  assert.strictEqual(toLead(Object.assign({}, base, { square: true })), null);
  assert.strictEqual(toLead(Object.assign({}, base, { boss: null })), null, 'not a helper');
});
t('a question put to it by another session, in another room: the answer goes to the window that asked, as the reply to it', () => {
  const other = { id: 40, fromSession: 'local_other', toSession: 'gem-1', status: 'question' };
  assert.deepStrictEqual(toLead(Object.assign({}, base, { recent: [ask(30), { id: 31, fromSession: 'gem-1', status: 'answer' }, other] })),
    { toSession: 'local_other', replyTo: 40 });
  assert.deepStrictEqual(toLead(Object.assign({}, base, { recent: [other, { id: 41, fromSession: 'gem-1', status: 'answer' }] })),
    { toSession: 'c:/work/app', replyTo: null }, 'answered already: to its lead');
  assert.strictEqual(toLead(Object.assign({}, base, { recent: [{ id: 42, fromSession: 'local_other', toSession: 'gem-1', status: 'info' }] })).replyTo, null, 'a note is not a question');
});
t('the answer carries the question, quoted in its own words; a reply that already quotes is left alone', () => {
  assert.strictEqual(quoteOf('Which partition holds the logo?\nSecond line.', 'On boot_a.'), '> Which partition holds the logo?\n\n');
  assert.strictEqual(quoteOf('Which partition?', '> Which partition?\nboot_a'), '');
  assert.strictEqual(quoteOf('', 'x'), '');
  const long = quoteOf('word '.repeat(80), 'x');
  assert.ok(long.length < 215 && long.trimEnd().endsWith('…'), 'a long question is cut at a word and marked');
  const { checkQuotes } = require('./reply-quotes');
  assert.strictEqual(checkQuotes(long + 'x', 'word '.repeat(80)).foreign.length, 0, 'and still counts as the parent\'s own words');
});
console.log(n + '/7 passed');
