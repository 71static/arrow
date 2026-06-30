#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, extname, basename, relative } from 'node:path';
import process from 'node:process';
import { execSync } from 'node:child_process';
import {
  parse,
  validate,
  fix as fixCode,
  compileContext,
  flattenTokens,
  explainRule,
  fingerprintViolation,
  RULES,
  VERSION,
  type ArrowSystem,
  type Tokens,
  type Violation,
  type Severity,
} from '@arrow71/core';

/* ─────────────────────────────── args ───────────────────────────────── */

interface Args {
  command: string;
  positionals: string[];
  system?: string;
  out?: string;
  tailwind?: string;
  tokens?: string;
  json: boolean;
  dryRun: boolean;
  force: boolean;
  staged: boolean;
  noBaseline: boolean;
  baseline?: string;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    command: '',
    positionals: [],
    json: false,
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
    if (t === '--help' || t === '-h') a.help = true;
    else if (t === '--version' || t === '-v') a.version = true;
    else if (t === '--json') a.json = true;
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--force') a.force = true;
    else if (t === '--staged') a.staged = true;
    else if (t === '--no-baseline') a.noBaseline = true;
    else if (t === '--baseline') a.baseline = argv[++i];
    else if (t === '--system') a.system = argv[++i];
    else if (t === '--out') a.out = argv[++i];
    else if (t === '--tailwind') a.tailwind = argv[++i];
    else if (t === '--tokens') a.tokens = argv[++i];
    else if (t.startsWith('-')) fail(`unknown flag: ${t}`);
    else if (a.command === '') a.command = t;
    else a.positionals.push(t);
  }
  return a;
}

