// ==UserScript==
// @name         Walser Filter Fill = Alt+F (Gabe personal)
// @namespace    walser-tekion-filter-fill-gabe
// @version      4.0
// @author       Gabe
// @description  Personal-only. Alt+right-click a Tekion line to set the anchor, then right-click each part# in PartsTech -- the script types each onto the anchor line and the next lines down AND auto-picks the match (same proven match-then-click as the team Clipboard, so it never lands the wrong part). Alt+S = Save as Draft. Not in the team bundle. Install only on your machine.
// @match        https://app.tekioncloud.com/*
// @match        https://app.partstech.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES
//  1. On Tekion: Alt + right-click the line where the first filter goes.
//     That sets the "anchor" line and resets the counter.
//  2. On PartsTech: right-click each part# the normal way (armed, green
//     flash). This script grabs the part# text and tells the Tekion tab.
//  3. On Tekion: for each grab it opens the next line (anchor, then one
//     down, then one more), types the part# in, and auto-picks the match.
//  4. Alt+S saves the RO as Draft without reaching for the mouse.
//
//  Auto-pick is SAFE here because it only clicks the first suggestion once
//  that suggestion's part# actually matches what you grabbed (Tekion shows
//  the previous row's suggestion for a moment first). If it never matches, it
//  leaves the dropdown open for you. This is the same proven match-then-click
//  the team Clipboard uses every day. It never guesses a row -- YOU set the
//  anchor. One line per grab. It sends nothing anywhere.
//
//  This is a separate, personal script. Not in the team bundle.
// =====================================================================
(function () {
  'use strict';

  var IS_PT  = /partstech\.com$/.test(location.hostname);
  var IS_TEK = /tekioncloud\.com$/.test(location.hostname);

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

  // =============== PARTSTECH SIDE: capture the part# and signal Tekion ===============
  if (IS_PT) {
    document.addEventListener('contextmenu', function (e) {
      var span = e.target.closest && e.target.closest('span.css-1og29io');
      if (!span) return;                                   // part# only, not price
      var pn = (span.innerText || '').trim();
      if (!pn) return;
      // store the part# in OUR OWN key (we don't rely on the team clip_part),
      // then tick so the Tekion tab fills the next line.
      GM_setValue('ff_part', pn);
      GM_setValue('ff_tick', String(Date.now()));
    }, true);
  }

  // =============== TEKION SIDE: anchor + advance + reuse paste ===============
  if (IS_TEK) {
    var anchor = -1;      // POSITION of the anchor line among all lines on the page
    var counter = 0;      // how many grabs filled since the anchor

    // Tekion identifies elements by data-test-id (not id), so check both.
    function rowKey(el) {
      return (el.getAttribute && el.getAttribute('data-test-id')) || el.id || '';
    }
    function findRow(node) {
      var el = node;
      while (el && el !== document) {
        if (/requestTable-row-\d+$/.test(rowKey(el))) return el;
        el = el.parentElement;
      }
      return null;
    }
    // ALL request lines on the page, in top-to-bottom order. Row numbers repeat
    // per Job section, so we count by page position, not by the row number.
    function allRows() {
      var all = document.querySelectorAll('[data-test-id*="requestTable-row-"], [id*="requestTable-row-"]');
      var rows = [];
      for (var i = 0; i < all.length; i++) {
        if (/requestTable-row-\d+$/.test(rowKey(all[i]))) rows.push(all[i]);
      }
      return rows;
    }

    // Alt + right-click a line = set the anchor (by its page position)
    document.addEventListener('contextmenu', function (e) {
      if (!e.altKey) return;
      var row = findRow(e.target);
      if (!row) return;
      e.preventDefault();
      e.stopImmediatePropagation();     // keep the native menu + price capture out of it
      var pos = allRows().indexOf(row);
      if (pos < 0) { toast('Could not read that line', false); return; }
      anchor = pos;
      counter = 0;
      toast('Anchor set -> now right-click your parts in PartsTech', true);
    }, true);

    // each PartsTech grab advances one line and types the part# into it
    GM_addValueChangeListener('ff_tick', function () {
      try {
        if (anchor < 0) { toast('Set an anchor first: Alt+right-click a line', false); return; }
        var n = anchor + counter;
        var row = allRows()[n];
        if (!row) { toast('No line left to fill below the anchor', false); return; }
        var part = GM_getValue('ff_part', '');
        if (!part) { toast('No part# was grabbed', false); return; }
        counter++;
        row.scrollIntoView({ block: 'center' });
        realClickRow(row);                 // open the line's Select box
        setTimeout(function () {
          try {
            var inp = row.querySelector('input[data-test-id*="partsTable-partSelect"]') ||
                      row.querySelector('input');
            if (!inp) { toast('Could not find the Select box on line ' + n, false); return; }
            // type the part# ourselves (same way Recon Clipboard does)
            inp.focus();
            var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(inp, '');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(function () {
              setter.call(inp, part);
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new Event('change', { bubbles: true }));
              // Auto-pick, using the team Clipboard's PROVEN match-then-click:
              // Tekion keeps showing the PREVIOUS row's suggestion for a moment,
              // so we wait (up to ~4s) until the FIRST suggestion actually IS this
              // part# before clicking it. If it never matches, we leave it for you.
              pickWhenReady(part, n, 0);
            }, 120);
          } catch (err) { toast('fill error: ' + err.message, false); }
        }, 250);
      } catch (err) { toast('tick error: ' + err.message, false); }
    });

    function realClickRow(el) {
      ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      });
    }

    // Proven match-then-click (ported from team Recon Clipboard v6.03).
    // Only clicks the first suggestion once its part# matches `part`; never
    // picks a different part. Gives up after ~4s and leaves it for you.
    function pnKey(t) { return String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    function pickWhenReady(part, n, tries) {
      var want = pnKey(part);
      var first = document.querySelector('[data-test-id="@tekion-parts-downshift-autocomplete-first-item"]');
      var txt = first ? first.textContent.trim() : '';
      if (first && /^Create/i.test(txt) && pnKey(txt).indexOf(want) !== -1) {
        toast('Line ' + n + ': ' + part + ' not in database - finish manually', false);
        return;
      }
      if (first && !/^Create/i.test(txt) && want && pnKey(txt.split(' - ')[0]).indexOf(want) !== -1) {
        first.click();                               // the one match -> pick it
        toast('Line ' + n + ': ' + part + ' picked', true);
        return;
      }
      if (tries < 27) { setTimeout(function () { pickWhenReady(part, n, tries + 1); }, 150); return; }
      toast('Line ' + n + ': ' + part + ' - not in list, pick it yourself', false);
    }

    // Alt+S = Save as Draft (hands stay on the keyboard)
    document.addEventListener('keydown', function (e) {
      if (!e.altKey || (e.key || '').toLowerCase() !== 's') return;
      var btn = document.querySelector('button[data-test-id$="formFooter-tertiaryButton"]') ||
                document.querySelector('button[data-test-id*="tertiaryButton"]');
      if (!btn) { toast('Save as Draft button not found', false); return; }
      e.preventDefault();
      btn.click();
      toast('Saved as Draft', true);
    }, true);
  }
})();
