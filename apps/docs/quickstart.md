# Quickstart — catch your first drift in under 5 minutes

Arrow keeps AI-generated UI on your design system. This gets you from zero to "it caught a real violation in my repo."

## 1. Install

```bash
npx arrow71 --help        # or: npm i -D arrow71
```

The package is `arrow71`; the command it installs is `arrow`.

## 2. Initialise

From your project root:

```bash
arrow init
```

`init` auto-detects a DTCG token file (`*.dtcg.json`, `tokens.json`) or a `tailwind.config.json`, and writes:

- **`design.arrow`** — a starter system. Lines marked `# review` are heuristic guesses; confirm them.
- **`arrow.config.json`** — `{ "system": "design.arrow" }`.

No tokens to import? `init` writes a template you can fill in by hand.

## 3. Check

```bash
arrow check "src/**/*.{tsx,jsx,css}"
```

You get precise, fixable output — and a non-zero exit code when there are errors, so it works in CI:

```
src/CTA.tsx
  ✗ 1:24    no-raw-component  <button>      → use <Button>
  ✗ 1:54    no-raw-color      #2b6cff       → use color.action
  ✗ 1:63    spacing-step      padding: 10   → use 8 (scale: 0, 2, 4, 8, …)

arrow: 3 error(s), 0 advisory in 1 file(s).
```

## 4. Fix the safe ones

```bash
arrow fix "src/**/*.tsx" --dry-run   # preview
arrow fix "src/**/*.tsx"             # apply
```

`fix` only makes deterministic, safe changes (off-scale → nearest step; hex → the matching intent when a token matches). It never guesses a color it can't resolve, and it leaves risky rewrites (like `<button>` → `<Button>`) for you.

## 5. Give it to your agent

Print the context to paste into any tool:

```bash
arrow context
```

Or wire the MCP server so the agent reads it automatically — see [mcp.md](./mcp.md).

## In CI

```yaml
- run: npx arrow71 check "src/**/*.{tsx,jsx,css}"
```

The non-zero exit on errors fails the build — even if the agent ignored the context. That's the point.

## Next

- The rule catalog: [rules.md](./rules.md)
- The language: [`SPEC.md`](../../SPEC.md)
