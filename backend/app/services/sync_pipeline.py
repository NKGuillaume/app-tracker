"""Orchestrates a sync run: fetch candidate messages, skip already-processed ones,
run the heuristic filter, hand survivors to the LLM extractor, and persist results.

Shared by manual sync (Phase B) and the Pub/Sub webhook (Phase C) -- both just
supply a different list of message ids and call `_process_message_ids`.
"""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any

from app.db import get_db
from app.services import gmail_client, heuristics
from app.services.crypto import decrypt_token
from app.services.email_extraction import classify_and_extract, match_application
from app.services.matching import is_known_company, same_application, title_within

logger = logging.getLogger(__name__)

# Bounded by date AND by a job-application search (ATS senders + subject keywords,
# including internship terms) so the message budget is spent on relevant mail rather
# than the newest messages of any kind.
MANUAL_SYNC_WINDOW = "newer_than:90d"
MANUAL_SYNC_QUERY = f"{MANUAL_SYNC_WINDOW} {heuristics.gmail_search_query()}"
# Listing ids is cheap; downloading and classifying is not. List the whole window, then
# process at most this many unseen emails per sync. The rest wait for the next sync.
MAX_LISTED_MESSAGES = 2000
MAX_NEW_MESSAGES_PER_SYNC = 300


class SyncInProgressError(Exception):
    """The user already has a sync running."""


# shortcut: guards one process only, which is how Render runs this; move to a database
# lock before adding workers or instances.
_syncing_users: set[str] = set()
_syncing_lock = threading.Lock()


def _mark_processed(
    db: Any, user_id: str, message_id: str, classification: str, application_id: str | None = None
) -> None:
    db.table("processed_emails").upsert(
        {
            "user_id": user_id,
            "gmail_message_id": message_id,
            "classification": classification,
            "application_id": application_id,
        }
    ).execute()


_ROW_FIELDS = (
    "id, gmail_thread_id, company, job_title, status, manually_edited, application_date, updated_at, "
    "interview_type, assessment_platform, interview_deadline, team"
)

# Hiring only moves forward: applied -> interview -> a final outcome. Emails can
# be processed out of order (a later sync can reach an older confirmation that an
# earlier sync's message cap skipped), so a status never moves backwards.
STATUS_RANK = {"unknown": 0, "applied": 1, "interview": 2, "rejected": 3, "offer": 3, "withdrawn": 3}
OUTCOME_STATUSES = {"rejected", "offer", "withdrawn"}
# Status emails worth an AI matching call when no rule finds their application.
_AI_MATCH_STATUSES = {"interview", "rejected", "offer"}
_AI_MATCH_LIMIT = 40


def _rank(status: str | None) -> int:
    return STATUS_RANK.get(status or "unknown", 0)


def _is_open(row: dict) -> bool:
    return _rank(row.get("status")) < 3


def _prefer(rows: list[dict]) -> dict:
    """Open applications first, then the most recently updated."""
    return max(rows, key=lambda r: (_is_open(r), r.get("updated_at") or ""))


def _rows_match(a: dict, b: dict) -> bool:
    return same_application(a.get("company"), a.get("job_title"), b.get("company"), b.get("job_title"))


def _has_conflict(rows: list[dict]) -> bool:
    """True if `rows` hold at least two different applications."""
    return any(not _rows_match(a, b) for i, a in enumerate(rows) for b in rows[i + 1:])


def _load_applications(db: Any, user_id: str) -> list[dict]:
    result = (
        db.table("applications")
        .select(_ROW_FIELDS)
        .eq("user_id", user_id)
        .order("updated_at", desc=True)
        .execute()
    )
    return (result.data or []) if result else []


