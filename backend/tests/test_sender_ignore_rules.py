from datetime import UTC, datetime

import boto3
import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

from app.api.dependencies import get_current_subject, get_sender_ignore_repository
from app.domain.account import AccountDeleting
from app.domain.sender_ignore import MAX_SENDER_IGNORE_RULES, SenderIgnoreRule
from app.main import app
from app.repositories.dynamodb_sender_ignore import DynamoSenderIgnoreRules
from app.repositories.dynamodb_tables import create_tables
from app.services.email_filters import sender_ignored


@pytest.fixture
def setup():
    with mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1")
        create_tables(
            client, applications_table="Applications", events_table="Events",
            users_table="Users",
        )
        rules = DynamoSenderIgnoreRules(client=client, users_table="Users")
        app.dependency_overrides[get_sender_ignore_repository] = lambda: rules
        app.dependency_overrides[get_current_subject] = lambda: "owner-a"
        with TestClient(app) as api:
            yield api, rules, client
        app.dependency_overrides.pop(get_sender_ignore_repository, None)
        app.dependency_overrides.pop(get_current_subject, None)


def _as(owner: str) -> None:
    app.dependency_overrides[get_current_subject] = lambda: owner


def _add(api, value, *, kind="domain", expected_version=0):
    return api.post(
        "/sender-ignore-rules",
        json={"kind": kind, "value": value, "expected_version": expected_version},
    )


# -- matching -------------------------------------------------------------------


def _rule(kind, value):
    return SenderIgnoreRule(
        rule_id=f"r-{value}", kind=kind, value=value, created_at="2026-12-06T00:00:00Z"
    )


@pytest.mark.parametrize("sender, expected", [
    ("Deals <deals@shop.example>", True),
    ("DEALS@Shop.Example", True),
    ("deals@shop.example", True),
    ("Other <other@shop.example>", False),
    ("deals+promo@shop.example", False),
    ("deals@mail.shop.example", False),
    (None, False),
    ("", False),
    ("not an address", False),
])
def test_address_rule_matches_the_exact_address_case_insensitively(sender, expected):
    assert sender_ignored(sender, [_rule("address", "deals@shop.example")]) is expected


@pytest.mark.parametrize("sender, expected", [
    ("News <news@digest.example>", True),
    ("news@DIGEST.example", True),
    ("news@mail.digest.example", True),
    ("news@a.b.digest.example", True),
    ("news@notdigest.example", False),
    ("news@digest.example.org", False),
    ("digest.example <x@other.example>", False),
])
def test_domain_rule_matches_the_domain_and_its_subdomains(sender, expected):
    assert sender_ignored(sender, [_rule("domain", "digest.example")]) is expected


def test_no_rules_never_match():
    assert sender_ignored("deals@shop.example", []) is False


# -- API --------------------------------------------------------------------------


def test_rules_start_empty(setup):
    api, _, _ = setup

    response = api.get("/sender-ignore-rules")

    assert response.status_code == 200
    assert response.json() == {"version": 0, "items": []}


def test_add_normalizes_and_lists_rules(setup):
    api, _, _ = setup

    created = _add(api, "  Deals@Shop.Example ", kind="address")
    second = _add(api, "Digest.Example", expected_version=1)

    assert created.status_code == 201
    body = created.json()
    assert body["version"] == 1
    [rule] = body["items"]
    assert rule["kind"] == "address" and rule["value"] == "deals@shop.example"
    assert len(rule["rule_id"]) == 32 and rule["created_at"]
    assert second.status_code == 201
    listed = api.get("/sender-ignore-rules").json()
    assert listed["version"] == 2
    assert [(r["kind"], r["value"]) for r in listed["items"]] == [
        ("address", "deals@shop.example"), ("domain", "digest.example"),
    ]


def test_adding_an_existing_rule_is_idempotent(setup):
    api, _, _ = setup
    first = _add(api, "shop.example").json()

    repeated = _add(api, "SHOP.example", expected_version=0)
    also_current = _add(api, "shop.example", expected_version=1)

    assert repeated.status_code == 200
    assert repeated.json() == first
    assert also_current.status_code == 200
    assert also_current.json() == first


def test_same_value_as_address_and_domain_are_distinct_kinds(setup):
    api, _, _ = setup
    _add(api, "shop.example")

    response = _add(api, "deals@shop.example", kind="address", expected_version=1)

    assert response.status_code == 201
    assert response.json()["version"] == 2


@pytest.mark.parametrize("kind, value", [
    ("domain", "example"),
    ("domain", "deals@shop.example"),
    ("domain", "-bad.example"),
    ("domain", "shop..example"),
    ("domain", ""),
    ("address", "shop.example"),
    ("address", "Deals <deals@shop.example>"),
    ("address", "deals@example"),
    ("address", "a@b@shop.example"),
    ("address", "x" * 250 + "@shop.example"),
    ("other", "shop.example"),
])
def test_invalid_rules_are_rejected(setup, kind, value):
    api, _, _ = setup

    response = _add(api, value, kind=kind)

    assert response.status_code == 422
    assert api.get("/sender-ignore-rules").json() == {"version": 0, "items": []}


