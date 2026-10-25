"""Phase 0 tests: field-policy manifest, AdCP digest rule, and the both-direction policy dry run.

Run from the repo root (see README "Testing"):  python -I -m unittest discover -s tests/phase0 -v
Tests that read upstream checkouts skip when the loader has not fetched them.
Classes named Review* are regression tests for the owner's 25 October review findings (numbered as in that review).
"""
from __future__ import annotations

import copy
from decimal import Decimal
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]


def load(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


dry = load("policy_dryrun")
MANIFEST = json.loads((ROOT / "docs" / "field-policy.json").read_text(encoding="utf-8"))
CTX = json.loads((ROOT / "tests" / "fixtures" / "profile" / "context.json").read_text(encoding="utf-8"))
POLICY = dry.Policy(MANIFEST)
HAVE_OP = dry.OP_SRC.exists()
HAVE_ADCP = dry.GUIDE.exists()


def golden():
    return dry.load_yaml(ROOT / "tests" / "fixtures" / "profile" / "golden-display-direct.yaml")


def rules(report):
    return {b["rule"] for b in report["blocking_reasons"]}


def op(wrapper, ctx=CTX):
    return dry.evaluate_op("t", wrapper, ctx, POLICY, "fixture")


def golden_adcp():
    """The golden fixture's AdCP projection, parsed with exact decimals, plus a ctx holding its bridge record."""
    r = op(golden())
    assert r["decision"] == "supported", r["blocking_reasons"]
    proposal = json.loads(json.dumps(r["projection"]), parse_float=Decimal)
    rec = r["bridge_record"]
    return proposal, dict(CTX, bridge_records={rec["adcp_proposal_id"]: rec})


def reverse(proposal, ctx=CTX):
    return dry.evaluate_adcp("t", proposal, ctx, "fixture", seller_endpoint="fixture://seller/mcp")


def redigest(proposal):
    proposal["terms_digest"] = dry.terms_digest(proposal["commercial_terms"])
    return proposal


class Manifest(unittest.TestCase):
    def test_71_rows_none_collapsed(self):
        rows = MANIFEST["rows"]
        self.assertEqual([r["row"] for r in rows], list(range(1, 72)))
        self.assertEqual([r["row"] for r in rows if r["names"] == ["status"]], [6, 17])
        self.assertEqual(rows[7]["names"], ["valid_from", "valid_until"])

    def test_mixed_and_grouped_rows_expand_to_leaves(self):
        rows = {r["row"]: r for r in MANIFEST["rows"]}
        for i in (8, 38, 66):
            self.assertTrue(rows[i]["leaves"], i)
        self.assertEqual([lf["name"] for lf in rows[66]["leaves"]],
                         ["seat_required", "dsp_allowed[]", "dsp_seat_id", "dsp_id", "seat_owner_entity"])

    def test_every_rule_is_classified_both_ways(self):
        for r in MANIFEST["rows"]:
            for unit in r["leaves"] or [r]:
                for d in ("op_to_adcp", "adcp_to_op"):
                    self.assertIn(unit[d]["classification"], MANIFEST["classifications"], (r["row"], d))

    def test_generated_files_are_current(self):
        out = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / "field_policy.py"), "--check"],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)


class Jcs(unittest.TestCase):
    def test_es_number_vectors(self):
        # RFC 8785 appendix B examples and ECMAScript edge cases (cross-checked against Node's String(x)).
        for f, s in ((0.0, "0"), (-0.0, "0"), (1e21, "1e+21"), (1e20, "100000000000000000000"), (1e-7, "1e-7"),
                     (0.000001, "0.000001"), (333333333.3333333, "333333333.3333333"), (9007199254740992.0, "9007199254740992"),
                     (295147905179352830000.0, "295147905179352830000"), (5e-324, "5e-324"), (24.0, "24"), (0.1, "0.1"),
                     (-1.5, "-1.5"), (1.7976931348623157e308, "1.7976931348623157e+308"), (-0.0000033, "-0.0000033")):
            self.assertEqual(dry.es_number(f), s, f)

    def test_money_rule_d05(self):
        self.assertEqual(dry.wire_number(Decimal("80000.00")), 80000)
        self.assertEqual(dry.wire_number(Decimal("24.50")), 24.5)
        with self.assertRaises(ValueError):
            dry.wire_number(Decimal("0.30000000000000001"))

    @unittest.skipUnless(HAVE_ADCP, "AdCP 3.2.7 checkout not fetched")
    def test_digest_matches_every_upstream_example(self):
        found = dry.guide_proposals()
        self.assertGreaterEqual(len(found), 4)
        for line, p in found:
            self.assertEqual(dry.terms_digest(p["commercial_terms"]), p["terms_digest"], f"guide line {line}")


