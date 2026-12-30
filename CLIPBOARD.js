// ==UserScript==
// @name         Recon Clipboard
// @namespace    reconclipboard
// @version      6.16
// @author       Gabe
// @updateURL    https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/CLIPBOARD.js
// @downloadURL  https://raw.githubusercontent.com/GMWalser/WALSER-RECON-SCRIPTS/refs/heads/main/CLIPBOARD.js
// @match        https://app.partstech.com/*
// @match        https://app.tekioncloud.com/*
// @match        https://*.reconvision.com/*
// @match        https://shop.usautoforce.com/*
// @match        https://repairlinkshop.com/*
// @match        https://thewalserway.sharepoint.com/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @run-at       document-start
// ==/UserScript==

(function () {
'use strict';

const IS_PARTSTECH   = location.hostname.includes('partstech');
const IS_TEKION      = location.hostname.includes('tekion');
const IS_RECONVISION = location.hostname.includes('reconvision');
const IS_USAUTOFORCE = location.hostname.includes('usautoforce');
const IS_REPAIRLINK  = location.hostname.includes('repairlinkshop');
const IS_PI          = IS_TEKION && location.pathname.includes('/parts/inventory/part');
// CONFIRMED (7/9/26): the PO form is rendered as a TAB inside Tekion's
// single-page app -- the URL never changes when you open it, it stays
// identical to the RO Sales page URL. The old IS_PO check (looking for
// ?create=true in the URL) could therefore never become true. Removed
// entirely in favor of DOM-based detection at the point of use, since
// that's the only reliable signal in a tabbed SPA like this.
const IS_RO_SALES    = IS_TEKION && location.pathname.includes('/parts/ro-sales/') && !IS_PI;
const IS_RV_WO_EDIT  = IS_RECONVISION && /\/work_orders\/\d+\/edit/.test(location.pathname);
// The Pulse Log is the one Excel-Online doc with this sourcedoc GUID.
const IS_PULSE_LOG   = location.hostname.includes('thewalserway.sharepoint') && location.href.toLowerCase().includes('eec18d58');

// Heartbeat: while the Pulse Log is open, stamp shared storage every few
// seconds so the Tekion side knows not to open a second copy of it.
if (IS_PULSE_LOG) {
  const beat = () => { try { GM_setValue('rv_pulse_log_open', Date.now()); } catch (e) {} };
  beat();
  setInterval(beat, 3000);
  window.addEventListener('beforeunload', () => { try { GM_setValue('rv_pulse_log_open', 0); } catch (e) {} });

  // Excel-for-the-web runs in a Microsoft frame. When you switch to this tab it
  // often takes several clicks before a cell is focused enough to accept Ctrl+V.
  // Nudge keyboard focus into that frame on load / when the tab is shown so one
  // click selects a cell. (We can't paste for you -- MS blocks cross-frame access.)
  const focusGrid = () => {
    try {
      const f = [...document.querySelectorAll('iframe')]
        .filter(el => el.offsetWidth > 300 && el.offsetHeight > 300)[0];
      if (f) { f.focus(); try { f.contentWindow.focus(); } catch (e) {} }
    } catch (e) {}
  };
  setTimeout(focusGrid, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(focusGrid, 150); });
  window.addEventListener('focus', () => setTimeout(focusGrid, 150));
}

// v6.04: leave a note in the speed + steps report
function rvNote(msg) { try { window.dispatchEvent(new CustomEvent('wr-note', { detail: '[Recon Clipboard] ' + msg })); } catch (e) {} console.log('[Clip]', msg); }

// v6.00 speed: page watchers run at most once per `ms` (Tekion changes the page many times a second)
function rvThrottle(fn, ms) {
    let last = 0, timer = null;
    return function () {
        if (timer) return;
        timer = setTimeout(() => { timer = null; last = Date.now(); fn(); }, Math.max(0, ms - (Date.now() - last)));
    };
}
// v6.00 speed: the VIN from Tekion's header box; the slow whole-page search at most every 10 s
let rvVinCache = '', rvVinFullAt = 0;
function rvFindVin() {
    for (const el of document.querySelectorAll('span[class*="copyToClipboard_labelContent"]')) {
        const t = (el.textContent || '').trim();
        if (/^[A-HJ-NPR-Z0-9]{17}$/.test(t)) return (rvVinCache = t);
    }
    if (Date.now() - rvVinFullAt < 10000) return rvVinCache;
    rvVinFullAt = Date.now();
    for (const el of document.querySelectorAll('span,div,p,td,input')) {
        const t = (el.tagName === 'INPUT' ? el.value : el.childElementCount === 0 ? el.textContent : '') || '';
        const v = t.trim();
        if (/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return (rvVinCache = v);
    }
    return rvVinCache;
}

function getClip() {
    return {
        part:  GM_getValue('clip_part', ''),
        price: GM_getValue('clip_price', '')
    };
}

function setClip(part, price) {
    if (part  !== null) GM_setValue('clip_part',  part);
    if (price !== null) GM_setValue('clip_price', price);
}

// SEPARATE storage for the RO-Sales-selling-price -> RV-paste flow.
// CONFIRMED BUG (7/9/26): this used to share the same clip_part/clip_price
// slot as the PartsTech-cost -> Tekion-cost-price auto-fill flow. Since a
// background watcher on the RO Sales page continuously grabs whatever is
// in clip_price and auto-types it into Tekion's own Cost Price field the
// moment it sees anything there, right-clicking a SELLING price could get
// silently consumed/overwritten by that watcher, or leftover cost data
// could leak into the "paste onto line in RV" flow. Completely separate
// keys means these two flows can never collide again.
function getSellingClip() {
    return {
        part:  GM_getValue('clip_selling_part', ''),
        price: GM_getValue('clip_selling_price', '')
    };
}

function setSellingClip(part, price) {
    if (part  !== null) GM_setValue('clip_selling_part',  part);
    if (price !== null) GM_setValue('clip_selling_price', price);
}

// Cache logged-in user name
let cachedTekionUserName = '';
if (IS_TEKION) {
    // Fetch trim + stock directly from Tekion's inventory search API using GM_xmlhttpRequest.
    // Runs once per VIN per session, uses browser session cookies automatically.
    (function startVehicleDataCapture() {
        function saveVehicleData(trim, stock, vin, mileage) {
            if (!trim && !stock && !mileage) return;
            const key = 'rv_veh_' + (vin || 'last');
            try {
                const existing = JSON.parse(GM_getValue(key, '{}'));
                if (trim)  existing.trim  = trim;
                if (stock) existing.stock = stock;
                if (mileage) existing.mileage = mileage;
                GM_setValue(key, JSON.stringify(existing));
            } catch(e) {}
        }
        function getCookieVal(name) {
            const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
            return m ? decodeURIComponent(m[1]) : '';
        }
        function fetchVehicleData(vin, cb) {
            // Pull auth/context values from cookies (same ones Tekion's own frontend sends)
            const apiToken = getCookieVal('tekion-api-token');
            let tcookie = {};
            try { tcookie = JSON.parse(getCookieVal('tcookie') || '{}'); } catch(e) {}
            const hdrs = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
            if (apiToken) hdrs['Tekion-Api-Token'] = apiToken;
            if (tcookie.dealerId)     hdrs['Dealerid']         = String(tcookie.dealerId);
            if (tcookie.tenantname)   hdrs['Tenantname']       = tcookie.tenantname;
            if (tcookie.userId)       hdrs['Userid']           = tcookie.userId;
            if (tcookie.roleId)       hdrs['Roleid']           = tcookie.roleId;
            if (tcookie.clientid)     hdrs['Clientid']         = tcookie.clientid;
            if (tcookie.locale)       hdrs['Locale']           = tcookie.locale;
            if (tcookie.program)      hdrs['Program']          = tcookie.program;
            if (tcookie.applicationId) hdrs['Applicationid']   = tcookie.applicationId;
            if (tcookie['tek-siteId']) hdrs['Tek-Siteid']      = tcookie['tek-siteId'];
            if (tcookie['original-userid'])   hdrs['Original-Userid']   = tcookie['original-userid'];
            if (tcookie['original-tenantid']) hdrs['Original-Tenantid'] = tcookie['original-tenantid'];
            if (tcookie.productIds)   hdrs['Productids']       = Array.isArray(tcookie.productIds) ? tcookie.productIds.join(',') : tcookie.productIds;
            console.log('[RV] Headers built:', JSON.stringify(hdrs).slice(0,300));
            GM_xmlhttpRequest({
                method: 'POST',
                url: 'https://app.tekioncloud.com/api/vi/u/v1.0.0/inventory/tenant/v2/search',
                headers: hdrs,
                data: JSON.stringify({
                    filters: [{ field: 'vin', operator: 'IN', values: [vin], key: 'vin' }],
                    excludeFields: [], groupBy: [], includeFields: [],
                    searchText: '', searchableFields: [], sort: []
                }),
                onload: function(resp) {
                    console.log('[RV] HTTP status:', resp.status, '- body preview:', (resp.responseText||'').slice(0,200));
                    try {
                        const data = JSON.parse(resp.responseText);
                        const hits = data && data.data && data.data.hits;
                        if (!hits || !hits.length) { if (cb) cb(false); return; }
                        const v = hits[0];
                        const trim  = (v.trimDetails && v.trimDetails.trim) || '';
                        const stock = v.stockID || '';
                        saveVehicleData(trim, stock, vin);
                        if (cb) cb(!!(trim || stock));
                    } catch(e) { if (cb) cb(false); }
                },
                onerror: function() { console.log('[RV] API request error for', vin); if (cb) cb(false); },
                ontimeout: function() { console.log('[RV] API request timeout for', vin); if (cb) cb(false); }
            });
        }
        // Also poll DOM for when Vehicle Profile drawer is open (backup)
        setInterval(function() {
            const trimEl  = document.querySelector('#vehicleDetailsOverviewTrim');
            const stockEl = document.querySelector('#vehicleDetailsOverviewVehicleStockNumber');
            const mileageEl = document.querySelector('#vehicleDetailsOverviewLastOdometerReadingMiles');
            if (!trimEl && !stockEl && !mileageEl) return;
            const trim  = trimEl  ? (trimEl.value  || trimEl.innerText  || '').trim() : '';
            const stock = stockEl ? (stockEl.value || stockEl.innerText || '').trim() : '';
            const mileage = mileageEl ? (mileageEl.value || mileageEl.innerText || '').trim() : '';
            const vin = rvFindVin();
            saveVehicleData(trim, stock, vin, mileage);
        }, 1000);
        // Retry every 2s. A VIN is only marked done AFTER the API returns a hit.
        // Failed lookups retry up to 3x per VIN. Keyed per VIN so SPA nav to a new RO works.
        const _vinAttempts = {}; // vin -> attempt count, or 'done'
        setInterval(function() {
            // Scan LEAF elements only for an exact 17-char VIN (header VIN span is a leaf).
            // No substring matching inside big containers — that produced false positives.
            const vin = rvFindVin();
            if (!vin) return;
            // FIXED (7/9/26): GM_setValue is private to THIS script --
            // another userscript (PO Vendor Quick-Add) can never read it,
            // even on the same page. Using plain localStorage instead,
            // which is shared by every script running on this site.
            localStorage.setItem('rv_last_vin_seen', vin);
            const state = _vinAttempts[vin];
            if (state === 'done' || (state || 0) >= 3) return;
            // Already have complete cached data for this VIN?
            try {
                const existing = JSON.parse(GM_getValue('rv_veh_' + vin, '{}'));
                if (existing.trim && existing.stock) { _vinAttempts[vin] = 'done'; return; }
            } catch(e) {}
            // v5.93: this API route answered HTTP 400 "Token doesn't exist or is invalid" on every
            // single call in the console logs (Tekion's login token can't be read by a script),
            // so it never helped and only added 3 failed requests per vehicle. Skipped.
            return;
            _vinAttempts[vin] = (state || 0) + 1;
            console.log('[RV] VIN found:', vin, '- attempt', _vinAttempts[vin], '- calling inventory API');
            fetchVehicleData(vin, function(success) {
                if (success) _vinAttempts[vin] = 'done';
                console.log('[RV] API result for', vin, ':', success ? 'HIT - saved' : 'no hit / error');
            });
        }, 2000);
    })();

    // BUG FIX: this used to retry forever with no cap -- confirmed via
    // console evidence it was running constantly (every 500ms, indefinitely)
    // on pages like the RO List/Quotes view where this span[title] pattern
    // never appears at all (that page doesn't show the user name this way).
    // Capped at 40 attempts (~20s) -- long enough for a real RO/PO page to
    // finish rendering, short enough to stop the endless background churn
    // on pages where it will never find anything.
    let cacheUserNameAttempts = 0;
    const cacheUserName = () => {
        cacheUserNameAttempts++;
        // FIX (8/26/26): the old span[title]-shaped heuristic was matching
        // the WRONG element (confirmed via console: it grabbed "S - STOCK"
        // from some unrelated title attribute, which then made "Requested
        // By" fall back to blindly picking the first name in the
        // dropdown). Replaced with an anchored search: confirmed via real
        // DOM inspection that Tekion's header shows a "Current User" label
        // directly above the actual name heading. Find that label's exact
        // text first, then read the name from its own header-element
        // wrapper -- much more specific than guessing at any name-shaped
        // title attribute on the page.
        let found = '';
        const allEls = document.querySelectorAll('div, span');
        for (const el of allEls) {
            if (el.childElementCount === 0 && (el.textContent || '').trim() === 'Current User') {
                const wrapper = el.closest('[class*="parts_commonHeaderElement_wrapper"]') || el.parentElement;
                const heading = wrapper && wrapper.querySelector('[class*="root_heading_h2"], [class*="mainHeading"]');
                const name = heading ? (heading.textContent || '').trim() : '';
                if (name && name.includes(' ') && name.length > 4 && name.length < 40) {
                    found = name;
                }
                break;
            }
        }
        if (found) {
            cachedTekionUserName = found;
            try { GM_setValue('tekion_user_name', found); } catch(e) {}
            console.log('[PO Fill] cacheUserName found (anchored on "Current User" label):', found);
            return;
        }
        if (cacheUserNameAttempts >= 40) {
            console.log('[PO Fill] cacheUserName gave up after', cacheUserNameAttempts, 'attempts -- no "Current User" label found on this page.');
            return;
        }
        console.log('[PO Fill] cacheUserName: "Current User" label not found yet, retrying in 500ms.');
        setTimeout(cacheUserName, 500);
    };
    setTimeout(cacheUserName, 100);
}

// =============================================
// TIRE COPY HINTS (v5.92)
// USAF: hovering a tire's description (brand / size / name) outlines it in blue and shows an
//       "ALT + R-CLICK" tag. After the Alt+right-click copy succeeds, a flag is stored.
// Tekion: while that flag is fresh, a small "CTRL+V" pill shows until you paste (or click it).
// Dedicated GM key: tire_copy_flag  (separate from clip_part and every other key).
// =============================================
const TIRE_FLAG_KEY = 'tire_copy_flag';
const TIRE_FLAG_MAX_AGE_MS = 2 * 60 * 1000;

if (IS_USAUTOFORCE) {
    let hintEl = null;
    let hintPrefix = null;
    // USAF id formats: old "tireResult_<N>_BrandBlock", new (2026) adds a
    // Front/Rear axle segment: "tireResult_<N>_Rear<M>_BrandBlock". Capture
    // the WHOLE prefix (group 1) so both work.
    const DESC_ID = /^(tireResult_\d+(?:_(?:Front|Rear)\d+)?)_(?:Brand|Size|Name)Block$/;
    const descBlocks = (prefix) => ['Brand', 'Size', 'Name']
        .map(n => document.getElementById(prefix + '_' + n + 'Block')).filter(Boolean);

    function clearTireHint() {
        if (hintPrefix) descBlocks(hintPrefix).forEach(b => { b.style.outline = ''; });
        hintPrefix = null;
        if (hintEl) hintEl.style.display = 'none';
    }

    document.addEventListener('mouseover', (e) => {
        const blk = e.target.closest && e.target.closest('[id^="tireResult_"]');
        const m = blk && blk.id.match(DESC_ID);
        if (!m) { if (hintPrefix) clearTireHint(); return; }
        const prefix = m[1];
        if (prefix === hintPrefix) return;
        clearTireHint();
        hintPrefix = prefix;
        descBlocks(prefix).forEach(b => { b.style.outline = '2px dashed #3b9bff'; });
        if (!hintEl) {
            hintEl = document.createElement('div');
            hintEl.textContent = 'ALT + R-CLICK';
            hintEl.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:#2563eb;color:#fff;'
                + 'font:700 11px Segoe UI,sans-serif;padding:3px 8px;border-radius:5px;box-shadow:0 2px 6px rgba(0,0,0,.5);';
            document.documentElement.appendChild(hintEl);
        }
        const r = blk.getBoundingClientRect();
        hintEl.style.left = Math.max(4, r.left) + 'px';
        hintEl.style.top = Math.max(4, r.top - 24) + 'px';
        hintEl.style.display = 'block';
    }, true);
}

if (IS_TEKION) {
    let pill = null;

    function hideTirePill() { if (pill) pill.style.display = 'none'; }

    function showTirePill(desc) {
        if (!pill) {
            pill = document.createElement('div');
            pill.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;cursor:pointer;'
                + 'background:#2563eb;color:#fff;font:700 13px Segoe UI,sans-serif;padding:8px 16px;border-radius:8px;'
                + 'box-shadow:0 3px 12px rgba(0,0,0,.6);text-align:center;';
            pill.title = 'Click to dismiss';
            pill.addEventListener('click', () => {
                GM_setValue(TIRE_FLAG_KEY, 'null');
                hideTirePill();
            });
            document.documentElement.appendChild(pill);
        }
        pill.innerHTML = 'CTRL+V <span style="font-weight:400;font-size:11px;display:block;opacity:.9;"></span>';
        pill.querySelector('span').textContent = desc;
        pill.style.display = 'block';
    }

    // pasting anywhere on Tekion means the job is done
    document.addEventListener('paste', () => {
        let f = null;
        try { f = JSON.parse(GM_getValue(TIRE_FLAG_KEY, 'null')); } catch (err) {}
        if (f) GM_setValue(TIRE_FLAG_KEY, 'null');
        hideTirePill();
    }, true);

    setInterval(() => {
        let f = null;
        try { f = JSON.parse(GM_getValue(TIRE_FLAG_KEY, 'null')); } catch (err) {}
        if (f && f.ts && (Date.now() - f.ts) < TIRE_FLAG_MAX_AGE_MS) showTirePill(f.desc || '');
        else hideTirePill();
    }, 600);
}

// =============================================
// US AUTOFORCE SIDE
// =============================================
if (IS_USAUTOFORCE) {

    // Hover outlines
    document.addEventListener('mouseover', (e) => {
        const pn  = e.target.closest('[id$="_PartNumBlock"]');
        const cost = e.target.closest('[id$="_Cost"]');
        if (pn)   pn.style.outline   = '2px dashed #4ade80';
        if (cost) cost.style.outline = '2px dashed #facc15';
    });
    document.addEventListener('mouseout', (e) => {
        const pn   = e.target.closest('[id$="_PartNumBlock"]');
        const cost = e.target.closest('[id$="_Cost"]');
        if (pn)   pn.style.outline   = '';
        if (cost) cost.style.outline = '';
    });

    document.addEventListener('contextmenu', (e) => {
        // NEW (10/20/26): Alt + right-click anywhere on a tire result copies
        // its full description (Manufacturer, then Size, then Model) to the
        // real OS clipboard, so it can be pasted anywhere normally (Ctrl+V)
        // -- deliberately NOT routed through the GM clip_part slot, since
        // that slot already has its own job (feeding the Tekion part#-paste
        // flow elsewhere) and overwriting it here would break that.
        // Confirmed via real DOM: a tire result's three pieces live in
        // sibling blocks sharing one "tireResult_<N>_" id prefix --
        // #..._BrandBlock (manufacturer logo's alt text), #..._SizeBlock
        // (e.g. "LT285/70R17"), #..._NameBlock (e.g. "WRANGLER TERRITORY MT").
        if (e.altKey) {
            const anyBlock = e.target.closest('[id^="tireResult_"]');
            // full prefix, old "tireResult_<N>" or new "tireResult_<N>_Rear<M>"
            const idMatch = anyBlock && anyBlock.id.match(/^(tireResult_\d+(?:_(?:Front|Rear)\d+)?)/);
            if (idMatch) {
                e.preventDefault();
                e.stopPropagation();
                const prefix = idMatch[1];
                const brandImg = document.querySelector('#' + prefix + '_BrandBlock img');
                const brand = brandImg ? (brandImg.getAttribute('alt') || '').trim() : '';
                const sizeEl = document.getElementById(prefix + '_SizeBlock');
                const size = sizeEl ? sizeEl.innerText.trim() : '';
                const nameEl = document.getElementById(prefix + '_NameBlock');
                const model = nameEl ? nameEl.innerText.trim() : '';

                const description = [brand, size, model].filter(Boolean).join(' ');
                if (!description) {
                    console.log('[USAF Tire Copy] Could not read brand/size/model for', prefix);
                    return;
                }
                navigator.clipboard.writeText(description).then(() => {
                    console.log('[USAF Tire Copy] Copied:', description);
                    GM_setValue(TIRE_FLAG_KEY, JSON.stringify({ desc: description, ts: Date.now() }));
                    const flashEl = nameEl || anyBlock;
                    flashEl.style.background = 'rgba(37,99,235,0.4)';
                    setTimeout(() => { flashEl.style.background = ''; }, 600);
                }).catch(err => {
                    console.error('[USAF Tire Copy] Clipboard write failed:', err);
                });
                return;
            }
        }

        // Part number — green highlight
        const pnBlock = e.target.closest('[id$="_PartNumBlock"]');
        if (pnBlock) {
            e.preventDefault();
            e.stopPropagation();
            // Part# is in the inner div with class body-xsmall-regular-tight
            const inner = pnBlock.querySelector('.body-xsmall-regular-tight, [class*="xsmall"], [class*="PartNum"]');
            const pn = (inner ? inner.innerText : pnBlock.innerText).trim().replace(/Part\s*#?\s*:?\s*/i, '').trim();
            if (pn) {
                GM_setValue('clip_part', pn);
                pnBlock.style.background = 'rgba(74,222,128,0.4)';
                setTimeout(() => { pnBlock.style.background = ''; }, 600);
            }
            return;
        }

        // Cost price — yellow highlight, auto-add FET if present
        const costEl = e.target.closest('[id$="_Cost"]');
        if (costEl) {
            e.preventDefault();
            e.stopPropagation();
            // Get the result ID prefix (e.g. "tireResult_156020")
            const idMatch = costEl.id.match(/^(tireResult_\d+(?:_(?:Front|Rear)\d+)?)_Cost$/);
            const prefix = idMatch ? idMatch[1] : null;

            // Parse cost
            const costText = costEl.innerText.trim().replace(/[$,\s]/g, '').replace(/ea\.?/i, '').trim();
            let cost = parseFloat(costText);
            if (isNaN(cost)) return;

            // Parse FET if present in the same result block
            let fet = 0;
            if (prefix) {
                const fetEl = document.getElementById(prefix + '_FET');
                if (fetEl) {
                    const fetText = fetEl.innerText.trim().replace(/[$,\s]/g, '').replace(/ea\.?/i, '').trim();
                    const fetVal = parseFloat(fetText);
                    if (!isNaN(fetVal) && fetVal > 0) fet = fetVal;
                }
            }

            const total = (cost + fet).toFixed(2);
            GM_setValue('clip_price', total);

            costEl.style.background = 'rgba(250,204,21,0.4)';
            setTimeout(() => { costEl.style.background = ''; }, 600);
            return;
        }
    }, true);
}

// =============================================
// PARTSTECH SIDE
// =============================================
if (IS_PARTSTECH) {

    let ptArmed = true;

    window.addEventListener('recon_arm_toggle', (e) => { ptArmed = e.detail; });
    // v5.94b: Navigator always starts ARMED on every page load, but this script used to read a leftover
    // "disarmed" value that PartsTech remembers per tab. The two disagreed: Navigator caught the right-click
    // (green flash, saved in ITS private storage) while this script ignored it, so the old part number stayed.
    // Both now start armed.
    try { sessionStorage.setItem('recon_clip_armed', '1'); } catch (e) {}

    document.addEventListener('contextmenu', (e) => {
        if (!ptArmed) { if (e.target.closest && e.target.closest('span.css-1og29io, [data-testid="actualPrice"]')) console.log('[Clip] Right-click ignored: Recon Clipboard is DISARMED (press Alt+A to re-arm)'); return; }
        const partEl  = e.target.closest('span.css-1og29io');
        const priceEl = e.target.closest('[data-testid="actualPrice"]');
        if (partEl) {
            e.preventDefault();
            e.stopPropagation();
            const pn = partEl.innerText.trim();
            GM_setValue('clip_part', pn);
            console.log('[Clip] Right-click SAVED part:', JSON.stringify(pn), '| read back:', JSON.stringify(GM_getValue('clip_part', '')), '| on', location.hostname);
            partEl.style.background = 'rgba(74,222,128,0.4)';
            setTimeout(() => { partEl.style.background = ''; }, 600);
            return;
        }
        if (priceEl) {
            e.preventDefault();
            e.stopPropagation();
            const price = priceEl.innerText.trim().replace(/[$,]/g, '');
            GM_setValue('clip_price', price);
            console.log('[Clip] Right-click SAVED price:', JSON.stringify(price), '| on', location.hostname);
            priceEl.style.background = 'rgba(250,204,21,0.4)';
            setTimeout(() => { priceEl.style.background = ''; }, 600);
            return;
        }
    }, true);

    document.addEventListener('mouseover', (e) => {
        const p  = e.target.closest('span.css-1og29io');
        const pr = e.target.closest('[data-testid="actualPrice"]');
        if (p)  p.style.outline  = '2px dashed #4ade80';
        if (pr) pr.style.outline = '2px dashed #facc15';
    });
    document.addEventListener('mouseout', (e) => {
        const p  = e.target.closest('span.css-1og29io');
        const pr = e.target.closest('[data-testid="actualPrice"]');
        if (p)  p.style.outline = '';
        if (pr) pr.style.outline = '';
    });
}

if (IS_REPAIRLINK) {

    // v5.98: cart table (#gridDiv_oecDataTable) Description column, e.g. "Lamp Assy - Stop - Additional".
    // The column is found by its header text; if there is no header match, the 3rd column (confirmed via DOM screenshot).
    function rlDescCell(t) {
        const td = t.closest && t.closest('td');
        if (!td || td.closest('thead') || td.querySelector('span.partNumCol, dd.hiddenPrice')) return null;
        const table = td.closest('table'); if (!table) return null;
        const heads = [...table.querySelectorAll('thead th, thead td')];
        const idx = heads.findIndex(th => /desc/i.test(th.textContent));
        const col = [...td.parentElement.children].indexOf(td);
        const ok = idx >= 0 ? col === idx : (table.id === 'gridDiv_oecDataTable' && col === 2);   // any table with a Description column
        return ok && td.innerText.trim() ? td : null;
    }

    document.addEventListener('contextmenu', (e) => {
        const partEl  = e.target.closest('span.partNumCol');
        const priceEl = e.target.closest('dd.hiddenPrice');
        const descEl  = !partEl && !priceEl ? rlDescCell(e.target) : null;
        if (descEl) {
            e.preventDefault();
            e.stopPropagation();
            const desc = descEl.innerText.trim().replace(/\s+/g, ' ');
            GM_setValue('clip_desc', desc);
            try { navigator.clipboard.writeText(desc).catch(() => {}); } catch (err) {}   // Ctrl+V works too
            console.log('[Clip] Right-click SAVED description:', JSON.stringify(desc));
            descEl.style.background = 'rgba(96,165,250,0.4)';
            setTimeout(() => { descEl.style.background = ''; }, 600);
            return;
        }
        if (partEl) {
            e.preventDefault();
            e.stopPropagation();
            const pn = partEl.innerText.trim();
            GM_setValue('clip_part', pn);
            console.log('[Clip] Right-click SAVED part:', JSON.stringify(pn), '| read back:', JSON.stringify(GM_getValue('clip_part', '')), '| on', location.hostname);
            partEl.style.background = 'rgba(74,222,128,0.4)';
            setTimeout(() => { partEl.style.background = ''; }, 600);
            return;
        }
        if (priceEl) {
            e.preventDefault();
            e.stopPropagation();
            const price = priceEl.innerText.trim().replace(/[$,]/g, '');
            GM_setValue('clip_price', price);
            console.log('[Clip] Right-click SAVED price:', JSON.stringify(price), '| on', location.hostname);
            priceEl.style.background = 'rgba(250,204,21,0.4)';
            setTimeout(() => { priceEl.style.background = ''; }, 600);
            return;
        }
    }, true);

    document.addEventListener('mouseover', (e) => {
        const p  = e.target.closest('span.partNumCol');
        const pr = e.target.closest('dd.hiddenPrice');
        const d  = !p && !pr ? rlDescCell(e.target) : null;
        if (p)  p.style.outline  = '2px dashed #4ade80';
        if (pr) pr.style.outline = '2px dashed #facc15';
        if (d)  d.style.outline  = '2px dashed #60a5fa';
    });
    document.addEventListener('mouseout', (e) => {
        const p  = e.target.closest('span.partNumCol');
        const pr = e.target.closest('dd.hiddenPrice');
        const d  = !p && !pr ? rlDescCell(e.target) : null;
        if (p)  p.style.outline = '';
        if (pr) pr.style.outline = '';
        if (d)  d.style.outline = '';
    });
}

// =============================================
// TEKION: right-click the Part Description box in "Add New Part" to paste the
// description copied from RepairLink; auto-close the "User Authentication failed at OEM" error
// =============================================
if (IS_TEKION) {
    document.addEventListener('contextmenu', (e) => {
        const modal = e.target.closest && (e.target.closest('[data-test-id="undefined-AddNewPartModal"]') || e.target.closest('.ant-v5-modal, [role="dialog"]'));
        if (!modal) return;
        const title = modal.querySelector('.ant-v5-modal-title, [class*="modalTitle"]');
        if (!modal.matches('[data-test-id="undefined-AddNewPartModal"]') && !(title && /add new part/i.test(title.textContent))) return;
        let field = e.target.closest('[class*="fieldC"]');
        if (!field || !/description/i.test((field.querySelector('[class*="fieldLabel"], [class*="fLC"]') || field).textContent)) return;
        const inp = field.querySelector('input, textarea');
        const desc = GM_getValue('clip_desc', '');
        if (!inp || !desc) return;
        e.preventDefault();
        e.stopPropagation();
        const proto = inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(inp, desc.toUpperCase());
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        inp.style.outline = '2px solid #60a5fa';
        setTimeout(() => { inp.style.outline = ''; }, 700);
        console.log('[Clip] Pasted description into Add New Part:', desc);
    }, true);

    // Tekion's toasts close when clicked (class Toastify__toast--close-on-click)
    setInterval(() => {
        document.querySelectorAll('.Toastify__toast').forEach(t => {
            if (t.dataset.rvAutoClosed || !/authentication failed at oem/i.test(t.textContent)) return;
            t.dataset.rvAutoClosed = '1';
            setTimeout(() => { const x = t.querySelector('.Toastify__close-button'); (x || t).click(); console.log('[Clip] Auto-closed OEM login error'); }, 300);
        });
    }, 700);
}

// =============================================
// TEKION RO SALES SIDE
// =============================================
if (IS_RO_SALES) {

    GM_addStyle(`
        #tekion-clip-pill {
            position:fixed;bottom:14px;right:320px;z-index:999999;
            background:#1a1a1a;border:2px solid #444;border-radius:20px;
            padding:6px 14px;font-family:'Segoe UI',sans-serif;font-size:12px;
            color:#ccc;display:flex;align-items:center;gap:8px;
            box-shadow:0 2px 10px rgba(0,0,0,0.5);user-select:none;
            transition:border-color 0.2s,background 0.2s;
        }
        #tekion-clip-pill.armed {border-color:#2563eb;background:#0f1f3d;}
        #tekion-clip-pill .dot {width:8px;height:8px;border-radius:50%;background:#555;flex-shrink:0;}
        #tekion-clip-pill .dot.idle  {background:#555;}
        #tekion-clip-pill .dot.ready {background:#4ade80;}
        #tekion-clip-pill .dot.armed {background:#2563eb;}
        #tekion-clip-pill .dot.warn  {background:#f97316;}
        #tekion-clip-pill .dot.err   {background:#ef4444;}
        #tekion-clip-pill .pill-text {font-size:11px;}
        #tekion-clip-pill.armed .pill-text {color:#60a5fa;font-weight:bold;}
    `);

    const pill = document.createElement('div');
    pill.id = 'tekion-clip-pill';
    document.body.appendChild(pill);

    let resetTimer = null;
    let armedInput = null;

    function setPill(text, dotState, armed, autoReset) {
        pill.innerHTML = '';
        armed ? pill.classList.add('armed') : pill.classList.remove('armed');
        const dot = document.createElement('div');
        dot.className = 'dot ' + (dotState || 'idle');
        pill.appendChild(dot);
        const lbl = document.createElement('span');
        lbl.className = 'pill-text';
        lbl.textContent = text;
        pill.appendChild(lbl);
        if (resetTimer) clearTimeout(resetTimer);
        if (autoReset) {
            resetTimer = setTimeout(() => {
                armedInput = null;
                setPill('Click Select field to arm', 'idle', false);
            }, autoReset);
        }
    }

    setPill('Click Select field to arm', 'idle', false);

    document.addEventListener('contextmenu', (e) => {
        const cell = e.target.closest('[data-test-id*="sellingPrice-cell"]');
        if (!cell) {
            console.log('[RO Sales Capture] Right-click did NOT match a sellingPrice cell. Target was:', e.target.tagName, e.target.className);
            // Walk up every ancestor and log its data-test-id so we can see
            // the REAL attribute Tekion is actually using on this page,
            // instead of guessing again.
            let walk = e.target;
            let depth = 0;
            while (walk && depth < 10) {
                console.log('[RO Sales Capture] ancestor depth ' + depth + ':', walk.tagName, '-- data-test-id:', walk.getAttribute && walk.getAttribute('data-test-id'), '-- class:', walk.className);
                walk = walk.parentElement;
                depth++;
            }
            return;
        }
        console.log('[RO Sales Capture] Matched sellingPrice cell:', cell.getAttribute('data-test-id'));
        e.preventDefault();
        // Try editable input first, then fall back to displayed text
        const input = cell.querySelector('.ant-input-number-input');
        let price = '';
        if (input) {
            price = input.value.trim().replace('$', '');
            console.log('[RO Sales Capture] Read from editable input:', price);
        } else {
            // Read-only / saved state — grab text content
            price = cell.innerText.trim().replace(/[$,\s]/g, '');
            console.log('[RO Sales Capture] Read from displayed text:', price);
        }
        if (!price || price === '0' || price === '0.00') {
            console.log('[RO Sales Capture] Price is empty/zero -- NOT saving');
            setPill('⚠ Selling price is $0 — not copied', 'warn', false, 4000);
            return;
        }
        // Flash highlight on the cell regardless of edit state
        cell.style.background = 'rgba(37,99,235,0.3)';
        setTimeout(() => { cell.style.background = ''; }, 600);
        let partNum = '';
        const rowContainer = cell.parentElement;
        if (rowContainer) {
            const itemNameCell = rowContainer.querySelector('[data-test-id*="itemName-cell"]');
            if (itemNameCell) {
                const partInput = itemNameCell.querySelector('input');
                console.log('[RO Sales Capture] itemName cell found -- has input:', !!partInput, '-- input.value:', partInput ? partInput.value : '(n/a)', '-- innerText:', itemNameCell.innerText.trim());
                if (partInput && partInput.value.trim()) {
                    partNum = partInput.value.trim().split(' - ')[0].trim();
                } else {
                    const text = itemNameCell.innerText.trim();
                    if (text) partNum = text.split(' - ')[0].trim();
                }
            } else {
                // Same fix pattern as sellingPrice -- log every cell in this
                // row with its REAL data-test-id so we can find the actual
                // item name cell instead of guessing at the attribute name.
                console.log('[RO Sales Capture] itemName cell not found -- logging all cells in row:');
                Array.from(rowContainer.children).forEach((child, i) => {
                    console.log('[RO Sales Capture] row cell ' + i + ':', child.tagName, '-- data-test-id:', child.getAttribute('data-test-id'), '-- text:', (child.innerText || '').trim().slice(0, 60));
                });
            }
        }
        console.log('[RO Sales Capture] Found partNum:', partNum || '(none found in row)');
        if (partNum) {
            setSellingClip(partNum, price);
            console.log('[RO Sales Capture] Saved to selling slot:', getSellingClip());
            setPill('✓ ' + partNum + ' | $' + price + ' copied', 'ready', false, 30000);
        } else {
            setSellingClip(null, price);
            console.log('[RO Sales Capture] Saved (no part#) to selling slot:', getSellingClip());
            setPill('✓ Selling price $' + price + ' copied', 'ready', false, 30000);
        }
    });

    document.addEventListener('focusin', (e) => {
        const testId = (e.target.getAttribute && e.target.getAttribute('data-test-id')) || '';
        const name   = (e.target.getAttribute && e.target.getAttribute('name')) || '';
        const ph     = (e.target.getAttribute && e.target.getAttribute('placeholder')) || '';
        const isPartSelect = testId.includes('partsTable-partSelect')
            || name.includes('partSelect')
            || ph.toLowerCase().includes('select part')
            || ph.toLowerCase().includes('search part');
        if (!isPartSelect) return;
        armedInput = e.target;
        const { part, price } = getClip();
        console.log('[Clip] Select box focused -- saved clip reads:', JSON.stringify(part), '/', JSON.stringify(price));
        if (part) {
            setPill('⌨ DblClick → ' + part + (price ? ' | $' + price : ''), 'armed', true);
        } else {
            setPill('⌨ Armed — no part# copied yet', 'warn', true);
        }
    }, true);

    document.addEventListener('focusout', (e) => {
        const testId = (e.target.getAttribute && e.target.getAttribute('data-test-id')) || '';
        const name   = (e.target.getAttribute && e.target.getAttribute('name')) || '';
        const ph     = (e.target.getAttribute && e.target.getAttribute('placeholder')) || '';
        const isPartSelect = testId.includes('partsTable-partSelect')
            || name.includes('partSelect')
            || ph.toLowerCase().includes('select part')
            || ph.toLowerCase().includes('search part');
        if (!isPartSelect) return;
        // Use longer delay so dblclick fires before we clear armedInput
        setTimeout(() => {
            if (armedInput) {
                armedInput = null;
                if (!GM_getValue('clip_price', '') && !GM_getValue('clip_part', '')) {
                    setPill('Click Select field to arm', 'idle', false);
                }
            }
        }, 600);
    }, true);

    document.addEventListener('dblclick', (e) => {
        // Find the target input — try armedInput first, then event target, then active element
        let el = (armedInput && document.contains(armedInput)) ? armedInput : null;
        if (!el) el = e.target.closest('input[data-test-id*="partsTable-partSelect"]');
        if (!el && document.activeElement && document.activeElement.tagName === 'INPUT') {
            const tid = document.activeElement.getAttribute('data-test-id') || '';
            if (tid.includes('partsTable-partSelect')) el = document.activeElement;
        }
        if (!el) return;
        e.stopPropagation();
        e.preventDefault();

        const { part, price } = getClip();
        console.log('[Clip] Double-click paste -- saved clip reads:', JSON.stringify(part), '/', JSON.stringify(price));
        if (!part) {
            setPill('No part# — right-click one in PartsTech first', 'warn', false, 5000);
            return;
        }

        armedInput = null;
        setPill('Pasting: ' + part + (price ? ' | $' + price : ''), 'ready', false);

        el.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));

        setTimeout(() => {
            setter.call(el, part);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }, 100);

        // v6.03: Tekion keeps showing the PREVIOUS search for a moment, so the first suggestion was often
        // the part from the row above (seen in the speed + steps report on every new row). Now it waits
        // (up to 4 s) until the first suggestion IS the pasted part number, and never picks another part.
        const pnKey = t => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const want = pnKey(part);
        let tries = 0, sawItem = false;
        const pickWhenReady = () => {
            const firstItem = document.querySelector('[data-test-id="@tekion-parts-downshift-autocomplete-first-item"]');
            const txt = firstItem ? firstItem.textContent.trim() : '';
            if (firstItem) sawItem = true;
            if (firstItem && /^Create/i.test(txt) && pnKey(txt).includes(want)) {
                GM_setValue('clip_price', '');
                setPill('⚠ Not in database — finish manually', 'warn', false, 6000);
                return;
            }
            if (firstItem && !/^Create/i.test(txt) && want && pnKey(txt.split(' - ')[0]).includes(want)) {
                firstItem.click();
                afterPaste(part, price);
                return;
            }
            if (++tries < 27) { setTimeout(pickWhenReady, 150); return; }
            if (!sawItem) { el.blur(); afterPaste(part, price); return; }   // no list at all: same as before
            setPill('⚠ ' + part + ' did not come up in the list — pick it yourself', 'warn', false, 7000);
            console.log('[Clip] Paste: first suggestion never matched', part, '- left it for you to pick (last shown: ' + txt.slice(0, 60) + ')');
        };
        setTimeout(pickWhenReady, 400);

    }, true);

    function afterPaste(part, price) {
        setPill('✓ Part# pasted — click ••• → Update', 'warn', false, 15000);
    }

    // ---- Alt+P: bill a PULSE on the hovered line, then log it -----------
    // Hover an open ("Select") line and press Alt+P. It bills the PULSE part,
    // asks BLACK or GREY, copies DATE/USER/RO#/COLOR, and opens the Pulse Log
    // (reusing the same tab if it is already open). The drop-in is a Ctrl+V --
    // a script cannot type into Excel Online itself.
    const PULSE_SHEET_URL = 'https://thewalserway.sharepoint.com/:x:/r/dealerships/recon/_layouts/15/doc2.aspx?sourcedoc=%7Beec18d58-56c3-4f23-a552-9c414a448a06%7D&action=edit&CID=547b8c22-ec2c-5a3c-9879-3732df119c56';
    let rvPulseMouseY = 0;
    document.addEventListener('mousemove', (e) => { rvPulseMouseY = e.clientY; }, true);

    // Model year from VIN position 10.
    function vinYear(vin) {
        if (!vin || vin.length < 10) return null;
        const map = { A:2010,B:2011,C:2012,D:2013,E:2014,F:2015,G:2016,H:2017,J:2018,K:2019,
                      L:2020,M:2021,N:2022,P:2023,R:2024,S:2025,T:2026,V:2027,W:2028,X:2029,Y:2030,
                      '1':2001,'2':2002,'3':2003,'4':2004,'5':2005,'6':2006,'7':2007,'8':2008,'9':2009 };
        return map[vin.charAt(9).toUpperCase()] || null;
    }
    function scanPageVin() {
        let n = 0;
        for (const el of document.querySelectorAll('span,div,p,td,input')) {
            const t = (el.tagName === 'INPUT' ? el.value : (el.childElementCount === 0 ? el.textContent : '')) || '';
            if (/^[A-HJ-NPR-Z0-9]{17}$/.test(t.trim())) return t.trim();
            if (++n > 4000) break;
        }
        return '';
    }

    // Pulse color from the official compatibility sheet (Williams & Lake, Rev 02.10.25).
    // Returns { color: 'GREY' | 'BLACK' | 'UNSUPPORTED' | null, why }. null = can't decide -> ask.
    function pulseDecision(vehText, vin) {
        const T = (vehText || '').toUpperCase().replace(/[’']/g, '');
        if (!T) return { color: null, why: 'could not read the vehicle' };
        let year = null;
        const y4 = T.match(/\b(19|20)\d{2}\b/);
        if (y4) year = parseInt(y4[0], 10);
        if (year === null && vin) year = vinYear(vin);
        const has = s => T.includes(s);
        const word = s => new RegExp('\\b' + s + '\\b').test(T);

        // ---- NOT SUPPORTED (overrides everything) ----
        if (has('RAPTOR') && (has('FORD') || has('F-150') || has('F150') || has('BRONCO') || has('RANGER')))
            return { color: 'UNSUPPORTED', why: 'Ford Raptor' };
        if (has('ALFA')) return { color: 'UNSUPPORTED', why: 'Alfa Romeo' };
        if (has('MASERATI')) return { color: 'UNSUPPORTED', why: 'Maserati' };
        if (has('FIAT')) return { color: 'UNSUPPORTED', why: 'Fiat' };
        if (word('MINI')) return { color: 'UNSUPPORTED', why: 'MINI' };
        if (has('LEXUS') && word('LC')) return { color: 'UNSUPPORTED', why: 'Lexus LC' };
        if (has('JEEP') && has('COMPASS')) {
            if (year && year >= 2024) return { color: 'UNSUPPORTED', why: 'Jeep Compass 2024+' };
            if (year) return { color: 'GREY', why: 'Jeep Compass 2023 & prior' };
            return { color: null, why: 'Jeep Compass — need the year' };
        }
        // Jaguar/Land Rover only unsupported WITH shielded wires, which we can't see -> ask.
        if (has('JAGUAR') || has('LAND ROVER') || has('LANDROVER'))
            return { color: null, why: 'Jaguar/Land Rover — check for shielded/comm wires' };

        // ---- GREY: make-wide, any year ----
        if (has('MAZDA')) return { color: 'GREY', why: 'Mazda' };
        if (word('RAM') || has('SPRINTER')) return { color: 'GREY', why: 'Ram/Sprinter' };
        if (has('VOLKSWAGEN') || word('VW')) return { color: 'GREY', why: 'Volkswagen' };
        if (has('BMW')) return { color: 'GREY', why: 'BMW' };
        if (has('MERCEDES')) return { color: 'GREY', why: 'Mercedes' };
        if (has('AUDI')) return { color: 'GREY', why: 'Audi' };
        if (has('PORSCHE')) return { color: 'GREY', why: 'Porsche' };
        if (has('VOLVO')) return { color: 'GREY', why: 'Volvo' };

        // ---- GREY: model, any year ----
        if (has('RENEGADE')) return { color: 'GREY', why: 'Jeep Renegade' };
        if (has('HORNET')) return { color: 'GREY', why: 'Dodge Hornet' };

        // ---- GREY: year-gated ----
        const fSeries = /\bF-?[1-5]50\b/.test(T) || has('F SERIES') || has('F-SERIES');
        if (has('LINCOLN')) {
            if (year && year >= 2024) return { color: 'GREY', why: 'Lincoln 2024+' };
            if (year) return { color: 'BLACK', why: 'Lincoln pre-2024' };
            return { color: null, why: 'Lincoln — need the year' };
        }
        if (has('FORD') && fSeries) {
            if (year && year >= 2024) return { color: 'GREY', why: 'Ford F-Series 2024+' };
            if (year) return { color: 'BLACK', why: 'Ford F-Series pre-2024' };
            return { color: null, why: 'Ford F-Series — need the year' };
        }
        if (has('HYUNDAI') && has('SANTA FE')) {
            if (year && year >= 2024) return { color: 'GREY', why: 'Santa Fe 2024+' };
            if (year) return { color: 'BLACK', why: 'Santa Fe pre-2024' };
            return { color: null, why: 'Santa Fe — need the year' };
        }
        if (has('KIA') && (has('FORTE') || has('SOUL'))) {
            if (year && year >= 2023) return { color: 'GREY', why: 'Kia Forte/Soul 2023+' };
            if (year) return { color: 'BLACK', why: 'Kia Forte/Soul pre-2023' };
            return { color: null, why: 'Kia Forte/Soul — need the year' };
        }
        if (has('HYUNDAI') && (has('ELANTRA') || has('VENUE'))) {
            if (year && year >= 2023) return { color: 'GREY', why: 'Elantra/Venue 2023+' };
            if (year) return { color: 'BLACK', why: 'Elantra/Venue pre-2023' };
            return { color: null, why: 'Elantra/Venue — need the year' };
        }

        return { color: 'BLACK', why: 'default (Black)' };
    }

    function pulseLogRow(color) {
        const date = new Date().toLocaleDateString('en-US');
        const user = (cachedTekionUserName || GM_getValue('tekion_user_name', '') || '').split(' ')[0] || '(unknown user)';
        const m = location.pathname.match(/parts-fulfillment\/(\d+)/);
        const ro = m ? m[1] : '(unknown RO)';
        return [date, user, ro, color].join('\t').toUpperCase();
    }

    function sendPulseToLog(color, autoWhy) {
        const row = pulseLogRow(color);
        try { navigator.clipboard.writeText(row); } catch (e) {}
        // Only open the log if it is NOT already open (per the heartbeat the log
        // tab writes). A manually-opened tab can't be reused by window.open, so
        // opening one when it's already open just spawns a duplicate.
        const last = GM_getValue('rv_pulse_log_open', 0);
        const alreadyOpen = (Date.now() - last) < 10000;
        if (!alreadyOpen) window.open(PULSE_SHEET_URL, 'rvPulseLog');
        setPill('✓ ' + color + (autoWhy ? ' (auto: ' + autoWhy + ')' : '') + ' copied — Ctrl+V in the Pulse Log'
            + (alreadyOpen ? '' : ' (opened)'), 'ready', false, 7000);
    }

    // Small BLACK / GREY chooser. Click a button or press B / G (Esc cancels).
    function askPulseColor(hint) {
        const old = document.getElementById('rv-pulse-color-pop'); if (old) old.remove();
        const pop = document.createElement('div');
        pop.id = 'rv-pulse-color-pop';
        pop.style.cssText = 'position:fixed;z-index:2147483647;left:50%;top:40%;transform:translate(-50%,-50%);'
            + 'background:#111827;border:2px solid #7c3aed;border-radius:12px;padding:16px 18px;'
            + "font-family:'Segoe UI',sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.6);text-align:center;";
        const head = document.createElement('div');
        head.textContent = 'PULSE — which module?';
        head.style.cssText = 'color:#fff;font-weight:700;font-size:14px;margin-bottom:' + (hint ? '6px' : '12px') + ';';
        pop.appendChild(head);
        if (hint) {
            const sub = document.createElement('div');
            sub.textContent = hint;
            sub.style.cssText = 'color:#fbbf24;font-size:11px;margin-bottom:12px;max-width:260px;';
            pop.appendChild(sub);
        }
        const mk = (label, bg) => {
            const b = document.createElement('button');
            b.textContent = label + ' (' + label[0] + ')';
            b.style.cssText = 'margin:0 6px;padding:10px 22px;border:1px solid #555;border-radius:8px;cursor:pointer;'
                + 'font-weight:700;font-size:13px;color:#fff;background:' + bg + ';';
            b.onclick = () => { cleanup(); sendPulseToLog(label); };
            return b;
        };
        pop.appendChild(mk('BLACK', '#1f2937'));
        pop.appendChild(mk('GREY', '#6b7280'));
        document.body.appendChild(pop);
        function onKey(e) {
            const k = e.key.toLowerCase();
            if (k === 'b') { e.preventDefault(); e.stopPropagation(); cleanup(); sendPulseToLog('BLACK'); }
            else if (k === 'g') { e.preventDefault(); e.stopPropagation(); cleanup(); sendPulseToLog('GREY'); }
            else if (k === 'escape') { e.preventDefault(); cleanup(); }
        }
        function onOutside(e) { if (!pop.contains(e.target)) cleanup(); }
        function cleanup() {
            pop.remove();
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('mousedown', onOutside, true);
        }
        document.addEventListener('keydown', onKey, true);
        setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
    }

    function billPulse(el) {
        el.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, '');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        setPill('Billing PULSE…', 'ready', false);
        setTimeout(() => {
            setter.call(el, 'PULSE');
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }, 100);
        // Wait for the first autocomplete suggestion to actually be the PULSE
        // part, then click it -- same approach the paste flow uses.
        let tries = 0;
        const pick = () => {
            const firstItem = document.querySelector('[data-test-id="@tekion-parts-downshift-autocomplete-first-item"]');
            const txt = firstItem ? firstItem.textContent.trim() : '';
            if (firstItem && !/^Create/i.test(txt) && /\bPULSE\b/i.test(txt)) {
                firstItem.click();
                setPill('✓ PULSE billed', 'ready', false, 4000);
                return;
            }
            if (++tries < 27) { setTimeout(pick, 150); return; }
            setPill('⚠ PULSE did not come up — pick it yourself', 'warn', false, 6000);
        };
        setTimeout(pick, 400);
    }

    document.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'p' && e.key !== 'P')) return;
        e.preventDefault();
        e.stopPropagation();

        // Decide the module color from the vehicle, per the Pulse compatibility sheet.
        const vehEl = document.querySelector('[data-test-id="undefined-modelButton"]');
        const vehText = vehEl ? vehEl.innerText.trim() : '';
        const vin = scanPageVin();
        const dec = pulseDecision(vehText, vin);
        console.log('[Pulse] vehicle:', JSON.stringify(vehText), '| vin:', vin, '| decision:', dec);

        // Vehicles Pulse is not approved for: warn and do nothing (no bill, no log).
        if (dec.color === 'UNSUPPORTED') {
            setPill('⛔ Pulse NOT supported on this vehicle — ' + dec.why, 'err', false, 9000);
            return;
        }

        // Bill the PULSE part on the open line nearest the cursor (if there is one).
        const inputs = [...document.querySelectorAll('input[data-test-id*="partsTable-partSelect"]')]
            .filter(i => i.getBoundingClientRect().height > 0);
        if (inputs.length) {
            const midY = i => { const r = i.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
            const empties = inputs.filter(i => !i.value.trim());
            const pool = empties.length ? empties : inputs;
            pool.sort((a, b) => Math.abs(midY(a) - rvPulseMouseY) - Math.abs(midY(b) - rvPulseMouseY));
            billPulse(pool[0]);
        } else {
            setPill('Alt+P: no open part line — logging only', 'warn', false, 4000);
        }

        // Known color -> log it straight away. Ambiguous -> ask (with the reason).
        if (dec.color === 'GREY' || dec.color === 'BLACK') sendPulseToLog(dec.color, dec.why);
        else askPulseColor(dec.why);
    }, true);

    // ---- Dual AIR FILTER reminder ------------------------------------
    // Some engines use TWO air filters and the catalog doesn't flag it. For the
    // vehicles below, show a dismissible banner on the RO so both get added.
    // This is a CONFIRMED list -- add to it as more are found (make, optional
    // model, optional minYear/maxYear). Match is make + model when model given.
    const DUAL_AIR_VEHICLES = [
        { make: 'KIA', model: 'STINGER' },   // 3.3L twin-turbo V6 runs two air filters
    ];
    function matchesDualAir(T) {
        return DUAL_AIR_VEHICLES.some(v => {
            if (!T.includes(v.make)) return false;
            if (v.model && !T.includes(v.model)) return false;
            return true;
        });
    }
    function showDualAirBanner(veh) {
        if (document.getElementById('rv-dual-air-banner')) return;
        const b = document.createElement('div');
        b.id = 'rv-dual-air-banner';
        b.style.cssText = 'position:fixed;z-index:2147483646;left:50%;top:12px;transform:translateX(-50%);'
            + 'background:#7f1d1d;color:#fff;border:2px solid #ef4444;border-radius:10px;padding:8px 14px;'
            + "font:700 13px 'Segoe UI',sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.5);display:flex;"
            + 'align-items:center;gap:10px;max-width:90vw;';
        const txt = document.createElement('span');
        txt.textContent = '⚠ ' + veh + ' may use 2 ENGINE AIR FILTERS — verify and add BOTH.';
        const x = document.createElement('span');
        x.textContent = '✕';
        x.style.cssText = 'cursor:pointer;font-size:15px;opacity:.85;';
        x.title = 'Dismiss';
        x.onclick = () => b.remove();
        b.appendChild(txt); b.appendChild(x);
        document.body.appendChild(b);
    }
    let dualAirShownFor = '';
    function checkDualAir() {
        const vehEl = document.querySelector('[data-test-id="undefined-modelButton"]');
        const vehText = vehEl ? vehEl.innerText.trim().toUpperCase() : '';
        if (!vehText) return;                  // can't read the vehicle yet -> leave as-is
        const roM = location.pathname.match(/parts-fulfillment\/(\d+)/);
        const key = (roM ? roM[1] : '') + '|' + vehText;
        if (!matchesDualAir(vehText)) {        // a real, non-dual vehicle -> clear + re-arm
            const old = document.getElementById('rv-dual-air-banner'); if (old) old.remove();
            dualAirShownFor = '';
            return;
        }
        if (dualAirShownFor === key) return;   // already shown/dismissed for this RO
        dualAirShownFor = key;
        showDualAirBanner(vehText);
    }
    setInterval(checkDualAir, 1500);

    let lastFill = 0;
    new MutationObserver(rvThrottle(() => {
        const price = GM_getValue('clip_price', '');
        if (!price) { lastFill = 0; return; }
        const el = document.querySelector('[data-test-id="@tekion-parts-partsRosales-costPrice"]');
        if (!el) return;
        const now = Date.now();
        if (now - lastFill < 2000) return;
        lastFill = now;
        GM_setValue('clip_price', '');
        setTimeout(() => {
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(el, price);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
            setPill('✓ Price filled — click Save', 'ready', false, 8000);
        }, 300);
    }, 300)).observe(document.body, { childList: true, subtree: true });

    const saveBtnObserver = new MutationObserver(rvThrottle(() => {
        const saveBtn = document.querySelector(
            '[data-test-id="@tekion-parts-roSalesDetailedView-modal-updatePrice-container-submitButton"]'
        );
        if (!saveBtn) return;
        if (saveBtn._piListening) return;
        saveBtn._piListening = true;
        console.log('[PI-Cost] Save button found -- listener attached.');
        saveBtn.addEventListener('click', () => {
            console.log('[PI-Cost] Save button clicked.');
            // Read cost from the field at click time
            const costEl = document.querySelector('[data-test-id="@tekion-parts-partsRosales-costPrice"]');
            const cost = costEl ? costEl.value.trim() : '';
            console.log('[PI-Cost] costEl found:', !!costEl, '-- cost value:', cost);
            // Read part# from modal header
            // FIX (8/26/26): confirmed via real DOM inspection -- Tekion's
            // AntD v5 upgrade renamed ant-modal-header to
            // ant-v5-modal-header, same pattern as everywhere else this
            // session. Also scoping to the modal's own stable data-test-id
            // (@tekion-parts-roSalesDetailedView-modal-updatePrice-container)
            // as a safer anchor than a bare AntD class.
            const modalHeader = document.querySelector(
                '[data-test-id="@tekion-parts-roSalesDetailedView-modal-updatePrice-container"] .ant-v5-modal-header, ' +
                '.ant-v5-modal-header, .ant-modal-header'
            );
            console.log('[PI-Cost] modalHeader found (.ant-modal-header):', !!modalHeader, '-- text:', modalHeader ? modalHeader.innerText : '(n/a)');
            let partNum = '';
            if (modalHeader) {
                const title = modalHeader.innerText.replace(/\s+/g, ' ').trim();
                const match = title.match(/Update\s+(?:Part\s*#?\s*|Price\s+(?:for\s+)?)?([A-Z0-9][A-Z0-9-]*\d[A-Z0-9-]*)/i) || title.match(/Update\s+(\S+)/i);
                if (match) partNum = match[1];
                rvNote('P&I: price window title "' + title.slice(0, 60) + '" -> part ' + (partNum || '(none)'));
            }
            console.log('[PI-Cost] partNum parsed:', partNum || '(empty)');
            if (!partNum || !cost) {
                setPill('⚠ Could not read part# or cost', 'warn', false, 5000);
                console.log('[PI-Cost] STOPPED -- missing partNum or cost, not opening P&I.');
                return;
            }
            GM_setValue('pi_update_part', partNum);
            GM_setValue('pi_update_cost', cost);
            rvNote('P&I: opening P&I for ' + partNum + ' cost ' + cost);
            setPill('✓ Saved — opening P&I...', 'ready', false, 10000);
            console.log('[PI-Cost] Opening P&I tab for part:', partNum, 'cost:', cost);
            setTimeout(() => {
                const piUrl = 'https://app.tekioncloud.com/parts/inventory/part';
                if (window._piTab && !window._piTab.closed) {
                    window._piTab.close();
                }
                window._piTab = window.open(piUrl, '_blank');
            }, 300);
        });
    }, 300));
    saveBtnObserver.observe(document.body, { childList: true, subtree: true });

    // VEHICLE HOVER TOOLTIP
    GM_addStyle(`
        /* TEST (7/9/26): only applied during our own silent background
           drawer fetch, removed immediately after. Does NOT affect a real,
           user-initiated drawer open. This is a re-test of a technique that
           broke data capture before -- console logging added this time to
           prove definitively whether trim/mileage still populate while
           hidden, before trusting it. */
        /* Covers both Ant Design v4 (ant-drawer-*) and v5 (ant-v5-drawer-*)
           class names -- Tekion upgraded to v5 (confirmed via real DOM
           inspection), which renamed every drawer/select class with a
           "v5-" prefix. Keeping both here so this survives any page that
           hasn't been upgraded yet, or if Tekion partially reverts. */
        body.rv-hide-drawer-test .ant-drawer-content-wrapper,
        body.rv-hide-drawer-test .ant-drawer-mask,
        body.rv-hide-drawer-test .ant-v5-drawer-content-wrapper,
        body.rv-hide-drawer-test .ant-v5-drawer-mask {
            opacity: 0 !important;
            transition: none !important;
            pointer-events: none !important;
        }
        #rv-vehicle-tooltip {
            position:fixed;z-index:999999;
            background:#111;border:1px solid #1e4d8c;border-radius:8px;
            padding:14px 18px;font-family:'Segoe UI',sans-serif;font-size:14px;
            color:#e0e0e0;box-shadow:0 4px 20px rgba(0,0,0,.7);
            pointer-events:none;display:none;min-width:320px;max-width:460px;
        }
        #rv-vehicle-tooltip .rv-vtt-row {
            display:flex;justify-content:space-between;align-items:baseline;
            padding:5px 0;border-bottom:1px solid #222;
        }
        #rv-vehicle-tooltip .rv-vtt-row:last-child { border-bottom:none; }
        #rv-vehicle-tooltip .rv-vtt-label { color:#888;font-size:11px;text-transform:uppercase;flex-shrink:0;margin-right:16px;letter-spacing:.05em; }
        #rv-vehicle-tooltip .rv-vtt-val { color:#fff;font-family:monospace;font-size:14px;text-align:right;word-break:break-all; }
        #rv-vehicle-tooltip .rv-vtt-val.empty { color:#444;font-style:italic;font-family:'Segoe UI',sans-serif;font-size:11px; }
    `);

    const rvVehicleTooltip = document.createElement('div');
    rvVehicleTooltip.id = 'rv-vehicle-tooltip';
    document.body.appendChild(rvVehicleTooltip);

    // v5.93: ONE VIN finder, used for both saving and showing the vehicle data, so the
    // two always agree (the saver and the tooltip used to find the VIN differently).
    // Exact-match on leaf elements / inputs only; falls back to the VIN the 2-second
    // scanner already remembered.
    function findPageVin() {
        let vin = '';
        document.querySelectorAll('span,div,p,td,input').forEach(el => {
            if (vin) return;
            let t = '';
            if (el.tagName === 'INPUT') t = el.value || '';
            else if (el.childElementCount === 0) t = el.textContent || '';
            else return;
            t = t.trim();
            if (/^[A-HJ-NPR-Z0-9]{17}$/.test(t)) vin = t;
        });
        if (!vin) { try { vin = localStorage.getItem('rv_last_vin_seen') || ''; } catch (e) {} }
        return vin;
    }

    function getVehicleData() {
        const data = { vin: '', stock: '', vehicle: '', trim: '', mileage: '' };
        const modelBtn = document.querySelector('[data-test-id="undefined-modelButton"]');
        if (modelBtn) data.vehicle = modelBtn.innerText.trim();
        data.vin = findPageVin();
        // Load trim+stock+mileage from GM storage (saved by global scanner on any Tekion page)
        try {
            const key = 'rv_veh_' + (data.vin || 'last');
            const saved = JSON.parse(GM_getValue(key, '{}'));
            data.stock   = saved.stock   || '';
            data.trim    = saved.trim    || '';
            data.mileage = saved.mileage || '';
        } catch(e) {}
        return data;
    }

    function showVehicleTooltip(anchorEl) {
        const d = getVehicleData();
        const rows = [
            { label: 'Vehicle',  val: d.vehicle },
            { label: 'VIN',      val: d.vin },
            { label: 'Stock #',  val: d.stock },
            { label: 'Trim',     val: d.trim },
            { label: 'Mileage',  val: d.mileage },
        ];
        rvVehicleTooltip.innerHTML = rows.map(r =>
            `<div class="rv-vtt-row"><span class="rv-vtt-label">${r.label}</span>` +
            `<span class="rv-vtt-val${r.val ? '' : ' empty'}">${r.val || '— click vehicle link once to load —'}</span></div>`
        ).join('');
        rvVehicleTooltip.style.display = 'block';
        const rect = anchorEl.getBoundingClientRect();
        let left = rect.left;
        const tipW = rvVehicleTooltip.offsetWidth;
        if (left + tipW > window.innerWidth - 10) left = window.innerWidth - tipW - 10;
        rvVehicleTooltip.style.left = left + 'px';
        rvVehicleTooltip.style.top = (rect.bottom + 6) + 'px';
    }

    let cachedStock = '';
    let cachedTrim  = '';

    // Scan all visible input/textarea fields with a label containing 'trim' or 'stock'
    // Works regardless of element ID — handles any Tekion layout
    function scanVehicleFields() {
        document.querySelectorAll('input, textarea').forEach(el => {
            const v = (el.value || el.innerText || '').trim();
            if (!v) return;
            // Find associated label by walking up to container and finding label text
            let container = el.parentElement;
            for (let i = 0; i < 5 && container; i++) {
                const label = container.querySelector('label, [class*="label"], [class*="Label"]');
                if (label) {
                    const lt = (label.innerText || label.textContent || '').toLowerCase();
                    if (lt.includes('trim') && v.length > 3) cachedTrim = v;
                    if ((lt.includes('stock') || lt.includes('Stock Number')) && v.length > 2) cachedStock = v;
                    break;
                }
                container = container.parentElement;
            }
        });
    }
    // v6.00: removed -- scanVehicleFields filled cachedTrim/cachedStock, which nothing reads, every 500 ms

    // Auto-open the vehicle drawer so the existing DOM poller (above, watches
    // #vehicleDetailsOverviewTrim / #vehicleDetailsOverviewVehicleStockNumber
    // every 500ms) has something to find. Then close the drawer.
    // Guarded per-link so it only fires once per vehicle link element.
    let drawerFetchBusy = false;
    function autoFetchDrawerData(link) {
        if (drawerFetchBusy) { console.log('[Vehicle Hover] Skipped -- a drawer fetch is already in progress'); return; }
        // Re-check right before actually firing, not just when we first
        // decided to schedule this -- tab state can change during the
        // 1500ms delay between scheduling and firing.
        const poTabOpenNow = !!document.querySelector('[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-controlNumber-input"]');
        if (poTabOpenNow) { console.log('[Vehicle Hover] PO tab open at fire-time -- aborting'); return; }
        drawerFetchBusy = true;
        // TEST (7/9/26): re-attempting the hide technique that broke data
        // capture before, but this time instrumented so we can SEE whether
        // the trim/mileage fields actually populate while hidden, instead
        // of just assuming. If logs show they never populate, revert again.
        document.body.classList.add('rv-hide-drawer-test');
        console.log('[Vehicle Hover TEST] Drawer hidden, opening...');
        const modelBtn = link.querySelector('[data-test-id="undefined-modelButton"]') || link;
        const rect = modelBtn.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        ['mousedown', 'mouseup', 'click'].forEach(type => {
            modelBtn.dispatchEvent(new MouseEvent(type, {
                bubbles: true, cancelable: true,
                clientX: x, clientY: y
            }));
        });
        // Poll for the trim field to actually appear (load time varies) instead
        // of closing on a fixed timer, which was closing the drawer before
        // slower-loading vehicles finished populating their data.
        let attempts = 0;
        const maxAttempts = 20; // 20 * 300ms = 6s max wait for trim to populate
        const pollForData = setInterval(function() {
            attempts++;
            const trimEl = document.querySelector('#vehicleDetailsOverviewTrim');
            const stockEl = document.querySelector('#vehicleDetailsOverviewVehicleStockNumber');
            const ready = !!(trimEl && trimEl.value);
            console.log('[Vehicle Hover TEST] attempt ' + attempts + ' -- trimEl exists:', !!trimEl, '-- trim value:', trimEl ? trimEl.value : '(n/a)', '-- stock value:', stockEl ? stockEl.value : '(n/a)');
            if (ready || attempts >= maxAttempts) {
                clearInterval(pollForData);
                console.log('[Vehicle Hover TEST] Finished after ' + attempts + ' attempts -- final trim value:', trimEl ? trimEl.value : '(none)', '-- SUCCESS:', ready);
                // v5.93: SAVE the values right here, before closing. Before, saving was left to a
                // separate 500ms timer that raced the close (this code closes within ~300ms of
                // the trim appearing), so the drawer was often gone before that timer ran --
                // the "hit or miss". A short wait first lets stock/mileage finish filling in.
                setTimeout(function() {
                    saveDrawerData();
                    closeDrawerAndVerify();
                }, ready ? 400 : 0);
            }
        }, 300);

        function saveDrawerData() {
            const trimEl2 = document.querySelector('#vehicleDetailsOverviewTrim');
            const stockEl2 = document.querySelector('#vehicleDetailsOverviewVehicleStockNumber');
            const milesEl2 = document.querySelector('#vehicleDetailsOverviewLastOdometerReadingMiles');
            const rd = (el) => el ? ((el.value || el.innerText || '') + '').trim() : '';
            const trim2 = rd(trimEl2), stock2 = rd(stockEl2), miles2 = rd(milesEl2);
            const vin2 = findPageVin();
            if (!trim2 && !stock2 && !miles2) {
                console.log('[Vehicle Hover] Nothing readable in the drawer -- nothing saved.');
                return;
            }
            const key = 'rv_veh_' + (vin2 || 'last');
            try {
                const ex = JSON.parse(GM_getValue(key, '{}'));
                if (trim2) ex.trim = trim2;
                if (stock2) ex.stock = stock2;
                if (miles2) ex.mileage = miles2;
                GM_setValue(key, JSON.stringify(ex));
                console.log('[Vehicle Hover] Saved for', key, '->', JSON.stringify(ex));
            } catch (e) { console.log('[Vehicle Hover] Save failed:', e); }
        }

        // BUG FIX: the old code clicked .ant-drawer-mask once and then
        // UNCONDITIONALLY removed the CSS class hiding the drawer, whether
        // or not that click actually closed it. If the click ever failed
        // (wrong timing, an extra mask element, anything), the drawer was
        // still open underneath -- and removing the hide class made that
        // still-open drawer visible again. This is exactly "the vehicle
        // info screen opens and doesn't close." Now we verify the drawer
        // is actually gone from the DOM before revealing anything, retry
        // the close click a few times if not, and log clearly if it never
        // closes so this is diagnosable from a saved console log later.
        // BUG FIX (confirmed via real DOM inspection): Tekion upgraded to
        // Ant Design v5, which renamed .ant-drawer-mask to
        // .ant-v5-drawer-mask. The old selector matched nothing, so the
        // close click silently did nothing -- explains the drawer staying
        // open. Now tries both class names.
        function closeDrawerAndVerify(closeAttempt) {
            closeAttempt = closeAttempt || 1;
            const closeBtn = document.querySelector('.ant-drawer-mask, .ant-v5-drawer-mask');
            if (closeBtn) closeBtn.click();
            // Also try Escape -- antd drawers/modals generally close on it too,
            // as a second independent mechanism in case the mask click misses.
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));

            setTimeout(function() {
                const stillOpen = !!document.querySelector('.ant-drawer-content-wrapper, .ant-drawer-mask, .ant-v5-drawer-content-wrapper, .ant-v5-drawer-mask');
                if (!stillOpen) {
                    console.log('[Vehicle Hover TEST] Drawer confirmed closed after ' + closeAttempt + ' attempt(s).');
                    document.body.classList.remove('rv-hide-drawer-test');
                    drawerFetchBusy = false;
                    return;
                }
                if (closeAttempt < 5) {
                    console.log('[Vehicle Hover TEST] Drawer still open after close attempt ' + closeAttempt + ' -- retrying.');
                    closeDrawerAndVerify(closeAttempt + 1);
                } else {
                    // Give up trying to close it, but DO NOT reveal it either --
                    // leaving it hidden (opacity:0, pointer-events:none) is a much
                    // safer failure mode than showing an unwanted open drawer on
                    // top of the user's work. Logged clearly so a saved console
                    // export from an affected machine can confirm this is what
                    // happened, without needing live access to that machine.
                    console.log('[Vehicle Hover TEST] FAILED to close drawer after ' + closeAttempt + ' attempts -- leaving it hidden rather than exposing an open drawer. Needs real investigation if this fires.');
                    drawerFetchBusy = false;
                }
            }, 250);
        }
    }

    let vehicleLinkAttached = null;
    let drawerFetchScheduled = false;
    function attachVehicleHover() {
        const link = document.querySelector('[data-test-id="undefined-link"]');
        if (!link) { return; }
        if (link === vehicleLinkAttached) return;
        // CONFIRMED (7/9/26): the PO tab shares the exact same URL as this
        // RO Sales page, so we can't tell them apart from the URL at all.
        // Instead check for a real field that only exists when the PO tab
        // is actually the one currently open/rendered.
        const poTabOpen = !!document.querySelector('[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-controlNumber-input"]');
        if (poTabOpen) { console.log('[Vehicle Hover] PO tab is open -- skipping auto-fetch drawer'); return; }
        vehicleLinkAttached = link;
        link.addEventListener('mouseenter', () => showVehicleTooltip(link));
        link.addEventListener('mouseleave', () => { rvVehicleTooltip.style.display = 'none'; });
        // Prevent stacking multiple scheduled fetches -- Tekion's tab
        // switching fires this function many times in quick succession via
        // the body-wide MutationObserver below, and each re-render can give
        // us a "new" link reference, defeating the vehicleLinkAttached
        // check above. Without this, several overlapping fetch attempts
        // could pile up during a single tab switch.
        if (drawerFetchScheduled) return;
        drawerFetchScheduled = true;
        let modalWaits = 0;
        function tryStartDrawerFetch() {
            const modalOpen = !!document.querySelector('.ant-v5-modal-wrap:not([style*="display: none"])');
            if (modalOpen && modalWaits < 8) {
                modalWaits++;
                console.log('[Vehicle Hover] A Tekion popup is open -- waiting before opening the vehicle drawer (' + modalWaits + '/8)');
                setTimeout(tryStartDrawerFetch, 1500);
                return;
            }
            drawerFetchScheduled = false;
            autoFetchDrawerData(link);
        }
        setTimeout(tryStartDrawerFetch, 1500);
    }
    attachVehicleHover();
    new MutationObserver(rvThrottle(attachVehicleHover, 300)).observe(document.body, { childList: true, subtree: true });
}

