/**
 * @arrow71/core — the Arrow engine.
 *
 * Pure functions over a `.arrow` design system: parse → model → compile (the
 * agent context) and validate(code) → violations, plus DTCG token loading and
 * safe autofixes. No I/O; the CLI and MCP server wrap this so the engine stays
 * testable and embeddable.
 */
export declare const VERSION = "0.5.0";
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
export declare function parse(source: string): ArrowSystem;
/**
 * Flatten a parsed DTCG token object into `{ "color.blue.60": "#2b6cff" }`.
 * Supports both `$value` (DTCG) and legacy `value` leaves.
 */
export declare function flattenTokens(dtcg: unknown): Tokens;
/** Resolve a color intent's DTCG ref ("{color.blue.60}") to a value via tokens. */
export declare function resolveRef(ref: string, tokens: Tokens | undefined): string | undefined;
/** Map a raw color to the nearest semantic intent. Exact (token) match first. */
export declare function resolveColor(value: string, system: ArrowSystem, tokens?: Tokens): string | null;
/** Compile the system into the compact markdown block served to an AI agent. */
export declare function compileContext(system: ArrowSystem, tokens?: Tokens): string;
/** Validate code against the system. Returns structured violations. */
export declare function validate(code: string, system: ArrowSystem, opts?: ValidateOptions): Violation[];
/** Stable fingerprint for baseline matching — survives line moves (rule + file + found). */
export declare function fingerprintViolation(file: string, v: Violation): string;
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
export declare function fix(code: string, system: ArrowSystem, opts?: ValidateOptions): FixResult;
export interface RuleDoc {
    id: string;
    severity: Severity;
    summary: string;
    fix: string;
}
export declare const RULES: RuleDoc[];
export declare function explainRule(id: string): RuleDoc | undefined;
//# sourceMappingURL=index.d.ts.map