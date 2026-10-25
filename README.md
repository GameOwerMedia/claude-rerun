<p align="center">
  <img src="assets/banner.svg" alt="rerun: bring Claude Code sessions back after a crash" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/GameOwerMedia/rerun/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/GameOwerMedia/rerun/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Claude Code skill and plugin" src="https://img.shields.io/badge/Claude%20Code-skill%20%2B%20plugin-d97757">
  <img alt="Node 18 or newer" src="https://img.shields.io/badge/node-%E2%89%A518-339933">
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/os-Windows%20%7C%20macOS%20%7C%20Linux-555">
</p>

**rerun** finds the Claude Code sessions that a power cut, hard reset or crash took down, reopens each one in its own terminal tab with the full conversation, and gives the interrupted ones a short note on what to check before they carry on.

<p align="center">
  <img src="assets/demo.svg" alt="Output of rerun list and rerun open --dry-run for two example projects" width="100%">
</p>

## Why

If you keep several Claude Code sessions open across projects, a blackout costs more than the reboot. You have to remember which sessions were open, find each id, `cd` into the right directory (`--resume` only sees sessions of the current project), and work out which one stopped halfway through writing a file. A session cut off mid-tool does not know it was interrupted; when you resume it, it waits for you.

rerun does that bookkeeping for you:

- **It knows what was open.** Two hooks keep a registry: `SessionStart` adds an entry, `SessionEnd` removes it. After a crash, entries whose process is gone are exactly the sessions that did not close cleanly.
- **It knows where each one stopped.** It reads the end of every transcript: mid-tool, before the reply, or waiting for you, plus the last prompt and the tool call that never returned.
- **It checks the damage.** Files written in the last hour are checked for zero length, NUL bytes and broken JSON, and their git repositories are checked for uncommitted changes.
- **It reopens them properly.** One tab per session, in the right directory, with `claude --resume`, in Windows Terminal, tmux, Terminal.app, iTerm or GNOME Terminal. Interrupted sessions get a first prompt pointing at a note with all of the above.
- **It avoids a quiet trap.** A `claude` started from inside another Claude Code session inherits `CLAUDE_CODE_CHILD_SESSION` and does not save its transcript ("Transcript saving is off"). Every launcher clears the inherited variables and sets `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1`, so running `/rerun` from a session is safe.

## Install

Requirements: Claude Code, Node.js 18 or newer on `PATH`, and git (optional, for the repository report).

### As a plugin (recommended)

```
/plugin marketplace add GameOwerMedia/rerun
/plugin install rerun@rerun
```

That is the whole setup: the plugin ships the skill and the two hooks (`hooks/hooks.json`). Sessions started after installation are registered. To also register the sessions that are already open, type `/rerun seed` once.

### Manually

```bash
git clone https://github.com/GameOwerMedia/rerun
cp -r rerun/skills/rerun ~/.claude/skills/rerun
node ~/.claude/skills/rerun/scripts/rerun.mjs hooks   # prints the hook snippet
```

Merge the printed `SessionStart` and `SessionEnd` entries into the `hooks` object of `~/.claude/settings.json`, restart your sessions (or run `seed`), and you are done. On Windows use the same commands in Git Bash, or copy the folder with Explorer.

## Quick start

After a crash, open any terminal, start `claude` and type:

```
/rerun
```

Claude runs `rerun.mjs list`, opens the candidates, repairs files when the fix is unambiguous, and reports. You can also drive the script yourself:

```bash
R=~/.claude/skills/rerun/scripts/rerun.mjs        # manual install; plugin installs live under ~/.claude/plugins/
node $R list                                       # what would come back, and in what state
node $R open --all --dry-run                       # print the notes, scripts and terminal commands
node $R open --all                                 # reopen everything
node $R open <session-id> <session-id>             # or just some
node $R forget <session-id>                        # never offer this one again
```

## How it works

