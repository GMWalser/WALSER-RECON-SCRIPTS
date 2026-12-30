// ==UserScript==
// @name         Walser Workflow Extras (Gabe personal)
// @namespace    walser-workflow-extras-gabe
// @version      0.2
// @author       Gabe
// @description  Personal-only logger. Tags MANUAL copies (type only, never the text) and app-switches, so Claude can analyze your day and find where scripts can make YOU faster. Not in the team bundle. Install only on your machine.
// @match        https://*.reconvision.com/*
// @match        https://app.tekioncloud.com/*
// @match        https://app.partstech.com/*
// @match        https://shop.usautoforce.com/*
// @match        https://repairlinkshop.com/*
// @match        https://outlook.office.com/*
// @match        https://outlook.office365.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES (and does NOT do)
//  - Logs, with a timestamp, the SHAPE of anything you copy by hand
//    (VIN / RO# / part# / price / tire size / other) and its length.
//    It NEVER stores the copied text itself, and NEVER logs typing.
//  - Logs when you switch between apps (RV, Tekion, PartsTech, USAF).
//  - Keeps a rolling 3-hour log in this script's own storage, on THIS
//    computer only. Nothing is sent anywhere.
//  - A Tampermonkey menu item copies the log as text so you can paste it
//    to Claude alongside the main "Speed + steps report".
//  This is a separate, personal script. It is not in the team bundle and
//  nobody else has it unless they install this exact file.
// =====================================================================
(function () {
  'use strict';

  var LOG_KEY = 'wfx_log';
  var MAX_AGE_MS = 3 * 60 * 60 * 1000;   // keep last 3 hours
  var MAX_EVENTS = 1200;
  var host = location.hostname;

  function siteName(h) {
    if (/reconvision/.test(h)) return 'RV';
    if (/tekion/.test(h)) return 'Tekion';
    if (/partstech/.test(h)) return 'PartsTech';
    if (/usautoforce/.test(h)) return 'USAF';
    if (/repairlink/.test(h)) return 'RepairLink';
    if (/outlook/.test(h)) return 'Email';
    return h;
  }
  var SITE = siteName(host);

  // path with long numbers masked, so lines line up with the main report
  function pathMasked() {
    return location.pathname.replace(/\d{4,}/g, '#');
  }
  // best-effort RO on the page (RV work order URL, or a 7xxxxxx in the path)
  function roGuess() {
    var m = location.pathname.match(/(7\d{6})/);
    return m ? m[1] : '';
  }

  function readLog() {
    try { return JSON.parse(GM_getValue(LOG_KEY, '[]')) || []; } catch (e) { return []; }
  }
  function writeLog(arr) {
    try { GM_setValue(LOG_KEY, JSON.stringify(arr)); } catch (e) {}
  }
  var lastKind = '', lastAt = 0;
  function append(kind, detail) {
    var now = Date.now();
    // throttle identical rapid repeats (focus/blur chatter)
    if (kind === lastKind && (now - lastAt) < 800) { lastAt = now; return; }
    lastKind = kind; lastAt = now;
    var arr = readLog();
    arr.push({ t: now, s: SITE, ro: roGuess(), pg: pathMasked(), k: kind, d: detail || '' });
    var cutoff = now - MAX_AGE_MS;
    arr = arr.filter(function (e) { return e.t >= cutoff; });
    if (arr.length > MAX_EVENTS) arr = arr.slice(-MAX_EVENTS);
    writeLog(arr);
  }

  // ---- classify a copied string by SHAPE only (value is discarded) ----
  function classify(text) {
    var t = (text || '').trim();
    if (!t) return null;
    if (/[A-HJ-NPR-Z0-9]{17}/i.test(t.replace(/\s/g, '')) && t.replace(/\s/g, '').length <= 20) return 'VIN';
    if (/\d{3}\/\d{2}\s?R?\d{2}/i.test(t)) return 'tire size';
    if (/\b7\d{6}\b/.test(t)) return 'RO#';
    if (/\$\s?\d+(\.\d{2})?/.test(t) || /^\d+\.\d{2}$/.test(t)) return 'price';
    if (/^[A-Z0-9][A-Z0-9\-\.]{4,19}$/i.test(t) && /[A-Z]/i.test(t) && /\d/.test(t)) return 'part#';
    if (t.length <= 40) return 'text(short)';
    return 'text(long)';
  }

  // ---- 1) manual copies: Ctrl+C / right-click copy on selected text ----
  document.addEventListener('copy', function () {
    try {
      var sel = (document.getSelection && document.getSelection().toString()) || '';
      var type = classify(sel);
      if (!type) return;                         // nothing selected (e.g. copying an input via script)
      append('copy', type + '  (' + sel.length + ' chars)');
    } catch (e) {}
  }, true);

  // ---- 2) app switches: when this tab becomes the one you're looking at ----
  window.addEventListener('focus', function () { append('focus', 'looking at ' + SITE); });
  document.addEventListener('visibilitychange', function () {
    append(document.hidden ? 'hide' : 'show', SITE);
  });

  // ================= report (top window only) =================
  if (window.top !== window) return;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hhmmss(t) { var d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

  function buildReport() {
    var arr = readLog();
    if (!arr.length) return 'No workflow extras recorded yet. Work a few ROs, then open this again.';
    var out = [];
    out.push('WALSER WORKFLOW EXTRAS (personal) · ' + arr.length + ' events · ' + new Date(arr[0].t).toTimeString().slice(0, 8) + ' to ' + new Date(arr[arr.length - 1].t).toTimeString().slice(0, 8));
    out.push('Copies are logged by SHAPE only; the text itself is never stored.');
    out.push('');
    var lastRo = '';
    arr.forEach(function (e) {
      var roTag = e.ro && e.ro !== lastRo ? '[RO ' + e.ro + '] ' : '';
      lastRo = e.ro || lastRo;
      out.push(hhmmss(e.t) + '  ' + roTag + e.s + '  ' + e.k + (e.d ? '  ' + e.d : ''));
    });
    return out.join('\n');
  }

  function copyReport() {
    var text = buildReport();
    var done = function () { alert('Workflow extras copied.\n\nPaste it to Claude ALONG WITH the main "Speed + steps report".'); };
    try {
      navigator.clipboard.writeText(text).then(done, function () {
        var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) {}
        ta.remove(); done();
      });
    } catch (e) {
      var ta2 = document.createElement('textarea'); ta2.value = text; document.body.appendChild(ta2); ta2.select();
      try { document.execCommand('copy'); } catch (e2) {}
      ta2.remove(); done();
    }
  }

  GM_registerMenuCommand('📋 Copy workflow extras (for Claude)', copyReport);
  GM_registerMenuCommand('🗑️ Clear workflow extras log', function () {
    if (confirm('Clear the personal workflow extras log?')) writeLog([]);
  });
})();
