"""Attribute vocabulary, conservative entity alias resolution, and value refinement checks."""

from __future__ import annotations

import re
from typing import Optional

from app.schemas.models import AttributeKind, AttributeSpec, Cardinality, Entity


DEFAULT_ATTRIBUTE_SPECS: list[AttributeSpec] = [
    AttributeSpec(
        name="runtime_version",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["started using", "upgraded to", "switched to", "migrated to", "now uses"],
        correction_cues=["never actually", "was incorrect", "mistake", "wrongly recorded"],
        freshness_days=180,
        description="Primary language or runtime version (e.g., Python 3.12, Python 3.13).",
    ),
    AttributeSpec(
        name="frontend_stack",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["switched stack to", "replaced frontend with"],
        correction_cues=["was incorrect", "mistake"],
        freshness_days=365,
        description="Frontend frameworks and libraries used in a project.",
    ),
    AttributeSpec(
        name="backend_framework",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["switched framework to", "replaced framework with"],
        correction_cues=["was incorrect", "mistake"],
        freshness_days=365,
        description="Backend frameworks or server runtimes.",
    ),
    AttributeSpec(
        name="residence",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["moved to", "shifted to", "relocated to"],
        correction_cues=["never moved", "was incorrect"],
        freshness_days=365,
        description="Current city or neighborhood of residence.",
    ),
    AttributeSpec(
        name="launch_date",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["moved to", "pushed to", "now", "rescheduled to", "slipped to"],
        correction_cues=["was incorrect", "typo"],
        freshness_days=60,
        description="Planned or confirmed launch/shipping date.",
    ),
    AttributeSpec(
        name="deadline",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["extended to", "moved to", "pushed to", "rescheduled to"],
        correction_cues=["was incorrect", "typo"],
        freshness_days=30,
        description="Project milestone or delivery deadline.",
    ),
    AttributeSpec(
        name="budget",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["revised to", "increased to", "approved at", "updated to"],
        correction_cues=["was incorrect", "typo"],
        freshness_days=90,
        description="Allocated financial budget for a project.",
    ),
    AttributeSpec(
        name="meeting_time",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["moved to", "rescheduled to"],
        correction_cues=["was incorrect"],
        freshness_days=90,
        description="Recurring meeting or focus windows across contexts.",
    ),
    AttributeSpec(
        name="demo_date",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.EVENT,
        change_cues=["rescheduled to", "moved to"],
        correction_cues=["was incorrect"],
        freshness_days=30,
        description="Scheduled demonstration event date.",
    ),
    AttributeSpec(
        name="email_schedule",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.EVENT,
        change_cues=["rescheduled to", "moved to"],
        correction_cues=["was incorrect"],
        freshness_days=30,
        description="Scheduled announcement email date.",
    ),
    AttributeSpec(
        name="deployment_target",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["migrated to", "switched to"],
        correction_cues=["was incorrect"],
        freshness_days=180,
        description="Target hosting or deployment environment.",
    ),
    AttributeSpec(
        name="habit",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["stopped", "quit", "started"],
        correction_cues=["was incorrect"],
        implication_warning="preference",
        freshness_days=180,
        description="Behavioral habit (e.g., drinks coffee); changing a habit does not imply changing preference.",
    ),
    AttributeSpec(
        name="preference",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["no longer like", "now prefer"],
        correction_cues=["was incorrect"],
        freshness_days=365,
        description="Personal likes, dislikes, or preferences.",
    ),
    AttributeSpec(
        name="diet",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["now", "switched to", "started eating"],
        correction_cues=["was incorrect"],
        freshness_days=365,
        description="Dietary practice or restriction.",
    ),
    AttributeSpec(
        name="membership",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["cancelled", "ended"],
        correction_cues=["was incorrect"],
        freshness_days=180,
        description="Active club, gym, or service memberships.",
    ),
    AttributeSpec(
        name="scope",
        cardinality=Cardinality.MULTI,
        kind=AttributeKind.STATE,
        change_cues=["dropped", "replaced scope"],
        correction_cues=["was incorrect"],
        freshness_days=90,
        description="Project deliverables and scope items.",
    ),
    AttributeSpec(
        name="role",
        cardinality=Cardinality.SINGLE,
        kind=AttributeKind.STATE,
        change_cues=["promoted to", "switched to"],
        correction_cues=["was incorrect"],
        freshness_days=365,
        description="Team or project role.",
    ),
]


