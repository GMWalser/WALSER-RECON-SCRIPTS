// ==UserScript==
// @name         Tekion PO Qty Prefix
// @namespace    reconclipboard
// @version      2.0
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @description  On the Tekion PO / SOR parts-fulfillment list, shows "QTY. n" at the end of each Item Name (the SOR Qty for that line), so the qty is in the snippet you email dealers without typing it by hand. Reads the qty per row, so multiple POs on screen stay correct.
// @match        https://app.tekioncloud.com/parts/ro-sales/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const TAG = 'po-qty-suffix';

function qtyOfRow(rowEl) {
  // SOR Qty cell for THIS row only (scoped to the row -- never page-wide, so
  // several POs on screen can't read each other's quantities).
  const qtyCell = rowEl.querySelector('[data-test-id*="sorPartListTable-sorQty-cell-"]');
  if (!qtyCell) return NaN;
  const t = qtyCell.querySelector('[data-wr-fg="text"]') || qtyCell;
  return parseInt((t.textContent || '').replace(/[^0-9]/g, ''), 10);
}

function run() {
  // Clean up the old v1.0 marker that used to go in front of the Description.
  document.querySelectorAll('.po-qty-prefix').forEach(e => e.remove());

  document.querySelectorAll('[class*="inputTableRow_row"]').forEach(rowEl => {
    const nameCell = rowEl.querySelector('[data-test-id*="sorPartListTable-itemName-cell-"]');
    if (!nameCell) return;
    const qty = qtyOfRow(rowEl);
    const textEl = nameCell.querySelector('[data-wr-fg="text"]') || nameCell;
    const existing = textEl.querySelector(':scope > .' + TAG);

    if (!(qty >= 1)) { if (existing) existing.remove(); return; }
    const want = ' QTY. ' + qty;

    if (existing) {
      if (existing.textContent !== want) existing.textContent = want;   // qty changed
      return;
    }
    try {
      const span = document.createElement('span');
      span.className = TAG;
      span.textContent = want;
      span.style.cssText = 'font-weight:700;margin-left:14px;';
      textEl.appendChild(span);
    } catch (e) {}
  });
}

setInterval(run, 700);
try { new MutationObserver(run).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();
