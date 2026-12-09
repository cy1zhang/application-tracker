import { readFileSync } from "node:fs";

let applied: HTMLStyleElement | null = null;

/** Whether a media rule's max-width / min-width conditions hold at `width`; other media rules never apply. */
function matches(condition: string, width: number): boolean {
  const max = condition.match(/max-width:\s*(\d+)px/);
  const min = condition.match(/min-width:\s*(\d+)px/);
  if (!max && !min) return false;
  return (!max || width <= Number(max[1])) && (!min || width >= Number(min[1]));
}

/**
 * jsdom does not evaluate media queries: apply the stylesheet's rules that match a viewport `width` (max-width and
 * min-width queries only), as sheet/layout.test.tsx does. Undo with `removeStyles` after each test. Real geometry
 * still needs a browser check.
 */
export function applyStyles(width: number) {
  const source = document.createElement("style");
  source.textContent = readFileSync("src/styles.css", "utf8");
  document.head.append(source);
  const active = document.createElement("style");
  active.textContent = Array.from(source.sheet!.cssRules).map((rule) => {
    if (rule instanceof CSSMediaRule) {
      return matches(rule.conditionText, width) ? Array.from(rule.cssRules).map((child) => child.cssText).join("\n") : "";
    }
    return rule.cssText;
  }).join("\n");
  source.remove();
  document.head.append(active);
  applied = active;
}

/** Removes only the stylesheet `applyStyles` added. */
export function removeStyles() {
  applied?.remove();
  applied = null;
}
