/**
 * @arrow71/core — the Arrow engine.
 *
 * Pure functions over a `.arrow` design system: parse → model → compile (the
 * agent context) and validate(code) → violations, plus DTCG token loading and
 * safe autofixes. No I/O; the CLI and MCP server wrap this so the engine stays
 * testable and embeddable.
 */

export const VERSION = '0.5.0';

/* ─────────────────────────────── model ──────────────────────────────── */

export type Severity = 'error' | 'advisory';

export interface ColorIntent {
  name: string;
  /** DTCG reference, e.g. "{color.blue.60}" */
  ref: string;
  meaning: string;
  /** annotation flags, e.g. "!never-decorative" */
  flags: string[];
}

export interface RadiusToken {
  name: string;
  px: number;
}

export interface RuleDecl {
  id: string;
  description: string;
  advisory: boolean;
}

export interface ArrowComponent {
  name: string;
  intent?: string;
  variants: string[];
  maps: Record<string, string>;
  must: string[];
  never: string[];
}

export interface ArrowSystem {
  name: string;
  version: string;
  /** path to the DTCG token file, relative to the .arrow file */
  tokensPath?: string;
  colors: ColorIntent[];
  space: number[];
  type: number[];
  radius: RadiusToken[];
  rules: RuleDecl[];
  components: ArrowComponent[];
}

export interface Violation {
  rule: string;
  severity: Severity;
  line: number;
  column: number;
  found: string;
  message: string;
  suggestion?: string;
}

/** Flattened DTCG tokens: dotted path → resolved value. */
export type Tokens = Record<string, string>;

export interface ValidateOptions {
  tokens?: Tokens;
  /** per-rule override: 'error' | 'advisory' | 'off' (beats the .arrow declaration) */
  rules?: Record<string, Severity | 'off'>;
}

/* ─────────────────────────────── parse ──────────────────────────────── */

const HEADER = /^arrow\s+"([^"]+)"\s+v(\S+)/;
const USES = /^uses\s+tokens\s+"([^"]+)"/;
const COLOR_LINE = /^\s*(\S+)\s*->\s*(\{[^}]+\}|\S+)\s*:\s*"([^"]*)"\s*(.*)$/;
const RADIUS_PAIR = /(\w[\w-]*)\s*->\s*(\d+)/g;
const RULE_LINE = /^rule\s+(\S+)\s*:\s*"([^"]*)"\s*(\(advisory\))?/;

