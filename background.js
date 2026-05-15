// =============================================
// Background Service Worker — Dual Platform
// Supports Bing Maps & Google Maps
// =============================================

let mapsTabId          = null;
let currentKeywordIdx  = 0;
let keywords           = [];
let scrapeConfig       = {};
let isRunning          = false;
let currentPlatform    = 'bing'; // 'bing' or 'gmaps'
let enrichRunning      = false;
let campRunning        = false;
let campPaused         = false;
let progressWindowId   = null;  // tracks the floating progress window

// ─── Keepalive: prevent service-worker suspension ────────────────────────────
// Chrome MV3 service workers suspend after ~30s of inactivity, which kills
// any in-progress campaign or enrichment.  We use a 25-second alarm to
// "ping" ourselves and stay alive for the duration of the job.
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'keepalive') {
    // No-op — just waking the SW so it doesn't go idle
    console.log('[BG] keepalive tick');
  }
});

function startKeepalive() {
  chrome.alarms.create('keepalive', { periodInMinutes: 0.4 }); // every ~24s
}
function stopKeepalive() {
  // Only clear if neither campaign nor enrich is still running
  if (!campRunning && !enrichRunning && !isRunning) {
    chrome.alarms.clear('keepalive');
    console.log('[BG] keepalive cleared');
  }
}

// ─── Progress Window ─────────────────────────────────────────────────────────
async function openProgressWindow() {
  // Reuse existing window if still open
  if (progressWindowId !== null) {
    try {
      await chrome.windows.get(progressWindowId);
      chrome.windows.update(progressWindowId, { focused: true });
      return;
    } catch (_) {
      progressWindowId = null;
    }
  }
  const win = await chrome.windows.create({
    url:    chrome.runtime.getURL('progress.html'),
    type:   'popup',
    width:  420,
    height: 560,
    top:    40,
    left:   40,
    focused: false   // don't steal focus from the user's current tab
  });
  progressWindowId = win.id;
}

async function closeProgressWindow() {
  if (progressWindowId === null) return;
  // Only close if nothing else is running
  if (campRunning || enrichRunning || isRunning) return;
  try { await chrome.windows.remove(progressWindowId); } catch (_) {}
  progressWindowId = null;
}

// Clean up reference if user manually closes the window
chrome.windows.onRemoved.addListener(winId => {
  if (winId === progressWindowId) progressWindowId = null;
});

// ─── Message handlers ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.action === 'scrape') {
    keywords        = msg.keywords || [];
    currentPlatform = msg.platform || 'bing';
    scrapeConfig    = { limit: (msg.limit != null ? msg.limit : 50), options: msg.options || {}, delay: msg.delay || 2000 };
    currentKeywordIdx = 0;
    isRunning       = true;

    if (keywords.length === 0) {
      // Monitor mode — use existing Maps tab
      startMonitorMode().catch(e => console.error('[BG] monitor error:', e));
    } else {
      startNextKeyword().catch(e => console.error('[BG] start error:', e));
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'stop' || msg.action === 'userStoppedFromPage') {
    isRunning = false;
    stopContentScript();
    setStatus('idle', 'Extraction stopped.');
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'scrapeProgress') {
    handleProgress(msg)
      .then(() => sendResponse({ ok: true }))
      .catch(e  => { console.error('[BG] progress error:', e); sendResponse({ ok: false }); });
    return true; // async — keep channel open
  }

  if (msg.action === 'ping') {
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'getPlatform') {
    sendResponse({ platform: currentPlatform });
    return false;
  }

  if (msg.action === 'detectTabs') {
    detectMapsTabs().then(result => sendResponse(result)).catch(() => sendResponse({ bing: false, gmaps: false }));
    return true;
  }

  if (msg.action === 'startEnrich') {
    enrichRunning = true;
    startKeepalive();
    openProgressWindow().catch(() => {});
    runEnrichment(msg.targetKey || 'leads').catch(e => console.error('[BG] enrich error:', e));
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'stopEnrich') {
    enrichRunning = false;
    stopKeepalive();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'startCampaign') {
    campRunning = true; campPaused = false;
    startKeepalive();
    openProgressWindow().catch(() => {});
    runCampaign(msg).catch(e => console.error('[BG] campaign error:', e));
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'pauseCampaign') {
    campPaused = true;
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'resumeCampaign') {
    campPaused = false;
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'stopCampaign') {
    campRunning = false; campPaused = false;
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'sendTestEmail') {
    sendSingleEmail(msg.to, msg.subject, msg.body)
      .then(r => sendResponse(r))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.action === 'openProgressWindow') {
    openProgressWindow().catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === 'startLinkedInMain') {
    startLinkedInScraper(msg.url, msg.limit, msg.options).catch(console.error);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'stopLinkedInMain') {
    stopLinkedInScraper();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'liProgress') {
    handleLiProgress(msg).catch(console.error);
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'liNotLoggedIn') {
    chrome.storage.local.set({ liStatus: { status: 'error_login' } });
    sendResponse({ ok: true });
    return false;
  }
  if (msg.action === 'liGetContactInfo') {
    fetchLiContactInfo(msg.url).then(res => sendResponse(res)).catch(() => sendResponse({}));
    return true; // async
  }

  return false;
});

