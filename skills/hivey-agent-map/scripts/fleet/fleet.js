// hivey fleet: every live agent at a desk. Data: ./fleet.json (fleet.py, rewritten every 10 s, without
// the model, by serve.py while this page is open; Haiku summaries on load and ⟳). Three.js draws the fleet; the board and the list are plain HTML.
// Click an agent: open its terminal in hivey. Right-click (or ⓘ): details. Only working agents move.
import * as THREE from './three.module.min.js';
import { RoomEnvironment } from './RoomEnvironment.js';
import { OutlineEffect } from './OutlineEffect.js';
import { EffectComposer } from './postprocessing/EffectComposer.js';
import { RenderPass } from './postprocessing/RenderPass.js';
import { UnrealBloomPass } from './postprocessing/UnrealBloomPass.js';
import { OutputPass } from './postprocessing/OutputPass.js';
import { createShip } from './ship.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = {
  blocked: { label: 'Needs you', emoji: '✋', color: '#fb7185' },
  working: { label: 'Working', emoji: '⚡', color: '#38bdf8' },
  done: { label: 'Done', emoji: '✅', color: '#4ade80' },
  idle: { label: 'Idle', emoji: '💤', color: '#94a3b8' },
};
const st = s => STATUS[s] || { label: s || '?', emoji: '•', color: '#64748b' };
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

let data = null, agents = [], selected = null;
const deletedChats = new Set();  // hivey app chats deleted from their card on this page
// settings saved before the rename (the page was the agent office) carry over
const ui = JSON.parse(localStorage.getItem('hv-fleet-ship') || localStorage.getItem('hv-' + 'off' + 'ice-ship') || '{}');
// the 3D spaceship view is switched off: its code stays, but no tab or key opens it
// tabs in their bar's order (keys 1-5); List and Jobs were removed
const VIEWS = ['room', 'tasks', 'board', 'dash', 'evolve'];
if (!VIEWS.includes(ui.view)) ui.view = 'room';
// the Agents room has two groups now: active (running, paused, scheduled) and off (hibernated, closed)
ui.roomTab = { running: 'active', paused: 'active', hibernated: 'off', closed: 'off' }[ui.roomTab] || ui.roomTab;
if (!['active', 'off'].includes(ui.roomTab)) ui.roomTab = 'active';
ui.hvSession ??= '';  // the session bar: '' every session, else only that hivey session's agents
// ?embed=1: shown inside another app (superapp) that has its own menu: no header, the views get the height
const EMBED = new URLSearchParams(location.search).get('embed') === '1' && window.parent !== window;
// ?details=<agent id>: only that agent's ⓘ Details, kept current (the hivey app shows it beside the agent's chat)
const DETAILS_ONLY = new URLSearchParams(location.search).get('details') || '';
// hivey: &wiki=<path>: that details page opens on this wiki page (📊 a favorite's newest report in the hivey app), once
let detailsWiki = DETAILS_ONLY && new URLSearchParams(location.search).get('wiki') || '';
// A pane id can disappear or be reassigned after a restart. Keep wiki links tied to their vault.
const detailsRoot = detailsWiki && new URLSearchParams(location.search).get('wikiRoot');
// where ⓘ Details opens (⚙ in the hivey app): "overlay" over the page, "docked" beside it, "chat" beside the
// agent's chat, "window" its own window (both only inside the app; in a browser they dock)
let detailsMode = 'overlay';
if (EMBED) document.documentElement.classList.add('embed');
// ?view=board (any tab) from the hivey app menu; only view leaves the address (embed=1 stays, so a reload after a page
// update or ⌘R keeps the hivey app's look without this page's own header)
// ?pick=<agent id> (the hivey app's ⭐ Favorites bar): that agent's card comes to the middle of the room once
let pendingPick = '';
{ const q = new URLSearchParams(location.search), v = q.get('view'), pk = q.get('pick'); if (VIEWS.includes(v)) ui.view = v;
  if (pk) { pendingPick = pk; ui.view = 'room'; }
  if (v || pk) { q.delete('view'); q.delete('pick'); history.replaceState(null, '', location.pathname + (q.size ? '?' + q : '')); } }
ui.filter = null;  // a status filter lasts until reload: a reload always shows every agent
if (ui.toon === undefined) ui.toon = false;
const save = () => localStorage.setItem('hv-fleet-ship', JSON.stringify({ view: ui.view, roomTab: ui.roomTab, voice: ui.voice, toon: ui.toon, music: ui.music, ships: ui.ships, spots: ui.spots, favs: ui.favs, hvSession: ui.hvSession, pinnedSessions: ui.pinnedSessions, sessionLabels: ui.sessionLabels, taskTab: ui.taskTab, roomTheme: ui.roomTheme, tasksTheme: ui.tasksTheme, pageThemes: ui.pageThemes, space: ui.space, track: ui.track }));
// ship positions also live on the fleet server, so every browser opens the fleet where you left it
const saveWalls = () => { save(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ walls: ui.walls || {}, wall_names: ui.wallNames || {} }) }).catch(() => {}); };
const saveFavs = () => { save(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ favorites: ui.favs || [] }) }).catch(() => {}); };
const saveSpots = () => { save(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spots: ui.spots || {} }) }).catch(() => {}); };
const saveShips = () => { save(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ships: ui.ships || {} }) }).catch(() => {}); };

