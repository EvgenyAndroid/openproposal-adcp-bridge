#!/usr/bin/env python3
"""Phase 0 dry run: evaluate docs/field-policy.json against real inputs in both directions.

This is a throwaway harness that tests the field policy, not the bridge. PROPOSAL.md §9 calls for
one mapping core in TypeScript; retire this script once Phase 1 has that core and a conformance suite.

Inputs (all local, no network):
  OP -> AdCP  the synthetic golden fixture plus the three upstream OpenProposal line-item examples
              (proposal.yaml joined to each line item in the private wrapper, DECISIONS D-04)
  AdCP -> OP  every CanonicalProposal with a terms_digest found in the AdCP v3.2.7 negotiation guide
  Round trip  golden fixture -> AdCP draft -> OpenProposal view, with declared losses

Writes docs/dryrun/report.json. Run from the repo root: python -I scripts/policy_dryrun.py
"""
from __future__ import annotations

import base64
from decimal import Decimal
import hashlib
import json
import math
from pathlib import Path
import re
import sys

import yaml

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "docs" / "field-policy.json"
FIXTURES = ROOT / "tests" / "fixtures" / "profile"
OP_SRC = ROOT / "handoff" / "reference_sources" / "openproposal"
ADCP_32 = ROOT / "reference_sources" / "adcp-3-2"
GUIDE = ADCP_32 / "docs" / "media-buy" / "product-discovery" / "proposal-negotiation.mdx"
SCHEMAS = ADCP_32 / "static" / "schemas" / "source"
OUT = ROOT / "docs" / "dryrun" / "report.json"

CONFIDENTIAL = {"seller_rate", "floor"}
INSTANT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")


# ---------- exact numbers and RFC 8785 ----------

class DecimalLoader(yaml.SafeLoader):
    """YAML loader that keeps decimal literals exact (24.00 stays Decimal('24.00'))."""


DecimalLoader.add_constructor("tag:yaml.org,2002:float", lambda loader, node: Decimal(loader.construct_scalar(node)))
# Keep timestamps as their source strings so date-only values stay visible.
DecimalLoader.yaml_implicit_resolvers = {
    k: [(tag, rx) for tag, rx in v if tag != "tag:yaml.org,2002:timestamp"]
    for k, v in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def es_number(x: float) -> str:
    """ECMAScript Number::toString, as RFC 8785 requires."""
    if not math.isfinite(x):
        raise ValueError("non-finite number")
    if x == 0:
        return "0"
    r = repr(x)
    mant, _, exp = r.partition("e")
    if not exp:
        return r[:-2] if r.endswith(".0") else r
    digits = mant.replace("-", "").replace(".", "").rstrip("0") or "0"
    point = (mant.replace("-", "").find(".") if "." in mant else len(mant.replace("-", ""))) + int(exp)
    sign = "-" if x < 0 else ""
    k = len(digits)
    if k <= point <= 21:
        return sign + digits + "0" * (point - k)
    if 0 < point <= 21:
        return sign + digits[:point] + "." + digits[point:]
    if -6 < point <= 0:
        return sign + "0." + "0" * (-point) + digits
    e = point - 1
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e > 0 else "-") + str(abs(e))


def wire_number(d: Decimal) -> int | float:
    """D-05: accept a decimal only if the JSON number JCS will emit means exactly the same value."""
    f = float(d)
    if Decimal(es_number(f)) != d:
        raise ValueError(f"{d} does not survive JCS number serialization exactly")
    return int(f) if f.is_integer() and abs(f) < 2**53 else f