def test_unknown_fields_and_missing_version_are_rejected(setup):
    api, _, _ = setup

    missing = api.post("/sender-ignore-rules", json={"kind": "domain", "value": "shop.example"})
    extra = api.post("/sender-ignore-rules", json={
        "kind": "domain", "value": "shop.example", "expected_version": 0, "owner_id": "owner-b",
    })

    assert missing.status_code == 422
    assert extra.status_code == 422


def test_stale_version_add_is_refused(setup):
    api, _, _ = setup
    _add(api, "shop.example")

    stale = _add(api, "digest.example", expected_version=0)
    ahead = _add(api, "digest.example", expected_version=5)

    assert stale.status_code == 409
    assert ahead.status_code == 409
    assert [r["value"] for r in api.get("/sender-ignore-rules").json()["items"]] == [
        "shop.example"
    ]


def test_delete_removes_a_rule_and_is_idempotent(setup):
    api, _, _ = setup
    _add(api, "shop.example")
    rule_id = _add(api, "digest.example", expected_version=1).json()["items"][0]["rule_id"]

    removed = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=2")
    repeated = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=2")
    stale_but_absent = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=0")

    assert removed.status_code == 200
    assert removed.json()["version"] == 3
    assert [r["value"] for r in removed.json()["items"]] == ["shop.example"]
    assert repeated.status_code == 200 and repeated.json() == removed.json()
    assert stale_but_absent.status_code == 200 and stale_but_absent.json() == removed.json()


def test_stale_version_delete_is_refused(setup):
    api, _, _ = setup
    rule_id = _add(api, "shop.example").json()["items"][0]["rule_id"]
    _add(api, "digest.example", expected_version=1)

    stale = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=1")
    missing_version = api.delete(f"/sender-ignore-rules/{rule_id}")

    assert stale.status_code == 409
    assert missing_version.status_code == 422
    assert len(api.get("/sender-ignore-rules").json()["items"]) == 2


def test_rules_are_owner_scoped(setup):
    api, rules, _ = setup
    rule_id = _add(api, "shop.example").json()["items"][0]["rule_id"]

    _as("owner-b")
    assert api.get("/sender-ignore-rules").json() == {"version": 0, "items": []}
    deleted = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=0")
    assert deleted.status_code == 200
    assert deleted.json() == {"version": 0, "items": []}
    deleted_with_a_version = api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=1")
    assert deleted_with_a_version.json() == {"version": 0, "items": []}
    own = _add(api, "digest.example").json()

    _as("owner-a")
    listed = api.get("/sender-ignore-rules").json()
    assert listed["version"] == 1
    assert [r["value"] for r in listed["items"]] == ["shop.example"]
    assert [r.value for r in rules.get("owner-b").items] == ["digest.example"]
    assert own["items"][0]["rule_id"] != rule_id


def test_rule_count_is_capped(setup):
    api, rules, _ = setup
    stored = {
        f"id-{n}": {"kind": "domain", "value": f"s{n}.example", "created_at": "2026-12-06T00:00:00+00:00"}
        for n in range(MAX_SENDER_IGNORE_RULES)
    }
    rules._write("owner-a", stored, expected_version=0)

    response = _add(api, "one-more.example", expected_version=1)
    existing = _add(api, "s3.example", expected_version=1)

    assert response.status_code == 422
    assert existing.status_code == 200
    assert len(rules.get("owner-a").items) == MAX_SENDER_IGNORE_RULES


def test_writes_are_refused_while_the_account_is_deleting(setup):
    api, rules, client = setup
    rule_id = _add(api, "shop.example").json()["items"][0]["rule_id"]
    client.update_item(
        TableName="Users", Key={"owner_id": {"S": "owner-a"}},
        UpdateExpression="SET deletion_state = :d",
        ExpressionAttributeValues={":d": {"S": "deleting"}},
    )

    with pytest.raises(AccountDeleting):
        rules.add("owner-a", kind="domain", value="digest.example", expected_version=1,
                  rule_id="r2", created_at=datetime(2026, 12, 6, tzinfo=UTC))
    with pytest.raises(AccountDeleting):
        rules.remove("owner-a", rule_id=rule_id, expected_version=1)
    assert _add(api, "digest.example", expected_version=1).status_code == 423
    assert api.delete(f"/sender-ignore-rules/{rule_id}?expected_version=1").status_code == 423


def test_rules_live_on_the_owner_users_item(setup):
    api, _, client = setup
    _add(api, "shop.example")

    item = client.get_item(TableName="Users", Key={"owner_id": {"S": "owner-a"}})["Item"]

    assert item["sender_ignore_version"] == {"N": "1"}
    [stored] = item["sender_ignore_rules"]["M"].values()
    assert stored["M"]["value"] == {"S": "shop.example"}
