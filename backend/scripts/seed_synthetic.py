"""Seed DynamoDB Local with ~400 synthetic applications for UI development.

Everything is invented: companies, roles, senders (``*.example``) and email
subjects. The data has the SHAPE of a real tracker (status mix, cycle gaps,
long messy role titles, one company with many rows) so UI work is judged against
realistic density. It is deterministic: a fixed RNG seed and an injectable
``now`` give the same items on every run.

    uv run --env-file ../.env.example python -m scripts.seed_synthetic [--reset]

Applications, audit events, review items, AI changes, the AI queue, sync runs,
the Gmail connection and AI settings are all written through the app's own
repositories, so the items have the real schema. The only private member used
is ``DynamoEmailRepository._save_outcome``, which stores AI review proposals (the
public ``record`` refuses AI decisions without a sync guard).

Safety: refuses to run unless ``AWS_ENDPOINT_URL_DYNAMODB`` points at
localhost/127.0.0.1. ``--reset`` clears only the ``LOCAL_DEV_SUBJECT`` owner.
"""

import argparse
import os
import random
import sys
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from urllib.parse import urlparse

import boto3
from boto3.dynamodb.types import TypeSerializer

from app.domain.ai import AiProvider, ApplicationKind
from app.domain.applications import (
    ApplicationCreate,
    ApplicationPatch,
    ApplicationStatus,
    RoleType,
    Season,
)
from app.repositories.dynamodb import DynamoApplicationRepository
from app.repositories.dynamodb_ai import DynamoAiSettingsRepository
from app.repositories.dynamodb_auto_apply import DynamoAutoApplySettings
from app.repositories.dynamodb_email import DynamoEmailRepository
from app.repositories.dynamodb_gmail import DynamoGmailRepository
from app.repositories.dynamodb_sync import DynamoSyncRepository
from app.services.ai_extraction import ValidatedExtraction
from app.services.auto_apply import AutoDecision, MessageRef
from app.services.email_rules import AiCall, RuleDecision
from app.services.gmail_message import ParsedGmailMessage

LOCAL_HOSTS = {"localhost", "127.0.0.1"}
DEFAULT_NOW = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)
RNG_SEED = 20261206

TARGET_ROWS = 400
COMPANY_COUNT = 280
BIG_COMPANY = "Halcyon Bio"
BIG_COMPANY_ROWS = 19
FIRST_APPLICATION_DAY = datetime(2026, 8, 3, tzinfo=UTC)
LAST_CREATED_DAY = datetime(2026, 11, 27, tzinfo=UTC)
# Gmail access expired this long before "now"; mail received later is the
# AI queue draining, which does not need Gmail.
SYNC_LAST_SUCCESS_DAYS = 9
AI_CREATED_ROWS = 22
RECENT_AI_CREATED_ROWS = 3
RECENT_STEP_ROWS = 8
AI_REQUESTS_TODAY = 9
IGNORED_FILTERED = 130
IGNORED_HEADERS = 10  # filtered:non_application_headers (unparseable mail)
IGNORED_NO_STATUS = 10  # no_status_no_match (AI saw no company or status)
IGNORED_AI = 150
QUEUE_WAITING = 6

STATUS_COUNTS = (
    (ApplicationStatus.APPLIED, 278),
    (ApplicationStatus.REJECTED, 96),
    (ApplicationStatus.INTERVIEWING, 12),
    (ApplicationStatus.OA_RECEIVED, 4),
    (ApplicationStatus.WITHDRAWN, 4),
    (ApplicationStatus.OFFER, 1),
    (None, 5),
)

REVIEW_REASONS = (
    "ambiguous_application", "unknown_stage", "conflicting_stages", "older_evidence",
    "status_regression", "cycle_conflict", "forwarded_message", "conflicting_roles",
    "subject_only_event", "conflicting_requisitions", "nonaffirmative_event",
    "unparseable_message", "missing_application", "ambiguous_event_identity",
    "conflicting_cycles", "ai_proposal", "needs_look",
)

# Brief names first; the rest are invented word pairs.
BRIEF_COMPANIES = (
    "Northwind Robotics", "Larkspur Capital", "Tessellate AI", "Quarry Labs",
    "Brightwater Health", "Fernhill Systems", "Copperline Trading", "Orbital Freight",
    "Meridian Grid", "Juniper Mobility", "Stonebridge Analytics", "Alder & Finch",
    "Pinecrest Games", "Vantage Orbital", "Cobalt Ridge", "Kestrel Security",
    "Saltmarsh Energy", "Lumen Fabrication", "Riverbend Logistics",
)
# Company names MUST stay fictitious: the brief's invented names verbatim, plus
# made-up coinages that are not English words, places or surnames. Never add a
# real word that commonly names a company (trees, places, birds, minerals, ...)
# and never pair a brief word with a new suffix (that can spell a real firm).
NAME_WORDS = (
    "Aurelvane", "Brisklo", "Caldrenne", "Dovrenic", "Elquora", "Fyndral",
    "Grovelith", "Hexamoor", "Ilvaren", "Jorvath", "Kelmora", "Lorquane",
    "Mavelline", "Norvique", "Ostrelle", "Pyrandel", "Quorvain", "Rhenvale",
    "Thalquin", "Vexelon", "Wyndrath", "Xerolle",
    "Yavendor", "Zelquist", "Ambrivane", "Drelmoor", "Esquilar",
    "Falvorne", "Gwendral", "Harlune", "Isenvale", "Jandrel",
    "Lunderyl", "Morvaine", "Nethrule", "Orlindra", "Pavonel", "Quillox",
    "Sarvonne", "Tindrel", "Uvarelle", "Wexlane", "Xandrel",
    "Yorvane", "Zorvane", "Alquine", "Brevonix", "Calvoran",
    "Quillimar", "Velquist", "Dravenor", "Mirothe",
    "Sylmora", "Quenthal", "Ombrevale",
)
NAME_SUFFIXES = (
    "Robotics", "Bio", "Capital", "Systems", "Labs", "Health", "Analytics", "Energy",
    "Logistics", "Games", "Security", "Mobility", "Trading", "Therapeutics",
    "Aerospace", "Semiconductor", "Medical", "Interactive", "Materials", "Dynamics",
)

