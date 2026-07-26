// ============================================================
// Trustpilot Scraper — Content Script
// Extracts company profile leads from trustpilot.com/search
// ============================================================
(function () {
  'use strict';

  // ── State ────────────────────────────────────────────────
  let monitoring    = false;
  let processedUrls = new Set();
  let collected     = 0;
  let currentLimit  = 0;
  let pollTimer     = null;
  let scrollTimer   = null;

  // ── Message listener ─────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.action === 'startTrustpilot') {
      currentLimit = msg.limit || 0;
      startMonitoring();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.action === 'stopTrustpilot') {
      stopMonitoring();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.action === 'ping') {
      sendResponse({ ok: true, ready: true, platform: 'trustpilot' });
      return false;
    }
  });

  // ── Start ────────────────────────────────────────────────
  function startMonitoring() {
    if (monitoring) stopMonitoring();
    monitoring    = true;
    collected     = 0;
    processedUrls = new Set();

    showBadge();
    updateBadge(0, 0, 'Scanning Trustpilot…');
    sendProgress(0, 0, [], 'running', 'Starting Trustpilot scan…');

    setTimeout(() => runExtraction(), 1000);

    pollTimer   = setInterval(() => { if (!monitoring) return; runExtraction(); }, 2500);
    scrollTimer = setInterval(() => { if (!monitoring) return; autoScroll(); }, 4000);
  }

  // ── Stop ─────────────────────────────────────────────────
  function stopMonitoring() {
    monitoring = false;
    if (pollTimer)   { clearInterval(pollTimer);   pollTimer   = null; }
    if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
    removeBadge();
    sendProgress(collected, collected, [], 'stopped', `Stopped. ${collected} leads collected.`);
  }

  // ── Core Extraction ──────────────────────────────────────
  function runExtraction() {
    if (!monitoring) return;

    const cards = getCompanyCards();
    if (!cards.length) return;

    const searchKeyword = getQueryParam('query') || '';
    const newLeads = [];

    cards.forEach(card => {
      const info = extractCompanyInfo(card);
      if (!info || !info.name) return;

      const uniqueKey = info.trustpilotUrl || info.website || info.name.toLowerCase();
      if (processedUrls.has(uniqueKey)) return;
      processedUrls.add(uniqueKey);

      info.keyword  = searchKeyword;
      info.platform = 'trustpilot';
      info.source   = 'trustpilot';

      newLeads.push(info);
      collected++;
    });

    if (newLeads.length > 0) {
      updateBadge(collected, collected, `Collected ${collected} leads…`);
      sendProgress(collected, collected, newLeads, 'running', `Extracted ${newLeads.length} new business leads.`);
    }

    if (currentLimit > 0 && collected >= currentLimit) {
      stopMonitoring();
      sendProgress(collected, collected, [], 'done', `Target limit of ${currentLimit} leads reached.`);
    }
  }

  // ── Extract Company Info from DOM Card ───────────────────
  function extractCompanyInfo(card) {
    try {
      // 1. Business Link / Trustpilot URL
      const linkEl = card.querySelector('a[href*="/review/"]') || card.querySelector('a[data-business-unit-card-link]');
      let trustpilotUrl = linkEl ? linkEl.href : '';
      if (trustpilotUrl && !trustpilotUrl.startsWith('http')) {
        trustpilotUrl = 'https://www.trustpilot.com' + trustpilotUrl;
      }

      // 2. Business Name
      let name = '';
      const nameEl = card.querySelector('p[class*="displayName"], span[class*="displayName"], h3, h2, p[class*="styles_title"]');
      if (nameEl) {
        name = clean(nameEl.textContent);
      } else if (linkEl) {
        name = clean(linkEl.textContent);
      }

      // If domain can be extracted from trustpilot URL, e.g. /review/usedcarchampion.com
      let domainFromUrl = '';
      if (trustpilotUrl) {
        const m = trustpilotUrl.match(/\/review\/([^\/\?#]+)/);
        if (m && m[1]) domainFromUrl = m[1].toLowerCase();
      }

      // 3. Website / Domain
      let website = '';
      const websiteEl = card.querySelector('p[class*="website"], span[class*="url"], p[class*="domain"]');
      if (websiteEl) {
        let text = clean(websiteEl.textContent);
        if (text.includes('.')) {
          website = /^https?:\/\//i.test(text) ? text : 'https://' + text;
        }
      }
      if (!website && domainFromUrl) {
        website = 'https://' + domainFromUrl;
      }

      // 4. Rating & Reviews count
      let rating = 0;
      let reviews = 0;
      
      const ratingText = card.textContent || '';
      const scoreMatch = ratingText.match(/(\d\.\d)\s*•?\s*(\d+)\s*reviews?/i);
      if (scoreMatch) {
        rating = parseFloat(scoreMatch[1]) || 0;
        reviews = parseInt(scoreMatch[2], 10) || 0;
      } else {
        const rEl = card.querySelector('[class*="rating"], [data-rating-typography]');
        if (rEl) {
          const rScore = parseFloat(rEl.textContent);
          if (!isNaN(rScore)) rating = rScore;
        }
        const revMatch = ratingText.match(/(\d+)\s*reviews?/i);
        if (revMatch) {
          reviews = parseInt(revMatch[1], 10) || 0;
        }
      }

      // 5. Address / Location
      let address = '';
      const textNodes = Array.from(card.querySelectorAll('p, span, div'))
        .map(el => clean(el.textContent))
        .filter(t => t.length > 10 && (t.includes('United States') || t.includes('Street') || t.includes('St,') || t.includes('Ave') || t.includes('Broadway') || t.includes('NY') || /\d{5}/.test(t)));

      if (textNodes.length > 0) {
        address = textNodes[0];
      }

      // 6. Category
      let category = '';
      const categoryEl = card.querySelector('p[class*="category"], span[class*="category"]');
      if (categoryEl) {
        category = clean(categoryEl.textContent);
      }

      return {
        name,
        website,
        trustpilotUrl,
        rating,
        reviews,
        address,
        category,
        email: '',
        phone: ''
      };
    } catch (e) {
      console.error('[Trustpilot] extraction error:', e);
      return null;
    }
  }

  // ── Find Company Cards ───────────────────────────────────
  function getCompanyCards() {
    const links = Array.from(document.querySelectorAll('a[href*="/review/"]'));
    const cardSet = new Set();
    links.forEach(l => {
      const card = l.closest('article') || l.closest('div[class*="card"]') || l.closest('div[class*="styles_card"]') || l.closest('div[class*="paper"]') || l.parentElement?.parentElement;
      if (card) cardSet.add(card);
    });
    if (cardSet.size > 0) return Array.from(cardSet);

    return Array.from(document.querySelectorAll('article, div[class*="styles_card"], [data-business-unit-card]'));
  }

  // ── Auto-scroll & Pagination ──────────────────────────────
  function autoScroll() {
    window.scrollBy({ top: 600, behavior: 'smooth' });

    setTimeout(() => {
      if (window.scrollY + window.innerHeight >= document.body.scrollHeight - 300) {
        const nextBtn = document.querySelector(
          'a[aria-label="Next page"]:not([disabled]), button[aria-label="Next page"]:not([disabled]), a[name="pagination-button-next"]:not([disabled]), a[rel="next"]'
        );
        if (nextBtn) {
          nextBtn.click();
        }
      }
    }, 800);
  }

  // ── Send progress ────────────────────────────────────────
  function sendProgress(coll, total, newLeads, status, message) {
    try {
      chrome.runtime.sendMessage({
        action: 'tpProgress', collected: coll, total, newLeads, status, message
      });
    } catch (_) {}
  }

  // ── Helpers ──────────────────────────────────────────────
  function clean(t) { return (t || '').replace(/\s+/g, ' ').trim(); }

  function getQueryParam(name) {
    const params = new URLSearchParams(window.location.search);
    return params.get(name);
  }

  // ── Floating Badge UI ────────────────────────────────────
  function showBadge() {
    removeBadge();
    const style = document.createElement('style');
    style.id = '__tp_mle_s__';
    style.textContent = `
      @keyframes __tp_pulse__ { 0%,100%{box-shadow:0 0 0 0 rgba(0,182,122,.7)} 70%{box-shadow:0 0 0 7px rgba(0,182,122,0)} }
      @keyframes __tp_in__    { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
      #__tp_badge__ *{ box-sizing:border-box!important; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif!important; }
      #__tp_badge__ button:hover{ opacity:.85!important; }
    `;
    (document.head || document.documentElement).appendChild(style);

    const badge = document.createElement('div');
    badge.id = '__tp_badge__';
    Object.assign(badge.style, {
      position:'fixed', bottom:'80px', left:'16px', zIndex:'2147483647',
      background:'rgba(10,20,15,.96)', border:'1.5px solid #00b67a',
      borderRadius:'12px', padding:'10px 14px', display:'flex',
      alignItems:'center', gap:'10px', minWidth:'210px', maxWidth:'270px',
      boxShadow:'0 8px 32px rgba(0,0,0,.55)', animation:'__tp_in__ .3s ease',
    });
    badge.innerHTML = `
      <div id="__tp_dot__" style="width:10px;height:10px;border-radius:50%;background:#00b67a;flex-shrink:0;animation:__tp_pulse__ 1.4s ease infinite;"></div>
      <div style="flex:1;min-width:0;overflow:hidden;">
        <div style="font-size:9px;color:#00b67a;font-weight:700;text-transform:uppercase;letter-spacing:.7px;margin-bottom:2px;">Maps Leads — Trustpilot</div>
        <div style="display:flex;align-items:baseline;gap:3px;">
          <span id="__tp_num__" style="font-size:22px;font-weight:800;color:#fff;transition:all .15s;">0</span>
          <span style="font-size:9px;color:#5e7a8a;margin-left:2px;">leads</span>
        </div>
        <div id="__tp_sub__" style="font-size:10px;color:#4a7fa0;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Scanning Trustpilot…</div>
      </div>
      <button id="__tp_stop__" style="background:rgba(0,182,122,.15);border:1px solid rgba(0,182,122,.45);border-radius:6px;color:#00b67a;font-size:10px;font-weight:700;padding:5px 8px;cursor:pointer;white-space:nowrap;flex-shrink:0;">■ Stop</button>
    `;
    (document.body || document.documentElement).appendChild(badge);
    document.getElementById('__tp_stop__').addEventListener('click', e => {
      e.stopPropagation();
      stopMonitoring();
      try { chrome.runtime.sendMessage({ action: 'userStoppedFromPage' }); } catch (_) {}
    });
  }

  function updateBadge(count, total, sub) {
    const n = document.getElementById('__tp_num__');
    const s = document.getElementById('__tp_sub__');
    if (n && n.textContent !== String(count)) {
      n.style.transform = 'scale(1.25)'; n.style.color = '#00b67a';
      n.textContent = count;
      setTimeout(() => { if(n){n.style.transform='scale(1)';n.style.color='#fff';} }, 200);
    }
    if (s && sub) s.textContent = sub;
  }

  function removeBadge() {
    ['__tp_badge__','__tp_mle_s__'].forEach(id => { const el=document.getElementById(id); if(el) el.remove(); });
  }
})();
