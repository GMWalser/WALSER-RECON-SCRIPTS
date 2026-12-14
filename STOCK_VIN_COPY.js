// ==UserScript==
// @name         Stock + VIN Quick Copy
// @namespace    reconclipboard
// @version      1.2
// @author       Gabe
// @description  On every dashboard bucket: re-orders the row into a sensible, quick-to-read layout (DMS RO#, Stock#, VIN, vehicle, mileage, Inv#, inspection+date, cycle time, dispatch/buttons, then the tag last), hides the estimate time, shrinks the stock number into a one-click copy chip, and makes the VIN click-to-copy. Re-order is pure CSS so it survives dashboard refreshes and can't break clicking.
// @match        https://app.reconvision.com/departments/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[Stock+VIN]';
function log(...a) { console.log(LOG, ...a); }

const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;      // VINs exclude I, O, Q
const MARK = 'data-stockvin';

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
  const all = (link.innerText || '').toUpperCase().replace(/\s+/g, '');   // fallback: whole row
  const m2 = all.match(VIN_RE);
  return m2 ? m2[0] : '';
}

// copy + flash a ✓ on the chip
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

function chipButton(cls, label, value, title) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.title = title;
  const ico = document.createElement('span');
  ico.className = 'wr-sv-ico';
  ico.textContent = '📋';
  btn.innerHTML = (label ? '<span class="wr-sv-vlbl">' + label + '</span>' : '')
                + '<span class="wr-sv-val">' + escHtml(value) + '</span>';
  btn.appendChild(ico);
  btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); copyText(value, btn, ico); });
  return btn;
}

function process(link) {
  if (link.hasAttribute(MARK)) return;
  const stock = link.querySelector('.info-bar__item--stock');
  if (!stock) return;
  const stockNum = directText(stock);
  if (!stockNum) return;                   // row not rendered yet -- a later scan retries
  link.setAttribute(MARK, '1');

  // --- STOCK: shrink, label, make the number a copy chip (keep other buttons) ---
  stock.classList.add('wr-sv');
  Array.from(stock.childNodes).forEach(n => { if (n.nodeType === 3) stock.removeChild(n); });  // remove bare number text
  const lbl = document.createElement('span');
  lbl.className = 'wr-sv-lbl';
  lbl.textContent = 'STOCK #';
  stock.insertBefore(lbl, stock.firstChild);
  const sbtn = chipButton('wr-sv-chip wr-sv-stock', '', stockNum, 'Click to copy stock #');
  stock.insertBefore(sbtn, lbl.nextSibling);

  // --- VIN: make the VIN already in the vehicle column click-to-copy ---
  const vinEl = link.querySelector('.info-bar__item--vin');
  if (vinEl && !vinEl.classList.contains('wr-sv-vinwrap')) {
    const vin = getVin(link);
    if (vin) {
      vinEl.classList.add('wr-sv-vinwrap');
      vinEl.title = 'Click to copy VIN';
      const ico = document.createElement('span');
      ico.className = 'wr-sv-ico wr-sv-vinico';
      ico.textContent = '📋';
      vinEl.appendChild(ico);
      vinEl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); copyText(vin, vinEl, ico); });
    }
  }
}

function scan() {
  document.querySelectorAll('a.work-order-link').forEach(link => {
    if (!link.hasAttribute(MARK)) process(link);
  });
}

GM_addStyle(`
  .info-bar__item--stock.wr-sv{
    display:flex !important;flex-direction:column;align-items:flex-start;gap:3px;
    font-size:14px !important;line-height:1.2;}
  .wr-sv-lbl{font-size:9px;font-weight:800;letter-spacing:.6px;color:#94a3b8;text-transform:uppercase;}
  .wr-sv-chip{display:inline-flex;align-items:center;gap:6px;cursor:pointer;max-width:100%;
    padding:3px 8px;border-radius:7px;border:1px solid;font-family:"Segoe UI",sans-serif;}
  .wr-sv-chip .wr-sv-val{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700;
    letter-spacing:.3px;overflow:hidden;text-overflow:ellipsis;}
  .wr-sv-chip .wr-sv-vlbl{font-size:9px;font-weight:800;letter-spacing:.5px;opacity:.75;}
  .wr-sv-chip .wr-sv-ico{font-size:12px;flex:none;}
  .wr-sv-stock{background:#1e293b;border-color:#475569;color:#e2e8f0;}
  .wr-sv-stock .wr-sv-val{font-size:14px;}
  .wr-sv-stock:hover{background:#334155;}
  .wr-sv-chip.wr-sv-copied{background:#15803d !important;border-color:#22c55e !important;color:#dcfce7 !important;}
  /* VIN already in the vehicle column -- just make it clickable */
  .wr-sv-vinwrap{cursor:pointer;border-radius:6px;padding:1px 5px;margin:-1px -5px;
    transition:background .1s;display:inline-flex;align-items:center;gap:5px;}
  .wr-sv-vinwrap:hover{background:rgba(20,184,166,.18);outline:1px solid rgba(20,184,166,.5);}
  .wr-sv-vinico{font-size:11px;opacity:.7;}
  .wr-sv-vinwrap.wr-sv-copied{background:rgba(34,197,94,.25);outline:1px solid #22c55e;}

  /* ===== ROW RE-ORDER (pure CSS flex order; survives re-renders) ===== */
  /* desired: photo · DMS RO# · STOCK# · [VIN · vehicle · mileage] · Inv# ·
              inspection+date · cycle · dispatch/buttons · WBMNCV(tag last) */
  a.work-order-link .desktop > .info-bar__item--photo-container{order:0 !important;}
  a.work-order-link .desktop > .info-bar__item--dms-ro-inv{display:contents !important;}  /* split RO# and Inv# apart */
  a.work-order-link .desktop .info-bar__item--repair-order-number{order:10 !important;}
  a.work-order-link .desktop > .info-bar__item--stock{order:20 !important;}
  a.work-order-link .desktop > .info-bar__item--vehicle-info{order:30 !important;}
  a.work-order-link .desktop .info-bar__item--inv{order:40 !important;}
  a.work-order-link .desktop > .info-bar__item--inspection-dates{order:50 !important;}
  a.work-order-link .desktop > .info-bar__item--cycle-times{order:60 !important;}
  a.work-order-link .desktop > .info-bar__item--dispatched-and-buttons{order:70 !important;}
  a.work-order-link .desktop > .info-bar__item--tag{order:80 !important;}
  /* inside the vehicle column: VIN, then vehicle, then mileage */
  a.work-order-link .info-bar__item--vehicle-info .info-bar__item--vin{order:1 !important;}
  a.work-order-link .info-bar__item--vehicle-info .info-bar__item--make{order:2 !important;}
  a.work-order-link .info-bar__item--vehicle-info .info-bar__item--mileage{order:3 !important;}
  a.work-order-link .info-bar__item--vehicle-info .nhtsa-strip{order:4 !important;}
  /* drop the estimate time, keep the date */
  a.work-order-link .info-bar__item--date-time .time-form{display:none !important;}
`);

scan();
setInterval(scan, 2500);
log('v1.2 loaded');
})();
