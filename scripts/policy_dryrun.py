#!/usr/bin/env python3
"""Phase 0 dry run: evaluate docs/field-policy.json against real inputs in both directions.

This is a harness that tests the field policy, not the bridge. PROPOSAL.md §9 calls for one mapping
core in TypeScript; retire this script once Phase 1 has that core and these regression cases ported.

Inputs (all local, no network):
  OP -> AdCP  the synthetic golden fixture plus the three upstream OpenProposal line-item examples
              (proposal.yaml joined to each line item in the private wrapper, DECISIONS D-04)
  AdCP -> OP  every CanonicalProposal with a terms_digest found in the AdCP v3.2.7 negotiation guide
  Round trip  golden fixture -> AdCP draft -> OpenProposal view, compared field by field

Writes docs/dryrun/report.json. Run from the repo root: python -I scripts/policy_dryrun.py
Dependencies: requirements-dev.txt (PyYAML, jsonschema, referencing).
"""
from __future__ import annotations

import base64
from datetime import datetime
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
# Selectable/settable composition and targeting terms. Each present term must be enforced exactly by
# the configured product (D-12); there is no AdCP field v0.1 can carry them in.
COMPOSITION = ("properties", "environments", "audiences", "activation_route", "formats", "production",
               "geo", "device", "daypart")
SETTABLE = ("geo", "device", "daypart")
OFFER_STATES = ("published", "under_review")  # D-07: the only OP states that are live offers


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
    """ECMAScript Number::toString, as RFC 8785 requires. Python's repr gives the same shortest round-trip digits."""
    if not math.isfinite(x):
        raise ValueError("non-finite number")
    if x == 0:
        return "0"
    mant, _, exp = repr(abs(x)).partition("e")
    whole, _, frac = mant.partition(".")
    digits = whole + frac
    n = len(whole) + int(exp or 0)          # value = 0.digits * 10**n
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0")
    k = len(digits)
    sign = "-" if x < 0 else ""
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + ("+" if e > 0 else "-") + str(abs(e))