export function parse(source: string): ArrowSystem {
  const system: ArrowSystem = {
    name: 'Untitled',
    version: '0',
    colors: [],
    space: [],
    type: [],
    radius: [],
    rules: [],
    components: [],
  };

  let section: 'color' | 'component' | 'radius' | null = null;
  let current: ArrowComponent | null = null;
  let sublist: 'must' | 'never' | null = null;

  for (const raw of source.split(/\r?\n/)) {
    const line = stripComment(raw);
    if (line.trim() === '') continue;

    const header = line.match(HEADER);
    if (header) {
      system.name = header[1] ?? system.name;
      system.version = header[2] ?? system.version;
      continue;
    }

    const uses = line.match(USES);
    if (uses) {
      system.tokensPath = uses[1];
      continue;
    }

    if (/^color:\s*$/.test(line)) {
      section = 'color';
      sublist = null;
      continue;
    }
    if (/^radius:\s*$/.test(line)) {
      section = 'radius';
      sublist = null;
      continue;
    }

    const space = line.match(/^space:\s*([0-9 ]+)/);
    if (space) {
      system.space = numbers(space[1] ?? '');
      section = null;
      continue;
    }
    const type = line.match(/^type:\s*([0-9 ]+)/);
    if (type) {
      system.type = numbers(type[1] ?? '');
      section = null;
      continue;
    }

    const rule = line.match(RULE_LINE);
    if (rule) {
      system.rules.push({
        id: rule[1] ?? '',
        description: rule[2] ?? '',
        advisory: Boolean(rule[3]),
      });
      section = null;
      continue;
    }

    const comp = line.match(/^component\s+(\S+)\s*:/);
    if (comp) {
      current = { name: comp[1] ?? 'Unknown', variants: [], maps: {}, must: [], never: [] };
      system.components.push(current);
      section = 'component';
      sublist = null;
      continue;
    }

    if (section === 'color') {
      const m = line.match(COLOR_LINE);
      if (m) {
        system.colors.push({
          name: m[1] ?? '',
          ref: m[2] ?? '',
          meaning: m[3] ?? '',
          flags: (m[4] ?? '').match(/!\S+/g) ?? [],
        });
      }
      continue;
    }

    if (section === 'radius') {
      for (const m of line.matchAll(RADIUS_PAIR)) {
        system.radius.push({ name: m[1] ?? '', px: Number.parseInt(m[2] ?? '', 10) });
      }
      continue;
    }

    if (section === 'component' && current) {
      const intent = line.match(/^\s*intent\s+"([^"]*)"/);
      if (intent) {
        current.intent = intent[1];
        sublist = null;
        continue;
      }
      const variants = line.match(/^\s*variants\s+(.+)$/);
      if (variants) {
        current.variants = (variants[1] ?? '').trim().split(/\s+/);
        sublist = null;
        continue;
      }
      const maps = line.match(/^\s*maps\s+(.+)$/);
      if (maps) {
        for (const pair of (maps[1] ?? '').trim().split(/\s+/)) {
          const [k, v] = pair.split('=');
          if (k && v) current.maps[k] = v;
        }
        sublist = null;
        continue;
      }
      if (/^\s*must\s*$/.test(line)) {
        sublist = 'must';
        continue;
      }
      if (/^\s*never\s*$/.test(line)) {
        sublist = 'never';
        continue;
      }
      const item = line.match(/^\s*-\s*"([^"]*)"/);
      if (item && sublist) {
        current[sublist].push(item[1] ?? '');
        continue;
      }
    }
  }

  return system;
}

function stripComment(line: string): string {
  const i = line.indexOf('#');
  return (i === -1 ? line : line.slice(0, i)).replace(/\s+$/, '');
}

function numbers(s: string): number[] {
  return s
    .split(/\s+/)
    .map((t) => Number.parseInt(t, 10))
    .filter((n) => Number.isFinite(n));
}

/* ─────────────────────────────── tokens ─────────────────────────────── */

/**
 * Flatten a parsed DTCG token object into `{ "color.blue.60": "#2b6cff" }`.
 * Supports both `$value` (DTCG) and legacy `value` leaves.
 */