// =============================================
// PO AUTOFILL
// =============================================
if (IS_RO_SALES) {

    GM_addStyle(`
        #po-fill-pill {
            display:none !important; /* Gabe never needs to see this — fillPO() still runs automatically in the background */
            position:fixed;z-index:999999;
            background:#2563eb;color:#fff;font-weight:700;font-size:11px;
            padding:6px 14px;border-radius:20px;cursor:pointer;
            box-shadow:0 2px 10px rgba(37,99,235,0.4);
            font-family:'Segoe UI',sans-serif;user-select:none;
            border:none;white-space:nowrap;
        }
        #po-fill-pill:hover { background:#1d4ed8; }
        #po-fill-pill.filling { background:#555;cursor:default; }
        #po-fill-pill.done { background:#16a34a; }
        #po-fill-pill.error { background:#dc2626; }
    `);

    const poPill = document.createElement('button');
    poPill.id = 'po-fill-pill';
    poPill.textContent = '⏳ Waiting...';
    // Set initial visible position before anchor search completes
    poPill.style.top = '80px';
    poPill.style.right = '20px';
    poPill.style.left = 'auto';
    poPill.style.bottom = 'auto';
    document.body.appendChild(poPill);

    function positionPoPill() {
        const spans = document.querySelectorAll('span');
        for (const s of spans) {
            if (s.innerText && s.innerText.trim() === 'Create another Vendor Special Order') {
                const r = s.getBoundingClientRect();
                poPill.style.top = (r.top + (r.height / 2) - 14) + 'px';
                poPill.style.left = (r.right + 20) + 'px';
                poPill.style.right = 'auto';
                poPill.style.bottom = 'auto';
                return;
            }
        }
        // Fallback — always visible in top-right
        poPill.style.top = '80px';
        poPill.style.right = '20px';
        poPill.style.left = 'auto';
        poPill.style.bottom = 'auto';
    }

    function waitForPOAnchor() {                 // v6.01: textContent (no page re-measure), once a second
        const spans = document.querySelectorAll('span');
        for (const s of spans) {
            if (s.textContent && s.textContent.trim() === 'Create another Vendor Special Order') {
                positionPoPill(); return;
            }
        }
        setTimeout(waitForPOAnchor, 1000);
    }
    waitForPOAnchor();
    window.addEventListener('resize', positionPoPill);

    function poNativeSet(el, value) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function poPressKey(el, key, keyCode) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keypress', { key, keyCode, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
    }

    function getRoNumber() {
        const match = location.pathname.match(/parts-fulfillment\/(\d+)/);
        return match ? match[1] : '';
    }

    let poFilled = false;

    async function fillPO() {
        if (poFilled) { console.log('[PO Fill] Ignored -- already filled/filling'); return; }
        poFilled = true;
        poPill.classList.add('filling');
        const roNumber = getRoNumber();
        console.log('[PO Fill] Starting -- roNumber:', roNumber, '-- cachedTekionUserName (initial):', cachedTekionUserName);

        let userName = cachedTekionUserName;
        for (let i = 0; i < 15 && !userName; i++) {
            await new Promise(r => setTimeout(r, 200));
            userName = cachedTekionUserName;
        }
        // FIX (8/26/26): live DOM-scan (cacheUserName) confirmed failing
        // to find anything on this page (console showed zero activity).
        // Fall back to the last known-good name already sitting in GM
        // storage from a previous successful scan, instead of leaving
        // "Requested By" blank.
        if (!userName) {
            try { userName = GM_getValue('tekion_user_name', ''); } catch(e) {}
            console.log('[PO Fill] live scan empty -- fell back to stored tekion_user_name:', userName || '(none stored either)');
        }
        console.log('[PO Fill] userName after wait:', userName || '(still empty)');

        try {
            const controlField = document.querySelector('[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-controlNumber-input"]');
            console.log('[PO Fill] controlField found:', !!controlField);
            if (controlField && roNumber) {
                poPill.textContent = '⏳ RO# ' + roNumber + '...';
                controlField.focus();
                poNativeSet(controlField, '');
                poNativeSet(controlField, roNumber);
                console.log('[PO Fill] RO# set to:', roNumber);
                // No blur dispatch — causes Tekion to treat form as abandoned
            }

            await new Promise(r => setTimeout(r, 100));
            poPill.textContent = '⏳ ' + userName + '...';
            // Requested By is a Tekion Select component — click the control to open, then click the option
            const reqControl = document.querySelector(
                '[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-requestedBy-advancedSelect"] [class*="tekion-select"][class*="control"], ' +
                '#requestedByUserId [class*="control"]'
            );
            console.log('[PO Fill] reqControl found:', !!reqControl);
            if (reqControl && userName) {
                reqControl.click();
                await new Promise(r => setTimeout(r, 400));

                // Type into the search input that appears after clicking
                const reqInput = document.querySelector(
                    '#requestedByUserId input, ' +
                    '[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-requestedBy-advancedSelect"] input'
                );
                console.log('[PO Fill] reqInput found after click:', !!reqInput);
                if (reqInput) {
                    reqInput.focus();
                    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    setter.call(reqInput, userName);
                    reqInput.dispatchEvent(new Event('input', { bubbles: true }));
                    reqInput.dispatchEvent(new Event('change', { bubbles: true }));
                    await new Promise(r => setTimeout(r, 600));
                }

                // Click the matching option from the Tekion Select dropdown
                let nameSelected = false;
                for (let i = 0; i < 20; i++) {
                    const options = document.querySelectorAll(
                        '[class*="tekion-select"][class*="option"], ' +
                        '[class*="menuItem"][role="option"], ' +
                        '[id^="react-select"] [class*="option"], ' +
                        'div[role="option"]'
                    );
                    if (i === 0) console.log('[PO Fill] dropdown options found on first check:', options.length, Array.from(options).map(o => (o.innerText||'').trim().slice(0,40)));
                    for (const opt of options) {
                        const txt = (opt.innerText || opt.textContent || '').trim();
                        if (txt && (txt === userName || txt.includes(userName.split(' ')[0]))) {
                            opt.click();
                            nameSelected = true;
                            break;
                        }
                    }
                    if (nameSelected) break;
                    await new Promise(r => setTimeout(r, 200));
                }
                console.log('[PO Fill] nameSelected:', nameSelected);
                if (!nameSelected) {
                    // Last resort keyboard fallback
                    const inp = document.querySelector('#requestedByUserId input');
                    console.log('[PO Fill] Falling back to keyboard nav -- input found:', !!inp);
                    if (inp) {
                        poPressKey(inp, 'ArrowDown', 40);
                        await new Promise(r => setTimeout(r, 150));
                        poPressKey(inp, 'Enter', 13);
                    }
                }
            }

            await new Promise(r => setTimeout(r, 200));
            poPill.classList.remove('filling');
            poPill.classList.add('done');
            poPill.textContent = userName ? '✓ Done — select vendor' : '✓ RO# filled — enter name manually';
            console.log('[PO Fill] Finished. Final state -- userName:', userName, '-- roNumber:', roNumber);
            setTimeout(() => { poPill.style.display = 'none'; }, 5000);

        } catch(err) {
            poFilled = false;
            poPill.classList.remove('filling');
            poPill.classList.add('error');
            poPill.textContent = '⚠ Error';
            console.error('[PO Fill]', err);
        }
    }

    let lastPOControlField = null;
    new MutationObserver(rvThrottle(() => {
        const controlField = document.querySelector('[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-controlNumber-input"]');
        if (controlField && controlField !== lastPOControlField) {
            lastPOControlField = controlField;
            poFilled = false;
            poPill.style.display = '';
            poPill.classList.remove('done', 'error', 'filling');
            poPill.textContent = '⏳ Waiting...';
            // Poll until the field is actually interactive (not disabled, React ready)
            // rather than waiting a fixed delay -- fires immediately when ready.
            // Extended from 6s to 15s: on a day when Tekion itself is slow to
            // render, 6s wasn't enough and this used to fail completely
            // silently, leaving the pill stuck on "Waiting..." forever with
            // no indication anything went wrong. Now it also shows a clear,
            // clickable failure state instead of silently giving up.
            let readyAttempts = 0;
            const maxReadyAttempts = 100; // 100 * 150ms = 15s max wait
            const waitForReady = setInterval(() => {
                readyAttempts++;
                const f = document.querySelector('[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-controlNumber-input"]');
                const reqControl = document.querySelector(
                    '[data-test-id="@tekion-parts-purchaseOrderNew-poDetails-requestedBy-advancedSelect"] [class*="tekion-select"][class*="control"], ' +
                    '#requestedByUserId [class*="control"]'
                );
                // Ready when: control field exists, is not disabled, and Requested By control is also present
                const ready = f && !f.disabled && reqControl;
                if (ready || readyAttempts >= maxReadyAttempts) {
                    clearInterval(waitForReady);
                    console.log('[PO Fill] Readiness poll finished after ' + readyAttempts + ' attempts -- controlField:', !!f, '-- reqControl:', !!reqControl, '-- calling fillPO:', !!ready);
                    if (ready) {
                        fillPO();
                    } else {
                        // Don't fail silently -- Tekion may just be slow today.
                        // Show a clear, clickable retry state instead of
                        // leaving the pill stuck on "Waiting..." forever.
                        poPill.classList.remove('filling');
                        poPill.classList.add('error');
                        poPill.textContent = '⚠ Didn\'t load — click to retry';
                    }
                }
            }, 150);
        }
    }, 300)).observe(document.body, { childList: true, subtree: true });

    poPill.onclick = () => {
        poFilled = false;
        poPill.classList.remove('done', 'error', 'filling');
        fillPO();
    };
}

