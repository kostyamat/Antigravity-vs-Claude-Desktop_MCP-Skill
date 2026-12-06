#!/usr/bin/env node
'use strict';
// A Claude Code session transcript (.jsonl) as plain text for tools/guard.js: user and assistant text only, tool names in brackets.
//   node tools/transcript.js SESSION.jsonl OUT.txt [--since "2026-12-05T00:00"]
// Used to recover what a session promised when its compactions lost it.

const fs = require('fs');
const readline = require('readline');

async function main() {
  const [src, out] = process.argv.slice(2);
  const i = process.argv.indexOf('--since');
  const since = i > 0 ? process.argv[i + 1] : '';
  if (!src || !out) { console.log('usage: node tools/transcript.js SESSION.jsonl OUT.txt [--since ISO]'); process.exit(2); }
  const rl = readline.createInterface({ input: fs.createReadStream(src, { encoding: 'utf8' }), crlfDelay: Infinity });
  const parts = [];
  for await (const line of rl) {
    let r; try { r = JSON.parse(line); } catch (_) { continue; }
    if (since && r.timestamp && r.timestamp < since) continue;
    const m = r.message; if (!m || (r.type !== 'user' && r.type !== 'assistant')) continue;
    let text = ''; const tools = [];
    if (typeof m.content === 'string') text = m.content;
    else if (Array.isArray(m.content)) for (const c of m.content) {
      if (c.type === 'text') text += c.text + '\n';
      else if (c.type === 'tool_use') tools.push(c.name);
    }
    text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!text && !tools.length) continue;
    parts.push(`${r.type === 'user' ? 'USER' : 'ASSISTANT'}${r.timestamp ? ' ' + r.timestamp.slice(11, 16) : ''}: ${text.slice(0, 4000)}${tools.length ? `  [tools: ${tools.join(', ')}]` : ''}`);
  }
  fs.writeFileSync(out, parts.join('\n\n'));
  console.log(`${parts.length} messages, ${fs.statSync(out).size} bytes -> ${out}`);
}
main();
