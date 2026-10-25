// The inspector page: one self-contained HTML document (no external fonts, scripts or styles), served on 127.0.0.1.
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bridge Inspector</title>
<style>
:root {
  --bg: #f5f6f4; --surface: #ffffff; --sunk: #eef0ec; --line: #d8dcd5; --fg: #1b201d; --muted: #5b645e;
  --ok: #1d7748; --ok-soft: #dff1e6; --bad: #b3261e; --bad-soft: #fbe5e2; --warn: #8a5300; --warn-soft: #f8ecd6;
  --unk: #6b3fa0; --unk-soft: #efe6f8; --op: #2f6f5e; --adcp: #3a4f8c;
  --mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) { :root {
  --bg: #121614; --surface: #1a1f1c; --sunk: #151a17; --line: #2c3430; --fg: #e3e8e4; --muted: #99a49c;
  --ok: #5fcb91; --ok-soft: #163225; --bad: #ff8b7e; --bad-soft: #3a1b17; --warn: #e6a64c; --warn-soft: #36290f;
  --unk: #c3a1f0; --unk-soft: #2a1f3a; --op: #6fbfa5; --adcp: #9db0ec; color-scheme: dark; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 var(--sans); }
header { padding: 16px max(16px, env(safe-area-inset-left)); border-bottom: 1px solid var(--line); background: var(--surface); display: grid; gap: 6px; }
header h1 { margin: 0; font-size: 20px; }
.banner { font: 12px/1.4 var(--mono); color: var(--warn); background: var(--warn-soft); padding: 6px 10px; border-radius: 4px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px; font: 12px/1.3 var(--mono); color: var(--muted); }
.meta span { border: 1px solid var(--line); padding: 3px 7px; border-radius: 3px; background: var(--bg); }
.wrap { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); min-height: calc(100vh - 120px); }
@media (max-width: 860px) { .wrap { grid-template-columns: minmax(0, 1fr); } }
nav { border-right: 1px solid var(--line); padding: 12px; display: grid; gap: 6px; align-content: start; }
nav button { all: unset; cursor: pointer; display: grid; gap: 4px; padding: 9px 10px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); }
nav button[aria-current="true"] { border-color: var(--fg); box-shadow: inset 3px 0 0 var(--fg); }
nav button:focus-visible, .run:focus-visible, .chip:focus-visible, summary:focus-visible { outline: 2px solid var(--adcp); outline-offset: 2px; }
nav .t { font-weight: 600; }
main { padding: 16px max(16px, env(safe-area-inset-right)) 40px 16px; display: grid; gap: 18px; align-content: start; min-width: 0; }
h2 { margin: 0; font-size: 19px; } h3 { margin: 0 0 6px; font-size: 14px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.pill { display: inline-block; font: 600 11px/1 var(--mono); padding: 4px 7px; border-radius: 3px; }
.o-supported { color: var(--ok); background: var(--ok-soft); }
.o-refused, .o-rejected_before_dispatch { color: var(--bad); background: var(--bad-soft); }
.o-successor_rejected { color: var(--warn); background: var(--warn-soft); }
.o-unknown_then_reconciled, .o-crashed_then_recovered { color: var(--unk); background: var(--unk-soft); }
.unknown { border: 2px solid var(--unk); background: var(--unk-soft); color: var(--fg); padding: 10px 12px; border-radius: 6px; font-weight: 600; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.checks li { display: flex; gap: 8px; align-items: baseline; }
.pass { color: var(--ok); font: 700 12px var(--mono); } .fail { color: var(--bad); font: 700 12px var(--mono); }
.panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 860px) { .panels { grid-template-columns: minmax(0, 1fr); } }
.panel { min-width: 0; display: grid; gap: 6px; } .panel.src pre { border-left: 3px solid var(--op); } .panel.tgt pre { border-left: 3px solid var(--adcp); }
pre { margin: 0; padding: 10px 12px; background: var(--sunk); border: 1px solid var(--line); border-radius: 5px; font: 12px/1.45 var(--mono); overflow: auto; max-height: 380px; }
.tbl { overflow-x: auto; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th, td { text-align: left; vertical-align: top; padding: 6px 9px; border-top: 1px solid var(--line); }
thead th { border-top: 0; background: var(--sunk); font: 600 11px var(--mono); text-transform: uppercase; color: var(--muted); }
td.m { font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
td.m:nth-child(2) { min-width: 230px; } td.m:nth-child(3) { min-width: 120px; }
.v-mapped { color: var(--ok); } .v-lost, .v-blocked { color: var(--bad); } .v-withheld { color: var(--warn); } .v-preserved, .v-extension { color: var(--muted); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
.chip { all: unset; cursor: pointer; font: 12px var(--mono); padding: 4px 8px; border: 1px solid var(--line); border-radius: 3px; background: var(--surface); }
.chip[aria-pressed="true"] { background: var(--fg); color: var(--bg); }
details { border: 1px solid var(--line); border-radius: 5px; background: var(--surface); }
details + details { margin-top: 6px; }
summary { cursor: pointer; padding: 7px 10px; font: 12px var(--mono); display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
details pre { margin: 0 10px 10px; }
.badge { font: 11px var(--mono); padding: 2px 6px; border-radius: 3px; background: var(--sunk); }
.badge.ok { color: var(--ok); } .badge.bad { color: var(--bad); } .badge.rep { color: var(--unk); }
.run { all: unset; cursor: pointer; font: 600 13px var(--sans); padding: 7px 12px; border-radius: 5px; background: var(--fg); color: var(--bg); justify-self: start; }
.muted { color: var(--muted); } .blk { color: var(--bad); font: 12px var(--mono); }
</style>
</head>
<body>
<header>
  <h1>OpenProposal ⇄ AdCP bridge inspector</h1>
  <div class="banner">FIXTURE EVIDENCE · SIMULATED. Synthetic sellers on 127.0.0.1; every hold and booking is simulated; no real inventory or spend. Not an interoperability claim.</div>
  <div class="meta" id="meta">Running scenarios over local wires…</div>
  <button class="run" id="rerun" type="button">Run all scenarios again</button>
</header>
<div class="wrap">
  <nav id="nav" aria-label="Scenarios"></nav>
  <main id="main"><p class="muted">Loading live results…</p></main>
</div>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const json = (v) => esc(JSON.stringify(v, null, 2));
const OUTCOME = { supported: "supported", refused: "refused", rejected_before_dispatch: "rejected before dispatch", successor_rejected: "successor rejected", unknown_then_reconciled: "OUTCOME_UNKNOWN → reconciled", crashed_then_recovered: "crash → recovered" };
let run = null, current = 0, filter = "all";

function nav() {
  document.getElementById("nav").innerHTML = run.scenarios.map((s, i) =>
    '<button type="button" data-i="' + i + '" aria-current="' + (i === current) + '"><span class="t">' + esc(s.title) + '</span>' +
    '<span><span class="pill o-' + s.outcome + '">' + esc(OUTCOME[s.outcome]) + '</span> <span class="muted">Direction ' + s.direction + '</span></span></button>').join("");
}

function detail() {
  const s = run.scenarios[current];
  const verdicts = {};
  s.fields.forEach((f) => (verdicts[f.verdict] = (verdicts[f.verdict] || 0) + 1));
  const rows = s.fields.filter((f) => filter === "all" || f.verdict === filter);
  const allPass = s.checks.every((c) => c.pass);
  document.getElementById("main").innerHTML =
    '<div><h2>' + esc(s.title) + '</h2><p>' + esc(s.shows) + '</p><p><span class="pill o-' + s.outcome + '">' + esc(OUTCOME[s.outcome]) + '</span> <span class="muted">Direction ' + s.direction + ' · ' + esc(s.evidence) + '</span></p></div>' +
    (s.outcome === "unknown_then_reconciled" || s.outcome === "crashed_then_recovered" ? '<div class="unknown">An operation in this scenario had an UNKNOWN outcome. The bridge did not retry with a new key and did not report success until reconciliation confirmed it.</div>' : "") +
    '<section><h3>Observed checks ' + (allPass ? '<span class="pass">all pass</span>' : '<span class="fail">FAILING</span>') + '</h3><ul class="checks">' +
      s.checks.map((c) => '<li><span class="' + (c.pass ? "pass" : "fail") + '">' + (c.pass ? "PASS" : "FAIL") + '</span><span>' + esc(c.label) + '</span></li>').join("") + '</ul></section>' +
    (s.blocking.length ? '<section><h3>Blocking reasons</h3>' + s.blocking.map((b) => '<div class="blk">' + esc(b.code || b.rule) + ' · ' + esc(b.rule) + ' · ' + esc(b.pointer) + '<br><span class="muted">' + esc(b.reason) + '</span></div>').join("") + '</section>' : "") +
    '<section class="panels"><div class="panel src"><h3>Source · ' + esc(s.source.label) + '</h3><pre tabindex="0">' + json(s.source.value) + '</pre></div>' +
      '<div class="panel tgt"><h3>Target · ' + esc(s.target.label) + '</h3><pre tabindex="0">' + json(s.target.value) + '</pre></div></section>' +
    (s.guarantees.preserved.length || s.guarantees.missing.length ? '<section><h3>Guarantees</h3><p><span class="pass">kept</span> ' + esc(s.guarantees.preserved.join(", ") || "none") + '<br><span class="fail">lost</span> ' + esc(s.guarantees.missing.join(", ") || "none") + '</p></section>' : "") +
    (s.fields.length ? '<section><h3>Field mappings</h3><div class="chips" role="group" aria-label="Filter by verdict"><button class="chip" type="button" data-f="all" aria-pressed="' + (filter === "all") + '">all ' + s.fields.length + '</button>' +
      Object.entries(verdicts).map(([k, n]) => '<button class="chip" type="button" data-f="' + k + '" aria-pressed="' + (filter === k) + '">' + k + ' ' + n + '</button>').join("") + '</div>' +
      '<div class="tbl"><table><thead><tr><th>Rule</th><th>Pointer</th><th>Verdict</th><th>Value</th><th>Why</th></tr></thead><tbody>' +
      rows.map((f) => '<tr><td class="m">' + esc(f.rule) + '</td><td class="m">' + esc(f.pointer) + '</td><td class="m v-' + f.verdict + '">' + esc(f.verdict) + '<br><span class="muted">' + esc(f.classification) + '</span></td><td class="m">' + esc(typeof f.value === "string" ? f.value : JSON.stringify(f.value)) + '</td><td>' + esc(f.reason || "") + '</td></tr>').join("") +
      '</tbody></table></div></section>' : "") +
    '<section><h3>Wire transcript (' + s.transcript.length + ' calls)</h3>' + (s.transcript.length ? s.transcript.map((t) =>
      '<details><summary><span class="badge">' + t.channel.toUpperCase() + '</span><b>' + esc(t.name) + '</b>' +
      (t.status === 0 ? '<span class="badge bad">no reply (connection died)</span>' : t.status !== undefined ? '<span class="badge ' + (t.status < 400 ? "ok" : "bad") + '">HTTP ' + t.status + '</span>' : "") +
      (t.schema_valid !== undefined ? '<span class="badge ' + (t.schema_valid ? "ok" : "bad") + '">' + (t.schema_valid ? "3.2.7 schema-valid" : "SCHEMA-INVALID") + '</span>' : "") +
      (t.replayed || (t.response && t.response.replayed) ? '<span class="badge rep">replayed</span>' : "") +
      '</summary><pre>request ' + json(t.request) + '</pre><pre>response ' + json(t.response) + '</pre></details>').join("") : '<p class="muted">No wire calls: this scenario was evaluated locally.</p>') + '</section>' +
    '<section><h3>Simulated effects</h3>' + (s.effects.length ? '<pre>' + json(s.effects) + '</pre>' : '<p class="muted">None.</p>') + '</section>';
}

function render() {
  document.getElementById("meta").innerHTML = ["profile " + run.profile_id, "mapping " + run.mapping_version,
    "OpenProposal " + String(run.sources.openproposal?.commit).slice(0, 8), "AdCP " + run.sources.adcp_stable?.label + " " + String(run.sources.adcp_stable?.commit).slice(0, 8),
    "clock " + run.evaluation_clock, "ran " + run.generated_at].map((x) => "<span>" + esc(x) + "</span>").join("");
  nav();
  detail();
}

async function load(fresh) {
  document.getElementById("rerun").disabled = true;
  const res = await fetch(fresh ? "/api/run" : "/api/scenarios", { method: fresh ? "POST" : "GET" });
  run = await res.json();
  document.getElementById("rerun").disabled = false;
  render();
}

document.getElementById("nav").addEventListener("click", (e) => { const b = e.target.closest("button[data-i]"); if (b) { current = Number(b.dataset.i); filter = "all"; render(); } });
document.getElementById("main").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) { filter = c.dataset.f; detail(); } });
document.getElementById("rerun").addEventListener("click", () => load(true));
load(false);
</script>
</body>
</html>`;
