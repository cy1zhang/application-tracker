import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import type { AiProposal, Application, ApplicationValues, ReviewItem } from "../api/types";
import { ApplicationForm } from "../applications/ApplicationForm";
import { ROLE_TYPE_LABELS, SEASON_LABELS, STATUS_LABELS, formatCycle } from "../applications/labels";
import { StatusChip } from "../applications/StatusChip";
import { formatDate, formatDateTime } from "../format/dates";
import { findCandidates, searchRows } from "./candidates";
import { describeProposal, rowName } from "./describe";
import { EvidenceQuote } from "./EvidenceQuote";
import { AI_KIND_LABELS, AI_NOTES, reviewCopy, reviewReasonKey } from "./reasons";

export type CardAction = "edit" | "create" | "pick";

const SHORTLIST = 3;

function isKey<T extends string>(labels: Record<T, string>, value: unknown): value is T {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(labels, value);
}

// Only values the review actually carries and the form can represent; never inferred.
function prefillFromReview(review: ReviewItem): Partial<ApplicationValues> {
  const proposal = review.ai_proposal;
  const text = (value: string | null | undefined) => value?.trim() || null;
  const employmentType = proposal?.employment_type;
  const status = proposal?.status ?? review.proposed_status;
  const season = proposal?.season ?? review.proposed_season;
  const year = proposal?.year ?? review.proposed_year;
  const round = proposal?.interview_round ?? review.proposed_interview_round;
  return {
    company: text(proposal?.company),
    role: text(proposal?.role),
    ...(isKey(ROLE_TYPE_LABELS, employmentType) && { role_type: employmentType }),
    season: isKey(SEASON_LABELS, season) ? season : null,
    year: Number.isInteger(year) ? (year as number) : null,
    status: isKey(STATUS_LABELS, status) ? status : null,
    ...(Number.isInteger(round) && { interview_round: round as number }),
  };
}

const QUOTE_LABELS: Record<string, string> = {
  company: "Company", role: "Role", employment_type: "Type", season: "Season", year: "Year",
  status: "Status", requisition_id: "Job ID", interview_round: "Round", kind: "Kind",
};

/** The AI's proposed fields in plain labels, with each field's supporting quote on demand. */
function AiSuggestion({ proposal }: { proposal: AiProposal }) {
  const [open, setOpen] = useState(false);
  const quotesId = useId();
  const season = isKey(SEASON_LABELS, proposal.season) ? proposal.season : null;
  const year = Number.isInteger(proposal.year) ? (proposal.year as number) : null;
  const text = (label: string, value: string | null | undefined) => (value?.trim() ? [label, value.trim()] as const : null);
  const fields = [
    text("Company", proposal.company),
    text("Role", proposal.role),
    isKey(ROLE_TYPE_LABELS, proposal.employment_type) && proposal.employment_type !== "unknown" ? ["Type", ROLE_TYPE_LABELS[proposal.employment_type]] as const : null,
    season !== null || year !== null ? ["Cycle", formatCycle(season, year)] as const : null,
    text("Job ID", proposal.requisition_id),
    Number.isInteger(proposal.interview_round) ? ["Round", String(proposal.interview_round)] as const : null,
    isKey(AI_KIND_LABELS, proposal.kind) ? ["Kind", AI_KIND_LABELS[proposal.kind]] as const : null,
  ].filter((field) => field !== null);
  const quotes = Object.entries(proposal.evidence ?? {}).filter(([, quote]) => quote?.trim());
  return (
    <div className="triage-ai">
      <span className="triage-ai__label">AI suggests</span>
      {isKey(STATUS_LABELS, proposal.status) && (
        <span className="triage-ai__field"><span className="muted">Status</span> <StatusChip status={proposal.status} /></span>
      )}
      {fields.map(([label, value]) => (
        <span className="triage-ai__field" key={label}><span className="muted">{label}</span> <span className="triage-ai__value">{value}</span></span>
      ))}
      {quotes.length > 0 && (
        <button type="button" className="link" aria-expanded={open} aria-controls={quotesId} onClick={() => setOpen((current) => !current)}>
          {open ? "Hide quotes" : "Show quotes"}
        </button>
      )}
      {open && (
        <ul id={quotesId} className="triage-quotes">
          {quotes.map(([field, quote]) => (
            <li key={field}><span className="muted">{QUOTE_LABELS[field] ?? "Quote"}</span> <q>{quote}</q></li>
          ))}
        </ul>
      )}
    </div>
  );
}

type CandidateRowProps = {
  row: Application; showCompany: boolean; busy: boolean; onAttach: () => void;
  /** The button's text and accessible name; Attach by default (the merge form picks a duplicate with it too). */
  action?: string; actionName?: string;
};