// ---------------------------------------------------------------- helpers
function hue(name) { let h = 0; for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
}
function ktok(n) { return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0); }
function ctxColor(p) { return p >= 80 ? '#fb7185' : p >= 60 ? '#f5b83d' : '#4ade80'; }
function model(m) {
  const k = /claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(m || '');
  return k ? `${k[1][0].toUpperCase() + k[1].slice(1)} ${k[2]}${k[3] ? '.' + k[3] : ''}` : (m || '').split('/').pop();
}
function ring(p, size = 18) {
  const r = size / 2 - 2, c = 2 * Math.PI * r, v = Math.min(100, p || 0);
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex:none"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="#273246" stroke-width="3"/>` +
    `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${ctxColor(v)}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c * v / 100} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}
function adviceBadge(a) {
  const s = a.summary || {};
  const md = claudeMdBadge(a);
  if (s.advice === 'compact') return `<span class="badge compact" title="${esc(s.advice_why)}">🗜 compact</span>${md}`;
  if (s.advice === 'clear') return `<span class="badge clear" title="${esc(s.advice_why)}">🧹 clear</span>${md}`;
  return md;
}
// a CLAUDE.md over Claude Code's 40k-char limit (counted like Claude Code)
function kchars(n) { return (n / 1000).toFixed(1) + 'k'; }
function claudeMdBadge(a) {
  const m = a.claude_md;
  if (!m?.over) return '';
  return ` <span class="badge md" title="${esc(m.path)}: ${m.chars} chars, Claude Code warns above ${m.limit}. 🧽 Clean CLAUDE.md shortens it with Opus and restarts the agent.">⚠ CLAUDE.md ${kchars(m.chars)} / ${kchars(m.limit)}</span>`;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
// the hivey session an agent lives in ('' for chats outside hivey and hivey app chats: only under All)
const sessOf = a => a.outside || a.superapp ? '' : (a.hv_session || 'default');
function visible(a) {
  if (ui.hvSession && sessOf(a) !== ui.hvSession) return false;
  if (ui.filter) {
    if (ui.filter in STATUS && a.status !== ui.filter) return false;
    if ((ui.filter === 'compact' || ui.filter === 'clear') && a.summary?.advice !== ui.filter) return false;
    if (ui.filter === 'claude_md' && !a.claude_md?.over) return false;
  }
  const q = $('#q').value.trim().toLowerCase();
  if (!q) return true;
  const s = a.summary || {};
  return [a.name, a.space, a.cli, a.model, s.job, s.bubble, s.next, s.needs_you, a.you_said, ...(s.done || [])].join(' ').toLowerCase().includes(q);
}

// ---------------------------------------------------------------- actions
// click sound: a short sci-fi "warp ping" made with Web Audio (two rising tones and an echo), no file
let audioCtx = null;
function warpPing() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const ac = audioCtx, t = ac.currentTime, out = ac.createGain();
    out.gain.value = 0.5;
    const echo = ac.createDelay(), fb = ac.createGain();
    echo.delayTime.value = 0.13; fb.gain.value = 0.32;
    out.connect(ac.destination); out.connect(echo); echo.connect(fb); fb.connect(echo); echo.connect(ac.destination);
    [['sine', 880, 1760, 0, 0.26, 0.32], ['triangle', 1320, 2640, 0.07, 0.12, 0.4], ['sine', 440, 660, 0, 0.1, 0.5]].forEach(([type, f0, f1, at, vol, len]) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, t + at); o.frequency.exponentialRampToValueAtTime(f1, t + at + 0.16);
      g.gain.setValueAtTime(0.0001, t + at); g.gain.exponentialRampToValueAtTime(vol, t + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + at + len);
      o.connect(g); g.connect(out); o.start(t + at); o.stop(t + at + len + 0.05);
    });
    setTimeout(() => { fb.gain.value = 0; }, 900);
  } catch (e) { /* no audio: the flash is enough */ }
}
// a ship's name tag opens a small menu: open (or start) the session, or stop it (a second click confirms)
function closeShipMenu() { document.querySelector('.ship-menu')?.remove(); }
function shipMenu(el, s, n) {
  const was = document.querySelector('.ship-menu')?.dataset.name;
  closeShipMenu();
  if (was === s.name) return;
  const m = document.createElement('div');
  m.className = 'ship-menu'; m.dataset.name = s.name;
  m.innerHTML = `<div class="t">${s.running ? '🚀' : '💤'} ${esc(s.name)}</div>` + (s.running
    ? `<button data-k="open">▶ Open in a terminal</button>` + (s.default ? `<div class="note">the default session is stopped from hivey itself</div>`
      : `<button data-k="stop" class="danger">⏹ Stop session</button>`)
    : `<button data-k="open">▶ Start session</button>`)
    + (ui.ships?.[s.name] ? `<button data-k="home">↺ Put back in line</button>` : `<div class="note">drag this tag to move the ship</div>`);
  const r = el.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - 230) + 'px'; m.style.top = (r.bottom + 6) + 'px';
  document.body.appendChild(m);
  m.onclick = e => e.stopPropagation();
  m.querySelector('[data-k="open"]').onclick = () => { closeShipMenu(); openSession(s.name, s.running); };
  const home = m.querySelector('[data-k="home"]');
  if (home) home.onclick = () => { closeShipMenu(); delete ui.ships[s.name]; saveShips(); renderAll(); };
  const stop = m.querySelector('[data-k="stop"]');
  if (stop) stop.onclick = () => {
    if (!stop.classList.contains('arm')) {
      stop.classList.add('arm'); stop.textContent = `Click again: ends its ${n} agent${n === 1 ? '' : 's'}`;
      setTimeout(() => { if (stop.isConnected) { stop.classList.remove('arm'); stop.textContent = '⏹ Stop session'; } }, 3500);
      return;
    }
    closeShipMenu(); stopSession(s.name);
  };
}
document.addEventListener('click', closeShipMenu);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeShipMenu(); });
async function stopSession(name) {
  toast(`Stopping session ${name}…`);
  try {
    const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stop-session', session: name }) });
    const j = await r.json();
    toast(j.message || (j.ok ? `Session ${name} stopped` : `Could not stop session ${name}`));
    if (j.ok) fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500));
  } catch (e) { toast('The fleet server is not answering: run `hivey agent-map fleet` again'); }
}
// click on a ship's name tag: that hivey session in a terminal (a new one if none shows it; starts a stopped one)
async function openSession(name, running) {
  warpPing();
  toast(running ? `Opening session ${name}…` : `Starting session ${name}…`);
  try {
    const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'session', session: name }) });
    const j = await r.json();
    toast(j.message || (j.ok ? `Session ${name} opened` : `Could not open session ${name}`));
    if (j.ok && !running) setTimeout(() => fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)), 4000);
  } catch (e) { toast('The fleet server is not answering: run `hivey agent-map fleet` again'); }
}
// Inside the superapp, an awake agent opens in the app's rich chat: no terminal, no floating console.
function openInApp(a, details = false) {
  // a superapp chat (Claude Code or ChatGPT, from ~/.hivey/superapp/desks.json) opens as that chat
  if (EMBED && a.superapp) { window.parent.postMessage({ hivey: 'open-chat', kind: a.superapp.kind, chat: a.superapp.chat }, '*'); return true; }
  // a Claude Code session in a plain terminal opens as a rich chat read from its session log
  if (EMBED && a.outside && a.session && a.cli_id === 'claude' && !a.asleep) {
    window.parent.postMessage({ hivey: 'open-outside', id: a.id, session: a.session, cwd: a.cwd, name: a.name, status: a.status, details }, '*');
    return true;
  }
  // a stopped agent (its CLI exited) has no chat to open: the server restarts it first (act → restart)
  if (!EMBED || !a.pane || a.asleep || a.outside || a.stopped) return false;
  return openPaneInApp(a, a.pane, a.name, details);
}
// an agent of another hivey session: the app opens its rich chat through that session (its server runs without
// a terminal, so none is opened: one would cover the chat and show whichever agent that session has in front)
function openPaneInApp(a, pane, name, details = false) {
  if (!EMBED || !pane) return false;
  const hv = a.hv_session && a.hv_session !== 'default' ? a.hv_session : undefined;
  window.parent.postMessage({ hivey: 'open-agent', pane, name, details, ...(hv ? { hvSession: hv } : {}) }, '*');
  return true;
}
// an action's reply: a sentence, or {pane, text} when it opened a pane
const msgText = j => (j.message && typeof j.message === 'object' ? j.message.text : j.message) || '';
async function act(a, action) {
  if (action === 'focus' && openInApp(a)) return;
  if (action === 'delete-chat' && EMBED && a.superapp) {  // the hivey app deletes the chat; it then leaves these walls
    window.parent.postMessage({ hivey: 'delete-chat', kind: a.superapp.kind, chat: a.superapp.chat }, '*');
    deletedChats.add(a.id);  // off the page at once, also if a refresh that started before shows it again
    renderAll();
    toast(`${a.name}: deleted`);
    setTimeout(() => fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 1500)).catch(() => {}), 2500);
    return;
  }
  if (a.superapp) { toast(`${a.name} is a hivey app chat: open it in the hivey app`); return; }  // no hivey pane to act on
  if (action === 'focus' || action === 'compact') {
    warpPing();
    toast(action === 'focus' ? (a.stopped ? `Starting ${a.name} again…` : `Opening ${a.name} in hivey…`) : `Compacting ${a.name}…`);
    fleet.flash(a.id);
    document.querySelectorAll(`[data-id="${CSS.escape(a.id)}"]`).forEach(el => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); });
  }
  try {
    const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id, pane: a.pane, action, embed: EMBED }) });
    const j = await r.json();
    if (a.stopped) {  // restarted: open its chat in the app, and refresh so its card wakes up
      toast(`${a.name}: ${msgText(j)}`);
      if (j.ok) {
        if (j.message?.pane) openPaneInApp(a, j.message.pane, a.name);
        fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)).catch(() => {});
      }
      return;
    }
    toast(j.ok && action === 'focus' && !/new terminal/.test(msgText(j)) ? `${a.name} is open in hivey ↗` : `${a.name}: ${msgText(j)}`);
  } catch (e) { toast('The fleet server is not answering: run `hivey agent-map fleet` again'); }
}
// clear needs a second click within 3 s (no browser dialogs); compact goes at once
function armed(btn, a, action) {
  if (btn.classList.contains('arm')) { btn.classList.remove('arm'); btn.textContent = btn.dataset.label; act(a, action); return; }
  btn.dataset.label = btn.textContent;
  btn.classList.add('arm');
  btn.textContent = btn.dataset.confirm || `Click again to ${action}`;
  setTimeout(() => { if (btn.classList.contains('arm')) { btn.classList.remove('arm'); btn.textContent = btn.dataset.label; } }, 3000);
}
function actionButtons(a) {
  const busy = a.status === 'working' || a.status === 'blocked' || a.asleep;
  return `<div class="actions">
    <button class="primary" data-act="focus" title="Open its terminal in hivey">↗ Open</button>
    ${a.cli_id === 'claude' && !a.superapp ? `<button data-act="compact" ${busy ? 'disabled title="Only when it is not working"' : 'title="Type /compact into it and press Enter"'}>🗜 Compact</button>
    <button data-act="clear" ${busy ? 'disabled title="Only when it is not working"' : 'title="Type /clear into it and press Enter (click twice)"'}>🧹 Clear</button>` : ''}
    ${a.claude_md?.over && !a.asleep ? `<button data-act="clean-claude-md" data-confirm="Click again: Opus rewrites it, then the agent restarts" title="Opus rewrites its CLAUDE.md to about 30k chars (rules, paths, checks and status kept; original backed up), then the agent exits and resumes its conversation in its terminal (click twice)">🧽 Clean CLAUDE.md</button>` : ''}
    <button data-act="info" title="Everything about it">ⓘ Details</button>
    ${a.superapp && EMBED ? `<button data-act="delete-chat" data-confirm="Click again to delete this chat" title="Delete this chat from the hivey app, and from Agents and Tasks (click twice)">🗑 Delete</button>` : ''}</div>`;
}
function wireActions(root) {
  root.querySelectorAll('[data-id]').forEach(el => {
    const a = agents.find(x => x.id === el.dataset.id);
    if (!a) return;
    el.addEventListener('click', e => {
      const jl = e.target.closest('button[data-job]');
      if (jl) { e.stopPropagation(); return openJob(jl.dataset.job); }
      const b = e.target.closest('button[data-act]');
      if (!b) return act(a, 'focus');
      e.stopPropagation();
      if (b.disabled) return;
      const k = b.dataset.act;
      if (k === 'info') return toggleDrawer(a);
      if (k === 'focus' || k === 'compact') return act(a, k);
      armed(b, a, k);
    });
    el.addEventListener('contextmenu', e => { e.preventDefault(); openDrawer(a); });
  });
}

// ---------------------------------------------------------------- header
function renderHeader() {
  const c = data.counts || {}, adv = data.advice || {};
  const pills = [
    ['blocked', '✋', 'needs you', c.blocked], ['working', '⚡', 'working', c.working], ['done', '✅', 'done', c.done],
    ['idle', '💤', 'idle', c.idle], ['compact', '🗜', 'to compact', adv.compact], ['clear', '🧹', 'to clear', adv.clear],
    ...(c.claude_md ? [['claude_md', '⚠', 'CLAUDE.md too long', c.claude_md]] : []),
  ];
  const PILL_TIP = {
    blocked: 'Stuck until you answer: a permission prompt or a question on its screen.',
    working: 'Busy on a task right now.',
    done: 'Finished its turn and you have not looked at it since: new results to review.',
    idle: 'Waiting with nothing new, including the ones hivey hibernated to free memory.',
    compact: 'Its context is large and the work goes on: /compact would make its next replies cheaper.',
    clear: 'Its task is finished and its context is stale: /clear before giving it new work.',
    claude_md: 'Its CLAUDE.md is over the 40k-character limit Claude Code reads.',
  };
  $('#pills').innerHTML = pills.map(([k, e, l, n]) =>
    `<button class="pill ${k} ${ui.filter === k ? 'on' : ''}" data-f="${k}" data-tip="${esc((PILL_TIP[k] || '') + ' Click to show only these.')}">${e} <b>${n || 0}</b> ${l}</button>`).join('');
  $('#pills').querySelectorAll('.pill').forEach(p => p.onclick = () => { ui.filter = ui.filter === p.dataset.f ? null : p.dataset.f; save(); renderAll(); });
  tickSub();
}
let every = 'minute';  // the refresh setting, kept by the fleet server (shared by every open page)
const EVERY_S = { minute: 10, '5min': 300, '15min': 900, '1h': 3600 };  // minute: every 10 s now (no model), id kept
function tickSub() {
  if (!data) return;
  const next = Date.parse(data.generated) / 1000 + (EVERY_S[every] || 0) - Date.now() / 1000;
  const n = agents.length;
  const mm = Math.max(0, Math.floor(next / 60)), ss = Math.max(0, Math.floor(next % 60));
  const at = iso => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '?';
  const full = data.full_at && data.full_at !== data.generated
    ? ` · <span title="Last pass that re-summarized every agent whose terminal changed">summaries ${at(data.full_at)} (${ago(data.full_at)})</span>` : '';
  const shown = agents.filter(visible).length;
  const only = shown < n ? `<span class="filtered">showing ${shown} of ${n}${ui.filter ? ` (${ui.filter})` : ''} <button id="showall" title="Clear the filter and the search">show all</button></span> · ` : '';
  $('#sub').innerHTML = only + `${n} agent${n === 1 ? '' : 's'} · <span title="Last time every terminal and session log was read">updated ${at(data.generated)} (${ago(data.generated)})</span>${full} · ` +
    (refreshing ? '<span class="spin">⟳</span> reading terminals…' : every === 'reload' ? 'updates when you reload or press ⟳' : next > 0 ? `next ${at(new Date(Date.now() + next * 1000).toISOString())} (in ${mm}:${String(ss).padStart(2, '0')})` : 'refreshing soon') +
    (data.error ? ` · <span class="err" title="${esc(data.error)}">summaries from the recap (model call failed)</span>` : '');
  const all = $('#showall');
  if (all) all.onclick = () => { ui.filter = null; $('#q').value = ''; save(); renderAll(); };
}
// ---------------------------------------------------------------- board & list
// the jobs an agent coordinates or works in (hivey-job-creator): progress and a link to the job board
function jobRows(a) {
  return (a.jobs || []).map(j => {
    const pct = j.total ? Math.round(100 * j.merged / j.total) : 0;
    return `<div class="jobrow${j.finished ? ' fin' : ''}" title="${esc(j.project)} · job ${esc(j.name)}: ${j.merged} of ${j.total} tasks merged${j.running ? `, ${j.running} in progress` : ''}">
      <span class="jn">🧩 ${esc(j.name)}</span><span class="bar"><i style="width:${pct}%"></i></span>
      <span class="jc">${j.merged}/${j.total}</span>
      <button class="jlink" data-job="${esc(j.url)}" title="Open the job board: tasks, arrows and the agents working on them">📊 Board</button></div>`;
  }).join('');
}
// A new browser tab. Inside the hivey app the page is a frame whose window.open does nothing, so the app
// opens it in your default browser.
function openTab(url) {
  if (EMBED) { window.parent.postMessage({ hivey: 'open-url', url: new URL(url, location.href).href }, '*'); return; }
  window.open(url, '_blank', 'noopener');
}
if (EMBED) document.addEventListener('click', e => {  // links meant for a new tab, too
  const l = e.target.closest?.('a[target="_blank"]');
  if (l && /^https?:/.test(l.href)) { e.preventDefault(); openTab(l.href); }
}, true);
async function openJob(url) {
  if (EMBED) {
    try { await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'job-board' }) }); } catch (e) { /* try the link anyway */ }
    return openTab(url);
  }
  const w = window.open('', '_blank');  // opened during the click so the browser doesn't block it
  try {
    const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'job-board' }) });
    const j = await r.json();
    if (!j.ok) { w?.close(); return toast(`Job board: ${j.message}`); }
  } catch (e) { /* an older fleet server: try the link anyway */ }
  if (w) w.location = url; else window.open(url, '_blank');
}
function card(a) {
  const s = a.summary || {}, h = hue(a.space), S = st(a.status);
  const asks = a.status !== 'blocked' && a.status !== 'working' && !a.asleep && s.needs_you ? ' asks' : '';
  return `<div class="card ${esc(a.status)}${asks}" data-id="${esc(a.id)}" title="Click: open in hivey · right-click: details">
    <div class="top"><div class="avatar" style="--hue1:hsl(${h} 70% 62%);--hue2:hsl(${h} 55% 32%)">${esc(a.emoji)}<span class="st" style="background:${S.color}"></span></div>
      <div style="min-width:0"><div class="name">${esc(a.name)}</div>
      <div class="meta">${a.schedules?.length ? `<span title="${esc(schedTip(a))}">⏰</span> ` : ''}${S.emoji} ${a.hibernated ? '💤 Hibernated' : a.status === 'blocked' || asks ? needLabel(a) : S.label} · ${esc(a.cli)}${a.model ? ' · ' + esc(model(a.model)) : ''}${a.team?.length ? ` · 👥 ${a.team.length}` : ''} · ${ago(a.last_activity)}</div></div></div>
    <div class="say">${esc(s.bubble || '…')}</div>
    <div class="job">📌 ${esc(s.job || '')}</div>
    ${s.needs_you ? `<div class="need">✋ ${esc(s.needs_you)}</div>` : ''}
    ${(s.done || []).length ? `<ul>${s.done.map(d => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
    ${s.next ? `<div class="next">→ ${esc(s.next)}</div>` : ''}
    ${jobRows(a)}
    <div class="ctx">🧠 <span class="bar"><i style="width:${Math.min(100, a.context_pct)}%;background:${ctxColor(a.context_pct)}"></i></span>
      ${a.context ? `${a.context_pct}% of ${ktok(a.window)}` : 'no session log'} ${adviceBadge(a)}</div>
    ${actionButtons(a)}</div>`;
}
function renderBoard() {
  setRoomOf(agents.filter(visible));
  const all = agents.filter(visible), list = all.filter(a => roomOf(a) === 'active'), off = all.filter(a => roomOf(a) === 'off');
  const groups = [['blocked', '✋ Needs you'], ['working', '⚡ Working now'], ['done', '✅ Finished: review'], ['idle', '⏸ Idle']];
  const other = list.filter(a => !STATUS[a.status]);
  const sec = (t, g, cls = '') => g.length ? `<div class="section${cls}"><h2>${t} <span>· ${g.length}</span></h2><div class="grid">${g.map(card).join('')}</div></div>` : '';
  $('#board').innerHTML = all.length ? groups.map(([k, t]) => sec(t, list.filter(a => a.status === k))).join('') + sec('Other', other) +
    sec('💤 Off: hibernated or closed, no process', off, ' offsec')
    : '<div class="empty">No agent matches.</div>';
  $('#board').insertAdjacentHTML('beforeend', '<div class="bhint">click a card to open its agent in hivey · ⌘R refreshes</div>');
  wireActions($('#board'));
}
// ---------------------------------------------------------------- tasks: what you started
// One card per agent with the task it is on (its title from the task log or the model), in three groups:
// active (its process runs), scheduled (⏰ waits for its next scheduled run) and off (no process).
const TASK_STAGES = [['needs', '✋ Needs you', 'var(--block)'], ['working', '⚡ Working now', 'var(--work)'],
  ['review', '✅ Ready for your review', 'var(--done)'], ['paused', '⏸ Paused', 'var(--idle)']];
function taskStage(a) {
  if (a.asleep || a.hibernated) return 'paused';
  if (a.status === 'blocked' || (a.status !== 'working' && a.summary?.needs_you)) return 'needs';
  return a.status === 'working' ? 'working' : a.status === 'done' ? 'review' : 'paused';
}
function taskWhen(iso) {
  const d = new Date(iso), now = new Date();
  if (!iso || isNaN(d)) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return hm;
  if (now - d < 6 * 86400e3) return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + hm;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
// the Tasks room's three groups: active (its process is running and it is on something, or idle with no
// schedule), scheduled (⏰: waiting for its next scheduled run, hibernated or not) and off (no process)
ui.taskTab = ['active', 'scheduled', 'off'].includes(ui.taskTab) ? ui.taskTab : 'active';
const TASK_TABS = [
  ['active', '⚡ Active', 'Its process is running: working, waiting for your answer, done with results to review, or idle.'],
  ['scheduled', '⏰ Scheduled', 'Runs on a schedule (hivey swarm schedule): between runs it waits, or hibernates, until hivey wakes it. Hover ⏰ for its schedules.'],
  ['off', '💤 Off', 'No process: hibernated after sitting idle, or its hivey session is stopped. Opening it wakes it with the same conversation.'],
];
// you asked it something since its last scheduled run (within a day): that task is yours, so it stays Active
const askedSinceRun = a => { const y = Date.parse(a.you_at || ''), run = Math.max(0, ...(a.schedules || []).map(s => (s.last_run || 0) * 1000));
  return y > run && Date.now() - y < 86400e3; };
function taskGroup(a) {
  if (a.asleep) return 'off';
  if (a.schedules?.length && !askedSinceRun(a) && (a.hibernated || tone(a) === 'idle')) return 'scheduled';
  return a.hibernated ? 'off' : 'active';
}
function myTasks() {
  const order = Object.fromEntries(TASK_STAGES.map(([k], i) => [k, i]));
  const list = agents.filter(visible), swarmTab = swarmTabs(list, taskGroup, ['active', 'scheduled', 'off']);
  return list.map(a => {
    const mine = !!a.you_at && Date.parse(a.you_at) >= Date.parse(a.last_activity || '') - 6 * 3600e3;
    return { a, mine, at: mine ? a.you_at : a.last_activity, stage: taskStage(a), group: swarmTab(a) };
  }).sort((x, y) => order[x.stage] - order[y.stage] || (Date.parse(y.at) || 0) - (Date.parse(x.at) || 0));
}
const saidText = t => { const x = String(t || '').replace(/\[Image #\d+\]\s*/g, '🖼 ').replace(/\s+/g, ' ').trim(); return /^(🖼\s*)+$/.test(x) ? '🖼 an image' : x; };
// the task in a few words: the title the agent wrote in the task log (`hivey task start`), else the one the model
// wrote from your requests, else its current job (never your raw words)
// a finish older than your latest request belongs to the task before it: the new one is still open
// (5 s slack: the hook logs the finish in whole seconds, around the same moment as your last entry)
const doneAt = t => { const fin = t?.a?.task_log?.done_at; return fin && !(t.mine && Date.parse(fin) < Date.parse(t.a.you_at || '') - 5e3) ? fin : null; };
const taskTitle = t => (doneAt(t) || !t.a.task_log?.done_at ? t.a.task_log?.title : null) || (t.mine && t.a.summary?.task) || t.a.summary?.job || t.a.name;
const taskDone = t => doneAt(t) ? `<div class="asked"><b>✅ Finished · ${esc(taskWhen(t.a.task_log.done_at))}</b>${esc(t.a.task_log.done || '')}</div>` : '';
// a task the agent finished (its `hivey task done`, or the DONE: words the hook logged) says so while
// the agent is not on something else; otherwise the agent's state and when you asked
function taskLabel(t) {
  const a = t.a, fin = doneAt(t);
  if (fin && !a.asleep && !a.hibernated && a.status !== 'working' && tone(a) !== 'needs')
    return `✅ Finished · ${esc(taskWhen(fin))}`;
  const when = taskWhen(t.at);
  return when ? `${toneLabel(a)} · ${esc(when)}` : toneLabel(a);
}
function taskTile(t) {
  const a = t.a;
  return `<button class="tile task ${tone(a)}${t.mine ? '' : ' auto'}${roomPick === a.id ? ' picked' : ''}" data-pick="${esc(a.id)}" title="${esc(a.name)}${t.mine ? ' · you asked: ' + esc(saidText(a.you_said)) : ' · ran on its own'}${a.task_log?.title ? ' · title written by the agent' : ''}">
    ${schedBadge(a)}${favBtn(a)}<span class="tw">${esc(a.emoji)} ${esc(a.name)}</span><span class="tt">${esc(taskTitle(t))}</span>
    <span class="sl"><i></i>${t.group === 'scheduled' ? schedLine(a) : taskLabel(t)}</span></button>`;
}
// the Tasks room's tabs: how far back to look, and whether agents that ran on their own count
function taskTabs(all) {
  return TASK_TABS.map(([k, label, tip]) => `<button data-ttab="${k}" class="${ui.taskTab === k ? 'on' : ''}" data-tip="${esc(tip)}">${label} <b>${all.filter(t => t.group === k).length}</b></button>`).join('');
}
// a scheduled task's card says what runs next instead of when you asked
const schedLine = a => { const n = nextRuns(a); return n.length ? `⏰ ${esc(n[0].id)} · next ${esc(whenRun(n[0].t))}${n.length > 1 ? ` · +${n.length - 1}` : ''}` : ''; };


// ---------------------------------------------------------------- 3D command room
// Agents as glowing tiles on the two walls of a 3D room (CSS perspective, real DOM: clickable,
// any browser). Click a tile: that agent stands on the pedestal in the middle with its summary,
// jobs and actions; click it again (or the empty floor) and the pedestal is empty. Three rooms:
// running (working, needs you, just finished), paused (idle) and closed (session stopped).
let roomPick = null, roomShown = null, voice = null, roomTaskMap = null;
let roomClicked = null;  // { id, t }: the card the last single click was on (a double-click opens that one)
// ⌘← / ⌘→ on Agents and Tasks: bring the card beside the one in the middle there instead (left wall, then
// right wall; each wall row by row, left to right as they look on screen). Nothing picked: the first or last.
function stepRoom(dir) {
  const room = $('#room');
  const tiles = ['left', 'right'].flatMap(w => [...room.querySelectorAll(`.wall[data-wall="${w}"] [data-pick]`)]
    .map(b => ({ id: b.dataset.pick, r: b.getBoundingClientRect() }))
    .sort((x, y) => Math.abs(x.r.top - y.r.top) > x.r.height / 2 ? x.r.top - y.r.top : x.r.left - y.r.left));
  if (!tiles.length) return;
  const i = tiles.findIndex(t => t.id === roomPick);
  const next = i < 0 ? (dir > 0 ? 0 : tiles.length - 1) : (i + dir + tiles.length) % tiles.length;
  roomPick = tiles[next].id;
  renderRoom();
}
ui.voice ??= true;
const PARTS = Array.from({ length: 16 }, (_, i) => `<i style="left:${(i * 37) % 100}%;--d:${3 + (i * 7) % 4}s;--w:${(i * 0.53) % 4}s"></i>`).join('');
// the room's tabs, with the legend shown when you hover each one
const ROOM_TABS = [
  ['active', '⚡ Active', 'Has a process: working (green), waiting for your answer (amber), done with results you have not looked at (blue), or idle (grey). ⏰ agents run on a schedule: they count as active even while hibernated between runs, since hivey wakes them for each run.'],
  ['off', '💤 Off', 'No process: hibernated by hivey after sitting idle (opening it wakes it with the same conversation), or closed because its whole hivey session is stopped (opening it starts the session again).'],
];
// active: it has a process, or hivey wakes it on a schedule (a stopped session runs no schedules)
const roomOf1 = a => a.asleep || (a.hibernated && !a.schedules?.length) ? 'off' : 'active';
// a swarm sits in one tab with its coordinator: its running coordinator's, else the liveliest of its agents' (a coordinator that exited stays
// above its workers that run on). tabOf: one agent's tab; rank: the tabs, liveliest first
function swarmTabs(list, tabOf, rank) {
  const best = {};
  const real = new Set(list.filter(a => a.role === 'member').map(a => a.swarm));
  list.forEach(a => { if (real.has(a.swarm)) { const t = tabOf(a); if (!(a.swarm in best) || rank.indexOf(t) < rank.indexOf(best[a.swarm])) best[a.swarm] = t; } });
  // a running coordinator keeps its own tab (a scheduled swarm stays in ⏰ while a worker sits idle)
  list.forEach(a => { if (real.has(a.swarm) && a.role !== 'member' && !a.stopped && !a.asleep) best[a.swarm] = tabOf(a); });
  return a => a.swarm && a.swarm in best ? best[a.swarm] : tabOf(a);
}
let roomOf = roomOf1;  // set per render from the agents shown (renderRoom, renderBoard)
const setRoomOf = list => { roomOf = swarmTabs(list, roomOf1, ['active', 'off']); };
// ⏰ a swarm's schedules: when the next one runs ("06:00", "Thu 09:00", "due"), soonest first
function nextRuns(a) {
  const now = Date.now(), today = new Date().toLocaleDateString('sv');
  return (a.schedules || []).map(x => {
    let t = null;
    if (x.at) {
      const [h, m] = x.at.split(':').map(Number), d = new Date(); d.setHours(h, m || 0, 0, 0);
      if (d.getTime() <= now || x.last_day === today) d.setDate(d.getDate() + 1);
      t = d.getTime();
    } else if (x.every_secs) t = ((x.last_run || x.created || 0) + x.every_secs) * 1000;
    return { ...x, t };
  }).filter(x => x.t).sort((x, y) => x.t - y.t);
}
function whenRun(t) {
  if (t <= Date.now() + 60e3) return 'due now';
  const d = new Date(t), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return hm;
  if (t - Date.now() < 6 * 86400e3) return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + hm;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}
const schedTip = a => nextRuns(a).map(x => `⏰ ${x.id}: ${x.at ? 'daily at ' + x.at : 'every ' + ktime(x.every_secs)}, next ${whenRun(x.t)}`).join('\n');
const ktime = s => s % 86400 === 0 ? s / 86400 + 'd' : s % 3600 === 0 ? s / 3600 + 'h' : Math.round(s / 60) + 'm';
const schedBadge = a => a.schedules?.length ? `<span class="schedbadge" title="${esc(schedTip(a))}">⏰</span>` : '';
function tone(a) {
  if (a.asleep) return 'closed';
  if (a.hibernated) return 'idle';  // stopped by hivey while idle: paused, it wakes when opened
  if (a.status === 'blocked' || a.summary?.needs_you) return 'needs';
  return { working: 'working', done: 'done' }[a.status] || 'idle';
}
const roomTilt = { x: 0, y: 0 };
// where you look from: drag the room to turn it, the wheel to come closer; kept across refreshes
const roomView = { yaw: 0, pitch: 0, zoom: 0 };
let roomDragged = false;
const TONE_RGB = { working: '74 222 128', needs: '250 204 21', done: '56 189 248', idle: '148 163 184', closed: '139 92 246' };
const TONE_LABEL = { working: 'Running', needs: 'Needs you', done: 'Done', idle: 'Idle', closed: 'Closed' };
// what an agent that needs you is waiting for, in a few words (instead of a bare "Needs you")
function needLabel(a) {
  const t = (a.summary?.needs_you || '').toLowerCase();
  if (/trust|folder|director/.test(t)) return 'Trust a folder?';
  if (a.status === 'blocked') return /permission|allow|approve|run|edit|command|access/.test(t) ? 'Approve a step?' : 'Answer its prompt';
  if (/pick|choose|choice|which|domain/.test(t)) return 'Pick an option';
  if (/yes|go ahead|deploy|publish|confirm/.test(t)) return 'Say yes or no';
  return 'Has a question';
}
// an idle or hibernated agent on a schedule says when it runs next instead
const toneLabel = a => { const n = a.schedules?.length && !a.asleep && (a.hibernated || tone(a) === 'idle') && nextRuns(a)[0];
  return n ? `⏰ Next ${whenRun(n.t)}` : a.stopped ? '⏹ Stopped' : a.hibernated ? '💤 Hibernated' : tone(a) === 'needs' ? needLabel(a) : TONE_LABEL[tone(a)]; };
function roomTile(a, sub = false, pin = '') {
  const t = tone(a);
  const label = sub ? (a.name.split(' · ').slice(1).join(' · ') || a.name) : a.name;
  return `<button class="tile ${t}${sub ? ' sub' : ''}${roomPick === a.id ? ' picked' : ''}"${pin} data-pick="${esc(a.id)}" title="${esc(a.name)}: ${esc(a.summary?.bubble || '')}">
    ${a.auto && !sub ? `<span class="autobadge" title="Auto Mode: ${esc(autoLeft(a))} left">🤖</span>` : sub ? '' : schedBadge(a)}${sub ? favBtn(a) : newBtn(a) + favBtn(a)}<span class="ic">${esc(a.emoji)}</span><span class="nm">${esc(label)}</span>
    <span class="sl"><i></i>${sub ? '' : toneLabel(a)}</span></button>`;
}
// ⭐ on a card: star that session ("x-content", or "x-content · session 2" on its row under the stack) and a
// copy of its card shows in the Favorites row above the walls; click the star again (on either copy) and it
// leaves that row. An older star by the agent's name alone still covers its sessions while none is called
// exactly that (its first session closed).
const isFav = a => { const f = ui.favs || [], b = baseName(a);
  return f.includes(a.name) || (b !== a.name && f.includes(b) && !agents.some(x => x.name === b)); };
const favBtn = a => `<span class="favb${isFav(a) ? ' on' : ''}" role="button" data-fav="${esc(a.id)}" title="${isFav(a) ? 'Remove from Favorites' : 'Add to Favorites: a copy stays in the row above the walls'}">${isFav(a) ? '★' : '☆'}</span>`;
function toggleFav(a) {
  const f = ui.favs || [], b = baseName(a);
  ui.favs = f.includes(a.name) ? f.filter(x => x !== a.name) : isFav(a) ? f.filter(x => x !== b) : [...f, a.name];
  saveFavs(); renderRoom();
}
// ＋ on a card: start one more session of that agent, fresh, in a new tab of its space (not for hivey app
// chats or sessions outside hivey: there is no space to open it in)
const newBtn = a => a.superapp || a.outside || a.stopped || a.role === 'member' ? '' :
  `<span class="newb" role="button" data-new="${esc(a.id)}" title="Start a fresh ${esc(baseName(a))} session in a new pane on its right, like hivey's new pane right">+</span>`;
async function newSession(a, el) {
  if (el.classList.contains('busy')) return;
  el.classList.add('busy');
  toast(`Starting a fresh ${baseName(a)} session…`);
  const j = await fleetCall(a, 'new-session', { embed: EMBED });
  toast(`${baseName(a)}: ${msgText(j)}`);
  el.classList.remove('busy');
  // in the hivey app the new session opens as its chat (no terminal: one shows whichever tab it was on)
  if (j.ok && j.message?.pane) openPaneInApp(a, j.message.pane, `${baseName(a)} · new session`);
  if (j.ok) fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)).catch(() => {});
}
// sessions of the same agent ("ceo", "ceo · session 2", …) stay together: one stack, the most
// urgent on top and the others joined under it as small rows. A swarm is one group too, its coordinator
// first (also when a worker is more urgent): the wall shows only the coordinator's card, the middle its agents.
const baseName = a => a.name.split(' · ')[0];
// (a solo agent carries its own swarm tag too: only a member joins by swarm, under its coordinator)
function roomGroups(here) {
  const lead = {};
  here.forEach(a => { if (a.swarm && a.role !== 'member' && !(a.swarm in lead)) lead[a.swarm] = baseName(a); });
  const m = new Map();
  here.forEach(a => { const k = a.role === 'member' ? lead[a.swarm] ?? 'swarm:' + a.swarm : baseName(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); });
  // here is already sorted, so groups and their members keep that order; a swarm's coordinator goes first
  return [...m.values()].map(g => g.some(a => a.role === 'member') ? [...g.filter(a => a.role !== 'member'), ...g.filter(a => a.role === 'member')] : g);
}
// a swarm's agents with no card of their own (gone, or asleep in a stopped session): dim cards in the middle
function ghostsOf(g) {
  const lead = g[0];
  if (!lead.team?.length) return [];
  const have = new Set(g.flatMap(a => [a.agent_key, a.name]));
  const short = n => lead.swarm && n.startsWith(lead.swarm + '-') ? n.slice(lead.swarm.length + 1) : n;
  return lead.team.filter(m => !have.has(m.name) && !have.has(short(m.name))).map(m => ({ ...m, name: short(m.name) }));
}

// a card you dragged stays in its wall cell (ui.spots, kept on the fleet server); the others fill the free cells
function pinAttr(g, rows) {
  const k = baseName(g[0]), sp = ui.spots?.[k];
  return ` data-group="${esc(k)}" style="${sp ? `grid-column:${sp.c};grid-row:${sp.r} / span ${rows}` : `grid-row:span ${rows}`}"`;
}
// a swarm shows only its coordinator's card (👥N: its agents); bring it to the middle to see its agents' cards
const isSwarm = g => g.some(a => a.role === 'member') || ghostsOf(g).length > 0;
const crewBadge = g => { const n = g.length + ghostsOf(g).length - 1;
  return n > 0 ? `<span class="crewb" title="Swarm ${esc(g[0].swarm || g[0].name)}: ${n} agents under this coordinator. Click it to see them in the middle">👥 ${n}</span>` : ''; };
const withBadge = (html, g) => html.replace(/(<button class="tile[^>]*>)/, `$1${crewBadge(g)}`)
  .replace('class="tile ', `class="tile${g.some(a => a.id === roomPick) && g[0].id !== roomPick ? ' picked' : ''} `);
function roomCluster(g) {
  if (isSwarm(g)) return withBadge(roomTile(g[0], false, pinAttr(g, 2)), g);
  if (g.length === 1) return roomTile(g[0], false, pinAttr(g, 2));
  const rows = g.length + 1;  // half-height rows: the top tile takes 2, each other session 1
  return `<div class="cluster ${tone(g[0])}"${pinAttr(g, rows)}>
    <span class="cnt">×${g.length}</span>${roomTile(g[0])}
    <div class="subs">${g.slice(1).map(a => roomTile(a, true)).join('')}</div></div>`;
}
// 📋 Tasks: the same, the coordinator's task card only; in the middle its agents' tasks under it
const taskCluster = (g, taskOf) => g.length === 1 ? taskTile(taskOf.get(g[0].id)) : withBadge(taskTile(taskOf.get(g[0].id)), g);
// on a swarm agent's card in the middle: its swarm's other cards (coordinator first), click one to bring it there
function crewRow(a, task) {
  if (!a.swarm) return '';
  const all = agents.filter(x => x.swarm === a.swarm && visible(x) && (!task || task.has(x.id)));
  const sub = x => task ? esc(taskTitle(task.get(x.id))) : esc(x.summary?.job || '');
  const crew = [...all.filter(x => x.role !== 'member'), ...all.filter(x => x.role === 'member')];
  const ghosts = crew[0] && crew[0].role !== 'member' ? ghostsOf(crew) : [];
  if (crew.length + ghosts.length < 2) return '';
  const body = x => `<span class="ce">${esc(x.emoji)}</span><span class="cn">${x.role === 'member' ? '' : '👑 '}${esc(x.name)}</span><i>${toneLabel(x)}</i><span class="cj">${sub(x)}</span>`;
  const one = x => x.id === a.id ? '' : `<button class="cm ${tone(x)}" data-pick="${esc(x.id)}" title="${esc(x.name)}: ${esc(x.summary?.bubble || '')}">${body(x)}</button>`;
  const lead = crew[0].role !== 'member' && crew[0].id !== a.id ? crew[0] : null;  // a worker in the middle: its coordinator first
  const rest = crew.filter(x => x !== lead && x.id !== a.id);
  return `<div class="crew">${lead ? `<div class="ch">👑 Coordinator</div><div class="cr">${one(lead)}</div>` : ''}
    ${rest.length || ghosts.length ? `<div class="ch">👥 ${a.role === 'member' ? 'Other agents' : 'Its agents'} · swarm ${esc(a.swarm)}</div><div class="cr">${rest.map(one).join('')}${ghosts.map(m =>
    `<span class="cm ghost" title="${esc(m.name)}: not running"><span class="ce">💤</span><span class="cn">${esc(m.name)}</span><i>not running</i><span class="cj"></span></span>`).join('')}</div>` : ''}</div>`;
}
// ---- Auto Mode: a supervisor (Fable) keeps the agent working toward a goal for 1, 2, 4 or 10 hours
let autoOpen = null, autoHours = 2, autoGoal = '';
const AUTO_HOURS = [1, 2, 4, 10];
function autoLeft(a) {
  const s = Math.max(0, Math.round((Date.parse(a.auto.ends) - Date.now()) / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')} min` : `${Math.ceil(s / 60)} min`;
}
function autoBlock(a) {
  if (a.auto) {
    const w = a.auto.workers || [];
    return `<div class="auto on"><div class="ah">🤖 Auto Mode · ${a.auto.status === 'wrapping' ? 'wrapping up' : a.auto.status === 'paused' ? 'paused for the usage limit' : a.auto.status === 'pausing' ? 'pausing (usage limit)' : autoLeft(a) + ' left'}
        <button data-auto-stop title="End Auto Mode now: its supervisor writes what it achieved first">⏹ Stop</button></div>
      ${a.auto.goal ? `<div class="ag">🎯 ${esc(a.auto.goal)}</div>` : '<div class="ag">🎯 the supervisor is setting the goal…</div>'}
      ${w.length ? `<div class="aw">${w.map(x => `${x.kind === 'cloud' ? '☁️' : '💻'} ${x.pr || x.url ? `<a href="${esc(x.pr || x.url)}" target="_blank" rel="noopener" title="${x.pr ? 'its pull request' : 'its cloud session'}">${esc(x.name)}</a>` : esc(x.name)} <span>${esc(x.model)}${x.pr ? ' · PR' : ''}</span>`).join(' · ')}</div>` : ''}
      ${a.auto.sheet ? `<a class="asheet" href="${esc(a.auto.sheet)}" target="_blank" rel="noopener">📋 Task list ↗</a>` : ''}</div>`;
  }
  if (a.asleep || a.outside || a.cli_id !== 'claude') return '';
  if (autoOpen !== a.id) return `<button class="autob" data-auto-open title="A supervisor (Fable) keeps it working toward a goal for a set time, answers its questions and checks its work">🤖 Auto Mode</button>`;
  return `<div class="auto set"><div class="ah">🤖 Auto Mode for</div>
      <div class="hrs">${AUTO_HOURS.map(h => `<button data-hrs="${h}" class="${autoHours === h ? 'on' : ''}">${h} h</button>`).join('')}</div>
      <textarea data-goal rows="2" placeholder="Goal (optional: the supervisor proposes one from its mission and missing work)">${esc(autoGoal)}</textarea>
      <div class="arow"><button data-auto-go>▶ Start</button><button data-auto-cancel>Cancel</button></div>
      <div class="anote">It answers safe questions itself; publishing, deploying, merging to main, deleting or messaging people wait for you.</div></div>`;
}
function roomStage(a, task = null) {
  if (!a) return `<div class="stage empty"><div class="hint">Pick ${task ? 'a task' : 'an agent'} on the walls</div></div>`;
  const s = a.summary || {}, t = tone(a), h = hue(a.space);
  return `<div class="stage ${t}" data-id="${esc(a.id)}">
    <div class="holo${roomShown !== a.id ? ' fresh' : ''}${a.swarm && agents.some(x => x.swarm === a.swarm && x.id !== a.id) ? ' hascrew' : ''}">
      <div class="bigav" data-open title="Open its terminal in hivey" style="--hue1:hsl(${h} 70% 62%);--hue2:hsl(${h} 55% 32%)">${esc(a.emoji)}</div>
      <div class="nm">${esc(a.name)}</div>
      <div class="sl"><i></i>${toneLabel(a)} · ${esc(a.cli)}${a.model ? ' · ' + esc(model(a.model)) : ''} · ${ago(a.last_activity)}</div>
      ${task?.a ? `<div class="tk">📋 ${esc(taskTitle(task))}</div>${task.mine ? `<div class="asked"><b>You asked · ${esc(taskWhen(task.at))}</b>${esc(saidText(a.you_said))}</div>` : ''}${taskDone(task)}` : ''}
      <div class="say">${esc(s.bubble || '…')}</div>
      ${s.needs_you ? `<div class="need">✋ ${esc(s.needs_you)}</div>` : ''}
      ${s.job ? `<div class="job">📌 ${esc(s.job)}</div>` : ''}
      ${jobRows(a)}
      <div class="ctx">🧠 <span class="bar"><i style="width:${Math.min(100, a.context_pct)}%;background:${ctxColor(a.context_pct)}"></i></span>
        ${a.context ? `${a.context_pct}% of ${ktok(a.window)}` : 'no session log'} ${adviceBadge(a)}</div>
      ${t === 'needs' && !a.asleep ? `<div class="decide">
        <button data-say="approve" title="${a.status === 'blocked' ? 'Press Enter on its question (its first option, Yes)' : 'Answer “Yes, go ahead.”'}">✅ Approve</button>
        <button data-say="deny" title="${a.status === 'blocked' ? 'Press Esc on its question (No)' : 'Answer “No, don’t do that.”'}">✋ Deny</button>
        <button data-say="change" title="Tell it what to do instead (opens the chat)">✏️ Change</button></div>` : ''}
      ${modeRow(a)}
      <div class="talk">${a.asleep ? '' : `<button data-chat title="Chat with it in the hivey app (in a browser: its terminal)">💬 Chat</button>`}
        ${a.superapp ? '' : `<button data-term title="Its terminal: only this agent in a new window, or hivey on it (choose per agent in the hivey app's Settings)">🖥️ Terminal</button>`}
        <button data-act="info" title="Everything about it, and its other actions (open, compact, clear…)">ⓘ Details</button></div>
      ${crewRow(a, task?.a || task === 'tasks' ? roomTaskMap : null)}
    </div></div>`;
}
// which wall the agent in the middle goes on: by its task (Auto), or the one you pick (kept per agent);
// a dropdown beside 🤖 Auto Mode (a swarm agent has none: its coordinator's card decides the wall)
function wallPick(a) {
  if (a.role === 'member') return '';
  const cur = ui.walls?.[baseName(a)] || 'auto';
  const auto = a.summary?.work === 'coding' ? wallName('left') : wallName('right');
  const o = (w, label) => `<option value="${w}"${cur === w ? ' selected' : ''}>${label}</option>`;
  return `<select class="wallsel" data-wallsel title="Which wall its card goes on: ✨ Auto follows what its current task is about">${o('auto', `🧱 Wall: ✨ Auto · ${esc(auto)}`)}${o('left', `🧱 Wall: 💻 ${esc(wallName('left'))}`)}${o('right', `🧱 Wall: 🔬 ${esc(wallName('right'))}`)}</select>`;
}
// the wall dropdown and 🤖 Auto Mode side by side (Auto Mode's own panel, once open or running, goes under them)
function modeRow(a) {
  const ab = autoBlock(a), btn = ab.startsWith('<button') ? ab : '', wall = wallPick(a);
  return `${wall || btn ? `<div class="modes">${wall}${btn}</div>` : ''}${btn ? '' : ab}`;
}
// ---- talking to the agent in the middle: approve/deny, the chat console, its voice
async function fleetCall(a, action, extra = {}) {
  try {
    const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id, pane: a.pane, action, ...extra }) });
    return await r.json();
  } catch (e) { return { ok: false, message: 'The fleet server is not answering: run `hivey agent-map fleet` again' }; }
}
async function decide(a, yes, btn) {
  btn.disabled = true; btn.textContent = yes ? '✅ Approving…' : '✋ Denying…';
  const j = await fleetCall(a, yes ? 'approve' : 'deny');
  toast(j.ok ? `${a.name}: ${j.message}` : `${a.name}: ${j.message}`);
  if (j.ok) btn.textContent = yes ? '✅ Approved' : '✋ Denied';
  else { btn.disabled = false; btn.textContent = yes ? '✅ Approve' : '✋ Deny'; }
}
// 💬 Chat opens the hivey app's rich chat. Outside the app (a browser) there is no chat here any more:
// it opens the agent's terminal instead (the old terminal console with a message box is gone).
const roomish = () => ui.view === 'room' || ui.view === 'tasks';  // both draw the 3D room
function openChat(a) {
  if (openInApp(a)) return;
  if (a.stopped) return act(a, 'focus');  // restart it first; its chat then opens
  if (a.superapp) { toast(`${a.name} is a hivey app chat: open it in the hivey app`); return; }  // it has no terminal to show
  toast(`${a.name}: chats open in the hivey app; showing its terminal`);
  act(a, 'focus');
}
async function sayIt(a, force) {
  if (!force && !ui.voice) return;
  voice?.pause();
  try {
    const r = await fetch('/hv-fleet-say', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id }) });
    if (!(r.headers.get('Content-Type') || '').startsWith('audio/')) { const j = await r.json(); if (force) toast(j.message); return; }
    const blob = await r.blob();
    if (roomPick !== a.id && !force) return;  // you picked someone else meanwhile
    voice = new Audio(URL.createObjectURL(blob));
    voice.play().catch(() => {});
  } catch (e) { if (force) toast('The fleet server is not answering'); }
}
let cardDragged = false;
// the wall cell under the pointer, or the nearest one when it is in a gap between cells (within a card's width)
function nearCell(x, y) {
  const hit = document.elementFromPoint(x, y);
  if (hit?.closest('.cell')) return hit.closest('.cell');
  if (!hit?.closest('.wall')) return null;
  let best = null, bd = Infinity;
  hit.closest('.wall').querySelectorAll('.cell').forEach(c => {
    const r = c.getBoundingClientRect(), d = Math.hypot(r.x + r.width / 2 - x, r.y + r.height / 2 - y);
    if (d < bd) { bd = d; best = c; }
  });
  return bd < 160 ? best : null;
}
// drag a card: a ghost follows the pointer, both walls show their cells, and the card is pinned to the cell
// you drop it on (a card already there takes the dragged card's old cell, or goes back to automatic)
function cardDrag(e, el) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const key = el.dataset.group, x0 = e.clientX, y0 = e.clientY;
  let ghost = null, over = null;
  const start = () => {
    const r = el.getBoundingClientRect();
    ghost = el.cloneNode(true);
    Object.assign(ghost.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px',
      margin: 0, pointerEvents: 'none', zIndex: 9999, opacity: 0.9, transform: 'scale(1.06)', gridRow: '', gridColumn: '' });
    ghost.classList.add('ghost');
    document.body.appendChild(ghost);
    el.classList.add('lifted');
    document.querySelectorAll('#room .wall').forEach(w => {
      const cs = getComputedStyle(w), cols = cs.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
      const rows = cs.gridTemplateRows === 'none' ? 0 : cs.gridTemplateRows.split(' ').filter(Boolean).length;
      const cells = document.createElement('div');
      cells.className = 'cells';
      for (let r = 1; r <= rows + 2; r += 2) for (let c = 1; c <= cols; c++)
        cells.insertAdjacentHTML('beforeend', `<i class="cell" data-w="${w.dataset.wall}" data-c="${c}" data-r="${r}" style="grid-column:${c};grid-row:${r} / span 2"></i>`);
      w.classList.add('pinning'); w.appendChild(cells);
    });
    ghost.dataset.dx = x0 - r.left; ghost.dataset.dy = y0 - r.top;
  };
  const move = ev => {
    if (!ghost) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return; start(); }
    ghost.style.left = ev.clientX - ghost.dataset.dx + 'px'; ghost.style.top = ev.clientY - ghost.dataset.dy + 'px';
    const hit = nearCell(ev.clientX, ev.clientY);
    if (hit !== over) { over?.classList.remove('on'); over = hit; over?.classList.add('on'); }
  };
  const up = ev => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    if (!ghost) return;  // a click, not a drag
    if (ev.type === 'pointerup') over = nearCell(ev.clientX, ev.clientY) || over;  // where you let go
    cardDragged = true; setTimeout(() => { cardDragged = false; }, 0);
    ghost.remove();
    if (over) {
      const spots = { ...(ui.spots || {}) }, to = { w: over.dataset.w, c: +over.dataset.c, r: +over.dataset.r }, from = spots[key];
      const there = Object.keys(spots).find(k => k !== key && spots[k].w === to.w && spots[k].c === to.c && spots[k].r === to.r);
      if (there) { if (from) spots[there] = from; else delete spots[there]; }
      spots[key] = to;
      ui.spots = spots; saveSpots();
    }
    renderRoom();
  };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
}
// the room's backdrop: the classic grid, or a view behind the walls (rooms/<id>.jpg) with its own accent colour
const ROOM_THEMES = [['grid', '🟦 Grid', '56 189 248'], ['space', '🪐 Space', '167 139 250'], ['craft', '🚀 Spacecraft', '56 189 248'],
  ['nature', '🌲 Nature', '134 239 172'], ['office', '🏢 Office', '251 191 36'], ['newyork', '🗽 New York', '96 165 250'],
  ['sea', '🌊 Sea', '251 146 60'], ['beach', '🏝 Beach', '45 212 191'], ['singularity', '🕳 Singularity', '251 146 60'],
  ['deepspace', '🌌 Deep space', '129 140 248']];