// ─── Detect which maps tabs are open ─────────────────────────────────────────
async function detectMapsTabs() {
  let bing = false, gmaps = false, bingCount = 0, gmapsCount = 0;
  try {
    const bingTabs = await chrome.tabs.query({ url: '*://www.bing.com/maps*' });
    bingCount = bingTabs.length;
    bing = bingCount > 0;
  } catch (_) {}
  try {
    const gmapsTabs = await chrome.tabs.query({ url: '*://www.google.com/maps*' });
    gmapsCount = gmapsTabs.length;
    gmaps = gmapsCount > 0;
  } catch (_) {}
  return { bing, gmaps, bingCount, gmapsCount };
}

// ─── Find an already-open Maps tab (platform-aware) ──────────────────────────
async function findExistingMapsTab() {
  const urlPattern = currentPlatform === 'gmaps'
    ? '*://www.google.com/maps*'
    : '*://www.bing.com/maps*';
  try {
    const tabs = await chrome.tabs.query({ url: urlPattern });
    if (tabs.length > 0) return tabs[0].id;
  } catch (e) {
    console.warn('[BG] tab query error:', e);
  }
  return null;
}

// ─── Monitor mode: use existing Maps tab without navigating ─────────────────
async function startMonitorMode() {
  const platformName = currentPlatform === 'gmaps' ? 'Google Maps' : 'Bing Maps';
  setStatus('running', `Looking for ${platformName} tab...`, 0);

  const existingId = await findExistingMapsTab();
  if (!existingId) {
    setStatus('error', `No ${platformName} tab found. Open ${platformName} first and search for something.`);
    isRunning = false;
    return;
  }

  mapsTabId = existingId;
  setStatus('running', `Monitoring ${platformName} tab — move the map or scroll for more results.`, 0);

  try {
    const contentScript = currentPlatform === 'gmaps' ? 'content-gmaps.js' : 'content.js';
    await sendToContentScript(mapsTabId, {
      action:  'startMonitor',
      limit:   scrapeConfig.limit,
      options: scrapeConfig.options
    }, contentScript);
  } catch (err) {
    console.error('[BG] monitor start error:', err.message);
    setStatus('error', `Could not connect to ${platformName} tab: ${err.message}`);
    isRunning = false;
  }
}

