// ============================================================
// LinkedIn People Scraper — Content Script
// Extracts profiles from linkedin.com/search/results/people/
// ============================================================
(function () {
  'use strict';

  // ── State ────────────────────────────────────────────────
  let monitoring         = false;
  let processedUrns      = new Set();
  let collected          = 0;
  let currentLimit       = 0;
  let currentOpts        = {};
  let pollTimer          = null;
  let scrollTimer        = null;
  let detailQueue        = [];
  let isProcessingDetail = false;

  // ── Message listener ─────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.action === 'startLinkedIn') {
      currentLimit = msg.limit  || 0;
      currentOpts  = msg.options || {};
      startMonitoring();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.action === 'stopLinkedIn') {
      stopMonitoring();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.action === 'ping') {
      sendResponse({ ok: true, ready: true, platform: 'linkedin' });
      return false;
    }
  });

  // ── Login check ──────────────────────────────────────────
  function isLoggedIn() {
    const url = window.location.href.toLowerCase();
    if (url.includes('/login') || url.includes('/signup') || url.includes('authwall') || url.includes('/checkpoint/')) {
      return false;
    }
    const hasWall = !!document.querySelector(
      '.authwall-join-form, [data-view-name="auth-wall"], .join-form__form'
    );
    if (hasWall) return false;
    
    // If not on a login URL and no explicit wall is found, assume logged in.
    return true;
  }

  // ── Start ────────────────────────────────────────────────
  function startMonitoring() {
    if (monitoring) stopMonitoring();
    monitoring         = true;
    collected          = 0;
    processedUrns      = new Set();
    detailQueue        = [];
    isProcessingDetail = false;

    if (!isLoggedIn()) {
      chrome.runtime.sendMessage({ action: 'liNotLoggedIn' });
      monitoring = false;
      return;
    }

    showBadge();
    updateBadge(0, 0, 'Scanning LinkedIn…');
    sendProgress(0, 0, [], 'running', 'Starting LinkedIn scan…');

    setTimeout(() => runExtraction(), 1500);

    pollTimer   = setInterval(() => { if (!monitoring || isProcessingDetail) return; runExtraction(); }, 3000);
    scrollTimer = setInterval(() => { if (!monitoring || isProcessingDetail) return; autoScroll(); },    4500);
  }

  // ── Stop ─────────────────────────────────────────────────
  function stopMonitoring() {
    monitoring         = false;
    isProcessingDetail = false;
    detailQueue        = [];
    if (pollTimer)   { clearInterval(pollTimer);   pollTimer   = null; }
    if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
    removeBadge();
    sendProgress(collected, collected, [], 'stopped', `Stopped. ${collected} profiles collected.`);
  }

  // ── Core extraction ──────────────────────────────────────
  function runExtraction() {
    if (!monitoring) return;
    const cards = getProfileCards();
    if (!cards.length) return;

    const newLeads = [];
    cards.forEach(card => {
      const urn = getCardUrn(card);
      if (!urn || processedUrns.has(urn)) return;
      processedUrns.add(urn);
      const lead = extractCardData(card);
      if (lead && lead.name && lead.name.length > 1) newLeads.push(lead);
    });

    if (!newLeads.length) {
      updateBadge(collected, processedUrns.size, `Scroll for more — ${collected} collected`);
      return;
    }

    updateBadge(collected, processedUrns.size, `${newLeads.length} new profiles found…`);

    if (currentOpts.visitProfiles) {
      // Queue for profile-page detail extraction
      detailQueue.push(...newLeads);
      processDetailQueue().catch(console.warn);
    } else {
      // Send basic info immediately
      collected += newLeads.length;
      sendProgress(collected, processedUrns.size, newLeads, 'running',
        `${collected} profiles extracted`);
      updateBadge(collected, processedUrns.size, `${collected} profiles collected`);
    }

    if (currentLimit > 0 && collected >= currentLimit) {
      stopMonitoring();
      sendProgress(collected, collected, [], 'done', `Done! ${collected} profiles.`);
    }
  }

  // ── Get visible profile cards ─────────────────────────────
  function getProfileCards() {
    // A search result card is usually a list item containing a link to an /in/ profile
    // and is inside the main search results block.
    const lis = document.querySelectorAll('li');
    const cards = Array.from(lis).filter(li => {
      // Must contain a profile link
      if (!li.querySelector('a[href*="/in/"]')) return false;
      // Must not be the top navbar (which has lists too)
      if (li.closest('nav, header, .global-nav')) return false;
      // Must have some substantive text
      return li.innerText && li.innerText.length > 20;
    });
    return cards;
  }

  function getCardUrn(card) {
    const urn = card.getAttribute('data-occludable-entity-urn')
             || card.getAttribute('data-entity-urn');
    if (urn) return urn;
    const link = getProfileLink(card);
    return link ? link.split('?')[0] : null;
  }

  // ── Extract data from one card ───────────────────────────
  function extractCardData(card) {
    const lead = {
      id: 'li_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36),
      source: 'linkedin',
    };

    // LinkedIn URL
    lead.linkedinUrl = getProfileLink(card);
    if (!lead.linkedinUrl) return null;

    // We use innerText heuristics because LinkedIn constantly randomizes class names.
    const textLines = card.innerText.split('\n').map(l => clean(l)).filter(Boolean);
    
    // Line 1 is often the Name (might include "Verified", "Premium", "Save", etc)
    // Sometimes there are invisible elements or SVG alt text that show up first.
    let nameIndex = 0;
    while(nameIndex < textLines.length && (textLines[nameIndex].includes('Save') || textLines[nameIndex].includes('View'))) {
      nameIndex++;
    }
    
    let rawName = textLines[nameIndex] || '';
    // Clean up "Verified", "Premium", "3rd", etc.
    rawName = rawName.replace(/(Verified|Premium|Profile|1st|2nd|3rd\+?).*/gi, '').trim();
    if (!rawName || rawName.length < 2) return null;
    lead.name = rawName;

    // After name, we usually have degree, then headline/title
    let titleIndex = nameIndex + 1;
    if (textLines[titleIndex] && textLines[titleIndex].match(/^(1st|2nd|3rd\+?|•\s*1st|•\s*2nd|•\s*3rd\+?)$/i)) {
      lead.degree = textLines[titleIndex].replace(/[^123+rd]/g, '').trim();
      titleIndex++;
    }

    lead.title = textLines[titleIndex] || '';
    lead.location = textLines[titleIndex + 1] || '';

    // Search for "Current: Company Name" anywhere in the card text
    for (const line of textLines) {
      const match = line.match(/^Current:\s*(.+)$/i);
      if (match) {
        // e.g. "Founder at X" -> extract X
        const currentStr = match[1];
        const atMatch = currentStr.match(/\bat\s+(.+)$/i);
        lead.company = atMatch ? atMatch[1].trim() : currentStr;
        break;
      }
    }
    
    // Fallback for company if "Current:" isn't there but title has "at X"
    if (!lead.company && lead.title && lead.title.toLowerCase().includes(' at ')) {
       const m = lead.title.match(/\bat\s+(.+)$/i);
       if (m) lead.company = m[1].trim();
    }

    return lead;
  }

  function getProfileLink(card) {
    const el = card.querySelector('a[href*="/in/"]');
    if (!el) return '';
    const url = new URL(el.href, window.location.origin);
    url.search = ''; // remove query params
    return url.href;
  }

  // ── Visit each profile page for contact info ─────────────
  async function processDetailQueue() {
    if (isProcessingDetail || !detailQueue.length) return;
    isProcessingDetail = true;

    while (detailQueue.length > 0 && monitoring) {
      const lead = detailQueue.shift();

      if (lead.linkedinUrl) {
        updateBadge(collected, collected + detailQueue.length + 1,
          `Visiting: ${(lead.name || '').slice(0, 22)}…`);
        try {
          const extra = await fetchProfileContactInfo(lead.linkedinUrl);
          Object.assign(lead, extra);
        } catch (e) { /* profile inaccessible */ }
      }

      collected++;
      sendProgress(collected, collected + detailQueue.length, [lead], 'running',
        `${collected} extracted — ${detailQueue.length} pending`);

      if (detailQueue.length > 0) await sleep(1800); // polite delay
    }

    isProcessingDetail = false;
  }

  // Open profile in background tab, extract contact info, close tab
  function fetchProfileContactInfo(profileUrl) {
    return new Promise(resolve => {
      chrome.runtime.sendMessage(
        { action: 'liGetContactInfo', url: profileUrl },
        r => resolve(r || {})
      );
    });
  }

  // ── Auto-scroll ──────────────────────────────────────────
  function autoScroll() {
    // The results usually sit in a container or main page.
    window.scrollBy({ top: 800, behavior: 'smooth' });

    // Also try finding internal scrollable containers if any
    document.querySelectorAll('div').forEach(div => {
      if (div.scrollHeight > div.clientHeight + 500 && div.scrollTop < div.scrollHeight) {
        div.scrollBy({ top: 800, behavior: 'smooth' });
      }
    });

    // Try clicking "Next" page button if we reached the bottom
    setTimeout(() => {
      if (window.scrollY + window.innerHeight >= document.body.scrollHeight - 200) {
        const nextBtn = document.querySelector(
          'button[aria-label="Next"]:not([disabled]), .artdeco-pagination__button--next:not([disabled])'
        );
        if (nextBtn) {
          nextBtn.click();
        }
      }
    }, 500);
  }

  // ── Send progress to background ──────────────────────────
  function sendProgress(coll, total, newLeads, status, message) {
    try {
      chrome.runtime.sendMessage({
        action: 'liProgress', collected: coll, total, newLeads, status, message
      });
    } catch (_) {}
  }

  // ── Helpers ──────────────────────────────────────────────
  function clean(t)  { return (t || '').replace(/\s+/g, ' ').trim(); }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ── Floating badge ───────────────────────────────────────
  function showBadge() {
    removeBadge();
    const style = document.createElement('style');
    style.id = '__li_mle_s__';
    style.textContent = `
      @keyframes __li_pulse__ { 0%,100%{box-shadow:0 0 0 0 rgba(10,102,194,.7)} 70%{box-shadow:0 0 0 7px rgba(10,102,194,0)} }
      @keyframes __li_in__    { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
      #__li_badge__ *{ box-sizing:border-box!important; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif!important; }
      #__li_badge__ button:hover{ opacity:.85!important; }
    `;
    (document.head || document.documentElement).appendChild(style);

    const badge = document.createElement('div');
    badge.id = '__li_badge__';
    Object.assign(badge.style, {
      position:'fixed', bottom:'80px', left:'16px', zIndex:'2147483647',
      background:'rgba(8,16,25,.96)', border:'1.5px solid #0a66c2',
      borderRadius:'12px', padding:'10px 14px', display:'flex',
      alignItems:'center', gap:'10px', minWidth:'210px', maxWidth:'270px',
      boxShadow:'0 8px 32px rgba(0,0,0,.55)', animation:'__li_in__ .3s ease',
    });
    badge.innerHTML = `
      <div id="__li_dot__" style="width:10px;height:10px;border-radius:50%;background:#0a66c2;flex-shrink:0;animation:__li_pulse__ 1.4s ease infinite;"></div>
      <div style="flex:1;min-width:0;overflow:hidden;">
        <div style="font-size:9px;color:#0a66c2;font-weight:700;text-transform:uppercase;letter-spacing:.7px;margin-bottom:2px;">Maps Leads — LinkedIn</div>
        <div style="display:flex;align-items:baseline;gap:3px;">
          <span id="__li_num__"  style="font-size:22px;font-weight:800;color:#fff;transition:all .15s;">0</span>
          <span style="font-size:9px;color:#5e7a8a;margin-left:2px;">profiles</span>
        </div>
        <div id="__li_sub__" style="font-size:10px;color:#4a7fa0;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Scanning…</div>
      </div>
      <button id="__li_stop__" style="background:rgba(10,102,194,.15);border:1px solid rgba(10,102,194,.45);border-radius:6px;color:#0a66c2;font-size:10px;font-weight:700;padding:5px 8px;cursor:pointer;white-space:nowrap;flex-shrink:0;">■ Stop</button>
    `;
    (document.body || document.documentElement).appendChild(badge);
    document.getElementById('__li_stop__').addEventListener('click', e => {
      e.stopPropagation();
      stopMonitoring();
      try { chrome.runtime.sendMessage({ action: 'userStoppedFromPage' }); } catch (_) {}
    });
  }

  function updateBadge(count, total, sub) {
    const n = document.getElementById('__li_num__');
    const s = document.getElementById('__li_sub__');
    if (n && n.textContent !== String(count)) {
      n.style.transform = 'scale(1.25)'; n.style.color = '#0a66c2';
      n.textContent = count;
      setTimeout(() => { if(n){n.style.transform='scale(1)';n.style.color='#fff';} }, 200);
    }
    if (s && sub) s.textContent = sub;
  }

  function removeBadge() {
    ['__li_badge__','__li_mle_s__'].forEach(id => { const el=document.getElementById(id); if(el) el.remove(); });
  }

})();
