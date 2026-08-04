#!/usr/bin/env node
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  statSync,
  readdirSync,
} from "node:fs";
import { dirname, join, extname, basename, relative } from "node:path";
import process from "node:process";
import { execSync } from "node:child_process";
import {
  parse,
  validate,
  fix as fixCode,
  compileContext,
  flattenTokens,
  explainRule,
  extractDecisions,
  fingerprintViolation,
  resolveRef,
  systemStamp,
  RULES,
  VERSION,
  type ArrowSystem,
  type Decision,
  type Tokens,
  type Violation,
  type Severity,
} from "@arrow71/core";
import { expandBraces, globToRegExp } from "./glob.ts";
import {
  arrowHome,
  clearCredentials,
  CloudError,
  DEFAULT_HOST,
  formatHandle,
  parseHandle,
  publishRemote,
  repoMeta,
  resolveAuth,
  resolveRemote,
  saveCredentials,
  sendIngest,
  type IngestPayload,
} from "./cloud.ts";

/* ─────────────────────────────── args ───────────────────────────────── */

interface Args {
  command: string;
  positionals: string[];
  system?: string;
  out?: string;
  tailwind?: string;
  tokens?: string;
  json: boolean;
  agent: boolean;
  seed?: number;
  dryRun: boolean;
  force: boolean;
  staged: boolean;
  noBaseline: boolean;
  baseline?: string;
  help: boolean;
  version: boolean;
  // cloud
  to?: string;
  visibility?: "public" | "private";
  token?: string;
  host?: string;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    command: "",
    positionals: [],
    json: false,
    agent: false,
    dryRun: false,
    force: false,
    staged: false,
    noBaseline: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === undefined) continue;
    if (t === "--help" || t === "-h") a.help = true;
    else if (t === "--version" || t === "-v") a.version = true;
    else if (t === "--json") a.json = true;
    else if (t === "--agent") a.agent = true;
    else if (t === "--seed") {
      const n = Number.parseInt(argv[++i] ?? "", 10);
      if (!Number.isFinite(n)) fail("--seed needs an integer");
      a.seed = n;
    } else if (t === "--dry-run") a.dryRun = true;
    else if (t === "--force") a.force = true;
    else if (t === "--staged") a.staged = true;
    else if (t === "--no-baseline") a.noBaseline = true;
    else if (t === "--baseline") a.baseline = argv[++i];
    else if (t === "--system") a.system = argv[++i];
    else if (t === "--out") a.out = argv[++i];
    else if (t === "--tailwind") a.tailwind = argv[++i];
    else if (t === "--tokens") a.tokens = argv[++i];
    else if (t === "--to") a.to = argv[++i];
    else if (t === "--token") a.token = argv[++i];
    else if (t === "--host") a.host = argv[++i];
    else if (t === "--visibility") {
      const v = argv[++i];
      if (v !== "public" && v !== "private")
        fail("--visibility must be public or private");
      a.visibility = v;
    } else if (t.startsWith("-")) fail(`unknown flag: ${t}`);
    else if (a.command === "") a.command = t;
    else a.positionals.push(t);
  }
  return a;
}

const HELP = `arrow — keep AI-generated UI on your design system

usage:
  arrow init [--tokens <dtcg.json>] [--tailwind <config.json>] [--out design.arrow]
                                          generate a starter .arrow + arrow.config.json
  arrow check <files|globs...> [--json|--agent] [--staged]  validate; non-zero exit on errors (CI)
  arrow fix   <files|globs...> [--dry-run]          apply safe autofixes
  arrow baseline [files|globs...]                    snapshot existing violations to ignore later
  arrow context [files...]                           print the compiled agent context
                                                     (with files: scoped to the components they use)
  arrow brief [--seed <n>]                           a seeded, reproducible creative brief from the
                                                     system's vary: envelope (same seed, same brief)
  arrow decisions [files|globs...] [--json]          the precedent log: every arrow-disable + reason
  arrow explain [rule]                               explain a rule (or list all)
  arrow mcp [install cursor|claude]                  print or install the MCP server config
  arrow login [--host <url>] [--token <token>]       store an Arrow Cloud token (in ~/.arrow)
  arrow logout                                       remove the stored credentials
  arrow publish [--to @org/system] [--system <file>] publish the local system to the registry
  arrow --version | --help

options:
  --system <ref>      path to the .arrow system, or a registry handle like @org/system
                      (else arrow.config.json → "system")
  --agent             format check output as corrections for the coding agent
                      itself — pipe it back into the model that wrote the code
  --staged            check only git-staged files (for pre-commit hooks)
  --no-baseline       ignore .arrow-baseline.json
  --baseline <file>   use a specific baseline file
  --token / --host    Arrow Cloud credentials for this invocation
  --visibility <v>    public|private — first publish of a new system only

cloud (all opt-in):
  "system": "@org/system" in arrow.config.json resolves from the registry
  (cached offline by content hash). ARROW_TOKEN / ARROW_HOST override the
  stored login; "analytics": false disables check-run ingest.

a 71static product · https://github.com/71static/arrow`;

/* ────────────────────────────── helpers ─────────────────────────────── */

function out(s: string): void {
  process.stdout.write(`${s}\n`);
}
function err(s: string): void {
  process.stderr.write(`${s}\n`);
}
function fail(message: string): never {
  err(`arrow: ${message}`);
  process.exit(2);
}

interface Loaded {
  system: ArrowSystem;
  tokens: Tokens | undefined;
  systemPath: string;
  /** the raw .arrow text — the input to the freshness stamp */
  source: string;
  rules: Record<string, Severity | "off">;
  /** set when the system was resolved from the registry (drives analytics) */
  remote?: { slug: string; version: string };
}

