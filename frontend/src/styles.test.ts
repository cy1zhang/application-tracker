import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const css = readFileSync("src/styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// The design tokens live in the first `:root { … }` block; everything else must use them.
function splitTokenBlock(source: string) {
  const start = source.indexOf(":root {");
  if (start === -1) return { tokens: "", rest: source };
  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}" && --depth === 0) {
      return { tokens: source.slice(start, index + 1), rest: source.slice(0, start) + source.slice(index + 1) };
    }
  }
  throw new Error("Unclosed :root block");
}

const { tokens, rest } = splitTokenBlock(css);

test("raw colors appear only in the :root token block", () => {
  expect(tokens.includes("--color-text:"), "--color-text token").toBe(true);
  expect(rest.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
  expect(rest.match(/\b(?:rgba?|hsla?)\(/gi) ?? []).toEqual([]);
});

test("every custom property that is used is defined", () => {
  const defined = new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g), (match) => match[1]));
  const used = new Set(Array.from(css.matchAll(/var\(\s*(--[\w-]+)/g), (match) => match[1]));
  expect([...used].filter((name) => !defined.has(name))).toEqual([]);
});

test.each([
  "applied",
  "oa_received",
  "interviewing",
  "offer",
  "offer_accepted",
  "offer_declined",
  "rejected",
  "withdrawn",
  "unknown",
])("status chip class exists for %s", (status) => {
  const token = `--status-${status.replace(/_/g, "-")}`;
  expect(new RegExp(`\\.status-chip--${status}\\b`).test(rest), `.status-chip--${status} rule`).toBe(true);
  expect(tokens.includes(`${token}-bg:`), `${token}-bg token`).toBe(true);
  expect(tokens.includes(`${token}-fg:`), `${token}-fg token`).toBe(true);
});
