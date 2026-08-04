/**
 * @arrow71/core — the Arrow engine.
 *
 * Pure functions over a `.arrow` design system: parse → model → compile (the
 * agent context) and validate(code) → violations, plus DTCG token loading and
 * safe autofixes. No I/O; the CLI and MCP server wrap this so the engine stays
 * testable and embeddable.
 */

export const VERSION = "0.8.0";

/* ─────────────────────────────── model ──────────────────────────────── */

export type Severity = "error" | "advisory";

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
  /** authored rationale — WHY the rule exists; served to agents so they comply instead of route around */
  why?: string;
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
  /**
   * The creative envelope — axes where variation is WANTED, not just allowed.
   * Every other section constrains; this one licenses divergence, because an
   * agent given only prohibitions collapses to the statistical median (the
   * same safe hero, the same three cards). Converging is drift too.
   */
  vary: string[];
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
  rules?: Record<string, Severity | "off">;
}

/* ─────────────────────────────── parse ──────────────────────────────── */

const HEADER = /^arrow\s+"([^"]+)"\s+v(\S+)/;
const USES = /^uses\s+tokens\s+"([^"]+)"/;
const COLOR_LINE = /^\s*(\S+)\s*->\s*(\{[^}]+\}|\S+)\s*:\s*"([^"]*)"\s*(.*)$/;
const RADIUS_PAIR = /(\w[\w-]*)\s*->\s*(\d+)/g;
const RULE_LINE =
  /^rule\s+(\S+)\s*:\s*"([^"]*)"\s*(\(advisory\))?(?:\s*why\s+"([^"]*)")?/;

export function parse(source: string): ArrowSystem {
  const system: ArrowSystem = {
    name: "Untitled",
    version: "0",
    colors: [],
    space: [],
    type: [],
    radius: [],
    rules: [],
    components: [],
    vary: [],
  };

  let section: "color" | "component" | "radius" | "vary" | null = null;
  let current: ArrowComponent | null = null;
  let sublist: "must" | "never" | null = null;

  for (const raw of source.split(/\r?\n/)) {
    const line = stripComment(raw);
    if (line.trim() === "") continue;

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
      section = "color";
      sublist = null;
      continue;
    }
    if (/^radius:\s*$/.test(line)) {
      section = "radius";
      sublist = null;
      continue;
    }
    if (/^vary:\s*$/.test(line)) {
      section = "vary";
      sublist = null;
      continue;
    }

    const space = line.match(/^space:\s*([0-9 ]+)/);
    if (space) {
      system.space = numbers(space[1] ?? "");
      section = null;
      continue;
    }
    const type = line.match(/^type:\s*([0-9 ]+)/);
    if (type) {
      system.type = numbers(type[1] ?? "");
      section = null;
      continue;
    }

    const rule = line.match(RULE_LINE);
    if (rule) {
      system.rules.push({
        id: rule[1] ?? "",
        description: rule[2] ?? "",
        advisory: Boolean(rule[3]),
        ...(rule[4] ? { why: rule[4] } : {}),
      });
      section = null;
      continue;
    }

    const comp = line.match(/^component\s+(\S+)\s*:/);
    if (comp) {
      current = {
        name: comp[1] ?? "Unknown",
        variants: [],
        maps: {},
        must: [],
        never: [],
      };
      system.components.push(current);
      section = "component";
      sublist = null;
      continue;
    }

    if (section === "color") {
      const m = line.match(COLOR_LINE);
      if (m) {
        system.colors.push({
          name: m[1] ?? "",
          ref: m[2] ?? "",
          meaning: m[3] ?? "",
          flags: (m[4] ?? "").match(/!\S+/g) ?? [],
        });
      }
      continue;
    }

    if (section === "radius") {
      for (const m of line.matchAll(RADIUS_PAIR)) {
        system.radius.push({
          name: m[1] ?? "",
          px: Number.parseInt(m[2] ?? "", 10),
        });
      }
      continue;
    }

    if (section === "vary") {
      const item = line.match(/^\s*-\s*"([^"]*)"/);
      if (item && item[1]) system.vary.push(item[1]);
      continue;
    }

    if (section === "component" && current) {
      const intent = line.match(/^\s*intent\s+"([^"]*)"/);
      if (intent) {
        current.intent = intent[1];
        sublist = null;
        continue;
      }
      const variants = line.match(/^\s*variants\s+(.+)$/);
      if (variants) {
        current.variants = (variants[1] ?? "").trim().split(/\s+/);
        sublist = null;
        continue;
      }
      const maps = line.match(/^\s*maps\s+(.+)$/);
      if (maps) {
        for (const pair of (maps[1] ?? "").trim().split(/\s+/)) {
          const [k, v] = pair.split("=");
          if (k && v) current.maps[k] = v;
        }
        sublist = null;
        continue;
      }
      if (/^\s*must\s*$/.test(line)) {
        sublist = "must";
        continue;
      }
      if (/^\s*never\s*$/.test(line)) {
        sublist = "never";
        continue;
      }
      const item = line.match(/^\s*-\s*"([^"]*)"/);
      if (item && sublist) {
        current[sublist].push(item[1] ?? "");
        continue;
      }
    }
  }

  return system;
}