def jcs(value) -> str:
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return es_number(value)
    if isinstance(value, Decimal):
        return es_number(float(value))
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(jcs(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + jcs(value[k]) for k in keys) + "}"
    raise TypeError(type(value))


def terms_digest(commercial_terms: dict) -> str:
    raw = hashlib.sha256(jcs(commercial_terms).encode("utf-8")).digest()
    return "sha256:" + base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def plain(value):
    """Decimal -> JSON-safe for the report (as exact strings)."""
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [plain(v) for v in value]
    return value


# ---------- policy lookup ----------

class Policy:
    def __init__(self, manifest: dict):
        self.m = manifest
        self.by_name: dict[tuple[str, str], dict] = {}
        for r in manifest["rows"]:
            for n in r["names"]:
                self.by_name[(r["scope"], n.replace("[]", "").split(".")[0] if not n.startswith("pricing[].") else n.replace("[]", ""))] = r

    def row(self, scope: str, name: str) -> dict | None:
        return self.by_name.get((scope, name))

    def leaf(self, row: int, name: str) -> dict | None:
        r = self.m["rows"][row - 1]
        for lf in r["leaves"]:
            if name in [s.strip() for s in lf["name"].split(",")]:
                return lf
        return None


# ---------- OP -> AdCP ----------

def resolve_scalar(value):
    """Effective value of a selectable/settable field: explicit included[] or a bare value."""
    if isinstance(value, dict) and "included" in value:
        return value["included"]
    return value


def contains_catalog_ref(value) -> bool:
    if isinstance(value, dict):
        return "catalog_ref" in value or any(contains_catalog_ref(v) for v in value.values())
    if isinstance(value, list):
        return any(contains_catalog_ref(v) for v in value)
    return False


def evaluate_op(name: str, wrapper: dict, ctx: dict, policy: Policy, evidence: str) -> dict:
    fields, blockers = [], []
    proposal = wrapper.get("proposal") or {}
    items = wrapper.get("line_items") or []

    def block(rule, pointer, reason):
        blockers.append({"rule": rule, "pointer": pointer, "reason": reason})

    def record(rule, pointer, row_or_leaf, value, verdict=None, reason=None):
        o2a = row_or_leaf["op_to_adcp"] if row_or_leaf else None
        cls = o2a["classification"] if o2a else "unknown"
        if verdict is None:
            verdict = {"exact": "mapped", "derived_by_profile": "mapped", "extension": "extension",
                       "opaque_preserved": "preserved", "unsupported": "lost", "forbidden": "withheld"}.get(cls, "preserved")
        fields.append({"rule": rule, "pointer": pointer, "classification": cls,
                       "adcp_target": o2a.get("adcp_target") if o2a else None, "verdict": verdict,
                       "value": "[redacted]" if pointer.rsplit("/", 1)[-1] in CONFIDENTIAL else plain(value),
                       "reason": reason or (o2a["reason"] if o2a else "Not in the field catalog; preserved opaquely (S5).")})

    # proposal level
    for key, value in proposal.items():
        row = policy.row("proposal", key)
        if key in ("valid_from", "valid_until"):
            record(f"8.{'a' if key == 'valid_from' else 'b'}", f"/proposal/{key}", policy.leaf(8, key), value)
            if not (isinstance(value, str) and INSTANT.match(value)):
                block("D-10", f"/proposal/{key}", "Offer window must be an RFC 3339 instant with offset.")
            continue
        record(str(row["row"]) if row else "S5", f"/proposal/{key}", row, value)
    for req, rule in (("proposal_id", "1"), ("seller_id", "3"), ("description", "11")):
        if not proposal.get(req):
            block(rule, f"/proposal/{req}", "Required for execution.")
    if proposal.get("type") != "custom":
        block("5", "/proposal/type", "Only `custom` (brief-driven) proposals map to request_proposals; `standard` is inspection-only (U-19).")
    elif not proposal.get("brief_ref"):
        block("N-OP6", "/proposal/brief_ref", "REQUIRED when type is custom.")
    elif proposal["brief_ref"] not in ctx.get("brief_text", {}):
        block("9", "/proposal/brief_ref", "No authorized brief text supplied for this reference; the bridge does not dereference brief_ref itself.")
    if proposal.get("seller_id") not in ctx.get("identity_map", {}):
        block("3", "/proposal/seller_id", "No configured seller identity mapping (D-06).")
    if not ctx.get("buyer", {}).get("brand"):
        block("D-06", "identity_context/brand", "AdCP requires a brand; OpenProposal has none, so it must come from the authenticated identity context.")

    if len(items) != 1:
        block("S4", "/line_items", f"Exactly one line item is executable; got {len(items)}.")
    for i, li in enumerate(items[:1]):
        base = f"/line_items/{i}"
        for key, value in li.items():
            row = policy.row("line_item", key)
            if key == "pricing":
                record("38.a", f"{base}/pricing", policy.leaf(38, "pricing[] cardinality"), f"{len(value)} row(s)")
                for j, prow in enumerate(value):
                    for pk, pv in prow.items():
                        prow_policy = policy.row("line_item", f"pricing.{pk}")
                        record(str(prow_policy["row"]) if prow_policy else "S5", f"{base}/pricing/{j}/{pk}", prow_policy, pv)
                continue
            if row and row["leaves"] and isinstance(value, dict):
                for sub, sv in value.items():
                    lf = policy.leaf(row["row"], sub)
                    record(lf["rule_id"] if lf else "S5", f"{base}/{key}/{sub}", lf, sv)
                continue
            record(str(row["row"]) if row else "S5", f"{base}/{key}", row, value)

        status = li.get("status")
        if status in ("sold_out", "withdrawn", "expired"):
            block("17", f"{base}/status", f"Line status `{status}` is not executable.")
        if li.get("channel") != "display":
            block("18", f"{base}/channel", f"Channel `{li.get('channel')}` is not executable in v0.1 (display only).")
        if contains_catalog_ref(li):
            block("S3", base, "Unresolved catalog_ref; no resolver is configured (OQ-2).")
        props = resolve_scalar(li.get("properties"))
        key = f"{(props or [None])[0]}|{li.get('channel')}" if props else None
        product = ctx.get("product_catalog", {}).get(key) if key else None
        if not product:
            block("19", f"{base}/properties", "Included properties do not map to a configured seller product_id.")
        for fmt in resolve_scalar(li.get("formats")) or []:
            if fmt not in ctx.get("format_map", {}):
                block("26", f"{base}/formats", f"Format `{fmt}` has no configured format option mapping (OQ-4).")
        if not li.get("formats"):
            block("26", f"{base}/formats", "No included format.")
        pricing = li.get("pricing") or []
        if len(pricing) != 1:
            block("38.a", f"{base}/pricing", "Exactly one pricing row is executable.")
        currency = None
        for j, prow in enumerate(pricing[:1]):
            p = f"{base}/pricing/{j}"
            if prow.get("cost_method") != "CPM":
                block("39", f"{p}/cost_method", "Only CPM is executable.")
            if "agreed_rate" not in prow:
                block("41", f"{p}/agreed_rate", "No seller-provenanced agreed_rate; the bridge never computes one.")
            elif prow["agreed_rate"] <= 0:
                block("41", f"{p}/agreed_rate", "Rate must be positive.")
            elif prow.get("gross_rate") != prow["agreed_rate"]:
                block("40", f"{p}/gross_rate", "gross_rate differs from agreed_rate; fees or discounts cannot be inferred (U-05).")
            currency = prow.get("currency")
            if not (isinstance(currency, str) and re.fullmatch(r"[A-Z]{3}", currency)):
                block("44", f"{p}/currency", "ISO-4217 alpha code required.")
            pvu = prow.get("price_valid_until")
            if pvu is not None and not (isinstance(pvu, str) and INSTANT.match(pvu)):
                block("43", f"{p}/price_valid_until", "Must be an RFC 3339 instant.")
            for conf in CONFIDENTIAL & prow.keys():
                fields.append({"rule": "D-17", "pointer": f"{p}/{conf}", "classification": "forbidden", "adcp_target": None,
                               "verdict": "withheld", "value": "[redacted]", "reason": "Confidential; never emitted to an AdCP buyer."})
        c = li.get("commitment") or {}
        if not c:
            block("48", f"{base}/commitment", "No buyer commitment.")
        else:
            if c.get("basis") != "spend":
                block("48.a", f"{base}/commitment/basis", "Only spend basis is executable.")
            if not c.get("idempotency_key"):
                block("48.g", f"{base}/commitment/idempotency_key", "Required (N-OP7).")
            if c.get("currency") != currency:
                block("44", f"{base}/commitment/currency", "Commitment currency must equal pricing currency (no FX).")
            for k in ("flight_start", "flight_end"):
                v = c.get(k)
                if not (isinstance(v, str) and INSTANT.match(v)):
                    block(f"48.{'d' if k == 'flight_start' else 'e'}", f"{base}/commitment/{k}",
                          f"`{v}` is not an RFC 3339 instant with offset; no time zone is guessed (D-10).")
            amount = c.get("amount")
            bounds = li.get("commitment_bounds") or {}
            if not isinstance(amount, Decimal) or amount <= 0:
                block("48.b", f"{base}/commitment/amount", "Amount must be a positive decimal.")
            else:
                if "min_budget" in bounds and amount < bounds["min_budget"] or "max_budget" in bounds and amount > bounds["max_budget"]:
                    block("47.a", f"{base}/commitment/amount", "Outside commitment_bounds.")
                if "min_spend" in li and amount < li["min_spend"]:
                    block("50", f"{base}/commitment/amount", "Below min_spend.")
        hold = li.get("hold_status") or {}
        if hold.get("state") in ("held", "converted", "requested"):
            block("49.d", f"{base}/hold_status/state",
                  f"Source asserts `{hold['state']}`. A hold needs a backend receipt; the bridge never accepts a self-declared hold (D-08).")
        mech = resolve_scalar(li.get("transaction_mechanism"))
        if mech != ["DIRECT_IO"]:
            block("63", f"{base}/transaction_mechanism", f"Included mechanism {mech} is not executable; only DIRECT_IO (D-11).")
        if li.get("terms_acceptance_required") is True:
            block("61", f"{base}/terms_acceptance_required", "Legal terms acceptance is unsupported (U-12).")
        br = li.get("buyer_requirements") or {}
        if br.get("seat_required") is True:
            block("66.a", f"{base}/buyer_requirements/seat_required", "DSP seat routing is unsupported (U-13).")
        for k in ("dsp_seat_id", "dsp_id", "seat_owner_entity"):
            if k in br:
                block("66", f"{base}/buyer_requirements/{k}", "Buyer seat identity needs a seat identity map (U-13).")
        for k, rule in (("frequency_cap", "37"), ("cancellation_policy", "51"), ("exclusivity", "52"), ("creative_policy", "53"),
                        ("committed_metrics", "54"), ("measurement_source", "55"), ("shortfall_remedy", "56"), ("reporting", "57"),
                        ("billing", "70"), ("assets", "30")):
            if k in li:
                block(rule, f"{base}/{k}", "Binding term with no v0.1 mapping; blocks rather than being dropped.")
        bs = li.get("buyer_supplied") or {}
        for k in ("segments", "suppression_list"):
            if k in bs:
                block("25", f"{base}/buyer_supplied/{k}", "Buyer audience data egress is unsupported (U-09).")
        if "min_impressions" in (li.get("commitment_bounds") or {}) or "max_impressions" in (li.get("commitment_bounds") or {}):
            block("47.b", f"{base}/commitment_bounds", "Units bounds are unsupported (spend basis only).")
        vis = li.get("visibility")
        if vis in ("registry_gated", "named") and not ctx.get("buyer", {}).get("authenticated"):
            block("58", f"{base}/visibility", "Caller not authorized for a gated line item.")
        if li.get("required_credentials"):
            block("59", f"{base}/required_credentials", "No connector configuration satisfies the declared credential requirement.")

    seen, unique = set(), []
    for b in blockers:
        k = (b["rule"], b["pointer"])
        if k not in seen:
            seen.add(k)
            unique.append(b)
    projection = None
    if not unique:
        projection = project_to_adcp(wrapper, ctx)
    return {"name": name, "direction": "op_to_adcp", "evidence": evidence,
            "decision": "supported" if not unique else "unsupported",
            "dispatched": False, "blocking_reasons": unique, "fields": fields,
            "projection": plain(projection) if projection else None}


def project_to_adcp(wrapper: dict, ctx: dict) -> dict:
    """Direction A: the bridge acts as the (fixture) seller agent and authors a 3.2 draft CanonicalProposal."""
    p, li = wrapper["proposal"], wrapper["line_items"][0]
    price, c = li["pricing"][0], li["commitment"]
    product = ctx["product_catalog"][f"{resolve_scalar(li['properties'])[0]}|{li['channel']}"]
    pricing = {
        "pricing_option_id": product["pricing_option_id"],
        "pricing_model": "cpm",
        "currency": price["currency"],
        "fixed_price": wire_number(price["agreed_rate"]),
        # gross_rate == agreed_rate is enforced above. 3.2.7 price_breakdown requires >= 1 adjustment,
        # so an unadjusted list price cannot be carried; gross_rate is a declared loss (row 40).
    }
    if "min_spend" in li:
        pricing["min_spend_per_package"] = wire_number(li["min_spend"])
    terms = {
        "brand": ctx["buyer"]["brand"],
        "purchases": [{
            "product_id": product["product_id"],
            "pricing_option_id": product["pricing_option_id"],
            "pricing": pricing,
            "format_option_refs": [ctx["format_map"][f] for f in resolve_scalar(li["formats"])],
            "start_time": c["flight_start"],
            "end_time": c["flight_end"],
            "ext": {"nfa_op_adcp": {"line_item_id": li["line_item_id"]}},
        }],
        "start_time": c["flight_start"],
        "end_time": c["flight_end"],
        "total_budget": {"amount": wire_number(c["amount"]), "currency": c["currency"]},
    }
    clocks = [p["valid_until"]] + ([price["price_valid_until"]] if "price_valid_until" in price else [])
    proposal = {
        "proposal_id": f"bridge:{p['proposal_id']}@{p.get('version', 1)}",
        "proposal_kind": "new_media_buy",
        "proposal_status": "draft",
        "name": f"{p['seller_name']}: {li['line_item_id']}",
        "description": p["description"],
        "expires_at": min(clocks, key=_instant_key),
        "commercial_terms": terms,
        "terms_digest": terms_digest(terms),
    }
    bounds = li.get("commitment_bounds") or {}
    if bounds.get("min_budget") is not None or bounds.get("max_budget") is not None:
        g = {"currency": c["currency"]}
        for k_src, k_dst in (("min_budget", "min"), ("max_budget", "max")):
            if k_src in bounds:
                g[k_dst] = wire_number(bounds[k_src])
        proposal["total_budget_guidance"] = g
    return proposal


def _instant_key(s: str):
    from datetime import datetime
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


# ---------- AdCP -> OP ----------

ADCP_PROJECTED = {
    "/proposal_id": ("1", "derived_by_profile"), "/parent_proposal_id": ("2", "derived_by_profile"),
    "/proposal_status": ("6", "derived_by_profile"), "/description": ("11", "exact"), "/name": ("11", "derived_by_profile"),
    "/expires_at": ("8.b / 43 / 49.e", "derived_by_profile"), "/proposal_kind": ("5", "derived_by_profile"),
    "/terms_digest": ("N-01", "extension"), "/commercial_terms/brand": ("D-06", "unsupported"),
    "/commercial_terms/start_time": ("48.d", "exact"), "/commercial_terms/end_time": ("48.e", "exact"),
    "/commercial_terms/total_budget/amount": ("48.b", "exact"), "/commercial_terms/total_budget/currency": ("48.c", "exact"),
    "/commercial_terms/purchases/0/product_id": ("19", "derived_by_profile"),
    "/commercial_terms/purchases/0/pricing_option_id": ("38.b", "extension"),
    "/commercial_terms/purchases/0/pricing/pricing_option_id": ("38.b", "extension"),
    "/commercial_terms/purchases/0/pricing/pricing_model": ("39", "derived_by_profile"),
    "/commercial_terms/purchases/0/pricing/currency": ("44", "exact"),
    "/commercial_terms/purchases/0/pricing/fixed_price": ("41", "exact"),
    "/commercial_terms/purchases/0/pricing/price_breakdown/list_price": ("40", "derived_by_profile"),
    "/commercial_terms/purchases/0/pricing/min_spend_per_package": ("50", "derived_by_profile"),
    "/commercial_terms/purchases/0/start_time": ("48.d", "exact"), "/commercial_terms/purchases/0/end_time": ("48.e", "exact"),
    "/commercial_terms/purchases/0/format_option_refs": ("26", "derived_by_profile"),
    "/commercial_terms/purchases/0/ext/nfa_op_adcp/line_item_id": ("16", "extension"),
    "/total_budget_guidance/min": ("47.a", "derived_by_profile"), "/total_budget_guidance/max": ("47.a", "derived_by_profile"),
    "/total_budget_guidance/currency": ("47.a", "derived_by_profile"),
}
ADCP_BLOCKING = ("/commercial_terms/frequency_cap", "/commercial_terms/bidding", "/commercial_terms/pacing",
                 "/commercial_terms/budget_allocation", "/commercial_terms/daily_budget_cap", "/commercial_terms/cancellation_terms",
                 "/commercial_terms/change_terms", "/commercial_terms/reporting_commitments", "/insertion_order",
                 "/commercial_terms/purchases/0/targeting_overlay", "/commercial_terms/purchases/0/performance_standards",
                 "/commercial_terms/purchases/0/measurement_terms", "/commercial_terms/purchases/0/budget",
                 "/commercial_terms/purchases/0/optimization_goals", "/commercial_terms/definition_pins", "/hold_policy")


def leaves(obj, prefix=""):
    if isinstance(obj, dict) and obj:
        for k, v in obj.items():
            yield from leaves(v, f"{prefix}/{k}")
    elif isinstance(obj, list) and obj and all(isinstance(x, dict) for x in obj) and not prefix.endswith("format_option_refs"):
        for i, v in enumerate(obj):
            yield from leaves(v, f"{prefix}/{i}")
    else:
        yield prefix, obj


def evaluate_adcp(name: str, proposal: dict, ctx: dict, evidence: str, catalog_channel: str | None = None,
                  seller_endpoint: str | None = None) -> dict:
    fields, blockers, warnings = [], [], []
    stated = proposal.get("terms_digest")
    recomputed = terms_digest(proposal["commercial_terms"])
    digest_ok = stated == recomputed
    if not digest_ok:
        blockers.append({"rule": "N-01", "pointer": "/terms_digest", "reason": f"Stated {stated} but JCS recomputes {recomputed}."})
    for pointer, value in leaves(proposal):
        if any(pointer == b or pointer.startswith(b + "/") for b in ADCP_BLOCKING):
            fields.append({"rule": "adcp-only", "pointer": pointer, "classification": "unsupported", "verdict": "blocked", "value": plain(value),
                           "reason": "Binding AdCP term with no v0.1 OpenProposal mapping."})
            blockers.append({"rule": "adcp-only", "pointer": pointer, "reason": "Binding AdCP term with no v0.1 OpenProposal mapping."})
            continue
        hit = next(((r, c) for p, (r, c) in ADCP_PROJECTED.items() if pointer == p or pointer.startswith(p + "/")), None)
        if hit:
            rule, cls = hit
            verdict = {"exact": "mapped", "derived_by_profile": "mapped", "extension": "extension", "unsupported": "lost"}[cls]
            reason = "AdCP requires a brand; OpenProposal has no brand field, so it is lost in the OP view." if rule == "D-06" else None
            fields.append({"rule": rule, "pointer": pointer, "classification": cls, "verdict": verdict, "value": plain(value), "reason": reason})
        else:
            fields.append({"rule": "S5", "pointer": pointer, "classification": "opaque_preserved", "verdict": "preserved",
                           "value": plain(value), "reason": "No OpenProposal target; kept in the source record."})
    terms = proposal["commercial_terms"]
    purchases = terms.get("purchases", [])
    if len(purchases) != 1:
        blockers.append({"rule": "S4", "pointer": "/commercial_terms/purchases", "reason": f"Exactly one purchase is executable; got {len(purchases)}."})
    status = proposal["proposal_status"]
    if proposal.get("proposal_kind") != "new_media_buy":
        blockers.append({"rule": "U-16", "pointer": "/proposal_kind", "reason": "Amendments and cancellations are unsupported."})
    pur = purchases[0] if purchases else {}
    pricing = pur.get("pricing") or {}
    if pricing.get("pricing_model") != "cpm" or "fixed_price" not in pricing:
        blockers.append({"rule": "39", "pointer": "/commercial_terms/purchases/0/pricing", "reason": "Only fixed-price CPM is executable."})
    if catalog_channel is None:
        blockers.append({"rule": "18", "pointer": "/commercial_terms/purchases/0/product_id",
                         "reason": f"No product catalog context for `{pur.get('product_id')}`, so the OP channel cannot be derived."})
    elif catalog_channel != "display":
        blockers.append({"rule": "18", "pointer": "/commercial_terms/purchases/0/product_id", "reason": f"Channel `{catalog_channel}` is not executable."})
    if not str(terms.get("start_time", "")).endswith(("Z",)) and not INSTANT.match(str(terms.get("start_time", ""))):
        blockers.append({"rule": "48.d", "pointer": "/commercial_terms/start_time", "reason": "`asap` or non-instant start cannot be projected."})

    op_status = {"draft": "published", "committed": "published", "accepted": "agreed"}[status]
    if status == "accepted" and not proposal.get("accepted_at"):
        op_status = "published"
        warnings.append("accepted without acceptance evidence; not projected as agreed")
    lapsed = status != "accepted" and proposal.get("expires_at") and \
        _instant_key(proposal["expires_at"]) <= _instant_key(ctx["evaluated_at"])
    if lapsed:
        # D-07: past expires_at -> expired (draft freshness lapsed, or a committed hold lapsed).
        op_status = "expired"
        blockers.append({"rule": "D-07", "pointer": "/expires_at",
                         "reason": f"expires_at {proposal['expires_at']} is before the evaluation clock {ctx['evaluated_at']}."})
    price_row = {"cost_method": "CPM" if pricing.get("pricing_model") == "cpm" else str(pricing.get("pricing_model", "")).upper(),
                 "agreed_rate": pricing.get("fixed_price"), "currency": pricing.get("currency")}
    if "price_breakdown" in pricing:
        price_row["gross_rate"] = pricing["price_breakdown"]["list_price"]
    if status == "committed":
        price_row["price_valid_until"] = proposal.get("expires_at")
    line = {
        "line_item_id": f"{proposal['proposal_id']}/purchase/0",
        "status": op_status,
        "channel": catalog_channel,
        "pricing": [price_row],
        "commitment": {"basis": "spend", "amount": terms.get("total_budget", {}).get("amount"),
                       "currency": terms.get("total_budget", {}).get("currency"),
                       "flight_start": terms.get("start_time"), "flight_end": terms.get("end_time")},
        "external_references": [{"system": "adcp", "namespace": "seller-endpoint", "id": proposal["proposal_id"], "role": "proposal"}],
        "transaction_mechanism": "DIRECT_IO",
        "visibility": "named",
    }
    if "min_spend_per_package" in pricing:
        line["min_spend"] = pricing["min_spend_per_package"]
    g = proposal.get("total_budget_guidance")
    if g:
        line["commitment_bounds"] = {k2: g[k1] for k1, k2 in (("min", "min_budget"), ("max", "max_budget")) if k1 in g}
    if status == "committed" and "hold_policy" not in proposal:
        # 3.2: a committed proposal is backed by an inventory hold (N-04). A 3.3 hold_policy may mean
        # terms-only, which is a separately negotiated feature and never projects as `held`.
        line["hold_status"] = {"hold_available": True, "hold_scope": "proposal", "state": "expired" if lapsed else "held",
                               "hold_expires_at": proposal.get("expires_at")}
    elif status == "accepted":
        line["hold_status"] = {"state": "converted"}
    ext = pur.get("ext", {}).get("nfa_op_adcp", {})
    if "line_item_id" in ext:
        line["line_item_id"] = ext["line_item_id"]
    # Row 3/4: seller identity comes from the connector's configured endpoint, never from the payload.
    seller = next(({"seller_id": k, "seller_name": v["seller_name"]} for k, v in ctx.get("identity_map", {}).items()
                   if seller_endpoint and v["adcp_endpoint"] == seller_endpoint), {})
    if not seller:
        warnings.append("seller endpoint not in identity_map; seller_id omitted")
    op_view = {
        "proposal": {
            "proposal_id": f"bridge:adcp/{proposal['proposal_id']}",
            **seller,
            "version": 2 if proposal.get("parent_proposal_id") else 1,
            "type": "custom",
            "status": op_status,
            "description": proposal.get("description") or proposal.get("name"),
            **({"valid_until": proposal["expires_at"]} if status == "draft" and proposal.get("expires_at") else {}),
        },
        "line_items": [line],
        "ext": {"nfa_op_adcp": {"terms_digest": stated, "source_protocol": "adcp/3.2", "pricing_option_id": pur.get("pricing_option_id"),
                                "product_id": pur.get("product_id"), "version_basis": "observed parent depth (minimum)"}},
    }
    if not proposal.get("description"):
        warnings.append("description absent; OP view falls back to name")
    return {"name": name, "direction": "adcp_to_op", "evidence": evidence,
            "decision": "supported" if not blockers else "inspection_only",
            "dispatched": False, "digest": {"stated": stated, "recomputed": recomputed, "match": digest_ok},
            "blocking_reasons": blockers, "warnings": warnings, "fields": fields, "op_view": plain(op_view)}


# ---------- schema validation (AdCP 3.2.7, offline) ----------

def schema_validator():
    from jsonschema import Draft7Validator
    from referencing import Registry, Resource
    from referencing.jsonschema import DRAFT7
    resources = []
    for f in SCHEMAS.rglob("*.json"):
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        if isinstance(doc, dict) and isinstance(doc.get("$id"), str):
            resources.append((doc["$id"], Resource.from_contents(doc, default_specification=DRAFT7)))
    registry = Registry().with_resources(resources)
    root = json.loads((SCHEMAS / "core" / "canonical-proposal.json").read_text(encoding="utf-8"))
    return Draft7Validator(root, registry=registry)


def validate_proposal(validator, proposal: dict) -> list[str]:
    return [f"{'/' + '/'.join(map(str, e.absolute_path))}: {e.message[:200]}" for e in validator.iter_errors(proposal)]


# ---------- inputs ----------

def load_yaml(path: Path):
    return yaml.load(path.read_text(encoding="utf-8"), Loader=DecimalLoader)


def guide_proposals() -> list[tuple[int, dict]]:
    text = GUIDE.read_text(encoding="utf-8")
    found = []
    for m in re.finditer(r"```json\n(.*?)\n```", text, re.S):
        try:
            doc = json.loads(m.group(1), parse_float=Decimal)
        except json.JSONDecodeError:
            continue
        line = text[: m.start()].count("\n") + 2

        def walk(o):
            if isinstance(o, dict):
                if "commercial_terms" in o and "terms_digest" in o and "proposal_status" in o:
                    found.append((line, o))
                for v in o.values():
                    walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)
        walk(doc)
    return found


