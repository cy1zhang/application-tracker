"""Per-owner sender-ignore rules, stored on the owner's Users item.

`sender_ignore_rules` maps rule_id -> {kind, value, created_at};
`sender_ignore_version` (absent = 0) guards every write. Account deletion
replaces the whole Users item, so the rules go with it.
"""

from datetime import datetime
from typing import Any

from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError

from app.domain.account import AccountDeleting
from app.domain.sender_ignore import (
    MAX_SENDER_IGNORE_RULES,
    SenderIgnoreKind,
    SenderIgnoreRule,
    SenderIgnoreRules,
)


class SenderIgnoreVersionConflict(Exception):
    pass


class TooManySenderIgnoreRules(Exception):
    pass


class DynamoSenderIgnoreRules:
    def __init__(self, *, client, users_table: str) -> None:
        self._client = client
        self._users_table = users_table
        self._serializer = TypeSerializer()
        self._deserializer = TypeDeserializer()

    def get(self, owner_id: str) -> SenderIgnoreRules:
        version, stored = self._read(owner_id)
        return _as_rules(version, stored)

    def add(
        self, owner_id: str, *, kind: SenderIgnoreKind, value: str,
        expected_version: int, rule_id: str, created_at: datetime,
    ) -> tuple[SenderIgnoreRules, bool]:
        """Add a rule; (rules, False) without a write when it already exists."""
        version, stored = self._read(owner_id)
        if any(r["kind"] == kind and r["value"] == value for r in stored.values()):
            return _as_rules(version, stored), False
        if version != expected_version:
            raise SenderIgnoreVersionConflict
        if len(stored) >= MAX_SENDER_IGNORE_RULES:
            raise TooManySenderIgnoreRules
        stored = {
            **stored,
            rule_id: {"kind": kind, "value": value, "created_at": created_at.isoformat()},
        }
        self._write(owner_id, stored, expected_version=version)
        return _as_rules(version + 1, stored), True

    def remove(
        self, owner_id: str, *, rule_id: str, expected_version: int
    ) -> SenderIgnoreRules:
        """Remove a rule; an absent rule is already removed, so nothing is written."""
        version, stored = self._read(owner_id)
        if rule_id not in stored:
            return _as_rules(version, stored)
        if version != expected_version:
            raise SenderIgnoreVersionConflict
        stored = {key: rule for key, rule in stored.items() if key != rule_id}
        self._write(owner_id, stored, expected_version=version)
        return _as_rules(version + 1, stored)

    def _read(self, owner_id: str) -> tuple[int, dict[str, dict[str, Any]]]:
        item = self._get_item(owner_id, "sender_ignore_version, sender_ignore_rules")
        return int(item.get("sender_ignore_version", 0)), item.get("sender_ignore_rules", {})

    def _write(
        self, owner_id: str, stored: dict[str, dict[str, Any]], *, expected_version: int
    ) -> None:
        guard = (
            "attribute_not_exists(sender_ignore_version)"
            if expected_version == 0
            else "sender_ignore_version = :expected"
        )
        values: dict[str, Any] = {":rules": stored, ":next": expected_version + 1}
        if expected_version:
            values[":expected"] = expected_version
        try:
            self._client.update_item(
                TableName=self._users_table,
                Key=self._encode({"owner_id": owner_id}),
                UpdateExpression=(
                    "SET sender_ignore_rules = :rules, sender_ignore_version = :next"
                ),
                ConditionExpression=f"{guard} AND attribute_not_exists(deletion_state)",
                ExpressionAttributeValues=self._encode(values),
            )
        except ClientError as error:
            if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            if "deletion_state" in self._get_item(owner_id, "deletion_state"):
                raise AccountDeleting from None
            raise SenderIgnoreVersionConflict from None

    def _get_item(self, owner_id: str, projection: str) -> dict[str, Any]:
        response = self._client.get_item(
            TableName=self._users_table,
            Key=self._encode({"owner_id": owner_id}),
            ProjectionExpression=projection,
            ConsistentRead=True,
        )
        return {
            key: self._deserializer.deserialize(value)
            for key, value in response.get("Item", {}).items()
        }

    def _encode(self, item: dict[str, Any]) -> dict[str, Any]:
        return {key: self._serializer.serialize(value) for key, value in item.items()}


def _as_rules(version: int, stored: dict[str, dict[str, Any]]) -> SenderIgnoreRules:
    items = [
        SenderIgnoreRule(rule_id=rule_id, **rule) for rule_id, rule in stored.items()
    ]
    items.sort(key=lambda rule: (rule.kind, rule.value))
    return SenderIgnoreRules(version=version, items=items)
