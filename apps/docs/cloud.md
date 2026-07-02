# Arrow Cloud — share one system across every repo

Everything in Arrow works fully local and offline, forever. Arrow Cloud is the optional hosted layer for **teams**: publish a versioned system once, reference it as `@org/system` from every repo, and see drift analytics across all of them. This page is the client side; the dashboard lives at your Arrow Cloud host.

## Log in

Create a token in the dashboard (**Tokens** → scopes `registry:read` + `ingest:write`; add `registry:write` to publish), then:

```bash
arrow login                      # prompts for the token (input hidden)
arrow login --token arrow_…      # non-interactive
```

Credentials are stored in `~/.arrow/credentials.json` (override the location with `ARROW_HOME`). In CI, skip login and set `ARROW_TOKEN` (and `ARROW_HOST` for a self-hosted instance) — env vars always win over the stored login. `arrow logout` removes the stored token.

## Publish a system

```bash
arrow publish --to @acme/web --system design.arrow
```

- The version comes from the `.arrow` header (`arrow "Web" v2`); versions are **immutable** — same version + different content is rejected, identical content is a no-op.
- First publish creates the system. Private systems require the Team plan; pass `--visibility public` on a free org.
- If the org has **change review** on, the publish lands as `pending` and an admin approves it in the dashboard before it becomes `latest`.
- Add `{ "publish": "@acme/web" }` to `arrow.config.json` and it's just `arrow publish`.

## Use a published system

Point `arrow.config.json` at the handle instead of a file:

```json
{ "system": "@acme/web" }
```

`check`, `fix`, `context`, and the Action now resolve it from the registry. Pin with `@acme/web@2`, or float on `latest`. Responses are cached by content hash under `~/.arrow/cache`; repeat runs revalidate with `If-None-Match` (a 304 costs no transfer), and if the network is down the cache serves with a warning — CI does not go red because the registry blinked.

## Drift analytics

When a token is present and the system is remote, `arrow check` reports run stats — **counts and rule ids only, never source code**: files scanned, error/advisory/baselined counts, and per-rule totals, plus repo/branch/commit metadata. The dashboard turns these into drift-over-time and most-broken-rules views.

- Disable per repo with `{ "analytics": false }` in `arrow.config.json`.
- Local-file systems don't report unless you set `{ "analytics": true }`.
- Ingest is fire-and-forget with a 2-second cap: it can never fail or slow a build.

## The Action

```yaml
- uses: 71static/arrow/action@v1
  with:
    fail-on: error
    token: ${{ secrets.ARROW_TOKEN }} # private systems + analytics
```

## Self-hosted / other hosts

Every command accepts `--host https://cloud.example` (or `ARROW_HOST`). The default host is `https://arrow71.dev`.