<p align="center">
  <img src="assets/architecture.svg" alt="Hooks write and delete registry entries; list checks liveness and reads transcript tails; open writes a note and a launch script per session and starts a terminal tab with claude --resume" width="100%">
</p>

1. **Registry.** `hook-start` writes `registry/<session-id>.json` with the hook's `session_id`, `cwd`, `transcript_path`, `source` and the `CLAUDE_PID` of the session. It only registers interactive sessions (`CLAUDE_CODE_ENTRYPOINT=cli`), so `claude -p` runs and SDK agents stay out. `hook-end` deletes the entry. Hooks print nothing, because `SessionStart` output would be added to the model's context.
2. **Liveness.** An entry is alive if a running process has `--resume <id>` on its command line, if Claude Code's own live-session record (`~/.claude/sessions/<pid>.json`) lists it under a running pid, or if the entry's pid is a running Claude process started after the last boot. Everything else is a candidate. Entries older than three days are archived.
3. **Heuristic for day one.** Until the registry has lived through one boot, `list` also offers interactive transcripts that stopped within three hours before the last boot.
4. **Analysis.** Only the first 2 MB and the last 8 MB of each transcript are read. The tail gives the state, the last typed prompt, the last reply, an unanswered `tool_use`, and the files written by `Write`, `Edit`, `MultiEdit` and `NotebookEdit` in the last hour of activity.
5. **Reopening.** For each session `open` writes `launch/<id>.sh` (or `.cmd` on Windows): change to the directory whose encoded name matches the transcript's project folder, unset the inherited `CLAUDE_*` variables, force transcript persistence, run `claude --resume <id> [prompt]`, then leave a shell in the tab. The launcher then opens one tab or window per script. Interrupted sessions also get `notes/<id>.md`, and their first prompt asks them to read it, verify the last step, tell you where they stopped and continue.
6. **Verification.** `open` polls for up to a minute and reports each tab as ready, running, or not started.

The registry directory:

| Path | Contents |
|---|---|
| `registry/` | one JSON entry per open interactive session |
| `archive/` | stale and forgotten entries |
| `notes/` | continue notes `<id>.md`; handoff notes `<id>-handoff.md` you or a session can write |
| `launch/` | generated launch scripts (safe to delete) |
| `rerun.log` | hook and launch log |
| `installed-at` | time of the first registration, used to decide when the heuristic is needed |

## Configuration

All settings are environment variables. To make the hooks see them too, set them in the `env` block of `settings.json`.

| Variable | Default | Meaning |
|---|---|---|
| `RERUN_HOME` | `$CLAUDE_CONFIG_DIR/rerun`, else `~/.claude/rerun` | registry, notes, launch scripts and log |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code's config directory (read for `projects/` and `sessions/`) |
| `RERUN_LAUNCHER` | `auto` | `wt`, `cmd`, `tmux`, `terminal`, `iterm`, `gnome` or `print` |
| `RERUN_CLAUDE` | `claude` | command used to start Claude Code, for example `claude.cmd` or an absolute path |
| `RERUN_TMUX_SESSION` | `rerun` | tmux session that receives the windows when you are not inside tmux |
| `RERUN_TMUX_SOCKET` | (tmux default) | tmux socket name, passed as `tmux -L` |
| `RERUN_KEEP_SHELL` | `1` | keep a shell open in the tab after Claude Code exits; `0` closes it |
| `RERUN_ENTRYPOINTS` | `cli` | comma-separated `CLAUDE_CODE_ENTRYPOINT` values to register |

Command-line options:

| Option | Command | Meaning |
|---|---|---|
| `--json` | `list` | machine-readable output |
| `--days N` | `list`, `open` | archive entries older than N days (default 3) |
| `--window H` | `list`, `open` | heuristic window before boot, in hours (default 3) |
| `--scan` | `list`, `open` | run the transcript heuristic even when the registry covers the last boot |
| `--all` | `open` | open every candidate |
| `--launcher L` | `open` | override `RERUN_LAUNCHER` for this run |
| `--dry-run` | `open` | print notes, scripts and commands; write and start nothing |
| `--no-continue` | `open` | do not give interrupted sessions a continue prompt |
| `--no-wait` | `open` | do not wait for the tabs to come up |

