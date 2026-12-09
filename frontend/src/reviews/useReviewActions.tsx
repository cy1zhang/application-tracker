import { useState } from "react";

import { ApiError, resolveReview } from "../api/client";
import type { Application, ApplicationValues, ReviewApplicationCreate, ReviewItem, ReviewResolution } from "../api/types";
import { buildPatch } from "../applications/ApplicationForm";
import { FIELD_LABELS, STATUS_LABELS, formatFieldValue } from "../applications/labels";
import { describeProposal, rowName } from "./describe";
import type { CardAction } from "./ReviewCard";

export type ActiveAction = { messageId: string; kind: CardAction; application?: Application };
export type Notice = { id: number; text: string };

// Stable, so React calls it only when a new notice element mounts, not on every re-render.
function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

/** The outcome of the last action: an alert, or a status notice that takes focus so keyboard users aren't stranded. */
export function ReviewFeedback({ error, notice }: { error: string | null; notice: Notice | null }) {
  return <>
    {error && <p role="alert" className="review-error">{error}</p>}
    {notice && <p role="status" className="triage-notice" tabIndex={-1} ref={focusOnMount} key={notice.id}>{notice.text}</p>}
  </>;
}

/** Review resolutions (accept, attach, edit, create, dismiss) with their plain-words outcome and 409 handling. */
export function useReviewActions(onResolved: () => Promise<void>) {
  const [active, setActive] = useState<ActiveAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  // `id` keys the notice so each resolution mounts a fresh element, which takes focus even when its text repeats.
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  // The review whose resolution is in flight, so its card (not every card) can show the busy state.
  const [pendingId, setPendingId] = useState<string | null>(null);
  // Reviews the server has accepted a resolution for. The list that still holds them catches up after a reload, which
  // can be slow; a card for one of these is already answered and should not stay on screen.
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set());

  function announce(text: string) {
    setError(null);
    setNotice((previous) => ({ id: (previous?.id ?? 0) + 1, text }));
  }

  function fail(text: string) {
    setNotice(null);
    setError(text);
  }

  function clear() {
    setError(null);
    setNotice(null);
  }

  async function resolve(messageId: string, payload: ReviewResolution, outcome: string) {
    setBusy(true);
    setPendingId(messageId);
    clear();
    try {
      await resolveReview(messageId, payload);
      setResolved((previous) => new Set(previous).add(messageId));
      setActive(null);
      // Announce first: the notice takes focus while the card is still mounted, so focus never falls to <body>
      // when the reload removes the resolved card.
      announce(outcome);
      await onResolved();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        await onResolved();
        setActive(null);
        setError("The review or application changed. The latest data is loaded.");
      } else {
        setError(caught instanceof ApiError ? caught.message : "Could not save review.");
      }
    } finally {
      setBusy(false);
      setPendingId(null);
    }
  }

  function start(messageId: string, kind: CardAction, application?: Application) {
    setActive({ messageId, kind, application: application && { ...application } });
    clear();
  }

  async function accept(review: ReviewItem, application: Application) {
    const change = describeProposal(review.proposed_status, review.proposed_season, review.proposed_year, review.proposed_interview_round ?? null);
    await resolve(review.message_id, {
      action: "accept",
      expected_version: application.version,
      expected_review_version: review.review_version ?? 0,
    }, `Set ${rowName(application)} to ${change}.`);
  }

  async function attach(review: ReviewItem, application: Application) {
    const untouched = review.proposed_status
      ? ` Its status was not changed (the email suggested ${STATUS_LABELS[review.proposed_status]}).`
      : "";
    await resolve(review.message_id, {
      action: "attach",
      application_id: application.application_id,
      expected_version: application.version,
    }, `Attached to ${rowName(application)}.${untouched}`);
  }

  async function edit(review: ReviewItem, application: Application, values: ApplicationValues) {
    const patch = buildPatch(application, values);
    if (patch === null) {
      setError("Change at least one field before saving.");
      return;
    }
    const changes = Object.entries(patch)
      .filter(([field]) => field !== "expected_version")
      .map(([field, value]) => `${FIELD_LABELS[field] ?? field} → ${formatFieldValue(field, value)}`);
    await resolve(review.message_id, {
      action: "edit",
      application_id: application.application_id,
      patch,
    }, `Updated ${rowName(application)}: ${changes.join(", ")}.`);
  }

  async function create(review: ReviewItem, values: ApplicationValues) {
    const application = values as ReviewApplicationCreate;
    await resolve(review.message_id, { action: "create", application }, `Created a new row: ${rowName(application)}.`);
  }

  async function dismiss(review: ReviewItem) {
    await resolve(review.message_id, { action: "reject" }, "Dismissed. Your sheet was not changed.");
  }

  return {
    active, busy, pendingId, resolved, error, notice,
    start, cancel: () => setActive(null), accept, attach, edit, create, dismiss, announce, fail, clear,
  };
}
