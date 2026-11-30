// The inspector page: one self-contained HTML document (no external fonts, scripts or styles), served on 127.0.0.1.
// Styled in No Fluff Advisory's "Graphite" skin (cool blue-grey paper, ink, a bronze accent; Fraunces and Inter when
// installed, else the same fallbacks), matching the hosted copy at nofluffadvisory.com/admin/bridge-inspector/.
// Scenarios are grouped by direction: A (an AdCP buyer buying from an OpenProposal seller through the MCP gateway),
// B (a Bridge Profile client buying from a native AdCP seller through the Bridge API) and C (an IAB buyer client
// through the REST facade), with a switch for each direction the run has scenarios for.
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bridge Inspector</title>
<style>
:root {
  --ink: #1a1c20; --ink-muted: #565a61; --ink-light: #5d626a; --paper: #ebedf1; --paper-2: #dee1e7; --card: #f5f6f8; --rule: #ccd0d7;
  --accent: #6e5730; --accent-2: #a98a57; --warm: #586472; --risk: #a5473a; --ok: #3f6b52;
  --ok-soft: rgba(63, 107, 82, .1); --bad-soft: rgba(165, 71, 58, .09); --unk-soft: rgba(88, 100, 114, .12); --acc-soft: rgba(110, 87, 48, .09);
  --dir-A: var(--warm); --dir-B: var(--accent); --dir-C: var(--ink-muted);
  --serif: "Fraunces", "Iowan Old Style", Georgia, serif;
  --sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace;
  color-scheme: light;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 14px/1.55 var(--sans); -webkit-font-smoothing: antialiased; font-variant-numeric: lining-nums tabular-nums; }
