# CI & pre-commit — run Arrow on every change

Catching drift once is a demo; catching it on every commit and PR is the product. Two layers: the **GitHub Action** (the gate that doesn't depend on the agent) and a **pre-commit hook** (fast local feedback).

## GitHub Action

Add `.github/workflows/arrow.yml`:

```yaml
name: Arrow
on: pull_request
jobs:
  arrow:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: 71static/arrow/action@v1
        with:
          globs: 'src/**/*.{tsx,jsx,ts,css}' # optional
          fail-on: error # error | advisory | never
```

It runs `arrow check`, **annotates the changed lines inline** on the PR (✗ for errors, ⚠ for advisories), writes a job-summary table, and fails the job on error-level drift. That last part is the killer feature: it works even when the agent ignored the MCP context.

| Input               | Default                     | Notes                           |
| ------------------- | --------------------------- | ------------------------------- |
| `globs`             | `src/**/*.{tsx,jsx,ts,css}` | files to check                  |
| `version`           | `latest`                    | `arrow71` version to run        |
| `working-directory` | `.`                         | where `arrow.config.json` lives |
| `fail-on`           | `error`                     | `error` · `advisory` · `never`  |

## Pre-commit (husky + lint-staged)

`arrow check --staged` checks only git-staged files — fast enough for a commit hook.

```bash
npm i -D husky lint-staged
npx husky init
echo 'npx lint-staged' > .husky/pre-commit
```

```json
// package.json
{
  "lint-staged": {
    "*.{tsx,jsx,ts,css}": "arrow check --staged --no-baseline"
  }
}
```

Or skip lint-staged entirely:

```bash
echo 'npx arrow71 check --staged' > .husky/pre-commit
```

## Adopting on a messy codebase

Don't block the first PR on a thousand pre-existing issues. Snapshot them once:

```bash
arrow baseline "src/**/*.{tsx,jsx,css}"   # writes .arrow-baseline.json — commit it
```

After that, `arrow check` and the Action report only **new** drift. The baseline fingerprints by `rule + file + found`, so it survives line moves. Pay it down over time; re-run `arrow baseline` whenever you want to reset.
