import os

# Set before app.config is imported. Real environment variables beat backend/.env, so
# tests can never reach the real Supabase, Google or OpenAI accounts.
os.environ.update(
    GOOGLE_CLIENT_ID="test",
    GOOGLE_CLIENT_SECRET="test",
    GOOGLE_REDIRECT_URI="http://localhost:8000/auth/callback",
    SUPABASE_URL="http://supabase.invalid",
    SUPABASE_SERVICE_ROLE_KEY="test",
    OPENAI_API_KEY="test",
    SESSION_SECRET_KEY="test-secret-test-secret-test-secret",
    TOKEN_ENCRYPTION_KEY="MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=",
    FRONTEND_ORIGIN="http://frontend.test",
    ENVIRONMENT="development",
)

from types import SimpleNamespace

import pytest

PRIMARY_KEYS = {
    "applications": ("id",),
    "processed_emails": ("user_id", "gmail_message_id"),
    "sync_state": ("user_id",),
    "users": ("id",),
}


class FakeQuery:
    """The slice of the supabase-py query builder the sync pipeline uses."""

    def __init__(self, rows: list[dict], key: tuple[str, ...]):
        self._rows, self._key = rows, key
        self._filters, self._order = [], None
        self._action, self._payload, self._single = "select", None, False

    def select(self, *_args, **_kwargs):
        return self

    def insert(self, row):
        self._action, self._payload = "insert", row
        return self

    def upsert(self, rows):
        self._action, self._payload = "upsert", rows if isinstance(rows, list) else [rows]
        return self

    def update(self, patch):
        self._action, self._payload = "update", patch
        return self

    def delete(self):
        self._action = "delete"
        return self

    def eq(self, column, value):
        self._filters.append(lambda r: r.get(column) == value)
        return self

    def in_(self, column, values):
        self._filters.append(lambda r: r.get(column) in values)
        return self

    def order(self, column, desc=False, **_kwargs):
        self._order = (column, desc)
        return self

    def maybe_single(self):
        self._single = True
        return self

    def execute(self):
        if self._action == "insert":
            defaults = {"id": f"row-{len(self._rows) + 1}", "updated_at": "2026-01-01"}
            row = {**defaults, "manually_edited": False, **self._payload}
            self._rows.append(row)
            return SimpleNamespace(data=[dict(row)])
        if self._action == "upsert":
            for new in self._payload:
                same = [r for r in self._rows if all(r[k] == new[k] for k in self._key)]
                same[0].update(new) if same else self._rows.append(dict(new))
            return SimpleNamespace(data=self._payload)

        hits = [r for r in self._rows if all(f(r) for f in self._filters)]
        if self._action == "update":
            for row in hits:
                row.update(self._payload)
        if self._action == "delete":
            self._rows[:] = [r for r in self._rows if r not in hits]
        if self._order:
            column, desc = self._order
            hits.sort(key=lambda r: r.get(column) or "", reverse=desc)
        data = [dict(r) for r in hits]
        return SimpleNamespace(data=(data[0] if data else None) if self._single else data)


class FakeDb:
    def __init__(self):
        self.tables = {name: [] for name in PRIMARY_KEYS}

    def table(self, name):
        return FakeQuery(self.tables[name], PRIMARY_KEYS[name])


@pytest.fixture
def db():
    return FakeDb()
