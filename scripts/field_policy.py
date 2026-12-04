#!/usr/bin/env python3
"""Generate docs/field-policy.json and docs/FIELD_POLICY.md for profile nfa-op-adcp/fixed-cpm-v0.1.

Phase 0 artifact. Pure data plus checks; reads only the handoff field catalog. Run from the repo root:

    python scripts/field_policy.py          # write both files
    python scripts/field_policy.py --check  # fail if the files on disk are stale
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "handoff" / "openproposal-field-catalog.json"
OUT_JSON = ROOT / "docs" / "field-policy.json"
OUT_MD = ROOT / "docs" / "FIELD_POLICY.md"
OUT_PKG = ROOT / "packages" / "profile" / "src" / "field-policy.json"  # same bytes; imported by the TypeScript core

OP_COMMIT = "44dfaaf618736219426c311ec997b6d37e94b950"
ADCP_STABLE = {"label": "v3.2.12", "commit": "b3743fbb45931d78548614a9b5210016203f7f76"}
ADCP_33 = {"label": "v3.3.0", "commit": "77d5bcd58053111abd44e5911a1222bd677c0d9b"}

CLASSES = {
    "exact": "Value carried unchanged; only syntax-level validation (e.g. ISO-4217 code format).",
    "derived_by_profile": "Value computed, renamed or validated under a documented rule of this profile. Not an upstream mapping.",
    "extension": "Carried in a bridge-namespaced field (private wrapper sidecar or `ext.nfa_op_adcp`). Never used to hide an unenforced obligation.",
    "opaque_preserved": "Kept in the original source artifact bytes and parsed record; not projected. Inspection only.",
    "unsupported": "Semantics exist but v0.1 cannot carry them. Omitted from the projection and named in the loss report.",
    "forbidden": "The bridge must never produce, forward or accept this value in this direction.",
}

EFFECTS = {
    "required": "Executable conversion fails if absent or invalid.",
    "preserve": "No effect on execution; preserved and reported.",
    "block_if_present": "Execution is rejected before dispatch if the field is present with commercial or delivery effect (inspection still allowed).",
    "block_if_non_default": "Execution allowed only when the effective value is the seller's explicit included/default value; any other selection blocks before dispatch.",
    "validate": "Checked before dispatch (bounds, clocks, identity); a failing check blocks execution.",
    "reject_input": "A request carrying this value from the wrong party is rejected.",
}

OQ = {
    "OQ-1": "Per-field mutability in 3.0 (#2)",
    "OQ-2": "catalog_ref in 3.0 (#3)",
    "OQ-3": "Cross-channel guarantee comparability (#4)",
    "OQ-4": "Format registry coverage for audio/ctv/dooh (#5)",
    "OQ-5": "min_line_items / bundle purchase (#6)",
    "OQ-6": "payment_terms / invoicing_party as catalog refs (#7)",
    "OQ-7": "environments enum validation (#8)",
}

P = "/proposal"
L = "/line_items/*"
CP = "CanonicalProposal"
CT = "/commercial_terms"
PU = "/commercial_terms/purchases/0"

SELECTABLE_OQ = ["OQ-1"]

# Row-level policy. Keys:
#   o2a / a2o: (classification, target_or_source_pointer, reason)
#   authority, effect, oq, issues, adcp (baseline 3.2 unless noted), context, leaves
R: dict[int, dict] = {
    1: dict(o2a=("derived_by_profile", f"{CP}:/proposal_id via bridge id map", "AdCP proposal_id is minted by the seller agent per immutable snapshot. Map through a namespaced id table; never reuse the OP id as the AdCP id."),
            a2o=("derived_by_profile", f"{CP}:/proposal_id (lineage root)", "OP proposal_id = bridge-namespaced id of the AdCP lineage root (tenant, seller endpoint, root proposal_id)."),
            authority="seller agent (mints ids)", effect="required"),
    2: dict(o2a=("derived_by_profile", f"{CP}:/parent_proposal_id chain", "Each OP version maps to a new immutable AdCP snapshot with parent_proposal_id; AdCP has no revision counter."),
            a2o=("derived_by_profile", f"{CP}:/parent_proposal_id chain", "version = depth in the observed parent chain + 1, computed by the bridge and labelled bridge-derived."),
            authority="bridge (observed lineage)", effect="required"),
    3: dict(o2a=("derived_by_profile", "connector config: seller agent endpoint + account", "AdCP proposals carry no seller_id; seller identity is the authenticated agent endpoint. Requires an exact configured registry-to-endpoint mapping."),
            a2o=("derived_by_profile", "connector config", "Emitted only from a configured endpoint-to-registry mapping; absent mapping blocks the projection's executable form."),
            authority="configured identity mapping + authenticated seller", effect="required", context=["identity_map"]),
    4: dict(o2a=("opaque_preserved", None, "No AdCP proposal field. Never an authority lookup key."),
            a2o=("derived_by_profile", "connector config", "From the configured registry record, never from free text in the AdCP response."),
            authority="registry record (configured)", effect="preserve", context=["identity_map"]),
    5: dict(o2a=("derived_by_profile", "operation: request_proposals", "`custom` corresponds to a brief-driven request_proposals flow. `standard` (unsolicited shelf) has no AdCP proposal equivalent in 3.2; it is a published product offer, out of scope."),
            a2o=("derived_by_profile", None, "Always `custom`: every 3.2 proposal answers a request_proposals brief. 3.3 adds experimental `proposal_initiator` (seller-initiated); not used in v0.1."),
            authority="profile rule", effect="validate", issues=["#113"]),
    6: dict(o2a=("derived_by_profile", f"{CP}:/proposal_status", "Explicit state table only (DECISIONS D-07). OP `agreed` never yields AdCP `accepted`; that requires an accept_proposal success from the seller."),
            a2o=("derived_by_profile", f"{CP}:/proposal_status + decline/expiry records", "State table D-07: draft->published, committed->published (+hold_status), accepted->agreed only with acceptance evidence (the same check gates hold `converted`; without it neither is projected and the view is inspection-only), declined->withdrawn (flagged ambiguity), past expires_at->expired. OP->AdCP eligibility: only published/under_review offers inside their validity window project."),
            authority="seller (state) + bridge (evidence)", effect="required", issues=["#67"]),
    7: dict(o2a=("opaque_preserved", None, "Source assent bytes kept as evidence. Never converted into accept_proposal input or io_acceptance."),
            a2o=("forbidden", None, "The bridge never synthesizes WS1 assent or signatures. AdCP acceptance is recorded as a bridge receipt under ext.nfa_op_adcp.acceptance_evidence instead."),
            authority="parties via WS1 (undefined)", effect="preserve", issues=["#67"]),
    9: dict(o2a=("derived_by_profile", "request_proposals:/brief", "request_proposals requires brief text. brief_ref is a reference; the wrapper must carry the authorized brief text. The bridge never dereferences brief_ref on its own."),
            a2o=("derived_by_profile", "bridge request record", "brief_ref = bridge reference to the stored request_proposals call (`bridge:brief/<sha256>`)."),
            authority="buyer (caller)", effect="required", context=["brief_text"]),
    10: dict(o2a=("opaque_preserved", None, "AdCP lineage is parent_proposal_id. The bridge cannot create seller-authored history events."),
             a2o=("derived_by_profile", f"{CP}:/parent_proposal_id + bridge command log", "Entries built from observed AdCP calls only: seller successor = `proposed`/`countered` by seller; buyer refine = `countered` by buyer. `accepted` only with accept evidence. Each entry carries provenance in ext.nfa_op_adcp."),
             authority="bridge (observed)", effect="preserve"),
    11: dict(o2a=("exact", f"{CP}:/description", "Descriptive prose, non-binding. AdCP caps description at 2000 chars; longer text blocks projection rather than truncating."),
             a2o=("exact", f"{CP}:/description", "OP marks description REQUIRED. If AdCP description is absent, fall back to /name and flag it."),
             authority="seller", effect="required"),
    12: dict(o2a=("opaque_preserved", None, "No typed AdCP target."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    13: dict(o2a=("opaque_preserved", None, "Advisory only; never a match condition."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    14: dict(o2a=("opaque_preserved", None, "Advisory only; never converted to mandatory exclusions."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    15: dict(o2a=("opaque_preserved", None, "Descriptive; no schedule or price rule."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    16: dict(o2a=("extension", f"{PU}/ext/nfa_op_adcp/line_item_id", "A purchase has no id. Direction A (bridge is the seller agent) may carry it in purchase ext, inside the digest. Direction B keeps it only in the bridge id map; it never edits seller terms."),
             a2o=("derived_by_profile", f"{PU} (index)", "line_item_id = `<proposal>/purchase/<index>` in the bridge namespace."),
             authority="seller", effect="required"),
    17: dict(o2a=("opaque_preserved", None, "No per-purchase status in AdCP. `sold_out` blocks execution before dispatch."),
             a2o=("derived_by_profile", f"{CP}:/proposal_status", "Single-line profile: line status mirrors proposal status. `sold_out` is never emitted; AdCP reports unavailability as PRODUCT_UNAVAILABLE on accept."),
             authority="seller", effect="validate"),
    18: dict(o2a=("derived_by_profile", "product catalog: product.channels", "v0.1 executes `display` only, validated against the configured product. Other channels block."),
             a2o=("derived_by_profile", "get_products product metadata", "From the configured product's channel; requires catalog context. Non-display blocks."),
             authority="seller catalog", effect="required", context=["product_catalog"]),
    19: dict(o2a=("derived_by_profile", f"{PU}/product_id", "Exactly one configured product must enforce the included property set (all of it) and every other present composition term, field for field (D-12). No match blocks; nothing is reduced to its first value. Option space is preserved, not projected."),
             a2o=("derived_by_profile", f"{PU}/product_id", "From the configured product's enforced terms, emitted as a bare value (OP seller-set collapse), never as an invented available[] option space."),
             authority="seller catalog", effect="block_if_non_default", oq=SELECTABLE_OQ, issues=["#22", "#2"], context=["product_catalog"]),
    20: dict(o2a=("opaque_preserved", None, "No certified taxonomy mapping."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    21: dict(o2a=("opaque_preserved", None, "Enum is unvalidated (OQ-7). If present, the configured product must enforce the included value exactly (D-12), else blocks."),
             a2o=("unsupported", None, "No equivalent AdCP field; not inferred from product metadata."),
             authority="seller", effect="validate", oq=["OQ-1", "OQ-7"]),
    22: dict(o2a=("opaque_preserved", None, "Audience data, permissions and catalog_ref resolution are out of v0.1. If present, the configured product must enforce the included audience exactly (D-12), else blocks."),
             a2o=("unsupported", None, "AdCP signals/targeting are not mapped in v0.1."),
             authority="seller + data owner", effect="validate", oq=["OQ-1", "OQ-2"], issues=["#2"]),
    23: dict(o2a=("opaque_preserved", None, "Reach estimate; never mapped to impressions or a guarantee."),
             a2o=("unsupported", None, "AdCP forecast metrics have a different basis; no conversion model."),
             authority="seller (recomputed)", effect="preserve"),
    24: dict(o2a=("opaque_preserved", None, "clean_room / id_partner are not connectors. If present, must be enforced by the configured product (D-12), else blocks."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="validate", oq=SELECTABLE_OQ, issues=["#2"]),
    26: dict(o2a=("derived_by_profile", f"{PU}/format_option_refs", "Included format ids must be enforced by the configured product and map through a configured format table to canonical format option refs. Unmapped ids block (OQ-4)."),
             a2o=("derived_by_profile", f"{PU}/format_option_refs", "Reverse lookup through the same table; emitted as a bare value."),
             authority="seller catalog + format registry", effect="validate", oq=["OQ-1", "OQ-4"], context=["format_map", "product_catalog"]),
    27: dict(o2a=("opaque_preserved", None, "Registry-defined; registry incomplete (OQ-4)."), a2o=("unsupported", None, "No AdCP source."), authority="format registry", effect="preserve", oq=["OQ-4"]),
    28: dict(o2a=("opaque_preserved", None, "Seller policy; no semantic mapping."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    29: dict(o2a=("opaque_preserved", None, "Creative delivery is out of v0.1."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    31: dict(o2a=("opaque_preserved", None, "A requested later date needs seller assent; requestable changes are out of v0.1."), a2o=("unsupported", None, "No AdCP source."), authority="seller assent", effect="preserve"),
    32: dict(o2a=("opaque_preserved", None, "Seller policy."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    33: dict(o2a=("unsupported", None, "Custom production options carry flat costs and lead times; out of v0.1. If present, must be enforced by the configured product (D-12), else blocks."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="validate", oq=SELECTABLE_OQ),
    34: dict(o2a=("opaque_preserved", None, "A bare value (seller-set) must be enforced exactly by the configured product (D-12), else blocks. Bounds without a chosen value are ambiguous (A-6) and block. A buyer value needs a typed targeting_overlay mapping; out of v0.1."),
             a2o=("unsupported", f"{PU}/targeting_overlay", "targeting_overlay present on a proposal blocks the executable projection in v0.1."),
             authority="buyer within seller bounds", effect="validate", oq=SELECTABLE_OQ),
    35: dict(o2a=("opaque_preserved", None, "As geo."), a2o=("unsupported", f"{PU}/targeting_overlay", "As geo."), authority="buyer within seller bounds", effect="validate", oq=SELECTABLE_OQ),
    36: dict(o2a=("opaque_preserved", None, "As geo; a buyer value also needs timezone and boundary rules."), a2o=("unsupported", f"{PU}/targeting_overlay", "As geo."), authority="buyer within seller bounds", effect="validate", oq=SELECTABLE_OQ),
    37: dict(o2a=("unsupported", f"{CT}/frequency_cap", "OP basis device/household/listener has no exact AdCP counter equivalent defined in v0.1."),
             a2o=("unsupported", f"{CT}/frequency_cap", "A present AdCP frequency cap blocks the executable projection."),
             authority="buyer within seller bounds", effect="block_if_present", oq=SELECTABLE_OQ),
    39: dict(o2a=("derived_by_profile", f"{PU}/pricing/pricing_model", "`CPM` -> `cpm`. The OP enum is open (\"CPM, CPC, flat, etc.\"); any other value blocks."),
             a2o=("derived_by_profile", f"{PU}/pricing/pricing_model", "`cpm` -> `CPM`; other models block."),
             authority="seller", effect="required"),
    40: dict(o2a=("unsupported", f"{PU}/pricing/price_breakdown/list_price", "Validated only: gross_rate must equal agreed_rate, since any difference implies fees or discounts the bridge cannot infer. It is then not carried, because 3.2.12 price_breakdown requires at least one adjustment (found by schema validation in the dry run)."),
             a2o=("derived_by_profile", f"{PU}/pricing/price_breakdown/list_price", "From list_price when a price breakdown exists; otherwise omitted and reported. Never assumed equal to fixed_price."),
             authority="seller", effect="validate"),
    41: dict(o2a=("derived_by_profile", f"{PU}/pricing/fixed_price", "The transacted rate. Accepted only with seller provenance; must be > 0 and equal gross_rate in v0.1 (no selections)."),
             a2o=("exact", f"{PU}/pricing/fixed_price", "Same meaning: the fixed rate the buyer pays. Decimal string preserved; no float arithmetic."),
             authority="seller", effect="required"),
    42: dict(o2a=("forbidden", None, "Confidential seller net rate. Never emitted to an AdCP buyer, logged or put in public diagnostics."),
             a2o=("unsupported", None, "AdCP does not expose seller net."),
             authority="seller (confidential)", effect="reject_input"),
    43: dict(o2a=("derived_by_profile", f"{CP}:/expires_at (draft)", "Draft expires_at = earliest of valid_until and price_valid_until. Enforced before dispatch as a separate clock."),
             a2o=("derived_by_profile", f"{CP}:/expires_at (committed only)", "Committed: price_valid_until = expires_at. Draft: omitted, because draft AdCP pricing is indicative and holds no rate."),
             authority="seller", effect="validate"),
    44: dict(o2a=("exact", f"{PU}/pricing/currency", "ISO-4217 alpha code; must equal commitment.currency and total_budget.currency. No FX."),
             a2o=("exact", f"{PU}/pricing/currency", "Same."), authority="seller", effect="required"),
    45: dict(o2a=("forbidden", None, "Confidential counter threshold. AdCP floor_price is an auction floor (mutually exclusive with fixed_price): a different concept."),
             a2o=("forbidden", None, "Never map AdCP floor_price to OP floor."),
             authority="seller (confidential)", effect="reject_input"),
    50: dict(o2a=("derived_by_profile", f"{PU}/pricing/min_spend_per_package", "Same currency as pricing; also validated against commitment.amount before dispatch."),
             a2o=("derived_by_profile", f"{PU}/pricing/min_spend_per_package", "Single purchase = single line item."),
             authority="seller", effect="validate"),
    51: dict(o2a=("unsupported", None, "Binding cancellation rights. AdCP commercial_terms.cancellation_terms describes a cancellation proposal, not a right."),
             a2o=("unsupported", None, "No equivalent offer-time right in 3.2 proposals."), authority="seller", effect="block_if_present", oq=SELECTABLE_OQ),
    52: dict(o2a=("unsupported", None, "Exclusivity is a binding term with no AdCP field."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="block_if_present", oq=SELECTABLE_OQ),
    53: dict(o2a=("unsupported", None, "Creative content restrictions bind the buyer; no AdCP proposal field in v0.1."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="block_if_present"),
    54: dict(o2a=("unsupported", f"{PU}/performance_standards", "AdCP performance standards need metric, threshold and resolvable vendor. Mapping OP metric/basis is undefined and cross-metric comparison is OQ-3."),
             a2o=("unsupported", f"{PU}/performance_standards", "Present standards block the executable projection."),
             authority="seller assent", effect="block_if_present", oq=["OQ-3"]),
    55: dict(o2a=("unsupported", f"{PU}/measurement_terms", "Vendor/window mapping not certified."), a2o=("unsupported", f"{PU}/measurement_terms", "Blocks if present."), authority="seller", effect="block_if_present", oq=["OQ-1", "OQ-3"]),
    56: dict(o2a=("unsupported", f"{PU}/measurement_terms", "Makegood/credit semantics not mapped; no financial-credit capability inferred."), a2o=("unsupported", None, "Blocks if present."), authority="seller", effect="block_if_present", oq=SELECTABLE_OQ),
    57: dict(o2a=("unsupported", f"{CT}/reporting_commitments", "Feed/cadence/metric mapping not certified."), a2o=("unsupported", f"{CT}/reporting_commitments", "Blocks if present."), authority="seller", effect="block_if_present", oq=SELECTABLE_OQ),
    58: dict(o2a=("derived_by_profile", "bridge access control", "Enforced before any projection or discovery. registry_gated/named offers never appear in an unauthenticated response."),
             a2o=("derived_by_profile", None, "AdCP proposals are account-scoped, so they project as `named`."),
             authority="seller", effect="validate"),
    59: dict(o2a=("opaque_preserved", "connector auth config", "Describes authentication requirements, never credentials. Enforced by connector configuration."),
             a2o=("unsupported", None, "No AdCP proposal source."), authority="seller", effect="validate"),
    60: dict(o2a=("derived_by_profile", "bridge identity map", "The authenticated buyer/account must map exactly to a listed seat or buyer id, namespace included."),
             a2o=("derived_by_profile", "accept/refine:/account", "The single bound AdCP account, through the identity map."),
             authority="seller + identity map", effect="validate", context=["identity_map"]),
    61: dict(o2a=("unsupported", "accept_proposal:/io_acceptance", "`true` needs real legal-terms acceptance by an authorized principal (AdCP 3.2 io_acceptance carries a signatory). Not supported in v0.1, so `true` blocks."),
             a2o=("derived_by_profile", f"{CP}:/insertion_order", "insertion_order present -> `true`; such proposals are not executable in v0.1."),
             authority="buyer legal signatory", effect="block_if_present"),
    62: dict(o2a=("opaque_preserved", None, "No automatic counterparty change."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    63: dict(o2a=("derived_by_profile", "operation: accept_proposal", "Only an included `DIRECT_IO` is executable: an AdCP accept creates a MediaBuy directly with the seller agent. Programmatic guaranteed, preferred deals and private auctions need deal-id issuance; open auction needs no deal id but is not fixed-price. All block (D-11)."),
             a2o=("derived_by_profile", None, "Bare value `DIRECT_IO`."),
             authority="seller", effect="block_if_non_default", oq=SELECTABLE_OQ),
    64: dict(o2a=("opaque_preserved", None, "No serving capability mapped."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    65: dict(o2a=("opaque_preserved", None, "Backend evidence only; the bridge never mints deal ids."), a2o=("forbidden", None, "No deal id is minted or implied."), authority="seller backend", effect="preserve"),
    67: dict(o2a=("opaque_preserved", None, "Connector configuration, not a mapping."), a2o=("unsupported", None, "No AdCP source."), authority="seller", effect="preserve"),
    68: dict(o2a=("opaque_preserved", None, "Source references stay with source ownership."),
             a2o=("derived_by_profile", f"{CP}:/proposal_id, /media_buy_id", "`{system: adcp, namespace: <seller endpoint>, id, role: proposal|media_buy}` for observed AdCP identities."),
             authority="owning system", effect="preserve"),
    69: dict(o2a=("opaque_preserved", None, "Never used as an idempotency key."), a2o=("derived_by_profile", "bridge correlation id", "Bridge-owned correlation id, labelled as such."), authority="bridge", effect="preserve"),
    70: dict(o2a=("unsupported", None, "Payment terms and invoicing party bind settlement. AdCP invoice_recipient is the buyer-side recipient: a different concept."),
             a2o=("unsupported", None, "No equivalent seller billing identity on a 3.2 proposal."), authority="seller", effect="block_if_present", oq=["OQ-6"]),
    71: dict(o2a=("opaque_preserved", None, "Declaration, not a live connector."), a2o=("unsupported", None, "The bridge does not declare order systems for a native seller."), authority="seller", effect="preserve"),
}

# Grouped, mixed and nested-obligation rows expanded into leaf rules. Each leaf: (suffix, name, marker, o2a, a2o, effect, authority)
LEAVES: dict[int, list] = {
    8: [
        ("a", "valid_from", "seller-set", ("opaque_preserved", None, "No AdCP offer-start field. Eligibility check: an offer not yet valid blocks (D-07)."), ("unsupported", None, "AdCP has no offer-start; omitted, not invented."), "validate", "seller"),
        ("b", "valid_until", "seller-set", ("derived_by_profile", f"{CP}:/expires_at (draft)", "Contributes to draft expires_at (see row 43). An expired offer blocks (D-07). Never campaign flight; never a hold deadline."), ("derived_by_profile", f"{CP}:/expires_at (draft)", "Draft expires_at is a freshness deadline, projected as the offer window end and labelled so."), "validate", "seller"),
    ],
    25: [
        ("a", "segments_allowed", "seller-set", ("opaque_preserved", None, "Seller permission."), ("unsupported", None, "No AdCP source."), "preserve", "seller"),
        ("b", "suppression_allowed", "seller-set", ("opaque_preserved", None, "Seller permission."), ("unsupported", None, "No AdCP source."), "preserve", "seller"),
        ("c", "match_rate_expected", "seller-set", ("opaque_preserved", None, "Seller expectation, not a guarantee."), ("unsupported", None, "No AdCP source."), "preserve", "seller"),
        ("d", "segments[]", "supplied", ("unsupported", None, "Buyer audience data egress is out of v0.1."), ("unsupported", None, "No AdCP source."), "block_if_present", "buyer (data owner)"),
        ("e", "suppression_list", "supplied", ("unsupported", None, "Buyer data; out of v0.1 (the display example carries one)."), ("unsupported", None, "No AdCP source."), "block_if_present", "buyer (data owner)"),
    ],
    30: [
        ("a", "asset_id, format_ref, url_or_tag, submitted_at", "supplied", ("unsupported", None, "Creative upload is out of v0.1."), ("unsupported", None, "No AdCP proposal source."), "block_if_present", "buyer"),
        ("b", "approval_status", "seller-owned (nested in supplied)", ("forbidden", None, "A buyer cannot supply creative approval."), ("unsupported", None, "No AdCP proposal source."), "reject_input", "seller"),
    ],
    38: [
        ("a", "pricing[] cardinality", "mixed", ("derived_by_profile", f"{PU}/pricing", "Exactly one row is executable. Whether multiple rows are alternatives or additive is undefined upstream, so more than one row blocks."), ("derived_by_profile", f"{PU}/pricing", "One canonical pricing option -> one row."), "required", "seller"),
        ("b", "pricing row identity", "mixed", ("derived_by_profile", f"{PU}/pricing_option_id", "OP rows have no id. pricing_option_id must come from the configured seller catalog map, never generated."), ("extension", f"{L}/pricing/0 + ext.nfa_op_adcp.pricing_option_id", "Kept in the bridge extension so the reverse direction can address it."), "required", "seller catalog"),
        ("c", "leaf rows", "mixed", ("derived_by_profile", None, "Leaf rules are rows 39-45; they keep their own row numbers and are not duplicated here."), ("derived_by_profile", None, "Rows 39-45."), "required", "seller"),
    ],
    46: [
        ("a", "unit, basis, granularity, quantity", "derived", ("opaque_preserved", None, "Never mapped to purchases[].impressions."), ("unsupported", f"{CP}:/forecast", "AdCP forecast is not projected in v0.1."), "preserve", "seller (recomputed)"),
        ("b", "as_of", "derived", ("opaque_preserved", None, "Freshness evidence."), ("unsupported", None, "As above."), "preserve", "seller"),
        ("c", "type", "derived", ("opaque_preserved", None, "`reservable` is never a hold; `forecast` is never a guarantee."), ("forbidden", None, "Forecast data must not be emitted as `reservable`."), "preserve", "seller"),
    ],
    47: [
        ("a", "min_budget, max_budget", "seller-set", ("unsupported", None, "Validated against commitment.amount before dispatch, not projected. AdCP total_budget_guidance is a seller recommendation, not a permitted commitment envelope."), ("unsupported", None, "AdCP 3.2 has no commitment envelope. total_budget_guidance goes to ext.nfa_op_adcp.total_budget_guidance, never to commitment_bounds; bounds need explicit seller authority."), "validate", "seller"),
        ("b", "min_impressions, max_impressions", "seller-set", ("unsupported", None, "Units commitments are out of v0.1 (spend basis only)."), ("unsupported", None, "No AdCP source."), "block_if_present", "seller"),
    ],
    48: [
        ("a", "basis", "settable (REQUIRED)", ("derived_by_profile", None, "Only `spend` is executable; `units` blocks."), ("derived_by_profile", None, "Always `spend`."), "required", "buyer"),
        ("b", "amount", "settable (REQUIRED)", ("derived_by_profile", f"{CT}/total_budget/amount | refine:/refinements/0/constraints/total_budget", "Direction A: the seller-authored total equals the commitment. Direction B: a typed refine constraint with min = max = amount. Decimal string; > 0; within commitment_bounds and >= min_spend."), ("exact", f"{CT}/total_budget/amount", "Same value."), "required", "buyer (intent) / seller (terms)"),
        ("c", "currency", "settable (REQUIRED when spend)", ("exact", f"{CT}/total_budget/currency", "Must equal pricing currency."), ("exact", f"{CT}/total_budget/currency", "Same."), "required", "buyer"),
        ("d", "flight_start", "settable (REQUIRED)", ("derived_by_profile", f"{CT}/start_time, {PU}/start_time", "Must be an RFC 3339 instant with offset. A date-only value (as in every upstream example) is rejected: no timezone guessing."), ("exact", f"{PU}/start_time", "From the purchase's resolved start (single purchase); the MediaBuy window goes to ext.nfa_op_adcp.media_buy_window; a purchase outside it blocks. `asap` cannot be projected; it blocks."), "required", "buyer"),
        ("e", "flight_end", "settable (REQUIRED)", ("derived_by_profile", f"{CT}/end_time, {PU}/end_time", "As flight_start; must be after flight_start."), ("exact", f"{PU}/end_time", "From the purchase's resolved end, as flight_start."), "required", "buyer"),
        ("f", "derived_units", "derived", ("forbidden", f"{PU}/impressions", "Informative estimate; never written to impressions."), ("unsupported", None, "Omitted in v0.1 to avoid an unratified rounding rule."), "preserve", "bridge estimate"),
        ("g", "idempotency_key", "settable (REQUIRED)", ("derived_by_profile", "bridge command key", "Used for bridge-level replay. Never forwarded raw; downstream AdCP keys are derived per provider."), ("derived_by_profile", "bridge command key", "The key of the bridge command that produced the commitment."), "required", "buyer"),
    ],
    49: [
        ("a", "hold_available", "requestable", ("derived_by_profile", "capabilities", "3.2: finalize always means an inventory hold. True only when the connector can produce a real hold receipt."), ("derived_by_profile", None, "True only when the connector advertises finalize with inventory-hold semantics."), "validate", "seller backend"),
        ("b", "hold_duration", "requestable", ("unsupported", None, "A seller-declared duration is preserved. 3.2 cannot request a duration, so `state: requested` with a duration blocks. 3.3 hold_policy durations are seller-declared and capability-gated (experimental)."), ("unsupported", None, "Not derivable from expires_at alone."), "validate", "seller"),
        ("c", "hold_scope", "requestable", ("derived_by_profile", None, "`line_item` and `proposal` coincide in a single-line profile; any other case blocks."), ("derived_by_profile", None, "`proposal`."), "validate", "seller"),
        ("d", "state", "requestable", ("derived_by_profile", "refine:/refinements/0/action = finalize", "`requested` -> compact finalize, only through a qualified connector. The bridge never sets `held` itself."), ("derived_by_profile", f"{CP}:/proposal_status", "committed with an inventory hold -> `held`; accepted -> `converted`; lapsed -> `expired`. accepted -> `converted` only with the acceptance-evidence check that also gates `agreed`. A terms-only commitment (3.3, experimental) MUST NOT become `held`. A decline keeps the last observed state (D-08)."), "validate", "seller backend"),
        ("e", "hold_expires_at", "requestable", ("forbidden", None, "Never authored by a buyer or the bridge."), ("derived_by_profile", f"{CP}:/expires_at (committed)", "Committed expires_at is the hold deadline in 3.2."), "validate", "seller backend"),
    ],
    66: [
        ("a", "seat_required", "seller-set", ("unsupported", None, "DSP seat routing is out of v0.1; `true` blocks."), ("unsupported", None, "No AdCP source."), "block_if_present", "seller"),
        ("b", "dsp_allowed[]", "seller-set", ("opaque_preserved", None, "Seller allowlist."), ("unsupported", None, "No AdCP source."), "preserve", "seller"),
        ("c", "dsp_seat_id", "supplied", ("unsupported", None, "Buyer seat identity; needs a seat identity map."), ("unsupported", None, "No AdCP source."), "block_if_present", "buyer"),
        ("d", "dsp_id", "supplied", ("unsupported", None, "As dsp_seat_id."), ("unsupported", None, "No AdCP source."), "block_if_present", "buyer"),
        ("e", "seat_owner_entity", "supplied", ("unsupported", None, "Free-text legal entity; never an authority key."), ("unsupported", None, "No AdCP source."), "block_if_present", "buyer"),
    ],
}

# AdCP 3.3 features that touch a row: optional, capability-gated, off by default (pinned at v3.3.0 GA; D-65, D-71).
NOTES_33 = {
    6: "3.3 experimental list_proposals (feature id media_buy.open_opportunities) can read state. 3.2 has no general proposal-listing operation; accepted snapshots are readable through get_media_buys (accepted_proposal).",
    49: "3.3 terms-only finalize (hold_semantics terms_only + delegated_composition, or hold_policy.available false) and extend_hold; experimental, flag-gated.",
    19: "No 3.3 requirement. 3.3.0-beta.0 and beta.1 required commercial_terms.definition_pins for covered publisher-catalog references; they were withdrawn at beta.2 and are absent from v3.3.0 (planned for 4.0; D-64, D-65, D-71). v0.1 negotiates 3.2 only.",
    26: "No 3.3 requirement: the definition_pins once required for covered format options were withdrawn before v3.3.0 (see row 19).",
    22: "No 3.3 requirement: the definition_pins once required for covered data-provider signals were withdrawn before v3.3.0 (see row 19).",
}

# Required AdCP targets (3.2 stable) and where each comes from.
TARGETS = [
    ("CanonicalProposal", "/proposal_id", "row 1", "seller agent", "derived_by_profile"),
    ("CanonicalProposal", "/proposal_kind", "profile constant `new_media_buy`", "profile", "derived_by_profile"),
    ("CanonicalProposal", "/proposal_status", "row 6, row 49.d", "seller", "derived_by_profile"),
    ("CanonicalProposal", "/name", "seller-configured display name; OP has no name field", "seller config", "derived_by_profile"),
    ("CanonicalProposal", "/terms_digest", "computed: sha256 + base64url over RFC 8785 JCS of commercial_terms", "seller agent", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/brand", "NO OP SOURCE: identity_context BrandKey from the authenticated account", "buyer account binding", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/start_time", "row 48.d", "buyer", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/end_time", "row 48.e", "buyer", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases", "one line item (row 16)", "seller", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/product_id", "row 19 via catalog map", "seller catalog", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/pricing_option_id", "row 38.b via catalog map", "seller catalog", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/pricing", "rows 38-45 (required inside accepted terms)", "seller", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/pricing/pricing_model", "row 39", "seller", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/pricing/currency", "row 44", "seller", "exact"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/start_time", "row 48.d", "buyer", "derived_by_profile"),
    ("CanonicalProposal", "/commercial_terms/purchases/0/end_time", "row 48.e", "buyer", "derived_by_profile"),
    ("request_proposals", "/idempotency_key", "derived per provider from the bridge command key", "bridge", "derived_by_profile"),
    ("request_proposals", "/brief", "row 9 (brief text in wrapper)", "buyer", "derived_by_profile"),
    ("request_proposals", "/brand or /account{brand,operator}", "NO OP SOURCE: identity_context", "buyer account binding", "derived_by_profile"),
    ("refine_proposals", "/idempotency_key", "derived per provider", "bridge", "derived_by_profile"),
    ("refine_proposals", "/refinements/0/proposal_id", "bridge id map (row 1/2)", "seller", "derived_by_profile"),
    ("accept_proposal", "/idempotency_key", "derived per provider", "bridge", "derived_by_profile"),
    ("accept_proposal", "/account", "NO OP SOURCE: identity_context", "buyer account binding", "derived_by_profile"),
    ("accept_proposal", "/proposal_id", "bridge id map: the committed snapshot", "seller", "derived_by_profile"),
    ("accept_proposal", "/proposal_terms_digest", "stored terms_digest of that snapshot, never recomputed from a projection", "seller", "exact"),
    ("decline_proposals", "/idempotency_key", "derived per provider", "bridge", "derived_by_profile"),
    ("decline_proposals", "/declines/0/proposal_id", "bridge id map", "seller", "derived_by_profile"),
]

# AdCP fields with no OP row: handling when projecting AdCP -> OP.
ADCP_ONLY = [
    ("/forecast", "unsupported", "Not projected; never turned into availability.reservable or guarantees."),
    ("/brief_alignment", "opaque_preserved", "Seller prose; kept in source record."),
    ("/insertion_order", "derived_by_profile", "Sets terms_acceptance_required = true (row 61); blocks execution in v0.1."),
    ("/opportunity_id", "extension", "ext.nfa_op_adcp.opportunity_id."),
    ("/media_buy_id, /accepted_at", "extension", "Acceptance evidence in ext.nfa_op_adcp.acceptance_evidence; never as OP assent."),
    ("/commercial_terms/bidding, /pacing, /budget_allocation, /daily_budget_cap, /budget_cap_timezone", "unsupported", "Present with effect -> executable projection blocked."),
    ("/commercial_terms/cancellation_terms, /change_terms", "unsupported", "Blocks if present."),
    ("/commercial_terms/invoice_recipient, /purchase_order_ref, /agency_estimate_number, /advertiser_industry", "opaque_preserved", "Buyer-side administrative data; kept in source record."),
    ("/commercial_terms/source_feed_version, /source_pricing_version", "extension", "Provenance in ext.nfa_op_adcp."),
    ("/commercial_terms/purchases/0/budget, /min_spend_target, /optimization_goals, /catalog_ids, /audience_evidence_*", "unsupported", "Blocks if present."),
    ("/commercial_terms/definition_pins (3.3.0-beta.0 and beta.1 only)", "unsupported", "Withdrawn from 3.3 at beta.2 and absent from v3.3.0; planned for 4.0 (D-64, D-65, D-71). v0.1 cannot verify pins, so a proposal carrying them stays inspection-only."),
    ("/total_budget_guidance", "extension", "Seller recommendation; ext.nfa_op_adcp.total_budget_guidance. Never commitment_bounds."),
    ("/hold_policy, /hold_placed_at, /hold_rank, /holds (3.3, experimental)", "unsupported", "Capability-gated; never mapped to OP `held` unless hold_policy.available is true and a hold receipt exists."),
    ("refine_proposals:/refinements/*/installment_changes (3.3, experimental)", "unsupported", "media_buy.installment_refinement (v3.3.0, experimental). The bridge never sends it. Direction A refuses it in the refine handler with UNSUPPORTED_FEATURE, whatever the schema allows (D-65, D-66)."),
]


def pointer(scope: str, name: str) -> str:
    base = P if scope == "proposal" else L
    name = name.replace("[]", "")
    parts = name.split(".")
    if parts[0].startswith("pricing"):
        return f"{base}/pricing/*" + ("/" + parts[1] if len(parts) > 1 else "")
    return f"{base}/{parts[0]}"


def side(entry, target_key: str) -> dict:
    cls, ptr, reason = entry
    assert cls in CLASSES, cls
    return {"classification": cls, target_key: ptr, "reason": reason}


def build() -> dict:
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    rows = catalog["fields"]
    assert catalog["source_commit"] == OP_COMMIT
    assert len(rows) == 71 == catalog["field_table_rows"], "catalog must have 71 rows"
    assert [r["index"] for r in rows] == list(range(1, 72))
    covered = set(R) | set(LEAVES)
    missing = [r["index"] for r in rows if r["index"] not in covered]
    assert not missing, f"rows without policy: {missing}"
    mixed = [r["index"] for r in rows if r["marker"] == "mixed"]
    assert all(i in LEAVES for i in mixed), "mixed rows must expand into leaves"

    out_rows = []
    for r in rows:
        i = r["index"]
        base = {
            "row": i,
            "field_text": r["field_text"].replace("`", ""),
            "names": r["names"],
            "scope": r["scope"],
            "section": r["section"],
            "type": r["type"],
            "marker": r["marker"],
            "source_url": f"https://github.com/IABTechLab/OpenProposal/blob/{OP_COMMIT}/spec/openproposal-3.0.md",
            "op_pointer": pointer(r["scope"], r["names"][0]),
            "adcp_3_3_note": NOTES_33.get(i),
        }
        if i in R:
            p = R[i]
            base.update({
                "op_to_adcp": side(p["o2a"], "adcp_target"),
                "adcp_to_op": side(p["a2o"], "adcp_source"),
                "authority": p["authority"],
                "execution_effect": p["effect"],
                "required_context": p.get("context", []),
                "open_questions": p.get("oq", []),
                "upstream_issues": p.get("issues", []),
            })
            if r["marker"] == "selectable" and "OQ-1" not in base["open_questions"]:
                base["open_questions"] = ["OQ-1"] + base["open_questions"]
        else:
            base.update({"op_to_adcp": None, "adcp_to_op": None, "authority": "see leaves",
                         "execution_effect": "see leaves", "required_context": [], "open_questions": [], "upstream_issues": []})
        leaves = []
        for suffix, name, marker, o2a, a2o, effect, authority in LEAVES.get(i, []):
            assert effect in EFFECTS, effect
            leaves.append({
                "rule_id": f"{i}.{suffix}",
                "name": name,
                "marker": marker,
                "op_pointer": base["op_pointer"] + ("" if i == 38 else "/" + name.split(",")[0].split(" ")[0].replace("[]", "")),
                "op_to_adcp": side(o2a, "adcp_target"),
                "adcp_to_op": side(a2o, "adcp_source"),
                "authority": authority,
                "execution_effect": effect,
            })
        if i == 38:
            leaves[0]["op_pointer"] = f"{L}/pricing"
            leaves[1]["op_pointer"] = f"{L}/pricing/*"
            leaves[2]["op_pointer"] = f"{L}/pricing/*/(rows 39-45)"
        if i == 8:
            leaves[0]["op_pointer"] = f"{P}/valid_from"
            leaves[1]["op_pointer"] = f"{P}/valid_until"
        base["leaves"] = leaves
        assert base["execution_effect"] in EFFECTS or base["execution_effect"] == "see leaves"
        out_rows.append(base)

    return {
        "manifest_version": "0.2.0-phase0",
        "profile_id": "nfa-op-adcp/fixed-cpm-v0.1",
        "status": "Phase 0 draft. Bridge profile convention, not an IAB Tech Lab or AgenticAdvertising.org mapping.",
        "generated_by": "scripts/field_policy.py",
        "sources": {
            "openproposal": {"repository": "IABTechLab/OpenProposal", "commit": OP_COMMIT, "label": "v3.0 draft-1 (licensed main)"},
            "adcp_stable": {"repository": "adcontextprotocol/adcp", **ADCP_STABLE, "role": "baseline for every mapping"},
            "adcp_3_3": {"repository": "adcontextprotocol/adcp", **ADCP_33, "role": "optional capability-gated features only (GA; the proposal surfaces the bridge gates stay experimental)"},
            "catalog": "handoff/openproposal-field-catalog.json",
        },
        "pointer_conventions": {
            "op": "RFC 6901 pointers into the bridge's private wrapper {proposal, line_items[]}; `*` is a template for any array index. The wrapper root is a profile convention: OpenProposal defines no combined root (issue #31).",
            "adcp": "`CanonicalProposal:` prefix = pointer into a 3.2 CanonicalProposal; `operation:/...` = pointer into that task request; plain `/commercial_terms/...` = inside CanonicalProposal.",
        },
        "directions": {
            "op_to_adcp": "OpenProposal data (seller artifact in Direction A, Bridge Profile client envelope in Direction B) projected to an AdCP proposal or request.",
            "adcp_to_op": "An AdCP proposal snapshot projected to an OpenProposal-shaped view.",
        },
        "classifications": CLASSES,
        "execution_effects": EFFECTS,
        "open_questions": OQ,
        "structural_rules": [
            {"id": "S1", "applies_to": "all selectable rows", "rule": "v0.1 executes only the seller's explicit included[] value. The buyer's choice is carried in the wrapper `selections` sidecar, never by rewriting the field; any non-default selection, or a selection key the profile does not execute, blocks before dispatch. Every present composition term must be enforced exactly by one configured product (D-12).", "open_questions": ["OQ-1"], "issues": ["#22"]},
            {"id": "S2", "applies_to": "all settable rows", "rule": "A bare value is seller-set (OpenProposal §3.2) and must be enforced exactly by the configured product (D-12). allowed[]/min/max without a chosen value is ambiguous ('all allowed' or 'no constraint', A-6) and blocks execution; it is preserved for inspection.", "open_questions": ["OQ-1"]},
            {"id": "S3", "applies_to": "any field", "rule": "A catalog_ref must be resolved, version-pinned and fetched under the allowlisted fetch policy before executable conversion. Unresolved -> block. A catalog version is not an AdCP definition pin.", "open_questions": ["OQ-2"]},
            {"id": "S4", "applies_to": "proposal + line items", "rule": "Exactly one line item per wrapper for execution. Multi-line wrappers are inspection-only (OQ-5 linked-execution question).", "open_questions": ["OQ-5"], "issues": ["#31"]},
            {"id": "S5", "applies_to": "unknown fields", "rule": "Unknown source fields are preserved opaquely; unknown fields with commercial effect block execution. Missing is never zero, false, unlimited or consent."},
        ],
        "rows": out_rows,
        "target_completeness_adcp_3_2": [
            {"schema": s, "pointer": p, "source": src, "authority": a, "classification": c} for s, p, src, a, c in TARGETS
        ],
        "adcp_fields_without_op_row": [{"pointer": p, "classification": c, "reason": why} for p, c, why in ADCP_ONLY],
    }


def counts(manifest: dict) -> dict:
    out = {"op_to_adcp": {}, "adcp_to_op": {}}
    for r in manifest["rows"]:
        units = r["leaves"] if r["op_to_adcp"] is None else [r]
        for u in units:
            for d in out:
                c = u[d]["classification"]
                out[d][c] = out[d].get(c, 0) + 1
    return out


def md_escape(text) -> str:
    return "" if text is None else str(text).replace("|", "\\|")


def render_md(m: dict) -> str:
    c = counts(m)
    leaves = sum(len(r["leaves"]) for r in m["rows"])
    lines = [
        "# Field policy: `nfa-op-adcp/fixed-cpm-v0.1`",
        "",
        "Generated by `scripts/field_policy.py` from `handoff/openproposal-field-catalog.json`. Do not edit by hand; edit the script and regenerate. The machine-readable manifest is [`field-policy.json`](field-policy.json).",
        "",
        "**Status:** Phase 0 draft. Every rule here is this project's profile convention unless it cites an upstream MUST. It is not an IAB Tech Lab or AgenticAdvertising.org mapping.",
        "",
        f"- OpenProposal `{m['sources']['openproposal']['commit']}` (draft-1, licensed main).",
        f"- AdCP baseline **{ADCP_STABLE['label']}** `{ADCP_STABLE['commit']}` (stable). AdCP {ADCP_33['label']} `{ADCP_33['commit']}` is used only for optional, capability-gated features.",
        f"- 71 catalog rows, none collapsed (both `status` rows and the grouped validity row are kept). {leaves} leaf rules expand the grouped row 8, the two `mixed` rows (38, 66) and the nested obligations in rows 25, 30, 46, 47, 48 and 49.",
        "",
        "## Classification totals",
        "",
        "Rows with leaves are counted once per leaf; other rows once.",
        "",
        "| Classification | OP → AdCP | AdCP → OP |",
        "|---|---|---|",
    ]
    for k in CLASSES:
        lines.append(f"| `{k}` | {c['op_to_adcp'].get(k, 0)} | {c['adcp_to_op'].get(k, 0)} |")
    lines += ["", "## Classifications and effects", ""]
    for k, v in CLASSES.items():
        lines.append(f"- **`{k}`**: {v}")
    lines.append("")
    for k, v in EFFECTS.items():
        lines.append(f"- **`{k}`**: {v}")
    lines += ["", "## Structural rules", ""]
    for s in m["structural_rules"]:
        tags = ", ".join(s.get("open_questions", []) + s.get("issues", []))
        lines.append(f"- **{s['id']}** ({s['applies_to']}): {s['rule']}" + (f" [{tags}]" if tags else ""))
    lines += ["", "## Rows", "",
              "Pointers: OP pointers address the bridge's private `{proposal, line_items[]}` wrapper (`*` = any index). AdCP pointers address a 3.2 `CanonicalProposal` unless prefixed with an operation name.", ""]
    for r in m["rows"]:
        oq = ", ".join(r["open_questions"] + r["upstream_issues"])
        lines.append(f"### {r['row']}. `{r['field_text']}` ({r['scope']}, §{r['section'].split(' ')[0]}, {r['marker']})")
        lines.append("")
        lines.append(f"OP pointer `{r['op_pointer']}`. Authority: {r['authority']}. Effect: `{r['execution_effect']}`." + (f" Flags: {oq}." if oq else ""))
        if r["adcp_3_3_note"]:
            lines.append(f"\n*AdCP 3.3 (optional, gated):* {r['adcp_3_3_note']}")
        lines.append("")
        if r["op_to_adcp"]:
            lines += ["| Direction | Class | AdCP pointer | Reason |", "|---|---|---|---|"]
            lines.append(f"| OP → AdCP | `{r['op_to_adcp']['classification']}` | {md_escape(r['op_to_adcp']['adcp_target']) or '—'} | {md_escape(r['op_to_adcp']['reason'])} |")
            lines.append(f"| AdCP → OP | `{r['adcp_to_op']['classification']}` | {md_escape(r['adcp_to_op']['adcp_source']) or '—'} | {md_escape(r['adcp_to_op']['reason'])} |")
        if r["leaves"]:
            lines += ["| Leaf | Marker | Effect | OP → AdCP | AdCP → OP |", "|---|---|---|---|---|"]
            for lf in r["leaves"]:
                o, a = lf["op_to_adcp"], lf["adcp_to_op"]
                lines.append(
                    f"| {lf['rule_id']} `{md_escape(lf['name'])}` | {lf['marker']} | `{lf['execution_effect']}` "
                    f"| `{o['classification']}` {md_escape(o['adcp_target']) or ''}: {md_escape(o['reason'])} "
                    f"| `{a['classification']}` {md_escape(a['adcp_source']) or ''}: {md_escape(a['reason'])} |")
        lines.append("")
    lines += ["## Target completeness: required AdCP 3.2 fields", "",
              "Covering all 71 OpenProposal rows does not prove the AdCP side is complete. Every required target below has a named source and authority. Rows marked **NO OP SOURCE** come from the authenticated identity context, not from OpenProposal.", "",
              "| Schema | Required pointer | Source | Authority | Class |", "|---|---|---|---|---|"]
    for t in m["target_completeness_adcp_3_2"]:
        lines.append(f"| {t['schema']} | `{t['pointer']}` | {md_escape(t['source'])} | {t['authority']} | `{t['classification']}` |")
    lines += ["", "## AdCP fields with no OpenProposal row", "", "| AdCP pointer | Class | Handling |", "|---|---|---|"]
    for a in m["adcp_fields_without_op_row"]:
        lines.append(f"| `{md_escape(a['pointer'])}` | `{a['classification']}` | {md_escape(a['reason'])} |")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    m = build()
    js = json.dumps(m, indent=2, ensure_ascii=False) + "\n"
    md = render_md(m)
    if args.check:
        stale = [p.name for p, t in ((OUT_JSON, js), (OUT_MD, md), (OUT_PKG, js)) if not p.exists() or p.read_text(encoding="utf-8") != t]
        if stale:
            print("stale: " + ", ".join(stale), file=sys.stderr)
            return 1
        print("field policy up to date")
        return 0
    OUT_JSON.parent.mkdir(exist_ok=True)
    OUT_JSON.write_text(js, encoding="utf-8", newline="\n")
    OUT_MD.write_text(md, encoding="utf-8", newline="\n")
    OUT_PKG.write_text(js, encoding="utf-8", newline="\n")
    print(f"wrote {OUT_JSON.relative_to(ROOT)} and {OUT_MD.relative_to(ROOT)}; counts {counts(m)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