const HELP = `arrow — keep AI-generated UI on your design system

usage:
  arrow init [--tokens <dtcg.json>] [--tailwind <config.json>] [--out design.arrow]
                                          generate a starter .arrow + arrow.config.json
  arrow check <files|globs...> [--json] [--staged]  validate; non-zero exit on errors (CI)
  arrow fix   <files|globs...> [--dry-run]          apply safe autofixes
  arrow baseline [files|globs...]                    snapshot existing violations to ignore later
  arrow context                                      print the compiled agent context
  arrow explain [rule]                               explain a rule (or list all)
  arrow mcp [install cursor|claude]                  print or install the MCP server config
  arrow --version | --help

options:
  --system <file>     path to the .arrow system (else arrow.config.json → "system")
  --staged            check only git-staged files (for pre-commit hooks)
  --no-baseline       ignore .arrow-baseline.json
  --baseline <file>   use a specific baseline file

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
  rules: Record<string, Severity | 'off'>;
}

interface ArrowConfig {
  system?: string;
  rules?: Record<string, Severity | 'off'>;
}

function loadConfig(): ArrowConfig {
  if (!existsSync('arrow.config.json')) return {};
  try {
    return JSON.parse(readFileSync('arrow.config.json', 'utf8')) as ArrowConfig;
  } catch {
    err('arrow: warning — arrow.config.json is malformed; ignoring it.');
    return {};
  }
}

function loadSystem(explicit: string | undefined): Loaded {
  const cfg = loadConfig();
  const path = explicit ?? cfg.system;
  if (!path)
    fail('no system. run `arrow init`, pass --system <file.arrow>, or add it to arrow.config.json');
  if (!existsSync(path)) fail(`system file not found: ${path}`);

  const system = parse(readFileSync(path, 'utf8'));
  let tokens: Tokens | undefined;
  if (system.tokensPath) {
    const tokenPath = join(dirname(path), system.tokensPath);
    if (existsSync(tokenPath)) {
      try {
        tokens = flattenTokens(JSON.parse(readFileSync(tokenPath, 'utf8')));
      } catch {
        err(`arrow: warning — could not parse tokens at ${tokenPath}`);
      }
    } else {
      err(`arrow: warning — tokens file not found: ${tokenPath}`);
    }
  }
  return { system, tokens, systemPath: path, rules: cfg.rules ?? {} };
}

/* ───────────────────────── file collection ──────────────────────────── */

const CODE_EXT = new Set([
  '.tsx',
  '.jsx',
  '.ts',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.scss',
  '.html',
  '.vue',
  '.svelte',
]);
const DEFAULT_IGNORES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'out',
  'coverage',
  '.turbo',
]);

function gitignore(): RegExp[] {
  if (!existsSync('.gitignore')) return [];
  return readFileSync('.gitignore', 'utf8')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('#'))
    .map(globToRegExp);
}

function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/^\//, '').replace(/\/$/, '');
  const body = g
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, 'GLOBSTARSLASH')
    .replace(/\*\*/g, 'GLOBSTARALL')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/GLOBSTARSLASH/g, '(?:[^/]+/)*')
    .replace(/GLOBSTARALL/g, '.*');
  return new RegExp(`(^|/)${body}(/|$)`);
}

function walk(dir: string, ignores: RegExp[], acc: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.') {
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
  for (const p of patterns) {
    if (existsSync(p) && statSync(p).isFile()) {
      found.add(p);
    } else if (existsSync(p) && statSync(p).isDirectory()) {
      const acc: string[] = [];
      walk(p, ignores, acc);
      for (const f of acc) found.add(f);
    } else if (/[*?]/.test(p)) {
      const base = p.split('/').slice(0, firstWildcard(p)).join('/') || '.';
      const re = globToRegExp(p);
      const acc: string[] = [];
      walk(base, ignores, acc);
      for (const f of acc) if (re.test(f)) found.add(f);
    }
  }
  return [...found].filter(
    (f) => CODE_EXT.has(extname(f)) && !ignores.some((r) => r.test(f)) && !isIgnoredPath(f),
  );
}

function firstWildcard(p: string): number {
  const segs = p.split('/');
  const idx = segs.findIndex((s) => /[*?]/.test(s));
  return idx === -1 ? segs.length : idx;
}
function isIgnoredPath(f: string): boolean {
  return f.split('/').some((seg) => DEFAULT_IGNORES.has(seg));
}

function stagedFiles(): string[] {
  let outp = '';
  try {
    outp = execSync('git -c core.quotePath=false diff --cached --name-only --diff-filter=ACMR -z', {
      encoding: 'utf8',
    });
  } catch {
    fail('`--staged` needs a git repo with staged changes.');
  }
  return outp
    .split('\0')
    .map((s) => s.trim())
    .filter((f) => f.length > 0 && existsSync(f) && CODE_EXT.has(extname(f)));
}

function loadBaseline(path: string): Record<string, number> {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as { entries?: Record<string, number> };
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

function cmdCheck(args: Args): number {
  const { system, tokens, rules } = loadSystem(args.system);
  const files = args.staged ? stagedFiles() : collectFiles(args.positionals);
  if (files.length === 0) {
    if (args.staged) {
      out('arrow: no staged files to check.');
      return 0;
    }
    fail('no files matched. e.g. `arrow check "src/**/*.tsx"`');
  }

  let results: Array<{ file: string; v: Violation }> = [];
  for (const f of files)
    for (const v of validate(readFileSync(f, 'utf8'), system, { tokens, rules }))
      results.push({ file: f, v });

  const baselinePath = args.baseline ?? '.arrow-baseline.json';
  let suppressed = 0;
  if (!args.noBaseline && existsSync(baselinePath)) {
    const before = results.length;
    results = applyBaseline(results, loadBaseline(baselinePath));
    suppressed = before - results.length;
  }

  if (args.json) {
    out(JSON.stringify(results, null, 2));
  } else if (results.length === 0) {
    const note = suppressed > 0 ? ` (${suppressed} baselined)` : '';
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
        const mark = v.severity === 'error' ? '✗' : '!';
        const sug = v.suggestion ? `  → ${v.suggestion}` : '';
        out(`  ${mark} ${`${v.line}:${v.column}`.padEnd(7)} ${v.rule.padEnd(17)} ${v.found}${sug}`);
      }
    }
    const errors = results.filter((r) => r.v.severity === 'error').length;
    const base = suppressed > 0 ? `, ${suppressed} baselined` : '';
    out(
      `\narrow: ${errors} error(s), ${results.length - errors} advisory in ${byFile.size} file(s)${base}.`,
    );
  }
  return results.some((r) => r.v.severity === 'error') ? 1 : 0;
}

function cmdFix(args: Args): number {
  const { system, tokens } = loadSystem(args.system);
  const files = collectFiles(args.positionals);
  if (files.length === 0) fail('no files matched. e.g. `arrow fix "src/**/*.tsx"`');

  let total = 0;
  const touched: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const { output, changes } = fixCode(src, system, { tokens });
    if (changes.length === 0) continue;
    total += changes.length;
    touched.push(f);
    if (!args.dryRun) writeFileSync(f, output);
    out(`\n${f}${args.dryRun ? '  (dry run)' : ''}`);
    for (const c of changes) out(`  ${c.rule.padEnd(17)} ${c.from}  →  ${c.to}`);
  }
  const verb = args.dryRun ? 'would fix' : 'fixed';
  out(`\narrow: ${verb} ${total} issue(s) in ${touched.length} file(s).`);
  return 0;
}

function cmdBaseline(args: Args): number {
  const { system, tokens, rules } = loadSystem(args.system);
  const files = collectFiles(args.positionals.length > 0 ? args.positionals : ['.']);
  if (files.length === 0) fail('no files matched to baseline.');
  const entries: Record<string, number> = {};
  for (const f of files)
    for (const v of validate(readFileSync(f, 'utf8'), system, { tokens, rules })) {
      const fp = fingerprintViolation(f, v);
      entries[fp] = (entries[fp] ?? 0) + 1;
    }
  const total = Object.values(entries).reduce((a, b) => a + b, 0);
  const outPath = '.arrow-baseline.json';
  writeFileSync(
    outPath,
    `${JSON.stringify({ version: 1, createdAt: new Date().toISOString(), entries }, null, 2)}\n`,
  );
  out(
    `arrow: baselined ${total} existing violation(s) across ${files.length} file(s) → ${outPath}`,
  );
  out('new violations are now reported; existing ones are ignored. commit this file.');
  return 0;
}

function cmdContext(args: Args): number {
  const { system, tokens } = loadSystem(args.system);
  out(compileContext(system, tokens));
  return 0;
}

function cmdExplain(args: Args): number {
  const id = args.positionals[0];
  if (!id) {
    out('rules:');
    for (const r of RULES) out(`  ${r.id.padEnd(18)} ${r.severity.padEnd(9)} ${r.summary}`);
    out('\nrun `arrow explain <rule>` for how to fix one.');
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
  const snippet = `${JSON.stringify({ mcpServers: { arrow: { command: 'npx', args: ['-y', '@arrow71/mcp'] } } }, null, 2)}`;
  if (args.positionals[0] === 'install') {
    const client = args.positionals[1] ?? 'cursor';
    if (client === 'cursor') {
      mkdirSync('.cursor', { recursive: true });
      writeFileSync('.cursor/mcp.json', `${snippet}\n`);
      out('arrow: wrote .cursor/mcp.json (project-scoped). Restart Cursor to load the server.');
      return 0;
    }
    if (client === 'claude') {
      out('Add this to your Claude Desktop config (claude_desktop_config.json):');
      out('  macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json');
      out('  Windows: %APPDATA%\\Claude\\claude_desktop_config.json\n');
      out(snippet);
      return 0;
    }
    fail(`unknown client: ${client}. supported: cursor, claude.`);
  }
  out('Arrow MCP server — add to your client config:\n');
  out(snippet);
  out('\nclients:');
  out('  arrow mcp install cursor   # writes .cursor/mcp.json');
  out('  arrow mcp install claude   # prints config + path');
  out('\nthe server reads arrow.config.json from the project root.');
  return 0;
}

/* ─────────────────────────────── init ───────────────────────────────── */

function cmdInit(args: Args): number {
  const outFile = args.out ?? 'design.arrow';
  if (existsSync(outFile) && !args.force)
    fail(`${outFile} already exists. use --force to overwrite.`);

  const dtcgFile =
    args.tokens ?? autoDetect(['tokens.dtcg.json', 'design-tokens.json', 'tokens.json']);
  const twFile = args.tailwind ?? autoDetect(['tailwind.config.json']);
  const name = titleCase(basename(process.cwd()) || 'System');

  let arrowText: string;
  if (dtcgFile && existsSync(dtcgFile)) {
    const tokens = flattenTokens(JSON.parse(readFileSync(dtcgFile, 'utf8')));
    arrowText = starterFromTokens(name, tokens, relative('.', dtcgFile) || dtcgFile);
    out(`arrow: imported tokens from ${dtcgFile}`);
  } else if (twFile && existsSync(twFile)) {
    const cfg = JSON.parse(readFileSync(twFile, 'utf8')) as TailwindConfig;
    const { dtcg, arrow } = starterFromTailwind(name, cfg);
    writeFileSync('tokens.dtcg.json', `${JSON.stringify(dtcg, null, 2)}\n`);
    arrowText = arrow;
    out(`arrow: imported ${twFile} → tokens.dtcg.json`);
  } else {
    arrowText = starterTemplate(name);
    out('arrow: no tokens/tailwind config found — wrote a starter template to edit.');
  }

  writeFileSync(outFile, arrowText);
  writeFileSync('arrow.config.json', `${JSON.stringify({ system: outFile }, null, 2)}\n`);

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
    const hit = readdirSync('.').find((f) => f.endsWith('.dtcg.json'));
    if (hit) return hit;
  } catch {
    // ignore
  }
  return undefined;
}

function colorPaths(tokens: Tokens): string[] {
  return Object.keys(tokens).filter(
    (k) => /^#|rgb|hsl/i.test(tokens[k] ?? '') || k.includes('color'),
  );
}

function pick(paths: string[], re: RegExp): string | undefined {
  return paths.find((p) => re.test(p));
}

function guessIntents(paths: string[]): Array<{ name: string; ref: string; meaning: string }> {
  const intents: Array<{ name: string; ref: string; meaning: string }> = [];
  const add = (name: string, re: RegExp, meaning: string): void => {
    const p = pick(paths, re);
    if (p) intents.push({ name, ref: `{${p}}`, meaning });
  };
  add('action', /(action|primary|brand|blue|indigo|violet)/i, 'primary action');
  add('error', /(error|danger|destructive|red|rose)/i, 'destructive / validation only');
  add('success', /(success|positive|green|emerald|teal)/i, 'success / confirmation');
  add('text', /(text|foreground|ink|gray|grey|slate|zinc|neutral)/i, 'default body text');
  return intents;
}

function dims(tokens: Tokens, re: RegExp): number[] {
  const vals = Object.entries(tokens)
    .filter(([k]) => re.test(k))
    .map(([, v]) => toPx(v))
    .filter((n): n is number => n !== undefined);
  return [...new Set(vals)].sort((a, b) => a - b);
}

function starterFromTokens(name: string, tokens: Tokens, tokensRel: string): string {
  const paths = colorPaths(tokens);
  const intents = guessIntents(paths);
  const space = orDefault(
    dims(tokens, /(space|spacing|gap|size\.)/i),
    [0, 2, 4, 8, 12, 16, 24, 32, 48, 64],
  );
  const type = orDefault(dims(tokens, /(font.?size|text|type)/i), [12, 14, 16, 20, 24, 32, 48]);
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
        { name: 'sm', px: 4 },
        { name: 'md', px: 8 },
        { name: 'lg', px: 16 },
      ];
}

interface TailwindConfig {
  theme?: Record<string, unknown> & { extend?: Record<string, unknown> };
}

function starterFromTailwind(name: string, cfg: TailwindConfig): { dtcg: unknown; arrow: string } {
  const theme = { ...(cfg.theme ?? {}), ...((cfg.theme?.extend as Record<string, unknown>) ?? {}) };
  const flatColors = flattenTwColors((theme.colors as Record<string, unknown>) ?? {}, 'color');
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
  const radius = radiusFromObj((theme.borderRadius as Record<string, unknown>) ?? {});
  return { dtcg, arrow: renderArrow(name, 'tokens.dtcg.json', intents, space, type, radius) };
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
  lines.push('');
  lines.push('color:   # review — confirm these intent → token mappings');
  if (intents.length === 0) lines.push('  # action -> {color.blue.60} : "primary action"');
  for (const it of intents) lines.push(`  ${it.name.padEnd(7)} -> ${it.ref} : "${it.meaning}"`);
  lines.push('');
  lines.push(`space: ${space.join(' ')}   # review`);
  lines.push(`type:  ${type.join(' ')}   # review`);
  lines.push('');
  lines.push('radius:   # review');
  lines.push(`  ${radius.map((r) => `${r.name} -> ${r.px}`).join('   ')}`);
  lines.push('');
  lines.push('rule no-raw-color     : "no hex literals; use a color intent"');
  lines.push('rule spacing-step     : "spacing on the scale"');
  lines.push('rule type-scale       : "font-size on the type scale"');
  lines.push('rule radius-step      : "border-radius is a named radius"');
  lines.push('rule no-raw-component : "use components, not raw HTML"');
  lines.push('');
  lines.push('component Button:   # review — your real component');
  lines.push('  intent   "the primary action trigger"');
  lines.push('  variants primary secondary ghost');
  lines.push('  never');
  lines.push('    - "set background to a raw color"');
  return `${lines.join('\n')}\n`;
}

