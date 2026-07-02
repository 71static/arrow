import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearCredentials,
  parseHandle,
  formatHandle,
  publishRemote,
  readCredentials,
  resolveAuth,
  resolveRemote,
  saveCredentials,
  sendIngest,
  CloudError,
  DEFAULT_HOST,
} from "../src/cloud.ts";

/* Isolate all filesystem state under a temp ARROW_HOME. */
let home = "";
beforeEach(() => {
  if (home) rmSync(home, { recursive: true, force: true });
  home = mkdtempSync(join(tmpdir(), "arrow-home-"));
  process.env.ARROW_HOME = home;
  delete process.env.ARROW_TOKEN;
  delete process.env.ARROW_HOST;
});

/* ── handles ─────────────────────────────────────────────────────────── */

test("parseHandle accepts @org/system with an optional pinned version", () => {
  assert.deepEqual(parseHandle("@acme/web"), {
    org: "acme",
    system: "web",
    version: null,
  });
  assert.deepEqual(parseHandle("@acme/web@2"), {
    org: "acme",
    system: "web",
    version: "2",
  });
  assert.deepEqual(parseHandle(" @a1/b-2@1.0.0 "), {
    org: "a1",
    system: "b-2",
    version: "1.0.0",
  });
  assert.equal(parseHandle("design.arrow"), null);
  assert.equal(parseHandle("@missing-slash"), null);
  assert.equal(parseHandle("@a/b@c@d"), null);
  assert.equal(
    formatHandle({ org: "acme", system: "web", version: "2" }),
    "@acme/web@2",
  );
});

/* ── credentials ─────────────────────────────────────────────────────── */

test("credentials round-trip under ARROW_HOME, and env vars win", () => {
  assert.equal(readCredentials(), null);
  saveCredentials({ host: "https://cloud.example", token: "arrow_abc" });
  assert.deepEqual(readCredentials(), {
    host: "https://cloud.example",
    token: "arrow_abc",
  });

  assert.deepEqual(resolveAuth(), {
    host: "https://cloud.example",
    token: "arrow_abc",
  });
  process.env.ARROW_HOST = "https://other.example/";
  process.env.ARROW_TOKEN = "arrow_env";
  assert.deepEqual(resolveAuth(), {
    host: "https://other.example",
    token: "arrow_env",
  });
  // explicit flags beat everything
  assert.deepEqual(
    resolveAuth({ host: "https://flag.example", token: "arrow_flag" }),
    {
      host: "https://flag.example",
      token: "arrow_flag",
    },
  );

  assert.equal(clearCredentials(), true);
  assert.equal(readCredentials(), null);
  delete process.env.ARROW_HOST;
  delete process.env.ARROW_TOKEN;
  assert.deepEqual(resolveAuth(), { host: DEFAULT_HOST, token: null });
});

/* ── resolve / publish / ingest against a local server ──────────────── */

const SYSTEM_BODY = {
  system: "@demo/web",
  version: "1",
  contentHash: "sha256-abc",
  visibility: "public" as const,
  arrowSource: 'arrow "Web" v1\nspace: 0 4 8\n',
  tokens: { "color.blue.60": "#2b6cff" },
  compiledContext: null,
};

let server: Server;
let host = "";
let hits: Array<{
  method: string;
  url: string;
  ifNoneMatch: string | null;
  auth: string | null;
}> = [];

before(async () => {
  server = createServer((req, res) => {
    hits.push({
      method: req.method ?? "",
      url: req.url ?? "",
      ifNoneMatch: (req.headers["if-none-match"] as string) ?? null,
      auth: (req.headers.authorization as string) ?? null,
    });
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/api/registry/demo/web")) {
      if (req.headers["if-none-match"] === SYSTEM_BODY.contentHash) {
        res.writeHead(304, { ETag: SYSTEM_BODY.contentHash });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        ETag: SYSTEM_BODY.contentHash,
      });
      res.end(JSON.stringify(SYSTEM_BODY));
      return;
    }
    if (req.method === "GET" && url.startsWith("/api/registry/demo/secret")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "system_not_found", message: "System not found." },
        }),
      );
      return;
    }
    if (req.method === "POST" && url === "/api/registry/demo/web/versions") {
      if (req.headers.authorization !== "Bearer arrow_write") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              code: "unauthorized",
              message: "Authentication required.",
            },
          }),
        );
        return;
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          system: "@demo/web",
          version: "2",
          contentHash: "sha256-def",
          isLatest: true,
          status: "published",
          created: true,
        }),
      );
      return;
    }
    if (req.method === "POST" && url === "/api/registry/demo/paid/versions") {
      res.writeHead(402, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            code: "plan_required",
            message: "Private registries require the Team plan or higher.",
          },
        }),
      );
      return;
    }
    if (req.method === "POST" && url === "/api/ingest") {
      res.writeHead(500);
      res.end("boom");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address && typeof address === "object")
    host = `http://127.0.0.1:${address.port}`;
});