INTERN_BASES = (
    "Software Engineer Intern", "Software Engineering Intern", "SWE Intern",
    "Backend Engineer Intern", "Frontend Engineer Intern", "Full Stack Software Intern",
    "Machine Learning Engineer Intern", "Data Engineering Intern", "Data Science Intern",
    "Quant Developer Intern", "Quantitative Research Intern", "Firmware Engineer Intern",
    "Embedded Software Intern", "Security Engineering Intern",
    "Platform Engineering Intern", "Site Reliability Intern",
    "Ground Software Engineering Intern", "Robotics Software Intern",
    "Perception Engineer Intern", "Infrastructure Engineer Intern",
    "Mobile Engineer Intern (iOS)", "Computer Vision Intern", "Simulation Software Intern",
    "Test Automation Intern", "DevOps Intern",
)
# Three near-identical roles at the big company: an email naming just
# "Software Engineer Intern" cannot be matched to one of them.
AMBIGUOUS_ROLES = (
    "Software Engineer Intern", "Software Engineer Intern (Platform)",
    "Software Engineering Intern – Summer 2027",
)
BIO_BASES = (
    "Bioinformatics Software Intern", "Computational Biology Intern",
    "Lab Automation Software Intern", "Data Platform Intern",
    "Clinical Data Engineering Intern", "Genomics Pipeline Intern",
)
TEAMS = (
    "Perception", "Platform", "Payments", "Core Infrastructure", "Developer Tools",
    "Search", "Autonomy", "Data Platform", "Simulation", "Flight Software", "Risk",
    "Trading Systems", "Growth", "Cloud Services", "Edge Compute",
)
LOCATIONS = (
    "Boston, MA", "Austin, TX", "Seattle, WA", "Remote - US", "Pittsburgh, PA",
    "Denver, CO", "New York, NY", "Raleigh, NC", "San Diego, CA", "Chicago, IL",
)
STATUS_QUOTES = {
    ApplicationStatus.APPLIED: "We have received your application",
    ApplicationStatus.OA_RECEIVED: "invited you to complete an online assessment",
    ApplicationStatus.INTERVIEWING: "We would like to invite you to interview",
    ApplicationStatus.REJECTED: "we have decided not to move forward with your application",
    ApplicationStatus.OFFER: "We are pleased to offer you the position",
    ApplicationStatus.WITHDRAWN: "Your application has been withdrawn",
}
STATUS_SUBJECTS = {
    ApplicationStatus.APPLIED: "Your application to {company}",
    ApplicationStatus.OA_RECEIVED: "Next steps: Online assessment",
    ApplicationStatus.INTERVIEWING: "Interview availability – {company}",
    ApplicationStatus.REJECTED: "Update on your candidacy",
    ApplicationStatus.OFFER: "Your offer from {company}",
    ApplicationStatus.WITHDRAWN: "Confirming your withdrawal – {company}",
}
AI_ONLY_STATUSES = {ApplicationStatus.OA_RECEIVED, ApplicationStatus.INTERVIEWING}

NEWSLETTER_SUBJECTS = (
    "{company} Engineering Digest – December Edition",
    "Campus events this week at {company}",
    "Meet the {company} team: virtual open house",
    "Introducing our new internship blog series",
)
ALERT_SUBJECTS = (
    "5 new Software Engineer Intern jobs matching your profile",
    "Jobs you may be interested in near Boston",
    "Recommended jobs for you this week",
    "New internship openings: {n} roles added today",
)
# (subject, automated sender local part) per real `filtered:<reason>` key. Each pair
# is what app.services.email_filters.filter_reason maps to that reason (a test checks).
FILTERED_MAIL = {
    "job_alert": (
        ("Job alert: new Software Engineer Intern roles near Boston", "alerts"),
        ("Your job alert for Data Science Intern positions", "alerts"),
    ),
    "digest": (
        ("Your weekly digest: {n} new internships for you", "digest"),
        ("Daily roundup of campus recruiting news", "digest"),
    ),
    "newsletter": (
        ("{company} Campus Newsletter – December", "newsletter"),
        ("The Intern Insider newsletter, issue {n}", "newsletter"),
    ),
    "marketing": (
        ("Winter sale: 30% off resume reviews", "marketing"),
        ("Student discount on resume templates", "promotions"),
    ),
    "event": (
        ("Webinar: breaking into quant roles", "events"),
        ("Career fair this Thursday on campus", "events"),
    ),
}
OUTREACH_SUBJECTS = (
    "Exploring opportunities at {company}?",
    "A quick note from the {company} university recruiting team",
)
OTHER_SUBJECTS = (
    "Your account security settings",
    "Receipt for your recent order",
    "Reminder: update your profile photo",
)
PROMO_SUBJECTS = (
    "Flash sale: 40% off interview-prep courses",
    "Your weekly career newsletter",
    "New in the resume-review library",
    "Last chance: premium resume templates",
    "Webinar replay: negotiating your first offer",
    "Deals for students this weekend",
    "Top 10 coding bootcamps ranked",
    "You have 3 unread messages from the community board",
    "Save 25% on mock interview sessions",
    "Weekend reading: career growth tips",
    "Congrats! You're pre-approved for a student card",
    "Your points are about to expire",
    "Spring semester textbook rental deals",
    "Join 10,000 students on our talent network",
    "Reminder: complete your skills profile",
)
PROMO_SENDERS = (
    "deals@prep-courses.example", "digest@careerweekly.example",
    "hello@resume-lab.example", "news@bootcamp-guide.example",
    "offers@campus-perks.example", "community@talent-network.example",
)


def check_local_endpoint(endpoint: str) -> None:
    if urlparse(endpoint).hostname not in LOCAL_HOSTS:
        raise SystemExit(
            "AWS_ENDPOINT_URL_DYNAMODB must point at DynamoDB Local on localhost "
            f"(got {endpoint!r}); refusing to seed synthetic data."
        )


@dataclass(frozen=True)
class Tables:
    applications: str
    events: str
    users: str
    oauth_states: str
    sync_runs: str

    @classmethod
    def from_env(cls) -> "Tables":
        return cls(
            applications=os.environ["APPLICATIONS_TABLE"],
            events=os.environ["EVENTS_TABLE"],
            users=os.environ["USERS_TABLE"],
            oauth_states=os.environ["OAUTH_STATES_TABLE"],
            sync_runs=os.environ["SYNC_RUNS_TABLE"],
        )


