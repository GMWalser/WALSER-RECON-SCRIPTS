// ==UserScript==
// @name         Stock + VIN Quick Copy
// @namespace    reconclipboard
// @version      2.2
// @author       Gabe
// @description  Re-orders each dashboard row into a quick-to-read sequence (photo, DMS RO#, Stock#, VIN, vehicle, mileage, Inv#, inspection+date, cycle time, dispatch/buttons, tag last) by MOVING the real elements so the order is guaranteed. Hides the estimate time, makes Stock# a one-click copy chip, and makes the VIN click-to-copy.
// @match        https://app.reconvision.com/departments/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[Stock+VIN]';
function log(...a) { console.log(LOG, ...a); }

const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;      // VINs exclude I, O, Q

function escHtml(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

// text that belongs directly to an element (ignores text inside child buttons)
function directText(el) {
  let t = '';
  el.childNodes.forEach(n => { if (n.nodeType === 3) t += n.textContent; });
  return t.trim();
}

function getVin(link) {
  const vEl = link.querySelector('.info-bar__item--vin');
  if (vEl) {
    const s = (vEl.innerText || '').toUpperCase().replace(/\s+/g, '');
    const m = s.match(VIN_RE);
    if (m) return m[0];
  }
  const all = (link.innerText || '').toUpperCase().replace(/\s+/g, '');
  const m2 = all.match(VIN_RE);
  return m2 ? m2[0] : '';
}

// ---- copy + flash ----
function copyText(text, chip, ico) {
  const done = () => {
    const prev = ico.textContent;
    ico.textContent = '✓';
    chip.classList.add('wr-sv-copied');
    setTimeout(() => { ico.textContent = prev; chip.classList.remove('wr-sv-copied'); }, 1100);
  };
  const fb = () => { try { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); done(); } catch (e) {} };
  try { navigator.clipboard.writeText(text).then(done, fb); } catch (e) { fb(); }
}
function chipButton(cls, value, title) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.title = title;
  const ico = document.createElement('span');
  ico.className = 'wr-sv-ico';
  ico.textContent = '📋';
  btn.innerHTML = '<span class="wr-sv-val">' + escHtml(value) + '</span>';
  btn.appendChild(ico);
  btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); copyText(value, btn, ico); });
  return btn;
}

// ---- decorate pieces ----
function decorateStock(stock) {
  if (stock.classList.contains('wr-sv')) return;
  const num = directText(stock);
  if (!num) return;
  stock.classList.add('wr-sv');
  Array.from(stock.childNodes).forEach(n => { if (n.nodeType === 3) stock.removeChild(n); });  // drop bare number text
  const lbl = document.createElement('span');
  lbl.className = 'wr-sv-lbl';
  lbl.textContent = 'STOCK #';
  stock.insertBefore(lbl, stock.firstChild);
  const sbtn = chipButton('wr-sv-chip wr-sv-stock', num, 'Click to copy stock #');
  stock.insertBefore(sbtn, lbl.nextSibling);
}
function decorateVin(link) {
  const vinEl = link.querySelector('.info-bar__item--vin');
  if (!vinEl || vinEl.classList.contains('wr-sv-vinwrap')) return;
  const vin = getVin(link);
  if (!vin) return;
  vinEl.classList.add('wr-sv-vinwrap');
  vinEl.title = 'Click to copy VIN';
  const ico = document.createElement('span');
  ico.className = 'wr-sv-ico wr-sv-vinico';
  ico.textContent = '📋';
  vinEl.appendChild(ico);
  vinEl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); copyText(vin, vinEl, ico); });
}
function hideTime(insp) {
  let tf = insp.querySelector('.time-form');
  if (!tf) {
    const ti = insp.querySelector('input[name^="estimate_time"], .ui-timepicker-input, .estimate-time');
    if (ti) tf = ti.closest('.time-form') || ti.parentElement;
  }
  if (tf) tf.style.display = 'none';
  else log('time field not found to hide');
}

