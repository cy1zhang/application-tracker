import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import {
  ApiError,
  addSenderIgnoreRule,
  deleteSenderIgnoreRule,
  dismissReviews,
  listSenderIgnoreRules,
  reconsiderAiChange,
} from "../api/client";
import type { AiChange, Application, ReviewItem, SenderIgnoreRule, SenderIgnoreRules } from "../api/types";
import { formatDate, formatDateTime } from "../format/dates";
import { aiChangeError } from "../sheet/aiMarkers";
import { TriageCard } from "./ReviewCard";
import {
  addressDomain,
  buildIgnoredGroups,
  hasApplicationWording,
  matchingRule,
  ruleCoveredReviews,
  senderAddress,
  sharedDomainKind,
  type IgnoredEntry,
  type IgnoredGroup,
} from "./ignored";
import { ReviewFeedback, useReviewActions } from "./useReviewActions";

const GROUP_PAGE = 30;
const GROUP_PREVIEW = 3;
const DISMISS_BATCH = 100;

interface IgnoredMailProps {
  /** Unparseable-message reviews still waiting for a decision. */
  reviews: ReviewItem[];
  /** AI changes whose action is "ignored" (hard filters, AI non-application, sender rules). */
  changes: AiChange[];
  applications: Application[];
  /** The AI changes feed is loading / failed. */
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** After "This was an application" on ignored mail (reloads reviews and the AI changes feed). */
  onChanged: () => Promise<void> | void;
  /** After a review is resolved or dismissed. */
  onReviewsChanged: () => Promise<void>;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Request failed";
}

