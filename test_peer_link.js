'use strict';
// node test_peer_link.js — the parts of the link between two boards that need no network:
// what counts as an address on another machine, and who is let in from outside.
// (Two real boards exchanging mail: .agents/tests, pl_test.)
const assert = require('assert');
const peerLink = require('./peer-link');

const cfg = { machineName: 'Laptop', peers: [
  { name: 'Desktop', url: 'http://192.168.1.50:8787' },
  { name: 'broken', url: 'not a url' },
  { name: '', url: 'http://192.168.1.60:8787' }] };
const none = { peers: [] };

// Who the neighbours are.
assert.deepStrictEqual(peerLink.peers(cfg).map(p => p.name + ' ' + p.url), ['desktop http://192.168.1.50:8787'], 'only a named machine with a real address');
assert.strictEqual(peerLink.machineName(cfg), 'laptop');
assert.strictEqual(peerLink.enabled(cfg), true);
assert.strictEqual(peerLink.enabled(none), false, 'no neighbour: the link is off');

// An address on another machine.
let a = peerLink.parseAddress('local_1234-abcd@desktop', cfg);
assert.deepStrictEqual([a.target, a.machine], ['local_1234-abcd', 'desktop'], 'a window there');
a = peerLink.parseAddress('wDSP@Desktop', cfg);
assert.deepStrictEqual([a.target, a.machine], ['wDSP', 'desktop'], 'a project there, machine name in any case');
assert.strictEqual(peerLink.parseAddress('wDSP@garage', cfg), null, 'a machine that is not linked is not an address');
assert.strictEqual(peerLink.parseAddress('someone@desktop', none), null, 'nor is anything while no machine is linked');
assert.strictEqual(peerLink.parseAddress('local_1234-abcd', cfg), null);
assert.strictEqual(peerLink.parseAddress('@desktop', cfg), null);
assert.strictEqual(peerLink.parseAddress('', cfg), null);

// A tailnet address is the owner's own network, wherever the machine stands.
assert.ok(peerLink.isTailnet('100.101.102.103') && peerLink.isPrivate('100.64.0.1'), 'tailnet');
assert.ok(!peerLink.isTailnet('100.128.0.1') && !peerLink.isPrivate('100.200.1.1'), 'not every 100.x');
assert.ok(!peerLink.isPrivate('8.8.8.8'), 'the internet is not');
assert.deepStrictEqual(peerLink.parseTailnet({ Peer: {
  a: { HostName: 'far', TailscaleIPs: ['100.90.1.2', 'fd7a:115c:a1e0::1'], Online: true },
  b: { HostName: 'off', TailscaleIPs: ['100.90.1.3'], Online: false } } }), ['100.90.1.2'], 'online tailnet machines, IPv4');
assert.deepStrictEqual(peerLink.parseTailnet('not json'), []);
// A knock from the tailnet is never linked by "trust my network": it waits for the owner's Allow.
{
  // On a copy of peer-link.js in a temporary folder: its bridge_config.json is the copy's, never the live one.
  const fs = require('fs'), os = require('os'), path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-trust-'));
  fs.copyFileSync(path.join(__dirname, 'peer-link.js'), path.join(dir, 'peer-link.js'));
fs.copyFileSync(path.join(__dirname, 'config-file.js'), path.join(dir, 'config-file.js'));
  fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ machineName: 'laptop', trustNetwork: true, peers: [] }));
  const copy = require(path.join(dir, 'peer-link.js'));
  (async () => {
    assert.strictEqual((await copy.knocked('100.90.1.2', { machine: 'far', port: 8787 })).state, 'pending', 'tailnet: waits for Allow');
    assert.strictEqual((await copy.knocked('192.168.1.77', { machine: 'home', port: 8787 })).state, 'linked', 'home network: trusted');
    // Owner 20.12.2026: a stale entry of the same name (an old address that no longer answers) gives the name up; the machine
    // knocking under it is linked as itself, not as "<name>-2", and the stale entry goes.
    const c = copy.readConfig(); c.peers.push({ name: 'artempc', url: 'http://127.0.0.1:1' }); copy.writeConfig(c);
    assert.strictEqual((await copy.knocked('192.168.1.88', { machine: 'artempc', port: 8787 })).state, 'linked');
    assert.deepStrictEqual(copy.peers().filter(p => /^artempc/.test(p.name)).map(p => [p.name, p.url]), [['artempc', 'http://192.168.1.88:8787']],
      'the dead entry is replaced, no suffix');
    console.log('ok a stale entry of the same name gives its name up');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  })().catch(e => { console.error(e); process.exitCode = 1; });
}

