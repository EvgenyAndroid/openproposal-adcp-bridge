"""Drive the unchanged IAB buyer-agent DealsClient (buyer-agent 47ac319c, iab-agentic-primitives v0.5.1) against a facade.

Usage: <.oracle-py python> -I tests/oracle/iab_buyer_driver.py <repo root> <facade url> <product id>
The API key comes from NFA_IAB_KEY. Prints one JSON object with what the client returned.

Only the package __init__ modules are bypassed (they import CrewAI and other agent frameworks the client does not use):
empty package objects are registered for ad_buyer, ad_buyer.clients and ad_buyer.models with their real paths, so
deals_client.py, contract_mappers.py and the model modules load from the checkout byte for byte.
"""

import asyncio
import json
import os
import sys
import types

root = sys.argv[1]
check_only = sys.argv[2] == "--check"
url, product = (None, None) if check_only else (sys.argv[2], sys.argv[3])
buyer_src = os.path.join(root, "handoff", "reference_sources", "buyer-agent", "src")
primitives_src = os.path.join(root, "handoff", "reference_sources", "iab-agentic-primitives", "src")
sys.path[:0] = [primitives_src, buyer_src]
for name, sub in [("ad_buyer", ""), ("ad_buyer.clients", "clients"), ("ad_buyer.models", "models")]:
    module = types.ModuleType(name)
    module.__path__ = [os.path.join(buyer_src, "ad_buyer", sub) if sub else os.path.join(buyer_src, "ad_buyer")]
    sys.modules[name] = module

from ad_buyer.clients.deals_client import DealsClient, DealsClientError  # noqa: E402
from ad_buyer.models.deals import DealBookingRequest, QuoteRequest  # noqa: E402

if check_only:
    print("ok")
    sys.exit(0)


def failure(e: DealsClientError) -> dict:
    return {"status_code": e.status_code, "error_code": e.error_code, "unsupported": e.unsupported}


async def main() -> None:
    out: dict = {}
    async with DealsClient(url, api_key=os.environ["NFA_IAB_KEY"]) as client:
        quote = await client.request_quote(QuoteRequest(
            product_id=product, deal_type="PG", impressions=1_000_000, flight_start="2026-11-02", flight_end="2026-12-21", target_cpm=20.0,
        ))
        out["quote"] = quote.model_dump(mode="json")
        deal = await client.book_deal(DealBookingRequest(quote_id=quote.quote_id))
        out["deal"] = deal.model_dump(mode="json")
        out["deal_read"] = (await client.get_deal(deal.deal_id)).model_dump(mode="json")
        try:
            await client.book_deal(DealBookingRequest(quote_id=quote.quote_id))
        except DealsClientError as e:
            out["second_booking"] = failure(e)
        try:
            await client.request_quote(QuoteRequest(product_id=product, deal_type="PD", impressions=1000, flight_start="2026-11-02", flight_end="2026-12-21"))
        except DealsClientError as e:
            out["pd_quote"] = failure(e)
        try:
            await client.request_quote(QuoteRequest(product_id=product, deal_type="PG", impressions=1000))
        except DealsClientError as e:
            out["no_flight"] = failure(e)
    print(json.dumps(out))


asyncio.run(main())