@dataclass
class Step:
    at: datetime
    origin: str
    changes: dict


@dataclass
class Row:
    application_id: str
    company: str
    role: str
    role_type: RoleType | None
    season: Season | None
    year: int | None
    application_date: date | None
    created_at: datetime
    created_origin: str
    initial_status: ApplicationStatus
    initial_season: Season | None
    initial_year: int | None
    steps: list[Step] = field(default_factory=list)
    final_status: ApplicationStatus | None = None
    version: int = 1

    @property
    def slug(self) -> str:
        return _slug(self.company)


def _slug(company: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in company.lower()).strip("-")


def _hex(rng: random.Random, bits: int = 128) -> str:
    return f"{rng.getrandbits(bits):0{bits // 4}x}"


# ---------------------------------------------------------------- generation


def _company_names(rng: random.Random) -> list[str]:
    pool = [
        f"{word} {suffix}" for word in NAME_WORDS for suffix in NAME_SUFFIXES
    ]
    fixed = [BIG_COMPANY, *BRIEF_COMPANIES]
    pool = [name for name in pool if name not in fixed]
    return fixed + rng.sample(pool, COMPANY_COUNT - len(fixed))


def _company_assignment(rng: random.Random, names: list[str]) -> list[str]:
    """TARGET_ROWS company names: one big company, the rest mostly single rows."""
    others = names[1:]
    counts = {name: 1 for name in others}
    for _ in range(TARGET_ROWS - BIG_COMPANY_ROWS - len(others)):
        while True:
            name = rng.choice(others)
            if counts[name] < 5:
                counts[name] += 1
                break
    assigned = [BIG_COMPANY] * BIG_COMPANY_ROWS
    for name, count in counts.items():
        assigned.extend([name] * count)
    rng.shuffle(assigned)
    return assigned


def _status_list(rng: random.Random) -> list[ApplicationStatus | None]:
    statuses = [status for status, count in STATUS_COUNTS for _ in range(count)]
    rng.shuffle(statuses)
    return statuses


def _role_type(rng: random.Random) -> RoleType | None:
    value = rng.random()
    if value < 0.82:
        return RoleType.INTERNSHIP
    if value < 0.88:
        return RoleType.CO_OP
    if value < 0.94:
        return RoleType.FULL_TIME_NEW_GRAD
    if value < 0.97:
        return RoleType.UNKNOWN
    return None


def _cycle(rng: random.Random, role_type: RoleType | None) -> tuple[Season | None, int | None]:
    value = rng.random()
    if value < 0.39:
        return None, None
    if value < 0.62 or role_type is RoleType.FULL_TIME_NEW_GRAD:
        year = rng.choices((2027, 2026, 2028), (85, 10, 5))[0]
        return None, year
    if role_type is RoleType.CO_OP:
        return rng.choice((Season.SPRING, Season.FALL, Season.SUMMER)), 2027
    season, year = rng.choices(
        ((Season.SUMMER, 2027), (Season.FALL, 2026), (Season.SPRING, 2027),
         (Season.WINTER, 2027)),
        (80, 8, 8, 4),
    )[0]
    return season, year


def _role_title(
    rng: random.Random, company: str, role_type: RoleType | None,
    season: Season | None, year: int | None,
) -> str:
    cycle_text = "Summer 2027"
    if role_type is RoleType.CO_OP:
        base = rng.choice(("SWE Co-op", "Software Engineering Co-op", "Hardware Co-op"))
        term = f"{season.value.title()} {year}" if season and year else "Spring 2027"
        return rng.choice((f"{base} – {term}", base, f"{base} ({rng.choice(TEAMS)})"))
    if role_type is RoleType.FULL_TIME_NEW_GRAD:
        base = rng.choice((
            "Software Engineer I, New Grad 2027", "Associate Software Engineer",
            "Software Engineer – University Graduate (2027 Start)",
        ))
        return base
    bases = INTERN_BASES
    if company == BIG_COMPANY:  # the near-duplicate roles are set in build_rows
        bases = BIO_BASES + tuple(
            base for base in INTERN_BASES if not base.startswith("Software Eng")
        )
    base = rng.choice(bases)
    if season and year:
        cycle_text = f"{season.value.title()} {year}"
    team = rng.choice(TEAMS)
    pattern = rng.random()
    if pattern < 0.18:
        return base
    if pattern < 0.40:
        return f"{base} – {cycle_text}"
    if pattern < 0.52:
        return f"{base} ({team})"
    if pattern < 0.64:
        return f"2027 Summer Intern, BS/MS, {base.replace(' Intern', '')} – {team}"
    if pattern < 0.76:
        return f"{base} – {team}"
    if pattern < 0.88:
        return f"{base}, {team} ({cycle_text})"
    # Workday-style: long, with a requisition id and a location.
    req = f"R-{rng.randint(100000, 299999)}"
    degree = rng.choice((
        "Undergraduate", "Undergraduate/Graduate", "BS/MS/PhD",
        "Undergraduate/Graduate/PhD, Technical Track",
    ))
    title = (
        f"Intern - {base.replace(' Intern', '')} - {cycle_text} ({degree}) "
        f"- {team} - {req} - {rng.choice(LOCATIONS)}"
    )
    return title[:123].rstrip(" -")


def _status_path(
    rng: random.Random, final: ApplicationStatus | None
) -> list[ApplicationStatus | None]:
    applied, oa = ApplicationStatus.APPLIED, ApplicationStatus.OA_RECEIVED
    interviewing = ApplicationStatus.INTERVIEWING
    if final is None:
        return [applied, None]
    if final is applied:
        return [applied]
    if final is oa:
        return [applied, oa]
    if final is interviewing:
        return [applied, interviewing] if rng.random() < 0.5 else [applied, oa, interviewing]
    if final is ApplicationStatus.OFFER:
        return [applied, oa, interviewing, final]
    if final is ApplicationStatus.WITHDRAWN:
        return [applied, final] if rng.random() < 0.6 else [applied, interviewing, final]
    value = rng.random()
    if value < 0.70:
        return [applied, final]
    if value < 0.85:
        return [applied, oa, final]
    if value < 0.95:
        return [applied, interviewing, final]
    return [applied, oa, interviewing, final]