// each view keeps its own backdrop: 🛸 Agents (room_theme) and 📋 Tasks (tasks_theme, the Agents one until you pick)
// backgrounds you added (⚙ Settings in the hivey app): their picture's address, in every picker after the built-in ones
let customBg = {};  // id → "backgrounds/<file>"
const bgUrl = id => customBg[id] || `rooms/${id}.jpg`;
function setCustomBackgrounds(list) {
  const ids = (list || []).map(b => b.id).join(',');
  if (ids === Object.keys(customBg).join(',')) return false;
  for (let i = ROOM_THEMES.length - 1; i >= 0; i--) if (ROOM_THEMES[i][0].startsWith('c-')) ROOM_THEMES.splice(i, 1);
  customBg = {};
  for (const b of list || []) { customBg[b.id] = b.url; ROOM_THEMES.push([b.id, `🖼 ${b.name}`, '245 184 61']); }
  $('#bgpick').innerHTML = '';  // rebuilt with them
  return true;
}
const roomTheme = () => ROOM_THEMES.find(t => t[0] === (ui.view === 'tasks' ? ui.tasksTheme || ui.roomTheme : ui.roomTheme)) || ROOM_THEMES[0];
function setRoomTheme(id) {
  const key = ui.view === 'tasks' ? 'tasks_theme' : 'room_theme';
  if (ui.view === 'tasks') ui.tasksTheme = id; else ui.roomTheme = id;
  save();
  fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: id }) }).catch(() => {});
  renderRoom();
}
// a wall's title strip, inside its glass at the top: a glowing icon badge, the name, the count, a scan line
// (on the left wall it starts at the edge nearest the middle, so it stays in view)
const WALL_NAMES = { left: 'Coding', right: 'Research & other' };
const wallName = w => ui.wallNames?.[w] || WALL_NAMES[w];
const wallHead = (w, icon, n, tip) =>
  `<div class="whead" title="${tip} · double-click the name to rename this wall"><span class="wico">${icon}</span><span class="wname" data-wname="${w}">${esc(wallName(w))}</span><span class="wcnt">${n}</span><span class="wline"></span></div>`;
