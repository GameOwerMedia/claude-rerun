# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-10-25

### Added
- `rerun` skill and Claude Code plugin with `SessionStart`/`SessionEnd` hooks that keep a registry of open interactive sessions.
- `list`: candidates to resume, with the state each session stopped in, its last prompt, the tool call without a result, the integrity of files written in its last hour, and uncommitted changes in their repositories.
- `open`: reopens sessions with `claude --resume` through Windows Terminal, `cmd`, tmux, Terminal.app, iTerm or GNOME Terminal, with a clean environment and forced transcript persistence; interrupted sessions get a continue note. `--dry-run` prints everything without running it.
- `seed`, `forget` and `hooks` commands; transcript heuristic for the first boot after installation.
- Configuration through `RERUN_HOME`, `RERUN_LAUNCHER`, `RERUN_CLAUDE`, `RERUN_TMUX_SESSION`, `RERUN_TMUX_SOCKET`, `RERUN_KEEP_SHELL` and `RERUN_ENTRYPOINTS`.
