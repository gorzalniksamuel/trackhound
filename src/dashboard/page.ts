/**
 * The dashboard page: one self-contained document, no external requests.
 * Everything from the records is written with textContent, never as markup.
 *
 * Kept free of backticks and dollar-brace so it can live in String.raw.
 */
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Trackhound</title>
<style>
:root {
  color-scheme: light;
  --page: #f6f6f4; --surface: #ffffff; --line: #e4e4e0; --line-soft: #efefec;
  --text: #191919; --text-2: #666666; --text-3: #8a8a8a;
  --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600;
  --good: #0aac23; --warning: #fbb315; --serious: #f18a59; --critical: #dc3c3d; --unknown: #8a8a8a;
  --good-text: #006c10; --critical-text: #b32a2b; --warning-text: #7a5600;
  --add: #e7f6ea; --del: #fdeaea;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --page: #111111; --surface: #191919; --line: #2e2e2e; --line-soft: #242424;
    --text: #efefef; --text-2: #9c9c9c; --text-3: #777777;
    --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05;
    --good-text: #4fd062; --critical-text: #f08a8a; --warning-text: #fbb315;
    --add: #13301a; --del: #3a1818;
  }
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; background: var(--page); color: var(--text); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
.mono, code, pre, td.path, .cmd { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 12.5px; }
header.top { display: flex; align-items: center; gap: 14px; padding: 10px 18px; background: var(--surface); border-bottom: 1px solid var(--line); position: sticky; top: 0; z-index: 5; }
header.top h1 { font-size: 16px; margin: 0; font-weight: 650; letter-spacing: -0.01em; }
header.top .dirs { color: var(--text-2); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
header.top .sync { color: var(--text-3); font-size: 12px; white-space: nowrap; }
.layout { display: grid; grid-template-columns: 330px minmax(0, 1fr); min-height: calc(100% - 45px); }
aside { border-right: 1px solid var(--line); background: var(--surface); overflow-y: auto; height: calc(100vh - 45px); position: sticky; top: 45px; }
main { padding: 18px 22px 60px; min-width: 0; }
.run { display: block; width: 100%; text-align: left; background: none; border: 0; border-bottom: 1px solid var(--line-soft); padding: 10px 14px; cursor: pointer; color: inherit; font: inherit; }
.run:hover { background: var(--line-soft); }
.run[aria-current="true"] { background: var(--line-soft); box-shadow: inset 3px 0 0 var(--s1); }
.run .row1 { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.run .agent { font-weight: 600; }
.run .when { color: var(--text-2); font-size: 12px; white-space: nowrap; }
.run .cmdline { color: var(--text-2); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 2px 0 5px; }
.run .row3 { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--text-2); }
.badge { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px 1px 6px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--surface); color: var(--text); }
.badge i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--unknown); }
.badge.low i { background: var(--good); } .badge.medium i { background: var(--warning); } .badge.high i { background: var(--critical); }
.badge.live i { background: var(--s1); animation: pulse 1.2s infinite; }
@keyframes pulse { 50% { opacity: 0.25; } }
h2 { font-size: 20px; margin: 0 0 2px; letter-spacing: -0.01em; }
h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-2); margin: 0 0 10px; font-weight: 650; }
.sub { color: var(--text-2); font-size: 13px; margin-bottom: 4px; }
.cmd { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 8px 11px; margin: 10px 0 16px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; margin-bottom: 16px; }
.tile { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 11px 13px; }
.tile .n { font-size: 24px; font-weight: 650; letter-spacing: -0.02em; line-height: 1.15; }
.tile .l { color: var(--text-2); font-size: 12px; }
.tile.flag { border-color: var(--critical); }
.tile.flag .l::before { content: "▲ "; color: var(--critical-text); }
section.card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; }
.cols section.card { margin-bottom: 0; }
.cols { margin-bottom: 14px; }
ul.plain { margin: 0; padding: 0; list-style: none; }
ul.plain li { padding: 4px 0; border-bottom: 1px solid var(--line-soft); }
ul.plain li:last-child { border-bottom: 0; }
.warn li::before { content: "▲ "; color: var(--warning-text); }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-size: 12px; color: var(--text-2); font-weight: 600; padding: 4px 8px 6px 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { padding: 5px 8px 5px 0; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.path, td.detail { word-break: break-all; }
td.fit, th.fit { width: 1%; white-space: nowrap; }
.scroll { max-height: 380px; overflow: auto; }
.muted { color: var(--text-2); }
.tag { font-size: 11.5px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--line); color: var(--text-2); white-space: nowrap; }
.tag.bad { border-color: var(--critical); color: var(--critical-text); }
.tag.ok { border-color: var(--good); color: var(--good-text); }
.kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; }
.kv dt { color: var(--text-2); } .kv dd { margin: 0; word-break: break-word; }
.controls { display: flex; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; align-items: center; }
input[type=search], select, button.small { font: inherit; font-size: 13px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--text); }
button.small { cursor: pointer; }
pre.patch { margin: 10px 0 0; max-height: 460px; overflow: auto; border: 1px solid var(--line); border-radius: 8px; padding: 8px 0; }
pre.patch span { display: block; padding: 0 11px; white-space: pre; }
pre.patch .a { background: var(--add); } pre.patch .d { background: var(--del); } pre.patch .h { color: var(--text-2); }
.chart { position: relative; }
.strip { display: grid; grid-template-columns: 110px minmax(0, 1fr) 54px; align-items: center; gap: 8px; margin-bottom: 6px; }
.strip .name { font-size: 12.5px; display: flex; align-items: center; gap: 6px; }
.strip .name i { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
.strip .peak { font-size: 11.5px; color: var(--text-3); text-align: right; font-variant-numeric: tabular-nums; }
.strip svg { display: block; width: 100%; height: 44px; }
.axis { display: grid; grid-template-columns: 110px minmax(0, 1fr) 54px; gap: 8px; font-size: 11.5px; color: var(--text-3); }
.axis div.t { display: flex; justify-content: space-between; }
.tip { position: absolute; pointer-events: none; background: var(--text); color: var(--surface); border-radius: 6px; padding: 6px 9px; font-size: 12px; line-height: 1.5; white-space: nowrap; z-index: 3; display: none; }
.tip b { font-weight: 600; }
.empty { color: var(--text-2); padding: 40px 0; text-align: center; }
.feed td { font-size: 12.5px; }
@media (max-width: 860px) {
  .layout { grid-template-columns: 1fr; }
  aside { position: static; height: auto; max-height: 260px; border-right: 0; border-bottom: 1px solid var(--line); }
}
</style>
</head>
<body>
<header class="top">
  <h1>Trackhound</h1>
  <div class="dirs" id="dirs"></div>
  <div class="sync" id="sync"></div>
</header>
<div class="layout">
  <aside id="list" aria-label="Recorded runs"></aside>
  <main id="main"><div class="empty">Loading…</div></main>
</div>
<script>
"use strict";
var SERIES = [
  { key: "commands", label: "Commands", color: "var(--s1)" },
  { key: "reads", label: "File reads", color: "var(--s2)" },
  { key: "writes", label: "File writes", color: "var(--s3)" },
  { key: "network", label: "Connections", color: "var(--s4)" }
];
var state = { runs: [], selected: null, detail: null, detailKey: "", patch: null, fileFilter: "", fileZone: "", fileMode: "written" };

function el(tag, attrs, children) {
  var node = document.createElement(tag);
  if (attrs) Object.keys(attrs).forEach(function (k) {
    var v = attrs[k];
    if (v === null || v === undefined || v === false) return;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  });
  (children || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  });
  return node;
}
function svg(tag, attrs) {
  var node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
  return node;
}
function num(n) { return (n === null || n === undefined) ? "–" : Number(n).toLocaleString("en-US"); }
function duration(ms) {
  if (ms === null || ms === undefined) return "–";
  var s = ms / 1000;
  if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + " s";
  var m = Math.floor(s / 60);
  if (m < 60) return m + " min " + Math.round(s % 60) + " s";
  return Math.floor(m / 60) + " h " + (m % 60) + " min";
}
function when(iso) {
  var d = new Date(iso);
  if (isNaN(d)) return iso || "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function clock(iso) {
  var d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function base(p) { return String(p || "").split("/").filter(Boolean).pop() || p; }
function quote(argv) {
  return (argv || []).map(function (a) { return /^[A-Za-z0-9_.,:=@%+\/-]+$/.test(a) ? a : JSON.stringify(a); }).join(" ");
}
function riskBadge(run) {
  if (run.state === "recording") return el("span", { class: "badge live" }, [el("i"), "Recording"]);
  var level = String((run.summary && run.summary.riskLevel) || "Unknown").replace(/[^A-Za-z ]/g, "").trim() || "Unknown";
  var cls = /^low/i.test(level) ? "low" : /^medium/i.test(level) ? "medium" : /^high/i.test(level) ? "high" : "";
  return el("span", { class: "badge " + cls, title: "Risk score " + ((run.summary && run.summary.riskScore) || 0) }, [el("i"), level + " risk"]);
}
function clip(text, max) { return text.length > max ? text.slice(0, max) + " … (" + num(text.length - max) + " more characters)" : text; }
function getJson(url) {
  return fetch(url).then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
}

/* ---------- list ---------- */
function renderList() {
  var list = document.getElementById("list");
  list.replaceChildren();
  if (state.runs.length === 0) {
    list.appendChild(el("div", { class: "empty", text: "No runs recorded yet." }));
    return;
  }
  state.runs.forEach(function (run) {
    list.appendChild(el("button", { class: "run", "aria-current": run.id === state.selected ? "true" : null, onclick: function () { select(run.id); } }, [
      el("div", { class: "row1" }, [
        el("span", { class: "agent", text: run.agent || (run.state === "recording" ? "Agent running" : "Agent") }),
        el("span", { class: "when", text: when(run.timestamp) })
      ]),
      el("div", { class: "cmdline mono", text: run.command ? quote(run.command) : base(run.repo) }),
      el("div", { class: "row3" }, [
        riskBadge(run),
        el("span", { text: base(run.repo) }),
        run.state === "finished" ? el("span", { text: duration(run.durationMs) }) : null,
        run.state === "finished" && run.exitCode !== 0 ? el("span", { class: "tag bad", text: "exit " + run.exitCode }) : null
      ])
    ]));
  });
}

/* ---------- pieces ---------- */
function tile(label, value, flag) {
  return el("div", { class: "tile" + (flag ? " flag" : "") }, [el("div", { class: "n", text: num(value) }), el("div", { class: "l", text: label })]);
}
function card(title, body, extraClass) {
  return el("section", { class: "card" + (extraClass ? " " + extraClass : "") }, [el("h3", { text: title })].concat(body));
}
function table(head, rows) {
  return el("table", null, [
    el("thead", null, [el("tr", null, head.map(function (h) { return el("th", { class: h.num ? "num" : h.fit ? "fit" : null, text: h.label }); }))]),
    el("tbody", null, rows)
  ]);
}
function row(cells) {
  return el("tr", null, cells.map(function (c) {
    if (c && c.nodeType) return el("td", null, [c]);
    if (c && typeof c === "object") return el("td", { class: c.class, text: c.node ? null : String(c.text === undefined ? "" : c.text) }, c.node ? [c.node] : []);
    return el("td", { text: c === null || c === undefined ? "" : String(c) });
  }));
}

function timelineChart(t) {
  var wrap = el("div", { class: "chart" });
  if (!t || !t.total) { wrap.appendChild(el("div", { class: "muted", text: "No events were traced for this run." })); return wrap; }
  var tip = el("div", { class: "tip" });
  var slices = t.series.commands.length;
  var startMs = Date.parse(t.start);
  var bars = [];
  SERIES.forEach(function (s) {
    var values = t.series[s.key] || [];
    var peak = Math.max.apply(null, values.concat([1]));
    var sum = values.reduce(function (a, b) { return a + b; }, 0);
    var W = 600, H = 44;
    var g = svg("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img", "aria-label": s.label + ": " + sum + " in total" });
    g.appendChild(svg("line", { x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5, stroke: "var(--line)", "stroke-width": 1 }));
    var bw = W / slices;
    values.forEach(function (v, i) {
      if (!v) return;
      var h = Math.max(2, (v / peak) * (H - 4));
      g.appendChild(svg("rect", { x: i * bw + 1, y: H - 1 - h, width: Math.max(1, bw - 2), height: h, rx: 1.5, fill: s.color }));
    });
    var cursor = svg("rect", { x: 0, y: 0, width: bw, height: H, fill: "var(--text)", opacity: 0 });
    g.appendChild(cursor);
    bars.push({ cursor: cursor, bw: bw });
    g.addEventListener("mousemove", function (e) { hover(e, g); });
    g.addEventListener("mouseleave", function () { tip.style.display = "none"; bars.forEach(function (b) { b.cursor.setAttribute("opacity", 0); }); });
    wrap.appendChild(el("div", { class: "strip" }, [
      el("div", { class: "name" }, [el("i", { style: "background:" + s.color }), s.label]),
      g,
      el("div", { class: "peak", text: num(sum) })
    ]));
  });
  function hover(e, g) {
    var box = g.getBoundingClientRect();
    var i = Math.max(0, Math.min(slices - 1, Math.floor(((e.clientX - box.left) / box.width) * slices)));
    bars.forEach(function (b) { b.cursor.setAttribute("x", i * b.bw); b.cursor.setAttribute("opacity", 0.08); });
    tip.replaceChildren(el("b", { text: clock(new Date(startMs + i * t.sliceMs).toISOString()) }));
    SERIES.forEach(function (s) {
      tip.appendChild(el("div", { text: s.label + ": " + num((t.series[s.key] || [])[i] || 0) }));
    });
    var host = wrap.getBoundingClientRect();
    tip.style.display = "block";
    var left = e.clientX - host.left + 14;
    if (left + tip.offsetWidth > host.width) left = e.clientX - host.left - tip.offsetWidth - 14;
    tip.style.left = left + "px";
    tip.style.top = (e.clientY - host.top + 12) + "px";
  }
  wrap.appendChild(el("div", { class: "axis" }, [
    el("div"),
    el("div", { class: "t" }, [el("span", { text: clock(t.start) }), el("span", { text: "each bar ≈ " + duration(t.sliceMs) }), el("span", { text: clock(t.end) })]),
    el("div", { class: "peak", text: "total" })
  ]));
  wrap.appendChild(tip);
  return wrap;
}

