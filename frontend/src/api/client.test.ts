import { afterEach, expect, test, vi } from "vitest";

import { makeApplication } from "../test/fixtures";
import {
  ApiError,
  applyPlan,
  createApplication,
  addSenderIgnoreRule,
  deleteAccount,
  deleteSenderIgnoreRule,
  dismissReviews,
  disconnectGmail,
  getAccountStatus,
  getGmailConnection,
  getJourney,
  getLatestSync,
  getPlanReport,
  getSettings,
  listAllApplications,
  listRecentChanges,
  listSenderIgnoreRules,
  setAutoApplyMode,
  startGmailConnection,
  startSync,
  updateApplication,
} from "./client";

function fakeResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("follows cursors through short and empty pages", async () => {
  const first = makeApplication({ application_id: "app-1" });
  const second = makeApplication({ application_id: "app-2" });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(fakeResponse({ items: [first], next_cursor: "c1" }))
    .mockResolvedValueOnce(fakeResponse({ items: [], next_cursor: "c2" }))
    .mockResolvedValueOnce(fakeResponse({ items: [second], next_cursor: null }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(listAllApplications()).resolves.toEqual([first, second]);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/applications?limit=100",
    "/api/applications?limit=100&cursor=c1",
    "/api/applications?limit=100&cursor=c2",
  ]);
});

test("creates an application with a JSON body", async () => {
  const created = makeApplication();
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse(created, 201));
  vi.stubGlobal("fetch", fetchMock);
  const payload = {
    company: "Acme",
    role: "Software Engineer Intern",
    role_type: "internship" as const,
    season: null,
    year: null,
    status: "applied" as const,
    application_date: null,
    interview_round: null,
  };

  await expect(createApplication(payload)).resolves.toEqual(created);
  expect(fetchMock).toHaveBeenCalledWith("/api/applications", {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json" },
  });
});

test("reports the API detail for a stale update", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        fakeResponse({ detail: "Application version is stale" }, 409),
      ),
  );

  const error = await updateApplication("app-1", {
    expected_version: 1,
    status: "offer",
  }).catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({
    status: 409,
    message: "Application version is stale",
  });
});

test("falls back to a generic message for validation errors without readable entries", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(fakeResponse({ detail: [{ msg: "bad year" }] }, 422))
      .mockResolvedValueOnce(fakeResponse({ detail: [{ type: "missing" }] }, 422)),
  );

  await expect(listAllApplications()).rejects.toMatchObject({ status: 422, message: "bad year" });
  await expect(listAllApplications()).rejects.toMatchObject({
    status: 422,
    message: "Request failed with status 422",
  });
});

test("explains when the server cannot be reached", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
  );

  await expect(listAllApplications()).rejects.toMatchObject({
    status: 0,
    message: "Could not reach the server. Is the backend running?",
  });
});

test("Gmail API returns status and authorization URL without credentials", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(fakeResponse({ connected: false, email: null }))
    .mockResolvedValueOnce(fakeResponse({ authorization_url: "https://google.test/consent" }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(getGmailConnection()).resolves.toEqual({ connected: false, email: null });
  await expect(startGmailConnection()).resolves.toEqual({
    authorization_url: "https://google.test/consent",
  });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/gmail/connection",
    "/api/gmail/connect",
  ]);
});

test("Gmail disconnect accepts an empty 204 response", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 204 }));

  await expect(disconnectGmail()).resolves.toBeUndefined();
});

test("sync API starts work and reads the latest status", async () => {
  const run = { run_id: "run-1", status: "pending", processed_count: 0 };
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse(run));
  vi.stubGlobal("fetch", fetchMock);

  await expect(startSync()).resolves.toMatchObject(run);
  await expect(getLatestSync()).resolves.toMatchObject(run);
  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ["/api/syncs", "POST"], ["/api/syncs/latest", undefined],
  ]);
});

test("plan API reads the report and sends the approved mode and apply requests", async () => {
  const plan = { analyzed: 2, waiting: 0, report: { counts: { create: 1 }, reasons: {}, sample: [] } };
  const ai = { available_providers: [], enabled: false };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(fakeResponse({ ai, auto_apply_mode: "off" }))
    .mockResolvedValueOnce(fakeResponse({ ai, auto_apply_mode: "plan" }))
    .mockResolvedValueOnce(fakeResponse(plan))
    .mockResolvedValueOnce(fakeResponse({ queued: true }, 202));
  vi.stubGlobal("fetch", fetchMock);

  await expect(getSettings()).resolves.toMatchObject({ auto_apply_mode: "off" });
  await expect(setAutoApplyMode("plan")).resolves.toMatchObject({ auto_apply_mode: "plan" });
  await expect(getPlanReport()).resolves.toEqual(plan);
  await expect(applyPlan({ analyzed: 2, create: 1, update: 0 })).resolves.toEqual({ queued: true });
  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ["/api/settings", undefined],
    ["/api/settings/auto-apply", "PUT"],
    ["/api/ai-plan/report", undefined],
    ["/api/ai-plan/apply", "POST"],
  ]);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ mode: "plan" });
  expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual({ expected: { analyzed: 2, create: 1, update: 0 } });
});