// The tailnet reaches the board's port and nothing else.
{
  const rules = require('./tailscale-setup').tailnetRules(8787);
  assert.match(rules[0].args, /action=allow protocol=TCP localport=8787 .*remoteip=100\.64\.0\.0\/10/);
  assert.match(rules[1].args, /action=block protocol=TCP localport=1-8786,8788-65535 /, 'every other TCP port blocked');
  assert.ok(rules.some(r => /action=block protocol=UDP/.test(r.args)) && rules.some(r => /icmpv4/.test(r.args)), 'UDP and ping blocked');
  assert.ok(rules.every(r => /remoteip=100\.64\.0\.0\/10 profile=any/.test(r.args)), 'only tailnet addresses, any profile');
}

// Who is let in. The board's own machine: everything. A neighbour: its door only.
// Anybody else on the network: nothing, the door included.
const req = (addr, url) => ({ socket: { remoteAddress: addr }, url });
assert.ok(peerLink.admits(req('127.0.0.1', '/api/post'), cfg), 'this machine posts');
assert.ok(peerLink.admits(req('::1', '/api/board'), cfg));
assert.ok(peerLink.admits(req('::ffff:127.0.0.1', '/'), cfg));
assert.ok(peerLink.admits(req('192.168.1.50', '/api/peer/deliver'), cfg), 'the neighbour at its door');
assert.ok(peerLink.admits(req('::ffff:192.168.1.50', '/api/peer/hello'), cfg), 'the same over an IPv6 socket');
assert.ok(!peerLink.admits(req('192.168.1.50', '/api/post'), cfg), 'the neighbour cannot post as the owner');
assert.ok(!peerLink.admits(req('192.168.1.50', '/api/board'), cfg), 'nor read the whole board');
assert.ok(!peerLink.admits(req('192.168.1.50', '/api/shutdown'), cfg));
assert.ok(!peerLink.admits(req('192.168.1.50', '/'), cfg));
// A machine of the same private network that is not linked: it may ask who this board is
// and knock to be linked. Nothing else, and a machine from outside the network not even that.
assert.ok(peerLink.admits(req('192.168.1.77', '/api/peer/hello'), cfg), 'a stranger of the network may ask who this is');
assert.ok(peerLink.admits(req('192.168.1.77', '/api/peer/hello?x=1'), cfg));
assert.ok(peerLink.admits(req('10.0.0.5', '/api/peer/knock'), none), 'and may knock, even while nobody is linked');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/peer/deliver'), cfg), 'but cannot deliver mail');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/peer/cards'), cfg), 'nor see the windows');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/peer/slice?project=x'), cfg), 'nor read a slice');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/peer/hello/../../api/board'), cfg), 'nor walk out of the door by a path');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/machines'), cfg), 'nor touch the linking controls');
assert.ok(!peerLink.admits(req('192.168.1.77', '/api/post'), cfg));
assert.ok(!peerLink.admits(req('8.8.8.8', '/api/peer/hello'), cfg), 'a machine from outside the private network: nothing at all');
assert.ok(!peerLink.admits(req('172.32.0.1', '/api/peer/knock'), cfg), '172.32 is not a private range');
assert.ok(peerLink.admits(req('172.20.5.5', '/api/peer/knock'), cfg), '172.16-31 is');
assert.ok(!peerLink.admits(req('192.168.1.50', '/api/peer/deliver'), none), 'a machine that is not linked delivers nothing');
assert.ok(!peerLink.admits(req(undefined, '/api/peer/hello'), cfg), 'an address that cannot be read is nobody');

// Whether the board listens on the network at all.
assert.strictEqual(peerLink.listenHost({}), '0.0.0.0');
assert.strictEqual(peerLink.listenHost({ listenOnNetwork: false }), '127.0.0.1', 'a machine that will never be linked can close the door');

console.log('peer-link: all checks passed');
