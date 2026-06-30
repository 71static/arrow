# Arrow for VS Code / Cursor

Inline diagnostics (squiggles) and a "Fix with Arrow" quick-fix, powered by the same `@arrow71/core` engine as the CLI and CI. It reads your `arrow.config.json` from the workspace root.

## Status

**Scaffold.** The extension source is complete and idiomatic; it is intentionally **not** part of the monorepo build (it bundles `@arrow71/core` to CommonJS for the VS Code extension host, which the rest of the repo — pure ESM — does not). To build and ship it:

```bash
cd apps/vscode
pnpm install
pnpm build          # tsup → dist/extension.js (bundles @arrow71/core, externalizes vscode)
pnpm package        # @vscode/vsce → arrow-vscode-0.1.0.vsix
```

Then publish to the **VS Code Marketplace** (`vsce publish`) and **Open VSX** (`ovsx publish`, for Cursor/Windsurf).

## What it does

- Validates supported files (tsx/jsx/ts/js/css/scss/html/vue/svelte) on open, change, and save.
- Surfaces violations as native diagnostics with the rule as the code and the suggestion in the message.
- "Fix with Arrow" command / quick-fix applies the safe autofixes to the current file.

Configuration: `arrow.systemPath` (optional) overrides the `.arrow` path; otherwise `arrow.config.json` is used.
