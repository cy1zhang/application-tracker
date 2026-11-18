import { useEffect, useState } from "react";

import { getAiQueueStatus } from "../api/client";
import type { AiQueueStatus as Status } from "../api/types";

type Props = { revision: number };

export function AiQueueStatus({ revision }: Props) {
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAiQueueStatus().then((next) => { if (!cancelled) setStatus(next); }).catch(() => {});
    return () => { cancelled = true; };
  }, [revision]);

  if (status === null || status.waiting === 0) return null;
  const emails = `${status.waiting} ${status.waiting === 1 ? "email is" : "emails are"} waiting for AI analysis`;
  let reason: string;
  if (!status.provider_ready) reason = "add a working AI provider key in Settings to analyze them.";
  else if (status.requests_today >= status.daily_limit) reason = `today's limit of ${status.daily_limit} AI requests is used up; analysis resumes tomorrow (UTC).`;
  else reason = `${status.requests_today} of ${status.daily_limit} AI requests used today.`;
  return <p className="sheet-caption" role="status">{emails}: {reason}</p>;
}
