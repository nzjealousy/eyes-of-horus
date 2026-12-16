# horus-kit

Installs the [eyes-of-horus](../README.md) mod and adds a guided setup for the notes and rules that go with it.

The mod brings its own five agents (ra, anubis, horus, thoth, bastet) and the `/eyes-of-horus:horus-flow` orchestrator, so the kit needs no other plugin.

`/horus-kit:setup` checks that the mod is installed, copies a notes-vault memory (an ICARUS index, global rules, agent notes and a project template) into a folder you pick, and offers to append the matching rules to `~/.claude/CLAUDE.md`. It asks before every write and never installs anything itself.

## Install

```
claude plugin marketplace add nzjealousy/eyes-of-horus
claude plugin install horus-kit@eyes-of-horus
```

Then run `/reload-plugins` and `/horus-kit:setup`.