function postureCard(m, activity) {
  var p = m.agent.posture;
  var items = [];
  if (!p) {
    items.push(el("div", { class: "muted", text: "Trackhound does not know this command's approval and sandbox settings." }));
  } else {
    var approvals = { ask: "A person approves actions", auto: "A model approves actions", none: "Nothing is asked by default", bypassed: "Approvals are switched off" }[p.approvals] || p.approvals;
    var dl = el("dl", { class: "kv" }, [
      el("dt", { text: "Approvals" }), el("dd", null, [el("span", { class: "tag " + (p.approvals === "ask" ? "ok" : p.approvals === "bypassed" || p.approvals === "none" ? "bad" : ""), text: p.approvals }), " " + approvals]),
      el("dt", { text: "Sandbox" }), el("dd", null, [el("span", { class: "tag " + (p.sandbox === "on" ? "ok" : ""), text: p.sandbox })]),
      el("dt", { text: "Unattended" }), el("dd", null, [el("span", { class: "tag " + (p.unattended ? "bad" : "ok"), text: p.unattended ? "yes" : "no" }), p.unattended ? " No person approved actions and no sandbox contained them" : ""])
    ]);
    if (activity && activity.sandboxes && activity.sandboxes.length) {
      dl.appendChild(el("dt", { text: "Seen in trace" }));
      dl.appendChild(el("dd", { text: activity.sandboxes.map(function (s) { return s.tool + " ×" + s.count; }).join(", ") }));
    }
    if (p.evidence && p.evidence.length) { dl.appendChild(el("dt", { text: "Based on" })); dl.appendChild(el("dd", { text: p.evidence.join("; ") })); }
    if (p.elsewhere && p.elsewhere.length) { dl.appendChild(el("dt", { text: "Outside the trace" })); dl.appendChild(el("dd", { text: p.elsewhere.join("; ") })); }
    items.push(dl);
  }
  if (m.agent.session) items.push(el("div", { class: "muted mono", style: "margin-top:8px", text: "Session log: " + m.agent.session.path }));
  return card("Agent and permissions", items);
}

