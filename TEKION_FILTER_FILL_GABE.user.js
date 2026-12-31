// ==UserScript==
// @name         Walser Filter Fill = Alt+F (Gabe personal)
// @namespace    walser-tekion-filter-fill-gabe
// @version      1.0
// @author       Gabe
// @description  Personal-only. After you right-click a part# in PartsTech, flip to Tekion and press Alt+F: it fills the NEXT EMPTY request row with the first autocomplete match. Manual hotkey, never auto-fires. Not in the team bundle. Install only on your machine.
// @match        https://app.tekioncloud.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES
//  - You grab a part# the normal way (right-click it in PartsTech).
//  - You flip to the Tekion fulfillment screen and press Alt+F.
//  - It finds the next EMPTY row (10 / 20 / 30 ...), opens it, and picks
//    the first autocomplete match -- the same thing you do by hand.
//  - It shows a small note of what it filled, so you can see it's right.
//
//  It does NOTHING on its own, touches only one row per press, and sends
//  nothing anywhere. If there's no empty row or no suggestion yet, it
//  just shows a note and leaves the screen alone.
//
//  This is a separate, personal script. Not in the team bundle.
// =====================================================================
(function () {
  'use strict';

  // ---- tiny on-screen note ----
  function toast(msg, ok) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText =
      'position:fixed;z-index:2147483647;bottom:18px;left:50%;transform:translateX(-50%);' +
      'padding:8px 14px;border-radius:6px;font:600 13px system-ui,sans-serif;color:#fff;' +
      'box-shadow:0 2px 8px rgba(0,0,0,.3);background:' + (ok ? '#1b7f3b' : '#b23');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2200);
  }

  // ---- a real click (same clicks Tekion's own UI listens to) ----
  function realClick(el) {
    ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
  }

  // ---- the request rows on the fulfillment screen (one element per row) ----
  function getRows() {
    var all = document.querySelectorAll('[id*="requestTable-row-"]');
    var rows = [];
    for (var i = 0; i < all.length; i++) {
      if (/requestTable-row-\d+$/.test(all[i].id)) rows.push(all[i]);
    }
    return rows;
  }

  // an empty row still shows the dashes placeholder (e.g. "10---$---");
  // a filled row shows a part + price instead.
  function isEmpty(row) {
    return /---/.test(row.textContent || '');
  }

  // ---- after the row opens, pick the first autocomplete suggestion ----
  function pickSuggestion(tries) {
    tries = tries || 0;
    var li = document.querySelector('li[id*="downshift-autocomplete-first-item"]');
    if (li) {
      var txt = (li.textContent || '').trim();
      realClick(li);
      toast('Filled: ' + txt.slice(0, 44), true);
      return;
    }
    if (tries < 16) {                 // suggestions load async; wait up to ~2.5s
      setTimeout(function () { pickSuggestion(tries + 1); }, 150);
    } else {
      toast('No suggestion yet -- right-click the part# in PartsTech first', false);
    }
  }

  function fillNext() {
    var rows = getRows();
    if (!rows.length) { toast('No request rows on this screen', false); return; }
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (isEmpty(rows[i])) { target = rows[i]; break; }
    }
    if (!target) { toast('No empty row left to fill', false); return; }
    target.scrollIntoView({ block: 'center' });
    realClick(target);                            // open the row (like your first click)
    setTimeout(function () {
      realClick(target);                          // your second click
      pickSuggestion(0);
    }, 120);
  }

  // ---- Alt+F triggers it (manual only) ----
  document.addEventListener('keydown', function (e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      fillNext();
    }
  }, true);
})();