# Every difference a round trip is allowed to produce, with the rule that causes it.
EXPECTED_LOSS = {
    "/proposal/valid_until": "Row 8.b/43: a 3.2 draft has one expires_at = earliest of valid_until and price_valid_until, so the offer window narrows to the price clock.",
    "/line_items/0/pricing/0/price_valid_until": "Row 43: a draft AdCP rate holds nothing, so price_valid_until is not projected back from a draft.",
    "/line_items/0/pricing/0/gross_rate": "Row 40: 3.2.7 price_breakdown needs at least one adjustment, so an unadjusted list price is not carried.",
    "/line_items/0/hold_status": "Row 49: a 3.2 draft has no hold; seller hold capability and duration are not on the AdCP proposal.",
}


def round_trip(golden_report: dict, ctx: dict) -> dict:
    adcp = golden_report["projection"]
    back = evaluate_adcp("round trip: golden -> AdCP -> OP", json.loads(json.dumps(adcp), parse_float=Decimal), ctx,
                         "fixture", catalog_channel="display", seller_endpoint="fixture://seller/mcp")
    golden = load_yaml(FIXTURES / "golden-display-direct.yaml")
    src_p, src_li = golden["proposal"], golden["line_items"][0]
    out_p, out_li = back["op_view"]["proposal"], back["op_view"]["line_items"][0]
    checks = [
        ("/line_items/0/line_item_id", src_li["line_item_id"], out_li["line_item_id"]),
        ("/line_items/0/channel", src_li["channel"], out_li["channel"]),
        ("/line_items/0/pricing/0/cost_method", "CPM", out_li["pricing"][0]["cost_method"]),
        ("/line_items/0/pricing/0/agreed_rate", str(src_li["pricing"][0]["agreed_rate"]), out_li["pricing"][0]["agreed_rate"]),
        ("/line_items/0/pricing/0/gross_rate", str(src_li["pricing"][0]["gross_rate"]), out_li["pricing"][0].get("gross_rate")),
        ("/line_items/0/pricing/0/currency", src_li["pricing"][0]["currency"], out_li["pricing"][0]["currency"]),
        ("/line_items/0/commitment/amount", str(src_li["commitment"]["amount"]), out_li["commitment"]["amount"]),
        ("/line_items/0/commitment/currency", src_li["commitment"]["currency"], out_li["commitment"]["currency"]),
        ("/line_items/0/commitment/flight_start", src_li["commitment"]["flight_start"], out_li["commitment"]["flight_start"]),
        ("/line_items/0/commitment/flight_end", src_li["commitment"]["flight_end"], out_li["commitment"]["flight_end"]),
        ("/line_items/0/min_spend", str(src_li["min_spend"]), out_li.get("min_spend")),
        ("/line_items/0/commitment_bounds", plain(src_li["commitment_bounds"]), out_li.get("commitment_bounds")),
        ("/line_items/0/transaction_mechanism", src_li["transaction_mechanism"]["included"][0], out_li["transaction_mechanism"]),
        ("/proposal/description", src_p["description"], out_p["description"]),
        ("/proposal/valid_until", src_p["valid_until"], out_p.get("valid_until")),
        ("/line_items/0/pricing/0/price_valid_until", src_li["pricing"][0]["price_valid_until"], out_li["pricing"][0].get("price_valid_until")),
        ("/proposal/seller_id", src_p["seller_id"], out_p.get("seller_id")),
        ("/line_items/0/hold_status", plain(src_li["hold_status"]), out_li.get("hold_status")),
    ]

    def same(a, b):
        if isinstance(a, dict) and isinstance(b, dict):
            return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
        try:
            return Decimal(str(a)) == Decimal(str(b))
        except Exception:
            return a == b

    results = [{"pointer": p, "source": a, "returned": b, "preserved": same(a, b),
                "declared_loss": None if same(a, b) else EXPECTED_LOSS.get(p, "UNDECLARED LOSS")} for p, a, b in checks]
    return {"name": back["name"], "digest": back["digest"], "decision": back["decision"],
            "blocking_reasons": back["blocking_reasons"], "fields": results, "op_view": back["op_view"]}