function coverageCard(m) {
  var c = m.coverage || {};
  var dl = el("dl", { class: "kv" }, [
    el("dt", { text: "System calls" }), el("dd", null, [el("span", { class: "tag " + (c.syscalls ? "ok" : "bad"), text: c.syscalls ? "traced" : "not traced" }), c.tracer ? " " + c.tracer : ""]),
    el("dt", { text: "Git snapshot" }), el("dd", null, [el("span", { class: "tag " + (c.gitSnapshot ? "ok" : "bad"), text: c.gitSnapshot ? "before and after" : "none" })]),
    el("dt", { text: "Repository" }), el("dd", { class: "mono", text: m.repo.root + (m.repo.git && m.repo.git.branch ? "  (" + m.repo.git.branch + " @ " + (m.repo.git.commit || "") + ")" : "") }),
    el("dt", { text: "Risk" }), el("dd", { text: (m.summary.riskReasons || []).join("; ") || "Nothing counted against this run" })
  ]);
  var body = [dl];
  if (c.notes && c.notes.length) body.push(el("ul", { class: "plain warn", style: "margin-top:8px" }, c.notes.map(function (n) { return el("li", { text: n }); })));
  return card("What this record covers", body);
}

function filesCard(activity) {
  var host = el("div");
  var zones = {};
  activity.files.forEach(function (f) { zones[f.zone] = true; });
  function draw() {
    var q = state.fileFilter.toLowerCase();
    var rows = activity.files.filter(function (f) {
      if (state.fileMode === "written" && !(f.writes > 0 || f.created || f.deleted)) return false;
      if (state.fileZone && f.zone !== state.fileZone) return false;
      return !q || f.path.toLowerCase().indexOf(q) !== -1;
    });
    rows.sort(function (a, b) { return (b.writes - a.writes) || (b.reads - a.reads) || a.path.localeCompare(b.path); });
    var shown = rows.slice(0, 300);
    host.replaceChildren(
      el("div", { class: "muted", style: "margin-bottom:6px", text: num(rows.length) + " file(s)" + (rows.length > shown.length ? ", first " + shown.length + " shown" : "") + (activity.systemFilesRead ? " · plus " + num(activity.systemFilesRead) + " system files read (counted only)" : "") }),
      el("div", { class: "scroll" }, [table(
        [{ label: "Path" }, { label: "Where" }, { label: "Reads", num: true }, { label: "Writes", num: true }, { label: "" }],
        shown.map(function (f) {
          var marks = [f.created ? "created" : f.maybeCreated ? "possibly created" : null, f.deleted ? "deleted" : null, f.setup ? "sandbox setup" : null].filter(Boolean).join(", ");
          return row([{ class: "path", text: f.path }, { node: el("span", { class: "tag" + (f.zone === "repo" || f.zone === "temp" || f.zone === "cache" || f.zone === "agent" ? "" : f.writes > 0 ? " bad" : ""), text: f.zone }) }, { class: "num", text: num(f.reads) }, { class: "num", text: num(f.writes) }, { class: "muted", text: marks }]);
        })
      )])
    );
  }
  var controls = el("div", { class: "controls" }, [
    el("select", { "aria-label": "Which files", onchange: function (e) { state.fileMode = e.target.value; draw(); } }, [
      el("option", { value: "written", text: "Written, created or deleted", selected: state.fileMode === "written" }),
      el("option", { value: "all", text: "All files touched", selected: state.fileMode === "all" })
    ]),
    el("select", { "aria-label": "Location", onchange: function (e) { state.fileZone = e.target.value; draw(); } }, [el("option", { value: "", text: "Everywhere" })].concat(Object.keys(zones).sort().map(function (z) { return el("option", { value: z, text: z, selected: state.fileZone === z }); }))),
    el("input", { type: "search", placeholder: "Filter by path", "aria-label": "Filter by path", value: state.fileFilter, oninput: function (e) { state.fileFilter = e.target.value; draw(); } })
  ]);
  draw();
  return card("Files", [controls, host]);
}