// =============================================
// PULSE BILLING BUTTON
// =============================================
// NEW (9/16/26): Tekion's job description heading confirmed via real DOM
// inspection: div[class*="parts_roSalesPartsRequestTable_jobDescription"]
// holds the job title text (e.g. "INSTALL PULSE"). Its status pill
// ("Not Started" etc) sits in a sibling div[class*="root_statusItem_statusItem"]
// within the same job section. Button is injected right after that status
// pill on any job whose title contains "PULSE".
//
// Excel Online (SharePoint) renders its grid on canvas -- there is no DOM
// to type into or detect a "finished filling" state, so this does NOT
// autofill the sheet directly. It copies a tab-separated row
// (Date\tUser\tRO#\tColor) to the clipboard and opens the tracker so the
// user can paste it into the first empty row themselves.
if (IS_RO_SALES) {
    const PULSE_SHEET_URL = 'https://thewalserway.sharepoint.com/:x:/r/dealerships/recon/_layouts/15/doc2.aspx?sourcedoc=%7Beec18d58-56c3-4f23-a552-9c414a448a06%7D&action=edit&CID=547b8c22-ec2c-5a3c-9879-3732df119c56';

    GM_addStyle(`
        .rv-pulse-btn {
            pointer-events:all;
            border:none;
            border-radius:14px;
            padding:4px 12px;
            margin-left:10px;
            font-family:'Segoe UI',sans-serif;
            font-size:11px;
            font-weight:700;
            cursor:pointer;
            white-space:nowrap;
            background:#7c3aed;
            color:#fff;
        }
        .rv-pulse-btn:hover { background:#6d28d9; }
        .rv-pulse-popup {
            position:absolute;
            z-index:99999;
            background:#1a1a1a;
            border:2px solid #7c3aed;
            border-radius:10px;
            padding:8px;
            display:flex;
            gap:6px;
            box-shadow:0 4px 16px rgba(0,0,0,0.5);
        }
        .rv-pulse-popup button {
            border:none;
            border-radius:8px;
            padding:6px 14px;
            font-family:'Segoe UI',sans-serif;
            font-size:12px;
            font-weight:700;
            cursor:pointer;
            color:#fff;
        }
        .rv-pulse-popup .grey-btn { background:#6b7280; }
        .rv-pulse-popup .grey-btn:hover { background:#4b5563; }
        .rv-pulse-popup .black-btn { background:#111827; border:1px solid #444; }
        .rv-pulse-popup .black-btn:hover { background:#000; }
    `);

    function getRoNumberFromUrl() {
        const m = location.pathname.match(/parts-fulfillment\/(\d+)/);
        return m ? m[1] : '';
    }

    function getCurrentUserName() {
        if (cachedTekionUserName) return cachedTekionUserName;
        try {
            const stored = GM_getValue('tekion_user_name', '');
            if (stored) return stored;
        } catch (e) {}
        return '';
    }

    function closePulsePopup() {
        const existing = document.querySelector('.rv-pulse-popup');
        if (existing) existing.remove();
    }

    function logPulseRow(color, btnEl) {
        const date = new Date().toLocaleDateString('en-US');
        const fullUser = getCurrentUserName() || '(unknown user)';
        const user = fullUser.split(' ')[0];
        const ro = getRoNumberFromUrl() || '(unknown RO)';
        const row = [date, user, ro, color].join('\t').toUpperCase();

        navigator.clipboard.writeText(row).then(() => {
            console.log('[Pulse Billing] Copied to clipboard:', row);
            btnEl.textContent = '✓ Copied';
            setTimeout(() => { btnEl.textContent = 'Bill Pulse'; }, 2000);
            window.open(PULSE_SHEET_URL, '_blank');
        }).catch(err => {
            console.error('[Pulse Billing] Clipboard write failed:', err);
            btnEl.textContent = '⚠ Copy failed';
            setTimeout(() => { btnEl.textContent = 'Bill Pulse'; }, 2000);
        });
    }

    function showPulsePopup(btnEl) {
        closePulsePopup();
        const popup = document.createElement('div');
        popup.className = 'rv-pulse-popup';

        const rect = btnEl.getBoundingClientRect();
        popup.style.top = (window.scrollY + rect.bottom + 4) + 'px';
        popup.style.left = (window.scrollX + rect.left) + 'px';

        const greyBtn = document.createElement('button');
        greyBtn.className = 'grey-btn';
        greyBtn.textContent = 'GREY';
        greyBtn.onclick = (e) => { e.stopPropagation(); closePulsePopup(); logPulseRow('Grey', btnEl); };

        const blackBtn = document.createElement('button');
        blackBtn.className = 'black-btn';
        blackBtn.textContent = 'BLACK';
        blackBtn.onclick = (e) => { e.stopPropagation(); closePulsePopup(); logPulseRow('Black', btnEl); };

        popup.appendChild(greyBtn);
        popup.appendChild(blackBtn);
        document.body.appendChild(popup);

        setTimeout(() => {
            document.addEventListener('click', function outside(e) {
                if (!popup.contains(e.target) && e.target !== btnEl) {
                    closePulsePopup();
                    document.removeEventListener('click', outside);
                }
            });
        }, 0);
    }

    function injectPulseButtons() {
        const headings = document.querySelectorAll('[class*="parts_roSalesPartsRequestTable_jobDescription"]');
        headings.forEach(heading => {
            const text = (heading.textContent || '').toUpperCase();
            if (!text.includes('PULSE')) return;

            const jobSection = heading.closest('[id^="Job"]') || heading.closest('[class*="root_section_container"]');
            if (!jobSection) return;

            const statusItem = jobSection.querySelector('[class*="root_statusItem_statusItem"]');
            if (!statusItem) return;
            if (statusItem.parentElement.querySelector('.rv-pulse-btn')) return; // already injected

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'rv-pulse-btn';
            btn.textContent = 'Bill Pulse';
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                showPulsePopup(btn);
            });
            statusItem.insertAdjacentElement('afterend', btn);
        });
    }

    // Bill Pulse button retired -- pulse billing + logging is now Alt+P (asks
    // BLACK/GREY, bills the part, copies the row, opens the Pulse Log).
    // injectPulseButtons();
}