interface ArrowConfig {
  system?: string;
  rules?: Record<string, Severity | "off">;
  /** registry handle `arrow publish` pushes to, e.g. "@acme/web" */
  publish?: string;
  /** set false to disable check-run analytics even when a token is present */
  analytics?: boolean;
}

function loadConfig(): ArrowConfig {
  if (!existsSync("arrow.config.json")) return {};
  try {
    return JSON.parse(readFileSync("arrow.config.json", "utf8")) as ArrowConfig;
  } catch {
    err("arrow: warning — arrow.config.json is malformed; ignoring it.");
    return {};
  }
}

async function loadSystem(
  explicit: string | undefined,
  flags?: Args,
): Promise<Loaded> {
  const cfg = loadConfig();
  const ref = explicit ?? cfg.system;
  if (!ref)
    fail(
      "no system. run `arrow init`, pass --system <file.arrow>, or add it to arrow.config.json",
    );

  // Registry handle → resolve remotely (content-hash cached, offline-safe).
  if (ref.startsWith("@")) {
    const handle = parseHandle(ref);
    if (!handle)
      fail(
        `invalid registry handle: ${ref} (expected @org/system or @org/system@1)`,
      );
    const { host, token } = resolveAuth(flags);
    try {
      const { body, offline } = await resolveRemote(handle, { host, token });
      if (offline)
        err(
          `arrow: offline — using the cached ${body.system}@${body.version} (${body.contentHash.slice(0, 12)}…)`,
        );
      const tokens: Tokens = {};
      for (const [k, v] of Object.entries(body.tokens ?? {}))
        tokens[k] = String(v);
      return {
        system: parse(body.arrowSource),
        tokens,
        systemPath: ref,
        source: body.arrowSource,
        rules: cfg.rules ?? {},
        remote: { slug: body.system, version: body.version },
      };
    } catch (e) {
      if (e instanceof CloudError)
        fail(e.hint ? `${e.message}\n       ${e.hint}` : e.message);
      throw e;
    }
  }

  const path = ref;
  if (!existsSync(path)) fail(`system file not found: ${path}`);

  const source = readFileSync(path, "utf8");
  const system = parse(source);
  let tokens: Tokens | undefined;
  if (system.tokensPath) {
    const tokenPath = join(dirname(path), system.tokensPath);
    if (existsSync(tokenPath)) {
      try {
        tokens = flattenTokens(JSON.parse(readFileSync(tokenPath, "utf8")));
      } catch {
        err(`arrow: warning — could not parse tokens at ${tokenPath}`);
      }
    } else {
      err(`arrow: warning — tokens file not found: ${tokenPath}`);
    }
  }
  return { system, tokens, systemPath: path, source, rules: cfg.rules ?? {} };
}

/* ───────────────────────── file collection ──────────────────────────── */

const CODE_EXT = new Set([
  ".tsx",
  ".jsx",
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".scss",
  ".html",
  ".vue",
  ".svelte",
]);
const DEFAULT_IGNORES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "out",
  "coverage",
  ".turbo",
]);

function gitignore(): RegExp[] {
  if (!existsSync(".gitignore")) return [];
  return readFileSync(".gitignore", "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("#"))
    .map(globToRegExp);
}

function walk(dir: string, ignores: RegExp[], acc: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".") {
      // allow dotfiles but skip dot-dirs except known ones already covered
    }
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (DEFAULT_IGNORES.has(e.name)) continue;
      if (ignores.some((r) => r.test(full))) continue;
      walk(full, ignores, acc);
    } else if (e.isFile()) {
      acc.push(full);
    }
  }
}

function collectFiles(patterns: string[]): string[] {
  const ignores = gitignore();
  const found = new Set<string>();
  for (const p of patterns.flatMap(expandBraces)) {
    if (existsSync(p) && statSync(p).isFile()) {
      found.add(p);
    } else if (existsSync(p) && statSync(p).isDirectory()) {
      const acc: string[] = [];
      walk(p, ignores, acc);
      for (const f of acc) found.add(f);
    } else if (/[*?]/.test(p)) {
      const base = p.split("/").slice(0, firstWildcard(p)).join("/") || ".";
      const re = globToRegExp(p);
      const acc: string[] = [];
      walk(base, ignores, acc);
      for (const f of acc) if (re.test(f)) found.add(f);
    }
  }
  return [...found].filter(
    (f) =>
      CODE_EXT.has(extname(f)) &&
      !ignores.some((r) => r.test(f)) &&
      !isIgnoredPath(f),
  );
}

function firstWildcard(p: string): number {
  const segs = p.split("/");
  const idx = segs.findIndex((s) => /[*?]/.test(s));
  return idx === -1 ? segs.length : idx;
}
function isIgnoredPath(f: string): boolean {
  return f.split("/").some((seg) => DEFAULT_IGNORES.has(seg));
}

function stagedFiles(): string[] {
  let outp = "";
  try {
    outp = execSync(
      "git -c core.quotePath=false diff --cached --name-only --diff-filter=ACMR -z",
      {
        encoding: "utf8",
      },
    );
  } catch {
    fail("`--staged` needs a git repo with staged changes.");
  }
  return outp
    .split("\0")
    .map((s) => s.trim())
    .filter((f) => f.length > 0 && existsSync(f) && CODE_EXT.has(extname(f)));
}

function loadBaseline(path: string): Record<string, number> {
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as {
      entries?: Record<string, number>;
    };
    return j.entries ?? {};
  } catch {
    err(`arrow: warning — could not read baseline at ${path}; ignoring it.`);
    return {};
  }
}

