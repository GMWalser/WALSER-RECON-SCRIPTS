// ==UserScript==
// @name         Recon UI (NEW — test build)
// @namespace    walser-recon-ui
// @version      0.20
// @author       Gabe
// @description  BRAND-NEW custom ReconVision UI. Completely separate from the Walser Recon Tools bundle — install this one by itself to test. Compact full-width card that takes over each bucket row, built on RV's real DOM selectors. Menu toggles back to native RV.
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @match        https://app.reconvision.com/departments/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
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

// Open an RO# in Tekion. The "Tekion RO Fulfillment Opener" script (installed
// separately, @match app.tekioncloud.com/parts/*) auto-drives the search when
// the page loads with #rv_ro=<RO#> in the hash — so we just open that URL.
// Standalone: no shared GM storage with the Walser bundle needed.
function openTekion(ro) {
  if (!ro) return;
  const url = 'https://app.tekioncloud.com/parts/ro-sales/parts-fulfillment#rv_ro=' + encodeURIComponent(ro);
  try { if (typeof GM_openInTab === 'function') { GM_openInTab(url, { active: true, insert: true }); return; } } catch (e) {}
  window.open(url, '_blank');   // click-initiated, so not pop-up-blocked
}

// --- Editable estimate date -------------------------------------------------
// Reuse RV's OWN date field + calendar: on click we move RV's native date form
// (its datepicker and CSRF token intact) into our card. The user picks a date in
// RV's own pop-up calendar, and RV's own form submits (change_estimate_date),
// reloading with the new date. Time inputs ride along unchanged. On cancel we
// move the form back where it was.
function findLink(wo) { return Array.from(document.querySelectorAll('a.work-order-link')).find(a => getWoId(a) === wo); }

function beginDateEdit(chip) {
  if (chip.classList.contains('ru-editing')) return;
  const wo = chip.getAttribute('data-wo') || '';
  const cur = chip.getAttribute('data-val') || '';
  const link = findLink(wo);
  if (!link) { log('date: row not found', wo); return; }
  const desk = link.querySelector('.desktop') || link;            // never the mobile duplicate
  const dateInput = desk.querySelector('[name^="estimate_date-"]');
  const form = dateInput && dateInput.closest('form');
  if (!dateInput || !form) { log('date: native form not found', wo); return; }

  // remember the form's home so we can put it back on cancel
  const home = document.createComment('ru-dateform-home');
  form.parentNode.insertBefore(home, form);

  chip.classList.add('ru-editing');
  chip.textContent = '';
  chip.appendChild(form);
  form.classList.add('ru-dateform');
  const timeForm = form.querySelector('.time-form');
  if (timeForm) timeForm.style.display = 'none';   // hide time, keep it in the form (unchanged on submit)

  let done = false;
  const restore = () => {
    if (timeForm) timeForm.style.display = '';
    form.classList.remove('ru-dateform');
    if (home.parentNode) { home.parentNode.insertBefore(form, home); home.remove(); }
    chip.classList.remove('ru-editing');
    chip.textContent = cur || 'set date';
  };
  const commit = () => { if (done) return; done = true; try { form.submit(); } catch (e) { log('date submit failed', e); restore(); } };

  dateInput.addEventListener('change', commit, { once: true });
  dateInput.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') commit();
    else if (ev.key === 'Escape') { if (!done) { done = true; restore(); } }
  });

  dateInput.focus();
  try { dateInput.click(); } catch (e) {}   // open RV's own datepicker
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
  let vin;
  if (d.vin) {
    const last8 = d.vin.slice(-8);          // the 8 everyone reads/types
    const front = d.vin.slice(0, -8);
    vin = '<span class="ru-vin" data-vin="' + escHtml(d.vin) + '" title="Click to copy VIN">' +
            escHtml(front) + '<b class="ru-vin8">' + escHtml(last8) + '</b></span>';
  } else {
    vin = '<span class="ru-miss">no VIN</span>';
  }
  const inv = d.inv ? '<span class="ru-inv">' + escHtml(d.inv) + '</span>' : '';
  // RO# is the big primary (that's what Parts works from)
  const roBig = d.dmsRo
    ? '<span class="ru-ro-big ru-ro-link" data-ro="' + escHtml(d.dmsRo) + '" title="Click to open RO# ' + escHtml(d.dmsRo) + ' in Tekion"><span class="ru-lbl">RO#</span> ' + escHtml(d.dmsRo) + '</span>'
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
  if (card.querySelector('.ru-editing')) return;   // date being edited — don't clobber the native form
  fillCard(card, d);

  // take over the row: collapse the native box, hide native children, keep our card
  root.classList.add('ru-taken');
  Array.from(root.children).forEach(ch => {
    if (ch === card) return;
    if (ch.style.display !== 'none') ch.style.display = 'none';
  });
}

// --- Find box ---------------------------------------------------------------
// One floating input. Type an RO#, stock#, inv#, or VIN (space = AND) and rows
// whose card.dataset.find doesn't match all terms get hidden. No new reads —
// we match the exact data each card already carries.
let findInput = null;