function renderRoom() {
  if (document.activeElement?.matches?.('#room [data-goal], #room .newsess input, #room .wname-edit')) return;  // you are typing an Auto Mode goal
  const tasksMode = ui.view === 'tasks';  // 📋 Tasks: the same room, one card per task you started
  const list = agents.filter(visible), allTasks = tasksMode ? myTasks() : [];
  if (pendingPick && tasksMode) {  // ?pick= on 📋 Tasks (the app's Tasks bar): open the tab its task is on
    const pt = allTasks.find(t => t.a.id === pendingPick) || allTasks.find(t => t.a.role !== 'member' && baseName(t.a) === pendingPick);
    if (pt) { ui.taskTab = pt.group; roomPick = pt.a.id; }
    if (pt || data) pendingPick = '';
  }
  const tasks = allTasks.filter(t => t.group === ui.taskTab);
  const taskOf = new Map(tasks.map(t => [t.a.id, t]));
  roomTaskMap = taskOf;
  setRoomOf(list);
  if (pendingPick && !tasksMode) {  // ?pick=: open the tab its card is on and bring it to the middle
    const pa = list.find(a => a.id === pendingPick) || list.find(a => baseName(a) === pendingPick);
    if (pa) { ui.roomTab = roomOf(pa); roomPick = pa.id; }
    if (pa || data) pendingPick = '';  // keep it until the fleet's data has come in
  }
  const order = { needs: 0, working: 1, done: 2, idle: 3, closed: 4 };
  const counts = Object.fromEntries(ROOM_TABS.map(([k]) => [k, list.filter(a => roomOf(a) === k).length]));
  const here = tasksMode ? tasks.map(t => t.a) : list.filter(a => roomOf(a) === ui.roomTab).sort((x, y) => order[tone(x)] - order[tone(y)] || x.name.localeCompare(y.name));
  if (roomPick && !here.some(a => a.id === roomPick)) roomPick = null;
  // whole groups go to a wall by what their task is about: 💻 coding on the left, 🔬 research and
  // everything else on the right (the fleet's summary says, fleet.py work_of); the wall you pick on its
  // card in the middle, or drag it to, wins
  const left = [], right = [];
  // 📋 Tasks: one card per task, except a swarm's, which stack under its coordinator's
  const groups = tasksMode ? roomGroups(here).flatMap(g => g.some(a => a.role === 'member') ? [g] : g.map(a => [a])) : roomGroups(here), spotOf = g => !tasksMode && ui.spots?.[baseName(g[0])];
  const cluster = tasksMode ? g => taskCluster(g, taskOf) : roomCluster;
  const coding = g => g.some(a => a.summary?.work === 'coding');
  const chosen = g => ui.walls?.[baseName(g[0])];  // the wall you picked on its card (💻 / 🔬)
  groups.forEach(g => ((chosen(g) ? chosen(g) === 'left' : spotOf(g) ? spotOf(g).w === 'left' : coding(g)) ? left : right).push(g));
  const nOf = list => list.reduce((n, g) => n + g.length, 0);
  const pick = here.find(a => a.id === roomPick);
  // ⭐ Favorites: a copy of each starred session's card in a row above the walls (a swarm: its coordinator's)
  const favs = groups.flatMap(g => isSwarm(g) ? [g[0]] : g).filter(isFav);
  const favRow = favs.length ? `<div class="favs"><div class="fhead"><span class="wico">⭐</span><span class="wname">Favorites</span><span class="wcnt">${favs.length}</span></div>${EMBED ? `<button class="favout" data-favout title="${tasksMode ? 'Show what your favorites are on in a floating Tasks bar of its own, above every window' : 'Move Favorites into a floating bar of its own, above every window'}">⧉</button>` : ''}
      <div class="frow">${favs.map(a => tasksMode ? taskTile(taskOf.get(a.id)) : roomTile(a)).join('')}</div></div>` : '';
  const room = $('#room');
  room.innerHTML = `<div class="rtabs">${sessPicker()}${tasksMode ? taskTabs(allTasks) : ROOM_TABS.map(([k, label, tip]) =>
      `<button data-rtab="${k}" class="${ui.roomTab === k ? 'on' : ''}" data-tip="${esc(tip)}">${label} <b>${counts[k]}</b></button>`).join('')}
      ${!tasksMode && Object.keys(ui.spots || {}).length ? '<button data-unpin class="vt" title="Forget where you dragged the cards: every card goes back to its automatic place">↺ Auto layout</button>' : ''}
      <select data-theme class="vt rtheme" title="This view's backdrop (Agents and Tasks each keep their own)">${ROOM_THEMES.map(([k, label]) => `<option value="${k}"${roomTheme()[0] === k ? ' selected' : ''}>${label}</option>`).join('')}</select>
      <button data-voicetoggle class="vt ${ui.voice ? 'on' : ''}" title="Agents say what they want when you bring them to the middle (local voice)">${ui.voice ? '🔊 Voice on' : '🔇 Voice off'}</button></div>
    <div class="scene${pick ? ' has' : ''}${favs.length ? ' hasfav' : ''}${roomTheme()[0] !== 'grid' ? ' themed' : ''}" data-room="${roomTheme()[0]}" style="--acc:${roomTheme()[2]};--rx:${roomTilt.x + roomView.pitch}deg;--ry:${roomTilt.y + roomView.yaw}deg;--rz:${roomView.zoom}px;--rxn:${roomTilt.x + roomView.pitch};--ryn:${roomTilt.y + roomView.yaw};--rzn:${roomView.zoom}${pick ? `;--fc:${TONE_RGB[tone(pick)]}` : ''}">
      ${roomTheme()[0] !== 'grid' ? `<div class="backdrop" style="background-image:url('${bgUrl(roomTheme()[0])}')"></div>` : ''}
      <div class="shell"><div class="ceiling"></div><div class="backwall"></div><div class="floor"></div></div>
      ${favRow}
      <div class="rig">
        <div class="wall left" data-wall="left">${wallHead('left', '💻', nOf(left), 'Agents whose current task is about code: writing, fixing, building, deploying (or that you put here)')}${left.map(cluster).join('')}</div>
        <div class="center${pick ? ' ' + tone(pick) : ''}"><div class="beam"></div><div class="parts">${PARTS}</div>
          ${roomStage(pick, tasksMode ? taskOf.get(pick?.id) || 'tasks' : null)}<div class="pedestal"><i></i><i></i><i></i><i></i></div></div>
        <div class="wall right" data-wall="right">${wallHead('right', '🔬', nOf(right), 'Agents on research, writing, analysis and everything else (or that you put here)')}${right.map(cluster).join('')}</div>
      </div>
      ${here.length ? '' : `<div class="nobody">${tasksMode ? `No ${{ active: 'active', scheduled: 'scheduled', off: 'stopped' }[ui.taskTab]} tasks${ui.hvSession ? ' in session ' + esc(sessLabel(ui.hvSession)) : ''}` : `${ui.roomTab === 'off' ? 'No agent is off' : 'No active agents'}${ui.hvSession ? ' in session ' + esc(sessLabel(ui.hvSession)) : ''}`}</div>`}
      <div class="rhint">${tasksMode ? 'click a task to see it in the middle · double-click to open its agent in hivey · drag' : 'drag a card to the other wall to keep it there · drag'} elsewhere to look around · wheel to move closer · double-click the floor to reset · ⌘← ⌘→ next card · ⌘R refreshes</div>
    </div>`;
  if (pick && roomShown !== pick.id) sayIt(pick);
  if (!pick) voice?.pause();
  roomShown = pick ? pick.id : null;
  const scene = room.querySelector('.scene');
  const view = () => {
    scene.style.setProperty('--rx', (roomTilt.x + roomView.pitch).toFixed(2) + 'deg');
    scene.style.setProperty('--ry', (roomTilt.y + roomView.yaw).toFixed(2) + 'deg');
    scene.style.setProperty('--rz', roomView.zoom + 'px');
    scene.style.setProperty('--rxn', (roomTilt.x + roomView.pitch).toFixed(2));  // unitless, for the backdrop's shift
    scene.style.setProperty('--ryn', (roomTilt.y + roomView.yaw).toFixed(2));
    scene.style.setProperty('--rzn', roomView.zoom);
  };
  let drag = null;
  scene.onpointerdown = e => {  // drag anywhere but a tile or the panel to look around the room
    if (e.button !== 0 || e.target.closest('.tile, .stage:not(.empty), .rtabs, .whead')) return;  // not a wall title: its double-click renames it
    drag = { x: e.clientX, y: e.clientY, yaw: roomView.yaw, pitch: roomView.pitch, moved: false };
    roomDragged = false;
    scene.setPointerCapture(e.pointerId);
  };
  scene.onpointermove = e => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) { drag.moved = roomDragged = true; scene.classList.add('dragging'); }
      roomView.yaw = Math.max(-42, Math.min(42, drag.yaw + dx * 0.12));
      roomView.pitch = Math.max(-14, Math.min(14, drag.pitch - dy * 0.06));
      roomTilt.x = roomTilt.y = 0;
      return view();
    }
    if (REDUCED || e.pointerType !== 'mouse') return;  // otherwise the room turns a little toward the mouse
    const r = scene.getBoundingClientRect();
    roomTilt.y = +(((e.clientX - r.left) / r.width - 0.5) * 6).toFixed(2);
    roomTilt.x = +((0.5 - (e.clientY - r.top) / r.height) * 3).toFixed(2);
    view();
  };
  scene.onpointerup = scene.onpointercancel = () => { drag = null; scene.classList.remove('dragging'); };
  scene.onmouseleave = () => { if (!drag) { roomTilt.x = roomTilt.y = 0; view(); } };
  scene.onwheel = e => {  // the wheel on the floor or the ceiling moves you closer or back (walls still scroll)
    const wall = e.target.closest('.wall');
    if (wall) {  // scroll the wall here: WebKit (Safari, the superapp window) won't scroll a 3D-tilted box itself
      if (wall.scrollHeight > wall.clientHeight) { e.preventDefault(); wall.scrollTop += e.deltaY; }
      return;
    }
    const holo = e.target.closest('.holo.hascrew');  // a swarm agent's card scrolls (WebKit won't scroll a 3D box itself)
    if (holo) { if (holo.scrollHeight > holo.clientHeight) { e.preventDefault(); holo.scrollTop += e.deltaY; } return; }
    if (e.target.closest('.stage:not(.empty)')) return;
    e.preventDefault();
    roomView.zoom = Math.max(-420, Math.min(260, roomView.zoom - e.deltaY * 0.6));
    view();
  };
  scene.ondblclick = e => {  // double-click the floor: back to the front view
    if (e.target.closest('.tile, .stage:not(.empty)')) return;
    roomView.yaw = roomView.pitch = roomView.zoom = 0; view();
  };
  room.querySelector('[data-theme]').onchange = e => setRoomTheme(e.target.value);
  room.querySelector('[data-unpin]')?.addEventListener('click', () => { ui.spots = {}; saveSpots(); renderRoom(); });
  room.querySelectorAll('[data-wname]').forEach(el => el.addEventListener('dblclick', e => {
    e.stopPropagation();
    const w = el.dataset.wname, box = document.createElement('input');
    box.className = 'wname-edit'; box.value = wallName(w); box.maxLength = 30; box.spellcheck = false;
    let done = false;
    const finish = keep => {
      if (done) return; done = true;
      if (keep) {
        const v = box.value.trim().replace(/\s+/g, ' ');
        ui.wallNames = { ...(ui.wallNames || {}) };
        if (!v || v === WALL_NAMES[w]) delete ui.wallNames[w]; else ui.wallNames[w] = v;  // empty: back to the default
        saveWalls();
      }
      box.remove();  // first: renderRoom waits while a name box has the focus
      renderRoom();
    };
    box.addEventListener('keydown', k => { k.stopPropagation(); if (k.key === 'Enter') finish(true); if (k.key === 'Escape') finish(false); });
    box.addEventListener('blur', () => finish(true));
    ['mousedown', 'click', 'dblclick'].forEach(t => box.addEventListener(t, x => x.stopPropagation()));
    el.replaceWith(box); box.focus(); box.select();
  }));
  room.querySelectorAll('[data-group]').forEach(el => el.addEventListener('pointerdown', e => cardDrag(e, el)));
  room.querySelector('[data-voicetoggle]').onclick = () => { ui.voice = !ui.voice; if (!ui.voice) voice?.pause(); save(); renderRoom(); };
  wireSess(room.querySelector('.rtabs'), renderRoom);
  room.querySelectorAll('[data-rtab]').forEach(b => b.onclick = () => { ui.roomTab = b.dataset.rtab; roomPick = null; save(); renderRoom(); });
  room.querySelectorAll('[data-ttab]').forEach(b => b.onclick = () => { ui.taskTab = b.dataset.ttab; roomPick = null; save(); renderRoom(); });
  room.querySelectorAll('[data-new]').forEach(b => {
    b.addEventListener('pointerdown', e => e.stopPropagation());  // not a card drag
    b.addEventListener('dblclick', e => e.stopPropagation());
    b.addEventListener('click', e => { e.stopPropagation(); const a = agents.find(x => x.id === b.dataset.new); if (a) newSession(a, b); });
  });
  // ⧉ Pop out on the Favorites row: the hivey app opens its ⭐ Favorites bar window
  room.querySelectorAll('[data-favout]').forEach(b => {
    b.addEventListener('pointerdown', e => e.stopPropagation());  // not a drag of the room
    b.addEventListener('dblclick', e => e.stopPropagation());
    b.addEventListener('click', e => { e.stopPropagation(); window.parent.postMessage({ hivey: 'favs-out', tasks: ui.view === 'tasks' }, '*'); });
  });
  room.querySelectorAll('[data-fav]').forEach(b => {
    b.addEventListener('pointerdown', e => e.stopPropagation());  // not a card drag
    b.addEventListener('dblclick', e => e.stopPropagation());
    b.addEventListener('click', e => { e.stopPropagation(); const a = agents.find(x => x.id === b.dataset.fav); if (a) toggleFav(a); });
  });
  room.querySelectorAll('[data-pick]').forEach(b => {
    b.onclick = e => {
      e.stopPropagation();
      if (cardDragged) { cardDragged = false; return; }
      if (e.detail > 1) return;  // the 2nd click of a double-click: the room was redrawn under it, leave it to dblclick
      roomClicked = { id: b.dataset.pick, t: Date.now() };
      roomPick = roomPick === b.dataset.pick ? null : b.dataset.pick; renderRoom();
    };
    // The first click redrew the room, so the card under the pointer now may be a neighbour: open the one
    // the first click was on.
    b.ondblclick = e => {
      e.stopPropagation();
      const id = roomClicked && Date.now() - roomClicked.t < 800 ? roomClicked.id : b.dataset.pick;
      roomClicked = null;
      const a = agents.find(x => x.id === id); if (a) act(a, 'focus');
    };
    b.oncontextmenu = e => { e.preventDefault(); const a = agents.find(x => x.id === b.dataset.pick); if (a) openDrawer(a); };
  });
  room.querySelector('.scene').onclick = e => { if (cardDragged) return; if (roomDragged) { roomDragged = false; return; } if (!e.target.closest('.stage:not(.empty), .whead') && roomPick) { roomPick = null; renderRoom(); } };
  const stage = room.querySelector('.stage[data-id]');
  if (stage) wireRoomStage(stage);
}
function wireRoomStage(el) {
  const a = agents.find(x => x.id === el.dataset.id);
  if (!a) return;
  el.querySelector('[data-goal]')?.addEventListener('input', e => { autoGoal = e.target.value; });
  el.querySelector('[data-wallsel]')?.addEventListener('change', e => {
    const k = baseName(a), w = e.target.value;
    ui.walls = { ...(ui.walls || {}) };
    if (w === 'auto') delete ui.walls[k]; else ui.walls[k] = w;
    if (ui.spots?.[k]) { ui.spots = { ...ui.spots }; delete ui.spots[k]; saveSpots(); }  // a dragged spot on the old wall goes
    saveWalls(); renderRoom();
  });
  el.addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('[data-open]')) return act(a, 'focus');  // the agent's picture opens its terminal
    const d = e.target.closest('button[data-say]');
    if (d) return d.dataset.say === 'change' ? openChat(a) : decide(a, d.dataset.say === 'approve', d);
    if (e.target.closest('button[data-chat]')) return openChat(a);
    if (e.target.closest('button[data-term]')) return act(a, 'terminal');
    if (e.target.closest('button[data-voice]')) return sayIt(a, true);
    if (e.target.closest('[data-wallsel]')) return;
    if (e.target.closest('[data-auto-open]')) { autoOpen = a.id; autoGoal = ''; return renderRoom(); }
    if (e.target.closest('[data-auto-cancel]')) { autoOpen = null; return renderRoom(); }
    const hb = e.target.closest('button[data-hrs]');
    if (hb) { autoHours = +hb.dataset.hrs; autoGoal = el.querySelector('[data-goal]')?.value || ''; return renderRoom(); }
    const go = e.target.closest('[data-auto-go]');
    if (go) {
      go.disabled = true; go.textContent = 'Starting…';
      return fleetCall(a, 'auto-start', { hours: autoHours, goal: el.querySelector('[data-goal]')?.value || '' }).then(j => {
        toast(`${a.name}: ${j.message}`);
        if (j.ok) { autoOpen = null; autoGoal = ''; fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)); }
        else { go.disabled = false; go.textContent = '▶ Start'; }
      });
    }
    const sb = e.target.closest('[data-auto-stop]');
    if (sb) {
      if (!sb.classList.contains('arm')) { sb.classList.add('arm'); sb.textContent = 'Stop? click again'; setTimeout(() => { sb.classList.remove('arm'); sb.textContent = '⏹ Stop'; }, 3000); return; }
      sb.disabled = true;
      return fleetCall(a, 'auto-stop').then(j => toast(`${a.name}: ${j.message}`));
    }
    const jl = e.target.closest('button[data-job]');
    if (jl) return openJob(jl.dataset.job);
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const k = b.dataset.act;
    if (k === 'info') return toggleDrawer(a);
    if (k === 'focus' || k === 'compact') return act(a, k);
    armed(b, a, k);
  });
}

// ---------------------------------------------------------------- drawer
// ⌘+ / ⌘- / ⌘0: the text size of ⓘ Details in the hivey app (its own window, beside a chat, over the page), with
// the chat's steps, remembered. In a browser the keys keep zooming the whole page.
const DETAILS_ZOOM_KEY = 'hv-fleet-details-zoom', DETAILS_ZOOMS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
let detailsZoom = 1;
function setDetailsZoom(z) {
  detailsZoom = DETAILS_ZOOMS.includes(z) ? z : 1;
  document.documentElement.style.setProperty('--details-zoom', detailsZoom);
}
setDetailsZoom(Number(localStorage.getItem(DETAILS_ZOOM_KEY)));
function detailsZoomKey(e) {  // true when the key was a text size key for an open Details panel
  if (!(e.metaKey || e.ctrlKey) || e.altKey || !(DETAILS_ONLY || EMBED) || !$('#drawer').classList.contains('open')) return false;
  const d = { '=': 1, '+': 1, '-': -1, '_': -1, '0': 0 }[e.key];
  if (d === undefined) return false;
  e.preventDefault();
  const i = DETAILS_ZOOMS.indexOf(detailsZoom) + d;
  setDetailsZoom(d ? DETAILS_ZOOMS[Math.max(0, Math.min(DETAILS_ZOOMS.length - 1, i))] : 1);
  localStorage.setItem(DETAILS_ZOOM_KEY, detailsZoom);
  return true;
}
// ⓘ Details opens the side panel; pressing it again for the same agent closes it
function toggleDrawer(a) {
  if (DETAILS_ONLY) return;
  // beside the chat: the app opens the agent's chat with its details next to it (only agents that have one)
  if (detailsMode === 'chat' && !a.superapp && openInApp(a, true)) return;
  // its own window: the hivey app opens (or moves) a details window for this agent, anywhere on the screen
  if (detailsMode === 'window' && EMBED) { window.parent.postMessage({ hivey: 'open-details', id: a.id }, '*'); return; }
  if ($('#drawer').classList.contains('open') && selected === a.id) return closeDrawer();
  openDrawer(a);
}
function dockDrawer() {  // docked: the views make room for the panel instead of lying under it
  const on = !DETAILS_ONLY && detailsMode !== 'overlay' && $('#drawer').classList.contains('open');
  if (document.body.classList.contains('dock-details') === on) return;
  document.body.classList.toggle('dock-details', on);
  window.dispatchEvent(new Event('resize'));
}
function openDrawer(a, force = false) {
  if (!force && wikiView && wikiView.id === a.id && $('#drawer').classList.contains('open')) return;  // reading a wiki page: leave it
  wikiView = null;
  selected = a.id;
  const s = a.summary || {}, S = st(a.status);
  $('#drawer').innerHTML = `<div class="dbar"><button class="dclose" data-close title="Close the details (Esc)">✕ Close</button></div>
    <div style="display:flex;gap:12px;align-items:center"><div class="avatar" style="--hue1:hsl(${hue(a.space)} 70% 62%);--hue2:hsl(${hue(a.space)} 55% 32%)">${esc(a.emoji)}</div>
    <div><h3>${esc(a.name)}</h3><div class="meta">${S.emoji} ${S.label} · ${esc(a.role)} · ${esc(a.cli)}${a.model ? ' · ' + esc(model(a.model)) : ''}</div></div></div>
    <div class="say" style="margin:14px 0;padding:10px 12px;border-radius:12px;background:var(--panel2)">${esc(s.bubble)}</div>
    ${s.needs_you ? `<div class="need" style="padding:8px 10px;border-radius:10px;background:rgba(251,113,133,.12);border:1px solid rgba(251,113,133,.35)">✋ ${esc(s.needs_you)}</div>` : ''}
    <div class="gauge">${ring(a.context_pct, 64)}<div><b>${a.context ? a.context_pct + '% context' : 'no session log'}</b>
      <div class="meta">${a.context ? `${ktok(a.context)} of ${ktok(a.window)} tokens` : 'context is read from Claude Code session logs'}</div>
      <div style="margin-top:4px">${adviceBadge(a) || '<span class="badge">👍 keep</span>'} <span class="meta">${esc(s.advice_why)}</span></div></div></div>
    ${drawerExtras(a)}
    <dl>
      ${a.hv_session && a.hv_session !== 'default' ? `<dt>hivey session</dt><dd>${esc(a.hv_session)}</dd>` : ''}
      <dt>Current job</dt><dd>📌 ${esc(s.job)}</dd>
      ${(a.jobs || []).length ? `<dt>Jobs</dt><dd>${jobRows(a)}</dd>` : ''}
      ${(s.done || []).length ? `<dt>Achieved</dt><dd>${s.done.map(d => '✓ ' + esc(d)).join('<br>')}</dd>` : ''}
      ${s.next ? `<dt>Next</dt><dd>→ ${esc(s.next)}</dd>` : ''}
      ${a.about ? `<dt>About</dt><dd>${esc(a.about)}</dd>` : ''}
      ${a.wiki ? `<dt>📚 Wiki</dt><dd class="wiki">
        <div class="wiki-head"><a href="#" data-wiki="" title="Read its index here">${esc(a.wiki.short)}</a> <span class="meta">${a.wiki.pages} pages${a.wiki.vault ? '' : ' · not an Obsidian vault yet'}</span></div>
        ${(a.wiki.recent || []).length ? `<div class="meta wiki-sub">Newest pages and reports</div>` + a.wiki.recent.map(r => `<a href="#" class="wiki-page" data-wiki="${esc(r.path)}" title="${esc(r.path)}: read it here">
          <span class="wt">${/report|daily|brief|merged\.md$/i.test(r.path) ? '📊' : '📄'} ${esc(r.title)}</span><span class="meta">${esc(r.folder || '')}${r.folder ? ' · ' : ''}${ago(r.at)}</span></a>`).join('') : ''}
        ${(a.wiki.log || []).length ? `<div class="meta wiki-sub">Latest log entries</div>` + a.wiki.log.map(l => `<div class="wiki-log"><span class="meta">${esc(l.date)}</span> ${esc(l.what)}</div>`).join('') : ''}
      </dd>` : ''}
      ${a.team?.length ? `<dt>Swarm team</dt><dd>${a.team.map(m => `${st(m.status).emoji} ${esc(m.name)} <span class="meta">${esc(m.role)}</span>`).join('<br>')}</dd>` : ''}
      ${a.last_prompt ? `<dt>Your last prompt</dt><dd>${esc(a.last_prompt)}</dd>` : ''}
      ${a.recap ? `<dt>Session recap</dt><dd>${esc(a.recap)}</dd>` : ''}
      ${a.tools?.length ? `<dt>Recent tools</dt><dd class="meta">${a.tools.map(esc).join('<br>')}</dd>` : ''}
      <dt>Last active</dt><dd>${ago(a.last_activity) || '–'}${a.session_started ? ` · session since ${new Date(a.session_started).toLocaleString()}` : ''}</dd>
      <dt>Where</dt><dd>${esc(a.space_label)} · pane ${esc(a.pane)} · ${esc(a.cwd)}</dd>
      ${a.log ? `<dt>Session log</dt><dd class="meta">${esc(a.log)}</dd>` : ''}
      <dt>Summary</dt><dd class="meta">by ${esc(s.by || '?')} · ${ago(a.summarized_at)}</dd>
    </dl>
    <div class="meta" style="margin-bottom:6px">Terminal (bottom of the screen at the last refresh)</div>
    <pre>${esc(a.screen)}</pre>`;
  $('#drawer').classList.add('open');
  $('#drawer [data-close]').onclick = closeDetails;
  dockDrawer();
  const el = $('#drawer');
  el.dataset.id = a.id;
  wireDrawer(a);
  fleet.markSelected();
}
function wireDrawer(a) {
  $('#drawer').querySelectorAll('[data-wiki]').forEach(l => l.onclick = e => { e.preventDefault(); e.stopPropagation(); readWiki(a, l.dataset.wiki); });
  $('#drawer').querySelectorAll('button[data-job]').forEach(b => b.onclick = e => { e.stopPropagation(); openJob(b.dataset.job); });
  $('#drawer').querySelectorAll('button[data-act]').forEach(b => b.onclick = e => {
    e.stopPropagation();
    if (b.disabled) return;
    const k = b.dataset.act;
    if (k === 'focus' || k === 'compact') return act(a, k);
    if (k === 'info') return closeDrawer();
    armed(b, a, k);
  });
}
function closeDrawer() { wikiView = null; $('#drawer').classList.remove('open'); selected = null; fleet.markSelected(); dockDrawer(); }
// ✕ Close: the panel on this page; the hivey app's Details beside a chat (the app hides it) or in its own
// window (the app closes that window when the page goes to /hv-close-details)
function closeDetails() {
  if (!DETAILS_ONLY) return closeDrawer();
  if (window.parent !== window) return window.parent.postMessage({ hivey: 'close-details' }, '*');
  window.close();
  setTimeout(() => { location.href = '/hv-close-details'; }, 80);
}
// the panel's few actions: Open, Compact and Clear live on the agent's chat and card, not here
function drawerExtras(a) {
  const x = [];
  if (a.claude_md?.over && !a.asleep) x.push(`<button data-act="clean-claude-md" data-confirm="Click again: Opus rewrites it, then the agent restarts" title="Opus rewrites its CLAUDE.md to about 30k chars (rules, paths, checks and status kept; original backed up), then the agent exits and resumes its conversation in its terminal (click twice)">🧽 Clean CLAUDE.md</button>`);
  if (a.superapp && EMBED) x.push(`<button data-act="delete-chat" data-confirm="Click again to delete this chat" title="Delete this chat from the hivey app, and from Agents and Tasks (click twice)">🗑 Delete</button>`);
  return x.length ? `<div class="actions">${x.join('')}</div>` : '';
}

