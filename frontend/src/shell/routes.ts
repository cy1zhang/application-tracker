import { useEffect, useState } from "react";

/** Top-level pages in navigation order. Adding a page = one entry here plus its case in App. */
export const ROUTES = [
  { path: "applications", label: "Applications" },
  { path: "needs-you", label: "Needs you" },
  { path: "change-log", label: "Change log" },
  { path: "ignored-mail", label: "Ignored mail" },
  { path: "settings", label: "Settings" },
] as const;

export type Route = (typeof ROUTES)[number]["path"];

export const DEFAULT_ROUTE: Route = "applications";

export function routeHref(route: Route): string {
  return `#/${route}`;
}

export function parseHash(hash: string): Route | null {
  if (!hash.startsWith("#/")) return null;
  const path = hash.slice(2);
  return ROUTES.find((route) => route.path === path)?.path ?? null;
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
