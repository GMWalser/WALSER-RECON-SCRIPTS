// ==UserScript==
// @name         Recon UI (NEW — test build)
// @namespace    walser-recon-ui
// @version      0.11
// @author       Gabe
// @description  BRAND-NEW custom ReconVision UI. Completely separate from the Walser Recon Tools bundle — install this one by itself to test. Compact full-width card that takes over each bucket row, built on RV's real DOM selectors. Menu toggles back to native RV.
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

// Every injected element id starts "wr-theme-" so Page Themes never recolors it.
const IDP = 'wr-theme-reconui-';
const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;   // VINs exclude I, O, Q

// ---------------------------------------------------------------------------
// DATA LAYER — exact selectors confirmed from real RV bucket-page HTML.
// Row = div.info-bar.content__block > div#vehicle-info-bar > (.priority-bar + a.work-order-link).
// Each row's data is duplicated in a.work-order-link > .desktop AND .mobile
// (same input ids!), so all reads are scoped to .desktop.
// ---------------------------------------------------------------------------
function txt(el) { return el ? (el.textContent || '').trim() : ''; }

function getWoId(link) {
  const m = (link.getAttribute('href') || '').match(/\/work_orders\/(\d+)/);
  return m ? m[1] : '';
}

// The whole row block (holds the priority bar, the link, and the priority popup).
function rowRoot(link) {
  return link.closest('.info-bar.content__block')
      || link.closest('#vehicle-info-bar')
      || link.parentElement || link;
}

function getPhoto(scope) {
  for (const img of scope.querySelectorAll('img')) {
    const s = img.currentSrc || img.getAttribute('src');
    if (s) return s;
  }
  return '';
}

// Parts status: mirror the badge another Walser script injects
// (PARTS_ORDER_SCANNER = .pos-flag-tag, SAFETY_INSPECTION_SCANNER = .safety-flag-tag).
function getParts(root) {
  const tag = root.querySelector('.pos-flag-tag, .safety-flag-tag');
  if (!tag) return null;
  const t = (tag.textContent || '').trim();
  if (!t) return null;
  const green = (tag.classList.contains('pos-green') || /✓/.test(t)) && !/NOT\s*QUOTED/i.test(t);
  return { text: t, green: green };
}

function extractRow(link) {
  const root = rowRoot(link);
  const desk = link.querySelector('.desktop') || link;   // avoid the mobile duplicate
  const woId = getWoId(link);
  const q = s => desk.querySelector(s);
  const t = s => txt(q(s));

  // priority: div.priority-bar.{critical|high|medium|low} (sibling of the link)
  const pbar = root.querySelector('.priority-bar');
  const priority = pbar ? ((pbar.className.match(/priority-bar\s+([a-z]+)/i) || [])[1] || '').toLowerCase() : '';

  // stock: first <div> of the stock cell (ignore any injected button)
  let stock = '';
  const sc = q('.info-bar__item--stock');
  if (sc) { const d = sc.querySelector('div'); stock = d ? d.textContent.trim() : sc.textContent.trim(); }

  const invM = t('.info-bar__item--inv').toUpperCase().match(/WAL\s*(\d+)/);
  const inv = invM ? 'WAL' + invM[1] : '';

  // DMS RO#: last <div> of the RO cell (layout: literal, &nbsp; spacer, value)
  let dmsRo = '';
  const rc = q('.info-bar__item--repair-order-number');
  if (rc) { const dv = rc.querySelector('div:last-child'); dmsRo = dv ? dv.textContent.trim() : ''; if (!/\d/.test(dmsRo)) dmsRo = ''; }

  let vin = (t('.first-nine-vin') + t('.rest-of-vin')).toUpperCase().replace(/\s+/g, '');
  if (VIN_RE.test(vin)) vin = vin.match(VIN_RE)[0];
  else { const m = t('.info-bar__item--vin').toUpperCase().replace(/\s+/g, '').match(VIN_RE); vin = m ? m[0] : ''; }

  const ymmRaw = t('.info-bar__item--make').replace(/\s+/g, ' ');
  const color = t('.info-bar__item--color');                       // optional
  const mileage = t('.info-bar__item--mileage').replace(/\s*Miles\s*$/i, '');
  const tag = t('.info-bar__item-tag .pill-white');
  const stage = t('.info-bar__item--type').replace(/\s+/g, ' ');
  const stageNum = (stage.match(/^(\d+)/) || [])[1] || '';
  const deptTime = t('.info-bar__item--cycle-times .dept-time');   // in current bucket
  const reconTime = t('.info-bar__item--cycle-times .recon-time'); // total at recon

  // cycle pill status: plain=ok, stale-pill=warning, critical-pill=critical
  const cPill = q('.info-bar__item--cycle-times .pill-white');
  const cycleStatus = cPill
    ? (cPill.classList.contains('critical-pill') ? 'crit' : cPill.classList.contains('stale-pill') ? 'warn' : '')
    : '';

  const techEl = q('.info-bar__item-dispatched-to span.tech-dispatched');
  const dispatched = !!techEl;
  const dispatchedTo = techEl ? techEl.textContent.trim().replace(/\s+/g, ' ') : '';

  const di = q('[name^="estimate_date-"]'); const estDate = di ? (di.value || '').trim() : '';
  const ti = q('[name^="estimate_time-"]'); const estTime = ti ? (ti.value || '').trim() : '';

  return {
    woId, stock, inv, dmsRo, vin, ymmRaw, color, mileage, tag,
    stage, stageNum, deptTime, reconTime, cycleStatus,
    dispatched, dispatchedTo, priority, estDate, estTime,
    photo: getPhoto(desk), parts: getParts(root),
  };
}

