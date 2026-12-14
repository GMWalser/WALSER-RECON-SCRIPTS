// ==UserScript==
// @name         VIN Quick Copy
// @namespace    reconclipboard
// @version      3.0
// @author       Gabe
// @description  Leaves the ReconVision dashboard layout exactly as-is. Only change: click a vehicle's VIN to copy it to the clipboard.
// @match        https://app.reconvision.com/departments/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[VIN Copy]';
function log(...a) { console.log(LOG, ...a); }

const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;   // VINs exclude I, O, Q

function getVin(link) {
  const vEl = link.querySelector('.info-bar__item--vin');
  if (vEl) {
    const m = (vEl.innerText || '').toUpperCase().replace(/\s+/g, '').match(VIN_RE);
    if (m) return m[0];
  }
  const m2 = (link.innerText || '').toUpperCase().replace(/\s+/g, '').match(VIN_RE);
  return m2 ? m2[0] : '';
}

function copyText(text, el) {
  const flash = () => {
    el.classList.add('wr-vin-copied');
    setTimeout(() => el.classList.remove('wr-vin-copied'), 1000);
  };
  const fb = () => {
    try {
      const t = document.createElement('textarea');
      t.value = text; document.body.appendChild(t); t.select();
      document.execCommand('copy'); t.remove(); flash();
    } catch (e) {}
  };
  try { navigator.clipboard.writeText(text).then(flash, fb); } catch (e) { fb(); }
}

function decorateVin(link) {
  const vinEl = link.querySelector('.info-bar__item--vin');
  if (!vinEl || vinEl.dataset.wrVin === '1') return;
  const vin = getVin(link);
  if (!vin) return;
  vinEl.dataset.wrVin = '1';
  vinEl.classList.add('wr-vin');
  vinEl.title = 'Click to copy VIN';
  vinEl.addEventListener('click', e => {
    e.preventDefault(); e.stopPropagation();
    copyText(vin, vinEl);
  });
}

function scan() {
  document.querySelectorAll('a.work-order-link').forEach(decorateVin);
}

GM_addStyle(`
  .wr-vin{cursor:pointer;border-radius:5px;transition:background .1s,outline .1s;}
  .wr-vin:hover{background:rgba(20,184,166,.18);outline:1px solid rgba(20,184,166,.5);}
  .wr-vin.wr-vin-copied{background:rgba(34,197,94,.28);outline:1px solid #22c55e;}
`);

scan();
setInterval(scan, 2500);

// RV re-renders rows, which drops our click handler. Re-apply quickly.
let moT = null;
const mo = new MutationObserver(() => { clearTimeout(moT); moT = setTimeout(scan, 150); });
mo.observe(document.body, { childList: true, subtree: true });

log('v3.0 loaded -- VIN click-to-copy only, native layout untouched');
})();
