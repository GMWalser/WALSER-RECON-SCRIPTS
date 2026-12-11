// ==UserScript==
// @name         RV NHTSA Vehicle Insight
// @namespace    reconclipboard
// @version      0.5
// @author       Gabe
// @description  On the ReconVision dashboard, adds a one-line cliff-notes bar to each vehicle row: recall flag (red/amber/green), the top systems to check, and trim+engine (decoded from the VIN). Click for a tight card: recall areas, most-reported owner issues, and highlighted links to NHTSA, CarComplaints and RepairPal. All free, no login. Standalone test build.
// @match        https://app.reconvision.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @connect      vpic.nhtsa.dot.gov
// @connect      api.nhtsa.gov
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/NHTSA_INSIGHT.user.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/NHTSA_INSIGHT.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
'use strict';

const LOG = '[NHTSA Insight]';
function log(...a) { console.log(LOG, ...a); }

// ---------- tiny cache (GM storage, JSON, optional TTL) ----------
function cacheGet(key, ttlDays) {
  try {
    const raw = GM_getValue(key, '');
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (ttlDays && o.t && (Date.now() - o.t) > ttlDays * 86400000) return null;
    return o.v;
  } catch (e) { return null; }
}
function cacheSet(key, v) {
  try { GM_setValue(key, JSON.stringify({ t: Date.now(), v })); } catch (e) {}
}

// ---------- HTTP (GM_xmlhttpRequest -> JSON) ----------
function httpJSON(url) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET', url, timeout: 15000,
      onload: r => { try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(e); } },
      onerror: () => reject(new Error('network')),
      ontimeout: () => reject(new Error('timeout')),
    });
  });
}

// ---------- concurrency queue (be polite to NHTSA) ----------
const MAX_CONCURRENT = 3;
let active = 0;
const q = [];
function enqueue(fn) {
  return new Promise((resolve) => {
    q.push(async () => { try { resolve(await fn()); } catch (e) { resolve(null); } });
    pump();
  });
}
function pump() {
  while (active < MAX_CONCURRENT && q.length) {
    const job = q.shift();
    active++;
    job().finally(() => { active--; pump(); });
  }
}

// ---------- NHTSA data ----------
async function decodeVin(vin) {
  const ck = 'nhtsa_dec_' + vin;
  const c = cacheGet(ck, 0);               // VIN decode never changes -> permanent
  if (c) return c;
  const d = await httpJSON('https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/' + encodeURIComponent(vin) + '?format=json');
  const r = (d && d.Results && d.Results[0]) || {};
  const out = {
    make:  r.Make || '', model: r.Model || '', year: r.ModelYear || '',
    trim:  r.Trim || r.Series || '',
    disp:  r.DisplacementL || '', cyl: r.EngineCylinders || '',
    fuel:  r.FuelTypePrimary || '', body: r.BodyClass || '',
  };
  cacheSet(ck, out);
  return out;
}