export function CandidateRow({ row, showCompany, busy, onAttach, action = "Attach", actionName = `Attach to ${rowName(row)}` }: CandidateRowProps) {
  const cycle = row.season !== null || row.year !== null ? formatCycle(row.season, row.year) : "Cycle unknown";
  const applied = row.application_date ? ` · Applied ${formatDate(row.application_date)}` : "";
  return (
    <li className="triage-candidate">
      <span className="triage-candidate__name">{showCompany ? rowName(row) : row.role?.trim() || "Role unknown"}</span>
      <span className="triage-candidate__meta">{cycle}{applied}</span>
      <StatusChip status={row.status} />
      <button type="button" disabled={busy} aria-label={actionName} onClick={onAttach}>{action}</button>
    </li>
  );
}

interface TriageCardProps {
  review: ReviewItem;
  /** Level of the card's question heading: 2 on the Needs you page, 3 inside the row inspector. */
  headingLevel?: 2 | 3;
  /** The linked row, if the review has one that still exists. */
  application: Application | undefined;
  applications: Application[];
  action: CardAction | null;
  /** The row snapshot an open edit form started from. */
  editing?: Application;
  busy: boolean;
  /** This card's own resolution is saving: shows the busy state and keeps focus on the card. */
  working?: boolean;
  dismissLabel: string;
  onStart: (kind: CardAction) => void;
  onCancel: () => void;
  onAccept: (application: Application) => void;
  onAttach: (application: Application) => void;
  onDismiss: () => void;
  onEdit: (application: Application, values: ApplicationValues) => Promise<void>;
  onCreate: (values: ApplicationValues) => Promise<void>;
}

