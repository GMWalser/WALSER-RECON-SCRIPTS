// ==UserScript==
// @name         Walser VIN Copy on RO page = Alt+V (Gabe personal)
// @namespace    walser-rv-vin-copy-gabe
// @version      1.0
// @author       Gabe
// @description  Personal-only. On a ReconVision work-order (RO edit) page, press Alt+V to copy the VIN to your clipboard instantly. If the vehicle panel is closed it opens it, grabs the VIN, copies it, and closes it again -- so you skip the Actions -> Toggle -> click -> right-click -> Cancel dance. VIN Quick Copy only works on the bucket lists; this covers the RO page. Not in the team bundle. Install only on your machine.
// @match        https://app.reconvision.com/work_orders/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  Alt+V on an RO edit page = VIN on your clipboard.
//  - If the VIN field is already on the page, it just copies it.
//  - If not, it clicks "Toggle vehicle selection" to reveal the VIN,
//    copies it, then clicks the toggle again to put the panel back.
//  Reads only the VIN. Copies locally. Sends nothing anywhere.
//  Personal script -- not in the team bundle.
// =====================================================================
(function () {
  'use strict';

  function toast(msg, ok) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText =
      'position:fixed;z-index:2147483647;bottom:18px;left:50%;transform:translateX(-50%);' +
      'padding:8px 14px;border-radius:6px;font:600 13px system-ui,sans-serif;color:#fff;' +
      'box-shadow:0 2px 8px rgba(0,0,0,.3);background:' + (ok ? '#1b7f3b' : '#b23');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 1800);
  }

  function findVinInput() {
    return document.querySelector('#vin_number') ||
           document.querySelector('input[name="vin_number"]') ||
           document.querySelector('input[id*="vin_number" i]') ||
           null;
  }

  function findToggle() {
    return document.querySelector('#toggle-info-bar') ||
           document.querySelector('[id*="toggle-info-bar" i]') ||
           (function () {
             var btns = document.querySelectorAll('button, a, [role="button"]');
             for (var i = 0; i < btns.length; i++) {
               if (/toggle vehicle selection/i.test(btns[i].textContent || btns[i].getAttribute('title') || '')) return btns[i];
             }
             return null;
           })();
  }

  function vinValue(inp) {
    if (!inp) return '';
    return (inp.value || inp.getAttribute('value') || '').trim();
  }

  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(txt);
    }
    // fallback
    var ta = document.createElement('textarea');
    ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
    return Promise.resolve();
  }

  function done(vin) {
    copyText(vin).then(function () {
      toast('VIN copied: ' + vin, true);
    }).catch(function () {
      toast('Could not write to clipboard', false);
    });
  }

  document.addEventListener('keydown', function (e) {
    if (!e.altKey || (e.key || '').toLowerCase() !== 'v') return;
    e.preventDefault();

    // 1) Already on the page?
    var inp = findVinInput();
    var vin = vinValue(inp);
    if (vin) { done(vin); return; }

    // 2) Need to open the panel. Click toggle, read, copy, close.
    var toggle = findToggle();
    if (!toggle) { toast('VIN field not found on this page', false); return; }
    toggle.click();
    setTimeout(function () {
      var inp2 = findVinInput();
      var vin2 = vinValue(inp2);
      // put the panel back the way it was
      toggle.click();
      if (vin2) done(vin2);
      else toast('VIN field not found after opening panel', false);
    }, 300);
  }, true);
})();
