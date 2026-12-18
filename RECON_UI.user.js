// ==UserScript==
// @name         Recon UI (NEW — test build)
// @namespace    walser-recon-ui
// @version      0.6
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
  // nearest ancestor that holds the WHOLE single row (has the photo img or the
  // "Cycle Time" label) — but never climb into a container that wraps >1 row.
  let el = link.parentElement || link;
  let best = el;
  for (let i = 0; i < 6 && el; i++) {
    const links = el.querySelectorAll ? el.querySelectorAll('a.work-order-link').length : 0;
    if (links > 1) break;            // climbed too far (multi-row); stop
    best = el;
    if (el.querySelector && (el.querySelector('img') || /cycle\s*time/i.test(el.textContent || ''))) return el;
    el = el.parentElement;
  }
  return best;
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
  // "5.9 | 14.6" — the pipe + two decimals is unique on the row (parts badges use "/").
  const m = (root.innerText || '').match(/(\d+\.\d+)\s*\|\s*(\d+\.\d+)/);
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

// Reuse the parts badge another Walser script already injects (PARTS_ORDER_SCANNER
// = .pos-flag-tag / SAFETY_INSPECTION_SCANNER = .safety-flag-tag). We just mirror it.
function getParts(root) {
  const tag = root.querySelector('.pos-flag-tag, .safety-flag-tag');
  if (!tag) return null;
  const t = (tag.textContent || '').trim();
  if (!t) return null;
  const green = (tag.classList.contains('pos-green') || /✓/.test(t)) && !/NOT\s*QUOTED/i.test(t);
  return { text: t, green: green };
}

function copyText(text, el) {
  const done = () => { if (el) { el.classList.add('ru-copied'); setTimeout(() => el.classList.remove('ru-copied'), 800); } };
  const fallback = () => {
    try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); done(); } catch (e) {}
  };
  try { navigator.clipboard.writeText(text).then(done).catch(fallback); } catch (e) { fallback(); }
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
    parts: getParts(root),
  };
}

// ---------------------------------------------------------------------------
// RENDER LAYER (Phase 0)  —  a verification card under each native row.
// Shows every field; green = read OK, red "—" = missing, so we can confirm the
// data model is correct before we touch the real layout.
// ---------------------------------------------------------------------------
function escHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Each row is read ONCE (while the native row is still visible), cached by woId,
// then the native content is hidden and our compact card shown in its place.
// Only the parts badge is re-read live each pass (another script injects it async).
const CACHE = new Map();   // woId -> data

function renderCard(link) {
  const root = rowRoot(link);
  const woId = getWoId(link);
  const existing = root.querySelector(':scope > .ru-card');

  if (GM_getValue('ru_hidden', false)) {   // Recon UI OFF -> restore native RV
    if (existing) existing.remove();
    root.classList.remove('ru-taken');
    Array.from(root.children).forEach(ch => { if (ch.style && ch.style.display === 'none') ch.style.display = ''; });
    return;
  }

  let d = woId ? CACHE.get(woId) : null;
  if (!d) {
    d = extractRow(link);
    if (!d.woId && !d.stock && !d.ymmRaw) return;   // not rendered yet
    if (woId) CACHE.set(woId, d);
  }
  const parts = getParts(root);

  let card = existing;
  if (!card) {
    card = document.createElement('div');
    card.id = IDP + 'card-' + (woId || Math.random().toString(36).slice(2));
    root.appendChild(card);
  }
  fillCard(card, d, parts);

  // take over the row: collapse the native box and hide its native children
  root.classList.add('ru-taken');
  Array.from(root.children).forEach(ch => {
    if (ch === card) return;
    if (ch.style.display !== 'none') ch.style.display = 'none';
  });
}

function fillCard(card, d, parts) {
  const prio = (d.priorityName || '').toLowerCase();   // red | orange | yellow | ''
  card.className = 'ru-card' + (prio ? ' ru-prio-' + prio : '');
  card.dataset.find = [d.stock, d.inv, d.vin, d.woId].filter(Boolean).join(' ').toUpperCase();

  const photo = d.photo
    ? '<img class="ru-photo" src="' + escHtml(d.photo) + '" alt="">'
    : '<div class="ru-photo ru-photo-none">no photo</div>';
  const vin = d.vin
    ? '<span class="ru-vin" data-vin="' + escHtml(d.vin) + '" title="Click to copy VIN">' + escHtml(d.vin) + '</span>'
    : '<span class="ru-miss">no VIN</span>';
  const inv = d.inv ? '<span class="ru-inv">' + escHtml(d.inv) + '</span>' : '';
  const stage = d.stage ? '<span class="ru-stage">' + escHtml(d.stage) + '</span>' : '';
  const partsEl = parts
    ? '<span class="ru-parts ' + (parts.green ? 'ru-parts-g' : 'ru-parts-r') + '">' + escHtml(parts.text) + '</span>'
    : '';
  const time = d.bucketTime
    ? '<span class="ru-time"><b>' + escHtml(d.bucketTime) + '</b> days in bucket · <b>' + escHtml(d.totalTime) + '</b> at recon</span>'
    : '';
  const date = d.estDate ? '<span class="ru-date">' + escHtml(d.estDate) + '</span>' : '';
  const disp = d.dispatched
    ? '<span class="ru-disp ru-disp-on">' + escHtml(d.dispatchedTo || 'Dispatched') + '</span>'
    : '<span class="ru-disp ru-disp-off">Not dispatched</span>';

  card.innerHTML =
    photo +
    '<div class="ru-body">' +
      '<div class="ru-line"><span class="ru-stock">' + escHtml(d.stock || '—') + '</span>' +
        '<span class="ru-veh">' + escHtml(d.ymmRaw || '') + '</span>' + partsEl + '</div>' +
      '<div class="ru-line">' + vin + inv + stage + '</div>' +
      '<div class="ru-line">' + time + date + '</div>' +
    '</div>' +
    '<div class="ru-right">' + disp + '</div>';
}

