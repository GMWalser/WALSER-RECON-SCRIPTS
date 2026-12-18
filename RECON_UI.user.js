// ==UserScript==
// @name         Recon UI (NEW — test build)
// @namespace    walser-recon-ui
// @version      0.2
// @author       Gabe
// @description  BRAND-NEW custom ReconVision UI. Completely separate from the Walser Recon Tools bundle — install this one by itself to test. Phase 0: reads each bucket row into a clean data model and shows a verification card below the row so we can confirm every read before replacing the layout.
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @match        https://app.reconvision.com/departments/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[Recon UI]';
function log(...a) { console.log(LOG, ...a); }

// Every element we inject gets an id starting "wr-theme-" so Page Themes never
// recolors it (the theme engine opts out any id with that prefix, subtree and all).
const IDP = 'wr-theme-reconui-';

// ---------------------------------------------------------------------------
// DATA LAYER  —  turn one native bucket row into a clean { } model.
// Selectors come from the RV DOM map; only the STABLE ones are trusted, with
// documented fallbacks. woId ALWAYS comes from the link href (never Inv#).
// ---------------------------------------------------------------------------
const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;   // VINs exclude I, O, Q

function txt(el) { return el ? (el.innerText || el.textContent || '').trim() : ''; }

function getWoId(link) {
  const m = (link.getAttribute('href') || '').match(/\/work_orders\/(\d+)/);
  return m ? m[1] : '';
}

function getStock(link) {
  const cell = link.querySelector('.info-bar__item--stock');
  if (!cell) return '';
  // value is in a child <div>; other scripts may stack <button>s in this cell,
  // so take the first non-empty <div>, else the cell's own bare text.
  const div = Array.from(cell.querySelectorAll('div')).map(txt).find(Boolean);
  if (div) return div;
  let bare = '';
  cell.childNodes.forEach(n => { if (n.nodeType === 3) bare += n.textContent; });
  return bare.trim();
}

function getInv(link) {
  const m = txt(link.querySelector('.info-bar__item--inv')).match(/WAL\s*(\d+)/i);
  return m ? 'WAL' + m[1] : '';
}

function getVin(link) {
  const cell = link.querySelector('.info-bar__item--vin');
  if (cell) {
    const m = txt(cell).toUpperCase().replace(/\s+/g, '').match(VIN_RE);
    if (m) return m[0];
    const a = txt(cell.querySelector('.first-nine-vin'));
    const b = txt(cell.querySelector('.rest-of-vin'));
    const joined = (a + b).toUpperCase().replace(/\s+/g, '');
    if (VIN_RE.test(joined)) return joined.match(VIN_RE)[0];
  }
  // loose fallback: scan any info-bar item
  for (const it of link.querySelectorAll('[class*="info-bar__item"]')) {
    const m = txt(it).toUpperCase().replace(/\s+/g, '').match(VIN_RE);
    if (m) return m[0];
  }
  return '';
}

