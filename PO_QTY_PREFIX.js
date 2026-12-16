// ==UserScript==
// @name         Tekion PO Qty Prefix
// @namespace    reconclipboard
// @version      2.5
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/PO_QTY_PREFIX.js
// @description  On the Tekion PO / SOR parts-fulfillment list, shows "QTY. n" (the SOR Qty) right-aligned in the empty right side of the Item Name column, so the qty is in the snippet emailed to dealers without crowding the part number.
// @match        https://app.tekioncloud.com/parts/ro-sales/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const TAG_CLASS = 'po-qty-right';
const RE = /\s{2,}QTY\.\s*\d+\s*$/;   // strip the old inline tail from v2.3, if present

function qtyOfRow(nameCell) {
  const rowEl = nameCell.closest('[class*="inputTableRow_row"]') || nameCell.parentElement;
  const qtyCell = rowEl && rowEl.querySelector('[data-test-id*="sorPartListTable-sorQty-cell-"]');
  if (!qtyCell) return NaN;
  const t = qtyCell.querySelector('[data-wr-fg="text"]') || qtyCell;
  return parseInt((t.textContent || '').replace(/[^0-9]/g, ''), 10);
}

function run() {
  document.querySelectorAll('[data-test-id*="sorPartListTable-itemName-cell-"]').forEach(nameCell => {
    const textEl = nameCell.querySelector('[data-wr-fg="text"]');
    if (!textEl) return;

    // Clean up the old v2.3 approach: strip any " QTY. n" baked into the part number text.
    const stripped = (textEl.textContent || '').replace(RE, '');
    if (textEl.textContent !== stripped) textEl.textContent = stripped;

    const qty = qtyOfRow(nameCell);
    let tag = nameCell.querySelector('.' + TAG_CLASS);

    if (!(qty >= 1)) { if (tag) tag.remove(); return; }

    // Lay the cell out as a row and push the qty to its right edge. margin-left:auto
    // fills the empty space between the part number and the qty. Normal flow (not
    // absolute), so the frozen/scroll panes stay crisp.
    const cs = getComputedStyle(nameCell);
    if (cs.display.indexOf('flex') === -1) nameCell.style.display = 'flex';
    nameCell.style.alignItems = 'center';

    if (!tag) {
      tag = document.createElement('span');
      tag.className = TAG_CLASS;
      tag.style.cssText = 'margin-left:auto;padding-left:14px;white-space:nowrap;flex:0 0 auto;';
      nameCell.appendChild(tag);
    } else if (tag !== nameCell.lastElementChild) {
      nameCell.appendChild(tag);   // keep it last so it stays on the right
    }

    // the qty text lives in an inner chip so we can highlight it without
    // coloring the left-side spacer
    let chip = tag.querySelector('.po-qty-chip');
    if (!chip) { chip = document.createElement('span'); chip.className = 'po-qty-chip'; tag.textContent = ''; tag.appendChild(chip); }

    const want = 'QTY. ' + qty;
    if (chip.textContent !== want) chip.textContent = want;

    // qty over 1 = bold red + highlight so multi-part lines jump out; qty 1 stays plain
    const hot = qty > 1;
    const style = hot
      ? 'color:#dc2626;font-weight:800;background:rgba(220,38,38,.15);border:1px solid rgba(220,38,38,.55);border-radius:5px;padding:1px 7px;'
      : '';
    if (chip.style.cssText !== style) chip.style.cssText = style;
  });
}

setInterval(run, 700);
try { new MutationObserver(run).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
})();