_GAP_DAYS = {
    ApplicationStatus.OA_RECEIVED: (4, 18),
    ApplicationStatus.INTERVIEWING: (5, 20),
    ApplicationStatus.OFFER: (7, 14),
    ApplicationStatus.REJECTED: (3, 45),
    ApplicationStatus.WITHDRAWN: (5, 30),
    None: (1, 20),
}


def _step_origin(rng: random.Random, status: ApplicationStatus | None) -> str:
    if status is None:
        return "user"
    value = rng.random()
    if status in AI_ONLY_STATUSES:
        return "ai" if value < 0.80 else "rules" if value < 0.92 else "user"
    return "rules" if value < 0.70 else "user"


def _time_of_day(rng: random.Random, day: datetime) -> datetime:
    return day + timedelta(hours=rng.randint(8, 21), minutes=rng.randint(0, 59))


def _build_row(
    rng: random.Random, company: str, final: ApplicationStatus | None,
    *, ai_created: bool, recent_created: bool, recent_step: bool, now: datetime,
) -> Row:
    role_type = _role_type(rng)
    if ai_created and role_type is RoleType.UNKNOWN:
        role_type = None  # the AI never reports "unknown"; it leaves the field empty
    season, year = _cycle(rng, role_type)
    role = _role_title(rng, company, role_type, season, year)
    quiet_limit = now - timedelta(days=3, hours=1)

    if recent_created:
        created_at = now - timedelta(days=rng.uniform(0.1, 2.8))
    else:
        offset = rng.triangular(0, (LAST_CREATED_DAY - FIRST_APPLICATION_DAY).days, 25)
        created_at = _time_of_day(rng, FIRST_APPLICATION_DAY + timedelta(days=int(offset)))
    created_at = created_at.replace(microsecond=0)

    path = _status_path(rng, final)
    first_mail_has_stage = rng.random() < 0.25
    if (
        ai_created and final is not None and final is not ApplicationStatus.APPLIED
        and first_mail_has_stage
    ):
        path = [final]  # the first mail the AI saw already carried this stage
    initial_status = path[0]
    application_date = None
    if not ai_created and rng.random() < 0.93:
        application_date = (created_at - timedelta(days=rng.randint(0, 5))).date()

    initial_season, initial_year = season, year
    steps: list[Step] = []
    if not ai_created and season and year and rng.random() < 0.10:
        initial_season = initial_year = None
        steps.append(Step(
            created_at + timedelta(hours=rng.uniform(2, 190)), "user",
            {"season": season, "year": year},
        ))
    if not ai_created and role_type is None:
        steps.append(Step(
            created_at + timedelta(days=rng.uniform(0.2, 6)), "user",
            {"role_type": None},
        ))
    initial_role_type = role_type
    if not ai_created and role_type is None:
        initial_role_type = RoleType.UNKNOWN

    at = created_at
    last = len(path) - 1
    for index, status in enumerate(path[1:], start=1):
        if recent_step and index == last:
            at = now - timedelta(days=rng.uniform(0.1, 2.8))
            origin = "ai"
        else:
            limit = (now - timedelta(days=3.2) if recent_step else quiet_limit)
            low, high = _GAP_DAYS[status]
            gap = timedelta(days=rng.uniform(low, high))
            remaining = limit - at
            gap = max(timedelta(hours=1), min(gap, remaining * rng.uniform(0.3, 0.9)))
            at = at + gap
            origin = _step_origin(rng, status)
        steps.append(Step(at.replace(microsecond=0), origin, {"status": status}))

    steps.sort(key=lambda step: step.at)
    for previous, current in pairwise(steps):
        if current.at <= previous.at:
            current.at = previous.at + timedelta(minutes=1)

    row = Row(
        application_id=_hex(rng), company=company, role=role,
        role_type=initial_role_type, season=initial_season, year=initial_year,
        application_date=application_date, created_at=created_at,
        created_origin="ai" if ai_created else "user", initial_status=initial_status,
        initial_season=initial_season, initial_year=initial_year, steps=steps,
        final_status=final,
    )
    return row


def build_rows(rng: random.Random, now: datetime) -> list[Row]:
    names = _company_names(rng)
    companies = _company_assignment(rng, names)
    statuses = _status_list(rng)
    eligible = [i for i, status in enumerate(statuses) if status is not None]
    ai_created = set(rng.sample(eligible, AI_CREATED_ROWS))
    recent_created = set(rng.sample(
        sorted(i for i in ai_created if statuses[i] is ApplicationStatus.APPLIED),
        RECENT_AI_CREATED_ROWS,
    ))
    active = [i for i, s in enumerate(statuses) if s in AI_ONLY_STATUSES]
    recent_step = set(rng.sample(active, RECENT_STEP_ROWS)) - ai_created

    rows: list[Row] = []
    for index in range(TARGET_ROWS):
        rows.append(_build_row(
            rng, companies[index], statuses[index],
            ai_created=index in ai_created, recent_created=index in recent_created,
            recent_step=index in recent_step, now=now,
        ))
    _dedupe_roles(rows)
    big = [row for row in rows if row.company == BIG_COMPANY]
    for row, role in zip(big, AMBIGUOUS_ROLES, strict=False):
        row.role = role
    return rows