function stripComment(line: string): string {
  const i = line.indexOf("#");
  return (i === -1 ? line : line.slice(0, i)).replace(/\s+$/, "");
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
    if (node === null || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const leaf = obj.$value ?? obj.value;
    if (
      leaf !== undefined &&
      (typeof leaf === "string" || typeof leaf === "number")
    ) {
      out[path.join(".")] = String(leaf);
      return;
    }
    for (const [key, child] of Object.entries(obj)) {
      if (key.startsWith("$")) continue;
      walk(child, [...path, key]);
    }
  };
  walk(dtcg, []);
  return out;
}

/** Resolve a color intent's DTCG ref ("{color.blue.60}") to a value via tokens. */
export function resolveRef(
  ref: string,
  tokens: Tokens | undefined,
): string | undefined {
  const path = ref.replace(/[{}]/g, "").trim();
  return tokens?.[path];
}

/** Map a raw color to the nearest semantic intent. Exact (token) match first. */
export function resolveColor(
  value: string,
  system: ArrowSystem,
  tokens?: Tokens,
): string | null {
  const target = normalizeHex(value);
  for (const c of system.colors) {
    const resolved = resolveRef(c.ref, tokens);
    if (resolved && normalizeHex(resolved) === target) return `color.${c.name}`;
  }
  if (!tokens) {
    const bare = value.trim().toLowerCase();
    for (const c of system.colors)
      if (c.ref.toLowerCase().includes(bare)) return `color.${c.name}`;
  }
  return null;
}

function normalizeHex(v: string): string {
  const h = v.trim().toLowerCase();
  const m = h.match(/#([0-9a-f]{3,8})/);
  if (!m) return h;
  let hex = m[1] ?? "";
  if (hex.length === 3)
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("");
  return `#${hex}`;
}

/* ───────────────────────── near-miss colors ─────────────────────────── */

export interface NearestColor {
  /** semantic intent, e.g. "color.action" */
  intent: string;
  /** the intent's resolved token value, e.g. "#2b6cff" */
  value: string;
  /** CIE76 ΔE distance in Lab space (0 = identical; ≲ 2.3 is imperceptible) */
  deltaE: number;
}

/**
 * A ΔE at or below this is visually indistinguishable from the token — the
 * telltale of an AI-hallucinated near-miss (`#2b6cfe` for `#2b6cff`), not a
 * deliberate new color.
 */
export const NEAR_MISS_DELTA_E = 3;

function hexToLab(hex: string): [number, number, number] | null {
  const m = normalizeHex(hex).match(/^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/);
  if (!m) return null;
  const int = Number.parseInt(m[1] ?? "0", 16);
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const r = channel((int >> 16) & 255);
  const g = channel((int >> 8) & 255);
  const b = channel(int & 255);
  // sRGB → XYZ (D65), scaled to the reference white
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number): number =>
    t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27) * t * (1 / 116) + 16 / 116;
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * The perceptually-nearest color intent for a raw value (CIE76 ΔE in Lab).
 * Exact matching is `resolveColor`; this is the fuzzy layer that catches
 * near-misses AI models hallucinate — one hex digit off, an 8-bit rounding
 * artifact, a re-derived shade. Returns null when tokens are missing or the
 * value is not a parseable hex.
 */
