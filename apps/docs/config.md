# Configuration

`arrow init` writes `arrow.config.json`:

```json
{
  "system": "design.arrow",
  "rules": {
    "action-once": "off",
    "type-scale": "advisory"
  }
}
```

## Per-rule severity

`rules` maps a rule id to `"error"`, `"advisory"`, or `"off"`. It beats the rule's built-in default _and_ any `(advisory)` flag in the `.arrow` file — use it to ease a rule in (downgrade to advisory while you clean up) or silence one you don't want.

You can also declare a rule advisory in the system file itself:

```
rule type-scale : "font-size on the scale" (advisory)
```

Precedence: **config `rules`** > `.arrow` `(advisory)` > built-in default.

## Inline suppression

Skip a rule on a single line — for the rare, deliberate exception:

```tsx
// arrow-disable-next-line
<div style={{ padding: 7 }} />              // suppresses ALL rules on the next line

// arrow-disable-next-line spacing-step
<div style={{ padding: 7 }} />              // suppresses just spacing-step

<div style={{ padding: 7 }} /> // arrow-disable-line spacing-step
```

It matches inside `//` and `/* */` comments, so it works in JSX too: `{/* arrow-disable-next-line */}`.

## Baseline

```bash
arrow baseline [globs]     # write .arrow-baseline.json (commit it)
arrow check                # ignores baselined violations; reports only new ones
arrow check --no-baseline  # check everything, ignore the baseline
arrow check --baseline path/to/file.json
```

Baseline is for adopting on an existing codebase without a wall of red. See [ci.md](./ci.md).

## Framework reach

Solid today: **React/JSX** and **CSS/Tailwind** (`.tsx` / `.jsx` / `.ts` / `.css` / `.scss`). **Vue** and **Svelte** files are scanned (works, beta) — the value and intent checks apply to inline styles and `<style>` blocks; deeper component-grammar coverage for single-file-component templates is improving. If a rule misfires on your framework, file an issue with a snippet — false positives are P0.
