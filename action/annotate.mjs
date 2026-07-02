// Reads `arrow check --json` output and emits GitHub PR annotations + a job
// summary, then exits non-zero per FAIL_ON. Used by action.yml.
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import process from "node:process";

const jsonPath = process.argv[2];
const errPath = process.argv[3];
const exitPath = process.argv[4];
const failOn = (process.env.FAIL_ON || "error").toLowerCase();

const checkExit = (() => {
  try {
    return Number.parseInt(readFileSync(exitPath, "utf8").trim(), 10);
  } catch {
    return 0; // no exit file (older action.yml) — fall back to JSON-only behavior
  }
})();

/** @type {Array<{file:string, v:{rule:string,severity:string,line:number,column:number,found:string,message:string,suggestion?:string}}>} */
let results = null;
try {
  const raw = JSON.parse(readFileSync(jsonPath, "utf8"));
  if (Array.isArray(raw)) results = raw;
} catch {
  // no parsable JSON — handled below
}

// The check itself failed to run (exit ≥ 2: no files matched, missing system,
// bad flags) or produced no JSON. A gate that did not run must NEVER pass —
// regardless of fail-on — otherwise a config typo silently disables Arrow.
if (checkExit >= 2 || results === null) {
  const note =
    errPath && existsSync(errPath) ? readFileSync(errPath, "utf8").trim() : "";
  const reason =
    note || `arrow check exited ${checkExit} without producing results`;
  console.log(
    `::error title=Arrow did not run::${reason.replace(/\r?\n/g, " — ")}`,
  );
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(
      summaryPath,
      `## Arrow — design-system drift\n\n**The check did not run.**\n\n> ${reason}\n\nFix the configuration (globs, \`arrow.config.json\`, or the system file) — a gate that does not run cannot pass.\n`,
    );
  }
  console.log(`arrow: check did not run (exit ${checkExit}).`);
  process.exit(1);
}

// GitHub workflow-command escaping
const esc = (s) =>
  String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

let errors = 0;
let advisories = 0;
for (const { file, v } of results) {
  if (v.severity === "error") errors++;
  else advisories++;
  const cmd = v.severity === "error" ? "error" : "warning";
  const msg = `${v.rule}: ${v.message}${v.suggestion ? ` → ${v.suggestion}` : ""}`;
  console.log(
    `::${cmd} file=${file},line=${v.line},col=${v.column},title=Arrow::${esc(msg)}`,
  );
}

// Job summary (Markdown)
const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  const lines = ["## Arrow — design-system drift", ""];
  if (results.length === 0) {
    const note =
      errPath && existsSync(errPath)
        ? readFileSync(errPath, "utf8").trim()
        : "";
    lines.push("✓ No violations — output is on-system.");
    if (note) lines.push("", `> ${note}`);
  } else {
    const files = new Set(results.map((r) => r.file)).size;
    lines.push(
      `**${errors} error(s), ${advisories} advisory** across ${files} file(s).`,
      "",
    );
    lines.push(
      "| sev | rule | location | found | fix |",
      "|---|---|---|---|---|",
    );
    for (const { file, v } of results.slice(0, 50)) {
      lines.push(
        `| ${v.severity} | \`${v.rule}\` | ${file}:${v.line}:${v.column} | \`${v.found}\` | ${v.suggestion ?? ""} |`,
      );
    }
    if (results.length > 50)
      lines.push("", `…and ${results.length - 50} more.`);
  }
  appendFileSync(summaryPath, `${lines.join("\n")}\n`);
}

console.log(`arrow: ${errors} error(s), ${advisories} advisory.`);

const shouldFail =
  failOn === "never"
    ? false
    : failOn === "advisory"
      ? errors + advisories > 0
      : errors > 0;
process.exit(shouldFail ? 1 : 0);
