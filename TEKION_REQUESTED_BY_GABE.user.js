// ==UserScript==
// @name         Walser PO Requested-By = Gabe (personal)
// @namespace    walser-tekion-requestedby-gabe
// @version      1.3
// @author       Gabe
// @description  Personal-only Tekion hotkeys. Alt+G picks YOU as Requested By. Alt+3/6/7/8/0 pick a Source Code you choose. Manual hotkeys, never auto-fire, so they can't misfire. Not in the team bundle. Install only on your machine.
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
//  - You press Alt+3/6/7/8/0 while an Add-Part modal (with a "Source
//    Code" field) is open. It picks the matching code. YOU still choose
//    which key to press, so it never guesses the code for you.
//
//  To change the name, edit MY_NAME. To change the code keys, edit CODES.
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

  // ===================================================================
  //  SOURCE CODE quick-pick (Alt + digit). YOU pick the key; this just
  //  saves the click-scroll-hunt. It never decides the code for you.
  //  Edit CODES to change which key maps to which code.
  // ===================================================================
  var CODES = {
    '3': '333',   // aftermarket (NAPA, AutoZone, ...)
    '6': '336',   // brake rotors
    '7': '337',   // brake pads
    '8': '338',   // FMP
    '0': '100'    // dealer with no source code (Ford, Lexus, Mercedes, ...)
  };

  // find the "Source Code" dropdown control (prefer a real clickable control)
  function findSourceCode() {
    function smallestStartingWith(sel) {
      var cands = document.querySelectorAll(sel), best = null;
      for (var i = 0; i < cands.length; i++) {
        var t = (cands[i].textContent || '').trim();
        if (/^Source Code\b/.test(t) && (!best || t.length < best.len)) best = { el: cands[i], len: t.length };
      }
      return best ? best.el : null;
    }
    // first a button/combobox (the thing that actually opens the list)
    return smallestStartingWith('button,[role="button"],[role="combobox"]') ||
           smallestStartingWith('div,span,label');
  }

  // generic: type any text into an input to filter a react-select list
  function typeInto(input, text) {
    if (!input) return;
    input.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    try { setter.call(input, text); } catch (e) { input.value = text; }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: text.slice(-1) }));
  }

  function anyInput(field) {
    return typingInput(field) ||
           (document.activeElement && document.activeElement.tagName === 'INPUT' ? document.activeElement : null) ||
           document.querySelector('input[id^="react-select-"]');
  }

  // pick the option whose label starts with the code (e.g. "337 - EXPRESS ...")
  function pickCode(field, code, tries) {
    tries = tries || 0;
    var opts = document.querySelectorAll('[id^="react-select-"][id*="-option-"], [role="option"]');
    for (var i = 0; i < opts.length; i++) {
      var txt = (opts[i].textContent || '').replace(/\s+/g, ' ').trim();
      var after = txt.charAt(code.length);               // char right after the code
      if (txt.indexOf(code) === 0 && (after === '' || after === ' ' || after === '-')) {
        realClick(opts[i]);
        toast('Source Code -> ' + code, true);
        return;
      }
    }
    if (tries === 2 || tries === 6) typeInto(anyInput(field), code);
    if (tries < 16) {
      setTimeout(function () { pickCode(field, code, tries + 1); }, 150);
    } else {
      toast('Could not pick Source Code ' + code, false);
    }
  }

  function runCode(code) {
    var field = findSourceCode();
    if (!field) { toast('No Source Code field on this screen', false); return; }
    field.scrollIntoView({ block: 'center' });
    realClick(field);
    var inp = anyInput(field);
    if (inp && inp.focus) inp.focus();
    setTimeout(function () { pickCode(field, code, 0); }, 150);
  }

  document.addEventListener('keydown', function (e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && CODES[e.key]) {
      e.preventDefault();
      runCode(CODES[e.key]);
    }
  }, true);
})();
