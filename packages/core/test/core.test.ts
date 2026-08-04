import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  compileContext,
  validate,
  fix,
  resolveColor,
  nearestColor,
  flattenTokens,
  explainRule,
  extractDecisions,
  fingerprintViolation,
  systemStamp,
  VERSION,
} from "../src/index.ts";

const SRC = `
arrow "Acme" v1
uses tokens "tokens.dtcg.json"
color:
  action -> {color.blue.60} : "primary action" !never-decorative
  error  -> {color.red.60}  : "destructive only"
  text   -> {color.slate.90} : "default body text"
space: 0 2 4 8 12 16 24 32
type:  12 14 16 20 24 32
radius:
  sm -> 4   md -> 8   lg -> 16
rule no-raw-color : "no hex literals"
rule action-once  : "one primary action" (advisory)
component Button:
  intent "primary action trigger"
  variants primary secondary ghost
  maps tone=action
  must
    - "use variant, never a raw button"
  never
    - "set background to a raw color"
`;

const TOKENS = flattenTokens({
  color: {
    blue: { "60": { $value: "#2b6cff" } },
    red: { "60": { $value: "#e5484d" } },
  },
});

const system = parse(SRC);

test("VERSION is a semver string", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test("parse reads the full grammar", () => {
  assert.equal(system.name, "Acme");
  assert.equal(system.tokensPath, "tokens.dtcg.json");
  assert.equal(system.colors.length, 3);
  assert.deepEqual(system.colors[0]?.flags, ["!never-decorative"]);
  assert.deepEqual(system.space, [0, 2, 4, 8, 12, 16, 24, 32]);
  assert.deepEqual(system.type, [12, 14, 16, 20, 24, 32]);
  assert.deepEqual(
    system.radius.map((r) => `${r.name}:${r.px}`),
    ["sm:4", "md:8", "lg:16"],
  );
  assert.equal(system.rules.length, 2);
  assert.equal(system.rules[1]?.advisory, true);
  assert.equal(system.components[0]?.maps.tone, "action");
  assert.equal(system.components[0]?.must.length, 1);
  assert.equal(system.components[0]?.never.length, 1);
});

test("flattenTokens flattens DTCG $value leaves", () => {
  assert.equal(TOKENS["color.blue.60"], "#2b6cff");
});

test("resolveColor matches via tokens, case-insensitive, with #abc expansion", () => {
  assert.equal(resolveColor("#2b6cff", system, TOKENS), "color.action");
  assert.equal(resolveColor("#2B6CFF", system, TOKENS), "color.action");
  assert.equal(resolveColor("#fff", system, TOKENS), null);
});

test("no-raw-color flags hex and suggests the matching intent", () => {
  const v = validate('background: "#2b6cff";', system, { tokens: TOKENS });
  assert.equal(v.length, 1);
  assert.equal(v[0]?.rule, "no-raw-color");
  assert.equal(v[0]?.suggestion, "use color.action");
});

test("spacing-step flags off-scale and respects the scale + references", () => {
  assert.equal(validate("padding: 10", system).length, 1);
  assert.equal(validate("padding: 8", system).length, 0);
  assert.equal(validate("paddingLeft: 12", system).length, 0);
  assert.equal(validate("marginTop: 7", system).length, 1);
  assert.equal(validate("left: 50%", system).length, 0); // not a spacing prop we enforce
  assert.equal(validate("padding: var(--space-12)", system).length, 0); // reference
  assert.equal(validate("gap: theme(space.4)", system).length, 0); // reference
});

test("type-scale and radius-step", () => {
  assert.equal(validate("fontSize: 13", system).length, 1);
  assert.equal(validate("font-size: 16px", system).length, 0);
  assert.equal(validate("borderRadius: 5", system).length, 1);
  assert.equal(validate("borderRadius: 8", system).length, 0);
});

test("no-raw-component flags raw tags a component covers, not the component", () => {
  assert.equal(
    validate("<button>Go</button>", system)[0]?.rule,
    "no-raw-component",
  );
  assert.equal(validate("<Button>Go</Button>", system).length, 0);
});

test("action-once flags a second primary action", () => {
  const code = '<Button variant="primary" /><Button variant="primary" />';
  const adv = validate(code, system).filter((v) => v.rule === "action-once");
  assert.equal(adv.length, 1);
  assert.equal(adv[0]?.severity, "advisory");
});

test("validate is clean on on-system code", () => {
  const code =
    '<Button variant="primary" style={{ padding: 8, fontSize: 14, borderRadius: 8 }} />';
  assert.equal(validate(code, system, { tokens: TOKENS }).length, 0);
});

test("fix applies nearest-step autofixes and never rewrites colors", () => {
  const r = fix("padding: 10; fontSize: 13; borderRadius: 5;", system);
  assert.match(r.output, /padding: 8/);
  assert.match(r.output, /fontSize: 12/);
  assert.match(r.output, /borderRadius: 4/);
  assert.equal(r.changes.length, 3);

  // Colors are check-only: `color.action` is not a runnable value, so fix must
  // never splice it into code — even when the token resolves.
  const hexFix = fix('background: "#2b6cff"; color: "#ffffff";', system, {
    tokens: TOKENS,
  });
  assert.equal(hexFix.changes.length, 0);
  assert.match(hexFix.output, /#2b6cff/);
  assert.match(hexFix.output, /#ffffff/);
});

test("validate ignores commented-out code", () => {
  assert.equal(validate("// padding: 10", system).length, 0);
  assert.equal(
    validate('/* background: "#2b6cff" */', system, { tokens: TOKENS }).length,
    0,
  );
  assert.equal(
    validate("// note: brand blue was #2b6cff before the refactor", system)
      .length,
    0,
  );
  assert.equal(
    validate("{/* render a raw <button> here? never */}", system).length,
    0,
  );
});

test("validate still flags style values inside strings", () => {
  assert.equal(
    validate("background: '#2b6cff'", system, { tokens: TOKENS }).length,
    1,
  );
  assert.equal(validate("const css = `padding: 10`;", system).length, 1); // template CSS counts
});

test("fix never edits commented-out code", () => {
  const r = fix("// padding: 10\npadding: 10", system);
  assert.equal(r.changes.length, 1);
  assert.equal(r.changes[0]?.line, 2);
  assert.match(r.output, /\/\/ padding: 10/);
  assert.match(r.output, /\npadding: 8/);
});

test("disable phrase with a marker inside a string is still ignored", () => {
  assert.equal(
    validate('const s = "// arrow-disable-line"; padding: 10', system).length,
    1,
  );
});

test("fix targets the value, not a repeated digit in the match boundary", () => {
  // a digit immediately precedes the property; only the trailing value must change
  assert.equal(fix("7padding: 7", system).output, "7padding: 8");
});

test("compileContext includes scales, radius, components, and resolved colors", () => {
  const ctx = compileContext(system, TOKENS);
  assert.match(ctx, /Acme/);
  assert.match(ctx, /color\.action → #2b6cff/);
  assert.match(ctx, /Radius/);
  assert.match(ctx, /<Button>/);
});

test("explainRule returns docs for known rules", () => {
  assert.equal(explainRule("no-raw-color")?.severity, "error");
  assert.equal(explainRule("nope"), undefined);
});

test("disable-next-line suppresses the following line", () => {
  const all = "// arrow-disable-next-line\npadding: 10";
  assert.equal(validate(all, system).length, 0);
  const scoped = "// arrow-disable-next-line spacing-step\npadding: 10";
  assert.equal(validate(scoped, system).length, 0);
  const wrongRule = "// arrow-disable-next-line no-raw-color\npadding: 10";
  assert.equal(validate(wrongRule, system).length, 1); // spacing-step still fires
});

test("disable-line suppresses the same line", () => {
  assert.equal(validate("padding: 10 // arrow-disable-line", system).length, 0);
});

test("disable phrase only works inside a comment, not in code/strings", () => {
  assert.equal(
    validate('const s = "arrow-disable-line"; padding: 10', system).length,
    1,
  );
});

test("disable-next-line ignores prose but honors a listed rule", () => {
  assert.equal(
    validate(
      "// arrow-disable-next-line spacing-step (intentional)\npadding: 10",
      system,
    ).length,
    0,
  );
  assert.equal(
    validate("// arrow-disable-next-line just because\npadding: 10", system)
      .length,
    0,
  );
});

test("rules override can turn a rule off or change severity", () => {
  assert.equal(
    validate("padding: 10", system, { rules: { "spacing-step": "off" } })
      .length,
    0,
  );
  const adv = validate("padding: 10", system, {
    rules: { "spacing-step": "advisory" },
  });
  assert.equal(adv[0]?.severity, "advisory");
});

test("fingerprintViolation is stable across line moves", () => {
  const a = validate("padding: 10", system)[0]!;
  const b = validate("\n\npadding: 10", system)[0]!;
  assert.equal(
    fingerprintViolation("x.tsx", a),
    fingerprintViolation("x.tsx", b),
  );
});

/* ───────────────────────── agent-loop features ──────────────────────── */

test("nearestColor finds the perceptually closest intent", () => {
  const near = nearestColor("#2b6cfe", system, TOKENS);
  assert.equal(near?.intent, "color.action");
  assert.equal(near?.value, "#2b6cff");
  assert.ok((near?.deltaE ?? 99) < 3);
  assert.equal(nearestColor("not-a-color", system, TOKENS), null);
  assert.equal(nearestColor("#2b6cfe", system, undefined), null);
});

test("no-raw-color calls out a near-miss as a likely mistyped token", () => {
  const v = validate('background: "#2b6cfe";', system, { tokens: TOKENS });
  assert.equal(v.length, 1);
  assert.match(v[0]?.suggestion ?? "", /color\.action/);
  assert.match(v[0]?.suggestion ?? "", /likely a mistyped token/);
});

test("no-raw-color stays generic when nothing is perceptually close", () => {
  const v = validate('background: "#00ff00";', system, { tokens: TOKENS });
  assert.equal(v[0]?.suggestion, "use a color.* intent");
});

test("tailwind arbitrary values are checked against the scales", () => {
  const spacing = validate('className="p-[13px]"', system);
  assert.equal(spacing.length, 1);
  assert.equal(spacing[0]?.rule, "spacing-step");
  assert.equal(spacing[0]?.found, "p-[13px]");
  assert.match(spacing[0]?.suggestion ?? "", /p-\[12px\]/);

  assert.equal(validate('className="md:gap-x-[9px]"', system).length, 1); // variant prefix
  assert.equal(validate('className="p-[8px]"', system).length, 0); // on-scale
  assert.equal(validate('className="p-4"', system).length, 0); // theme utility, never flagged
  assert.equal(validate('className="w-[13px]"', system).length, 0); // width is not spacing

  const type = validate('className="text-[0.8125rem]"', system); // 13px
  assert.equal(type[0]?.rule, "type-scale");
  assert.match(type[0]?.suggestion ?? "", /text-\[12px\]/);

  const radius = validate('className="rounded-tl-[7px]"', system);
  assert.equal(radius[0]?.rule, "radius-step");
  assert.match(radius[0]?.suggestion ?? "", /rounded-tl-\[8px\]/);
});

test("fix rewrites tailwind px brackets to the nearest step, leaves rem alone", () => {
  const r = fix('className="p-[13px] rounded-[5px] text-[0.8125rem]"', system);
  assert.match(r.output, /p-\[12px\]/);
  assert.match(r.output, /rounded-\[4px\]/);
  assert.match(r.output, /text-\[0\.8125rem\]/); // flagged by check, not auto-fixed
  assert.equal(r.changes.length, 2);
});

test("unknown-variant flags an invented component API", () => {
  const bad = validate('<Button variant="danger" />', system);
  assert.equal(bad.length, 1);
  assert.equal(bad[0]?.rule, "unknown-variant");
  assert.equal(bad[0]?.found, 'variant="danger"');
  assert.match(bad[0]?.suggestion ?? "", /declared: primary, secondary, ghost/);

  const typo = validate('<Button variant="pimary" />', system);
  assert.match(typo[0]?.suggestion ?? "", /did you mean "primary"\?/);

  assert.equal(validate('<Button variant="ghost" />', system).length, 0);
  assert.equal(validate('<Card variant="weird" />', system).length, 0); // undeclared component
});

test("rule why rationale is parsed and served in the context", () => {
  const sys = parse(
    'arrow "W" v1\nspace: 0 4 8\nrule spacing-step : "stay on the scale" why "AI-edited spacing drifts one px at a time"',
  );
  assert.equal(sys.rules[0]?.why, "AI-edited spacing drifts one px at a time");
  assert.match(
    compileContext(sys),
    /spacing-step: stay on the scale — why: AI-edited spacing drifts one px at a time/,
  );
});

test("vary: parses the creative envelope and compiles it as licensed variation", () => {
  const sys = parse(
    `arrow "W" v1\nspace: 0 4 8\nvary:\n  - "hero layouts — asymmetric splits welcome"\n  - "card density — compact and airy both belong"\n`,
  );
  assert.deepEqual(sys.vary, [
    "hero layouts — asymmetric splits welcome",
    "card density — compact and airy both belong",
  ]);
  const ctx = compileContext(sys);
  assert.match(ctx, /## Creative envelope/);
  assert.match(ctx, /asymmetric splits welcome/);
  assert.match(ctx, /Converging every view onto one safe pattern is drift too/);
  // systems without a vary block get no envelope section
  assert.doesNotMatch(compileContext(system), /Creative envelope/);
});

test("systemStamp is stable, order-independent on tokens, and change-sensitive", () => {
  const a = systemStamp(SRC, TOKENS);
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.equal(a, systemStamp(SRC, TOKENS));
  const reordered = Object.fromEntries(Object.entries(TOKENS).reverse());
  assert.equal(a, systemStamp(SRC, reordered));
  assert.notEqual(a, systemStamp(`${SRC} `, TOKENS));
  assert.notEqual(a, systemStamp(SRC, { ...TOKENS, extra: "#000000" }));
});

test("compileContext appends the stamp footer when given one", () => {
  const ctx = compileContext(system, TOKENS, { stamp: "cafe1234" });
  assert.match(ctx, /system-stamp: cafe1234/);
  assert.doesNotMatch(compileContext(system, TOKENS), /system-stamp/);
});

test("extractDecisions collects suppressions with their rationale", () => {
  const code = [
    "// arrow-disable-next-line spacing-step (marketing hero breathes wider)",
    "padding: 10",
    'const s = "arrow-disable-line not a real comment"; padding: 10',
    "margin: 7 // arrow-disable-line",
    "/* arrow-disable-next-line no-raw-color legacy brand asset */",
    'background: "#123456"',
  ].join("\n");
  const d = extractDecisions(code);
  assert.equal(d.length, 3);
  assert.deepEqual(d[0], {
    line: 2,
    rules: ["spacing-step"],
    reason: "marketing hero breathes wider",
  });
  assert.deepEqual(d[1], { line: 4, rules: [] }); // bare disable, whole line, no prose
  assert.deepEqual(d[2], {
    line: 6,
    rules: ["no-raw-color"],
    reason: "legacy brand asset",
  });
});

test("compileContext focus scopes components and indexes the rest", () => {
  const sys = parse(
    `arrow "W" v1\nspace: 0 4 8\ncomponent Button:\n  variants primary ghost\ncomponent Card:\n  intent "content container"\n`,
  );
  const scoped = compileContext(sys, undefined, { focus: ["button"] });
  assert.match(scoped, /<Button> variants: primary, ghost/);
  assert.doesNotMatch(scoped, /content container/);
  assert.match(scoped, /not detailed here: <Card>/);

  // a focus that matches nothing falls back to the full grammar
  const fallback = compileContext(sys, undefined, { focus: ["zzz"] });
  assert.match(fallback, /content container/);
});