after(() => server.close());

test("resolveRemote fetches fresh, then revalidates with 304 from cache", async () => {
  hits = [];
  const handle = parseHandle("@demo/web");
  assert.ok(handle);

  const first = await resolveRemote(handle, { host, token: null });
  assert.equal(first.fromCache, false);
  assert.equal(first.body.arrowSource, SYSTEM_BODY.arrowSource);

  const second = await resolveRemote(handle, { host, token: "arrow_read" });
  assert.equal(second.fromCache, true);
  assert.equal(second.offline, false);
  assert.equal(second.body.contentHash, "sha256-abc");

  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.ifNoneMatch, null);
  assert.equal(hits[1]?.ifNoneMatch, "sha256-abc");
  assert.equal(hits[1]?.auth, "Bearer arrow_read");
});

test("resolveRemote offline with a warm same-host cache serves the cache", async () => {
  const handle = parseHandle("@demo/web");
  assert.ok(handle);
  await resolveRemote(handle, { host, token: null }); // warm
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    const offline = await resolveRemote(handle, {
      host,
      token: null,
      timeoutMs: 500,
    });
    assert.equal(offline.fromCache, true);
    assert.equal(offline.offline, true);
    assert.equal(offline.body.system, "@demo/web");
  } finally {
    await new Promise<void>((resolve) => {
      server.listen(new URL(host).port, "127.0.0.1", () => resolve());
    });
  }
});

test("resolveRemote maps 404 to a friendly CloudError (no cache, cold)", async () => {
  const handle = parseHandle("@demo/secret");
  assert.ok(handle);
  await assert.rejects(
    () => resolveRemote(handle, { host, token: null }),
    (e: unknown) => e instanceof CloudError && /not found/.test(e.message),
  );
});

test("offline with no cache is a clear error, not a crash", async () => {
  const handle = parseHandle("@demo/nevercached");
  assert.ok(handle);
  await assert.rejects(
    () =>
      resolveRemote(handle, {
        host: "http://127.0.0.1:1",
        token: null,
        timeoutMs: 300,
      }),
    (e: unknown) => e instanceof CloudError && /cannot reach/.test(e.message),
  );
});

test("publishRemote returns the outcome and maps 401/402 to friendly errors", async () => {
  const handle = parseHandle("@demo/web");
  assert.ok(handle);
  const ok = await publishRemote(handle, {
    arrowSource: 'arrow "Web" v2\n',
    tokens: {},
    host,
    token: "arrow_write",
  });
  assert.equal(ok.version, "2");
  assert.equal(ok.isLatest, true);

  await assert.rejects(
    () =>
      publishRemote(handle, {
        arrowSource: "x",
        tokens: {},
        host,
        token: "arrow_wrong",
      }),
    (e: unknown) =>
      e instanceof CloudError && /authentication/i.test(e.message),
  );

  const paid = parseHandle("@demo/paid");
  assert.ok(paid);
  await assert.rejects(
    () =>
      publishRemote(paid, {
        arrowSource: "x",
        tokens: {},
        host,
        token: "arrow_write",
      }),
    (e: unknown) => e instanceof CloudError && /Team plan/.test(e.message),
  );
});

test("sendIngest never throws — 500s and dead hosts resolve to false", async () => {
  const payload = {
    filesScanned: 1,
    errorCount: 0,
    advisoryCount: 0,
    baselinedCount: 0,
    rules: {},
  };
  assert.equal(await sendIngest(payload, { host, token: "arrow_t" }), false); // server 500s
  assert.equal(
    await sendIngest(payload, {
      host: "http://127.0.0.1:1",
      token: "arrow_t",
      timeoutMs: 300,
    }),
    false,
  );
});