.shell { max-width: 1240px; margin: 0 auto; padding: 0 max(20px, env(safe-area-inset-left)); }
header { padding: 36px 0 18px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.eyebrow { font: 600 11px/1 var(--sans); text-transform: uppercase; letter-spacing: .14em; color: var(--accent); }
header h1 { margin: 0; font: 600 clamp(30px, 5vw, 46px)/1.05 var(--serif); letter-spacing: -.015em; }
header h1 i { font-style: normal; color: var(--accent); }
.banner { padding: 8px 12px; border: 1px dashed var(--warm); color: var(--warm); font: 600 11px/1.5 var(--sans); letter-spacing: .06em; text-transform: uppercase; }
.bar { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; justify-content: space-between; padding-bottom: 16px; border-bottom: 1px solid var(--rule); }
/* One line of chips above 1000px: only the long profile chip shrinks (full
   text in its title); the others, "ran" included, never do, since any shrink
   at all, even a fraction of a pixel, cuts them with an ellipsis. At 1000px
   and below whole chips wrap. */
.meta { display: flex; flex-wrap: nowrap; gap: 6px; flex: 1 1 100%; min-width: 0; }
.meta span { flex: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11px/1 var(--mono); color: var(--ink-muted); border: 1px solid var(--rule); background: var(--card); padding: 6px 8px; }
.meta span:first-child { flex: 0 1 auto; min-width: 9ch; }
@media (max-width: 1000px) { .meta { flex-wrap: wrap; } .meta span, .meta span:first-child { flex: none; max-width: 100%; } }
.meta b { color: var(--ink); font-weight: 600; }
.run { all: unset; cursor: pointer; font: 500 13px var(--sans); padding: 8px 14px; border-radius: 2px; background: var(--ink); color: var(--paper); transition: background .15s; }
.run:hover { background: var(--accent); }
.run[disabled] { opacity: .5; cursor: progress; }
.dirs { display: flex; flex-wrap: wrap; border: 1px solid var(--rule); background: var(--card); width: fit-content; max-width: 100%; margin-top: 22px; }
.dirs button { all: unset; cursor: pointer; padding: 9px 15px; font: 600 12.5px/1.2 var(--sans); color: var(--ink-muted); border-left: 1px solid var(--rule); display: flex; gap: 8px; align-items: baseline; }
.dirs button:first-child { border-left: 0; }
.dirs button:hover { color: var(--ink); background: var(--paper); }
.dirs button[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
.dirs .n { font: 11px var(--mono); opacity: .75; }
.sw { width: 8px; height: 8px; border-radius: 50%; display: inline-block; align-self: center; }
.d-A.sw, .d-A.tag { background: var(--dir-A); } .d-B.sw, .d-B.tag { background: var(--dir-B); } .d-C.sw, .d-C.tag { background: var(--dir-C); }
.flow { margin: 12px 0 24px; font-size: 13.5px; color: var(--ink-muted); min-height: 1.4em; }
.route { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-right: 10px; font: 600 11.5px var(--sans); letter-spacing: .06em; text-transform: uppercase; color: var(--ink); }
.route i { font-style: normal; color: var(--ink-light); }
.route b { padding: 3px 7px; border: 1px solid var(--rule); background: var(--card); font-weight: 600; }
.route b.mid.d-A { color: var(--dir-A); border-color: currentColor; } .route b.mid.d-B { color: var(--dir-B); border-color: currentColor; }
.wrap { display: grid; grid-template-columns: minmax(230px, 280px) minmax(0, 1fr); gap: 28px; align-items: start; padding-bottom: 56px; }
nav { border: 1px solid var(--rule); background: var(--card); position: sticky; top: 16px; display: grid; }
.group { padding: 12px 14px 9px; border-top: 1px solid var(--rule); background: var(--paper-2); display: grid; gap: 3px; }
.group:first-child { border-top: 0; }
.group .g { font: 700 10px/1 var(--sans); letter-spacing: .14em; text-transform: uppercase; }
.group.d-A .g { color: var(--dir-A); } .group.d-B .g { color: var(--dir-B); } .group.d-C .g { color: var(--dir-C); }
.group .s { font: 12px/1.35 var(--sans); color: var(--ink-muted); }
nav button { all: unset; cursor: pointer; display: grid; gap: 6px; padding: 11px 14px; border-top: 1px solid var(--rule); border-left: 3px solid transparent; transition: background .15s; }
nav button[data-dir="A"] { border-left-color: var(--dir-A); } nav button[data-dir="B"] { border-left-color: var(--dir-B); } nav button[data-dir="C"] { border-left-color: var(--dir-C); }
nav button:hover { background: var(--paper); }
nav button[aria-current="true"] { background: var(--paper); box-shadow: inset 3px 0 0 var(--ink); }
nav button:focus-visible, .run:focus-visible, .chip:focus-visible, .dirs button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
nav .t { font: 600 14.5px/1.3 var(--serif); }
@media (max-width: 900px) {
  .wrap { grid-template-columns: minmax(0, 1fr); }
  nav { position: static; display: flex; overflow-x: auto; scroll-snap-type: x mandatory; }
  .group { flex: 0 0 170px; border-top: 0; border-left: 1px solid var(--rule); align-content: center; } .group:first-child { border-left: 0; }
  nav button { flex: 0 0 210px; scroll-snap-align: start; border-top: 0; border-left: 1px solid var(--rule); }
  nav button[aria-current="true"] { box-shadow: inset 0 -3px 0 var(--ink); }
}
main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 28px; align-content: start; min-width: 0; }
h2 { margin: 0 0 6px; font: 600 clamp(22px, 3vw, 30px)/1.15 var(--serif); letter-spacing: -.01em; }
.lede { margin: 0 0 10px; color: var(--ink-muted); font: 16px/1.55 var(--serif); max-width: 72ch; }
h3 { margin: 0 0 10px; font: 600 10.5px/1 var(--sans); text-transform: uppercase; letter-spacing: .14em; color: var(--ink-muted); display: flex; align-items: center; gap: 12px; }
h3::after { content: ""; flex: 1; height: 1px; background: var(--rule); }
.pill { display: inline-block; font: 600 10px/1.2 var(--sans); letter-spacing: .1em; text-transform: uppercase; padding: 4px 8px; border: 1px solid currentColor; border-radius: 2px; }
.tag { display: inline-block; font: 600 10px/1.2 var(--sans); letter-spacing: .1em; text-transform: uppercase; padding: 5px 8px; color: var(--paper); }
.o-supported { color: var(--ok); background: var(--ok-soft); }
.o-refused, .o-rejected_before_dispatch { color: var(--risk); background: var(--bad-soft); }
.o-successor_rejected { color: var(--accent); background: var(--acc-soft); }
.o-unknown_then_reconciled, .o-crashed_then_recovered { color: var(--warm); background: var(--unk-soft); }
.unknown { border-left: 3px solid var(--warm); background: var(--unk-soft); padding: 12px 16px; font-weight: 600; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.checks li { display: flex; gap: 10px; align-items: baseline; }
/* Solid pills: white on --ok is about 6:1 and on --risk about 6.2:1, so the result reads at a glance. */
.pass, .fail { display: inline-block; min-width: 3.6em; padding: 4px 7px 3px; border-radius: 3px; text-align: center; color: #fff; font: 700 10.5px/1 var(--sans); letter-spacing: .08em; text-transform: uppercase; }
.pass { background: var(--ok); } .fail { background: var(--risk); }
.panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
@media (max-width: 900px) { .panels { grid-template-columns: minmax(0, 1fr); } }
.panel { min-width: 0; } .panel.src pre { border-left: 3px solid var(--warm); } .panel.tgt pre { border-left: 3px solid var(--accent); }
pre { margin: 0; padding: 12px 14px; background: var(--card); border: 1px solid var(--rule); font: 12px/1.55 var(--mono); overflow: auto; max-height: 400px; }
.tbl { overflow-x: auto; border: 1px solid var(--rule); background: var(--card); }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th, td { text-align: left; vertical-align: top; padding: 8px 12px; border-top: 1px solid var(--rule); }
thead th { border-top: 0; background: var(--paper-2); font: 600 10px var(--sans); letter-spacing: .12em; text-transform: uppercase; color: var(--ink-muted); }
td.m { font: 12px/1.45 var(--mono); overflow-wrap: anywhere; }
td.m:nth-child(2) { min-width: 220px; } td.m:nth-child(3) { min-width: 120px; }
.v-mapped { color: var(--ok); } .v-lost, .v-blocked { color: var(--risk); } .v-withheld { color: var(--accent); } .v-preserved, .v-extension { color: var(--ink-light); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.chip { all: unset; cursor: pointer; font: 12px var(--mono); padding: 5px 9px; border: 1px solid var(--rule); background: var(--card); }
.chip[aria-pressed="true"] { background: var(--ink); color: var(--paper); border-color: var(--ink); }
details { border: 1px solid var(--rule); background: var(--card); }
details + details { margin-top: 6px; }
summary { cursor: pointer; padding: 9px 12px; font: 12px var(--mono); display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
details pre { margin: 0 12px 12px; }
.badge { font: 600 10px var(--sans); letter-spacing: .08em; text-transform: uppercase; padding: 3px 7px; border: 1px solid var(--rule); color: var(--ink-muted); }
.badge.ok { color: var(--ok); border-color: currentColor; } .badge.bad { color: var(--risk); border-color: currentColor; } .badge.rep { color: var(--warm); border-color: currentColor; }
.muted { color: var(--ink-light); } .blk { color: var(--risk); font: 12px/1.5 var(--mono); margin-bottom: 6px; }
</style>
</head>
<body>
<div class="shell">
<header>
  <span class="eyebrow">OpenProposal ⇄ AdCP · Bridge · Local</span>
  <h1>Bridge inspector<i>.</i></h1>
  <div class="banner">Fixture evidence · simulated. Synthetic sellers on 127.0.0.1; every hold and booking is simulated; no real inventory or spend. Not an interoperability claim.</div>
  <div class="bar"><div class="meta" id="meta">Running scenarios over local wires…</div><button class="run" id="rerun" type="button">Run all scenarios again</button></div>
</header>
<div class="dirs" id="dirs" role="group" aria-label="Direction"></div>
<p class="flow" id="flow"></p>
<div class="wrap">
  <nav id="nav" aria-label="Scenarios"></nav>
  <main id="main"><p class="muted">Loading live results…</p></main>
</div>
</div>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const json = (v) => esc(JSON.stringify(v, null, 2));
const OUTCOME = { supported: "supported", refused: "refused", rejected_before_dispatch: "rejected before dispatch", successor_rejected: "successor rejected", unknown_then_reconciled: "unknown → reconciled", crashed_then_recovered: "crash → recovered" };
const DIRS = {
  A: { route: ["AdCP buyer", "Bridge · MCP gateway", "OpenProposal seller"], sub: "AdCP buyer → OpenProposal seller", desc: "AdCP buyers request, refine and accept proposals the bridge projects from an OpenProposal seller's offers." },
  B: { route: ["Bridge Profile client", "Bridge · Bridge API", "AdCP 3.2 seller"], sub: "OpenProposal client → AdCP seller", desc: "An OpenProposal-shaped client buys from a native AdCP 3.2 seller through the private Bridge API, with post-conditions, a durable store and reconciliation of unknown outcomes." },
  C: { route: ["IAB buyer client", "Bridge · IAB REST facade", "AdCP 3.2 seller"], sub: "IAB buyer → AdCP seller", desc: "The unchanged IAB buyer-agent client quotes and books PG deals with a native AdCP 3.2 seller through the bridge's REST facade." },
};
const dirOf = (d) => DIRS[d] || { route: [], sub: "Direction " + d, desc: "" };
const dirTag = (d) => '<span class="tag d-' + esc(d) + '">Direction ' + esc(d) + '</span>';
let run = null, current = 0, filter = "all", dir = "all";

function present() { return [...new Set(run.scenarios.map((s) => s.direction))]; }

function dirs() {
  const n = (d) => run.scenarios.filter((s) => s.direction === d).length;
  document.getElementById("dirs").innerHTML = '<button type="button" data-d="all" aria-pressed="' + (dir === "all") + '">All <span class="n">' + run.scenarios.length + '</span></button>' +
    present().map((d) => '<button type="button" data-d="' + esc(d) + '" aria-pressed="' + (dir === d) + '"><span class="sw d-' + esc(d) + '"></span>' + esc(d) + ' · ' + esc(dirOf(d).sub) + ' <span class="n">' + n(d) + '</span></button>').join("");
  document.getElementById("flow").innerHTML = dir === "all"
    ? "Both directions through one bridge. Choose one to see its scenarios on their own."
    : '<span class="route">' + dirOf(dir).route.map((r, i) => '<b' + (i === 1 ? ' class="mid d-' + esc(dir) + '"' : "") + '>' + esc(r) + '</b>').join("<i>→</i>") + '</span>' + esc(dirOf(dir).desc);
}

function nav() {
  document.getElementById("nav").innerHTML = present().filter((d) => dir === "all" || d === dir).map((d) => {
    const items = run.scenarios.map((s, i) => [s, i]).filter(([s]) => s.direction === d);
    const passing = items.filter(([s]) => s.checks.every((c) => c.pass)).length;
    return '<div class="group d-' + esc(d) + '"><span class="g">Direction ' + esc(d) + '</span><span class="s">' + esc(dirOf(d).sub) + ' · ' + passing + '/' + items.length + ' passing</span></div>' +
      items.map(([s, i]) => '<button type="button" data-i="' + i + '" data-dir="' + esc(d) + '" aria-current="' + (i === current) + '"><span class="t">' + esc(s.title) + '</span>' +
        '<span><span class="pill o-' + esc(s.outcome) + '">' + esc(OUTCOME[s.outcome] || s.outcome) + '</span></span></button>').join("");
  }).join("");
}

function detail() {
  const s = run.scenarios[current];
  const verdicts = {};
  s.fields.forEach((f) => (verdicts[f.verdict] = (verdicts[f.verdict] || 0) + 1));
  const rows = s.fields.filter((f) => filter === "all" || f.verdict === filter);
  const allPass = s.checks.every((c) => c.pass);
  document.getElementById("main").innerHTML =
    '<div><h2>' + esc(s.title) + '</h2><p class="lede">' + esc(s.shows) + '</p><p><span class="pill o-' + esc(s.outcome) + '">' + esc(OUTCOME[s.outcome] || s.outcome) + '</span> ' + dirTag(s.direction) + ' <span class="muted">' + esc(dirOf(s.direction).sub) + ' · ' + esc(s.evidence) + '</span></p></div>' +
    (s.outcome === "unknown_then_reconciled" || s.outcome === "crashed_then_recovered" ? '<div class="unknown">An operation in this scenario had an UNKNOWN outcome. The bridge did not retry with a new key and did not report success until reconciliation confirmed it.</div>' : "") +
    '<section><h3>Observed checks · ' + (allPass ? '<span class="pass">all pass</span>' : '<span class="fail">failing</span>') + '</h3><ul class="checks">' +
      s.checks.map((c) => '<li><span class="' + (c.pass ? "pass" : "fail") + '">' + (c.pass ? "Pass" : "Fail") + '</span><span>' + esc(c.label) + '</span></li>').join("") + '</ul></section>' +
    (s.blocking.length ? '<section><h3>Blocking reasons</h3>' + s.blocking.map((b) => '<div class="blk">' + esc(b.code || b.rule) + ' · ' + esc(b.rule) + ' · ' + esc(b.pointer) + '<br><span class="muted">' + esc(b.reason) + '</span></div>').join("") + '</section>' : "") +
    '<section class="panels"><div class="panel src"><h3>Source · ' + esc(s.source.label) + '</h3><pre tabindex="0">' + json(s.source.value) + '</pre></div>' +
      '<div class="panel tgt"><h3>Target · ' + esc(s.target.label) + '</h3><pre tabindex="0">' + json(s.target.value) + '</pre></div></section>' +
    (s.guarantees.preserved.length || s.guarantees.missing.length ? '<section><h3>Guarantees</h3><p><span class="pass">Kept</span> ' + esc(s.guarantees.preserved.join(", ") || "none") + '<br><span class="fail">Lost</span> ' + esc(s.guarantees.missing.join(", ") || "none") + '</p></section>' : "") +
    (s.fields.length ? '<section><h3>Field mappings</h3><div class="chips" role="group" aria-label="Filter by verdict"><button class="chip" type="button" data-f="all" aria-pressed="' + (filter === "all") + '">all ' + s.fields.length + '</button>' +
      Object.entries(verdicts).map(([k, n]) => '<button class="chip" type="button" data-f="' + esc(k) + '" aria-pressed="' + (filter === k) + '">' + esc(k) + ' ' + n + '</button>').join("") + '</div>' +
      '<div class="tbl"><table><thead><tr><th>Rule</th><th>Pointer</th><th>Verdict</th><th>Value</th><th>Why</th></tr></thead><tbody>' +
      rows.map((f) => '<tr><td class="m">' + esc(f.rule) + '</td><td class="m">' + esc(f.pointer) + '</td><td class="m v-' + esc(f.verdict) + '">' + esc(f.verdict) + '<br><span class="muted">' + esc(f.classification) + '</span></td><td class="m">' + esc(typeof f.value === "string" ? f.value : JSON.stringify(f.value)) + '</td><td>' + esc(f.reason || "") + '</td></tr>').join("") +
      '</tbody></table></div></section>' : "") +
    '<section><h3>Wire transcript · ' + s.transcript.length + ' calls</h3>' + (s.transcript.length ? s.transcript.map((t) =>
      '<details><summary><span class="badge">' + esc(String(t.channel).toUpperCase()) + '</span><b>' + esc(t.name) + '</b>' +
      (t.status === 0 ? '<span class="badge bad">no reply (connection died)</span>' : t.status !== undefined ? '<span class="badge ' + (t.status < 400 ? "ok" : "bad") + '">HTTP ' + esc(t.status) + '</span>' : "") +
      (t.schema_valid !== undefined ? '<span class="badge ' + (t.schema_valid ? "ok" : "bad") + '">' + (t.schema_valid ? "3.2.12 schema-valid" : "schema-invalid") + '</span>' : "") +
      (t.replayed || (t.response && t.response.replayed) ? '<span class="badge rep">replayed</span>' : "") +
      '</summary><pre>request ' + json(t.request) + '</pre><pre>response ' + json(t.response) + '</pre></details>').join("") : '<p class="muted">No wire calls: this scenario was evaluated locally.</p>') + '</section>' +
    '<section><h3>Simulated effects</h3>' + (s.effects.length ? '<pre>' + json(s.effects) + '</pre>' : '<p class="muted">None.</p>') + '</section>';
}

function render() {
  const src = run.sources || {};
  document.getElementById("meta").innerHTML = [["profile", run.profile_id], ["mapping", run.mapping_version],
    ["OpenProposal", String(src.openproposal?.commit ?? "").slice(0, 8)], ["AdCP", (src.adcp_stable?.label ?? "") + " " + String(src.adcp_stable?.commit ?? "").slice(0, 8)],
    ["clock", run.evaluation_clock], ["ran", run.generated_at]].map(([k, v]) => "<span title=\"" + esc(k + " " + v) + "\">" + esc(k) + " <b>" + esc(v) + "</b></span>").join("");
  dirs();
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

document.getElementById("dirs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-d]");
  if (!b) return;
  dir = b.dataset.d;
  if (dir !== "all" && run.scenarios[current].direction !== dir) { current = run.scenarios.findIndex((s) => s.direction === dir); filter = "all"; }
  render();
});
document.getElementById("nav").addEventListener("click", (e) => { const b = e.target.closest("button[data-i]"); if (b) { current = Number(b.dataset.i); filter = "all"; render(); } });
document.getElementById("main").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) { filter = c.dataset.f; detail(); } });
document.getElementById("rerun").addEventListener("click", () => load(true));
load(false);
</script>
</body>
</html>`;
