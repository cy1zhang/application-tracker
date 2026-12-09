import { useEffect, useRef, useState } from "react";

import { ApiError, getSettings, listAllApplications, listAllReviews } from "./api/client";
import type { Application, AutoApplyMode, ReviewItem } from "./api/types";
import { GmailSyncProvider } from "./gmail/GmailSyncContext";
import { JourneyPage } from "./journey/JourneyPage";
import { DeleteAccount } from "./settings/DeleteAccount";
import { SettingsPage } from "./settings/SettingsPage";
import { PrimaryNav } from "./shell/PrimaryNav";
import { useHashRoute, type Route } from "./shell/routes";
import { TopBar } from "./shell/TopBar";
import { isDecisionReview, isSheetPage, Sheet } from "./sheet/Sheet";
import "./styles.css";

type AppProps = {
  email?: string | null;
  onSignOut?: () => void;
  onAccountDeleted?: () => void;
};

function App({ email, onSignOut, onAccountDeleted }: AppProps) {
  const route = useHashRoute();
  const [deleting, setDeleting] = useState(false);
  const [applications, setApplications] = useState<Application[] | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [reviewLoading, setReviewLoading] = useState(true);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [autoApplyMode, setAutoApplyMode] = useState<AutoApplyMode>("off");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  // Bumped when a Gmail sync finishes, so the sheet reloads AI changes.
  const [syncRevision, setSyncRevision] = useState(0);
  // Bumped when the AI queue may have changed, so the top bar reloads its summary.
  const [queueRevision, setQueueRevision] = useState(0);
  // Loads can overlap; only the most recently started one may update state.
  const latestLoad = useRef(0);
  const latestReviewLoad = useRef(0);

  async function loadApplications() {
    const load = ++latestLoad.current;
    setLoadError(null);
    try {
      const loaded = await listAllApplications();
      if (load === latestLoad.current) {
        setApplications(loaded);
      }
    } catch (error) {
      if (load === latestLoad.current) {
        if (error instanceof ApiError && error.status === 403) {
          setAccessDenied(true);
        } else {
          setLoadError(
            error instanceof ApiError ? error.message : "Could not load applications.",
          );
        }
      }
    }
  }

  async function loadReviews() {
    const load = ++latestReviewLoad.current;
    try {
      const loaded = await listAllReviews();
      if (load === latestReviewLoad.current) {
        setReviews(loaded);
        setReviewError(null);
      }
    } catch (error) {
      if (load === latestReviewLoad.current) {
        if (error instanceof ApiError && error.status === 403) setAccessDenied(true);
        else setReviewError(error instanceof ApiError ? error.message : "Could not load reviews.");
      }
    } finally {
      if (load === latestReviewLoad.current) setReviewLoading(false);
    }
  }

  async function refreshAfterReview() {
    await Promise.all([loadApplications(), loadReviews()]);
  }

  async function syncFinished() {
    setSyncRevision((current) => current + 1);
    setQueueRevision((current) => current + 1);
    await refreshAfterReview();
  }

  useEffect(() => {
    const onDeleting = () => setDeleting(true);
    const onDeleted = () => onAccountDeleted?.();
    window.addEventListener("account-deleting", onDeleting);
    window.addEventListener("account-deleted", onDeleted);
    return () => {
      window.removeEventListener("account-deleting", onDeleting);
      window.removeEventListener("account-deleted", onDeleted);
    };
  }, [onAccountDeleted]);

  useEffect(() => {
    void loadApplications();
    void loadReviews();
    void getSettings().then((settings) => setAutoApplyMode(settings.auto_apply_mode ?? "off")).catch(() => {});
  }, []);

  const showTracker = !deleting && !accessDenied;
  const counts: Partial<Record<Route, number>> = {};
  if (applications !== null) counts.applications = applications.length;
  if (!reviewLoading && reviewError === null) counts["needs-you"] = reviews.filter(isDecisionReview).length;

  return (
    <GmailSyncProvider onSyncFinished={syncFinished}>
      <div className="app-shell">
        {/* First Tab stop: past the navigation and the sheet's toolbar, straight to the grid's one Tab stop. A button,
            not an in-page link: "#…" hrefs are routes here. */}
        {showTracker && route === "applications" && applications !== null && loadError === null && (
          <button type="button" className="skip-link" onClick={() => (document.querySelector<HTMLElement>(".sheet-grid [tabindex='0']") ?? document.querySelector<HTMLElement>(".sheet-grid-scroll"))?.focus()}>
            Skip to sheet
          </button>
        )}
        <TopBar
          email={email}
          onSignOut={onSignOut}
          mode={autoApplyMode}
          revision={queueRevision}
          showStatus={showTracker}
          navigation={showTracker ? <PrimaryNav current={route} counts={counts} /> : undefined}
        />

        <main className="content">
          {deleting && (
            <DeleteAccount resumed onAccountDeleted={() => onAccountDeleted?.()} />
          )}
          {!deleting && accessDenied && (
            <section className="page" aria-labelledby="access-denied-title">
              <h1 id="access-denied-title">Access denied</h1>
              <p>Ask the app administrator to approve your account.</p>
            </section>
          )}
          {showTracker && route !== "settings" && (loadError !== null ? (
            <div role="alert" className="error">
              <p>Could not load applications: {loadError}</p>
              <button type="button" onClick={() => void loadApplications()}>Retry</button>
            </div>
          ) : applications === null && (
            <p className="muted">Loading applications…</p>
          ))}
          {/* Mounted for every route once loaded, so its state survives navigation; it renders only sheet pages. */}
          {showTracker && loadError === null && applications !== null && (
            <Sheet
              page={isSheetPage(route) ? route : null}
              applications={applications}
              reviews={reviews}
              onReload={refreshAfterReview}
              mode={autoApplyMode}
              onModeChange={setAutoApplyMode}
              onAiChanged={() => setQueueRevision((current) => current + 1)}
              syncRevision={syncRevision}
              reviewLoading={reviewLoading}
              reviewError={reviewError}
            />
          )}
          {showTracker && route === "journey" && loadError === null && applications !== null && <JourneyPage applications={applications} />}
          {showTracker && route === "settings" && (
            <SettingsPage autoApplyMode={autoApplyMode} onModeChange={setAutoApplyMode} email={email} onSignOut={onSignOut} />
          )}
        </main>
      </div>
    </GmailSyncProvider>
  );
}

export default App;
