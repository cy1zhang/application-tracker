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

test.each([1440, 375])("rows are 32px with sticky column letters and header, row numbers and Company frozen at %ipx", (width) => {
  applyStyles(width);
  renderGrid();
  const companyCell = document.querySelector("tbody td")!;
  expect(companyCell).toHaveTextContent("Acme");
  expect(getComputedStyle(companyCell).height).toBe("32px");
  expect(getComputedStyle(companyCell).whiteSpace).toBe("nowrap");
  // Column headers stick under the 22px row of column letters, which sticks to the top.
  for (const letter of document.querySelectorAll(".sheet-letter-row th")) {
    expect(getComputedStyle(letter).position).toBe("sticky");
    expect(getComputedStyle(letter).top).toBe("0px");
    expect(getComputedStyle(letter).height).toBe("22px");
  }
  for (const header of screen.getAllByRole("columnheader")) {
    expect(getComputedStyle(header).position).toBe("sticky");
    expect(getComputedStyle(header).top).toBe("22px");
  }
  const gutter = screen.getByRole("rowheader", { name: "1" });
  expect(getComputedStyle(gutter).position).toBe("sticky");
  expect(getComputedStyle(gutter).left).toBe("0px");
  for (const company of [screen.getByRole("columnheader", { name: "Company" }), companyCell]) {
    expect(getComputedStyle(company).position).toBe("sticky");
    expect(getComputedStyle(company).left).toBe("44px");
  }
});

test("phone grid keeps Cycle visible and scrolls sideways inside its own box", () => {
  applyStyles(375);
  renderGrid();
  const scroll = screen.getByRole("region", { name: "Applications grid" });
  expect(getComputedStyle(scroll).overflowX).toBe("auto");
  expect(getComputedStyle(scroll).maxWidth).toBe("100%");
  expect(getComputedStyle(screen.getByRole("table")).minWidth).toBe("1240px");
  expect(getComputedStyle(screen.getByRole("columnheader", { name: "Cycle" })).display).not.toBe("none");
  const cycleCell = screen.getByRole("button", { name: /^Edit Cycle:/ }).closest("td")!;
  expect(getComputedStyle(cycleCell).display).not.toBe("none");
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

test("the active cell has a 2px accent box; its row number and column letter are highlighted", () => {
  applyStyles(1440);
  renderGrid();
  const status = screen.getByRole("button", { name: /^Edit Status:/ });
  fireEvent.focus(status);
  const cell = status.closest("td")!;
  expect(getComputedStyle(cell).boxShadow).toBe("inset 0 0 0 2px var(--color-accent)");
  expect(getComputedStyle(screen.getByRole("rowheader", { name: "1" })).color).toBe("var(--color-accent-hover)");
  expect(getComputedStyle(document.querySelector(".sheet-letter-row [data-active-col]")!).color).toBe("var(--color-accent-hover)");
  expect(document.querySelector(".sheet-letter-row [data-active-col]")).toHaveTextContent("D");
});

test("recently changed cells get the teal automation tint with a corner dot; the needs-input hatch still wins", () => {
  applyStyles(1440);
  const recentChanges = new Map([["app-1", new Set(["status", "season"])]]);
  render(<SheetGrid applications={[makeApplication({ season: null, year: null })]} recentChanges={recentChanges} sortKey="company" direction="asc" onSort={vi.fn()} onSelect={vi.fn()} onReload={vi.fn()} />);
  const status = screen.getByRole("button", { name: /^Edit Status:/ }).closest("td")!;
  const cycle = screen.getByRole("button", { name: /^Edit Cycle:/ }).closest("td")!;
  const company = screen.getByRole("button", { name: /^Edit Company:/ }).closest("td")!;
  // A distinct hue from the active row's accent tint, plus a non-colour cue (the dot), drawn as a background so the
  // cell gains no element or Tab stop.
  expect(getComputedStyle(status).background).toMatch(/^radial-gradient\(.*var\(--color-recent-change-mark\).*\), var\(--color-recent-change-bg\)$/);
  expect(getComputedStyle(company).background).toBe("var(--color-surface)");
  expect(cycle).toHaveAttribute("data-recent-change");
  expect(getComputedStyle(cycle).background).toContain("repeating-linear-gradient");
});