/** Unreadable and automatically ignored mail, grouped by sender, with bulk dismiss and per-sender rules. */
export function IgnoredMail({ reviews, changes, applications, loading, error, onRetry, onChanged, onReviewsChanged }: IgnoredMailProps) {
  const actions = useReviewActions(onReviewsChanged);
  const [rules, setRules] = useState<SenderIgnoreRules | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  // Page-level so it survives the feed reloading (which briefly empties the list) after an action.
  const [expanded, setExpanded] = useState<string[]>([]);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [openReview, setOpenReview] = useState<string | null>(null);
  const [reconsidered, setReconsidered] = useState<string[]>([]);
  const [busyChange, setBusyChange] = useState<string | null>(null);
  const [visibleGroups, setVisibleGroups] = useState(GROUP_PAGE);
  const [confirming, setConfirming] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkButton = useRef<HTMLButtonElement>(null);
  const confirmPanel = useRef<HTMLDivElement>(null);
  const confirmId = useId();
  const rulesTitleId = useId();

  const groups = useMemo(() => buildIgnoredGroups(reviews, changes), [reviews, changes]);
  const bulk = useMemo(() => ruleCoveredReviews(reviews, rules?.items ?? null), [reviews, rules]);
  const bulkSenders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const review of bulk) {
      const address = senderAddress(review.sender) ?? "";
      counts.set(address, (counts.get(address) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [bulk]);

  const loadRules = useCallback(async () => {
    try {
      setRules(await listSenderIgnoreRules());
      setRulesError(null);
    } catch (caught) {
      setRulesError(message(caught));
    }
  }, []);

  useEffect(() => { void loadRules(); }, [loadRules]);

  async function saveRule(kind: SenderIgnoreRule["kind"], value: string) {
    setRuleBusy(true);
    actions.clear();
    try {
      let saved: SenderIgnoreRules;
      try {
        saved = await addSenderIgnoreRule(kind, value, (rules ?? await listSenderIgnoreRules()).version);
      } catch (caught) {
        // Another tab changed the rule set: re-read it and retry once.
        if (!(caught instanceof ApiError && caught.status === 409)) throw caught;
        const fresh = await listSenderIgnoreRules();
        setRules(fresh);
        saved = await addSenderIgnoreRule(kind, value, fresh.version);
      }
      setRules(saved);
      setRulesError(null);
      setChoosing(null);
      actions.announce(`New mail from ${kind === "domain" ? `anyone at ${value}` : value} will be ignored automatically. Mail already here stays.`);
    } catch (caught) {
      actions.fail(`Couldn't save the rule: ${message(caught)}`);
    } finally {
      setRuleBusy(false);
    }
  }

  async function removeRule(rule: SenderIgnoreRule) {
    setRuleBusy(true);
    actions.clear();
    try {
      let saved: SenderIgnoreRules;
      try {
        saved = await deleteSenderIgnoreRule(rule.rule_id, (rules ?? await listSenderIgnoreRules()).version);
      } catch (caught) {
        if (!(caught instanceof ApiError && caught.status === 409)) throw caught;
        const fresh = await listSenderIgnoreRules();
        setRules(fresh);
        saved = await deleteSenderIgnoreRule(rule.rule_id, fresh.version);
      }
      setRules(saved);
      actions.announce(`Stopped ignoring ${rule.value}. New mail from it will be checked again.`);
    } catch (caught) {
      actions.fail(`Couldn't remove the rule: ${message(caught)}`);
    } finally {
      setRuleBusy(false);
    }
  }

  async function reconsider(change: AiChange) {
    setBusyChange(change.message_id);
    actions.clear();
    try {
      await reconsiderAiChange(change.message_id);
      setReconsidered((current) => [...current, change.message_id]);
      await onChanged();
      actions.announce("Sent for another look. If it's about an application, it will show up in Needs you or your sheet.");
    } catch (caught) {
      actions.fail(aiChangeError(caught, change));
    } finally {
      setBusyChange(null);
    }
  }

  async function dismissNonRecruiting() {
    const targets = bulk;
    setConfirming(false);
    setBulkBusy(true);
    actions.clear();
    const tally = { dismissed: 0, version_conflict: 0, not_found: 0 };
    let unsent = 0;
    let failure: string | null = null;
    for (let start = 0; start < targets.length; start += DISMISS_BATCH) {
      const batch = targets.slice(start, start + DISMISS_BATCH);
      try {
        const results = await dismissReviews(batch.map((review) => ({ message_id: review.message_id, expected_review_version: review.review_version ?? 0 })));
        for (const result of results) tally[result.result] += 1;
      } catch (caught) {
        unsent = targets.length - start;
        failure = message(caught);
        break;
      }
    }
    await onReviewsChanged();
    const parts = [`Dismissed ${plural(tally.dismissed, "email")}.`];
    if (tally.version_conflict > 0) parts.push(`${tally.version_conflict} changed since this page loaded and ${tally.version_conflict === 1 ? "was" : "were"} left alone.`);
    if (tally.not_found > 0) parts.push(`${tally.not_found} ${tally.not_found === 1 ? "was" : "were"} already gone.`);
    if (failure !== null) {
      parts.push(`${unsent} may not have been dismissed: ${failure}`);
      actions.fail(parts.join(" "));
    } else {
      parts.push("Your sheet was not changed.");
      actions.announce(parts.join(" "));
    }
    setBulkBusy(false);
  }

  // Opening the confirm moves focus into it, as the rule-scope panel does; Cancel hands focus back to its button.
  useEffect(() => {
    if (confirming) confirmPanel.current?.focus();
  }, [confirming]);

  function cancelConfirm() {
    setConfirming(false);
    bulkButton.current?.focus();
  }

  const unreadableCount = reviews.length;
  const showBulk = bulk.length > 0;

  return (
    <section className="page ignored" aria-labelledby="ignored-title">
      <div className="ignored-header">
        <div>
          <h1 id="ignored-title">Ignored mail</h1>
          <p className="triage-summary">
            {unreadableCount > 0 && `${unreadableCount} couldn't be read and ${unreadableCount === 1 ? "needs" : "need"} a look · `}
            {loading ? "Loading…" : `${changes.length} ignored automatically.`} Grouped by sender; your sheet is untouched.
          </p>
        </div>
        {showBulk && (
          <button ref={bulkButton} type="button" disabled={bulkBusy} aria-expanded={confirming} aria-controls={confirming ? confirmId : undefined} onClick={() => setConfirming((current) => !current)}>
            Dismiss {bulk.length} non-recruiting
          </button>
        )}
      </div>
      {confirming && showBulk && (
        <div ref={confirmPanel} id={confirmId} className="ignored-confirm" role="group" tabIndex={-1} aria-labelledby={`${confirmId}-question`}>
          <p id={`${confirmId}-question`}>
            Dismiss {plural(bulk.length, "unreadable email")} from senders you chose to always ignore? Subjects that
            mention an application are left out. They leave this page and can't be brought back; your sheet won't change.
          </p>
          <ul className="ignored-confirm__senders" aria-label="Senders to dismiss">
            {bulkSenders.map(([address, count]) => <li key={address}>{address} · {plural(count, "email")}</li>)}
          </ul>
          <div className="triage-actions">
            <button type="button" className="primary" onClick={() => void dismissNonRecruiting()}>Dismiss {bulk.length}</button>
            <button type="button" onClick={cancelConfirm}>Cancel</button>
          </div>
        </div>
      )}
      <ReviewFeedback error={actions.error} notice={actions.notice} />
      {rulesError && (
        <p className="triage-note">
          <span>Couldn't load your sender rules: {rulesError}</span>
          <button type="button" className="link" onClick={() => void loadRules()}>Retry loading rules</button>
        </p>
      )}
      {error && (
        <div role="alert" className="error">
          <p>Could not load ignored mail: {error}</p>
          <button type="button" disabled={loading} onClick={onRetry}>Retry</button>
        </div>
      )}
      {rules !== null && rules.items.length > 0 && (
        <section className="ignored-rules" aria-labelledby={rulesTitleId}>
          <h2 id={rulesTitleId}>Your always-ignore rules</h2>
          <ul>
            {rules.items.map((rule) => (
              <li key={rule.rule_id}>
                <span className="ignored-rules__value">{rule.value}</span>
                <span className="muted">{rule.kind === "domain" ? "everything from this domain" : "this address only"}</span>
                <button type="button" className="link" disabled={ruleBusy} onClick={() => void removeRule(rule)}>Stop ignoring {rule.value}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {groups.length === 0 && <p className="empty">{loading ? "Loading ignored mail…" : "No ignored mail."}</p>}
      {groups.length > 0 && (
        <ul className="ignored-groups" aria-label="Senders">
          {groups.slice(0, visibleGroups).map((group) => (
            <SenderGroup
              key={group.key}
              group={group}
              rule={rules ? matchingRule(group.address, rules.items) : null}
              rulesReady={rules !== null}
              expanded={expanded.includes(group.key)}
              onToggle={() => setExpanded((current) => (current.includes(group.key) ? current.filter((key) => key !== group.key) : [...current, group.key]))}
              choosing={choosing === group.key}
              onChoose={() => setChoosing((current) => (current === group.key ? null : group.key))}
              ruleBusy={ruleBusy}
              onSaveRule={(kind, value) => void saveRule(kind, value)}
              renderEntry={(entry) => (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  open={openReview === entry.id}
                  reconsidered={reconsidered.includes(entry.id)}
                  busy={actions.busy || bulkBusy || busyChange === entry.id}
                  onToggleOpen={() => setOpenReview((current) => (current === entry.id ? null : entry.id))}
                  onReconsider={(change) => void reconsider(change)}
                  onDismiss={(review) => void actions.dismiss(review)}
                  card={entry.kind === "unreadable" && openReview === entry.id ? (
                    <TriageCard
                      review={entry.review}
                      application={undefined}
                      applications={applications}
                      action={actions.active?.messageId === entry.id ? actions.active.kind : null}
                      busy={actions.busy || bulkBusy}
                      working={actions.pendingId === entry.id}
                      dismissLabel="Dismiss"
                      onStart={(kind) => actions.start(entry.id, kind)}
                      onCancel={actions.cancel}
                      // Unreadable reviews have no linked row, so the card never offers accept or edit.
                      onAccept={() => {}}
                      onAttach={(row) => void actions.attach(entry.review, row)}
                      onDismiss={() => void actions.dismiss(entry.review)}
                      onEdit={async () => {}}
                      onCreate={(values) => actions.create(entry.review, values)}
                    />
                  ) : null}
                />
              )}
            />
          ))}
        </ul>
      )}
      {visibleGroups < groups.length && (
        <button type="button" onClick={() => setVisibleGroups((count) => count + GROUP_PAGE)}>Show more senders</button>
      )}
    </section>
  );
}

interface SenderGroupProps {
  group: IgnoredGroup;
  rule: SenderIgnoreRule | null;
  rulesReady: boolean;
  expanded: boolean;
  onToggle: () => void;
  choosing: boolean;
  onChoose: () => void;
  ruleBusy: boolean;
  onSaveRule: (kind: SenderIgnoreRule["kind"], value: string) => void;
  renderEntry: (entry: IgnoredEntry) => ReactNode;
}

function SenderGroup({ group, rule, rulesReady, expanded, onToggle, choosing, onChoose, ruleBusy, onSaveRule, renderEntry }: SenderGroupProps) {
  const baseId = useId();
  const choiceId = `${baseId}-choice`;
  const entriesId = `${baseId}-entries`;
  const count = group.entries.length;
  const choiceButton = useRef<HTMLButtonElement>(null);
  const choicePanel = useRef<HTMLDivElement>(null);
  const caution = useMemo(() => group.entries.some((entry) => hasApplicationWording(entry.subject)), [group.entries]);
  const shown = expanded ? group.entries : group.entries.slice(0, GROUP_PREVIEW);
  const cautionId = `${baseId}-caution`;
  const domain = group.address ? addressDomain(group.address) : null;
  const shared = domain !== null ? sharedDomainKind(domain) : null;

  // Opening the panel moves focus into it; Cancel (below) hands focus back to the button that opened it.
  useEffect(() => {
    if (choosing) choicePanel.current?.focus();
  }, [choosing]);

  function cancelChoice() {
    onChoose();
    choiceButton.current?.focus();
  }

  return (
    <li className="ignored-group" aria-label={`${group.label}, ${plural(count, "email")}`}>
      <div className="ignored-group__head">
        <span className="ignored-group__sender">
          <span className="ignored-group__address">{group.label}</span> <span className="muted">· {plural(count, "email")}</span>
        </span>
        {rule ? (
          <span className="ignored-group__rule">Always ignored: {rule.kind === "domain" ? `everything from ${rule.value}` : "this address"}</span>
        ) : group.address && (
          <button ref={choiceButton} type="button" aria-label={`Always ignore ${group.address}`} disabled={!rulesReady || ruleBusy} aria-expanded={choosing} aria-controls={choosing ? choiceId : undefined} onClick={onChoose}>Always ignore</button>
        )}
      </div>
      {choosing && !rule && group.address && domain && (
        <div ref={choicePanel} id={choiceId} className="ignored-choice" role="group" tabIndex={-1} aria-label={`Always ignore ${group.address}`} aria-describedby={caution ? cautionId : undefined}>
          {caution && (
            <p id={cautionId} className="ignored-choice__caution">
              Careful: mail from this sender mentions an application. Always ignoring it would also hide replies about your applications.
            </p>
          )}
          <p className="triage-note">Ignore new mail from this sender automatically, before any rules or AI. Mail already here stays.</p>
          <div className="triage-actions">
            <button type="button" disabled={ruleBusy} onClick={() => onSaveRule("address", group.address!)}>Only {group.address}</button>
            {!shared && <button type="button" disabled={ruleBusy} onClick={() => onSaveRule("domain", domain)}>Everything from {domain}</button>}
            <button type="button" className="ghost" onClick={cancelChoice}>Cancel</button>
          </div>
          {shared && (
            <p className="triage-note">
              No whole-domain option: {domain} {shared === "webmail" ? "is shared by many people, including recruiters." : "sends mail for many employers."}
            </p>
          )}
        </div>
      )}
      <ul id={entriesId} className="ignored-entries">
        {shown.map(renderEntry)}
      </ul>
      {count > GROUP_PREVIEW && (
        <button type="button" className="link ignored-group__more" aria-expanded={expanded} aria-controls={entriesId} onClick={onToggle}>
          {expanded ? "Show fewer" : `Show ${count - GROUP_PREVIEW} more from this sender`}
        </button>
      )}
    </li>
  );
}

interface EntryRowProps {
  entry: IgnoredEntry;
  open: boolean;
  reconsidered: boolean;
  busy: boolean;
  onToggleOpen: () => void;
  onReconsider: (change: AiChange) => void;
  onDismiss: (review: ReviewItem) => void;
  card: ReactNode;
}

function EntryRow({ entry, open, reconsidered, busy, onToggleOpen, onReconsider, onDismiss, card }: EntryRowProps) {
  const baseId = useId();
  const subjectId = `${baseId}-subject`;
  const title = entry.subject?.trim() || entry.sender?.trim() || "(no subject)";
  const cardId = `${baseId}-card`;
  return (
    <li className="ignored-entry">
      <span className={entry.kind === "unreadable" ? "triage-tag" : "ignored-entry__tag"}>{entry.tag}</span>
      {entry.by && <span className="ignored-entry__by">by {entry.by}</span>}
      <span className="ignored-entry__text">
        <span id={subjectId} className="ignored-entry__subject">{entry.subject?.trim() || "(no subject)"}</span>
        {entry.snippet && <span className="muted"> — {entry.snippet}</span>}
      </span>
      {entry.receivedAt
        ? <time className="ignored-entry__date" dateTime={entry.receivedAt} title={formatDateTime(entry.receivedAt)}>{formatDate(entry.receivedAt)}</time>
        : <span className="ignored-entry__date">Date unknown</span>}
      <span className="ignored-entry__actions">
        {entry.sourceUrl && <a href={entry.sourceUrl} target="_blank" rel="noopener noreferrer" aria-describedby={subjectId}>Open email</a>}
        {entry.kind === "unreadable" && <>
          <button type="button" className="link" aria-label={`This was an application: ${title}`} aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={onToggleOpen}>This was an application</button>
          <button type="button" className="ghost" disabled={busy} aria-label={`Dismiss ${title}`} onClick={() => onDismiss(entry.review)}>Dismiss</button>
        </>}
        {entry.kind === "ignored" && (reconsidered
          ? <span className="muted">Sent for another look</span>
          : <button type="button" className="link" disabled={busy} aria-label={`This was an application: ${title}`} onClick={() => onReconsider(entry.change)}>This was an application</button>)}
      </span>
      {card && <div id={cardId} className="ignored-entry__card">{card}</div>}
    </li>
  );
}
