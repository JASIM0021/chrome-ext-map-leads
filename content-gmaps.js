// =============================================
// Google Maps Live Scraper — Content Script
// Click-to-expand strategy: clicks each listing
// to extract phone, website, etc. from detail panel
// =============================================
(function () {
  'use strict';

  let monitoring = false;
  let observer = null;
  let urlWatcher = null;
  let pollTimer = null;
  let scrollTimer = null;
  let healthTimer = null;       // heartbeat: re-attaches observer if DOM replaced
  let observedNode = null;      // the DOM node currently being observed
  let processedIds = new Set();
  let collected = 0;
  let currentLimit = 0;
  let currentOpts = {};
  let debounceTimer = null;
  let lastUrl = location.href;
  let detailQueue = [];         // Cards waiting for detail extraction
  let isProcessingDetail = false;
  let savedSearchUrl = '';      // URL to return to after detail extraction

  // ─── Message listener ──────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'startScrape' || msg.action === 'startMonitor') {
      currentLimit = (msg.limit != null) ? msg.limit : 0;
      currentOpts = msg.options || {};
      startMonitoring();
      sendResponse({ ok: true });
    }
    if (msg.action === 'stopScrape' || msg.action === 'stopMonitor') {
      stopMonitoring();
      sendResponse({ ok: true });
    }
    if (msg.action === 'ping') {
      sendResponse({ ok: true, ready: true, monitoring, platform: 'gmaps' });
    }
  });

  // ─── Start monitoring ──────────────────────────────────────────────────────
  function startMonitoring() {
    if (monitoring) stopMonitoring();
    monitoring = true;
    collected = 0;
    processedIds = new Set();
    detailQueue = [];
    isProcessingDetail = false;
    lastUrl = location.href;
    savedSearchUrl = location.href;

    showBadge();
    updateBadge(0, 0, 'Waiting for results...');
    sendProgress(0, 0, [], 'running', 'Monitoring started...');

    waitForPanel(15000).then(panel => {
      if (!panel) {
        updateBadge(0, 0, 'No results panel found');
        sendProgress(0, 0, [], 'error', 'Results panel not found. Try searching on Google Maps first.');
        return;
      }

      // Initial extraction
      runExtraction();

      // Attach observer to stable parent
      attachObserver(panel);

      // Backup polling
      pollTimer = setInterval(() => {
        if (!monitoring || isProcessingDetail) return;
        runExtraction();
      }, 3000);

      // URL watcher
      urlWatcher = setInterval(() => watchUrl(), 800);

      // Auto-scroll
      scrollTimer = setInterval(() => {
        if (!monitoring || isProcessingDetail) return;
        const freshPanel = findResultsPanel();
        if (freshPanel) autoScrollList(freshPanel);
      }, 3500);

      // ── Health-check: detect when Google Maps replaces the observed DOM node ──
      // This is the #1 cause of scraping stopping: the panel gets fully replaced
      // (e.g. after clicking a card and coming back) and the observer silently dies.
      healthTimer = setInterval(() => {
        if (!monitoring || isProcessingDetail) return;
        // If our observed node is no longer in the document, re-attach
        if (observedNode && !document.body.contains(observedNode)) {
          console.log('[GMaps] Observed node removed from DOM — reconnecting observer...');
          const freshPanel = findResultsPanel();
          if (freshPanel) {
            attachObserver(freshPanel);
            runExtraction(); // pick up new cards
          }
        } else if (!observedNode) {
          // Observer was never attached (edge case) — try now
          const freshPanel = findResultsPanel();
          if (freshPanel) attachObserver(freshPanel);
        }
      }, 2000);
    });
  }

  // ─── Stop monitoring ──────────────────────────────────────────────────────
  function stopMonitoring() {
    monitoring = false;
    isProcessingDetail = false;
    detailQueue = [];
    if (observer)     { observer.disconnect();     observer = null; }
    if (urlWatcher)   { clearInterval(urlWatcher);  urlWatcher = null; }
    if (pollTimer)    { clearInterval(pollTimer);   pollTimer = null; }
    if (scrollTimer)  { clearInterval(scrollTimer); scrollTimer = null; }
    if (healthTimer)  { clearInterval(healthTimer); healthTimer = null; }
    observedNode = null;
    clearTimeout(debounceTimer);
    removeBadge();
    sendProgress(collected, collected, [], 'stopped', `Stopped. Collected ${collected} leads.`);
  }

  // ─── Attach (or re-attach) MutationObserver to the results panel ──────────
  function attachObserver(panel) {
    if (observer) observer.disconnect();
    const target = document.querySelector('#content-container')
      || document.querySelector('[role="main"]')
      || panel.parentElement
      || panel;
    observedNode = target;
    observer = new MutationObserver(() => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!monitoring || isProcessingDetail) return;
        runExtraction();
      }, 600);
    });
    observer.observe(target, { childList: true, subtree: true });
  }

  // ─── URL change watcher ─────────────────────────────────────────
  function watchUrl() {
    if (!monitoring) return;
    const cur = location.href;
    if (cur !== lastUrl && !isProcessingDetail) {
      lastUrl = cur;
      savedSearchUrl = cur;
      updateBadge(collected, 0, 'New search detected...');
      setTimeout(() => runExtraction(), 2000);
    }
  }

  // ─── Core extraction run ──────────────────────────────────────────────────
  function runExtraction() {
    if (!monitoring || isProcessingDetail) return;

    const panel = findResultsPanel();
    if (!panel) return;

    const allCards = getResultCards(panel);
    const total = allCards.length;
    const newCards = [];

    allCards.forEach(card => {
      const cid = getCardId(card);
      if (!cid || processedIds.has(cid)) return;
      processedIds.add(cid);
      newCards.push({ card, cid });
    });

    if (newCards.length > 0) {
      // Extract basic info from list view, then queue for detail extraction
      const newLeads = [];
      newCards.forEach(({ card, cid }) => {
        const lead = extractCardBasic(card, currentOpts);
        if (lead && lead.name && lead.name.length > 1) {
          lead._cid = cid;
          // Get the link for detail navigation
          const link = card.querySelector('a.hfpxzc');
          if (link) lead._detailHref = link.href;
          newLeads.push(lead);
        }
      });

      if (newLeads.length > 0) {
        // Queue leads for detail extraction
        detailQueue.push(...newLeads);
        updateBadge(collected, total, `Found ${newLeads.length} new — extracting details...`);
        // Start the detail extraction process
        processDetailQueue();
      }
    } else {
      updateBadge(collected, total, collected > 0 ? 'Scroll list or drag map for more' : 'Move map or scroll results...');
    }

    // Auto-scroll
    autoScrollList(panel);

    // Check limit
    if (currentLimit > 0 && collected >= currentLimit) {
      stopMonitoring();
      sendProgress(collected, total, [], 'done', `Limit reached: ${collected} leads collected.`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // DETAIL EXTRACTION: Click each card, extract from detail panel
  // Uses URL-based detection for reliable navigation
  // ═══════════════════════════════════════════════════════════════════

  async function processDetailQueue() {
    if (isProcessingDetail || detailQueue.length === 0) return;
    isProcessingDetail = true;

    // Save the search URL — this is our lifeline to get back
    savedSearchUrl = location.href;

    // Make sure we're on search results before starting
    if (!location.href.includes('/search/')) {
      await navigateToUrl(savedSearchUrl);
    }

    while (detailQueue.length > 0 && monitoring) {
      const lead = detailQueue.shift();

      updateBadge(collected, collected + detailQueue.length + 1,
        `Extracting: ${lead.name.slice(0, 25)}...`);

      try {
        const detailData = await extractFromDetailPanel(lead);
        Object.assign(lead, detailData);
      } catch (err) {
        console.warn('[GMaps] Detail extraction failed for', lead.name, err.message);
        await goBackToResults();
      }

      // Clean up internal properties
      delete lead._cid;
      delete lead._detailHref;

      collected++;

      sendProgress(collected, collected + detailQueue.length, [lead], 'running',
        `${collected} extracted — ${detailQueue.length} in queue`);

      // Wait for the results panel to reappear before processing next item.
      // Google Maps replaces DOM after back-navigation, which kills the observer
      // — re-attaching here keeps scraping alive.
      if (detailQueue.length > 0 && monitoring) {
        const panelBack = await waitForPanel(6000);
        if (panelBack) attachObserver(panelBack);
        await sleep(300);
      }
    }

    isProcessingDetail = false;

    // Re-attach observer after queue finishes — DOM may have been replaced
    const finalPanel = findResultsPanel();
    if (finalPanel) attachObserver(finalPanel);
  }

  async function extractFromDetailPanel(lead) {
    const result = {};
    if (!lead._detailHref) return result;

    // ── Step 1: Record URL before clicking ──
    const urlBeforeClick = location.href;

    // ── Step 2: Find and click the correct card link ──
    const link = findLinkByName(lead.name) || findLinkByHref(lead._detailHref);

    if (link) {
      link.click();
    } else {
      return result; // Can't find the card — skip
    }

    // ── Step 3: Wait for URL to change to /place/ (proves we navigated) ──
    const urlChanged = await waitForUrlChange(urlBeforeClick, 6000);

    if (!urlChanged) {
      // Click didn't navigate — skip this card
      return result;
    }

    // ── Step 4: Wait for detail data to appear ──
    await waitForDetailData(5000);

    // Small extra wait to let all detail elements render
    await sleep(400);

    // ── Step 5: Extract data ──

    // Phone: button[data-item-id^="phone:tel:"]
    const phoneBtn = document.querySelector('button[data-item-id^="phone:tel:"]');
    if (phoneBtn) {
      const phoneLabel = phoneBtn.getAttribute('aria-label') || '';
      const phoneMatch = phoneLabel.match(/Phone:\s*(.+?)(?:\s*$)/i);
      result.phone = phoneMatch ? phoneMatch[1].trim() : phoneBtn.textContent.trim();
    }

    // Website: a[data-item-id="authority"]
    const websiteLink = document.querySelector('a[data-item-id="authority"]');
    if (websiteLink) {
      result.website = websiteLink.href || '';
    }

    // Full Address: button[data-item-id="address"]
    const addressBtn = document.querySelector('button[data-item-id="address"]');
    if (addressBtn) {
      const addrLabel = addressBtn.getAttribute('aria-label') || '';
      const addrMatch = addrLabel.match(/Address:\s*(.+?)(?:\s*$)/i);
      result.address = addrMatch ? addrMatch[1].trim() : addressBtn.textContent.trim();
    }

    // Hours from detail
    const hoursRows = document.querySelectorAll('[aria-label*="Copy open hours"]');
    if (hoursRows.length > 0) {
      const today = new Date().toLocaleDateString('en-US', { weekday: 'long' });
      for (const row of hoursRows) {
        const label = row.getAttribute('aria-label') || '';
        if (label.toLowerCase().includes(today.toLowerCase())) {
          const hMatch = label.match(/,\s*(.+?)(?:,\s*Copy|$)/i);
          if (hMatch) result.hours = `${today}: ${hMatch[1].trim()}`;
          break;
        }
      }
      if (!result.hours) {
        const statusEl = document.querySelector('[data-item-id="oh"] .fontBodyMedium span');
        if (statusEl) result.hours = statusEl.textContent.trim();
      }
    }

    // ── Step 6: Go back to search results ──
    await goBackToResults();

    return result;
  }

  // ─── Wait for URL to change from the given old URL ────────────────────────
  function waitForUrlChange(oldUrl, timeout) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        if (location.href !== oldUrl) { resolve(true); return; }
        if (Date.now() - start > timeout) { resolve(false); return; }
        setTimeout(check, 200);
      };
      setTimeout(check, 300); // initial delay for click to register
    });
  }

  // ─── Wait for detail data elements to appear ──────────────────────────────
  function waitForDetailData(timeout) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        const hasPhone = document.querySelector('button[data-item-id^="phone:"]');
        const hasAddr = document.querySelector('button[data-item-id="address"]');
        const hasAuth = document.querySelector('a[data-item-id="authority"]');
        if (hasPhone || hasAddr || hasAuth) { resolve(true); return; }
        if (Date.now() - start > timeout) { resolve(false); return; }
        setTimeout(check, 300);
      };
      check();
    });
  }

  // ─── Find card link by business name ──────────────────────────────────────
  function findLinkByName(name) {
    if (!name) return null;
    const links = document.querySelectorAll('a.hfpxzc');
    // Exact match first
    for (const link of links) {
      const label = link.getAttribute('aria-label') || '';
      if (label === name) return link;
    }
    // Fuzzy match (partial)
    const lowerName = name.toLowerCase();
    for (const link of links) {
      const label = (link.getAttribute('aria-label') || '').toLowerCase();
      if (label.includes(lowerName) || lowerName.includes(label)) return link;
    }
    return null;
  }

  function findLinkByHref(href) {
    if (!href) return null;
    const links = document.querySelectorAll('a.hfpxzc');
    for (const link of links) {
      if (link.href === href) return link;
    }
    return null;
  }

  // ─── Back navigation: click UI Back button then wait for cards ───────────
  async function goBackToResults() {
    // Method 1: Click the Maps UI Back/Close button (true SPA navigation, no reload)
    const backBtn = document.querySelector(
      'button[aria-label="Back"], button[aria-label="Close"], ' +
      'button[aria-label="Back to results"], button[jsaction*="back"]'
    );
    if (backBtn) {
      backBtn.click();
      const ok = await waitForCards(5000);
      if (ok) return;
    }

    // Method 2: Browser history back
    window.history.back();
    await waitForCards(5000);
  }

  // ─── Wait until result cards appear in the DOM ─────────────────────────────
  function waitForCards(timeout) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        if (document.querySelectorAll('a.hfpxzc').length > 0) { resolve(true); return; }
        if (Date.now() - start > timeout) { resolve(false); return; }
        setTimeout(check, 300);
      };
      check();
    });
  }

  async function forceBackToSearch() {
    if (!savedSearchUrl || location.href.includes('/search/')) return;
    location.href = savedSearchUrl;
    await waitForSearchReady(10000);
    await sleep(800);
  }

  function waitForSearchReady(timeout) {
    return new Promise(resolve => {
      const start = Date.now();
      const check = () => {
        const onSearch = location.href.includes('/search/');
        const hasCards = document.querySelectorAll('a.hfpxzc').length > 0;
        if (onSearch && hasCards) { resolve(true); return; }
        if (Date.now() - start > timeout) { resolve(false); return; }
        setTimeout(check, 400);
      };
      setTimeout(check, 500);
    });
  }

  async function navigateToUrl(url) {
    location.href = url;
    await waitForSearchReady(10000);
    await sleep(800);
  }

  // ─── Auto-scroll the results list ─────────────────────────────────────────
  function autoScrollList(panel) {
    const scrollable = findScrollableParent(panel) || panel;
    if (!scrollable) return;

    const endMarker = scrollable.querySelector('span.HlvSq, p.fontBodyMedium');
    if (endMarker && /end of|no more|You've reached/i.test(endMarker.textContent)) {
      return;
    }

    const maxScroll = scrollable.scrollHeight - scrollable.clientHeight;
    if (maxScroll > 0 && scrollable.scrollTop < maxScroll - 50) {
      scrollable.scrollTo({
        top: scrollable.scrollTop + 600,
        behavior: 'smooth'
      });
    }
  }

  function findScrollableParent(el) {
    let current = el;
    while (current && current !== document.body) {
      const style = getComputedStyle(current);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        current.scrollHeight > current.clientHeight + 20) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  // ─── Find the results panel ───────────────────────────────────────────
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
    const feed = document.querySelector('div[role="feed"]');
    if (feed && feed.children.length > 0) return feed;

    const resultList = document.querySelector('.m6QErb.DxyBCb');
    if (resultList && resultList.children.length > 0) return resultList;

    const sectionResult = document.querySelector('div.m6QErb[aria-label]');
    if (sectionResult) return sectionResult;

    return null;
  }

  // ─── Get result cards ────────────────────────────────────────────────────
  function getResultCards(panel) {
    const links = panel.querySelectorAll('a.hfpxzc');
    if (links.length > 0) {
      return Array.from(links).map(link => {
        return link.closest('.Nv2PK') || link.closest('[jsaction]')?.parentElement || link.parentElement;
      }).filter(Boolean);
    }
    const cards = panel.querySelectorAll('div.Nv2PK');
    if (cards.length > 0) return Array.from(cards);
    return [];
  }

  function getCardId(card) {
    const link = card.querySelector('a.hfpxzc');
    if (link) {
      const href = link.getAttribute('href') || '';
      const placeMatch = href.match(/place\/([^/]+)/);
      if (placeMatch) return placeMatch[1];
      if (href) return href.replace(/[^a-zA-Z0-9]/g, '').slice(0, 60);
    }
    const nameEl = card.querySelector('.fontHeadlineSmall, .qBF1Pd');
    const name = (nameEl?.textContent || '').trim();
    if (!name) return null;
    return name.toLowerCase().replace(/\s+/g, '');
  }

  // ─── Extract BASIC data from list card (no click needed) ──────────────────
  function extractCardBasic(card, opts) {
    const lead = { id: genId(), source: 'google_maps' };

    // Business Name
    const nameEl = card.querySelector('.fontHeadlineSmall, .qBF1Pd');
    if (nameEl) {
      lead.name = clean(nameEl.textContent);
    } else {
      const link = card.querySelector('a.hfpxzc');
      if (link) lead.name = clean(link.getAttribute('aria-label') || '');
    }
    if (!lead.name || lead.name.length < 2) return null;

    // Rating & Reviews (visible in list)
    if (opts.rating !== false) {
      const ratingEl = card.querySelector('.MW4etd, span.MW4etd');
      if (ratingEl) lead.rating = clean(ratingEl.textContent);

      const reviewEl = card.querySelector('.UY7F9, span.UY7F9');
      if (reviewEl) {
        let r = clean(reviewEl.textContent).replace(/[()]/g, '').replace(/,/g, '').trim();
        if (r) lead.reviews = r;
      }
    }

    // Parse .W4Efsd info wrappers for category, hours, address
    const infoBlocks = card.querySelectorAll('.W4Efsd');
    const parsedInfo = [];
    infoBlocks.forEach(block => {
      const parts = [];
      block.querySelectorAll('span').forEach(span => {
        if (span.querySelector('span') && !span.classList.contains('MW4etd') && !span.classList.contains('UY7F9')) return;
        const t = span.textContent.trim();
        if (t && t !== '·' && t !== '⋅' && t.length > 0) parts.push(t);
      });
      if (parts.length === 0) {
        const t = clean(block.textContent);
        if (t) parts.push(t);
      }
      parsedInfo.push(parts);
    });

    // Category
    if (opts.category !== false) {
      for (const parts of parsedInfo) {
        for (const part of parts) {
          const t = part.trim();
          if (/^[\d.]+$/.test(t) || /^\([\d,]+\)$/.test(t) || /^[₹$€£¥·•⋅]+$/.test(t)) continue;
          if (/^(Open|Closed|Opens|Closes|Temporarily)/i.test(t)) continue;
          if (t === lead.name || t.length < 3 || t.length > 50) continue;
          if (/^[A-Z]/.test(t) && t.split(' ').length <= 5 && !/\d{2,}/.test(t) && !t.includes(',')) {
            lead.category = t;
            break;
          }
        }
        if (lead.category) break;
      }
    }

    // Hours from list view
    if (opts.hours !== false) {
      for (const parts of parsedInfo) {
        for (const part of parts) {
          const t = part.trim();
          if (/^(Open|Closed|Opens|Closes|Temporarily)/i.test(t) && t.length < 80) {
            lead.hours = t;
            break;
          }
        }
        if (lead.hours) break;
      }
    }

    // Price Level
    for (const parts of parsedInfo) {
      for (const part of parts) {
        const t = part.trim();
        if (/^[₹$€£¥]{1,4}$/.test(t)) { lead.priceLevel = t; break; }
      }
      if (lead.priceLevel) break;
    }

    // Google Maps URL
    const mainLink = card.querySelector('a.hfpxzc');
    if (mainLink && mainLink.href) lead.mapsUrl = mainLink.href;

    return lead;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────
  function clean(t) { return (t || '').replace(/\s+/g, ' ').trim(); }
  function genId() { return 'g' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36); }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ─── Send progress to background ─────────────────────────────────────────
  function sendProgress(coll, total, newLeads, status, message) {
    try {
      chrome.runtime.sendMessage({
        action: 'scrapeProgress', collected: coll, total, newLeads, status,
        message: message || `Collected ${coll} / ${total}`,
        platform: 'gmaps'
      });
    } catch (_) { }
  }

  // ═══════════════════════════════════════════════════════════════════
  // FLOATING PAGE BADGE
  // ═══════════════════════════════════════════════════════════════════
  function showBadge() {
    removeBadge();

    if (!document.getElementById('__mle_style__')) {
      const style = document.createElement('style');
      style.id = '__mle_style__';
      style.textContent = `
        @keyframes __mle_pulse__ {
          0%   { box-shadow: 0 0 0 0   rgba(234,67,53,0.8); }
          70%  { box-shadow: 0 0 0 7px rgba(234,67,53,0); }
          100% { box-shadow: 0 0 0 0   rgba(234,67,53,0); }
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

    Object.assign(badge.style, {
      position: 'fixed',
      bottom: '88px',
      left: '16px',
      zIndex: '2147483647',
      background: 'rgba(10, 20, 30, 0.96)',
      border: '1.5px solid #ea4335',
      borderRadius: '12px',
      padding: '10px 14px 10px 12px',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      minWidth: '200px',
      maxWidth: '260px',
      boxShadow: '0 8px 32px rgba(0,0,0,0.5), 0 0 0 1px rgba(234,67,53,0.15)',
      animation: '__mle_fade_in__ 0.3s ease',
      cursor: 'default',
      userSelect: 'none',
    });

    badge.innerHTML = `
      <div id="__mle_dot__" style="
        width:10px; height:10px; border-radius:50%; flex-shrink:0;
        background:#ea4335;
        animation: __mle_pulse__ 1.2s ease infinite;
      "></div>
      <div style="flex:1; min-width:0; overflow:hidden;">
        <div style="font-size:9px; color:#ea4335; font-weight:700; text-transform:uppercase; letter-spacing:0.8px; line-height:1; margin-bottom:3px;">
          Maps Leads Extractor
        </div>
        <div style="display:flex; align-items:baseline; gap:3px; line-height:1;">
          <span id="__mle_num__" style="font-size:22px; font-weight:800; color:#ffffff; line-height:1; transition:all 0.15s;">0</span>
          <span style="font-size:14px; color:#3d4d5a; font-weight:300;">/</span>
          <span id="__mle_total__" style="font-size:16px; font-weight:600; color:#4a7fa0; line-height:1; transition:all 0.15s;">0</span>
          <span style="font-size:9px; color:#6e7681; margin-left:2px;">leads</span>
        </div>
        <div style="width:100%; height:3px; background:#21262d; border-radius:2px; margin-top:4px; overflow:hidden;">
          <div id="__mle_bar__" style="height:100%; background:linear-gradient(90deg,#ea4335,#fbbc04); border-radius:2px; width:0%; transition:width 0.4s ease;"></div>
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
      try { chrome.runtime.sendMessage({ action: 'userStoppedFromPage' }); } catch (_) { }
    });
  }

  function updateBadge(count, total, subText) {
    const numEl = document.getElementById('__mle_num__');
    const totalEl = document.getElementById('__mle_total__');
    const barEl = document.getElementById('__mle_bar__');
    const subEl = document.getElementById('__mle_sub__');
    const dot = document.getElementById('__mle_dot__');

    if (numEl) {
      if (numEl.textContent !== String(count)) {
        numEl.style.transform = 'scale(1.3)';
        numEl.style.color = '#ea4335';
        numEl.textContent = count;
        setTimeout(() => {
          if (numEl) { numEl.style.transform = 'scale(1)'; numEl.style.color = '#ffffff'; }
        }, 200);
      }
    }
    if (totalEl && total != null) totalEl.textContent = total;
    if (barEl && total > 0) {
      const pct = Math.min(100, Math.round((count / total) * 100));
      barEl.style.width = pct + '%';
    }
    if (subEl && subText) subEl.textContent = subText;
    if (dot) dot.style.background = monitoring ? '#ea4335' : '#3fb950';
  }

  function removeBadge() {
    const b = document.getElementById('__mle_badge__');
    const s = document.getElementById('__mle_style__');
    if (b) b.remove();
    if (s) s.remove();
  }

})();
