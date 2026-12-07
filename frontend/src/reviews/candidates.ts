import type { Application, ReviewItem } from "../api/types";

const LEGAL_SUFFIX = /(?: (?:inc|llc|ltd|corp|corporation|co|gmbh|plc))+$/;

function words(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** A company name reduced to comparable words: case, accents, punctuation and legal suffixes removed. */
export function normalizeCompany(value: string): string {
  return words(value).replace(LEGAL_SUFFIX, "");
}

function senderDomainLabel(sender: string | null): string | null {
  const domain = /@([a-z0-9.-]+)/i.exec(sender ?? "")?.[1].split(".").filter(Boolean);
  return domain && domain.length >= 2 ? words(domain[domain.length - 2]).replace(/ /g, "") : null;
}

export interface CandidateMatch {
  /** The matched company's display name when exactly one company matched. */
  company: string | null;
  /** Every row of the matched companies, in list order. */
  companyRows: Application[];
  /** The rows sharing the most title words with the email (ties kept, list order); all company rows when none do. */
  ranked: Application[];
}

/**
 * Rows the email may belong to: rows whose company is named by the AI proposal, the sender's domain, or the
 * subject/evidence text. Only a shortlist for the owner to pick from; identity is never chosen here.
 */
export function findCandidates(review: ReviewItem, applications: Application[], excludeId?: string | null): CandidateMatch {
  const text = ` ${words([review.ai_proposal?.company, review.subject, review.evidence, review.sender].filter(Boolean).join(" "))} `;
  const proposed = review.ai_proposal?.company ? normalizeCompany(review.ai_proposal.company) : null;
  const domain = senderDomainLabel(review.sender);
  const matches = (company: string) =>
    company === proposed
    || (domain !== null && company.replace(/ /g, "") === domain)
    || (company.length >= 3 && text.includes(` ${company} `));

  const companyRows = applications.filter((row) => {
    const company = row.company ? normalizeCompany(row.company) : "";
    return row.application_id !== excludeId && company !== "" && matches(company);
  });
  const companies = new Set(companyRows.map((row) => normalizeCompany(row.company ?? "")));
  const textWords = new Set(words([review.subject, review.evidence, review.ai_proposal?.role].filter(Boolean).join(" ")).split(" "));
  const scored = companyRows
    .map((row) => ({
      row,
      score: new Set(words(row.role ?? "").split(" ").filter((word) => word.length >= 3 && textWords.has(word))).size,
    }))
    .filter((item) => item.score > 0);
  const best = Math.max(0, ...scored.map((item) => item.score));
  const top = scored.filter((item) => item.score === best).map((item) => item.row);
  return {
    company: companies.size === 1 ? companyRows[0].company : null,
    companyRows,
    ranked: top.length > 0 ? top : companyRows,
  };
}

/** Rows whose company or role contains every word of the query (at most `limit`). */
export function searchRows(applications: Application[], query: string, limit = 8): Application[] {
  const terms = words(query).split(" ").filter(Boolean);
  if (terms.length === 0) return [];
  return applications
    .filter((row) => {
      const haystack = words(`${row.company ?? ""} ${row.role ?? ""}`);
      return terms.every((term) => haystack.includes(term));
    })
    .slice(0, limit);
}
