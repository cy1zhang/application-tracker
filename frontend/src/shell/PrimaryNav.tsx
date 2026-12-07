import { ROUTES, routeHref, type Route } from "./routes";

type Props = {
  current: Route;
  /** Counts shown beside a page's name; a missing count (e.g. still loading) shows nothing. */
  counts: Partial<Record<Route, number>>;
};

export function PrimaryNav({ current, counts }: Props) {
  return (
    <ul className="nav-list">
      {ROUTES.map(({ path, label }) => {
        const count = counts[path];
        const needsYou = path === "needs-you";
        const name = count === undefined ? undefined : `${label} (${count}${needsYou ? " pending" : ""})`;
        return (
          <li key={path}>
            <a
              className="nav-link" href={routeHref(path)} aria-label={name}
              aria-current={path === current ? "page" : undefined}
            >
              {label}
              {count !== undefined && (
                <span className={needsYou ? `nav-badge${count > 0 ? " nav-badge--accent" : ""}` : "nav-count"}>
                  {count}
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