/** One review as a question: why it is here, the email's words, and the choices that answer it. */
export function TriageCard({
  review, headingLevel = 2, application, applications, action, editing, busy, working = false, dismissLabel,
  onStart, onCancel, onAccept, onAttach, onDismiss, onEdit, onCreate,
}: TriageCardProps) {
  // How much of the candidate list is open: the shortlist, every tied match, or all of the company's rows.
  const [expanded, setExpanded] = useState<"short" | "ranked" | "all">("short");
  // Index of the first row an expander revealed; focus moves to its Attach button so it isn't lost with the expander.
  const [revealedFrom, setRevealedFrom] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const candidateList = useRef<HTMLUListElement>(null);
  const card = useRef<HTMLElement>(null);
  const baseId = useId();
  const questionId = `${baseId}-question`;
  const searchId = `${baseId}-search`;

  const copy = reviewCopy(review);
  const proposed = describeProposal(review.proposed_status, review.proposed_season, review.proposed_year, review.proposed_interview_round ?? null);
  const matching = application === undefined;
  const picking = action === "pick";
  const showPicker = matching || picking;
  const match = findCandidates(review, applications, application?.application_id);
  const shortlist = expanded === "all"
    ? [...match.ranked, ...match.companyRows.filter((row) => !match.ranked.includes(row))]
    : expanded === "ranked" ? match.ranked : match.ranked.slice(0, SHORTLIST);
  const hiddenMatches = match.ranked.length - Math.min(shortlist.length, match.ranked.length);
  const hiddenCount = match.companyRows.length - shortlist.length;
  const results = picking ? searchRows(applications.filter((row) => row.application_id !== application?.application_id), query) : [];
  const regression = reviewReasonKey(review) === "status_regression";
  const current = application?.status ? STATUS_LABELS[application.status] : null;
  const rowCycle = application && (application.season !== null || application.year !== null) ? formatCycle(application.season, application.year) : null;

  // Disabling the button that was just pressed would drop focus to <body>; park it on the card until the result.
  useLayoutEffect(() => {
    if (busy && card.current?.contains(document.activeElement) && document.activeElement !== card.current) card.current.focus();
  }, [busy]);

  useEffect(() => {
    if (picking) searchInput.current?.focus();
  }, [picking]);

  useEffect(() => {
    if (revealedFrom === null) return;
    candidateList.current?.querySelectorAll<HTMLButtonElement>("li button")[revealedFrom]?.focus();
    setRevealedFrom(null);
  }, [revealedFrom]);

  function reveal(level: "ranked" | "all") {
    setRevealedFrom(shortlist.length);
    setExpanded(level);
  }

  let question = copy.question({
    row: application ? rowName(application) : null,
    proposed,
    proposedCycle: describeProposal(null, review.proposed_season, review.proposed_year),
    current,
    rowCycle,
    linked: application !== undefined,
  });
  if (matching && match.ranked.length > 0) {
    const total = match.companyRows.length;
    const name = match.company ?? "matching";
    if (match.ranked.length < total) question = `Matches ${match.ranked.length} of your ${total} ${name} rows — which one?`;
    else if (total === 1) question = `Is this for your ${rowName(match.ranked[0])} row?`;
    else question = `Which of your ${total} ${name} rows is this for?`;
  }

  return (
    <article ref={card} className="triage-card" aria-labelledby={questionId} aria-busy={working || undefined} tabIndex={-1}>
      <div className="triage-meta">
        <span className="triage-tag">{copy.tag}</span>
        {review.subject && <span className="triage-subject">{review.subject}</span>}
        {review.sender && <span className="triage-sender">{review.sender}</span>}
        {review.received_at && <time dateTime={review.received_at} title={formatDateTime(review.received_at)}>{formatDate(review.received_at)}</time>}
      </div>
      {headingLevel === 3
        ? <h3 id={questionId} className="triage-question">{question}</h3>
        : <h2 id={questionId} className="triage-question">{question}</h2>}
      <EvidenceQuote text={review.evidence} sourceUrl={review.source_url} />
      {review.ai_note && AI_NOTES[review.ai_note] && <p className="triage-note">{AI_NOTES[review.ai_note]}</p>}
      {review.ai_proposal && <AiSuggestion proposal={review.ai_proposal} />}
      {application && (
        <p className="triage-row">
          <span className="muted">Row</span> <span className="triage-row__name">{rowName(application)}</span> <StatusChip status={application.status} />
          <span className="muted">{rowCycle ?? "Cycle unknown"}</span>
        </p>
      )}
      {showPicker && (
        <div className="triage-picker">
          {shortlist.length > 0 ? (
            <ul ref={candidateList} className="triage-candidates" aria-label="Possible rows">
              {shortlist.map((row) => (
                <CandidateRow key={row.application_id} row={row} showCompany={match.company === null} busy={busy} onAttach={() => onAttach(row)} />
              ))}
            </ul>
          ) : (
            <p className="triage-note">{application ? "No other rows look like a match." : "None of your rows look like a match."}</p>
          )}
          {shortlist.length > 0 && (
            <p className="triage-note">
              {hiddenMatches > 0 ? (
                <button type="button" className="link" onClick={() => reveal("ranked")}>Show {hiddenMatches} more {hiddenMatches === 1 ? "match" : "matches"}</button>
              ) : hiddenCount > 0 && (
                <button type="button" className="link" onClick={() => reveal("all")}>Show all {match.companyRows.length} {match.company ?? "matching"} rows</button>
              )}
              <span>Picked by company name in the sender, subject or AI suggestion.</span>
            </p>
          )}
          {picking && (
            <div className="triage-search" id={searchId}>
              <label htmlFor={`${searchId}-input`}>Search your rows</label>
              <input ref={searchInput} id={`${searchId}-input`} type="search" placeholder="Company or role" value={query} onChange={(event) => setQuery(event.target.value)} />
              {results.length > 0 && (
                <ul className="triage-candidates" aria-label="Search results">
                  {results.map((row) => (
                    <CandidateRow key={row.application_id} row={row} showCompany busy={busy} onAttach={() => onAttach(row)} />
                  ))}
                </ul>
              )}
              {query.trim() && results.length === 0 && <p className="triage-note">No rows match “{query.trim()}”.</p>}
            </div>
          )}
        </div>
      )}
      <div className="triage-actions">
        {application && proposed && (
          <button type="button" className={regression ? undefined : "primary"} disabled={busy} onClick={() => onAccept(application)}>
            {regression ? `Move to ${proposed}` : `Yes, set ${proposed}`}
          </button>
        )}
        {application && <button type="button" disabled={busy} onClick={() => onStart("edit")}>{proposed ? "Edit first" : "Edit row"}</button>}
        {application && (
          <button type="button" disabled={busy} aria-expanded={picking} aria-controls={picking ? searchId : undefined} onClick={() => (picking ? onCancel() : onStart("pick"))}>Different row</button>
        )}
        {showPicker && <button type="button" disabled={busy} onClick={() => onStart("create")}>Create new row</button>}
        {matching && (
          <button type="button" disabled={busy} aria-expanded={picking} aria-controls={picking ? searchId : undefined} onClick={() => (picking ? onCancel() : onStart("pick"))}>Search all rows</button>
        )}
        <button type="button" className={regression && current ? "primary" : "ghost"} disabled={busy} onClick={onDismiss}>
          {regression && current ? `Keep ${current}` : dismissLabel}
        </button>
      </div>
      {working && <p className="triage-note triage-saving">Saving…</p>}
      {action === "edit" && editing && (
        <ApplicationForm initial={editing} submitLabel="Save review changes" onSubmit={(values) => onEdit(editing, values)} onCancel={onCancel} />
      )}
      {action === "create" && (
        <ApplicationForm allowUnknownStatus prefill={prefillFromReview(review)} submitLabel="Create from email" onSubmit={onCreate} onCancel={onCancel} />
      )}
    </article>
  );
}
