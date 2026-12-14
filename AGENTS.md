# FlowAgent repository instructions

- `packages/core`: workflow types, validation, pure transitions, and file storage.
- `packages/cli`: command parsing and localized output.
- `packages/orca-adapter`: optional read-only Orca subprocess integration. Use Node built-ins, no shell, and only `bot list`, `bot item show`, and `bot item list` with `--json`. Keep only selected fields and return structured results on failure. The adapter may import core types only; core must not depend on the adapter.
- `packages/studio`: web Studio UI built into `packages/studio/dist` and served by `fa studio`; `skills/flowagent`: universal coding agent skill.
- `examples`: role library and sample presets; `tests`: core and compiled CLI tests.
- Quick checks: `pnpm typecheck`, or `pnpm exec vitest run tests/core.test.ts`.
- Full gate: `pnpm build`, `pnpm typecheck`, then `pnpm test`.
- Core has zero third-party runtime dependencies. Use Node built-ins.
- All user-facing CLI text belongs in the English and Simplified Chinese language packs. Do not translate user-authored workflow content.
- Each test must isolate `FLOWAGENT_HOME` in a temporary directory and clean up. Never read or write the real `~/.flowagent` or call Orca or the network from tests.
- Test the adapter with an injected executor or a fake executable; leave Orca disabled in unrelated tests.
