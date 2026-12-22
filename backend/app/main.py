from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from google.auth.exceptions import RefreshError

from app.config import settings
from app.routers import applications, auth, sync

app = FastAPI(title="Application Tracker API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(sync.router)
app.include_router(applications.router)


@app.exception_handler(RefreshError)
def gmail_access_expired(_request: Request, _exc: RefreshError) -> JSONResponse:
    """Google rejected the stored refresh token (revoked or expired). Only signing in
    again fixes that, so tell the user instead of returning a generic 500."""
    return JSONResponse(
        status_code=409,
        content={"detail": "Your Gmail access expired. Log out and sign in again to reconnect it."},
    )


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