# Rows the owner carried past the main generator: interview rounds (rules move a
# row to interviewing; only the owner records a round) and the manual offer
# outcomes. Hand-written so they never shift the main RNG stream, and old
# enough (> 3 days) that recent changes stay AI-only.
MANUAL_ROWS = (
    ("Larkspur Capital", "Quant Research Intern – Fixed Income (Summer 2027)", (
        (9, 8, "rules", {"status": ApplicationStatus.INTERVIEWING}),
        (9, 24, "user", {"interview_round": 2}),
        (10, 9, "user", {"interview_round": 3}),
        (10, 27, "rules", {"status": ApplicationStatus.OFFER}),
        (11, 6, "user", {"status": ApplicationStatus.OFFER_ACCEPTED}),
    )),
    ("Tessellate AI", "Machine Learning Intern – Perception Platform (Summer 2027)", (
        (9, 15, "rules", {"status": ApplicationStatus.INTERVIEWING}),
        (9, 30, "user", {"interview_round": 2}),
        (10, 21, "user", {"status": ApplicationStatus.OFFER}),
        (11, 4, "user", {"status": ApplicationStatus.OFFER_DECLINED}),
    )),
    ("Meridian Grid", "Grid Software Engineering Intern – Forecasting (Summer 2027)", (
        (9, 19, "rules", {"status": ApplicationStatus.INTERVIEWING}),
        (10, 2, "user", {"interview_round": 2}),
        (10, 23, "rules", {"status": ApplicationStatus.REJECTED}),
    )),
    ("Kestrel Security", "Security Engineering Intern – Detection Team (Summer 2027)", (
        (10, 14, "rules", {"status": ApplicationStatus.INTERVIEWING}),
        (11, 12, "user", {"interview_round": 2}),
    )),
)


def build_manual_rows(rng: random.Random) -> list[Row]:
    rows = []
    for company, role, steps in MANUAL_ROWS:
        created_at = datetime(2026, 8, 28, 10, 0, tzinfo=UTC) + timedelta(days=len(rows) * 3)
        rows.append(Row(
            application_id=_hex(rng), company=company, role=role,
            role_type=RoleType.INTERNSHIP, season=Season.SUMMER, year=2027,
            application_date=created_at.date(), created_at=created_at,
            created_origin="user", initial_status=ApplicationStatus.APPLIED,
            initial_season=Season.SUMMER, initial_year=2027,
            steps=[
                Step(datetime(2026, month, day, 14, 0, tzinfo=UTC), origin, changes)
                for month, day, origin, changes in steps
            ],
            final_status=next(
                changes["status"] for *_, changes in reversed(steps) if "status" in changes
            ),
        ))
    return rows


def _dedupe_roles(rows: list[Row]) -> None:
    """Keep (company, role) unique except for the big company's near-duplicates."""
    seen: dict[tuple[str, str], int] = {}
    for row in rows:
        key = (row.company, row.role)
        seen[key] = seen.get(key, 0) + 1
        if seen[key] > 1 and row.company != BIG_COMPANY:
            row.role = f"{row.role} ({seen[key]})"[:123]


# ------------------------------------------------------------------- writing


def _status_message(
    rng: random.Random, row: Row, status: ApplicationStatus, at: datetime
) -> ParsedGmailMessage:
    return ParsedGmailMessage(
        message_id=_hex(rng, 64), thread_id=_hex(rng, 64), received_at=at,
        subject=STATUS_SUBJECTS[status].format(company=row.company),
        sender=f"careers@{row.slug}.example", text="",
    )


def _extraction(
    row: Row, *, status: ApplicationStatus | None, kind: ApplicationKind,
    company: bool = True, cycle: bool = False,
) -> ValidatedExtraction:
    evidence: dict[str, str] = {}
    if company:
        evidence["company"] = f"Thank you for your interest in {row.company}"
    if row.role and kind is ApplicationKind.APPLICATION_UPDATE:
        evidence["role"] = row.role[:200]
    if status is not None:
        evidence["status"] = STATUS_QUOTES[status]
    season = year = None
    if cycle and row.season and row.year:
        season, year = row.season, row.year
        evidence["season"] = f"{season.value.title()} {year}"
        evidence["year"] = str(year)
    return ValidatedExtraction(
        company=row.company if company else None,
        role=row.role if kind is ApplicationKind.APPLICATION_UPDATE else None,
        employment_type=row.role_type
        if row.role_type not in (None, RoleType.UNKNOWN) else None,
        season=season, year=year, status=status, requisition_id=None,
        evidence=evidence, status_in_subject_only=False, kind=kind,
    )


