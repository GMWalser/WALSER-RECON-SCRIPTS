// ==UserScript==
// @name         Safety Assign Watcher
// @namespace    reconclipboard
// @version      1.1
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/ASSIGN_WATCHER.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/ASSIGN_WATCHER.js
// @description  Watches Safety Fast Pass / Team 2 / Team 4 in the background and pops a notification the moment a vehicle gets a tech dispatched while its FILTERS FILLED marker is still red, so the filter room can pull parts. Toggle on/off from the button on any ReconVision page (off by default).
// @match        https://app.reconvision.com/*
// @grant        GM_notification
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[Assign Watch]';
function log(...a) { console.log(LOG, ...a); }

// Buckets to watch: Safety Fast Pass, Safety Team 2, Safety Team 4.
const BUCKETS = { '3985': 'Safety Fast Pass', '3160': 'Safety Team 2', '3131': 'Safety Team 4' };
const POLL_MS = 45000;

const ON_KEY       = 'assign_watch_on';
const STATE_KEY    = 'assign_watch_state';      // woId -> 'assigned' | 'open'
const NOTIFIED_KEY = 'assign_watch_notified';   // woId -> ts
const BASELINE_KEY = 'assign_watch_baseline';   // '1' once the first poll has recorded current state
const LEADER_KEY   = 'assign_watch_leader';     // { id, ts } -- only one tab polls
const FILLED_KEY   = 'pu_filters_filled';       // shared with Picked Up Filter Order (the red/green button)
const COUNT_KEY    = 'assign_watch_count';       // how many assigned-but-unfilled cars the last poll saw

const MY_ID = 'tab_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);

