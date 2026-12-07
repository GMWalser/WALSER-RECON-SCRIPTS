// ==UserScript==
// @name         Tekion Order/Fill Checkboxes
// @namespace    reconclipboard
// @version      2.3
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/ORDER_FILL_CHECKBOXES.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/ORDER_FILL_CHECKBOXES.js
// @description  On Tekion's "Order / Fill" screen: every in-stock "Ready to be Filled" line is auto-zeroed so nothing fills until you say so. A checkbox to the RIGHT of Fill Now pops the original qty back in (fill from stock). The SOR checkbox on the left orders it instead (Fill Now 0, SOR Qty = Sale Qty). The two are mutually exclusive.
// @match        https://app.tekioncloud.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[OrderFill CB]';
function log(...a) { console.log(LOG, ...a); }

const TITLE_SEL = '[data-test-id="undefined-{pageSemantic}-title"]';
const HEADER_SEL = '[class*="parts_orderFillModal_partsTableHeaderContainer"]';
const ROWGROUP_SEL = '.rt-tr-group[data-test-id^="undefined-orderFillTable-rowGroup-"]';

// --- helpers --------------------------------------------------------
function setNative(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  input.focus();
  setter.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.blur();
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const toInt = v => parseInt(String(v == null ? '' : v).replace(/[^0-9-]/g, ''), 10) || 0;

function sectionKind(headerEl) {
  const own = (headerEl.innerText || '').toLowerCase();
  const scope = headerEl.closest('[class*="root_fieldLayout_columnContainer"]');
  const text = own.includes('to be ordered') || own.includes('ready to be filled') ? own
    : (scope ? (scope.innerText || '').toLowerCase() : own);
  const iOrder = text.indexOf('to be ordered');
  const iReady = text.indexOf('ready to be filled');
  if (iOrder !== -1 && (iReady === -1 || iOrder < iReady)) return 'order';
  if (iReady !== -1) return 'ready';
  return null;
}

function rowParts(row) {
  const saleEl = row.querySelector('[data-test-id*="orderFillTable-saleQty-cell-"] #saleQty')
    || row.querySelector('[data-test-id*="orderFillTable-saleQty-cell-"]');
  const sorInput = row.querySelector('input#sqnpQty');
  const fillCell = row.querySelector('[data-test-id*="orderFillTable-deliverNow-cell-"]');
  // Field id ("deliverNow_...") isn't reliable across flows -- find it by its cell.
  const fillInput = (fillCell && fillCell.querySelector('input')) || row.querySelector('input[id^="deliverNow"]');
  const partCell = row.querySelector('[data-test-id*="orderFillTable-part-cell-"]');
  const deliveredCell = row.querySelector('[data-test-id*="orderFillTable-delivered-cell-"]');
  const saleQty = saleEl ? toInt(saleEl.textContent) : NaN;
  return { saleQty, sorInput, fillInput, partCell, deliveredCell };
}

// Original Fill Now qty (what Tekion auto-filled from stock), kept by part so it
// survives React re-rendering the row. The Fill checkbox restores this value.
const origFillByPart = new Map();
function partKeyOf(row) {
  const pc = row.querySelector('[data-test-id*="orderFillTable-part-cell-"]');
  return pc ? pc.textContent.trim().slice(0, 60) : null;
}
function origFillOf(row, fallback) {
  const key = partKeyOf(row);
  if (key && origFillByPart.has(key)) return origFillByPart.get(key);
  return fallback || 0;
}

// Keep in-stock Fill Now at 0 until a checkbox asks otherwise. Captures Tekion's
// auto-filled qty the first time it appears, then zeroes it. If Tekion ever
// re-fills it back to that same auto qty and neither checkbox is set, zero again.
function autoZeroFill(row) {
  const fi = rowParts(row).fillInput;
  const key = partKeyOf(row);
  if (!fi || !key) return;
  const cur = toInt(fi.value);
  const filling = !!(row.querySelector('.ofcb-fill') && row.querySelector('.ofcb-fill').checked);
  const ordering = !!(row.querySelector('.ofcb-box') && row.querySelector('.ofcb-box').checked);
  if (!origFillByPart.has(key)) {
    if (cur > 0) { origFillByPart.set(key, cur); setNative(fi, 0); }
    return;
  }
  const orig = origFillByPart.get(key);
  if (orig > 0 && cur === orig && !filling && !ordering) setNative(fi, 0); // Tekion re-filled -> re-zero
}

// --- checkbox actions ----------------------------------------------
// RIGHT checkbox: fill this one from stock (restore the original qty).
async function onToggleFill(cbB, row) {
  const p = rowParts(row);
  if (!p.fillInput) { cbB.checked = !cbB.checked; return; }
  if (cbB.checked) {
    // Filling from stock cancels ordering.
    const cbA = row.querySelector('.ofcb-box');
    if (cbA && cbA.checked) { cbA.checked = false; if (p.sorInput) { setNative(p.sorInput, 0); await sleep(120); } }
    const qty = origFillOf(row, toInt(p.fillInput.value));
    setNative(p.fillInput, qty);
    // antd sometimes ignores the first programmatic set -- re-apply until it sticks.
    for (let i = 0; i < 3 && toInt(p.fillInput.value) !== qty; i++) { await sleep(120); setNative(p.fillInput, qty); }
  } else {
    setNative(p.fillInput, 0);
  }
}

// MASTER checkbox in the "Ready to be Filled" section header: fill (or un-fill)
// every in-stock line in that section at once. Only touches the ready section.
async function onToggleFillAll(master, scope) {
  const rows = [...scope.querySelectorAll(ROWGROUP_SEL)];
  for (const row of rows) {
    const cb = row.querySelector('.ofcb-fill');
    if (!cb) continue;
    if (cb.checked !== master.checked) {
      cb.checked = master.checked;
      await onToggleFill(cb, row);   // reuses the single-row logic (fills or zeroes)
    }
  }
}

// LEFT checkbox: order this instead of filling from stock.
async function onToggleSOR(cbA, row, kind) {
  const p = rowParts(row);
  if (!(p.saleQty >= 0) || !p.sorInput) { cbA.checked = !cbA.checked; return; }
  if (cbA.checked) {
    if (kind === 'ready' && p.fillInput) {
      const cbB = row.querySelector('.ofcb-fill');
      if (cbB) cbB.checked = false;        // ordering cancels filling
      setNative(p.fillInput, 0);
      await sleep(150);
    }
    setNative(p.sorInput, p.saleQty);
  } else {
    setNative(p.sorInput, 0);
  }
}

function mkCheckbox(cls, title, mr) {
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = cls;
  cb.title = title;
  cb.style.cssText = 'width:16px;height:16px;margin-right:' + (mr || 8) + 'px;cursor:pointer;accent-color:#16a34a;flex:0 0 auto;';
  ['mousedown', 'mouseup', 'click'].forEach(ev => cb.addEventListener(ev, e => e.stopPropagation()));
  return cb;
}

// Some flows (checking parts in on a PO, then auto-opening the RO) PUSH the hold
// quantities into Fill Now and show a "Hold quantities have been pushed to fill
// now. Clear Fill" banner. Fighting that per-row loses, so click Tekion's own
// "Clear Fill" once per modal open to zero them natively. Skipped once the user
// has chosen to fill something, so we never wipe their pick.
// Remember each line's pushed Fill Now qty so the Fill checkbox can restore it.
function captureOrigFills() {
  document.querySelectorAll(ROWGROUP_SEL).forEach(row => {
    const key = partKeyOf(row);
    const fi = rowParts(row).fillInput;
    if (!key || !fi) return;
    const cur = toInt(fi.value);
    if (cur > 0 && !origFillByPart.has(key)) origFillByPart.set(key, cur);
  });
}

let clearFillDone = false;
function maybeClearFill(onModal) {
  if (!onModal) { clearFillDone = false; return; }   // modal closed -> reset for next open
  if (clearFillDone || document.querySelector('.ofcb-fill:checked')) return;
  const cf = [...document.querySelectorAll('a,button,span,div')]
    .find(e => e.children.length === 0 && (e.textContent || '').trim().toLowerCase() === 'clear fill');
  if (!cf) return;
  captureOrigFills();                 // grab the pushed qtys BEFORE Clear Fill zeroes them
  (cf.closest('a,button,[role="button"]') || cf).click();
  clearFillDone = true;
  log('Clicked native "Clear Fill" to zero pushed-to-fill quantities.');
}

// --- inject ---------------------------------------------------------
let loggedNoKind = false;

function inject() {
  const title = document.querySelector(TITLE_SEL);
  const onModal = !!(title && /order\s*\/\s*fill/i.test(title.textContent || ''));
  maybeClearFill(onModal);
  if (!onModal) return;

  document.querySelectorAll(HEADER_SEL).forEach(header => {
    const kind = sectionKind(header);
    if (!kind) {
      if (!loggedNoKind) {
        loggedNoKind = true;
        log('Section header text not recognised. Header text was:', JSON.stringify((header.innerText || '').slice(0, 120)));
      }
      return;
    }
    const scope = header.parentElement;
    if (!scope) return;

    // READY section only: a master "FILL ALL IN STOCK" checkbox in the header
    // that fills every in-stock line at once.
    if (kind === 'ready' && !header.querySelector('.ofcb-fill-all-wrap')) {
      const wrap = document.createElement('label');
      wrap.className = 'ofcb-fill-all-wrap';
      wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-left:16px;'
        + 'font-size:12px;font-weight:700;color:#16a34a;cursor:pointer;white-space:nowrap;';
      const master = mkCheckbox('ofcb-fill-all', 'Fill ALL in-stock lines from stock', 0);
      ['mousedown', 'mouseup', 'click'].forEach(ev => wrap.addEventListener(ev, e => e.stopPropagation()));
      master.addEventListener('change', () => onToggleFillAll(master, scope));
      wrap.appendChild(master);
      wrap.appendChild(document.createTextNode('FILL ALL IN STOCK'));
      header.appendChild(wrap);
    }

    scope.querySelectorAll(ROWGROUP_SEL).forEach(row => {
      const p = rowParts(row);
      if (!p.partCell) return;

      // READY rows: keep Fill Now at 0 and give it the right-side Fill checkbox.
      if (kind === 'ready') {
        autoZeroFill(row);                 // zero BEFORE we read Fill Now for the checkbox state
        if (p.deliveredCell && !p.deliveredCell.querySelector('.ofcb-fill')) {
          const cbB = mkCheckbox('ofcb-fill', 'Fill this from stock: pop the original qty back into Fill Now', 4);
          cbB.checked = toInt(p.fillInput && p.fillInput.value) > 0;
          cbB.addEventListener('change', () => onToggleFill(cbB, row));
          p.deliveredCell.insertBefore(cbB, p.deliveredCell.firstChild);
        }
      }

      // SOR checkbox on the left (both sections) -- order instead of fill.
      if (!p.partCell.querySelector('.ofcb-box')) {
        const cbA = mkCheckbox('ofcb-box', kind === 'ready'
          ? 'Order this instead of filling from stock: Fill Now -> 0, SOR Qty -> Sale Qty'
          : 'Order this: SOR Qty -> Sale Qty');
        cbA.checked = toInt(p.sorInput && p.sorInput.value) > 0;
        cbA.addEventListener('change', () => onToggleSOR(cbA, row, kind));
        p.partCell.insertBefore(cbA, p.partCell.firstChild);
      }
    });
  });
}

setInterval(inject, 700);
new MutationObserver(inject).observe(document.body, { childList: true, subtree: true });

log('v2.3 loaded');
})();
