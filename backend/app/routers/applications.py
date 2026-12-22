import logging
import re
from collections import Counter
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from google.auth.exceptions import RefreshError
from postgrest.exceptions import APIError

from app.auth.deps import get_current_user
from app.db import get_db
from app.models.schemas import (
    ApplicationOut,
    ApplicationStatus,
    ApplicationUpdate,
    PaginatedApplications,
)
from app.services import gmail_client
from app.services.crypto import decrypt_token
from app.services.interview_prep import generate_interview_prep

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/applications", tags=["applications"])

SORTABLE_COLUMNS = {"company", "job_title", "application_date", "status", "created_at", "updated_at"}
_PAGE_OUT_OF_RANGE = "PGRST103"


def _search_filter(term: str) -> str:
    """PostgREST `or` filter for a case-insensitive substring match on company or title.

    A regex match rather than ilike because every character can then be escaped (ilike has
    no escape for `*`). The value is quoted, or a comma or parenthesis in the search
    ("Acme, Inc.") would be read as filter syntax.
    """
    quoted = re.escape(term).replace("\\", "\\\\").replace('"', '\\"')
    return f'company.imatch."{quoted}",job_title.imatch."{quoted}"'


def _get_owned_application(db, application_id: UUID, user_id: str) -> dict:
    result = (
        db.table("applications")
        .select("*")
        .eq("id", str(application_id))
        .eq("user_id", user_id)
        .maybe_single()
        .execute()
    )
    if not result or not result.data:
        raise HTTPException(status_code=404, detail="Application not found")
    return result.data


def _update_owned_application(db, application_id: UUID, user_id: str, patch: dict) -> ApplicationOut:
    result = (
        db.table("applications")
        .update(patch)
        .eq("id", str(application_id))
        .eq("user_id", user_id)
        .execute()
    )
    if not result.data:  # deleted since it was read
        raise HTTPException(status_code=404, detail="Application not found")
    return ApplicationOut(**result.data[0])


@router.get("", response_model=PaginatedApplications)
def list_applications(
    search: str | None = None,
    status: ApplicationStatus | None = None,
    sort: str = "-updated_at",
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
) -> PaginatedApplications:
    db = get_db()
    q = db.table("applications").select("*", count="exact").eq("user_id", current_user["id"])

    if search:
        q = q.or_(_search_filter(search))

    if status:
        q = q.eq("status", status)

    descending = sort.startswith("-")
    sort_column = sort[1:] if descending else sort
    if sort_column not in SORTABLE_COLUMNS:
        sort_column, descending = "updated_at", True
    # nullsfirst=False keeps rows with no date at the bottom for descending date
    # sorts (Postgres would otherwise put NULLs first).
    # Many rows share a date or status; without the id tiebreaker their order can change
    # between pages, repeating some rows and dropping others.
    q = q.order(sort_column, desc=descending, nullsfirst=False).order("id")

    start = (page - 1) * page_size
    try:
        result = q.range(start, start + page_size - 1).execute()
    except APIError as exc:
        if exc.code != _PAGE_OUT_OF_RANGE:
            raise
        # The list shrank under the client. Report the real total so it can step back.
        total = q.range(0, 0).execute().count or 0
        return PaginatedApplications(items=[], total=total, page=page, page_size=page_size)
    return PaginatedApplications(items=result.data, total=result.count or 0, page=page, page_size=page_size)


# Declared before /{application_id} so "stats" isn't parsed as an id.
@router.get("/stats")
def application_stats(current_user: dict = Depends(get_current_user)) -> dict[str, int]:
    db = get_db()
    # shortcut: PostgREST caps a select at 1000 rows by default, so counts undercount
    # past 1000 applications; switch to a SQL group-by RPC if that ever happens.
    result = db.table("applications").select("status").eq("user_id", current_user["id"]).execute()
    return dict(Counter(row["status"] for row in result.data or []))


@router.get("/{application_id}", response_model=ApplicationOut)
def get_application(
    application_id: UUID, current_user: dict = Depends(get_current_user)
) -> ApplicationOut:
    return ApplicationOut(**_get_owned_application(get_db(), application_id, current_user["id"]))


@router.patch("/{application_id}", response_model=ApplicationOut)
def update_application(
    application_id: UUID,
    payload: ApplicationUpdate,
    current_user: dict = Depends(get_current_user),
) -> ApplicationOut:
    db = get_db()
    changes = payload.model_dump(mode="json", exclude_unset=True)
    if not changes:
        return ApplicationOut(**_get_owned_application(db, application_id, current_user["id"]))

    # A manual correction is authoritative -- future syncs won't overwrite it (see
    # sync_pipeline._upsert_application).
    changes["manually_edited"] = True
    changes["updated_at"] = datetime.now(timezone.utc).isoformat()
    return _update_owned_application(db, application_id, current_user["id"], changes)


@router.post("/{application_id}/interview-prep", response_model=ApplicationOut)
def interview_prep(
    application_id: UUID,
    regenerate: bool = False,
    current_user: dict = Depends(get_current_user),
) -> ApplicationOut:
    db = get_db()
    application = _get_owned_application(db, application_id, current_user["id"])
    if application.get("interview_prep") and not regenerate:
        return ApplicationOut(**application)

    try:
        token = decrypt_token(current_user["google_refresh_token_encrypted"])
        email = gmail_client.get_message_summary(token, application["source_email_id"])
    except RefreshError:
        raise  # main.py asks the user to sign in again
    except Exception:
        # e.g. the email was deleted; fall back to the stored snippet
        logger.warning("Couldn't read the source email for prep tips", exc_info=True)
        email = None

    try:
        prep = generate_interview_prep(application, email)
    except Exception:
        logger.exception("Prep tip generation failed")
        raise HTTPException(status_code=502, detail="Couldn't generate prep tips. Try again.")

    update = {
        "interview_prep": prep.model_dump(
            mode="json", include={"what_to_expect", "prep_steps", "practice_topics", "day_of_tips"}
        ),
        "interview_prep_generated_at": datetime.now(timezone.utc).isoformat(),
    }
    # Fill interview details the row is missing (rows from before interview
    # extraction existed), but never override what sync or the user set.
    if not application.get("manually_edited"):
        if not application.get("interview_type"):
            update["interview_type"] = prep.interview_type
        if not application.get("assessment_platform") and prep.assessment_platform:
            update["assessment_platform"] = prep.assessment_platform
        if not application.get("interview_deadline") and prep.interview_deadline:
            update["interview_deadline"] = prep.interview_deadline.isoformat()

    return _update_owned_application(db, application_id, current_user["id"], update)


@router.delete("/{application_id}", status_code=204)
def delete_application(application_id: UUID, current_user: dict = Depends(get_current_user)) -> Response:
    db = get_db()
    # processed_emails rows keep their idempotency record but drop the FK link,
    # otherwise the delete below violates the foreign-key constraint.
    db.table("processed_emails").update({"application_id": None}).eq(
        "user_id", current_user["id"]
    ).eq("application_id", str(application_id)).execute()
    db.table("applications").delete().eq("id", str(application_id)).eq("user_id", current_user["id"]).execute()
    return Response(status_code=204)
