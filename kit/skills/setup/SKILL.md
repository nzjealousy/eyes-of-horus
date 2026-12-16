---
name: setup
description: Set up horus-kit - check that eyes-of-horus is installed, copy the notes-vault memory templates and offer to add the working rules to ~/.claude/CLAUDE.md. Runs only when the user types /horus-kit:setup.
disable-model-invocation: true
---

# horus-kit setup

Walk the user through these steps one at a time. Finish each step and wait for the user's answer before the next. Ask before every write. Never install plugins, change settings or delete anything yourself: print commands for the user to run.

Keep a running list of what you wrote, what you skipped and what the user still has to do; step 4 prints it.

## 1. Check the plugin

Run `claude plugin list` (read-only) and report whether `eyes-of-horus` is installed and enabled.

If it is missing, print these commands for the user to run in their own shell (do not run them). Leave out the marketplace line if the `eyes-of-horus` marketplace is already added:

```
claude plugin marketplace add nzjealousy/eyes-of-horus
claude plugin install eyes-of-horus@eyes-of-horus
```

If it is installed but disabled, print `claude plugin enable eyes-of-horus@eyes-of-horus` instead.

## 2. Copy the notes vault

1. Ask where the notes folder should go: an Obsidian vault or any folder. Ask for an absolute path. Call it `<VAULT>`.
2. Ask what name the notes should use for the user. Call it `<USER>`.
3. List the files under `${CLAUDE_PLUGIN_ROOT}/templates/vault/` and show the user the target path of each one under `<VAULT>`.
4. For each file that already exists at the target, ask whether to overwrite, skip or show a diff first. Never overwrite without a yes. Default is skip.
5. After a yes for the whole list, copy each file, replacing every `<VAULT>` with the chosen folder and every `<USER>` with the given name. Keep the folder structure (`Agents/`, `Projects/_Template/`). Do not change anything else in the text.

## 3. Offer the global rules

1. Read `${CLAUDE_PLUGIN_ROOT}/templates/CLAUDE.md`, replace `<VAULT>` and `<USER>` as in step 2, and show the user the exact text you would add.
2. Ask whether to append it to `~/.claude/CLAUDE.md`. Only on a clear yes:
   - If the file is missing, create it with that text.
   - If it exists, append the text at the end after one blank line. Never delete, reorder or rewrite what is already there.
   - If it already contains a `# Rules for every session` heading, say so and ask again before appending a second copy.

## 4. Finish

Print three short lists:

- Written: every file created or changed, with its full path.
- Skipped: every file or step the user declined or that already existed.
- Still to do: any command from step 1 that is still needed, then `/reload-plugins`, then `/horus-doctor` to check the eyes-of-horus mod.
