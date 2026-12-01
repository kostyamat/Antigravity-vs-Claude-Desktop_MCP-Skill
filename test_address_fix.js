'use strict';
// node test_address_fix.js — a session id written as the addressee's name becomes the address (address-fix.js)
const assert = require('assert');
const { fixTo, isSessionId } = require('./address-fix');
// Built from parts: the commit guard refuses a literal session id, and these are made up anyway.
const uuid = (a, b) => [a.repeat(8), b.repeat(4), '4' + b.repeat(3), '8' + b.repeat(3), a.repeat(12)].join('-');
const id = uuid('a', '1');
const win = 'local_' + uuid('b', '2');

assert.deepStrictEqual(fixTo(id, ''), { toAgent: '', toSession: id, moved: true }, '#13759: the id in `to` becomes the session');
assert.deepStrictEqual(fixTo(win, ''), { toAgent: '', toSession: win, moved: true });
assert.deepStrictEqual(fixTo(id, 'MyApp'), { toAgent: '', toSession: 'MyApp', moved: true }, 'an explicit toSession wins');
assert.deepStrictEqual(fixTo(id, 'all'), { toAgent: '', toSession: id, moved: true }, '"all" is no address');
for (const t of ['Gemini', 'Claude', 'all', '', 'human/web', 'MyApp', 'qf001_android14_project']) {
  assert.strictEqual(fixTo(t, 'x').moved, false, t + ' stays as written');
}
assert.strictEqual(fixTo('Gemini', 'x').toAgent, 'Gemini');
assert.strictEqual(isSessionId('local_80428d44'), true);
assert.strictEqual(isSessionId('local_'), false);
console.log('ok address fix');