// ─── Start scraping the next keyword ─────────────────────────────────────────
async function startNextKeyword() {
  if (!isRunning || currentKeywordIdx >= keywords.length) {
    if (isRunning) {
      const data  = await chrome.storage.local.get(['leads']);
      const total = (data.leads || []).length;
      setStatus('done', `All done! ${total} total leads collected.`);
      isRunning = false;
    }
    return;
  }

  const keyword    = keywords[currentKeywordIdx];
  const keywordNum = currentKeywordIdx + 1;
  const total      = keywords.length;

  setStatus('running', `Searching "${keyword}" (${keywordNum}/${total})...`,
    Math.round((currentKeywordIdx / total) * 100));

  // Build URL based on platform
  const url = currentPlatform === 'gmaps'
    ? `https://www.google.com/maps/search/${encodeURIComponent(keyword)}/`
    : `https://www.bing.com/maps?q=${encodeURIComponent(keyword)}`;

  const contentScript = currentPlatform === 'gmaps' ? 'content-gmaps.js' : 'content.js';

  try {
    // ── Prefer an existing Maps tab over opening a new one ──
    const existingId = await findExistingMapsTab();

    if (existingId) {
      mapsTabId = existingId;
      await chrome.tabs.update(mapsTabId, { url });
    } else if (mapsTabId !== null) {
      try {
        await chrome.tabs.get(mapsTabId);
        await chrome.tabs.update(mapsTabId, { url });
      } catch (e) {
        mapsTabId = null;
      }
    }

    if (mapsTabId === null) {
      const tab = await chrome.tabs.create({ url, active: false });
      mapsTabId = tab.id;
    }

    await waitForTabLoad(mapsTabId, 15000);
    // Google Maps SPA takes a bit longer to render
    await sleep(currentPlatform === 'gmaps' ? 4000 : 2500);

    await sendToContentScript(mapsTabId, {
      action:  'startScrape',
      keyword,
      limit:   scrapeConfig.limit,
      options: scrapeConfig.options
    }, contentScript);

  } catch (err) {
    console.error('[BG] keyword error:', keyword, err.message);
    setStatus('error', `Error on "${keyword}": ${err.message}`);
    advanceToNextKeyword();
  }
}

// ─── Handle live progress messages from content script ───────────────────────
async function handleProgress(msg) {
  const { collected, total, newLeads, status, message } = msg;
  const isMonitorMode = keywords.length === 0;

  // Handle loading state during page/scroll loading
  if (status === 'loading' && message) {
    setStatus('loading', message, null, null, collected, total);
    return;
  }

  // Persist deduplicated new leads
  if (newLeads && newLeads.length > 0) {
    const keyword = isMonitorMode ? 'monitor' : (keywords[currentKeywordIdx] || '');
    const data    = await chrome.storage.local.get(['leads']);
    const existing = data.leads || [];

    const existingKeys = new Set(
      existing.map(l =>
        (l.name || '').toLowerCase().trim() + '|' + (l.address || '').toLowerCase().trim()
      )
    );

    const toAdd = newLeads
      .map(l => ({ ...l, keyword, platform: currentPlatform }))
      .filter(l => {
        const key = (l.name || '').toLowerCase().trim() + '|' + (l.address || '').toLowerCase().trim();
        if (!key || key === '|' || existingKeys.has(key)) return false;
        existingKeys.add(key);
        return true;
      });

    if (toAdd.length > 0) {
      await chrome.storage.local.set({ leads: [...existing, ...toAdd] });
    }

    const totalStored = existing.length + toAdd.length;
    const platformName = currentPlatform === 'gmaps' ? 'Google Maps' : 'Bing Maps';

    // Push live counter update to popup
    if (isMonitorMode) {
      setStatus(
        'running',
        message || `Monitoring ${platformName} — ${totalStored} leads collected. Drag map for more.`,
        null, toAdd, collected, total, totalStored
      );
    } else {
      setStatus(
        'running',
        `"${keywords[currentKeywordIdx] || ''}" \u2014 Collected ${collected} / ${total}`,
        null, toAdd, collected, total, totalStored
      );
    }
  }

  // Terminal states
  if (status === 'done' && isRunning) {
    if (isMonitorMode) {
      const data  = await chrome.storage.local.get(['leads']);
      const count = (data.leads || []).length;
      setStatus('done', `Limit reached. ${count} total leads collected.`);
      isRunning = false;
    } else {
      if (scrapeConfig.options && scrapeConfig.options.email) {
        await fetchEmailsForBatch().catch(e => console.error('[BG] email err:', e));
      }
      await sleep(scrapeConfig.delay || 2000);
      currentKeywordIdx++;
      await startNextKeyword();
    }

  } else if (status === 'error' && isRunning) {
    if (isMonitorMode) {
      setStatus('error', message || 'Error during monitoring.');
      isRunning = false;
    } else {
      currentKeywordIdx++;
      await startNextKeyword();
    }

  } else if (status === 'stopped') {
    isRunning = false;
    setStatus('stopped', message || 'Stopped.');
  }
}