test("account API sends the DELETE confirmation body and reads status", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(fakeResponse({ state: "deleting" }, 202))
    .mockResolvedValueOnce(fakeResponse({ state: "active" }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(deleteAccount()).resolves.toEqual({ state: "deleting" });
  await expect(getAccountStatus()).resolves.toEqual({ state: "active" });
  expect(fetchMock.mock.calls[0][0]).toBe("/api/account");
  expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ confirm: "DELETE" });
  expect(fetchMock.mock.calls[1][0]).toBe("/api/account");
});

test("423 and 410 responses announce the account state", async () => {
  const deleting = vi.fn();
  const deleted = vi.fn();
  window.addEventListener("account-deleting", deleting);
  window.addEventListener("account-deleted", deleted);
  try {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(fakeResponse({ detail: "busy" }, 423)));
    await expect(listAllApplications()).rejects.toMatchObject({ status: 423 });
    expect(deleting).toHaveBeenCalledOnce();
    expect(deleted).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(fakeResponse({ detail: "gone" }, 410)));
    await expect(listAllApplications()).rejects.toMatchObject({ status: 410 });
    expect(deleted).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("account-deleting", deleting);
    window.removeEventListener("account-deleted", deleted);
  }
});

test("sender-ignore rules and bulk dismiss use the Task 4.2 routes and bodies", async () => {
  const rules = { version: 1, items: [{ rule_id: "r1", kind: "address", value: "deals@shop.example", created_at: "2026-12-01T00:00:00Z" }] };
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(fakeResponse(rules))
    .mockResolvedValueOnce(fakeResponse(rules, 201))
    .mockResolvedValueOnce(fakeResponse({ version: 2, items: [] }))
    .mockResolvedValueOnce(fakeResponse({ results: [{ message_id: "m1", result: "dismissed" }] }));
  vi.stubGlobal("fetch", fetchMock);

  await expect(listSenderIgnoreRules()).resolves.toEqual(rules);
  await addSenderIgnoreRule("address", "deals@shop.example", 0);
  await deleteSenderIgnoreRule("r1", 1);
  await expect(dismissReviews([{ message_id: "m1", expected_review_version: 0 }])).resolves.toEqual([{ message_id: "m1", result: "dismissed" }]);

  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
    ["/api/sender-ignore-rules", "GET"],
    ["/api/sender-ignore-rules", "POST"],
    ["/api/sender-ignore-rules/r1?expected_version=1", "DELETE"],
    ["/api/reviews/dismiss", "POST"],
  ]);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ kind: "address", value: "deals@shop.example", expected_version: 0 });
  expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual({ items: [{ message_id: "m1", expected_review_version: 0 }] });
});

test("sends only the journey filters that are set", async () => {
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse({}));
  vi.stubGlobal("fetch", fetchMock);
  await getJourney({ no_response_days: 30 });
  await getJourney({ cycle_season: "summer", cycle_year: 2027, role_type: "unknown", from: "2026-08-01", to: undefined, no_response_days: 14 });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/journey?no_response_days=30",
    "/api/journey?cycle_season=summer&cycle_year=2027&role_type=unknown&from=2026-08-01&no_response_days=14",
  ]);
});

test("turns a validation error's detail list into a readable message", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(fakeResponse({
    detail: [
      { type: "less_than_equal", loc: ["query", "no_response_days"], msg: "Input should be less than or equal to 365" },
      { type: "date_from_datetime_parsing", loc: ["query", "from"], msg: "Input should be a valid date" },
    ],
  }, 422)));
  await expect(getJourney({ no_response_days: 400 })).rejects.toMatchObject({
    status: 422,
    message: "no_response_days: Input should be less than or equal to 365; from: Input should be a valid date",
  });
});

test("recent automation changes are read for the last 7 days", async () => {
  const change = { application_id: "app-1", field: "status", origin: "rules", changed_at: "2026-10-21T12:00:00Z", after: "interviewing", source_message_id: "m1" };
  const fetchMock = vi.fn().mockResolvedValue(fakeResponse([change]));
  vi.stubGlobal("fetch", fetchMock);
  expect(await listRecentChanges(7)).toEqual([change]);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/applications/recent-changes?days=7");
});
