import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { DEFAULT_ROUTE, parseHash, routeHref, ROUTES, useHashRoute } from "./routes";

afterEach(() => window.history.replaceState(null, "", "/"));

function changeHash(hash: string) {
  act(() => {
    window.history.pushState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

test("parses each known route and rejects anything else", () => {
  for (const { path } of ROUTES) expect(parseHash(routeHref(path))).toBe(path);
  expect(routeHref("needs-you")).toBe("#/needs-you");
  expect(parseHash("")).toBeNull();
  expect(parseHash("#")).toBeNull();
  expect(parseHash("#/")).toBeNull();
  expect(parseHash("#/journey-typo")).toBeNull();
  expect(parseHash("#needs-you")).toBeNull();
  expect(DEFAULT_ROUTE).toBe("applications");
});

test("the route list is the top-level navigation order", () => {
  expect(ROUTES.map((route) => route.label)).toEqual(["Applications", "Needs you", "Change log", "Ignored mail", "Settings"]);
});

test("no hash opens the default route without rewriting the address", () => {
  const { result } = renderHook(() => useHashRoute());
  expect(result.current).toBe("applications");
  expect(window.location.hash).toBe("");
});

test("reload keeps the route from the address", () => {
  window.history.replaceState(null, "", "/#/change-log");
  const { result } = renderHook(() => useHashRoute());
  expect(result.current).toBe("change-log");
});

test("hash changes (links, back and forward) update the route", () => {
  const { result } = renderHook(() => useHashRoute());
  changeHash("#/ignored-mail");
  expect(result.current).toBe("ignored-mail");
  changeHash("#/settings");
  expect(result.current).toBe("settings");
  act(() => {
    window.history.replaceState(null, "", "#/ignored-mail");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(result.current).toBe("ignored-mail");
});

test("an unknown hash shows the default route and replaces the address", () => {
  window.history.replaceState(null, "", "/?view=x#/nope");
  const lengthBefore = window.history.length;
  const { result } = renderHook(() => useHashRoute());
  expect(result.current).toBe("applications");
  expect(window.location.hash).toBe("#/applications");
  expect(window.location.search).toBe("?view=x");
  expect(window.history.length).toBe(lengthBefore);

  changeHash("#/also-unknown");
  expect(result.current).toBe("applications");
  expect(window.location.hash).toBe("#/applications");
});

test("returning from Gmail consent without a route opens Settings, where the result is shown", () => {
  window.history.replaceState(null, "", "/?gmail=connected");
  const { result } = renderHook(() => useHashRoute());
  expect(result.current).toBe("settings");
});
