from datetime import UTC, datetime
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from app.api.dependencies import get_current_subject, get_sender_ignore_repository
from app.domain.account import AccountDeleting
from app.domain.sender_ignore import SenderIgnoreRuleCreate, SenderIgnoreRules
from app.repositories.dynamodb_sender_ignore import (
    DynamoSenderIgnoreRules,
    SenderIgnoreVersionConflict,
    TooManySenderIgnoreRules,
)

router = APIRouter(prefix="/sender-ignore-rules", tags=["sender-ignore-rules"])

Owner = Annotated[str, Depends(get_current_subject)]
Repository = Annotated[DynamoSenderIgnoreRules, Depends(get_sender_ignore_repository)]

_STALE = "Sender ignore rules changed"


@router.get("", response_model=SenderIgnoreRules)
def list_rules(owner_id: Owner, repository: Repository) -> SenderIgnoreRules:
    return repository.get(owner_id)


@router.post("", response_model=SenderIgnoreRules, status_code=status.HTTP_201_CREATED)
def add_rule(
    payload: SenderIgnoreRuleCreate, owner_id: Owner, repository: Repository,
    response: Response,
) -> SenderIgnoreRules:
    try:
        rules, created = repository.add(
            owner_id, kind=payload.kind, value=payload.value,
            expected_version=payload.expected_version,
            rule_id=uuid4().hex, created_at=datetime.now(UTC),
        )
    except SenderIgnoreVersionConflict:
        raise HTTPException(status_code=409, detail=_STALE) from None
    except TooManySenderIgnoreRules:
        raise HTTPException(status_code=422, detail="Too many sender ignore rules") from None
    except AccountDeleting:
        raise HTTPException(status_code=423, detail="account_deleting") from None
    if not created:
        response.status_code = status.HTTP_200_OK
    return rules


@router.delete("/{rule_id}", response_model=SenderIgnoreRules)
def delete_rule(
    rule_id: str, owner_id: Owner, repository: Repository,
    expected_version: Annotated[int, Query(ge=0)],
) -> SenderIgnoreRules:
    try:
        return repository.remove(
            owner_id, rule_id=rule_id, expected_version=expected_version
        )
    except SenderIgnoreVersionConflict:
        raise HTTPException(status_code=409, detail=_STALE) from None
    except AccountDeleting:
        raise HTTPException(status_code=423, detail="account_deleting") from None