ATTRIBUTE_ALIASES: dict[str, str] = {
    "python_version": "runtime_version",
    "python": "runtime_version",
    "version": "runtime_version",
    "runtime": "runtime_version",
    "frontend": "frontend_stack",
    "ui_stack": "frontend_stack",
    "backend": "backend_framework",
    "framework": "backend_framework",
    "city": "residence",
    "location": "residence",
    "lives_in": "residence",
    "home": "residence",
    "launch": "launch_date",
    "ship_date": "launch_date",
    "project_deadline": "deadline",
    "due_date": "deadline",
    "cost": "budget",
    "cap": "budget",
    "schedule": "meeting_time",
    "likes": "preference",
    "drinks": "habit",
}


def normalize_attribute_name(raw_attr: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", raw_attr.strip().lower()).strip("_")
    return ATTRIBUTE_ALIASES.get(cleaned, cleaned)


def normalize_context(raw_ctx: Optional[str]) -> str:
    if not raw_ctx or not raw_ctx.strip():
        return "default"
    return re.sub(r"\s+", "_", raw_ctx.strip().lower())


def slugify_entity_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return f"ent-{slug or 'unknown'}"


def resolve_entity_conservative(
    candidate_name: str,
    entities: list[Entity],
) -> tuple[Optional[Entity], list[Entity]]:
    """
    Conservatively match entity by exact normalized name or explicit alias.
    Never merge entities based on fuzzy/weak similarity alone.
    Returns (exact_match, ambiguous_matches).
    """
    target = re.sub(r"\s+", " ", candidate_name.strip().lower())
    if not target:
        return None, []

    exact_matches: list[Entity] = []
    partial_matches: list[Entity] = []

    for ent in entities:
        canonical = ent.name.strip().lower()
        aliases = [a.strip().lower() for a in ent.aliases]
        if target == canonical or target in aliases:
            exact_matches.append(ent)
        elif target in canonical.split() or any(target == a.split()[0] for a in aliases if a):
            # First-name-only match (e.g., "Priya" when "Priya Nair" and "Priya S." exist) -> ambiguous!
            partial_matches.append(ent)

    if len(exact_matches) == 1:
        return exact_matches[0], []
    if len(exact_matches) > 1:
        return None, exact_matches
    if len(partial_matches) > 1:
        return None, partial_matches
    return None, []


def is_value_refinement(existing_value: str, incoming_value: str) -> bool:
    """
    Determine whether incoming_value is strictly a more specific refinement of existing_value.
    Examples:
    - "Bengaluru" -> "Bengaluru, Indiranagar" (True)
    - "React" -> "React and TypeScript" (True)
    - "Vegetarian" -> "Vegetarian, eats eggs" / "Vegetarian (eats eggs)" (True)
    - "Python 3.12" -> "Python 3.13" (False - incompatible version)
    """
    e = existing_value.strip().lower()
    n = incoming_value.strip().lower()
    if not e or not n or e == n:
        return False

    # Direct prefix/containment refinement (e.g. "Bengaluru" -> "Bengaluru, Indiranagar")
    if len(n) > len(e) and (n.startswith(e + ",") or n.startswith(e + " ") or f"{e}," in n or f"({e})" in n):
        return True

    # Well-known geographic / neighborhood containment
    neighborhoods = {
        "bengaluru": {"indiranagar", "koramangala", "whitefield", "hsr layout", "jayanagar"},
        "bangalore": {"indiranagar", "koramangala", "whitefield", "hsr layout", "jayanagar"},
        "pune": {"kothrud", "baner", "koregaon park", "viman nagar"},
        "mumbai": {"bandra", "andheri", "powai", "colaba"},
    }
    for city, hoods in neighborhoods.items():
        if city in e and any(h in n for h in hoods):
            return True

    # Diet / stack additive refinement preserving base value
    if e in n and any(sep in n for sep in [",", "and", "+", "with", "still"]):
        # Ensure it's not a negation like "no longer React"
        if not any(neg in n for neg in ["no longer", "not ", "replaced", "without"]):
            return True

    return False


def values_equivalent(val_a: str, val_b: str) -> bool:
    a = re.sub(r"\s+", " ", val_a.strip().lower())
    b = re.sub(r"\s+", " ", val_b.strip().lower())
    if a == b:
        return True
    # Normalize currency / common shorthand
    norm_a = a.replace("₹", "rs ").replace("lakh", "l").replace(" ", "")
    norm_b = b.replace("₹", "rs ").replace("lakh", "l").replace(" ", "")
    return norm_a == norm_b
