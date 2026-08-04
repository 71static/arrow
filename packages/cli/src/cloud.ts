// Arrow Cloud client — credentials, remote resolve (with offline cache),
// publish, and fire-and-forget analytics ingest. Dependency-free (global
// fetch, Node ≥ 22). Everything here is opt-in: a repo that never points at
// an `@org/system` handle and never logs in gets zero network calls.
//
// Contract: docs/registry-protocol.md (client side) — the server lives in the
// private arrow-cloud repo.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

export const DEFAULT_HOST = "https://arrow71.dev";

/** Local state root: ~/.arrow (override with ARROW_HOME, e.g. in CI/tests). */
export function arrowHome(): string {
  return process.env.ARROW_HOME || join(homedir(), ".arrow");
}

/* ────────────────────────────── credentials ─────────────────────────────── */

export interface Credentials {
  host: string;
  token: string;
}

function credentialsPath(): string {
  return join(arrowHome(), "credentials.json");
}

export function readCredentials(): Credentials | null {
  try {
    const raw = JSON.parse(
      readFileSync(credentialsPath(), "utf8"),
    ) as Partial<Credentials>;
    if (typeof raw.token === "string" && raw.token.length > 0) {
      return {
        host:
          typeof raw.host === "string" && raw.host ? raw.host : DEFAULT_HOST,
        token: raw.token,
      };
    }
  } catch {
    /* missing or malformed → not logged in */
  }
  return null;
}

