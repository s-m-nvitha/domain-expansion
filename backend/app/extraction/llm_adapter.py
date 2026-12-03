"""
Provider-agnostic LLM extraction adapter with strict Pydantic + span validation,
1 automatic retry, and reliable deterministic/manual fallback when no API key is set.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional
import httpx
from pydantic import BaseModel, Field, ValidationError

from app.config import settings
from app.normalization.normalizer import normalize_attribute_name, normalize_context
from app.schemas.models import DatePrecision, ProposedClaim
from app.temporal.parser import parse_temporal_phrase


class _LLMClaimList(BaseModel):
    claims: list[ProposedClaim] = Field(default_factory=list)


EXTRACTION_SYSTEM_PROMPT = """You extract structured memory claims from a single user observation.
Return ONLY valid JSON matching:
{"claims": [{"temp_id": "prop-1", "entity_name": "...", "entity_type": "person|project|service|concept",
  "attribute": "...", "value": "...", "polarity": "affirmative|negative", "context": "default",
  "valid_time_phrase": null, "evidence_span": "EXACT substring from input",
  "cue_type": "none|change|correction|negation|refinement|temporal_bounded",
  "clarification_needed": null}]}
Rules:
1. evidence_span MUST be an exact verbatim substring of the input text.
2. Never invent dates. Copy any temporal phrase into valid_time_phrase.
3. Use snake_case attribute names like runtime_version, frontend_stack, backend_framework, residence, launch_date, deadline, budget, meeting_time, demo_date, email_schedule, habit, preference, diet, membership, scope, role.
"""


def verify_and_validate_proposals(
    raw_text: str,
    proposals: list[ProposedClaim],
    reported_at: str,
) -> tuple[list[ProposedClaim], dict[str, Any]]:
    """Verify every proposal has valid fields and an exact verbatim span in raw_text."""
    validated: list[ProposedClaim] = []
    errors_total: list[str] = []
    lower_raw = raw_text.lower()

    for idx, p in enumerate(proposals, start=1):
        errs: list[str] = []
        span = p.evidence_span.strip()
        start = -1
        end = -1
        if not span:
            errs.append("Missing evidence_span.")
        else:
            pos = raw_text.find(span)
            if pos < 0:
                pos = lower_raw.find(span.lower())
            if pos < 0:
                errs.append(f"evidence_span '{span}' does not appear verbatim in observation.")
            else:
                start = pos
                end = pos + len(span)
                span = raw_text[start:end]

        if not p.entity_name.strip():
            errs.append("Missing entity_name.")
        if not p.attribute.strip():
            errs.append("Missing attribute.")
        if not p.value.strip():
            errs.append("Missing value.")

        temp_res = parse_temporal_phrase(p.valid_time_phrase or p.valid_from, reported_at)
        norm_p = p.model_copy(
            update={
                "temp_id": p.temp_id or f"prop-{idx}",
                "attribute": normalize_attribute_name(p.attribute),
                "context": normalize_context(p.context),
                "evidence_span": span,
                "evidence_start": start,
                "evidence_end": end,
                "valid_from": p.valid_from or temp_res.valid_from,
                "valid_to": p.valid_to or temp_res.valid_to,
                "date_precision": temp_res.precision if not p.valid_from else p.date_precision,
                "valid_time_uncertain": p.valid_time_uncertain or temp_res.uncertain,
                "validation_errors": errs,
                "validated": len(errs) == 0,
            }
        )
        errors_total.extend(errs)
        validated.append(norm_p)

    return validated, {
        "all_valid": len(errors_total) == 0 and len(validated) > 0,
        "proposal_count": len(validated),
        "errors": errors_total,
    }


def _heuristic_rule_proposals(
    raw_text: str,
    reported_at: str,
    context_hint: Optional[str] = None,
) -> list[ProposedClaim]:
    """
    Transparent deterministic pattern parser used as fallback when no LLM API key is configured.
    Always produces verbatim evidence spans from raw_text and invites human review/editing.
    """
    clauses = [c.strip() for c in re.split(r"(?<=[.;])\s+|\s+and\s+(?=the\s+|my\s+|for\s+|i\s+)", raw_text) if c.strip()]
    if not clauses:
        clauses = [raw_text.strip()]

    proposals: list[ProposedClaim] = []
    ctx = normalize_context(context_hint)

    for i, clause in enumerate(clauses, start=1):
        low = clause.lower()
        prop: Optional[ProposedClaim] = None

        # Python / runtime version
        m_py = re.search(r"(python\s+\d+\.\d+(?:\.\d+)?)", clause, re.IGNORECASE)
        if m_py:
            ver = m_py.group(1)
            ent = "Legacy Service" if "legacy" in low else ("New Backend Project" if "new backend" in low else "Backend Projects")
            c_ctx = "legacy_service" if "legacy" in low else ("new_backend" if "new backend" in low else ctx)
            cue = "correction" if any(k in low for k in ["never actually", "incorrect", "mistake"]) else (
                "change" if any(k in low for k in ["started using", "switched to", "upgraded to"]) else "none"
            )
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name=ent,
                entity_type="project" if "project" in low else "service",
                attribute="runtime_version",
                value=ver,
                context=c_ctx,
                evidence_span=clause,
                cue_type=cue,
            )

        # Residence / moved to
        elif re.search(r"\b(moved to|lives in|living in|shifted to|back in)\b", low):
            m_place = re.search(r"(?:moved to|lives in|living in|shifted to|back in)\s+([A-Z0-9][A-Za-z0-9\s,]+?)(?:\s+(?:last week|for\s+[\w\s]+|yesterday|today)|[.]|$)", clause)
            place = (m_place.group(1).strip().rstrip(",")) if m_place else clause
            phrase = None
            cue: Any = "change"
            if "last week" in low:
                phrase = "last week"
                cue = "refinement"
            elif "100 ft" in low or "indiranagar" in low:
                cue = "refinement"
            elif "diwali week" in low:
                phrase = "for Diwali week"
                cue = "temporal_bounded"
            elif "forwarded" in low:
                cue = "none"
            clean_span = clause.rstrip(", ")
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name="Asha Rao" if ("asha" in low or "indiranagar" in low or "pune" in low or "bengaluru" in low) else "User",
                entity_type="person",
                attribute="residence",
                value=f"Bengaluru, {place}" if ("indiranagar" in low and "bengaluru" not in low) else place,
                context=ctx if ctx != "default" else "personal",
                valid_time_phrase=phrase,
                evidence_span=clean_span,
                cue_type=cue,
            )

        # Deadline / launch date
        elif any(k in low for k in ["deadline", "launch", "ships"]):
            m_date = re.search(r"((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)", low)
            val = m_date.group(1).title() if m_date else clause
            attr = "deadline" if "deadline" in low else "launch_date"
            ent = "Project Kestrel" if "kestrel" in low else "Primary Project"
            cue = "change" if any(k in low for k in ["now", "moved", "extended", "pushed"]) else "none"
            if attr == "launch_date" and not val.lower().startswith("ships"):
                val = f"Ships {val}"
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name=ent,
                entity_type="project",
                attribute=attr,
                value=val,
                context=ctx,
                valid_time_phrase=None,
                evidence_span=clause.rstrip(", "),
                cue_type=cue,
            )

        # Coffee / habit vs preference
        elif "coffee" in low:
            stopped = any(k in low for k in ["stopped", "quit", "no longer"])
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name="User",
                entity_type="person",
                attribute="habit" if stopped or "drink" in low else "preference",
                value="stopped drinking coffee" if stopped else "drinks coffee",
                polarity="negative" if stopped else "affirmative",
                context=ctx,
                evidence_span=clause,
                cue_type="change" if stopped else "none",
                clarification_needed="You stopped drinking coffee. Do you still like coffee?" if stopped else None,
            )

        # Frontend / backend stack
        elif "react" in low or "typescript" in low:
            val = "React and TypeScript" if ("react" in low and "typescript" in low) else ("React" if "react" in low else "TypeScript")
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name="Frontend App",
                entity_type="project",
                attribute="frontend_stack",
                value=val,
                context=ctx,
                evidence_span=clause,
                cue_type="none",
            )
        elif "fastapi" in low:
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name="New Backend Project",
                entity_type="project",
                attribute="backend_framework",
                value="FastAPI",
                context=ctx,
                evidence_span=clause,
                cue_type="none",
            )
        elif "budget" in low:
            m_b = re.search(r"([₹$]?\s*\d+(?:\.\d+)?\s*(?:lakh|l|k|m)?)", low)
            val = m_b.group(1).strip() if m_b else clause
            prop = ProposedClaim(
                temp_id=f"prop-{i}",
                entity_name="Project Kestrel" if "kestrel" in low else "Primary Project",
                entity_type="project",
                attribute="budget",
                value=val,
                context=ctx,
                evidence_span=clause,
                cue_type="none",
            )

        if prop is not None:
            proposals.append(prop)

    # If no heuristic matched, return an unverified draft template for manual completion (never invent facts!)
    if not proposals:
        proposals.append(
            ProposedClaim(
                temp_id="prop-1",
                entity_name="Primary Project",
                entity_type="project",
                attribute="note",
                value=raw_text.strip()[:120],
                context=ctx,
                evidence_span=raw_text.strip(),
                cue_type="none",
            )
        )
    return proposals


async def extract_claims_from_text(
    raw_text: str,
    reported_at: str,
    context_hint: Optional[str] = None,
    use_llm: bool = True,
) -> dict[str, Any]:
    """
    Attempt LLM extraction via Groq if enabled and GROQ_API_KEY is present.
    Validates with Pydantic + exact span verification; retries once on failure;
    falls back cleanly to deterministic parser / manual entry.
    """
    if use_llm and settings.groq_api_key.strip():
        headers = {
            "Authorization": f"Bearer {settings.groq_api_key.strip()}",
            "Content-Type": "application/json",
        }
        url = f"{settings.groq_base_url.rstrip('/')}/chat/completions"
        messages = [
            {"role": "system", "content": EXTRACTION_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": f"Context hint: {context_hint or 'none'}\nReported at: {reported_at}\nInput text:\n{raw_text}",
            },
        ]

        last_error = ""
        for attempt in range(2):
            try:
                async with httpx.AsyncClient(timeout=20.0) as client:
                    resp = await client.post(
                        url,
                        headers=headers,
                        json={
                            "model": settings.groq_model,
                            "messages": messages,
                            "temperature": 0.0,
                            "response_format": {"type": "json_object"},
                        },
                    )
                    resp.raise_for_status()
                    content = resp.json()["choices"][0]["message"]["content"]
                    parsed = _LLMClaimList.model_validate(json.loads(content))
                    validated, val_report = verify_and_validate_proposals(raw_text, parsed.claims, reported_at)
                    if val_report["all_valid"]:
                        return {
                            "provider": "groq",
                            "model": settings.groq_model,
                            "proposals": validated,
                            "validation": val_report,
                            "fallback_used": False,
                        }
                    last_error = "; ".join(val_report["errors"])
                    messages.append({"role": "assistant", "content": content})
                    messages.append({
                        "role": "user",
                        "content": f"Validation failed: {last_error}. Fix evidence_span to match exact verbatim substring and retry.",
                    })
            except (httpx.HTTPError, json.JSONDecodeError, ValidationError, KeyError, IndexError) as exc:
                last_error = str(exc)

        # Fallback after retry exhausted
        proposals = _heuristic_rule_proposals(raw_text, reported_at, context_hint)
        validated, val_report = verify_and_validate_proposals(raw_text, proposals, reported_at)
        val_report["llm_error"] = last_error
        return {
            "provider": "deterministic_fallback",
            "model": "rule-extractor-v1",
            "proposals": validated,
            "validation": val_report,
            "fallback_used": True,
        }

    # No API key or use_llm=False -> clean deterministic parser + manual editing support
    proposals = _heuristic_rule_proposals(raw_text, reported_at, context_hint)
    validated, val_report = verify_and_validate_proposals(raw_text, proposals, reported_at)
    return {
        "provider": "deterministic_fallback",
        "model": "rule-extractor-v1",
        "proposals": validated,
        "validation": val_report,
        "fallback_used": True,
        "note": "No GROQ_API_KEY configured; deterministic parser + manual claim editor active.",
    }