class OpToAdcp(unittest.TestCase):
    def test_golden_fixture_is_supported_and_never_dispatched(self):
        r = op(golden())
        self.assertEqual(r["decision"], "supported", r["blocking_reasons"])
        self.assertFalse(r["dispatched"])
        p = r["projection"]
        self.assertEqual(p["proposal_status"], "draft")
        self.assertEqual(p["expires_at"], "2026-11-15T23:59:59Z")  # earliest of offer and price clocks
        self.assertEqual(p["commercial_terms"]["purchases"][0]["pricing"]["fixed_price"], 24)
        self.assertNotIn("total_budget_guidance", p)
        self.assertEqual(dry.terms_digest(json.loads(json.dumps(p["commercial_terms"]))), p["terms_digest"])

    @unittest.skipUnless(HAVE_ADCP, "AdCP 3.2.7 checkout not fetched")
    def test_golden_projection_validates_against_adcp_32(self):
        r = op(golden())
        self.assertEqual(dry.validate_proposal(dry.schema_validator(), json.loads(json.dumps(r["projection"]))), [])

    def test_date_only_flight_blocks(self):
        g = golden()
        g["line_items"][0]["commitment"]["flight_start"] = "2026-11-02"
        self.assertIn("48.d", rules(op(g)))

    def test_self_declared_hold_blocks(self):
        g = golden()
        g["line_items"][0]["hold_status"]["state"] = "held"
        self.assertIn("49.d", rules(op(g)))

    def test_gross_and_agreed_must_match(self):
        g = golden()
        g["line_items"][0]["pricing"][0]["gross_rate"] = Decimal("26.00")
        self.assertIn("40", rules(op(g)))

    def test_two_pricing_rows_block(self):
        g = golden()
        g["line_items"][0]["pricing"].append(copy.deepcopy(g["line_items"][0]["pricing"][0]))
        self.assertIn("38.a", rules(op(g)))

    def test_confidential_rates_never_reach_the_projection(self):
        g = golden()
        g["line_items"][0]["pricing"][0].update(seller_rate=Decimal("20.40"), floor=Decimal("21.00"))
        r = op(g)
        self.assertEqual(r["decision"], "supported")
        text = json.dumps(r["projection"]) + json.dumps(r["fields"])
        self.assertNotIn("20.4", text)
        self.assertNotIn("21.0", text)

    @unittest.skipUnless(HAVE_OP, "OpenProposal checkout not fetched")
    def test_upstream_examples_are_inspection_only_with_named_reasons(self):
        prop = dry.load_yaml(dry.OP_SRC / "examples" / "proposal.yaml")
        expect = {"display": {"5", "S3", "48.d", "63", "66.a", "54"},
                  "ctv": {"18", "41", "49.d", "63"},
                  "audio": {"18", "41", "63"}}
        for ex, must in expect.items():
            li = dry.load_yaml(dry.OP_SRC / "examples" / f"line-item-{ex}.yaml")
            r = op({"proposal": prop, "line_items": [li]})
            self.assertEqual(r["decision"], "unsupported")
            self.assertIsNone(r["projection"])
            self.assertTrue(must <= rules(r), (ex, must - rules(r)))


