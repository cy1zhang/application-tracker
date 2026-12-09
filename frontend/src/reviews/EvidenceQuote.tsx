/** The email's own words as one compact secondary quote, with a link to the message when there is one. */
export function EvidenceQuote({ text, sourceUrl }: { text: string | null | undefined; sourceUrl?: string | null }) {
  const quote = text?.trim();
  if (!quote && !sourceUrl) return null;
  return (
    <p className={quote ? "triage-evidence" : "triage-evidence triage-evidence--link-only"}>
      {quote && <q>{quote}</q>}
      {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer">Open email</a>}
    </p>
  );
}