function getYmm(link) {
  const raw = txt(link.querySelector('.info-bar__item--make'))
           || txt(link.querySelector('.info-bar__item--vehicle-info'));
  const one = raw.replace(/\s+/g, ' ').trim();
  const m = one.match(/^'?(\d{2,4})\s+(\S+)\s+(.+)$/);
  let year = '', make = '', model = '';
  if (m) {
    year = m[1].length === 2 ? (parseInt(m[1], 10) > 50 ? '19' : '20') + m[1] : m[1];
    make = m[2];
    model = m[3];
  }
  return { raw: one, year, make, model };
}

function getStage(link) {
  const t = txt(link.querySelector('.info-bar__item--type'));
  const m = t.match(/^(\d+)/);
  return { text: t, num: m ? parseInt(m[1], 10) : null };
}

function getDispatch(root) {
  const t = root.innerText || '';
  const notAssigned = !!root.querySelector('.not-assigned') || /not\s*dispatched/i.test(t);
  return { dispatched: !notAssigned, raw: notAssigned ? 'Not Dispatched' : 'Dispatched' };
}

// The photo / priority bar / cycle time / dispatch name live OUTSIDE a.work-order-link
// (to the right of / around it). Climb to the smallest ancestor that holds the whole row
// (identified by containing an <img> or the "Cycle Time" label).
function rowRoot(link) {
  let el = link;
  for (let i = 0; i < 6 && el; i++) {
    if (el.querySelector && (el.querySelector('img') || /cycle\s*time/i.test(el.textContent || ''))) return el;
    el = el.parentElement;
  }
  return link.parentElement || link;
}

function rgbHex(r, g, b) { return '#' + [r, g, b].map(x => ('0' + Math.round(x).toString(16)).slice(-2)).join(''); }
function classifyColor(c) {
  const m = (c || '').match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(',').map(s => parseFloat(s.trim()));
  const r = p[0], g = p[1], b = p[2], a = p.length > 3 ? p[3] : 1;
  if (a < 0.3) return null;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx < 90) return null;        // too dark (page bg)
  if (mx - mn < 40) return null;   // greyscale, no strong hue
  if (r > 150 && g < 110 && b < 110) return { name: 'RED', hex: rgbHex(r, g, b) };
  if (r > 180 && g >= 110 && g < 195 && b < 120) return { name: 'ORANGE', hex: rgbHex(r, g, b) };
  if (r > 180 && g > 170 && b < 130) return { name: 'YELLOW', hex: rgbHex(r, g, b) };
  return null;
}
function getPriority(root) {
  const cands = [root];
  if (root.children) for (let i = 0; i < root.children.length && i < 4; i++) cands.push(root.children[i]);
  for (const el of cands) {
    if (!el || !el.nodeType) continue;
    const cs = getComputedStyle(el);
    for (const col of [cs.borderLeftColor, cs.backgroundColor, cs.borderTopColor]) {
      const hit = classifyColor(col);
      if (hit) return hit;
    }
  }
  const els = root.querySelectorAll('div,span');
  for (let i = 0; i < els.length && i < 50; i++) {
    const hit = classifyColor(getComputedStyle(els[i]).backgroundColor);
    if (hit) return hit;
  }
  return { name: '', hex: '' };
}
function getPhoto(root) {
  const img = root.querySelector('img');
  return img ? (img.currentSrc || img.src || '') : '';
}
function getCycle(root) {
  let host = null;
  for (const el of root.querySelectorAll('*')) {
    if (/cycle\s*time/i.test(el.textContent || '')) host = el;   // last/innermost wins
  }
  const scope = host ? (host.closest('div') || host) : root;
  const m = (scope.textContent || '').match(/(\d+(?:\.\d+)?)\s*\|\s*(\d+(?:\.\d+)?)/);
  return m ? { bucket: m[1], total: m[2] } : { bucket: '', total: '' };
}
function getDispatchedTo(root) {
  const t = root.innerText || '';
  let m = t.match(/Insp\.?\s*Tech[:\s]+([^\n]+)/i);
  if (m) return m[1].trim().replace(/\s+/g, ' ');
  m = t.match(/([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+)+)\s+TECH\s*-/);
  if (m) return m[1].trim();
  if (/(^|\n)\s*Me\s*(\n|$)/.test(t)) return 'Me';
  return '';
}
function getDate(root) {
  for (const inp of root.querySelectorAll('input')) {
    const v = (inp.value || '').trim();
    if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(v)) return v;
  }
  const m = (root.innerText || '').match(/\b(\d{1,2}\/\d{1,2}\/\d{4})\b/);
  return m ? m[1] : '';
}

function extractRow(link) {
  const root = rowRoot(link);
  const ymm = getYmm(link);
  const stage = getStage(link);
  const disp = getDispatch(root);
  const prio = getPriority(root);
  const cyc = getCycle(root);
  return {
    woId:  getWoId(link),
    stock: getStock(link),
    inv:   getInv(link),
    vin:   getVin(link),
    ymmRaw: ymm.raw, year: ymm.year, make: ymm.make, model: ymm.model,
    stage: stage.text, stageNum: stage.num,
    dispatched: disp.dispatched, dispatchRaw: disp.raw,
    dispatchedTo: getDispatchedTo(root),
    priorityName: prio.name, priorityHex: prio.hex,
    bucketTime: cyc.bucket, totalTime: cyc.total,
    photo: getPhoto(root), estDate: getDate(root),
  };
}