function applyBaseline(
  results: Array<{ file: string; v: Violation }>,
  baseline: Record<string, number>,
): Array<{ file: string; v: Violation }> {
  const remaining = { ...baseline };
  return results.filter(({ file, v }) => {
    const fp = fingerprintViolation(file, v);
    const n = remaining[fp] ?? 0;
    if (n > 0) {
      remaining[fp] = n - 1;
      return false; // already known — suppressed by baseline
    }
    return true;
  });
}

/* ────────────────────────────── commands ────────────────────────────── */

async function cmdCheck(args: Args): Promise<number> {
  const loaded = await loadSystem(args.system, args);
  const { system, tokens, rules } = loaded;
  const files = args.staged ? stagedFiles() : collectFiles(args.positionals);
  if (files.length === 0) {
    if (args.staged) {
      out("arrow: no staged files to check.");
      return 0;
    }
    fail('no files matched. e.g. `arrow check "src/**/*.tsx"`');
  }

  let results: Array<{ file: string; v: Violation }> = [];
  for (const f of files)
    for (const v of validate(readFileSync(f, "utf8"), system, {
      tokens,
      rules,
    }))
      results.push({ file: f, v });

  const baselinePath = args.baseline ?? ".arrow-baseline.json";
  let suppressed = 0;
  if (!args.noBaseline && existsSync(baselinePath)) {
    const before = results.length;
    results = applyBaseline(results, loadBaseline(baselinePath));
    suppressed = before - results.length;
  }

  if (args.json) {
    out(JSON.stringify(results, null, 2));
  } else if (args.agent) {
    out(renderAgent(results, files.length, suppressed, system, tokens));
  } else if (results.length === 0) {
    const note = suppressed > 0 ? ` (${suppressed} baselined)` : "";
    out(`✓ no violations in ${files.length} file(s) — on-system.${note}`);
  } else {
    const byFile = new Map<string, Violation[]>();
    for (const r of results) {
      const list = byFile.get(r.file) ?? [];
      list.push(r.v);
      byFile.set(r.file, list);
    }
    for (const [file, vs] of byFile) {
      out(`\n${file}`);
      for (const v of vs) {
        const mark = v.severity === "error" ? "✗" : "!";
        const sug = v.suggestion ? `  → ${v.suggestion}` : "";
        out(
          `  ${mark} ${`${v.line}:${v.column}`.padEnd(7)} ${v.rule.padEnd(17)} ${v.found}${sug}`,
        );
      }
    }
    const errors = results.filter((r) => r.v.severity === "error").length;
    const base = suppressed > 0 ? `, ${suppressed} baselined` : "";
    out(
      `\narrow: ${errors} error(s), ${results.length - errors} advisory in ${byFile.size} file(s)${base}.`,
    );
  }

  // Drift analytics — counts + rule ids only, never source. Opt-in (a token
  // must exist), capped at 2s, and never able to change the exit code.
  await maybeIngest(loaded, args, { files: files.length, results, suppressed });

  return results.some((r) => r.v.severity === "error") ? 1 : 0;
}

/**
 * Render violations as a correction protocol for the coding agent itself:
 * imperative, numbered, one line per fix, followed by ONLY the system facts
 * the violated rules need. Pipe it straight back into the agent that wrote the
 * code (`arrow check --agent src/ | pbcopy`, a hook, or a CI comment) and the
 * loop closes without a human reformatting anything.
 */
function renderAgent(
  results: Array<{ file: string; v: Violation }>,
  fileCount: number,
  suppressed: number,
  system: ArrowSystem,
  tokens: Tokens | undefined,
): string {
  if (results.length === 0) {
    const note = suppressed > 0 ? ` ${suppressed} pre-existing baselined.` : "";
    return `arrow check: clean — ${fileCount} file(s) on-system. No corrections needed.${note}`;
  }

  const errors = results.filter((r) => r.v.severity === "error").length;
  const lines: string[] = [
    `ARROW CORRECTIONS — ${errors} error(s), ${results.length - errors} advisory across ${fileCount} file(s).`,
    "Apply every correction below, changing nothing else, then re-run `arrow check`.",
  ];

  const byFile = new Map<string, Violation[]>();
  for (const r of results) {
    const list = byFile.get(r.file) ?? [];
    list.push(r.v);
    byFile.set(r.file, list);
  }

  let n = 0;
  const violated = new Set<string>();
  for (const [file, vs] of byFile) {
    lines.push("", `${file}:`);
    for (const v of vs) {
      violated.add(v.rule);
      n += 1;
      const tag = v.severity === "advisory" ? " (advisory)" : "";
      lines.push(
        `  ${n}. L${v.line} \`${v.found}\` → ${v.suggestion ?? v.message}${tag}`,
      );
    }
  }

  // Minimal system excerpt — only the facts the violated rules reference.
  const facts: string[] = [];
  if (violated.has("spacing-step") && system.space.length > 0)
    facts.push(`space scale (px): ${system.space.join(" ")}`);
  if (violated.has("type-scale") && system.type.length > 0)
    facts.push(`type scale (px): ${system.type.join(" ")}`);
  if (violated.has("radius-step") && system.radius.length > 0)
    facts.push(
      `radius: ${system.radius.map((r) => `${r.name}=${r.px}`).join(" ")}`,
    );
  if (violated.has("no-raw-color") && system.colors.length > 0)
    facts.push(
      `color intents: ${system.colors
        .map((c) => `color.${c.name}=${resolveRef(c.ref, tokens) ?? c.ref}`)
        .join(" ")}`,
    );
  if (
    (violated.has("unknown-variant") ||
      violated.has("no-raw-component") ||
      violated.has("action-once")) &&
    system.components.length > 0
  )
    facts.push(
      `components: ${system.components
        .map(
          (c) =>
            `<${c.name}>${c.variants.length > 0 ? ` [${c.variants.join("|")}]` : ""}`,
        )
        .join(" ")}`,
    );
  if (facts.length > 0)
    lines.push("", "system constraints:", ...facts.map((f) => `- ${f}`));

  const whys = system.rules.filter((r) => violated.has(r.id) && r.why);
  if (whys.length > 0)
    lines.push(
      "",
      "why these rules exist:",
      ...whys.map((r) => `- ${r.id}: ${r.why}`),
    );

  if (suppressed > 0)
    lines.push(
      "",
      `(${suppressed} pre-existing violation(s) are baselined — leave them.)`,
    );
  return lines.join("\n");
}