class _Writer:
    def __init__(self, client, tables: Tables, owner_id: str, rng: random.Random):
        self.owner_id = owner_id
        self.rng = rng
        self.applications = DynamoApplicationRepository(
            client=client, applications_table=tables.applications,
            events_table=tables.events,
        )
        self.emails = DynamoEmailRepository(
            client=client, applications_table=tables.applications,
            events_table=tables.events,
        )

    def write_row(self, row: Row) -> None:
        if row.created_origin == "user":
            self._create_by_user(row)
        else:
            self._create_by_ai(row)
        for step in row.steps:
            {
                "user": self._step_by_user,
                "rules": self._step_by_rules,
                "ai": self._step_by_ai,
            }[step.origin](row, step)

    def _create_by_user(self, row: Row) -> None:
        self.applications.create(
            owner_id=self.owner_id,
            payload=ApplicationCreate(
                company=row.company, role=row.role,
                role_type=row.role_type or RoleType.UNKNOWN,
                season=row.initial_season, year=row.initial_year,
                status=row.initial_status, application_date=row.application_date,
            ),
            application_id=row.application_id, event_id=_hex(self.rng),
            occurred_at=row.created_at,
        )

    def _create_by_ai(self, row: Row) -> None:
        fields = {
            "company": row.company, "role": row.role, "status": row.initial_status,
        }
        for name in ("role_type", "season", "year"):
            value = getattr(row, name)
            if value is not None:
                fields[name] = value
        message = MessageRef(_hex(self.rng, 64), _hex(self.rng, 64), row.created_at)
        self.emails.execute(
            self.owner_id, message=message,
            subject=STATUS_SUBJECTS[row.initial_status].format(company=row.company),
            sender=f"careers@{row.slug}.example",
            decision=AutoDecision("create", "ai_create", None, fields),
            extraction=_extraction(
                row, status=row.initial_status, kind=ApplicationKind.APPLICATION_UPDATE,
                cycle=True,
            ),
            application_version=None, new_application_id=row.application_id,
            occurred_at=row.created_at + timedelta(minutes=5),
        )

    def _step_by_user(self, row: Row, step: Step) -> None:
        row.version = self.applications.update(
            owner_id=self.owner_id, application_id=row.application_id,
            patch=ApplicationPatch(expected_version=row.version, **step.changes),
            event_id=_hex(self.rng), occurred_at=step.at,
        ).version

    def _step_by_rules(self, row: Row, step: Step) -> None:
        status = step.changes["status"]
        message = _status_message(self.rng, row, status, step.at)
        self.emails.record(
            owner_id=self.owner_id, message=message,
            decision=RuleDecision(
                outcome="applied", reason="explicit_event",
                application_id=row.application_id, status=status,
                evidence=STATUS_QUOTES[status],
            ),
            application_version=row.version,
        )
        row.version += 1

    def _step_by_ai(self, row: Row, step: Step) -> None:
        status = step.changes["status"]
        message = _status_message(self.rng, row, status, step.at)
        self.emails.execute(
            self.owner_id,
            message=MessageRef(message.message_id, message.thread_id, step.at),
            subject=message.subject, sender=message.sender,
            decision=AutoDecision(
                "update", "ai_update", row.application_id, {"status": status}
            ),
            extraction=_extraction(row, status=status, kind=ApplicationKind.APPLICATION_UPDATE),
            application_version=row.version, new_application_id=None,
            occurred_at=step.at + timedelta(minutes=5),
        )
        row.version += 1

    # ------------------------------------------------------------- mail only

    def ignored_filtered(self, subject: str, sender: str, reason: str, at: datetime):
        self.emails.record_ignored(
            self.owner_id,
            ParsedGmailMessage(
                _hex(self.rng, 64), _hex(self.rng, 64), at, subject, sender, ""
            ),
            f"filtered:{reason}",
        )

    def ignored_by_ai(self, subject: str, sender: str, kind: ApplicationKind, at: datetime):
        ref = MessageRef(_hex(self.rng, 64), _hex(self.rng, 64), at)
        extraction = ValidatedExtraction(
            company=None, role=None, employment_type=None, season=None, year=None,
            status=None, requisition_id=None, evidence={}, status_in_subject_only=False,
            kind=kind,
        )
        self.emails.execute(
            self.owner_id, message=ref, subject=subject, sender=sender,
            decision=AutoDecision("ignore", f"not_application:{kind.value}", None, {}),
            extraction=extraction, application_version=None, new_application_id=None,
            occurred_at=at + timedelta(minutes=5),
        )

    def queued(self, subject: str, sender: str, at: datetime):
        self.emails.record_pending_ai(
            self.owner_id,
            ParsedGmailMessage(
                _hex(self.rng, 64), _hex(self.rng, 64), at, subject, sender, ""
            ),
        )

    def rule_review(
        self, subject: str, sender: str, reason: str, at: datetime, **decision
    ):
        self.emails.record(
            owner_id=self.owner_id,
            message=ParsedGmailMessage(
                _hex(self.rng, 64), _hex(self.rng, 64), at, subject, sender, "",
                is_forwarded=reason == "forwarded_message",
            ),
            decision=RuleDecision(outcome="review_required", reason=reason, **decision),
        )

    def ai_review(
        self, subject: str, sender: str, rule_reason: str, at: datetime,
        extraction: ValidatedExtraction, *, application_id: str | None = None,
    ):
        message = ParsedGmailMessage(
            _hex(self.rng, 64), _hex(self.rng, 64), at, subject, sender, ""
        )
        decision = RuleDecision(
            outcome="review_required", reason="ai_proposal", origin="ai",
            application_id=application_id, status=extraction.status,
            season=extraction.season, year=extraction.year,
            evidence=extraction.evidence.get("status", ""), rule_reason=rule_reason,
            ai_proposal=extraction,
            ai_call=AiCall(
                "gemini", "seed-model", 1,
                RuleDecision(outcome="review_required", reason=rule_reason),
            ),
        )
        self.emails._save_outcome(
            self.owner_id, message, "review_required", "ai_proposal", decision
        )

    def needs_look(
        self, subject: str, sender: str, reason: str, at: datetime,
        extraction: ValidatedExtraction, *, application_id: str | None = None,
    ):
        self.emails.execute(
            self.owner_id,
            message=MessageRef(_hex(self.rng, 64), _hex(self.rng, 64), at),
            subject=subject, sender=sender,
            decision=AutoDecision("needs_look", reason, application_id, {}),
            extraction=extraction, application_version=None, new_application_id=None,
            occurred_at=at + timedelta(minutes=5),
        )

    def unparseable(
        self, subject: str, sender: str, at: datetime, *, filtered: bool = False
    ):
        self.emails.record_unparseable(
            owner_id=self.owner_id, message_id=_hex(self.rng, 64),
            thread_id=_hex(self.rng, 64), received_at=at, subject=subject, sender=sender,
            filtered=filtered,
        )

    def ignored_no_status(self, subject: str, sender: str, at: datetime):
        extraction = ValidatedExtraction(
            company=None, role=None, employment_type=None, season=None, year=None,
            status=None, requisition_id=None, evidence={}, status_in_subject_only=False,
            kind=ApplicationKind.APPLICATION_UPDATE,
        )
        self.emails.execute(
            self.owner_id,
            message=MessageRef(_hex(self.rng, 64), _hex(self.rng, 64), at),
            subject=subject, sender=sender,
            decision=AutoDecision("ignore", "no_status_no_match", None, {}),
            extraction=extraction, application_version=None, new_application_id=None,
            occurred_at=at + timedelta(minutes=5),
        )


def _write_ignored(writer: _Writer, rng: random.Random, rows: list[Row], now: datetime):
    window = (now - timedelta(days=3, hours=2) - FIRST_APPLICATION_DAY).total_seconds()

    def when() -> datetime:
        return (FIRST_APPLICATION_DAY + timedelta(seconds=rng.uniform(0, window))).replace(
            microsecond=0
        )

    for _ in range(IGNORED_FILTERED):
        reason = rng.choices(tuple(FILTERED_MAIL), (35, 30, 20, 10, 5))[0]
        subject, local = rng.choice(FILTERED_MAIL[reason])
        writer.ignored_filtered(
            subject.format(n=rng.randint(3, 40), company=rng.choice(rows).company),
            f"{local}@{rng.choice(('jobboard-daily', 'internfinder', 'campus-news'))}.example",
            reason, when(),
        )
    for _ in range(IGNORED_HEADERS):
        writer.unparseable(
            "Weekend deals roundup", "deals@prep-courses.example", when(), filtered=True
        )
    for _ in range(IGNORED_NO_STATUS):
        row = rng.choice(rows)
        writer.ignored_no_status(
            f"Question about {row.company}", f"careers@{row.slug}.example", when()
        )
    for _ in range(IGNORED_AI):
        kind = rng.choices(
            (ApplicationKind.NEWSLETTER_OR_EVENT, ApplicationKind.JOB_ALERT,
             ApplicationKind.RECRUITER_OUTREACH, ApplicationKind.OTHER),
            (50, 32, 12, 6),
        )[0]
        company = rng.choice(rows).company
        subjects = {
            ApplicationKind.NEWSLETTER_OR_EVENT: NEWSLETTER_SUBJECTS,
            ApplicationKind.JOB_ALERT: ALERT_SUBJECTS,
            ApplicationKind.RECRUITER_OUTREACH: OUTREACH_SUBJECTS,
            ApplicationKind.OTHER: OTHER_SUBJECTS,
        }[kind]
        subject = rng.choice(subjects).format(company=company, n=rng.randint(3, 40))
        local = "recruiting" if kind is ApplicationKind.RECRUITER_OUTREACH else "no-reply"
        writer.ignored_by_ai(
            subject, f"{local}@{_slug(company)}.example", kind, when()
        )