// =============================================
// PARTS & INVENTORY SIDE
// =============================================
if (IS_PI) {

    GM_addStyle(`
        #pi-clip-pill {
            position:fixed;bottom:70px;right:12px;z-index:999999;
            background:#1a1a1a;border:2px solid #444;border-radius:20px;
            padding:6px 14px;font-family:'Segoe UI',sans-serif;font-size:12px;
            color:#ccc;display:flex;align-items:center;gap:8px;
            box-shadow:0 2px 10px rgba(0,0,0,0.5);user-select:none;
        }
        #pi-clip-pill .dot {width:8px;height:8px;border-radius:50%;background:#555;flex-shrink:0;}
        #pi-clip-pill .dot.idle  {background:#555;}
        #pi-clip-pill .dot.ready {background:#4ade80;}
        #pi-clip-pill .dot.warn  {background:#f97316;}
        #pi-clip-pill .dot.err   {background:#ef4444;}
        #pi-clip-pill .pill-text {font-size:11px;}
    `);

    const pill = document.createElement('div');
    pill.id = 'pi-clip-pill';
    document.body.appendChild(pill);

    function setPill(text, dotState) {
        pill.innerHTML = '';
        const dot = document.createElement('div');
        dot.className = 'dot ' + (dotState || 'idle');
        pill.appendChild(dot);
        const lbl = document.createElement('span');
        lbl.className = 'pill-text';
        lbl.textContent = text;
        pill.appendChild(lbl);
    }

    setPill('Waiting...', 'idle');

    function waitFor(selector, timeout) {
        return new Promise((resolve, reject) => {
            const el = document.querySelector(selector);
            if (el) return resolve(el);
            const obs = new MutationObserver(() => {
                const found = document.querySelector(selector);
                if (found) { obs.disconnect(); resolve(found); }
            });
            obs.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { obs.disconnect(); reject(new Error('Timeout: ' + selector)); }, timeout || 10000);
        });
    }

    function nativeSet(el, value) {
        const proto = el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
        el.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    }

    async function findEditPartButton(maxWaitMs) {
        const start = Date.now();
        while (Date.now() - start < maxWaitMs) {
            let btn = document.querySelector('[data-test-id="@tekion-parts-partsAndInventory-partsTab-partDetailsTab-editPartButton"]');
            if (btn && btn.offsetParent !== null) return btn;
            for (const b of document.querySelectorAll('button')) {
                if (b.innerText.trim() === 'Edit Part' && b.offsetParent !== null) return b;
            }
            for (const b of document.querySelectorAll('[data-test-id*="editPart"], [data-test-id*="edit-part"], [data-test-id*="EditPart"]')) {
                if (b.offsetParent !== null) return b;
            }
            for (const b of document.querySelectorAll('button[aria-label*="Edit"]')) {
                if (b.innerText.includes('Part') && b.offsetParent !== null) return b;
            }
            await new Promise(r => setTimeout(r, 300));
        }
        return null;
    }

    async function runPIUpdate(partNum, cost) {
        try {
            setPill('Searching ' + partNum + '...', 'ready');
            // FIX (8/26/26): confirmed via real DOM inspection -- Tekion's
            // AntD v5 upgrade renamed ant-input to ant-v5-input, same
            // pattern as everywhere else this session. This is why the
            // whole P&I auto-navigate flow silently died right after
            // opening the tab -- it waited 8s for a selector that no
            // longer existed. Anchoring primarily on the input's own
            // stable data-test-id instead.
            await waitFor('input[placeholder="Type Here"]', 8000);
            // v6.07: "@tekion-universalComponents-input" is Tekion's id for ANY of its input boxes -- take the VISIBLE
            // "Type Here" search box, not just the first match. Re-found before every retype, because Tekion can
            // rebuild the box right after we type (then nothing happened: "no suggestion", seen 11/12 09:44 + 09:49).
            // v6.08: ONLY the P&I page's own "Type Here" part search box. 6.07 also accepted "Search", which picked
            // Tekion's site-wide search bar at the top ("Search here..."): nothing showed, and Enter there opened
            // Tekion's global search results page (DMS Customer / Repair Orders / ... / Parts Inventory tabs).
            const findSearchBox = () => {
                const all = [...document.querySelectorAll('input')].filter(i => /^\s*type here\s*$/i.test(i.placeholder || ''));
                const vis = all.filter(i => i.offsetParent !== null && !i.disabled);
                return { box: vis[0] || all[0], total: all.length, visible: vis.length };
            };
            const setVal = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            const typeInto = box => {
                box.focus();
                setVal.call(box, ''); box.dispatchEvent(new Event('input', { bubbles: true }));
                setVal.call(box, partNum);
                box.dispatchEvent(new Event('input', { bubbles: true }));
                box.dispatchEvent(new Event('change', { bubbles: true }));
                box.dispatchEvent(new KeyboardEvent('keyup', { key: partNum.slice(-1), bubbles: true }));
            };
            let found = findSearchBox(), searchBox = found.box;
            console.log('[PI-Cost] Search box found, typing part#:', partNum);
            rvNote('P&I tab: "Type Here" search box found (' + found.visible + ' visible of ' + found.total + '), typing ' + partNum);
            typeInto(searchBox);

            setPill('Waiting for result...', 'ready');
            await new Promise(r => setTimeout(r, 800));

            // Wait for correct part to appear — check autocomplete dropdown AND row-0
            let firstItem = null;
            for (let attempt = 0; attempt < 40; attempt++) {
                // Primary: Tekion autocomplete first item (same dropdown as RO Sales paste)
                const autoFirst = document.querySelector('[data-test-id="@tekion-parts-downshift-autocomplete-first-item"]');
                const key = t => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                if (autoFirst && key(autoFirst.innerText.split(' - ')[0]).includes(key(partNum)) && !autoFirst.innerText.trim().startsWith('Create')) {
                    firstItem = autoFirst;
                }
                // Secondary: row-0 in the parts list table
                if (!firstItem) {
                    const el = document.querySelector('[data-test-id="@tekion-parts-partsAndInventory-tabs-preferredPartListTableUserPreference-row-0"]');
                    if (el && key(el.innerText).includes(key(partNum))) firstItem = el;
                }
                if (firstItem) break;
                if (attempt === 4 || attempt === 9 || attempt === 14) {   // v6.07: nothing yet -> type again into the (possibly new) box
                    found = findSearchBox();
                    const rebuilt = found.box !== searchBox;
                    searchBox = found.box; typeInto(searchBox);
                    rvNote('P&I tab: no suggestion yet - typed ' + partNum + ' again' + (rebuilt ? ' (Tekion had rebuilt the search box)' : ''));
                }
                if (attempt === 19) {                                 // v6.04: nothing after ~3 s -> press Enter to search
                    ['keydown', 'keypress', 'keyup'].forEach(t => searchBox.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })));
                    rvNote('P&I tab: no suggestion after 3 tries - pressed Enter');
                }
                await new Promise(r => setTimeout(r, 300));
            }

            if (!firstItem) {
                const sawFirst = document.querySelector('[data-test-id="@tekion-parts-downshift-autocomplete-first-item"]');
                rvNote('P&I tab: ' + partNum + ' NOT found after 12 s (first suggestion: ' + (sawFirst ? '"' + sawFirst.innerText.slice(0, 50) + '"' : 'none') + ', search box: "' + searchBox.value + '")');
                setPill('⚠ ' + partNum + ' not found in list', 'err');
                GM_setValue('pi_update_part', '');
                GM_setValue('pi_update_cost', '');
                return;
            }

            await new Promise(r => setTimeout(r, 200));
            firstItem.click();
            rvNote('P&I tab: picked ' + partNum + ' from the list');

            // If we clicked the autocomplete dropdown, now wait for the table row to appear and click it
            setPill('Loading part detail...', 'ready');
            await new Promise(r => setTimeout(r, 800));

            // Check if we need to click a table row (autocomplete just filtered the list)
            const tableRow = document.querySelector('[data-test-id="@tekion-parts-partsAndInventory-tabs-preferredPartListTableUserPreference-row-0"]');
            if (tableRow && tableRow.innerText.includes(partNum)) {
                await new Promise(r => setTimeout(r, 200));
                tableRow.click();
                await new Promise(r => setTimeout(r, 800));
            }

            setPill('Opening edit...', 'ready');
            await new Promise(r => setTimeout(r, 600));
            const editBtn = await findEditPartButton(15000);

            if (!editBtn) { rvNote('P&I tab: Edit Part button NOT found after 15 s'); throw new Error('Edit Part button not found after 15s'); }

            await new Promise(r => setTimeout(r, 300));
            editBtn.click();

            setPill('Type $' + cost + ' → Tab → Save', 'ready');
            const costField = await waitFor('input#costPrice', 8000).catch(e => { rvNote('P&I tab: cost box (input#costPrice) NOT found after Edit Part'); throw e; });
            rvNote('P&I tab: cost box ready - type $' + cost);
            await new Promise(r => setTimeout(r, 400));

            costField.scrollIntoView({ behavior: 'smooth', block: 'center' });
            await new Promise(r => setTimeout(r, 400));

            const existingBadge = document.getElementById('pi-cost-badge');
            if (existingBadge) existingBadge.remove();
            const badge = document.createElement('div');
            badge.id = 'pi-cost-badge';
            badge.textContent = 'TYPE: $' + cost;
            badge.style.cssText = [
                'position:fixed',
                'z-index:9999999',
                'background:#4ade80',
                'color:#000',
                'font-weight:700',
                'font-size:16px',
                'padding:8px 16px',
                'border-radius:8px',
                'box-shadow:0 4px 16px rgba(0,0,0,0.5)',
                'pointer-events:none',
                'font-family:monospace',
            ].join(';');
            const rect = costField.getBoundingClientRect();
            badge.style.top  = (rect.top - 48) + 'px';
            badge.style.left = rect.left + 'px';
            document.body.appendChild(badge);

            setTimeout(() => { const b = document.getElementById('pi-cost-badge'); if (b) b.remove(); }, 30000);

            GM_setValue('pi_update_part', '');
            GM_setValue('pi_update_cost', '');

            costField.focus();
            costField.select();

            new MutationObserver((_, obs) => {
                // FIX (8/26/26): confirmed via real DOM inspection --
                // Tekion's AntD v5 upgrade renamed ant-btn-primary to
                // ant-v5-btn-primary. Also confirmed this is the same
                // Edit/Save toggle button
                // (data-test-id ...-partDetailsTab-editPartButton), so
                // anchoring on that stable data-test-id instead of a
                // generic "any primary button" selector.
                const save = document.querySelector(
                    '[data-test-id="@tekion-parts-partsAndInventory-partsTab-partDetailsTab-editPartButton"]:not([disabled]), ' +
                    'button.ant-v5-btn-primary[type="button"]:not([disabled]), ' +
                    'button.ant-btn-primary[type="button"]:not([disabled])'
                );
                if (!save || save._piClosing) return;
                save._piClosing = true;
                obs.disconnect();
                console.log('[PI-Cost] Save/Edit toggle button found, listener attached.');
                save.addEventListener('click', () => {
                    console.log('[PI-Cost] Save button clicked -- closing tab in 2s.');
                    setPill('✓ Saved — closing...', 'ready');
                    setTimeout(() => window.close(), 2000);
                }, { once: true });
            }).observe(document.body, { childList: true, subtree: true });

        } catch (err) {
            setPill('⚠ ' + err.message, 'err');
            console.error('[PI Update]', err);
        }
    }

    setTimeout(() => {
        const partNum = GM_getValue('pi_update_part', '');
        const cost    = GM_getValue('pi_update_cost', '');
        if (partNum && cost) {
            rvNote('P&I tab: starting for ' + partNum + ' cost ' + cost);
            runPIUpdate(partNum, cost);
        } else {
            setPill('P&I ready', 'idle');
        }
    }, 2500);
}

