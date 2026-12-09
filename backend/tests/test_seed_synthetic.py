import json
import statistics
from collections import Counter
from datetime import UTC, datetime, timedelta

import boto3
import pytest
from boto3.dynamodb.types import TypeDeserializer
from moto import mock_aws

from app.domain.applications import ApplicationCreate, ApplicationStatus
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_ai import DynamoAiSettingsRepository
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_reviews import DynamoReviewRepository
from app.repositories.dynamodb_sync import DynamoSyncRepository
from app.repositories.dynamodb_tables import create_tables
from app.services.email_filters import filter_reason
from app.services.gmail_message import ParsedGmailMessage
from scripts import seed_synthetic
from scripts.seed_synthetic import (
    AMBIGUOUS_ROLES,
    BIG_COMPANY,
    BRIEF_COMPANIES,
    DEFAULT_NOW,
    NAME_SUFFIXES,
    NAME_WORDS,
    REVIEW_REASONS,
    Tables,
    check_local_endpoint,
    clear_owner,
    seed,
)

# The ignore reasons the real code produces: email_filters via email_processing,
# unparseable headers, auto_apply (`not_application:<ApplicationKind>`), and the
# AI "no company or status" ignore.
REAL_IGNORE_REASONS = {
    *(f"filtered:{r}" for r in ("job_alert", "digest", "newsletter", "marketing", "event")),
    "filtered:non_application_headers",
    *(
        f"not_application:{k}"
        for k in ("newsletter_or_event", "job_alert", "recruiter_outreach", "other")
    ),
    "no_status_no_match",
}
OWNER = "local-dev-user"
OTHER_OWNER = "someone-else"
TABLES = Tables("Applications", "Events", "Users", "OAuthStates", "SyncRuns")
_decode = TypeDeserializer().deserialize


def _client():
    return boto3.client(
        "dynamodb", region_name="us-east-1",
        aws_access_key_id="testing", aws_secret_access_key="testing",
    )


def _create_all_tables(client) -> None:
    create_tables(
        client, applications_table=TABLES.applications, events_table=TABLES.events,
        users_table=TABLES.users, oauth_states_table=TABLES.oauth_states,
        sync_runs_table=TABLES.sync_runs,
    )


def dump(client) -> dict[str, list]:
    """Every item of every table, decoded, in a stable order."""
    result = {}
    for table in (TABLES.applications, TABLES.events, TABLES.users, TABLES.sync_runs):
        items, start = [], {}
        while True:
            response = client.scan(TableName=table, **start)
            items += [
                {key: _decode(value) for key, value in item.items()}
                for item in response["Items"]
            ]
            if "LastEvaluatedKey" not in response:
                break
            start = {"ExclusiveStartKey": response["LastEvaluatedKey"]}
        result[table] = sorted(items, key=lambda item: json.dumps(item, default=str))
    return json.loads(json.dumps(result, default=str, sort_keys=True))


def _pages(fetch):
    items, cursor = [], None
    while True:
        page = fetch(cursor)
        items += page.items
        cursor = page.next_cursor
        if cursor is None:
            return items


class Seeded:
    def __init__(self, client, summary, first_dump, second_dump, repeat):
        self.client = client
        self.summary = summary
        self.first_dump = first_dump
        self.second_dump = second_dump
        self.repeat = repeat
        self.applications = DynamoApplicationRepository(
            client=client, applications_table="Applications", events_table="Events"
        )
        self.emails = DynamoEmailRepository(
            client=client, applications_table="Applications", events_table="Events",
            plan_users_table="Users",
        )
        self.rows = _pages(
            lambda cursor: self.applications.list(
                owner_id=OWNER, limit=100, cursor=cursor
            )
        )
        self.events = {
            row.application_id: self.applications.list_events(
                owner_id=OWNER, application_id=row.application_id
            )
            for row in self.rows
        }


@pytest.fixture(scope="module")
def seeded():
    with mock_aws():
        client = _client()
        _create_all_tables(client)
        # Another owner's data must survive both the seed and its reset.
        DynamoApplicationRepository(
            client=client, applications_table="Applications", events_table="Events"
        ).create(
            owner_id=OTHER_OWNER,
            payload=ApplicationCreate(
                company="Unrelated Co", role="Intern", status=ApplicationStatus.APPLIED
            ),
            application_id="other-app", event_id="other-event",
            occurred_at=DEFAULT_NOW,
        )
        summary = seed(client, TABLES, OWNER)
        first = dump(client)
        repeat = seed(client, TABLES, OWNER)
        assert dump(client) == first
        reseeded = seed(client, TABLES, OWNER, reset=True)
        assert reseeded == summary
        yield Seeded(client, summary, first, dump(client), repeat)