def _find_existing_application(
    rows: list[dict], thread_id: str, company: str | None, job_title: str | None,
    status: str | None = None,
) -> dict | None:
    """Match an incoming email to one of the user's application rows.

    1. Same Gmail thread.
    2. Same company and role, compared after normalizing (see services/matching):
       "Humana, Inc." == "Humana", "129778 Software Developer Intern 2027" ==
       "Software Developer Intern 2027". Open applications win over closed ones.
    3. A rejection/offer naming no recognizable role closes the company's only
       open application.
    4. Status emails that still match nothing, or match several different roles,
       ask the AI to pick among the candidates ("OKC Thunder" vs "Oklahoma City
       Thunder"). The answer is validated against the candidate list.
    """
    same_thread = next((r for r in rows if r["gmail_thread_id"] == thread_id), None)
    if same_thread:
        return same_thread

    # Never merge on an unidentified company -- that would lump unrelated rows.
    if not is_known_company(company):
        return None

    # Rows change during a sync, so put the most recently updated first again.
    rows = sorted(rows, key=lambda r: r.get("updated_at") or "", reverse=True)
    incoming = {"company": company, "job_title": job_title}

    matches = [r for r in rows if _rows_match(incoming, r)]
    if matches and not _has_conflict(matches):
        return _prefer(matches)

    if not matches and status in OUTCOME_STATUSES:
        same_company = [
            r for r in rows if _is_open(r) and same_application(company, None, r.get("company"), None)
        ]
        if len(same_company) == 1:
            return same_company[0]

    if status not in _AI_MATCH_STATUSES:
        # Ambiguous "applied" emails: the most likely open match, else a new row.
        return _prefer(matches) if matches else None

    candidates = matches or [r for r in rows if _is_open(r) and is_known_company(r.get("company"))]
    candidates = candidates[:_AI_MATCH_LIMIT]
    if not candidates:
        return None
    try:
        chosen = match_application(company, job_title, status, candidates)
    except Exception:
        logger.warning("AI matching failed; saving a separate application", exc_info=True)
        chosen = None
    return next((r for r in candidates if r["id"] == chosen), None)


def _interview_fields(extraction: Any) -> dict:
    """Interview details from an interview-stage email, non-null values only.
    Emails at any other stage contribute nothing, so a later rejection keeps the
    record of what the interview was; a later interview email (e.g. OA, then a
    phone screen) moves the row on to the newer step."""
    if extraction.status != "interview":
        return {}
    fields = {
        "interview_type": extraction.interview_type,
        "assessment_platform": extraction.assessment_platform,
        "interview_deadline": (
            extraction.interview_deadline.isoformat() if extraction.interview_deadline else None
        ),
        "team": extraction.team,
    }
    return {k: v for k, v in fields.items() if v is not None}


class _RowChangedError(Exception):
    """The user edited or deleted a row after the sync loaded it."""


def _update_cached(db: Any, row: dict, patch: dict) -> None:
    """Write `patch` and mirror it onto the cached row, but only if the row still exists
    and the user hasn't edited it since it was loaded."""
    result = (
        db.table("applications")
        .update(patch)
        .eq("id", row["id"])
        .eq("manually_edited", bool(row.get("manually_edited")))
        .execute()
    )
    if not result.data:
        raise _RowChangedError
    row.update(patch)


def _upsert_application(
    db: Any, user_id: str, rows: list[dict], message_summary: dict, extraction: Any
) -> tuple[str, bool]:
    """`rows` is the sync's cached copy of the user's applications, kept current here."""
    try:
        return _apply_email(db, user_id, rows, message_summary, extraction)
    except _RowChangedError:
        rows[:] = _load_applications(db, user_id)
        return _apply_email(db, user_id, rows, message_summary, extraction)