function scan() {
  document.querySelectorAll('a.work-order-link').forEach(renderCard);
}

// ---------------------------------------------------------------------------
GM_addStyle(`
  .ru-taken{display:block !important;width:100% !important;min-height:0 !important;height:auto !important;
    max-height:none !important;flex:1 1 100% !important;
    padding:0 !important;margin:0 !important;border:0 !important;background:none !important;box-shadow:none !important;}
  .ru-card{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;
    font-family:"Segoe UI",system-ui,sans-serif;
    margin:0 0 4px 0;padding:5px 14px;border:1px solid #334155;border-left:5px solid #475569;
    border-radius:8px;background:#0b1220;color:#e2e8f0;box-shadow:0 1px 5px rgba(0,0,0,.3);}
  .ru-prio-red{border-left-color:#ef4444;background:linear-gradient(90deg,rgba(239,68,68,.16),#0b1220 220px);}
  .ru-prio-orange{border-left-color:#f97316;background:linear-gradient(90deg,rgba(249,115,22,.16),#0b1220 220px);}
  .ru-prio-yellow{border-left-color:#eab308;background:linear-gradient(90deg,rgba(234,179,8,.13),#0b1220 220px);}
  .ru-photo{height:44px;width:62px;object-fit:cover;border-radius:5px;border:1px solid #334155;flex:none;}
  .ru-photo-none{display:flex;align-items:center;justify-content:center;font-size:9px;color:#64748b;background:#111827;}
  .ru-body{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:1px;}
  .ru-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}
  .ru-stock{font-size:15px;font-weight:800;letter-spacing:.4px;color:#fff;}
  .ru-veh{font-size:13px;color:#cbd5e1;}
  .ru-vin{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;letter-spacing:.3px;color:#93c5fd;
    cursor:pointer;border-bottom:1px dashed rgba(147,197,253,.55);user-select:all;}
  .ru-vin:hover{color:#bfdbfe;}
  .ru-copied{color:#4ade80 !important;border-bottom-color:#4ade80 !important;}
  .ru-inv{font-size:11px;color:#64748b;}
  .ru-stage{font-size:12px;color:#cbd5e1;}
  .ru-parts{font-size:10px;font-weight:800;padding:1px 6px;border-radius:20px;letter-spacing:.2px;}
  .ru-parts-g{background:rgba(34,197,94,.18);color:#4ade80;border:1px solid #22c55e;}
  .ru-parts-r{background:rgba(239,68,68,.16);color:#f87171;border:1px solid #ef4444;}
  .ru-time{font-size:11px;color:#94a3b8;}
  .ru-time b{color:#e2e8f0;}
  .ru-date{font-size:11px;color:#cbd5e1;background:#111827;border:1px solid #334155;border-radius:4px;padding:0 6px;}
  .ru-right{display:flex;flex-direction:column;justify-content:center;align-items:flex-end;flex:none;}
  .ru-disp{font-size:11px;font-weight:700;text-align:right;}
  .ru-disp-on{color:#fbbf24;}
  .ru-disp-off{color:#f87171;}
  .ru-miss{color:#ef4444;font-weight:800;}
`);

// VIN click-to-copy (the VIN lives in our card, a sibling after the RV link, so a
// click never triggers RV navigation — we still stop propagation to be safe).
document.addEventListener('click', function (e) {
  const v = e.target && e.target.closest ? e.target.closest('.ru-vin') : null;
  if (!v) return;
  e.preventDefault(); e.stopPropagation();
  copyText(v.getAttribute('data-vin'), v);
}, true);

scan();
setInterval(scan, 2500);
let moT = null;
try {
  new MutationObserver(() => { clearTimeout(moT); moT = setTimeout(scan, 200); })
    .observe(document.body, { childList: true, subtree: true });
} catch (e) {}

GM_registerMenuCommand('🔁 Recon UI: switch new layout / native RV', () => {
  const off = !GM_getValue('ru_hidden', false);
  GM_setValue('ru_hidden', off);
  CACHE.clear();   // re-read fresh next time the new layout is turned back on
  scan();
  log(off ? 'switched to native RV' : 'switched to new layout');
});

log('v0.6 loaded — full-width takeover card. Standalone; not part of the Walser Recon bundle.');
})();
