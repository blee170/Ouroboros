# Ouroboros

> **이 저장소는 제가 더 편하고 효율적으로 일하려고 만든 개인용 시스템입니다.** 저는 개발자 이력이 없고 전공자도 아닌, 그냥 AI와 대화하며 만드는 바이브 코더입니다. [Symvibe](https://www.symvibe.com/) 웹사이트를 보고 "저런 보드가 Windows에도 있으면 좋겠다"는 생각에서 시작해, Claude Code와 함께 하나씩 붙여 가며 지금의 모양이 됐습니다. 혹시 필요한 분이 있을지 몰라 그대로 공개합니다. 완성도나 지원을 보장하지는 못하지만, 설치해서 바로 쓸 수 있는 상태입니다.
>
> **This is a tool I built for myself, to work faster and with less friction.** I am not a developer by trade and have no CS background; I am a vibe coder who builds by talking to AI. It started when I saw the [Symvibe](https://www.symvibe.com/) website and wanted that kind of board on Windows, and it grew piece by piece with Claude Code. I am publishing it as-is in case someone else finds it useful. No promises of polish or support, but it installs and works today.

**An infinite-canvas cockpit for conducting many AI coding agents at once — on Windows, with your own Claude Code / Codex / Gemini sign-ins.**

Every agent is a card on a board. Cards are real terminals. Lines between cards actually carry work: when one agent finishes, its reply is typed into the next one. A **Conductor** card holds the tools to see the whole board, create cards, draw lines and run a pipeline (plan → review → implement → score → bug hunt → deploy guide) while you watch and decide at the gates.

Ouroboros does not call any model API itself. It launches the CLIs you already pay for (`claude`, `codex`, `gemini`) inside the cards and listens to their lifecycle hooks. Nothing leaves your machine except what those CLIs send to their own providers.

> 한국어 요약은 맨 아래 [한국어 안내](#한국어-안내)에 있습니다.

**New here?** [docs/TUTORIAL.md](docs/TUTORIAL.md) walks you from install to a Conductor running a small pipeline in about an hour. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

---

## Contents

- [Why](#why)
- [Features](#features)
- [How it works](#how-it-works)
  - [Architecture](#architecture)
  - [Cards and status](#cards-and-status)
  - [Lines (handoffs)](#lines-handoffs)
  - [The Conductor and the board MCP server](#the-conductor-and-the-board-mcp-server)
  - [Engines: Claude Code, Codex, Gemini](#engines-claude-code-codex-gemini)
  - [Windows, workspaces and persistence](#windows-workspaces-and-persistence)
- [Install](#install)
- [Daily use](#daily-use) · first hour: [docs/TUTORIAL.md](docs/TUTORIAL.md)
- [Settings](#settings)
- [Security and privacy](#security-and-privacy)
- [Build from source](#build-from-source)
- [Project layout](#project-layout)
- [Development](#development)
- [Release process](#release-process)
- [Limitations and roadmap](#limitations-and-roadmap)
- [Changelog](CHANGELOG.md)
- [License](#license)
- [한국어 안내](#한국어-안내)

---

## Why

Running three or four coding agents in parallel is easy; **knowing what each one is doing, handing results between them and deciding at the right moments is not.** Existing tools (Conductor, Superset, Claude Code desktop, Symvibe, ccanvas…) give each agent a workspace and a diff view, but you still relay results by hand. Ouroboros makes the relay part of the board:

- a **status map** (Working / Needs you / Done) driven by the CLIs' own hooks, not by scraping output;
- **lines that fire**: templates, conditions (`SCORE: 9/10`, `PASS`, `/regex/`), rate limits;
- a **Conductor agent** with an MCP server that exposes the board itself as tools.

It was built as a personal tool for one developer and is shared as-is. See `docs/RESEARCH.md` for the comparison with other tools and the research behind the design.

## Features

| Area | What you get |
|---|---|
| **Cards** | Real PTY terminals (PowerShell / cmd / Git Bash / WSL / any shell) or agent sessions on an infinite canvas with zoom, minimap, Ctrl+1…9 jumps, Ctrl+J *Jump to…* (type, ↑↓, Enter), Ctrl+Shift+N for the next card that needs you. Terminals redraw sharp at every zoom without resizing the program inside; zoomed far out a card shows its last reply in large type; ↓ jumps back to the latest output. |
| **Status** | Starting / Idle / Working / Needs you / Done / Ended per card, with desktop toasts and taskbar flashing when a card needs a human. A CLI's folder-trust question at launch (Claude Code's "Quick safety check", whose first choice is *No, exit*; Grok's y/n) shows as *Needs you* with the keys to press, and the card goes idle by itself once answered. |
| **Announcements** | When the Conductor (or, if you choose, any card) finishes a turn of 10 s or more: a toast with the first line of the reply and/or a spoken "<card> finished, please check the report" — with your own voice engine (Gemini TTS, OpenAI or ElevenLabs key, natural Korean and English, or your own cloned voice through the local Voicebox app) or the offline Windows voices. "Needs you" is spoken too ("failed" when the turn ended in an error), and "all cards have finished" once a run of several cards settles. The reply itself is never read out — long reports are on the canvas. The card you are looking at (selected, window focused) gets no toast or voice, and one card gets at most one toast per 5 s. |
| **Voice input** | Speak to the board from the sidebar composer: the 🎤 button or a global hotkey (default Ctrl+Alt+Space, works with the window hidden) records until you pause, writes the words into the composer (auto-send with a 3-second countdown, or press Send). Speech to text is OpenAI (`gpt-4o-mini-transcribe`, your key) or a **local whisper.cpp server** the app starts from `whisper-server.exe` + a ggml model (large-v3-turbo for Korean; nothing leaves the PC). With local whisper, a **wake phrase** in any language ("우로보로스", "Hey Uro") keeps the mic on: say it alone and wait for the chime, or say it with the prompt. The mic button glows with what it hears (green = counted as speech), and Settings → Voice input → Wake phrase → *Test* shows what the recogniser wrote and adds that spelling with one click; spellings are separated by commas, so `hey ouro, Hey Aro, 헤이 우로` all wake it (a comma inside the phrase itself splits it too). Claude cards also take Claude Code's own dictation: `/voice` (hold Space) or `/voice tap`, Korean included, free with a claude.ai sign-in. |
| **Lines** | Drag port to port. Auto (fires on the source's finished reply) or manual (▶). Template with `{{last_assistant_message}}`, `{{source_title}}`, … Condition as substring or `/regex/`. 8 s cooldown, max 6 fires / 5 min per line. A line flashes when it fires and glows while the card it feeds is working on that handoff. |
| **Conductor** | A card with the board MCP server: `list_agents`, `read_output`, `send_prompt`, `create_agent`, `remove_agent`, `wait_for_agents`, `connect_agents` / `fire_handoff` / `remove_handoff`, `set_note`, `tidy_board`, `get_changes`, `create_checkpoint` / `restore_checkpoint`, `task_create` / `task_claim` / `task_update` / `task_list`, `set_board_tools`, `list_roles`, `browser_*`. Ships with an operating procedure (intake → setup → run → report), a default pipeline and human gates (`APPROVED BY OWNER`). |
| **Obsidian** | Settings → *Obsidian* mirrors the open project into your vault under `Ouroboros/<project>/`: a note per task (state, owner, links to parent and dependencies), the morning reports, the board as a canvas and a Bases table. One-way; files you edit there are kept. |
| **Engines** | Each agent card runs **Claude Code** (default), **OpenAI Codex CLI**, **Gemini CLI** or **Grok Build** (xAI). Same status, lines, reports and board tools for all four. |
| **Team leads** | `create_agent board_tools=true` / `set_board_tools` give a worker the same tools so it runs its own sub-cards. |
| **Reports** | Every card the Conductor creates gets an automatic report line back; "needs input" notices are relayed too. |
| **One card per role** | `create_agent` with a title that already exists reuses that card when it is idle or done and replaces it when it has ended, so a Conductor that asks for its "Brief writer" every round does not pile up copies. |
| **Build board** | Scans a root folder and your Claude Code history and generates Conductor + Implementer / Tester / Reviewer / Ops cards, lines and a pipeline note. Below the four roles it lists **specialists**: every agent file in your `~/.claude/agents` and the project's `.claude/agents`, plus the [Agency roster](https://github.com/msitarzewski/agency-agents) (MIT; *Get the Agency roster* clones it into the app's data folder, nothing is written to `~/.claude`). Tick roles by hand or pick a **runbook** (Startup MVP, Enterprise feature, Marketing campaign, Incident response): its always-on groups come ticked, the optional ones are a checkbox each. Each specialist becomes a Claude card whose extra system prompt is the file's persona plus a short board footer (how work arrives, the `RESULT:` marker, what needs approval), with a report line to the Conductor. |
| **Specialist roles** | The same library from the Inspector (*Specialist* select on any agent card) and from a Conductor: `list_roles` lists ids, names and divisions, `create_agent role=<id>` gives a new card that persona (`role_prompt` is appended after it). Role files are read when the card is made, so later catalog updates do not change running cards. |
| **Changes** | `+n −m` badge per card (uncommitted git changes in its folder or worktree), per-file diff, revert, "ask the card to review its diff". |
| **Task ledger** | The plan as a list of tasks (`T1`, `T2`…: title, state *todo / doing / blocked / done / dropped*, owner card, parent, dependencies, reason, result) kept by the app in the board file, not in a note the Conductor overwrites. The Conductor and team leads manage it with `task_create` / `task_claim` / `task_update` / `task_list`; the rules are code: *done* needs a `result`, *blocked* needs a `reason`, a claim is refused while a dependency is not done or another live card owns the task, cycles are refused, and a card that ends (or is closed) for good gives its *doing* tasks back to *todo* with the reason. You see and edit the same list in the **Tasks** tab of the right panel (add a task, change a state, mark done with a result, jump to the owner card); a task blocked on you shows what it needs in plain words (`owner_action`): *Approve* / *Not now* when a card can do it once you say yes, or numbered steps, text to *Copy*, how to check it, and *Done, I did it* when only you can (production, money, accounts, secrets), and the card is messaged with your answer; the status bar shows *n doing · m need you*; a card that owns a task shows it under its sidebar row; the morning report puts blocked tasks under *Waiting on you* and lists the rest. **Import tickets** in that tab (or the Conductor's `task_import_tickets`) turns the files the `/to-tickets` skill writes under `.scratch/<feature>/issues/` into tasks with their blocking edges as dependencies: one way, importing again updates instead of duplicating, and anything in a "Blocked by" line it could not read for certain comes back as a warning. |
| **Board mail** | Cards message each other with `send_message` / `check_inbox` / `ack` (every agent card has them). You and the Conductor reach any card; a worker reaches its parent, the Conductor and cards on a handoff line with it. A working Claude card gets mail without being interrupted (it rides on its hook replies; at the end of a turn the turn continues with the mail); an idle Claude card is woken through Claude Code's own inbox (prompts and handoffs for a Claude card go there too, not into its terminal); a Codex/Gemini card gets a typed nudge to check its inbox. Agents answering agents stop after 8 messages in a thread or 12 between two cards in 10 minutes without a word from you. Each message says whose words it is, so a card does not take another card's message for your approval. The Inspector shows a card's thread with a box to write to it, a card header shows ✉ n, and the morning report counts the mail and lists unhandled escalations. Kept per project in the app data folder, a week at most. |
| **Ask the owner** | Any agent card can ask you a question with `ask_owner` (2–4 answers, or Approve / Deny). It waits in Today's *Needs you* and on the phone with a button per answer and a note box; a notification fires at most once a minute per card. Answer within 45 seconds and the card's call returns it; later, the card gets a board message from you headed `[owner decision D<n>]`. A Claude card runs the call in the background instead: it keeps working and your answer comes back as the call's result whenever you give it (as a board message if the card does not take it within 45 seconds). During an autonomous run the question waits for the morning report. One open question per card, 24 hours at most, kept in memory. |
| **What a card is doing** | A Claude card's header shows its current step (the description of the command it runs, the file it edits, the page host it reads) and its conversation's title as its topic, also in the Roster and Today. Taken from its hooks and its transcript's title line; nothing is asked of the agent. Not for Codex/Gemini cards. |
| **Card activity** | What a Claude card did, in the Inspector, from the same hooks: **Last turn** steps through the file edits of its last turns one diff at a time (Prev/Next, ← →) and follows the card while it works; **Subagents** lists the running and the finished ones (the card's header shows a chip with the count while one runs); **Files touched** lists what it read and wrote, with git's status. In memory while the app runs, with fixed limits. Not for Codex/Gemini/Grok cards. |
| **Stall watchdog** | Outside an autonomous run, a card that is *Working* with no hook event for 15 min (three times as long inside a tool call, so a long build or test is left alone), or that has waited on a person for 15 min, is reported to the Conductor it reports to (its parent, or a Conductor its auto line feeds): `[card stalled] <title>: Working with no activity for 15 min (tool: Bash). It owns T3. …` with what to do (read it, nudge it, or kill it and dispatch again). A quiet card is reported again every period; the third report since the card last finished a turn, or any report for a card with no Conductor, is also a desktop notification. Terminal and command cards (no hooks) and failed turns are never reported. *Settings → Announcements → Stall alert* sets the minutes (0 = off); Autonomous mode keeps its own nudge-then-park rule. |
| **Routines** | A saved prompt for one card, in the **Routines** tab of the right panel: a name, the card it goes to, the prompt, and when it runs: *button only* (▶ sends it now: the prompt you type every day, one click away), *every day*, *weekdays* or *once a week* at a time of this PC's clock, or *every n hours*. **+ CLI update watch** adds a weekly routine that looks at the installed agent CLIs first and writes to its card only when one was updated, with the version changes, the compatibility check and the Claude Code changelog lines that matter. It is sent as if you typed it into the composer (a Claude card's inbox, else typed into its terminal), so everything that follows a prompt follows a routine too: report lines, the task ledger, the Obsidian / Notion export, a Discord post. Schedules run only while Ouroboros is open; a time missed while it was closed shows as *missed* and is not run late. The card is found by its id, else by its title when exactly one agent card has it (a role card replaced under the same name). Each row shows the next time and the last run; Today shows the next routine. Kept per project in the app's data folder (`%APPDATA%\Ouroboros\routines\`), not in the board file, so a card cannot change what runs on a timer; 50 per project. |
| **Checkpoints** | Git snapshots of a card's folder (every non-gitignored file, committed or not; taking one changes nothing on disk), from the Inspector or the Conductor's `create_checkpoint` before a risky stage. Restore puts the files back and saves a "before restore" snapshot first, so it can be undone. |
| **Context meter** | Claude cards show how full their context window is (read from the session transcript); orange past 70 %. |
| **Usage** | What each plan has used of its limits and when they reset, per engine, from the title bar (the pulse icon) or the status-bar chip (*Claude 5h 42% · 7d 61%*, orange from 90 %). **Claude Code**: the 5-hour window, the weekly window and any per-model weekly bucket (Sonnet, Opus, a model-scoped one such as Fable), exact and token-free — every Claude card gets a `statusLine` command that forwards Claude Code's own status JSON to the app on each API response (so a card of yours with its own status line shows none inside Ouroboros); while no card has reported for 30 min the app asks the same claude.ai endpoint `/usage` reads, with the sign-in Claude Code stored, at most every 5 min, backing off 30 min on a rate limit and never refreshing the token. **Codex CLI**: the 5-hour and weekly limits and plan from the last request's rollout on this machine (`~/.codex/sessions`), with the time it is as of. **Gemini CLI**: tokens of the last 7 days on this machine (quota is only in its `/stats`). Every number says where it came from and how old it is; API-key sign-ins, a missing CLI or a rate-limited endpoint are said in words. See `docs/RESEARCH.md` §12. |
| **Browser cards** | Chromium inside the canvas with a shared persistent profile; agents drive it via `browser_*` tools; ★ Chrome/Edge bookmarks; ↗ to the system browser. Briefs (a claude.ai artifact from any card, any URL in a Conductor reply) open in a "📄 Briefs" card on the canvas, also when the writer posted the link in an earlier turn; the 📄 button on the Conductor card and on the card that published it reopens the latest one. |
| **Command cards** | Any CLI as a card (`aside exec {{prompt}}`, `codex exec {{prompt}}` …): its output is its reply, so lines work the same. |
| **Worktrees** | One git worktree + branch per card with one click (or `worktree=true` from the Conductor). |
| **Several windows** | One window = one project folder, each with its own board; Conductors never see another window. |
| **Sidebar** | Every agent card by state, like Claude Code's Agent View (Needs you / Ready to review / Working / Idle / Ended), workers nested under their Conductor, a search row, the project with its counts, Ctrl+1…9 hotkeys on hover; drag the edge to resize (220–500 px). A finished turn is *Done* (green check) only until you look at the card — select it with the window focused — then it reads *Idle*; a result you have not looked at (a finished turn, a question) keeps its row **bold**. Rows move to their new section 3 s after a change, so the list does not jump under the pointer; a working card silent for 2 min says *no update for Nm*. Checkboxes pick the cards the composer at the bottom sends one prompt to. Typing `/` in the composer lists the commands and skills the cards offer (built-ins, `~/.claude`, the project, installed plugins as `plugin:name`); ↑↓ and Tab complete. |
| **Orbit** | The globe in the title bar (Ctrl+Shift+O) shows the whole board as one constellation over the canvas: the Conductor is the glowing core, every card it dispatched sits on a shell round it by its tier (one hop out on the nearest shell, deeper tiers further out), a lead's workers in its wedge with same roles side by side, each card a step lower round the shell so the picture has height. Lines from the core are straight, lines between cards follow the shells; a fired handoff flows amber. A beam rises from each Claude card with its context use against the fresh-start line (a cap when it is past it), carrying a sparkle per task it still owns (amber doing, orange blocked); a card's glow fades over half an hour since its last event; a thin ring round everything is the board's tasks by state. Dots are small stars in their state colours that grow as you zoom; hover lights a card's lines, click selects it, double-click jumps to it on the canvas, drag turns, wheel zooms, Reset and Esc as they say. The legend under the picture names every mark. The phone page has its own simpler Orbit. |
| **Tidy** | Cards a Conductor or team dispatches are retired on their own 5 minutes after their report reaches the card that made them (idle time is only the fallback for cards with no report line; a crashed card waits the same 5 minutes so you can read it); nothing is retired while the card that made it, or a card wired to it, is mid-turn. Cards you made yourself are never closed automatically, and 📌 Keep pins any card. 🧹 Tidy lists what would go (your own cards only when asked); `tidy_board` lets a team close its own workers, never another team's. A lead may have 6 live dispatched cards at once and the chain goes no deeper than Conductor → team → worker — `create_agent` refuses with the reason (`retireMinutes`, `maxWorkersPerLead` in `settings.json`). A finished Claude card can **sleep** (Inspector → Sleep, or *Sleep finished cards now* in 🧹 Tidy): its process tree stops, the card and its conversation stay, and it wakes on the same conversation on Wake or when a prompt or board message reaches it. *Sleep finished cards after N min* (off by default, `sleepMinutes`) does it on its own for your cards; it never removes one. |
| **Placement** | New cards (yours or the Conductor's) take the first free cell of the grid, never a cell another card covers. ⊞ Arrange lays the board out along its lines: cards nobody feeds on the left, the cards they report to (the Conductor) to their right, and the briefs and notes in a lane beside the Conductor, so lines run left to right; ↶ puts everything back until you move something. |
| **Screenshots in** | Ctrl+V a screenshot into a Claude card and Claude Code attaches it as an `[Image #1]` chip, exactly as in the desktop app (Alt+V does the same). In terminal, command, Codex and Gemini cards the image is saved and its path typed; dropped files are typed as paths everywhere. The sidebar composer takes screenshots and files too (paste or drop; chips under the box) and sends them the same way to every checked card. |
| **External sessions** | Claude Code sessions started elsewhere (e.g. the Claude desktop app) appear as cards in the window of the project they run in (never in another project's window) and can be pulled into the canvas via `--resume`. |
| **Autonomous mode** | The moon in the title bar: the board keeps working while you sleep or are out, and the *app* holds the rails. A preflight sheet shows the end time, the caps and what happens to every live card (Claude cards restart in auto mode on the same conversation; Codex cards restart in their own sandbox, workspace-write with no network and a read-only `.git`; Gemini/Grok cards close). During the run: the PC stays awake; every card launched gets `permissions.deny` rules in both the Bash and the PowerShell tool namespace (git merge/rebase/reset --hard/branch -D/clean/force-add, also with options before the subcommand like `git -C x merge`; gh workflow run/release/api; npm publish, docker push, vercel, wrangler, firebase/netlify/fly deploy, terraform apply, supabase db push and any reset but the local stack's, prisma migrate deploy/reset; rm -rf /, ~; editing `.ouroboros.json`, Claude settings or `~/.claude`; the board browser's click and type tools); new cards run in auto mode and only Claude and Codex cards can be created; nothing is typed into terminal or command cards, no card answers a parked permission prompt, and a checkpoint restore never moves HEAD; a card that asks a question, needs a permission or fails is **parked** (never answered for you) and the Conductor is briefed to move on; a cap on new cards and on re-making a role; a silent card (no tool running) is nudged, then parked; a card that never comes up in 3 min is parked; a usage limit gets a "continue" every 15 min; the run ends at the deadline (36 h at most), on the stop button of the status-bar pill, or once nothing has worked for 15 min. The **morning report** (waiting on you first, then every card with its branch, uncommitted diff size and last reply, auto-mode denials, stalls, timeline) lands on the canvas as a note and in `%APPDATA%\Ouroboros\autonomy\<project>\`. The deny rules match the command text as typed (`git push`, not an alias, a wrapper script that pushes, `gh api`'s cousins through `curl`, or a nested `bash -c`), Edit rules do not bind shell writes, the owner's own MCP servers (a desktop shell, computer use) stay reachable, and only the auto-mode classifier's denials are reported, not rule denials: a guard against the obvious, not a sandbox, so keep production credentials out of worker folders. |
| **Action gates** | During an autonomous run, pushes and pull requests are decided by your policy instead of being denied outright: a push to the card's own `claude/*`, `card/*` or `wt/*` branch (a card's worktree branch is `wt/<slug>`) and `gh pr create --draft` go through; `gh pr merge` waits for you (the status bar shows *n approvals*: *Approve once* allows that exact command for that card, once, within 30 minutes; the card hears either way by board mail); every other push (main, force, delete, `--all`, `--tags`) is refused with the reason. A hook on every run card asks the app before such a command and blocks it if the app cannot answer. Each call is in an audit log (`%APPDATA%\Ouroboros\audit\`) and the morning report's *Gates* section. Your own Claude Code deny rules still win (a `Bash(git push*)` rule keeps all pushes denied). A push must name a configured remote and the branch (`git push origin claude/x`); a bare `git push`, a URL remote, extra push options, `-c`, and push or PR commands with `$`, backticks or `bash -c` are refused. The command text is parsed, not executed: a git alias, a script that pushes or `curl` to the GitHub API is not seen. |
| **GitHub rails** | ⚙ → *GitHub*: *Check* reads whether the open project's default branch needs a pull request and refuses force pushes and deletion; *Protect…* adds one ruleset that does (no bypass, you included; private repositories need GitHub Pro). *Card token*: a fine-grained token agent cards use for `gh` and `git push` instead of your sign-in. |
| **Phone cards** | Inspector → *Phone card*: a Claude card may drive your Android phone with [phone-harness](https://github.com/phone-harness/phone-harness) over adb (you install both and connect the phone). Every other Claude card is denied those commands. The card is told to ask before it pays, sends or signs in; that is an instruction, not a lock. ⚙ → *Phone* → *Phone control* → *Check*. |
| **WSL2 cards** (experimental) | Inspector → *Run in WSL2 with the sandbox*: a Claude card runs `claude` inside a Linux distribution with Claude Code's sandbox on (native Windows has none). ⚙ → *WSL2 cards* → *Check* says what the distribution still needs (Claude Code, bubblewrap and socat, the sign-in, mirrored networking). |
| **Ouro (Discord)** | Settings → *Ouro (Discord)* (off by default): talk to the board in a Discord direct message, which Android Auto reads aloud and answers by voice. *상황 어때* / *status*, *다음*, *허가*, *보류*, a question's choice; anything else goes to the Conductor and its answer comes back. Every approval or answer is read back word for word and done only on a plain yes; long or linked commands, tasks only you can do and permission prompts go to the PC. New things waiting on you are messaged at most once a minute. Only your user ID's direct messages are commands; a server message that @mentions you or replies to you, or a DM to the bot from someone else, is told as *a message asking for you* (say *답장* to leave a "will look soon" there, *보류* to skip). The bot token is stored encrypted. Channels listed under *Channels* are ones any agent card with board tools may post to without asking, as the bot (tool `post_discord`): progress updates or notices for the people in that channel. **Phone calls** (same panel, off by default): if nothing is heard back within a few minutes of a DM, Ouro phones you from a Twilio number and an ElevenLabs agent running Claude talks it through in Korean (situation, numbered choices, read-back, then the same rules as the DM dialogue); ring the number and hang up and Ouro calls you back (no inbound call is answered: caller ID is never trusted). Skipped while you type at the PC, in quiet hours and past a daily cap, and tried again after the wait; a missed, voicemail, dropped or unconfirmed call is a DM. Needs Tailscale Funnel (the Grok reply server carries the webhooks), a Twilio number and an ElevenLabs account; see `docs/DESIGN-2026-11-08-ouro-call.md`. |
| **Phone companion** | Settings → *Phone* (off by default): a paired phone opens a small page on the PC over **Tailscale** (or, ticked, your home network without TLS) that shows the cards by status with their last reply, lets you message a card (with photos or files attached; an asleep card wakes on the message), answer a permission prompt (*Yes / No / Esc*), approve or deny a merge the action gate is holding, answer the tasks that wait on you, restart a card whose CLI has stopped, and read the latest morning report. Attached files are saved on the PC in the app's data folder and the card gets their paths (25 MB each, 6 a message, deleted after 7 days). Pair with the QR in Settings (one-use code, 5 minutes); the phone keeps a device token you can revoke there. The server listens only on the address you pick, refuses other networks, browser pages from elsewhere and five wrong tries a minute, and offers nothing of the card API. No terminals, git or settings from the phone; files only go from the phone to a card. |
| **Notion** | ⚙ → *Notion*: paste an internal integration token (notion.so/profile/integrations, read + insert content) and the URL of your **Ouroboros → Reports** database (shared with the integration via ⋯ → Connections), tick *Publish the morning report*, press *Test*. Every autonomous run then ends with one row in that database (Name `<project> · <date> <start → end>`, Date, Project, Ended, Waiting on you, Dispatches, Report file, Status *New* → Read → Done) whose page is the full report (headings, bullets, the Tasks and Cards tables, timeline). The note on the canvas and the file are written first and never wait for Notion; a failed publish (bad token, database not shared, rate limit, offline) is a desktop toast and a `notion` line in the run log. The token is stored encrypted and sent only to api.notion.com; it never appears in logs, reports or notes. |
| **Reply viewer** | A card's last reply, rendered in the Inspector (tables, code, lists): every file or folder path in it opens on click (relative to the card's folder; executables are revealed, not run), *Copy* takes the text, *Pop out* puts the reply on the canvas as a note. Notes render their markdown too (✎ or double-click to edit). |
| **Shell** | Quiet and monochrome, colour only for state (Orca-style, see `docs/RESEARCH.md` §10). A 36 px **title bar**: sidebar toggle, wordmark, project, then *New card* (the button adds the default agent, its arrow lists every kind), Build board, Tidy, Arrange, Autonomous mode, Usage, Help, Settings, Inspector toggle, all 24 px ghost icons with tooltips. A 24 px **status bar**: *working / need you / ready / idle* counts (click to jump to the first such card), a *tasks* chip (*n doing · m need you*, click opens the Tasks tab), the plan-usage chip (*Claude 5h 42% · 7d 61%*, click for the Usage sheet), a *near context limit* chip when a Claude card is past 70 % of its window (click to jump to the fullest), the autonomous-run pill, an update badge, the save state. Cards carry one state glyph: a turning ring (working), an orange ? (needs you), a green check (done). lucide icons throughout; no emoji in the chrome. |
| **Fonts** | Bundled, no install: Pretendard for the UI and D2Coding in the terminals (Hangul exactly two cells wide, so Korean output lines up). |
| **Updates** | ⚙ → *Check for updates* (GitHub Releases, built by Actions). |

## How it works

### Architecture

```
┌──────────────────────────── Electron main process ───────────────────────────────┐
│                                                                                  │
│  PtyManager ── node-pty ──► shell ──► claude / codex / gemini / any CLI           │
│      ▲                                   │ hooks (HTTP)   │ MCP (stdio)          │
│      │ keystrokes, paste                 ▼                ▼                      │
│  HookServer 127.0.0.1:47821  ◄── POST /hook/<cardId>    mcp-server.js            │
│      │  /api/*  (token)      ◄──────────────────────── (one per card, runs       │
│      ▼                                                  with plain node)         │
│  Board (per window): nodes, edges, status, output ring buffers                    │
│      │ events: status / stop / external                                          │
│      ▼                                                                           │
│  Handoff runner: lines, reports, needs-input relay, briefs                        │
│                                                                                  │
└───────────────────────┬──────────────────────────────────────────────────────────┘
                        │ IPC (contextBridge)
┌───────────────────────▼──────────────────────────────────────────────────────────┐
│  Renderer (React + React Flow + xterm.js): canvas, cards, lines, panels           │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- **Main process** owns everything that must survive a re-render: PTYs, the authoritative board state, the local HTTP server, update checks. The renderer is a view that syncs its node/edge list to main and receives pushes (status, output, lines fired).
- **HookServer** is a tiny HTTP server bound to `127.0.0.1`. `POST /hook/<cardId>` receives lifecycle events from the CLI running in that card. `/api/*` is the JSON API the MCP server uses. Every card has its own hook token (`x-ouroboros-token`, an HMAC of its id under a per-launch key), and the card's hook route takes only that token. The Conductor and cards with board tools also get an API token (a separate HMAC), which is what makes an API caller that card (`x-ouroboros-self` is checked against it) and scopes every call to that card's window; a hook token is refused on the API. Claude cards hold their tokens in their environment only (`OUROBOROS_HOOK_TOKEN` through Claude Code's hook-header interpolation, `OUROBOROS_CARD_API_TOKEN` through `${...}` in the MCP config); Codex and Gemini cards get the path of a file holding each. Requests must be addressed to `127.0.0.1:<port>` / `localhost:<port>` and carry no `Origin`, so a web page cannot reach the server.
- **mcp-server.js** is a single-file MCP server bundled from `src/main/mcp-server.ts`. It is started by the agent CLI itself (as a configured MCP server) and talks to the HookServer over HTTP, so the agent gets tools without any plugin install.
- **agent-hook.js** is a single-file bridge that turns Codex and Gemini notifications into the same hook events.

### Cards and status

A Claude card runs:

```
claude --settings <tmp>/<cardId>.settings.json --mcp-config <tmp>/<cardId>.mcp.json \
       --append-system-prompt-file <tmp>/<cardId>.system.md [--continue | --resume <id>] [--model …] [--permission-mode …]
```

The settings file registers HTTP hooks for every lifecycle event (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `Notification`, `Stop`, `SessionEnd`, …) pointing at `http://127.0.0.1:47821/hook/<cardId>`. A pure reducer (`src/shared/status.ts`) maps events to statuses:

| Event | Status |
|---|---|
| `SessionStart`, idle prompt | Idle |
| `UserPromptSubmit`, `PreToolUse` | Working (with the tool name) |
| `Notification` permission / question | **Needs you** (toast, flashing taskbar, relayed to the Conductor) |
| `Stop` | Done, with the last assistant message |
| `SessionEnd`, PTY exit | Ended |

Because hooks are injected per launch through `--settings`, your global Claude settings are not modified. (Tracking sessions started *outside* Ouroboros is opt-in and writes one hook into `~/.claude/settings.json`.)

### Lines (handoffs)

A line stores `mode` (auto / manual), a `template` and an optional `condition`. On the source card's `Stop`, the handoff runner renders the template with the reply and types it into the target card using bracketed paste followed by Enter, so multi-line text lands as one prompt. Conditions let a pipeline branch: `/SCORE: ([89]|10)\/10/` to proceed, `CHANGES REQUESTED` to loop back. Cooldown and a per-line budget stop runaway loops.

Lines are drawn by hand, generated by **Build board**, or created by the Conductor with `connect_agents`. Every card a Conductor creates also gets a **report line** back to it (`[<card> finished] …`), which is how results reach the Conductor without polling.

### The Conductor and the board MCP server

A Conductor is a Claude (or Codex / Gemini) card launched with the board MCP server and a system prompt (`CONDUCTOR_SYSTEM_PROMPT` in `src/main/claude-launcher.ts`) that explains the tools, how results arrive, how to size the team, the full pipeline and the rules:

- team size first: a small or sequential task gets one worker card (plan → implement → test in one session) and one independent review; more cards only for independent work (parallel components, a broad survey, a review from several angles); the full ten-stage pipeline is for large or risky work;
- set up first (reuse idle cards, create the missing ones with role prompts and markers, draw lines, `task_create` one task per work item with its dependencies), then run (`task_claim` on dispatch, `task_update` *done* with the `RESULT:` line when the report arrives, *blocked* with `APPROVAL NEEDED: …` for anything that needs the owner), then report in five lines; the optional Pipeline note is an overview, the ledger is the source of truth;
- markers every worker must end with: `RESULT:`, `SCORE: n/10`, `ISSUES:`, `PASS` / `FAIL`, `APPROVED` / `CHANGES REQUESTED`, `SAFE TO DEPLOY` / `BLOCKED`;
- human gates: production deploys, destructive git, spending money, messages outside the machine — proposed, never done, unless the owner replies `APPROVED BY OWNER`;
- `get_changes` to review a worker's diff before accepting it; `create_checkpoint` before a stage that edits files and `restore_checkpoint` when it fails review (undoable; moving the branch back with `move_head` is a human gate); `tidy_board` to keep the board readable.

Any plain Claude card can get the same tools with *Board & browser tools* in the Inspector; the Conductor can grant them with `set_board_tools` (team leads). A Claude card marked *Light* under *MCP servers on this card* (or created with `create_agent light_mcp=true`) is launched with `--strict-mcp-config`: it starts only the board server and its own servers, not your global ones (lighter, but your other MCP tools are not in that card; off by default).

### Engines: Claude Code, Codex, Gemini, Grok

| | Claude Code | OpenAI Codex CLI | Gemini CLI | Grok Build |
|---|---|---|---|---|
| Status | HTTP hooks via `--settings` | `notify` command (turn complete, JSON as last argv) → `agent-hook.js` | hooks (`SessionStart`, `BeforeAgent`, `BeforeTool`, `AfterAgent`, `Notification`, `SessionEnd`) → `agent-hook.js` | plugin hooks (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `Stop`, `StopFailure`, `Notification`, `SessionEnd`) → `agent-hook.js` |
| Board tools | `--mcp-config` | `-c mcp_servers.ouroboros.*` | `mcpServers.ouroboros` | plugin `.mcp.json` |
| Role prompt | `--append-system-prompt-file` | `-c developer_instructions` (posix) / typed first message (Windows) | typed first message | `--rules` (posix) / typed first message (Windows) |
| Resume | `--continue` / `--resume <id>` | `resume --last` / `resume <thread-id>` | `-r latest` / `-r <uuid>` | `-c` / `-r <id>` |
| Permissions | `--permission-mode` | `-s read-only` / `--full-auto` / bypass | `--approval-mode plan\|auto_edit\|yolo` | `--always-approve` for auto/bypass; otherwise Grok's own default |
| Config footprint | per-card temp files | command line only | per-card settings file via `GEMINI_CLI_SYSTEM_SETTINGS_PATH` (merged with yours) | per-card plugin folder via `--plugin-dir` (your `~/.grok` stays) |

A role prompt typed as a message is treated as a *role turn*: the reply ends Idle and fires no lines, and a queued task prompt waits for it. Codex gives no "needs approval" event, so Codex cards show Working only from prompts Ouroboros sent. Codex and Grok cards need Node.js on `PATH`. Grok also reads Claude Code's own project files (`CLAUDE.md`, `.claude/` hooks, `.mcp.json`), so a project set up for Claude works the same in a Grok card.

### Windows, workspaces and persistence

- One window = one project folder. The board (cards, lines, viewport, per-card options) is saved to `<project>/.ouroboros.json` automatically after every change and on 💾 / Ctrl+S. Add it to `.gitignore` if you do not want it in the repo.
- Per-user settings and the recent-project list live in Electron's `userData` folder (`%APPDATA%\Ouroboros` on Windows). Temporary launch files are under `userData/claude-launch`.
- Runtime output of each card is kept in a 200 KB ring buffer in main (what `read_output` returns), not on disk.

## Setup for ChatGPT or Gemini users

You do not need Claude. Ouroboros runs whichever CLI you are signed in to:

| You have | Install the CLI | Sign in | Then |
|---|---|---|---|
| **ChatGPT** (Plus/Pro/Business) | `npm install -g @openai/codex` (needs [Node.js](https://nodejs.org/)) | `codex login` | pick **Codex** as the default engine |
| **Google / Gemini** | `npm install -g @google/gemini-cli` (needs Node.js) | `gemini` (browser sign-in on first run) | pick **Gemini** |
| **Claude** (Pro/Max) | `irm https://claude.ai/install.ps1 \| iex` | `claude` | pick **Claude** |

The Welcome screen and ⚙ Settings → *Engines* show what is installed and signed in, with copyable commands and an *Open sign-in terminal* button. Under each installed CLI the panel also says whether that version still has everything Ouroboros relies on (its flags in `--help`, the hook names and screen texts in its installed files): checked whenever the version changes, with a toast when something is missing; `npm run compat` is the same check from a terminal. While `claude` is signed in, Claude cards do not inherit an `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from your environment (Claude Code would prefer that key over the sign-in, and a stale one fails every turn with "Invalid API key"); a key meant for a gateway (`ANTHROPIC_BASE_URL` set) stays, and so does one set in Claude's own settings `env` or your shell profile. ⚙ Settings → *Let an ANTHROPIC_API_KEY in the environment override my Claude sign-in* passes it through. The default engine is used for new agent and Conductor cards; any card can switch engine in the Inspector, and a board can mix engines (a Codex Conductor driving Gemini and Claude workers, for example).

## Install

**Windows 10/11, x64.** Download the latest `Ouroboros-Setup-<version>.exe` (installer, per-user, no admin) or `Ouroboros-<version>-portable.exe` from the [Releases page](https://github.com/blee170/Ouroboros/releases). The build is unsigned, so SmartScreen asks once: *More info → Run anyway*.

Prerequisites on the machine:

- Git for Windows (Claude Code uses Git Bash) and the CLI(s) you intend to run, signed in: `claude`, optionally `codex` (needs Node.js on `PATH`) and `gemini`.
- Nothing else. The app bundles its own Node runtime for its helper scripts where it can.

`Ouroboros.exe <folder>` opens that project directly (handy as a shortcut target). After installing once, later versions come through ⚙ → *Check for updates*.

Linux builds (`npm run dist:linux`) are used for the automated tests; macOS is untested.

## Daily use

1. **Open a project folder** (Welcome screen or 📁). A second folder opens in a second window.
2. **Add cards**: *New card* in the title bar (its arrow or the canvas right-click menu lists every kind) → Claude agent / Codex agent / Gemini agent / Conductor / Terminal / Browser / Command card / Aside / Note. The Inspector (sections Card · Work · Launch · Last reply) edits a card's folder, engine, `--continue` / `--resume`, model, permission mode, extra system prompt, MCP servers, worktree.
3. **Draw lines** from a card's right port to another's left port; set mode, condition and template in the Inspector.
4. **Conduct**: put a Conductor in the middle and give it the goal. It creates and wires what it needs, runs the stages, relays questions and reports. Or press **✨ Build board** to generate a starting board from your folder and Claude Code history.
5. **Review**: click a card's `+n −m` badge to see its diff, revert files or ask it to review itself. The sidebar and the status bar show what needs you; the globe (Ctrl+Shift+O) shows the whole run at once — who dispatched whom, how full each card's context is, which tasks are still open.
6. **Clean up**: dispatched cards retire themselves once their report is in; 🧹 Tidy for the rest; ⊞ Arrange lines the board up.
7. **Hands-free**: leave the window; the Conductor's finished turns are announced (⚙ Announcements). Leaving for hours: 🌙 Autonomous mode (first night: a 4 h deadline, a handful of low-stakes tasks, watch the first 20 minutes; the deny rules are code, but auto mode's own judgement is not perfect, so keep production credentials out of worker folders). To talk instead of type, run `/voice` in a Claude card and hold Space (set `language` to Korean in Claude Code's `/config` for Korean dictation). In tap mode the microphone stays open until you tap again, so an announcement spoken meanwhile is dictated too — hold mode or ⚙ voice off avoids that.

## Settings

Settings (the gear in the title bar):

- Desktop notifications when a card needs you.
- Announcements: whose finished turns (nothing / Conductor / every card), toast on/off, voice on/off, 🔊 Test. Voice engine: **Windows voice** (offline; only SAPI voices are available to the app — Heami for Korean, Zira for English — the Windows 11 "natural" voices are not exposed to third-party apps) or your own subscription — **Gemini TTS** (a Google AI Studio key, free tier, `gemini-3.8-flash-lite-tts`, voices like Kore/Zephyr/Puck; leave Style empty for the same voice every time — a language, accent or age in the style makes it drift), **OpenAI** (`gpt-4o-mini-tts`) or **ElevenLabs** (multilingual v2, a voice id) — or **Voicebox** (a free local app, voicebox.sh, its own API on `127.0.0.1:17493`: clone your own voice there and put the profile name in Voice, or set a default profile in Voicebox → Settings → MCP; no key, nothing leaves the PC, not cached). Paste the key (stored encrypted, sent only to that engine), optionally a voice and a style hint, press 🔊 Test. Each sentence is fetched once and cached under the app's data folder (`tts/`); when the engine fails the Windows voice speaks instead and Settings shows why.
- Voice input: mic on/off, the hotkey, the microphone (with Test), speech to text (OpenAI key or local whisper-server + model paths), auto-send, the wake phrase with its own Test. The wake phrase needs local whisper, keeps the mic open while ticked (Windows shows the mic-in-use icon) and runs the GPU on every sentence it hears.
- Keep running in the tray when the last window is closed.
- Track Claude Code sessions started outside Ouroboros (writes one HTTP hook into `~/.claude/settings.json`; needs port 47821 free).
- Open claude.ai briefs in the system browser instead of a browser card (off by default; turn it on only if claude.ai refuses to sign in inside the card — the card's ↗ button opens any page outside too).
- Default shell, browser home page; auto-retire minutes and the live-worker cap live in the 🧹 Tidy dialog and `settings.json` (`retireMinutes`, `maxWorkersPerLead`; only agent cards count toward the cap, not a terminal or command card a lead opened).
- Updates: *Check for updates*. The repository is public, so no token is needed; the token field remains for private forks (stored encrypted with Electron's `safeStorage`).

## Security and privacy

- **No accounts, no telemetry, no model calls from the app.** The CLIs in the cards use your own sign-ins and plans and talk to their providers directly.
- The local HTTP server listens on `127.0.0.1` only and refuses requests from browser pages (any `Origin`, a foreign `Host`, non-JSON hook posts). Each card has its own token: a card's events are taken only with its token, and a card's MCP server acts only as that card (only the Conductor and cards with board tools get an API token at all). The global hook for outside sessions carries a token kept in the app's data folder; Claude Code sessions that were already open when it changed need a restart to pick it up. The status-line route has no token (a forged one only skews a usage chip). Agent cards do not inherit credential variables from the environment (deploy, database and cloud tokens, the other engines' keys; Settings can pass them). The app remembers what it last wrote to `.ouroboros.json` and holds any card whose launch fields were changed outside it until you revert or trust the change. This is not a sandbox: a process running as you can still read another process's memory; see RESEARCH §11.5.
- Agents get exactly the permissions you give their CLI (permission mode / approval mode / sandbox). The Conductor's human gates are instructions, not enforcement; the enforcement is the CLI's own approval prompts, which show up as **Needs you**.
- `.ouroboros.json` contains card titles, folders, role prompts and line templates — review it before committing it to a shared repository.
- Browser cards share one persistent Chromium profile (`persist:ouroboros-browser`) stored in `userData`; sign-ins there stay on your machine.
- The repository and release history were checked for leaked keys and tokens before it was made public; none were ever committed.

## Build from source

Prerequisites: Node 22+, Git. No compiler: `node-pty` ships prebuilt N-API binaries.

```powershell
git clone https://github.com/blee170/Ouroboros.git
cd Ouroboros
npm install
npm run dev          # development build with hot reload
npm run dist:win     # release\Ouroboros-Setup-<version>.exe + portable exe (unsigned)
```

If `npm install` did not download the Electron binary (corporate proxies), run `node node_modules/electron/install.js` once.

## Project layout

```
src/main/        Electron main process
  index.ts         app bootstrap, windows (one Board per window), tray, single instance
  ipc.ts           IPC handlers, per-window API (createApiHandlers), handoff runner, notifications
  board.ts         authoritative board state + status reducer wiring
  hook-server.ts   HTTP hooks + JSON API (token, per-card scoping)
  claude-launcher.ts  Claude command line, hook settings, MCP config, CONDUCTOR_SYSTEM_PROMPT
  agent-launcher.ts   Codex / Gemini launch recipes
  agent-hook.ts    Codex notify / Gemini hooks → Ouroboros hook events (bundled standalone)
  mcp-server.ts    the board MCP server (bundled standalone)
  pty-manager.ts   node-pty wrapper
  git-changes.ts   status / diff / revert for the Changes panel and get_changes
  ledger.ts        the task ledger of a window (task_* tools, Tasks tab, morning report; saved into .ouroboros.json)
  checkpoints.ts   git snapshots of a folder (create / list / restore / delete) for the Inspector and the *_checkpoint tools; git.ts runs git for both
  claude-history.ts  reads ~/.claude transcripts (sessions list, context usage)
  bookmarks.ts, browser-manager.ts, command-runner.ts, updater.ts, worktree.ts, workspace-store.ts, windows.ts
src/preload/     contextBridge (window.ouroboros)
src/renderer/    React + React Flow canvas, xterm cards, panels (title bar, Sidebar, Inspector, status bar, Settings, Board Builder, Tidy)
src/shared/      types, protocol (IPC names), pure logic (status reducer, handoff templating, tidy, board builder)
scripts/         smoke.mjs (Playwright + Electron end-to-end test)
tests/           vitest unit tests
docs/RESEARCH.md research notes: competitor comparison, fact checks, engine config sources
```

## Development

```bash
npm run typecheck                     # main/preload + renderer
npm run build                         # electron-vite + the two standalone bundles
npm test                              # vitest (run after build: two tests exercise the bundled scripts)
xvfb-run -a node scripts/smoke.mjs    # end-to-end: PTY, hooks, lines, Conductor API, browser cards, windows, engines
```

The smoke test launches the real app under Playwright, drives it through the JSON API and the renderer store, and checks every feature end to end; it runs on Linux (xvfb) and against a packaged build with `SMOKE_EXE=…`.

## Release process

Add the version's entry to `CHANGELOG.md` (Added / Changed / Fixed / Security / Verified, newest first), bump `version` in `package.json` as the last commit, and push. `.github/workflows/release.yml` creates the `v<version>` tag, runs typecheck, build and tests on `windows-latest`, packages with electron-builder and uploads the installer, the portable exe, the blockmap and `latest.yml` to a GitHub Release in one step. The release page's text is that version's `CHANGELOG.md` section (`node scripts/release-notes.mjs <version>` prints it; `--backfill` rewrites the text of every existing release from the changelog, `--backfill --dry-run` only lists them). The in-app updater reads `latest.yml`. The workflow fires on any branch push that changes `package.json`, so a bump on a feature branch releases that branch.

## Limitations and roadmap

- Windows is the target; Linux builds are for tests; macOS untested.
- Unsigned binaries (SmartScreen warning on first run).
- Codex: no "needs approval" signal; readiness is inferred from output.
- Checkpoints restore files, not staging state: everything comes back unstaged, and a staged version that was edited further before the restore is not kept. Files that were gitignored when the snapshot was taken but are not any more count as new and are removed by a restore (the "before restore" snapshot has them). Submodule contents are not covered. Snapshot commits show up in `git log --all`. They hold every non-gitignored file, so an un-ignored `.env` lands in `.git/objects` exactly as `git add -A` would put it there. Folders that are junctions or symlinks are refused.
- Not yet: Discord/Telegram bot cards that feed messenger feedback into the Conductor, scheduled runs, PR monitoring.

## License

MIT — see `LICENSE`.

---

## 한국어 안내

**우로보로스**는 여러 AI 코딩 에이전트(Claude Code · Codex CLI · Gemini CLI)를 한 화면의 캔버스에서 **카드**로 띄우고, 카드 사이의 **선**으로 결과를 자동으로 넘기며, **총괄(Conductor)** 카드에게 전체 파이프라인을 맡기는 Windows 프로그램입니다. 모델 API를 직접 부르지 않고 각자 로그인해 둔 CLI를 그대로 실행하므로 요금은 본인 구독으로 나갑니다.

**설치**: [Releases](https://github.com/blee170/Ouroboros/releases)에서 `Ouroboros-Setup-<버전>.exe` 받아 설치(관리자 권한 불필요). 서명이 없어 SmartScreen이 한 번 묻습니다 → *추가 정보 → 실행*. 이후 업데이트는 앱 안의 ⚙ → *Check for updates*.

**준비물**: Git for Windows, 그리고 쓸 CLI 로그인 (`claude`, 선택적으로 `codex`(Node.js 필요), `gemini`).

**처음이라면**: [docs/TUTORIAL.md](docs/TUTORIAL.md)가 설치부터 총괄 카드가 작은 파이프라인을 돌리는 데까지 한 시간 코스로 안내합니다(영문, 단계 제목만 따라가도 됩니다). 버전별 변경 내역은 [CHANGELOG.md](CHANGELOG.md).

**기본 흐름**
1. 프로젝트 폴더 열기 → 캔버스 우클릭으로 카드 추가.
2. 카드 오른쪽 포트에서 다른 카드 왼쪽 포트로 드래그하면 선. 인스펙터에서 자동/수동, 조건(`SCORE: 9/10`, `PASS`, `/정규식/`), 템플릿 편집.
3. 총괄 카드를 하나 두고 목표를 말하면 필요한 카드와 선을 스스로 만들고 돌린 뒤 5줄로 보고합니다. 배포·파괴적 git·돈 쓰는 일은 `APPROVED BY OWNER`라고 답할 때까지 제안만 합니다.
4. 카드의 `+n −m` 배지로 변경 내용(diff)을 검토하고, 로스터에서 "Needs you"를 먼저 처리합니다. 위험한 단계 전에는 인스펙터의 체크포인트(git 스냅샷)를 찍어 두면 잘못됐을 때 되돌릴 수 있습니다(되돌리기 자체도 취소 가능). 총괄은 이걸 스스로 합니다. 총괄이 세운 계획은 오른쪽 패널의 **Tasks** 탭에 할 일 목록(`T1`, `T2`…)으로 보이고, 막힌 항목은 상태 표시줄에 *need you*로 뜹니다.
5. 제목 표시줄의 지구본(Ctrl+Shift+O)은 보드 전체를 하나의 별자리로 보여 줍니다. 총괄이 가운데 빛나는 핵, 총괄이 띄운 카드는 몇 단계 아래인지에 따라 안쪽·바깥쪽 껍질에, 같은 리드의 워커는 같은 방향에 모입니다. 카드마다 솟는 빛기둥은 컨텍스트 사용량(상한을 넘으면 뚜껑), 기둥 위의 반짝이는 점은 아직 맡고 있는 할 일, 바깥 고리는 보드 전체 할 일의 상태 비율입니다. 점 위에 마우스를 올리면 그 카드의 선이 켜지고, 더블클릭하면 캔버스의 그 카드로 갑니다.

**작동 원리 요약**: 카드마다 CLI를 실제 터미널(PTY)에서 실행하고, CLI의 라이프사이클 훅(HTTP, 127.0.0.1)으로 상태를 받습니다. 선은 원본 카드의 답이 끝나는 순간 템플릿을 대상 카드에 타이핑합니다. 총괄은 앱이 제공하는 MCP 서버(`list_agents`, `create_agent`, `connect_agents`, `get_changes` …)로 보드를 조작합니다. 자세한 내용은 위 영문 [How it works](#how-it-works).

**보안**: 텔레메트리·계정·자체 모델 호출 없음. 로컬 서버는 127.0.0.1 전용이고 브라우저 페이지의 요청(Origin·다른 Host)을 거절합니다. 카드마다 토큰이 따로 있어서 카드의 훅·API는 그 카드의 토큰으로만 받습니다. 저장소 공개 전 전체 커밋 이력에서 키·토큰 유출을 검사했고 없었습니다.
