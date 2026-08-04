# Arrow → keeps AI-generated UI on your design system

**Arrow** is an AI-native design-system source of truth. AI coding agents (Cursor, Claude Code, Windsurf) write most UI now — and they drift. Arrow is the fixed point they read over MCP and **can't drift from**: it encodes your system's _intent, usage rules, and component grammar_, serves them to agents before they generate, and **validates** whatever they generate — in the editor and in CI.

> _The source of truth your AI can't drift from._ — a **71static** product.

Arrow sits **on top of W3C DTCG tokens**. DTCG standardises token _values_; Arrow adds the layer DTCG leaves out: meaning, rules, and component grammar.

```
.arrow + DTCG values ──parse──▶ model ──compile──▶ agent context (MCP)
                                  │
                                  └──────────────▶ validate(code) ──▶ violations + fixes
```

## Status

**v0.8 · the envelope release.** Research on 2026 agent workflows names the failure modes: review — not generation — is the bottleneck; reproducibility drops as volume rises; agents outlive their context mid-session; and AI UI collapses to the statistical median ("distributional convergence"). v0.8 answers each inside the system itself:

- **`vary:` — the creative envelope.** The first design-system section that _licenses divergence_ instead of prohibiting it: declared axes where variation is wanted, served to agents with an explicit "converging on one safe pattern is drift too." Constraint alone breeds timidity; the envelope is the anti-slop half of the contract.
- **`arrow brief --seed`** — a reproducible creative direction derived from the envelope. Same seed, same brief: explore five seeds, pin the winner's number in the PR. Deterministic creativity.
- **Freshness contract** — the compiled context carries a `system-stamp`; the MCP server remembers what it served and `validate` answers `STALE CONTEXT — re-read` the moment the system changes mid-session. Spec drift becomes a protocol event, not a silent skew.
- **`arrow decisions`** — the precedent log: every `arrow-disable` + its reason, compiled into auditable institutional memory (and the backlog for evolving the system).
- **Drift provenance** — `check` fingerprints which tool invoked it (claude-code, cursor, CI, …) in its opt-in analytics, so teams can finally segment drift per assistant.

Previously (v0.7, built for the agent loop): Everything from Phase 1–2 (CLI, full rule catalog, DTCG, MCP server, GitHub Action, baseline mode, disable-comments, per-rule severity, `check --staged`, the **Arrow Cloud client**) plus a release aimed squarely at how AI coding agents actually fail:

- **Near-miss color detection** — `#2b6cfe` one digit off your `#2b6cff` token is a hallucination, not a design decision; `check` measures perceptual distance (ΔE, Lab) and names the token the model meant.
- **Tailwind arbitrary values** — `p-[13px]`, `text-[15px]`, `rounded-[7px]` (and `rem` forms) are the escape hatch agents reach for; the scale rules now catch them, while theme utilities (`p-4`) stay untouched. `fix` rewrites the px forms.
- **`unknown-variant`** — `<Button variant="danger">` when the component declares `primary secondary ghost` is an invented API; flagged, with a did-you-mean.
- **`check --agent`** — violations rendered as a correction protocol for the model itself (numbered fixes + only the system facts it needs); pipe it straight back and the loop closes without a human reformatting errors.
- **Scoped context** — `arrow context src/Checkout.tsx` (or MCP `get_design_context(focus)`) serves the components that file actually uses instead of the whole catalog; scales/colors/rules always ship.
- **`why` rationale** — `rule no-raw-color : "…" why "dark mode breaks silently"` rides along in the agent context, because a model that knows why complies instead of routing around the check.

