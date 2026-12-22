import logging
import secrets

from fastapi import APIRouter, Cookie, Depends, Response
from fastapi.responses import RedirectResponse

from app.auth import google_oauth
from app.auth.deps import SESSION_COOKIE_NAME, get_current_user
from app.auth.session import SESSION_EXPIRE_DAYS, create_session_token
from app.config import settings
from app.db import get_db
from app.models.schemas import UserOut
from app.services.crypto import encrypt_token

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

STATE_COOKIE_NAME = "oauth_state"
CODE_VERIFIER_COOKIE_NAME = "oauth_code_verifier"


def _set_cookie(response: Response, name: str, value: str, max_age: int) -> None:
    response.set_cookie(
        name,
        value,
        httponly=True,
        secure=settings.cookies_secure,
        samesite="lax",
        max_age=max_age,
    )


def _login_failed(reason: str) -> RedirectResponse:
    """The browser lands on /callback directly, so errors go back to the login page
    (which has a message per reason) rather than out as raw JSON."""
    return RedirectResponse(f"{settings.frontend_origin}/?auth_error={reason}")


@router.get("/login")
def login() -> RedirectResponse:
    state = google_oauth.generate_state()
    code_verifier = google_oauth.generate_code_verifier()
    auth_url = google_oauth.get_authorization_url(state, code_verifier)

    response = RedirectResponse(auth_url)
    _set_cookie(response, STATE_COOKIE_NAME, state, max_age=600)
    _set_cookie(response, CODE_VERIFIER_COOKIE_NAME, code_verifier, max_age=600)
    return response


@router.get("/callback")
def callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    oauth_state: str | None = Cookie(default=None, alias=STATE_COOKIE_NAME),
    oauth_code_verifier: str | None = Cookie(default=None, alias=CODE_VERIFIER_COOKIE_NAME),
) -> RedirectResponse:
    if error:
        return _login_failed("cancelled" if error == "access_denied" else "failed")
    if not (code and state and oauth_state and oauth_code_verifier) or not secrets.compare_digest(
        oauth_state.encode(), state.encode()
    ):
        return _login_failed("expired")

    try:
        credentials = google_oauth.exchange_code_for_tokens(code, oauth_code_verifier)
        claims = google_oauth.verify_id_token(credentials)
    except Warning:
        # oauthlib raises a Warning when the granted scopes differ from those requested,
        # i.e. the user unticked Gmail on Google's consent screen.
        return _login_failed("gmail_access")
    except Exception:
        logger.exception("Google sign-in failed")
        return _login_failed("failed")

    google_sub = claims["sub"]
    email = claims["email"]

    db = get_db()
    existing = db.table("users").select("*").eq("google_sub", google_sub).maybe_single().execute()

    user_data = {
        "google_sub": google_sub,
        "email": email,
        "name": claims.get("name"),
        "avatar_url": claims.get("picture"),
    }
    # Google only issues a refresh_token on first consent (or a forced re-consent via
    # prompt=consent, which /auth/login always sets) — never overwrite a previously
    # stored token with nothing on a call that didn't return one.
    if credentials.refresh_token:
        user_data["google_refresh_token_encrypted"] = encrypt_token(credentials.refresh_token)
        user_data["google_token_scope"] = " ".join(credentials.scopes or [])

    if existing and existing.data:
        user_id = existing.data["id"]
        db.table("users").update(user_data).eq("id", user_id).execute()
    else:
        if "google_refresh_token_encrypted" not in user_data:
            logger.error("Google did not return a refresh token on first consent")
            return _login_failed("failed")
        inserted = db.table("users").insert(user_data).execute()
        user_id = inserted.data[0]["id"]

    session_token = create_session_token(user_id)

    response = RedirectResponse(f"{settings.frontend_origin}/auth/callback")
    response.delete_cookie(STATE_COOKIE_NAME)
    response.delete_cookie(CODE_VERIFIER_COOKIE_NAME)
    _set_cookie(response, SESSION_COOKIE_NAME, session_token, max_age=SESSION_EXPIRE_DAYS * 24 * 3600)
    return response


@router.post("/logout", status_code=204)
def logout() -> Response:
    response = Response(status_code=204)
    response.delete_cookie(SESSION_COOKIE_NAME)
    return response


@router.get("/me", response_model=UserOut)
def me(current_user: dict = Depends(get_current_user)) -> UserOut:
    return UserOut(**current_user)
