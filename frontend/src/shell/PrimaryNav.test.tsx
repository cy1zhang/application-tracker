import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import { PrimaryNav } from "./PrimaryNav";

test("is a list of links to every route, marking only the current page", () => {
  render(<PrimaryNav current="change-log" counts={{}} />);
  const links = within(screen.getByRole("list")).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "#/applications", "#/needs-you", "#/journey", "#/change-log", "#/ignored-mail", "#/settings",
  ]);
  expect(screen.getByRole("link", { name: "Change log" })).toHaveAttribute("aria-current", "page");
  expect(links.filter((link) => link.hasAttribute("aria-current"))).toHaveLength(1);
});

test("Needs you shows an accent badge when something is waiting", () => {
  render(<PrimaryNav current="applications" counts={{ applications: 398, "needs-you": 6 }} />);
  const needsYou = screen.getByRole("link", { name: "Needs you (6 pending)" });
  expect(within(needsYou).getByText("6")).toHaveClass("nav-badge", "nav-badge--accent");
  expect(screen.getByRole("link", { name: "Applications (398)" })).toHaveTextContent("Applications398");
});

test("Needs you shows a plain zero, and no count while loading", () => {
  const { rerender } = render(<PrimaryNav current="applications" counts={{ "needs-you": 0 }} />);
  const needsYou = screen.getByRole("link", { name: "Needs you (0 pending)" });
  expect(within(needsYou).getByText("0")).not.toHaveClass("nav-badge--accent");

  rerender(<PrimaryNav current="applications" counts={{}} />);
  expect(screen.getByRole("link", { name: "Needs you" })).toHaveTextContent(/^Needs you$/);
});