Validation is comment-masked (commented-out code can't trip rules), and a CI check that fails to run always fails the job. pnpm + turborepo. By **71static**.

## Use it (Node ≥ 22.6)

```bash
npx arrow71 init                              # import tokens/Tailwind → design.arrow + arrow.config.json
npx arrow71 check "src/**/*.{tsx,jsx,css}"    # catch drift; non-zero exit in CI
npx arrow71 fix "src/**/*.tsx"                # apply safe autofixes
npx arrow71 context                           # print the agent context to paste anywhere
npx arrow71 mcp install cursor                # wire the MCP server into your agent
```

Full walkthrough: [`apps/docs/quickstart.md`](apps/docs/quickstart.md).

## Develop this repo

```bash
corepack enable && pnpm install
pnpm build && pnpm test
pnpm demo                # validate a drifting AI snippet against the example system
```

## The CLI (`arrow`)

| Command                | What it does                                                         | Status  |
| ---------------------- | -------------------------------------------------------------------- | ------- |
| `arrow init`           | detect DTCG/Tailwind tokens → starter `.arrow` + `arrow.config.json` | working |
| `arrow check <glob>`   | validate; human output locally, machine output + exit code for CI    | working |
| `arrow fix <glob>`     | apply safe autofixes (off-scale values → nearest scale step)         | working |
| `arrow baseline`       | snapshot existing violations so `check` reports only new drift       | working |
| `arrow explain [rule]` | what a rule means + how to fix                                       | working |
| `arrow context`        | print the compiled agent context                                     | working |
| `arrow mcp install`    | write the MCP server config for Cursor / Claude                      | working |
| `arrow login/logout`   | store an Arrow Cloud token (`~/.arrow`, or `ARROW_TOKEN` in CI)      | working |
| `arrow publish`        | push the local system to the registry as `@org/system`               | working |

Point `arrow.config.json` at `{ "system": "@org/system" }` and `check`/`context`/the Action resolve it from the registry — cached by content hash, offline-safe. See [`apps/docs/cloud.md`](apps/docs/cloud.md).

## The MCP loop

The server exposes three tools — `get_design_context()`, `resolve_color(value)`, `validate(code)`. An agent calls `get_design_context` **before** generating and `validate` **after**; the same engine runs in CI as a post-hoc gate, so enforcement never depends on the agent cooperating.

## CI & pre-commit

Run Arrow on every PR with the GitHub Action — it annotates the changed lines and fails on error-level drift, even if the agent ignored the context:

```yaml
# .github/workflows/arrow.yml
name: Arrow
on: pull_request
jobs:
  arrow:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: 71static/arrow/action@v1
        with: { fail-on: error }
```

Pre-commit with `arrow check --staged` (husky/lint-staged). Adopting on a messy repo? Run `arrow baseline` once and only **new** drift is reported. Details: [`apps/docs/ci.md`](apps/docs/ci.md).

## Docs

- [Quickstart](apps/docs/quickstart.md) — first violation in five minutes
- [Rule catalog](apps/docs/rules.md) · [CI & pre-commit](apps/docs/ci.md) · [Config & baseline](apps/docs/config.md)
- [MCP setup](apps/docs/mcp.md) · [Arrow Cloud](apps/docs/cloud.md) · [Language spec](SPEC.md)

## Monorepo layout

| Path            | What                                                |
| --------------- | --------------------------------------------------- |
| `packages/core` | `@arrow71/core` — parse · compile · validate engine |
| `packages/cli`  | `arrow71` — the `arrow` command                     |
| `packages/mcp`  | `@arrow71/mcp` — MCP server                         |
| `action/`       | the GitHub Action (`71static/arrow/action@v1`)      |
| `apps/vscode`   | VS Code / Cursor extension (scaffold)               |
| `apps/docs`     | product docs (quickstart, rules, ci, config, mcp)   |
| `examples/`     | a worked `.arrow` system + good/bad AI snippets     |

## License & model

The core is **Apache-2.0** (`LICENSE` + `NOTICE`). The hosted layer — **Arrow Cloud** (private registries, drift analytics, governance) — is the commercial product. The open-core boundary is one rule: **free is single-player and local; paid is multiplayer and hosted.**
