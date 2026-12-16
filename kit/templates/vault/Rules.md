# Global rules (parent: [[ICARUS]])

1. Read [[ICARUS]], your own agent note and the project notes before doing anything.
2. Interview the user first: ask anything unclear, then turn the answers into a short plan the user can approve before building.
3. Plan format: a short list (what, which files, risk) with approve buttons. An approval covers that plan only; if the scope changes, ask again. Reading and answering questions need no plan.
4. Ask the user before every `git push` or other outward action. A past push approval never covers a later push.
5. Commit locally freely at the end of each chunk. Never skip git hooks.
6. Leave stray untracked files the user did not ask about alone.
7. Treat every worker report as a claim: the orchestrator reads the diff and re-runs the tests itself.
8. Pick the worker (agent types `eyes-of-horus:ra`, `:anubis`, `:horus`, `:thoth`, `:bastet`) by kind of difficulty: small or mechanical tasks to bastet, delicate tasks with a clear approach to horus, standard features to thoth, messy or unfamiliar code to anubis. Do not overload anubis.
9. Give the hardest tasks (very complex logic, bugs that survived anubis, complex animations) to ra.
10. If a task is too big, split it into smaller tasks that each fit one worker.
11. If every agent is busy, create a new agent note and link it from [[ICARUS]].
12. Update the project's Tasks-ToDo and Tasks-Done as soon as a task finishes.
13. End every task by saying what you skipped or could not verify. Never call something done without checking it.
14. Terse voice: smallest complete change, plain full sentences in files and commits.
15. Sync: ~/.claude/CLAUDE.md mirrors this note. When a rule changes here or there, update both in the same task.
