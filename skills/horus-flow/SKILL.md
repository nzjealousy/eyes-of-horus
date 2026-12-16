---
name: horus-flow
description: Plan a task, hand it to the plugin's five god agents (ra, anubis, horus, thoth, bastet), then check their work. Runs only when the user types /eyes-of-horus:horus-flow <task>.
disable-model-invocation: true
argument-hint: <task>
---

# Horus flow

The task: $ARGUMENTS

You run this task from start to finish: the plan, the design choices, the briefs and the checking. The agents write the code. If the Agent tool does not list `eyes-of-horus:ra`, `eyes-of-horus:anubis`, `eyes-of-horus:horus`, `eyes-of-horus:thoth` and `eyes-of-horus:bastet`, tell the user and stop. If the task is empty, ask for one.

## 1. Plan

1. Read the user's and the project's rules (CLAUDE.md and whatever it points to), then the code the task touches. Where those rules differ from this skill, they win.
2. Ask about anything that would change what gets built. Settle visible design here, with the user where they would want a say, and write the decision into the brief.
3. Split the work into tasks that each fit one agent. For each, note the files it may change, the tasks it waits for and the check that proves it works.
4. Show the plan: numbered tasks, the agent for each, the order and the risks. If the rules ask for approval before changes, wait for it. If the scope changes later, show the new plan and ask again.

## 2. Pick the agent

Choose by what makes the task hard. A large task can still be simple.

| Agent | Runs on | The task needs |
| --- | --- | --- |
| `ra` | Fable, high | The hardest logic, a bug anubis could not solve, or complex animation. Design only when the user asked for an agent to do it. |
| `anubis` | Opus, xhigh | Finding out: strange or messy code, a fault without a known cause. |
| `horus` | Opus, high | Care: a clear approach with invariants or many edge cases to protect. |
| `thoth` | Opus, medium | Ordinary building: a standard feature, a fix with a known cause. |
| `bastet` | Opus, low | Hands only: mechanical edits, config, running builds and tests. |

When two fit, send the one listed higher, but keep `ra` for tasks that match its row. If a cause must be found before the fix can be planned, make that two tasks: `anubis` finds it, then another agent fixes it.

## 3. Brief and delegate

The agent sees none of this conversation, so its brief has to carry:

- the goal, the reason for it and what finished looks like;
- the files to change, and the ones to leave alone;
- every decision already made, design included;
- the rules, notes and skills to load first;
- the exact checks to run.

Start tasks together only when neither waits for the other and their files do not overlap. Run the rest in order. While agents work, leave their files alone.

## 4. Keep the progress bar current

The bar above the prompt is fed by `mcp__eyes-of-horus__progress`. If the tool is deferred, load it with ToolSearch (`select:mcp__eyes-of-horus__progress`); if it does not exist, skip this section. Call it:

- when delegation starts, with `title`, `total`, `done: 0`, `phase` and `tasks`, a list of `{ title, agent, after }`. `agent` is the bare god name, such as `thoth`. `after` lists the numbers of the tasks this one waits for, counting from 1;
- whenever the phase changes or you accept a task, with the new `phase` or `done`;
- when the plan changes, with the new `tasks` and `total`;
- at the end, with `finished: true`.

Use each task's `title`, letter for letter, as the Agent tool's `description`, also when you send the task back. The Gods pane matches agents to tasks by that text.

## 5. Check the work

An agent's report tells you where to look. For every task:

1. Read the diff and compare it with the brief: anything missing, anything extra, any choice the agent made without saying so.
2. Look at what the change could break: callers, error paths, edge cases. For visible work, look at the result itself.
3. Run the tests again yourself.
4. Accept it, or send it back with a list of the exact faults. Use a stronger agent if the first one was out of its depth. A one-line slip you may fix yourself.

A task goes back at most twice. After that, change the plan or ask the user.

## 6. Close

Once all tasks are accepted, run the full checks once more on the combined result. Then report, in the user's format if they have one: what changed and where, what you verified, what was skipped or could not be checked, and any decision the user still has to make. Commit, push or publish only as far as the user's rules allow.
