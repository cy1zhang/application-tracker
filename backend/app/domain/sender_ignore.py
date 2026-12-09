import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

SenderIgnoreKind = Literal["address", "domain"]

# Keeps the rule map well inside the 400 KB DynamoDB item limit of the Users item.
MAX_SENDER_IGNORE_RULES = 500

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
# At least two labels, so a bare TLD such as "example" can never be ignored.
_DOMAIN = re.compile(rf"(?:{_LABEL}\.)+{_LABEL}")
_LOCAL = re.compile(r"[a-z0-9!#$%&'*+/=?^_`{|}~.-]+")


class SenderIgnoreRuleCreate(BaseModel):
    """A bare address (`jobs@shop.example`) or domain (`shop.example`), never a display name."""

    model_config = ConfigDict(extra="forbid")

    kind: SenderIgnoreKind
    value: str = Field(max_length=254)
    expected_version: int = Field(ge=0)

    @field_validator("value")
    @classmethod
    def normalize(cls, value: str, info: ValidationInfo) -> str:
        value = value.strip().lower()
        kind = info.data.get("kind")
        if kind == "domain" and _DOMAIN.fullmatch(value):
            return value
        if kind == "address":
            local, at, domain = value.partition("@")
            if at and _LOCAL.fullmatch(local) and _DOMAIN.fullmatch(domain):
                return value
        raise ValueError(f"not a valid sender {kind}")


class SenderIgnoreRule(BaseModel):
    rule_id: str
    kind: SenderIgnoreKind
    value: str
    created_at: datetime


class SenderIgnoreRules(BaseModel):
    version: int
    items: list[SenderIgnoreRule]
