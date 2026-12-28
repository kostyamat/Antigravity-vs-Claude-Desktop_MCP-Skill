[English](README.md) | [Українська](README.uk.md) | [Русский](README.ru.md)

# sidekick: a mod for long Claude Code sessions

A Claude Code session that works for hours loses things and wastes things. It loses what you told it when its
conversation is compacted. It wastes its subscription quota on reading logs and translating files, work a cheap
model does as well. `sidekick` is a Claude Code mod (a plugin with a hooks module) that takes care of both.
It does not need the Agent Bridge board: it works in any Claude Code session.

## What it does

| Part | What happens | Needs API credits |
| --- | --- | --- |
| **Compaction guard** | Before the conversation is compacted, a cheap model reads all of it and writes your decisions (in your words), the session's promises, the next step and the open questions into a ledger file. The first prompt after the compaction carries the open items back. A compaction is never blocked: without a key or a budget it happens as usual. | yes |
| **Ledger and focus** | In a project that has the folder `.agents/ledger/`, the session gets tools to record, find and close decisions, to-dos and promises, and a short section in its system prompt with what is open and what is next. Beside your messages it adds little: who waits on the session and your open orders of the day go in whole once (and after a compaction), then only what is new, changed or closed; and at most three ledger entries whose key words your message touches. `ledger_find` answers with the best five, each cut to 400 characters; `id` gives an entry whole. | no |
| **Side work** | Two tools the session uses instead of its own quota: `ask` (a short question over a file or a picture: a screenshot is looked at by the cheap model, not by the session; big reads go to an Antigravity helper first when you have one) and `translate` (text files into another language, code blocks left alone; and an Android app's `res/values/strings.xml` into any number of languages as one batch at half price, see below). | yes |
| **Lines waiting on you** | For a lead session. Turned on per project by an empty file `.agents/ledger/WAITS`. A message from another session (or a board question or blocked note addressed to you) is judged by a cheap model: does the sender now wait on you for an approval, an install or a stand slot, an answer or a decision, a translation or a build input? A wait becomes a ledger entry; your reply to that sender is judged again and closes what it answers (a board reply closes the wait on that message at once). The focus section shows what waits, the longest first, anything over 30 minutes marked overdue. | yes |
| **Spend guard** | Every call on the credits is counted in one file; a run that would take the billing cycle past your limit minus a reserve is refused. | — |
| **Servers and tool schemas on demand** | MCP servers you list are not started until a session asks for one with the `use` tool. The schemas of rarely used built-in tools wait behind ToolSearch instead of riding in every request. | no |

Measured on the author's machine: a headless session's first request went from 57 756 to 49 559 tokens with the
tool schemas deferred, and a compaction test kept a control word and an open promise that the summary alone
would have had to carry.

## Install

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

**2. Download and install.** One command: it downloads the mod's package from this project's Releases page,
unpacks it into the folder `sidekick` in your home folder and starts the installer. The installer checks your
versions, installs the mod into Claude Code, asks for your API key and for your budget, and says what it did.

Windows (PowerShell):

```
Invoke-WebRequest https://github.com/kostyamat/Antigravity-vs-Claude-Desktop_MCP-Skill/releases/download/sidekick-v0.1.1/sidekick-v0.1.1.zip -OutFile "$HOME\sidekick.zip"; Expand-Archive "$HOME\sidekick.zip" "$HOME" -Force; node "$HOME\sidekick\install.js"
```

macOS / Linux:

```
curl -L https://github.com/kostyamat/Antigravity-vs-Claude-Desktop_MCP-Skill/releases/download/sidekick-v0.1.1/sidekick-v0.1.1.zip -o ~/sidekick.zip && unzip -o ~/sidekick.zip -d ~ && node ~/sidekick/install.js
```

If Agent Bridge is already on this machine, you have the mod: it is in the bridge's folder under
`extras/sidekick`. Download nothing and run `node install.js` in that folder instead.

What it asks:

* **The API key** (needed for the compaction guard, `ask` and `translate`; press Enter to skip it and the rest
  still works). Create a key in the Claude Console (https://platform.claude.com, API keys), copy it, paste it into
  the terminal and press Enter. Nothing appears as you paste: that is intended. The key goes into the file
  `.claude/anthropic_api_key.txt` in your home folder and nowhere else; it is never printed or logged. Do not paste
  it into a chat with an agent.
* **The budget**, three numbers: the most these tools may spend of your credits in one billing cycle (US dollars),
  how much of that to keep back, and the day of the month your cycle starts. Enter keeps the number in brackets.

Claude Code reads the mod from this folder each time a session starts; it does not copy it. So leave the folder
where it is after installing.

**3. Restart Claude.** Close the Claude desktop app completely and open it again (or start a new `claude` session
in a terminal). A session that was already open keeps running without the mod until it is restarted.

**4. Check that it works.** In a new session ask: `Which tools whose name starts with mcp__sidekick do you have?`
It should name `mcp__sidekick__ask`, `mcp__sidekick__translate` and `mcp__sidekick__use`. In a terminal,
`node "$HOME\sidekick\install.js" --check` (macOS / Linux: `node ~/sidekick/install.js --check`) changes nothing
and says what is installed and what is missing.

**To switch the ledger on in a project**, create the folder `.agents/ledger` inside that project and start a new
session there: the tools `ledger_add`, `ledger_find`, `ledger_close`, `ledger_inbox`, `ledger_accept` and
`ledger_reject` appear (as `mcp__sidekick__ledger_add` and so on).

**To update:** run the command of step 2 from the newest version of this page (it unpacks over the old folder;
your key, budget and ledgers are kept elsewhere and stay), then restart Claude.

**To remove it:** `node "$HOME\sidekick\install.js" --remove` (macOS / Linux: `node ~/sidekick/install.js --remove`). Your key file, budget and ledgers stay.

Without a key the mod still loads: the ledger, the focus section and the on-demand lists work, the compaction
guard saves nothing, and `ask` / `translate` answer that there is no key.

### The installer's options, and the same by hand

Added after `install.js`: `--yes` asks nothing (the mod is installed, the key and the budget are
left as they are); `--limit 50 --reserve 5 --cycle-day 1` sets the budget without questions; `--check`;
`--remove`.

The installer runs nothing you could not run yourself:

```
claude plugin marketplace add "<the mod's folder>"
claude plugin install sidekick@sidekick --scope user
node "<the mod's folder>/tools/spend.js" --limit 50 --reserve 5 --cycle-day 1
```

and the key is one line in the file `.claude/anthropic_api_key.txt` in your home folder (on macOS / Linux also
`chmod 600` on it). To keep the key in another file, name that file in the environment variable
`ANTHROPIC_KEY_FILE`.

## The budget

`--per-day 2` adds a limit for one day (0, the default: none). Past it `ask`, `translate` and the like are refused until
tomorrow; the compaction guard and an approved app translation still run, and count towards the day.

Run the same `spend.js` with no options to see what was spent today and in this cycle, and what is left:

```
node "$HOME\agent-bridge\extras\sidekick\tools\spend.js"
```

The count is of what these tools asked for; the true balance is in the Claude Console. The prices are in
`tools/prices.js`: check them against the current pricing page before you rely on an estimate.

What keeps the bill down: a failed answer (no text, a refusal) is billed too, so it is counted with its reason in the spend report and the same request is refused for 24 hours unless the question, `maxAnswer` or `thinkingOff` changed. `ask` runs on Haiku; another model needs a `why` of at least 20 characters saying why Haiku will not do, or the call is refused. The files of an `ask` are sent as a cached block, so a second question over the same files within five minutes pays a tenth for them. `tools/ledger-triage.js` sends all its requests as one Message Batch on Haiku (half price; `--direct` asks one by one at full price).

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
node tools/test_install.js
node tools/test_guard.js
node tools/test_spend.js
node tools/test_prices.js
node tools/test_translate.js
node tools/test_logdigest.js
node tools/test_waits.js
```

## Translating an Android app

**Only with the lead's approval, in one batch.** `--go` (and the `translate` tool with `android: true`) refuses unless the
app's repository holds `.agents/TRANSLATE_APPROVED` (the versionName and the lead's ledger id; only the lead writes it).
One approval covers every string file of the app (`strings.xml`, `strings_more.xml`, ...: name them all in one command), each
file once; it lasts 12 hours from its first use and is then deleted, so the next batch needs a new approval. A dry run needs none.
A request that was cut or answered in non-JSON is asked again directly in small parts; what still fails is listed by language. Until then a session
writes en / uk / ru itself. `node tools/spend.js` shows what each tool spent, day by day.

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
