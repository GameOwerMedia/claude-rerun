---
name: rerun
description: Restore Claude Code sessions that were not closed cleanly (power loss, hard reset, crashed or killed process, out of memory). Finds them in a registry kept by SessionStart/SessionEnd hooks, reopens each one with its full history (`claude --resume`) in Windows Terminal, tmux, Terminal.app, iTerm or GNOME Terminal, checks the files that were being written when it died, and tells interrupted sessions to continue. Use when the user types /rerun, says "rerun", "restore my terminals", "bring my sessions back", "the power went out", "my terminals closed", "Claude crashed", or asks to resume everything that was open before a reboot.
argument-hint: "[list | open --all | open <session-id>... | seed | prune | forget <session-id>...]"
---

# rerun

Goal: after a crash the user types `/rerun` and is back at work. You find the abandoned sessions, reopen them, check their files and report. Opening them is the point of the command, so do not ask for confirmation, except when there are more than eight candidates (each resumed session can use 0.5 to 1 GB of RAM): then show the list and ask which to open.

Script (no model involved): `node "${CLAUDE_SKILL_DIR}/scripts/rerun.mjs" <command>`

If the user passed arguments (`/rerun seed`, `/rerun list`, `/rerun open <id>`, `/rerun prune`, `/rerun forget <id>`), run that command and report its result instead of the full procedure.

## How it works

- **Registry from hooks.** `SessionStart` runs `rerun.mjs hook-start`, which writes `<registry>/<session-id>.json` (pid, start directory, transcript path). `SessionEnd` runs `rerun.mjs hook-end`, which deletes it. A session closed cleanly (`/exit`, Ctrl+C, Ctrl+D; closing the tab may also run the hook) leaves no entry. An entry whose process is gone means the session ended without `SessionEnd`: it is a candidate. The registry lives in `~/.claude/rerun/` (or `$CLAUDE_CONFIG_DIR/rerun/`, or `$RERUN_HOME`).
- Only interactive sessions are registered (`CLAUDE_CODE_ENTRYPOINT=cli`); `claude -p` and SDK runs are skipped.
- **Heuristic.** Until the registry has seen one full boot (right after installation), `list` also looks for interactive transcripts that stopped within 3 hours before the last boot (`--window H`; `--scan` forces it).
- Entries without a transcript or older than 3 days (`--days N`) are reported as stale and hidden. `list` and `open --dry-run` are read-only; `prune` archives stale entries.
- **Clean environment.** Each tab runs a small generated script that removes the variables Claude Code sets for its child processes (`CLAUDE_CODE_CHILD_SESSION`, `CLAUDECODE`, `CLAUDE_CODE_SESSION_ID` and others) and sets `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1`. Without this, a `claude` started from inside a Claude Code session treats itself as a sub-session and does not save its transcript (the tab shows "Transcript saving is off"). That is exactly the situation when you run `/rerun` from a session.

## Procedure

1. Run `rerun.mjs list`. For each candidate it shows the title, id, last activity, transcript size, why it is a candidate, the state when it stopped, the last prompt, repositories with their uncommitted change count, and the state of files written in its last hour (empty, NUL bytes, invalid JSON, missing). It also warns about running sessions that are not saving their transcript.
2. If the list is empty, say so in one line and stop.
3. Run `rerun.mjs open --all` (or `open <id> <id>`). The launcher is detected automatically (inside tmux: tmux; Windows: Windows Terminal, else `cmd`; macOS: iTerm when running in it, else Terminal.app; Linux desktop: GNOME Terminal, else tmux). Override with `--launcher wt|cmd|tmux|terminal|iterm|gnome|print`. `open` also accepts ids that are not on the list, as long as the session is not running.
   - An **interrupted** session (cut off during a tool call or before the model replied) gets a note `<registry>/notes/<id>.md` with the file and repository report and the tool call that had no result, and a first prompt telling it to read the note and continue. `--no-continue` turns this off.
   - A session that was **waiting for the user** opens without a prompt.
   - Without `--no-wait` the script waits up to a minute and reports each tab as "ready, saving its transcript", "process running, not yet recorded" or "DID NOT START".
   - Use `--dry-run` to see what would be written and run without changing anything (`--verbose` prints the notes and scripts).
4. If `list` showed damaged files, inspect them (`git diff`, `git show HEAD:<file>`) and repair them when the fix is unambiguous. Otherwise put them in the report.
5. Report briefly: a table of reopened sessions (title, last activity, where it stopped, whether it was told to continue), file problems, uncommitted changes, and free RAM. Then list the processes that died with the sessions and did not come back (dev servers, watchers); check them with `curl` or the process list, but **do not restart them without the user's go-ahead**: many resumed sessions already use a lot of memory.
6. If `list` warned about sessions without transcript saving, it cannot be switched on in a running process (Claude Code reads the marker only at startup). Fix:
   - in each such session that has done real work, the user asks it to write a full handoff (what was done, decisions, files, commits, what is left, the last instruction verbatim) to `<registry>/notes/<id>-handoff.md`;
   - then `/exit` in that tab and `rerun.mjs open <id>`. `open` passes the handoff note to the resumed session as its first prompt and renames it to `<id>-handoff-<time>.md`.
   Never kill Claude processes yourself; the user closes the tabs.

## Other commands

- `rerun.mjs seed` registers every session running now, for example sessions opened before the hooks were installed.
- `rerun.mjs forget <id>` archives an entry the user does not want back (exits 1 if the id is not registered).
- `rerun.mjs prune` archives the stale entries that `list` reports as hidden.
- `rerun.mjs note <id>` prints the continue note `open` would give that session, without writing it.
- `rerun.mjs list --json` prints the same data as JSON.
- `rerun.mjs hooks` prints the settings.json snippet for a manual (non-plugin) install.
- Log: `<registry>/rerun.log`.

## Limits

- The conversation comes back, not the processes. Servers, watchers and background jobs from those sessions must be started again; a session told to continue will do it itself when the task needs them.
- A tool call that had no result before the crash may or may not have run. The note says to check its effect before repeating it, because edits and migrations are often not idempotent.
- Closing a tab or window may fire `SessionEnd` (it has been observed with reason `other`), but a killed process or a terminal that vanishes first skips the hook. Such a session is then offered like a crashed one: ask the user, or use `forget`.
- Session liveness relies on the process list and on Claude Code's own records in `~/.claude/sessions/`, which is an internal format. If it changes, detection falls back to the registry pid and `--resume` command lines.