export function nearestColor(
  value: string,
  system: ArrowSystem,
  tokens?: Tokens,
): NearestColor | null {
  const lab = hexToLab(value);
  if (!lab) return null;
  let best: NearestColor | null = null;
  for (const c of system.colors) {
    const resolved = resolveRef(c.ref, tokens);
    if (!resolved) continue;
    const other = hexToLab(resolved);
    if (!other) continue;
    const d = Math.hypot(
      lab[0] - other[0],
      lab[1] - other[1],
      lab[2] - other[2],
    );
    if (!best || d < best.deltaE)
      best = {
        intent: `color.${c.name}`,
        value: normalizeHex(resolved),
        deltaE: Math.round(d * 10) / 10,
      };
  }
  return best;
}

/* ────────────────────────────── compile ─────────────────────────────── */

export interface CompileOptions {
  /**
   * Component names to include in full (case-insensitive). Others collapse to a
   * one-line index. Scales, colors, and rules always ship — they are small and
   * load-bearing. Use this to fit the context to the file an agent is editing
   * instead of flooding its window with the whole system.
   */
  focus?: string[];
  /**
   * Freshness stamp (see `systemStamp`) appended as a footer. The MCP server
   * serves it with the context and warns on `validate` when the system has
   * changed since — the context becomes an active invariant, not a snapshot
   * the agent silently outlives.
   */
  stamp?: string;
}

/** Compile the system into the compact markdown block served to an AI agent. */
export function compileContext(
  system: ArrowSystem,
  tokens?: Tokens,
  opts: CompileOptions = {},
): string {
  const out: string[] = [];
  out.push(`# Design system: ${system.name} (v${system.version})`);
  out.push(
    "",
    "Generate UI using ONLY these intents, scales, and components. Never use raw values.",
  );

  if (system.colors.length > 0) {
    out.push("", "## Color intents (use `color.<name>`, never a raw hex)");
    for (const c of system.colors) {
      const val = resolveRef(c.ref, tokens);
      const flags = c.flags.length > 0 ? `  [${c.flags.join(" ")}]` : "";
      out.push(
        `- color.${c.name} → ${val ?? c.ref}${c.meaning ? ` — ${c.meaning}` : ""}${flags}`,
      );
    }
  }
  if (system.space.length > 0)
    out.push(
      "",
      "## Spacing scale (px) — padding/margin/gap/inset must be a member",
      system.space.join(" "),
    );
  if (system.type.length > 0)
    out.push(
      "",
      "## Type scale (px) — font-size must be a member",
      system.type.join(" "),
    );
  if (system.radius.length > 0)
    out.push(
      "",
      "## Radius (use the name) — border-radius must be one of",
      system.radius.map((r) => `${r.name} (${r.px})`).join(", "),
    );
  if (system.components.length > 0) {
    const focus = new Set(
      (opts.focus ?? []).map((n) => n.toLowerCase()).filter(Boolean),
    );
    const inFocus = (name: string): boolean =>
      focus.size === 0 || focus.has(name.toLowerCase());
    const shown = system.components.filter((c) => inFocus(c.name));
    const elided = system.components.filter((c) => !inFocus(c.name));
    // An all-miss focus falls back to everything — never serve an empty grammar.
    const list = shown.length > 0 ? shown : system.components;
    out.push("", "## Components (use these, not raw HTML)");
    for (const c of list) {
      const v =
        c.variants.length > 0 ? ` variants: ${c.variants.join(", ")}` : "";
      out.push(`- <${c.name}>${v}${c.intent ? ` — ${c.intent}` : ""}`);
      for (const n of c.never) out.push(`    never: ${n}`);
    }
    if (shown.length > 0 && elided.length > 0)
      out.push(
        `- (also defined, not detailed here: ${elided.map((c) => `<${c.name}>`).join(", ")})`,
      );
  }
  if (system.rules.length > 0) {
    out.push("", "## Enforced rules");
    for (const r of system.rules)
      out.push(
        `- ${r.id}${r.advisory ? " (advisory)" : ""}: ${r.description}${r.why ? ` — why: ${r.why}` : ""}`,
      );
  }
  if (system.vary.length > 0) {
    out.push(
      "",
      "## Creative envelope — vary these deliberately (within the tokens and scales above)",
    );
    for (const v of system.vary) out.push(`- ${v}`);
    out.push(
      "Converging every view onto one safe pattern is drift too. Pick different points in this envelope across views; the constraints above are the rails, not the destination.",
    );
  }
  if (opts.stamp) {
    out.push(
      "",
      `system-stamp: ${opts.stamp} — if validate reports a different stamp, this context is stale; re-read it before generating more UI.`,
    );
  }
  return out.join("\n");
}