// ---- re-order one row ----
function process(link) {
  const desk = link.querySelector('.desktop');
  if (!desk) return;
  if (desk.dataset.wrordered === '1' && desk.querySelector('.wr-sv-chip')) return;   // already arranged

  const q = s => desk.querySelector(s);
  const photo = q('.info-bar__item--photo-container');
  const ro    = q('.info-bar__item--repair-order-number');
  const stock = q('.info-bar__item--stock');
  const veh   = q('.info-bar__item--vehicle-info');
  const inv   = q('.info-bar__item--inv');
  const insp  = q('.info-bar__item--inspection-dates');
  const cycle = q('.info-bar__item--cycle-times');
  const disp  = q('.info-bar__item--dispatched-and-buttons');
  const tag   = q('.info-bar__item-tag, .info-bar__item--tag');   // tag uses a SINGLE dash
  const roWrap = q('.info-bar__item--dms-ro-inv');

  if (!veh && !stock) return;              // row not rendered yet -- retry next scan

  // vehicle column: VIN, then vehicle, then mileage (re-append in order)
  if (veh) {
    const vin = veh.querySelector('.info-bar__item--vin');
    const make = veh.querySelector('.info-bar__item--make');
    const mile = veh.querySelector('.info-bar__item--mileage');
    [vin, make, mile].forEach(el => { if (el) veh.appendChild(el); });
  }
  if (insp) hideTime(insp);
  if (stock) decorateStock(stock);
  decorateVin(link);

  // pull RO# and Inv# out of their shared cell so they can sit apart
  if (ro && ro.parentElement !== desk) desk.appendChild(ro);
  if (inv && inv.parentElement !== desk) desk.appendChild(inv);
  if (roWrap && !roWrap.querySelector('.info-bar__item--repair-order-number, .info-bar__item--inv')) roWrap.style.display = 'none';

  // a zero-height full-width spacer forces a flex line break, so the row
  // becomes two tidy grouped lines instead of one long line.
  let brk = desk.querySelector('.wr-sv-break');
  if (!brk) { brk = document.createElement('div'); brk.className = 'wr-sv-break'; }

  // two grouped lines:
  //   line 1 (identity): photo, DMS RO#, stock, recall/VIN/vehicle/miles, Inv#
  //   line 2 (workflow): inspection+date, cycle time, dispatch/buttons/tech, tag
  [photo, ro, stock, veh, inv, brk, insp, cycle, disp, tag].forEach(el => { if (el) desk.appendChild(el); });

  desk.classList.add('wr-ordered');
  desk.dataset.wrordered = '1';
}

function scan() {
  document.querySelectorAll('a.work-order-link').forEach(process);
}

GM_addStyle(`
  /* two tidy grouped lines at full size (no zoom). a full-width zero-height
     spacer (.wr-sv-break) splits identity info (line 1) from workflow (line 2). */
  .desktop.wr-ordered{display:flex !important;flex-wrap:wrap !important;align-items:center !important;
    justify-content:flex-start !important;align-content:flex-start !important;
    gap:6px 16px !important;padding:6px 10px !important;min-height:0 !important;}
  .desktop.wr-ordered > *{flex:0 0 auto !important;width:auto !important;min-width:0 !important;
    max-width:none !important;margin:0 !important;padding:0 !important;text-align:left !important;}
  /* left-align the inner content of the flex cells so short lines hug the left */
  .desktop.wr-ordered > *{align-items:flex-start !important;justify-items:flex-start !important;}
  .desktop.wr-ordered .info-bar__item--vehicle-info > *{text-align:left !important;align-self:flex-start !important;margin-left:0 !important;margin-right:0 !important;}
  /* the line break */
  .desktop.wr-ordered > .wr-sv-break{flex:0 0 100% !important;width:100% !important;height:0 !important;
    min-height:0 !important;margin:0 !important;padding:0 !important;}
  /* keep the thumbnail a sensible size */
  .desktop.wr-ordered .info-bar__item--photo-container{max-width:96px;}
  .desktop.wr-ordered .info-bar__item--photo-container img,
  .desktop.wr-ordered .info-bar__item--photo-container picture{max-height:64px !important;width:auto !important;height:auto !important;}

  /* stock chip */
  .info-bar__item--stock.wr-sv{display:flex !important;flex-direction:column;align-items:flex-start;gap:3px;
    font-size:14px !important;line-height:1.2;}
  .wr-sv-lbl{font-size:9px;font-weight:800;letter-spacing:.6px;color:#94a3b8;text-transform:uppercase;}
  .wr-sv-chip{display:inline-flex;align-items:center;gap:6px;cursor:pointer;max-width:100%;
    padding:3px 8px;border-radius:7px;border:1px solid;font-family:"Segoe UI",sans-serif;}
  .wr-sv-chip .wr-sv-val{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700;letter-spacing:.3px;}
  .wr-sv-chip .wr-sv-ico{font-size:12px;flex:none;}
  .wr-sv-stock{background:#1e293b;border-color:#475569;color:#e2e8f0;}
  .wr-sv-stock .wr-sv-val{font-size:14px;}
  .wr-sv-stock:hover{background:#334155;}
  .wr-sv-chip.wr-sv-copied{background:#15803d !important;border-color:#22c55e !important;color:#dcfce7 !important;}

  /* VIN already in the vehicle column -- make it clickable */
  .wr-sv-vinwrap{cursor:pointer;border-radius:6px;padding:1px 5px;margin:-1px -5px;
    transition:background .1s;display:inline-flex;align-items:center;gap:5px;}
  .wr-sv-vinwrap:hover{background:rgba(20,184,166,.18);outline:1px solid rgba(20,184,166,.5);}
  .wr-sv-vinico{font-size:11px;opacity:.7;}
  .wr-sv-vinwrap.wr-sv-copied{background:rgba(34,197,94,.25);outline:1px solid #22c55e;}
`);

scan();
setInterval(scan, 2500);

// RV re-renders rows (which wipes our layout). Re-apply instantly instead of
// waiting for the next 2.5s scan, so you never catch a half-rendered spread row.
let moT = null;
const mo = new MutationObserver(() => { clearTimeout(moT); moT = setTimeout(scan, 120); });
mo.observe(document.body, { childList: true, subtree: true });

log('v2.2 loaded');
})();