class Review1SelectionsAndTargeting(unittest.TestCase):
    """Finding 1: unsupported selections and targeting must be enforced by a verified product mapping or rejected."""

    def test_non_default_selection_blocks(self):
        g = golden()
        g["selections"] = {"properties": ["other-site"]}
        r = op(g)
        self.assertIn("S1", rules(r))
        self.assertIsNone(r["projection"])

    def test_selection_equal_to_default_is_allowed(self):
        g = golden()
        g["selections"] = {"properties": ["fixture-news"]}
        self.assertEqual(op(g)["decision"], "supported")

    def test_unknown_selection_key_blocks(self):
        g = golden()
        g["selections"] = {"pricing": "cheaper"}
        self.assertIn("S1", rules(op(g)))

    def test_geo_not_enforced_by_any_product_blocks(self):
        g = golden()
        g["line_items"][0]["geo"] = ["CA"]
        r = op(g)
        self.assertIn("19", rules(r))
        self.assertIsNone(r["projection"])

    def test_geo_enforced_by_a_configured_product_maps_to_that_product(self):
        g = golden()
        g["line_items"][0]["geo"] = ["US"]
        r = op(g)
        self.assertEqual(r["decision"], "supported", r["blocking_reasons"])
        self.assertEqual(r["projection"]["commercial_terms"]["purchases"][0]["product_id"], "fixture_news_display_us")

    def test_geo_bounds_without_a_value_block(self):
        g = golden()
        g["line_items"][0]["geo"] = {"allowed": ["US-NY", "US-CA"]}
        self.assertIn("S2", rules(op(g)))

    def test_two_included_properties_are_not_reduced_to_the_first(self):
        g = golden()
        li = g["line_items"][0]
        li["properties"] = {"available": [{"id": "fixture-news"}, {"id": "fixture-markets"}],
                            "included": ["fixture-news", "fixture-markets"]}
        r = op(g)
        self.assertIn("19", rules(r))
        self.assertIsNone(r["projection"])

    def test_every_composition_term_must_be_covered(self):
        g = golden()
        g["line_items"][0]["environments"] = {"available": ["web_desktop"], "included": ["web_desktop"]}
        self.assertIn("19", rules(op(g)))


class Review2ReverseFlight(unittest.TestCase):
    """Finding 2: the OP flight comes from the purchase's resolved dates, not the MediaBuy window."""

    def test_purchase_window_inside_media_buy_window(self):
        p, ctx = golden_adcp()
        pur = p["commercial_terms"]["purchases"][0]
        pur["start_time"], pur["end_time"] = "2026-11-15T00:00:00-05:00", "2026-12-01T23:59:59-05:00"
        r = reverse(redigest(p), ctx)
        c = r["op_view"]["line_items"][0]["commitment"]
        self.assertEqual((c["flight_start"], c["flight_end"]), ("2026-11-15T00:00:00-05:00", "2026-12-01T23:59:59-05:00"))
        self.assertEqual(r["op_view"]["ext"]["nfa_op_adcp"]["media_buy_window"],
                         {"start_time": "2026-11-02T00:00:00-05:00", "end_time": "2026-12-21T23:59:59-05:00"})

    def test_purchase_outside_media_buy_window_blocks(self):
        p, ctx = golden_adcp()
        p["commercial_terms"]["purchases"][0]["end_time"] = "2026-12-31T23:59:59-05:00"
        r = reverse(redigest(p), ctx)
        self.assertIn("48.d", rules(r))
        self.assertEqual(r["decision"], "inspection_only")


class Review3RoundTrip(unittest.TestCase):
    """Finding 3: compare every field; every difference declared; required outputs present."""

    def setUp(self):
        self.rt = dry.round_trip(op(golden()), CTX)

    def test_every_difference_is_declared_and_no_declaration_is_stale(self):
        self.assertEqual(self.rt["undeclared"], [])
        self.assertEqual(self.rt["unused_declarations"], [])
        self.assertTrue(self.rt["digest"]["match"])

    def test_compares_all_source_leaves(self):
        src = dict(dry.leaves({"proposal": golden()["proposal"], "line_items": golden()["line_items"]}))
        compared = {f["pointer"] for f in self.rt["fields"]}
        self.assertTrue(set(src) <= compared, set(src) - compared)

    def test_required_outputs_present_and_supported(self):
        self.assertEqual(self.rt["missing_required"], [])
        self.assertEqual(self.rt["decision"], "supported", self.rt["blocking_reasons"])
        li = self.rt["op_view"]["line_items"][0]
        self.assertEqual(self.rt["op_view"]["proposal"]["brief_ref"], "bridge:brief/fixture-0001")
        self.assertEqual(li["commitment"]["idempotency_key"], "fixture-buyer-commit-0001-display")

    def test_collapsed_terms_return_the_included_values(self):
        for c in self.rt["collapsed_checks"]:
            self.assertTrue(c["equal"], c)

    def test_without_bridge_record_the_view_is_inspection_only(self):
        p, _ = golden_adcp()
        r = reverse(p, CTX)
        self.assertEqual(r["decision"], "inspection_only")
        self.assertIn("/proposal/brief_ref", r["missing_required"])
        self.assertIn("/line_items/0/commitment/idempotency_key", r["missing_required"])