export function flattenTokens(dtcg: unknown): Tokens {
  const out: Tokens = {};
  const walk = (node: unknown, path: string[]): void => {
    if (node === null || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const leaf = obj.$value ?? obj.value;
    if (leaf !== undefined && (typeof leaf === 'string' || typeof leaf === 'number')) {
      out[path.join('.')] = String(leaf);
      return;
    }
    for (const [key, child] of Object.entries(obj)) {
      if (key.startsWith('$')) continue;
      walk(child, [...path, key]);
    }
  };
  walk(dtcg, []);
  return out;
}

/** Resolve a color intent's DTCG ref ("{color.blue.60}") to a value via tokens. */
export function resolveRef(ref: string, tokens: Tokens | undefined): string | undefined {
  const path = ref.replace(/[{}]/g, '').trim();
  return tokens?.[path];
}

/** Map a raw color to the nearest semantic intent. Exact (token) match first. */
export function resolveColor(value: string, system: ArrowSystem, tokens?: Tokens): string | null {
  const target = normalizeHex(value);
  for (const c of system.colors) {
    const resolved = resolveRef(c.ref, tokens);
    if (resolved && normalizeHex(resolved) === target) return `color.${c.name}`;
  }
  if (!tokens) {
    const bare = value.trim().toLowerCase();
    for (const c of system.colors) if (c.ref.toLowerCase().includes(bare)) return `color.${c.name}`;
  }
  return null;
}

function normalizeHex(v: string): string {
  const h = v.trim().toLowerCase();
  const m = h.match(/#([0-9a-f]{3,8})/);
  if (!m) return h;
  let hex = m[1] ?? '';
  if (hex.length === 3)
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  return `#${hex}`;
}

/* ────────────────────────────── compile ─────────────────────────────── */

/** Compile the system into the compact markdown block served to an AI agent. */
export function compileContext(system: ArrowSystem, tokens?: Tokens): string {
  const out: string[] = [];
  out.push(`# Design system: ${system.name} (v${system.version})`);
  out.push(
    '',
    'Generate UI using ONLY these intents, scales, and components. Never use raw values.',
  );

  if (system.colors.length > 0) {
    out.push('', '## Color intents (use `color.<name>`, never a raw hex)');
    for (const c of system.colors) {
      const val = resolveRef(c.ref, tokens);
      const flags = c.flags.length > 0 ? `  [${c.flags.join(' ')}]` : '';
      out.push(`- color.${c.name} → ${val ?? c.ref}${c.meaning ? ` — ${c.meaning}` : ''}${flags}`);
    }
  }
  if (system.space.length > 0)
    out.push(
      '',
      '## Spacing scale (px) — padding/margin/gap/inset must be a member',
      system.space.join(' '),
    );
  if (system.type.length > 0)
    out.push('', '## Type scale (px) — font-size must be a member', system.type.join(' '));
  if (system.radius.length > 0)
    out.push(
      '',
      '## Radius (use the name) — border-radius must be one of',
      system.radius.map((r) => `${r.name} (${r.px})`).join(', '),
    );
  if (system.components.length > 0) {
    out.push('', '## Components (use these, not raw HTML)');
    for (const c of system.components) {
      const v = c.variants.length > 0 ? ` variants: ${c.variants.join(', ')}` : '';
      out.push(`- <${c.name}>${v}${c.intent ? ` — ${c.intent}` : ''}`);
      for (const n of c.never) out.push(`    never: ${n}`);
    }
  }
  if (system.rules.length > 0) {
    out.push('', '## Enforced rules');
    for (const r of system.rules)
      out.push(`- ${r.id}${r.advisory ? ' (advisory)' : ''}: ${r.description}`);
  }
  return out.join('\n');
}

/* ────────────────────────────── validate ────────────────────────────── */

const HEX = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/g;
const SPACING =
  /(?:^|[^a-zA-Z])((?:margin|padding|gap|inset)[a-zA-Z]*)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const FONT_SIZE = /(?:^|[^a-zA-Z])(font-size|fontSize)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const RADIUS_USE =
  /(?:^|[^a-zA-Z])(border-radius|borderRadius)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const PRIMARY = /variant\s*=\s*['"]primary['"]/gi;

/** Validate code against the system. Returns structured violations. */
export function validate(
  code: string,
  system: ArrowSystem,
  opts: ValidateOptions = {},
): Violation[] {
  const violations: Violation[] = [];
  const tokens = opts.tokens;
  const radiusPx = new Set(system.radius.map((r) => r.px));
  const componentTags = new Map(system.components.map((c) => [c.name.toLowerCase(), c.name]));
  let primaryCount = 0;
  const suppress = buildSuppressions(code);

  code.split(/\r?\n/).forEach((text, i) => {
    const line = i + 1;

    for (const m of text.matchAll(HEX)) {
      const found = m[0] ?? '';
      const intent = resolveColor(found, system, tokens);
      violations.push({
        rule: 'no-raw-color',
        severity: 'error',
        line,
        column: (m.index ?? 0) + 1,
        found,
        message: `${found} is a raw color, not on the system.`,
        suggestion: intent ? `use ${intent}` : 'use a color.* intent',
      });
    }

    if (system.space.length > 0)
      for (const m of text.matchAll(SPACING)) {
        const px = Number.parseInt(m[2] ?? '', 10);
        if (!system.space.includes(px))
          violations.push({
            rule: 'spacing-step',
            severity: 'error',
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not on the spacing scale.`,
            suggestion: `use ${nearest(px, system.space)} (scale: ${system.space.join(', ')})`,
          });
      }

    if (system.type.length > 0)
      for (const m of text.matchAll(FONT_SIZE)) {
        const px = Number.parseInt(m[2] ?? '', 10);
        if (!system.type.includes(px))
          violations.push({
            rule: 'type-scale',
            severity: 'error',
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not on the type scale.`,
            suggestion: `use ${nearest(px, system.type)} (scale: ${system.type.join(', ')})`,
          });
      }

    if (radiusPx.size > 0)
      for (const m of text.matchAll(RADIUS_USE)) {
        const px = Number.parseInt(m[2] ?? '', 10);
        if (!radiusPx.has(px)) {
          const near = system.radius.reduce((a, b) =>
            Math.abs(b.px - px) < Math.abs(a.px - px) ? b : a,
          );
          violations.push({
            rule: 'radius-step',
            severity: 'error',
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not a named radius.`,
            suggestion: `use radius.${near.name} (${near.px})`,
          });
        }
      }

    for (const [tag, name] of componentTags) {
      for (const m of text.matchAll(new RegExp(`<${tag}\\b`, 'g'))) {
        violations.push({
          rule: 'no-raw-component',
          severity: 'error',
          line,
          column: (m.index ?? 0) + 1,
          found: `<${tag}>`,
          message: `<${tag}> is covered by the <${name}> component.`,
          suggestion: `use <${name}>`,
        });
      }
    }

    for (const m of text.matchAll(PRIMARY)) {
      primaryCount += 1;
      if (primaryCount > 1)
        violations.push({
          rule: 'action-once',
          severity: 'advisory',
          line,
          column: (m.index ?? 0) + 1,
          found: 'variant="primary"',
          message: 'more than one primary action in this file.',
          suggestion: 'keep a single primary action; use secondary/ghost for the rest',
        });
    }
  });

  const overrides = opts.rules ?? {};
  const declaredAdvisory = new Set(system.rules.filter((r) => r.advisory).map((r) => r.id));
  return violations
    .map((v) => {
      const override = overrides[v.rule];
      const severity: Severity | 'off' =
        override ?? (declaredAdvisory.has(v.rule) ? 'advisory' : v.severity);
      return { ...v, severity };
    })
    .filter((v): v is Violation => {
      if (v.severity === 'off') return false;
      const s = suppress.get(v.line);
      return !(s === 'all' || (s !== undefined && s.has(v.rule)));
    })
    .sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Build a map of line-number → suppressed rules (or 'all') from disable-comments. */
function buildSuppressions(code: string): Map<number, Set<string> | 'all'> {
  const map = new Map<number, Set<string> | 'all'>();
  code.split(/\r?\n/).forEach((text, i) => {
    // must appear in a comment (// , /* , * , # , <!--) — not in code or strings
    const m = text.match(/(?:\/\/|\/\*|\*|#|<!--)\s*arrow-disable(-next)?-line\b([^\n]*)/);
    if (!m) return;
    const target = m[1] ? i + 2 : i + 1; // next-line → next (1-based); else this line
    const tokens = (m[2] ?? '').match(/[\w-]+/g) ?? [];
    const known = tokens.filter((t) => RULES.some((r) => r.id === t));
    if (known.length === 0) {
      map.set(target, 'all'); // bare disable, or only prose → disable the whole line
      return;
    }
    const existing = map.get(target);
    if (existing === 'all') return;
    const set = existing ?? new Set<string>();
    for (const r of known) set.add(r);
    map.set(target, set);
  });
  return map;
}

/** Stable fingerprint for baseline matching — survives line moves (rule + file + found). */
export function fingerprintViolation(file: string, v: Violation): string {
  return `${v.rule}::${file}::${v.found}`;
}

function nearest(value: number, scale: number[]): number {
  return scale.reduce(
    (a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a),
    scale[0] ?? value,
  );
}

/* ──────────────────────────────── fix ───────────────────────────────── */

export interface FixChange {
  line: number;
  from: string;
  to: string;
  rule: string;
}

export interface FixResult {
  output: string;
  changes: FixChange[];
}

/**
 * Apply safe, deterministic autofixes: off-scale spacing/type/radius → nearest
 * member; raw hex → matching intent (only when a token matches). Conservative by
 * design — never guesses a color it can't resolve.
 */
export function fix(code: string, system: ArrowSystem, opts: ValidateOptions = {}): FixResult {
  const tokens = opts.tokens;
  const changes: FixChange[] = [];
  const radiusPx = system.radius.map((r) => r.px);

  const output = code
    .split(/\r?\n/)
    .map((text, i) => {
      const line = i + 1;
      let next = text;

      next = next.replace(SPACING, (whole: string, prop: string, num: string) => {
        const px = Number.parseInt(num, 10);
        if (system.space.length === 0 || system.space.includes(px)) return whole;
        const to = nearest(px, system.space);
        changes.push({ line, from: `${prop}: ${px}`, to: `${prop}: ${to}`, rule: 'spacing-step' });
        const at = whole.lastIndexOf(String(px));
        return whole.slice(0, at) + String(to) + whole.slice(at + String(px).length);
      });

      next = next.replace(FONT_SIZE, (whole: string, prop: string, num: string) => {
        const px = Number.parseInt(num, 10);
        if (system.type.length === 0 || system.type.includes(px)) return whole;
        const to = nearest(px, system.type);
        changes.push({ line, from: `${prop}: ${px}`, to: `${prop}: ${to}`, rule: 'type-scale' });
        const at = whole.lastIndexOf(String(px));
        return whole.slice(0, at) + String(to) + whole.slice(at + String(px).length);
      });

      next = next.replace(RADIUS_USE, (whole: string, prop: string, num: string) => {
        const px = Number.parseInt(num, 10);
        if (radiusPx.length === 0 || radiusPx.includes(px)) return whole;
        const to = nearest(px, radiusPx);
        changes.push({ line, from: `${prop}: ${px}`, to: `${prop}: ${to}`, rule: 'radius-step' });
        const at = whole.lastIndexOf(String(px));
        return whole.slice(0, at) + String(to) + whole.slice(at + String(px).length);
      });

      next = next.replace(HEX, (hex: string) => {
        const intent = resolveColor(hex, system, tokens);
        if (!intent) return hex; // never guess
        changes.push({ line, from: hex, to: intent, rule: 'no-raw-color' });
        return intent;
      });

      return next;
    })
    .join('\n');

  return { output, changes };
}

/* ───────────────────────────── rule docs ────────────────────────────── */

export interface RuleDoc {
  id: string;
  severity: Severity;
  summary: string;
  fix: string;
}

export const RULES: RuleDoc[] = [
  {
    id: 'no-raw-color',
    severity: 'error',
    summary: 'No hex literals in UI; use a color.* intent.',
    fix: 'Replace the hex with the matching color intent (e.g. color.action). `arrow fix` auto-applies when a token matches.',
  },
  {
    id: 'spacing-step',
    severity: 'error',
    summary: 'padding/margin/gap/inset must be on the space scale.',
    fix: 'Use the nearest scale step, or add the value to the `space:` scale if it is legitimately new.',
  },
  {
    id: 'type-scale',
    severity: 'error',
    summary: 'font-size must be on the type scale.',
    fix: 'Use the nearest type-scale step, or extend the `type:` scale.',
  },
  {
    id: 'radius-step',
    severity: 'error',
    summary: 'border-radius must be a named radius.',
    fix: 'Use one of the named radii (e.g. radius.md), or add a new named radius.',
  },
  {
    id: 'no-raw-component',
    severity: 'error',
    summary: 'No raw HTML element that a defined component already covers.',
    fix: 'Use the component (e.g. <Button> instead of <button>).',
  },
  {
    id: 'action-once',
    severity: 'advisory',
    summary: 'At most one primary action per view.',
    fix: 'Keep a single primary action; demote the rest to secondary or ghost.',
  },
  {
    id: 'error-intent',
    severity: 'advisory',
    summary: 'color.error only on destructive/validation UI (semantic, v0.4 LLM-assisted).',
    fix: 'Reserve color.error for destructive or validation states.',
  },
];

export function explainRule(id: string): RuleDoc | undefined {
  return RULES.find((r) => r.id === id);
}
