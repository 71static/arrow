# Arrow — language specification (v0.6)

Arrow is an AI-native design-system language. It encodes a design system's **semantic intent, usage rules, and component grammar** in a form that is readable by humans, compact for an LLM, and deterministic to enforce.

> **Design goals**
>
> 1. **Obvious to a human** at a glance — reads like documentation.
> 2. **Cheap and unambiguous for a model** — small token budget, explicit constraints.
> 3. **Deterministic to parse and enforce** — line-oriented, no whitespace ambiguity.
> 4. **Builds on the standard** — token _values_ come from W3C DTCG; Arrow never re-defines them.

## Relationship to DTCG

DTCG standardises the _exchange format for token values_ and intentionally leaves out usage rules, semantic intent, and component relationships. Arrow is the layer above: an `.arrow` file `uses tokens` a DTCG file and references its values by path (`{color.blue.60}`), then adds meaning, rules, and components on top.

## File structure

An `.arrow` file is UTF-8, line-oriented. `#` begins a comment; blank lines are ignored.

```
arrow "<Name>" v<version>           # required header
uses tokens "<path-to-dtcg.json>"   # values source (relative to this file)

color:                              # semantic intents
  <intent> -> {<dtcg.ref>} : "<meaning>"  [!<flag> ...]

space: <n> <n> …                    # spacing scale (px)
type:  <n> <n> …                    # type scale (px)

radius:                             # named radii
  <name> -> <px>   <name> -> <px>

rule <id> : "<description>"  [(advisory)]  [why "<rationale>"]   # activate a guardrail

component <Name>:                   # component grammar
  intent   "<what it is for>"
  variants <a> <b> <c>
  maps     <prop>=<intent|token> …
  must
    - "<constraint>"
  never
    - "<constraint>"

vary:                               # the creative envelope
  - "<axis where variation is wanted>"
```

- **Intents** map a semantic name to a DTCG value and a one-line meaning. `!`-flags (e.g. `!never-decorative`) annotate intent for humans and future semantic rules.
- **Scales** (`space`, `type`) are whitespace-separated integers (px). Values used in UI must be members.
- **Radius** maps names to px; `border-radius` must be a named value.
- **Rules** are _activated and described_ in the file; their _checks_ are implemented by the engine (like ESLint config vs. plugin). Unknown rule ids are ignored. An optional `why "<rationale>"` tail records the reason the rule exists; it is served verbatim in the compiled agent context — a model that knows _why_ complies instead of routing around the check.
- **`vary` — the creative envelope.** Every other section constrains; this one licenses divergence. Generative models collapse to the statistical median of their training data (the same hero, the same three cards) — and a purely prohibitive system makes that worse, because timid output never trips a rule. `vary` declares the axes where variation is _wanted_; the compiled context serves them with an explicit instruction that converging on one safe pattern is drift too. `arrow brief --seed <n>` derives a reproducible creative direction from the envelope: same seed, same brief, so exploration is pinnable in a ticket or PR.

## Compile targets

| Target                       | Status  | Purpose                                                         |
| ---------------------------- | ------- | --------------------------------------------------------------- |
| **Agent context** (markdown) | ✅ v0.1 | The compact block served to an AI agent before it generates UI. |
| **DTCG export**              | 🔜      | Round-trip the value layer back to standard tokens.             |
| **CSS variables / TS theme** | 🔜      | Emit `--color-*`, `--space-*` for the runtime.                  |

## Rule catalog (v0.5)

| Rule               | Severity | Checks                                                                    |
| ------------------ | -------- | ------------------------------------------------------------------------- |
| `no-raw-color`     | error    | No hex literals in UI; must use a `color.*` intent.                       |
| `spacing-step`     | error    | `padding`/`margin`/`gap`/`inset` values must be on the `space` scale.     |
| `type-scale`       | error    | `font-size` must be on the `type` scale.                                  |
| `radius-step`      | error    | `border-radius` must be a named `radius`.                                 |
| `no-raw-component` | error    | No raw HTML element that a defined component already covers.              |
| `unknown-variant`  | error    | A component's `variant` prop must be one it declares.                     |
| `action-once`      | advisory | At most one primary action per view.                                      |
| `error-intent`     | advisory | `color.error` only on destructive/validation UI (semantic; LLM-assisted). |

References (`var(--space-12)`, `theme(space.4)`, `color.action`, `tokens.*`) are recognised as on-system and never flagged.

Two behaviors aimed at how AI agents actually miss:

- **Tailwind arbitrary values** are enforced by the scale rules alongside CSS declarations: `p-[13px]`, `md:gap-x-[9px]`, `text-[0.8125rem]` (`rem` converts at 16px), `rounded-[7px]`. Theme utilities (`p-4`) are never flagged — they respect the team's Tailwind theme; the bracket syntax is the escape hatch that bypasses it.
- **Near-miss colors:** a hex within ΔE ≤ 3 (CIE76, Lab) of a token is visually indistinguishable from it — the fingerprint of a model hallucinating `#2b6cfe` for `#2b6cff`. `check` names the intended token and says so, instead of issuing a generic "use an intent".

## MCP interface

An Arrow server exposes three tools over stdio (newline-delimited JSON-RPC 2.0):

| Tool                         | Returns                                                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_design_context(focus?)` | The compiled agent context. `focus: [component…]` scopes the grammar to the components under edit (the rest collapse to a one-line index) so the context fits the task, not the whole catalog. |
| `resolve_color(value)`       | The nearest semantic intent for a hex.                                                                                                                                                         |
| `validate(code)`             | Structured `violations[]` with `{rule, severity, line, column, found, message, suggestion}`.                                                                                                   |

**Freshness contract.** The compiled context carries a `system-stamp` (a pure content hash of source + tokens). The server remembers the stamp it served this session; if the system changes underneath — the file is edited, a new registry version lands — the next `validate` responds with an explicit `STALE CONTEXT` instruction to re-read before generating more UI. The context stops being a snapshot the agent can silently outlive and becomes an active invariant, enforced at the protocol seam rather than by hoping the agent notices.

**Precedent log.** Every `arrow-disable` comment is a recorded decision — who overruled which rule, and why, in code you control. `arrow decisions` compiles them into an auditable report (`--json` for tooling); repeated reasons are the signal that the system itself should evolve (a missing scale step, an over-strict rule).

The intended loop: the agent calls `get_design_context` **before** generating and `validate` **after**; the same engine also runs in CI as a post-hoc gate, so enforcement does not depend on the agent cooperating.

## Versioning & non-goals

- **Stability:** v0.x is a draft; the grammar may still change. The header carries a _system_ version, not the language version.
- **Non-goals (v0.x):** authoring UI, value definition (DTCG's job), runtime theming, and fuzzy/semantic rule checking (planned, LLM-assisted).
