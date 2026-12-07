/** Gmail link for an event's source thread (the account's default mailbox). */
export function sourceEmailUrl(threadId: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}`;
}
