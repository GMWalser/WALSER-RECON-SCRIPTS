// ==UserScript==
// @name         Recon UI (NEW — test build)
// @namespace    walser-recon-ui
// @version      0.34
// @author       Gabe
// @description  BRAND-NEW custom ReconVision UI. Completely separate from the Walser Recon Tools bundle — install this one by itself to test. Compact full-width card that takes over each bucket row, built on RV's real DOM selectors. Menu toggles back to native RV.
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/RECON_UI.user.js
// @match        https://app.reconvision.com/departments/*
// @match        https://app.tekioncloud.com/parts/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[Recon UI]';
function log(...a) { console.log(LOG, ...a); }

// Every injected element id starts "wr-theme-" so Page Themes never recolors it.
const IDP = 'wr-theme-reconui-';
const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;   // VINs exclude I, O, Q

// Filters button eligibility — mirror Picked Up Filter Order exactly:
// skip European makes (they use the Euro flow) and skip stage 3 (Detail) / 4
// (Dealership Requested Work/Diag/Comeback) cars, which are past filters.
const EURO_MAKES = ['audi', 'bmw', 'mercedes', 'porsche', 'land rover', 'jaguar', 'volkswagen', 'mini', 'volvo', 'genesis'];
const NO_FILTER_STAGES = [3, 4];
function isEuropean(text) { const t = (text || '').toLowerCase(); return EURO_MAKES.some(m => t.includes(m)); }
function filtersEligible(d) {
  if (!d.woId) return false;
  if (isEuropean(d.ymmRaw)) return false;
  const s = parseInt(d.stageNum, 10);
  return !NO_FILTER_STAGES.includes(s);
}

// ---------------------------------------------------------------------------
// TEKION OPEN — standalone port of the Walser bundle's proven receiver.
// The list runs on reconvision.com; the receiver runs on a Tekion parts tab.
// Clicking an RO# writes the request to OUR OWN GM storage (shared across all
// RECON_UI tabs). A Tekion tab already sitting on the Parts Fulfillment page
// claims it and types the RO in place (reusing that tab, on whatever monitor).
// If no such tab answers in ~3s, we open one fresh. Browsers don't let a
// userscript move a tab to another OS window, so reuse only works when the
// existing Tekion tab is already on the fulfillment page — same as the bundle.
// ---------------------------------------------------------------------------
const TEKION_FULFILL_URL = 'https://app.tekioncloud.com/parts/ro-sales/parts-fulfillment';
const RU_REQ = 'ru_tekion_ro_request', RU_ACK = 'ru_tekion_ack', RU_PENDING = 'ru_tekion_pending_ro';

if (location.hostname === 'app.tekioncloud.com') {   // receiver only — no card UI here
  setTimeout(startTekionReceiver, 500);
  return;
}

function setNativeValue(el, value) {
  const proto = Object.getPrototypeOf(el);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: value.slice(-1) }));
  el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) }));
}

