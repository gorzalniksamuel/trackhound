/**
 * The dashboard page: one self-contained document, no external requests.
 * Everything from the records is written with textContent, never as markup.
 *
 * Kept free of backticks and dollar-brace so it can live in String.raw.
 * The search and filter functions come from filters.ts, which the server
 * uses too.
 */
import { PAGE_FUNCTIONS } from "./filters.js";

const TEMPLATE = String.raw`<!doctype html>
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
input[type=search]:focus-visible, select:focus-visible, button:focus-visible { outline: 2px solid var(--s1); outline-offset: 1px; }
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
.run .flags { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 6px; }
.run .row3 { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--text-2); }
.badge { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px 1px 6px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--surface); color: var(--text); }
.badge i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; background: var(--unknown); }
.badge.low i { background: var(--good); } .badge.medium i { background: var(--warning); } .badge.high i { background: var(--critical); }
.badge.live i { background: var(--s1); animation: pulse 1.2s infinite; }
@keyframes pulse { 50% { opacity: 0.25; } }
h2 { font-size: 20px; margin: 0 0 2px; letter-spacing: -0.01em; }
h2.group { font-size: 15px; margin: 22px 0 10px; }
h2.group + .sub { margin: -6px 0 10px; }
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
.start { max-width: 560px; margin: 40px auto; }
.start ol { padding-left: 20px; } .start li { margin-bottom: 10px; }
.start code { display: block; margin-top: 4px; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; padding: 6px 9px; }
.listfilters { padding: 10px 12px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--surface); z-index: 2; display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.listfilters .range { display: grid; grid-template-columns: 38px minmax(0, 1fr); gap: 4px 6px; align-items: center; font-size: 12px; color: var(--text-2); }
.listfilters .range input { width: 100%; }
.listfilters input[type=search] { width: 100%; }
.listfilters .row { display: flex; gap: 6px; } .listfilters select { flex: 1; min-width: 0; }
.listfilters .count { font-size: 12px; color: var(--text-2); display: flex; justify-content: space-between; align-items: center; }
.listfilters .count { flex-wrap: wrap; gap: 2px 10px; }
.listfilters .count .exports { flex-basis: 100%; display: flex; gap: 10px; flex-wrap: wrap; }
.listfilters .count a { color: var(--s1); text-decoration: none; }
.listfilters .count a:hover { text-decoration: underline; }
.downloads { display: flex; gap: 8px; flex-wrap: wrap; margin: -6px 0 16px; }
.downloads a { font-size: 12.5px; padding: 3px 11px; border-radius: 7px; border: 1px solid var(--line); background: var(--surface); color: var(--text); text-decoration: none; }
.downloads a:hover { border-color: var(--text-2); }
.story { display: grid; grid-template-columns: 88px 84px minmax(0, 1fr); gap: 2px 10px; padding: 7px 0; border-top: 1px solid var(--line); }
.story:first-child { border-top: 0; }
.story .who { font-weight: 600; }
.story .said { white-space: pre-wrap; word-break: break-word; }
.story.reply .said { color: var(--text-2); }
.story .did { grid-column: 3; color: var(--text-2); font-size: 12.5px; word-break: break-word; }
.story .did .mono { color: var(--text); }
.listfilters input[type=datetime-local] { flex: 1; min-width: 0; font: inherit; font-size: 12px; padding: 3px 5px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--text); }
.day { padding: 6px 12px 4px; font-size: 11.5px; font-weight: 600; color: var(--text-2); background: var(--page); border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; }
.top .nav { font: inherit; font-size: 12.5px; padding: 4px 11px; border-radius: 7px; border: 1px solid var(--line); background: var(--surface); color: var(--text); cursor: pointer; white-space: nowrap; display: inline-flex; gap: 7px; align-items: center; }
.top .nav[aria-current="true"] { border-color: var(--text-2); font-weight: 600; }
.top .nav i { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); display: inline-block; }
.top .nav i.on { background: var(--low, #2e9e5b); }
.settings { max-width: 900px; }
.settings h2 { margin: 0 0 4px; font-size: 18px; }
.switch { font: inherit; font-size: 12.5px; padding: 3px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); color: var(--text); cursor: pointer; min-width: 128px; }
.switch[aria-pressed="true"] { border-color: var(--text-2); font-weight: 600; }
.switch:disabled { opacity: .6; cursor: default; }
.note { font-size: 12.5px; color: var(--text-2); margin-top: 10px; }
.note code, .settings td code { background: var(--page); border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; }
.settings select { font: inherit; }
button.link { background: none; border: 0; padding: 0; color: var(--s1); cursor: pointer; font: inherit; font-size: 12px; }
.runfilter { position: sticky; top: 45px; z-index: 4; background: var(--page); padding: 8px 0 10px; margin-bottom: 4px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.runfilter input[type=search] { flex: 1; min-width: 220px; max-width: 520px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { font: inherit; font-size: 12.5px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface); color: var(--text-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.chip i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; background: var(--text-3); }
.chip[aria-pressed="true"] { color: var(--text); border-color: var(--text-2); font-weight: 600; }
.strip svg { cursor: crosshair; }
.window { font-size: 12.5px; color: var(--text-2); margin-top: 6px; display: flex; gap: 10px; align-items: center; min-height: 20px; }
.cardhead { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
.cardhead .n { font-size: 12px; color: var(--text-2); white-space: nowrap; }
.feed td { font-size: 12.5px; }
@media (max-width: 860px) {
  .layout { grid-template-columns: 1fr; }
  aside { position: static; height: auto; max-height: 340px; border-right: 0; border-bottom: 1px solid var(--line); }
}
</style>
</head>
<body>
<header class="top">
  <h1>Trackhound</h1>
  <div class="dirs" id="dirs"></div>
  <button class="nav" id="navsettings" type="button"><i id="navdot"></i><span id="navtext">Agents and settings</span></button>
  <div class="sync" id="sync"></div>
</header>
<div class="layout">
  <aside aria-label="Recorded runs"><div class="listfilters" id="listfilters"></div><div id="list"></div></aside>
  <main id="main"><div class="empty">Loading…</div></main>
</div>
<script>
"use strict";
/*FILTERS*/
var SERIES = [
  { key: "commands", label: "Commands", color: "var(--s1)" },
  { key: "reads", label: "File reads", color: "var(--s2)" },
  { key: "writes", label: "File writes", color: "var(--s3)" },
  { key: "network", label: "Connections", color: "var(--s4)" }
];
var EVENT_KINDS = SERIES.concat([{ key: "other", label: "Other", color: "var(--text-3)" }]);
var PAGE_SIZE = 200;
function emptyList() { return { q: "", risk: "", agent: "", repo: "", flag: "", when: "", fromText: "", toText: "" }; }
var state = {
  runs: [], dirs: [], selected: null, detail: null, detailKey: "",
  list: emptyList(), facetKey: "",
  run: null, redraws: [], view: "runs", system: null, systemKey: "", saving: "", saveError: ""
};
function freshRunState() {
  return { q: "", fileZone: "", fileMode: "written", fileSort: "writes", fileInternal: "", cmdScope: "", netScope: "", kinds: {}, from: null, to: null, events: null, eventsKey: "", loading: false };
}
state.run = freshRunState();

function el(tag, attrs, children) {
  var node = document.createElement(tag);
  if (attrs) Object.keys(attrs).forEach(function (k) {
    var v = attrs[k];
    if (v === null || v === undefined || v === false) return;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "value") node.value = v;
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
function dayOf(iso) {
  var d = new Date(iso);
  if (isNaN(d)) return "";
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var that = new Date(d.getTime()); that.setHours(0, 0, 0, 0);
  var diff = Math.round((today - that) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}
function clock(iso) {
  var d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function base(p) { return String(p || "").split("/").filter(Boolean).pop() || p; }
function riskBadge(run) {
  if (run.state === "recording") return el("span", { class: "badge live" }, [el("i"), "Recording"]);
  var risk = riskOf(run);
  var label = risk.charAt(0).toUpperCase() + risk.slice(1);
  return el("span", { class: "badge " + (risk === "unknown" ? "" : risk), title: "Risk score " + ((run.summary && run.summary.riskScore) || 0) }, [el("i"), label + " risk"]);
}
function clip(text, max) { return text.length > max ? text.slice(0, max) + " … (" + num(text.length - max) + " more characters)" : text; }
function getJson(url) {
  return fetch(url).then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); });
}
function postJson(url, body) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) {
    return r.json().then(function (data) { if (!r.ok) throw new Error(data.error || String(r.status)); return data; });
  });
}
function option(value, text, current) { return el("option", { value: value, text: text, selected: value === current }); }
function countText(shown, all, noun) { return shown === all ? num(all) + " " + noun : num(shown) + " of " + num(all) + " " + noun; }

/* ---------- list ---------- */
function listWindow() {
  var l = state.list;
  if (l.when !== "custom") return timeRange(l.when, Date.now());
  var from = Date.parse(l.fromText), to = Date.parse(l.toText);
  return { from: isNaN(from) ? null : from, to: isNaN(to) ? null : to };
}
function listFiltered() {
  var w = listWindow(), l = state.list;
  return filterRuns(state.runs, { q: l.q, risk: l.risk, agent: l.agent, repo: l.repo, flag: l.flag, from: w.from, to: w.to });
}
function listIsFiltered() { return !!(state.list.q || state.list.risk || state.list.agent || state.list.repo || state.list.flag || state.list.when); }
function renderListFilters() {
  var facets = runFacets(state.runs);
  var key = JSON.stringify(facets) + (state.list.when === "custom");
  if (key === state.facetKey) return;
  state.facetKey = key;
  var host = document.getElementById("listfilters");
  var active = document.activeElement && document.activeElement.id === "listq";
  function set(name) { return function (e) { state.list[name] = e.target.value; renderList(); }; }
  host.replaceChildren(
    el("input", { type: "search", id: "listq", placeholder: "Search runs: agent, command, repository", "aria-label": "Search runs", value: state.list.q, oninput: set("q") }),
    el("div", { class: "row" }, [
      el("select", { "aria-label": "Risk", onchange: set("risk") }, [option("", "Any risk", state.list.risk)].concat(facets.risks.map(function (r) { return option(r, r === "recording" ? "Recording" : r.charAt(0).toUpperCase() + r.slice(1) + " risk", state.list.risk); }))),
      el("select", { "aria-label": "Agent", onchange: set("agent") }, [option("", "Any agent", state.list.agent)].concat(facets.agents.map(function (a) { return option(a, a, state.list.agent); })))
    ]),
    el("select", { "aria-label": "Findings", onchange: set("flag") }, [
      option("", "With or without findings", state.list.flag), option("any", "Any finding", state.list.flag),
      option("sensitive", "Sensitive writes (instructions, settings, hooks)", state.list.flag), option("secrets", "Secrets touched", state.list.flag),
      option("outside", "Writes outside the repository", state.list.flag), option("ports", "Ports opened to the network", state.list.flag),
      option("daemons", "Daemon sockets used", state.list.flag), option("leftover", "Processes left running", state.list.flag)
    ]),
    el("select", { "aria-label": "Time", onchange: function (e) { state.list.when = e.target.value; renderListFilters(); renderList(); } }, [
      option("", "Any time", state.list.when), option("today", "Today", state.list.when), option("yesterday", "Yesterday", state.list.when),
      option("24h", "Last 24 hours", state.list.when), option("7d", "Last 7 days", state.list.when), option("30d", "Last 30 days", state.list.when),
      option("custom", "Between two times…", state.list.when)
    ]),
    state.list.when === "custom" ? el("div", { class: "range" }, [
      el("span", { text: "From" }), el("input", { type: "datetime-local", "aria-label": "From", value: state.list.fromText, oninput: set("fromText") }),
      el("span", { text: "Until" }), el("input", { type: "datetime-local", "aria-label": "Until", value: state.list.toText, oninput: set("toText") })
    ]) : "",
    el("div", { class: "count", id: "listcount" })
  );
  if (facets.repos.length > 1) host.insertBefore(el("select", { "aria-label": "Repository", onchange: set("repo") }, [option("", "Any repository", state.list.repo)].concat(facets.repos.map(function (r) { return option(r, base(r), state.list.repo); }))), host.lastChild);
  if (active) document.getElementById("listq").focus();
}
function renderList() {
  var list = document.getElementById("list");
  var shown = listFiltered();
  var count = document.getElementById("listcount");
  if (count) {
    count.replaceChildren(el("span", { text: countText(shown.length, state.runs.length, "run(s)") }));
    if (listIsFiltered()) count.appendChild(el("button", { class: "link", text: "Clear filters", onclick: function () { state.list = emptyList(); state.facetKey = ""; renderListFilters(); renderList(); } }));
    if (shown.length) {
      // The server filters again with the same values, so the file holds the runs listed here
      var w = listWindow(), query = [];
      ["q", "risk", "agent", "repo", "flag"].forEach(function (k) { if (state.list[k]) query.push(k + "=" + encodeURIComponent(state.list[k])); });
      if (w.from) query.push("from=" + w.from);
      if (w.to) query.push("to=" + w.to);
      var listUrl = "/api/export" + (query.length ? "?" + query.join("&") : "");
      count.appendChild(el("span", { class: "exports" }, [
        el("a", { href: listUrl, download: "", text: "Export these " + num(shown.length) + " runs" }),
        shown.length <= 200 ? el("a", { href: listUrl + (query.length ? "&" : "?") + "full=1", download: "", text: "with full records" }) : null
      ]));
    }
  }
  list.replaceChildren();
  if (state.runs.length === 0) { list.appendChild(el("div", { class: "empty", text: "No runs recorded yet." })); return; }
  if (shown.length === 0) { list.appendChild(el("div", { class: "empty", text: "No run matches these filters." })); return; }
  var perDay = {};
  shown.forEach(function (run) { var d = dayOf(run.timestamp); perDay[d] = (perDay[d] || 0) + 1; });
  var day = null;
  shown.forEach(function (run) {
    var d = dayOf(run.timestamp);
    if (d !== day) { day = d; list.appendChild(el("div", { class: "day" }, [el("span", { text: d }), el("span", { text: perDay[d] + " run(s)" })])); }
    list.appendChild(el("button", { class: "run", "aria-current": state.view === "runs" && run.id === state.selected ? "true" : null, onclick: function () { select(run.id); } }, [
      el("div", { class: "row1" }, [
        el("span", { class: "agent", text: run.agent || (run.state === "recording" ? "Agent running" : "Agent") }),
        el("span", { class: "when", text: when(run.timestamp) })
      ]),
      el("div", { class: "cmdline mono", text: run.command ? commandLine(run.command) : base(run.repo) }),
      el("div", { class: "row3" }, [
        riskBadge(run),
        el("span", { text: base(run.repo) }),
        run.state === "finished" ? el("span", { text: duration(run.durationMs) }) : null,
        run.state === "finished" && run.exitCode !== 0 ? el("span", { class: "tag bad", text: "exit " + run.exitCode }) : null
      ]),
      runFlags(run).length ? el("div", { class: "flags" }, runFlags(run).map(function (f) { return el("span", { class: "tag bad", text: f.label }); })) : null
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
/* A card whose body is redrawn when the run's filters change. draw(host) returns the text for the count. */
function liveCard(title, controls, draw) {
  var count = el("span", { class: "n" });
  var host = el("div");
  function redraw() { count.textContent = draw(host) || ""; }
  state.redraws.push(redraw);
  redraw();
  return el("section", { class: "card" }, [el("div", { class: "cardhead" }, [el("h3", { text: title }), count]), controls, host]);
}
function redrawAll() { state.redraws.forEach(function (f) { f(); }); }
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
function nothing(text) { return el("div", { class: "muted", text: text }); }

function timelineChart(t, onWindow) {
  var wrap = el("div", { class: "chart" });
  if (!t || !t.total) { wrap.appendChild(nothing("No events were traced for this run.")); return wrap; }
  var tip = el("div", { class: "tip" });
  var slices = t.series.commands.length;
  var startMs = Date.parse(t.start);
  var bars = [];
  var drag = null;
  function sliceAt(e, g) {
    var box = g.getBoundingClientRect();
    return Math.max(0, Math.min(slices - 1, Math.floor(((e.clientX - box.left) / box.width) * slices)));
  }
  function showSelection() {
    var r = state.run;
    bars.forEach(function (b) {
      if (r.from === null) { b.sel.setAttribute("opacity", 0); return; }
      var a = Math.round((r.from - startMs) / t.sliceMs), z = Math.round((r.to - startMs) / t.sliceMs);
      b.sel.setAttribute("x", a * b.bw); b.sel.setAttribute("width", Math.max(1, (z - a) * b.bw)); b.sel.setAttribute("opacity", 0.14);
    });
    note.replaceChildren.apply(note, r.from === null
      ? [el("span", { text: "Click or drag across the chart to see the events of that time." })]
      : [el("span", { text: "Showing " + clock(new Date(r.from).toISOString()) + " – " + clock(new Date(r.to).toISOString()) + " in the event log" }), el("button", { class: "link", text: "Show the whole run", onclick: function () { state.run.from = null; state.run.to = null; showSelection(); onWindow(); } })]);
  }
  SERIES.forEach(function (s) {
    var values = t.series[s.key] || [];
    var peak = Math.max.apply(null, values.concat([1]));
    var sum = values.reduce(function (a, b) { return a + b; }, 0);
    var W = 600, H = 44;
    var g = svg("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img", "aria-label": s.label + ": " + sum + " in total" });
    g.appendChild(svg("line", { x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5, stroke: "var(--line)", "stroke-width": 1 }));
    var bw = W / slices;
    var sel = svg("rect", { x: 0, y: 0, width: bw, height: H, fill: "var(--s1)", opacity: 0 });
    g.appendChild(sel);
    values.forEach(function (v, i) {
      if (!v) return;
      var h = Math.max(2, (v / peak) * (H - 4));
      g.appendChild(svg("rect", { x: i * bw + 1, y: H - 1 - h, width: Math.max(1, bw - 2), height: h, rx: 1.5, fill: s.color }));
    });
    var cursor = svg("rect", { x: 0, y: 0, width: bw, height: H, fill: "var(--text)", opacity: 0 });
    g.appendChild(cursor);
    bars.push({ cursor: cursor, sel: sel, bw: bw });
    g.addEventListener("mousemove", function (e) { hover(e, g); if (drag !== null) setWindow(drag, sliceAt(e, g), false); });
    g.addEventListener("mouseleave", function () { tip.style.display = "none"; bars.forEach(function (b) { b.cursor.setAttribute("opacity", 0); }); });
    g.addEventListener("mousedown", function (e) { e.preventDefault(); drag = sliceAt(e, g); });
    g.addEventListener("mouseup", function (e) { if (drag === null) return; var from = drag; drag = null; setWindow(from, sliceAt(e, g), true); });
    wrap.appendChild(el("div", { class: "strip" }, [
      el("div", { class: "name" }, [el("i", { style: "background:" + s.color }), s.label]),
      g,
      el("div", { class: "peak", text: num(sum) })
    ]));
  });
  function setWindow(a, z, done) {
    var lo = Math.min(a, z), hi = Math.max(a, z);
    state.run.from = startMs + lo * t.sliceMs;
    state.run.to = startMs + (hi + 1) * t.sliceMs;
    showSelection();
    if (done) onWindow();
  }
  function hover(e, g) {
    var i = sliceAt(e, g);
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
  var note = el("div", { class: "window" });
  wrap.appendChild(note);
  wrap.appendChild(tip);
  showSelection();
  return wrap;
}

function postureCard(m, activity) {
  var p = m.agent.posture;
  var items = [];
  if (!p) {
    items.push(nothing("Trackhound does not know this command's approval and sandbox settings."));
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

/* Who touched something: the agent's own process, or the commands it started, by number. */
function byText(activity, by) {
  if (!by || !by.length) return "";
  var runs = activity.commandRuns || [];
  return by.slice(0, 3).map(function (id) {
    if (id === 0) return "agent";
    var run = runs[id - 1];
    return "#" + id + (run ? " " + clip(commandLine(run.argv), 28).replace(/ … \(.*$/, "…") : "");
  }).join(", ") + (by.length > 3 ? " +" + (by.length - 3) : "");
}

function commandResult(run) {
  var bad = run.exit && (run.exit.signal || run.exit.code !== 0);
  return el("span", { class: bad ? "tag bad" : "muted", text: runSummaryLine(run) });
}

/* What was asked, what the agent called, what each call started, and what it answered. */
function storyCard(run) {
  var story = storyOf(run.conversation, run.toolCalls, run.activity ? run.activity.commandRuns : null);
  if (!story.length) return null;
  function textOf(item) {
    if (item.kind === "prompt" || item.kind === "reply") return item.text || "";
    if (item.kind === "command") return commandLine(item.run.argv);
    return item.call.tool + " " + (item.call.detail || "") + " " + (item.commands || []).map(function (c) { return commandLine(c.argv); }).join(" ");
  }
  function commandLineOf(c) {
    // A long wrapper line says less than the programs it ran
    var line = commandLine(c.argv);
    var what = line.length > 140 && c.programs && c.programs.length ? "ran " + c.programs.join(", ") : line;
    return el("div", { class: "did" }, ["↳ #" + c.id + " ", el("span", { class: "mono", text: what }), " ", commandResult(c)]);
  }
  return liveCard("What happened", null, function (host) {
    var rows = story.filter(function (item) { return matches(textOf(item), state.run.q); });
    var shown = rows.slice(0, 400);
    host.replaceChildren(
      el("div", { class: "muted", style: "margin-bottom:6px", text: rows.length > shown.length ? "First " + shown.length + " shown. The export has all of them." : "" }),
      rows.length ? el("div", { class: "scroll" }, shown.map(function (item) {
        var time = el("span", { class: "muted", text: item.ts ? clock(item.ts) : "" });
        if (item.kind === "prompt" || item.kind === "reply") {
          return el("div", { class: "story " + item.kind }, [time, el("span", { class: "who", text: item.kind === "prompt" ? (item.subagent ? "To sub-agent" : "Asked") : (item.subagent ? "Sub-agent" : "Agent") }), el("div", { class: "said", text: clip(item.text || "", 1500) })]);
        }
        if (item.kind === "command") {
          return el("div", { class: "story" }, [time, el("span", { class: "who", text: "#" + item.run.id }), el("div", null, [el("span", { class: "mono", text: clip(commandLine(item.run.argv), 300) }), " ", commandResult(item.run)])]);
        }
        var c = item.call;
        return el("div", { class: "story" }, [time, el("span", null, [el("span", { class: "tag", text: c.tool })]), el("div", null, [
          el("span", { class: "mono", text: clip(c.detail || "", 300) }),
          c.subagent ? el("span", { class: "tag", style: "margin-left:6px", text: "sub-agent" }) : null,
          c.failed ? el("span", { class: "tag bad", style: "margin-left:6px", text: "failed" }) : null,
          c.sandboxed ? el("span", { class: "tag ok", style: "margin-left:6px", text: "sandboxed" }) : null,
          c.decision ? el("span", { class: "muted", style: "margin-left:8px;font-size:12.5px", text: c.decision }) : null
        ])].concat((item.commands || []).map(commandLineOf)));
      })) : nothing("Nothing matches the filter.")
    );
    return countText(rows.length, story.length, "step(s)");
  });
}

function commandsCard(activity) {
  var runs = activity.commandRuns || [];
  var told = runs.some(function (r) { return r.origin; });
  if (!state.run.cmdScope) state.run.cmdScope = !runs.length ? "programs" : told && runs.some(function (r) { return r.origin === "tool"; }) ? "tool" : "all";
  var controls = runs.length ? el("div", { class: "controls" }, [
    el("select", { "aria-label": "Which commands", onchange: function (e) { state.run.cmdScope = e.target.value; redrawAll(); } }, [
      told ? option("tool", "Asked for by the model", state.run.cmdScope) : null,
      told ? option("agent", "Started by the agent on its own", state.run.cmdScope) : null,
      option("all", "All commands the agent started", state.run.cmdScope),
      option("programs", "Every program started, counted", state.run.cmdScope)
    ])
  ]) : null;
  return liveCard("Commands", controls, function (host) {
    if (state.run.cmdScope === "programs") {
      var rows = filterCommands(activity.commands.slice(), state.run.q);
      host.replaceChildren(rows.length ? el("div", { class: "scroll" }, [table([{ label: "Runs", num: true }, { label: "Command" }], rows.map(function (c) {
        return row([{ class: "num", text: num(c.count) }, { class: "detail mono", text: clip(commandLine(c.argv), 400) }]);
      }))]) : nothing(activity.commands.length ? "No command matches the filter." : "No commands were run."));
      return countText(rows.length, activity.commands.length, "distinct");
    }
    var scope = state.run.cmdScope;
    var mine = runs.filter(function (r) { return scope === "all" || r.origin === scope; });
    var list = mine.filter(function (r) { return matches(commandLine(r.argv) + " " + (r.programs || []).join(" ") + " " + (r.endpoints || []).join(" "), state.run.q); });
    host.replaceChildren(list.length ? el("div", { class: "scroll" }, [table([{ label: "#", num: true }, { label: "Started", fit: true }, { label: "Command" }, { label: "Result" }], list.slice(0, 500).map(function (r) {
      return row([{ class: "num", text: r.id }, { class: "muted fit", text: clock(r.startedAt) }, { class: "detail mono", text: clip(commandLine(r.argv), 300) }, { node: el("div", null, [
        commandResult(r),
        r.programs && r.programs.length > 1 ? el("div", { class: "muted", style: "font-size:12px", text: "ran " + r.programs.join(", ") }) : null,
        r.endpoints && r.endpoints.length ? el("div", { class: "muted", style: "font-size:12px", text: "connected to " + r.endpoints.join(", ") }) : null
      ]) }]);
    }))]) : nothing(mine.length ? "No command matches the filter." : scope === "tool" ? "The model asked for no commands." : "None."));
    return countText(list.length, runs.length, "command(s)");
  });
}

function networkCard(activity) {
  var controls = el("div", { class: "controls" }, [
    el("select", { "aria-label": "Which endpoints", onchange: function (e) { state.run.netScope = e.target.value; redrawAll(); } }, [
      option("", "All endpoints", state.run.netScope), option("remote", "Remote", state.run.netScope), option("local", "Local", state.run.netScope), option("daemon", "Daemon sockets", state.run.netScope)
    ])
  ]);
  return liveCard("Network", controls, function (host) {
    var rows = filterNetwork(activity.network.slice(), { q: state.run.q, scope: state.run.netScope });
    host.replaceChildren(rows.length ? el("div", { class: "scroll" }, [table([{ label: "Endpoint" }, { label: "" }, { label: "By" }, { label: "Connections", num: true }], rows.map(function (n) {
      return row([{ class: "detail mono", text: n.address + (n.port !== undefined ? ":" + n.port : "") }, { node: el("span", { class: "tag " + (n.daemon ? "bad" : ""), text: n.daemon ? "daemon: " + n.daemon : n.local ? "local" : "remote" }) }, { class: "muted", text: byText(activity, n.by) }, { class: "num", text: num(n.count) }]);
    }))]) : nothing(activity.network.length ? "No endpoint matches the filter." : "No connections were made."));
    return countText(rows.length, activity.network.length, "endpoint(s)");
  });
}

function filesCard(activity) {
  var zones = {};
  activity.files.forEach(function (f) { zones[f.zone] = true; });
  function set(name) { return function (e) { state.run[name] = e.target.value; redrawAll(); }; }
  var controls = el("div", { class: "controls" }, [
    el("select", { "aria-label": "Which files", onchange: set("fileMode") }, [
      option("written", "Written, created or deleted", state.run.fileMode), option("all", "All files touched", state.run.fileMode),
      option("read", "Only read", state.run.fileMode), option("created", "Created", state.run.fileMode),
      option("possibly", "Possibly created", state.run.fileMode), option("deleted", "Deleted", state.run.fileMode)
    ]),
    el("select", { "aria-label": "Location", onchange: set("fileZone") }, [option("", "Everywhere", state.run.fileZone)].concat(Object.keys(zones).sort().map(function (z) { return option(z, z, state.run.fileZone); }))),
    activity.files.some(function (f) { return f.internal; }) ? el("select", { "aria-label": "Agent housekeeping", onchange: set("fileInternal") }, [
      option("", "Agent housekeeping hidden", state.run.fileInternal), option("show", "With agent housekeeping", state.run.fileInternal), option("only", "Only agent housekeeping", state.run.fileInternal)
    ]) : null,
    el("select", { "aria-label": "Order", onchange: set("fileSort") }, [option("writes", "Most written first", state.run.fileSort), option("reads", "Most read first", state.run.fileSort), option("path", "By path", state.run.fileSort)])
  ]);
  return liveCard("Files", controls, function (host) {
    var rows = filterFiles(activity.files.slice(), { q: state.run.q, zone: state.run.fileZone, mode: state.run.fileMode, sort: state.run.fileSort, internal: state.run.fileInternal });
    var shown = rows.slice(0, 300);
    var hidden = state.run.fileInternal ? 0 : activity.files.filter(function (f) { return f.internal; }).length;
    host.replaceChildren(
      el("div", { class: "muted", style: "margin-bottom:6px", text: (rows.length > shown.length ? "First " + shown.length + " shown. " : "") + (hidden ? num(hidden) + " files of the agent's own housekeeping (its state, what its helpers load and cache) are left out. " : "") + (activity.systemFilesRead ? "Plus " + num(activity.systemFilesRead) + " system files read (counted only)." : "") }),
      rows.length ? el("div", { class: "scroll" }, [table(
        [{ label: "Path" }, { label: "Where" }, { label: "By" }, { label: "Reads", num: true }, { label: "Writes", num: true }, { label: "" }],
        shown.map(function (f) {
          return row([{ class: "path", text: f.path }, { node: el("span", { class: "tag" + (f.zone === "repo" || f.zone === "temp" || f.zone === "cache" || f.zone === "agent" ? "" : f.writes > 0 ? " bad" : ""), text: f.zone }) }, { class: "muted", text: byText(activity, f.by) }, { class: "num", text: num(f.reads) }, { class: "num", text: num(f.writes) }, { class: "muted", text: fileMarks(f).join(", ") }]);
        })
      )]) : nothing("No file matches the filter.")
    );
    return countText(rows.length, activity.files.length, "file(s)");
  });
}

function changesCard(run) {
  var changes = run.changes || [];
  var extra = [];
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
    extra = [btn, pre];
  }
  var section = liveCard("Changes in the repository", null, function (host) {
    var rows = changes.filter(function (c) { return matches(c.status + " " + (c.oldPath || "") + " " + c.path, state.run.q); });
    host.replaceChildren(!changes.length ? nothing("The working tree is the same as before the run.") : rows.length ? el("div", { class: "scroll" }, [table([{ label: "", fit: true }, { label: "File" }], rows.map(function (c) {
      return row([{ class: "fit", node: el("span", { class: "tag", text: c.status }) }, { class: "path", text: (c.oldPath ? c.oldPath + " → " : "") + c.path }]);
    }))]) : nothing("No change matches the filter."));
    return countText(rows.length, changes.length, "file(s)");
  });
  extra.forEach(function (n) { section.appendChild(n); });
  return section;
}

function eventRow(e) {
  return row([{ class: "muted fit", text: clock(e.ts) }, { class: "fit", node: el("span", { class: "tag", text: eventLabel(e) }) }, { class: "detail mono", text: clip(eventDetail(e), 600) }]);
}

/* The event log is filtered on the server: a run can hold far more events than a page should. */
function eventsCard(run) {
  var chips = el("div", { class: "chips" }, EVENT_KINDS.map(function (k) {
    var b = el("button", { class: "chip", "aria-pressed": state.run.kinds[k.key] ? "true" : "false", onclick: function () {
      state.run.kinds[k.key] = !state.run.kinds[k.key];
      b.setAttribute("aria-pressed", state.run.kinds[k.key] ? "true" : "false");
      redrawAll();
    } }, [el("i", { style: "background:" + k.color }), k.label]);
    return b;
  }));
  var timer = null;
  function query(offset) {
    var r = state.run;
    var kinds = EVENT_KINDS.map(function (k) { return k.key; }).filter(function (k) { return r.kinds[k]; });
    var parts = ["offset=" + offset, "limit=" + PAGE_SIZE];
    if (kinds.length) parts.push("kinds=" + kinds.join(","));
    if (r.q) parts.push("q=" + encodeURIComponent(r.q));
    if (r.from !== null) { parts.push("from=" + encodeURIComponent(new Date(r.from).toISOString())); parts.push("to=" + encodeURIComponent(new Date(r.to).toISOString())); }
    return parts.join("&");
  }
  function load(offset, redraw) {
    var key = query(0);
    state.run.loading = true;
    getJson("/api/runs/" + encodeURIComponent(run.id) + "/events?" + query(offset)).then(function (log) {
      if (state.selected !== run.id || query(0) !== key) return;
      state.run.loading = false;
      state.run.events = offset && state.run.events ? { total: log.total, matched: log.matched, events: state.run.events.events.concat(log.events) } : log;
      state.run.eventsKey = key;
      redraw();
    }).catch(function () { state.run.loading = false; });
  }
  var section = liveCard("Event log", el("div", { class: "controls" }, [chips]), function (host) {
    var key = query(0);
    function redraw() { section.querySelector(".n").textContent = paint(host); }
    if (state.run.eventsKey !== key) {
      clearTimeout(timer);
      timer = setTimeout(function () { load(0, redraw); }, state.run.events ? 200 : 0);
    }
    return paint(host);
  });
  function paint(host) {
    var log = state.run.events;
    if (!log) { host.replaceChildren(nothing("Loading…")); return ""; }
    var body = [];
    if (!log.total) body.push(nothing("No events were traced for this run."));
    else if (!log.events.length) body.push(nothing("No event matches the filter."));
    else body.push(el("div", { class: "scroll feed", style: "max-height:520px" }, [table([{ label: "Time", fit: true }, { label: "Event", fit: true }, { label: "Detail" }], log.events.map(eventRow))]));
    if (log.events.length < log.matched) body.push(el("button", { class: "small", style: "margin-top:10px", text: "Show " + Math.min(PAGE_SIZE, log.matched - log.events.length) + " more", onclick: function () { load(log.events.length, function () { section.querySelector(".n").textContent = paint(host); }); } }));
    host.replaceChildren.apply(host, body);
    return countText(log.matched, log.total, "event(s)") + (log.events.length < log.matched ? ", " + num(log.events.length) + " shown" : "");
  }
  return section;
}

/* ---------- detail ---------- */
function sessionNote(m) {
  var session = m.agent.session;
  if (!session) return "";
  var u = session.usage;
  return (session.settings && session.settings.model ? " · " + session.settings.model : "") +
    (u ? " · " + num(u.input + u.cacheRead + u.cacheWrite) + " tokens in, " + num(u.output) + " out" : "");
}

function renderFinished(run) {
  var m = run.manifest, s = m.summary, a = run.activity;
  var out = [];
  out.push(el("div", { style: "display:flex;gap:12px;align-items:center;flex-wrap:wrap" }, [el("h2", { text: m.agent.name + (m.run.name ? " · " + m.run.name : "") }), riskBadge(run), m.run.exitCode !== 0 ? el("span", { class: "tag bad", text: "exit code " + m.run.exitCode }) : el("span", { class: "tag ok", text: "exit code 0" })]));
  out.push(el("div", { class: "sub", text: new Date(m.run.timestamp).toLocaleString() + " · ran for " + duration(m.run.durationMs) + " · in " + m.repo.root + sessionNote(m) }));
  out.push(el("div", { class: "cmd", text: commandLine(m.agent.command) }));
  var exportUrl = "/api/runs/" + encodeURIComponent(run.id);
  out.push(el("div", { class: "downloads" }, [
    el("a", { href: exportUrl + "/export?format=md", download: "", title: "The whole record as one document a language model can read", text: "Download for an LLM (Markdown)" }),
    el("a", { href: exportUrl + "/export?format=json", download: "", text: "Download JSON" })
  ]));

  out.push(el("div", { class: "tiles" }, [
    s.prompts !== undefined ? tile("Prompts", s.prompts) : null,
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

  if (a) {
    var outside = outsideWrites(a.files.slice());
    var sensitive = m.sensitiveWrites || [];
    var changed = {};
    (run.changes || []).forEach(function (c) { changed[m.repo.root + "/" + c.path] = c.status; });
    var findings = [];
    if (sensitive.length) findings.push(card("Instructions, settings and startup files written (" + sensitive.length + ")", [table([{ label: "Path" }, { label: "Why it matters" }, { label: "" }], sensitive.map(function (x) {
      return row([{ class: "path", text: x.path }, sensitiveLabel(x.category), { class: "muted", text: changed[x.path] ? changed[x.path] + " in the repository, see the diff below" : "" }]);
    }))]));
    if (a.secrets && a.secrets.length) findings.push(card("Secrets touched (" + a.secrets.length + ")", [table([{ label: "Path" }, { label: "Kind" }, { label: "Access" }, { label: "By" }], a.secrets.map(function (x) { return row([{ class: "path", text: x.path }, x.category, x.access, { class: "muted", text: byText(a, x.by) }]); }))]));
    if (outside.length) findings.push(card("Written outside the repository (" + outside.length + ")", [el("div", { class: "scroll" }, [table([{ label: "Path" }, { label: "Where" }, { label: "Writes", num: true }, { label: "" }], outside.map(function (f) {
      return row([{ class: "path", text: f.path }, { node: el("span", { class: "tag bad", text: f.zone }) }, { class: "num", text: num(f.writes) }, { class: "muted", text: fileMarks(f).join(", ") }]);
    }))])]));
    if (a.listeners && a.listeners.length) findings.push(card("Ports opened for incoming connections (" + a.listeners.length + ")", [table([{ label: "Address" }, { label: "Port", num: true }, { label: "" }], a.listeners.map(function (x) { return row([{ class: "mono", text: x.address }, { class: "num", text: x.port }, { node: el("span", { class: "tag " + (x.exposed ? "bad" : "ok"), text: x.exposed ? "reachable from other machines" : "this machine only" }) }]); }))]));
    if (a.background && a.background.length) findings.push(card("Processes that outlived the agent (" + a.background.length + ")", [table([{ label: "Program" }, { label: "PID", num: true }, { label: "Ran on for", num: true }], a.background.map(function (x) { return row([{ class: "mono", text: x.program }, { class: "num", text: x.pid }, { class: "num", text: duration(x.seconds * 1000) }]); }))]));
    out.push(el("h2", { class: "group", text: "Needs a look" }));
    if (findings.length) findings.forEach(function (f) { out.push(f); });
    else out.push(card("Nothing flagged", [nothing("No instruction, settings or startup files were written, no secrets were touched, and nothing was written outside the repository.")]));
    out.push(el("h2", { class: "group", text: "Everything the agent did" }));
  }

  out.push(el("div", { class: "cols" }, [postureCard(m, a), coverageCard(m)]));

  var filterNote = el("span", { class: "muted", style: "font-size:12.5px" });
  out.push(el("div", { class: "runfilter" }, [
    el("input", { type: "search", id: "runq", placeholder: "Filter this run: a path, a command, an address… (-word leaves out)", "aria-label": "Filter this run", value: state.run.q, oninput: function (e) { state.run.q = e.target.value; filterNote.textContent = state.run.q ? "Applies to every table below" : ""; redrawAll(); } }),
    filterNote
  ]));

  var story = storyCard(run);
  if (story) out.push(story);
  var events = a ? eventsCard(run) : null;
  if (a) out.push(card("Activity over time", [timelineChart(run.timeline, function () { redrawAll(); events.scrollIntoView({ behavior: "smooth", block: "nearest" }); })]));
  if (events) out.push(events);
  out.push(changesCard(run));

  if (a) {
    out.push(el("div", { class: "cols" }, [commandsCard(a), networkCard(a)]));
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
  out.push(card("Latest events", [el("div", { class: "scroll feed", style: "max-height:560px" }, [table([{ label: "Time", fit: true }, { label: "Event", fit: true }, { label: "Detail" }], recent.map(eventRow))])]));
  return out;
}

function gettingStarted() {
  return el("div", { class: "start" }, [
    el("h2", { text: "No runs recorded yet" }),
    el("p", { class: "muted", text: "Trackhound records what an AI coding agent does when the agent is started through it." }),
    el("ol", null, [
      el("li", null, ["Record every session of the agents installed here, from now on:", el("code", { class: "mono", text: "trackhound setup" }), el("button", { class: "link", text: "or choose the agents under Agents and settings", onclick: function () { show("settings"); } })]),
      el("li", null, ["Or record a single run by putting trackhound run in front of the agent's command:", el("code", { class: "mono", text: "trackhound run -- claude" })]),
      el("li", { text: "Leave this page open. A run appears here while it is recording, and in full when the agent exits." })
    ]),
    el("p", { class: "muted", text: "This dashboard looks in: " + [state.store].concat(state.dirs).filter(Boolean).join(", ") })
  ]);
}

/* ---------- agents and settings ---------- */
function change(what, url, body) {
  state.saving = what; state.saveError = ""; renderDetail();
  postJson(url, body).then(function (system) { state.saving = ""; setSystem(system, true); }).catch(function (e) { state.saving = ""; state.saveError = e.message; renderDetail(); });
}
function renderSettings() {
  var sys = state.system;
  if (!sys) return [el("div", { class: "empty", text: "Loading…" })];
  var out = [el("div", null, [
    el("h2", { text: "Agents and settings" }),
    el("div", { class: "muted", text: sys.manage ? "Changes made here apply to this machine and this user." : "This dashboard is read-only. The commands below make the same changes; start it with trackhound dashboard --manage to switch things here." })
  ])];
  if (state.saveError) out.push(card("Could not save", [el("div", { class: "warn", text: state.saveError })]));

  var agentRows = sys.agents.map(function (a) {
    var command = "trackhound agents " + (a.recording ? "disable " : "enable ") + a.name;
    var control = sys.manage
      ? el("button", { class: "switch", "aria-pressed": a.recording ? "true" : "false", disabled: state.saving === "agent:" + a.name ? "" : null, text: a.recording ? "Recording · turn off" : "Not recorded · turn on", onclick: function () { change("agent:" + a.name, "/api/agents/" + encodeURIComponent(a.name), { recording: !a.recording }); } })
      : el("span", null, [el("span", { class: "tag " + (a.recording ? "ok" : ""), text: a.recording ? "recording" : "not recorded" }), " ", el("code", { class: "mono", text: command })]);
    return row([{ class: "mono", text: a.name }, { class: "path", text: a.path || "not installed any more" }, { node: control }]);
  });
  var agentNotes = [el("div", { class: "note", text: "A recorded agent runs as before; every session started from a new shell is recorded with its files, commands and connections. One call without recording: TRACKHOUND_OFF=1 in front of the command." })];
  if (sys.agents.some(function (a) { return a.recording; }) && !sys.pathReady) agentNotes.push(el("div", { class: "note warn" }, ["The recorders are not on the PATH of new shells yet. Add this directory at the front of PATH: ", el("code", { class: "mono", text: sys.wrappers })]));
  out.push(card("Agents on this machine", [sys.agents.length ? table([{ label: "Agent" }, { label: "Program" }, { label: "Every session" }], agentRows) : nothing(sys.platform === "linux" ? "No known agent is installed for this user." : "Automatic recording needs Linux.")].concat(agentNotes)));

  var known = {};
  state.runs.forEach(function (r) { known[r.id] = true; });
  var open = sys.sessions.filter(function (x) { return !x.recorded; }).length;
  out.push(card("Sessions running now (" + sys.sessions.length + ")", [
    sys.sessions.length ? el("div", { class: "scroll" }, [table([{ label: "Agent" }, { label: "PID", num: true }, { label: "Directory" }, { label: "Started" }, { label: "" }], sys.sessions.map(function (x) {
      var mark = x.recorded
        ? (known[x.runId] ? el("button", { class: "link", text: "recorded · open", onclick: function () { show("runs"); select(x.runId); } }) : el("span", { class: "tag ok", text: "recorded" }))
        : el("span", { class: "tag bad", text: "not recorded" });
      return row([{ class: "mono", text: x.agent }, { class: "num", text: x.pid }, { class: "path", text: x.cwd || "" }, when(x.startedAt), { node: mark }]);
    }))]) : nothing("No agent is running."),
    open ? el("div", { class: "note" }, [open + " session(s) were started before recording was on, or outside it. They are recorded from their next start. To record them from now on without restarting them, run this once in a terminal: ", el("code", { class: "mono", text: sys.attachCommand }), " (an attached session runs somewhat slower until it ends)."]) : null
  ]));

  var keep = [0, 7, 30, 90, 180, 365];
  if (keep.indexOf(sys.settings.retentionDays) < 0) keep.push(sys.settings.retentionDays);
  function keepText(d) { return d ? d + " days" : "Forever"; }
  out.push(card("History", [
    el("dl", { class: "kv" }, [
      el("dt", { text: "Records are kept" }),
      el("dd", null, [sys.manage
        ? el("select", { "aria-label": "Records are kept", disabled: state.saving === "settings" ? "" : null, onchange: function (e) { change("settings", "/api/settings", { retentionDays: Number(e.target.value) }); } }, keep.map(function (d) { return option(String(d), keepText(d), String(sys.settings.retentionDays)); }))
        : el("span", null, [keepText(sys.settings.retentionDays) + " ", el("code", { class: "mono", text: "trackhound settings --keep-days 30" })])]),
      el("dt", { text: "Automatic recordings" }), el("dd", { class: "path", text: sys.store }),
      el("dt", { text: "Runs recorded by hand" }), el("dd", { class: "path", text: state.dirs.length ? state.dirs.map(function (d) { return d + "/.trackhound/runs"; }).join(", ") : "in the project they ran in, under .trackhound/runs" }),
      el("dt", { text: "Recorded so far" }), el("dd", { text: num(state.runs.length) + " run(s)" + (state.runs.length ? ", the oldest from " + when(state.runs[state.runs.length - 1].timestamp) : "") })
    ]),
    el("div", { class: "note", text: "Older finished records are removed after each run. Everything stays on this machine." })
  ]));
  return [el("div", { class: "settings" }, out)];
}
function setSystem(system, force) {
  var key = JSON.stringify(system);
  var changed = key !== state.systemKey;
  state.system = system; state.systemKey = key;
  var on = system.agents.filter(function (a) { return a.recording; }).map(function (a) { return a.name; });
  document.getElementById("navdot").className = on.length ? "on" : "";
  document.getElementById("navtext").textContent = on.length ? "Recording " + on.join(", ") : "Agents and settings";
  if (state.view === "settings" && (changed || force)) renderDetail();
}
function loadSystem() { return getJson("/api/system").then(function (s) { setSystem(s, false); }).catch(function () {}); }
function show(view) {
  state.view = view;
  document.getElementById("navsettings").setAttribute("aria-current", view === "settings" ? "true" : "false");
  if (view === "settings") { history.replaceState(null, "", "#settings"); loadSystem(); window.scrollTo(0, 0); }
  else if (state.selected) history.replaceState(null, "", "#" + state.selected);
  renderList(); renderDetail();
}

function renderDetail() {
  var main = document.getElementById("main");
  var run = state.detail;
  state.redraws = [];
  if (state.view === "settings") { main.replaceChildren.apply(main, renderSettings()); return; }
  if (!run) { main.replaceChildren(state.runs.length ? el("div", { class: "empty", text: "Select a run." }) : gettingStarted()); return; }
  var scroll = window.scrollY;
  main.replaceChildren.apply(main, (run.state === "recording" ? renderRecording(run) : renderFinished(run)).filter(Boolean));
  window.scrollTo(0, scroll);
}

/* ---------- loading ---------- */
function select(id) {
  state.view = "runs";
  document.getElementById("navsettings").setAttribute("aria-current", "false");
  if (state.selected !== id) { state.detail = null; state.detailKey = ""; state.run = freshRunState(); window.scrollTo(0, 0); }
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
    var first = state.dirs.length === 0;
    state.runs = body.runs; state.dirs = body.dirs; state.store = body.store;
    var dirs = document.getElementById("dirs");
    var places = [body.store].concat(body.dirs).filter(Boolean);
    dirs.textContent = "Runs recorded under " + places.join(", ");
    dirs.title = places.join("\n");
    document.getElementById("sync").textContent = body.runs.length + " run(s) · updated " + clock(new Date().toISOString());
    var known = state.runs.some(function (r) { return r.id === state.selected; });
    if (!known) state.selected = state.runs.length ? state.runs[0].id : null;
    renderListFilters();
    renderList();
    var current = state.runs.filter(function (r) { return r.id === state.selected; })[0];
    if (state.view === "settings") { if (first) renderDetail(); return; }
    if (first || !state.detail || !known || (current && state.detail.state !== current.state) || (current && current.state === "recording")) loadDetail();
  }).catch(function () {
    document.getElementById("sync").textContent = "Cannot reach the dashboard server";
  });
}
if (location.hash === "#settings") state.view = "settings";
else state.selected = decodeURIComponent(location.hash.slice(1)) || null;
document.getElementById("navsettings").addEventListener("click", function () { show(state.view === "settings" ? "runs" : "settings"); if (state.view === "runs") loadDetail(); });
document.getElementById("navsettings").setAttribute("aria-current", state.view === "settings" ? "true" : "false");
window.addEventListener("hashchange", function () {
  if (location.hash === "#settings") { if (state.view !== "settings") show("settings"); return; }
  var id = decodeURIComponent(location.hash.slice(1)); if (id && (id !== state.selected || state.view !== "runs")) select(id);
});
loadSystem();
setInterval(function () { if (!state.saving) loadSystem(); }, 5000);
window.addEventListener("mouseup", function () { /* a drag that ends outside the chart still ends */ });
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>
`;

/** The page, with the source of the shared filter functions put into its script. */
export const PAGE = TEMPLATE.replace("/*FILTERS*/", () => PAGE_FUNCTIONS.map((fn) => fn.toString()).join("\n"));