@pytest.mark.parametrize(
    "endpoint",
    [
        "",
        "https://dynamodb.us-east-1.amazonaws.com",
        "http://10.0.0.5:8001",
        "http://localhost.evil.example:8001",
    ],
)
def test_refuses_a_non_local_endpoint(endpoint):
    with pytest.raises(SystemExit, match="refusing to seed"):
        check_local_endpoint(endpoint)


@pytest.mark.parametrize("endpoint", ["http://127.0.0.1:8001", "http://localhost:8001"])
def test_accepts_a_local_endpoint(endpoint):
    check_local_endpoint(endpoint)


def test_main_checks_the_endpoint_before_connecting(monkeypatch):
    monkeypatch.setenv("AWS_ENDPOINT_URL_DYNAMODB", "https://dynamodb.us-east-1.amazonaws.com")
    monkeypatch.setenv("LOCAL_DEV_SUBJECT", OWNER)
    monkeypatch.setattr(
        seed_synthetic.boto3, "client",
        lambda *args, **kwargs: pytest.fail("connected to a non-local endpoint"),
    )
    with pytest.raises(SystemExit, match="refusing to seed"):
        seed_synthetic.main([])


def test_main_needs_a_local_dev_subject(monkeypatch):
    monkeypatch.setenv("AWS_ENDPOINT_URL_DYNAMODB", "http://127.0.0.1:8001")
    monkeypatch.delenv("LOCAL_DEV_SUBJECT", raising=False)
    with pytest.raises(SystemExit, match="LOCAL_DEV_SUBJECT"):
        seed_synthetic.main([])


def test_row_and_company_counts(seeded):
    assert 390 <= len(seeded.rows) <= 410
    companies = Counter(row.company for row in seeded.rows)
    assert 270 <= len(companies) <= 290
    assert companies[BIG_COMPANY] == 19
    assert max(companies.values()) == 19
    assert seeded.summary["applications"] == len(seeded.rows)


def test_status_mix(seeded):
    total = len(seeded.rows)
    counts = Counter(row.status for row in seeded.rows)
    share = lambda status: counts[status] / total
    assert 0.65 <= share(ApplicationStatus.APPLIED) <= 0.75
    assert 0.20 <= share(ApplicationStatus.REJECTED) <= 0.28
    assert 0.02 <= share(ApplicationStatus.INTERVIEWING) <= 0.04
    assert 0.005 <= share(ApplicationStatus.OA_RECEIVED) <= 0.02
    assert 0.005 <= share(ApplicationStatus.WITHDRAWN) <= 0.02
    assert counts[ApplicationStatus.OFFER] == 1
    assert 1 <= counts[None] <= 8


def test_role_types_cycles_dates_and_titles(seeded):
    rows, total = seeded.rows, len(seeded.rows)
    types = Counter(row.role_type for row in rows)
    assert types["internship"] / total > 0.7
    assert types["co_op"] and types["full_time_new_grad"] and types["unknown"]
    assert types[None]
    unknown_cycle = sum(1 for r in rows if r.season is None and r.year is None)
    year_only = sum(1 for r in rows if r.season is None and r.year is not None)
    assert 0.33 <= unknown_cycle / total <= 0.45
    assert 0.18 <= year_only / total <= 0.30
    cycles = Counter((r.season, r.year) for r in rows if r.season is not None)
    assert cycles.most_common(1)[0][0] == ("summer", 2027)
    dated = sum(1 for r in rows if r.application_date is not None)
    assert 0.80 <= dated / total < 1.0
    lengths = [len(r.role) for r in rows]
    assert 35 <= statistics.median(lengths) <= 48
    assert 110 <= max(lengths) <= 123


def test_names_are_invented_and_senders_use_the_example_tld(seeded):
    assert BIG_COMPANY in {row.company for row in seeded.rows}
    senders = {
        item["sender"]
        for item in seeded.first_dump[TABLES.events]
        if item.get("sender")
    }
    assert senders
    assert all(sender.endswith(".example") for sender in senders)
    assert not any("@gmail" in sender or ".com" in sender for sender in senders)