// ---------------------------------------------------------------- 📚 wiki reader
// A wiki page opens here in ⓘ Details, rendered (Obsidian-style callouts, [[links]], tables), so you stay
// in the hivey app; ↗ Obsidian is one click away. Links to other pages of the wiki open here too.
let wikiView = null;  // { id, path, back: [paths] }
async function readWiki(a, path, push = true) {
  const el = $('#drawer'), prev = wikiView?.id === a.id ? wikiView : null;
  const back = prev ? (push ? [...prev.back, prev.path] : prev.back) : [];
  let j;
  try { j = await fleetCall(a, 'wiki-read', { path }); } catch (e) { j = { ok: false, message: String(e) }; }
  if (!j.ok) return toast(`📚 ${j.message}`);
  const m = j.message;
  wikiView = { id: a.id, path: m.path, back, dir: m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/') + 1) : '' };
  el.innerHTML = `<div class="dbar"><button data-wback title="${back.length ? 'The page before' : 'Back to its details'}">← ${back.length ? 'Back' : 'Details'}</button>
      <span class="wcrumb" title="${esc(m.wiki)}/${esc(m.path)}">📚 ${esc(m.wiki)} / ${esc(m.path)}</span>
      <button data-wobs title="Open this page in Obsidian">↗ Obsidian</button><button class="dclose" data-close title="Close the details (Esc)">✕ Close</button></div>
    <article class="md">${mdToHtml(m.text)}</article>`;
  el.classList.add('open'); el.scrollTop = 0; dockDrawer();
  el.querySelector('[data-close]').onclick = closeDetails;
  el.querySelector('[data-wback]').onclick = () => {
    if (!wikiView.back.length) { wikiView = null; return openDrawer(a, true); }
    const p = wikiView.back.pop(); readWiki(a, p, false);
  };
  el.querySelector('[data-wobs]').onclick = async () => { const r = await fleetCall(a, 'wiki', { path: wikiView.path }); toast(`📚 ${r.message}`); };
  el.querySelectorAll('.md a[data-wlink]').forEach(l => l.onclick = e => { e.preventDefault(); readWiki(a, l.dataset.wlink); });
}
// Markdown to HTML for wiki pages (escaped first: nothing in a page runs). Frontmatter, headings, lists,
// task boxes, quotes and > [!type] callouts, fenced code, tables, rules, links, [[wikilinks]], **bold**, *italic*, `code`.
function mdToHtml(src) {
  let text = String(src || '').replace(/\r\n?/g, '\n');
  let front = '';
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) { front = fm[1]; text = text.slice(fm[0].length); }
  const inline = t => {
    const codes = [];
    t = esc(t).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
    t = t.replace(/!\[\[([^\]]+)\]\]/g, '<span class="meta">🖼 $1</span>')
      .replace(/\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, n, h, l) => `<a href="#" data-wlink="[[${n.trim()}]]">${l || n.trim()}</a>`)
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '<span class="meta">🖼 $1</span>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, l, u) => /^https?:/i.test(u) ? `<a href="${u}" target="_blank" rel="noopener">${l}</a>`
        : /\.md(#.*)?$/i.test(u) ? `<a href="#" data-wlink="${(wikiView?.dir || '') + decodeURIComponent(u.replace(/#.*$/, ''))}">${l}</a>` : l)
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>').replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~([^~]+)~~/g, '<s>$1</s>').replace(/==([^=]+)==/g, '<mark>$1</mark>');
    return t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`).replace(/&amp;(#?\w+);/g, '&$1;');
  };
  const lines = text.split('\n'), out = [];
  let i = 0;
  const isTable = k => /^\s*\|.*\|\s*$/.test(lines[k] || '') && /^\s*\|?\s*:?-{2,}/.test(lines[k + 1] || '');
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (/^\s*```/.test(l)) {
      const body = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++; out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`); continue;
    }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (isTable(i)) {
      const head = cells(lines[i]); i += 2; const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<div class="tw"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(l)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      const c = body[0]?.match(/^\[!(\w+)\][+-]?\s*(.*)$/);
      if (c) {
        const kind = c[1].toLowerCase(), icon = { tip: '💡', note: '📝', info: 'ℹ️', warning: '⚠️', danger: '⛔', example: '🧪', quote: '❝', success: '✅', question: '❓', abstract: '📋', summary: '📋', important: '❗', caution: '⚠️', bug: '🐞', failure: '❌' }[kind] || '📌';
        out.push(`<div class="callout ${esc(kind)}"><div class="ct">${icon} ${inline(c[2] || kind[0].toUpperCase() + kind.slice(1))}</div>${mdToHtml(body.slice(1).join('\n'))}</div>`);
      } else out.push(`<blockquote>${mdToHtml(body.join('\n'))}</blockquote>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l), items = [];
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const it = lines[i++];
        const mm = it.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (mm) items.push({ d: mm[1].length, t: mm[3] }); else items[items.length - 1].t += ' ' + it.trim();
      }
      const base = Math.min(...items.map(x => x.d));
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(x => {
        const box = x.t.match(/^\[([ xX])\]\s+(.*)$/);
        return `<li${x.d > base ? ' class="sub"' : ''}>${box ? `<span class="box">${box[1].trim() ? '☑' : '☐'}</span> ${inline(box[2])}` : inline(x.t)}</li>`;
      }).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*>|\s*([-*+]|\d+[.)])\s+)/.test(lines[i]) && !isTable(i)) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  const tags = front.match(/^tags:\s*(.*)$/m)?.[1];
  return (front ? `<div class="front meta">${esc(front.split('\n').filter(x => /^(type|status|updated|created|date|source|tags):/i.test(x)).join(' · ') || (tags ? 'tags: ' + tags : ''))}</div>` : '') + out.join('\n');
}

// ?details=<id>: the page is just this agent's details, redrawn at each update (keeping your scroll)
function renderDetailsOnly() {
  document.body.classList.add('details-only');
  const desks = detailsRoot ? agents.filter(x => x.wiki?.short === detailsRoot) : agents;
  const a = desks.find(x => x.id === DETAILS_ONLY) || desks.find(x => x.pane === DETAILS_ONLY)
    || (detailsRoot && desks[0]);
  const el = $('#drawer');
  if (!a) { el.classList.add('open'); el.innerHTML = '<div class="meta" style="padding:20px">No details for this agent yet (the fleet updates every few seconds).</div>'; return; }
  if (detailsWiki) { const p = detailsWiki; detailsWiki = ''; return readWiki(a, p); }  // cleared first: the next update keeps the page
  if (el.contains(document.activeElement) && document.activeElement !== document.body) return;  // you are using a control
  const top = el.scrollTop;
  openDrawer(a);
  el.scrollTop = top;
}

