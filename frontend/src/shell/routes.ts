import { useEffect, useState } from "react";

/** Top-level pages in navigation order. Adding a page = one entry here plus its case in App. */
export const ROUTES = [
  { path: "applications", label: "Applications" },
  { path: "needs-you", label: "Needs you" },
  { path: "journey", label: "Journey" },
  { path: "change-log", label: "Change log" },
  { path: "ignored-mail", label: "Ignored mail" },
  { path: "settings", label: "Settings" },
] as const;

export type Route = (typeof ROUTES)[number]["path"];

export const DEFAULT_ROUTE: Route = "applications";

export function routeHref(route: Route): string {
  return `#/${route}`;
}

/** The route in "#/<route>" or "#/<route>?<query>"; the query holds page state such as Journey filters. */
export function parseHash(hash: string): Route | null {
  if (!hash.startsWith("#/")) return null;
  const path = hash.slice(2).split("?", 1)[0];
  return ROUTES.find((route) => route.path === path)?.path ?? null;
}

/** The query after the route in the hash ("#/journey?season=summer" → season=summer). */
export function hashQuery(hash: string): URLSearchParams {
  const start = hash.indexOf("?");
  return new URLSearchParams(start === -1 ? "" : hash.slice(start + 1));
}

/**
 * Opens a route in a new history entry carrying `state` (read back from window.history.state, so Back and Forward
 * restore it). pushState fires no hashchange, so one is dispatched for useHashRoute and other listeners.
 */
export function navigate(route: Route, state: unknown = null): void {
  window.history.pushState(state, "", routeHref(route));
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

function currentRoute(): Route {
  const parsed = parseHash(window.location.hash);
  if (parsed) return parsed;
  // Google consent returns to "/?gmail=…" with no route; the result is shown on Settings.
  return new URLSearchParams(window.location.search).has("gmail") ? "settings" : DEFAULT_ROUTE;
}

/** Hash routing (#/needs-you …): links change the hash, so back/forward and reload work without a router. */
export function useHashRoute(): Route {
  const [route, setRoute] = useState(currentRoute);

  useEffect(() => {
    function sync(next: Route) {
      // Unknown routes are replaced, not added, so Back doesn't return to them. A route that came from the query
      // (the Gmail consent return) is written into the hash, because Settings removes that query once it has read it.
      const rewrite = window.location.hash ? !parseHash(window.location.hash) : next !== DEFAULT_ROUTE;
      if (rewrite) window.history.replaceState(window.history.state, "", routeHref(next));
      setRoute(next);
    }
    // The route read at first render: child effects (Settings) run before this one and may already have
    // removed "?gmail=…" from the address.
    sync(route);
    const onHashChange = () => sync(currentRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  return route;
}