// ─── Email extraction from websites ──────────────────────────────────────────
async function fetchEmailsForBatch() {
  const data    = await chrome.storage.local.get(['leads']);
  const leads   = data.leads || [];
  const noEmail = leads.filter(l => l.website && !l.email).slice(0, 20);
  let changed   = false;

  for (let i = 0; i < noEmail.length; i++) {
    if (!isRunning) break;
    try {
      const email = await fetchEmailFromPage(noEmail[i].website);
      if (email) {
        const idx = leads.findIndex(l => l.id === noEmail[i].id);
        if (idx >= 0) { leads[idx].email = email; changed = true; }
      }
    } catch (e) { /* unreachable site */ }
    await sleep(400);
  }
  if (changed) await chrome.storage.local.set({ leads });
}

async function fetchEmailFromPage(url) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res  = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'text/html' } });
    clearTimeout(timer);
    const html = await res.text();
    const m    = html.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,6}/g) || [];
    return m.find(e =>
      !e.includes('example') && !e.endsWith('.png') && !e.endsWith('.jpg') &&
      !e.includes('sentry') && e.length < 80
    ) || '';
  } catch (e) { clearTimeout(timer); return ''; }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function advanceToNextKeyword() {
  currentKeywordIdx++;
  if (isRunning) setTimeout(() => startNextKeyword().catch(console.error), 1000);
}

function waitForTabLoad(tabId, timeout) {
  timeout = timeout || 10000;
  return new Promise(function (resolve) {
    var start = Date.now();
    function check() {
      chrome.tabs.get(tabId, function (tab) {
        if (chrome.runtime.lastError || !tab) { resolve(); return; }
        if (tab.status === 'complete')         { resolve(); return; }
        if (Date.now() - start > timeout)      { resolve(); return; }
        setTimeout(check, 300);
      });
    }
    check();
  });
}

async function sendToContentScript(tabId, message, contentScriptFile) {
  let lastErr = null;
  const scriptFile = contentScriptFile || (currentPlatform === 'gmaps' ? 'content-gmaps.js' : 'content.js');

  // First try: see if content script is already there
  try {
    const r = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
    if (r && r.ok) {
      const r2 = await chrome.tabs.sendMessage(tabId, message);
      if (r2 && r2.ok) return r2;
    }
  } catch (_) {
    // Content script not injected — inject it now
  }

  // Programmatically inject content script into the tab
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [scriptFile]
    });
    console.log(`[BG] Injected ${scriptFile} into tab`, tabId);
  } catch (injectErr) {
    console.error(`[BG] Failed to inject ${scriptFile}:`, injectErr.message);
  }

  // Wait a moment for the script to initialize, then retry
  await sleep(1500);

  for (let i = 0; i < 5; i++) {
    try {
      const r = await chrome.tabs.sendMessage(tabId, message);
      if (r && r.ok) return r;
    } catch (e) { lastErr = e; }
    await sleep(800);
  }
  throw new Error('Content script not responding: ' + (lastErr ? lastErr.message : '?'));
}

function stopContentScript() {
  if (mapsTabId === null) return;
  chrome.tabs.sendMessage(mapsTabId, { action: 'stopScrape' }).catch(function () {});
}

function setStatus(type, message, progress, newLeads, kCollected, kTotal, totalLeads) {
  chrome.storage.local.set({
    scrapeStatus: {
      type, message: message || '',
      progress: progress !== undefined ? progress : null,
      newLeads: newLeads || [],
      kCollected: kCollected || 0,
      kTotal: kTotal || 0,
      totalLeads: totalLeads || 0,
      platform: currentPlatform,
      ts: Date.now()
    }
  });
}

