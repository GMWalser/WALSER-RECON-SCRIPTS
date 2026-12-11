// ==UserScript==
// @name         RV NHTSA Vehicle Insight
// @namespace    reconclipboard
// @version      0.4
// @author       Gabe
// @description  On the ReconVision dashboard, adds a compact chip strip to each vehicle row: trim + engine size (decoded from the VIN) and known-issue pointers (open NHTSA recalls + the most-complained-about systems for that year/make/model). Click to expand: highlighted links to NHTSA's full record (recalls, complaints, investigations, bulletins), CarComplaints and RepairPal. All free, no login. Standalone test build.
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
function chip(text, kind) {
  const c = document.createElement('span');
  c.className = 'nhtsa-chip nhtsa-' + kind;
  c.textContent = text;
  return c;
}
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
  host.className = 'nhtsa-strip';
  host.innerHTML = '<span class="nhtsa-chip nhtsa-load">⏳ NHTSA…</span>';
  const makeEl = link.querySelector('.info-bar__item--make');
  const parent = makeEl ? makeEl.parentElement : link;
  parent.appendChild(host);
  return host;
}

function fillStrip(host, dec, rc, vin) {
  host.innerHTML = '';
  const row = document.createElement('div');
  row.className = 'nhtsa-row';

  const eng = engineStr(dec);
  const specTxt = [dec.trim, eng].filter(Boolean).join(' · ');
  if (specTxt) row.appendChild(chip('🔧 ' + specTxt, 'spec'));

  if (rc.recallCount > 0) row.appendChild(chip('⚠ ' + rc.recallCount + ' recall' + (rc.recallCount === 1 ? '' : 's'), 'recall'));
  else row.appendChild(chip('✓ no recalls', 'ok'));

  const issues = (rc.topIssues || []).filter(i => meaningful(i.name));
  if (issues.length) {
    const names = issues.slice(0, 3).map(i => i.name).join(' · ');
    row.appendChild(chip('🩺 ' + names, 'issue'));
  }

  host.appendChild(row);

  // detail popover (collapsed) -- short, direction-only
  const detail = document.createElement('div');
  detail.className = 'nhtsa-detail';
  detail.style.display = 'none';
  let html = '';
  if (rc.recallCount > 0) {
    const all = (rc.recallSystems || []).filter(meaningful);
    const sys = all.slice(0, 8);
    const extra = all.length - sys.length;
    html += '<div class="nhtsa-h">Recalls — check (' + rc.recallCount + ')</div>';
    html += '<div class="nhtsa-li">' + (sys.map(esc).join(' · ') || '—') + (extra > 0 ? ' <span class="nhtsa-mut">+' + extra + ' more</span>' : '') + '</div>';
  } else {
    html += '<div class="nhtsa-li">✓ No open recalls.</div>';
  }
  const watch = (rc.topIssues || []).filter(i => meaningful(i.name)).slice(0, 5);
  if (watch.length) {
    html += '<div class="nhtsa-h">Watch for</div>';
    html += '<div class="nhtsa-li">' + watch.map(i => esc(i.name)).join(' · ') + '</div>';
  }
  // highlighted links to the real specifics on NHTSA
  const links = [];
  if (vin) links.push('<a class="nhtsa-link" target="_blank" rel="noopener" href="https://www.nhtsa.gov/recalls?vin=' + encodeURIComponent(vin) + '">⚠ Recalls for this VIN ↗</a>');
  if (dec.year && dec.make && dec.model) {
    const vurl = 'https://www.nhtsa.gov/vehicle/' + encodeURIComponent(dec.year) + '/' + encodeURIComponent(dec.make.toUpperCase()) + '/' + encodeURIComponent(dec.model.toUpperCase());
    links.push('<a class="nhtsa-link" target="_blank" rel="noopener" href="' + vurl + '">🔎 Full NHTSA record — complaints, investigations &amp; bulletins ↗</a>');
    // third-party "what breaks on this car" references (free, no login) — best-effort deep links
    const cc = 'https://www.carcomplaints.com/' + encodeURIComponent(ccMake(dec.make)) + '/' + encodeURIComponent(ccSeg(dec.model)) + '/' + encodeURIComponent(dec.year) + '/';
    links.push('<a class="nhtsa-link nhtsa-link-alt" target="_blank" rel="noopener" href="' + cc + '">🔧 Common problems — CarComplaints ↗</a>');
    const rp = 'https://repairpal.com/' + encodeURIComponent(String(dec.make).toLowerCase()) + '/' + encodeURIComponent(String(dec.model).toLowerCase().replace(/\s+/g, '-'));
    links.push('<a class="nhtsa-link nhtsa-link-alt" target="_blank" rel="noopener" href="' + rp + '">🛠 Repair guide &amp; costs — RepairPal ↗</a>');
  }
  if (links.length) html += '<div class="nhtsa-links">' + links.join('') + '</div>';
  html += '<div class="nhtsa-src">NHTSA — guidance only, not car-specific.</div>';
  detail.innerHTML = html;
  host.appendChild(detail);

  row.style.cursor = 'pointer';
  row.title = 'Click for recall + complaint direction';
  row.addEventListener('click', e => {
    e.preventDefault(); e.stopPropagation();
    detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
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
  .nhtsa-strip{position:relative;margin-top:5px;font-family:"Segoe UI",sans-serif;}
  .nhtsa-row{display:flex;flex-wrap:wrap;gap:4px;align-items:center;}
  .nhtsa-chip{display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;
    line-height:1.5;white-space:nowrap;border:1px solid transparent;}
  .nhtsa-load{background:#1e293b;color:#94a3b8;border-color:#334155;}
  .nhtsa-spec{background:#1e293b;color:#cbd5e1;border-color:#475569;}
  .nhtsa-recall{background:#7f1d1d;color:#fecaca;border-color:#ef4444;}
  .nhtsa-ok{background:#14321f;color:#86efac;border-color:#166534;}
  .nhtsa-issue{background:#78350f;color:#fde68a;border-color:#d97706;}
  .nhtsa-detail{position:absolute;top:100%;left:0;margin-top:4px;z-index:2147483000;
    width:330px;max-width:70vw;padding:9px 11px;background:#0b1220;border:1px solid #475569;
    border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.5);color:#cbd5e1;font-size:12px;}
  .nhtsa-h{font-weight:800;color:#e2e8f0;margin:6px 0 2px;font-size:10px;text-transform:uppercase;letter-spacing:.4px;}
  .nhtsa-h:first-child{margin-top:0;}
  .nhtsa-li{margin:1px 0;line-height:1.45;}
  .nhtsa-mut{color:#64748b;}
  .nhtsa-links{display:flex;flex-direction:column;gap:5px;margin-top:9px;}
  .nhtsa-link{display:block;padding:6px 9px;background:#172554;color:#bfdbfe !important;border:1px solid #3b82f6;
    border-radius:6px;font-weight:700;font-size:11px;text-decoration:none;text-align:center;}
  .nhtsa-link:hover{background:#1e3a8a;color:#dbeafe !important;}
  .nhtsa-link-alt{background:#1c2a12;color:#d9f99d !important;border-color:#65a30d;}
  .nhtsa-link-alt:hover{background:#365314;color:#ecfccb !important;}
  .nhtsa-src{margin-top:7px;color:#64748b;font-size:10px;font-style:italic;}
`);

scan();
setInterval(scan, 1500);
log('v0.4 loaded');
})();
