'use strict';
// node test_machine_invite.js - an invitation (machine-invite.js): what the line carries, the key the board asks of
// Tailscale's API, the one-time pass that links a knocking board without Allow, and what the invited board does
// with the line. Tailscale and its API are faked; the two "boards" are two copies of peer-link.js in two folders.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-invite-'));
function copy(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  for (const f of ['machine-invite.js', 'peer-link.js', 'settings.js', 'config-file.js', 'tailscale-setup.js']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'bridge_config.json'), JSON.stringify({ machineName: name }));
  return { dir, inv: require(path.join(dir, 'machine-invite.js')), pl: require(path.join(dir, 'peer-link.js')) };
}

let n = 0;
const ok = name => { n++; console.log('ok ' + name); };
(async () => {
  try {
    const home = copy('home');
    const tokenFile = path.join(root, 'token.txt');
    process.env.TAILSCALE_API_KEY_FILE = tokenFile;

    // The owner's API token: only a real-looking one is kept; an empty one removes it; it is never returned.
    assert.strictEqual(home.inv.hasApiToken(), false);
    assert.throws(() => home.inv.saveApiToken('tskey-auth-abc'), /not a Tailscale API access token/);
    assert.strictEqual(home.inv.saveApiToken('  tskey-api-kAbc123-XYZ  '), true);
    assert.strictEqual(home.inv.hasApiToken(), true);
    assert.strictEqual(fs.readFileSync(tokenFile, 'utf8'), 'tskey-api-kAbc123-XYZ\n');

    // The key asked of Tailscale: one use, pre-approved, a day, a description the API accepts.
    const calls = [];
    const fetchOk = async (url, o) => { calls.push({ url, auth: o.headers.Authorization, body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => ({ id: 'k1', key: 'tskey-auth-kOne-TIME' }) }; };
    assert.strictEqual(await home.inv.createAuthKey('Teammate (laptop)!', fetchOk), 'tskey-auth-kOne-TIME');
    assert.deepStrictEqual(calls[0], { url: 'https://api.tailscale.com/api/v2/tailnet/-/keys', auth: 'Bearer tskey-api-kAbc123-XYZ',
      body: { keyType: 'auth', description: 'Agent Bridge invite Teammate laptop', expirySeconds: 86400,
        capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true } } } } });
    await assert.rejects(home.inv.createAuthKey('x', async () => ({ ok: false, status: 401, json: async () => ({ message: 'invalid token' }) })), /did not make a key \(401: invalid token\).*90 days/);
    ok('the API token is kept in its file only; the key asked of Tailscale is one-time, pre-approved, for a day');

    // Making an invitation: the tailnet address first, the pass remembered, the line decodes back.
    const fakePl = Object.assign({}, home.pl, { myAddresses: () => ['192.168.1.20', '100.99.1.2'], myPort: () => 8787, machineName: () => 'home' });
    const made = await home.inv.make({ forWhom: 'Teammate' }, { peerLink: fakePl, tailscale: { status: () => ({ ip: '100.99.1.2', state: 'Running' }) }, fetch: fetchOk });
    assert.ok(made.invite.startsWith('abinvite1.') && !/[+/=\s]/.test(made.invite));
    const inv = home.inv.decode('  ' + made.invite.slice(0, 40) + '\n' + made.invite.slice(40) + ' ');
    assert.deepStrictEqual([inv.key, inv.addresses, inv.port, inv.machine], ['tskey-auth-kOne-TIME', ['100.99.1.2', '192.168.1.20'], 8787, 'home']);
    assert.match(inv.pass, /^[0-9a-f]{32}$/);
    assert.deepStrictEqual(home.inv.pending(home.pl).map(p => [p.forWhom, p.id]), [['Teammate', inv.pass.slice(0, 6)]]);
    assert.ok(!JSON.stringify(home.inv.pending(home.pl)).includes(inv.pass), 'the pass itself is never listed');
    // by hand: a pasted one-time key is carried; an API token pasted there is refused; no key and only a tailnet address is refused
    const byHand = home.inv.decode((await home.inv.make({ authKey: 'tskey-auth-kHand' }, { peerLink: fakePl, tailscale: { status: () => ({}) } })).invite);
    assert.strictEqual(byHand.key, 'tskey-auth-kHand');
    await assert.rejects(home.inv.make({ authKey: 'tskey-api-zzz' }, { peerLink: fakePl }), /API access token, not a one-time auth key/);
    fs.unlinkSync(tokenFile);
    await assert.rejects(home.inv.make({ tailnetOnly: true }, { peerLink: fakePl, tailscale: { status: () => ({ ip: '100.99.1.2' }) } }), /no key/);
    const local = home.inv.decode((await home.inv.make({}, { peerLink: fakePl, tailscale: { status: () => ({}) } })).invite);
    assert.strictEqual(local.key, '', 'with no key the invitation still links a machine of the same network');
    assert.throws(() => home.inv.decode('tskey-auth-abc'), /not an invitation/);
    assert.throws(() => home.inv.decode('abinvite1.@@@'), /damaged/);
    ok('an invitation carries the key, the addresses (tailnet first) and a pass; it decodes back, spaces and line breaks ignored');

    // The pass at the door: a board knocking with it is linked at once, from the tailnet too, and the pass is spent.
    const knock = (from, body) => home.pl.knocked(from, body, '');
    assert.strictEqual((await knock('100.70.0.9', { machine: 'stranger', port: 8787 })).state, 'pending', 'no pass: waits for Allow');
    assert.strictEqual((await knock('100.70.0.8', { machine: 'guesser', port: 8787, invite: 'f'.repeat(32) })).state, 'pending', 'a wrong pass is no pass');
    assert.strictEqual((await knock('100.70.0.7', { machine: 'far', port: 8787, invite: inv.pass })).state, 'linked');
    assert.deepStrictEqual(home.pl.peers().map(p => [p.name, p.url]), [['far', 'http://100.70.0.7:8787']]);
    assert.strictEqual((await knock('100.70.0.6', { machine: 'second', port: 8787, invite: inv.pass })).state, 'pending', 'a pass works once');
    assert.strictEqual(home.inv.pending(home.pl).some(p => p.id === inv.pass.slice(0, 6)), false);
    // withdrawn, and expired
    assert.strictEqual(home.inv.withdraw(home.pl, local.pass.slice(0, 6)), true);
    assert.strictEqual((await knock('192.168.1.77', { machine: 'late', port: 8787, invite: local.pass })).state, 'pending', 'a withdrawn pass is dead');
    const cfg = home.pl.readConfig();
    cfg.peerInvites = [{ pass: byHand.pass, made: '2020-01-01T00:00:00Z', expires: '2020-01-02T00:00:00Z' }];
    home.pl.writeConfig(cfg);
    assert.strictEqual((await knock('192.168.1.78', { machine: 'old', port: 8787, invite: byHand.pass })).state, 'pending', 'an expired pass is dead');
    ok('a knock with the pass is linked without Allow, once; a wrong, used, withdrawn or expired pass changes nothing');

    // The invited board: joins the tailnet when the line brings a key and it is not in one, then links, trying the addresses in turn.
    const away = copy('away');
    const did = [];
    const ts = state => ({ status: () => ({ state }), join: async k => { did.push('join ' + k); } });
    const linker = answers => Object.assign({}, away.pl, { linkTo: async (a, port, pass) => { did.push(`link ${a}:${port} ${pass === inv.pass}`); if (!answers.includes(a)) throw new Error('no board answers'); return { name: 'home', url: 'http://' + a + ':' + port, state: 'linked' }; } });
    const r1 = await away.inv.accept(made.invite, { tailscale: ts('NeedsLogin'), peerLink: linker(['192.168.1.20']), waitMs: 0 });
    assert.deepStrictEqual(did, ['join tskey-auth-kOne-TIME', 'link 100.99.1.2:8787 true', 'link 192.168.1.20:8787 true']);
    assert.deepStrictEqual([r1.name, r1.state, r1.joined], ['home', 'linked', true]);
    did.length = 0;
    const r2 = await away.inv.accept(made.invite, { tailscale: ts('Running'), peerLink: linker(['100.99.1.2']), waitMs: 0 });
    assert.deepStrictEqual([did, r2.joined], [['link 100.99.1.2:8787 true'], false], 'already in a tailnet: the key is not used');
    did.length = 0;
    await assert.rejects(away.inv.accept(made.invite, { tailscale: ts('Running'), peerLink: linker([]), waitMs: 0, rounds: 2 }), /did not answer.*press Join again/);
    assert.strictEqual(did.length, 4, 'two rounds over two addresses');
    ok('the invited board joins the tailnet only if it must, tries every address, and says plainly when nobody answers');
  } finally {
    delete process.env.TAILSCALE_API_KEY_FILE;
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(n + '/4 passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