// ---------------------------------------------------------------------------
// RENDER LAYER (Phase 0)  —  a verification card under each native row.
// Shows every field; green = read OK, red "—" = missing, so we can confirm the
// data model is correct before we touch the real layout.
// ---------------------------------------------------------------------------
function cell(label, value, mono) {
  const ok = value !== '' && value !== null && value !== undefined;
  const v = ok ? String(value) : '—';
  return '<div class="ru-f">'
    + '<span class="ru-k">' + label + '</span>'
    + '<span class="ru-v ' + (ok ? 'ru-ok' : 'ru-no') + (mono ? ' ru-mono' : '') + '">' + escHtml(v) + '</span>'
    + '</div>';
}
function escHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderCard(link) {
  const d = extractRow(link);
  if (!d.woId && !d.stock && !d.ymmRaw) return;   // row not rendered yet

  let card = link.nextElementSibling;
  if (!card || !card.classList || !card.classList.contains('ru-card')) {
    card = document.createElement('div');
    card.className = 'ru-card';
    card.id = IDP + 'card-' + (d.woId || Math.random().toString(36).slice(2));
    link.insertAdjacentElement('afterend', card);
  }

  const dispBadge = '<span class="ru-badge ' + (d.dispatched ? 'ru-badge-g' : 'ru-badge-r') + '">'
    + (d.dispatched ? 'DISPATCHED' : 'NOT DISPATCHED') + '</span>';

  const prioSwatch = d.priorityHex
    ? '<span class="ru-swatch" style="background:' + escHtml(d.priorityHex) + '"></span>'
      + '<span class="ru-prio">' + escHtml(d.priorityName) + '</span>'
    : '';

  const photoCell = d.photo
    ? '<div class="ru-f"><span class="ru-k">Photo</span>'
      + '<img class="ru-thumb" src="' + escHtml(d.photo) + '" alt="photo"></div>'
    : cell('Photo', '', false);

  card.innerHTML =
    '<div class="ru-hd"><b>RECON UI</b> · read check · WO ' + escHtml(d.woId || '?')
      + ' ' + prioSwatch + ' ' + dispBadge + '</div>'
    + '<div class="ru-grid">'
    + cell('Priority (bar color)', d.priorityName)
    + cell('Dispatched to', d.dispatchedTo)
    + cell('Time in bucket', d.bucketTime)
    + cell('Time at recon (total)', d.totalTime)
    + cell('Date', d.estDate, true)
    + cell('Stock #', d.stock, true)
    + cell('VIN', d.vin, true)
    + cell('Inv #', d.inv, true)
    + cell('Year', d.year)
    + cell('Make', d.make)
    + cell('Model', d.model)
    + cell('Vehicle (raw)', d.ymmRaw)
    + cell('Inspection stage', d.stage)
    + cell('Stage #', d.stageNum)
    + photoCell
    + '</div>';
}

function scan() {
  if (GM_getValue('ru_hidden', false)) return;
  document.querySelectorAll('a.work-order-link').forEach(renderCard);
}

function removeAll() {
  document.querySelectorAll('.ru-card').forEach(c => c.remove());
}

// ---------------------------------------------------------------------------
GM_addStyle(`
  .ru-card{font-family:"Segoe UI",system-ui,sans-serif;margin:2px 0 10px 0;padding:10px 14px;
    border:1px solid #334155;border-left:4px solid #38bdf8;border-radius:10px;
    background:#0b1220;color:#e2e8f0;box-shadow:0 2px 10px rgba(0,0,0,.35);}
  .ru-hd{font-size:12px;letter-spacing:.3px;color:#94a3b8;margin-bottom:8px;display:flex;align-items:center;gap:8px;}
  .ru-hd b{color:#38bdf8;letter-spacing:.5px;}
  .ru-badge{font-size:10px;font-weight:800;padding:2px 7px;border-radius:20px;letter-spacing:.4px;}
  .ru-badge-g{background:rgba(34,197,94,.18);color:#4ade80;border:1px solid #22c55e;}
  .ru-badge-r{background:rgba(239,68,68,.16);color:#f87171;border:1px solid #ef4444;}
  .ru-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 18px;}
  .ru-f{display:flex;flex-direction:column;gap:1px;min-width:0;}
  .ru-k{font-size:10px;text-transform:uppercase;letter-spacing:.5px;color:#64748b;font-weight:700;}
  .ru-v{font-size:14px;font-weight:600;overflow-wrap:anywhere;}
  .ru-mono{font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.3px;}
  .ru-ok{color:#e2e8f0;}
  .ru-no{color:#ef4444;font-weight:800;}
  .ru-swatch{display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid rgba(255,255,255,.4);vertical-align:middle;}
  .ru-prio{font-size:10px;font-weight:800;letter-spacing:.5px;color:#cbd5e1;}
  .ru-thumb{height:46px;width:auto;max-width:90px;border-radius:5px;border:1px solid #334155;object-fit:cover;margin-top:2px;}
`);

scan();
setInterval(scan, 2500);
let moT = null;
try {
  new MutationObserver(() => { clearTimeout(moT); moT = setTimeout(scan, 200); })
    .observe(document.body, { childList: true, subtree: true });
} catch (e) {}

GM_registerMenuCommand('👁️ Recon UI: show / hide read-check cards', () => {
  const hidden = !GM_getValue('ru_hidden', false);
  GM_setValue('ru_hidden', hidden);
  if (hidden) removeAll(); else scan();
  log(hidden ? 'cards hidden' : 'cards shown');
});

log('v0.1 loaded — Phase 0 read-check cards. Standalone; not part of the Walser Recon bundle.');
})();