// ---------------------------------------------------------------- the 3D fleet
const fleet = (() => {
  const host = $('#fleet'), labels = $('#labels');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch (e) { return { ok: false, build() {}, markSelected() {}, resize() {}, fit() {}, flash() {}, setSpace() {} }; }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  host.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const envMap = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(renderer), 0.04).texture;
  // comic mode: three-tone cel shading + ink outlines (OutlineEffect = inverted hulls in the shader)
  const outline = new OutlineEffect(renderer, { defaultThickness: 0.0045, defaultColor: [0.09, 0.07, 0.08], defaultAlpha: 1 });
  const grad = new THREE.DataTexture(new Uint8Array([90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
  grad.minFilter = grad.magFilter = THREE.NearestFilter; grad.needsUpdate = true;
  const toonCache = new Map();
  const NO_LINE = { visible: false };
  function toonOf(m) {
    if (!m.isMeshStandardMaterial) return m;
    let t = toonCache.get(m);
    if (!t) {
      t = new THREE.MeshToonMaterial({ color: m.color, map: m.map, emissive: m.emissive, emissiveIntensity: m.emissiveIntensity, gradientMap: grad,
        transparent: m.transparent, opacity: m.opacity, side: m.side, depthWrite: m.depthWrite });
      t.userData.outlineParameters = m.userData.outlineParameters || (m.transparent ? NO_LINE : undefined);
      toonCache.set(m, t);
    }
    return t;
  }
  function applyStyle(root) {
    scene.environment = ui.toon ? null : envMap;
    hemi.intensity = ui.toon ? 1.3 : 0.35;
    sun.intensity = ui.toon ? 1.8 : 2.0;
    renderer.toneMapping = ui.toon ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.82;
    if (!ui.toon) return;
    root.traverse(o => { if (o.isMesh && o.material) o.material = toonOf(o.material); });
  }
  const cam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 500);
  const target = new THREE.Vector3();
  const camDir = new THREE.Vector3(0.36, 0.82, 1.3).normalize();
  let zoom = 1, bounds = { w: 20, d: 20, cx: 0, cz: 0 };
  const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x3a2f28, 0.45); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xdfe9ff, 2.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);

  // shared geometries and materials
  const G = {
    box: new THREE.BoxGeometry(1, 1, 1), body: new THREE.CapsuleGeometry(0.34, 0.42, 6, 14), head: new THREE.SphereGeometry(0.36, 22, 16),
    visor: new THREE.SphereGeometry(0.37, 22, 12, -Math.PI * 0.42, Math.PI * 0.84, Math.PI * 0.3, Math.PI * 0.32),
    eye: new THREE.SphereGeometry(0.055, 10, 8), arm: new THREE.CapsuleGeometry(0.07, 0.34, 4, 8), ant: new THREE.CylinderGeometry(0.018, 0.018, 0.3, 6),
    tip: new THREE.SphereGeometry(0.06, 10, 8), wing: new THREE.CircleGeometry(0.32, 20), stripe: new THREE.TorusGeometry(0.345, 0.045, 8, 26),
    plane: new THREE.PlaneGeometry(1, 1), cyl: new THREE.CylinderGeometry(0.05, 0.05, 1, 8), seat: new THREE.CylinderGeometry(0.34, 0.34, 0.08, 18),
    hit: new THREE.BoxGeometry(2.4, 2.4, 2.4), ring: new THREE.RingGeometry(0.5, 0.62, 30),
    mug: new THREE.CylinderGeometry(0.08, 0.07, 0.17, 12), pot: new THREE.CylinderGeometry(0.11, 0.09, 0.18, 10), leaf: new THREE.IcosahedronGeometry(0.2, 0),
  };
  const M = {
    floor: new THREE.MeshStandardMaterial({ color: 0x0b0e15, roughness: 1 }),
    wood: new THREE.MeshStandardMaterial({ color: 0xa47a52, roughness: 0.65 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1d2433, roughness: 0.5, metalness: 0.3 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x8a94a6, roughness: 0.35, metalness: 0.7 }),
    visor: new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.15, metalness: 0.6 }),
    stripe: new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.6 }),
    wing: new THREE.MeshStandardMaterial({ color: 0xdff3ff, transparent: true, opacity: 0.45, side: THREE.DoubleSide, roughness: 0.1 }),
    hit: new THREE.MeshBasicMaterial({ visible: false }),
    wall: new THREE.MeshStandardMaterial({ color: 0x6f8fb0, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.12, depthWrite: false }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x3f9d5a, flatShading: true }),
  };
  const statusMat = {}, bodyMat = {}, rugMat = {};
  const matFor = (cache, key, make) => cache[key] || (cache[key] = make());
  const eyeMat = s => matFor(statusMat, s, () => new THREE.MeshStandardMaterial({ color: st(s).color, emissive: st(s).color, emissiveIntensity: s === 'idle' ? 0.25 : 1.4 }));
  const bodyMatFor = h => matFor(bodyMat, h, () => new THREE.MeshStandardMaterial({ color: new THREE.Color(`hsl(${h}, 72%, 58%)`), roughness: 0.4, metalness: 0.1 }));
  const rugMatFor = h => matFor(rugMat, h, () => { const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(`hsl(${h}, 45%, 16%)`), roughness: 0.35, metalness: 0.5, transparent: true, opacity: 0.85 }); m.userData.outlineParameters = NO_LINE; return m; });
  const accentMat = {};
  const accentFor = h => matFor(accentMat, h, () => new THREE.MeshStandardMaterial({ color: `hsl(${h},70%,55%)`, emissive: `hsl(${h},85%,55%)`, emissiveIntensity: 1.25, toneMapped: false }));

  // one animated "code" texture shared by every working agent's hologram screen
  const codeCanvas = document.createElement('canvas');
  codeCanvas.width = 256; codeCanvas.height = 160;
  const cg = codeCanvas.getContext('2d');
  const codeTex = new THREE.CanvasTexture(codeCanvas);
  codeTex.colorSpace = THREE.SRGBColorSpace;
  const codeLines = Array.from({ length: 14 }, () => [Math.random() * 30, 40 + Math.random() * 160, Math.random()]);
  let codeScroll = 0;
  function drawCode() {
    cg.fillStyle = 'rgba(6,18,32,0.92)'; cg.fillRect(0, 0, 256, 160);
    cg.strokeStyle = 'rgba(56,189,248,.8)'; cg.lineWidth = 3; cg.strokeRect(1.5, 1.5, 253, 157);
    codeScroll = (codeScroll + 1) % 11;
    codeLines.forEach(([x, w, c], i) => {
      const y = 12 + i * 11 - codeScroll;
      if (y < 6 || y > 152) return;
      cg.fillStyle = c < 0.33 ? '#38bdf8' : c < 0.66 ? '#a5f3fc' : '#f5b83d';
      cg.fillRect(10 + x, y, w, 5);
    });
    codeTex.needsUpdate = true;
  }
  drawCode();
  const holoMat = new THREE.MeshBasicMaterial({ map: codeTex, transparent: true, opacity: 0.6, side: THREE.DoubleSide, toneMapped: false, depthWrite: false });
  const lidMats = {};
  const lidMat = s => matFor(lidMats, s, () => new THREE.MeshStandardMaterial({ color: 0x2a3344, emissive: st(s).color, emissiveIntensity: s === 'idle' ? 0.05 : 0.55, roughness: 0.4 }));
  function signTexture(text, color) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = color; g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 76px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 70);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  const signs = {
    blocked: new THREE.SpriteMaterial({ map: signTexture('!', '#f43f5e'), depthTest: false }),
    done: new THREE.SpriteMaterial({ map: signTexture('✓', '#22c55e'), depthTest: false }),
    idle: new THREE.SpriteMaterial({ map: signTexture('z', '#475569'), depthTest: false, opacity: 0.8, transparent: true }),
  };

  function mesh(geo, mat, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, shadow = true) {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz);
    m.castShadow = shadow; m.receiveShadow = true; return m;
  }
  const ship = createShip({ mesh, hue, st, space: ui.space });
  scene.background = ship.background; // the ship floats in deep space
  [M.wall, M.floor, M.hit, holoMat].forEach(m => m.userData.outlineParameters = NO_LINE);
  Object.values(signs).forEach(m => m.userData.outlineParameters = NO_LINE);
  // HD: glow on LEDs, screens and stars (bloom), then tone mapping
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, cam));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.4, 0.96);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());


  function makeDesk(a, x, z) {
    const h = hue(a.space), g = new THREE.Group();
    g.position.set(x, 0, z);
    const station = ship.makeStation(g, a, h, holoMat);
    const b = ship.makeRobot(h, a.status, false, a.name);
    b.bot.position.set(0, b.hover ? 0.2 : 0.02, -0.9);
    if (b.glb) b.bot.position.set(0, b.seated ? 0.36 : 0, b.seated ? -1.05 : -0.85);
    if (b.hover) station.chair.visible = false;
    g.add(b.bot);
    // coordinator: its swarm team stands beside the desk
    const team = [];
    (a.team || []).slice(0, 6).forEach((m, i) => {
      const t = ship.makeRobot(h, m.status, true, a.name + '/' + m.name);
      t.bot.position.set(1.35 + (i % 2) * 0.45, 0, -0.75 + Math.floor(i / 2) * 0.5);
      t.bot.rotation.y = -0.5; t.bot.position.y += t.hover ? 0.25 : 0.05;
      g.add(t.bot); team.push({ ...t, status: m.status, ph: Math.random() * 6 });
    });
    // status things: hologram for working, a sign above everyone else
    let holo = null, sign = null;
    if (a.status === 'working') {
      holo = station.screen;
    } else if (signs[a.status]) {
      sign = new THREE.Sprite(signs[a.status]); sign.position.set(0.85, 2.05, -0.9); sign.scale.setScalar(a.status === 'blocked' ? 0.55 : 0.4);
      sign.renderOrder = 5; g.add(sign);
    }
    const ring = mesh(G.ring, new THREE.MeshBasicMaterial({ color: 0xf5b83d, transparent: true, opacity: 0, side: THREE.DoubleSide }), 0, 0.02, -0.85, 1.4, 1.4, 1.4, false);
    ring.rotation.x = -Math.PI / 2; g.add(ring);
    const hit = mesh(G.hit, M.hit, 0, 1.1, -0.4, 1, 1, 1, false); hit.userData.id = a.id; g.add(hit);
    if (a.status === 'idle') { b.head.rotation.x = 0.08; b.arms.forEach(p => { p.rotation.x = -0.3; }); } // powered down: head bowed
    if (a.status === 'done') { b.arms.forEach((p, i) => { p.rotation.x = -1.35; p.rotation.z = (i ? -1 : 1) * 0.9; }); } // arms folded
    if (a.status === 'blocked' && b.arms[1]) { b.arms[1].rotation.x = -2.9; b.arms[1].rotation.z = 0.3; }
    return { g, bot: b, holo, sign, team, ring, hit, a, ph: Math.random() * 6, anchor: new THREE.Vector3(x, 2.5, z - 0.9) };
  }



  let world = new THREE.Group(), desks = [], rooms = [], tags = new Map(), roomTags = [], ordered = [];
  scene.add(world);
  const floor = mesh(new THREE.PlaneGeometry(1, 1), M.floor, 0, -0.01, 0, 1, 1, 1, false);
  floor.rotation.x = -Math.PI / 2; scene.add(floor);
  const grid = new THREE.GridHelper(1, 1, 0x1f2838, 0x1a2230); scene.add(grid);

  function addTag(a, d) {
    const el = document.createElement('div');
    el.className = `tag ${a.status} ${a.status === 'blocked' || a.status === 'working' ? 'hot' : ''}`;
    const s = a.summary || {};
    el.innerHTML = `<div class="bubble">${esc(s.needs_you && a.status === 'blocked' ? '✋ ' + s.needs_you : s.bubble || s.job || '…')}</div>
      <div class="plate"><span class="dot" style="background:${st(a.status).color}"></span><b>${esc(a.name)}</b>${a.team?.length ? ` 👥${a.team.length}` : ''} ${a.context ? ring(a.context_pct, 14) + a.context_pct + '%' : ''}</div>`;
    labels.appendChild(el);
    tags.set(a.id, { el, d, prio: ({ blocked: 0, working: 1, done: 2, idle: 3 }[a.status] ?? 4) - (a.summary?.needs_you ? 0.5 : 0) });
  }
  // one spaceship (rooms, bridge, hull) for one hivey session's agents, built into grp around its origin
  function buildShip(list, grp, style) {
    // the CEO's space gets the captain's bridge; everyone else gets team rooms
    const isCeo = a => /^ceo$/i.test(a.space || '');
    const ceo = list.filter(isCeo);
    list = list.filter(a => !isCeo(a));
    // rooms = spaces, most urgent first; desks in rows of 3 inside each room
    const order = { blocked: 0, working: 1, done: 2, idle: 3 };
    const bySpace = new Map();
    list.forEach(a => { if (!bySpace.has(a.workspace)) bySpace.set(a.workspace, []); bySpace.get(a.workspace).push(a); });
    const spaces = [...bySpace.values()].sort((x, y) => Math.min(...x.map(a => order[a.status] ?? 9)) - Math.min(...y.map(a => order[a.status] ?? 9)) || y.length - x.length);
    const DX = 4.2, DZ = 4.4, PAD = 1.2, GAP = 1.6;
    const sizes = spaces.map(s => { const cols = Math.min(3, s.length), rows = Math.ceil(s.length / 3), wide = s.some(a => a.team?.length);
      return { s, cols, rows, w: cols * DX + PAD * 2 + (wide ? 1.2 : 0), d: rows * DZ + PAD * 2 }; });
    const area = sizes.reduce((t, r) => t + (r.w + GAP) * (r.d + GAP), 0);
    const maxW = Math.max(Math.sqrt(area) * 1.5, ...sizes.map(r => r.w));
    let x = 0, z = 0, rowD = 0, W = 0;
    sizes.forEach(r => {
      if (x > 0 && x + r.w > maxW) { x = 0; z += rowD + GAP; rowD = 0; }
      r.x = x; r.z = z; x += r.w + GAP; rowD = Math.max(rowD, r.d); W = Math.max(W, x - GAP);
    });
    const D = z + rowD;
    const ox = -W / 2, oz = -D / 2;
    sizes.forEach(r => {
      const h = hue(r.s[0].space), rx = ox + r.x, rz = oz + r.z;
      const rug = mesh(G.plane, rugMatFor(h), rx + r.w / 2, 0.006, rz + r.d / 2, r.w - 0.3, r.d - 0.3, 1, false);
      rug.rotation.x = -Math.PI / 2; grp.add(rug);
      grp.add(mesh(G.box, M.wall, rx + r.w / 2, 0.5, rz + 0.06, r.w, 1.0, 0.06, false), mesh(G.box, M.wall, rx + 0.06, 0.5, rz + r.d / 2, 0.06, 1.0, r.d, false));
      ship.pod(grp, rx + r.w - 0.6, rz + 0.6);
      grp.add(mesh(G.box, accentFor(h), rx + r.w / 2, 1.02, rz + 0.06, r.w, 0.05, 0.1, false), mesh(G.box, accentFor(h), rx + 0.06, 1.02, rz + r.d / 2, 0.1, 0.05, r.d, false));
      r.s.sort((a, b) => (b.team?.length || 0) - (a.team?.length || 0) || (order[a.status] ?? 9) - (order[b.status] ?? 9));
      r.s.forEach((a, i) => {
        const d = makeDesk(a, rx + PAD + DX / 2 + (i % 3) * DX, rz + PAD + 1.6 + Math.floor(i / 3) * DZ);
        grp.add(d.g); desks.push(d); addTag(a, d);
      });
      const rl = document.createElement('div');
      rl.className = 'room-label'; rl.textContent = `${r.s[0].emoji} ${r.s[0].space}`;
      labels.appendChild(rl); roomTags.push({ el: rl, p: new THREE.Vector3(rx + 0.3, 0.9, rz + r.d + 0.2) });
    });
    const e = ship.decorate(grp, Math.max(W, 8), Math.max(D, 8), style);
    const br = ship.bridge(grp, e);
    ceo.sort((a, b) => (a.role === 'session') - (b.role === 'session') || (order[a.status] ?? 9) - (order[b.status] ?? 9));
    ceo.slice(0, br.slots.length).forEach((a, i) => {
      const slot = br.slots[i], d = makeDesk(a, slot.x, slot.z);
      if (slot.captain) { d.g.scale.setScalar(1.18); d.anchor.y *= 1.18; }
      grp.add(d.g); desks.push(d); addTag(a, d);
    });
    if (ceo.length) {
      const bl = document.createElement('div');
      bl.className = 'room-label'; bl.textContent = `${ceo[0]?.emoji || '👔'} ceo · captain's bridge`;
      labels.appendChild(bl); roomTags.push({ el: bl, p: br.label });
    }
    e.maxX = Math.max(e.maxX, br.bounds.maxX);
    return e;
  }
  // one spaceship per hivey session, flying in a column (the default session first, stopped ones dark and empty)
  // free what the old scene used and the new one does not (shapes, materials, textures stay on the GPU
  // otherwise: every rebuild leaked ~10 MB until the page froze)
  function release(prev, next) {
    const keep = new Set([scene.background, scene.environment]);
    const texturesOf = m => Object.values(m).filter(v => v && v.isTexture);
    next.traverse(o => {
      if (o.geometry) keep.add(o.geometry);
      if (o.skeleton) keep.add(o.skeleton);
      [].concat(o.material || []).forEach(m => { keep.add(m); texturesOf(m).forEach(t => keep.add(t)); });
    });
    prev.traverse(o => {
      if (o.geometry && !keep.has(o.geometry)) o.geometry.dispose();
      if (o.skeleton && !keep.has(o.skeleton)) o.skeleton.dispose();  // each robot's bone texture
      [].concat(o.material || []).forEach(m => {
        if (keep.has(m)) return;
        texturesOf(m).forEach(t => { if (!keep.has(t)) t.dispose(); });
        m.dispose();
      });
    });
  }
  function build(list, sessions) {
    // rebuild only when something drawn changed (searching, polling and view switches call this often)
    const sig = JSON.stringify([list.map(a => [a.id, a.status, a.name, a.space, a.context_pct, a.asleep, a.summary?.bubble,
      a.summary?.needs_you, a.summary?.advice, (a.team || []).map(m => m.status)]), sessions, ui.toon, ui.ships]);
    if (sig === build.sig && world.children.length) return;
    build.sig = sig;
    const prev = world;
    scene.remove(world); world = new THREE.Group(); scene.add(world);
    ship.reset();
    desks = []; labels.innerHTML = ''; tags = new Map(); roomTags = [];
    sessions = sessions?.length ? sessions : [{ name: 'default', running: true, default: true }];
    const known = new Set(sessions.map(s => s.name));
    const fleet = sessions.map(s => ({ s, list: list.filter(a => (a.hv_session || 'default') === s.name || (s.default && !known.has(a.hv_session || 'default'))) }));
    const e = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    let zCur = 0;
    const others = sessions.filter(s => !s.default).map(s => s.name).sort();
    fleet.forEach(({ s, list }) => {
      const grp = new THREE.Group(); world.add(grp);
      const d0 = desks.length, r0 = roomTags.length;
      // the default session flies the classic frigate; the others, in name order, each get their own design
      const v = s.default ? 0 : 1 + others.indexOf(s.name);
      const se = buildShip(list, grp, { v, name: s.name, running: s.running !== false });
      const off = new THREE.Vector3(-(se.minX + se.maxX) / 2, 0, zCur - se.minZ);
      const placed = ui.ships?.[s.name];  // where you dragged this ship last time
      if (placed && isFinite(placed.x) && isFinite(placed.z)) off.set(placed.x, 0, placed.z);
      grp.position.copy(off);
      desks.slice(d0).forEach(d => d.anchor.add(off));
      roomTags.slice(r0).forEach(t => t.p.add(off));
      if (se.plate) {  // the name painted on the hull is the ship's handle: click for its menu, drag to move it
        const n = list.length, el = document.createElement('div');
        el.className = 'ship-label' + (s.running ? '' : ' stopped');
        el.innerHTML = `<span class="cap">${s.running ? '🚀' : '💤'} ${s.running ? `${n} agent${n === 1 ? '' : 's'}` : `stopped${n ? ` · ${n} asleep` : ''}`}</span>`;
        el.title = s.running ? `hivey session "${s.name}": open or stop it` : `hivey session "${s.name}" is stopped: start it`;
        el.onclick = e => { e.stopPropagation(); if (!el.dataset.dragged) shipMenu(el, s, n); };
        // drag the name tag to move the ship anywhere in space (saved in this browser)
        const crew = desks.slice(d0), marks = roomTags.slice(r0);
        el.addEventListener('pointerdown', e => {
          if (e.button !== 0) return;
          e.stopPropagation(); e.preventDefault();
          const start = worldAt(e), base = grp.position.clone(), sx = e.clientX, sy = e.clientY;
          let moved = false;
          const mv = ev => {
            if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
            if (!moved) { moved = true; closeShipMenu(); el.classList.add('dragging'); }
            const np = base.clone().add(worldAt(ev).sub(start)); np.y = 0;
            const d = np.clone().sub(grp.position);
            grp.position.copy(np);
            crew.forEach(k => k.anchor.add(d)); marks.forEach(t => t.p.add(d)); shipTag.p.add(d); shipTag.p2.add(d);
            dirty = true;
          };
          const up = () => {
            removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
            el.classList.remove('dragging');
            if (!moved) return;
            ui.ships = { ...(ui.ships || {}), [s.name]: { x: +grp.position.x.toFixed(2), z: +grp.position.z.toFixed(2) } }; saveShips();
            el.dataset.dragged = '1'; setTimeout(() => delete el.dataset.dragged, 0);
          };
          addEventListener('pointermove', mv); addEventListener('pointerup', up);
        });
        labels.appendChild(el);
        const pc = new THREE.Vector3(off.x + se.plate.x, se.plate.y, off.z + se.plate.z);
        const shipTag = { el, p: pc, p2: pc.clone().add(new THREE.Vector3(se.plate.w / 2, 0, 0)) };
        roomTags.push(shipTag);
      }
      e.minX = Math.min(e.minX, off.x + se.minX); e.maxX = Math.max(e.maxX, off.x + se.maxX);
      e.minZ = Math.min(e.minZ, off.z + se.minZ); e.maxZ = Math.max(e.maxZ, off.z + se.maxZ);
      zCur += se.maxZ - se.minZ + 30;  // room for the next ship's tower so it does not hide this one's name
    })
    // measure each label once (bubble and plate), for the overlap pass in placeLabels
    tags.forEach(t => {
      const b = t.el.querySelector('.bubble'), pl = t.el.querySelector('.plate');
      t.el.style.display = 'flex';
      t.bw = b.offsetWidth; t.bh = b.offsetHeight + 4; t.pw = pl.offsetWidth; t.ph = pl.offsetHeight;
    });
    ordered = [...tags.values()].sort((x, y) => x.prio - y.prio);
    bounds = { w: e.maxX - e.minX, d: e.maxZ - e.minZ, cx: (e.minX + e.maxX) / 2, cz: (e.minZ + e.maxZ) / 2 };
    const big = Math.max(bounds.w, bounds.d) * 3 + 40;
    floor.visible = false;
    grid.visible = false;
    const span = Math.max(bounds.w, bounds.d) * 0.62;
    sun.position.set(bounds.cx + span * 0.55, span * 1.1 + 10, bounds.cz + span * 0.75); sun.target.position.set(bounds.cx, 0, bounds.cz);
    Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: span * 4 + 40 });
    sun.shadow.camera.updateProjectionMatrix();
    applyStyle(world);
    markSelected();
    release(prev, world);
    if (!build.done) { fit(); build.done = true; }
    dirty = true;
  }

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    renderer.setSize(w, h);
    composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h);
    const aspect = w / Math.max(1, h);
    const half = 10 / zoom;
    cam.left = -half * aspect; cam.right = half * aspect; cam.top = half; cam.bottom = -half;
    cam.updateProjectionMatrix();
    dirty = true;
  }
  function placeCam() {
    cam.position.copy(target).addScaledVector(camDir, 120);
    cam.lookAt(target);
    dirty = true;
  }
  // fit = project the fleet's corners into the camera's view and frame them with a margin
  function fit() {
    target.set(bounds.cx, 0, bounds.cz);
    placeCam(); cam.updateMatrixWorld();
    const inv = cam.matrixWorldInverse, p = new THREE.Vector3();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [-bounds.w / 2, bounds.w / 2]) for (const z of [-bounds.d / 2, bounds.d / 2]) for (const y of [0, 3.6]) {
      p.set(bounds.cx + x, y, bounds.cz + z).applyMatrix4(inv);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    const aspect = host.clientWidth / Math.max(1, host.clientHeight);
    const halfH = Math.max((y1 - y0) / 2, (x1 - x0) / 2 / aspect) * 1.08 + 0.6;
    zoom = THREE.MathUtils.clamp(10 / halfH, 0.06, 3.5);
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    target.addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2);
    resize(); placeCam();
  }

  // input: drag to pan, wheel to zoom at the cursor, click to open, right-click for details
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let drag = null, hovered = null, dirty = true;
  const canvas = renderer.domElement;
  function pick(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    const hit = ray.intersectObjects(desks.map(d => d.hit), false)[0];
    return hit ? desks.find(d => d.hit === hit.object) : null;
  }
  function worldAt(e) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    const p = new THREE.Vector3();
    ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p);
    return p;
  }
  canvas.addEventListener('pointerdown', e => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, p: worldAt(e), moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', e => {
    if (drag) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) { drag.moved = true; canvas.classList.add('drag'); }
      if (drag.moved) { const p = worldAt(e); target.sub(p.sub(drag.p)); placeCam(); }
      return;
    }
    const d = pick(e);
    setHover(d, e);
  });
  canvas.addEventListener('pointerup', e => {
    canvas.classList.remove('drag');
    if (drag && !drag.moved) { const d = pick(e); if (d) act(d.a, 'focus'); }
    drag = null;
  });
  canvas.addEventListener('pointerleave', () => setHover(null));
  canvas.addEventListener('contextmenu', e => { e.preventDefault(); const d = pick(e); if (d) openDrawer(d.a); });
  canvas.addEventListener('dblclick', e => { const d = pick(e); if (!d) { const p = worldAt(e); target.copy(p); zoom = Math.min(3, zoom * 1.8); resize(); placeCam(); } });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const before = worldAt(e);
    zoom = THREE.MathUtils.clamp(zoom * Math.exp(-e.deltaY * 0.0015), 0.06, 3.5);
    resize(); placeCam();
    const after = worldAt(e);
    target.add(before.sub(after)); placeCam();
  }, { passive: false });
  function setHover(d, e) {
    const tip = $('#tip');
    if (hovered && hovered !== d) { hovered.ring.material.opacity = selected === hovered.a.id ? 0.9 : 0; tags.get(hovered.a.id)?.el.classList.remove('hover'); }
    hovered = d;
    canvas.style.cursor = d ? 'pointer' : 'grab';
    if (!d) { tip.style.display = 'none'; dirty = true; return; }
    d.ring.material.opacity = 0.9;
    const a = d.a, s = a.summary || {};
    tip.innerHTML = `<h4>${esc(a.emoji)} ${esc(a.name)}</h4><div class="meta">${st(a.status).emoji} ${st(a.status).label} · ${esc(a.cli)}${a.model ? ' · ' + esc(model(a.model)) : ''} · ${ago(a.last_activity)}</div>
      <div style="margin:7px 0">📌 <b>${esc(s.job)}</b></div><div>${esc(s.bubble)}</div>
      ${s.needs_you ? `<div class="need" style="margin-top:6px;color:#fecdd3">✋ ${esc(s.needs_you)}</div>` : ''}
      ${(s.done || []).length ? `<div style="margin-top:6px;color:#c7d0de">${s.done.map(x => '✓ ' + esc(x)).join('<br>')}</div>` : ''}
      <div class="ctx">🧠 ${a.context ? `${a.context_pct}% of ${ktok(a.window)}` : 'no session log'} ${adviceBadge(a)}</div>
      <div class="hint">click: open in hivey · right-click: details</div>`;
    tip.style.display = 'block';
    const x = Math.min(e.clientX + 16, innerWidth - 360), y = Math.min(e.clientY + 16, innerHeight - tip.offsetHeight - 10);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
    tags.get(a.id)?.el.classList.add('hover');
    dirty = true;
    if (!REDUCED) placeLabels();
  }
  // click feedback: a gold ring bursts out, a cyan beam flashes and a light pulses at the agent (1.4 s)
  const flashes = [];
  const beamGeo = new THREE.CylinderGeometry(0.55, 0.55, 7, 28, 1, true);
  const glowMat = color => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  function flash(id) {
    const d = desks.find(x => x.a.id === id);
    if (!d) return;
    const g = new THREE.Group();
    d.g.getWorldPosition(g.position).add(new THREE.Vector3(0, 0, -0.9 * d.g.scale.x));
    const ring = mesh(G.ring, glowMat('#ffd36a'), 0, 0.06, 0, 1, 1, 1, false); ring.rotation.x = -Math.PI / 2;
    const ring2 = mesh(G.ring, glowMat('#7fe8ff'), 0, 0.07, 0, 1, 1, 1, false); ring2.rotation.x = -Math.PI / 2;
    const beam = mesh(beamGeo, glowMat('#7fe8ff'), 0, 3.5, 0, 1, 1, 1, false);
    const light = new THREE.PointLight('#9fe8ff', 0, 9, 1.4); light.position.y = 2.2;
    g.add(ring, ring2, beam, light); world.add(g);
    flashes.push({ g, ring, ring2, beam, light, t0: performance.now() });
    tags.get(id)?.el.classList.add('hover');
    setTimeout(() => tags.get(id)?.el.classList.remove('hover'), 1600);
    dirty = true;
  }
  function stepFlashes(now) {
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i], p = Math.min(1, (now - f.t0) / 1400), fade = 1 - p;
      const blink = 0.55 + 0.45 * Math.sin(p * Math.PI * 10); // three quick blinks
      f.ring.scale.setScalar(1 + p * 5); f.ring.material.opacity = fade;
      f.ring2.scale.setScalar(1 + Math.max(0, p - 0.15) * 5); f.ring2.material.opacity = p > 0.15 ? fade * 0.8 : 0;
      f.beam.material.opacity = 0.55 * fade * blink; f.beam.scale.set(1 - p * 0.5, 1, 1 - p * 0.5);
      f.light.intensity = 40 * fade * blink;
      if (p >= 1) { world.remove(f.g); [f.ring, f.ring2, f.beam].forEach(m => m.material.dispose()); flashes.splice(i, 1); }
    }
  }
  function markSelected() {
    desks.forEach(d => { d.ring.material.opacity = d.a.id === selected ? 0.9 : 0; tags.get(d.a.id)?.el.classList.toggle('sel', d.a.id === selected); });
    dirty = true;
  }

  // labels follow their agents; level of detail by zoom so hundreds stay readable
  const v = new THREE.Vector3();
  function placeLabels() {
    const w = host.clientWidth, h = host.clientHeight;
    const px = zoom * h / 20; // pixels per world unit
    labels.className = px < 7 ? 'lod-tiny' : '';
    // most urgent first; a label that would cover one already placed drops its bubble, then its plate
    const placed = [];
    const hits = (x0, y0, x1, y1) => placed.some(r => x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]);
    const first = ordered.filter(t => t.d.a.id === selected || t.el.classList.contains('hover'));
    for (const t of [...first, ...ordered.filter(t => !first.includes(t))]) {
      const { el, d } = t;
      v.copy(d.anchor).project(cam);
      const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h;
      if (x < -200 || x > w + 200 || y < -100 || y > h + 300) { el.style.display = 'none'; continue; }
      const forced = first.includes(t);
      const pw = t.pw / 2, bw = Math.max(t.bw, t.pw) / 2;
      let mode = 'full';
      if (!forced && (labels.className === 'lod-tiny' || hits(x - bw, y - t.ph - t.bh, x + bw, y))) mode = hits(x - pw, y - t.ph, x + pw, y) ? 'none' : 'plate';
      if (mode === 'none' && d.a.status === 'blocked') mode = 'plate';
      el.style.display = mode === 'none' ? 'none' : 'flex';
      el.classList.toggle('nobubble', mode === 'plate');
      if (mode === 'none') continue;
      placed.push(mode === 'full' ? [x - bw, y - t.ph - t.bh, x + bw, y] : [x - pw, y - t.ph, x + pw, y]);
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
    roomTags.forEach(({ el, p, p2 }) => {
      v.copy(p).project(cam);
      const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * h;
      if (p2) {  // the hull name's click area: as wide as the painted name at this zoom
        v.copy(p2).project(cam);
        const half = Math.hypot((v.x + 1) / 2 * w - x, (1 - v.y) / 2 * h - y);
        el.style.width = `${Math.max(40, half * 2)}px`; el.style.height = `${Math.max(14, half * 0.32)}px`;
        el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      } else el.style.transform = `translate(${x}px, ${y}px)`;
    });
  }
  // the hover class keeps a bubble visible while zoomed out
  const style = document.createElement('style');
  style.textContent = '.tag.nobubble .bubble{display:none}.tag.hover .bubble,.tag.sel .bubble{display:block!important}.tag.hover,.tag.sel{display:flex!important;z-index:2}';
  document.head.appendChild(style);

  // animation: only working agents (and their team) move; a waiting agent waves; the rest stand still
  let last = 0, lastCode = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    if (document.hidden || ui.view !== 'fleet') return;
    const busy = flashes.length > 0 || (!REDUCED && desks.some(d => d.a.status === 'working' || d.a.status === 'blocked' || d.team.some(m => m.status === 'working')));
    const moving = busy || (!REDUCED && ship.thrusting());
    const dt = Math.min(0.1, (t - (frame.prev || t)) / 1000); frame.prev = t;
    if (!moving && !dirty) return;
    if (moving && t - last < (busy ? 33 : 66)) return; // ~30 fps is plenty (15 when only engines burn)
    last = t;
    const s = t / 1000;
    if (moving) {
      ship.planets().forEach(pl => { pl.rotation.y = s * 0.4; });
      ship.thrust(s);
      if (t - lastCode > 110) { drawCode(); lastCode = t; }
      for (const d of desks) {
        const b = d.bot, ph = d.ph;
        if (b.tick) { b.tick(dt, s); d.team.forEach(m => m.tick?.(dt, s)); if (d.holo) d.holo.position.y = 2.15 + Math.sin(s * 2 + ph) * 0.04; continue; }
        if (d.a.status === 'working') {
          b.body.position.y = Math.sin(s * 7 + ph) * 0.025;
          b.arms[0].rotation.x = -1.15 + Math.sin(s * 16 + ph) * 0.28;
          b.arms[1].rotation.x = -1.15 + Math.sin(s * 16 + ph + Math.PI) * 0.28;
          b.head.rotation.y = Math.sin(s * 1.4 + ph) * 0.3;
          b.head.rotation.x = -0.08 + Math.sin(s * 2.1 + ph) * 0.06;
          if (b.scan) b.scan.position.x = Math.sin(s * 3.2 + ph) * 0.13;
          if (b.hover) b.bot.position.y = 0.2 + Math.sin(s * 2.4 + ph) * 0.05;
          b.wings.forEach((w, i) => w.rotation.y = (i ? -1 : 1) * (0.25 + Math.sin(s * 38 + ph) * 0.35));
          if (d.holo) d.holo.position.y = 1.95 + Math.sin(s * 2 + ph) * 0.05;
        } else if (d.a.status === 'blocked') {
          b.arms[1].rotation.z = 0.3 + Math.sin(s * 6 + ph) * 0.35;
          b.body.position.y = Math.abs(Math.sin(s * 3 + ph)) * 0.06;
          if (d.sign) d.sign.scale.setScalar(0.5 + Math.sin(s * 5) * 0.07);
        }
        for (const m of d.team) {
          if (m.status !== 'working') continue;
          m.body.position.y = Math.abs(Math.sin(s * 5 + m.ph)) * 0.18;
          m.wings.forEach((w, i) => w.rotation.y = (i ? -1 : 1) * (0.25 + Math.sin(s * 40 + m.ph) * 0.4));
        }
      }
    }
    if (flashes.length) stepFlashes(performance.now());
    if (ui.toon) outline.render(scene, cam); else composer.render();
    placeLabels();
    dirty = false;
  }
  new ResizeObserver(() => { resize(); }).observe(host);
  resize(); placeCam();
  requestAnimationFrame(frame);
  // the 🌌 setting: show scene n (1..6) now, or a new random one
  function setSpace(want) {
    const old = scene.background;
    scene.background = ship.space(want);
    old?.dispose?.();
    dirty = true;
    return ship.spaceNo();
  }
  globalThis.__fleet = { memory: () => ({ ...renderer.info.memory, programs: renderer.info.programs?.length }), world: () => world };  // for debugging leaks
  return { ok: true, build, markSelected, resize, fit, flash, setSpace, ready: ship.load() };
})();

