// ==UserScript==
// @name         RV NHTSA Vehicle Insight
// @namespace    reconclipboard
// @version      0.9
// @author       Gabe
// @description  On the ReconVision dashboard, adds a one-line cliff-notes bar to each vehicle row: recall flag, the specific failures owners actually report (mined from NHTSA complaint text, not the vague category), and trim+engine from the VIN. Click for a card with each known issue + its report count (hover a tag for its most-mentioned causes), plus links to NHTSA, CarComplaints and RepairPal. All free, no login. Standalone test build.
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

// The REAL known problems live in the free-text complaint descriptions, not the
// coarse "POWER TRAIN" category. Scan the summaries for specific failure terms.
// [pattern, label]. Each complaint counts a label at most once.
const ISSUE_PATTERNS = [
  [/transmission|torque converter|\bcvt\b|shudder|limp mode|won'?t shift|hard shift|slip(s|ping|ped)?\b|flare|gear ?box/i, 'Transmission'],
  [/head gasket/i, 'Head gasket'],
  [/oil consum|burn(s|ing|ed)? oil|excessive oil|loss of oil|low oil|oil leak/i, 'Oil consumption / leak'],
  [/timing chain|timing belt|cam ?phaser|chain tensioner|rattle on (cold )?start/i, 'Timing chain / phasers'],
  [/water pump/i, 'Water pump'],
  [/radiator|coolant|overheat|cooling system|thermostat/i, 'Cooling / overheating'],
  [/turbo|wastegate|boost/i, 'Turbocharger'],
  [/misfire|spark ?plug|ignition coil|rough idle|carbon build/i, 'Misfire / ignition'],
  [/fuel pump|fuel injector|injector|fuel system|fuel sending/i, 'Fuel system'],
  [/wheel bearing|hub bearing/i, 'Wheel bearing'],
  [/alternator/i, 'Alternator'],
  [/battery drain|parasitic draw|dead battery|battery dies|keeps dying/i, 'Battery drain'],
  [/\ba\/?c\b|air condition|ac compressor|evaporator|blend door|no cold air/i, 'A/C'],
  [/brake|rotor|caliper|\babs\b|brake pedal/i, 'Brakes'],
  [/suspension|strut|\bshock(s| absorber)?\b|control arm|ball joint|sway bar|lower arm/i, 'Suspension'],
  [/steering|rack and pinion|steering wheel|power steering|electric steering/i, 'Steering'],
  [/sunroof|moonroof|panoramic roof/i, 'Sunroof'],
  [/\begr\b|\bdef\b|emission|catalytic|\bdpf\b|regen|check engine/i, 'Emissions / CEL'],
  [/paint|peel|clear ?coat|rust|corrosion|bubbl/i, 'Paint / rust'],
  [/infotainment|touchscreen|\bscreen\b|\bsync\b|bluetooth|back ?up camera|rear camera|apple carplay|android auto/i, 'Infotainment / camera'],
  [/door latch|door handle|window regulator|window motor|window (won'?t|will not)|liftgate|tailgate/i, 'Doors / windows'],
  [/stall(s|ing|ed)?|loss of power|shut(s)? off while|engine (fail|seiz|quit)|rod knock|knocking/i, 'Stalling / power loss'],
  [/lifter|afm|dod|cylinder deactivat/i, 'Lifters / AFM'],
  [/death wobble|shake at|vibrat/i, 'Vibration / wobble'],
];
// Causes are matched PER ISSUE so they can't bleed across (a transmission
// complaint will never show "throttle body"). Each issue has only its own
// relevant parts/symptoms. Issues with no list here simply show no causes.
const SUBCAUSES = {
  'Transmission': [[/torque converter/i, 'torque converter'], [/valve body/i, 'valve body'], [/(shift )?solenoid/i, 'shift solenoid'], [/\bclutch\b/i, 'clutch'], [/\bcvt\b|pulley/i, 'CVT belt/pulley'], [/\btcm\b|transmission control/i, 'TCM'], [/transmission fluid/i, 'low/burnt fluid'], [/slip|shudder|jerk|hard shift|hesitat|flare|won'?t shift|limp/i, 'slipping/shudder']],
  'Stalling / power loss': [[/fuel pump/i, 'fuel pump'], [/throttle body|throttle position/i, 'throttle body'], [/cam(shaft)? sensor|crank(shaft)? sensor|position sensor/i, 'cam/crank sensor'], [/\b(pcm|ecm|ecu)\b|computer|control module/i, 'PCM/computer'], [/fuel injector|injector/i, 'injectors'], [/mass air|\bmaf\b/i, 'MAF sensor'], [/spark ?plug|ignition coil|coil/i, 'plugs/coils'], [/fuel filter|fuel pressure/i, 'fuel delivery']],
  'Misfire / ignition': [[/spark ?plug/i, 'spark plugs'], [/ignition coil|coil pack|\bcoil/i, 'coils'], [/fuel injector|injector/i, 'injectors'], [/mass air|\bmaf\b/i, 'MAF sensor'], [/vacuum leak/i, 'vacuum leak']],
  'Oil consumption / leak': [[/piston ring|\brings?\b/i, 'piston rings'], [/\bpcv\b/i, 'PCV valve'], [/valve (cover )?(seal|gasket)/i, 'valve cover/seals'], [/rear main/i, 'rear main seal'], [/oil pan|gasket/i, 'gaskets'], [/oil pump/i, 'oil pump']],
  'Head gasket': [[/overheat/i, 'overheating'], [/coolant/i, 'coolant loss'], [/white smoke/i, 'white smoke'], [/milky|mix/i, 'oil/coolant mixing']],
  'Timing chain / phasers': [[/tensioner/i, 'tensioner'], [/cam phaser|phaser/i, 'cam phaser'], [/guide/i, 'chain guides'], [/rattle|cold start/i, 'cold-start rattle'], [/stretch/i, 'stretched chain']],
  'Lifters / AFM': [[/lifter/i, 'collapsed lifter'], [/\bafm\b|\bdod\b|cylinder deactivat/i, 'AFM/DOD'], [/cam(shaft)?/i, 'camshaft'], [/tick|knock|tap/i, 'ticking/knock']],
  'Cooling / overheating': [[/water pump/i, 'water pump'], [/thermostat/i, 'thermostat'], [/radiator/i, 'radiator'], [/head gasket/i, 'head gasket'], [/hose|coolant leak/i, 'coolant leak'], [/\bfan\b/i, 'cooling fan']],
  'Turbocharger': [[/wastegate/i, 'wastegate'], [/boost/i, 'boost loss'], [/\bseal|oil (in|line)/i, 'turbo seals'], [/actuator/i, 'actuator']],
  'Brakes': [[/rotor|warp/i, 'rotors'], [/caliper/i, 'calipers'], [/\babs\b/i, 'ABS'], [/master cylinder/i, 'master cylinder'], [/booster/i, 'brake booster'], [/\bpad/i, 'pads']],
  'Suspension': [[/strut/i, 'struts'], [/\bshock/i, 'shocks'], [/control arm/i, 'control arms'], [/ball joint/i, 'ball joints'], [/bushing/i, 'bushings'], [/sway bar/i, 'sway bar'], [/spring/i, 'springs']],
  'Steering': [[/rack|pinion/i, 'steering rack'], [/power steering pump|ps pump/i, 'PS pump'], [/tie rod/i, 'tie rods'], [/electric (power )?steering|\beps\b/i, 'electric steering'], [/wander|loose|play|clunk/i, 'loose/clunk']],
  'Fuel system': [[/fuel pump/i, 'fuel pump'], [/injector/i, 'injectors'], [/sending unit|fuel gauge|level sensor/i, 'fuel sending unit'], [/fuel line|fuel leak/i, 'fuel leak'], [/fuel filter/i, 'fuel filter']],
  'Battery drain': [[/parasitic/i, 'parasitic draw'], [/alternator/i, 'alternator'], [/module|\bbcm\b/i, 'module staying awake'], [/\bbattery\b/i, 'weak battery']],
  'A/C': [[/compressor/i, 'compressor'], [/evaporator/i, 'evaporator'], [/condenser/i, 'condenser'], [/blend door/i, 'blend door'], [/refrigerant|recharge|leak/i, 'refrigerant leak']],
  'Emissions / CEL': [[/\begr\b/i, 'EGR valve'], [/purge|evap/i, 'EVAP/purge'], [/catalytic|\bcat\b/i, 'catalytic converter'], [/o2 sensor|oxygen sensor/i, 'O2 sensor'], [/\bdpf\b|regen|\bdef\b/i, 'DPF/DEF']],
  'Wheel bearing': [[/front/i, 'front bearing'], [/rear/i, 'rear bearing'], [/\bhub\b/i, 'hub assembly'], [/hum|growl|roar|noise/i, 'humming noise']],
  'Infotainment / camera': [[/back ?up camera|rear camera/i, 'backup camera'], [/screen|display|touchscreen/i, 'screen'], [/bluetooth|pairing/i, 'bluetooth'], [/freeze|reboot|software|update|glitch/i, 'software/freezing'], [/carplay|android auto/i, 'CarPlay/Android Auto']],
  'Doors / windows': [[/window regulator|window motor/i, 'window regulator'], [/door latch/i, 'door latch'], [/door handle/i, 'door handle'], [/liftgate|tailgate/i, 'liftgate']],
  'Paint / rust': [[/clear ?coat|peel/i, 'clearcoat peeling'], [/rust|corrosion/i, 'rust'], [/bubbl/i, 'paint bubbling']],
  'Vibration / wobble': [[/death wobble/i, 'death wobble'], [/balance|tire/i, 'tire/balance'], [/drive ?shaft|u-?joint/i, 'driveshaft/U-joint'], [/motor mount|engine mount/i, 'motor mounts']],
};
function knownIssuesFromComplaints(results) {
  const counts = {}, causes = {};
  (results || []).forEach(x => {
    const s = String(x.summary || '');
    if (!s) return;
    const hits = [];
    for (const [re, label] of ISSUE_PATTERNS) { if (re.test(s)) hits.push(label); }
    if (!hits.length) return;
    hits.forEach(l => {
      counts[l] = (counts[l] || 0) + 1;
      const subs = SUBCAUSES[l];
      if (!subs) return;
      if (!causes[l]) causes[l] = {};
      for (const [re, term] of subs) { if (re.test(s)) causes[l][term] = (causes[l][term] || 0) + 1; }   // only THIS issue's causes
    });
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, n]) => {
    const cz = Object.entries(causes[name] || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([term, c]) => ({ term, c }));
    return { name, n, causes: cz };
  });
}

async function recallsAndComplaints(make, model, year) {
  if (!make || !model || !year) return { recallCount: 0, recallSystems: [], complaintCount: 0, topIssues: [] };
  const ck = 'nhtsa_rc5_' + year + '_' + make.toUpperCase() + '_' + model.toUpperCase();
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
    knownIssues: knownIssuesFromComplaints(comResults),   // specific failures from free text
    topIssues: topComplaintSystems(comResults),           // coarse category fallback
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
  // specific failures from free text preferred; fall back to coarse category
  const known = (rc.knownIssues || []).filter(i => meaningful(i.name));
  const look = (known.length ? known : (rc.topIssues || []).filter(i => meaningful(i.name))).map(i => i.name);
  host.classList.add(recall ? 'nhtsa-flag' : (look.length ? 'nhtsa-watch' : 'nhtsa-clear'));

  // --- the one-line bar ---
  const bar = document.createElement('div');
  bar.className = 'nhtsa-bar';
  const spec = [dec.trim, engineStr(dec)].filter(Boolean).join(' ');
  const seg = [];
  seg.push('<b class="nhtsa-stat">' + (recall ? '🔴 ' + rc.recallCount + ' recall' + (rc.recallCount === 1 ? '' : 's') : '🟢 no recalls') + '</b>');
  if (look.length) seg.push('<span class="nhtsa-look">⚡ ' + look.slice(0, 2).map(esc).join(', ') + '</span>');
  if (spec) seg.push('<span class="nhtsa-spec2">' + esc(spec) + '</span>');
  bar.innerHTML = seg.join('<span class="nhtsa-sep">·</span>');
  host.appendChild(bar);

  // --- the card (collapsed) ---
  const card = document.createElement('div');
  card.className = 'nhtsa-card';
  card.style.display = 'none';
  card.addEventListener('click', e => e.stopPropagation());   // don't let the row navigate
  let html = '';
  if (recall) {
    const sys = (rc.recallSystems || []).filter(meaningful).slice(0, 8);
    html += '<div class="nhtsa-sec"><div class="nhtsa-k nhtsa-k-bad">⚠ Open recalls · ' + rc.recallCount + '</div>'
         +  '<div class="nhtsa-tags">' + (sys.length ? sys.map(s => '<span class="nhtsa-tag t-bad">' + esc(s) + '</span>').join('') : '<span class="nhtsa-mut">open the VIN link below</span>') + '</div></div>';
  }
  if (known.length) {
    const w = known.slice(0, 8);
    html += '<div class="nhtsa-sec"><div class="nhtsa-k">🔧 Known issues — owner reports'
         +  (rc.complaintCount ? ' <span class="nhtsa-mut">· ' + rc.complaintCount + ' total</span>' : '') + '</div>'
         +  '<div class="nhtsa-tags">' + w.map(i => {
              const cz = i.causes || [];
              const tip = cz.length ? 'Most-mentioned causes: ' + cz.map(c => c.term + ' (' + c.c + ')').join(', ')
                                    : i.n + ' owner reports — open the links below for specifics';
              return '<span class="nhtsa-tag" title="' + escAttr(tip) + '">' + esc(i.name) + ' <b class="nhtsa-n">' + i.n + '</b></span>';
            }).join('') + '</div>'
         +  '<div class="nhtsa-hoverhint">hover a tag for its common causes</div></div>';
  } else if (look.length) {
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
function escAttr(s) { return esc(s).replace(/"/g, '&quot;'); }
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
  .nhtsa-bar{display:flex;align-items:baseline;gap:3px 7px;flex-wrap:wrap;box-sizing:border-box;
    width:100%;max-width:340px;padding:5px 9px;border-radius:7px;cursor:pointer;user-select:none;
    font-size:12px;line-height:1.35;background:#0e1626;border:1px solid #334155;
    border-left-width:4px;transition:background .12s;}
  .nhtsa-bar:hover{background:#15213a;border-color:#475569;}
  .nhtsa-loading .nhtsa-bar{cursor:default;border-left-color:#475569;}
  .nhtsa-flag  .nhtsa-bar{border-left-color:#ef4444;}
  .nhtsa-watch .nhtsa-bar{border-left-color:#f59e0b;}
  .nhtsa-clear .nhtsa-bar{border-left-color:#22c55e;}
  .nhtsa-open   .nhtsa-bar{background:#15213a;border-color:#475569;}
  .nhtsa-stat{white-space:nowrap;font-weight:800;letter-spacing:.2px;}
  .nhtsa-flag  .nhtsa-stat{color:#fca5a5;}
  .nhtsa-clear .nhtsa-stat{color:#86efac;}
  .nhtsa-watch .nhtsa-stat{color:#86efac;}
  .nhtsa-look{color:#fde68a;font-weight:700;}
  .nhtsa-spec2{color:#94a3b8;}
  .nhtsa-sep{color:#475569;}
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
  .nhtsa-n{color:#fbbf24;font-weight:800;margin-left:2px;}
  .nhtsa-mut{color:#64748b;}
  .nhtsa-links{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:4px;}
  .nhtsa-link{display:block;padding:7px 8px;background:#172554;color:#bfdbfe !important;border:1px solid #3b82f6;
    border-radius:6px;font-weight:700;font-size:11px;text-decoration:none;text-align:center;}
  .nhtsa-link:hover{background:#1e3a8a;color:#dbeafe !important;}
  .nhtsa-link-alt{background:#1c2a12;color:#d9f99d !important;border-color:#65a30d;}
  .nhtsa-link-alt:hover{background:#365314;color:#ecfccb !important;}
  .nhtsa-src{margin-top:9px;color:#64748b;font-size:10px;font-style:italic;}
  .nhtsa-tag[title]{cursor:help;}
  .nhtsa-tag[title]:hover{border-color:#94a3b8;}
  .nhtsa-hoverhint{margin-top:5px;color:#64748b;font-size:9px;font-style:italic;}
`);

scan();
setInterval(scan, 1500);
log('v0.9 loaded');
})();