def _write_reviews(
    writer: _Writer, rng: random.Random, rows: list[Row], now: datetime
) -> None:
    def at() -> datetime:
        return (now - timedelta(days=rng.uniform(9.2, 25))).replace(microsecond=0)

    big = [row for row in rows if row.company == BIG_COMPANY]
    interviewing = [r for r in rows if r.final_status is ApplicationStatus.INTERVIEWING]
    summer = [r for r in rows if r.season is Season.SUMMER and r.year == 2027]
    plain = [r for r in rows if r.final_status is ApplicationStatus.APPLIED]

    def sender(row: Row) -> str:
        return f"careers@{row.slug}.example"

    def subj(row: Row, text: str) -> str:
        return f"{text} – {row.company}"

    for status in (
        ApplicationStatus.OA_RECEIVED, ApplicationStatus.INTERVIEWING,
        ApplicationStatus.REJECTED,
    ):
        writer.rule_review(
            f"{STATUS_SUBJECTS[status].format(company=BIG_COMPANY)} – "
            f"{AMBIGUOUS_ROLES[0]} at {BIG_COMPANY}",
            sender(big[0]), "ambiguous_application", at(),
            status=status, season=Season.SUMMER, year=2027,
            evidence=STATUS_QUOTES[status],
        )
    for row in rng.sample(plain, 2):
        writer.rule_review(
            subj(row, "Following up on your application"), sender(row),
            "unknown_stage", at(), application_id=row.application_id,
            evidence="Following up on your application",
        )
    row = rng.choice(plain)
    writer.rule_review(
        subj(row, "Updates on your candidacy"), sender(row), "conflicting_stages", at(),
        evidence="invite you to interview",
    )
    row = interviewing[0]
    writer.rule_review(
        subj(row, "Your application to"), sender(row), "status_regression", at(),
        application_id=row.application_id, status=ApplicationStatus.APPLIED,
        evidence=STATUS_QUOTES[ApplicationStatus.APPLIED],
    )
    row = summer[0]
    writer.rule_review(
        subj(row, "Your Fall 2026 application"), sender(row), "cycle_conflict", at(),
        application_id=row.application_id, status=ApplicationStatus.APPLIED,
        season=Season.FALL, year=2026, evidence="Fall 2026",
    )
    for _ in range(2):
        writer.rule_review(
            "Fwd: Update on your candidacy",
            "student.forwarder@mail-relay.example", "forwarded_message", at(),
        )
    for row in rng.sample(plain, 2):
        writer.rule_review(
            subj(row, "Interview availability"), sender(row), "subject_only_event", at(),
        )
    for reason, text in (
        ("conflicting_roles", "Two roles on your profile"),
        ("conflicting_requisitions", "Your applications R-104233 and R-104871"),
        ("nonaffirmative_event", "We may invite you to interview"),
        ("ambiguous_event_identity", "Interview scheduled"),
        ("conflicting_cycles", "Summer 2027 and Fall 2027 openings"),
    ):
        row = rng.choice(plain)
        writer.rule_review(
            subj(row, text), sender(row), reason, at(),
            application_id=row.application_id
            if reason == "ambiguous_event_identity" else None,
            status=ApplicationStatus.INTERVIEWING
            if reason in ("nonaffirmative_event", "ambiguous_event_identity") else None,
        )
    row = rng.choice(plain)
    writer.rule_review(
        subj(row, "Update on your candidacy"), sender(row), "older_evidence", at(),
        application_id=row.application_id, status=ApplicationStatus.REJECTED,
        evidence=STATUS_QUOTES[ApplicationStatus.REJECTED],
    )
    row = rng.choice(plain)
    writer.rule_review(
        subj(row, "Next steps"), sender(row), "missing_application", at(),
        application_id=_hex(rng), status=ApplicationStatus.OA_RECEIVED,
        evidence=STATUS_QUOTES[ApplicationStatus.OA_RECEIVED],
    )

    for rule_reason, row, status, with_target in (
        ("ambiguous_application", big[3], ApplicationStatus.OA_RECEIVED, False),
        ("unknown_stage", rng.choice(plain), ApplicationStatus.INTERVIEWING, True),
        ("subject_only_event", rng.choice(plain), ApplicationStatus.REJECTED, False),
    ):
        writer.ai_review(
            subj(row, "Update on your application"), sender(row), rule_reason, at(),
            _extraction(
                row, status=status, kind=ApplicationKind.APPLICATION_UPDATE, cycle=True
            ),
            application_id=row.application_id if with_target else None,
        )
    for reason, row, status, target in (
        ("ambiguous_match", big[5], ApplicationStatus.INTERVIEWING, None),
        ("status_regression", interviewing[1], ApplicationStatus.APPLIED,
         interviewing[1].application_id),
    ):
        writer.needs_look(
            subj(row, "Your application update"), sender(row), reason, at(),
            _extraction(row, status=status, kind=ApplicationKind.APPLICATION_UPDATE),
            application_id=target,
        )

    for subject in PROMO_SUBJECTS:
        writer.unparseable(subject, rng.choice(PROMO_SENDERS), at())
    for row in rng.sample(plain, 2):
        writer.unparseable(
            f"Re: Your application to {row.company}", sender(row), at()
        )


