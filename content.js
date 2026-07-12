// =============================================
// Bing Maps Live Scraper — Content Script
// MutationObserver-driven, non-stop monitoring
// =============================================
(function () {
  'use strict';

  let monitoring   = false;
  let observer     = null;
  let urlWatcher   = null;
  let pollTimer    = null;
  let scrollTimer  = null;
  let processedIds = new Set();
  let collected    = 0;
  let currentLimit = 0;
  let currentOpts  = {};
  let debounceTimer = null;
  let lastUrl       = location.href;

  // ─── Message listener ──────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'startScrape' || msg.action === 'startMonitor') {
      currentLimit = (msg.limit != null) ? msg.limit : 0;  // 0 = unlimited
      currentOpts  = msg.options || {};
      startMonitoring();
      sendResponse({ ok: true });
    }
    if (msg.action === 'stopScrape' || msg.action === 'stopMonitor') {
      stopMonitoring();
      sendResponse({ ok: true });
    }
    if (msg.action === 'ping') {
      sendResponse({ ok: true, ready: true, monitoring });
    }
  });

  // ─── Start monitoring ──────────────────────────────────────────────────────
  function startMonitoring() {
    if (monitoring) stopMonitoring(); // clean restart
    monitoring   = true;
    collected    = 0;
    processedIds = new Set();
    lastUrl      = location.href;

    showBadge();
    updateBadge(0, 0, 'Waiting for results...');
    sendProgress(0, 0, [], 'running', 'Monitoring started...');

    waitForPanel(15000).then(panel => {
      if (!panel) {
        updateBadge(0, 0, 'No results panel found');
        sendProgress(0, 0, [], 'error', 'Results panel not found. Try searching on Bing Maps first.');
        return;
      }

      // Initial extraction
      runExtraction();

      // ── Find the stable parent that survives map drags ──
      // .b_lstcards gets replaced when user drags the map, so we observe
      // a higher-level parent that stays in the DOM across all interactions.
      const stableParent = document.getElementById('contentPane')
        || document.getElementById('localSearchContent')
        || document.getElementById('appShellRoot')
        || panel.parentElement
        || panel;

      // ── MutationObserver on the STABLE parent ──
      // This fires on: map drag, scroll, new search, result updates
      observer = new MutationObserver(() => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          if (!monitoring) return;
          runExtraction();
        }, 500);
      });
      observer.observe(stableParent, { childList: true, subtree: true });

      // ── Backup polling: extra safety net ──
      // Runs every 1.5s to catch anything the observer might miss
      pollTimer = setInterval(() => {
        if (!monitoring) return;
        runExtraction();
      }, 1500);

      // Watch for URL changes (new search term entered by user)
      urlWatcher = setInterval(() => watchUrl(), 800);

      // ── Auto-scroll the list periodically to load all lazy results ──
      scrollTimer = setInterval(() => {
        if (!monitoring) return;
        const freshPanel = findResultsPanel();
        if (freshPanel) autoScrollList(freshPanel);
      }, 3000);
    });
  }

  // ─── Stop monitoring ──────────────────────────────────────────────────────
  function stopMonitoring() {
    monitoring = false;
    if (observer)    { observer.disconnect();    observer = null; }
    if (urlWatcher)  { clearInterval(urlWatcher); urlWatcher = null; }
    if (pollTimer)   { clearInterval(pollTimer);   pollTimer = null; }
    if (scrollTimer) { clearInterval(scrollTimer);  scrollTimer = null; }
    clearTimeout(debounceTimer);
    removeBadge();
    sendProgress(collected, collected, [], 'stopped', `Stopped. Collected ${collected} leads.`);
  }

  // ─── URL change watcher (new search = new keyword typed) ─────────────────
  function watchUrl() {
    if (!monitoring) return;
    const cur = location.href;
    if (cur !== lastUrl) {
      lastUrl = cur;
      // Don't reset processedIds — keep dedup across searches
      updateBadge(collected, 0, 'New search detected...');
      // Give Bing a moment to render, then extract
      setTimeout(() => runExtraction(), 1500);
    }
  }

  // ─── Core extraction run ──────────────────────────────────────────────────
  function runExtraction() {
    if (!monitoring) return;

    // Always find the panel fresh — it may have been replaced by Bing
    const panel = findResultsPanel();
    if (!panel) return; // panel not rendered yet, will retry on next poll/observer tick

    const allCards = getResultCards(panel);
    const total    = allCards.length;
    const newLeads = [];

    allCards.forEach(card => {
      const cid = getCardId(card);
      if (!cid || processedIds.has(cid)) return;
      processedIds.add(cid);

      const lead = extractCard(card, currentOpts);
      if (lead && lead.name && lead.name.length > 1) {
        collected++;
        newLeads.push(lead);
      }
    });

    if (newLeads.length > 0) {
      updateBadge(collected, total, `+${newLeads.length} new — drag map for more`);
      sendProgress(collected, total, newLeads, 'running',
        `${collected} / ${total} extracted — drag map for more`);
    } else {
      // Always update with current total (it may have changed on map drag even if no new leads)
      updateBadge(collected, total, collected > 0 ? 'Drag map or scroll for more' : 'Move map or scroll results...');
    }

    // Auto-scroll the list to trigger lazy-loading of more results
    autoScrollList(panel);

    // Check limit — ONLY stop if a limit was explicitly set (limit > 0)
    // When limit is 0 (monitor mode), this runs infinitely until user clicks Stop
    if (currentLimit > 0 && collected >= currentLimit) {
      stopMonitoring();
      sendProgress(collected, total, [], 'done', `Limit reached: ${collected} leads collected.`);
    }
  }

  // ─── Auto-scroll the results list to trigger lazy loading ─────────────────
  function autoScrollList(panel) {
    // Find the scrollable container — it's the element that has overflow scroll/auto
    const scrollable = findScrollableContainer(panel);
    if (!scrollable) return;

    // Smooth scroll to the bottom to load more results
    const maxScroll = scrollable.scrollHeight - scrollable.clientHeight;
    if (maxScroll > 0 && scrollable.scrollTop < maxScroll - 50) {
      scrollable.scrollTo({
        top: maxScroll,
        behavior: 'smooth'
      });
    }
  }

  function findScrollableContainer(panel) {
    // Walk up from the panel to find the scrollable ancestor
    let el = panel;
    while (el && el !== document.body) {
      const st = getComputedStyle(el);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight + 20) {
        return el;
      }
      el = el.parentElement;
    }
    // Also check the panel itself
    if (panel.scrollHeight > panel.clientHeight + 20) return panel;
    // Try known containers
    const known = document.querySelector('#contentPane, #localSearchContent, .b_lstcards');
    if (known && known.scrollHeight > known.clientHeight + 20) return known;
    return null;
  }

  // ─── Find the left results panel ─────────────────────────────────────────
  function waitForPanel(timeout) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        const p = findResultsPanel();
        if (p) { resolve(p); return; }
        if (Date.now() - start > timeout) { resolve(null); return; }
        setTimeout(check, 500);
      };
      check();
    });
  }

  function findResultsPanel() {
    // ── Primary: Bing Maps specific selectors (most reliable) ──
    // .b_lstcards is the scrollable listing container
    const lstCards = document.querySelector('.b_lstcards');
    if (lstCards && lstCards.querySelectorAll('.b_maglistcard, [data-entity]').length > 0) {
      return lstCards;
    }

    // The OL inside .b_lstcards
    const splitCont = document.querySelector('ol.b_split_cards_cont');
    if (splitCont && splitCont.children.length > 0) {
      return splitCont.closest('.b_lstcards') || splitCont;
    }

    // ── Fallback: generic selectors ──
    const fallbackSelectors = [
      '#b_results',
      '.b_resultsList',
      '[class*="listings-container"]',
      '[class*="sidePanel"]',
    ];
    for (const sel of fallbackSelectors) {
      try {
        const el = document.querySelector(sel);
        if (el && el.querySelectorAll('a, h2, h3').length > 2) return el;
      } catch (_) {}
    }

    // ── Last resort: find any scrollable left-side panel ──
    return findScrollableLeftPanel();
  }

  function findScrollableLeftPanel() {
    let best = null, bestScore = 0;
    document.querySelectorAll('div, section, ul, ol').forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.left > window.innerWidth * 0.55) return;
      if (rect.width < 80 || rect.height < 150) return;
      const st = getComputedStyle(el);
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll') return;
      if (el.scrollHeight <= el.clientHeight + 30) return;
      const score = el.querySelectorAll('a').length + el.querySelectorAll('h2,h3,h4,strong').length * 2;
      if (score > bestScore) { bestScore = score; best = el; }
    });
    return best;
  }

  // ─── Get result cards ────────────────────────────────────────────────────
  function getResultCards(panel) {
    // ── Primary: Bing Maps maglistcard elements (contain data-entity JSON) ──
    const magCards = panel.querySelectorAll('.b_maglistcard[data-entity]');
    if (magCards.length >= 1) return Array.from(magCards);

    // ── Secondary: listing items (li elements wrapping each card) ──
    const listItems = panel.querySelectorAll('li[class*="listingItem"]');
    if (listItems.length >= 1) return Array.from(listItems);

    // ── Tertiary: split cards ──
    const splitCards = panel.querySelectorAll('.b_split_card');
    if (splitCards.length >= 1) return Array.from(splitCards);

    // ── Fallback: generic heuristic ──
    return findBusinessCards(panel);
  }

  function findBusinessCards(panel) {
    const out = [];
    panel.querySelectorAll('div[class], li[class], article').forEach(el => {
      const hasName = el.querySelector('h2, h3, h4, strong, b, [class*="title"], [class*="name"]');
      if (!hasName) return;
      const t = el.textContent.trim();
      if (t.length < 15 || t.length > 1200) return;
      if (el.querySelectorAll('h2, h3, h4').length > 1) return;
      out.push(el);
    });
    return out;
  }

  function getCardId(card) {
    // Prefer data-entity-id or the data-n attribute for deduplication
    const entityId = card.getAttribute('data-entity-id') || card.id;
    if (entityId) return entityId;

    const nameEl = card.querySelector('h3, h2, h4, strong, b, [class*="title"]');
    const name   = (nameEl?.textContent || '').trim();
    if (!name) return null;
    return name.toLowerCase().replace(/\s+/g, '');
  }

  // ─── Extract structured data from a card ─────────────────────────────────
  function extractCard(card, opts) {
    const lead = { id: genId() };

    // ═══════════════════════════════════════════════════════════════
    // PRIMARY METHOD: Parse the data-entity JSON attribute
    // This contains ALL structured data from Bing Maps
    // ═══════════════════════════════════════════════════════════════
    const magCard = card.classList.contains('b_maglistcard')
      ? card
      : card.querySelector('.b_maglistcard[data-entity]');

    if (magCard) {
      const entityStr = magCard.getAttribute('data-entity');
      if (entityStr) {
        try {
          const entity = JSON.parse(entityStr);
          const e = entity.entity || {};

          lead.name = e.title || magCard.getAttribute('data-n') || '';
          if (!lead.name || lead.name.length < 2) return null;

          if (opts.address !== false) {
            lead.address = e.address || '';
          }
          if (opts.phone !== false) {
            lead.phone = e.phone || '';
          }
          if (opts.website !== false) {
            lead.website = e.website || '';
          }
          if (opts.category !== false) {
            lead.category = e.primaryCategoryName || e.primaryStyleCategory || '';
          }

          // Extract rating from the visible DOM text (more accurate than infoboxHtml)
          if (opts.rating !== false) {
            const li = magCard.closest('li') || magCard.parentElement;
            if (li) {
              const text = li.textContent || '';
              const ratingMatch = text.match(/([\d.]+)\/5/);
              const votesMatch = text.match(/\((\d[\d,]*)\s*(?:votes?|reviews?)\)/i);
              if (ratingMatch) lead.rating = ratingMatch[1];
              if (votesMatch) lead.reviews = votesMatch[1].replace(/,/g, '');
            }
            // Fallback: parse from infoboxHtml
            if (!lead.rating && e.infoboxHtml) {
              const ibMatch = e.infoboxHtml.match(/Star Rating:\s*([\d.]+)\s*out of\s*(\d+)/);
              if (ibMatch) lead.rating = ibMatch[1];
            }
          }

          // Extract hours from visible DOM text
          if (opts.hours !== false) {
            const li = magCard.closest('li') || magCard.parentElement;
            if (li) {
              const hoursEl = li.querySelector('.e_green, .e_orange, .b_positive, .b_warning');
              if (hoursEl) {
                lead.hours = hoursEl.textContent.trim();
              }
            }
          }

          // Price level
          const li = magCard.closest('li') || magCard.parentElement;
          if (li) {
            const spans = li.querySelectorAll('span');
            spans.forEach(s => {
              const t = s.textContent.trim();
              if (/^[₹$€£¥]{1,4}$/.test(t)) {
                lead.priceLevel = t;
              }
            });
          }

          return lead;

        } catch (parseErr) {
          // JSON parse failed — fall through to DOM-based extraction
        }
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // FALLBACK METHOD: DOM-based text extraction
    // Used when data-entity isn't available
    // ═══════════════════════════════════════════════════════════════
    const nameEl = card.querySelector('h3, h2, h4, [class*="title"], [class*="name"], strong, b');
    lead.name = clean(nameEl?.textContent) || '';
    if (!lead.name || lead.name.length < 2) return null;

    const blocks = textBlocks(card);

    // Phone
    if (opts.phone !== false) {
      const tel = card.querySelector('a[href^="tel:"]');
      const phoneSpan = card.querySelector('span.nowrap');
      lead.phone = tel
        ? tel.href.replace('tel:', '').replace(/%20/g, ' ').trim()
        : phoneSpan
          ? phoneSpan.textContent.trim()
          : (blocks.find(isPhone) || '');
    }

    // Address
    if (opts.address !== false) {
      const addrEl = card.querySelector('.b_factrow, [itemprop="address"], [class*="address"], [class*="addr"], [class*="location"]');
      lead.address = addrEl
        ? clean(addrEl.textContent)
        : (blocks.find(t => t.includes(',') && t.length > 8 && t.length < 130 && !isPhone(t) && !isRating(t)) || '');
    }

    // Rating & reviews
    if (opts.rating !== false) {
      const rBlock = blocks.find(isRating);
      if (rBlock) {
        const rm  = rBlock.match(/([\d.]+)\s*[\/\-]\s*5/);
        const rev = rBlock.match(/\((\d[\d,]*)\s*(?:votes?|reviews?)\)/i) || rBlock.match(/\((\d[\d,]*)\)/);
        if (rm)  lead.rating  = rm[1];
        if (rev) lead.reviews = rev[1].replace(/,/g, '');
      }
      if (!lead.rating) {
        const starEl = card.querySelector('[aria-label*="star"], [aria-label*="rating"], [class*="stars"]');
        if (starEl) {
          const m = (starEl.getAttribute('aria-label') || '').match(/([\d.]+)/);
          if (m) lead.rating = m[1];
        }
      }
    }

    // Category
    if (opts.category !== false) {
      const catEl = card.querySelector('[class*="categ"], [class*="type"], [class*="genre"]');
      if (catEl) lead.category = clean(catEl.textContent);
    }

    // Hours
    if (opts.hours !== false) {
      const hoursEl = card.querySelector('.e_green, .e_orange, .b_positive, .b_warning');
      lead.hours = hoursEl
        ? hoursEl.textContent.trim()
        : (blocks.find(t => /open|close|tomorrow|today|\d{1,2}:\d{2}|AM|PM/i.test(t) && t.length < 80) || '');
    }

    // Website
    if (opts.website !== false) {
      for (const a of card.querySelectorAll('a[href]')) {
        const h = a.href || '';
        if (h.startsWith('http') && !h.includes('bing.com') && !h.includes('microsoft.com') && h.match(/\.[a-z]{2,6}/)) {
          lead.website = h; break;
        }
      }
    }

    // Price level (₹, $, €)
    const price = blocks.find(t => /^[₹$€£¥]{1,4}$/.test(t.trim()));
    if (price) lead.priceLevel = price.trim();

    return lead;
  }

  // ─── Text helpers ─────────────────────────────────────────────────────────
  function textBlocks(el) {
    const out = [], seen = new Set();
    const walk = n => {
      if (n.nodeType === 3) {
        const t = n.textContent.trim();
        if (t.length > 1 && !seen.has(t)) { seen.add(t); out.push(t); }
      } else if (n.nodeType === 1 && !['SCRIPT','STYLE','SVG','IMG'].includes(n.tagName)) {
        n.childNodes.forEach(walk);
      }
    };
    walk(el);
    return out;
  }

  function isPhone(t) {
    return /^[\+\d][\d\s\(\)\-\.]{5,18}\d$/.test(t) && t.replace(/\D/g,'').length >= 7 && t.replace(/\D/g,'').length <= 15;
  }
  function isRating(t) { return /\d+\.?\d*\s*[\/\-]\s*5/i.test(t) || /\d+\.?\d*\s*stars?/i.test(t); }
  function clean(t)    { return (t || '').replace(/\s+/g,' ').trim(); }
  function genId()     { return Math.random().toString(36).slice(2,9) + Date.now().toString(36); }

  // ─── Send progress to background ─────────────────────────────────────────
  function sendProgress(coll, total, newLeads, status, message) {
    try {
      chrome.runtime.sendMessage({
        action: 'scrapeProgress', collected: coll, total, newLeads, status,
        message: message || `Collected ${coll} / ${total}`
      });
    } catch (_) {}
  }

  // ═══════════════════════════════════════════════════════════════════
  // FLOATING PAGE BADGE
  // ═══════════════════════════════════════════════════════════════════
  function showBadge() {
    removeBadge();

    // Inject keyframe animation into page
    if (!document.getElementById('__mle_style__')) {
      const style = document.createElement('style');
      style.id = '__mle_style__';
      style.textContent = `
        @keyframes __mle_pulse__ {
          0%   { box-shadow: 0 0 0 0   rgba(0,180,216,0.8); }
          70%  { box-shadow: 0 0 0 7px rgba(0,180,216,0); }
          100% { box-shadow: 0 0 0 0   rgba(0,180,216,0); }
        }
        @keyframes __mle_fade_in__ {
          from { opacity:0; transform: translateY(10px); }
          to   { opacity:1; transform: translateY(0); }
        }
        #__mle_badge__ * { box-sizing: border-box !important; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important; }
        #__mle_badge__ button:hover { background: rgba(248,81,73,0.3) !important; }
      `;
      (document.head || document.documentElement).appendChild(style);
    }

    const badge = document.createElement('div');
    badge.id = '__mle_badge__';

    // Inline all styles so nothing bleeds from Bing Maps CSS
    Object.assign(badge.style, {
      position: 'fixed',
      bottom: '88px',
      left: '16px',
      zIndex: '2147483647',
      background: 'rgba(10, 20, 30, 0.96)',
      border: '1.5px solid #00b4d8',
      borderRadius: '12px',
      padding: '10px 14px 10px 12px',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      minWidth: '200px',
      maxWidth: '240px',
      boxShadow: '0 8px 32px rgba(0,0,0,0.5), 0 0 0 1px rgba(0,180,216,0.15)',
      animation: '__mle_fade_in__ 0.3s ease',
      cursor: 'default',
      userSelect: 'none',
    });

    badge.innerHTML = `
      <div id="__mle_dot__" style="
        width:10px; height:10px; border-radius:50%; flex-shrink:0;
        background:#00b4d8;
        animation: __mle_pulse__ 1.2s ease infinite;
      "></div>
      <div style="flex:1; min-width:0; overflow:hidden;">
        <div style="font-size:9px; color:#00b4d8; font-weight:700; text-transform:uppercase; letter-spacing:0.8px; line-height:1; margin-bottom:3px;">
          NexbotX Leads Generator
        </div>
        <div style="display:flex; align-items:baseline; gap:3px; line-height:1;">
          <span id="__mle_num__" style="font-size:22px; font-weight:800; color:#ffffff; line-height:1; transition:all 0.15s;">0</span>
          <span style="font-size:14px; color:#3d4d5a; font-weight:300;">/</span>
          <span id="__mle_total__" style="font-size:16px; font-weight:600; color:#4a7fa0; line-height:1; transition:all 0.15s;">0</span>
          <span style="font-size:9px; color:#6e7681; margin-left:2px;">leads</span>
        </div>
        <div style="width:100%; height:3px; background:#21262d; border-radius:2px; margin-top:4px; overflow:hidden;">
          <div id="__mle_bar__" style="height:100%; background:linear-gradient(90deg,#00b4d8,#0077b6); border-radius:2px; width:0%; transition:width 0.4s ease;"></div>
        </div>
        <div id="__mle_sub__" style="font-size:10px; color:#4a7fa0; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          Scanning...
        </div>
      </div>
      <button id="__mle_stop_btn__" style="
        background: rgba(248,81,73,0.15);
        border: 1px solid rgba(248,81,73,0.45);
        border-radius:6px;
        color:#f85149;
        font-size:10px; font-weight:700;
        padding: 5px 8px;
        cursor:pointer;
        white-space:nowrap;
        transition: background 0.15s;
        line-height:1.2;
        flex-shrink:0;
      ">■&nbsp;Stop</button>
    `;

    (document.body || document.documentElement).appendChild(badge);

    document.getElementById('__mle_stop_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      stopMonitoring();
      try { chrome.runtime.sendMessage({ action: 'userStoppedFromPage' }); } catch (_) {}
    });
  }

  function updateBadge(count, total, subText) {
    const numEl   = document.getElementById('__mle_num__');
    const totalEl = document.getElementById('__mle_total__');
    const barEl   = document.getElementById('__mle_bar__');
    const subEl   = document.getElementById('__mle_sub__');
    const dot     = document.getElementById('__mle_dot__');

    if (numEl) {
      if (numEl.textContent !== String(count)) {
        numEl.style.transform = 'scale(1.3)';
        numEl.style.color = '#00b4d8';
        numEl.textContent = count;
        setTimeout(() => {
          if (numEl) { numEl.style.transform = 'scale(1)'; numEl.style.color = '#ffffff'; }
        }, 200);
      }
    }
    if (totalEl && total != null) {
      totalEl.textContent = total;
    }
    if (barEl && total > 0) {
      const pct = Math.min(100, Math.round((count / total) * 100));
      barEl.style.width = pct + '%';
    }
    if (subEl && subText) subEl.textContent = subText;
    if (dot) dot.style.background = monitoring ? '#00b4d8' : '#3fb950';
  }

  function removeBadge() {
    const b = document.getElementById('__mle_badge__');
    const s = document.getElementById('__mle_style__');
    if (b) b.remove();
    if (s) s.remove();
  }

})();
