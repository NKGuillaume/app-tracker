import threading
from datetime import date

import pytest

from app.models.extraction import EmailExtraction
from app.services import sync_pipeline
from app.services.crypto import encrypt_token

USER = {"id": "u1", "google_refresh_token_encrypted": encrypt_token("token")}


@pytest.fixture
def inbox(monkeypatch, db):
    """Call with [(message_id, sent_date, extraction fields), ...] to run a sync over them.
    A thread id defaults to the message id; extraction None simulates an OpenAI failure."""

    def run(*emails, **overrides):
        summaries = {
            mid: {
                "id": mid,
                "thread_id": (fields or {}).get("thread", mid),
                "subject": "Your application",
                "sender": "careers@acme.com",
                "snippet": f"snippet {mid}",
                "body_text": mid,
                "internal_date": sent.replace("-", ""),
                "sent_date": sent,
            }
            for mid, sent, fields in emails
        }
        results = {mid: fields for mid, _sent, fields in emails}

        def extract(_subject, _sender, body, _sent):
            if results[body] is None:
                raise TimeoutError
            fields = {k: v for k, v in results[body].items() if k != "thread"}
            return EmailExtraction(
                **{"is_job_application_email": True, "confidence": 0.9, "company": "Acme", **fields}
            )

        gmail = sync_pipeline.gmail_client
        monkeypatch.setattr(sync_pipeline, "get_db", lambda: db)
        monkeypatch.setattr(sync_pipeline, "classify_and_extract", extract)
        monkeypatch.setattr(sync_pipeline, "match_application", lambda *_: None)
        monkeypatch.setattr(gmail, "get_current_history_id", lambda _t: "1")
        monkeypatch.setattr(gmail, "list_candidate_message_ids", lambda *_: list(summaries))
        monkeypatch.setattr(
            gmail, "get_message_summaries", lambda _t, ids: {i: summaries[i] for i in ids}
        )
        return sync_pipeline.run_manual_sync(USER)

    return run


def test_confirmation_then_rejection_is_one_rejected_application(inbox, db):
    inbox(
        ("m2", "2026-11-20", {"status": "rejected", "company": "Acme, Inc."}),
        ("m1", "2026-11-01", {"status": "applied", "job_title": "Data Engineer"}),
    )
    [row] = db.tables["applications"]
    assert (row["status"], row["job_title"], row["application_date"]) == (
        "rejected", "Data Engineer", "2026-11-01",
    )


def test_second_sync_skips_processed_emails(inbox):
    email = ("m1", "2026-11-01", {"status": "applied"})
    assert inbox(email)["new_applications"] == 1
    again = inbox(email)
    assert (again["skipped"], again["llm_calls"], again["new_applications"]) == (1, 0, 0)


def test_failed_extraction_is_retried_next_sync(inbox, db):
    assert inbox(("m1", "2026-11-01", None))["llm_errors"] == 1
    assert db.tables["processed_emails"] == []
    assert inbox(("m1", "2026-11-01", {"status": "applied"}))["new_applications"] == 1


def test_late_arriving_confirmation_fills_gaps_but_keeps_the_newer_email(inbox, db):
    inbox(("invite", "2026-11-20", {"status": "interview", "interview_type": "phone_screen"}))
    inbox(("confirm", "2026-11-01", {"status": "applied", "job_title": "Data Engineer"}))
    [row] = db.tables["applications"]
    assert row["status"] == "interview"
    assert row["source_email_id"] == "invite"  # prep tips are generated from this email
    assert row["raw_snippet"] == "snippet invite"
    assert (row["job_title"], row["application_date"]) == ("Data Engineer", "2026-11-01")


def test_follow_up_without_a_company_keeps_the_known_one(inbox, db):
    inbox(("m1", "2026-11-01", {"status": "applied", "thread": "t"}))
    inbox(("m2", "2026-11-05", {"status": "rejected", "company": None, "thread": "t"}))
    [row] = db.tables["applications"]
    assert (row["company"], row["status"]) == ("Acme", "rejected")


