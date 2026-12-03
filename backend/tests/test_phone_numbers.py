"""Phone numbers out of what an AI model reads (docs/02 §3.6), by shape rather than by example: every format below,
two at a time with every joiner, beside every date shape (Abdul's review on #175: numbers joined by "-" or ".", and
the tail of a second bracketed number, got through)."""
import itertools
import re

import pytest

from backend.phone_numbers import phone_spans, replace_phones

pytestmark = pytest.mark.no_db

PHONES = [
    "4155550199", "415-555-0199", "(415) 555-0199", "415.555.0199", "415 555 0199", "+1 415 555 0199",
    "+1-415-555-0199", "+1 (415) 555-0199", "1-415-555-0199", "+91 98765 43210", "+919876543210", "098765 43210",
    "+44 20 7946 0958", "+44 (0)20 7946 0958", "+971 50 123 4567",
]
JOINERS = [" ", "-", ".", "", " / ", ", ", "; ", "\n", " or ", " (alt) "]
DAYS = ["2026-11-01", "01.12.2026", "12/01/2026", "2018-2020", "06.2018"]
# Seven digits or more with only phone separators between them: what must never reach the model.
LEAK = re.compile(r"\d(?:[\s().+-]*\d){6,}")


def _redacted(text: str) -> str:
    return replace_phones(text, lambda value: "[phone]")


@pytest.mark.parametrize("first,second", list(itertools.product(PHONES, PHONES[::4])))
@pytest.mark.parametrize("joiner", JOINERS)
def test_two_numbers_however_joined_both_go(first, second, joiner):
    out = _redacted(f"Call {first}{joiner}{second} today")
    assert not re.search(r"\d", out), out          # not one digit of either number, however they meet
    assert out.startswith("Call ") and out.endswith(" today") and "(" not in out.replace("(alt)", ""), out


@pytest.mark.parametrize("phone", PHONES)
@pytest.mark.parametrize("day", DAYS)
def test_a_number_beside_a_date_goes_and_the_date_stays(phone, day):
    for text in (f"Call {phone} {day}", f"{day} {phone}", f"On {day}, call {phone}."):
        out = _redacted(text)
        assert day in out and not LEAK.search(out.replace(day, "")), out


@pytest.mark.parametrize("text", [
    "Spend for 2025-2026 by firm", "We spent $1,234.56 on 12 candidates", "v3 of preset 2", "FIRM-123456 and FIRM-0A1B2C",
    "id 123e4567-e89b-12d3-a456-426614174000", "Between 2026-11-01 and 2026-11-30", "From 01.12.2026 to 12/31/2026",
    "Plan limits 25 30 40", "Ticket 1234 5678", "Infosys 2018-2020 2020-2022", "Wipro 06.2018 - 08.2020 (2 years)",
    "TCS 2016 - 2018, 2019 - 2021",
])
def test_what_is_not_a_phone_stays(text):
    assert _redacted(text) == text and phone_spans(text) == []


@pytest.mark.parametrize("text", ["Card 4111111111111111", "Code 41555501996505550123", "x4155550199ext",
                                  "Call (415) 555-01994155550199"])
def test_a_long_digit_run_goes_whole(text):
    assert not LEAK.search(_redacted(text))


def test_each_phone_is_one_span_with_its_brackets():
    text = "Call (415) 555-0199 (650) 555-0123 or +91 98765 43210"
    assert [text[a:b] for a, b in phone_spans(text)] == ["(415) 555-0199", "(650) 555-0123", "+91 98765 43210"]


def test_digits_that_cant_join_a_phone_and_an_id_stay():
    assert _redacted("Call 4155550199 for 12 days, +1 415 555 0199 12") == "Call [phone] for 12 days, [phone]"
    text = "Candidate 3fa85f64-5717-4562-b3fc-2c963f66afa6 called 12345678-1234-5678-1234-567812345678"
    assert _redacted(text) == text
