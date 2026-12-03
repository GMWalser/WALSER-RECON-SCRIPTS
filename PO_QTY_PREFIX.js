// ==UserScript==
// @name         Tekion PO Qty Prefix
// @namespace    reconclipboard
// @version      2.3
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @description  On the Tekion PO / SOR parts-fulfillment list, appends "QTY. n" (the SOR Qty) into each Item Name so the qty is in the snippet emailed to dealers. Written into the item-name text itself, so the frozen + scrolling table panes show the same thing and it stays crisp.
// @match        https://app.tekioncloud.com/parts/ro-sales/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const RE = /\s{2,}QTY\.\s*\d+\s*$/;   // our appended tail, for strip/idempotency

function qtyOfRow(nameCell) {
  const rowEl = nameCell.closest('[class*="inputTableRow_row"]') || nameCell.parentElement;
  const qtyCell = rowEl && rowEl.querySelector('[data-test-id*="sorPartListTable-sorQty-cell-"]');
  if (!qtyCell) return NaN;
  const t = qtyCell.querySelector('[data-wr-fg="text"]') || qtyCell;
  return parseInt((t.textContent || '').replace(/[^0-9]/g, ''), 10);
}

function run() {
  // Remove the old injected-span approach (it blurred on the pane seam).
  document.querySelectorAll('.po-qty-prefix, .po-qty-suffix').forEach(e => e.remove());

  document.querySelectorAll('[data-test-id*="sorPartListTable-itemName-cell-"]').forEach(nameCell => {
    const textEl = nameCell.querySelector('[data-wr-fg="text"]') || nameCell;
    if (textEl.childElementCount > 0) return;    // only touch a plain text leaf (the part number)

    const cur = textEl.textContent || '';
    const base = cur.replace(RE, '');            // strip our tail if already there
    const qty = qtyOfRow(nameCell);
    const want = (qty >= 1) ? (base + '    QTY. ' + qty) : base;
    if (cur !== want) textEl.textContent = want; // only write when it actually changes
  });
}

setInterval(run, 700);
try { new MutationObserver(run).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();