def _write_queue(writer: _Writer, rng: random.Random, rows: list[Row], now: datetime):
    for _ in range(QUEUE_WAITING):
        row = rng.choice(rows)
        writer.queued(
            STATUS_SUBJECTS[rng.choice(list(STATUS_SUBJECTS))].format(company=row.company),
            f"careers@{row.slug}.example",
            (now - timedelta(days=rng.uniform(1.0, 8.5))).replace(microsecond=0),
        )


def _write_account(client, tables: Tables, owner_id: str, now: datetime) -> None:
    placeholder = {
        "ciphertext": "seed-placeholder", "nonce": "seed-placeholder",
        "encrypted_data_key": "seed-placeholder",
    }
    gmail = DynamoGmailRepository(
        client=client, users_table=tables.users, oauth_states_table=tables.oauth_states
    )
    sync = DynamoSyncRepository(
        client=client, users_table=tables.users, sync_runs_table=tables.sync_runs
    )
    success = now - timedelta(days=SYNC_LAST_SUCCESS_DAYS)
    gmail.save_connection(
        owner_id, 0, "demo.student@tracker-seed.example", placeholder,
        now - timedelta(days=45),
    )
    for run_id, started, count, history in (
        ("seed-run-1-import", now - timedelta(days=45), 412, None),
        ("seed-run-2-incremental", success - timedelta(minutes=20), 7, "seed-history-2"),
    ):
        run = sync.start(owner_id, run_id, started)
        sync.claim(owner_id, run.run_id, run.generation, f"lease-{run_id}", started)
        sync.complete(
            owner_id, run.run_id, run.generation, f"lease-{run_id}", count,
            started + timedelta(minutes=20) if history else started + timedelta(hours=1),
            history_id=history or "seed-history-1",
        )
    failed_at = success + timedelta(hours=4)
    run = sync.start(owner_id, "seed-run-3-expired", failed_at)
    sync.claim(owner_id, run.run_id, run.generation, "lease-seed-run-3", failed_at)
    sync.fail(
        owner_id, run.run_id, run.generation, "lease-seed-run-3",
        "reconnect_required", failed_at + timedelta(minutes=2),
    )

    ai = DynamoAiSettingsRepository(client=client, users_table=tables.users)
    ai.save(
        owner_id, AiProvider.GEMINI, placeholder, "x7Qd", True, now - timedelta(days=30)
    )
    for _ in range(AI_REQUESTS_TODAY):
        ai.reserve_queue_request(owner_id, generation=1, settings_version=1, now=now)
    DynamoAutoApplySettings(client=client, users_table=tables.users).set_mode(
        owner_id, "on"
    )


# ---------------------------------------------------------------- orchestration


def _owner_items(client, table: str, owner_id: str) -> list[dict]:
    serializer = TypeSerializer()
    query = {
        "TableName": table, "KeyConditionExpression": "owner_id = :owner",
        "ExpressionAttributeValues": {":owner": serializer.serialize(owner_id)},
        "ConsistentRead": True,
    }
    items = []
    while True:
        response = client.query(**query)
        items.extend(response.get("Items", []))
        if "LastEvaluatedKey" not in response:
            return items
        query["ExclusiveStartKey"] = response["LastEvaluatedKey"]


def clear_owner(client, tables: Tables, owner_id: str) -> None:
    keys = {
        tables.applications: ("owner_id", "application_id"),
        tables.events: ("owner_id", "event_id"),
        tables.sync_runs: ("owner_id", "run_id"),
        tables.users: ("owner_id",),
    }
    for table, names in keys.items():
        items = _owner_items(client, table, owner_id)
        for start in range(0, len(items), 25):
            requests = [
                {"DeleteRequest": {"Key": {n: item[n] for n in names}}}
                for item in items[start:start + 25]
            ]
            while requests:
                response = client.batch_write_item(RequestItems={table: requests})
                requests = response.get("UnprocessedItems", {}).get(table, [])


def seed(
    client, tables: Tables, owner_id: str, *, now: datetime = DEFAULT_NOW,
    reset: bool = False,
) -> dict[str, int] | None:
    """Write the synthetic data; None when the owner already has data and no reset."""
    if reset:
        clear_owner(client, tables, owner_id)
    elif _owner_items(client, tables.applications, owner_id):
        return None

    rng = random.Random(RNG_SEED)
    rows = build_rows(rng, now)
    writer = _Writer(client, tables, owner_id, rng)
    for row in rows:
        writer.write_row(row)
    _write_ignored(writer, rng, rows, now)
    _write_reviews(writer, rng, rows, now)
    _write_queue(writer, rng, rows, now)
    # A second, separate RNG so these rows leave every other seeded item unchanged.
    manual_rng = random.Random(RNG_SEED + 1)
    manual_rows = build_manual_rows(manual_rng)
    manual_writer = _Writer(client, tables, owner_id, manual_rng)
    for row in manual_rows:
        manual_writer.write_row(row)
    _write_account(client, tables, owner_id, now)
    all_rows = rows + manual_rows
    return {
        "applications": len(all_rows),
        "companies": len({row.company for row in all_rows}),
        "events": len(_owner_items(client, tables.events, owner_id)),
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--reset", action="store_true",
        help="clear the local dev owner's items before seeding",
    )
    args = parser.parse_args(argv)

    endpoint = os.getenv("AWS_ENDPOINT_URL_DYNAMODB", "")
    check_local_endpoint(endpoint)
    owner_id = os.getenv("LOCAL_DEV_SUBJECT", "").strip()
    if not owner_id:
        raise SystemExit("LOCAL_DEV_SUBJECT must be set; it names the seeded owner.")
    client = boto3.client(
        "dynamodb", region_name=os.environ["AWS_REGION"], endpoint_url=endpoint
    )
    summary = seed(client, Tables.from_env(), owner_id, reset=args.reset)
    if summary is None:
        print(f"{owner_id} already has data; pass --reset to reseed. Nothing written.")
        return
    print(
        f"Seeded {summary['applications']} applications across "
        f"{summary['companies']} companies ({summary['events']} mail and audit events)."
    )


if __name__ == "__main__":
    sys.exit(main())
