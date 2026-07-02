# Rule catalog

Run `arrow explain <rule>` for any of these in your terminal. Errors fail CI; advisories don't.

## Errors

### `no-raw-color`

No hex literals in UI — use a `color.*` intent. References like `var(--color-action)` and `color.action` are fine.

```tsx
// ✗  background: '#2b6cff'
// ✓  background: 'color.action'   (or your themed token)
```

`arrow check` names the matching intent when a DTCG token resolves to the hex. `arrow fix` deliberately does **not** rewrite colors — an intent name is not a runnable value; apply it through your theme or CSS variable.

### `spacing-step`

`padding` / `margin` / `gap` / `inset` must be on the `space` scale.

```tsx
// ✗  padding: 10        (off-scale)
// ✓  padding: 8
```

Percentages, `rem`/`em`, and token references are ignored.

### `type-scale`

`font-size` must be on the `type` scale.

```tsx
// ✗  fontSize: 13
// ✓  fontSize: 14
```

### `radius-step`

`border-radius` must be one of the named radii.

```tsx
// ✗  borderRadius: 5
// ✓  borderRadius: 8    (radius.md)
```

### `no-raw-component`

No raw HTML element that a defined component already covers. If your system defines `Button`, a raw `<button>` is flagged.

```tsx
// ✗  <button>Save</button>
// ✓  <Button variant="primary">Save</Button>
```

## Advisories

### `action-once`

At most one primary action per view. A second `variant="primary"` is flagged as advisory.

### `error-intent`

`color.error` should appear only on destructive or validation UI. This is semantic and will be LLM-assisted; it does not fail CI.

## Tuning

Rules are activated and described in your `.arrow` file:

```
rule spacing-step : "spacing on the scale"
rule action-once  : "one primary action per view" (advisory)
```

Per-rule severity overrides, inline `// arrow-disable-next-line`, and a baseline file (enforce new code, ignore existing debt) arrive in Phase 2.
