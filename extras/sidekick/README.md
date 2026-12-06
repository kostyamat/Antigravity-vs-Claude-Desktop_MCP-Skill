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
| **Side work** | Two tools the session uses instead of its own quota: `ask` (a question over big files: logs, captures, listings, long reports, and over pictures: a screenshot is looked at by the cheap model, not by the session) and `translate` (text files into another language, code blocks left alone; and an Android app's `res/values/strings.xml` into any number of languages as one batch at half price, see below). | yes |
| **Spend guard** | Every call on the credits is counted in one file; a run that would take the billing cycle past your limit minus a reserve is refused. | — |
| **Servers and tool schemas on demand** | MCP servers you list are not started until a session asks for one with the `use` tool. The schemas of rarely used built-in tools wait behind ToolSearch instead of riding in every request. | no |

Measured on the author's machine: a headless session's first request went from 57 756 to 49 559 tokens with the
tool schemas deferred, and a compaction test kept a control word and an open promise that the summary alone
would have had to carry.

## Install, step by step

Every command below goes into an **ordinary terminal, not an administrator one**. On Windows: press Start, type
`PowerShell`, press Enter (do not choose "Run as administrator"). On macOS or Linux: open Terminal. Copy a block
whole, paste it, press Enter.

**1. Check what you have.** Mods (plugins with a hooks module) are a recent part of Claude Code: this one was built
and tested on Claude Code 2.1.332 in a terminal and on the Claude desktop app that carries Claude Code 2.1.336
(December 2026). An older build does not load a mod's code, so update the Claude desktop app and the `claude`
command first. Node.js must be 18 or newer.

```
claude --version
node --version
```

If `claude` is not found, install Claude Code first (https://claude.com/claude-code); if `node` is not found,
install Node.js LTS (https://nodejs.org).

**2. Get the folder.** If Agent Bridge is already on this machine, the mod is in its folder under
`extras/sidekick`: use that path in step 3 and skip this step. Otherwise download it (this needs `git`;
without it, download the latest release zip from the project's GitHub page and unpack it into your home folder
as `agent-bridge`):

Windows (PowerShell):

```
git clone https://github.com/kostyamat/Antigravity-vs-Claude-Desktop_MCP-Skill.git "$HOME\agent-bridge"
```

macOS / Linux:

```
git clone https://github.com/kostyamat/Antigravity-vs-Claude-Desktop_MCP-Skill.git ~/agent-bridge
```

**3. Install the mod.** Claude Code reads the mod from this folder each time a session starts; it does not copy
it. So leave the folder where it is after installing.

Windows (PowerShell):

```
claude plugin marketplace add "$HOME\agent-bridge\extras\sidekick"
claude plugin install sidekick@sidekick --scope user
```

macOS / Linux:

```
claude plugin marketplace add ~/agent-bridge/extras/sidekick
claude plugin install sidekick@sidekick --scope user
```

Both commands answer with a line that starts with a tick and the word "Successfully".

**4. Put your API key in its file** (needed for the compaction guard, `ask` and `translate`; skip it and the rest
still works). Create a key in the Claude Console (https://platform.claude.com, API keys). Then open the file:

Windows (PowerShell):

```
notepad "$HOME\.claude\anthropic_api_key.txt"
```

Notepad asks whether to create the file: answer Yes, paste the key (it starts with `sk-ant-`) as the only line,
save and close.

macOS / Linux:

```
nano ~/.claude/anthropic_api_key.txt
```

Paste the key as the only line, press Ctrl+O, Enter, Ctrl+X. Then `chmod 600 ~/.claude/anthropic_api_key.txt`.

The key is read at each call and is never printed, logged or stored anywhere else. Do not paste it into a chat
with an agent. To keep it in another file, name that file in the environment variable `ANTHROPIC_KEY_FILE`.

**5. Set your budget** (the numbers are US dollars per billing cycle: the limit, what to keep back, and the day
of the month your cycle starts):

Windows (PowerShell):

```
node "$HOME\agent-bridge\extras\sidekick\tools\spend.js" --limit 50 --reserve 5 --cycle-day 1
```

macOS / Linux:

```
node ~/agent-bridge/extras/sidekick/tools/spend.js --limit 50 --reserve 5 --cycle-day 1
```

**6. Restart Claude.** Close the Claude desktop app completely and open it again (or start a new `claude` session
in a terminal). A session that was already open keeps running without the mod until it is restarted.

**7. Check that it works.** In a new session ask: `Which tools whose name starts with mcp__sidekick do you have?`
It should name `mcp__sidekick__ask`, `mcp__sidekick__translate` and `mcp__sidekick__use`. In a terminal,
`claude plugin list` shows `sidekick@sidekick` as enabled.

**To switch the ledger on in a project**, create the folder `.agents/ledger` inside that project and start a new
session there: the tools `ledger_add`, `ledger_find`, `ledger_close`, `ledger_inbox`, `ledger_accept` and
`ledger_reject` appear (as `mcp__sidekick__ledger_add` and so on).

**To update:** in the folder from step 2 run `git pull` (or unpack a newer release over it) and restart Claude.

**To remove it:**

```
claude plugin uninstall sidekick@sidekick --scope user
```

Without a key the mod still loads: the ledger, the focus section and the on-demand lists work, the compaction
guard saves nothing, and `ask` / `translate` answer that there is no key.

## The budget

Run the same `spend.js` with no options to see what was spent today and in this cycle, and what is left:

```
node "$HOME\agent-bridge\extras\sidekick\tools\spend.js"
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

In a terminal opened in the mod's folder:

```
claude plugin validate .
claude plugin test .
node tools/test_guard.js
node tools/test_spend.js
node tools/test_prices.js
node tools/test_translate.js
node tools/test_logdigest.js
```

## Translating an Android app

`tools/translate-android.js` translates `res/values/strings.xml` into as many languages as you name, and writes
`res/values-<qualifier>/strings.xml` for each. Ask the session ("translate this app's strings into uk, de, pl with a
proofreading pass"), or run it yourself in an ordinary terminal from the mod's folder:

```
node tools/translate-android.js --to uk,de,pt-rBR --proof path/to/res/values/strings.xml
```

That is a dry run: it prints how many strings and what it would cost. Add `--go` to start. The work goes as one
Message Batch, at half the price; the answer comes minutes to hours later, so the command prints a job id and you
collect it with `node tools/translate-android.js --collect <job>` (add `--no-wait` to the first command if you do
not want it to wait). `--direct` sends a small job at once at the full price.

* **The translator's standing rules:** the shortest wording a native speaker expects on a button; names people say
  in English (Bluetooth, USB, your product) stay in English; in a wordy language, the abbreviations its speakers
  really use. Placeholders (`%1$s`), tags and escapes are kept, plurals get the forms the language needs.
* **`--proof`** adds a second pass: a proofreader with the same rules corrects what is wrong or too long.
* **`--glossary file.json`**: `{ "keep": ["MyApp"], "terms": { "track": "a song, not a path" }, "de": { "Save": "Sichern" } }`.
* Only strings a language lacks are sent; what is already translated stays (`--overwrite` translates all again).
  A translation that lost a placeholder is not written and is listed, and Android shows the default string there.
