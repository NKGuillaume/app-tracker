from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, StringConstraints, field_validator

from app.models.extraction import InterviewType

ApplicationStatus = Literal["applied", "interview", "offer", "rejected", "withdrawn", "unknown"]


class UserOut(BaseModel):
    id: str
    email: str
    name: str | None = None
    avatar_url: str | None = None


class ApplicationOut(BaseModel):
    id: str
    company: str
    job_title: str | None = None
    application_date: date | None = None
    status: ApplicationStatus
    gmail_thread_id: str
    raw_snippet: str | None = None
    confidence: float | None = None
    manually_edited: bool
    created_at: datetime
    updated_at: datetime
    interview_type: InterviewType | None = None
    assessment_platform: str | None = None
    interview_deadline: date | None = None
    team: str | None = None
    interview_prep: dict[str, Any] | None = None
    interview_prep_generated_at: datetime | None = None


class ApplicationUpdate(BaseModel):
    company: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)] | None = None
    job_title: str | None = None
    application_date: date | None = None
    status: ApplicationStatus | None = None
    interview_type: InterviewType | None = None
    assessment_platform: str | None = None
    interview_deadline: date | None = None
    team: str | None = None

    @field_validator("company", "status")
    @classmethod
    def not_null(cls, value: str | None) -> str:
        # Fields may be omitted, but these two columns can't be cleared.
        if value is None:
            raise ValueError("cannot be null")
        return value


class PaginatedApplications(BaseModel):
    items: list[ApplicationOut]
    total: int
    page: int
    page_size: int