if (chrome.runtime.onSuspend) {
  chrome.runtime.onSuspend.addListener(function () {
    if (mapsTabId !== null) chrome.tabs.remove(mapsTabId).catch(function () {});
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// ═══════════════════════════════════════════════════════════════════════════════
// ENRICHMENT ENGINE — fills missing email/phone from websites & search dorking
// ═══════════════════════════════════════════════════════════════════════════════

async function runEnrichment(storageKey = 'leads') {
  const data = await chrome.storage.local.get([storageKey]);
  const leads = data[storageKey] || [];
  const toEnrich = leads.filter(l => !l.email || !l.phone);
  if (!toEnrich.length) {
    setEnrichStatus(0, 0, 'Nothing to enrich — all leads have email & phone.');
    return;
  }
  let done = 0;
  for (const lead of toEnrich) {
    if (!enrichRunning) break;
    setEnrichStatus(done, toEnrich.length, lead.name);
    let foundEmail = lead.email || '';
    let foundPhone = lead.phone || '';
    // Strategy 1: Scrape website pages
    if (lead.website && (!foundEmail || !foundPhone)) {
      const pages = [lead.website];
      try {
        const base = new URL(lead.website).origin;
        pages.push(base + '/contact', base + '/contact-us', base + '/about');
      } catch(_) {}
      for (const pageUrl of pages) {
        if (!enrichRunning) break;
        if (foundEmail && foundPhone) break;
        const r = await scrapePageContact(pageUrl);
        if (r.email && !foundEmail) foundEmail = r.email;
        if (r.phone && !foundPhone) foundPhone = r.phone;
      }
    }
    // Strategy 2: Google dork
    if (!foundEmail && enrichRunning) {
      const r = await searchDork(lead.name, 'google');
      if (r.email) foundEmail = r.email;
      if (r.phone && !foundPhone) foundPhone = r.phone;
    }
    // Strategy 3: Bing dork
    if (!foundEmail && enrichRunning) {
      const r = await searchDork(lead.name, 'bing');
      if (r.email) foundEmail = r.email;
      if (r.phone && !foundPhone) foundPhone = r.phone;
    }
    // Update lead in array
    const idx = leads.findIndex(x => x.id === lead.id);
    if (idx >= 0) {
      if (foundEmail) leads[idx].email = foundEmail;
      if (foundPhone) leads[idx].phone = foundPhone;
    }
    done++;
    if (done % 3 === 0) await chrome.storage.local.set({ [storageKey]: leads });
    await sleep(300);
  }
  await chrome.storage.local.set({ [storageKey]: leads });
  enrichRunning = false;
  stopKeepalive();
  setEnrichStatus(done, toEnrich.length, 'Done! Reload results to see updates.');
  // Leave the progress window open so the user can read the final result;
  // it auto-closes after 8 seconds via the progress page itself.
}

function setEnrichStatus(done, total, detail) {
  chrome.storage.local.set({
    enrichStatus: { done, total, detail, ts: Date.now() }
  });
}

async function scrapePageContact(url) {
  let tabId = null;
  try {
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = tab.id;
    await waitForTabLoad(tabId, 8000);
    await sleep(500);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractContactFromPage
    });
    await chrome.tabs.remove(tabId).catch(() => {});
    const d = results?.[0]?.result || {};
    return { email: d.emails?.[0] || '', phone: d.phones?.[0] || '' };
  } catch(e) {
    if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
    return { email: '', phone: '' };
  }
}

function extractContactFromPage() {
  const res = { emails: [], phones: [] };
  // mailto links
  document.querySelectorAll('a[href^="mailto:"]').forEach(a => {
    const e = a.href.replace('mailto:', '').split('?')[0].trim().toLowerCase();
    if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) res.emails.push(e);
  });
  // tel links
  document.querySelectorAll('a[href^="tel:"]').forEach(a => {
    const p = a.href.replace('tel:', '').replace(/%20/g, ' ').trim();
    if (p.replace(/\D/g, '').length >= 7) res.phones.push(p);
  });
  // Text scan
  const text = document.body?.innerText || '';
  (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []).forEach(e => {
    e = e.toLowerCase();
    if (!/\.(png|jpg|gif|svg|css|js)$/i.test(e) && !e.includes('example') && !e.includes('sentry'))
      res.emails.push(e);
  });
  (text.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,5}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}/g) || []).forEach(p => {
    if (p.replace(/\D/g, '').length >= 7 && p.replace(/\D/g, '').length <= 15)
      res.phones.push(p.trim());
  });
  // JSON-LD structured data
  document.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
    try {
      const j = JSON.parse(s.textContent);
      const dig = o => {
        if (!o || typeof o !== 'object') return;
        if (o.email) res.emails.push(o.email.replace('mailto:', '').toLowerCase());
        if (o.telephone) res.phones.push(o.telephone);
        Object.values(o).forEach(v => Array.isArray(v) ? v.forEach(dig) : dig(v));
      };
      dig(j);
    } catch(_) {}
  });
  res.emails = [...new Set(res.emails)].filter(e => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e));
  res.phones = [...new Set(res.phones)];
  return res;
}

