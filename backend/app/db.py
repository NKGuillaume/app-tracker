from functools import lru_cache

import httpx
from supabase import Client, ClientOptions, create_client

from app.config import settings


@lru_cache
def get_db() -> Client:
    """Service-role Supabase client. Backend-only — bypasses RLS, never expose this key."""
    # Request threads share this client. supabase-py defaults to HTTP/2, which multiplexes
    # every thread over one connection; a plain HTTP/1.1 pool is safe to share.
    options = ClientOptions(httpx_client=httpx.Client(timeout=30, follow_redirects=True))
    return create_client(settings.supabase_url, settings.supabase_service_role_key, options)