class Review4BudgetGuidance(unittest.TestCase):
    """Finding 4: AdCP total_budget_guidance is advice; it never becomes OP commitment_bounds."""

    def test_guidance_goes_to_extension_not_bounds(self):
        p, ctx = golden_adcp()
        p["total_budget_guidance"] = {"min": 10000, "recommended": 80000, "max": 500000, "currency": "USD"}
        r = reverse(p, ctx)
        self.assertNotIn("commitment_bounds", r["op_view"]["line_items"][0])
        self.assertEqual(r["op_view"]["ext"]["nfa_op_adcp"]["total_budget_guidance"]["max"], 500000)

    def test_bounds_are_validated_but_not_projected(self):
        g = golden()
        g["line_items"][0]["commitment"]["amount"] = Decimal("600000.00")
        self.assertIn("47.a", rules(op(g)))


class Review5StateAndTime(unittest.TestCase):
    """Finding 5: one eligibility check before projection; one evidence check for `agreed` and `converted`."""

    def blocked(self, mutate, rule):
        g = golden()
        mutate(g)
        r = op(g)
        self.assertIn(rule, rules(r))
        self.assertIsNone(r["projection"])

    def test_withdrawn_proposal_blocks(self):
        self.blocked(lambda g: g["proposal"].update(status="withdrawn"), "6")

    def test_withdrawn_line_blocks(self):
        self.blocked(lambda g: g["line_items"][0].update(status="withdrawn"), "17")

    def test_expired_offer_blocks(self):
        self.blocked(lambda g: g["proposal"].update(valid_until="2026-10-20T00:00:00Z"), "8.b")

    def test_future_offer_blocks(self):
        self.blocked(lambda g: g["proposal"].update(valid_from="2026-10-30T00:00:00Z"), "8.a")

    def test_expired_price_blocks(self):
        self.blocked(lambda g: g["line_items"][0]["pricing"][0].update(price_valid_until="2026-10-24T00:00:00Z"), "43")

    def test_flight_ending_before_it_starts_blocks(self):
        self.blocked(lambda g: g["line_items"][0]["commitment"].update(flight_end="2026-11-01T00:00:00-05:00"), "48.e")

    def test_accepted_without_evidence_is_neither_agreed_nor_converted(self):
        p, ctx = golden_adcp()
        p["proposal_status"] = "accepted"
        r = reverse(p, ctx)
        self.assertNotEqual(r["op_view"]["proposal"].get("status"), "agreed")
        self.assertNotEqual(r["op_view"]["line_items"][0].get("hold_status", {}).get("state"), "converted")
        self.assertEqual(r["decision"], "inspection_only")
        self.assertIn("D-07", rules(r))

    def test_accepted_with_seller_evidence_is_agreed_and_converted(self):
        p, ctx = golden_adcp()
        p.update(proposal_status="accepted", media_buy_id="mb_fixture_1", accepted_at="2026-10-24T12:00:00Z")
        r = reverse(p, ctx)
        self.assertEqual(r["op_view"]["proposal"]["status"], "agreed")
        self.assertEqual(r["op_view"]["line_items"][0]["status"], "agreed")
        self.assertEqual(r["op_view"]["line_items"][0]["hold_status"]["state"], "converted")


class Review6DefinitionPins(unittest.TestCase):
    """Finding 6: pins are not optional. A 3.2 session cannot verify them, so a proposal carrying them is not executable."""

    def test_definition_pins_block_on_a_32_session(self):
        p, ctx = golden_adcp()
        p["commercial_terms"]["definition_pins"] = [{"ref_kind": "format_option", "reference": {"x": 1}, "content_digest": "sha256:" + "A" * 43}]
        r = reverse(redigest(p), ctx)
        self.assertIn("adcp-only", rules(r))
        self.assertEqual(r["decision"], "inspection_only")

    def test_decisions_no_longer_treat_pins_as_an_optional_flag(self):
        text = (ROOT / "docs" / "DECISIONS.md").read_text(encoding="utf-8")
        self.assertFalse("beta.definition_pins" in text, "D-01 still lists definition pins as an optional flag")