async function maybeIngest(
  loaded: Loaded,
  args: Args,
  stats: {
    files: number;
    results: Array<{ file: string; v: Violation }>;
    suppressed: number;
  },
): Promise<void> {
  const cfg = loadConfig();
  if (cfg.analytics === false) return;
  // Remote systems report by default (that's the hosted product working);
  // local-only setups must opt in with { "analytics": true }.
  if (!loaded.remote && cfg.analytics !== true) return;
  const { host, token } = resolveAuth(args);
  if (!token) return;

  const rules: Record<string, number> = {};
  let errors = 0;
  let advisories = 0;
  for (const { v } of stats.results) {
    rules[v.rule] = (rules[v.rule] ?? 0) + 1;
    if (v.severity === "error") errors += 1;
    else advisories += 1;
  }
  const payload: IngestPayload = {
    ...(loaded.remote
      ? { systemSlug: loaded.remote.slug, systemVersion: loaded.remote.version }
      : {}),
    ...repoMeta(),
    agent: detectAgent(),
    filesScanned: stats.files,
    errorCount: errors,
    advisoryCount: advisories,
    baselinedCount: stats.suppressed,
    rules,
  };
  await sendIngest(payload, { host, token });
}

/**
 * Which tool invoked this check — env fingerprints only, no code inspection.
 * Teams run several assistants at once; per-tool drift segmentation ("which
 * assistant breaks spacing most") needs provenance recorded at the source,
 * not guessed later from commit forensics. A tool name, never anything more.
 */
function detectAgent(): string {
  const env = process.env;
  if (env.GITHUB_ACTIONS) return "github-actions";
  if (env.CLAUDECODE || env.CLAUDE_CODE) return "claude-code";
  if (env.CURSOR_TRACE_ID || env.CURSOR_AGENT) return "cursor";
  if (env.CODEX_SANDBOX) return "codex";
  if (env.AIDER_MODEL) return "aider";
  if (env.CI) return "ci";
  if (env.TERM_PROGRAM === "vscode") return "vscode-terminal";
  return "cli";
}

async function cmdFix(args: Args): Promise<number> {
  const { system, tokens } = await loadSystem(args.system, args);
  const files = collectFiles(args.positionals);
  if (files.length === 0)
    fail('no files matched. e.g. `arrow fix "src/**/*.tsx"`');

  let total = 0;
  const touched: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const { output, changes } = fixCode(src, system, { tokens });
    if (changes.length === 0) continue;
    total += changes.length;
    touched.push(f);
    if (!args.dryRun) writeFileSync(f, output);
    out(`\n${f}${args.dryRun ? "  (dry run)" : ""}`);
    for (const c of changes)
      out(`  ${c.rule.padEnd(17)} ${c.from}  →  ${c.to}`);
  }
  const verb = args.dryRun ? "would fix" : "fixed";
  out(`\narrow: ${verb} ${total} issue(s) in ${touched.length} file(s).`);
  return 0;
}

async function cmdBaseline(args: Args): Promise<number> {
  const { system, tokens, rules } = await loadSystem(args.system, args);
  const files = collectFiles(
    args.positionals.length > 0 ? args.positionals : ["."],
  );
  if (files.length === 0) fail("no files matched to baseline.");
  const entries: Record<string, number> = {};
  for (const f of files)
    for (const v of validate(readFileSync(f, "utf8"), system, {
      tokens,
      rules,
    })) {
      const fp = fingerprintViolation(f, v);
      entries[fp] = (entries[fp] ?? 0) + 1;
    }
  const total = Object.values(entries).reduce((a, b) => a + b, 0);
  const outPath = ".arrow-baseline.json";
  writeFileSync(
    outPath,
    `${JSON.stringify({ version: 1, createdAt: new Date().toISOString(), entries }, null, 2)}\n`,
  );
  out(
    `arrow: baselined ${total} existing violation(s) across ${files.length} file(s) → ${outPath}`,
  );
  out(
    "new violations are now reported; existing ones are ignored. commit this file.",
  );
  return 0;
}

