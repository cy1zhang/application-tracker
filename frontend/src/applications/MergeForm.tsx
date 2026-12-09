import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { ApiError, mergeApplication } from "../api/client";
import type { Application, MergeRequest } from "../api/types";
import { normalizeCompany, searchRows } from "../reviews/candidates";
import { rowName } from "../reviews/describe";
import { CandidateRow } from "../reviews/ReviewCard";
import { FIELD_LABELS, formatFieldValue } from "./labels";

/** Search results shown at once; typing more narrows them (the Needs-you row search shows as many). */
const RESULT_LIMIT = 8;

const FIELDS: (keyof Pick<Application, "company" | "role" | "role_type" | "season" | "year" | "status" | "application_date" | "interview_round">)[] = [
  "company", "role", "role_type", "season", "year", "status", "application_date", "interview_round",
];

interface MergeFormProps {
  retained: Application;
  candidates: Application[];
  onMerged: () => Promise<void>;
  onReload?: () => Promise<void>;
  onCancel: () => void;
}

export function MergeForm({ retained, candidates, onMerged, onReload, onCancel }: MergeFormProps) {
  const [duplicateId, setDuplicateId] = useState("");
  const [query, setQuery] = useState("");
  const [resolutions, setResolutions] = useState<Record<string, "keep" | "duplicate">>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchId = useId();
  const search = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // Set when the owner picks or un-picks a row, so focus follows the part of the form that replaced the picker.
  const focusAfterPick = useRef(false);
  // The sheet's rows only (deleted rows are never listed), and never the row being kept.
  const others = candidates.filter((candidate) => candidate.application_id !== retained.application_id);
  const duplicate = others.find((candidate) => candidate.application_id === duplicateId);
  const company = retained.company ? normalizeCompany(retained.company) : "";
  const sameCompany = (row: Application) => company !== "" && row.company !== null && normalizeCompany(row.company) === company;
  const companyRows = others.filter(sameCompany);
  const matches = query.trim() ? searchRows(others, query, others.length) : [];
  const results = [...matches.filter(sameCompany), ...matches.filter((row) => !sameCompany(row))].slice(0, RESULT_LIMIT);
  const conflicts = duplicate
    ? FIELDS.filter((field) => retained[field] !== null && duplicate[field] !== null && retained[field] !== duplicate[field])
    : [];
  const additions = duplicate
    ? FIELDS.filter((field) => retained[field] === null && duplicate[field] !== null)
    : [];

  // Opening the form puts focus in its row search; picking a row moves it to the first choice left to make.
  useEffect(() => {
    search.current?.focus();
  }, []);

  useEffect(() => {
    if (!focusAfterPick.current) return;
    focusAfterPick.current = false;
    if (duplicateId === "") search.current?.focus();
    else form.current?.querySelector<HTMLElement>(".merge-conflicts select, button[type='submit']")?.focus();
  }, [duplicateId]);

  function pick(id: string) {
    focusAfterPick.current = true;
    setDuplicateId(id);
    setResolutions({});
    setError(null);
  }

  const choice = (row: Application, showCompany: boolean) => (
    <CandidateRow
      key={row.application_id} row={row} showCompany={showCompany} busy={busy} onAttach={() => pick(row.application_id)}
      action="Choose" actionName={`Choose ${rowName(row)} as the duplicate`}
    />
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!duplicate) {
      setError("Choose a duplicate application.");
      return;
    }
    const missing = conflicts.find((field) => !resolutions[field]);
    if (missing) {
      setError(`Choose a value for ${FIELD_LABELS[missing]}.`);
      return;
    }
    setError(null);
    setBusy(true);
    const payload: MergeRequest = {
      duplicate_id: duplicate.application_id,
      expected_keep_version: retained.version,
      expected_duplicate_version: duplicate.version,
      resolutions: Object.fromEntries(conflicts.map((field) => [field, resolutions[field]])),
    };
    try {
      await mergeApplication(retained.application_id, payload);
      await onMerged();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setResolutions({});
        await onReload?.();
      }
      setError(caught instanceof ApiError && caught.status === 409
        ? "One application changed. Latest values are loaded; review the merge choices again."
        : caught instanceof ApiError ? caught.message : "Could not merge applications.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form ref={form} className="merge-form" onSubmit={(event) => void submit(event)}>
      <h2>Merge duplicate</h2>
      <p>Choose the row that duplicates this one. It will be folded into this row, and both histories stay here.</p>
      {duplicate ? (
        <div className="merge-choice">
          <span className="merge-choice__label">Duplicate</span>
          <ul className="triage-candidates" aria-label="Chosen duplicate">
            <CandidateRow row={duplicate} showCompany busy={busy} onAttach={() => pick("")} action="Change" actionName="Change duplicate" />
          </ul>
        </div>
      ) : (
        <div className="triage-search">
          <label htmlFor={searchId}>Find the duplicate row</label>
          <input
            ref={search} id={searchId} type="search" placeholder="Company or role" value={query}
            onChange={(event) => setQuery(event.target.value)}
            // Enter in the search would submit the merge without a row; picking is done with a row's Choose button.
            onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          />
          {query.trim() === "" ? (
            companyRows.length > 0 ? (
              <ul className="triage-candidates" aria-label={`Other ${retained.company} rows`}>{companyRows.map((row) => choice(row, false))}</ul>
            ) : (
              <p className="triage-note">{retained.company ? `No other ${retained.company} rows.` : "Company unknown."} Search by company or role.</p>
            )
          ) : results.length > 0 ? (
            <ul className="triage-candidates" aria-label="Search results">{results.map((row) => choice(row, true))}</ul>
          ) : (
            <p className="triage-note">No rows match “{query.trim()}”.</p>
          )}
          {matches.length > results.length && <p className="triage-note">Showing {results.length} of {matches.length}. Type more to narrow the list.</p>}
        </div>
      )}
      {duplicate && (
        <>
          {conflicts.length === 0 ? <p>No conflicting fields. Known values will be combined.</p> : <p>Choose which value to keep for each conflict.</p>}
          {additions.length > 0 && <div>
            <p>The following values will be added:</p>
            <ul>{additions.map((field) => <li key={field}>{FIELD_LABELS[field]}: {formatFieldValue(field, null)} → {formatFieldValue(field, duplicate[field])}</li>)}</ul>
          </div>}
          <div className="merge-conflicts">
            {conflicts.map((field) => (
              <div className="field" key={field}>
                <label htmlFor={`merge-${field}`}>{FIELD_LABELS[field]}</label>
                <select id={`merge-${field}`} value={resolutions[field] ?? ""} onChange={(event) => setResolutions((current) => ({ ...current, [field]: event.target.value as "keep" | "duplicate" }))}>
                  <option value="">Choose a value</option>
                  <option value="keep">Keep: {formatFieldValue(field, retained[field])}</option>
                  <option value="duplicate">Duplicate: {formatFieldValue(field, duplicate[field])}</option>
                </select>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p role="alert" className="review-error">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="primary" disabled={busy}>Merge applications</button>
        <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}
