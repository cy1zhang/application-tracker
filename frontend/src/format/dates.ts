// Shared date rendering. Rules (from mockups/A-Sheet-Grid): "Nov 6" in the current
// year, "Nov 6, 2025" otherwise; times are 12-hour; relative text is "3 min ago",
// "yesterday", then a plain date. Null/invalid renders "Unknown".
// Date-only strings ("2026-11-06") are calendar days and never shift across time
// zones; datetimes are shown in the viewer's local time.

const UNKNOWN = "Unknown";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Input = string | Date | null | undefined;
type Parsed = { date: Date; dateOnly: boolean };

function parse(value: Input): Parsed | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { date: value, dateOnly: false };
  const match = DATE_ONLY.exec(value);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(year, month - 1, day);
    const valid = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    return valid ? { date, dateOnly: true } : null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : { date, dateOnly: false };
}

function day(date: Date, now: Date): string {
  const base = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === now.getFullYear() ? base : `${base}, ${date.getFullYear()}`;
}

function time(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

function dayNumber(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / (24 * HOUR));
}

export function formatDate(value: Input, now: Date = new Date()): string {
  const parsed = parse(value);
  return parsed ? day(parsed.date, now) : UNKNOWN;
}

export function formatDateTime(value: Input, now: Date = new Date()): string {
  const parsed = parse(value);
  if (!parsed) return UNKNOWN;
  return parsed.dateOnly ? day(parsed.date, now) : `${day(parsed.date, now)}, ${time(parsed.date)}`;
}

export function formatRelative(value: Input, now: Date = new Date()): string {
  const parsed = parse(value);
  if (!parsed) return UNKNOWN;
  const { date, dateOnly } = parsed;
  const days = dayNumber(now) - dayNumber(date);
  if (dateOnly || days > 0 || days < 0) {
    if (days === 0) return "today";
    if (days === 1) return "yesterday";
    return day(date, now);
  }
  const elapsed = now.getTime() - date.getTime();
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  return `${Math.floor(elapsed / HOUR)} hr ago`;
}