function isOn()    { try { return localStorage.getItem(ON_KEY) === '1'; } catch (e) { return false; } }
function setOn(v)  { try { localStorage.setItem(ON_KEY, v ? '1' : '0'); } catch (e) {} }
function jget(k)   { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return {}; } }
function jset(k,v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function isFilled(woId) {
  try { return JSON.parse(localStorage.getItem(FILLED_KEY) || '[]').includes(String(woId)); } catch (e) { return false; }
}

// Only one tab does the polling, so multiple RV tabs don't each fire the same
// notification. Lease expires after 2 poll cycles if the leader tab closes.
function amLeader() {
  const now = Date.now();
  const l = jget(LEADER_KEY);
  if (!l.id || (now - (l.ts || 0)) > POLL_MS * 2) { jset(LEADER_KEY, { id: MY_ID, ts: now }); return true; }
  if (l.id === MY_ID) { jset(LEADER_KEY, { id: MY_ID, ts: now }); return true; }
  return false;
}

// ---- notifications --------------------------------------------------
function notify(title, body, url) {
  showBanner(title + ' — ' + body, url);     // in-page RV popup
  try {
    if (typeof GM_notification === 'function') {
      GM_notification({ title: title, text: body, timeout: 20000, silent: true,
        onclick: () => { try { window.focus(); } catch (e) {} if (url) window.open(url, '_blank'); } });
    } else if ('Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(title, { body: body, silent: true });
      n.onclick = () => { window.focus(); if (url) window.open(url, '_blank'); };
    }
  } catch (e) { log('notify error', e); }
}

function bannerWrap() {
  let w = document.getElementById('wr-theme-assign-banners');
  if (!w) {
    w = document.createElement('div');
    w.id = 'wr-theme-assign-banners';
    w.style.cssText = 'position:fixed;top:60px;right:14px;z-index:2147483646;display:flex;flex-direction:column;align-items:flex-end;gap:8px;';
    document.body.appendChild(w);
  }
  return w;
}
function showBanner(text, url) {
  const b = document.createElement('div');
  b.style.cssText = 'background:#1e3a8a;color:#fff;border:2px solid #3b82f6;border-radius:10px;padding:10px 14px;'
    + 'font:700 13px "Segoe UI",sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.5);display:flex;gap:10px;'
    + 'align-items:center;max-width:360px;cursor:pointer;';
  const t = document.createElement('span'); t.textContent = '🔔 ' + text; t.style.flex = '1';
  const x = document.createElement('span'); x.textContent = '✕'; x.style.cssText = 'cursor:pointer;opacity:.8;';
  x.onclick = (e) => { e.stopPropagation(); b.remove(); };
  b.onclick = () => { if (url) window.open(url, '_blank'); b.remove(); };
  b.appendChild(t); b.appendChild(x);
  bannerWrap().appendChild(b);
  setTimeout(() => { if (b.isConnected) b.remove(); }, 60000);
}

// ---- polling --------------------------------------------------------
function processBucket(doc, label, baseline) {
  const state = jget(STATE_KEY);
  const notified = jget(NOTIFIED_KEY);
  let watching = 0;                               // assigned + not-filled cars seen this pass
  doc.querySelectorAll('a.work-order-link').forEach(a => {
    const m = (a.getAttribute('href') || '').match(/\/work_orders\/(\d+)/);
    if (!m) return;
    const woId = m[1];
    // Unassigned rows show "Not Dispatched" (text works no matter the cell class);
    // anything else means a tech/person is dispatched to it.
    const notAssigned = !!a.querySelector('.not-assigned') || /not\s*dispatched/i.test(a.textContent || '');
    const assigned = !notAssigned;
    const prev = state[woId];
    state[woId] = assigned ? 'assigned' : 'open';

    if (!assigned) { if (notified[woId]) delete notified[woId]; return; }   // re-arm if it goes back to open
    if (!isFilled(woId)) watching++;

    // Alert on a NEW assignment (open->assigned, or a car newly seen already
    // assigned after baseline) while filters aren't filled yet, once.
    if (baseline && prev !== 'assigned' && !isFilled(woId) && !notified[woId]) {
      const makeEl = a.querySelector('.info-bar__item--make') || a.querySelector('.info-bar__item--vehicle-info');
      const veh = (makeEl ? makeEl.textContent : '').replace(/\s+/g, ' ').trim();
      notified[woId] = Date.now();
      notify('Tech assigned — pull filters', (veh || ('WO ' + woId)) + '  [' + label + ']',
        'https://app.reconvision.com/work_orders/' + woId + '/edit');
      log('ALERT: WO', woId, veh, '(' + label + ')');
    }
  });
  // prune notified entries older than 24h
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  Object.keys(notified).forEach(k => { if (notified[k] < cutoff) delete notified[k]; });
  jset(STATE_KEY, state);
  jset(NOTIFIED_KEY, notified);
  return watching;
}

async function poll() {
  if (!isOn() || !amLeader()) return;
  const baseline = localStorage.getItem(BASELINE_KEY) === '1';
  let total = 0;
  for (const [id, label] of Object.entries(BUCKETS)) {
    try {
      const html = await fetch('https://app.reconvision.com/departments/' + id, { credentials: 'include' }).then(r => r.text());
      const doc = new DOMParser().parseFromString(html, 'text/html');
      total += processBucket(doc, label, baseline) || 0;
    } catch (e) { log('poll failed for bucket', id, e); }
  }
  try { localStorage.setItem(COUNT_KEY, String(total)); } catch (e) {}
  log('poll done — ' + total + ' assigned/unfilled car(s) across the 3 buckets');
  if (!baseline) { try { localStorage.setItem(BASELINE_KEY, '1'); } catch (e) {} log('baseline recorded (no alerts on first pass)'); }
}

// ---- on/off toggle button ------------------------------------------
function buildToggle() {
  if (document.getElementById('wr-theme-assign-toggle')) return;
  const b = document.createElement('button');
  b.id = 'wr-theme-assign-toggle';              // id starts "wr-theme" so Page Themes won't repaint it
  b.type = 'button';
  b.style.cssText = 'position:fixed;bottom:14px;left:14px;z-index:2147483646;color:#fff;border:2px solid;'
    + 'border-radius:20px;padding:6px 14px;font:700 12px "Segoe UI",sans-serif;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.4);';
  function paint() {
    const on = isOn();
    let cnt = null;
    try { const c = localStorage.getItem(COUNT_KEY); if (c !== null) cnt = parseInt(c, 10); } catch (e) {}
    b.textContent = on ? ('🔔 Filter Alerts: ON' + (cnt != null ? ' • ' + cnt + ' watching' : '')) : '🔕 Filter Alerts: OFF';
    b.style.background = on ? '#15803d' : '#374151';
    b.style.borderColor = on ? '#22c55e' : '#6b7280';
    b.title = on ? 'Notify when a tech is assigned and filters are not filled. Click to turn OFF.'
                 : 'Filter-room alerts are off. Click to turn ON for your shift.';
  }
  b.onclick = () => {
    const now = !isOn();
    setOn(now);
    paint();
    if (now) {
      try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (e) {}
      try { localStorage.removeItem(BASELINE_KEY); } catch (e) {}   // re-baseline on enable (no startup flood)
      poll();
    }
  };
  paint();
  document.body.appendChild(b);
  setInterval(paint, 2000);                      // reflect on/off changes made in other tabs
}

buildToggle();
setInterval(poll, POLL_MS);
if (isOn()) poll();
log('v1.1 loaded');
})();