/* ─────────────────────────────── stamp ──────────────────────────────── */

/**
 * Freshness stamp for a system: FNV-1a over the raw source + tokens. Pure JS
 * (the engine stays dependency-free and runtime-agnostic); NOT a security
 * hash — it detects "the system changed under the agent mid-session", the
 * spec-drift failure where code keeps being generated against a contract that
 * no longer exists.
 */
export function systemStamp(source: string, tokens?: Tokens): string {
  const material = `${source} ${JSON.stringify(
    Object.entries(tokens ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
  )}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < material.length; i++) {
    h ^= material.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/* ─────────────────────────────── masking ────────────────────────────── */

export interface MaskedSource {
  /** The source with comment content blanked to spaces — rules match against this. */
  rules: string;
  /** The inverse: only comment content survives — suppressions parse from this. */
  comments: string;
}

/**
 * Split a source file into "code" and "comments" views of identical shape
 * (every offset, line, and column is preserved; masked chars become spaces).
 *
 * Rules must never fire on commented-out code ("brand blue was #2b6cff"), and
 * `arrow-disable` must never be honored from inside a string literal — one
 * string-aware pass gives both guarantees. Handles line, block, and HTML
 * comments, and single-, double-, and backtick-quoted strings with escapes;
 * an unterminated quote resets at the end
 * of its line so a stray apostrophe can't swallow the rest of the file.
 */
export function maskSource(code: string): MaskedSource {
  const rules: string[] = [];
  const comments: string[] = [];
  type State =
    "code" | "line" | "block" | "html" | "single" | "double" | "tick";
  let state: State = "code";

  const push = (ch: string, isComment: boolean): void => {
    if (ch === "\n") {
      rules.push("\n");
      comments.push("\n");
      return;
    }
    rules.push(isComment ? " " : ch);
    comments.push(isComment ? ch : " ");
  };

  for (let i = 0; i < code.length; i++) {
    const c = code[i] as string;
    const pair = code.slice(i, i + 2);

    if (state === "code") {
      if (pair === "//") {
        state = "line";
        push(c, true);
      } else if (pair === "/*") {
        state = "block";
        push(c, true);
      } else if (code.startsWith("<!--", i)) {
        state = "html";
        push(c, true);
      } else if (c === "'" || c === '"' || c === "`") {
        state = c === "'" ? "single" : c === '"' ? "double" : "tick";
        push(c, false);
      } else {
        push(c, false);
      }
      continue;
    }

    if (state === "line") {
      if (c === "\n") {
        state = "code";
        push(c, false);
      } else {
        push(c, true);
      }
      continue;
    }

    if (state === "block") {
      push(c, true);
      if (pair === "*/") {
        push(code[i + 1] as string, true);
        i += 1;
        state = "code";
      }
      continue;
    }

    if (state === "html") {
      push(c, true);
      if (code.startsWith("-->", i)) {
        push(code[i + 1] as string, true);
        push(code[i + 2] as string, true);
        i += 2;
        state = "code";
      }
      continue;
    }

    // string states — string content is code (style values live in strings)
    const quote = state === "single" ? "'" : state === "double" ? '"' : "`";
    if (c === "\\" && i + 1 < code.length && code[i + 1] !== "\n") {
      push(c, false);
      push(code[i + 1] as string, false);
      i += 1;
      continue;
    }
    if (c === quote || (c === "\n" && state !== "tick")) state = "code";
    push(c, false);
  }

  return { rules: rules.join(""), comments: comments.join("") };
}