### Launcher selection

| Situation | Launcher | Result |
|---|---|---|
| inside tmux | `tmux` | new windows in the current session |
| Windows with Windows Terminal | `wt` | one new window, one tab per session |
| Windows without Windows Terminal | `cmd` | one console window per session |
| macOS in iTerm | `iterm` | one new window, one tab per session |
| macOS otherwise | `terminal` | one Terminal.app window per session |
| Linux desktop with GNOME Terminal | `gnome` | one new window, then tabs |
| Linux or macOS with tmux, no desktop | `tmux` | detached session `rerun`; attach with `tmux attach -t rerun` |
| nothing found | `print` | prints one command per session for you to run |

tmux is the portable path: it works the same on Linux, macOS, WSL and over SSH.

## Examples

Resume one project's sessions on a headless server, then attach:

```bash
node $R list
node $R open --all --launcher tmux
tmux attach -t rerun
```

A session is running without transcript saving (`list` warns about it). Ask it, in that tab:

> Write a full handoff to ~/.claude/rerun/notes/&lt;id&gt;-handoff.md: what you did, decisions, files, commits, what is left, and my last instruction verbatim.

Then `/exit` that tab and run `node $R open <id>`. The resumed session gets the handoff note as its first prompt.

Use a different registry location, for example on a synced drive:

```json
{ "env": { "RERUN_HOME": "/data/claude-rerun" } }
```

## FAQ

**Does it reopen sessions I closed on purpose?** No. `/exit`, Ctrl+C, Ctrl+D and closing the tab all fire `SessionEnd`, which removes the entry. Closing a terminal window with its close button normally also fires `SessionEnd` (reason `other`). If something still shows up, `forget` it.

**Does it restart my dev servers?** No. The conversation comes back, not the processes. A session told to continue will restart what its task needs; the skill tells Claude to list dead servers and to ask before restarting them, because many resumed sessions already use a lot of memory.

**What about a tool call that was running when the power went out?** It may or may not have taken effect. The note shows the call and asks the session to check its effect before repeating it.

**Is any data sent anywhere?** No. rerun is a local Node script with no dependencies and no network access. It reads Claude Code's transcripts and writes only inside `RERUN_HOME`.

**Can I run it without the skill?** Yes. `rerun.mjs` is a plain CLI; the skill only adds the procedure and the report.

## Limitations

- Liveness uses `ps` (macOS, Linux) or `Win32_Process` through PowerShell (Windows). The `cmd`, `wt`, `terminal`, `iterm` and `gnome` launchers have unit tests for the commands they build; the tmux launcher also has an end-to-end test in CI. Terminal.app, iTerm and GNOME Terminal are not exercised end to end in CI.
- `~/.claude/sessions/` and the transcript format are internal to Claude Code. rerun reads them defensively and falls back to the registry and command lines when they change.
- `claude --resume` needs the session's start directory. If it was deleted or renamed, the tab opens in the first directory recorded in the transcript, or your home directory, and the resume may fail.
- Sessions that were never registered (opened before installation and not seeded, or older than the heuristic window) can still be opened by id: `open <id>`.

## Development

```bash
npm test                       # node --test, no dependencies
node tools/render-demo.mjs     # regenerate assets/demo.svg from a sandbox run
```

Tests build a throwaway Claude Code config directory with fake transcripts and a fake registry, and use a stub `claude` that records its arguments and environment. They never touch your real `~/.claude`.

## Roadmap

- `open --replace`: reopen running sessions that are not saving their transcript once they exit.
- Konsole, kitty and WezTerm launchers.
- Optional per-session hints (servers to restart, ports) captured by a `Stop` hook.

## License

[MIT](LICENSE)