async function searchDork(name, engine) {
  const q = encodeURIComponent('"' + name + '" email OR contact OR @');
  const url = engine === 'google'
    ? 'https://www.google.com/search?q=' + q
    : 'https://www.bing.com/search?q=' + q;
  let tabId = null;
  try {
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = tab.id;
    await waitForTabLoad(tabId, 8000);
    await sleep(1000);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractEmailsFromSearch
    });
    await chrome.tabs.remove(tabId).catch(() => {});
    const d = results?.[0]?.result || {};
    return { email: d.emails?.[0] || '', phone: '' };
  } catch(e) {
    if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
    return { email: '', phone: '' };
  }
}

function extractEmailsFromSearch() {
  const text = document.body?.innerText || '';
  const emails = [...new Set(
    (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
      .map(e => e.toLowerCase())
  )].filter(e =>
    !e.endsWith('@google.com') && !e.endsWith('@bing.com') &&
    !e.includes('example') && !e.includes('sentry') &&
    !/\.(png|jpg|gif|svg|css|js)$/i.test(e)
  );
  return { emails };
}

// ═══════════════════════════════════════════════════════════════════════════════
// CAMPAIGN ENGINE — sends emails via SmtpJS proxy
// ═══════════════════════════════════════════════════════════════════════════════

async function runCampaign(msg) {
  const { recipients, subject, body, delay, skipSent } = msg;
  const config = (await chrome.storage.local.get(['campConfig'])).campConfig;
  if (!config || !config.username || !config.password) {
    setCampStatus(0, 0, recipients.length, '', 'error', []);
    return;
  }
  const existingLog = (await chrome.storage.local.get(['campSentLog'])).campSentLog || [];
  const sentEmails = skipSent ? new Set(existingLog.filter(l => l.ok).map(l => l.email)) : new Set();
  const log = [...existingLog];
  let sent = 0, failed = 0;
  const queue = recipients.filter(r => !sentEmails.has(r.email));
  const pending = queue.length;

  for (let i = 0; i < queue.length; i++) {
    if (!campRunning) break;
    // Handle pause
    while (campPaused && campRunning) {
      setCampStatus(sent, failed, queue.length - i, `Paused at ${queue[i].email}`, 'paused', log);
      await sleep(1000);
    }
    if (!campRunning) break;

    const r = queue[i];
    const filledSubject = fillTemplate(subject, r);
    const filledBody = fillTemplate(body, r);
    setCampStatus(sent, failed, queue.length - i, `Sending to ${r.email}...`, 'running', log);

    const result = await sendSingleEmail(r.email, filledSubject, filledBody);
    const entry = { email: r.email, name: r.name || '', ok: result.ok, error: result.error || '', ts: Date.now() };
    log.push(entry);
    if (result.ok) sent++; else failed++;

    // Save log periodically
    if (i % 5 === 0 || i === queue.length - 1) {
      await chrome.storage.local.set({ campSentLog: log });
    }
    setCampStatus(sent, failed, queue.length - i - 1, result.ok ? `✓ ${r.email}` : `✗ ${r.email}: ${result.error}`, 'running', log);

    if (i < queue.length - 1 && campRunning) await sleep(delay || 5000);
  }

  await chrome.storage.local.set({ campSentLog: log });
  campRunning = false;
  stopKeepalive();
  setCampStatus(sent, failed, 0, `Done! ${sent} sent, ${failed} failed.`, 'done', log);
  // Progress window stays open so the user sees the summary.
}

function fillTemplate(tpl, data) {
  return (tpl || '').replace(/\{name\}/gi, data.name || '')
    .replace(/\{email\}/gi, data.email || '')
    .replace(/\{phone\}/gi, data.phone || '')
    .replace(/\{address\}/gi, data.address || '');
}

async function sendSingleEmail(to, subject, body) {
  const config = (await chrome.storage.local.get(['campConfig'])).campConfig;
  if (!config) return { ok: false, error: 'No config' };
  
  const payload = {
    host: config.host || 'smtp.gmail.com',
    port: config.port || 465,
    username: config.username,
    password: config.password,
    from: config.from || config.username,
    to: to,
    subject: subject,
    body: body
  };
  
  try {
    const res = await fetch('http://localhost:3000/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    
    const data = await res.json();
    return data.ok ? { ok: true } : { ok: false, error: data.error };
  } catch(e) {
    return { ok: false, error: 'Proxy server not running. Start it with: node mail-proxy.js' };
  }
}

function setCampStatus(sent, failed, pending, current, status, log) {
  chrome.storage.local.set({
    campStatus: { sent, failed, pending, current, status, log: log.slice(-100), ts: Date.now() }
  });
}

// ============================================================================
// LINKEDIN LOGIC
// ============================================================================

let liRunning = false;
let liTabId = null;

async function startLinkedInScraper(url, limit, options) {
  liRunning = true;
  startKeepalive();
  openProgressWindow().catch(() => {});

  await chrome.storage.local.set({ 
    liStatus: { status: 'running', collected: 0, newLeads: 0, message: 'Opening LinkedIn...' } 
  });

  const tab = await chrome.tabs.create({ url, active: true });
  liTabId = tab.id;

  // Wait for tab to load, then inject content script if not already there
  setTimeout(() => {
    chrome.tabs.sendMessage(liTabId, { action: 'startLinkedIn', limit, options }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        // Try injecting
        chrome.scripting.executeScript({
          target: { tabId: liTabId },
          files: ['content-linkedin.js']
        }).then(() => {
          chrome.tabs.sendMessage(liTabId, { action: 'startLinkedIn', limit, options });
        }).catch(err => {
          chrome.storage.local.set({ liStatus: { status: 'error', message: err.message } });
        });
      }
    });
  }, 3000);
}