function changesCard(run) {
  var changes = run.changes || [];
  var body = [];
  if (!changes.length) body.push(el("div", { class: "muted", text: "The working tree is the same as before the run." }));
  else body.push(el("div", { class: "scroll" }, [table([{ label: "", fit: true }, { label: "File" }], changes.map(function (c) {
    return row([{ class: "fit", node: el("span", { class: "tag", text: c.status }) }, { class: "path", text: (c.oldPath ? c.oldPath + " → " : "") + c.path }]);
  }))]));
  if (run.hasPatch) {
    var pre = el("pre", { class: "patch mono", hidden: true });
    var btn = el("button", { class: "small", style: "margin-top:10px", text: "Show the diff", onclick: function () {
      if (!pre.hidden) { pre.hidden = true; btn.textContent = "Show the diff"; return; }
      fetch("/api/runs/" + encodeURIComponent(run.id) + "/patch").then(function (r) { return r.text(); }).then(function (text) {
        pre.replaceChildren.apply(pre, text.split("\n").map(function (line) {
          var cls = /^(\+\+\+|---|diff |index |@@)/.test(line) ? "h" : line[0] === "+" ? "a" : line[0] === "-" ? "d" : "";
          return el("span", { class: cls, text: line || " " });
        }));
        pre.hidden = false; btn.textContent = "Hide the diff";
      });
    } });
    body.push(btn, pre);
  }
  return card("Changes in the repository (" + changes.length + ")", body);
}

