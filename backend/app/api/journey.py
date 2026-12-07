from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query

from app.api.dependencies import get_application_repository, get_current_subject
from app.domain.applications import RoleType, Season
from app.domain.journey import Journey
from app.repositories.applications import ApplicationRepository
from app.services.journey import JourneyFilters, journey_for_owner

router = APIRouter(prefix="/journey", tags=["journey"])


def get_now() -> datetime:
    return datetime.now(UTC)


Owner = Annotated[str, Depends(get_current_subject)]
Repository = Annotated[ApplicationRepository, Depends(get_application_repository)]
Now = Annotated[datetime, Depends(get_now)]


@router.get("", response_model=Journey)
def get_journey(
    owner_id: Owner,
    repository: Repository,
    now: Now,
    cycle_season: Season | None = None,
    cycle_year: Annotated[int | None, Query(ge=1, le=9999)] = None,
    role_type: RoleType | None = None,
    date_from: Annotated[date | None, Query(alias="from")] = None,
    date_to: Annotated[date | None, Query(alias="to")] = None,
    no_response_days: Annotated[int, Query(ge=1, le=365)] = 30,
) -> Journey:
    if date_from is not None and date_to is not None and date_from > date_to:
        raise HTTPException(status_code=422, detail="'from' must not be after 'to'")
    return journey_for_owner(
        owner_id,
        repository,
        JourneyFilters(
            season=cycle_season,
            year=cycle_year,
            role_type=role_type,
            date_from=date_from,
            date_to=date_to,
            no_response_days=no_response_days,
        ),
        now,
    )