def _apply_email(
    db: Any, user_id: str, rows: list[dict], message_summary: dict, extraction: Any
) -> tuple[str, bool]:
    thread_id = message_summary["thread_id"]
    existing = _find_existing_application(
        rows, thread_id, extraction.company, extraction.job_title, extraction.status
    )

    email_date = message_summary["sent_date"]
    application_date = (
        extraction.application_date.isoformat() if extraction.application_date else email_date
    )

    row = {
        "user_id": user_id,
        "company": extraction.company or "Unknown",
        "job_title": extraction.job_title,
        "application_date": application_date,
        "status": extraction.status,
        "source_email_id": message_summary["id"],
        "gmail_thread_id": thread_id,
        "raw_snippet": message_summary.get("snippet"),
        "confidence": extraction.confidence,
    }

    if existing:
        application_id = existing["id"]
        now = datetime.now(timezone.utc).isoformat()
        # An email sent before the application was made belongs to an earlier
        # application cycle; it must not close this one.
        stale = bool(
            email_date and existing.get("application_date")
            and email_date < existing["application_date"]
        )
        advances = not stale and _rank(extraction.status) >= _rank(existing.get("status"))

        if existing.get("manually_edited"):
            # The user's corrections stand, except that a final outcome (rejected,
            # offer) still updates the status -- otherwise editing an interview's
            # type would mean its rejection never shows up.
            if (
                advances
                and extraction.status in OUTCOME_STATUSES
                and extraction.status != existing.get("status")
            ):
                _update_cached(db, existing, {"status": extraction.status, "updated_at": now})
            return application_id, False

        if not advances:
            # The row already reflects a later email, which stays its source. An
            # earlier one can only fill in what is missing and correct the date.
            patch = {}
            if extraction.job_title and not existing.get("job_title"):
                patch["job_title"] = extraction.job_title
            if application_date and (
                not existing.get("application_date")
                or (extraction.status == "applied" and application_date < existing["application_date"])
            ):
                patch["application_date"] = application_date
            if patch:
                _update_cached(db, existing, {**patch, "updated_at": now})
            return application_id, False

        update_row = {**row, "updated_at": now}
        # The application date marks when they applied; a later status email
        # must not shift it forward.
        if existing.get("application_date"):
            update_row.pop("application_date")
        # Don't erase a known company or role because a follow-up email omitted it.
        if not extraction.company:
            update_row.pop("company")
        if not extraction.job_title:
            update_row.pop("job_title")

        interview = _interview_fields(extraction)
        new_type, old_type = interview.get("interview_type"), existing.get("interview_type")
        if new_type and old_type and new_type != old_type:
            # A new step: the last step's platform, deadline and prep tips don't apply.
            update_row.update(
                assessment_platform=None,
                interview_deadline=None,
                interview_prep=None,
                interview_prep_generated_at=None,
            )
        update_row.update(interview)
        _update_cached(db, existing, update_row)
        return application_id, False

    row.update(_interview_fields(extraction))
    inserted = db.table("applications").insert(row).execute().data[0]
    rows.append(inserted)
    return inserted["id"], True


_DONATED_FIELDS = ("job_title", "interview_type", "assessment_platform", "interview_deadline", "team")


def _merge_duplicate_applications(db: Any, user_id: str) -> int:
    """Collapse rows that describe the same application into one. Duplicates can
    predate the current matching rules, so this runs on every sync (idempotent --
    once merged, there is nothing left to match). No AI here: only rows the
    deterministic rules agree on are merged.

    A row whose role is too vague to place -- it matches two rows that are
    different applications (e.g. "Software Engineer Intern - Redmond" vs two
    distinct Redmond postings) -- is left alone rather than guessed.

    Survivor: manually edited rows first, then most recently updated. It takes
    the furthest status in the group (a rejection beats an "applied" email that
    was processed later), fields it lacks, and the earliest application date.
    Donors' processed_emails links are re-pointed before deletion.
    Returns the number of rows removed.
    """
    rows = _load_applications(db, user_id)
    # Stable sort: manual edits float to the front, updated_at desc preserved within.
    rows.sort(key=lambda r: not r.get("manually_edited"))
    rows = [r for r in rows if is_known_company(r.get("company"))]

    def vaguer(a: dict, b: dict) -> bool:
        return title_within(a.get("job_title"), b.get("job_title"), a.get("company"), b.get("company"))

    ambiguous: set[str] = set()
    for row in rows:
        broader = [o for o in rows if o is not row and _rows_match(row, o) and vaguer(row, o)]
        if _has_conflict(broader):
            ambiguous.add(row["id"])

    groups: list[list[dict]] = []
    for row in rows:
        if row["id"] in ambiguous:
            continue
        hits = [g for g in groups if any(_rows_match(row, member) for member in g)]
        if len(hits) == 1:
            hits[0].append(row)
        else:
            groups.append([row])

    removed = 0
    for group in groups:
        if len(group) < 2:
            continue
        survivor, donors = group[0], group[1:]
        patch: dict = {}

        best = max(group, key=lambda r: _rank(r.get("status")))
        if _rank(best.get("status")) > _rank(survivor.get("status")) and (
            not survivor.get("manually_edited") or best.get("status") in OUTCOME_STATUSES
        ):
            patch["status"] = best["status"]

        for field in _DONATED_FIELDS:
            if not survivor.get(field):
                value = next((d[field] for d in donors if d.get(field)), None)
                if value:
                    patch[field] = value

        # The earliest email marks when they actually applied -- but never move a
        # date the user set by hand.
        dates = [r["application_date"] for r in group if r.get("application_date")]
        if dates and not survivor.get("manually_edited"):
            earliest = min(dates)
            if earliest != survivor.get("application_date"):
                patch["application_date"] = earliest

        if patch:
            db.table("applications").update(patch).eq("id", survivor["id"]).execute()

        for donor in donors:
            # processed_emails references the row by FK; re-point before deleting.
            db.table("processed_emails").update({"application_id": survivor["id"]}).eq(
                "user_id", user_id
            ).eq("application_id", donor["id"]).execute()
            db.table("applications").delete().eq("id", donor["id"]).execute()
            removed += 1

    return removed


