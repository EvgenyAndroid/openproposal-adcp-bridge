// Every key OpenProposal 1.0 (v1.0, 80bcfdb) defines on a display line item or its proposal, and what profile v0.2 does
// with it. A key this table does not list is not defined by 1.0 for these objects: it is ignored and reported, as section 2
// requires. tests/core/op10.test.ts checks the table against the pinned specification, so no defined key goes unnoticed.

/**
 * mapped    read, and carried into the AdCP proposal or its id map
 * checked   read and enforced by op10.ts; not carried as a value
 * info      describes the offer or its history; no execution effect
 * lost      an option the AdCP side does not carry; reported, never silent
 * withheld  confidential; its value never leaves the source artifact
 * reserved  the specification tells a receiver without support to ignore it
 * refused   a term v0.2 cannot carry; the offer is refused when it is present
 */
export type Op10Use = "mapped" | "checked" | "info" | "lost" | "withheld" | "reserved" | "refused";

const L = "line_items[]";
const all = (use: Op10Use, why: string, prefix: string, keys: string): Record<string, [Op10Use, string]> =>
  Object.fromEntries(keys.split(" ").map((k) => [prefix ? `${prefix}.${k}` : k, [use, why]]));

export const OP10_FIELDS: Readonly<Record<string, readonly [Op10Use, string]>> = {
  // ---- section 4, proposal ----
  ...all("mapped", "Identity, revision and offer text.", "", "proposal_id version status description"),
  name: ["info", "Display text."],
  "seller.domain": ["mapped", "Resolved through the connector's verified identity map."],
  "seller.legal_name": ["mapped", "Names the seller in the AdCP proposal's name."],
  "seller.registry_id": ["info", "Attests the domain only; an unresolved id never invalidates the document (4.1.3)."],
  "issued_to.buyer.domain": ["checked", "Must be the authenticated buyer's domain."],
  ...all("info", "Display text, and an optional registry id.", "issued_to.buyer", "legal_name registry_id"),
  "issued_to.buyer.seats": ["info", "Used for deals; a direct order has no seat."],
  "issued_to.advertiser.domain": ["checked", "Must be the authenticated brand's domain."],
  ...all("info", "Display text, and an optional registry id.", "issued_to.advertiser", "legal_name registry_id"),
  "issued_to.advertiser.categories": ["info", "Checked against ad_policy and exclusivity, which v0.2 refuses."],
  "issued_to.route": ["refused", "A routed proposal is not issued to this buyer; the seller issues a copy to the buyer first (4.1.1)."],
  "issued_to.curation": ["refused", "A curator and its fee have no AdCP mapping in v0.2."],
  issued_from: ["info", "Lineage."],
  assent: ["refused", "The proposal already carries agreement records; v0.2 starts from an offer nobody has committed to."],
  ...all("mapped", "The offer window; `end` is exclusive.", "offer_window", "start end"),
  "sold_as.mode": ["info", "With one line item, `whole` and `separately` mean the same."],
  "sold_as.minimum": ["refused", "A minimum commitment has no AdCP mapping in v0.2."],
  "sold_as.price": ["refused", "A bundle price has no AdCP mapping in v0.2."],
  "sold_as.unlocks": ["refused", "Unlocked add-ons or prices have no AdCP mapping in v0.2."],
  negotiation_history: ["info", "The seller's log; agreement is never read from it (4.1.8)."],
  case_studies: ["info", "Advisory; outside the binding record (4.2)."],

  // ---- section 5.1, identity ----
  ...all("mapped", "Identity and state.", L, "line_item_id status channel"),
  [`${L}.name`]: ["info", "Display text."],
  [`${L}.hold`]: ["checked", "A live hold needs the seller's receipt; a self-declared one is refused (D-08)."],
  [`${L}.medium`]: ["refused", "Display defines no media."],
  [`${L}.service`]: ["refused", "Services are not media and have no AdCP mapping in v0.2."],

  // ---- section 5.2, inventory ----
  [`${L}.properties.available`]: ["checked", "The chosen entries are read below; the others are not bought."],
  [`${L}.properties.available_from`]: ["info", "Every chosen entry must be written out in available[] (2.2)."],
  [`${L}.properties.included`]: ["mapped", "The seller's base set; the configured product must enforce it exactly (D-12)."],
  [`${L}.properties.selected`]: ["checked", "v0.2 executes the base set only."],
  [`${L}.properties.pricing`]: ["info", "Prices options outside the base set, which v0.2 does not buy."],
  [`${L}.properties.max_select`]: ["info", "Caps a choice v0.2 does not make."],
  [`${L}.properties.total_count`]: ["checked", "May not exceed the properties listed."],
  ...all("info", "Describes the outlet.", `${L}.properties.available[]`, "id name seller_relationship content_languages content_categories location"),
  [`${L}.properties.available[].child_audience`]: ["checked", "A child-directed outlet is refused."],
  [`${L}.properties.available[].ids`]: ["mapped", "The domain is the property's identity; `id` is unique only within its line item."],
  [`${L}.properties.available[].units`]: ["refused", "Faces or screens do not apply to display."],
  [`${L}.properties.available[].ad_policy`]: ["refused", "The outlet's rules on advertisers and creative cannot be carried to AdCP in v0.2."],
  [`${L}.content_scope`]: ["refused", "A narrower content scope has no AdCP mapping in v0.2."],
  [`${L}.availability.type`]: ["info", "Forecast or reservable."],
  [`${L}.availability.as_of`]: ["info", "When the seller computed it."],
  ...all("checked", "A commitment must fit the stated availability (5.2.3).", `${L}.availability`, "unit format quantity"),
  [`${L}.availability.weeks`]: ["refused", "Weekly availability cannot be checked against one flight total."],

  // ---- section 5.3, targeting ----
  [`${L}.audiences.available`]: ["info", "Options; none is bought unless chosen."],
  [`${L}.audiences.available_from`]: ["info", "Options; none is bought unless chosen."],
  ...all("checked", "v0.2 buys no audience; a chosen one is refused.", `${L}.audiences`, "included selected"),
  ...all("info", "Applies to options v0.2 does not buy.", `${L}.audiences`, "pricing max_select"),
  ...all("refused", "Audience composition has no AdCP mapping in v0.2.", `${L}.audiences`, "groups excluded"),
  ...all("mapped", "Countries only; the configured product must enforce them exactly (D-12).", `${L}.geo`, "allowed default value"),
  [`${L}.daypart`]: ["refused", "Dayparts have no AdCP mapping in v0.2."],

  // ---- section 5.4, creative ----
  [`${L}.formats.available`]: ["info", "Options; only the base set is bought."],
  [`${L}.formats.available_from`]: ["info", "Every chosen format must be written out in available[] (2.2)."],
  [`${L}.formats.included`]: ["mapped", "Through the connector's format map; the product must enforce it exactly (D-12)."],
  [`${L}.formats.selected`]: ["checked", "v0.2 executes the base set only."],
  ...all("info", "Applies to options v0.2 does not buy.", `${L}.formats`, "pricing max_select"),
  [`${L}.specs[].format`]: ["info", "Names the format."],
  [`${L}.specs[].registry_version`]: ["checked", "The format map is reviewed against registry 2026.1."],
  [`${L}.specs[].tighten`]: ["refused", "Stricter creative limits have no AdCP mapping in v0.2."],
  [`${L}.creative_delivery`]: ["refused", "Creative deadlines and review rules have no AdCP mapping in v0.2."],
  [`${L}.assets`]: ["refused", "Creative assets are not part of proposal negotiation."],

  // ---- section 5.5, terms ----
  [`${L}.pricing[].pricing_id`]: ["checked", "The commitment must name it, or there is only one price."],
  ...all("mapped", "The fixed CPM.", `${L}.pricing[]`, "cost_method gross_rate currency price_valid_until"),
  [`${L}.pricing[].agency_commission`]: ["checked", "Only an absent or zero commission is executable; AdCP would carry the gross rate as the net price."],
  [`${L}.pricing[].net_rate`]: ["checked", "Must equal the gross rate."],
  [`${L}.pricing[].agreed_rate`]: ["mapped", "Derived: with the base set and no granted request it is the gross rate, and a stated one must equal it."],
  [`${L}.pricing[].min_rate`]: ["withheld", "Readable only by the issued buyer (5.5.1)."],
  [`${L}.pricing[].cost_parameters`]: ["refused", "CPM needs no parameters; these have no AdCP mapping."],
  [`${L}.commitment.bounds`]: ["checked", "The amount must fit every bound and step."],
  [`${L}.commitment.pricing_id`]: ["checked", "Must name the offered price."],
  ...all("mapped", "The buyer's spend, gross.", `${L}.commitment`, "basis amount currency"),
  [`${L}.commitment.weeks`]: ["refused", "A weekly shape has no AdCP mapping in v0.2."],
  [`${L}.commitment.seats`]: ["refused", "Seats belong to deals; v0.2 executes direct orders."],
  [`${L}.commitment.derived`]: ["checked", "The derived spend must equal the amount."],
  ...all("mapped", "The purchase's start and end; both standards exclude the end.", `${L}.flight`, "allowed value"),
  [`${L}.flight.default`]: ["refused", "5.5.3 says an absent value means all of `allowed`, and 3.2 says it means `default`; the bridge does not choose."],
  [`${L}.hold_terms.available`]: ["mapped", "A hold then needs the seller's finalize."],
  ...all("lost", "AdCP 3.2 sets a hold's length when the seller commits; it cannot be asked for.", `${L}.hold_terms`, "duration extendable max_total"),
  [`${L}.hold_terms.renewal_right`]: ["refused", "First refusal on the next cycle has no AdCP mapping."],
  [`${L}.guarantee.delivery_type`]: ["checked", "Only non_guaranteed is executable."],
  ...all("refused", "Promised levels and makegoods have no AdCP mapping in v0.2.", `${L}.guarantee`, "metrics evaluation_period makegood"),
  ...all("checked", "Only the seller's own count is executable.", `${L}.measurement`, "available included selected invoiced_on"),
  [`${L}.measurement.available_from`]: ["info", "Every chosen option must be written out in available[] (2.2)."],
  ...all("info", "Applies to options v0.2 does not buy.", `${L}.measurement`, "pricing max_select"),
  ...all("info", "Names the option.", `${L}.measurement.available[]`, "id"),
  [`${L}.measurement.available[].measured_by`]: ["checked", "Must be the seller."],
  ...all("refused", "Counting terms have no AdCP mapping in v0.2.", `${L}.measurement.available[]`, "qualifier final_after discrepancy_threshold"),
  [`${L}.cancellation_policy`]: ["checked", "A chosen right to cancel is refused; none chosen means no right (5.5.7)."],
  [`${L}.exclusivity`]: ["checked", "Chosen exclusivity is refused; none chosen means none (5.5.8)."],
  [`${L}.preemption`]: ["refused", "The seller's right to preempt has no AdCP mapping in v0.2."],

  // ---- section 5.6, handoff ----
  [`${L}.transaction_mechanism`]: ["mapped", "Only direct_io, which is also the default when absent."],
  [`${L}.reporting`]: ["checked", "A chosen report is refused; AdCP has no mapping for it in v0.2."],
  [`${L}.external_references`]: ["info", "Other systems' ids; not terms (5.6.3)."],
  [`${L}.billing.invoicing_party`]: ["refused", "A third-party invoicer has no AdCP mapping in v0.2."],
  ...all("checked", "Only the default the specification applies when billing is absent.", `${L}.billing`, "invoice_period over_delivery"),

  // ---- section 5.7, profiles ----
  ...all("reserved", "Reserved in 1.0: a receiver without support ignores it (5.7).", `${L}.display`, "environments activation_route third_party_tags"),
  [`${L}.display.addressable_scale`]: ["info", "An advisory figure, outside the binding record."],
  ...all("refused", "No AdCP mapping in v0.2.", `${L}.display`, "placement device frequency_cap buyer_supplied serving_mode break_position"),
  ...all("refused", "Another channel's or an app's profile on a display line item.", L, "app video ctv audio native ooh linear_tv print"),
};

const objects = new Set<string>(), lists = new Set<string>();
for (const path of Object.keys(OP10_FIELDS)) {
  const parts = path.split(".");
  for (let i = 1; i < parts.length; i++) {
    const p = parts.slice(0, i).join(".");
    if (p.endsWith("[]")) lists.add(p.slice(0, -2)); else objects.add(p);
  }
}
/** Paths that are objects, or lists of objects, whose own keys are listed. */
export const OP10_OBJECTS: ReadonlySet<string> = objects;
export const OP10_LISTS: ReadonlySet<string> = lists;
