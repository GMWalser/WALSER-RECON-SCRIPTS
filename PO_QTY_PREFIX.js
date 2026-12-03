// ==UserScript==
// @name         Tekion PO Qty Prefix
// @namespace    reconclipboard
// @version      1.0
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @description  On the Tekion PO / SOR parts-fulfillment list, shows the SOR Qty in front of each Description (e.g. "2 - MAT - SIDE STEP") so the qty is in the snippet you email dealers, without typing it in by hand.
// @match        https://app.tekioncloud.com/parts/ro-sales/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const PFX = 'po-qty-prefix';

function run() {
  document.querySelectorAll('[data-test-id*="sorPartListTable-itemDescription-cell-"]').forEach(descCell => {
    const m = (descCell.getAttribute('data-test-id') || '').match(/itemDescription-cell-(\d+)-/);
    if (!m) return;
    const row = m[1];

    // The SOR Qty cell on the SAME row (…-sorQty-cell-<row>-7).
    const qtyCell = document.querySelector('[data-test-id$="sorQty-cell-' + row + '-7"]')
      || document.querySelector('[data-test-id*="sorQty-cell-' + row + '-"]');
    const qty = qtyCell ? parseInt((qtyCell.textContent || '').replace(/[^0-9]/g, ''), 10) : NaN;

    // The element that actually holds the description text.
    const textEl = descCell.querySelector('[data-wr-fg="text"]')
      || descCell.querySelector('[class*="contentEllipsis"]')
      || descCell;

    const existing = textEl.querySelector(':scope > .' + PFX);
    if (!(qty >= 1)) { if (existing) existing.remove(); return; }
    const want = qty + ' - ';

    if (existing) {
      if (existing.textContent !== want) existing.textContent = want;   // qty changed
      return;
    }
    try {
      const span = document.createElement('span');
      span.className = PFX;
      span.textContent = want;
      span.style.cssText = 'font-weight:700;';   // same color as the text so it reads naturally
      textEl.insertBefore(span, textEl.firstChild);
    } catch (e) {}
  });
}

setInterval(run, 700);
try { new MutationObserver(run).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();