# OpenAI calls are network-bound, so a small thread pool overlaps them. Kept
# modest to stay clear of per-minute rate limits; the client retries those on its own, and
# an email that still fails is picked up by the next sync.
LLM_CONCURRENCY = 16
_DB_IN_CHUNK = 100


def _processed_ids(db: Any, user_id: str, message_ids: list[str]) -> set[str]:
    """One query per 100 ids instead of one per message."""
    seen: set[str] = set()
    for i in range(0, len(message_ids), _DB_IN_CHUNK):
        chunk = message_ids[i : i + _DB_IN_CHUNK]
        result = (
            db.table("processed_emails")
            .select("gmail_message_id")
            .eq("user_id", user_id)
            .in_("gmail_message_id", chunk)
            .execute()
        )
        seen.update(r["gmail_message_id"] for r in (result.data or []) if result)
    return seen


def _mark_processed_bulk(db: Any, user_id: str, message_ids: list[str], classification: str) -> None:
    if not message_ids:
        return
    rows = [
        {"user_id": user_id, "gmail_message_id": m, "classification": classification}
        for m in message_ids
    ]
    for i in range(0, len(rows), 500):
        db.table("processed_emails").upsert(rows[i : i + 500]).execute()


def _safe_extract(summary: dict) -> Any:
    """One failed OpenAI call (timeout, rate limit) must not sink the whole sync.
    None means "try again next sync": the email is not marked processed."""
    try:
        return classify_and_extract(
            summary["subject"],
            summary["sender"],
            summary["body_text"],
            summary["sent_date"],
        )
    except Exception:
        logger.warning("Extraction failed for message %s; will retry", summary["id"], exc_info=True)
        return None


def _process_message_ids(
    db: Any, user: dict, refresh_token: str, message_ids: list[str], persist: bool = True
) -> dict[str, int]:
    """With persist=False nothing is read from or written to the database: every
    message is treated as unseen and no rows change. Used to measure a full sync
    on an account that has already been synced.

    Network work is batched: one "already processed?" query per 100 ids, Gmail
    fetches 20 per HTTP round trip on a single login, OpenAI calls run
    LLM_CONCURRENCY at a time. Results are still applied oldest-first, one at a
    time, so the newest email decides an application's status.
    """
    # scanned = skipped + deferred + fetch_failed + heuristic_filtered + llm_calls, and
    # llm_calls = llm_rejected + llm_errors + job_emails. The extra counters exist
    # so the cost saving of the keyword pre-filter can be measured, not guessed.
    stats = {
        "scanned": len(message_ids),
        "skipped": 0,
        "deferred": 0,
        "fetch_failed": 0,
        "heuristic_filtered": 0,
        "llm_calls": 0,
        "llm_rejected": 0,
        "llm_errors": 0,
        "job_emails": 0,
        "rejections": 0,
        "new_applications": 0,
        "updated_applications": 0,
    }
    user_id = user["id"]

    seen = _processed_ids(db, user_id, message_ids) if persist else set()
    new_ids = [m for m in dict.fromkeys(message_ids) if m not in seen]
    stats["skipped"] = len(message_ids) - len(new_ids)
    # Newest first, so the budget goes to the most recent mail.
    stats["deferred"] = max(0, len(new_ids) - MAX_NEW_MESSAGES_PER_SYNC)
    new_ids = new_ids[:MAX_NEW_MESSAGES_PER_SYNC]

    summaries = gmail_client.get_message_summaries(refresh_token, new_ids)
    # Not marked processed, so the next sync retries them.
    stats["fetch_failed"] = len(new_ids) - len(summaries)

    candidates: list[dict] = []
    filtered_out: list[str] = []
    for message_id in new_ids:
        summary = summaries.get(message_id)
        if summary is None:
            continue
        if heuristics.is_candidate_email(summary["subject"], summary["sender"]):
            candidates.append(summary)
        else:
            filtered_out.append(message_id)
    stats["heuristic_filtered"] = len(filtered_out)
    if persist:
        _mark_processed_bulk(db, user_id, filtered_out, "not_job_application")

    # Gmail lists newest-first. Apply oldest-first instead, so when several emails
    # concern the same application the most recent one lands last and its status
    # is what the row ends up with.
    candidates.sort(key=lambda s: int(s.get("internal_date") or 0))

    with ThreadPoolExecutor(max_workers=LLM_CONCURRENCY) as pool:
        extractions = list(pool.map(_safe_extract, candidates))  # map keeps input order
    stats["llm_calls"] = len(candidates)

    # Loaded once, after the slow network work, instead of once per email.
    applications = _load_applications(db, user_id) if persist else []
    rejected: list[str] = []
    for summary, extraction in zip(candidates, extractions):
        if extraction is None:
            stats["llm_errors"] += 1
            continue
        if not extraction.is_job_application_email:
            rejected.append(summary["id"])
            continue

        stats["job_emails"] += 1
        if extraction.status == "rejected":
            stats["rejections"] += 1
        if not persist:
            continue

        application_id, was_new = _upsert_application(db, user_id, applications, summary, extraction)
        _mark_processed(db, user_id, summary["id"], "job_application", application_id)

        if was_new:
            stats["new_applications"] += 1
        else:
            stats["updated_applications"] += 1

    stats["llm_rejected"] = len(rejected)
    if persist:
        _mark_processed_bulk(db, user_id, rejected, "not_job_application")

    return stats


