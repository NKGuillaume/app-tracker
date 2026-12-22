import pytest
from fastapi.testclient import TestClient
from google.auth.exceptions import RefreshError

from app.auth import google_oauth
from app.auth.deps import get_current_user
from app.main import app
from app.routers.applications import _search_filter
from app.services import sync_pipeline

APP_URL = "/applications/7b0c1f0e-6f0e-4f0e-8f0e-000000000001"


@pytest.fixture
def client():
    with TestClient(app, follow_redirects=False) as c:
        yield c


@pytest.fixture
def signed_in(client):
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1"}
    yield client
    app.dependency_overrides.clear()


@pytest.mark.parametrize("path", ["/applications", "/applications/stats", "/auth/me", "/sync/status"])
def test_requires_a_session(client, path):
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"Cookie": "session=forged"}).status_code == 401


@pytest.mark.parametrize("body", [{"company": None}, {"company": "  "}, {"status": None}, {"status": "x"}])
def test_rejects_edits_the_database_cannot_store(signed_in, body):
    assert signed_in.patch(APP_URL, json=body).status_code == 422


def test_malformed_id_and_unknown_status_are_client_errors(signed_in):
    assert signed_in.get("/applications/nope").status_code == 422
    assert signed_in.get("/applications?status=nope").status_code == 422


def test_search_term_cannot_break_out_of_the_filter():
    assert _search_filter("Acme, Inc.") == (
        'company.imatch."Acme,\\\\ Inc\\\\.",job_title.imatch."Acme,\\\\ Inc\\\\."'
    )
    assert '\\"' in _search_filter('a"b')


@pytest.mark.parametrize("error", [RefreshError("invalid_grant"), sync_pipeline.SyncInProgressError()])
def test_sync_problems_the_user_can_act_on_are_409(signed_in, monkeypatch, error):
    def fail(_user):
        raise error

    monkeypatch.setattr(sync_pipeline, "run_manual_sync", fail)
    response = signed_in.post("/sync/manual")
    assert response.status_code == 409
    assert response.json()["detail"]


def _callback(client, **params):
    cookies = {"Cookie": "oauth_state=good; oauth_code_verifier=v"}
    return client.get("/auth/callback", params=params, headers=cookies).headers["location"]


@pytest.mark.parametrize(
    ("params", "reason"),
    [
        ({"error": "access_denied", "state": "good"}, "cancelled"),
        ({"code": "c", "state": "forged"}, "expired"),
        ({}, "expired"),
    ],
)
def test_failed_sign_in_returns_to_the_login_page(client, params, reason):
    assert _callback(client, **params) == f"http://frontend.test/?auth_error={reason}"


@pytest.mark.parametrize(
    ("raised", "reason"), [(Warning("Scope has changed"), "gmail_access"), (ValueError(), "failed")]
)
def test_token_exchange_failure_returns_to_the_login_page(client, monkeypatch, raised, reason):
    def fail(*_args):
        raise raised

    monkeypatch.setattr(google_oauth, "exchange_code_for_tokens", fail)
    assert _callback(client, code="c", state="good").endswith(f"auth_error={reason}")