def test_next_interview_step_drops_the_previous_steps_details(inbox, db):
    inbox((
        "oa", "2026-11-01",
        {"status": "interview", "interview_type": "online_assessment",
         "assessment_platform": "HackerRank", "interview_deadline": date(2026, 11, 8)},
    ))
    db.tables["applications"][0]["interview_prep"] = {"what_to_expect": "a timed test"}
    inbox(("call", "2026-11-15", {"status": "interview", "interview_type": "phone_screen"}))
    [row] = db.tables["applications"]
    assert row["interview_type"] == "phone_screen"
    assert row["assessment_platform"] is row["interview_deadline"] is row["interview_prep"] is None


def test_manual_edit_survives_sync_except_for_a_final_outcome(inbox, db):
    inbox(("m1", "2026-11-01", {"status": "applied"}))
    db.tables["applications"][0].update(manually_edited=True, job_title="My title")
    inbox(("m2", "2026-11-02", {"status": "interview", "job_title": "Title"}))
    assert db.tables["applications"][0]["status"] == "applied"
    inbox(("m3", "2026-11-03", {"status": "rejected"}))
    [row] = db.tables["applications"]
    assert (row["status"], row["job_title"]) == ("rejected", "My title")


def test_emails_over_the_limit_are_picked_up_next_sync(inbox, monkeypatch):
    monkeypatch.setattr(sync_pipeline, "MAX_NEW_MESSAGES_PER_SYNC", 1)
    emails = [
        ("new", "2026-11-02", {"status": "applied", "company": "Globex"}),
        ("old", "2026-11-01", {"status": "applied", "company": "Initech"}),
    ]
    first = inbox(*emails)
    assert (first["new_applications"], first["deferred"]) == (1, 1)
    second = inbox(*emails)
    assert (second["new_applications"], second["deferred"]) == (1, 0)


def test_overlapping_sync_is_refused_and_the_lock_is_released(monkeypatch):
    started, finish = threading.Event(), threading.Event()

    def slow(_user):
        started.set()
        finish.wait(5)

    monkeypatch.setattr(sync_pipeline, "_run_manual_sync", slow)
    first = threading.Thread(target=sync_pipeline.run_manual_sync, args=(USER,))
    first.start()
    started.wait(5)
    with pytest.raises(sync_pipeline.SyncInProgressError):
        sync_pipeline.run_manual_sync(USER)
    finish.set()
    first.join()
    sync_pipeline.run_manual_sync(USER)


def _count_reads(monkeypatch):
    reads, load = [], sync_pipeline._load_applications
    monkeypatch.setattr(
        sync_pipeline, "_load_applications", lambda *a: reads.append(1) or load(*a)
    )
    return reads


def test_applications_are_not_reloaded_for_every_email(inbox, monkeypatch):
    reads = _count_reads(monkeypatch)
    names = ["Globex", "Initech", "Hooli", "Umbrella", "Stark"]
    inbox(*[(n, "2026-11-01", {"status": "applied", "company": n}) for n in names])
    assert len(reads) == 2  # once to apply the emails, once to merge duplicates


@pytest.mark.parametrize("change", ["edited", "deleted"])
def test_a_change_made_while_a_sync_runs_is_respected(inbox, db, monkeypatch, change):
    inbox(("m1", "2026-11-01", {"status": "applied"}))
    load, table = sync_pipeline._load_applications, db.tables["applications"]
    calls = []

    def load_then_user_acts(*args):
        rows = load(*args)
        if not calls:
            table[0].update(manually_edited=True, job_title="Mine") if change == "edited" else table.clear()
        calls.append(1)
        return rows

    monkeypatch.setattr(sync_pipeline, "_load_applications", load_then_user_acts)
    inbox(("m2", "2026-11-02", {"status": "interview"}))
    [row] = table
    expected = ("Mine", "applied") if change == "edited" else (None, "interview")
    assert (row["job_title"], row["status"]) == expected