def run_manual_sync(user: dict) -> dict[str, Any]:
    """Raises SyncInProgressError if this user's previous sync hasn't finished: two
    overlapping runs would classify, and pay for, the same emails twice."""
    with _syncing_lock:
        if user["id"] in _syncing_users:
            raise SyncInProgressError
        _syncing_users.add(user["id"])
    try:
        return _run_manual_sync(user)
    finally:
        with _syncing_lock:
            _syncing_users.discard(user["id"])


def _run_manual_sync(user: dict) -> dict[str, Any]:
    started = time.perf_counter()
    db = get_db()
    refresh_token = decrypt_token(user["google_refresh_token_encrypted"])

    # Read before listing, so mail that arrives during the sync isn't skipped next time.
    current_history_id = gmail_client.get_current_history_id(refresh_token)
    message_ids = gmail_client.list_candidate_message_ids(
        refresh_token, MANUAL_SYNC_QUERY, MAX_LISTED_MESSAGES
    )
    stats: dict[str, Any] = _process_message_ids(db, user, refresh_token, message_ids)
    stats["gmail_matched"] = len(message_ids)
    stats["merged_duplicates"] = _merge_duplicate_applications(db, user["id"])

    db.table("sync_state").upsert(
        {
            "user_id": user["id"],
            "last_history_id": current_history_id,
            "last_manual_sync_at": datetime.now(timezone.utc).isoformat(),
        }
    ).execute()

    stats["duration_seconds"] = round(time.perf_counter() - started, 2)
    return stats


def measure_full_sync(user: dict) -> dict[str, Any]:
    """Dry run of a manual sync over the whole 90-day window: same Gmail query,
    keyword filter and OpenAI calls, but no database reads or writes. Timing
    therefore excludes DB round trips."""
    started = time.perf_counter()
    refresh_token = decrypt_token(user["google_refresh_token_encrypted"])
    message_ids = gmail_client.list_candidate_message_ids(
        refresh_token, MANUAL_SYNC_QUERY, MAX_LISTED_MESSAGES
    )
    stats: dict[str, Any] = _process_message_ids(
        None, user, refresh_token, message_ids, persist=False
    )
    stats["gmail_matched"] = len(message_ids)
    stats["mailbox_90d"] = gmail_client.count_messages(
        refresh_token, MANUAL_SYNC_WINDOW
    )
    stats["duration_seconds"] = round(time.perf_counter() - started, 2)
    return stats


def run_webhook_sync(user: dict, start_history_id: str) -> dict[str, int]:
    db = get_db()
    refresh_token = decrypt_token(user["google_refresh_token_encrypted"])

    # Read before listing, so mail that arrives during the sync isn't skipped next time.
    current_history_id = gmail_client.get_current_history_id(refresh_token)
    message_ids = gmail_client.history_list(refresh_token, start_history_id)
    stats = _process_message_ids(db, user, refresh_token, message_ids)
    stats["merged_duplicates"] = _merge_duplicate_applications(db, user["id"])

    db.table("sync_state").upsert(
        {"user_id": user["id"], "last_history_id": current_history_id}
    ).execute()

    return stats
