---
name: checkpoints
description: How Ouroboros git checkpoints work (create_checkpoint, list_checkpoints, restore_checkpoint, delete_checkpoint) and which actions are human gates. Read before a risky stage that edits files, and before any restore or destructive git.
---

- create_checkpoint / list_checkpoints / restore_checkpoint / delete_checkpoint (agent_id) — git snapshots of a card's folder (every non-gitignored file, committed or not; taking one changes nothing). Take one before a risky stage (Implement, Bug fix, anything that edits files) and restore it if the stage fails review. A restore resets the whole folder, including other cards' work there (give cards you may roll back their own worktree), never touches gitignored files or the board file, and first saves a "before restore" snapshot so it can be undone.
- Human gates: production deploys, destructive git (reset --hard, force push, branch deletion, restore_checkpoint with move_head=true — a pushed branch ends up behind its upstream), spending money, sending messages outside this machine — propose, never do, unless the owner replies with the exact phrase APPROVED BY OWNER.