async function cmdContext(args: Args): Promise<number> {
  const { system, tokens, source } = await loadSystem(args.system, args);

  // `arrow context src/Button.tsx` — scope the component grammar to what those
  // files actually reference, so the agent's window holds the relevant slice
  // instead of the whole catalog. Scales/colors/rules always ship (small).
  const focus = new Set<string>();
  for (const f of args.positionals) {
    if (!existsSync(f) || !statSync(f).isFile()) fail(`file not found: ${f}`);
    const src = readFileSync(f, "utf8");
    for (const c of system.components) {
      const safe = c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${safe}\\b`).test(src)) focus.add(c.name);
    }
  }

  out(
    compileContext(system, tokens, {
      ...(focus.size > 0 ? { focus: [...focus] } : {}),
      stamp: systemStamp(source, tokens),
    }),
  );
  return 0;
}

/**
 * The team's precedent log: every `arrow-disable` is a decision someone made
 * against a rule, with (ideally) a reason. Collected, they are auditable
 * institutional memory — in code you control, not in an agent's opaque
 * accumulated context — and the raw material for evolving the system itself:
 * five suppressions with the same reason are a missing scale step or rule tweak.
 */
async function cmdDecisions(args: Args): Promise<number> {
  const files = collectFiles(
    args.positionals.length > 0 ? args.positionals : ["."],
  );
  if (files.length === 0)
    fail('no files matched. e.g. `arrow decisions "src/**/*.tsx"`');

  const all: Array<{ file: string; d: Decision }> = [];
  for (const f of files)
    for (const d of extractDecisions(readFileSync(f, "utf8")))
      all.push({ file: f, d });

  if (args.json) {
    out(JSON.stringify(all, null, 2));
    return 0;
  }
  if (all.length === 0) {
    out(
      `arrow: no decisions found in ${files.length} file(s) — nothing has been overruled.`,
    );
    return 0;
  }
  out(
    `arrow decisions — ${all.length} recorded overrule(s) in ${files.length} file(s)\n`,
  );
  for (const { file, d } of all) {
    const scope = d.rules.length > 0 ? d.rules.join(", ") : "whole line";
    out(
      `  ${`${file}:${d.line}`.padEnd(42)} ${scope.padEnd(18)} ${d.reason ?? "— no reason given"}`,
    );
  }
  const unreasoned = all.filter(({ d }) => !d.reason).length;
  if (unreasoned > 0)
    out(
      `\n${unreasoned} decision(s) carry no reason — future sessions (human or agent) can't learn from them. Add one: // arrow-disable-line <rule> (why)`,
    );
  return 0;
}

/**
 * A seeded creative brief: one reproducible point inside the system's creative
 * envelope. Same seed, same brief — exploration you can pin. Generate a few
 * seeds, compare, keep the winner's seed in the ticket/PR so the direction is
 * addressable instead of "whatever the model felt like".
 */
async function cmdBrief(args: Args): Promise<number> {
  const { system, tokens, source } = await loadSystem(args.system, args);
  const seed = args.seed ?? Date.now() % 100_000;
  const rng = mulberry32(seed);
  const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)] as T;

  const lines: string[] = [];
  lines.push(
    `# Creative brief — ${system.name} v${system.version} (seed ${seed})`,
  );
  lines.push("");

  if (system.vary.length > 0) {
    const axes = [...system.vary];
    const chosen: string[] = [];
    while (chosen.length < Math.min(2, axes.length)) {
      const i = Math.floor(rng() * axes.length);
      chosen.push(...axes.splice(i, 1));
    }
    lines.push("Lean into, this time:");
    for (const c of chosen) lines.push(`- ${c}`);
  } else {
    lines.push(
      "The system declares no `vary:` envelope — every generation will regress toward the safe median. Add one to license variation.",
    );
  }

  const accents = system.colors.filter((c) => c.name !== "error");
  if (accents.length > 0) {
    const a = pick(accents);
    const val = resolveRef(a.ref, tokens);
    lines.push(
      "",
      `Palette anchor: color.${a.name}${val ? ` (${val})` : ""} — use it decisively${a.meaning ? `; it means "${a.meaning}"` : ""}.`,
    );
  }
  if (system.space.length >= 4) {
    const mid = Math.floor(system.space.length / 2);
    const dense = system.space.slice(1, mid);
    const airy = system.space.slice(mid);
    lines.push(
      `Rhythm: dense zones on ${pick(dense)}px, breathing zones on ${pick(airy)}px — commit to the contrast.`,
    );
  }
  if (system.type.length >= 2) {
    lines.push(
      `Type gesture: pair ${system.type[0]}px supporting text with a decisive ${system.type[system.type.length - 1]}px statement where the view earns it.`,
    );
  }

  lines.push(
    "",
    "Every constraint still applies (`arrow context` is the contract; `arrow check` will hold you to it).",
    `Reproduce this direction: arrow brief --seed ${seed} · system-stamp: ${systemStamp(source, tokens)}`,
  );
  out(lines.join("\n"));
  return 0;
}

/** Deterministic PRNG — the whole point of a seeded brief is reproducibility. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ─────────────────────────────── cloud ──────────────────────────────── */

async function cmdLogin(args: Args): Promise<number> {
  const host = (args.host ?? process.env.ARROW_HOST ?? DEFAULT_HOST).replace(
    /\/+$/,
    "",
  );
  let token = args.token ?? null;
  if (!token)
    token = await promptSecret(`token for ${host} (dashboard → Tokens): `);
  if (!token || !token.startsWith("arrow_")) {
    fail(
      "that does not look like an Arrow token (they start with arrow_). create one in the dashboard under Tokens.",
    );
  }
  const path = saveCredentials({ host, token });
  out(`arrow: logged in to ${host}`);
  out(`credentials stored in ${path} — remove with \`arrow logout\``);
  return 0;
}

function cmdLogout(): number {
  out(
    clearCredentials()
      ? `arrow: logged out (removed ${join(arrowHome(), "credentials.json")})`
      : "arrow: no stored credentials.",
  );
  return 0;
}