// reduce NHTSA's long taxonomy to a top-level system name, e.g.
// "ELECTRICAL SYSTEM:12V/24V/48V BATTERY:CABLES" -> "Electrical System"
function normSystem(s) {
  return titleCase(String(s || '').split(':')[0].trim());
}
function topComplaintSystems(results) {
  const counts = {};
  (results || []).forEach(x => {
    const name = normSystem(String(x.components || '').split(/[,;]/)[0]);
    if (name) counts[name] = (counts[name] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
}
function uniqueRecallSystems(results) {
  const seen = new Set(), out = [];
  (results || []).forEach(x => {
    String(x.Component || x.component || '').split(/[,;]/).forEach(part => {
      const name = normSystem(part);
      const k = name.toUpperCase();
      if (name && !seen.has(k)) { seen.add(k); out.push(name); }
    });
  });
  return out;
}

async function recallsAndComplaints(make, model, year) {
  if (!make || !model || !year) return { recallCount: 0, recallSystems: [], complaintCount: 0, topIssues: [] };
  const ck = 'nhtsa_rc2_' + year + '_' + make.toUpperCase() + '_' + model.toUpperCase();
  const c = cacheGet(ck, 7);               // refresh weekly
  if (c) return c;
  const base = '?make=' + encodeURIComponent(make) + '&model=' + encodeURIComponent(model) + '&modelYear=' + encodeURIComponent(year);
  let rec = {}, com = {};
  try { rec = await httpJSON('https://api.nhtsa.gov/recalls/recallsByVehicle' + base); } catch (e) {}
  try { com = await httpJSON('https://api.nhtsa.gov/complaints/complaintsByVehicle' + base); } catch (e) {}
  const recResults = rec.results || rec.Results || [];
  const comResults = com.results || com.Results || [];
  const out = {
    recallCount: rec.Count != null ? rec.Count : (rec.count != null ? rec.count : recResults.length),
    recallSystems: uniqueRecallSystems(recResults),
    complaintCount: com.count != null ? com.count : (com.Count != null ? com.Count : comResults.length),
    topIssues: topComplaintSystems(comResults),
  };
  cacheSet(ck, out);
  return out;
}

// ---------- row parsing ----------
const VIN_RE = /[A-HJ-NPR-Z0-9]{17}/;      // VINs exclude I, O, Q
function getVin(link) {
  const items = link.querySelectorAll('[class*="info-bar__item"]');
  for (const el of items) {
    const s = (el.innerText || '').toUpperCase().replace(/\s+/g, '');
    const m = s.match(VIN_RE);
    if (m) return m[0];
  }
  return '';
}
function getYMM(link) {
  const el = link.querySelector('.info-bar__item--make');
  const t = el ? el.innerText.trim() : '';
  // e.g. "'20 Ford Explorer" or "2020 Ford Explorer"
  const m = t.match(/^'?(\d{2,4})\s+(\S+)\s+(.+)$/);
  if (!m) return null;
  let yr = m[1];
  if (yr.length === 2) yr = (parseInt(yr, 10) > 50 ? '19' : '20') + yr;
  return { year: yr, make: m[2], model: m[3].trim() };
}

// ---------- rendering ----------
function engineStr(d) {
  let s = '';
  if (d.disp) s += (Math.round(parseFloat(d.disp) * 10) / 10) + 'L';
  if (d.cyl) s += (s ? ' ' : '') + d.cyl + '-cyl';
  const f = (d.fuel || '').toLowerCase();
  if (f.includes('diesel')) s += ' Diesel';
  else if (f.includes('electric') && !f.includes('gasoline')) s += ' EV';
  else if (f.includes('electric')) s += ' Hybrid';
  return s || '';
}

function buildStrip(link) {
  const host = document.createElement('div');
  host.className = 'nhtsa-strip nhtsa-loading';
  host.innerHTML = '<div class="nhtsa-bar"><span class="nhtsa-mut">⏳ NHTSA…</span></div>';
  const makeEl = link.querySelector('.info-bar__item--make');
  const parent = makeEl ? makeEl.parentElement : link;
  parent.appendChild(host);
  return host;
}

// ---- CLIFF NOTES: one scannable line, color-coded, click for the card ----
function fillStrip(host, dec, rc, vin) {
  host.className = 'nhtsa-strip';
  host.innerHTML = '';
  const recall = rc.recallCount > 0;
  const look = (rc.topIssues || []).filter(i => meaningful(i.name)).map(i => i.name);
  host.classList.add(recall ? 'nhtsa-flag' : (look.length ? 'nhtsa-watch' : 'nhtsa-clear'));

  // --- the one-line bar ---
  const bar = document.createElement('div');
  bar.className = 'nhtsa-bar';
  const spec = [dec.trim, engineStr(dec)].filter(Boolean).join(' ');
  const seg = [];
  seg.push('<b class="nhtsa-stat">' + (recall ? '🔴 ' + rc.recallCount + ' recall' + (recall && rc.recallCount === 1 ? '' : 's') : '🟢 no recalls') + '</b>');
  if (look.length) seg.push('<span class="nhtsa-look">⚡ check: ' + look.slice(0, 2).map(esc).join(', ') + '</span>');
  if (spec) seg.push('<span class="nhtsa-spec2">' + esc(spec) + '</span>');
  bar.innerHTML = seg.join('<span class="nhtsa-sep">·</span>') + '<span class="nhtsa-caret">▾</span>';
  host.appendChild(bar);

  // --- the card (collapsed) ---
  const card = document.createElement('div');
  card.className = 'nhtsa-card';
  card.style.display = 'none';
  let html = '';
  if (recall) {
    const sys = (rc.recallSystems || []).filter(meaningful).slice(0, 8);
    html += '<div class="nhtsa-sec"><div class="nhtsa-k nhtsa-k-bad">⚠ Open recalls · ' + rc.recallCount + '</div>'
         +  '<div class="nhtsa-tags">' + (sys.length ? sys.map(s => '<span class="nhtsa-tag t-bad">' + esc(s) + '</span>').join('') : '<span class="nhtsa-mut">open the VIN link below</span>') + '</div></div>';
  }
  if (look.length) {
    const w = look.slice(0, 6);
    html += '<div class="nhtsa-sec"><div class="nhtsa-k">🔍 Owners most report'
         +  (rc.complaintCount ? ' <span class="nhtsa-mut">· ' + rc.complaintCount + ' reports</span>' : '') + '</div>'
         +  '<div class="nhtsa-tags">' + w.map(s => '<span class="nhtsa-tag">' + esc(s) + '</span>').join('') + '</div></div>';
  }
  if (!recall && !look.length) html += '<div class="nhtsa-sec"><span class="nhtsa-mut">No recalls or notable complaint pattern on file.</span></div>';

  const links = [];
  if (vin) links.push('<a class="nhtsa-link" target="_blank" rel="noopener" href="https://www.nhtsa.gov/recalls?vin=' + encodeURIComponent(vin) + '">⚠ Recalls for THIS VIN ↗</a>');
  if (dec.year && dec.make && dec.model) {
    const vurl = 'https://www.nhtsa.gov/vehicle/' + encodeURIComponent(dec.year) + '/' + encodeURIComponent(dec.make.toUpperCase()) + '/' + encodeURIComponent(dec.model.toUpperCase());
    links.push('<a class="nhtsa-link" target="_blank" rel="noopener" href="' + vurl + '">🔎 Full NHTSA record ↗</a>');
    const cc = 'https://www.carcomplaints.com/' + encodeURIComponent(ccMake(dec.make)) + '/' + encodeURIComponent(ccSeg(dec.model)) + '/' + encodeURIComponent(dec.year) + '/';
    links.push('<a class="nhtsa-link nhtsa-link-alt" target="_blank" rel="noopener" href="' + cc + '">🔧 CarComplaints ↗</a>');
    const rp = 'https://repairpal.com/' + encodeURIComponent(String(dec.make).toLowerCase()) + '/' + encodeURIComponent(String(dec.model).toLowerCase().replace(/\s+/g, '-'));
    links.push('<a class="nhtsa-link nhtsa-link-alt" target="_blank" rel="noopener" href="' + rp + '">🛠 RepairPal ↗</a>');
  }
  if (links.length) html += '<div class="nhtsa-links">' + links.join('') + '</div>';
  html += '<div class="nhtsa-src">Model-level direction to check — not a report on this specific car.</div>';
  card.innerHTML = html;
  host.appendChild(card);

  bar.title = 'Click for recall + complaint detail';
  bar.addEventListener('click', e => {
    e.preventDefault(); e.stopPropagation();
    const open = card.style.display === 'none';
    card.style.display = open ? 'block' : 'none';
    host.classList.toggle('nhtsa-open', open);
  });
}

// NHTSA catch-all / noise categories that give a tech no direction
const JUNK_SYS = new Set(['UNKNOWN OR OTHER', 'UNKNOWN', 'OTHER', 'NO SUMMARY PROVIDED', '']);
function meaningful(name) { return !JUNK_SYS.has(String(name || '').toUpperCase().trim()); }
function esc(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function titleCase(s) {
  return String(s).toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase());
}
// CarComplaints uses these makes all-caps; everything else is Title Case (Kia, Ford, ...)
const CC_MAKE = { 'GMC': 'GMC', 'BMW': 'BMW', 'RAM': 'RAM', 'GM': 'GM', 'MINI': 'MINI', 'MERCEDES-BENZ': 'Mercedes-Benz' };
function ccMake(m) { const u = String(m || '').toUpperCase(); return CC_MAKE[u] || titleCase(m); }
function ccSeg(s) { return titleCase(s).trim().replace(/\s+/g, '_'); }

// ---------- per-row processing ----------
async function processRow(link) {
  if (link.dataset.nhtsa) return;
  const vin = getVin(link);
  const ymmRow = getYMM(link);
  if (!vin && !ymmRow) return;            // row not fully rendered yet; a later scan retries
  link.dataset.nhtsa = '1';
  const host = buildStrip(link);

  let dec = { make: '', model: '', year: '', trim: '', disp: '', cyl: '', fuel: '' };
  if (vin) {
    const d = await enqueue(() => decodeVin(vin));
    if (d) dec = d;
  }
  // prefer decoded year/make/model (matches NHTSA DB); fall back to the row text
  const year  = dec.year  || (ymmRow && ymmRow.year)  || '';
  const make  = dec.make  || (ymmRow && ymmRow.make)  || '';
  const model = dec.model || (ymmRow && ymmRow.model) || '';
  const rc = await enqueue(() => recallsAndComplaints(make, model, year));
  log(vin || (make + ' ' + model + ' ' + year), '->', 'recalls', rc && rc.recallCount, 'complaints', rc && rc.complaintCount, 'trim', dec.trim, 'eng', engineStr(dec));
  fillStrip(host, dec, rc || { recallCount: 0, complaintCount: 0, topIssues: [], recallSystems: [] }, vin);
}

// ---------- scan loop (RV is a SPA; rows come and go) ----------
function scan() {
  document.querySelectorAll('a.work-order-link').forEach(link => {
    if (!link.dataset.nhtsa) processRow(link);
  });
}

GM_addStyle(`
  .nhtsa-strip{position:relative;margin-top:5px;font-family:"Segoe UI",system-ui,sans-serif;}
  /* one-line cliff-notes bar, color-coded by a left accent */
  .nhtsa-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;
    padding:4px 9px 4px 10px;border-radius:7px;cursor:pointer;user-select:none;
    font-size:12px;line-height:1.4;background:#0e1626;border:1px solid #334155;
    border-left-width:4px;transition:background .12s;}
  .nhtsa-bar:hover{background:#15213a;}
  .nhtsa-loading .nhtsa-bar{cursor:default;border-left-color:#475569;}
  .nhtsa-flag  .nhtsa-bar{border-left-color:#ef4444;}
  .nhtsa-watch .nhtsa-bar{border-left-color:#f59e0b;}
  .nhtsa-clear .nhtsa-bar{border-left-color:#22c55e;}
  .nhtsa-stat{white-space:nowrap;font-weight:800;letter-spacing:.2px;}
  .nhtsa-flag  .nhtsa-stat{color:#fca5a5;}
  .nhtsa-clear .nhtsa-stat{color:#86efac;}
  .nhtsa-watch .nhtsa-stat{color:#86efac;}
  .nhtsa-look{color:#fde68a;font-weight:700;white-space:nowrap;}
  .nhtsa-spec2{color:#94a3b8;white-space:nowrap;}
  .nhtsa-sep{color:#475569;}
  .nhtsa-caret{margin-left:auto;color:#64748b;font-size:10px;}
  .nhtsa-open .nhtsa-caret{transform:rotate(180deg);}
  /* the card */
  .nhtsa-card{position:absolute;top:100%;left:0;margin-top:5px;z-index:2147483000;
    width:340px;max-width:72vw;padding:11px 12px;background:#0b1220;border:1px solid #334155;
    border-radius:9px;box-shadow:0 10px 30px rgba(0,0,0,.6);color:#cbd5e1;font-size:12px;}
  .nhtsa-sec{margin-bottom:10px;}
  .nhtsa-k{font-weight:800;color:#e2e8f0;margin-bottom:5px;font-size:10px;
    text-transform:uppercase;letter-spacing:.5px;}
  .nhtsa-k-bad{color:#fca5a5;}
  .nhtsa-tags{display:flex;flex-wrap:wrap;gap:4px;}
  .nhtsa-tag{display:inline-block;padding:3px 9px;border-radius:12px;font-size:11px;font-weight:700;
    background:#1e293b;color:#cbd5e1;border:1px solid #475569;}
  .nhtsa-tag.t-bad{background:#450a0a;color:#fecaca;border-color:#b91c1c;}
  .nhtsa-mut{color:#64748b;}
  .nhtsa-links{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:4px;}
  .nhtsa-link{display:block;padding:7px 8px;background:#172554;color:#bfdbfe !important;border:1px solid #3b82f6;
    border-radius:6px;font-weight:700;font-size:11px;text-decoration:none;text-align:center;}
  .nhtsa-link:hover{background:#1e3a8a;color:#dbeafe !important;}
  .nhtsa-link-alt{background:#1c2a12;color:#d9f99d !important;border-color:#65a30d;}
  .nhtsa-link-alt:hover{background:#365314;color:#ecfccb !important;}
  .nhtsa-src{margin-top:9px;color:#64748b;font-size:10px;font-style:italic;}
`);

scan();
setInterval(scan, 1500);
log('v0.5 loaded');
})();
