// ==UserScript==
// @name         Walser PO Requested-By = Gabe (personal)
// @namespace    walser-tekion-requestedby-gabe
// @version      1.2
// @author       Gabe
// @description  Personal-only. Press Alt+G on a Tekion PO form to auto-pick YOU as Requested By. Manual hotkey, never auto-fires, so it can't misfire. Not in the team bundle. Install only on your machine.
// @match        https://app.tekioncloud.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES
//  - You press Alt+G while a PO form (with a "Requested By" field) is open.
//  - It opens that field and picks YOU from the list.
//  - That's it. It does nothing on its own, touches nothing else, and
//    sends nothing anywhere. If it can't find the field or your name,
//    it just shows a small note and leaves the form alone.
//
//  To change the name, edit MY_NAME below.
//  This is a separate, personal script. Not in the team bundle.
// =====================================================================
(function () {
  'use strict';

  var MY_NAME = 'Gabe McGinn';   // <-- exact name as it appears in the list

  // ---- tiny on-screen note (so you know it worked, no popups) ----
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

  // ---- find the "Requested By" control on the current form ----
  function findField() {
    // react-select "advanced select" used on the fulfillment Create-PO flow
    var el = document.querySelector('[id$="requestedBy-advancedSelect"]');
    if (el) return el;
    // input-style variants seen on misc / other PO forms
    el = document.querySelector('input#requestedByUserId, input#REQUESTED_BY, input[id="requestedByUserId"], input[id="REQUESTED_BY"]');
    if (el) return el;
    // last resort: anything whose id mentions "requested" (camelCase or UNDER_SCORE)
    el = document.querySelector('[id*="requested" i]');
    return el || null;
  }

  // ---- a real click react-select listens to (it uses mousedown) ----
  function realClick(el) {
    ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
  }

  // ---- the text input to type into, given the field we opened ----
  //  If the field IS an input, use it. Otherwise find the input inside its box.
  function typingInput(field) {
    if (field.tagName === 'INPUT') return field;
    return field.querySelector('input') ||
           (field.closest ? (field.closest('[class*="select" i]') || field).querySelector('input') : null);
  }

  // ---- type the name into that input, to open + filter the list (Misc PO) ----
  function typeName(input) {
    if (!input) return false;
    input.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    try { setter.call(input, MY_NAME); } catch (e) { input.value = MY_NAME; }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'n' }));
    return true;
  }

  // ---- after the menu opens, find the option that is YOUR name ----
  function pickMyName(field, tries) {
    tries = tries || 0;
    var opts = document.querySelectorAll('[id^="react-select-"][id*="-option-"], [role="option"]');
    for (var i = 0; i < opts.length; i++) {
      var txt = (opts[i].textContent || '').trim();
      if (txt === MY_NAME || txt.indexOf(MY_NAME) === 0) {
        realClick(opts[i]);
        toast('Requested By -> ' + MY_NAME, true);
        return;
      }
    }
    // list not showing your name yet: at ~0.3s and again ~0.9s, type to filter
    if (tries === 2 || tries === 6) typeName(typingInput(field));
    if (tries < 16) {                 // poll up to ~2.5s
      setTimeout(function () { pickMyName(field, tries + 1); }, 150);
    } else {
      toast('Could not find "' + MY_NAME + '" in the list', false);
    }
  }

  function run() {
    var field = findField();
    if (!field) { toast('No Requested By field on this screen', false); return; }
    field.scrollIntoView({ block: 'center' });
    realClick(field);                 // open the dropdown
    var inp = typingInput(field);
    if (inp && inp.focus) inp.focus();
    else if (field.focus) field.focus();
    setTimeout(function () { pickMyName(field, 0); }, 150);
  }

  // ---- Alt+G triggers it (manual only) ----
  document.addEventListener('keydown', function (e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'g' || e.key === 'G')) {
      e.preventDefault();
      run();
    }
  }, true);
})();
