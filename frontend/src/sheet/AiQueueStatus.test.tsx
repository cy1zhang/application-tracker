import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { getAiQueueStatus } from "../api/client";
import { AiQueueStatus } from "./AiQueueStatus";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getAiQueueStatus: vi.fn() };
});

afterEach(() => vi.resetAllMocks());

const ready = { waiting: 3, requests_today: 12, daily_limit: 50, provider_ready: true };

test.each([
  [ready, "3 emails are waiting for AI analysis: 12 of 50 AI requests used today."],
  [{ ...ready, waiting: 1, provider_ready: false }, "1 email is waiting for AI analysis: add a working AI provider key in Settings to analyze them."],
  [{ ...ready, requests_today: 50 }, "3 emails are waiting for AI analysis: today's limit of 50 AI requests is used up; analysis resumes tomorrow (UTC)."],
])("explains why mail is waiting", async (status, text) => {
  vi.mocked(getAiQueueStatus).mockResolvedValue(status);
  render(<AiQueueStatus revision={0} />);
  expect(await screen.findByRole("status")).toHaveTextContent(text);
});

test("shows nothing when the queue is empty or status fails to load", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValueOnce({ ...ready, waiting: 0 });
  const { rerender } = render(<AiQueueStatus revision={0} />);
  await vi.waitFor(() => expect(getAiQueueStatus).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();

  vi.mocked(getAiQueueStatus).mockRejectedValueOnce(new Error("offline"));
  rerender(<AiQueueStatus revision={1} />);
  await vi.waitFor(() => expect(getAiQueueStatus).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("reloads when the revision changes", async () => {
  vi.mocked(getAiQueueStatus).mockResolvedValueOnce(ready).mockResolvedValueOnce({ ...ready, waiting: 2 });
  const { rerender } = render(<AiQueueStatus revision={0} />);
  expect(await screen.findByText(/3 emails/)).toBeInTheDocument();
  rerender(<AiQueueStatus revision={1} />);
  expect(await screen.findByText(/2 emails/)).toBeInTheDocument();
});
