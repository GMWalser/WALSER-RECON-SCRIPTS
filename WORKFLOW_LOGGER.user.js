// ==UserScript==
// @name         Walser Workflow Extras (Gabe personal)
// @namespace    walser-workflow-extras-gabe
// @version      0.4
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
  var MAX_AGE_MS = 8 * 60 * 60 * 1000;   // keep last 8 hours (a full shift)
  var MAX_EVENTS = 3000;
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
  function append(kind, detail) {
    var now = Date.now();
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

  // ---- 2) app switches: log ONE line only when the app you're looking at changes ----
  var LAST_APP_KEY = 'wfx_last_app';
  function onFocusSwitch() {
    var last = '';
    try { last = GM_getValue(LAST_APP_KEY, ''); } catch (e) {}
    if (SITE === last) return;                 // same app -> ignore flicker
    try { GM_setValue(LAST_APP_KEY, SITE); } catch (e) {}
    append('switch', '\u2192 ' + SITE);        // e.g. "-> Tekion"
  }
  window.addEventListener('focus', onFocusSwitch);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) onFocusSwitch(); });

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
      if (e.k === 'switch') out.push(hhmmss(e.t) + '  ' + roTag + e.d);           // "-> Tekion"
      else out.push(hhmmss(e.t) + '  ' + roTag + e.s + '  ' + e.k + (e.d ? '  ' + e.d : ''));
    });
    return out.join('\n');
  }

  // Show the report in an on-page box (like the built-in Speed+steps report),
  // so Copy runs as a real in-page click with the page focused -- which is why
  // copying straight from the Tampermonkey menu was failing silently.
  function showReport() {
    var old = document.getElementById('wfx-box'); if (old) old.remove();
    var text = buildReport();
    var box = document.createElement('div');
    box.id = 'wfx-box';
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font:14px Segoe UI,sans-serif';
    box.innerHTML =
      '<style>#wfx-box *{color:#000 !important;background:#fff;font-family:Segoe UI,sans-serif}' +
      '#wfx-box button{border:1px solid #888;border-radius:4px;padding:6px 14px;cursor:pointer}' +
      '#wfx-box #wfx-copy{background:#2563eb !important;color:#fff !important;border-color:#2563eb}</style>' +
      '<div style="background:#fff;padding:14px;border-radius:8px;width:min(900px,94vw)">' +
      '<b>Workflow extras</b>' +
      '<p style="margin:6px 0;font-size:12px">Click Copy, then paste it to Claude along with the main "Speed + steps report". (You can also select the text and copy by hand.)</p>' +
      '<textarea id="wfx-txt" readonly style="width:100%;height:55vh;font:12px Consolas,monospace;border:1px solid #888;white-space:pre"></textarea>' +
      '<div style="text-align:right;margin-top:8px"><button id="wfx-close">Close</button> <button id="wfx-copy" style="font-weight:bold">Copy</button></div></div>';
    document.body.appendChild(box);
    var txt = box.querySelector('#wfx-txt');
    txt.value = text;
    txt.focus(); txt.select();
    box.querySelector('#wfx-close').onclick = function () { box.remove(); };
    box.querySelector('#wfx-copy').onclick = function () {
      txt.select();
      var done = function () { box.querySelector('#wfx-copy').textContent = '\u2713 Copied'; };
      try { navigator.clipboard.writeText(txt.value).then(done, function () { try { document.execCommand('copy'); } catch (e) {} done(); }); }
      catch (e) { try { document.execCommand('copy'); } catch (e2) {} done(); }
    };
  }

  GM_registerMenuCommand('📋 Show workflow extras (for Claude)', showReport);
  GM_registerMenuCommand('🗑️ Clear workflow extras log', function () {
    if (confirm('Clear the personal workflow extras log?')) writeLog([]);
  });
})();
