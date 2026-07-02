import { test } from "node:test";
import assert from "node:assert/strict";
import { expandBraces, globToRegExp } from "../src/glob.ts";

test("expandBraces expands the documented pattern", () => {
  assert.deepEqual(expandBraces("src/**/*.{tsx,jsx,css}"), [
    "src/**/*.tsx",
    "src/**/*.jsx",
    "src/**/*.css",
  ]);
});

test("expandBraces handles multiple and nested groups", () => {
  assert.deepEqual(expandBraces("{a,b}/x.{ts,js}"), [
    "a/x.ts",
    "a/x.js",
    "b/x.ts",
    "b/x.js",
  ]);
  assert.deepEqual(expandBraces("f.{t{s,sx}}"), ["f.ts", "f.tsx"]);
});

test("expandBraces leaves brace-free and unbalanced patterns alone", () => {
  assert.deepEqual(expandBraces("src/**/*.tsx"), ["src/**/*.tsx"]);
  assert.deepEqual(expandBraces("weird{unclosed"), ["weird{unclosed"]);
});

test("globToRegExp matches path segments correctly", () => {
  const re = globToRegExp("src/**/*.tsx");
  assert.ok(re.test("src/a/b/c.tsx"));
  assert.ok(re.test("src/c.tsx"));
  assert.ok(!re.test("src/c.ts"));
  assert.ok(!re.test("other/c.tsx"));
});

test("expanded brace pattern matches every extension", () => {
  const res = expandBraces("examples/**/*.{tsx,css}").map(globToRegExp);
  assert.ok(res.some((re) => re.test("examples/bad-snippet.tsx")));
  assert.ok(res.some((re) => re.test("examples/deep/styles.css")));
  assert.ok(!res.some((re) => re.test("examples/tokens.json")));
});