// =============================================
// RECONVISION SIDE
// =============================================
if (IS_RECONVISION) {

    // Small cosmetic easter egg for every 15th RV paste — a little X-wing-style
    // ship flies straight across the screen and removes itself. No effect
    // on any real functionality. Original abstract shape, not copied artwork.
    function spawnXWingEasterEgg() {
        const ship = document.createElement('div');
        ship.style.cssText = `
            position:fixed;top:${15 + Math.random() * 55}%;left:-90px;z-index:2147483647;
            width:80px;height:40px;pointer-events:none;user-select:none;
            animation:pbXWingFly 1.6s linear forwards;
        `;
        ship.innerHTML = `
            <svg width="80" height="40" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">
                <g class="pb-flame">
                    <rect x="-25" y="46" width="45" height="8" fill="#ffaa33" opacity="0.55"/>
                    <ellipse cx="15" cy="50" rx="12" ry="5" fill="#ff5533" opacity="0.85"/>
                </g>
                <polygon points="88,44 150,8 154,14 96,54" fill="#c7cbd0"/>
                <polygon points="88,56 150,92 154,86 96,46" fill="#c7cbd0"/>
                <polygon points="92,44 30,8 26,14 84,54" fill="#c7cbd0"/>
                <polygon points="92,56 30,92 26,86 84,46" fill="#c7cbd0"/>
                <ellipse cx="163" cy="1"   rx="13" ry="4.5" fill="#8b9096" transform="rotate(-35 163 1)"/>
                <ellipse cx="163" cy="99"  rx="13" ry="4.5" fill="#8b9096" transform="rotate(35 163 99)"/>
                <ellipse cx="17"  cy="1"   rx="13" ry="4.5" fill="#8b9096" transform="rotate(35 17 1)"/>
                <ellipse cx="17"  cy="99"  rx="13" ry="4.5" fill="#8b9096" transform="rotate(-35 17 99)"/>
                <polygon points="60,42 168,42 178,46 178,54 168,58 60,58" fill="#e7e5e2"/>
                <polygon points="178,44 178,56 200,50" fill="#e7e5e2"/>
                <polygon points="90,42 110,42 106,29 96,29" fill="#26445e"/>
                <rect x="96" y="31" width="6" height="2" fill="#ffffff" opacity="0.4"/>
            </svg>
        `;
        const styleTag = document.createElement('style');
        // Straight left-to-right flight — nose already points right by default
        // in this shape, so no rotation is needed, just a plain left offset.
        // Engine flame flickers rapidly via stepped (non-smooth) keyframes.
        styleTag.textContent = `
            @keyframes pbXWingFly { from { left:-90px; } to { left:110vw; } }
            @keyframes pbFlameFlicker {
                0%   { opacity:0.9; }
                15%  { opacity:0.55; }
                30%  { opacity:1; }
                45%  { opacity:0.65; }
                60%  { opacity:1; }
                75%  { opacity:0.5; }
                90%  { opacity:0.95; }
                100% { opacity:0.8; }
            }
            .pb-flame { animation:pbFlameFlicker 0.18s steps(1) infinite; transform-origin:30px 50px; }
        `;
        document.head.appendChild(styleTag);
        document.body.appendChild(ship);
        setTimeout(() => { ship.remove(); styleTag.remove(); }, 1800);
    }

    function nativeSet(el, value) {
        const proto = el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
        el.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    }

    let filling = false;

    document.addEventListener('focusin', (e) => {
        const el = e.target;
        const isMatch = el.tagName === 'TEXTAREA' &&
            (el.getAttribute('data-field-name') === 'partNumber' ||
             el.id.includes('part_number') ||
             el.placeholder === 'Add Part#');
        if (el.tagName === 'TEXTAREA') {
            console.log('[RV Paste] Focused a TEXTAREA -- id:', el.id, '-- data-field-name:', el.getAttribute('data-field-name'), '-- placeholder:', el.placeholder, '-- matched:', isMatch);
        }
        if (
            isMatch
        ) {
            if (filling) { console.log('[RV Paste] Ignored -- already filling'); return; }
            // v6.06: only fill an EMPTY part# box. Coming back to the RV window puts the cursor back in the
            // box you used last (the first part's), which fired this again and replaced the first part with
            // the second one. A box that already has a part # is never overwritten now.
            if ((el.value || '').trim()) { console.log('[RV Paste] Skipped -- this part# box already has', JSON.stringify(el.value.trim()), '(never overwritten)'); return; }
            let { part, price } = getSellingClip();
            console.log('[RV Paste] selling slot:', part, price);
            if (!part) {
                const fallback = getClip();
                part = fallback.part; price = fallback.price;
                console.log('[RV Paste] selling slot empty, fallback slot:', part, price);
            }
            if (!part) { console.log('[RV Paste] Both slots empty -- nothing to paste'); return; }
            filling = true;
            console.log('[RV Paste] Setting part# field to:', part);
            nativeSet(el, part);

            // Small easter egg: every 15th successful RV paste, a little ship
            // flies across the screen. Purely cosmetic, easy to remove later —
            // just delete this block and the spawnXWingEasterEgg function.
            const rvPasteCount = (parseInt(GM_getValue('clip_rv_paste_count', '0'), 10) || 0) + 1;
            GM_setValue('clip_rv_paste_count', String(rvPasteCount));
            if (rvPasteCount % 15 === 0) {
                spawnXWingEasterEgg();
            }

            setTimeout(() => {
                // v5.86: the old lookup fell back to document.querySelector(...)
                // whenever the row-scoped search came up empty -- and that
                // returns the FIRST price input on the whole page, i.e. the
                // previously pasted part's row. That is exactly the "each new
                // paste changes the previous part's price" bug. Now: climb
                // from this part# field to the nearest ancestor that contains
                // exactly ONE part_price input (that's this part's own row,
                // whatever its tag/structure), and never fall back to a
                // page-wide first match -- if it can't be found, skip the
                // price rather than overwrite another row.
                let row = el.parentElement;
                let priceInput = null;
                while (row && row !== document.body) {
                    const found = row.querySelectorAll('input[id*="part_price"], input[data-field-name="partPrice"]');
                    if (found.length === 1) { priceInput = found[0]; break; }
                    if (found.length > 1) break; // climbed past this row into a multi-row container
                    row = row.parentElement;
                }
                console.log('[RV Paste] row found:', !!row, '-- priceInput found:', !!priceInput, priceInput ? '-- id: ' + priceInput.id : '');
                if (priceInput && price) {
                    console.log('[RV Paste] Setting price field to:', price);
                    nativeSet(priceInput, price);
                    GM_setValue('clip_selling_price', '');
                    GM_setValue('clip_price', '');
                } else if (!priceInput) {
                    console.log('[RV Paste] NO PRICE FIELD FOUND -- part# alone was set, price left untouched');
                }
                GM_setValue('clip_selling_part', '');
                GM_setValue('clip_part', '');
                setTimeout(() => { filling = false; }, 800);
            }, 300);
        }
    }, true);

    // =============================================
    // RV BUCKET MOVER PILLS (24 HR / OVER 24 HR)
    // Only on work order edit pages
    // =============================================
    function initBucketPills() {
        if (document.getElementById('rv-bucket-pills')) return; // already injected
        if (!document.body) {
            // @run-at document-start means this can execute before the parser
            // has reached <body> yet -- confirmed via a live error: "Cannot
            // read properties of null (reading 'appendChild')" at the
            // document.body.appendChild call below. Retry shortly instead
            // of throwing and silently aborting pill creation for this load.
            setTimeout(initBucketPills, 50);
            return;
        }

        GM_addStyle(`
            #rv-bucket-pills {
                position:fixed;
                z-index:99999;
                display:flex;
                flex-direction:column;
                align-items:stretch;
                gap:4px;
                pointer-events:none;
                width:78px;
            }
            .rv-bucket-btn {
                pointer-events:all;
                border:none;
                border-radius:16px;
                padding:5px 8px;
                font-family:'Segoe UI',sans-serif;
                font-size:10px;
                font-weight:700;
                cursor:pointer;
                white-space:nowrap;
                text-align:center;
                user-select:none;
                overflow:hidden;
                text-overflow:ellipsis;
                transition:background 0.2s, opacity 0.2s;
                width:78px;
                box-sizing:border-box;
                line-height:1;
            }
            .rv-bucket-btn.busy {
                font-size:9px;
                font-weight:500;
            }
            .rv-bucket-btn:disabled { opacity:0.5; cursor:not-allowed; }
            #rv-btn-24 {
                background:#3b82f6;
                color:#000;
                box-shadow:0 2px 12px rgba(59,130,246,0.4);
            }
            #rv-btn-24:hover:not(:disabled) {
                background:#2563eb;
                box-shadow:0 2px 16px rgba(59,130,246,0.6);
            }
            #rv-btn-over24 {
                background:#2dd4bf;
                color:#000;
                box-shadow:0 2px 12px rgba(45,212,191,0.4);
            }
            #rv-btn-over24:hover:not(:disabled) {
                background:#14b8a6;
                box-shadow:0 2px 16px rgba(45,212,191,0.6);
            }
            #rv-btn-quote {
                background:#d946ef;
                color:#000;
                box-shadow:0 2px 12px rgba(217,70,239,0.4);
            }
            #rv-btn-quote:hover:not(:disabled) {
                background:#c026d3;
                box-shadow:0 2px 16px rgba(217,70,239,0.6);
            }
            #rv-btn-order {
                background:#a855f7;
                color:#000;
                box-shadow:0 2px 12px rgba(168,85,247,0.4);
            }
            #rv-btn-order:hover:not(:disabled) {
                background:#9333ea;
                box-shadow:0 2px 16px rgba(168,85,247,0.6);
            }
        `);

        const pillContainer = document.createElement('div');
        pillContainer.id = 'rv-bucket-pills';
        document.body.appendChild(pillContainer);

        const btn24 = document.createElement('button');
        btn24.id = 'rv-btn-24';
        btn24.className = 'rv-bucket-btn';
        btn24.textContent = 'ORDERED';     // RV replaced "24 Hours" + "Over 24 Hours" with one "Parts Ordered" bucket (11/2026)
        pillContainer.appendChild(btn24);

        const btnQuote = document.createElement('button');
        btnQuote.id = 'rv-btn-quote';
        btnQuote.className = 'rv-bucket-btn';
        btnQuote.textContent = 'QUOTE';
        pillContainer.appendChild(btnQuote);

        const btnOrder = document.createElement('button');
        btnOrder.id = 'rv-btn-order';
        btnOrder.className = 'rv-bucket-btn';
        btnOrder.textContent = 'ORDER';
        pillContainer.appendChild(btnOrder);

        function positionBucketPills() {
            const rvToggle = document.getElementById('rv-toggle');
            const rvPanel  = document.getElementById('rv-pt-panel');

            let anchorTop = null;

            if (rvPanel && rvPanel.style.display !== 'none' && rvPanel.offsetHeight > 0) {
                const r = rvPanel.getBoundingClientRect();
                anchorTop = r.top;
            } else if (rvToggle) {
                const r = rvToggle.getBoundingClientRect();
                anchorTop = r.top;
            }

            // v6.02: only write when it changed (every write makes RV re-measure the page)
            const bottom = anchorTop !== null ? (window.innerHeight - anchorTop + 6) + 'px' : '100px';
            const st = pillContainer.style;
            if (st.bottom !== bottom) st.bottom = bottom;
            if (st.right !== '20px') st.right = '20px';
            if (st.top !== 'auto') st.top = 'auto';
            if (st.left !== 'auto') st.left = 'auto';
        }

        setTimeout(positionBucketPills, 1000);
        window.addEventListener('resize', positionBucketPills);
        setInterval(() => { if (!document.hidden) positionBucketPills(); }, 1500);   // v6.02: was every 0.4 s

        const positionObserver = new MutationObserver(() => positionBucketPills());
        const observeEl = (id) => {
            const el = document.getElementById(id);
            if (el) positionObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
        };
        const bodyObserver = new MutationObserver(() => {
            observeEl('rv-pt-panel');
            observeEl('rv-toggle');
            positionBucketPills();
        });
        bodyObserver.observe(document.body, { childList: true });
        observeEl('rv-pt-panel');
        observeEl('rv-toggle');

        function waitForEl(selector, timeout) {
            return new Promise((resolve, reject) => {
                const el = document.querySelector(selector);
                if (el) return resolve(el);
                const obs = new MutationObserver(() => {
                    const found = document.querySelector(selector);
                    if (found) { obs.disconnect(); resolve(found); }
                });
                obs.observe(document.body, { childList: true, subtree: true });
                setTimeout(() => { obs.disconnect(); reject(new Error('Timeout waiting for: ' + selector)); }, timeout || 10000);
            });
        }

        function findSectionHeader(text) {
            const headers = document.querySelectorAll('.service-search h2, .popup__content h2, .service-search [class*="header"], .popup__content [class*="section"]');
            for (const h of headers) {
                if (h.innerText && h.innerText.trim() === text) return h;
            }
            const all = document.querySelectorAll('*');
            for (const el of all) {
                if (el.childNodes.length === 1 && el.childNodes[0].nodeType === 3) {
                    if (el.innerText && el.innerText.trim() === text) return el;
                }
            }
            return null;
        }

        function findFirstUncheckedInSection(sectionText) {
            const modal = document.querySelector('.service-search, #service-search, .popup__content, .mfp-content');
            if (!modal) return null;

            let sectionHeader = null;
            const allEls = modal.querySelectorAll('*');
            for (const el of allEls) {
                if (el.children.length === 0 || (el.children.length === 1 && el.children[0].tagName === 'I')) {
                    const txt = el.innerText ? el.innerText.trim() : '';
                    const norm = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (txt && norm(txt) === norm(sectionText)) { sectionHeader = el; break; }
                }
            }

            if (!sectionHeader) {
                console.warn('[RV Bucket] Section not found:', sectionText);
                return null;
            }

            const allCheckboxes = Array.from(modal.querySelectorAll('input[type="checkbox"]'));
            let inSection = false;
            let foundHeader = false;

            for (const cb of allCheckboxes) {
                const pos = sectionHeader.compareDocumentPosition(cb);
                if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
                    if (!foundHeader) { foundHeader = true; inSection = true; }
                    if (inSection && !cb.checked && !cb.disabled) return cb;
                }
            }

            const sectionHeaders = [];
            for (const el of allEls) {
                if (el.children.length === 0) {
                    const txt = el.innerText ? el.innerText.trim() : '';
                    if (txt && txt.length > 3 && txt.length < 60 && !txt.includes('\n')) {
                        const cbsNear = el.closest('tr') || el.closest('li') || el.closest('div');
                        if (!cbsNear || !cbsNear.querySelector('input[type="checkbox"]')) {
                            sectionHeaders.push({ el, txt });
                        }
                    }
                }
            }

            const targetIdx = sectionHeaders.findIndex(s => s.txt === sectionText);
            if (targetIdx === -1) return null;
            const nextHeader = sectionHeaders[targetIdx + 1];

            for (const cb of allCheckboxes) {
                const afterTarget = sectionHeader.compareDocumentPosition(cb) & Node.DOCUMENT_POSITION_FOLLOWING;
                const beforeNext = !nextHeader || (nextHeader.el.compareDocumentPosition(cb) & Node.DOCUMENT_POSITION_PRECEDING);
                if (afterTarget && beforeNext && !cb.checked && !cb.disabled) return cb;
            }

            return null;
        }

        async function addServiceToBucket(sectionText, btnEl) {
            btnEl.disabled = true;
            btnEl.classList.add('busy');
            const origText = btnEl.textContent;
            btnEl.textContent = '⏳ Opening';

            try {
                const addServiceBtn = document.querySelector('button.add-service--toggle');
                if (!addServiceBtn) throw new Error('Add Service button not found');
                addServiceBtn.click();

                btnEl.textContent = '⏳ Modal...';
                await waitForEl('.mfp-wrap .service-search, .mfp-wrap #service-search, .mfp-wrap input[placeholder="Search"]', 10000);
                await new Promise(r => setTimeout(r, 600));

                btnEl.textContent = '⏳ Services...';
                let viewAllBtn = null;
                for (let i = 0; i < 30; i++) {
                    viewAllBtn = document.querySelector('[data-button="view-all-services"], [data-test="view-all-services"]');
                    if (!viewAllBtn) {
                        const all = document.querySelectorAll('div, button, a, span');
                        for (const el of all) {
                            if ((el.innerText || '').trim() === 'View All Services') { viewAllBtn = el; break; }
                        }
                    }
                    if (viewAllBtn) break;
                    await new Promise(r => setTimeout(r, 300));
                }
                if (!viewAllBtn) throw new Error('"View All Services" not found');
                viewAllBtn.click();

                btnEl.textContent = '⏳ Loading...';
                await new Promise(r => setTimeout(r, 1200));

                btnEl.textContent = '⏳ Searching';
                let targetCb = null;
                for (let attempt = 0; attempt < 15; attempt++) {
                    targetCb = findFirstUncheckedInSection(sectionText);
                    if (targetCb) break;
                    await new Promise(r => setTimeout(r, 400));
                }

                if (!targetCb) throw new Error('No available checkbox in "' + sectionText + '"');

                btnEl.textContent = '⏳ Selecting';
                targetCb.scrollIntoView({ behavior: 'smooth', block: 'center' });
                await new Promise(r => setTimeout(r, 300));
                targetCb.click();
                await new Promise(r => setTimeout(r, 300));

                btnEl.textContent = '⏳ Adding';
                let addBtn = null;
                const candidates = document.querySelectorAll('button, input[type="submit"]');
                for (const b of candidates) {
                    const txt = (b.innerText || b.value || '').trim();
                    if (txt.includes('ADD SERVICE') || txt === '+ ADD SERVICE') {
                        addBtn = b; break;
                    }
                }
                if (!addBtn) throw new Error('+ ADD SERVICE button not found');
                addBtn.click();

                await new Promise(r => setTimeout(r, 1000));

                btnEl.textContent = '✓ Done!';
                btnEl.style.background = '#16a34a';
                setTimeout(() => {
                    btnEl.textContent = origText;
                    btnEl.style.background = '';
                    btnEl.classList.remove('busy');
                    btnEl.disabled = false;
                }, 5000);

            } catch (err) {
                console.error('[RV Bucket]', err);
                btnEl.textContent = '⚠ ' + err.message;
                btnEl.style.background = '#7f1d1d';
                setTimeout(() => {
                    btnEl.textContent = origText;
                    btnEl.style.background = '';
                    btnEl.classList.remove('busy');
                    btnEl.disabled = false;
                }, 5000);
            }
        }

        btn24.addEventListener('click', () => addServiceToBucket('Parts Ordered', btn24));
        btnQuote.addEventListener('click', () => {
            const vin = getPageVin();
            const subject = 'PART QUOTE - ' + vin;
            const body = 'WE NEED A QUOTE FOR:';
            const composeUrl = 'https://outlook.cloud.microsoft/mail/deeplink/compose?to='
                + encodeURIComponent(RECON_OUT_PARTS_EMAIL)
                + '&subject=' + encodeURIComponent(subject)
                + '&body=' + encodeURIComponent(body);
            console.log('[RV Quote] Opening quote email -- VIN:', vin);
            window.open(composeUrl, '_blank');
        });

        btnOrder.addEventListener('click', () => {
            const vin = getPageVin();
            const subject = 'PART ORDER - ' + vin;
            const body = 'WE NEED TO ORDER:\n\nPO :';
            const composeUrl = 'https://outlook.cloud.microsoft/mail/deeplink/compose?to='
                + encodeURIComponent(RECON_OUT_PARTS_EMAIL)
                + '&subject=' + encodeURIComponent(subject)
                + '&body=' + encodeURIComponent(body);
            console.log('[RV Order] Opening order email -- VIN:', vin);
            window.open(composeUrl, '_blank');
        });
    }

    // NEW (8/26/26): single "Request Quote" pill (added to the existing
    // 24HR/OVER24 pill stack above) opens a quote-request email prefilled
    // with the page's VIN. Confirmed via real DOM inspection: VIN lives in
    // .info-bar__item--vin (text prefixed "VIN " -- stripped below).
    const RECON_OUT_PARTS_EMAIL = 'reconoutparts@thewalserway.onmicrosoft.com';

    function getPageVin() {
        const el = document.querySelector('.info-bar__item--vin');
        if (!el) return '';
        return (el.textContent || '').replace(/^\s*VIN\s*/i, '').trim();
    }

    // NEW (9/18/26): Mechanical repair line titles can be changed by techs
    // after the fact with no record of what they originally said. On page
    // load, snapshot every un-marked mechanical line's current title into
    // its own Notes popup, then prepend "*" to the title itself as the
    // permanent, server-saved marker that this line has already been
    // snapshotted -- works across any computer/coworker since it's saved
    // on the RO, not local browser storage. Idempotent: any line already
    // starting with "*" is skipped.
    //
    // REAL UNKNOWN, confirm on first test: the title input's onchange
    // handler (onchange="updateTitle(this)") may or may not persist the
    // rename to the server by itself. After this runs, refresh the page
    // and confirm the "*" is still there -- if it reverts, the rename
    // isn't actually saving and this needs a different approach.
    function waitForCondition(checkFn, timeoutMs) {
        return new Promise((resolve) => {
            const start = Date.now();
            const timer = setInterval(() => {
                const result = checkFn();
                if (result) {
                    clearInterval(timer);
                    resolve(result);
                } else if (Date.now() - start > timeoutMs) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 150);
        });
    }

    function rvNativeSetValue(el, value) {
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // v5.87: double-note guard. The "*" marker is only applied AFTER the save
    // click + modal-close wait, and nothing stopped a second pass from
    // starting (or the same line coming up again) before that marker landed
    // -- so any overlap, or RV resetting the "*" mid-session, wrote a second
    // identical note. Now: (1) only one pass may run at a time, and (2) each
    // service line id is snapshotted at most once per page session, claimed
    // BEFORE the notes modal is touched.
    const snapshottedServiceIds = new Set();
    let snapshotPassRunning = false;

    function initMechanicalLineSnapshot() {
        async function processRow(row) {
            const nameInput = row.querySelector('input[name*="line_items_attributes"][name$="[name]"]');
            if (!nameInput) return;
            if (nameInput.readOnly || nameInput.hasAttribute('readonly')) {
                // Locked/advisor-placeholder lines (e.g. "Team 4 Steve's Line")
                // are readonly -- confirmed via real DOM that RV resets their
                // `value` property back to server state independent of the
                // `title` attribute, which silently undoes our "*" marker and
                // causes this line to be re-snapshotted forever. These also
                // aren't real mechanical work items, so skip them entirely.
                return;
            }
            const currentTitle = (nameInput.value || '').trim();
            if (!currentTitle || currentTitle.startsWith('*')) return; // blank, or already snapshotted

            const serviceId = row.getAttribute('data-service-id');
            const notesLink = row.querySelector(`a[data-target="#notes-line-item-modal"][data-id="${serviceId}"]`);
            if (!notesLink) return;

            if (snapshottedServiceIds.has(serviceId)) {
                console.log('[RV Line Snapshot] Already snapshotted this session, skipping:', currentTitle, '(service', serviceId, ')');
                return;
            }
            snapshottedServiceIds.add(serviceId);

            console.log('[RV Line Snapshot] Processing:', currentTitle, '(service', serviceId, ')');
            const tClick = performance.now();
            notesLink.click();
            const clickMs = performance.now() - tClick;   // v6.05: RV's own Notes window code runs inside this click
            if (clickMs > 100) rvNote('RV line snapshot: RV took ' + Math.round(clickMs) + ' ms to open the Notes window for "' + currentTitle.slice(0, 40) + '"');

            const hiddenIdField = await waitForCondition(() => {
                const el = document.querySelector('#work_order_line_items_attributes_id');
                return (el && el.value === String(serviceId)) ? el : null;
            }, 4000);
            if (!hiddenIdField) {
                console.log('[RV Line Snapshot] Modal did not open/update for', serviceId, '-- skipping this line.');
                return;
            }

            const textarea = document.querySelector('#work_order_line_items_attributes_comments_attributes_0_comment');
            if (!textarea) {
                console.log('[RV Line Snapshot] Notes textarea not found -- skipping this line.');
                return;
            }
            rvNativeSetValue(textarea, 'Line title snapshot (Parts): ' + currentTitle);

            const saveBtn = document.querySelector('#save-note');
            if (!saveBtn) {
                console.log('[RV Line Snapshot] Save button not found -- skipping this line.');
                return;
            }
            saveBtn.click();
            console.log('[RV Line Snapshot] Clicked Save for:', currentTitle);

            // SPEEDUP (10/2/26): previously a blind 1500ms wait on every
            // single line, which is why this felt slow on ROs with many
            // mechanical lines. Now polls for the modal to actually close
            // (confirmed via real DOM: open modal has class "...modal-custom
            // in" and inline style "display: block;" -- closed modals lose
            // both) and moves on as soon as that happens, instead of always
            // waiting the full worst-case time. Same 1500ms ceiling as
            // before if the modal is ever slow to close, so nothing gets
            // less safe -- just faster in the common case.
            await waitForCondition(() => {
                const modal = document.getElementById('notes-line-item-modal');
                if (!modal) return true;
                const stillOpen = modal.classList.contains('in') || modal.style.display === 'block';
                return !stillOpen;
            }, 1500);

            // Only mark with "*" AFTER the save click, so a failed save
            // never gets silently marked as done.
            rvNativeSetValue(nameInput, '*' + currentTitle);
            console.log('[RV Line Snapshot] Marked title with * for:', currentTitle);

            await new Promise(r => setTimeout(r, 150));
        }

        async function runSnapshotPass() {
            if (snapshotPassRunning) {
                console.log('[RV Line Snapshot] A pass is already running -- skipping this one.');
                return;
            }
            snapshotPassRunning = true;
            try {
                const sections = document.querySelectorAll('[class*="mechanical-repairs"]');
                const rows = [];
                sections.forEach(sec => {
                    sec.querySelectorAll('tr.table__row--content[data-service-id]').forEach(r => rows.push(r));
                });
                console.log('[RV Line Snapshot] Found', rows.length, 'mechanical line(s) to check.');
                for (const row of rows) {
                    await processRow(row);
                }
                console.log('[RV Line Snapshot] Pass complete.');
            } finally {
                snapshotPassRunning = false;
            }
        }

        // v6.05: it ran 2 s after the script started -- on RV work orders that is while RV's own page code is
        // still running (1.6 s in the speed report), so both piled up into one long freeze (427 ms).
        // Now: after the page has fully loaded, +1.5 s, when the browser is idle (at most 3 s later).
        const startPass = () => setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(runSnapshotPass, { timeout: 3000 }) : runSnapshotPass()), 1500);
        if (document.readyState === 'complete') startPass(); else window.addEventListener('load', startPass, { once: true });
    }

    // =============================================
    // RV QUICK PART ADD (NEW 10/20/26)
    // Right-click the little Parts status icon on any line -> opens that
    // line's Parts modal, clicks + Add Part, focuses the new part# field
    // (the existing RV-paste listener above auto-fills part#/price from
    // whatever was last right-click-copied in PartsTech/RO Sales -- this
    // reuses that flow rather than duplicating it), then asks for a
    // one/two-letter vendor-source shortcut and a status shortcut (A =
    // Action Required, O = Ordered) via small keyboard-driven popups.
    //
    // UNCONFIRMED / NEEDS LIVE TESTING: clicking the modal trigger
    // (`.inner[data-target="#parts_modal"]`) via a plain synthetic .click()
    // to open/reload the Parts modal for a specific line has not been
    // tested live -- it's built on the same data-toggle="modal" pattern RV
    // already uses for a real user click, but confirm it actually swaps
    // in the right line's content (especially the case where the modal is
    // already open on a DIFFERENT line and you right-click a new icon).
    // =============================================
    const QP_VENDOR_MAP = {
        'F': 'FMP', 'A': 'AZ', 'O': 'OR', 'N': 'NAPA', 'B': 'SUBCHEV', 'H': 'HON',
        'D': 'DOB', 'I': 'INFINITI', 'T': 'TOY', 'LK': 'LKQ', 'AU': 'AUDI',
        'BM': 'BMW', 'MB': 'MERC', 'NI': 'NIS', 'S': 'SUB', 'P': 'PAMS',
        'AA': 'AAA', 'V': 'VW', 'VO': 'VOLVO', 'M': 'MAZ', 'L': 'LEXUS',
        'HY': 'HYU', 'E': 'EBAY', 'AC': 'ACURA', 'AV': 'FORD', 'ST': 'STOCK', 'U': 'USAF', 'HH': 'HH', 'W': 'WP', 'K': 'KEYSTONE', 'KI': 'KIA', 'LE': 'LEXUS', 'ME': 'METRIC',
    };
    const QP_STATUS_MAP = { 'A': '1', 'O': '3' }; // 1 = Action Required, 3 = Ordered (confirmed RV status select values)

    GM_addStyle(`
        .inner[data-target="#parts_modal"] { border-radius:6px; transition:background 0.15s, box-shadow 0.15s; }
        .inner[data-target="#parts_modal"]:hover {
            background:rgba(37,99,235,0.22);
            box-shadow:0 0 0 3px rgba(37,99,235,0.35);
            cursor:pointer;
        }
        .rv-qp-popup {
            position:fixed;z-index:9999999;background:#0d0d0d;border:2px solid #2563eb;
            border-radius:10px;padding:10px 14px;font-family:'Segoe UI',sans-serif;
            box-shadow:0 4px 20px rgba(0,0,0,.7);color:#e0e0e0;min-width:220px;
        }
        .rv-qp-popup .rv-qp-title { font-size:11px;font-weight:700;color:#60a5fa;text-transform:uppercase;margin-bottom:6px;letter-spacing:.04em; }
        .rv-qp-popup input {
            width:100%;box-sizing:border-box;padding:6px 8px;background:#1a1a1a;color:#fff;
            border:1px solid #333;border-radius:6px;font-size:13px;font-family:monospace;
        }
        .rv-qp-popup .rv-qp-preview { margin-top:6px;font-size:12px;color:#4ade80;min-height:16px; }
        .rv-qp-popup .rv-qp-hint { margin-top:6px;font-size:10px;color:#666; }
        .rv-qp-status-btns { display:flex;gap:8px;margin-top:4px; }
        .rv-qp-status-btns button {
            flex:1;padding:8px;border:none;border-radius:6px;font-weight:700;font-size:12px;
            cursor:pointer;background:#1f2937;color:#e0e0e0;
        }
        .rv-qp-status-btns button:hover { background:#2563eb;color:#fff; }
    `);

    function qpClosePopup() {
        const existing = document.querySelector('.rv-qp-popup');
        if (existing) existing.remove();
    }

    function qpPositionNear(popup, anchorRect) {
        popup.style.top = (anchorRect.bottom + 8) + 'px';
        popup.style.left = anchorRect.left + 'px';
        requestAnimationFrame(() => {
            const r = popup.getBoundingClientRect();
            if (r.right > window.innerWidth - 10) popup.style.left = (window.innerWidth - r.width - 10) + 'px';
            if (r.bottom > window.innerHeight - 10) popup.style.top = (anchorRect.top - r.height - 8) + 'px';
        });
    }

    function qpShowVendorPopup(anchorRect, onDone) {
        qpClosePopup();
        const popup = document.createElement('div');
        popup.className = 'rv-qp-popup';
        popup.innerHTML = `
            <div class="rv-qp-title">Vendor Source</div>
            <input type="text" placeholder="F, A, AU, BM...">
            <div class="rv-qp-preview"></div>
            <div class="rv-qp-hint">Enter = confirm &middot; Esc = skip</div>
        `;
        document.body.appendChild(popup);
        qpPositionNear(popup, anchorRect);

        const input = popup.querySelector('input');
        const preview = popup.querySelector('.rv-qp-preview');
        input.focus();

        input.addEventListener('input', () => {
            const key = input.value.trim().toUpperCase();
            const mapped = QP_VENDOR_MAP[key];
            preview.textContent = mapped ? ('→ ' + mapped) : (key ? '(no shortcut match -- will use typed text as-is)' : '');
        });

        function cleanup() {
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('mousedown', onOutside, true);
            popup.remove();
        }
        function onKey(e) {
            if (e.key === 'Escape') { e.preventDefault(); cleanup(); onDone(null); return; }
            if (e.key === 'Enter') {
                e.preventDefault();
                const raw = input.value.trim();
                if (!raw) { cleanup(); onDone(null); return; }
                const mapped = QP_VENDOR_MAP[raw.toUpperCase()];
                cleanup();
                onDone(mapped || raw.toUpperCase());
            }
        }
        function onOutside(e) {
            if (!popup.contains(e.target)) { cleanup(); onDone(null); }
        }
        document.addEventListener('keydown', onKey, true);
        setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
    }

    // statusMap: e.g. QP_STATUS_MAP ({A,O}) or BULK_STATUS_MAP ({A,O,R,S}).
    // buttonDefs: [{key,label}, ...] in display order.
    function qpShowStatusPopup(anchorRect, onDone, statusMap, buttonDefs) {
        statusMap = statusMap || QP_STATUS_MAP;
        buttonDefs = buttonDefs || [
            { key: 'A', label: 'A &middot; Action Req.' },
            { key: 'O', label: 'O &middot; Ordered' },
        ];
        qpClosePopup();
        const popup = document.createElement('div');
        popup.className = 'rv-qp-popup';
        const btnsHtml = buttonDefs.map(b => `<button type="button" data-key="${b.key}">${b.label}</button>`).join('');
        const keysHint = buttonDefs.map(b => b.key).join('/');
        popup.innerHTML = `
            <div class="rv-qp-title">Status</div>
            <div class="rv-qp-status-btns">${btnsHtml}</div>
            <div class="rv-qp-hint">Press ${keysHint}, click, or Esc = skip</div>
        `;
        document.body.appendChild(popup);
        qpPositionNear(popup, anchorRect);

        function cleanup() {
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('mousedown', onOutside, true);
            popup.remove();
        }
        function resolve(key) {
            const statusValue = statusMap[key];
            cleanup();
            onDone(statusValue || null);
        }
        function onKey(e) {
            const key = e.key.toUpperCase();
            if (statusMap[key]) { e.preventDefault(); resolve(key); return; }
            if (e.key === 'Escape') { e.preventDefault(); cleanup(); onDone(null); }
        }
        function onOutside(e) {
            if (!popup.contains(e.target)) { cleanup(); onDone(null); }
        }
        document.addEventListener('keydown', onKey, true);
        popup.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', () => resolve(btn.dataset.key));
        });
        setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
    }

    function qpIsPartsModalOpen() {
        const modal = document.getElementById('parts_modal');
        return !!(modal && modal.style.display === 'block');
    }

    // container: defaults to #parts_modal (the popup flow); pass a specific
    // element to scope the search elsewhere (e.g. one service's row table on
    // the bulk-load page).
    async function qpWaitForEmptyRow(maxMs, container) {
        const start = Date.now();
        while (Date.now() - start < maxMs) {
            const scope = container || document.getElementById('parts_modal');
            if (scope) {
                const rows = scope.querySelectorAll('tr');
                for (const r of rows) {
                    const pnField = r.querySelector('textarea[id*="part_number"], input[id*="part_number"]');
                    if (pnField && !pnField.value) return r;
                }
            }
            await new Promise(r => setTimeout(r, 150));
        }
        return null;
    }

    function qpShowQtyPopup(anchorRect, currentValue, onDone) {
        qpClosePopup();
        const popup = document.createElement('div');
        popup.className = 'rv-qp-popup';
        popup.innerHTML = `
            <div class="rv-qp-title">Quantity</div>
            <input type="text" inputmode="numeric" value="${currentValue}">
            <div class="rv-qp-hint">Enter = confirm &middot; Esc = keep ${currentValue}</div>
        `;
        document.body.appendChild(popup);
        qpPositionNear(popup, anchorRect);

        const input = popup.querySelector('input');
        input.focus();
        input.select();

        function cleanup() {
            document.removeEventListener('keydown', onKey, true);
            document.removeEventListener('mousedown', onOutside, true);
            popup.remove();
        }
        function onKey(e) {
            if (e.key === 'Escape') { e.preventDefault(); cleanup(); onDone(null); return; }
            if (e.key === 'Enter') {
                e.preventDefault();
                const raw = input.value.trim();
                cleanup();
                onDone(raw || null);
            }
        }
        function onOutside(e) {
            if (!popup.contains(e.target)) { cleanup(); onDone(null); }
        }
        document.addEventListener('keydown', onKey, true);
        setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
    }

    // Shared by both the icon-triggered first add and the in-modal
    // right-click "add another part" -- adds one new row to the already-open
    // #parts_modal, lets the existing paste-on-focus listener fill part#/
    // price from the clipboard, then walks Qty -> Vendor -> Status.
    async function qpAddPartFlow(anchorRect) {
        const addBtn = document.querySelector('.button-outline[data-action*="parts-modal-controller#addNewPart"]');
        if (!addBtn) { console.log('[RV Quick Part] + Add Part button not found.'); return; }
        addBtn.click();

        const newRow = await qpWaitForEmptyRow(3000);
        if (!newRow) { console.log('[RV Quick Part] New empty part row never appeared.'); return; }

        const pnField = newRow.querySelector('textarea[id*="part_number"], input[id*="part_number"]');
        if (pnField) pnField.focus(); // existing RV-paste focusin listener auto-fills part#/price from clipboard

        await new Promise(r => setTimeout(r, 700)); // let that paste-on-focus flow finish

        const qtyField = newRow.querySelector('input[data-field-name="quantity"]');
        qpShowQtyPopup(anchorRect, qtyField ? qtyField.value || '1' : '1', (qtyValue) => {
            if (qtyValue && qtyField) rvNativeSetValue(qtyField, qtyValue);

            qpShowVendorPopup(anchorRect, (vendorText) => {
                if (vendorText) {
                    const descField = newRow.querySelector('td.save_value.description textarea');
                    if (descField) rvNativeSetValue(descField, vendorText);
                }
                // v5.90: all 4 statuses (A/R/O/S) here too, same as the
                // bulk-load page -- same status <select> values (1/3/5/6).
                const modalButtonDefs = [
                    { key: 'A', label: 'A &middot; Action Req.' },
                    { key: 'R', label: 'R &middot; Arrived' },
                    { key: 'O', label: 'O &middot; Ordered' },
                    { key: 'S', label: 'S &middot; In Stock' },
                ];
                qpShowStatusPopup(anchorRect, (statusValue) => {
                    if (statusValue) {
                        const statusSelect = newRow.querySelector('td.save_value.status select, select[data-field-name="status"]');
                        if (statusSelect) {
                            statusSelect.value = statusValue;
                            statusSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    }
                    console.log('[RV Quick Part] Quick add flow complete.');
                }, BULK_STATUS_MAP, modalButtonDefs);
            });
        });
    }

    async function qpRunQuickAdd(iconEl) {
        const anchorRect = iconEl.getBoundingClientRect();
        const trigger = iconEl.closest('.inner[data-target="#parts_modal"]');
        if (!trigger) { console.log('[RV Quick Part] Could not find the modal trigger for this icon.'); return; }

        const wasAlreadyOpen = qpIsPartsModalOpen();
        if (!wasAlreadyOpen) {
            trigger.click(); // opens the modal
            const opened = await waitForCondition(qpIsPartsModalOpen, 4000);
            if (!opened) { console.log('[RV Quick Part] Parts modal never opened.'); return; }
            await new Promise(r => setTimeout(r, 400)); // let modal content finish rendering
        }
        // If the modal is already open, do NOT click the trigger again --
        // the icon is covered by the modal overlay anyway once it's open,
        // and clicking it would reload/reset the modal back to this line's
        // saved content, wiping out whatever hasn't been saved yet.

        await qpAddPartFlow(anchorRect);
    }

    function initQuickPartIcon() {
        document.addEventListener('contextmenu', (e) => {
            const iconEl = e.target.closest('.block.parts_icon');
            if (!iconEl) return;
            e.preventDefault();
            e.stopPropagation();
            qpClosePopup();
            qpRunQuickAdd(iconEl);
        }, true);

        // Alt+right-click ANYWHERE inside the already-open parts modal = add
        // another part to it. This is the only way to add a second+ part,
        // since once the modal is open it covers the original icon -- there
        // is nothing left to right-click back on the page behind it.
        document.addEventListener('contextmenu', (e) => {
            if (!e.altKey) return;
            const modal = document.getElementById('parts_modal');
            if (!modal || modal.style.display !== 'block') return;
            if (!modal.contains(e.target)) return;
            e.preventDefault();
            e.stopPropagation();
            qpClosePopup();
            const anchorRect = { top: e.clientY, bottom: e.clientY, left: e.clientX, right: e.clientX };
            console.log('[RV Quick Part] Adding another part to the already-open modal.');
            qpAddPartFlow(anchorRect);
        }, true);
    }
    initQuickPartIcon();

    // --- Alt+S: click the parts modal's REAL Save (submit) button ---
    // [id^="desktop-close-button-"] is labeled "Save" but its action is
    // actually closeModal -- it prompts "close without saving" since nothing
    // was submitted. The real save is the hidden submit button below it
    // ([id^="desktop-save-button-"], action submitButtonClick); clicking a
    // CSS-hidden button via script still fires its listeners fine.
    document.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 's' && e.key !== 'S')) return;
        const saveBtn = document.querySelector('[id^="desktop-save-button-"]');
        if (!saveBtn) { console.log('[RV Quick Part] Alt+S: Save button not found.'); return; }
        e.preventDefault();
        saveBtn.click();
        console.log('[RV Quick Part] Alt+S: Clicked Save.');
    }, true);

    // =============================================
    // RV BULK-LOAD SCREEN: same quick-add flow, but for the "Add Part to
    // Service" button on the bulk Parts Overview page. This page has no
    // modal -- clicking the button adds a row directly into that service's
    // own table -- so there's no reload-on-reopen issue like the per-vehicle
    // icon above; every right-click just adds another row.
    // =============================================
    GM_addStyle(`
        .add-part-to-service-btn.rv-qp-hover {
            background:rgba(37,99,235,0.6) !important;
            box-shadow:0 0 0 3px rgba(37,99,235,0.35);
        }
    `);

    function qpFindServiceSection(btn) {
        const header = btn.closest('.section-header[data-service-id]');
        if (!header) return null;
        const serviceId = header.getAttribute('data-service-id');
        return document.getElementById('parts-section-' + serviceId);
    }

    async function qpRunBulkQuickAdd(btn) {
        const anchorRect = btn.getBoundingClientRect();
        const section = qpFindServiceSection(btn);
        if (!section) { console.log('[RV Quick Part] Could not find this service\'s section to scope the new row search.'); return; }

        btn.click(); // adds a new row directly into this service's table

        const newRow = await qpWaitForEmptyRow(3000, section);
        if (!newRow) { console.log('[RV Quick Part] New empty part row never appeared in this service.'); return; }

        const pnField = newRow.querySelector('textarea[id*="part_number"], input[id*="part_number"]');
        // v5.88 DIAGNOSTIC (no behavior change): log which row this flow
        // picked, to find out why the part# and the vendor text can land on
        // different rows on the bulk-load page.
        console.log('[RV Quick Part] Bulk: rows in section:', section.querySelectorAll('tr').length,
            '-- picked row part# id:', pnField ? pnField.id : '(none)',
            '-- picked row desc id:', (newRow.querySelector('td.save_value.description textarea') || {}).id || '(none)');
        if (pnField) pnField.focus(); // existing RV-paste focusin listener auto-fills part#/price from clipboard

        await new Promise(r => setTimeout(r, 700)); // let that paste-on-focus flow finish
        console.log('[RV Quick Part] Bulk: after paste wait -- picked row part# value:', pnField ? JSON.stringify(pnField.value) : '(none)',
            '-- row still in DOM:', document.contains(newRow));

        const runVendorAndStatus = () => {
            qpShowVendorPopup(anchorRect, (vendorText) => {
                if (vendorText) {
                    const descField = newRow.querySelector('td.save_value.description textarea');
                    console.log('[RV Quick Part] Bulk: writing vendor', JSON.stringify(vendorText), 'to desc id:', descField ? descField.id : '(none)', '-- row still in DOM:', document.contains(newRow));
                    if (descField) rvNativeSetValue(descField, vendorText);
                }
                const bulkButtonDefs = [
                    { key: 'A', label: 'A &middot; Action Req.' },
                    { key: 'R', label: 'R &middot; Arrived' },
                    { key: 'O', label: 'O &middot; Ordered' },
                    { key: 'S', label: 'S &middot; In Stock' },
                ];
                qpShowStatusPopup(anchorRect, (statusValue) => {
                    if (statusValue) {
                        const statusSelect = newRow.querySelector('td.save_value.status select, select[data-field-name="status"]');
                        if (statusSelect) {
                            statusSelect.value = statusValue;
                            statusSelect.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    }
                    console.log('[RV Quick Part] Bulk-load quick add flow complete.');
                }, BULK_STATUS_MAP, bulkButtonDefs);
            });
        };

        // v5.89: Qty step on the bulk-load page too (part# -> Qty -> Vendor
        // -> Status), same popup the per-vehicle modal uses. Uses the same
        // quantity selector as the modal flow; UNCONFIRMED that this page's
        // rows use it too -- if the field isn't found, it logs every input
        // in the row (so the real selector can be read off the console) and
        // carries on to Vendor/Status without a Qty step instead of breaking.
        const qtyField = newRow.querySelector('input[data-field-name="quantity"]');
        if (!qtyField) {
            console.log('[RV Quick Part] Bulk: Qty field not found in picked row -- skipping Qty step. Row inputs:',
                Array.from(newRow.querySelectorAll('input, textarea, select')).map(i => (i.getAttribute('data-field-name') || '') + '|' + i.id + '|' + i.name));
            runVendorAndStatus();
            return;
        }
        qpShowQtyPopup(anchorRect, qtyField.value || '1', (qtyValue) => {
            if (qtyValue) rvNativeSetValue(qtyField, qtyValue);
            runVendorAndStatus();
        });
    }

    function initBulkQuickAddButton() {
        document.addEventListener('mouseover', (e) => {
            const btn = e.target.closest('.add-part-to-service-btn');
            if (btn) btn.classList.add('rv-qp-hover');
        }, true);
        document.addEventListener('mouseout', (e) => {
            const btn = e.target.closest('.add-part-to-service-btn');
            if (btn) btn.classList.remove('rv-qp-hover');
        }, true);
        document.addEventListener('contextmenu', (e) => {
            const btn = e.target.closest('.add-part-to-service-btn');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            qpClosePopup();
            qpRunBulkQuickAdd(btn);
        }, true);
    }
    initBulkQuickAddButton();

    // =============================================
    // RV BULK PARTS STATUS SHORTCUTS (NEW 10/20/26)
    // For the Parts Overview / bulk parts list page (RV's new bulk-load
    // interface) -- hover over a line's Status dropdown and hit a letter
    // to set it instantly, no click/dropdown-open needed:
    //   A = Action Required, O = Ordered, R = Arrived, S = In Stock
    // Uses the exact same status <select> markup confirmed already working
    // in the Quick Part Add popup above (data-field-name="status", values
    // 1/3/5/6) -- not scoped to one URL, since this same select markup
    // appears both here and in the per-line Parts modal, so the shortcut
    // works wherever a status dropdown exists.
    // =============================================
    const BULK_STATUS_MAP = { 'A': '1', 'O': '3', 'R': '5', 'S': '6' };

    GM_addStyle(`
        td.save_value.status select:hover,
        select[data-field-name="status"]:hover {
            outline:2px solid #2563eb;
            outline-offset:-1px;
        }
    `);

    function initStatusHoverShortcuts() {
        let hoveredSelect = null;

        document.addEventListener('mouseover', (e) => {
            const sel = e.target.closest('td.save_value.status select, select[data-field-name="status"]');
            if (sel) hoveredSelect = sel;
        }, true);

        document.addEventListener('mouseout', (e) => {
            const sel = e.target.closest('td.save_value.status select, select[data-field-name="status"]');
            if (sel && sel === hoveredSelect) hoveredSelect = null;
        }, true);

        document.addEventListener('keydown', (e) => {
            if (!hoveredSelect) return;
            // Don't hijack a letter the user is actually typing into some
            // other focused field (e.g. a Description box) just because
            // the mouse happens to be resting over a status dropdown.
            const active = document.activeElement;
            if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;

            const val = BULK_STATUS_MAP[e.key.toUpperCase()];
            if (!val) return;
            e.preventDefault();

            hoveredSelect.value = val;
            hoveredSelect.dispatchEvent(new Event('change', { bubbles: true }));

            const row = hoveredSelect.closest('tr');
            if (row) {
                row.style.transition = 'background 0.3s';
                row.style.background = 'rgba(37,99,235,0.25)';
                setTimeout(() => { row.style.background = ''; }, 400);
            }
        }, true);
    }
    initStatusHoverShortcuts();

    if (IS_RECONVISION) {
        let lastPath = location.pathname;

        if (IS_RV_WO_EDIT) {
            initBucketPills();
            initMechanicalLineSnapshot();
        }

        setInterval(() => {
            if (location.pathname !== lastPath) {
                lastPath = location.pathname;
                const nowOnWoEdit = /\/work_orders\/\d+\/edit/.test(lastPath);
                const existing = document.getElementById('rv-bucket-pills');
                if (nowOnWoEdit && !existing) {
                    initBucketPills();
                    initMechanicalLineSnapshot();
                } else if (!nowOnWoEdit && existing) {
                    existing.remove();
                }
            }
        }, 500);
    }
}

})();