def number(value) -> Decimal | None:
    """Normalize a permitted numeric input (YAML int or exact decimal) before validation. Bools, floats and strings are not money."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, Decimal) and value.is_finite():
        return value
    return None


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
        # RFC 8785 numbers are IEEE-754 doubles: 10**21 serializes as 1e+21; an integer a double cannot hold is an error.
        f = float(value)
        if int(f) != value:
            raise ValueError(f"integer {value} is not exactly representable as an IEEE-754 double")
        return es_number(f)
    if isinstance(value, float):
        return es_number(value)
    if isinstance(value, Decimal):
        f = float(value)
        if Decimal(es_number(f)) != value:
            raise ValueError(f"{value} is not exactly representable as an IEEE-754 double")
        return es_number(f)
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


def instant(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def is_instant(v) -> bool:
    return isinstance(v, str) and bool(INSTANT.match(v))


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

AMBIGUOUS = object()


def effective(value):
    """Effective value of a selectable/settable term, as a sorted list.

    selectable: explicit included[]; settable: a bare value. Bounds without a chosen value (allowed[], min/max)
    are AMBIGUOUS: the draft does not say whether that means 'all allowed' or 'no constraint' (SOURCE_REVIEW A-6).
    """
    if isinstance(value, dict):
        if "included" in value:
            return sorted(str(x) for x in value["included"])
        if "allowed" in value or "min" in value or "max" in value:
            return AMBIGUOUS
        return AMBIGUOUS
    if isinstance(value, list):
        return sorted(str(x) for x in value)
    return [str(value)]


def contains_catalog_ref(value) -> bool:
    if isinstance(value, dict):
        return "catalog_ref" in value or any(contains_catalog_ref(v) for v in value.values())
    if isinstance(value, list):
        return any(contains_catalog_ref(v) for v in value)
    return False


def match_product(li: dict, terms: dict, ctx: dict):
    """D-12: exactly one configured product must enforce every present composition term, field for field."""
    hits = []
    for pid, prod in ctx.get("product_catalog", {}).items():
        enforced = {k: sorted(v) for k, v in prod.get("enforces", {}).items()}
        if prod.get("channel") == li.get("channel") and enforced == terms:
            hits.append((pid, prod))
    return hits


def evaluate_op(name: str, wrapper: dict, ctx: dict, policy: Policy, evidence: str) -> dict:
    fields, blockers = [], []
    proposal = wrapper.get("proposal") or {}
    items = wrapper.get("line_items") or []
    selections = wrapper.get("selections") or {}
    now = instant(ctx["evaluated_at"])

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

    # ---- proposal level ----
    for key, value in proposal.items():
        row = policy.row("proposal", key)
        if key in ("valid_from", "valid_until"):
            record(f"8.{'a' if key == 'valid_from' else 'b'}", f"/proposal/{key}", policy.leaf(8, key), value)
            if not is_instant(value):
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

    # Eligibility (D-07, D-09): one check on state and clocks before any projection.
    if proposal.get("status") not in OFFER_STATES:
        block("6", "/proposal/status", f"Proposal status `{proposal.get('status')}` is not a live offer; only {list(OFFER_STATES)} are executable.")
    vf, vu = proposal.get("valid_from"), proposal.get("valid_until")
    if is_instant(vf) and instant(vf) > now:
        block("8.a", "/proposal/valid_from", f"Offer is not valid until {vf} (evaluation clock {ctx['evaluated_at']}).")
    if is_instant(vu) and instant(vu) <= now:
        block("8.b", "/proposal/valid_until", f"Offer expired at {vu}.")
    if is_instant(vf) and is_instant(vu) and instant(vu) <= instant(vf):
        block("8.b", "/proposal/valid_until", "Offer window ends before it starts.")

    if len(items) != 1:
        block("S4", "/line_items", f"Exactly one line item is executable; got {len(items)}.")
    product = None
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
        if status not in OFFER_STATES:
            block("17", f"{base}/status", f"Line status `{status}` is not a live offer.")
        if li.get("channel") != "display":
            block("18", f"{base}/channel", f"Channel `{li.get('channel')}` is not executable in v0.1 (display only).")
        if contains_catalog_ref(li):
            block("S3", base, "Unresolved catalog_ref; no resolver is configured (OQ-2).")

        # Composition and targeting (D-12): selections must equal the declared default; every present term
        # must be enforced exactly by one configured product, or execution blocks. Nothing is silently dropped.
        terms = {}
        for k in COMPOSITION:
            if k not in li:
                continue
            eff = effective(li[k])
            if eff is AMBIGUOUS:
                block("S2" if k in SETTABLE else "S1", f"{base}/{k}",
                      "Declaration without an explicit included/default value; the draft leaves its meaning open (A-6).")
                continue
            terms[k] = eff
        for k, chosen in selections.items():
            if k not in COMPOSITION:
                block("S1", f"/selections/{k}", f"`{k}` is not a selectable or settable term this profile executes.")
                continue
            chosen_eff = effective(chosen)
            if k not in terms or chosen_eff != terms[k]:
                block("S1", f"/selections/{k}", f"Selection {plain(chosen)} differs from the seller's declared default; v0.1 executes defaults only (D-12).")
            fields.append({"rule": "S1", "pointer": f"/selections/{k}", "classification": "extension", "adcp_target": None,
                           "verdict": "extension", "value": plain(chosen), "reason": "Buyer selection sidecar (D-12)."})
        hits = match_product(li, terms, ctx)
        if len(hits) == 1:
            product = hits[0]
        elif not hits:
            block("19", f"{base}/properties",
                  f"No configured product enforces exactly {plain(terms)} on channel `{li.get('channel')}`; unenforced terms are not dropped (D-12).")
        else:
            block("19", f"{base}/properties", f"{len(hits)} configured products match; the mapping is ambiguous.")
        for fmt in terms.get("formats", []):
            if fmt not in ctx.get("format_map", {}):
                block("26", f"{base}/formats", f"Format `{fmt}` has no configured format option mapping (OQ-4).")
        if "formats" not in terms:
            block("26", f"{base}/formats", "No included format.")

        pricing = li.get("pricing") or []
        if len(pricing) != 1:
            block("38.a", f"{base}/pricing", "Exactly one pricing row is executable.")
        currency = None
        for j, prow in enumerate(pricing[:1]):
            p = f"{base}/pricing/{j}"
            if prow.get("cost_method") != "CPM":
                block("39", f"{p}/cost_method", "Only CPM is executable.")
            agreed, gross = number(prow.get("agreed_rate")), number(prow.get("gross_rate"))
            if "agreed_rate" not in prow:
                block("41", f"{p}/agreed_rate", "No seller-provenanced agreed_rate; the bridge never computes one.")
            elif agreed is None or agreed <= 0:
                block("41", f"{p}/agreed_rate", "Rate must be a positive number.")
            elif gross != agreed:
                block("40", f"{p}/gross_rate", "gross_rate differs from agreed_rate; fees or discounts cannot be inferred (U-05).")
            currency = prow.get("currency")
            if not (isinstance(currency, str) and re.fullmatch(r"[A-Z]{3}", currency)):
                block("44", f"{p}/currency", "ISO-4217 alpha code required.")
            pvu = prow.get("price_valid_until")
            if pvu is not None and not is_instant(pvu):
                block("43", f"{p}/price_valid_until", "Must be an RFC 3339 instant.")
            elif is_instant(pvu) and instant(pvu) <= now:
                block("43", f"{p}/price_valid_until", f"Posted rate expired at {pvu}.")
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
            fs, fe = c.get("flight_start"), c.get("flight_end")
            for k, v in (("flight_start", fs), ("flight_end", fe)):
                if not is_instant(v):
                    block(f"48.{'d' if k == 'flight_start' else 'e'}", f"{base}/commitment/{k}",
                          f"`{v}` is not an RFC 3339 instant with offset; no time zone is guessed (D-10).")
            if is_instant(fs) and is_instant(fe):
                if instant(fe) <= instant(fs):
                    block("48.e", f"{base}/commitment/flight_end", "Flight ends before it starts.")
                elif instant(fe) <= now:
                    block("48.e", f"{base}/commitment/flight_end", f"Flight already ended at {fe}.")
            amount = number(c.get("amount"))
            bounds = {k: number(v) for k, v in (li.get("commitment_bounds") or {}).items()}
            if amount is None or amount <= 0:
                block("48.b", f"{base}/commitment/amount", "Amount must be a positive number.")
            else:
                if bounds.get("min_budget") is not None and amount < bounds["min_budget"] or \
                        bounds.get("max_budget") is not None and amount > bounds["max_budget"]:
                    block("47.a", f"{base}/commitment/amount", "Outside commitment_bounds.")
                ms = number(li.get("min_spend"))
                if "min_spend" in li and (ms is None or amount < ms):
                    block("50", f"{base}/commitment/amount", "Below min_spend.")
        hold = li.get("hold_status") or {}
        if hold.get("state") in ("held", "converted", "requested"):
            block("49.d", f"{base}/hold_status/state",
                  f"Source asserts `{hold['state']}`. A hold needs a backend receipt; the bridge never accepts a self-declared hold (D-08).")
        mech = effective(li.get("transaction_mechanism")) if "transaction_mechanism" in li else None
        if mech != ["DIRECT_IO"]:
            block("63", f"{base}/transaction_mechanism",
                  f"Included mechanism {mech} is not executable. v0.1 executes only DIRECT_IO, a fixed-price direct order; PG and deals need deal-id issuance, and auctions are not fixed-price (D-11).")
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
    projection = record_ = None
    if not unique:
        projection, record_ = project_to_adcp(wrapper, ctx, product)
    return {"name": name, "direction": "op_to_adcp", "evidence": evidence,
            "decision": "supported" if not unique else "unsupported",
            "dispatched": False, "blocking_reasons": unique, "fields": fields,
            "projection": plain(projection) if projection else None, "bridge_record": record_}


def project_to_adcp(wrapper: dict, ctx: dict, product) -> tuple[dict, dict]:
    """Direction A: the bridge acts as the (fixture) seller agent and authors a 3.2 draft CanonicalProposal.

    Returns the proposal and the bridge's id-map record. The record holds identities only; every commercial
    term must survive through the AdCP proposal itself.
    """
    p, li = wrapper["proposal"], wrapper["line_items"][0]
    price, c = li["pricing"][0], li["commitment"]
    product_id, prod = product
    pricing = {
        "pricing_option_id": prod["pricing_option_id"],
        "pricing_model": "cpm",
        "currency": price["currency"],
        "fixed_price": wire_number(number(price["agreed_rate"])),
        # gross_rate == agreed_rate is enforced above. 3.2.7 price_breakdown requires >= 1 adjustment,
        # so an unadjusted list price cannot be carried; gross_rate is a declared loss (row 40).
    }
    if "min_spend" in li:
        pricing["min_spend_per_package"] = wire_number(number(li["min_spend"]))
    terms = {
        "brand": ctx["buyer"]["brand"],
        "purchases": [{
            "product_id": product_id,
            "pricing_option_id": prod["pricing_option_id"],
            "pricing": pricing,
            "format_option_refs": [ctx["format_map"][f] for f in effective(li["formats"])],
            "start_time": c["flight_start"],
            "end_time": c["flight_end"],
            "ext": {"nfa_op_adcp": {"line_item_id": li["line_item_id"]}},
        }],
        "start_time": c["flight_start"],
        "end_time": c["flight_end"],
        "total_budget": {"amount": wire_number(number(c["amount"])), "currency": c["currency"]},
    }
    clocks = [x for x in (p.get("valid_until"), price.get("price_valid_until")) if x]
    proposal = {
        "proposal_id": f"bridge:{p['proposal_id']}@{p.get('version', 1)}",
        "proposal_kind": "new_media_buy",
        "proposal_status": "draft",
        "name": f"{p['seller_name']}: {li['line_item_id']}",
        "description": p["description"],
        "commercial_terms": terms,
        "terms_digest": terms_digest(terms),
    }
    if clocks:
        proposal["expires_at"] = min(clocks, key=instant)
    # commitment_bounds are validated above, not projected: AdCP total_budget_guidance is a seller
    # recommendation, not a permitted commitment envelope (row 47.a).
    record_ = {"adcp_proposal_id": proposal["proposal_id"], "op_proposal_id": p["proposal_id"],
               "brief_ref": p.get("brief_ref"), "commitment_idempotency_key": c.get("idempotency_key"),
               "correlation_id": li.get("correlation_id")}
    return proposal, record_


# ---------- AdCP -> OP ----------

ADCP_PROJECTED = {
    "/proposal_id": ("1", "derived_by_profile"), "/parent_proposal_id": ("2", "derived_by_profile"),
    "/proposal_status": ("6", "derived_by_profile"), "/description": ("11", "exact"), "/name": ("11", "derived_by_profile"),
    "/expires_at": ("8.b / 43 / 49.e", "derived_by_profile"), "/proposal_kind": ("5", "derived_by_profile"),
    "/terms_digest": ("N-01", "extension"), "/commercial_terms/brand": ("D-06", "unsupported"),
    "/commercial_terms/start_time": ("48.d", "extension"), "/commercial_terms/end_time": ("48.e", "extension"),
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
    "/total_budget_guidance": ("47.a", "extension"),
    "/media_buy_id": ("D-07", "extension"), "/accepted_at": ("D-07", "extension"),
}
ADCP_BLOCKING = ("/commercial_terms/frequency_cap", "/commercial_terms/bidding", "/commercial_terms/pacing",
                 "/commercial_terms/budget_allocation", "/commercial_terms/daily_budget_cap", "/commercial_terms/cancellation_terms",
                 "/commercial_terms/change_terms", "/commercial_terms/reporting_commitments", "/insertion_order",
                 "/commercial_terms/purchases/0/targeting_overlay", "/commercial_terms/purchases/0/performance_standards",
                 "/commercial_terms/purchases/0/measurement_terms", "/commercial_terms/purchases/0/budget",
                 "/commercial_terms/purchases/0/optimization_goals", "/commercial_terms/definition_pins", "/hold_policy")

# Every field the OpenProposal view must carry before it can be called complete (profile requiredness, D-04).
REQUIRED_OP = ("/proposal/proposal_id", "/proposal/version", "/proposal/seller_id", "/proposal/seller_name", "/proposal/type",
               "/proposal/status", "/proposal/description", "/proposal/brief_ref",
               "/line_items/0/line_item_id", "/line_items/0/status", "/line_items/0/channel", "/line_items/0/properties",
               "/line_items/0/formats", "/line_items/0/pricing/0/cost_method", "/line_items/0/pricing/0/agreed_rate",
               "/line_items/0/pricing/0/currency", "/line_items/0/commitment/basis", "/line_items/0/commitment/amount",
               "/line_items/0/commitment/currency", "/line_items/0/commitment/flight_start", "/line_items/0/commitment/flight_end",
               "/line_items/0/commitment/idempotency_key", "/line_items/0/transaction_mechanism")


def leaves(obj, prefix=""):
    if isinstance(obj, dict) and obj:
        for k, v in obj.items():
            yield from leaves(v, f"{prefix}/{k}")
    elif isinstance(obj, list) and obj and all(isinstance(x, dict) for x in obj) and not prefix.endswith("format_option_refs"):
        for i, v in enumerate(obj):
            yield from leaves(v, f"{prefix}/{i}")
    else:
        yield prefix, obj


def get_pointer(obj, pointer: str):
    cur = obj
    for part in pointer.strip("/").split("/"):
        if isinstance(cur, list):
            if not part.isdigit() or int(part) >= len(cur):
                return None
            cur = cur[int(part)]
        elif isinstance(cur, dict):
            if part not in cur:
                return None
            cur = cur[part]
        else:
            return None
    return cur


def has_acceptance_evidence(proposal: dict, ctx: dict) -> bool:
    """D-07: the one evidence check behind both OP `agreed` and hold `converted`.

    Evidence is a seller-authored accepted snapshot (media_buy_id + accepted_at, as get_media_buys returns it)
    or a recorded accept_proposal success for this proposal id.
    """
    return bool(proposal.get("media_buy_id") and proposal.get("accepted_at")) or \
        proposal.get("proposal_id") in ctx.get("acceptance_records", [])


def evaluate_adcp(name: str, proposal: dict, ctx: dict, evidence: str, seller_endpoint: str | None = None) -> dict:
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
            reason = {"D-06": "AdCP requires a brand; OpenProposal has no brand field, so it is lost in the OP view.",
                      "47.a": "Seller recommendation, not a permitted commitment envelope; kept in ext, never commitment_bounds."}.get(rule)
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
    prod = ctx.get("product_catalog", {}).get(pur.get("product_id"))
    channel = prod.get("channel") if prod else None
    if prod is None:
        blockers.append({"rule": "18", "pointer": "/commercial_terms/purchases/0/product_id",
                         "reason": f"No product catalog context for `{pur.get('product_id')}`, so channel, properties and formats cannot be derived."})
    elif channel != "display":
        blockers.append({"rule": "18", "pointer": "/commercial_terms/purchases/0/product_id", "reason": f"Channel `{channel}` is not executable."})

    # Flight (rows 48.d/e): the purchase's resolved window is the line item's flight. The MediaBuy window
    # is kept in ext; a purchase outside it is incoherent and blocks.
    outer_s, outer_e = terms.get("start_time"), terms.get("end_time")
    fs, fe = pur.get("start_time") or outer_s, pur.get("end_time") or outer_e
    for p_, v in (("/commercial_terms/purchases/0/start_time", fs), ("/commercial_terms/purchases/0/end_time", fe)):
        if not is_instant(v):
            blockers.append({"rule": "48.d", "pointer": p_, "reason": f"`{v}` (or `asap`) cannot be projected as an OP flight instant."})
    if all(is_instant(x) for x in (fs, fe, outer_s, outer_e)):
        if instant(fs) < instant(outer_s) or instant(fe) > instant(outer_e):
            blockers.append({"rule": "48.d", "pointer": "/commercial_terms/purchases/0", "reason": "Purchase window falls outside the MediaBuy window."})
        if instant(fe) <= instant(fs):
            blockers.append({"rule": "48.e", "pointer": "/commercial_terms/purchases/0/end_time", "reason": "Purchase ends before it starts."})

    # State (D-07) with one evidence check for both `agreed` and `converted`.
    now = instant(ctx["evaluated_at"])
    accepted_ok = status == "accepted" and has_acceptance_evidence(proposal, ctx)
    lapsed = status in ("draft", "committed") and is_instant(proposal.get("expires_at")) and instant(proposal["expires_at"]) <= now
    op_status = {"draft": "published", "committed": "published"}.get(status)
    if status == "accepted":
        if accepted_ok:
            op_status = "agreed"
        else:
            blockers.append({"rule": "D-07", "pointer": "/proposal_status",
                             "reason": "`accepted` without acceptance evidence (seller snapshot with media_buy_id and accepted_at, or a recorded accept_proposal success). Neither `agreed` nor `converted` is projected."})
    if lapsed:
        op_status = "expired"
        blockers.append({"rule": "D-07", "pointer": "/expires_at",
                         "reason": f"expires_at {proposal['expires_at']} is before the evaluation clock {ctx['evaluated_at']}."})

    price_row = {"cost_method": "CPM" if pricing.get("pricing_model") == "cpm" else str(pricing.get("pricing_model", "")).upper(),
                 "agreed_rate": pricing.get("fixed_price"), "currency": pricing.get("currency")}
    if "price_breakdown" in pricing:
        price_row["gross_rate"] = pricing["price_breakdown"]["list_price"]
    if status == "committed":
        price_row["price_valid_until"] = proposal.get("expires_at")
    rec = ctx.get("bridge_records", {}).get(proposal["proposal_id"], {})
    commitment = {"basis": "spend", "amount": terms.get("total_budget", {}).get("amount"),
                  "currency": terms.get("total_budget", {}).get("currency"), "flight_start": fs, "flight_end": fe}
    if rec.get("commitment_idempotency_key"):
        commitment["idempotency_key"] = rec["commitment_idempotency_key"]
    line = {
        "line_item_id": f"{proposal['proposal_id']}/purchase/0",
        "status": op_status,
        "channel": channel,
        "pricing": [price_row],
        "commitment": commitment,
        "external_references": [{"system": "adcp", "namespace": seller_endpoint or "unknown-seller-endpoint", "id": proposal["proposal_id"], "role": "proposal"}],
        "transaction_mechanism": ["DIRECT_IO"],
        "visibility": "named",
    }
    if prod:
        enforced = prod.get("enforces", {})
        refs = pur.get("format_option_refs") or []
        fmt_ids = sorted(k for k, v in ctx.get("format_map", {}).items() if v in refs)
        if len(fmt_ids) != len(refs):
            blockers.append({"rule": "26", "pointer": "/commercial_terms/purchases/0/format_option_refs", "reason": "A format option ref has no configured OP format id."})
        if sorted(enforced.get("formats", [])) != fmt_ids:
            blockers.append({"rule": "26", "pointer": "/commercial_terms/purchases/0/format_option_refs", "reason": "Purchase formats differ from what the configured product enforces."})
        for k in COMPOSITION:
            if k in enforced:
                line[k] = sorted(enforced[k])  # bare seller-set value (OP §3.1), never an invented option space
    if "min_spend_per_package" in pricing:
        line["min_spend"] = pricing["min_spend_per_package"]
    if status == "committed" and "hold_policy" not in proposal:
        # 3.2: a committed proposal is backed by an inventory hold (N-04). A 3.3 hold_policy may mean
        # terms-only, which is a separately negotiated feature and never projects as `held`.
        line["hold_status"] = {"hold_available": True, "hold_scope": "proposal", "state": "expired" if lapsed else "held",
                               "hold_expires_at": proposal.get("expires_at")}
    elif accepted_ok:
        line["hold_status"] = {"state": "converted"}
    if op_status is None:
        del line["status"]
    ext_li = pur.get("ext", {}).get("nfa_op_adcp", {})
    if "line_item_id" in ext_li:
        line["line_item_id"] = ext_li["line_item_id"]
    if rec.get("correlation_id"):
        line["correlation_id"] = rec["correlation_id"]
    # Row 3/4: seller identity comes from the connector's configured endpoint, never from the payload.
    seller = next(({"seller_id": k, "seller_name": v["seller_name"]} for k, v in ctx.get("identity_map", {}).items()
                   if seller_endpoint and v["adcp_endpoint"] == seller_endpoint), {})
    op_proposal = {
        "proposal_id": rec.get("op_proposal_id") or f"bridge:adcp/{proposal['proposal_id']}",
        **seller,
        "version": 2 if proposal.get("parent_proposal_id") else 1,
        "type": "custom",
        "status": op_status,
        "description": proposal.get("description") or proposal.get("name"),
    }
    if op_status is None:
        del op_proposal["status"]
    if rec.get("brief_ref"):
        op_proposal["brief_ref"] = rec["brief_ref"]
    if status == "draft" and proposal.get("expires_at"):
        op_proposal["valid_until"] = proposal["expires_at"]
    ext = {"terms_digest": stated, "source_protocol": "adcp/3.2", "adcp_status": status,
           "pricing_option_id": pur.get("pricing_option_id"), "product_id": pur.get("product_id"),
           "version_basis": "observed parent depth (minimum)"}
    if (outer_s, outer_e) != (fs, fe):
        ext["media_buy_window"] = {"start_time": outer_s, "end_time": outer_e}
    if proposal.get("total_budget_guidance"):
        ext["total_budget_guidance"] = proposal["total_budget_guidance"]
    if accepted_ok and proposal.get("media_buy_id"):
        ext["acceptance_evidence"] = {"media_buy_id": proposal["media_buy_id"], "accepted_at": proposal.get("accepted_at")}
    op_view = {"proposal": op_proposal, "line_items": [line], "ext": {"nfa_op_adcp": ext}}
    if not proposal.get("description"):
        warnings.append("description absent; OP view falls back to name")
    if not seller:
        warnings.append("seller endpoint not in identity_map; seller_id omitted")
    missing = [p for p in REQUIRED_OP if get_pointer(op_view, p) in (None, [], "")]
    for p in missing:
        blockers.append({"rule": "completeness", "pointer": p, "reason": "Required OpenProposal field has no authoritative source; the view is inspection-only."})
    return {"name": name, "direction": "adcp_to_op", "evidence": evidence,
            "decision": "supported" if not blockers else "inspection_only",
            "dispatched": False, "digest": {"stated": stated, "recomputed": recomputed, "match": digest_ok},
            "missing_required": missing, "blocking_reasons": blockers, "warnings": warnings, "fields": fields,
            "op_view": plain(op_view)}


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


# ---------- round trip ----------

# Every difference a round trip may produce, by pointer prefix, with the rule that causes it. The test fails on
# any difference not listed here and on any entry here that no longer occurs.
EXPECTED_LOSS = {
    "/proposal/valid_from": "Row 8.a: AdCP has no offer-start field.",
    "/proposal/valid_until": "Rows 8.b/43: a 3.2 draft has one expires_at = earliest of valid_until and price_valid_until, so the offer window narrows to the price clock.",
    "/line_items/0/pricing/0/price_valid_until": "Row 43: a draft AdCP rate holds nothing, so price_valid_until is not projected back from a draft.",
    "/line_items/0/pricing/0/gross_rate": "Row 40: 3.2.7 price_breakdown needs at least one adjustment, so an unadjusted list price is not carried.",
    "/line_items/0/hold_status": "Row 49: a 3.2 draft has no hold; seller hold capability and duration are not on the AdCP proposal.",
    "/line_items/0/commitment_bounds": "Row 47.a: bounds are validated, not projected; AdCP total_budget_guidance is advice, not an envelope.",
    "/line_items/0/properties": "Row 19 / S1: the option space (available[]) is not reconstructable; the included set returns as a bare seller-set value (checked separately).",
    "/line_items/0/formats": "Row 26 / S1: as properties.",
    "/line_items/0/transaction_mechanism": "Row 63 / S1: as properties.",
}
# Fields the OP view adds that have no source counterpart (bridge-derived, labelled).
BRIDGE_ADDED = ("/ext", "/line_items/0/external_references")
COLLAPSED = ("properties", "formats", "transaction_mechanism")


def round_trip(golden_report: dict, ctx: dict) -> dict:
    adcp = json.loads(json.dumps(golden_report["projection"]), parse_float=Decimal)
    rec = golden_report["bridge_record"]
    rt_ctx = dict(ctx, bridge_records={rec["adcp_proposal_id"]: rec})
    back = evaluate_adcp("round trip: golden -> AdCP -> OP", adcp, rt_ctx, "fixture", seller_endpoint="fixture://seller/mcp")
    golden = load_yaml(FIXTURES / "golden-display-direct.yaml")
    src = {"proposal": golden["proposal"], "line_items": golden["line_items"]}
    out = {"proposal": back["op_view"]["proposal"], "line_items": back["op_view"]["line_items"]}

    def same(a, b):
        if isinstance(a, list) and isinstance(b, list):
            return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
        if isinstance(a, (int, Decimal)) and not isinstance(a, bool) or isinstance(b, (int, Decimal)) and not isinstance(b, bool):
            try:
                return Decimal(str(a)) == Decimal(str(b))
            except Exception:
                return False
        return a == b

    s, o = dict(leaves(src)), dict(leaves(out))
    results, undeclared, used = [], [], set()
    for p in sorted(set(s) | set(o)):
        if any(p == b or p.startswith(b + "/") for b in BRIDGE_ADDED) and p not in s:
            continue
        ok = p in s and p in o and same(s[p], o[p])
        declared = next((k for k in EXPECTED_LOSS if p == k or p.startswith(k + "/")), None)
        if not ok:
            if declared:
                used.add(declared)
            else:
                undeclared.append(p)
        results.append({"pointer": p, "source": plain(s.get(p)), "returned": plain(o.get(p)), "preserved": ok,
                        "declared_loss": None if ok else (EXPECTED_LOSS[declared] if declared else "UNDECLARED LOSS")})
    semantic = []
    for k in COLLAPSED:
        want = effective(golden["line_items"][0].get(k))
        got = sorted(back["op_view"]["line_items"][0].get(k) or [])
        semantic.append({"field": k, "source_included": want, "returned": got, "equal": want == got})
    return {"name": back["name"], "digest": back["digest"], "decision": back["decision"],
            "missing_required": back["missing_required"], "blocking_reasons": back["blocking_reasons"],
            "fields": results, "undeclared": undeclared, "unused_declarations": sorted(set(EXPECTED_LOSS) - used),
            "collapsed_checks": semantic, "op_view": back["op_view"]}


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
        kept = sum(f["preserved"] for f in rt["fields"])
        print(f"round trip {rt['decision']}: {kept}/{len(rt['fields'])} leaves kept; undeclared={rt['undeclared']} "
              f"unused={rt['unused_declarations']} collapsed_ok={all(c['equal'] for c in rt['collapsed_checks'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