// Drive Tekion's Create Fulfillment flow for one RO#. Ported from the bundle's
// battle-tested runTekionFulfillment (same selectors, retypes, option match).
function runTekionFulfillment(roNumber) {
  const TLOG = '[Recon UI Tekion]';
  let stage = 'navigateIfNeeded', attempts = 0;
  let typedInp = null, typedAt = 0, retypes = 0;
  const ROBOX = '[data-test-id^="@tekion-parts-partsRoSales-common-createGroupedPartRequestsSelect"] input.ant-v5-select-selection-search-input, [data-test-id^="@tekion-parts-partsRoSales-common-createGroupedPartRequestsSelect"] input.ant-select-search__field';
  const roBox = () => document.querySelector(ROBOX);
  const maxAttempts = 100;
  console.log(TLOG, 'starting for RO#', roNumber);
  const fire = (el) => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    ['mousedown', 'mouseup', 'click'].forEach(tp => el.dispatchEvent(new MouseEvent(tp, { bubbles: true, cancelable: true, clientX: x, clientY: y }))); };
  const tick = setInterval(() => {
    attempts++;
    if (attempts > maxAttempts) { clearInterval(tick); console.log(TLOG, 'timed out at stage', stage); return; }
    if (stage === 'navigateIfNeeded') {
      if (!location.pathname.includes('/parts/ro-sales/parts-fulfillment')) {
        GM_setValue(RU_PENDING, roNumber);
        location.href = TEKION_FULFILL_URL;
        clearInterval(tick); return;
      }
      stage = 'waitForCreateFulfillment'; return;
    }
    if (stage === 'waitForCreateFulfillment') {
      const btn = document.querySelector('[data-test-id="@tekion-parts-partsRoSales-common-createGroupedPartRequestsModalButton"]');
      if (btn) { btn.click(); stage = 'waitForRoInput'; } return;
    }
    if (stage === 'waitForRoInput') {
      const inp = roBox();
      if (inp) { fire(inp); inp.focus(); stage = 'typeIntoRoInput'; } return;
    }
    if (stage === 'typeIntoRoInput') {
      const inp = roBox();
      if (inp) { setNativeValue(inp, roNumber); typedInp = inp; typedAt = Date.now(); stage = 'waitForDropdownOption'; } return;
    }
    if (stage === 'waitForDropdownOption') {
      const opts = Array.from(document.querySelectorAll('.ant-v5-select-item-option[title="' + roNumber + '"], .ant-select-item-option[title="' + roNumber + '"]'));
      let match = opts[0] || null;
      if (!match && retypes < 4) {
        const cur = roBox(), waited = Date.now() - typedAt;
        const lost = !typedInp || !typedInp.isConnected || cur !== typedInp || (cur && cur.value !== roNumber);
        if ((lost && waited > 1500) || waited > 3000) { retypes++; console.log(TLOG, 're-typing RO, try', retypes); stage = 'waitForRoInput'; return; }
      }
      if (match) { fire(match); stage = 'waitForSubmit'; } return;
    }
    if (stage === 'waitForSubmit') {
      const btn = document.querySelector('[data-test-id="@tekion-parts-roSalesDetailedView-createGroupedPartRequestsModal-container-submitButton"]');
      if (btn && !btn.disabled) { clearInterval(tick); console.log(TLOG, 'submitting'); btn.click(); } return;
    }
  }, 250);
}

