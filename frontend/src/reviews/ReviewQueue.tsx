import { useEffect, useState } from "react";

import { getApplication } from "../api/client";
import type { Application, ReviewItem } from "../api/types";
import { formatDate } from "../format/dates";
import { TriageCard } from "./ReviewCard";
import { ReviewFeedback, useReviewActions } from "./useReviewActions";

interface ReviewQueueProps {
  reviews: ReviewItem[];
  applications: Application[];
  onResolved: () => Promise<void>;
  onBack?: () => void;
  title?: string;
  emptyMessage?: string;
  dismissLabel?: string;
}

function oldestReceived(reviews: ReviewItem[]): string | null {
  const times = reviews.map((review) => review.received_at).filter((value): value is string => Boolean(value) && !Number.isNaN(Date.parse(value!)));
  return times.length > 0 ? times.reduce((oldest, value) => (Date.parse(value) < Date.parse(oldest) ? value : oldest)) : null;
}

export function ReviewQueue({ reviews, applications, onResolved, onBack, title = "Needs you", emptyMessage = "No emails need review.", dismissLabel = "Dismiss" }: ReviewQueueProps) {
  const [visibleCount, setVisibleCount] = useState(20);
  const actions = useReviewActions(onResolved);
  const { active, busy } = actions;
  const [linkedApplications, setLinkedApplications] = useState<Record<string, Application>>({});
  const suggested = reviews.filter((review) => review.ai_proposal);
  const orderedReviews = [...suggested, ...reviews.filter((review) => !review.ai_proposal)];
  const oldest = oldestReceived(reviews);

  useEffect(() => {
    const missingIds = [...new Set(reviews.map((review) => review.application_id).filter(
      (id): id is string => id !== null && !applications.some((item) => item.application_id === id),
    ))];
    let current = true;
    void Promise.all(missingIds.map(async (id) => {
      try {
        return [id, await getApplication(id)] as const;
      } catch {
        return null;
      }
    })).then((resolved) => {
      if (current) setLinkedApplications(Object.fromEntries(resolved.filter((item) => item !== null)));
    });
    return () => { current = false; };
  }, [reviews, applications]);

  return (
    <section className="page triage" aria-labelledby="reviews-title">
      {onBack && <button type="button" className="link" onClick={onBack}>← Back to applications</button>}
      <div className="triage-header">
        <h1 id="reviews-title">{title}</h1>
        {reviews.length > 0 && (
          <p className="triage-summary">
            <span>{reviews.length} pending</span>
            {oldest && `, oldest from ${formatDate(oldest)}`}. Nothing changes in your sheet until you choose.
          </p>
        )}
      </div>
      <ReviewFeedback error={actions.error} notice={actions.notice} />
      {suggested.length > 0 && <p className="muted">{suggested.length} {suggested.length === 1 ? "review has" : "reviews have"} AI suggestions (shown first)</p>}
      {reviews.length === 0 && <p className="empty">{emptyMessage}</p>}
      <div className="triage-list">
        {orderedReviews.slice(0, visibleCount).map((review) => {
          const application = applications.find(
            (item) => item.application_id === review.application_id,
          ) ?? linkedApplications[review.application_id ?? ""];
          const mine = active?.messageId === review.message_id ? active : null;
          return (
            <TriageCard
              key={review.message_id}
              review={review}
              application={application}
              applications={applications}
              action={mine?.kind ?? null}
              editing={mine?.application}
              busy={busy}
              dismissLabel={dismissLabel}
              onStart={(kind) => actions.start(review.message_id, kind, kind === "edit" ? application : undefined)}
              onCancel={actions.cancel}
              onAccept={(row) => void actions.accept(review, row)}
              onAttach={(row) => void actions.attach(review, row)}
              onDismiss={() => void actions.dismiss(review)}
              onEdit={(row, values) => actions.edit(review, row, values)}
              onCreate={(values) => actions.create(review, values)}
            />
          );
        })}
      </div>
      {visibleCount < reviews.length && (
        <button type="button" onClick={() => setVisibleCount((count) => count + 20)}>Show more reviews</button>
      )}
    </section>
  );
}