/* ---------- detail ---------- */
function renderFinished(run) {
  var m = run.manifest, s = m.summary, a = run.activity;
  var out = [];
  out.push(el("div", { style: "display:flex;gap:12px;align-items:center;flex-wrap:wrap" }, [el("h2", { text: m.agent.name + (m.run.name ? " · " + m.run.name : "") }), riskBadge(run), m.run.exitCode !== 0 ? el("span", { class: "tag bad", text: "exit code " + m.run.exitCode }) : el("span", { class: "tag ok", text: "exit code 0" })]));
  out.push(el("div", { class: "sub", text: new Date(m.run.timestamp).toLocaleString() + " · ran for " + duration(m.run.durationMs) + " · in " + m.repo.root }));
  out.push(el("div", { class: "cmd", text: quote(m.agent.command) }));

  out.push(el("div", { class: "tiles" }, [
    tile("Files changed in repo", s.filesChanged),
    tile("Commands run", s.commandsRun),
    s.toolCalls !== undefined ? tile("Tool calls reported", s.toolCalls) : null,
    tile("Files written", s.filesWritten),
    tile("Files read", s.filesRead),
    tile("Remote endpoints", s.remoteEndpoints),
    tile("Writes outside repo", s.writesOutsideRepo, s.writesOutsideRepo > 0),
    tile("Secrets touched", s.secretsAccessed, s.secretsAccessed > 0),
    s.sensitiveWrites ? tile("Sensitive writes", s.sensitiveWrites, true) : null,
    s.exposedListeners ? tile("Ports opened to the network", s.exposedListeners, true) : null,
    s.daemonSockets ? tile("Daemon sockets used", s.daemonSockets, true) : null,
    s.backgroundProcesses ? tile("Processes left running", s.backgroundProcesses, true) : null
  ]));

  if (m.warnings && m.warnings.length) out.push(card("Warnings (" + m.warnings.length + ")", [el("ul", { class: "plain warn" }, m.warnings.map(function (w) { return el("li", { text: w }); }))]));

  out.push(card("Activity over time", [timelineChart(run.timeline)]));
  out.push(el("div", { class: "cols" }, [postureCard(m, a), coverageCard(m)]));

  if (run.toolCalls && run.toolCalls.length) {
    out.push(card("Tool calls reported by the agent (" + run.toolCalls.length + ")", [el("div", { class: "scroll" }, [table(
      [{ label: "Time", fit: true }, { label: "Tool", fit: true }, { label: "What" }, { label: "Approval" }],
      run.toolCalls.map(function (c) {
        return row([{ class: "muted fit", text: c.ts ? clock(c.ts) : "" }, { class: "fit", node: el("span", null, [c.tool, c.subagent ? el("span", { class: "tag", style: "margin-left:6px", text: "sub-agent" }) : null, c.failed ? el("span", { class: "tag bad", style: "margin-left:6px", text: "failed" }) : null]) }, { class: "detail mono", text: c.detail }, { class: "muted", text: (c.decision || "") + (c.sandboxed ? " · sandboxed" : "") }]);
      })
    )])]));
  }

  out.push(changesCard(run));

  if (a) {
    if (a.secrets && a.secrets.length) out.push(card("Secrets touched (" + a.secrets.length + ")", [table([{ label: "Path" }, { label: "Kind" }, { label: "Access" }], a.secrets.map(function (x) { return row([{ class: "path", text: x.path }, x.category, x.access]); }))]));
    if (m.sensitiveWrites && m.sensitiveWrites.length) out.push(card("Sensitive writes (" + m.sensitiveWrites.length + ")", [table([{ label: "Path" }, { label: "Kind" }], m.sensitiveWrites.map(function (x) { return row([{ class: "path", text: x.path }, x.category]); }))]));
    if (a.listeners && a.listeners.length) out.push(card("Ports opened for incoming connections (" + a.listeners.length + ")", [table([{ label: "Address" }, { label: "Port", num: true }, { label: "" }], a.listeners.map(function (x) { return row([{ class: "mono", text: x.address }, { class: "num", text: x.port }, { node: el("span", { class: "tag " + (x.exposed ? "bad" : "ok"), text: x.exposed ? "reachable from other machines" : "this machine only" }) }]); }))]));
    if (a.background && a.background.length) out.push(card("Processes that outlived the agent (" + a.background.length + ")", [table([{ label: "Program" }, { label: "PID", num: true }, { label: "Ran on for", num: true }], a.background.map(function (x) { return row([{ class: "mono", text: x.program }, { class: "num", text: x.pid }, { class: "num", text: duration(x.seconds * 1000) }]); }))]));

    var commands = a.commands.slice().sort(function (x, y) { return y.count - x.count; });
    var net = a.network.slice().sort(function (x, y) { return (x.local === y.local) ? y.count - x.count : (x.local ? 1 : -1); });
    out.push(el("div", { class: "cols" }, [
      card("Commands (" + commands.length + " distinct)", [el("div", { class: "scroll" }, [table([{ label: "Runs", num: true }, { label: "Command" }], commands.map(function (c) { return row([{ class: "num", text: num(c.count) }, { class: "detail mono", text: clip(quote(c.argv), 400) }]); }))])]),
      card("Network (" + net.length + " endpoints)", [net.length ? el("div", { class: "scroll" }, [table([{ label: "Endpoint" }, { label: "" }, { label: "Connections", num: true }], net.map(function (n) {
        return row([{ class: "detail mono", text: n.address + (n.port !== undefined ? ":" + n.port : "") }, { node: el("span", { class: "tag " + (n.daemon ? "bad" : ""), text: n.daemon ? "daemon: " + n.daemon : n.local ? "local" : "remote" }) }, { class: "num", text: num(n.count) }]);
      }))]) : el("div", { class: "muted", text: "No connections were made." })])
    ]));
    out.push(filesCard(a));
  }
  return out;
}