// ---------------------------------------------------------------- views, polling, keys
let lastGenerated = null, refreshing = false;
// Board, List and Dashboards each keep a backdrop of their own (the room pictures), picked top right
const PAGE_BG_VIEWS = ['board', 'dash'];
function showPageBg() {
  const pick = $('#bgpick'), on = PAGE_BG_VIEWS.includes(ui.view) && !DETAILS_ONLY;
  pick.hidden = !on;
  const theme = on ? (ui.pageThemes || {})[ui.view] || 'plain' : 'plain';
  document.body.classList.toggle('page-themed', on && theme !== 'plain');
  if (on && theme !== 'plain') $('#pagebg').style.backgroundImage = `url('${bgUrl(theme)}')`;
  if (on) {
    if (!pick.options.length) pick.innerHTML = `<option value="plain">⬛ Plain</option>` + ROOM_THEMES.filter(t => t[0] !== 'grid').map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
    pick.value = theme;
  }
}
$('#bgpick').onchange = e => {
  ui.pageThemes = { ...(ui.pageThemes || {}), [ui.view]: e.target.value }; save(); showPageBg();
  fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page_themes: { [ui.view]: e.target.value } }) }).catch(() => {});
};
function renderAll() {
  if (!data) return;
  // the same name in more than one hivey session: the named session's agent says which ("ceo · jose" next to
  // the default session's "ceo"); otherwise just the name, and its details card shows the session
  agents = (data.agents || []).filter(a => !deletedChats.has(a.id));
  const named = a => a.hv_session && a.hv_session !== 'default', sessionsOf = new Map();
  agents.forEach(a => { const k = baseName(a); sessionsOf.set(k, new Set([...(sessionsOf.get(k) || []), a.hv_session || 'default'])); });
  agents = agents.map(a => named(a) && sessionsOf.get(baseName(a)).size > 1 ? { ...a, name: `${a.name} · ${a.hv_session}` } : a);
  if (DETAILS_ONLY) return renderDetailsOnly();
  showPageBg();
  renderHeader();
  document.querySelectorAll('#views button').forEach(b => b.classList.toggle('on', b.dataset.v === ui.view));
  $('#fleet').style.display = ui.view === 'fleet' ? '' : 'none';
  $('#room').style.display = roomish() ? 'block' : 'none';
  renderSessBar();
  $('#board').style.display = ui.view === 'board' ? 'block' : 'none';
  showDash();
  showEvolve();
  if (ui.view === 'fleet') { fleet.build(agents.filter(a => visible(a) && a.role !== 'member'), data.sessions); fleet.resize(); }
  if (roomish()) renderRoom();
  if (ui.view === 'board') renderBoard();
  if (selected) { const a = agents.find(x => x.id === selected); if (a && $('#drawer').classList.contains('open')) openDrawer(a); }
}
// ---------------------------------------------------------------- the session picker (Agents, Tasks, Board)
// One dropdown: every hivey session with how many of its agents are active; picking one shows only its agents.
// "＋ New session…" asks for a name and starts it (a terminal opens on it).
let sessEdit = null;  // the name box: { mode: 'new' }, { mode: 'rename', name } or the delete check { mode: 'delete', name }
// a session's name on these pages: the one you gave it (✎ Rename, kept on the fleet server), else hivey's own
const sessLabel = name => ui.sessionLabels?.[name] || name;
const saveLabels = () => { save(); renderAll(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_labels: ui.sessionLabels || {} }) }).catch(() => {}); };
// pinned sessions (★ in the picker) also show as their own buttons beside it; kept on the fleet server for every window
const savePins = () => { save(); renderAll(); fetch('/hv-fleet-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned_sessions: ui.pinnedSessions || [] }) }).catch(() => {}); };
const sessList = () => data.sessions?.length ? data.sessions : [{ name: 'default', running: true, default: true }];
function sessPicker() {
  const list = sessList();
  if (ui.hvSession && !list.some(s => s.name === ui.hvSession)) ui.hvSession = '';
  const pins = (ui.pinnedSessions || []).filter(p => list.some(s => s.name === p));
  if (sessEdit?.mode === 'delete') return `<span class="newsess"><span class="ask">Delete session ${esc(sessLabel(sessEdit.name))}? It has no agents.</span><button data-mk class="danger">Delete</button><button data-cancel>×</button></span>`;
  if (sessEdit) return `<span class="newsess"><input maxlength="40" placeholder="${sessEdit.mode === 'new' ? 'New session name' : 'Name shown for ' + esc(sessEdit.name)}" value="${sessEdit.mode === 'rename' ? esc(sessLabel(sessEdit.name)) : ''}" spellcheck="false"><button data-mk>${sessEdit.mode === 'new' ? 'Create' : 'Rename'}</button><button data-cancel>×</button></span>`;
  const n = name => agents.filter(a => (name === null || sessOf(a) === name) && roomOf(a) === 'active').length;
  const pinBtns = pins.map(p => { const s = list.find(x => x.name === p);
    return `<button data-sesspin="${esc(p)}" class="sesspin${ui.hvSession === p ? ' on' : ''}${s.running ? '' : ' stopped'}" title="Show only session ${esc(sessLabel(p))}'s agents">${esc(sessLabel(p))} <b>${s.running ? n(p) : '–'}</b></button>`; }).join('');
  const cur = ui.hvSession, pinned = pins.includes(cur);
  // pinned sessions are their own buttons beside it and are listed in the dropdown too, marked ★
  return `${pinBtns}<select data-sesspick class="vt rtheme" title="Which hivey session's agents to show">
    <option value="">All sessions · ${n(null)}</option>
    ${list.map(s => `<option value="${esc(s.name)}" ${ui.hvSession === s.name ? ' selected' : ''}>${pins.includes(s.name) ? '★ ' : ''}${esc(sessLabel(s.name))} · ${s.running ? n(s.name) : 'stopped'}</option>`).join('')}
    ${cur ? `<option value="+pin">${pinned ? `☆ Unpin ${esc(sessLabel(cur))}` : `★ Pin ${esc(sessLabel(cur))} on top`}</option><option value="+rename">✎ Rename ${esc(sessLabel(cur))}…</option>` : ''}
    ${cur && cur !== 'default' && !agents.some(a => sessOf(a) === cur) ? `<option value="+delete">🗑 Delete ${esc(sessLabel(cur))}…</option>` : ''}
    <option value="+new">＋ New session…</option></select>`;
}
function wireSess(box, redraw) {
  const sel = box.querySelector('[data-sesspick]');
  if (sel) sel.onchange = () => {
    if (sel.value === '+pin') {
      const p = ui.pinnedSessions || [], c = ui.hvSession;
      ui.pinnedSessions = p.includes(c) ? p.filter(x => x !== c) : [...p, c];
      return savePins();
    }
    if (sel.value === '+delete') { sessEdit = { mode: 'delete', name: ui.hvSession }; return redraw(); }
    if (sel.value === '+new' || sel.value === '+rename') {
      sessEdit = sel.value === '+new' ? { mode: 'new' } : { mode: 'rename', name: ui.hvSession };
      redraw(); const i = box.querySelector('.newsess input'); i?.focus(); i?.select(); return;
    }
    ui.hvSession = sel.value; roomPick = null; save(); renderAll();
  };
  box.querySelectorAll('[data-sesspin]').forEach(b => b.onclick = () => {
    ui.hvSession = ui.hvSession === b.dataset.sesspin ? '' : b.dataset.sesspin; roomPick = null; save(); renderAll(); });
  const cancel = () => { sessEdit = null; redraw(); };
  if (sessEdit?.mode === 'delete') {
    const name = sessEdit.name;
    box.querySelector('[data-cancel]').onclick = cancel;
    box.querySelector('[data-mk]').onclick = async e => {
      e.target.disabled = true;
      toast(`Deleting session ${sessLabel(name)}…`);
      try {
        const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete-hv-session', session: name }) });
        const j = await r.json();
        toast(j.message || (j.ok ? `Session ${name} deleted` : `Could not delete session ${name}`));
        if (j.ok) {
          ui.hvSession = '';
          if (ui.sessionLabels?.[name]) { ui.sessionLabels = { ...ui.sessionLabels }; delete ui.sessionLabels[name]; saveLabels(); }
          if ((ui.pinnedSessions || []).includes(name)) { ui.pinnedSessions = ui.pinnedSessions.filter(x => x !== name); savePins(); }
          data.sessions = (data.sessions || []).filter(s => s.name !== name);
          save();
          fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)).catch(() => {});
        }
      } catch { toast('The fleet server did not answer'); }
      sessEdit = null; renderAll();
    };
    return;
  }
  const inp = box.querySelector('.newsess input');
  if (!inp) return;
  const make = async () => {
    if (sessEdit?.mode === 'rename') {
      const label = inp.value.trim().replace(/\s+/g, ' ').slice(0, 40), name = sessEdit.name;
      const taken = sessList().find(s => s.name !== name && (s.name.toLowerCase() === label.toLowerCase() || sessLabel(s.name).toLowerCase() === label.toLowerCase()));
      if (label && taken) return toast(`${label} is already the name of another session${taken.name !== label ? ` (${taken.name})` : ''}: pick another`);
      ui.sessionLabels = { ...(ui.sessionLabels || {}) };
      if (!label || label === name) delete ui.sessionLabels[name]; else ui.sessionLabels[name] = label;
      sessEdit = null; saveLabels();
      return toast(label && label !== name ? `Session ${name} now shows as ${label}` : `Session ${name} shows its own name again`);
    }
    const name = inp.value.trim().toLowerCase().replace(/\s+/g, '-');
    if (!/^[\w.-]{1,40}$/.test(name)) return toast('Use letters, numbers, - or _ for the name');
    if (sessList().some(s => s.name === name || sessLabel(s.name).toLowerCase() === name)) return toast(`A session is already called ${name}`);
    toast(`Starting session ${name}…`);
    try {
      const r = await fetch('/hv-fleet-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'new-hv-session', session: name }) });
      const j = await r.json();
      toast(j.message || (j.ok ? `Session ${name} started` : `Could not start session ${name}`));
      if (j.ok) { ui.hvSession = name; save(); cancel(); setTimeout(() => fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"quick":true}' }).then(() => setTimeout(poll, 2500)), 3000); }
    } catch { toast('The fleet server did not answer'); }
  };
  inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') make(); if (e.key === 'Escape') cancel(); };
  box.querySelector('[data-mk]').onclick = make;
  box.querySelector('[data-cancel]').onclick = cancel;
}
// Board and List have no tab row of their own: the picker sits alone above them (Agents and Tasks put it in theirs)
function renderSessBar() {
  const bar = $('#sessbar'), on = ui.view === 'board';
  bar.style.display = on ? '' : 'none';
  if (!on || bar.contains(document.activeElement)) return;
  bar.innerHTML = sessPicker();
  wireSess(bar, renderSessBar);
}
// 🔁 Self-improve: the hivey-evolve page in a frame; /hv-evolve starts its server when needed and redirects
function showEvolve() {
  const on = ui.view === 'evolve', frame = $('#evolveframe');
  document.body.classList.toggle('v-evolve', on);
  $('#evolve').style.display = on ? 'block' : 'none';
  if (!on) return;
  if (!frame.dataset.loaded) { frame.dataset.loaded = '1'; frame.src = '/hv-evolve'; }
  fitEvolve();
}
function fitEvolve() {
  const frame = $('#evolveframe');
  if (ui.view === 'evolve') frame.style.height = Math.max(420, innerHeight - frame.getBoundingClientRect().top - 8) + 'px';
}
addEventListener('resize', fitEvolve);
// 🖥 Dashboards: the dashboards your agents keep, listed on the left; the one you pick shows in a frame on the
// right. One list on the fleet server (fleet-settings.json), so every browser sees it; agents add theirs from
// the shell with `hivey agent-map dashboard add NAME URL` (hivey-dashboards skill). A dashboard with a login
// token opens through /hv-dashboard-open, which adds the token: the page itself never sees tokens.
let dashes = null, dashStatus = {}, dashForm = null, dashArm = false, dashAt = 0, dashBuilt = false, dashDefault = false;
// folders group the list by topic (saved on the server, so every browser sees them); which ones are closed is per browser
let dashFolders = [], dashNewFolder = false, dashRename = '', dashFolderArm = '', dashFind = '';
let dashClosed = new Set(); try { dashClosed = new Set(JSON.parse(localStorage.getItem('hv-fleet-dash-closed') || '[]')); } catch { }
const saveDashClosed = () => { try { localStorage.setItem('hv-fleet-dash-closed', JSON.stringify([...dashClosed])); } catch { } };
const setDashFolders = j => { if (Array.isArray(j.dashboard_folders)) dashFolders = j.dashboard_folders; };
function showDash() {
  const on = ui.view === 'dash';
  document.body.classList.toggle('v-dash', on);
  $('#dash').classList.toggle('on', on);
  if (!on) { $('#dash').classList.remove('max'); return; }
  renderDash();
  if (Date.now() - dashAt > 20000) loadDash();
}
async function loadDash() {  // the list may have changed from the terminal; then which ones answer
  dashAt = Date.now();
  try { const j = await post('/hv-fleet-settings', {}); if (Array.isArray(j.dashboards)) dashes = j.dashboards; setDashFolders(j); dashDefault = !!j.default_token; } catch { }
  renderDash();
  try {
    const r = await fetch('/hv-dashboard-status', { cache: 'no-store' });
    if (r.ok) { dashStatus = (await r.json()).status || {}; renderDash(); }
  } catch { }
}
async function saveDash(list, msg, select, deftoken, folders) {
  try {
    const body = { dashboards: list };
    if (deftoken) body.dashboard_token = deftoken;
    if (folders) body.dashboard_folders = folders;
    const j = await post('/hv-fleet-settings', body);
    dashDefault = !!j.default_token;
    if (!Array.isArray(j.dashboards)) throw new Error('old server');
    dashes = j.dashboards; setDashFolders(j); dashForm = null; dashArm = false;
    if (select === 'last' && dashes.length) select = dashes[dashes.length - 1].id;
    if (select !== undefined) { ui.dash = select; saveDashSel(); }
    if (msg) toast(msg);
    $('#dframe').dataset.src = '';  // the URL or token may have changed: load it again
    renderDash(); loadDash();
  } catch { toast('Could not save: the fleet server is not answering (or is too old: reload after hivey update)'); }
}
const saveDashSel = () => localStorage.setItem('hv-fleet-dash', ui.dash || '');
ui.dash = localStorage.getItem('hv-fleet-dash') || '';
function dashHost(u) { try { return new URL(u).host; } catch { return u; } }
const dashOpenUrl = d => d.login ? '/hv-dashboard-open?id=' + encodeURIComponent(d.id) : d.url;
function buildDash() {
  $('#dash').innerHTML = `<div class="dside"><div class="hd"><h2>🖥 Dashboards</h2><button class="addf" id="daddf" title="New folder: group dashboards by topic">+ Folder</button><button class="add" id="dadd" title="Add a dashboard">+ Add</button></div>
      <div class="dfind"><input type="search" id="dfind" placeholder="Search dashboards…" autocomplete="off"></div>
      <div class="dlist" id="dlist"></div>
      <div class="dfoot">Agents add theirs: <code>hivey agent-map dashboard add NAME URL</code>, or ask any agent “add this dashboard to the agent fleet”.</div></div>
    <div class="dmain"><div class="dbar" id="dbar"></div><div class="dview"><iframe id="dframe" title="Dashboard" referrerpolicy="no-referrer"></iframe><div class="dmsg" id="dmsg" hidden></div></div></div>`;
  const newDash = folder => { $('#dmsg').innerHTML = ''; dashForm = { name: '', url: '', agent: '', note: '', folder: folder || '', token: '', open: '' }; dashArm = false; renderDash(); $('#dmsg input')?.focus(); };
  $('#dadd').onclick = () => newDash('');
  $('#daddf').onclick = () => { dashNewFolder = true; dashRename = ''; renderDash(); $('#dnewf')?.focus(); };
  $('#dfind').oninput = e => { dashFind = e.target.value.trim().toLowerCase(); renderDash(); };
  const dl = $('#dlist');
  // folder name inputs (new / rename): Enter saves, Esc cancels, leaving the field saves
  dl.addEventListener('keydown', e => {
    if (!e.target.matches('input.fname')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { e.target.dataset.cancel = '1'; e.target.blur(); }
  });
  dl.addEventListener('focusout', e => {
    if (!e.target.matches('input.fname')) return;
    const v = e.target.value.trim().replace(/\s+/g, ' ').slice(0, 40), cancel = e.target.dataset.cancel, old = dashRename;
    dashNewFolder = false; dashRename = '';
    const exists = n => dashFolders.some(f => f.toLowerCase() === n.toLowerCase() && f.toLowerCase() !== old.toLowerCase());
    if (cancel || !v || v === old) return renderDash();
    if (exists(v)) { toast(`There is a folder named ${v} already`); return renderDash(); }
    if (!old) return saveDash(dashes || [], `Folder ${v} created: drag dashboards onto it`, undefined, '', [...dashFolders, v]);
    if (dashClosed.delete(old)) { dashClosed.add(v); saveDashClosed(); }
    saveDash((dashes || []).map(d => d.folder === old ? { ...d, folder: v } : d), `Renamed ${old} to ${v}`, undefined, '',
      dashFolders.map(f => f === old ? v : f));
  });
  // drag a dashboard onto a folder (or onto "No folder") to move it
  dl.addEventListener('dragstart', e => { const it = e.target.closest('.ditem'); if (!it) return; e.dataTransfer.setData('text/x-hv-dash', it.dataset.id); e.dataTransfer.effectAllowed = 'move'; dl.classList.add('dragging'); });
  dl.addEventListener('dragend', () => { dl.classList.remove('dragging'); dl.querySelectorAll('.drop').forEach(x => x.classList.remove('drop')); });
  dl.addEventListener('dragover', e => {
    const g = e.target.closest('.dgroup');
    if (!g || !e.dataTransfer.types.includes('text/x-hv-dash')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    dl.querySelectorAll('.drop').forEach(x => x !== g && x.classList.remove('drop')); g.classList.add('drop');
  });
  dl.addEventListener('dragleave', e => { const g = e.target.closest('.dgroup'); if (g && !g.contains(e.relatedTarget)) g.classList.remove('drop'); });
  dl.addEventListener('drop', e => {
    const g = e.target.closest('.dgroup'), id = e.dataTransfer.getData('text/x-hv-dash');
    if (!g || !id) return;
    e.preventDefault(); g.classList.remove('drop');
    moveDash(id, g.dataset.folder || '');
  });
  dl.onclick = e => {
    const act = e.target.closest('[data-act]'), head = e.target.closest('.dfh');
    if (act) {
      e.stopPropagation();
      const f = act.closest('.dgroup').dataset.folder;
      if (act.dataset.act === 'add') return newDash(f);
      if (act.dataset.act === 'ren') { dashRename = f; dashNewFolder = false; dashFolderArm = ''; renderDash(); const i = $('#dlist input.fname'); i?.focus(); i?.select(); return; }
      if (act.dataset.act === 'del') {
        if (dashFolderArm !== f) { dashFolderArm = f; renderDash(); return; }
        dashFolderArm = ''; dashClosed.delete(f); saveDashClosed();
        const n = (dashes || []).filter(d => d.folder === f).length;
        return saveDash((dashes || []).map(d => d.folder === f ? { ...d, folder: '' } : d),
          `Folder ${f} removed${n ? `; its ${n} dashboard${n > 1 ? 's are' : ' is'} now unfiled` : ''}`, undefined, '', dashFolders.filter(x => x !== f));
      }
    }
    if (head && !e.target.closest('input')) {
      const f = head.closest('.dgroup').dataset.folder;
      if (f && !dashFind) { dashClosed.has(f) ? dashClosed.delete(f) : dashClosed.add(f); saveDashClosed(); dashFolderArm = ''; renderDash(); }
      return;
    }
    const it = e.target.closest('.ditem');
    if (!it) return;
    ui.dash = it.dataset.id; saveDashSel(); dashForm = null; dashArm = false; renderDash();
    const d = (dashes || []).find(x => x.id === it.dataset.id);
    if (d && d.open === 'tab') openTab(dashOpenUrl(d));
  };
  dashBuilt = true;
  $('#dash').classList.toggle('fold', localStorage.getItem('hv-fleet-dash-fold') === '1');
}
// the frame fills the window below the header; the list can fold away; ⛶ covers the whole window (Esc leaves)
function fitDash() {
  const box = $('#dash');
  if (ui.view !== 'dash' || !box || box.classList.contains('max')) return;
  box.style.height = Math.max(360, innerHeight - (box.getBoundingClientRect().top + scrollY)) + 'px';
}
addEventListener('resize', fitDash);
function foldDash(on) { $('#dash').classList.toggle('fold', on); localStorage.setItem('hv-fleet-dash-fold', on ? '1' : '0'); renderDash(); }
function maxDash(on) { $('#dash').classList.toggle('max', on); if (!on) fitDash(); renderDash(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#dash')?.classList.contains('max')) maxDash(false); });
function moveDash(id, folder) {
  const d = (dashes || []).find(x => x.id === id);
  if (!d || (d.folder || '') === folder) return;
  if (folder && dashClosed.delete(folder)) saveDashClosed();
  saveDash(dashes.map(x => x.id === id ? { ...x, folder } : x), folder ? `Moved ${d.name} to ${folder}` : `${d.name} is out of its folder`);
}
function dashFormHtml(f) {
  // Login: on by default; your default dashboard token (one EnvSave key that opens all your dashboards) or a token for this one
  const use = f.uselogin !== undefined ? f.uselogin : f.id ? !!f.login : true;
  const mode = f.mode || (f.login && f.login !== 'default' ? 'own' : 'default');
  const saved = f.id && f.login && f.login !== 'default';
  return `<form class="dform" id="dform"><h3>${f.id ? 'Edit ' + esc(f.name) : 'Add a dashboard'}</h3>
    <label>Name</label><input type="text" name="name" value="${esc(f.name)}" placeholder="Trading dashboard" required>
    <label>URL</label><input type="url" name="url" value="${esc(f.url)}" placeholder="https://…" required>
    <label>Agent</label><input type="text" name="agent" value="${esc(f.agent)}" placeholder="the agent that keeps it (optional)">
    <label>Note</label><input type="text" name="note" value="${esc(f.note)}" placeholder="what it shows (optional)">
    <label>Folder</label><input type="text" name="folder" value="${esc(f.folder || '')}" list="dfolders" maxlength="40" placeholder="a topic folder (optional): pick one or type a new one">
    <datalist id="dfolders">${dashFolders.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <label>Open</label><span class="chk" style="grid-column:auto;flex-wrap:wrap;gap:12px" title="A new tab is quicker for sites that refuse to be shown inside other pages (claude.ai artifacts, many logins)">
      <label class="chk" style="grid-column:auto"><input type="radio" name="open" value="" ${f.open !== 'tab' ? 'checked' : ''}> inside this page</label>
      <label class="chk" style="grid-column:auto"><input type="radio" name="open" value="tab" ${f.open === 'tab' ? 'checked' : ''}> in a new tab</label></span>
    <label>Login</label><span class="chk" style="grid-column:auto;flex-wrap:wrap;gap:12px">
      <label class="chk" style="grid-column:auto" title="Untick for a dashboard that opens without a token"><input type="checkbox" name="uselogin" ${use ? 'checked' : ''}> login token</label>
      ${use ? `<label class="chk" style="grid-column:auto"><input type="radio" name="mode" value="default" ${mode === 'default' ? 'checked' : ''}> my dashboard token</label>
      <label class="chk" style="grid-column:auto"><input type="radio" name="mode" value="own" ${mode === 'own' ? 'checked' : ''}> a token for this one</label>` : ''}</span>
    ${use && mode === 'default' ? `<label>Your token</label><input type="password" name="deftoken" value="${esc(f.deftoken || '')}" autocomplete="off"
      placeholder="${dashDefault ? 'saved: leave empty to keep it, or type a new EnvSave key es_…' : 'EnvSave key es_… (saved once, used by all your dashboards)'}" ${dashDefault ? '' : 'required'}>` : ''}
    ${use && mode === 'own' ? `<label>Token</label><input type="password" name="token" value="${esc(f.token || '')}" autocomplete="off"
      placeholder="${saved ? 'token saved: leave empty to keep it' : 'an EnvSave key es_… or the token'}" ${saved ? '' : 'required'}>
    <label>Parameter</label><input type="text" name="token_param" value="${esc(f.token_param || '')}" placeholder="token (the URL parameter the dashboard reads)">` : ''}
    <div class="hint">Opening the dashboard adds the token to its URL (<code>?token=…</code>), so a dashboard with token login logs you in by
      itself. ${dashDefault ? 'Your dashboard token is saved; ' : ''}tokens stay on this Mac and are never shown again. Agents build this login into
      the dashboards they make (hivey-dashboards skill).</div>
    <div class="btns"><button class="primary" type="submit">${f.id ? 'Save' : 'Add dashboard'}</button><button type="button" id="dcancel">Cancel</button></div></form>`;
}
function renderDash() {
  if (ui.view !== 'dash') return;
  if (!dashBuilt) buildDash();
  requestAnimationFrame(fitDash);
  const folded = $('#dash').classList.contains('fold'), maxed = $('#dash').classList.contains('max');
  const sideBtns = `<button class="ic" id="dfold" title="${folded || maxed ? 'Show the dashboard list' : 'Hide the list: the dashboard gets the full width'}">${folded || maxed ? '☰' : '⟨'}</button>`;
  const list = dashes || [];
  if (!list.find(d => d.id === ui.dash) && list.length) ui.dash = list[0].id;
  const cur = list.find(d => d.id === ui.dash);
  // the list on the left, grouped in folders (left alone while a folder name is being typed)
  const dl = $('#dlist');
  const item = d => {
      const s = dashStatus[d.id], cls = !s ? '' : !s.ok ? 'down' : s.elsewhere || s.frame === false ? 'warn' : 'up';
      const tip = !s ? 'checking…' : !s.ok ? `not answering: ${s.error || s.code}` : s.elsewhere ? `sends you to ${s.elsewhere} (a login wall?)`
        : s.frame === false ? 'opens only in a new tab' : `up · ${s.code} · ${s.ms} ms`;
      let origin = ''; try { origin = new URL(d.url).origin; } catch { }
      return `<div class="ditem ${d.id === ui.dash && !(dashForm && !dashForm.id) ? 'sel' : ''}" draggable="true" data-id="${esc(d.id)}" title="${esc((d.note || d.url) + (d.open === 'tab' ? ' · click: opens in a new tab' : '') + ' · drag onto a folder to move it')}">
        <div class="fav">${origin ? `<img src="${esc(origin)}/favicon.ico" alt="" onerror="this.replaceWith('🖥')">` : '🖥'}</div>
        <div class="tx"><div class="nm"><span class="dot ${cls}" title="${esc(tip)}"></span>${esc(d.name)}${d.login ? ' <span title="opens with its login token">🔑</span>' : ''}${d.open === 'tab' ? ' <span title="opens in a new tab">↗</span>' : ''}</div>
        <div class="host">${esc(d.agent ? '🤖 ' + d.agent + ' · ' : '')}${esc(dashHost(d.url))}</div></div></div>`;
  };
  const typing = dl.contains(document.activeElement) && document.activeElement.matches('input.fname');
  if (!typing) {
    $('#dfind').parentElement.hidden = list.length < 6 && !dashFind;
    const hit = d => !dashFind || [d.name, d.url, d.agent, d.note, d.folder].some(v => (v || '').toLowerCase().includes(dashFind));
    const known = new Set(dashFolders);
    const inFolder = f => list.filter(d => (f ? d.folder === f : !d.folder || !known.has(d.folder)) && hit(d));
    const nameInput = v => `<input class="fname" type="text" maxlength="40" value="${esc(v)}" placeholder="Folder name, e.g. Trading">`;
    const groups = dashFolders.map(f => {
      const items = inFolder(f), open = !!dashFind || !dashClosed.has(f), arm = dashFolderArm === f;
      if (dashFind && !items.length && !f.toLowerCase().includes(dashFind)) return '';
      return `<div class="dgroup ${open ? 'open' : ''}" data-folder="${esc(f)}">
        <div class="dfh" title="${open ? 'Close' : 'Open'} the folder · drop a dashboard here to move it in">
          <span class="car">${open ? '▾' : '▸'}</span><span class="fi">📁</span>
          ${dashRename === f ? nameInput(f) : `<span class="fn">${esc(f)}</span><span class="n">${list.filter(d => d.folder === f).length}</span>
          <span class="acts"><button data-act="add" title="Add a dashboard to ${esc(f)}">＋</button><button data-act="ren" title="Rename the folder">✎</button><button data-act="del" class="${arm ? 'arm' : ''}" title="Remove the folder (its dashboards stay, unfiled)">${arm ? 'Remove?' : '✕'}</button></span>`}</div>
        ${open ? `<div class="dfb">${items.map(item).join('') || '<div class="dempty">Empty: drag dashboards here, or ＋ to add one</div>'}</div>` : ''}</div>`;
    }).join('');
    const loose = inFolder('');
    dl.innerHTML = dashes === null ? '<div class="meta" style="padding:8px">loading…</div>'
      : !list.length && !dashFolders.length && !dashNewFolder ? '<div class="meta" style="padding:8px">No dashboards yet. Press <b>+ Add</b>.</div>'
      : (dashNewFolder ? `<div class="dgroup new"><div class="dfh"><span class="car">▾</span><span class="fi">📁</span>${nameInput('')}</div></div>` : '')
        + groups
        + (dashFolders.length ? (loose.length || !dashFind ? `<div class="dgroup loose" data-folder=""><div class="dfh nf" title="Drop a dashboard here to take it out of its folder"><span class="fn">No folder</span><span class="n">${loose.length}</span></div><div class="dfb">${loose.map(item).join('')}</div></div>` : '')
          : loose.map(item).join(''))
        + (dashFind && !list.some(hit) ? '<div class="meta" style="padding:8px">No dashboard matches.</div>' : '');
  }
  // the bar and the frame on the right
  const bar = $('#dbar'), frame = $('#dframe'), msg = $('#dmsg');
  if (dashForm) {
    bar.innerHTML = sideBtns + `<span class="t">${dashForm.id ? 'Edit dashboard' : 'New dashboard'}</span>`;
    wireDashBar(folded, maxed);
    if (!msg.querySelector('#dform')) { msg.innerHTML = dashFormHtml(dashForm); wireDashForm(list); }
    msg.hidden = false; msg.style.display = 'block'; msg.style.overflow = 'auto';
    return;
  }
  msg.style.display = ''; msg.style.overflow = '';
  if (msg.querySelector('#dform')) msg.innerHTML = '';
  if (!cur) { bar.innerHTML = sideBtns; wireDashBar(folded, maxed); msg.hidden = false; msg.innerHTML = dashes === null ? '' : '<div><b>No dashboards yet</b><br>Add the dashboards your agents keep, and open them all from here.<br><button id="dfirst">+ Add a dashboard</button></div>';
    $('#dfirst')?.addEventListener('click', () => $('#dadd').click()); frame.removeAttribute('src'); frame.dataset.src = ''; return; }
  const s = dashStatus[cur.id];
  bar.innerHTML = sideBtns + `<span class="t">${esc(cur.name)}</span><span class="m">${esc(cur.note || dashHost(cur.url))}</span>
    <button id="dreload" title="Load it again">⟳</button><button class="ic" id="dmax" title="${maxed ? 'Back to the fleet page (Esc)' : 'Full window: the dashboard covers the whole page (Esc to leave)'}">${maxed ? '✕' : '⛶'}</button><button id="dtab" title="Open in a new browser tab">Open in tab ↗</button>
    ${dashFolders.length ? `<select id="dmove" title="Move it to a folder"><option value="">📁 No folder</option>${dashFolders.map(f => `<option value="${esc(f)}" ${cur.folder === f ? 'selected' : ''}>📁 ${esc(f)}</option>`).join('')}</select>` : ''}
    <button id="dedit">Edit</button><button id="ddel" class="${dashArm ? 'arm' : ''}">${dashArm ? 'Remove?' : 'Remove'}</button>`;
  wireDashBar(folded, maxed);
  if ($('#dmove')) $('#dmove').onchange = e => moveDash(cur.id, e.target.value);
  $('#dmax').onclick = () => maxDash(!maxed);
  $('#dreload').onclick = () => { frame.dataset.src = ''; renderDash(); };
  $('#dtab').onclick = () => openTab(dashOpenUrl(cur));
  $('#dedit').onclick = () => { dashForm = { ...cur }; renderDash(); };
  $('#ddel').onclick = () => { if (!dashArm) { dashArm = true; renderDash(); return; } saveDash(list.filter(x => x.id !== cur.id), `Removed ${cur.name}`); };
  if (cur.open === 'tab') {  // set to open in a new tab: the click on the list opened it; no frame, no frame error
    msg.hidden = false;
    msg.innerHTML = `<div><b>${esc(cur.name)} opens in a new tab</b><br>Clicking it in the list opens it in a new browser tab. To show it here instead: Edit → Open: inside this page.<br><button id="dtab2">Open it again ↗</button></div>`;
    $('#dtab2').onclick = () => openTab(dashOpenUrl(cur));
    frame.removeAttribute('src'); frame.dataset.src = '';
    return;
  }
  const blocked = s && s.ok && s.frame === false;
  if (blocked) {  // the site refuses to be shown inside another page (or Vercel's login does)
    msg.hidden = false;
    msg.innerHTML = `<div><b>${esc(cur.name)} can't be shown inside the fleet page</b><br>${s.elsewhere
      ? `It sends you to <b>${esc(s.elsewhere)}</b> first, a login page that refuses frames. Turn that hosting login off (for a Vercel project: Settings → Deployment Protection) and give the dashboard token login instead (hivey-dashboards skill).`
      : /(^|\.)claude\.(ai|site)$/i.test(dashHost(cur.url))
      ? 'claude.ai artifacts can\'t be shown inside another page. Open it in a new tab instead.'
      : 'The site does not allow being shown inside other pages (X-Frame-Options or frame-ancestors).'}<br><span class="meta">Edit → Open: in a new tab, and clicking it opens it straight away.</span><br><button id="dtab2">Open in a new tab ↗</button></div>`;
    $('#dtab2').onclick = () => openTab(dashOpenUrl(cur));
    frame.removeAttribute('src'); frame.dataset.src = '';
    return;
  }
  msg.hidden = true;
  const src = dashOpenUrl(cur);
  if (frame.dataset.src !== src + '#' + cur.id) { frame.dataset.src = src + '#' + cur.id; frame.src = src; }
}
function wireDashBar(folded, maxed) {
  $('#dfold').onclick = () => { if (maxed) { $('#dash').classList.remove('max'); foldDash(false); } else foldDash(!folded); };
}
function wireDashForm(list) {
  const f = $('#dform');
  $('#dcancel').onclick = () => { dashForm = null; $('#dmsg').innerHTML = ''; renderDash(); };
  f.oninput = () => Object.assign(dashForm, Object.fromEntries(new FormData(f)));
  const redraw = () => { Object.assign(dashForm, Object.fromEntries(new FormData(f)), { uselogin: f.uselogin.checked }); $('#dmsg').innerHTML = ''; renderDash(); };
  f.querySelectorAll('input[name=mode], input[name=uselogin]').forEach(r => r.onchange = redraw);
  f.onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    let url = v.url.trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try { new URL(url); } catch { toast('That URL does not look right'); return; }
    const folder = (v.folder || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const entry = { name: v.name.trim(), url, agent: v.agent.trim(), note: v.note.trim(), folder: dashFolders.find(x => x.toLowerCase() === folder.toLowerCase()) || folder, token_param: (v.token_param || '').trim(), open: v.open === 'tab' ? 'tab' : '' };
    if (!f.uselogin.checked) entry.token = '';
    else if (v.mode === 'default') entry.token = 'default';
    else if ((v.token || '').trim()) entry.token = v.token.trim();  // no "token" key: the server keeps the saved one
    else if (dashForm.login === 'default' || !dashForm.login) { toast('Type the token for this dashboard'); return; }
    const id = dashForm.id;
    const next = id ? list.map(d => d.id === id ? { id, ...entry } : d) : [...list, entry];
    $('#dmsg').innerHTML = '';
    saveDash(next, id ? `Saved ${entry.name}` : `Added ${entry.name}`, id || 'last', (v.deftoken || '').trim());
  };
}
let pageRev = null;
async function poll() {
  try {
    if (fleet.ready) await fleet.ready.catch(() => {});
    const r = await fetch('./fleet.json?ts=' + Date.now(), { cache: 'no-store' });
    const j = await r.json();
    // the page's files changed since it loaded (a hivey update): reload to run the new ones
    if (j.page_rev) { if (!pageRev) pageRev = j.page_rev; else if (j.page_rev !== pageRev) { location.reload(); return; } }
    if (j.generated !== lastGenerated) {
      lastGenerated = j.generated; data = j;
      if (refreshing && Date.parse(j.generated) > refreshing) { refreshing = false; $('#refresh').innerHTML = '⟳'; toast('Fleet updated'); }
      renderAll();
    }
  } catch (e) { console.error('hivey fleet:', e); $('#sub').textContent = 'cannot read fleet.json: is the fleet server running? (hivey menu → agent fleet)'; }
}
// ⟳ (or r), like opening the page: the page is rewritten in about a second (status, screens, context, task log),
// then the model's (Haiku) summaries of the agents whose terminal changed follow. The clock never uses the model.
async function refreshNow() {
  if (refreshing) return;
  refreshing = Date.now();
  const started = refreshing, wait = 60000;
  $('#refresh').innerHTML = '<span class="spin">⟳</span>';
  tickSub();
  try { await fetch('/hv-fleet-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
  catch (e) { toast('The fleet server is not answering'); refreshing = false; $('#refresh').innerHTML = '⟳'; return; }
  const again = () => { if (refreshing !== started) return; if (Date.now() - started > wait) { refreshing = false; $('#refresh').innerHTML = '⟳'; return; } poll().then(() => setTimeout(again, 1500)); };
  setTimeout(again, 1500);
}
document.querySelectorAll('#views button').forEach(b => b.onclick = () => { ui.view = b.dataset.v; save(); renderAll(); });
$('#refresh').onclick = () => refreshNow();
// ⚙ settings panel (music, updates, background): opens under the gear, closes on a click outside or Escape
const gear = $('#gear'), panel = $('#settings');
const showSettings = on => { panel.hidden = !on; gear.classList.toggle('on', on); };
gear.onclick = e => { e.stopPropagation(); showSettings(panel.hidden); };
panel.addEventListener('click', e => e.stopPropagation());
document.addEventListener('click', () => showSettings(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape') showSettings(false); });
// background music: MusicGen electronic space tracks; 🎵 setting = a new track each time (moving on to another
// when one ends) or always one (looping). Browsers only allow sound after you touch the page, so when playing
// right away is refused, the music starts with your first click or key press anywhere.
const TRACKS = [
  ['space.mp3', 'cosmic ambient'], ['space_02.mp3', 'cosmic ambient II'], ['track_01.mp3', 'dark techno'],
  ['track_02.mp3', 'synthwave cruise'], ['track_03.mp3', 'glitch downtempo'], ['track_04.mp3', 'cinematic drones'],
  ['track_05.mp3', 'lo-fi stars'], ['track_06.mp3', 'berlin sequencer'], ['track_07.mp3', 'deep house orbit'],
  ['track_08.mp3', 'liquid drum & bass'],
];
const bgm = $('#bgm');
bgm.volume = 0.35;
let trackNo = 0;
const fixedTrack = () => /^\d+$/.test(String(ui.track)) && +ui.track >= 1 && +ui.track <= TRACKS.length ? +ui.track : 0;
function loadTrack(n) {
  trackNo = n;
  bgm.src = './music/' + TRACKS[n - 1][0];
  bgm.loop = !!fixedTrack();
  $('#music').title = ui.music ? `Music: ${TRACKS[n - 1][1]} (click to mute, m)` : 'Background music on/off (m)';
}
function pickTrack() {  // the fixed one, or a random one that is not the one just played
  const f = fixedTrack();
  if (f) return f;
  let n = 1 + Math.floor(Math.random() * TRACKS.length);
  if (n === trackNo && TRACKS.length > 1) n = n % TRACKS.length + 1;
  return n;
}
bgm.addEventListener('ended', () => { if (!fixedTrack()) { loadTrack(pickTrack()); if (ui.music && inFront()) bgm.play().catch(() => {}); } });
let waitingForTouch = false;
function startOnTouch() {  // the browser refused to play before you touched the page: start on the first touch
  if (waitingForTouch) return;
  waitingForTouch = true;
  const go = () => { waitingForTouch = false; removeEventListener('pointerdown', go, true); removeEventListener('keydown', go, true); if (ui.music && bgm.paused) bgm.play().catch(() => {}); };
  addEventListener('pointerdown', go, true); addEventListener('keydown', go, true);
}
function setMusic(on) {
  ui.music = on; save();
  $('#music').textContent = on ? '🎵' : '🔇';
  if (!trackNo) loadTrack(pickTrack());
  $('#music').title = on ? `Music: ${TRACKS[trackNo - 1][1]} (click to mute, m)` : 'Background music on/off (m)';
  if (on) bgm.play().catch(() => startOnTouch()); else bgm.pause();
}
$('#music').onclick = e => { e.stopPropagation(); setMusic(!ui.music); };
$('#music').textContent = ui.music ? '🎵' : '🔇';
$('#track').value = fixedTrack() ? String(fixedTrack()) : 'random';
$('#track').onchange = e => {
  ui.track = e.target.value; save();
  loadTrack(pickTrack());
  if (!ui.music) setMusic(true); else bgm.play().catch(() => startOnTouch());
  toast(ui.track === 'random' ? `A new track each time (now: ${TRACKS[trackNo - 1][1]})` : `Music: ${TRACKS[trackNo - 1][1]}, always`);
  post('/hv-fleet-settings', { track: ui.track }).catch(() => {});
};
if (ui.music) { loadTrack(pickTrack()); bgm.play().catch(() => startOnTouch()); }
// only while the page is in front of you: pause when you switch to the terminal or another app or tab
const inFront = () => !document.hidden && document.hasFocus();
function followFocus() { if (!ui.music) return; if (inFront()) bgm.play().catch(() => {}); else bgm.pause(); }
addEventListener('blur', followFocus); addEventListener('focus', followFocus);
document.addEventListener('visibilitychange', followFocus);
$('#fit').onclick = () => fleet.fit();
function toggleStyle() { ui.toon = !ui.toon; save(); $('#style').textContent = ui.toon ? '🎨 comic' : '✨ HD'; renderAll(); }
$('#style').onclick = toggleStyle;
$('#style').textContent = ui.toon ? '🎨 comic' : '✨ HD';
let qTimer;
$('#q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(renderAll, 150); });
addEventListener('keydown', e => {
  // ⌘R / Ctrl+R: reload the page, which reads every terminal again right away (like opening it)
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'r') { e.preventDefault(); location.reload(); return; }
  if (detailsZoomKey(e)) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && roomish() && !e.target.matches('input, textarea, select')) {
    e.preventDefault(); stepRoom(e.key === 'ArrowRight' ? 1 : -1); return;
  }
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); renderAll(); } return; }
  if (e.key === '/') { e.preventDefault(); $('#q').focus(); }
  else if (e.key === 'Escape') closeDetails();
  else if (e.key >= '1' && e.key <= String(VIEWS.length)) { ui.view = VIEWS[+e.key - 1]; save(); renderAll(); }
  else if (e.key === 'r') refreshNow();
  else if (e.key === 'f') fleet.fit();
  else if (e.key === 't') toggleStyle();
  else if (e.key === 'm') setMusic(!ui.music);
});
setInterval(poll, 5000);  // fleet.json is rewritten every 10 s
setInterval(tickSub, 1000);
poll();
// opening or reloading the page reads every terminal again right away; the server answers with the
// refresh setting; the page load itself is a full pass with the model (the clock's passes never use it)
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
function showEvery(m) { if (EVERY_S[m] || m === 'reload') { every = m; $('#every').value = m; tickSub(); } }
// 🌌 background: a new scene on every load (random) or always the one you pick
const SPACE_NAMES = ['violet', 'emerald', 'crimson', 'deep blue', 'golden', 'singularity'];
$('#space').value = /^[1-6]$/.test(String(ui.space)) ? String(ui.space) : 'random';
$('#space').onchange = e => {
  ui.space = e.target.value; save();
  const n = fleet.setSpace(ui.space);
  toast(ui.space === 'random' ? `A new space scene every time you open the page (now: ${SPACE_NAMES[n - 1] || '?'})` : `Background: ${SPACE_NAMES[n - 1]}, always`);
  post('/hv-fleet-settings', { space: ui.space }).catch(() => {});
};
post('/hv-fleet-refresh', { load: true }).then(j => {
  showEvery(j.every);
  if (Array.isArray(j.dashboards)) { dashes = j.dashboards; setDashFolders(j); dashDefault = !!j.default_token; renderDash(); }
  if (j.space && j.space !== String(ui.space || 'random')) {  // the server's choice wins (set in another browser)
    ui.space = j.space; save(); $('#space').value = j.space;
    if (j.space !== 'random') fleet.setSpace(j.space);
  } else if (!j.space && ui.space) post('/hv-fleet-settings', { space: String(ui.space) }).catch(() => {});
  if (j.track && j.track !== String(ui.track || 'random')) {  // the music choice made in another browser
    ui.track = j.track; save(); $('#track').value = j.track;
    if (fixedTrack() && fixedTrack() !== trackNo) { loadTrack(fixedTrack()); if (ui.music) bgm.play().catch(() => startOnTouch()); }
  } else if (!j.track && ui.track) post('/hv-fleet-settings', { track: String(ui.track) }).catch(() => {});
  const server = j.ships || {}, local = ui.ships || {};
  if (Object.keys(server).length) {  // the server's positions win; rebuild if they differ from this browser's
    if (JSON.stringify(server) !== JSON.stringify(local)) { ui.ships = server; save(); if (data) renderAll(); }
  } else if (Object.keys(local).length) saveShips();  // first time: hand this browser's positions to the server
  showTermMode(j);  // kept on the fleet server, so every window opens in it
  if (j.details_mode) { detailsMode = j.details_mode; dockDrawer(); }
  if (j.room_theme && j.room_theme !== ui.roomTheme) { ui.roomTheme = j.room_theme; save(); if (data && roomish()) renderRoom(); }
  if (setCustomBackgrounds(j.custom_backgrounds) && data) { showPageBg(); if (roomish()) renderRoom(); }
  if (j.page_themes && JSON.stringify(j.page_themes) !== JSON.stringify(ui.pageThemes || {})) { ui.pageThemes = j.page_themes; save(); showPageBg(); }
  if (j.tasks_theme && j.tasks_theme !== ui.tasksTheme) { ui.tasksTheme = j.tasks_theme; save(); if (data && roomish()) renderRoom(); }
  if (j.session_labels && typeof j.session_labels === 'object' && JSON.stringify(j.session_labels) !== JSON.stringify(ui.sessionLabels || {})) {
    if (Object.keys(j.session_labels).length || !Object.keys(ui.sessionLabels || {}).length) { ui.sessionLabels = j.session_labels; save(); if (data) renderAll(); }
    else saveLabels();  // first time: hand this browser's names to the server
  }
  if (Array.isArray(j.pinned_sessions) && JSON.stringify(j.pinned_sessions) !== JSON.stringify(ui.pinnedSessions || [])) {
    if (j.pinned_sessions.length || !(ui.pinnedSessions || []).length) { ui.pinnedSessions = j.pinned_sessions; save(); if (data) renderAll(); }
    else savePins();  // first time: hand this browser's pins to the server
  }
  if (Array.isArray(j.favorites) && JSON.stringify(j.favorites) !== JSON.stringify(ui.favs || [])) {  // stars from another browser
    if (j.favorites.length || !(ui.favs || []).length) { ui.favs = j.favorites; save(); if (data && roomish()) renderRoom(); }
    else saveFavs();  // first time: hand this browser's stars to the server
  }
  for (const [key, field] of [['walls', 'walls'], ['wall_names', 'wallNames']]) {  // wall choices and names from another browser
    if (j[key] && typeof j[key] === 'object' && JSON.stringify(j[key]) !== JSON.stringify(ui[field] || {})) {
      if (Object.keys(j[key]).length || !Object.keys(ui[field] || {}).length) { ui[field] = j[key]; save(); if (data && roomish()) renderRoom(); }
      else saveWalls();  // first time: hand this browser's choices to the server
    }
  }
  if (j.spots && JSON.stringify(j.spots) !== JSON.stringify(ui.spots || {})) {  // cards pinned in another browser
    if (Object.keys(j.spots).length || !Object.keys(ui.spots || {}).length) { ui.spots = j.spots; save(); if (data && roomish()) renderRoom(); }
    else saveSpots();  // first time: hand this browser's pins to the server
  }
  setTimeout(poll, 2500); setTimeout(poll, 8000);
}).catch(() => {});
// ⚙ Terminal: each agent its own Terminal profile, the terminal's own, or one installed profile for all
function showTermMode(j) {
  const sel = $('#termmode');
  if (!sel || !j.term_mode) return;
  const have = new Set([...sel.options].map(o => o.value));
  for (const p of j.term_profiles_list || []) if (!have.has(p)) sel.add(new Option(`all: ${p}`, p));
  sel.value = j.term_mode;
}
$('#termmode').onchange = e => post('/hv-fleet-settings', { term_mode: e.target.value })
  .then(j => { showTermMode(j); toast(j.term_mode === 'auto' ? 'Each agent opens in its own Terminal profile' : j.term_mode === 'default' ? 'Terminal windows keep their own look' : `Terminal windows open in ${j.term_mode}`); })
  .catch(() => toast('The fleet server is not answering'));
$('#every').onchange = e => post('/hv-fleet-settings', { every: e.target.value })
  .then(j => { showEvery(j.every); toast({ minute: 'Updates every 10 seconds, no tokens (Haiku summaries when you reload or press ⟳)', '5min': 'Updates every 5 minutes', '15min': 'Updates every 15 minutes', '1h': 'Updates every hour', reload: 'Updates only when you reload or press ⟳' }[j.every]); })
  .catch(() => toast('The fleet server is not answering'));
