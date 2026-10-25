# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- tmux: when a window's command exits at once (for example with `RERUN_KEEP_SHELL=0`) and the session ends
  before the next window is added, rerun recreates the session instead of failing with `exit code 1`.
- The end-to-end tmux tests give each fake session its own log, wait for the windows with a deadline and
  print tmux state when they fail.

## [0.1.0] - 2026-10-25

### Added
- `rerun` skill and Claude Code plugin with `SessionStart`/`SessionEnd` hooks that keep a registry of open interactive sessions.
- `list` (read-only): candidates to resume, with the state each session stopped in, its last prompt, the tool call without a result, the integrity of files written in its last hour, and uncommitted changes in their repositories. Stale entries are reported, not moved.
- `open`: reopens sessions with `claude --resume` through Windows Terminal, `cmd`, tmux, Terminal.app, iTerm or GNOME Terminal, one step at a time, with a clean environment and forced transcript persistence; interrupted sessions get a continue note. `--dry-run` (read-only; `--verbose` adds the file contents) prints everything without running it.
- `note`, `seed`, `prune`, `forget` and `hooks` commands; transcript heuristic for the first boot after installation.
- Configuration through `RERUN_HOME`, `RERUN_LAUNCHER`, `RERUN_CLAUDE`, `RERUN_TMUX_SESSION`, `RERUN_TMUX_SOCKET`, `RERUN_KEEP_SHELL`, `RERUN_ENTRYPOINTS` and `RERUN_PROCESSES_FILE`.