// Watch OUR storage for RO# requests; only a tab on the fulfillment page acts.
// Claim-based lock so multiple Tekion tabs never fire the same request twice.
function startTekionReceiver() {
  const MY = 'tab_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  function tryClaimAndRun(req) {
    const claimKey = 'ru_tekion_claimed_' + req.ts;
    if (GM_getValue(claimKey, null)) return;
    GM_setValue(claimKey, MY);
    setTimeout(() => {
      if (GM_getValue(claimKey, null) !== MY) return;
      GM_setValue(RU_ACK, req.ts);
      runTekionFulfillment(req.ro);
    }, 200);
  }
  const pending = GM_getValue(RU_PENDING, null);
  if (pending && location.pathname.includes('/parts/ro-sales/parts-fulfillment')) {
    GM_setValue(RU_PENDING, null);
    setTimeout(() => runTekionFulfillment(pending), 1500);
  }
  let lastSeen = 0;
  const existing = GM_getValue(RU_REQ, null);
  const fresh = location.hash.match(/ru_fresh=(\d+)/);
  if (existing && fresh && Number(fresh[1]) === existing.ts) tryClaimAndRun(existing);
  if (existing) lastSeen = existing.ts;
  function check() {
    const req = GM_getValue(RU_REQ, null);
    if (req && req.ts !== lastSeen) {
      lastSeen = req.ts;
      if (location.pathname.includes('/parts/ro-sales/parts-fulfillment')) tryClaimAndRun(req);
    }
  }
  try { if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(RU_REQ, check); } catch (e) {}
  setInterval(check, 1000);
}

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

  // note count: RV renders it inside the notes button as .item-info.count
  const ncEl = q('.info-bar__notes-button .item-info.count') || root.querySelector('.info-bar__notes-button .item-info.count');
  const notesCount = ncEl ? (parseInt((ncEl.textContent || '').replace(/\D/g, ''), 10) || 0) : 0;

  return {
    woId, stock, inv, dmsRo, vin, ymmRaw, color, mileage, tag,
    stage, stageNum, deptTime, reconTime, cycleStatus,
    dispatched, dispatchedTo, priority, estDate, estTime, notesCount,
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

// Open an RO# in Tekion. Write the request to our own GM storage; a Tekion tab
// already on the fulfillment page (running RECON_UI's receiver) claims and
// types it in place. If none answers in ~3s, open one fresh tab that drives it.
function openTekion(ro) {
  if (!ro) return;
  const ts = Date.now();
  try { GM_setValue(RU_REQ, { ro: ro, ts: ts }); } catch (e) {}
  let tries = 0;
  const iv = setInterval(() => {
    tries++;
    let ack = 0; try { ack = GM_getValue(RU_ACK, 0); } catch (e) {}
    if (ack === ts) { clearInterval(iv); log('Tekion: open tab took RO', ro); return; }
    if (tries >= 6) {                                   // ~3s, no fulfillment tab answered -> open one
      clearInterval(iv);
      const url = TEKION_FULFILL_URL + '#ru_fresh=' + ts;
      try { if (typeof GM_openInTab === 'function') { GM_openInTab(url, { active: true, insert: true }); return; } } catch (e) {}
      window.open(url, '_blank');                       // click-initiated, so not pop-up-blocked
    }
  }, 500);
}

// Filters: open the RO's edit page with #pu_filters=1. The installed Picked Up
// Filter Order + Pre-Loader scripts see that hash and auto-tick the filter
// lookups, open PartsTech, and open Tekion — the exact flow we already have.
function openFilters(wo) {
  if (!wo) return;
  // Open the edit page with the #pu_filters=1 hash; the installed Picked Up
  // Filter Order (+ Pre-Loader) then tick filters, open PartsTech, open Tekion.
  // RECON_UI runs with @grant, so plain window.open is sandboxed/blocked here —
  // GM_openInTab is the reliable opener for a granted script.
  const url = 'https://app.reconvision.com/work_orders/' + wo + '/edit#pu_filters=1';
  try { if (typeof GM_openInTab === 'function') { GM_openInTab(url, { active: true, insert: true }); return; } } catch (e) {}
  window.open(url, '_blank');
}

// Dispatch / assign: click RV's own dispatch control to open its real
// assign-technician modal (a centered Magnific Popup), then let the user pick
// the tech/vendor in RV's own UI. Safest path — we don't blind-POST.
function openDispatch(wo) {
  const link = findLink(wo);
  if (!link) { log('dispatch: row not found', wo); return; }
  const desk = link.querySelector('.desktop') || link;     // never the mobile duplicate
  const btn = desk.querySelector('.info-bar__dispatch-button')
           || desk.querySelector('[data-url*="assign_technician_modal"]');
  if (!btn) { log('dispatch: native control not found', wo); return; }
  btn.click();   // RV opens its centered assign modal; trigger position doesn't matter
}

// --- Quick assign: "Me" / unassign — ported from the RV Quick Assign script.
// Reuses the SAME saved-name localStorage key, so a name set there carries over.
// Opens RV's assign modal, selects the right radio, submits its form.
const QA_UNASSIGN_ID = '-1';
const QA_NAME_KEY = 'rv_quick_assign_my_name';
const QA_RADIO_SEL = 'input[type="radio"][name="assigne[technicians][]"]';
function qaGetName() { try { return localStorage.getItem(QA_NAME_KEY) || ''; } catch (e) { return ''; } }
function qaSaveName(n) { try { localStorage.setItem(QA_NAME_KEY, n); } catch (e) {} }
function qaClearName() { try { localStorage.removeItem(QA_NAME_KEY); } catch (e) {} }
function qaLabelFor(r) { const lab = r.id ? document.querySelector('.mfp-content label[for="' + r.id + '"]') : null; return lab ? lab.textContent.trim() : ''; }
function qaWaitFor(fn, ms) { return new Promise(res => { const s = Date.now(); (function t() { const v = fn(); if (v) return res(v); if (Date.now() - s > ms) return res(null); setTimeout(t, 100); })(); }); }

// One-time name picker (lives inside the Magnific wrapper so it keeps focus).
function qaPickName(radios) {
  return new Promise(resolve => {
    const names = [...radios].filter(r => r.value !== QA_UNASSIGN_ID).map(qaLabelFor).filter(Boolean);
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font-family:Segoe UI,sans-serif;';
    const box = document.createElement('div');
    box.style.cssText = 'background:#1a1a1a;color:#fff;border:2px solid #16a34a;border-radius:10px;padding:16px;width:340px;max-height:80vh;display:flex;flex-direction:column;gap:8px;';
    box.innerHTML = '<div style="font-weight:700;font-size:14px;">Which one is you?</div><div style="font-size:12px;color:#9ca3af;">One-time setup. Saved in this browser only. Alt+click Me later to change it.</div>';
    const search = document.createElement('input');
    search.placeholder = 'Type to filter...';
    search.style.cssText = 'padding:6px;border-radius:6px;border:1px solid #444;background:#0d0d0d;color:#fff;';
    const list = document.createElement('div');
    list.style.cssText = 'overflow:auto;display:flex;flex-direction:column;gap:4px;';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.textContent = 'Cancel';
    cancel.style.cssText = 'padding:6px;border-radius:6px;border:none;background:#444;color:#fff;cursor:pointer;';
    const done = v => { ov.remove(); resolve(v); };
    const items = names.map(n => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = n;
      b.style.cssText = 'text-align:left;padding:6px 8px;border-radius:6px;border:1px solid #333;background:#262626;color:#fff;cursor:pointer;';
      b.addEventListener('click', () => done(n));
      list.appendChild(b);
      return b;
    });
    search.addEventListener('input', () => { const q = search.value.toLowerCase(); items.forEach(b => { b.style.display = b.textContent.toLowerCase().includes(q) ? '' : 'none'; }); });
    cancel.addEventListener('click', () => done(''));
    box.append(search, list, cancel);
    ov.appendChild(box);
    ['mousedown', 'mouseup', 'click', 'keydown', 'keyup', 'keypress', 'focusin'].forEach(ev => ov.addEventListener(ev, e => e.stopPropagation()));
    (document.querySelector('.mfp-wrap') || document.body).appendChild(ov);
    setTimeout(() => search.focus(), 50);
  });
}