async function cmdPublish(args: Args): Promise<number> {
  const cfg = loadConfig();
  const target = args.to ?? cfg.publish;
  if (!target)
    fail(
      'no publish target. pass --to @org/system or add { "publish": "@org/system" } to arrow.config.json',
    );
  const handle = parseHandle(target);
  if (!handle) fail(`invalid publish target: ${target} (expected @org/system)`);
  if (handle.version)
    fail(
      "a publish target cannot pin a version — the version comes from the .arrow header",
    );

  const sysPath =
    args.system ??
    (cfg.system && !cfg.system.startsWith("@") ? cfg.system : undefined);
  if (!sysPath)
    fail(
      "pass --system <file.arrow> — the configured system is a registry handle; publish needs the local source",
    );
  if (!existsSync(sysPath)) fail(`system file not found: ${sysPath}`);
  const arrowSource = readFileSync(sysPath, "utf8");
  const local = parse(arrowSource);

  let dtcg: Tokens = {};
  if (local.tokensPath) {
    const tp = join(dirname(sysPath), local.tokensPath);
    if (existsSync(tp)) {
      try {
        dtcg = flattenTokens(JSON.parse(readFileSync(tp, "utf8")));
      } catch {
        err(
          `arrow: warning — could not parse tokens at ${tp}; publishing without values`,
        );
      }
    } else {
      err(
        `arrow: warning — tokens file not found: ${tp}; publishing without values`,
      );
    }
  }

  const { host, token } = resolveAuth(args);
  if (!token)
    fail(
      "not logged in. run `arrow login` or set ARROW_TOKEN (needs registry:write).",
    );

  try {
    const res = await publishRemote(handle, {
      arrowSource,
      tokens: dtcg,
      visibility: args.visibility,
      host,
      token,
    });
    const at = `${res.system}@${res.version}`;
    const hash = `${res.contentHash.slice(0, 12)}…`;
    if (!res.created) {
      out(
        `arrow: ${at} already has exactly this content (${hash}) — nothing to publish${res.isLatest ? "; it is latest" : ""}.`,
      );
    } else if (res.status === "pending") {
      out(
        `arrow: submitted ${at} for review (${hash}) — change review is on for this org.`,
      );
      out(
        "an admin approves it in the dashboard; until then the last approved version serves.",
      );
    } else {
      out(`arrow: published ${at} (${hash})${res.isLatest ? " → latest" : ""}`);
      out(
        `point repos at it with { "system": "${res.system}" } in arrow.config.json`,
      );
    }
    return 0;
  } catch (e) {
    if (e instanceof CloudError)
      fail(e.hint ? `${e.message}\n       ${e.hint}` : e.message);
    throw e;
  }
}

/** Read a secret from the terminal without echoing it. */
async function promptSecret(question: string): Promise<string> {
  const { createInterface } = await import("node:readline");
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
    });
    process.stderr.write(question);
    const mutable = rl as unknown as { _writeToOutput?: (s: string) => void };
    mutable._writeToOutput = () => {};
    rl.question("", (answer) => {
      process.stderr.write("\n");
      rl.close();
      resolve(answer.trim());
    });
  });
}

function cmdExplain(args: Args): number {
  const id = args.positionals[0];
  if (!id) {
    out("rules:");
    for (const r of RULES)
      out(`  ${r.id.padEnd(18)} ${r.severity.padEnd(9)} ${r.summary}`);
    out("\nrun `arrow explain <rule>` for how to fix one.");
    return 0;
  }
  const doc = explainRule(id);
  if (!doc) fail(`unknown rule: ${id}. run \`arrow explain\` to list rules.`);
  out(`${doc.id}  (${doc.severity})\n`);
  out(`what: ${doc.summary}`);
  out(`fix:  ${doc.fix}`);
  return 0;
}

function cmdMcp(args: Args): number {
  const snippet = `${JSON.stringify({ mcpServers: { arrow: { command: "npx", args: ["-y", "@arrow71/mcp"] } } }, null, 2)}`;
  if (args.positionals[0] === "install") {
    const client = args.positionals[1] ?? "cursor";
    if (client === "cursor") {
      mkdirSync(".cursor", { recursive: true });
      writeFileSync(".cursor/mcp.json", `${snippet}\n`);
      out(
        "arrow: wrote .cursor/mcp.json (project-scoped). Restart Cursor to load the server.",
      );
      return 0;
    }
    if (client === "claude") {
      out(
        "Add this to your Claude Desktop config (claude_desktop_config.json):",
      );
      out(
        "  macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json",
      );
      out("  Windows: %APPDATA%\\Claude\\claude_desktop_config.json\n");
      out(snippet);
      return 0;
    }
    fail(`unknown client: ${client}. supported: cursor, claude.`);
  }
  out("Arrow MCP server — add to your client config:\n");
  out(snippet);
  out("\nclients:");
  out("  arrow mcp install cursor   # writes .cursor/mcp.json");
  out("  arrow mcp install claude   # prints config + path");
  out("\nthe server reads arrow.config.json from the project root.");
  return 0;
}

/* ─────────────────────────────── init ───────────────────────────────── */

