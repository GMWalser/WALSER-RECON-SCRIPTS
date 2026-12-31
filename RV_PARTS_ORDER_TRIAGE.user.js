// ==UserScript==
// @name         Walser Parts Order Triage (Gabe personal)
// @namespace    walser-rv-parts-order-triage-gabe
// @version      0.1
// @author       Gabe
// @description  Personal-only. On the Parts Order / Pre-Order buckets, adds a "Sort: fastest first" button that reorders the list so the cars you can finish quickest are on top: quoted (green) with fewest parts, then not-quoted with fewest parts left, then cars with no parts, and finally cars tagged to someone's name (waiting on a dealer email) at the very bottom. It reads the tags the Parts Order Quote Scanner already prints, so that script must be running. Reorders only; it never changes any data. Not in the team bundle. Install only on your machine.
// @match        https://app.reconvision.com/departments/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
//  WHAT THIS DOES
//  1. Only on the Parts Order (3134) and Pre-Order (3130) buckets.
//  2. Adds one button: "Sort: fastest first".
//  3. On click it ranks every car on the page and reorders the list:
//       Tier 0  not assigned + QUOTED (green)      -> fewest parts first
//       Tier 1  not assigned + NOT QUOTED (red)    -> fewest parts LEFT first
//       Tier 2  not assigned + no tag yet          -> after the above
//       Tier 3  assigned to a name                 -> dead last (dealer email)
//  4. It reads the done/total numbers off the Quote Scanner's own tags, so
//     keep that script running. If no tags are on the page it tells you to
//     run the scanner first.
//
//  It ONLY reorders cards on screen. It never edits an RO or sends anything.
//  Personal script -- not in the team bundle.
// =====================================================================
(function () {
  'use strict';

  var PARTS_ORDER_BUCKET_IDS = ['3134', '3130'];

  function currentBucketId() {
    var m = location.pathname.match(/\/departments\/(\d+)/);
    return m ? m[1] : null;
  }

  // ---- styles ----
  var style = document.createElement('style');
  style.textContent =
    '#pot-bar{position:sticky;top:0;left:0;z-index:9999;background:#0d0d0d;border:2px solid #1e40af;' +
    'border-top:none;padding:8px 14px;display:inline-flex;align-items:center;gap:10px;' +
    "font-family:'Segoe UI',sans-serif;border-radius:0 0 8px 0;width:fit-content;}" +
    '#pot-btn{background:#2563eb;color:#fff;font-weight:700;font-size:13px;border:none;' +
    'border-radius:6px;padding:8px 16px;cursor:pointer;}' +
    '#pot-btn:hover{background:#1d4ed8;}' +
    '#pot-status{color:#9ca3af;font-size:12px;}';
  document.head.appendChild(style);

  // ---- read one card's rank facts off the page ----
  // card = the Quote Scanner's card element (#vehicle-info-bar / .info-bar)
  function readCard(card) {
    // assigned? same signal as Assign Watcher: a work-order-link with
    // ".not-assigned" or text "Not Dispatched" means NOT assigned.
    var link = card.querySelector('a.work-order-link');
    var notAssigned = true;
    if (link) {
      notAssigned = !!link.querySelector('.not-assigned') ||
                    /not\s*dispatched/i.test(link.textContent || '');
    }
    var assigned = !notAssigned;

    // quote tag printed by the Parts Order Quote Scanner
    var tag = card.querySelector('.pos-flag-tag');
    var hasTag = !!tag, green = false, done = 0, total = 0;
    if (tag) {
      green = tag.classList.contains('pos-green');
      var m = (tag.textContent || '').match(/\((\d+)\s*\/\s*(\d+)\)/);
      if (m) { done = parseInt(m[1], 10); total = parseInt(m[2], 10); }
    }
    var remaining = Math.max(0, total - done);
    return { card: card, assigned: assigned, hasTag: hasTag, green: green, total: total, remaining: remaining };
  }

  // lower sorts higher (nearer the top)
  function tierOf(f) {
    if (f.assigned) return 3;        // waiting on dealer email -> bottom
    if (f.hasTag && f.green) return 0;
    if (f.hasTag) return 1;          // red
    return 2;                        // no tag yet / nothing to order
  }

  function compare(a, b) {
    var ta = tierOf(a), tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (ta === 0) return a.total - b.total;                 // quoted: fewest parts first
    if (ta === 1) return (a.remaining - b.remaining) || (a.total - b.total);
    return 0;                                               // tiers 2 & 3: keep as-is
  }

  function allCards() {
    // Quote Scanner cards. #vehicle-info-bar id is reused per card; that's
    // fine for querySelectorAll. Fall back to .info-bar.
    var list = document.querySelectorAll('#vehicle-info-bar');
    if (!list.length) list = document.querySelectorAll('.info-bar');
    return Array.prototype.slice.call(list);
  }

  function sortNow(status) {
    var cards = allCards();
    if (!cards.length) { if (status) status.textContent = 'No cars found on this page.'; return; }

    var facts = cards.map(readCard);
    var anyTag = facts.some(function (f) { return f.hasTag; });
    if (!anyTag) {
      if (status) status.textContent = 'No quote tags yet -- let the Parts Order Quote Scanner finish first.';
      return;
    }

    // Group by parent container, sort within each, re-append in order.
    var groups = new Map();
    facts.forEach(function (f) {
      var p = f.card.parentElement;
      if (!p) return;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(f);
    });

    var moved = 0;
    groups.forEach(function (arr, parent) {
      arr.sort(compare);
      arr.forEach(function (f) { parent.appendChild(f.card); moved++; });
    });

    var quoted = facts.filter(function (f) { return !f.assigned && f.hasTag && f.green; }).length;
    var waiting = facts.filter(function (f) { return f.assigned; }).length;
    if (status) {
      status.textContent = 'Sorted ' + moved + ' cars -- ' + quoted + ' ready on top, ' +
        waiting + ' waiting on a name at the bottom.';
    }
  }

  // ---- button bar, only on the right buckets ----
  function ensureBar() {
    var onBucket = PARTS_ORDER_BUCKET_IDS.indexOf(currentBucketId()) !== -1;
    var bar = document.getElementById('pot-bar');
    if (onBucket && !bar) {
      bar = document.createElement('div');
      bar.id = 'pot-bar';
      var btn = document.createElement('button');
      btn.id = 'pot-btn';
      btn.textContent = '\u26A1 Sort: fastest first';
      var status = document.createElement('span');
      status.id = 'pot-status';
      bar.appendChild(btn);
      bar.appendChild(status);
      var main = document.querySelector('main.content') || document.body;
      main.insertBefore(bar, main.firstChild);
      btn.addEventListener('click', function () { sortNow(status); });
    } else if (!onBucket && bar) {
      bar.remove();
    }
  }

  setTimeout(function () {
    ensureBar();
    setInterval(ensureBar, 2000);
  }, 1200);
})();