async function quickAssign(wo, mode, btn, forceAsk) {
  const link = findLink(wo);
  if (!link) { log('assign: row not found', wo); return; }
  const desk = link.querySelector('.desktop') || link;
  const dispatchBtn = desk.querySelector('.info-bar__dispatch-button') || desk.querySelector('[data-url*="assign_technician_modal"]');
  if (!dispatchBtn) { log('assign: native control not found', wo); return; }
  if (btn) btn.disabled = true;
  try {
    dispatchBtn.click();   // open RV's assign modal
    const radios = await qaWaitFor(() => { const l = document.querySelectorAll('.mfp-content ' + QA_RADIO_SEL); return l.length > 1 ? l : null; }, 8000);
    if (!radios) { log('assign: list never loaded'); return; }
    let radio = null;
    if (mode === 'unassign') {
      radio = [...radios].find(r => r.value === QA_UNASSIGN_ID);
    } else {
      let myName = qaGetName();
      if (!myName || forceAsk) {
        myName = await qaPickName(radios);
        if (!myName) { const x = document.querySelector('.mfp-close'); if (x) x.click(); return; }
        qaSaveName(myName);
      }
      const want = myName.toLowerCase();
      radio = [...radios].find(r => qaLabelFor(r).toLowerCase() === want);
      if (!radio) { qaClearName(); const x = document.querySelector('.mfp-close'); if (x) x.click(); alert('Your saved name was not found in the assign list. Click Me again to pick your name.'); return; }
    }
    if (!radio) { log('assign: radio not found for', mode); return; }
    radio.click();
    const form = radio.closest('form');
    if (!form) { log('assign: no form around radio'); return; }
    const submitBtn = form.querySelector('.button-area button, .button-area input[type="submit"], button[type="submit"], input[type="submit"]');
    if (submitBtn) submitBtn.click(); else form.requestSubmit();
    log('assign: submitted', mode);
  } catch (e) { log('assign error', e); }
  finally { setTimeout(() => { if (btn) btn.disabled = false; }, 2500); }
}

