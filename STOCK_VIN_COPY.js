// ==UserScript==
// @name         Stock + VIN Quick Copy
// @namespace    reconclipboard
// @version      1.0
// @author       Gabe
// @description  On every dashboard bucket: shrinks the oversized stock number and relabels it, then puts the full VIN on a line right below it. Click the VIN to copy it instantly.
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

function flash(icon) {
  const prev = icon.textContent;
  icon.textContent = '✓';
  icon.parentElement.classList.add('wr-sv-copied');
  setTimeout(() => { icon.textContent = prev; icon.parentElement.classList.remove('wr-sv-copied'); }, 1100);
}
function copyVin(vin, icon) {
  const fallback = () => { try { const t = document.createElement('textarea'); t.value = vin; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); flash(icon); } catch (e) {} };
  try { navigator.clipboard.writeText(vin).then(() => flash(icon), fallback); } catch (e) { fallback(); }
}

function process(link) {
  if (link.hasAttribute(MARK)) return;
  const stock = link.querySelector('.info-bar__item--stock');
  if (!stock) return;
  const stockNum = (stock.textContent || '').trim();
  if (!stockNum) return;                   // row not rendered yet -- a later scan retries
  link.setAttribute(MARK, '1');

  stock.classList.add('wr-sv');            // shrink + stack (CSS below)

  // "STOCK" label goes above the existing number text, without touching other
  // scripts' buttons that may live in this same box.
  if (!stock.querySelector('.wr-sv-lbl')) {
    const lbl = document.createElement('span');
    lbl.className = 'wr-sv-lbl';
    lbl.textContent = 'STOCK #';
    stock.insertBefore(lbl, stock.firstChild);
  }

  const vin = getVin(link);
  if (vin && !stock.querySelector('.wr-sv-vin')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wr-sv-vin';
    btn.title = 'Click to copy VIN';
    btn.innerHTML = '<span class="wr-sv-vlbl">VIN</span><span class="wr-sv-vnum">' + escHtml(vin) + '</span><span class="wr-sv-ico">📋</span>';
    btn.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      copyVin(vin, btn.querySelector('.wr-sv-ico'));
    });
    // put the VIN right under the stock number (before any filter buttons)
    const anchor = stock.querySelector('.pu-filters, .pu-ordered-btn, .pu-filled-btn, button, .info-bar__button');
    if (anchor) stock.insertBefore(btn, anchor); else stock.appendChild(btn);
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
    font-size:15px !important;font-weight:700;line-height:1.2;}
  .wr-sv .wr-sv-lbl{font-size:9px;font-weight:800;letter-spacing:.6px;color:#94a3b8;
    text-transform:uppercase;}
  .wr-sv-vin{display:inline-flex;align-items:center;gap:6px;cursor:pointer;
    margin-top:2px;padding:3px 8px;border-radius:7px;
    background:#0f766e;border:1px solid #14b8a6;color:#ccfbf1;
    font-family:"Segoe UI",sans-serif;}
  .wr-sv-vin:hover{background:#115e59;}
  .wr-sv-vin.wr-sv-copied{background:#15803d;border-color:#22c55e;}
  .wr-sv-vlbl{font-size:9px;font-weight:800;letter-spacing:.5px;opacity:.75;}
  .wr-sv-vnum{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;font-weight:700;letter-spacing:.3px;}
  .wr-sv-ico{font-size:12px;}
`);

scan();
setInterval(scan, 2500);
log('v1.0 loaded');
})();