function cmdInit(args: Args): number {
  const outFile = args.out ?? "design.arrow";
  if (existsSync(outFile) && !args.force)
    fail(`${outFile} already exists. use --force to overwrite.`);

  const dtcgFile =
    args.tokens ??
    autoDetect(["tokens.dtcg.json", "design-tokens.json", "tokens.json"]);
  const twFile = args.tailwind ?? autoDetect(["tailwind.config.json"]);
  const name = titleCase(basename(process.cwd()) || "System");

  let arrowText: string;
  if (dtcgFile && existsSync(dtcgFile)) {
    const tokens = flattenTokens(JSON.parse(readFileSync(dtcgFile, "utf8")));
    arrowText = starterFromTokens(
      name,
      tokens,
      relative(".", dtcgFile) || dtcgFile,
    );
    out(`arrow: imported tokens from ${dtcgFile}`);
  } else if (twFile && existsSync(twFile)) {
    const cfg = JSON.parse(readFileSync(twFile, "utf8")) as TailwindConfig;
    const { dtcg, arrow } = starterFromTailwind(name, cfg);
    writeFileSync("tokens.dtcg.json", `${JSON.stringify(dtcg, null, 2)}\n`);
    arrowText = arrow;
    out(`arrow: imported ${twFile} → tokens.dtcg.json`);
  } else {
    arrowText = starterTemplate(name);
    out(
      "arrow: no tokens/tailwind config found — wrote a starter template to edit.",
    );
  }

  writeFileSync(outFile, arrowText);
  writeFileSync(
    "arrow.config.json",
    `${JSON.stringify({ system: outFile }, null, 2)}\n`,
  );

  out(`\nwrote:`);
  out(`  ${outFile}            ← review the lines marked "# review"`);
  out(`  arrow.config.json    ← { "system": "${outFile}" }`);
  out(`\nnext:`);
  out(`  1. open ${outFile} and confirm the intents/scales`);
  out(`  2. arrow check "src/**/*.{tsx,jsx,css}"`);
  out(`  3. arrow context   # paste into your agent, or wire the MCP server`);
  return 0;
}

function autoDetect(candidates: string[]): string | undefined {
  for (const c of candidates) if (existsSync(c)) return c;
  // scan cwd for *.dtcg.json
  try {
    const hit = readdirSync(".").find((f) => f.endsWith(".dtcg.json"));
    if (hit) return hit;
  } catch {
    // ignore
  }
  return undefined;
}

function colorPaths(tokens: Tokens): string[] {
  return Object.keys(tokens).filter(
    (k) => /^#|rgb|hsl/i.test(tokens[k] ?? "") || k.includes("color"),
  );
}

function pick(paths: string[], re: RegExp): string | undefined {
  return paths.find((p) => re.test(p));
}

function guessIntents(
  paths: string[],
): Array<{ name: string; ref: string; meaning: string }> {
  const intents: Array<{ name: string; ref: string; meaning: string }> = [];
  const add = (name: string, re: RegExp, meaning: string): void => {
    const p = pick(paths, re);
    if (p) intents.push({ name, ref: `{${p}}`, meaning });
  };
  add("action", /(action|primary|brand|blue|indigo|violet)/i, "primary action");
  add(
    "error",
    /(error|danger|destructive|red|rose)/i,
    "destructive / validation only",
  );
  add(
    "success",
    /(success|positive|green|emerald|teal)/i,
    "success / confirmation",
  );
  add(
    "text",
    /(text|foreground|ink|gray|grey|slate|zinc|neutral)/i,
    "default body text",
  );
  return intents;
}

function dims(tokens: Tokens, re: RegExp): number[] {
  const vals = Object.entries(tokens)
    .filter(([k]) => re.test(k))
    .map(([, v]) => toPx(v))
    .filter((n): n is number => n !== undefined);
  return [...new Set(vals)].sort((a, b) => a - b);
}

function starterFromTokens(
  name: string,
  tokens: Tokens,
  tokensRel: string,
): string {
  const paths = colorPaths(tokens);
  const intents = guessIntents(paths);
  const space = orDefault(
    dims(tokens, /(space|spacing|gap|size\.)/i),
    [0, 2, 4, 8, 12, 16, 24, 32, 48, 64],
  );
  const type = orDefault(
    dims(tokens, /(font.?size|text|type)/i),
    [12, 14, 16, 20, 24, 32, 48],
  );
  const radius = radiusFromTokens(tokens);
  return renderArrow(name, tokensRel, intents, space, type, radius);
}

function radiusFromTokens(tokens: Tokens): Array<{ name: string; px: number }> {
  const r = Object.entries(tokens)
    .filter(([k]) => /(radius|rounded|corner)/i.test(k))
    .map(([k, v]) => ({ name: lastSeg(k), px: toPx(v) }))
    .filter((x): x is { name: string; px: number } => x.px !== undefined);
  return r.length > 0
    ? dedupeByName(r)
    : [
        { name: "sm", px: 4 },
        { name: "md", px: 8 },
        { name: "lg", px: 16 },
      ];
}

interface TailwindConfig {
  theme?: Record<string, unknown> & { extend?: Record<string, unknown> };
}

function starterFromTailwind(
  name: string,
  cfg: TailwindConfig,
): { dtcg: unknown; arrow: string } {
  const theme = {
    ...(cfg.theme ?? {}),
    ...((cfg.theme?.extend as Record<string, unknown>) ?? {}),
  };
  const flatColors = flattenTwColors(
    (theme.colors as Record<string, unknown>) ?? {},
    "color",
  );
  const dtcg = nestDtcg(flatColors);
  const paths = Object.keys(flatColors);
  const intents = guessIntents(paths);
  const space = orDefault(
    objToPx(theme.spacing as Record<string, unknown>),
    [0, 2, 4, 8, 12, 16, 24, 32, 48, 64],
  );
  const type = orDefault(
    objToPx(theme.fontSize as Record<string, unknown>),
    [12, 14, 16, 20, 24, 32, 48],
  );
  const radius = radiusFromObj(
    (theme.borderRadius as Record<string, unknown>) ?? {},
  );
  return {
    dtcg,
    arrow: renderArrow(name, "tokens.dtcg.json", intents, space, type, radius),
  };
}

