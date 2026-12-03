// ==UserScript==
// @name         Tekion PO Qty Prefix
// @namespace    reconclipboard
// @version      2.1
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @description  On the Tekion PO / SOR parts-fulfillment list, shows "QTY. n" at the end of each Item Name (the SOR Qty for that line) so the qty is in the snippet emailed to dealers. One per line, read per row.
// @match        https://app.tekioncloud.com/parts/ro-sales/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const TAG = 'po-qty-suffix';

function qtyOfRow(nameCell) {
  const rowEl = nameCell.closest('[class*="inputTableRow_row"]') || nameCell.parentElement;
  const qtyCell = rowEl && rowEl.querySelector('[data-test-id*="sorPartListTable-sorQty-cell-"]');
  if (!qtyCell) return NaN;
  const t = qtyCell.querySelector('[data-wr-fg="text"]') || qtyCell;
  return parseInt((t.textContent || '').replace(/[^0-9]/g, ''), 10);
}

function run() {
  // Old v1.0 marker (went in front of the Description) -- clear it out.
  document.querySelectorAll('.po-qty-prefix').forEach(e => e.remove());

  // The SOR table renders each line in more than one pane (a sticky/frozen copy
  // plus the scrolling copy), so the same line appears as more than one
  // itemName cell with the SAME data-navigation-lineid. Tag only the FIRST one
  // per line and strip the qty off the duplicates, so it shows exactly once.
  const seen = new Set();
  document.querySelectorAll('[data-test-id*="sorPartListTable-itemName-cell-"]').forEach(nameCell => {
    const lineId = nameCell.getAttribute('data-navigation-lineid') || nameCell.getAttribute('data-test-id') || '';
    const textEl = nameCell.querySelector('[data-wr-fg="text"]') || nameCell;
    const existing = textEl.querySelector(':scope > .' + TAG);

    if (seen.has(lineId)) { if (existing) existing.remove(); return; }   // duplicate render -> no qty
    seen.add(lineId);

    const qty = qtyOfRow(nameCell);
    if (!(qty >= 1)) { if (existing) existing.remove(); return; }
    const want = 'QTY. ' + qty;

    if (existing) {
      if (existing.textContent !== want) existing.textContent = want;
      return;
    }
    try {
      // Right end of the Item Name cell, out of the way of the part number.
      if (!textEl.style.position) textEl.style.position = 'relative';
      const span = document.createElement('span');
      span.className = TAG;
      span.textContent = want;
      span.style.cssText = 'position:absolute;right:10px;top:0;font-weight:700;white-space:nowrap;';
      textEl.appendChild(span);
    } catch (e) {}
  });
}

setInterval(run, 700);
try { new MutationObserver(run).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();
