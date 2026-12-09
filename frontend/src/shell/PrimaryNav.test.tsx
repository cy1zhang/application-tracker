import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { applyStyles, removeStyles } from "../test/mediaStyles";
import { PrimaryNav } from "./PrimaryNav";
import type { Route } from "./routes";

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

afterEach(removeStyles);

function menuButton() {
  return screen.getByRole("button", { name: /^Menu/ });
}

/** In the top bar, as App renders it; the button is display:none (so has no role query) in the wide layout. */
function renderInTopBar(current: Route) {
  const view = render(<header className="top-bar"><nav className="top-bar-nav"><PrimaryNav current={current} counts={{}} /></nav></header>);
  return { toggle: view.container.querySelector<HTMLButtonElement>(".nav-menu-toggle")!, list: view.container.querySelector("ul")! };
}

test("a menu button names the current page and opens the page list", () => {
  render(<PrimaryNav current="ignored-mail" counts={{}} />);
  const button = menuButton();
  expect(button).toHaveAccessibleName("Menu, Ignored mail");
  expect(button).toHaveAttribute("aria-expanded", "false");
  const list = screen.getByRole("list");
  expect(button).toHaveAttribute("aria-controls", list.id);

  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
});

test("the menu button keeps a waiting Needs you count visible", () => {
  const { rerender } = render(<PrimaryNav current="applications" counts={{ "needs-you": 6 }} />);
  expect(menuButton()).toHaveAccessibleName("Menu, Applications, Needs you 6 pending");
  rerender(<PrimaryNav current="applications" counts={{ "needs-you": 0 }} />);
  expect(menuButton()).toHaveAccessibleName("Menu, Applications");
});

test("the menu button's pending count is labelled, so it does not read as the current page's count", () => {
  render(<PrimaryNav current="applications" counts={{ applications: 398, "needs-you": 6 }} />);
  const toggle = menuButton();
  expect(toggle).toHaveTextContent("ApplicationsNeeds you 6");
  expect(within(toggle).getByText("Needs you 6")).toHaveClass("nav-badge", "nav-badge--accent");
});

test("Escape closes the open menu and returns focus to its button", () => {
  render(<PrimaryNav current="applications" counts={{}} />);
  fireEvent.click(menuButton());
  const link = screen.getByRole("link", { name: "Journey" });
  act(() => link.focus());
  fireEvent.keyDown(link, { key: "Escape" });
  expect(menuButton()).toHaveAttribute("aria-expanded", "false");
  expect(menuButton()).toHaveFocus();
});

test("choosing a page closes the menu and leaves focus on its button, which names the new page", () => {
  const { rerender } = render(<PrimaryNav current="applications" counts={{}} />);
  fireEvent.click(menuButton());
  const link = screen.getByRole("link", { name: "Settings" });
  act(() => link.focus());
  rerender(<PrimaryNav current="settings" counts={{}} />);
  expect(menuButton()).toHaveAttribute("aria-expanded", "false");
  expect(menuButton()).toHaveAccessibleName("Menu, Settings");
  expect(menuButton()).toHaveFocus();
});

test("the menu closes on an outside click or when focus moves out of it", () => {
  render(<><PrimaryNav current="applications" counts={{}} /><button type="button">Elsewhere</button></>);
  fireEvent.click(menuButton());
  fireEvent.mouseDown(document.body);
  expect(menuButton()).toHaveAttribute("aria-expanded", "false");

  fireEvent.click(menuButton());
  const link = screen.getByRole("link", { name: "Settings" });
  act(() => link.focus());
  act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
  expect(menuButton()).toHaveAttribute("aria-expanded", "false");
});

test.each([375, 390, 560, 760])("at %ipx the links sit behind the menu button until it is opened", (width) => {
  applyStyles(width);
  const { toggle, list } = renderInTopBar("ignored-mail");
  expect(getComputedStyle(toggle).display).not.toBe("none");
  expect(getComputedStyle(list).display).toBe("none");
  fireEvent.click(toggle);
  expect(getComputedStyle(list).display).not.toBe("none");
});

test.each([1440, 1024])("at %ipx the links show inline and the menu button is hidden", (width) => {
  applyStyles(width);
  const { toggle, list } = renderInTopBar("ignored-mail");
  expect(getComputedStyle(toggle).display).toBe("none");
  expect(getComputedStyle(list).display).not.toBe("none");
});