function renderArrow(
  name: string,
  tokensRel: string,
  intents: Array<{ name: string; ref: string; meaning: string }>,
  space: number[],
  type: number[],
  radius: Array<{ name: string; px: number }>,
): string {
  const lines: string[] = [];
  lines.push(`arrow "${name}" v0.1`);
  lines.push(`uses tokens "${tokensRel}"`);
  lines.push("");
  lines.push("color:   # review — confirm these intent → token mappings");
  if (intents.length === 0)
    lines.push('  # action -> {color.blue.60} : "primary action"');
  for (const it of intents)
    lines.push(`  ${it.name.padEnd(7)} -> ${it.ref} : "${it.meaning}"`);
  lines.push("");
  lines.push(`space: ${space.join(" ")}   # review`);
  lines.push(`type:  ${type.join(" ")}   # review`);
  lines.push("");
  lines.push("radius:   # review");
  lines.push(`  ${radius.map((r) => `${r.name} -> ${r.px}`).join("   ")}`);
  lines.push("");
  lines.push('rule no-raw-color     : "no hex literals; use a color intent"');
  lines.push('rule spacing-step     : "spacing on the scale"');
  lines.push('rule type-scale       : "font-size on the type scale"');
  lines.push('rule radius-step      : "border-radius is a named radius"');
  lines.push('rule no-raw-component : "use components, not raw HTML"');
  lines.push("");
  lines.push("component Button:   # review — your real component");
  lines.push('  intent   "the primary action trigger"');
  lines.push("  variants primary secondary ghost");
  lines.push("  never");
  lines.push('    - "set background to a raw color"');
  return `${lines.join("\n")}\n`;
}

function starterTemplate(name: string): string {
  return renderArrow(
    name,
    "tokens.dtcg.json",
    [],
    [0, 2, 4, 8, 12, 16, 24, 32, 48, 64],
    [12, 14, 16, 20, 24, 32, 48],
    [
      { name: "sm", px: 4 },
      { name: "md", px: 8 },
      { name: "lg", px: 16 },
    ],
  );
}

/* ───────────────────────── importer utilities ───────────────────────── */

function toPx(v: unknown): number | undefined {
  if (typeof v === "number") return Math.round(v);
  if (Array.isArray(v)) return toPx(v[0]);
  if (typeof v !== "string") return undefined;
  const m = v.trim().match(/^(-?\d*\.?\d+)(px|rem|em)?$/);
  if (!m) return undefined;
  const n = Number.parseFloat(m[1] ?? "");
  if (!Number.isFinite(n)) return undefined;
  return m[2] === "rem" || m[2] === "em" ? Math.round(n * 16) : Math.round(n);
}

function objToPx(obj: Record<string, unknown> | undefined): number[] {
  if (!obj) return [];
  const vals = Object.values(obj)
    .map(toPx)
    .filter((n): n is number => n !== undefined);
  return [...new Set(vals)].sort((a, b) => a - b);
}

function radiusFromObj(
  obj: Record<string, unknown>,
): Array<{ name: string; px: number }> {
  const r = Object.entries(obj)
    .map(([k, v]) => ({ name: k === "DEFAULT" ? "md" : k, px: toPx(v) }))
    .filter((x): x is { name: string; px: number } => x.px !== undefined);
  return r.length > 0
    ? dedupeByName(r)
    : [
        { name: "sm", px: 4 },
        { name: "md", px: 8 },
        { name: "lg", px: 16 },
      ];
}

function flattenTwColors(
  colors: Record<string, unknown>,
  prefix: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(colors)) {
    const key = `${prefix}.${k}`;
    if (typeof v === "string") out[key] = v;
    else if (v && typeof v === "object")
      Object.assign(out, flattenTwColors(v as Record<string, unknown>, key));
  }
  return out;
}

function nestDtcg(flat: Record<string, string>): unknown {
  const root: Record<string, unknown> = {};
  for (const [path, val] of Object.entries(flat)) {
    const parts = path.split(".");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i] ?? "";
      node[seg] ??= {};
      node = node[seg] as Record<string, unknown>;
    }
    node[parts[parts.length - 1] ?? ""] = { $value: val, $type: "color" };
  }
  return root;
}

function orDefault(arr: number[], fallback: number[]): number[] {
  return arr.length > 0 ? arr : fallback;
}
function lastSeg(path: string): string {
  return path.split(".").pop() ?? path;
}
function dedupeByName(
  arr: Array<{ name: string; px: number }>,
): Array<{ name: string; px: number }> {
  const seen = new Map<string, number>();
  for (const { name, px } of arr) if (!seen.has(name)) seen.set(name, px);
  return [...seen].map(([name, px]) => ({ name, px }));
}
function titleCase(s: string): string {
  return s
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/* ──────────────────────────────── main ──────────────────────────────── */

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) return out(`arrow ${VERSION}`);
  if (args.help || args.command === "") return out(HELP);

  switch (args.command) {
    case "init":
      return process.exit(cmdInit(args));
    case "check":
      return process.exit(await cmdCheck(args));
    case "fix":
      return process.exit(await cmdFix(args));
    case "baseline":
      return process.exit(await cmdBaseline(args));
    case "context":
      return process.exit(await cmdContext(args));
    case "brief":
      return process.exit(await cmdBrief(args));
    case "decisions":
      return process.exit(await cmdDecisions(args));
    case "explain":
      return process.exit(cmdExplain(args));
    case "mcp":
      return process.exit(cmdMcp(args));
    case "login":
      return process.exit(await cmdLogin(args));
    case "logout":
      return process.exit(cmdLogout());
    case "publish":
      return process.exit(await cmdPublish(args));
    default:
      fail(`unknown command: ${args.command}. run \`arrow --help\`.`);
  }
}

await main();