function stopLinkedInScraper() {
  liRunning = false;
  stopKeepalive();
  if (liTabId) {
    chrome.tabs.sendMessage(liTabId, { action: 'stopLinkedIn' }).catch(()=>{});
  }
  chrome.storage.local.set({ liStatus: { status: 'stopped', message: 'Stopped by user' } });
}

async function handleLiProgress(msg) {
  const { collected, newLeads, status, message } = msg;
  
  if (newLeads && newLeads.length > 0) {
    const { liLeads } = await chrome.storage.local.get('liLeads');
    const existing = liLeads || [];
    
    // Deduplicate
    const ids = new Set(existing.map(l => l.linkedinUrl).filter(Boolean));
    const toAdd = newLeads.filter(l => !ids.has(l.linkedinUrl));
    
    if (toAdd.length > 0) {
      await chrome.storage.local.set({ liLeads: [...existing, ...toAdd] });
    }
  }

  await chrome.storage.local.set({ 
    liStatus: { status, collected, message } 
  });

  if (status === 'stopped' || status === 'done' || status === 'error_login') {
    liRunning = false;
    stopKeepalive();
  }
}

async function fetchLiContactInfo(profileUrl) {
  // Opens the profile in a hidden/background tab, clicks the "Contact info" modal, 
  // extracts email/phone, then closes the tab.
  try {
    const tab = await chrome.tabs.create({ url: profileUrl, active: false });
    
    // Wait for load
    await new Promise(r => setTimeout(r, 4000));

    // Inject temporary extraction script
    const res = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        return new Promise((resolve) => {
          const contactBtn = document.querySelector('a#top-card-text-details-contact-info');
          if (!contactBtn) return resolve({});
          contactBtn.click();
          
          setTimeout(() => {
            const data = {};
            const section = document.querySelector('.pv-contact-info');
            if (section) {
              const emailEl = section.querySelector('.ci-email a');
              if (emailEl) data.email = emailEl.textContent.trim();
              
              const phoneEl = section.querySelector('.ci-phone span');
              if (phoneEl) data.phone = phoneEl.textContent.trim();
            }
            document.querySelector('button[aria-label="Dismiss"]')?.click();
            resolve(data);
          }, 1500);
        });
      }
    });

    await chrome.tabs.remove(tab.id);
    return (res && res[0] && res[0].result) ? res[0].result : {};
  } catch (e) {
    console.error('fetchLiContactInfo error:', e);
    return {};
  }
}
