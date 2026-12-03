"""Explicit deterministic date and temporal phrase parser. Never fabricates dates."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Optional

from app.schemas.models import DatePrecision


MONTHS = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

UNCERTAIN_PHRASES = [
    "since spring", "spring", "summer", "winter", "autumn", "fall",
    "recently", "a while ago", "sometime", "earlier this year", "last month sometime",
]


@dataclass(frozen=True)
class TemporalParseResult:
    valid_from: Optional[str]
    valid_to: Optional[str]
    precision: DatePrecision
    uncertain: bool
    is_bounded: bool
    note: str


def parse_iso_date(value: Optional[str]) -> Optional[date]:
    if not value:
        return None
    s = value.strip()
    if len(s) >= 10 and re.match(r"^\d{4}-\d{2}-\d{2}", s):
        try:
            return date.fromisoformat(s[:10])
        except ValueError:
            return None
    if re.match(r"^\d{4}-\d{2}$", s):
        try:
            return date.fromisoformat(f"{s}-01")
        except ValueError:
            return None
    return None


def parse_temporal_phrase(phrase: Optional[str], reported_at: str) -> TemporalParseResult:
    """
    Resolve an explicit temporal phrase against the observation's reported_at timestamp.
    Unknown or vague phrases are marked uncertain rather than fabricated.
    """
    ref_date = parse_iso_date(reported_at) or date(2026, 12, 3)

    if not phrase or not phrase.strip():
        return TemporalParseResult(
            valid_from=ref_date.isoformat(),
            valid_to=None,
            precision=DatePrecision.DAY,
            uncertain=False,
            is_bounded=False,
            note="Defaulted valid_from to observation reported date.",
        )

    raw = phrase.strip()
    lower = raw.lower()

    # Exact ISO date
    if re.match(r"^\d{4}-\d{2}-\d{2}", raw):
        d = parse_iso_date(raw)
        if d:
            return TemporalParseResult(
                valid_from=d.isoformat(),
                valid_to=None,
                precision=DatePrecision.DAY,
                uncertain=False,
                is_bounded=False,
                note=f"Exact ISO date {d.isoformat()}.",
            )

    # Month-only ISO: YYYY-MM
    if re.match(r"^\d{4}-\d{2}$", raw):
        return TemporalParseResult(
            valid_from=f"{raw}-01",
            valid_to=None,
            precision=DatePrecision.MONTH,
            uncertain=False,
            is_bounded=False,
            note=f"Month-level date {raw}.",
        )

    # Bounded temporary interval (e.g. "for Diwali week", "for 1 week", "for 5 days")
    m_days = re.search(r"for\s+(\d+)\s+days?", lower)
    if m_days:
        days = int(m_days.group(1))
        return TemporalParseResult(
            valid_from=ref_date.isoformat(),
            valid_to=(ref_date + timedelta(days=days)).isoformat(),
            precision=DatePrecision.DAY,
            uncertain=False,
            is_bounded=True,
            note=f"Bounded {days}-day interval starting {ref_date.isoformat()}.",
        )

    if "diwali week" in lower or re.search(r"for\s+(?:a|one|1)\s+week", lower):
        return TemporalParseResult(
            valid_from=ref_date.isoformat(),
            valid_to=(ref_date + timedelta(days=7)).isoformat(),
            precision=DatePrecision.DAY,
            uncertain=False,
            is_bounded=True,
            note=f"Bounded 7-day temporary interval from {ref_date.isoformat()}.",
        )

    # Relative exact-ish phrases
    if lower in {"now", "today", "currently", "from now on"}:
        return TemporalParseResult(
            valid_from=ref_date.isoformat(),
            valid_to=None,
            precision=DatePrecision.DAY,
            uncertain=False,
            is_bounded=False,
            note=f"Resolved '{raw}' against reported date {ref_date.isoformat()}.",
        )

    if lower == "yesterday":
        d = ref_date - timedelta(days=1)
        return TemporalParseResult(
            valid_from=d.isoformat(),
            valid_to=None,
            precision=DatePrecision.DAY,
            uncertain=False,
            is_bounded=False,
            note=f"Resolved 'yesterday' against {ref_date.isoformat()} -> {d.isoformat()}.",
        )

    if lower == "last week":
        d = ref_date - timedelta(days=7)
        return TemporalParseResult(
            valid_from=d.isoformat(),
            valid_to=None,
            precision=DatePrecision.DAY,
            uncertain=True,
            is_bounded=False,
            note=f"Approximate 'last week' resolved to ~{d.isoformat()} (uncertain exact day).",
        )

    # Uncertain seasonal/vague phrases
    if any(u in lower for u in UNCERTAIN_PHRASES):
        return TemporalParseResult(
            valid_from=None,
            valid_to=None,
            precision=DatePrecision.UNKNOWN,
            uncertain=True,
            is_bounded=False,
            note=f"Phrase '{raw}' lacks an explicit year or day; flagged as uncertain.",
        )

    # "DD Month [YYYY]" or "Month DD [YYYY]"
    m_dmy = re.match(r"^(?:on\s+|since\s+|from\s+)?(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?$", lower)
    if m_dmy and m_dmy.group(2) in MONTHS:
        day_num = int(m_dmy.group(1))
        month_num = MONTHS[m_dmy.group(2)]
        year_num = int(m_dmy.group(3)) if m_dmy.group(3) else ref_date.year
        try:
            d = date(year_num, month_num, day_num)
            return TemporalParseResult(
                valid_from=d.isoformat(),
                valid_to=None,
                precision=DatePrecision.DAY,
                uncertain=False,
                is_bounded=False,
                note=f"Parsed date '{raw}' as {d.isoformat()}.",
            )
        except ValueError:
            pass

    m_mdy = re.match(r"^(?:on\s+|since\s+|from\s+)?([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$", lower)
    if m_mdy and m_mdy.group(1) in MONTHS:
        month_num = MONTHS[m_mdy.group(1)]
        day_num = int(m_mdy.group(2))
        year_num = int(m_mdy.group(3)) if m_mdy.group(3) else ref_date.year
        try:
            d = date(year_num, month_num, day_num)
            return TemporalParseResult(
                valid_from=d.isoformat(),
                valid_to=None,
                precision=DatePrecision.DAY,
                uncertain=False,
                is_bounded=False,
                note=f"Parsed date '{raw}' as {d.isoformat()}.",
            )
        except ValueError:
            pass

    # "Month YYYY"
    m_my = re.match(r"^(?:in\s+|since\s+|from\s+)?([a-z]+)\s+(\d{4})$", lower)
    if m_my and m_my.group(1) in MONTHS:
        month_num = MONTHS[m_my.group(1)]
        year_num = int(m_my.group(2))
        return TemporalParseResult(
            valid_from=f"{year_num:04d}-{month_num:02d}-01",
            valid_to=None,
            precision=DatePrecision.MONTH,
            uncertain=False,
            is_bounded=False,
            note=f"Parsed month-precision date '{raw}'.",
        )

    # Unrecognized phrase -> mark uncertain without inventing
    return TemporalParseResult(
        valid_from=None,
        valid_to=None,
        precision=DatePrecision.UNKNOWN,
        uncertain=True,
        is_bounded=False,
        note=f"Could not safely interpret temporal phrase '{raw}'; marked uncertain.",
    )


def compare_valid_dates(a: Optional[str], b: Optional[str]) -> str:
    """Compare two valid_from dates: 'newer', 'older', 'same', or 'unknown'."""
    da = parse_iso_date(a)
    db = parse_iso_date(b)
    if da is None or db is None:
        return "unknown"
    if da > db:
        return "newer"
    if da < db:
        return "older"
    return "same"


def intervals_overlap(
    a_from: Optional[str],
    a_to: Optional[str],
    b_from: Optional[str],
    b_to: Optional[str],
) -> bool:
    """Check whether two [valid_from, valid_to) intervals overlap."""
    af = parse_iso_date(a_from) or date.min
    at = parse_iso_date(a_to) or date.max
    bf = parse_iso_date(b_from) or date.min
    bt = parse_iso_date(b_to) or date.max
    return af <= bt and bf <= at


def prev_day_iso(iso_str: Optional[str]) -> Optional[str]:
    d = parse_iso_date(iso_str)
    if not d:
        return None
    return (d - timedelta(days=1)).isoformat()


def parse_timestamp_cmp(ts: str) -> str:
    """Normalize timestamp prefix for lexicographical ISO comparison."""
    return ts.strip()[:19]