/* ────────────────────────────── validate ────────────────────────────── */

const HEX = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/g;
const SPACING =
  /(?:^|[^a-zA-Z])((?:margin|padding|gap|inset)[a-zA-Z]*)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const FONT_SIZE =
  /(?:^|[^a-zA-Z])(font-size|fontSize)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const RADIUS_USE =
  /(?:^|[^a-zA-Z])(border-radius|borderRadius)\s*:\s*['"]?(\d+)(?:px)?(?![\d.%a-z])/gi;
const PRIMARY = /variant\s*=\s*['"]primary['"]/gi;

// Tailwind arbitrary values — the escape hatch agents reach for when a scale
// utility "isn't quite right". `p-4` respects the team's Tailwind theme and is
// never flagged; `p-[13px]` bypasses it and is exactly Arrow's territory.
// The leading char class admits variant prefixes (`md:p-[13px]`).
const TW_SPACING =
  /(?:^|[\s'"`{:])(-?(?:p|px|py|ps|pe|pt|pr|pb|pl|m|mx|my|ms|me|mt|mr|mb|ml|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left)-\[(\d+(?:\.\d+)?)(px|rem)\])/g;
const TW_TEXT = /(?:^|[\s'"`{:])(text-\[(\d+(?:\.\d+)?)(px|rem)\])/g;
const TW_RADIUS =
  /(?:^|[\s'"`{:])(rounded(?:-(?:s|e|ss|se|es|ee|t|r|b|l|tl|tr|br|bl))?-\[(\d+(?:\.\d+)?)(px|rem)\])/g;

function twPx(num: string, unit: string): number {
  const n = Number.parseFloat(num);
  return unit === "rem" ? n * 16 : n;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** Validate code against the system. Returns structured violations. */
export function validate(
  code: string,
  system: ArrowSystem,
  opts: ValidateOptions = {},
): Violation[] {
  const violations: Violation[] = [];
  const tokens = opts.tokens;
  const radiusPx = new Set(system.radius.map((r) => r.px));
  const componentTags = new Map(
    system.components.map((c) => [c.name.toLowerCase(), c.name]),
  );
  let primaryCount = 0;
  const masked = maskSource(code);
  const suppress = buildSuppressions(masked.comments);

  masked.rules.split(/\r?\n/).forEach((text, i) => {
    const line = i + 1;

    for (const m of text.matchAll(HEX)) {
      const found = m[0] ?? "";
      const intent = resolveColor(found, system, tokens);
      let suggestion: string;
      if (intent) {
        suggestion = `use ${intent}`;
      } else {
        // The fuzzy layer: an AI that hallucinates `#2b6cfe` for `#2b6cff`
        // produced a mistyped token, not a design decision — say so.
        const near = nearestColor(found, system, tokens);
        if (near && near.deltaE <= NEAR_MISS_DELTA_E)
          suggestion = `use ${near.intent} — ${found} is ΔE ${near.deltaE} from ${near.value}, likely a mistyped token`;
        else if (near && near.deltaE <= 25)
          suggestion = `use a color.* intent (nearest: ${near.intent} ${near.value}, ΔE ${near.deltaE})`;
        else suggestion = "use a color.* intent";
      }
      violations.push({
        rule: "no-raw-color",
        severity: "error",
        line,
        column: (m.index ?? 0) + 1,
        found,
        message: `${found} is a raw color, not on the system.`,
        suggestion,
      });
    }

    if (system.space.length > 0)
      for (const m of text.matchAll(SPACING)) {
        const px = Number.parseInt(m[2] ?? "", 10);
        if (!system.space.includes(px))
          violations.push({
            rule: "spacing-step",
            severity: "error",
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not on the spacing scale.`,
            suggestion: `use ${nearest(px, system.space)} (scale: ${system.space.join(", ")})`,
          });
      }

    if (system.type.length > 0)
      for (const m of text.matchAll(FONT_SIZE)) {
        const px = Number.parseInt(m[2] ?? "", 10);
        if (!system.type.includes(px))
          violations.push({
            rule: "type-scale",
            severity: "error",
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not on the type scale.`,
            suggestion: `use ${nearest(px, system.type)} (scale: ${system.type.join(", ")})`,
          });
      }

    if (radiusPx.size > 0)
      for (const m of text.matchAll(RADIUS_USE)) {
        const px = Number.parseInt(m[2] ?? "", 10);
        if (!radiusPx.has(px)) {
          const near = system.radius.reduce((a, b) =>
            Math.abs(b.px - px) < Math.abs(a.px - px) ? b : a,
          );
          violations.push({
            rule: "radius-step",
            severity: "error",
            line,
            column: (m.index ?? 0) + 1,
            found: `${m[1]}: ${px}`,
            message: `${px}px is not a named radius.`,
            suggestion: `use radius.${near.name} (${near.px})`,
          });
        }
      }

    // Tailwind arbitrary values map onto the same three scale rules.
    const twPasses: Array<{ re: RegExp; scale: number[]; rule: string }> = [
      { re: TW_SPACING, scale: system.space, rule: "spacing-step" },
      { re: TW_TEXT, scale: system.type, rule: "type-scale" },
      { re: TW_RADIUS, scale: [...radiusPx], rule: "radius-step" },
    ];
    for (const { re, scale, rule } of twPasses) {
      if (scale.length === 0) continue;
      for (const m of text.matchAll(re)) {
        const util = m[1] ?? "";
        const px = twPx(m[2] ?? "", m[3] ?? "px");
        if (scale.includes(px)) continue;
        const to = nearest(px, scale);
        const prefix = util.slice(0, util.indexOf("-["));
        violations.push({
          rule,
          severity: "error",
          line,
          column: (m.index ?? 0) + ((m[0]?.length ?? 0) - util.length) + 1,
          found: util,
          message: `${util} is an arbitrary value off the ${rule === "type-scale" ? "type" : rule === "radius-step" ? "radius" : "spacing"} scale.`,
          suggestion: `use ${prefix}-[${to}px] (scale: ${scale.join(", ")})`,
        });
      }
    }

    // Variants are a declared contract; an undeclared one is an invented API —
    // the classic agent failure of hallucinating props that look plausible.
    for (const c of system.components) {
      if (c.variants.length === 0) continue;
      const re = new RegExp(
        `<${escapeRe(c.name)}\\b[^>]*?\\bvariant\\s*=\\s*["']([^"']+)["']`,
        "g",
      );
      for (const m of text.matchAll(re)) {
        const value = m[1] ?? "";
        if (c.variants.includes(value)) continue;
        const closest = c.variants.reduce((a, b) =>
          editDistance(value, b) < editDistance(value, a) ? b : a,
        );
        const guess =
          editDistance(value, closest) <= 2
            ? `did you mean "${closest}"? `
            : "";
        violations.push({
          rule: "unknown-variant",
          severity: "error",
          line,
          column: (m.index ?? 0) + 1,
          found: `variant="${value}"`,
          message: `<${c.name}> has no variant "${value}".`,
          suggestion: `${guess}declared: ${c.variants.join(", ")}`,
        });
      }
    }

    for (const [tag, name] of componentTags) {
      for (const m of text.matchAll(new RegExp(`<${tag}\\b`, "g"))) {
        violations.push({
          rule: "no-raw-component",
          severity: "error",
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
          rule: "action-once",
          severity: "advisory",
          line,
          column: (m.index ?? 0) + 1,
          found: 'variant="primary"',
          message: "more than one primary action in this file.",
          suggestion:
            "keep a single primary action; use secondary/ghost for the rest",
        });
    }
  });

  const overrides = opts.rules ?? {};
  const declaredAdvisory = new Set(
    system.rules.filter((r) => r.advisory).map((r) => r.id),
  );
  return violations
    .map((v) => {
      const override = overrides[v.rule];
      const severity: Severity | "off" =
        override ?? (declaredAdvisory.has(v.rule) ? "advisory" : v.severity);
      return { ...v, severity };
    })
    .filter((v): v is Violation => {
      if (v.severity === "off") return false;
      const s = suppress.get(v.line);
      return !(s === "all" || (s !== undefined && s.has(v.rule)));
    })
    .sort((a, b) => a.line - b.line || a.column - b.column);
}

/**
 * Build a map of line-number → suppressed rules (or 'all') from disable-comments.
 * Takes the comments-only view from `maskSource`, so a disable phrase inside a
 * string literal is structurally invisible here — only real comments count.
 */
function buildSuppressions(code: string): Map<number, Set<string> | "all"> {
  const map = new Map<number, Set<string> | "all">();
  code.split(/\r?\n/).forEach((text, i) => {
    // the marker prefix is kept as a shape check (comment content only survives)
    const m = text.match(
      /(?:\/\/|\/\*|\*|#|<!--)\s*arrow-disable(-next)?-line\b([^\n]*)/,
    );
    if (!m) return;
    const target = m[1] ? i + 2 : i + 1; // next-line → next (1-based); else this line
    const tokens = (m[2] ?? "").match(/[\w-]+/g) ?? [];
    const known = tokens.filter((t) => RULES.some((r) => r.id === t));
    if (known.length === 0) {
      map.set(target, "all"); // bare disable, or only prose → disable the whole line
      return;
    }
    const existing = map.get(target);
    if (existing === "all") return;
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

/* ───────────────────────────── decisions ────────────────────────────── */

export interface Decision {
  /** 1-based line the suppression applies to */
  line: number;
  /** rule ids it suppresses; empty = the whole line */
  rules: string[];
  /** the human rationale left in the comment, if any */
  reason?: string;
}

/**
 * Extract every `arrow-disable` comment as a *decision* — the moment a human
 * (or an agent with permission) overruled a rule, and why. Scattered through a
 * codebase these are invisible; collected, they are the team's precedent log:
 * auditable institutional memory that lives in the code you control, not in an
 * agent's opaque accumulated context.
 */
export function extractDecisions(code: string): Decision[] {
  const decisions: Decision[] = [];
  maskSource(code)
    .comments.split(/\r?\n/)
    .forEach((text, i) => {
      const m = text.match(
        /(?:\/\/|\/\*|\*|#|<!--)\s*arrow-disable(-next)?-line\b([^\n]*)/,
      );
      if (!m) return;
      const line = m[1] ? i + 2 : i + 1;
      const tail = (m[2] ?? "").replace(/\*\/|-->/g, "");
      const tokens = tail.match(/[\w-]+/g) ?? [];
      const rules = tokens.filter((t) => RULES.some((r) => r.id === t));
      let reason = tail;
      for (const r of rules) reason = reason.replace(r, " ");
      reason = reason.replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
      decisions.push({ line, rules, ...(reason ? { reason } : {}) });
    });
  return decisions;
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
 * Apply safe, deterministic autofixes: off-scale spacing/type/radius → the
 * nearest scale member. Safe means the output is still runnable code — which is
 * why colors are NOT rewritten: an intent name like `color.action` is not a
 * value the runtime understands, so `check` names the intent and the rewrite
 * (theme token, CSS var) is yours to make. Matches are comment-masked, so
 * commented-out code is never edited.
 */
export function fix(
  code: string,
  system: ArrowSystem,
  _opts: ValidateOptions = {},
): FixResult {
  const changes: FixChange[] = [];
  const radiusPx = system.radius.map((r) => r.px);

  const passes: Array<{ re: RegExp; scale: number[]; rule: string }> = [
    { re: SPACING, scale: system.space, rule: "spacing-step" },
    { re: FONT_SIZE, scale: system.type, rule: "type-scale" },
    { re: RADIUS_USE, scale: radiusPx, rule: "radius-step" },
  ];

  const outLines = code.split(/\r?\n/);
  const maskedLines = maskSource(code).rules.split(/\r?\n/);

  for (let i = 0; i < outLines.length; i++) {
    let original = outLines[i] ?? "";
    let masked = maskedLines[i] ?? "";

    for (const { re, scale, rule } of passes) {
      if (scale.length === 0) continue;
      // Splice right-to-left so earlier indices stay valid as lengths change.
      const matches = [...masked.matchAll(re)].reverse();
      for (const m of matches) {
        const num = m[2] ?? "";
        const px = Number.parseInt(num, 10);
        if (scale.includes(px)) continue;
        const to = nearest(px, scale);
        const at = (m.index ?? 0) + (m[0] ?? "").lastIndexOf(num);
        original =
          original.slice(0, at) + String(to) + original.slice(at + num.length);
        masked =
          masked.slice(0, at) + String(to) + masked.slice(at + num.length);
        changes.push({
          line: i + 1,
          from: `${m[1]}: ${px}`,
          to: `${m[1]}: ${to}`,
          rule,
        });
      }
    }

    // Tailwind arbitrary values: rewrite the bracketed px to the nearest step.
    // rem inputs are flagged by check but left alone here — rewriting across
    // units is a judgement call, and fix only makes mechanical ones.
    const twPasses: Array<{ re: RegExp; scale: number[]; rule: string }> = [
      { re: TW_SPACING, scale: system.space, rule: "spacing-step" },
      { re: TW_TEXT, scale: system.type, rule: "type-scale" },
      { re: TW_RADIUS, scale: radiusPx, rule: "radius-step" },
    ];
    for (const { re, scale, rule } of twPasses) {
      if (scale.length === 0) continue;
      const matches = [...masked.matchAll(re)].reverse();
      for (const m of matches) {
        if ((m[3] ?? "px") !== "px") continue;
        const num = m[2] ?? "";
        const px = Number.parseFloat(num);
        if (scale.includes(px)) continue;
        const to = nearest(px, scale);
        const util = m[1] ?? "";
        const prefix = util.slice(0, util.indexOf("-["));
        const at = (m.index ?? 0) + (m[0] ?? "").lastIndexOf(`${num}px`);
        original =
          original.slice(0, at) + String(to) + original.slice(at + num.length);
        masked =
          masked.slice(0, at) + String(to) + masked.slice(at + num.length);
        changes.push({
          line: i + 1,
          from: util,
          to: `${prefix}-[${to}px]`,
          rule,
        });
      }
    }
    outLines[i] = original;
  }

  changes.sort((a, b) => a.line - b.line);
  return { output: outLines.join("\n"), changes };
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
    id: "no-raw-color",
    severity: "error",
    summary: "No hex literals in UI; use a color.* intent.",
    fix: "Replace the hex with the matching color intent via your theme (check names it, e.g. color.action). Not auto-fixed: an intent name is not a runnable value, so the token/CSS-var rewrite is yours to make.",
  },
  {
    id: "spacing-step",
    severity: "error",
    summary:
      "padding/margin/gap/inset must be on the space scale — CSS values and Tailwind arbitrary values (p-[13px]) alike.",
    fix: "Use the nearest scale step (or a scale utility), or add the value to the `space:` scale if it is legitimately new.",
  },
  {
    id: "type-scale",
    severity: "error",
    summary:
      "font-size must be on the type scale — CSS values and Tailwind arbitrary values (text-[15px]) alike.",
    fix: "Use the nearest type-scale step, or extend the `type:` scale.",
  },
  {
    id: "radius-step",
    severity: "error",
    summary:
      "border-radius must be a named radius — CSS values and Tailwind arbitrary values (rounded-[7px]) alike.",
    fix: "Use one of the named radii (e.g. radius.md), or add a new named radius.",
  },
  {
    id: "no-raw-component",
    severity: "error",
    summary: "No raw HTML element that a defined component already covers.",
    fix: "Use the component (e.g. <Button> instead of <button>).",
  },
  {
    id: "unknown-variant",
    severity: "error",
    summary:
      "A component's variant prop must be one it declares — an undeclared variant is an invented API.",
    fix: "Use a declared variant (check lists them), or add the new variant to the component block in the .arrow file.",
  },
  {
    id: "action-once",
    severity: "advisory",
    summary: "At most one primary action per view.",
    fix: "Keep a single primary action; demote the rest to secondary or ghost.",
  },
  {
    id: "error-intent",
    severity: "advisory",
    summary:
      "color.error only on destructive/validation UI (semantic, v0.4 LLM-assisted).",
    fix: "Reserve color.error for destructive or validation states.",
  },
];

export function explainRule(id: string): RuleDoc | undefined {
  return RULES.find((r) => r.id === id);
}
