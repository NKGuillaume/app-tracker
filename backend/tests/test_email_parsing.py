import base64

import pytest

from app.services.gmail_client import _summarize
from app.services.heuristics import is_candidate_email
from app.services.matching import same_application


def _part(mime: str, text: str) -> dict:
    return {"mimeType": mime, "body": {"data": base64.urlsafe_b64encode(text.encode()).decode()}}


def _body(payload: dict) -> str:
    message = {"id": "1", "threadId": "1", "internalDate": "1797000000000", "payload": payload}
    return _summarize(message)["body_text"]


HTML = (
    "<html><head><style>" + ".x{color:red}" * 500 + "</style></head><body><script>track()</script>"
    "<h1>Thank&nbsp;you</h1><p>We received your <b>application</b> to Acme &amp; Co</p></body></html>"
)


def test_html_only_email_yields_its_visible_text():
    assert _body(_part("text/html", HTML)) == "Thank you\nWe received your application to Acme & Co"


def test_unclosed_head_does_not_hide_the_body():
    assert _body(_part("text/html", "<head><title>x</title><body>Hello</body>")) == "Hello"


def test_plain_text_part_wins_over_html():
    parts = [_part("text/html", HTML), _part("text/plain", "plain version")]
    assert _body({"mimeType": "multipart/alternative", "parts": parts}) == "plain version"


def test_nested_html_part_is_converted():
    inner = {"mimeType": "multipart/related", "parts": [_part("text/html", "<p>Hi</p>")]}
    assert _body({"mimeType": "multipart/mixed", "parts": [inner]}) == "Hi"


@pytest.mark.parametrize(
    ("subject", "sender", "expected"),
    [
        ("Update", "Acme <no-reply@greenhouse.io>", True),
        ("Update", "no-reply@hire.lever.co", True),
        ("Update", "hello@clever.com", False),  # contains "lever.co"
        ("Thank you for applying", "hr@acme.com", True),
        ("Data Engineer at Acme just posted", "careers@acme.com", False),
        ("Lunch?", "friend@example.com", False),
    ],
)
def test_candidate_filter(subject, sender, expected):
    assert is_candidate_email(subject, sender) is expected


@pytest.mark.parametrize(
    ("a", "b", "expected"),
    [
        (("Humana, Inc.", "Data Analyst"), ("Humana", "Data Analyst Intern 2027"), True),
        (("JPMorganChase", None), ("JPMorgan Chase", "Analyst"), True),
        (("Acme", "Cyber Security Analyst"), ("Acme", "Production Support Analyst"), False),
        (("Unknown", "Analyst"), ("Unknown", "Analyst"), False),
    ],
)
def test_same_application(a, b, expected):
    assert same_application(*a, *b) is expected