function copyText(text, el) {
  const done = () => { if (el) { el.classList.add('ru-copied'); setTimeout(() => el.classList.remove('ru-copied'), 800); } };
  const fallback = () => {
    try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); done(); } catch (e) {}
  };
  try { navigator.clipboard.writeText(text).then(done).catch(fallback); } catch (e) { fallback(); }
}

// --- Editable estimate date -------------------------------------------------
// RV's date is a native Rails form (work_order_action=change_estimate_date) with
// its CSRF token already inside. We set the native input and submit RV's own
// form — the exact native path — which reloads the page with the new date.
// The estimate_time inputs are left untouched, so only the date changes.
function mdyToIso(s) { const m = (s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') : ''; }
function isoToMdy(s) { const m = (s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? m[2] + '/' + m[3] + '/' + m[1] : ''; }

function saveDate(woId, mdy) {
  const link = Array.from(document.querySelectorAll('a.work-order-link')).find(a => getWoId(a) === woId);
  if (!link) { log('saveDate: row not found', woId); return; }
  const desk = link.querySelector('.desktop') || link;            // never the mobile duplicate
  const input = desk.querySelector('[name^="estimate_date-"]');
  const form = input && input.closest('form');
  if (!input || !form) { log('saveDate: date form not found', woId); return; }
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, mdy);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  log('saving date', woId, '->', mdy);
  form.submit();   // native RV POST; page reloads with the new date
}

function beginDateEdit(el) {
  const cur = el.getAttribute('data-val') || '';   // MM/DD/YYYY (may be '')
  const wo = el.getAttribute('data-wo') || '';
  const inp = document.createElement('input');
  inp.type = 'date';
  inp.className = 'ru-date-input';
  const iso = mdyToIso(cur);
  if (iso) inp.value = iso;
  el.textContent = '';
  el.appendChild(inp);
  inp.focus();
  try { inp.showPicker && inp.showPicker(); } catch (e) {}

  let done = false;
  const finish = (commit) => {
    if (done) return; done = true;
    if (commit && inp.value) {
      const mdy = isoToMdy(inp.value);
      if (mdy && mdy !== cur) { saveDate(wo, mdy); return; }   // reloads the page
    }
    el.textContent = cur || 'set date';   // revert
  };
  inp.addEventListener('change', () => finish(true));
  inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => setTimeout(() => finish(false), 150));
}

// ---------------------------------------------------------------------------
// RENDER LAYER — compact full-width card that takes over the native row.
// Reads work on hidden elements (textContent / input.value), so we re-read
// every pass (always fresh) and never cache.
// ---------------------------------------------------------------------------
function escHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function commas(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

function fillCard(card, d) {
  card.className = 'ru-card' + (d.priority ? ' ru-prio-' + d.priority : '');
  card.dataset.find = [d.stock, d.inv, d.dmsRo, d.vin, d.woId].filter(Boolean).join(' ').toUpperCase();

  const photo = d.photo
    ? '<img class="ru-photo" src="' + escHtml(d.photo) + '" alt="">'
    : '<div class="ru-photo ru-photo-none">no photo</div>';
  const tag = d.tag ? '<span class="ru-tag2">' + escHtml(d.tag) + '</span>' : '';
  const parts = d.parts
    ? '<span class="ru-parts ' + (d.parts.green ? 'ru-parts-g' : 'ru-parts-r') + '">' + escHtml(d.parts.text) + '</span>'
    : '';
  const vin = d.vin
    ? '<span class="ru-vin" data-vin="' + escHtml(d.vin) + '" title="Click to copy VIN">' + escHtml(d.vin) + '</span>'
    : '<span class="ru-miss">no VIN</span>';
  const inv = d.inv ? '<span class="ru-inv">' + escHtml(d.inv) + '</span>' : '';
  // RO# is the big primary (that's what Parts works from)
  const roBig = d.dmsRo
    ? '<span class="ru-ro-big"><span class="ru-lbl">RO#</span> ' + escHtml(d.dmsRo) + '</span>'
    : '<span class="ru-ro-big ru-ro-no"><span class="ru-lbl">RO#</span> —</span>';
  const stock = d.stock ? '<span class="ru-stock"><span class="ru-lbl">Stock</span> ' + escHtml(d.stock) + '</span>' : '';
  const mi = d.mileage ? '<span class="ru-mi">' + escHtml(commas(d.mileage)) + ' mi</span>' : '';
  const stage = d.stage ? '<span class="ru-stage">' + escHtml(d.stage) + '</span>' : '';
  const cycCls = d.cycleStatus === 'crit' ? ' ru-time-crit' : d.cycleStatus === 'warn' ? ' ru-time-warn' : '';
  const cyc = d.deptTime
    ? '<span class="ru-time' + cycCls + '"><b>' + escHtml(d.deptTime) + '</b> days in bucket · <b>' + escHtml(d.reconTime) + '</b> at recon</span>'
    : '';
  const date = d.estDate
    ? '<span class="ru-date" data-wo="' + escHtml(d.woId) + '" data-val="' + escHtml(d.estDate) + '" title="Click to change date">' + escHtml(d.estDate) + '</span>'
    : '<span class="ru-date ru-date-empty" data-wo="' + escHtml(d.woId) + '" data-val="" title="Click to set date">set date</span>';
  const disp = d.dispatched
    ? '<span class="ru-disp ru-disp-on">' + escHtml(d.dispatchedTo || 'Dispatched') + '</span>'
    : '<span class="ru-disp ru-disp-off">Not dispatched</span>';

  card.innerHTML =
    photo +
    '<div class="ru-body">' +
      '<div class="ru-line">' + roBig +
        '<span class="ru-veh">' + escHtml(d.ymmRaw || '') + '</span>' + mi + tag + parts + '</div>' +
      '<div class="ru-line">' + stock + vin + inv + '</div>' +
      '<div class="ru-line">' + stage + cyc + date + '</div>' +
    '</div>' +
    '<div class="ru-right">' + disp + '</div>';
}

function renderCard(link) {
  const root = rowRoot(link);
  const existing = root.querySelector(':scope > .ru-card');

  if (GM_getValue('ru_hidden', false)) {   // Recon UI OFF -> restore native RV
    if (existing) existing.remove();
    root.classList.remove('ru-taken');
    Array.from(root.children).forEach(ch => { if (ch.style && ch.style.display === 'none') ch.style.display = ''; });
    return;
  }

  const d = extractRow(link);
  if (!d.woId && !d.stock && !d.ymmRaw) return;   // not rendered yet

  let card = existing;
  if (!card) {
    card = document.createElement('div');
    card.id = IDP + 'card-' + (d.woId || Math.random().toString(36).slice(2));
    root.appendChild(card);
  }
  if (card.querySelector('.ru-date-input')) return;   // date being edited — don't clobber it
  fillCard(card, d);

  // take over the row: collapse the native box, hide native children, keep our card
  root.classList.add('ru-taken');
  Array.from(root.children).forEach(ch => {
    if (ch === card) return;
    if (ch.style.display !== 'none') ch.style.display = 'none';
  });
}

function scan() {
  document.querySelectorAll('a.work-order-link').forEach(renderCard);
}

// ---------------------------------------------------------------------------
GM_addStyle(`
  .ru-taken{display:block !important;width:100% !important;min-height:0 !important;height:auto !important;
    max-height:none !important;flex:1 1 100% !important;
    padding:0 !important;margin:0 !important;border:0 !important;background:none !important;box-shadow:none !important;}
  .ru-card{display:flex;align-items:center;gap:18px;width:100%;box-sizing:border-box;
    font-family:"Segoe UI",system-ui,sans-serif;
    margin:0 0 9px 0;padding:16px 22px;border:1px solid #334155;border-left:7px solid #475569;
    border-radius:10px;background:#0b1220;color:#e2e8f0;box-shadow:0 1px 6px rgba(0,0,0,.3);}
  .ru-prio-critical{border-left-color:#ef4444;background:linear-gradient(90deg,rgba(239,68,68,.17),#0b1220 300px);}
  .ru-prio-high{border-left-color:#f97316;background:linear-gradient(90deg,rgba(249,115,22,.16),#0b1220 300px);}
  .ru-prio-medium{border-left-color:#eab308;background:linear-gradient(90deg,rgba(234,179,8,.13),#0b1220 300px);}
  .ru-prio-low{border-left-color:#64748b;}
  .ru-photo{height:92px;width:124px;object-fit:cover;border-radius:7px;border:1px solid #334155;flex:none;}
  .ru-photo-none{display:flex;align-items:center;justify-content:center;font-size:13px;color:#64748b;background:#111827;}
  .ru-body{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:7px;}
  .ru-line{display:flex;align-items:center;gap:14px;flex-wrap:wrap;min-width:0;}
  .ru-ro-big{font-size:26px;font-weight:800;letter-spacing:.4px;color:#fff;}
  .ru-ro-big.ru-ro-no{color:#f87171;}
  .ru-lbl{font-size:12px;font-weight:700;color:#64748b;letter-spacing:.5px;text-transform:uppercase;}
  .ru-veh{font-size:20px;color:#cbd5e1;}
  .ru-tag2{font-size:14px;font-weight:800;letter-spacing:.3px;color:#e2e8f0;background:#1e293b;border:1px solid #475569;border-radius:6px;padding:2px 10px;}
  .ru-vin{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;letter-spacing:.3px;color:#93c5fd;
    cursor:pointer;border-bottom:1px dashed rgba(147,197,253,.55);}
  .ru-vin:hover{color:#bfdbfe;}
  .ru-copied{color:#4ade80 !important;border-bottom-color:#4ade80 !important;}
  .ru-stock{font-size:16px;color:#cbd5e1;font-weight:700;}
  .ru-inv{font-size:16px;color:#64748b;}
  .ru-mi{font-size:16px;color:#94a3b8;}
  .ru-stage{font-size:18px;color:#cbd5e1;}
  .ru-parts{font-size:14px;font-weight:800;padding:3px 10px;border-radius:20px;letter-spacing:.2px;}
  .ru-parts-g{background:rgba(34,197,94,.18);color:#4ade80;border:1px solid #22c55e;}
  .ru-parts-r{background:rgba(239,68,68,.16);color:#f87171;border:1px solid #ef4444;}
  .ru-time{font-size:17px;color:#94a3b8;}
  .ru-time b{color:#e2e8f0;}
  .ru-time-warn,.ru-time-warn b{color:#fbbf24;}
  .ru-time-crit,.ru-time-crit b{color:#f87171;}
  .ru-date{font-size:17px;color:#cbd5e1;background:#111827;border:1px solid #334155;border-radius:6px;padding:2px 10px;cursor:pointer;}
  .ru-date:hover{border-color:#38bdf8;color:#fff;}
  .ru-date-empty{color:#64748b;font-style:italic;}
  .ru-date-input{font-size:16px;padding:1px 4px;border-radius:5px;border:1px solid #38bdf8;background:#0b1220;color:#e2e8f0;font-family:inherit;color-scheme:dark;}
  .ru-right{display:flex;flex-direction:column;justify-content:center;align-items:flex-end;flex:none;}
  .ru-disp{font-size:18px;font-weight:700;text-align:right;}
  .ru-disp-on{color:#fbbf24;}
  .ru-disp-off{color:#f87171;}
  .ru-miss{color:#ef4444;font-weight:800;}
`);

// VIN click-to-copy (lives in our card — not inside the RV link — so no navigation)
document.addEventListener('click', function (e) {
  if (!e.target || !e.target.closest) return;
  const v = e.target.closest('.ru-vin');
  if (v) { e.preventDefault(); e.stopPropagation(); copyText(v.getAttribute('data-vin'), v); return; }
  const dt = e.target.closest('.ru-date');
  if (dt && !dt.querySelector('.ru-date-input')) { e.preventDefault(); e.stopPropagation(); beginDateEdit(dt); return; }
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
  scan();
  log(off ? 'switched to native RV' : 'switched to new layout');
});

log('v0.11 loaded — click-to-edit date (writes back through RV form). Standalone; not part of the Walser Recon bundle.');
})();