// --- Notes: hover to preview, click to open RV's notes modal ----------------
// Ported from RV Quick Assign. Hover fetches /work_orders/{id}/get_comments
// (same request RV makes) and shows just the notes text; click opens the full
// native notes modal. Cached 30s.
const NOTE_CACHE = {};
let noteTip = null, noteHoverT = 0, noteHideT = 0, noteCurWo = '';
function notesTip() {
  if (noteTip && noteTip.isConnected) return noteTip;
  noteTip = document.createElement('div');
  noteTip.id = IDP + 'notes-tip';
  noteTip.className = 'ru-notes-tip';
  noteTip.addEventListener('mouseenter', () => clearTimeout(noteHideT));
  noteTip.addEventListener('mouseleave', () => { noteHideT = setTimeout(hideNoteTip, 250); });
  document.body.appendChild(noteTip);
  return noteTip;
}
function hideNoteTip() { if (noteTip) noteTip.style.display = 'none'; noteCurWo = ''; }
function placeNoteTip(anchor) {
  const r = anchor.getBoundingClientRect(), t = notesTip();
  t.style.display = 'block';
  const w = t.offsetWidth, h = t.offsetHeight;
  let x = r.right + 8, y = r.top - 4;
  if (x + w > innerWidth - 8) x = Math.max(8, r.left - w - 8);
  if (y + h > innerHeight - 8) y = Math.max(8, innerHeight - h - 8);
  t.style.left = x + 'px'; t.style.top = y + 'px';
}
function notesFromModal(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = doc.querySelector('.modal-body') || doc.body;
  root.querySelectorAll('form, textarea, input, select, button, script, style, .modal-header, .modal-footer').forEach(e => e.remove());
  root.querySelectorAll('div, p, li, tr, br, h1, h2, h3, h4, h5, h6').forEach(e => e.after(doc.createTextNode('\n')));
  const lines = root.textContent.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return lines.filter((l, i) => l !== lines[i - 1]).join('\n');
}
async function loadNotes(wo) {
  const c = NOTE_CACHE[wo];
  if (c && Date.now() - c.at < 30000) return c.text;
  const r = await fetch('/work_orders/' + wo + '/get_comments', { credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
  if (!r.ok) throw new Error('RV answered ' + r.status);
  const j = await r.json();
  const text = notesFromModal(j.modal || '') || '(no notes)';
  NOTE_CACHE[wo] = { at: Date.now(), text };
  return text;
}
function openNotes(wo) {
  const link = findLink(wo);
  if (!link) { log('notes: row not found', wo); return; }
  const desk = link.querySelector('.desktop') || link;
  const btn = desk.querySelector('.info-bar__notes-button') || desk.querySelector('[data-target="#notesmodal"]');
  if (btn) { delete NOTE_CACHE[wo]; btn.click(); }   // open RV's full notes modal; drop stale cache
  else log('notes: native button not found', wo);
}

// --- "Filters ordered" flag -------------------------------------------------
// Highlight any car whose notes say filters were ordered, so it's obvious at a
// glance. We only read notes for cars that HAVE notes (RV gives the count),
// one fetch at a time in the background, cached — no hammering RV.
const FILTER_FLAG = {};   // wo -> true if a note mentions filters + ordered
const FILTER_DONE = {};   // wo -> last-checked timestamp
const filterQueue = [];
let filterBusy = false;
function filtersOrderedIn(text) {
  // any single note line that mentions both "filter" and "order"
  return String(text).split('\n').some(l => /filter/i.test(l) && /order/i.test(l));
}
function enqueueFilterCheck(wo) {
  if (!wo) return;
  if (FILTER_DONE[wo] && Date.now() - FILTER_DONE[wo] < 120000) return;   // re-check at most every 2 min
  if (filterQueue.indexOf(wo) === -1) filterQueue.push(wo);
}
async function processFilterQueue() {
  if (filterBusy) return;
  const wo = filterQueue.shift();
  if (!wo) return;
  filterBusy = true;
  try {
    const text = await loadNotes(wo);
    const was = FILTER_FLAG[wo];
    FILTER_FLAG[wo] = filtersOrderedIn(text);
    FILTER_DONE[wo] = Date.now();
    if (FILTER_FLAG[wo] !== was) { const link = findLink(wo); if (link) renderCard(link); }   // show/clear badge
  } catch (e) { FILTER_DONE[wo] = Date.now(); }
  finally { filterBusy = false; }
}
setInterval(processFilterQueue, 200);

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
    ? '<span class="ru-cyc' + cycCls + '" title="days in bucket | days at recon"><b>' + escHtml(d.deptTime) + '</b> | <b>' + escHtml(d.reconTime) + '</b></span>'
    : '';
  const date = d.estDate
    ? '<span class="ru-date" data-wo="' + escHtml(d.woId) + '" data-val="' + escHtml(d.estDate) + '" title="Click to change date">' + escHtml(d.estDate) + '</span>'
    : '<span class="ru-date ru-date-empty" data-wo="' + escHtml(d.woId) + '" data-val="" title="Click to set date">set date</span>';
  const filt = FILTER_FLAG[d.woId];   // notes say filters were ordered -> fills the Filters button
  const notes = d.woId
    ? '<span class="ru-notes' + (d.notesCount ? '' : ' ru-notes-empty') + '" data-wo="' + escHtml(d.woId) + '" title="Hover to preview notes · click to open">📝 Notes' + (d.notesCount ? ' (' + d.notesCount + ')' : '') + '</span>'
    : '';
  const disp = d.dispatched
    ? '<span class="ru-disp ru-disp-on ru-disp-link" data-wo="' + escHtml(d.woId) + '" title="Click to change dispatch">' + escHtml(d.dispatchedTo || 'Dispatched') + '</span>'
    : '<span class="ru-disp ru-disp-off ru-disp-link" data-wo="' + escHtml(d.woId) + '" title="Click to dispatch">Not dispatched</span>';

  const filtersBtn = filtersEligible(d)
    ? '<button type="button" class="ru-filtersbtn' + (filt ? ' ru-filtersbtn-on' : '') + '" data-wo="' + escHtml(d.woId) + '" title="' + (filt ? 'Filters ordered — ' : '') + 'open RO in RV + Tekion and look up filters in PartsTech">FILTERS</button>'
    : '';

  card.innerHTML =
    filtersBtn +
    photo +
    '<div class="ru-body">' +
      '<div class="ru-line">' + roBig +
        '<span class="ru-veh">' + escHtml(d.ymmRaw || '') + '</span>' + mi + tag + parts + '</div>' +
      '<div class="ru-line">' + stock + vin + inv + '</div>' +
      '<div class="ru-line">' + stage + cyc + date + notes + '</div>' +
    '</div>' +
    '<div class="ru-right">' + disp +
      '<div class="ru-qa-row">' +
        '<button type="button" class="ru-qa ru-qa-me" data-wo="' + escHtml(d.woId) + '" title="Assign this RO to me (Alt+click to change your name)">Me</button>' +
        '<button type="button" class="ru-qa ru-qa-un" data-wo="' + escHtml(d.woId) + '" title="Unassign this RO">✕</button>' +
      '</div>' +
    '</div>';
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
  // Only rebuild the card when the data actually changed. Rebuilding every scan
  // (and on every DOM mutation) churned the card constantly, which tore down the
  // Notes node mid-hover so the preview never fired. Skip when unchanged.
  const sig = JSON.stringify(d) + (FILTER_FLAG[d.woId] ? '|F' : '');
  if (card.dataset.sig !== sig) { fillCard(card, d); card.dataset.sig = sig; }
  if (d.notesCount > 0) enqueueFilterCheck(d.woId);   // background-check notes for "filters ordered"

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
  .ru-filtersbtn{align-self:center;height:92px;writing-mode:vertical-rl;text-orientation:upright;display:flex;
    align-items:center;justify-content:center;flex:none;width:22px;padding:0;margin-right:-18px;
    letter-spacing:0;line-height:1.05;overflow:hidden;border:1.5px solid #5c7aa0;border-radius:7px;cursor:pointer;
    background:transparent;color:#8aa6c6;font-weight:800;font-size:11px;
    font-family:"Segoe UI",sans-serif;white-space:nowrap;transition:background .12s,color .12s,border-color .12s;}
  .ru-filtersbtn:hover{background:rgba(92,122,160,.16);}
  .ru-filtersbtn-on{background:#3e5c80;color:#dbe4f0;border-color:#3e5c80;}   /* filters ordered -> solid fill */
  .ru-filtersbtn-on:hover{background:#486a94;}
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
  .ru-cyc{font-size:16px;color:#94a3b8;background:#111827;border:1px solid #334155;border-radius:20px;padding:2px 12px;}
  .ru-cyc b{color:#e2e8f0;}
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
  .ru-disp-on{color:#7dd3fc;}                 /* assigned — soft sky accent, on theme */
  .ru-disp-off{color:#f87171;}                /* not dispatched — muted warn red */
  .ru-disp-link{cursor:pointer;}
  .ru-disp-link:hover{text-decoration:underline;filter:brightness(1.15);}
  .ru-qa-row{display:flex;gap:6px;margin-top:8px;justify-content:flex-end;}
  .ru-qa{height:28px;min-width:34px;padding:0 11px;border-radius:6px;cursor:pointer;font-weight:800;font-size:13px;
    border:1px solid #475569;background:#1e293b;color:#cbd5e1;transition:border-color .12s,color .12s,background .12s;}
  .ru-qa:hover{border-color:#38bdf8;color:#fff;background:#223047;}
  .ru-qa:disabled{background:#334155;border-color:#475569;color:#94a3b8;cursor:wait;}
  .ru-notes{font-size:15px;color:#cbd5e1;background:#111827;border:1px solid #334155;border-radius:6px;padding:2px 10px;cursor:pointer;}
  .ru-notes:hover{border-color:#38bdf8;color:#fff;}
  .ru-notes-empty{opacity:.55;}
  .ru-notes-tip{position:fixed;z-index:2147483645;max-width:440px;min-width:200px;max-height:340px;overflow:auto;
    background:#111827;color:#f3f4f6;border:1px solid #475569;border-radius:8px;padding:8px 10px;
    font:13px/1.45 "Segoe UI",Arial,sans-serif;white-space:pre-wrap;box-shadow:0 6px 24px rgba(0,0,0,.55);display:none;}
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
  const fb = e.target.closest('.ru-filtersbtn');
  if (fb) { e.preventDefault(); e.stopPropagation(); openFilters(fb.getAttribute('data-wo')); return; }
  const qme = e.target.closest('.ru-qa-me');
  if (qme) { e.preventDefault(); e.stopPropagation(); quickAssign(qme.getAttribute('data-wo'), 'me', qme, e.altKey); return; }
  const qun = e.target.closest('.ru-qa-un');
  if (qun) { e.preventDefault(); e.stopPropagation(); quickAssign(qun.getAttribute('data-wo'), 'unassign', qun); return; }
  const dp = e.target.closest('.ru-disp-link');
  if (dp) { e.preventDefault(); e.stopPropagation(); openDispatch(dp.getAttribute('data-wo')); return; }
  const nt = e.target.closest('.ru-notes');
  if (nt) { e.preventDefault(); e.stopPropagation(); hideNoteTip(); openNotes(nt.getAttribute('data-wo')); return; }
}, true);

// Hover a card's Notes chip -> preview its notes in a tooltip.
document.addEventListener('mouseover', e => {
  const n = e.target.closest && e.target.closest('.ru-notes');
  if (!n) return;
  const wo = n.getAttribute('data-wo'); if (!wo) return;
  clearTimeout(noteHideT);
  if (noteCurWo === wo) return;
  clearTimeout(noteHoverT);
  noteHoverT = setTimeout(async () => {
    noteCurWo = wo; const t = notesTip();
    t.textContent = 'Loading notes\u2026'; placeNoteTip(n);
    try { const text = await loadNotes(wo); if (noteCurWo === wo) { t.textContent = text; placeNoteTip(n); } }
    catch (err) { if (noteCurWo === wo) { t.textContent = 'Could not load notes (' + err.message + ')'; placeNoteTip(n); } }
  }, 350);
}, true);
document.addEventListener('mouseout', e => {
  const n = e.target.closest && e.target.closest('.ru-notes');
  if (!n || (e.relatedTarget && n.contains(e.relatedTarget))) return;
  clearTimeout(noteHoverT);
  noteHideT = setTimeout(hideNoteTip, 250);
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

log('v0.34 loaded — Filters opens via GM_openInTab (window.open is sandboxed under @grant); letters shrunk to fit. Standalone; not part of the Walser Recon bundle.');
})();
