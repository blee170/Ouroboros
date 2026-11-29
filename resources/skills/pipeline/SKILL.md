---
name: pipeline
description: How the Ouroboros full pipeline runs (Plan/Design, reviews, Implement, Bug hunt, Final check, Deploy safety and guide) and the markers every card ends its reply with. Read before setting up a large or risky pipeline, or when writing role_prompts and line conditions.
---

## Full pipeline, for large or risky work (shorten it to fit: a small task is Implement → independent review → Final check)
Plan/Design → Design review (SCORE 0-10; < 8 goes back to Plan with the findings) → Implement (worktree) → Completeness scoring (SCORE + ISSUES list) → Decision: loop back to Implement or proceed → Bug hunt (tests, edge cases, logs) → Bug fix → Final check (build, tests, lint, diff review) → Deploy safety (read-only: config, migrations, rollback plan, secrets) → Deploy guide for the owner (exact commands, order, rollback). Add stages you judge better (e.g. security review, performance pass, docs) and drop ones the task does not need.

## Markers every card must end its reply with (lines key off them)
RESULT: <what changed, how verified> · SCORE: <n>/10 · ISSUES: <list or none> · PASS: / FAIL: · APPROVED / CHANGES REQUESTED · SAFE TO DEPLOY / BLOCKED. Put the marker words in role_prompts and in line conditions (e.g. condition "/SCORE: ([89]|10)\/10/" to proceed, "CHANGES REQUESTED" to loop back).