function renderRecording(run) {
  var live = run.live || { counts: {}, recent: [] };
  var out = [];
  out.push(el("div", { style: "display:flex;gap:12px;align-items:center" }, [el("h2", { text: "Run in progress" }), riskBadge(run)]));
  out.push(el("div", { class: "sub", text: "Started " + new Date(run.timestamp).toLocaleString() + " · in " + run.repo + " · trace " + num(Math.round((run.traceBytes || 0) / 1024)) + " kB so far" }));
  out.push(el("div", { class: "sub", text: "The full record (risk, repository changes, tool calls) appears when the agent exits. This view refreshes every 2 seconds." }));
  out.push(el("div", { class: "tiles", style: "margin-top:14px" }, [
    tile("Commands run", live.counts.commands), tile("File reads", live.counts.reads), tile("File writes", live.counts.writes), tile("Connections", live.counts.network)
  ]));
  var recent = live.recent.slice().reverse();
  out.push(card("Latest events", [el("div", { class: "scroll feed", style: "max-height:560px" }, [table([{ label: "Time", fit: true }, { label: "Event", fit: true }, { label: "Detail" }], recent.map(function (e) {
    var what = e.kind === "exec" ? "command" : e.kind === "open" ? (e.write ? "write" : "read") : e.kind;
    var detail = e.kind === "exec" ? quote(e.argv) : e.kind === "connect" || e.kind === "listen" ? e.address + (e.port !== undefined ? ":" + e.port : "") : e.kind === "rename" ? e.from + " → " + e.to : e.kind === "exit" ? e.program + (e.signal ? " killed by " + e.signal : " exited with " + e.code) : (e.path || e.tool || e.program || "");
    return row([{ class: "muted fit", text: clock(e.ts) }, { class: "fit", node: el("span", { class: "tag", text: what }) }, { class: "detail mono", text: detail }]);
  }))])]));
  return out;
}

