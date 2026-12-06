[English](README.md) | [Українська](README.uk.md)

# sidekick: a mod for long Claude Code sessions

A Claude Code session that works for hours loses things and wastes things. It loses what you told it when its
conversation is compacted. It wastes its subscription quota on reading logs and translating files, work a cheap
model does as well. `sidekick` is a Claude Code mod (a plugin with a hooks module) that takes care of both.
It does not need the Agent Bridge board: it works in any Claude Code session.

## What it does

| Part | What happens | Needs API credits |
| --- | --- | --- |
| **Compaction guard** | Before the conversation is compacted, a cheap model reads all of it and writes your decisions (in your words), the session's promises, the next step and the open questions into a ledger file. The first prompt after the compaction carries the open items back in full. A compaction is never blocked: without a key or a budget it happens as usual. | yes |
| **Ledger and focus** | In a project that has the folder `.agents/ledger/`, the session gets tools to record, find and close decisions, to-dos and promises, and a short section in its system prompt with what is open and what is next. | no |
| **Side work** | Two tools the session uses instead of its own quota: `ask` (a question over big files: logs, captures, listings, long reports) and `translate` (text files into another language, code blocks left alone). | yes |
| **Spend guard** | Every call on the credits is counted in one file; a run that would take the billing cycle past your limit minus a reserve is refused. | — |
| **Servers and tool schemas on demand** | MCP servers you list are not started until a session asks for one with the `use` tool. The schemas of rarely used built-in tools wait behind ToolSearch instead of riding in every request. | no |

Measured on the author's machine: a headless session's first request went from 57 756 to 49 559 tokens with the
tool schemas deferred, and a compaction test kept a control word and an open promise that the summary alone
would have had to carry.

## Install

Requires Claude Code 2.1.330 or newer and Node.js 18 or newer on PATH.

```
claude plugin marketplace add <path to this folder>
claude plugin install sidekick@sidekick --scope user
```

Start a new session. The tools appear as `mcp__sidekick__ask`, `mcp__sidekick__translate`, `mcp__sidekick__use`,
and, in a project with a ledger folder, `mcp__sidekick__ledger_add`, `ledger_find`, `ledger_close`,
`ledger_inbox`, `ledger_accept`, `ledger_reject`.

To remove it: `claude plugin uninstall sidekick@sidekick --scope user`.

## The API key

The guard, `ask` and `translate` call the Claude API with your own key. Put the key, alone, in the file
`~/.claude/anthropic_api_key.txt`, or name another file in the environment variable `ANTHROPIC_KEY_FILE`.
The key is read at each call and is never printed, logged or stored anywhere else. Do not paste it into a chat.

Without a key the mod still loads: the ledger, the focus section and the on-demand lists work, the compaction
guard saves nothing, and `ask` / `translate` answer that there is no key.

## The budget

```
node tools/spend.js                                          what was spent today and in this cycle, and what is left
node tools/spend.js --limit 50 --reserve 5 --cycle-day 12    your limit in USD, what to keep back, the day the cycle starts
```

The count is of what these tools asked for; the true balance is in the Claude Console. The prices are in
`tools/prices.js`: check them against the current pricing page before you rely on an estimate.

## Where things are kept

| What | Where |
| --- | --- |
| A project's ledger | `<project>/.agents/ledger/LEDGER.jsonl` (create the folder `.agents/ledger/` to switch the ledger tools on in that project) |
| The guard's ledger for a folder with no `.agents` | `<data>/guard/<folder name>/LEDGER.jsonl` |
| The lists of held servers and deferred tools | `<data>/mcp_hold.json` (written with the defaults at the first start; edit it by hand) |
| The spend book | `%LOCALAPPDATA%/api-spend` on Windows, `~/api-spend` elsewhere, or the folder in `API_SPEND_DIR` |

`<data>` is `~/.claude/recall`, or the folder named in the environment variable `SIDEKICK_HOME`.

`mcp_hold.json` looks like this:

```json
{
  "hold": [{ "server": "supabase", "what": "the project database" }],
  "defer": ["mcp__claude-artifacts__*", "Workflow"]
}
```

`hold` names MCP servers (`*` matches any run of characters); only servers that Claude Code itself connects can be
held, not the ones a desktop app provides on its own. `defer` names tools; leaving the key out keeps the
built-in list, `"defer": []` turns deferral off. A change of either list applies to a new conversation.

## What leaves your machine

Only what you would expect, and only to the Claude API with your key: the text of the conversation that is about
to be compacted (the guard), the files you name and your question (`ask`), the files you name (`translate`).
Nothing is searched for, and nothing is sent anywhere else.

## Tests

```
claude plugin validate .
claude plugin test .
node tools/test_guard.js
node tools/test_spend.js
node tools/test_prices.js
node tools/test_translate.js
node tools/test_logdigest.js
```
