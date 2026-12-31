// ==UserScript==
// @name         Walser Filter Fill = Alt+F (Gabe personal)
// @namespace    walser-tekion-filter-fill-gabe
// @version      2.9
// @author       Gabe
// @description  Personal-only. Alt+right-click a Tekion line to set the anchor, then right-click each part# in PartsTech -- they drop onto the anchor line and the next lines down, reusing your Recon Clipboard paste to auto-pick the match. Not in the team bundle. Install only on your machine.
// @match        https://app.tekioncloud.com/*
// @match        https://app.partstech.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES (and leans on your existing team scripts for)
//  1. On Tekion: Alt + right-click the line where the first filter goes.
//     That sets the "anchor" line and resets the counter.
//  2. On PartsTech: right-click each part# the normal way (armed, green
//     flash). That already saves the part# (team Recon Clipboard). This
//     script also notices the grab and tells the Tekion tab to advance.
//  3. On Tekion: for each grab it opens the next line (anchor, then one
//     down, then one more) and triggers the SAME double-click paste your
//     Recon Clipboard already does -- which pastes the part# and picks the
//     matching dropdown item for you.
//
//  It never guesses a row on its own -- YOU set the anchor. One line per
//  grab. It sends nothing anywhere. If it can't find a line or box, it
//  shows a small note and leaves the screen alone.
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
    var anchor = -1;      // row index of the first filter line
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
    function rowIndex(row) {
      var m = rowKey(row).match(/requestTable-row-(\d+)$/);
      return m ? parseInt(m[1], 10) : -1;
    }
    function rowByIndex(n) {
      return document.querySelector('[data-test-id$="requestTable-row-' + n + '"], [id$="requestTable-row-' + n + '"]');
    }

    // Alt + right-click a line = set the anchor
    document.addEventListener('contextmenu', function (e) {
      if (!e.altKey) return;
      var row = findRow(e.target);
      if (!row) return;
      e.preventDefault();
      e.stopImmediatePropagation();     // keep the native menu + price capture out of it
      anchor = rowIndex(row);
      counter = 0;
      toast('Anchor set -> now right-click your parts in PartsTech', true);
    }, true);

    // each PartsTech grab advances one line and reuses the Recon Clipboard paste
    GM_addValueChangeListener('ff_tick', function () {
      try {
        if (anchor < 0) { toast('Set an anchor first: Alt+right-click a line', false); return; }
        var n = anchor + counter;
        var row = rowByIndex(n);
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
              pickSuggestion(part, n, 0);
            }, 120);
          } catch (err) { toast('fill error: ' + err.message, false); }
        }, 250);
      } catch (err) { toast('tick error: ' + err.message, false); }
    });

    // find the VISIBLE matching suggestion for the part# we typed
    // (never the "Create ..." line, never a hidden/stale menu from a prior line)
    function findMatch(want) {
      var items = document.querySelectorAll('[data-test-id*="downshift-autocomplete"]');
      for (var i = 0; i < items.length; i++) {
        var el = items[i];
        if (el.offsetParent === null) continue;
        var txt = (el.textContent || '').trim();
        if (!txt || /^Create/i.test(txt)) continue;
        var head = txt.split(' - ')[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (want && (head === want || head.indexOf(want) === 0 || want.indexOf(head) === 0)) return el;
      }
      return null;
    }

    // wait for the matching item to be present and STABLE (there 2 checks in a
    // row = menu settled), then click it ONCE. Diagnostic toasts report what
    // happened so we can see find-vs-click on the line that fails.
    function pickSuggestion(part, n, tries, stable) {
      var want = String(part).toUpperCase().replace(/[^A-Z0-9]/g, '');
      var el = findMatch(want);
      if (el) {
        stable = (stable || 0) + 1;
        if (stable >= 2) {                              // menu has settled
          el.scrollIntoView({ block: 'nearest' });
          ['pointerover', 'pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
            el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
          });
          toast('clicked line ' + n + ' (try ' + tries + ')', true);   // DIAG
          return;
        }
      } else {
        stable = 0;
      }
      if (tries < 24) { setTimeout(function () { pickSuggestion(part, n, tries + 1, stable); }, 150); }
      else {
        var seen = [];
        document.querySelectorAll('[data-test-id*="downshift-autocomplete"]').forEach(function (x) {
          if (x.offsetParent !== null) seen.push((x.textContent || '').trim().slice(0, 14));
        });
        toast('line ' + n + ' NO match; saw: ' + (seen.join(' | ') || 'none'), false);   // DIAG
      }
    }

    function realClickRow(el) {
      ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      });
    }
  }
})();
