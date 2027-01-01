"""LOCAL TEST HARNESS. Runs IAB Tech Lab's Proposal Store with a fictional shelf, and its own test registry.

Run from a checkout of https://github.com/IABTechLab/proposal-store with its dependencies installed:

    uv run python <bridge>/scripts/aamp_store.py --store-port 8491 --registry-port 8492 --shelf bridge|demo

`POST /test-proof {x, domain, client}` on the registry port signs a Buyer Passport for any key. It exists only for this
test and listens on 127.0.0.1. The database is a temporary file, and nothing books outside the store's own sandbox.
"""
import argparse
import json
import os
import sys
import tempfile
import threading
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import httpx

sys.path.insert(0, os.path.join(os.getcwd(), "src"))
from proposal_store.cli import main  # noqa: E402
from proposal_store.testing.passport import Registry  # noqa: E402


def midnight(days: int) -> str:
    return (datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=days)).isoformat()


def shelf() -> dict:
    """One display line inside profile v0.2, and a second one outside it (guaranteed)."""
    line = {
        "line_item_id": "city-display", "name": "City News, 300x250", "channel": "display",
        "properties": {"available": [{"id": "cn", "name": "City News", "seller_relationship": "owner", "child_audience": "general",
                                      "ids": [{"type": "domain", "value": "city-news.example"}]}], "included": ["cn"]},
        "formats": {"available": ["display/300x250"], "included": ["display/300x250"]},
        "pricing": [{"pricing_id": "cpm", "cost_method": "CPM", "gross_rate": 24.0, "currency": "USD", "min_rate": 21.0}],
        "commitment": {"bounds": [{"unit": "spend", "min": 10000, "max": 400000}]},
        "flight": {"allowed": {"start": midnight(-1), "end": midnight(120)}},
        "hold_terms": {"available": True, "duration": "P7D"},
        "guarantee": {"delivery_type": "non_guaranteed"},
        "measurement": {"available": [{"id": "seller", "measured_by": "seller"}], "included": ["seller"], "invoiced_on": "seller"},
        "capacity_units": 50000000,
    }
    window = {"start": midnight(-1), "end": midnight(100)}
    template = {"key": "display", "name": "City News display", "description": "Run-of-site display on City News.", "offer_window": window, "line_items": [line]}
    owed = {**template, "key": "owed", "name": "City News display, guaranteed",
            "line_items": [{**line, "line_item_id": "city-owed", "guarantee": {"delivery_type": "guaranteed"}}]}
    brand = {"domain": "fixture-brand.example", "legal_name": "Fixture Brand, Inc."}
    to = {"kind": "buyer", "id": "buyer_bridge", "advertiser": "fixture-brand"}
    return {
        "seller": {"seller_id": "reg:city-news", "seller_name": "City News Media", "seller_domain": "city-news.example"},
        "buyers": [{"buyer_id": "buyer_bridge", "name": "Fixture Agency", "kind": "agency", "domain": "fixture-agency.example",
                    "advertisers": ["fixture-brand"], "advertiser_parties": {"fixture-brand": brand}}],
        "accounts": {"buyer_bridge": {"msa_signed": True, "credit_limit": 1000000, "payment_terms": "net 30"}},
        "templates": [template, owed],
        "issue": [{"template": "display", "audiences": [to]}, {"template": "owed", "audiences": [to]}],
    }


def registry(port: int) -> None:
    reg = Registry(lambda: datetime.now(UTC), issuer=f"http://127.0.0.1:{port}")

    class Handler(BaseHTTPRequestHandler):
        def reply(self, r: httpx.Response) -> None:
            self.send_response(r.status_code)
            self.send_header("content-type", r.headers.get("content-type", "application/json"))
            self.end_headers()
            self.wfile.write(r.content)

        def do_GET(self) -> None:
            self.reply(reg.answer(httpx.Request("GET", reg.issuer + self.path)))

        def do_POST(self) -> None:
            ask = json.loads(self.rfile.read(int(self.headers["content-length"])))
            agent = SimpleNamespace(domain=ask["domain"], key=SimpleNamespace(jwk={"kty": "OKP", "crv": "Ed25519", "x": ask["x"]}))
            self.reply(httpx.Response(200, json={"proof": reg.proof(agent, "client_confirmed", ask["client"])}))

        def log_message(self, *_: object) -> None:
            pass

    threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever, daemon=True).start()


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--store-port", type=int, default=8491)
    args.add_argument("--registry-port", type=int, default=8492)
    args.add_argument("--shelf", choices=("bridge", "demo"), default="bridge")
    args.add_argument("--approval-threshold", default="250000")
    a = args.parse_args()
    os.environ["PROPOSAL_STORE_PASSPORT_ISSUER"] = f"http://127.0.0.1:{a.registry_port}"
    os.environ["PROPOSAL_STORE_PASSPORT_URL"] = f"http://127.0.0.1:{a.store_port}"
    os.environ["PROPOSAL_STORE_APPROVAL_THRESHOLD"] = a.approval_threshold
    registry(a.registry_port)
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        db, seed = os.path.join(tmp, "store.db"), []
        if a.shelf == "bridge":
            seed = [os.path.join(tmp, "shelf.json")]
            with open(seed[0], "w", encoding="utf-8") as f:
                json.dump(shelf(), f)
        main(["seed", "--db", db, "--no-activity", *seed])
        sys.exit(main(["serve", "--db", db, "--port", str(a.store_port)]))
