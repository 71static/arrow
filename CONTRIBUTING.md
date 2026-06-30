# Contributing to Arrow

Thanks for helping keep AI-generated UI on the system. Arrow is open core: the engine, CLI, and MCP server are Apache-2.0 and built in the open.

## Development setup

```bash
corepack enable        # provides pnpm (pinned via packageManager)
pnpm install
pnpm build             # builds @arrow71/core first, then cli + mcp (turbo order)
pnpm test              # runs the engine test suite
pnpm demo              # end-to-end: validate a drifting snippet
```

- **Node ≥ 22.6.** TypeScript throughout; tests run on `node:test` via `tsx`.
- **Format before committing:** `pnpm format` (Prettier). CI runs `pnpm format:check`.
- **Typecheck/build:** `pnpm build`. CI fails on type errors.

## Project structure

- `packages/core` — the engine. Pure functions: `parse`, `compileContext`, `validate`, `resolveColor`. No I/O. This is where rules live.
- `packages/cli` — thin wrapper that does I/O and formats output.
- `packages/mcp` — exposes the engine over MCP.

Keep `core` free of file-system and process concerns so it stays testable and embeddable.

## Adding or changing a rule

1. Implement the check in `packages/core` as a pure function over parsed code + the system model.
2. Return `Violation` objects (`rule`, `severity`, `line`, `found`, `message`, `suggestion`).
3. Add a test in `packages/core/test` with a failing and a passing snippet.
4. Document it in `SPEC.md`'s rule catalog.

**False positives are P0.** A rule that fires wrongly erodes trust faster than a missing rule ever helps. Prefer conservative defaults; lean on baseline mode for messy codebases.

## Commit & PR conventions

- Small, focused commits. Conventional-commit prefixes welcome (`feat:`, `fix:`, `docs:`).
- **Sign off your commits (DCO):** `git commit -s`. By signing off you certify the [Developer Certificate of Origin](https://developercertificate.org/). We use DCO rather than a CLA to keep contribution friction near zero.
- Open a PR against `main`; fill in the template; make sure CI is green.

## Reporting bugs & requesting rules

Use the issue templates. For a bug, include the snippet, the `.arrow` system, the command, and what you expected vs. saw. For a rule request, describe the drift you want caught and a concrete example.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Be decent.