def test_every_row_has_a_consistent_history(seeded):
    origins = Counter()
    recent = Counter()
    with_source = 0
    for row in seeded.rows:
        events = seeded.events[row.application_id]
        assert events[0].event_type.value == "created"
        state = {}
        for event in events:
            for name, change in event.changes.items():
                assert state.get(name) == change.before
                state[name] = change.after
            origins[(event.event_type.value, event.origin.value)] += 1
            with_source += event.source_message_id is not None
            if event.occurred_at > DEFAULT_NOW - timedelta(days=3):
                recent[event.origin.value] += 1
        assert state.get("status") == (row.status.value if row.status else None)
        assert state.get("season") == (row.season.value if row.season else None)
        assert state.get("role_type") == (row.role_type.value if row.role_type else None)
        assert datetime(2026, 8, 1, tzinfo=UTC) <= events[0].occurred_at
    assert origins[("created", "user")] and origins[("created", "ai")]
    assert origins[("updated", "rules")] and origins[("updated", "user")]
    assert origins[("updated", "ai")]
    assert with_source > 50
    assert sum(recent.values()) >= 6 and recent["ai"] == sum(recent.values())
    assert max(e.occurred_at for es in seeded.events.values() for e in es) <= DEFAULT_NOW


def test_histories_cover_realistic_status_paths(seeded):
    paths = Counter()
    for row in seeded.rows:
        statuses = [
            change.after
            for event in seeded.events[row.application_id]
            for name, change in event.changes.items()
            if name == "status"
        ]
        paths[tuple(statuses)] += 1
    assert paths[("applied",)] > 200
    assert paths[("applied", "rejected")] > 40
    assert paths[("applied", "oa_received", "rejected")] > 3
    assert any("interviewing" in path and path[-1] == "offer" for path in paths)
    assert paths[("applied", None)] >= 1


def test_rounds_and_offer_outcomes_are_recorded_by_the_owner_only(seeded):
    by_status = Counter(row.status for row in seeded.rows)
    assert by_status[ApplicationStatus.OFFER_ACCEPTED] == 1
    assert by_status[ApplicationStatus.OFFER_DECLINED] == 1
    rounds = {row.application_id: row.interview_round for row in seeded.rows}
    with_round = [row for row in seeded.rows if row.interview_round is not None]
    assert sorted(row.interview_round for row in with_round) == [2, 2, 2, 3]
    assert {row.status for row in with_round} == {
        ApplicationStatus.OFFER_ACCEPTED, ApplicationStatus.OFFER_DECLINED,
        ApplicationStatus.REJECTED, ApplicationStatus.INTERVIEWING,
    }
    # Most interviewing rows keep an unknown round: never guessed.
    interviewing = [r for r in seeded.rows if r.status is ApplicationStatus.INTERVIEWING]
    assert sum(r.interview_round is None for r in interviewing) >= 10
    for application_id, events in seeded.events.items():
        for event in events:
            for name, change in event.changes.items():
                manual = name == "interview_round" and change.after is not None
                manual |= name == "status" and change.after in {"offer_accepted", "offer_declined"}
                if manual:
                    assert event.origin.value == "user", (application_id, name)
        assert rounds[application_id] == next(
            (e.changes["interview_round"].after for e in reversed(events)
             if "interview_round" in e.changes),
            None,
        )


def test_review_queue_covers_every_reason(seeded):
    reviews = DynamoReviewRepository(
        client=seeded.client, applications_table="Applications", events_table="Events",
        users_table="Users",
    )
    items = _pages(
        lambda cursor: reviews.list_pending(owner_id=OWNER, limit=100, cursor=cursor)
    )
    assert {item.reason for item in items} >= set(REVIEW_REASONS)
    reasons = Counter(item.reason for item in items)
    assert reasons["unparseable_message"] == 17
    ambiguous = [i for i in items if i.reason == "ambiguous_application"]
    assert 2 <= len(ambiguous) <= 3
    assert all(BIG_COMPANY in (i.subject or "") for i in ambiguous)
    big_roles = {r.role for r in seeded.rows if r.company == BIG_COMPANY}
    assert set(AMBIGUOUS_ROLES) <= big_roles

    regression = next(i for i in items if i.reason == "status_regression")
    target = next(r for r in seeded.rows if r.application_id == regression.application_id)
    assert target.status is ApplicationStatus.INTERVIEWING
    assert regression.proposed_status is ApplicationStatus.APPLIED

    proposals = [i for i in items if i.reason == "ai_proposal"]
    assert proposals
    for item in proposals:
        assert item.rule_reason and item.ai_proposal and item.ai_proposal.evidence
        assert item.sender and item.subject and item.received_at
    assert all(i.subject and i.sender and i.received_at for i in items)


def test_unparseable_reviews_are_mostly_promotions(seeded):
    unparseable = [
        item for item in seeded.first_dump[TABLES.events]
        if item.get("reason") == "unparseable_message"
    ]
    recruiting = [i for i in unparseable if i["subject"].startswith("Re: Your application")]
    assert len(unparseable) == 17 and len(recruiting) == 2


