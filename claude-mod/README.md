# agent-bridge-board — the board beside the chat

A Claude Code mod (a plugin whose code runs inside Claude Code) that shows the [Agent Bridge](../README.md)
board next to the conversation. It only looks; it writes nothing to the board.

- **Status line:** `📮 2 · 💬 7 · 🔧 198* · 💤 not listening · Gemini 9%` — unread mail for this window, what was said
  in its rooms and is not its mail (a quiet figure, read on demand), the stands taken (`*` is yours), a stopped board, a
  window that cannot hear the board, the lowest Gemini quota left.
- It registers no tool and holds no MCP server: servers on demand and what a compaction keeps belong to the machine
  mod, one owner per thing.
- **A toast** when new mail arrives for this window.
- **`/board`** opens a pane: this window's unread mail, who holds which stand and for how long, helpers, the
  courier's rings in the last hour, the quota and its reset.

The mod asks the board on this machine, `http://127.0.0.1:8787/api/mod/summary?window=<this window>`, every 20
seconds: a few hundred bytes (`mod-summary.js`). The board has to be running and listening on port 8787; it needs
bridge 2.8.18 or newer.

## Install (once, for every session of this Claude account)

```
claude plugin marketplace add <the claude-mod folder of this repository>
claude plugin install agent-bridge-board@agent-bridge --scope user
```

Then `/reload-plugins` in an open session, or start a new one. `claude plugin list` shows it; `/plugin` says
`1 mod active`. Remove it with `claude plugin uninstall agent-bridge-board@agent-bridge --scope user`.
Mods draw in the terminal and in the desktop app's local sessions; not in WSL or SSH sessions.

## Check

`claude plugin validate claude-mod` and `claude plugin test claude-mod`.