def main() -> int:
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    policy = Policy(manifest)
    ctx = json.loads((FIXTURES / "context.json").read_text(encoding="utf-8"))
    validator = schema_validator() if SCHEMAS.exists() else None

    op_reports = []
    golden = load_yaml(FIXTURES / "golden-display-direct.yaml")
    golden_report = evaluate_op("golden fixture: display, DIRECT_IO, fixed CPM (synthetic)", golden, ctx, policy, "fixture")
    if golden_report["projection"] and validator:
        golden_report["schema_errors"] = validate_proposal(validator, json.loads(json.dumps(golden_report["projection"])))
    op_reports.append(golden_report)
    if OP_SRC.exists():
        prop = load_yaml(OP_SRC / "examples" / "proposal.yaml")
        for ex in ("display", "ctv", "audio"):
            li = load_yaml(OP_SRC / "examples" / f"line-item-{ex}.yaml")
            op_reports.append(evaluate_op(f"upstream example: proposal.yaml + line-item-{ex}.yaml", {"proposal": prop, "line_items": [li]},
                                          ctx, policy, "upstream_example"))

    adcp_reports = []
    if GUIDE.exists():
        for line, prop in guide_proposals():
            r = evaluate_adcp(f"AdCP 3.2.7 guide L{line}: {prop['proposal_id']} ({prop['proposal_status']})", prop, ctx, "upstream_example")
            if validator:
                r["schema_errors"] = validate_proposal(validator, json.loads(jcs(prop)))
            adcp_reports.append(r)

    report = {
        "generated_by": "scripts/policy_dryrun.py",
        "profile_id": manifest["profile_id"],
        "manifest_version": manifest["manifest_version"],
        "sources": manifest["sources"],
        "evaluated_at": ctx["evaluated_at"],
        "note": "Phase 0 policy dry run. No network, no upstream code, nothing dispatched. Fixture results are simulated.",
        "op_to_adcp": op_reports,
        "adcp_to_op": adcp_reports,
        "round_trip": round_trip(golden_report, ctx) if golden_report["projection"] else None,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    for r in op_reports + adcp_reports:
        extra = f" digest={'ok' if r.get('digest', {}).get('match') else 'MISMATCH'}" if "digest" in r else ""
        schema = f" schema_errors={len(r['schema_errors'])}" if "schema_errors" in r else ""
        print(f"{r['direction']:10} {r['decision']:15} blockers={len(r['blocking_reasons']):2}{extra}{schema}  {r['name']}")
    if report["round_trip"]:
        rt = report["round_trip"]
        print(f"round trip preserved {sum(f['preserved'] for f in rt['fields'])}/{len(rt['fields'])}; digest {'ok' if rt['digest']['match'] else 'MISMATCH'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
