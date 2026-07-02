import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parse,
  compileContext,
  validate,
  fix,
  resolveColor,
  flattenTokens,
  explainRule,
  fingerprintViolation,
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
