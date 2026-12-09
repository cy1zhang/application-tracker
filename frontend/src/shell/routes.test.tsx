import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { DEFAULT_ROUTE, hashQuery, navigate, parseHash, routeHref, ROUTES, useHashRoute } from "./routes";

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
  expect(ROUTES.map((route) => route.label)).toEqual(["Applications", "Needs you", "Journey", "Change log", "Ignored mail", "Settings"]);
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

test("a route may carry a query (page filters) after its path", () => {
  expect(parseHash("#/journey?season=summer&year=2027")).toBe("journey");
  expect(parseHash("#/journey?")).toBe("journey");
  expect(parseHash("#/nope?season=summer")).toBeNull();
  expect(hashQuery("#/journey?season=summer&days=14").get("days")).toBe("14");
  expect(hashQuery("#/journey").toString()).toBe("");
});

test("reload keeps a route's query", () => {
  window.history.replaceState(null, "", "/#/journey?season=summer");
  const { result } = renderHook(() => useHashRoute());
  expect(result.current).toBe("journey");
  expect(window.location.hash).toBe("#/journey?season=summer");
});

test("navigate adds a history entry with state and switches the route", () => {
  const { result } = renderHook(() => useHashRoute());
  const lengthBefore = window.history.length;
  act(() => navigate("journey"));
  expect(result.current).toBe("journey");
  act(() => navigate("applications", { marker: 1 }));
  expect(result.current).toBe("applications");
  expect(window.location.hash).toBe("#/applications");
  expect(window.history.state).toEqual({ marker: 1 });
  expect(window.history.length).toBe(lengthBefore + 2);
});