export function saveCredentials(credentials: Credentials): string {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(credentials, null, 2)}\n`, {
    mode: 0o600,
  });
  return path;
}

export function clearCredentials(): boolean {
  const path = credentialsPath();
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

/**
 * Effective host + token: explicit flags beat env (ARROW_TOKEN / ARROW_HOST),
 * which beat the stored credentials, which beat the default host.
 */
export function resolveAuth(overrides?: {
  token?: string | null;
  host?: string | null;
}): { host: string; token: string | null } {
  const stored = readCredentials();
  const host =
    overrides?.host || process.env.ARROW_HOST || stored?.host || DEFAULT_HOST;
  const token =
    overrides?.token || process.env.ARROW_TOKEN || stored?.token || null;
  return { host: host.replace(/\/+$/, ""), token };
}

/* ─────────────────────────────── handles ────────────────────────────────── */

export interface RemoteHandle {
  org: string;
  system: string;
  /** pinned version, or null = latest */
  version: string | null;
}

/** Parse `@org/system` or `@org/system@<version>`. Null when not a handle. */
export function parseHandle(input: string): RemoteHandle | null {
  const m =
    /^@([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9._-]*)(?:@([^@\s]+))?$/i.exec(
      input.trim(),
    );
  if (!m) return null;
  return { org: m[1] as string, system: m[2] as string, version: m[3] ?? null };
}

export function formatHandle(h: RemoteHandle): string {
  return `@${h.org}/${h.system}${h.version ? `@${h.version}` : ""}`;
}

/* ─────────────────────────────── resolve ────────────────────────────────── */

export interface RemoteSystem {
  system: string;
  version: string;
  contentHash: string;
  visibility: "public" | "private";
  arrowSource: string;
  tokens: Record<string, string>;
  compiledContext: string | null;
}

interface CacheEntry {
  host: string;
  handle: string;
  contentHash: string;
  fetchedAt: string;
  body: RemoteSystem;
}

function cachePath(host: string, h: RemoteHandle): string {
  const key = createHash("sha256")
    .update(`${host}::${formatHandle(h)}`)
    .digest("hex")
    .slice(0, 24);
  return join(arrowHome(), "cache", `${key}.json`);
}

function readCache(host: string, h: RemoteHandle): CacheEntry | null {
  try {
    const entry = JSON.parse(
      readFileSync(cachePath(host, h), "utf8"),
    ) as CacheEntry;
    return entry.body ? entry : null;
  } catch {
    return null;
  }
}

function writeCache(host: string, h: RemoteHandle, body: RemoteSystem): void {
  const path = cachePath(host, h);
  mkdirSync(dirname(path), { recursive: true });
  const entry: CacheEntry = {
    host,
    handle: formatHandle(h),
    contentHash: body.contentHash,
    fetchedAt: new Date().toISOString(),
    body,
  };
  writeFileSync(path, `${JSON.stringify(entry)}\n`);
}

export class CloudError extends Error {
  readonly hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = "CloudError";
    this.hint = hint;
  }
}

async function serverMessage(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as {
      error?: { message?: string; detail?: string };
    };
    const msg = body?.error?.message;
    const detail = body?.error?.detail;
    return msg ? (detail ? `${msg} (${detail})` : msg) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a remote system. Fast path: `If-None-Match` with the cached content
 * hash → 304 → zero-body response and the local copy is used. Offline path:
 * network failure + a cache → the cache is used (the caller shows a warning).
 */
export async function resolveRemote(
  h: RemoteHandle,
  opts: { host: string; token: string | null; timeoutMs?: number },
): Promise<{ body: RemoteSystem; fromCache: boolean; offline: boolean }> {
  const cached = readCache(opts.host, h);
  const url = new URL(`/api/registry/${h.org}/${h.system}`, opts.host);
  if (h.version) url.searchParams.set("version", h.version);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (cached) headers["If-None-Match"] = cached.contentHash;
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

  let res: Response;
  try {
    res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
  } catch {
    if (cached) return { body: cached.body, fromCache: true, offline: true };
    throw new CloudError(
      `cannot reach ${opts.host} and no local cache exists for ${formatHandle(h)}.`,
      "check the network, or pass a local --system file",
    );
  }

  if (res.status === 304 && cached) {
    return { body: cached.body, fromCache: true, offline: false };
  }
  if (res.ok) {
    const body = (await res.json()) as RemoteSystem;
    writeCache(opts.host, h, body);
    return { body, fromCache: false, offline: false };
  }

  const detail = await serverMessage(res);
  if (res.status === 401) {
    throw new CloudError(
      `authentication required for ${formatHandle(h)}.`,
      "run `arrow login`, or set ARROW_TOKEN",
    );
  }
  if (res.status === 403) {
    throw new CloudError(
      detail ?? `your token cannot read ${formatHandle(h)}.`,
      "the token needs the registry:read scope for this org",
    );
  }
  if (res.status === 404) {
    throw new CloudError(
      `${formatHandle(h)} was not found on ${opts.host}.`,
      "private systems are invisible without access — check the handle, org, and token",
    );
  }
  throw new CloudError(
    detail ?? `registry error ${res.status} for ${formatHandle(h)}.`,
  );
}

/* ─────────────────────────────── publish ────────────────────────────────── */

export interface PublishResult {
  system: string;
  version: string;
  contentHash: string;
  isLatest: boolean;
  status: "draft" | "pending" | "published" | "rejected";
  created: boolean;
}

export async function publishRemote(
  h: RemoteHandle,
  input: {
    arrowSource: string;
    tokens: Record<string, string>;
    visibility?: "public" | "private";
    host: string;
    token: string;
    timeoutMs?: number;
  },
): Promise<PublishResult> {
  const url = new URL(
    `/api/registry/${h.org}/${h.system}/versions`,
    input.host,
  );
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        arrowSource: input.arrowSource,
        tokens: input.tokens,
        ...(input.visibility ? { visibility: input.visibility } : {}),
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
    });
  } catch {
    throw new CloudError(
      `cannot reach ${input.host}.`,
      "check the network and ARROW_HOST",
    );
  }

  if (res.ok) return (await res.json()) as PublishResult;

  const detail = await serverMessage(res);
  if (res.status === 401) {
    throw new CloudError(
      "authentication required to publish.",
      "run `arrow login` or set ARROW_TOKEN",
    );
  }
  if (res.status === 402) {
    throw new CloudError(
      detail ?? "private registries require the Team plan.",
      "publish with --visibility public, or upgrade the org",
    );
  }
  if (res.status === 409) {
    throw new CloudError(
      detail ?? "this version already exists with different content.",
      "bump the version in the .arrow header (versions are immutable)",
    );
  }
  if (res.status === 422) {
    throw new CloudError(
      detail ?? "the .arrow source failed validation.",
      "run `arrow check` locally first",
    );
  }
  throw new CloudError(detail ?? `publish failed with ${res.status}.`);
}

/* ─────────────────────────────── ingest ─────────────────────────────────── */

export interface IngestPayload {
  systemSlug?: string;
  systemVersion?: string;
  repo?: string;
  branch?: string;
  commitSha?: string;
  /** which tool ran the check (env fingerprint, e.g. "claude-code", "cursor", "github-actions") */
  agent?: string;
  filesScanned: number;
  errorCount: number;
  advisoryCount: number;
  baselinedCount: number;
  rules: Record<string, number>;
}

/**
 * Fire-and-forget analytics. Counts + rule ids + repo/commit metadata only —
 * never source code. Short timeout; every failure is swallowed: analytics
 * must never fail (or slow) a build.
 */
export async function sendIngest(
  payload: IngestPayload,
  opts: { host: string; token: string; timeoutMs?: number },
): Promise<boolean> {
  try {
    const res = await fetch(new URL("/api/ingest", opts.host), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 2_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Repo/branch/commit for analytics: CI env first, then local git, then nothing. */
export function repoMeta(
  runGit: (cmd: string) => string = defaultRunGit,
): Pick<IngestPayload, "repo" | "branch" | "commitSha"> {
  const meta: Pick<IngestPayload, "repo" | "branch" | "commitSha"> = {};
  const env = process.env;
  if (env.GITHUB_REPOSITORY) meta.repo = env.GITHUB_REPOSITORY;
  if (env.GITHUB_REF_NAME) meta.branch = env.GITHUB_REF_NAME;
  if (env.GITHUB_SHA) meta.commitSha = env.GITHUB_SHA;
  if (meta.repo && meta.commitSha) return meta;
  try {
    if (!meta.repo) {
      const origin = runGit("git remote get-url origin");
      const m = /[/:]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(origin.trim());
      if (m) meta.repo = m[1];
    }
    if (!meta.branch)
      meta.branch =
        runGit("git rev-parse --abbrev-ref HEAD").trim() || undefined;
    if (!meta.commitSha)
      meta.commitSha = runGit("git rev-parse HEAD").trim() || undefined;
  } catch {
    /* not a git repo — send what we have */
  }
  return meta;
}

function defaultRunGit(cmd: string): string {
  return execSync(cmd, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}