function renderDetail() {
  var main = document.getElementById("main");
  var run = state.detail;
  if (!run) { main.replaceChildren(el("div", { class: "empty", text: state.runs.length ? "Select a run." : "No runs recorded yet. Record one with: trackhound run -- <agent command>" })); return; }
  var scroll = window.scrollY;
  main.replaceChildren.apply(main, (run.state === "recording" ? renderRecording(run) : renderFinished(run)).filter(Boolean));
  window.scrollTo(0, scroll);
}

/* ---------- loading ---------- */
function select(id) {
  if (state.selected !== id) { state.detail = null; state.detailKey = ""; state.fileFilter = ""; state.fileZone = ""; window.scrollTo(0, 0); }
  state.selected = id;
  if (location.hash !== "#" + id) history.replaceState(null, "", "#" + id);
  renderList();
  loadDetail();
}
function loadDetail() {
  var id = state.selected;
  if (!id) { state.detail = null; renderDetail(); return; }
  getJson("/api/runs/" + encodeURIComponent(id)).then(function (run) {
    if (state.selected !== id) return;
    var key = run.state === "recording" ? "rec:" + JSON.stringify(run.live.counts) + ":" + run.traceBytes : "fin:" + id;
    if (key === state.detailKey) return;
    state.detailKey = key; state.detail = run; renderDetail();
  }).catch(function () {
    if (state.selected === id) { state.detail = null; state.detailKey = ""; renderDetail(); }
  });
}
function refresh() {
  return getJson("/api/runs").then(function (body) {
    state.runs = body.runs;
    document.getElementById("dirs").textContent = "Runs recorded under " + body.dirs.join(", ");
    document.getElementById("sync").textContent = body.runs.length + " run(s) · updated " + clock(new Date().toISOString());
    var known = state.runs.some(function (r) { return r.id === state.selected; });
    if (!known) state.selected = state.runs.length ? state.runs[0].id : null;
    renderList();
    var current = state.runs.filter(function (r) { return r.id === state.selected; })[0];
    if (!state.detail || !known || (current && state.detail.state !== current.state) || (current && current.state === "recording")) loadDetail();
  }).catch(function () {
    document.getElementById("sync").textContent = "Cannot reach the dashboard server";
  });
}
state.selected = decodeURIComponent(location.hash.slice(1)) || null;
window.addEventListener("hashchange", function () { var id = decodeURIComponent(location.hash.slice(1)); if (id && id !== state.selected) select(id); });
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>
`;