def test_ai_changes_and_ignored_mail(seeded):
    changes, _ = seeded.emails.list_ai_changes(OWNER, limit=1000, cursor=None)
    applied = [c for c in changes if c["outcome"] == "applied"]
    ignored = [c for c in changes if c["outcome"] == "ignored"]
    assert 50 <= len(applied) <= 80
    assert {c["event_type"] for c in applied} == {"created", "updated"}
    assert all(c["changes"] and c["application_id"] for c in applied)
    assert any(
        c["changes"].get("status", {}).get("before") for c in applied
    )
    assert 280 <= len(ignored) <= 320
    assert {c["reason"] for c in ignored} <= REAL_IGNORE_REASONS
    assert {c["reason"] for c in ignored} >= {
        "filtered:job_alert", "filtered:digest", "filtered:newsletter",
        "filtered:marketing", "filtered:event", "filtered:non_application_headers",
        "not_application:newsletter_or_event", "not_application:job_alert",
        "not_application:recruiter_outreach", "not_application:other",
        "no_status_no_match",
    }
    assert all(c.get("subject") and c.get("sender") for c in ignored)
    assert not any(c.get("undone_at") for c in changes)


def test_filtered_mail_is_what_the_real_filter_would_ignore(seeded):
    filtered = [
        item for item in seeded.first_dump[TABLES.events]
        if item.get("reason", "").startswith("filtered:")
        and item["reason"] != "filtered:non_application_headers"
    ]
    assert len(filtered) > 100
    for item in filtered:
        message = ParsedGmailMessage(
            item["source_message_id"], item["thread_id"], DEFAULT_NOW,
            item["subject"], item["sender"], "",
        )
        assert f"filtered:{filter_reason(message)}" == item["reason"], item


def test_company_names_are_fictitious(seeded):
    for company in {row.company for row in seeded.rows}:
        if company in BRIEF_COMPANIES or company == BIG_COMPANY:
            continue
        first, _, suffix = company.partition(" ")
        assert first in NAME_WORDS and suffix in NAME_SUFFIXES, company


def test_sync_ai_and_queue_state(seeded):
    sync = DynamoSyncRepository(
        client=seeded.client, users_table="Users", sync_runs_table="SyncRuns"
    )
    latest = sync.get_latest(OWNER)
    assert latest.status == "reconnect_required"
    assert latest.last_success_at == DEFAULT_NOW - timedelta(days=9)

    ai = DynamoAiSettingsRepository(client=seeded.client, users_table="Users")
    view = ai.public_view(OWNER, DEFAULT_NOW.date().isoformat())
    assert view.provider.value == "gemini"
    assert view.key_hint and view.enabled and view.key_status == "ok"
    assert 0 < view.requests_today < view.daily_limit

    waiting = seeded.emails.list_ai_queue(OWNER)
    assert 3 <= len(waiting) <= 10
    users = seeded.first_dump[TABLES.users]
    assert [u["auto_apply_mode"] for u in users if u["owner_id"] == OWNER] == ["on"]


def test_all_seeded_data_belongs_to_the_local_subject(seeded):
    for table, items in seeded.first_dump.items():
        owners = {item["owner_id"] for item in items}
        expected = {OWNER, OTHER_OWNER} if table != TABLES.users else {OWNER}
        assert owners <= expected, table
    other = [
        i for i in seeded.first_dump[TABLES.applications]
        if i["owner_id"] == OTHER_OWNER
    ]
    assert [i["application_id"] for i in other] == ["other-app"]
    assert any(
        i["owner_id"] == OTHER_OWNER for i in seeded.first_dump[TABLES.events]
    )


def test_a_repeat_run_without_reset_changes_nothing(seeded):
    assert seeded.repeat is None


def test_reset_reproduces_the_same_items(seeded):
    assert seeded.second_dump == seeded.first_dump


def test_clear_owner_removes_only_that_owner(seeded):
    # The module-scoped mock is still active, so use owners of our own.
    client = _client()
    repository = DynamoApplicationRepository(
        client=client, applications_table="Applications", events_table="Events"
    )
    for owner in ("clear-me", "keep-me"):
        repository.create(
            owner_id=owner,
            payload=ApplicationCreate(
                company="Acme", role="Intern", status=ApplicationStatus.APPLIED
            ),
            application_id=f"app-{owner}", event_id=f"event-{owner}",
            occurred_at=DEFAULT_NOW,
        )
    clear_owner(client, TABLES, "clear-me")
    remaining = dump(client)
    for table in (TABLES.applications, TABLES.events):
        owners = {item["owner_id"] for item in remaining[table]}
        assert "keep-me" in owners and "clear-me" not in owners
        assert OWNER in owners and OTHER_OWNER in owners
