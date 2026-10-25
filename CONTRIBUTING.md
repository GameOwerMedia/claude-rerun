# Contributing

Issues and pull requests are welcome.

- Run `npm test` before sending a change. Tests use only Node's built-in test runner and never touch your real `~/.claude` directory; keep it that way (use the sandbox in `tests/helpers.mjs`).
- `rerun.mjs` must stay dependency-free and must never kill or signal a process.
- Hooks (`hook-start`, `hook-end`) must stay fast and print nothing to stdout.
- New launchers: add the plan to `skills/rerun/scripts/lib/launchers.mjs`, a unit test for the exact command it builds, and a row in the README launcher table. Say in the pull request how you tested it on a real machine.
- If you change the demo output, regenerate the image with `node tools/render-demo.mjs`.
- The plugin icon `.claude-plugin/icon.png` (512x512) is a rendering of `assets/icon.svg`; update both together.
