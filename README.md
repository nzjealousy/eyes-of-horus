# Eyes of Horus

A Claude Code mod that dresses the desktop app and the terminal in gold and obsidian, and shows what Claude and its agents are doing as Egyptian gods at work.

![A realistic ASCII eye on shaded skin, with a heavy kohl line and the Eye of Horus markings, glancing around and blinking](docs/img/eye.svg)

The pictures in this README are drawn by the mod's own drawing code from made-up sample data (see [Develop](#develop)). They are not screenshots.

## What you get

### The eye

A realistic ASCII eye sits centred under the latest reply: a photo-like crop of skin drawn in shaded text, with a heavy kohl line and wing, lashes, a feathered brow, and the teardrop and spiral of the Eye of Horus. It glances around, blinks, follows the pointer while the pointer is over it, and narrows while a tool runs. In the desktop app it leaves the old reply when a new turn starts and moves down under each new text Claude writes. With voice-over on (`/voiceover on`), an orb with subtitles reads replies aloud.

### The dashboard band

A band above the prompt holds one row of figures, a progress bar for the [orchestrator](#the-agents-and-the-orchestrator), and a heartbeat trace that speeds up while Claude works.

- On the left of the row: cost, tokens, agent time and turns.
- On the right: how full the context is, measured against the point where Claude Code compacts, and how much of your plan's 5 hour and 7 day limits is used. The limits do not show without a subscription.
- From 70% context a Compact button appears between turns. It runs Claude Code's own `/compact`. In the terminal, click it where clicks are reported, or focus the band with ctrl+x tab, move to the button with Tab and press Enter.
- A narrow window drops figures one by one, the context percent last.

### The Gods pane

![The Gods pane: cost, tokens and a ticking session clock, two running agent cards and one finished card](docs/img/gods-pane.svg)

A side pane with a card for each agent. The plugin's own five agents are drawn as their gods; any other agent is a worker whose tool depends on its type. Each card shows the task, the god and model, a ticking clock, the agent's own step bar and its token count. Running and Finished groups fold on their own. `/clear` empties the cards, the log and the counts.

![Every god and worker trade in its work pose: Ra, Anubis, Horus, Thoth, Bastet, and workers with a hammer, torch, scroll, basket and brush](docs/img/sprites.svg)

### Activity

What Claude did for each thing you asked, at the bottom of the Gods pane, newest first:

- the top line says what Claude is doing at the moment, with a clock, or that it is waiting for you;
- each request is headed by your own words, how long it took, and a mark: ● still working, ✓ answered, ✗ stopped or failed before an answer. Work Claude did without a message from you is headed Background update;
- press a request to open or close it. The newest starts open. Inside are the steps in plain words, oldest first, then the first line of the answer after a ↳. Only a step that is running (●) or failed (✗) has a mark;
- a closed request with agents, more than five steps or a failed step has a line under it that counts them;
- the same step several times in a row is one line, such as "Read 4 files";
- All shows your requests with each agent on one line and its step count. Main leaves the agents out, Agents lists every agent's steps, and Tools lists every tool call, Claude's own bookkeeping included;
- Stop turn on the top line and Stop on each running agent's row each need two clicks: the first turns the button into "Sure?", the second stops, and it resets after 3 seconds;
- clicking an agent's row opens its chamber in the Temple.

It holds the newest 400 entries; the pane scrolls. Scroll into the list and what you read stays put: newer requests wait, the list says "New activity above", and they come in when you scroll back up to the Activity title.

When an agent finishes or fails, a short toast says so.

### The Temple

![The Temple hall: idle gods and workers on stone floors under a frieze, one agent celebrating its finished task](docs/img/temple-hall.svg)

A second pane, opened with `/temple` or the ↗ on a Gods card. Idle gods and workers stand in a columned hall; an agent that just finished celebrates there for a few seconds.

![Two chambers: Anubis at work on "Refactor the parser" and an Explore worker with a torch, each with its bar, clock and last actions](docs/img/temple-chamber.svg)

Each working agent gets a chamber: its animated figure, progress bar, running clock, token count and its last few actions. The ↗ on a chamber opens the focus view: that one agent, its longer action list, the start of its final report once it ends, and Back, Transcript (terminal only) and a two-click Stop.

### Animations

Figures walk, work, breathe, blink and celebrate, each in its own rhythm. The animations ignore the operating system's reduced-motion setting on purpose, so they play even with system animations turned off. `/horus-motion off` turns them off for the mod; `/horus-motion on` turns them back on.

## The agents and the orchestrator

The plugin ships five agents. Claude can call them like any other agent, and the orchestrator picks between them by what makes a task hard.

| God | Agent type | Model and effort | Used for |
| --- | --- | --- | --- |
| Ra | `eyes-of-horus:ra` | Fable, high | The hardest logic, bugs Anubis could not solve, complex animation; design only when you ask |
| Anubis | `eyes-of-horus:anubis` | Opus, xhigh | Unfamiliar or messy code, bugs with no known cause |
| Horus | `eyes-of-horus:horus` | Opus, high | A clear approach that needs careful execution: invariants, many edge cases |
| Thoth | `eyes-of-horus:thoth` | Opus, medium | Standard features, fixes with a known cause |
| Bastet | `eyes-of-horus:bastet` | Opus, low | Mechanical edits, config, running builds and tests |

`/eyes-of-horus:horus-flow <task>` starts the orchestrator. The main session plans the task and waits for your approval if your rules ask for it. It then briefs the agents, reads each diff, re-runs the tests and reports back. It sends a task back at most twice before it changes the plan or asks you.

Two tools feed the progress bars:

| Tool | Called by | What it sets |
| --- | --- | --- |
| `mcp__eyes-of-horus__progress` | the main session | The band's progress bar: title, phase, how many tasks are done, and the list of tasks with the god assigned to each. |
| `mcp__eyes-of-horus__step` | a working agent | The step bar on that agent's own card: steps done, total and a short note. |

## Install the mod only

From a shell:

```
claude plugin marketplace add nzjealousy/eyes-of-horus
claude plugin install eyes-of-horus@eyes-of-horus
```

Then run `/reload-plugins` in a session (or start a new one) and `/horus-doctor` to check it.

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `nzjealousy/eyes-of-horus`, then add the `eyes-of-horus` plugin.

## Install the whole kit

`horus-kit` installs the mod, with its agents and orchestrator, and adds a setup command:

```
claude plugin marketplace add nzjealousy/eyes-of-horus
claude plugin install horus-kit@eyes-of-horus
```

Then run `/reload-plugins` and `/horus-kit:setup`. The setup:

1. checks that `eyes-of-horus` is installed and prints the install commands if it is not (it runs none);
2. copies a notes-vault memory (an ICARUS index, global rules, agent notes and a project template) into a folder you choose;
3. offers to append matching working rules to `~/.claude/CLAUDE.md`.

It asks before every write, skips existing files unless you say otherwise, and never installs plugins or changes settings itself.

## Updating

Refresh the marketplace, update the plugin, then restart Claude Code (the update applies on restart):

```
claude plugin marketplace update eyes-of-horus
claude plugin update eyes-of-horus@eyes-of-horus
```

Installed through `horus-kit`? The same two commands update the mod, and `claude plugin update horus-kit@eyes-of-horus` updates the kit. In the desktop app, open Plugins and update `eyes-of-horus` there, or remove and add it again. `claude plugin list` shows the installed version.

### Upgrading from 0.2.x

- The gods are now the plugin's own agents. The previously bundled workflow plugins are no longer needed, and you can uninstall them if nothing else of yours uses them.
- Agents from other plugins are drawn as ordinary workers.
- The level buttons on the dashboard band are gone.

## Commands

| Command | What it does |
| --- | --- |
| `/eyes-of-horus:horus-flow <task>` | Plans a task, delegates it to the five god agents and checks their work. |
| `/voiceover [on\|off\|test]` | Voice-over on or off, or speak one test line. |
| `/horus-eye` | Says what the eye is doing, the size the plugin asked for (region, frame, `/horus-fit` percent) and the last drawing fault, if any. Paste it into a bug report. |
| `/horus-doctor` | One line per part: surfaces, panes, motion, stored counts, and whether a plugin can call TaskStop (a harmless probe). |
| `/temple` | Opens the Temple pane. |
| `/horus-motion [on\|off]` | The mod's animations on or off; no argument toggles. On by default. |
| `/horus-fit [0-40]` | Percent of the eye's width to leave free. 0 (the default) is full size. If the eye's rows wrap onto a second line in your desktop font, try `/horus-fit 20`. Saved across sessions. |
| `/horus-kit:setup` | The kit's guided setup (horus-kit only). |

## Limits

- The desktop sidebar can only be tinted, and the prompt box cannot be replaced.
- The desktop app has no transcript view a plugin can open, so Transcript in the Temple works in the terminal only.
- A single running tool call cannot be stopped on its own; Stop turn stops the whole turn.
- Voice-over needs a system speech synthesizer; without one it shows subtitles only.
- The eye follows the pointer only while the pointer is over it.
- On some desktop fonts the eye's rows are wider than the app expects and wrap; `/horus-fit 20` leaves a fifth of the width free (see Commands).
- If you change the auto-compact window in the middle of a session, the context percent follows after the next compaction, model change or new session.
- Animations ignore the system reduced-motion setting by design; use `/horus-motion off`.
- Tested on desktop app 4.23118 with engine 2.1.317. Since then the mod also tries the newer `$.theme.set` backdrop call first (engine 2.1.319 removed `$.ui.backdrop`); the Temple and the always-on animations have not yet been checked in the real app.

## Privacy and safety

- No network calls and no shell commands.
- It reads no files.
- It runs one command, Claude Code's own `/compact`, and only when you press Compact.
- Log labels are cleaned of control characters, and credentials (`token=`, `Bearer ...`, `user:pass@`) are masked. For a shell command the log keeps its description, never the command.
- The log for a session is saved in the app's plugin store: the newest 100 entries, for the last 5 sessions, so `claude --resume` brings it back.
- Each of the plugin's own five agents (`eyes-of-horus:ra`, `:anubis`, `:horus`, `:thoth` and `:bastet`) gets a short line added to its prompt asking for terse answers and step reports. Other agents' prompts are left alone.

## Develop

From the folder that holds this repo (named `eyes-of-horus`):

```
claude plugin test eyes-of-horus
claude plugin validate eyes-of-horus
```

The README pictures come from `docs/make-previews.mjs`, which imports the real drawing code with a stand-in for the engine module. From the repo root, with [Deno](https://deno.com):

```
deno run --config docs/previews.json --sloppy-imports --allow-read --allow-write=docs/img docs/make-previews.mjs
```

It writes the SVGs to `docs/img/`. The sample data in it is made up.

## License

MIT
