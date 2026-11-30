// #6: the OpenProposal version comes from the stored, checked parent chain (FIELD_POLICY: depth + 1). Evidence: fixture.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lineageDepth } from "@nfa-op-adcp/gateway";

describe("#6: OpenProposal version from the stored lineage", () => {
  it("counts distinct proposal ids along checked parent links, and gives up on a broken link", () => {
    const d = { proposal_id: "p1" }, r = { proposal_id: "p2", parent_proposal_id: "p1" }, c = { proposal_id: "p3", parent_proposal_id: "p2" };
    const accepted = { ...c, proposal_status: "accepted" };
    assert.deepEqual([d, r, c, accepted].map((s) => lineageDepth([d, r, c, accepted], s)), [1, 2, 3, 3]);
    assert.equal(lineageDepth([d, { proposal_id: "p2", parent_proposal_id: "elsewhere" }], { proposal_id: "p2" }), undefined);
    assert.equal(lineageDepth([d], { proposal_id: "not-stored" }), undefined);
  });
});
