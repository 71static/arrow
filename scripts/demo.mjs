// End-to-end demo: validate a drifting AI snippet, then the corrected one.
// Run with `pnpm demo` (builds first). Always exits 0.
import { readFileSync } from "node:fs";
import {
  parse,
  validate,
  fix,
  flattenTokens,
} from "../packages/core/dist/index.js";

const system = parse(readFileSync("examples/acme.arrow", "utf8"));
const tokens = flattenTokens(
  JSON.parse(readFileSync("examples/tokens.dtcg.json", "utf8")),
);
const opts = { tokens };

function show(label, file) {
  const violations = validate(readFileSync(file, "utf8"), system, opts);
  console.log(`\nVALIDATE · ${label}  (${file})`);
  if (violations.length === 0) {
    console.log("  ✓ 0 violations — output is on-system.");
  } else {
    for (const v of violations) {
      console.log(
        `  ✗ ${v.rule.padEnd(16)} ${file}:${v.line}:${v.column}  ${v.found}  → ${v.suggestion ?? ""}`,
      );
    }
  }
  return violations.length;
}

const bad = show("agent output WITHOUT Arrow", "examples/bad-snippet.tsx");
const good = show("agent output AFTER the fixes", "examples/good-snippet.tsx");

const { changes } = fix(
  readFileSync("examples/bad-snippet.tsx", "utf8"),
  system,
  opts,
);
console.log(`\nFIX · ${changes.length} safe autofix(es) available:`);
for (const c of changes)
  console.log(`  ${c.rule.padEnd(16)} ${c.from}  →  ${c.to}`);

console.log(
  `\nRESULT: bad output caught (${bad}) → corrected output clean (${good}). The system can't drift.`,
);
