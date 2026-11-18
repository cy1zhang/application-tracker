import { readFileSync } from "node:fs";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ApplicationForm } from "../applications/ApplicationForm";
import { makeApplication } from "../test/fixtures";
import { SheetGrid } from "./SheetGrid";

// jsdom does not evaluate media queries. Apply the stylesheet's matching rules
// to check responsive constraints; real geometry still needs browser verification.
function applyStyles(width: number) {
  const source = document.createElement("style");
  source.textContent = readFileSync("src/styles.css", "utf8");
  document.head.append(source);
  const active = document.createElement("style");
  active.textContent = Array.from(source.sheet!.cssRules).map((rule) => {
    if (rule instanceof CSSMediaRule) {
      const maxWidth = rule.conditionText.match(/max-width:\s*(\d+)px/);
      return maxWidth && width <= Number(maxWidth[1]) ? Array.from(rule.cssRules).map((child) => child.cssText).join("\n") : "";
    }
    return rule.cssText;
  }).join("\n");
  source.remove();
  document.head.append(active);
}

afterEach(() => document.head.querySelectorAll("style").forEach((style) => style.remove()));

function renderGrid() {
  render(<SheetGrid applications={[makeApplication()]} sortKey="company" direction="asc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
}

test.each([1440, 375])("inline text and status editors fill their cells at %ipx", (width) => {
  applyStyles(width);
  renderGrid();
  fireEvent.click(screen.getByRole("button", { name: /^Edit Role:/ }));
  const input = screen.getByRole("textbox", { name: "Role" });
  expect(getComputedStyle(input).width).toBe("100%");
  expect(getComputedStyle(input).minWidth).toBe("0px");
  expect(getComputedStyle(input).maxWidth).toBe("100%");
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: /^Edit Status:/ }));
  expect(getComputedStyle(screen.getByRole("combobox", { name: "Status" })).width).toBe("100%");
});

test("cycle editors can wrap and shrink within a narrow cell", () => {
  applyStyles(600);
  renderGrid();
  fireEvent.click(screen.getByRole("button", { name: /^Edit Cycle:/ }));
  const season = screen.getByRole("combobox", { name: "Season" });
  const year = screen.getByRole("spinbutton", { name: "Year" });
  expect(getComputedStyle(season.parentElement!).flexWrap).toBe("wrap");
  expect(getComputedStyle(season.parentElement!).width).toBe("100%");
  expect(getComputedStyle(season).minWidth).toBe("0px");
  expect(getComputedStyle(year).maxWidth).toBe("100%");
});

test("phone grid fits its container and reserves room for Status by hiding Cycle", () => {
  applyStyles(375);
  renderGrid();
  const headers = screen.getAllByRole("columnheader", { hidden: true });
  expect(getComputedStyle(screen.getByRole("table")).minWidth).toBe("0px");
  expect(getComputedStyle(headers[2]).display).toBe("none");
  expect(getComputedStyle(document.querySelectorAll("tbody td")[2]).display).toBe("none");
  expect(getComputedStyle(headers[3]).display).not.toBe("none");
  expect(getComputedStyle(headers[3]).width).toBe("30%");
});

test.each([1440, 375])("application form gives text fields room at %ipx", (width) => {
  applyStyles(width);
  render(<ApplicationForm submitLabel="Create application" onSubmit={vi.fn()} onCancel={vi.fn()} />);
  const company = screen.getByRole("textbox", { name: "Company" });
  const role = screen.getByRole("textbox", { name: "Role" });
  const grid = company.parentElement!.parentElement!;
  expect(getComputedStyle(grid).gridTemplateColumns).toBe(width === 375 ? "minmax(0, 1fr)" : "repeat(10, minmax(0, 1fr))");
  expect(getComputedStyle(company.parentElement!).gridColumn).toBe(width === 375 ? "auto" : "span 5");
  expect(getComputedStyle(role.parentElement!).gridColumn).toBe(width === 375 ? "auto" : "span 5");
});
