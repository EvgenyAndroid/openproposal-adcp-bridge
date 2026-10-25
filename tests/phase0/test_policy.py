"""Phase 0 tests: field-policy manifest, AdCP digest rule, and the both-direction policy dry run.

Run from the repo root:  python -I -m unittest discover -s tests/phase0 -v
Tests that read upstream checkouts skip when the loader has not fetched them.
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
        # RFC 8785 appendix B examples and ECMAScript edge cases.
        for f, s in ((0.0, "0"), (-0.0, "0"), (1e21, "1e+21"), (1e-7, "1e-7"), (0.000001, "0.000001"),
                     (333333333.3333333, "333333333.3333333"), (9007199254740992.0, "9007199254740992"),
                     (295147905179352830000.0, "295147905179352830000"), (5e-324, "5e-324"), (24.0, "24"), (0.1, "0.1")):
            self.assertEqual(dry.es_number(f), s)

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
        r = dry.evaluate_op("golden", golden(), CTX, POLICY, "fixture")
        self.assertEqual(r["decision"], "supported", r["blocking_reasons"])
        self.assertFalse(r["dispatched"])
        p = r["projection"]
        self.assertEqual(p["proposal_status"], "draft")
        self.assertEqual(p["expires_at"], "2026-11-15T23:59:59Z")  # earliest of offer and price clocks
        self.assertEqual(p["commercial_terms"]["purchases"][0]["pricing"]["fixed_price"], 24)
        self.assertEqual(dry.terms_digest(json.loads(json.dumps(p["commercial_terms"]))), p["terms_digest"])

    @unittest.skipUnless(HAVE_ADCP, "AdCP 3.2.7 checkout not fetched")
    def test_golden_projection_validates_against_adcp_32(self):
        r = dry.evaluate_op("golden", golden(), CTX, POLICY, "fixture")
        self.assertEqual(dry.validate_proposal(dry.schema_validator(), json.loads(json.dumps(r["projection"]))), [])

    def test_date_only_flight_blocks(self):
        g = golden()
        g["line_items"][0]["commitment"]["flight_start"] = "2026-11-02"
        self.assertIn("48.d", rules(dry.evaluate_op("t", g, CTX, POLICY, "fixture")))

    def test_self_declared_hold_blocks(self):
        g = golden()
        g["line_items"][0]["hold_status"]["state"] = "held"
        self.assertIn("49.d", rules(dry.evaluate_op("t", g, CTX, POLICY, "fixture")))

    def test_gross_and_agreed_must_match(self):
        g = golden()
        g["line_items"][0]["pricing"][0]["gross_rate"] = Decimal("26.00")
        self.assertIn("40", rules(dry.evaluate_op("t", g, CTX, POLICY, "fixture")))

    def test_two_pricing_rows_block(self):
        g = golden()
        g["line_items"][0]["pricing"].append(copy.deepcopy(g["line_items"][0]["pricing"][0]))
        self.assertIn("38.a", rules(dry.evaluate_op("t", g, CTX, POLICY, "fixture")))

    def test_confidential_rates_never_reach_the_projection(self):
        g = golden()
        g["line_items"][0]["pricing"][0].update(seller_rate=Decimal("20.40"), floor=Decimal("21.00"))
        r = dry.evaluate_op("t", g, CTX, POLICY, "fixture")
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
            r = dry.evaluate_op(ex, {"proposal": prop, "line_items": [li]}, CTX, POLICY, "upstream_example")
            self.assertEqual(r["decision"], "unsupported")
            self.assertIsNone(r["projection"])
            self.assertTrue(must <= rules(r), (ex, must - rules(r)))


@unittest.skipUnless(HAVE_ADCP, "AdCP 3.2.7 checkout not fetched")
class AdcpToOp(unittest.TestCase):
    def committed(self):
        return next(p for _, p in dry.guide_proposals() if p["proposal_status"] == "committed")

    def test_committed_32_proposal_projects_as_inventory_hold(self):
        p = self.committed()
        before = dict(CTX, evaluated_at="2026-09-01T00:00:00Z")  # the guide's hold runs to 2026-09-15
        r = dry.evaluate_adcp("c", p, before, "upstream_example", catalog_channel="display")
        self.assertTrue(r["digest"]["match"])
        li = r["op_view"]["line_items"][0]
        self.assertEqual(li["hold_status"]["state"], "held")
        self.assertEqual(li["hold_status"]["hold_expires_at"], p["expires_at"])
        self.assertEqual(li["pricing"][0]["price_valid_until"], p["expires_at"])

    def test_lapsed_hold_projects_as_expired(self):
        r = dry.evaluate_adcp("c", self.committed(), CTX, "upstream_example", catalog_channel="display")
        self.assertEqual(r["op_view"]["proposal"]["status"], "expired")
        self.assertEqual(r["op_view"]["line_items"][0]["hold_status"]["state"], "expired")
        self.assertIn("D-07", rules(r))

    def test_hold_policy_is_never_projected_as_held(self):
        p = self.committed()
        p["hold_policy"] = {"available": False}  # 3.3 beta terms-only shape
        r = dry.evaluate_adcp("c", p, CTX, "upstream_example", catalog_channel="display")
        self.assertNotIn("hold_status", r["op_view"]["line_items"][0])
        self.assertIn("adcp-only", rules(r))

    def test_draft_has_no_hold(self):
        p = next(p for _, p in dry.guide_proposals() if p["proposal_status"] == "draft")
        r = dry.evaluate_adcp("d", p, CTX, "upstream_example", catalog_channel="display")
        self.assertNotIn("hold_status", r["op_view"]["line_items"][0])

    def test_accepted_without_evidence_is_not_agreed(self):
        p = self.committed()
        p["proposal_status"] = "accepted"
        r = dry.evaluate_adcp("a", p, CTX, "upstream_example", catalog_channel="display")
        self.assertEqual(r["op_view"]["proposal"]["status"], "published")

    def test_tampered_terms_fail_the_digest(self):
        p = self.committed()
        p["commercial_terms"]["purchases"][0]["pricing"]["fixed_price"] = Decimal("17")
        r = dry.evaluate_adcp("x", p, CTX, "upstream_example", catalog_channel="display")
        self.assertFalse(r["digest"]["match"])
        self.assertIn("N-01", rules(r))

    def test_brand_is_reported_lost(self):
        r = dry.evaluate_adcp("c", self.committed(), CTX, "upstream_example", catalog_channel="display")
        lost = [f for f in r["fields"] if f["pointer"].startswith("/commercial_terms/brand")]
        self.assertTrue(lost and all(f["verdict"] == "lost" for f in lost))


class RoundTrip(unittest.TestCase):
    def test_only_declared_losses(self):
        r = dry.evaluate_op("golden", golden(), CTX, POLICY, "fixture")
        rt = dry.round_trip(r, CTX)
        self.assertTrue(rt["digest"]["match"])
        lost = {f["pointer"] for f in rt["fields"] if not f["preserved"]}
        self.assertEqual(lost, set(dry.EXPECTED_LOSS))
        kept = {f["pointer"] for f in rt["fields"] if f["preserved"]}
        for p in ("/line_items/0/pricing/0/agreed_rate", "/line_items/0/commitment/amount",
                  "/line_items/0/commitment/flight_start", "/proposal/seller_id"):
            self.assertIn(p, kept)


if __name__ == "__main__":
    unittest.main()