function applyFilter() {
  if (!findInput) return;
  const terms = (findInput.value || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
  let shown = 0, total = 0;
  document.querySelectorAll('a.work-order-link').forEach(link => {
    const root = rowRoot(link);
    const card = root.querySelector(':scope > .ru-card');
    if (!card) return;
    total++;
    const hay = card.dataset.find || '';
    const show = !terms.length || terms.every(t => hay.indexOf(t) !== -1);
    root.classList.toggle('ru-filtered-out', !show);
    if (show) shown++;
  });
  const c = document.getElementById(IDP + 'findcount');
  if (c) c.textContent = terms.length ? (shown + ' of ' + total) : '';
}

function ensureFindBar() {
  if (document.getElementById(IDP + 'findbar')) { findInput = document.getElementById(IDP + 'find'); return; }
  const firstLink = document.querySelector('a.work-order-link');
  if (!firstLink) return;                         // no rows yet — place it next pass
  const firstRow = rowRoot(firstLink);
  const bar = document.createElement('div');
  bar.id = IDP + 'findbar';
  bar.innerHTML =
    '<input id="' + IDP + 'find" type="search" placeholder="Find by RO#, stock#, or VIN…" autocomplete="off">' +
    '<span id="' + IDP + 'findcount" class="ru-findcount"></span>';
  firstRow.parentNode.insertBefore(bar, firstRow);   // in-flow at top of the list, scrolls with page
  findInput = bar.querySelector('#' + IDP + 'find');
  findInput.addEventListener('input', applyFilter);
  findInput.addEventListener('keydown', ev => { if (ev.key === 'Escape') { findInput.value = ''; applyFilter(); } });
}

function scan() {
  if (GM_getValue('ru_hidden', false)) {                      // native RV on -> no find box, no filter
    document.querySelectorAll('a.work-order-link').forEach(renderCard);
    const bar = document.getElementById(IDP + 'findbar'); if (bar) bar.style.display = 'none';
    document.querySelectorAll('.ru-filtered-out').forEach(r => r.classList.remove('ru-filtered-out'));
    return;
  }
  ensureFindBar();
  const bar = document.getElementById(IDP + 'findbar'); if (bar) bar.style.display = '';
  document.querySelectorAll('a.work-order-link').forEach(renderCard);
  applyFilter();                                              // re-apply after re-render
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
  .ru-ro-link{cursor:pointer;}
  .ru-ro-link:hover{color:#38bdf8;text-decoration:underline;}
  .ru-lbl{font-size:12px;font-weight:700;color:#64748b;letter-spacing:.5px;text-transform:uppercase;}
  .ru-veh{font-size:20px;color:#cbd5e1;}
  .ru-tag2{font-size:14px;font-weight:800;letter-spacing:.3px;color:#e2e8f0;background:#1e293b;border:1px solid #475569;border-radius:6px;padding:2px 10px;}
  .ru-vin{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;letter-spacing:.3px;color:#93c5fd;
    cursor:pointer;border-bottom:1px dashed rgba(147,197,253,.55);}
  .ru-vin:hover{color:#bfdbfe;}
  .ru-vin8{color:#fff !important;font-weight:800;}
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
  .ru-date.ru-editing{padding:0;border:0;background:none;}
  .ru-dateform{display:inline-flex !important;align-items:center;margin:0 !important;padding:0 !important;}
  .ru-dateform *{display:none !important;}                               /* nuke everything... */
  .ru-dateform .date-form{display:inline-flex !important;align-items:center;margin:0 !important;padding:0 !important;}
  .ru-dateform .estimate-date{display:inline-block !important;background:none !important;margin:0 !important;padding:0 !important;}
  .ru-dateform input.estimate-date{display:inline-block !important;font-size:16px;padding:3px 8px;border-radius:6px;border:1px solid #38bdf8;background:#0b1220 !important;color:#e2e8f0 !important;width:120px;text-align:center;}  /* ...re-show only the date input */
  .ru-right{display:flex;flex-direction:column;justify-content:center;align-items:flex-end;flex:none;}
  .ru-disp{font-size:18px;font-weight:700;text-align:right;}
  .ru-disp-on{color:#fbbf24;}
  .ru-disp-off{color:#f87171;}
  .ru-miss{color:#ef4444;font-weight:800;}
  #${IDP}findbar{display:flex;align-items:center;gap:12px;box-sizing:border-box;width:100%;
    margin:0 0 12px 0;padding:10px 16px;background:#0b1220;border:1px solid #38bdf8;border-radius:11px;
    box-shadow:0 2px 10px rgba(0,0,0,.3);font-family:"Segoe UI",system-ui,sans-serif;}
  #${IDP}findbar input{font-size:18px;padding:8px 14px;width:360px;border-radius:8px;border:1px solid #334155;
    background:#111827;color:#e2e8f0;outline:none;}
  #${IDP}findbar input::placeholder{color:#64748b;}
  #${IDP}findbar input:focus{border-color:#38bdf8;}
  .ru-findcount{font-size:16px;color:#38bdf8;font-weight:800;min-width:66px;text-align:center;}
  .ru-filtered-out{display:none !important;}
`);

// VIN click-to-copy (lives in our card — not inside the RV link — so no navigation)
document.addEventListener('click', function (e) {
  if (!e.target || !e.target.closest) return;
  const ro = e.target.closest('.ru-ro-link');
  if (ro) { e.preventDefault(); e.stopPropagation(); openTekion(ro.getAttribute('data-ro')); return; }
  const v = e.target.closest('.ru-vin');
  if (v) { e.preventDefault(); e.stopPropagation(); copyText(v.getAttribute('data-vin'), v); return; }
  const dt = e.target.closest('.ru-date');
  if (dt && !dt.classList.contains('ru-editing')) { e.preventDefault(); e.stopPropagation(); beginDateEdit(dt); return; }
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

log('v0.20 loaded — click RO# to open it in Tekion (#rv_ro hash). Standalone; not part of the Walser Recon bundle.');
})();