function starterTemplate(name: string): string {
  return renderArrow(
    name,
    'tokens.dtcg.json',
    [],
    [0, 2, 4, 8, 12, 16, 24, 32, 48, 64],
    [12, 14, 16, 20, 24, 32, 48],
    [
      { name: 'sm', px: 4 },
      { name: 'md', px: 8 },
      { name: 'lg', px: 16 },
    ],
  );
}

/* ───────────────────────── importer utilities ───────────────────────── */

function toPx(v: unknown): number | undefined {
  if (typeof v === 'number') return Math.round(v);
  if (Array.isArray(v)) return toPx(v[0]);
  if (typeof v !== 'string') return undefined;
  const m = v.trim().match(/^(-?\d*\.?\d+)(px|rem|em)?$/);
  if (!m) return undefined;
  const n = Number.parseFloat(m[1] ?? '');
  if (!Number.isFinite(n)) return undefined;
  return m[2] === 'rem' || m[2] === 'em' ? Math.round(n * 16) : Math.round(n);
}

function objToPx(obj: Record<string, unknown> | undefined): number[] {
  if (!obj) return [];
  const vals = Object.values(obj)
    .map(toPx)
    .filter((n): n is number => n !== undefined);
  return [...new Set(vals)].sort((a, b) => a - b);
}

