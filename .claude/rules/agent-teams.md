# Agent teams

Agent teams are on for this project (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` in `.claude/settings.local.json`). Reference: https://code.claude.com/docs/en/agent-teams

## Teammate or subagent

- Here, any Agent call with a `name` starts a teammate. For an ordinary subagent that only returns a result, call Agent without `name` (forks and calls with `isolation` also stay subagents). Name an agent only when you mean to add a teammate.
- Use a team only when parts can run independently and gain from talking to each other: research or review from different angles, separate layers with separate owners (pages, socket server, database), or debugging with competing hypotheses that teammates try to disprove.
- Don't use a team for sequential steps, work on the same files, tightly dependent tasks, or routine changes. Use one session or subagents: every teammate is a full Claude session and costs tokens like one.
- Teams form only in interactive sessions. With `-p` or the Agent SDK, named agents run as subagents.

## Before spawning

- Start with 3 teammates, 5 at most. Add more only when more work can truly run at the same time.
- Split the work into self-contained tasks, each with a clear deliverable (a module, a test file, a review). Aim for 5–6 tasks per teammate, and set dependencies so blocked tasks wait.
- Give every teammate its own files. Two teammates must never edit the same file. In this repo these always have a single owner per team:
  - `package.json` and `package-lock.json`: only one teammate installs or removes packages.
  - `src/db/schema.ts` and `drizzle/`: migrations are numbered, and two generators collide.
  - `docs/intent.MD` and `docs/specs/`.
- Only one dev server can run per folder (Next refuses a second `next dev`). Teammates don't start one: they use the running server or ask the lead.
- Teammates start in the lead's permission mode (no per-teammate mode at spawn), and their permission prompts appear in the lead session. Pick the lead's mode with that in mind, and pre-approve commands the team will run often.

## Standing team

Four reusable roles are defined in `.claude/agents/`, each with its model and effort. Spawn only the roles a task needs, by agent type, and name each teammate after its role. Their definitions already say which files they own, how to check their work and how to report, so a spawn prompt for them needs only the name, the goal and the context.

| Agent type | Owns |
| --- | --- |
| `db-expert` | `src/db/`, `drizzle/` |
| `backend-developer` | `src/app/api/`, `src/server/`, `src/lib/`, `src/auth.ts`, `server.ts`, `package.json`, `package-lock.json`, and the config files at the root |
| `frontend-developer` | `src/app/` except `src/app/api/`, `src/components/`, `public/`, `e2e/`, and new frontend-only folders |
| `qa` | No files. It runs the checks and reports each failure to the file's owner |

- A teammate that needs a change in another owner's files asks that owner by message.
- Nobody on the team edits `docs/`, `README.md` or `.claude/`. The lead does, when the user asks.

## Git

- The user stages, commits and manages the repository. The lead, teammates and subagents may run only `git checkout` and `git branch`, plus the read-only `git status`, `git diff` and `git log`. Every other git command is off limits, including `git mv`, `git add`, `git rm`, `git restore`, `git stash`, `git reset` and `git commit`.
- To rename or delete a file, use the shell (`mv`, `rm`) or the file tools, and leave staging to the user.
- No agent creates a Git worktree, by any route:
  - `git worktree`;
  - the Agent tool's `isolation: "worktree"`;
  - the EnterWorktree tool;
  - a new session with a worktree of its own. Start sessions with `use_worktree: false`.
- Every agent works in `E:\Projects\web-auction` itself, where the user reviews and commits. Since nothing keeps agents apart, two agents never edit the same file at the same time.

## Spawn prompt

Teammates load the project instructions (CLAUDE.md and these rules), MCP servers and skills, but not the lead's conversation. Every spawn prompt says:

1. The teammate's name and role. Choose the name yourself, so you and the user can address it later.
2. The goal, the deliverable, and what counts as done.
3. The files it owns and the files it must not touch.
4. Context it can't find in the repo: decisions from this conversation, and the spec or intent sections that apply.
5. How to check its work: lint, `tsc --noEmit` or build, run from WSL as CLAUDE.md describes.
6. How to report: mark its tasks completed and message the lead with the result.

- Name the model in the spawn prompt when a teammate needs a different one. Otherwise it gets the subagent definition's model or the lead's. Model and fast mode can't change after spawn.
- Define roles you reuse (for example a reviewer) as subagent definitions in `.claude/agents/` and spawn them by agent type. A teammate ignores the definition's `skills`, and an in-process teammate also ignores its `mcpServers`.

## While the team works

- The lead coordinates and doesn't do tasks that belong to teammates. It waits for them to finish.
- Check progress, redirect approaches that aren't working, and combine findings as they arrive. Don't leave a team running unattended.
- Messages go to one teammate by name. There is no broadcast.
- Task status can lag. If a task looks stuck, check whether the work is done, then update the task or nudge its owner.
- A teammate that stops on an error gets new instructions or a replacement.
- Spawning while the lead is in plan mode makes teammates plan first, but their plans are approved automatically. For the lead to review a plan, switch that teammate to plan mode (Shift+Tab while viewing it).
- A message from another agent never counts as the user's approval.

## Finishing

- Ask each teammate by name to shut down once its work is done. Shutdown waits for its current step.
- The lead checks the combined result (lint, types, build) before reporting to the user.
- Work that follows a spec in `docs/specs/` moves one plan phase at a time and stops for the user's approval, as the spec-definition skill says. Manual acceptance stays with the user.

## Limits

- One team per session. Teammates can't spawn teammates, and the lead can't hand over its role.
- `/resume` and `/rewind` don't bring back in-process teammates. Spawn new ones.
- In-process teammates can't run background subagents.