class Review8Numbers(unittest.TestCase):
    """Finding 8: conformant JCS integers; equivalent numeric inputs normalized before validation."""

    def test_large_integer_uses_ecmascript_form(self):
        self.assertEqual(dry.jcs({"n": 10**21}), '{"n":1e+21}')
        self.assertEqual(dry.terms_digest({"n": 10**21}), dry.terms_digest({"n": 1e21}))

    def test_unrepresentable_integer_raises(self):
        with self.assertRaises(ValueError):
            dry.jcs({"n": 2**53 + 1})

    def test_integer_and_decimal_budgets_are_equivalent(self):
        a, b = golden(), golden()
        b["line_items"][0]["commitment"]["amount"] = 80000
        ra, rb = op(a), op(b)
        self.assertEqual(rb["decision"], "supported", rb["blocking_reasons"])
        self.assertEqual(ra["projection"]["terms_digest"], rb["projection"]["terms_digest"])

    def test_string_and_bool_amounts_are_rejected(self):
        for bad in ("80000.00", True):
            g = golden()
            g["line_items"][0]["commitment"]["amount"] = bad
            self.assertIn("48.b", rules(op(g)), bad)


@unittest.skipUnless(HAVE_ADCP, "AdCP 3.2.7 checkout not fetched")
class AdcpToOp(unittest.TestCase):
    def committed(self):
        return next(p for _, p in dry.guide_proposals() if p["proposal_status"] == "committed")

    def ctx(self, **kw):
        cat = dict(CTX["product_catalog"], premium_video_q4={"pricing_option_id": "cpm_guaranteed", "channel": "display", "enforces": {}})
        return dict(CTX, product_catalog=cat, **kw)

    def test_committed_32_proposal_projects_as_inventory_hold(self):
        p = self.committed()
        r = dry.evaluate_adcp("c", p, self.ctx(evaluated_at="2026-09-01T00:00:00Z"), "upstream_example")
        self.assertTrue(r["digest"]["match"])
        li = r["op_view"]["line_items"][0]
        self.assertEqual(li["hold_status"]["state"], "held")
        self.assertEqual(li["hold_status"]["hold_expires_at"], p["expires_at"])
        self.assertEqual(li["pricing"][0]["price_valid_until"], p["expires_at"])

    def test_lapsed_hold_projects_as_expired(self):
        r = dry.evaluate_adcp("c", self.committed(), self.ctx(), "upstream_example")
        self.assertEqual(r["op_view"]["proposal"]["status"], "expired")
        self.assertEqual(r["op_view"]["line_items"][0]["hold_status"]["state"], "expired")
        self.assertIn("D-07", rules(r))

    def test_hold_policy_is_never_projected_as_held(self):
        p = self.committed()
        p["hold_policy"] = {"available": False}  # 3.3 beta terms-only shape
        r = dry.evaluate_adcp("c", p, self.ctx(), "upstream_example")
        self.assertNotIn("hold_status", r["op_view"]["line_items"][0])
        self.assertIn("adcp-only", rules(r))

    def test_draft_has_no_hold(self):
        p = next(p for _, p in dry.guide_proposals() if p["proposal_status"] == "draft")
        r = dry.evaluate_adcp("d", p, self.ctx(), "upstream_example")
        self.assertNotIn("hold_status", r["op_view"]["line_items"][0])

    def test_upstream_examples_are_inspection_only_and_name_missing_fields(self):
        for _, p in dry.guide_proposals():
            r = dry.evaluate_adcp("g", p, CTX, "upstream_example")
            self.assertEqual(r["decision"], "inspection_only")
            self.assertIn("/proposal/brief_ref", r["missing_required"])

    def test_tampered_terms_fail_the_digest(self):
        p = self.committed()
        p["commercial_terms"]["purchases"][0]["pricing"]["fixed_price"] = Decimal("17")
        r = dry.evaluate_adcp("x", p, self.ctx(), "upstream_example")
        self.assertFalse(r["digest"]["match"])
        self.assertIn("N-01", rules(r))

    def test_brand_is_reported_lost(self):
        r = dry.evaluate_adcp("c", self.committed(), self.ctx(), "upstream_example")
        lost = [f for f in r["fields"] if f["pointer"].startswith("/commercial_terms/brand")]
        self.assertTrue(lost and all(f["verdict"] == "lost" for f in lost))


if __name__ == "__main__":
    unittest.main()