function radiusFromObj(obj: Record<string, unknown>): Array<{ name: string; px: number }> {
  const r = Object.entries(obj)
    .map(([k, v]) => ({ name: k === 'DEFAULT' ? 'md' : k, px: toPx(v) }))
    .filter((x): x is { name: string; px: number } => x.px !== undefined);
  return r.length > 0
    ? dedupeByName(r)
    : [
        { name: 'sm', px: 4 },
        { name: 'md', px: 8 },
        { name: 'lg', px: 16 },
      ];
}

function flattenTwColors(colors: Record<string, unknown>, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(colors)) {
    const key = `${prefix}.${k}`;
    if (typeof v === 'string') out[key] = v;
    else if (v && typeof v === 'object')
      Object.assign(out, flattenTwColors(v as Record<string, unknown>, key));
  }
  return out;
}

function nestDtcg(flat: Record<string, string>): unknown {
  const root: Record<string, unknown> = {};
  for (const [path, val] of Object.entries(flat)) {
    const parts = path.split('.');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i] ?? '';
      node[seg] ??= {};
      node = node[seg] as Record<string, unknown>;
    }
    node[parts[parts.length - 1] ?? ''] = { $value: val, $type: 'color' };
  }
  return root;
}

function orDefault(arr: number[], fallback: number[]): number[] {
  return arr.length > 0 ? arr : fallback;
}
function lastSeg(path: string): string {
  return path.split('.').pop() ?? path;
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
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/* ──────────────────────────────── main ──────────────────────────────── */

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) return out(`arrow ${VERSION}`);
  if (args.help || args.command === '') return out(HELP);

  switch (args.command) {
    case 'init':
      return process.exit(cmdInit(args));
    case 'check':
      return process.exit(cmdCheck(args));
    case 'fix':
      return process.exit(cmdFix(args));
    case 'baseline':
      return process.exit(cmdBaseline(args));
    case 'context':
      return process.exit(cmdContext(args));
    case 'explain':
      return process.exit(cmdExplain(args));
    case 'mcp':
      return process.exit(cmdMcp(args));
    default:
      fail(`unknown command: ${args.command}. run \`arrow --help\`.`);
  }
}

main();
