// =============================================
// Popup — Live UI Controller (Dual Platform)
// =============================================

let allLeads      = [];
let filteredLeads = [];
let isRunning     = false;
let sortCol       = null;
let sortAsc       = true;
let rowCount      = 0;
let selectedPlatform = 'bing'; // 'bing' or 'gmaps'
let selectedLeadIds  = new Set();

// ─── Tiny helper: safe getElementById ─────────────────────────────────────────
function el(id) { return document.getElementById(id); }

// ─── Open/focus the background progress window ────────────────────────────────
function openProgressWindow() {
  chrome.runtime.sendMessage({ action: 'openProgressWindow' });
}

function setupProgressWindow() {
  el('btnViewProgressEnrich')?.addEventListener('click', openProgressWindow);
  el('btnViewProgress')?.addEventListener('click', openProgressWindow);
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  // Load saved platform preference
  const saved = await chrome.storage.local.get(['selectedPlatform']);
  if (saved.selectedPlatform) {
    selectedPlatform = saved.selectedPlatform;
  }

  await loadLeads();
  setupPlatformSelector();
  setupTabs();
  setupSearch();
  setupResults();
  setupEnrich();
  setupExport();
  setupKeywords();
  setupCampaign();
  setupProgressWindow();
  setupLinkedIn();
  setupTrustpilot();
  setupNexBotix();
  setupQuora();
  setupMedium();
  setupCampaignTypeToggle();
  renderTableFull();
  refreshStats();
  checkForMapsTabs();
  await restoreInputStates();

  // Load saved sessions
  const sessData = await chrome.storage.local.get(['sessions']);
  const currentSessions = sessData.sessions || {};
  let changed = false;

  // Auto-clean any stopped/completed/failed sessions on popup load to avoid stale cards
  Object.keys(currentSessions).forEach(id => {
    if (!currentSessions[id].isRunning) {
      delete currentSessions[id];
      changed = true;
    }
  });

  if (changed) {
    await chrome.storage.local.set({ sessions: currentSessions });
  }
  renderSessions(currentSessions);

  // Live storage listener
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.leads) {
      const oldVal = changes.leads.oldValue || [];
      const newVal = changes.leads.newValue || [];
      const prev = allLeads.length;
      allLeads      = newVal;
      filteredLeads = applyFilter(allLeads, getFilterQuery());
      const newOnes = allLeads.slice(prev);
      if (newOnes.length > 0) {
        appendRows(newOnes);
        refreshStats();
        nbSendLeads(newOnes);
      } else {
        renderTableFull();
        refreshStats();
        // Sync modified/enriched leads to NexBotix
        const modified = [];
        newVal.forEach((l, idx) => {
          const oldL = oldVal[idx];
          if (oldL && (l.email !== oldL.email || l.phone !== oldL.phone || l.website !== oldL.website)) {
            modified.push(l);
          }
        });
        if (modified.length > 0) {
          nbSendLeads(modified);
        }
      }
    }
    if (changes.sessions) {
      renderSessions(changes.sessions.newValue || {});
    }
    if (changes.scrapeStatus) {
      handleStatusUpdate(changes.scrapeStatus.newValue || {});
    }
    if (changes.enrichStatus) {
      handleEnrichUpdate(changes.enrichStatus.newValue || {});
    }
    if (changes.campStatus) {
      handleCampUpdate(changes.campStatus.newValue || {});
    }
    if (changes.liStatus) {
      handleLinkedInUpdate(changes.liStatus.newValue || {});
    }
    if (changes.liLeads) {
      renderLinkedInTable(changes.liLeads.newValue || []);
    }
    if (changes.tpStatus) {
      handleTrustpilotUpdate(changes.tpStatus.newValue || {});
    }
    if (changes.tpLeads) {
      renderTrustpilotTable(changes.tpLeads.newValue || []);
    }
  });
});

// ─── Platform Selector ────────────────────────────────────────────────────────
function setupPlatformSelector() {
  const bingBtn  = el('btnBing');
  const gmapsBtn = el('btnGmaps');

  // Set initial state
  updatePlatformUI();

  bingBtn?.addEventListener('click', () => {
    selectedPlatform = 'bing';
    chrome.storage.local.set({ selectedPlatform: 'bing' });
    updatePlatformUI();
    checkForMapsTabs();
  });

  gmapsBtn?.addEventListener('click', () => {
    selectedPlatform = 'gmaps';
    chrome.storage.local.set({ selectedPlatform: 'gmaps' });
    updatePlatformUI();
    checkForMapsTabs();
  });
}

function updatePlatformUI() {
  const bingBtn  = el('btnBing');
  const gmapsBtn = el('btnGmaps');
  const label    = el('platformLabel');
  const hint     = el('keywordsHint');
  const livePulse = el('livePulse');
  const loaderSpinner = el('loaderSpinner');

  // Toggle active class
  if (bingBtn)  bingBtn.classList.toggle('active', selectedPlatform === 'bing');
  if (gmapsBtn) gmapsBtn.classList.toggle('active', selectedPlatform === 'gmaps');

  // Update subtitle
  if (label) {
    label.textContent = selectedPlatform === 'gmaps' ? 'Google Maps Scraper' : 'Bing Maps Scraper';
    label.className = selectedPlatform === 'gmaps' ? 'app-sub gmaps-accent' : 'app-sub';
  }

  // Update keyword hint
  if (hint) {
    hint.textContent = selectedPlatform === 'gmaps'
      ? 'One per line — auto opens Google Maps'
      : 'One per line — auto opens Bing Maps';
  }

  // Update live bar accent
  if (livePulse) livePulse.className = selectedPlatform === 'gmaps' ? 'live-pulse gmaps' : 'live-pulse';
  if (loaderSpinner) loaderSpinner.className = selectedPlatform === 'gmaps' ? 'loader-spinner gmaps' : 'loader-spinner';
}

// ─── Detect existing Maps tabs ────────────────────────────────────────────────
async function checkForMapsTabs() {
  try {
    // Detect both platforms
    const bingTabs  = await chrome.tabs.query({ url: '*://www.bing.com/maps*' });
    const gmapsTabs = await chrome.tabs.query({ url: '*://www.google.com/maps*' });

    // Show indicators
    const bingInd  = el('bingIndicator');
    const gmapsInd = el('gmapsIndicator');
    if (bingInd)  bingInd.style.display  = bingTabs.length > 0  ? 'inline' : 'none';
    if (gmapsInd) gmapsInd.style.display = gmapsTabs.length > 0 ? 'inline' : 'none';

    // Show monitor card/banner for the selected platform
    const relevantTabs = selectedPlatform === 'gmaps' ? gmapsTabs : bingTabs;
    const platformName = selectedPlatform === 'gmaps' ? 'Google Maps' : 'Bing Maps';

    if (relevantTabs.length === 0) {
      const banner  = el('monitorBanner');
      const card    = el('monitorCard');
      const divider = el('dividerOr');
      if (banner)  banner.style.display  = 'none';
      if (card)    card.style.display    = 'none';
      if (divider) divider.style.display = 'none';
      return;
    }

    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const urlPattern = selectedPlatform === 'gmaps' ? 'google.com/maps' : 'bing.com/maps';
    const isActive   = activeTabs.length > 0 &&
                       activeTabs[0].url &&
                       activeTabs[0].url.includes(urlPattern);

    const banner  = el('monitorBanner');
    const card    = el('monitorCard');
    const divider = el('dividerOr');
    const msg     = el('bannerMsg');
    const cardTitle = el('monitorCardTitle');
    const cardDesc  = el('monitorCardDesc');

    if (msg) msg.textContent = isActive
      ? `${platformName} is open in this tab — monitor it directly!`
      : `${platformName} is open in ${relevantTabs.length > 1 ? relevantTabs.length + ' tabs' : 'a background tab'}.`;

    if (cardTitle) cardTitle.textContent = `Monitor Active ${platformName} Tab`;
    if (cardDesc)  cardDesc.textContent  = `Scrape as you browse — drag the map to load more results automatically.`;

    if (banner)  banner.style.display  = 'flex';
    if (card)    card.style.display    = 'flex';
    if (divider) divider.style.display = 'flex';

    // Update monitor card accent
    if (card) {
      card.className = selectedPlatform === 'gmaps' ? 'monitor-card gmaps' : 'monitor-card';
    }
    if (banner) {
      banner.className = selectedPlatform === 'gmaps' ? 'monitor-banner gmaps' : 'monitor-banner';
    }
  } catch (e) { /* tab permission not yet granted */ }
}

// ─── Storage ──────────────────────────────────────────────────────────────────
async function loadLeads() {
  const data = await chrome.storage.local.get(['leads']);
  allLeads = data.leads || [];
  filteredLeads = [...allLeads];
}
async function saveLeads() { await chrome.storage.local.set({ leads: allLeads }); }

// ─── Status updates ───────────────────────────────────────────────────────────
function handleStatusUpdate(s) {
  const { type, message } = s;
  showStaticStatus(type, message);
}

function showStaticStatus(type, message) {
  const bar  = el('statusBar');
  const dot  = el('statusDot');
  const text = el('statusText');
  if (bar)  bar.style.display = 'flex';
  if (dot)  dot.className     = `status-dot ${type || 'idle'}`;
  if (text) text.textContent  = message || '';
}

// ─── Tabs ─────────────────────────────────────────────────────────────────────
function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const activeTab = btn.dataset.tab;
      switchTab(activeTab);
      chrome.storage.local.set({ activeTab });
    });
  });
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  const btn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
  const pane = el(`tab-${tabName}`);
  if (btn) btn.classList.add('active');
  if (pane) pane.classList.add('active');
  if (tabName === 'export') updateExportStats();
  if (tabName === 'quora') fetchQuoraLogs();
  if (tabName === 'medium') fetchMediumLogs();
}

// ─── Inputs State Preservation ───────────────────────────────────────────────
async function restoreInputStates() {
  // Active Tab
  const savedTab = await chrome.storage.local.get(['activeTab']);
  if (savedTab.activeTab) {
    switchTab(savedTab.activeTab);
  }

  // Keywords Input
  const keywordsInp = el('keywordsInput');
  if (keywordsInp) {
    const saved = await chrome.storage.local.get(['savedKeywords']);
    if (saved.savedKeywords) keywordsInp.value = saved.savedKeywords;
    keywordsInp.addEventListener('input', () => {
      chrome.storage.local.set({ savedKeywords: keywordsInp.value });
    });
  }

  // Search Delay
  const delaySelect = el('searchDelay');
  if (delaySelect) {
    const saved = await chrome.storage.local.get(['savedSearchDelay']);
    if (saved.savedSearchDelay) delaySelect.value = saved.savedSearchDelay;
    delaySelect.addEventListener('change', () => {
      chrome.storage.local.set({ savedSearchDelay: delaySelect.value });
    });
  }

  // Checkboxes
  const checkboxes = ['exAddress', 'exPhone', 'exWebsite', 'exRating', 'exCategory', 'exEmail', 'exHours'];
  for (const id of checkboxes) {
    const cb = el(id);
    if (cb) {
      const saved = await chrome.storage.local.get([id]);
      if (saved[id] !== undefined) cb.checked = saved[id];
      cb.addEventListener('change', () => {
        chrome.storage.local.set({ [id]: cb.checked });
      });
    }
  }
}

// ─── Render Sessions list and cards ──────────────────────────────────────────
function renderSessions(sessionsMap) {
  const container = el('sessionsContainer');
  const list = el('sessionsList');
  const countBadge = el('sessionsCountBadge');
  
  if (!container || !list) return;

  const sessionEntries = Object.values(sessionsMap || {}).sort((a, b) => b.timestamp - a.timestamp);
  
  if (sessionEntries.length === 0) {
    container.style.display = 'none';
    setRunningUI(false);
    return;
  }

  container.style.display = 'block';
  
  const activeSessions = sessionEntries.filter(s => s.isRunning);
  countBadge.textContent = activeSessions.length;
  setRunningUI(activeSessions.length > 0);

  list.innerHTML = sessionEntries.map(session => {
    const platformLabel = session.platform === 'gmaps' ? 'G' : 'B';
    const platformColor = session.platform === 'gmaps' ? '#ea4335' : '#00b4d8';
    const platformBg = session.platform === 'gmaps' ? 'rgba(234,67,53,.15)' : 'rgba(0,180,216,.15)';
    const progress = session.progress || 0;
    
    return `
      <div class="session-card" style="background:rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.05); border-radius:6px; padding:8px 10px; display:flex; flex-direction:column; gap:4px; position:relative; margin-bottom:4px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-size:10px; font-weight:700; padding:1px 4px; border-radius:3px; background: ${platformBg}; color: ${platformColor};">
              ${platformLabel}
            </span>
            <span style="font-size:11px; font-weight:600; color:#e6edf3; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:180px;" title="${session.keywords.join(', ')}">
              ${session.keywords[session.currentKeywordIdx] || 'Monitor Mode'}
            </span>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:10px; color:#8b949e;">
              ${session.collected} leads
            </span>
            ${session.isRunning ? `
              <button class="btn-stop-session" data-id="${session.id}" style="background:none; border:none; color:#f85149; cursor:pointer; font-size:11px; padding:0; display:flex; align-items:center; line-height:1;" title="Stop session">⏹</button>
            ` : `
              <button class="btn-remove-session" data-id="${session.id}" style="background:none; border:none; color:#8b949e; cursor:pointer; font-size:11px; padding:0; display:flex; align-items:center; line-height:1;" title="Remove card">✕</button>
            `}
          </div>
        </div>
        
        <div style="font-size:9px; color:#8b949e; display:flex; justify-content:space-between;">
          <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:280px;">${session.message}</span>
          <span>${progress}%</span>
        </div>

        <div style="width:100%; height:3px; background:rgba(255,255,255,.07); border-radius:2px; overflow:hidden;">
          <div style="width:${progress}%; height:100%; background: ${platformColor}; transition: width 0.3s ease;"></div>
        </div>
      </div>
    `;
  }).join('');

  // Add click handlers
  list.querySelectorAll('.btn-stop-session').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = btn.getAttribute('data-id');
      chrome.runtime.sendMessage({ action: 'stopSession', sessionId: id });
    });
  });

  list.querySelectorAll('.btn-remove-session').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const id = btn.getAttribute('data-id');
      const data = await chrome.storage.local.get(['sessions']);
      const currentSessions = data.sessions || {};
      delete currentSessions[id];
      await chrome.storage.local.set({ sessions: currentSessions });
      renderSessions(currentSessions);
    });
  });
}

// ─── Search ───────────────────────────────────────────────────────────────────
function setupSearch() {
  el('btnStart')      ?.addEventListener('click', startKeywordExtraction);
  el('btnMonitorCard')?.addEventListener('click', startMonitorMode);   // card button
  el('btnStop')       ?.addEventListener('click', stopExtraction);
  el('btnClear')      ?.addEventListener('click', clearAllData);
}

function requireNbApiKey() {
  if (nbApiKey && nbServerUrl) return true;
  const msg = !nbServerUrl
    ? '⚠️ Enter your NexBotix Server URL first (NexBotix tab).'
    : '⚠️ Connect your NexBotix API key first (NexBotix tab).';
  showStaticStatus('error', msg);
  // Switch to NexBotix tab so user sees the setup
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  const nbBtn  = el('tabNexBotix');
  const nbPane = el('tab-nextbotix');
  if (nbBtn)  nbBtn.classList.add('active');
  if (nbPane) nbPane.classList.add('active');
  const focusEl = !nbServerUrl ? el('nbServerUrlInput') : el('nbApiKeyInput');
  if (focusEl) focusEl.focus();
  return false;
}

function startKeywordExtraction() {
  if (!requireNbApiKey()) return;
  const raw = el('keywordsInput')?.value.trim() || '';
  if (!raw) { showStaticStatus('error', 'Enter at least one keyword.'); return; }
  beginScrape(raw.split('\n').map(k => k.trim()).filter(Boolean));
}

function startMonitorMode() {
  if (!requireNbApiKey()) return;
  // Empty keywords array = use/find existing Maps tab, don't navigate
  beginScrape([]);
}

function beginScrape(keywords) {
  const limit   = 0; // Always unlimited — user manually stops
  const delay   = parseInt(el('searchDelay')?.value)  || 2000;
  const options = getExtractOptions();

  chrome.runtime.sendMessage({
    action: 'scrape',
    keywords,
    limit,
    delay,
    options,
    platform: selectedPlatform
  });
}

function stopExtraction() {
  chrome.runtime.sendMessage({ action: 'stop' });
  showStaticStatus('idle', 'Stopped all active sessions.');
}

function clearAllData() {
  if (!confirm('Clear all extracted leads? This cannot be undone.')) return;
  allLeads = []; filteredLeads = []; rowCount = 0;
  selectedLeadIds.clear();
  const ca = el('checkAll'); if (ca) ca.checked = false;
  saveLeads(); renderTableFull(); refreshStats();
  showStaticStatus('idle', 'Data cleared.');
}

function getExtractOptions() {
  const g = id => el(id)?.checked !== false;
  return {
    address:  g('exAddress'),
    phone:    g('exPhone'),
    website:  g('exWebsite'),
    rating:   g('exRating'),
    category: g('exCategory'),
    email:    g('exEmail'),
    hours:    g('exHours'),
  };
}

function setRunningUI(running) {
  const stop = el('btnStop');
  if (stop) stop.style.display = running ? 'inline-flex' : 'none';
}

// ─── Results ──────────────────────────────────────────────────────────────────
function setupResults() {
  el('filterInput')?.addEventListener('input', e => {
    filteredLeads = applyFilter(allLeads, e.target.value.trim().toLowerCase());
    renderTableFull();
  });
  el('checkAll')?.addEventListener('change', e => {
    const checked = e.target.checked;
    document.querySelectorAll('.row-ck').forEach(cb => {
      cb.checked = checked;
      const id = cb.dataset.id;
      if (id) {
        if (checked) selectedLeadIds.add(id);
        else selectedLeadIds.delete(id);
      }
    });
  });
  el('btnSelAll')?.addEventListener('click', () => {
    document.querySelectorAll('.row-ck').forEach(cb => {
      cb.checked = true;
      const id = cb.dataset.id;
      if (id) selectedLeadIds.add(id);
    });
    const ca = el('checkAll'); if (ca) ca.checked = true;
  });
  el('tableBody')?.addEventListener('change', e => {
    if (e.target.classList.contains('row-ck')) {
      const id = e.target.dataset.id;
      if (id) {
        if (e.target.checked) {
          selectedLeadIds.add(id);
        } else {
          selectedLeadIds.delete(id);
          const ca = el('checkAll'); if (ca) ca.checked = false;
        }
      }
    }
  });
  el('btnDelSel')?.addEventListener('click', () => {
    if (!selectedLeadIds.size) return;
    allLeads      = allLeads.filter(l => !selectedLeadIds.has(String(l.id)));
    filteredLeads = applyFilter(allLeads, getFilterQuery());
    selectedLeadIds.clear();
    const ca = el('checkAll'); if (ca) ca.checked = false;
    saveLeads(); renderTableFull(); refreshStats();
  });
  document.querySelectorAll('.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.col;
      sortAsc = sortCol === col ? !sortAsc : true;
      sortCol = col;
      filteredLeads.sort((a, b) => {
        const va = String(a[col]||'').toLowerCase();
        const vb = String(b[col]||'').toLowerCase();
        return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      });
      renderTableFull();
    });
  });
}

function applyFilter(leads, q) {
  if (!q) return [...leads];
  return leads.filter(l => Object.values(l).some(v => v && String(v).toLowerCase().includes(q)));
}
function getFilterQuery() { return el('filterInput')?.value.trim().toLowerCase() || ''; }

function renderTableFull() {
  const tbody = el('tableBody');
  if (!tbody) return;
  rowCount = filteredLeads.length;
  if (!filteredLeads.length) {
    tbody.innerHTML = `<tr id="emptyRow"><td colspan="10">
      <div class="empty-state">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
        <p>${allLeads.length === 0 ? 'No leads yet' : 'No matches'}</p>
        <span>${allLeads.length === 0 ? 'Start extraction from the Search tab' : 'Try a different filter'}</span>
      </div></td></tr>`;
    return;
  }
  tbody.innerHTML = filteredLeads.map((l, i) => buildRow(l, i + 1)).join('');
}

function appendRows(newLeads) {
  const tbody    = el('tableBody');
  if (!tbody) return;
  const emptyRow = el('emptyRow');
  if (emptyRow) emptyRow.remove();

  const q = getFilterQuery();
  const toShow = q ? newLeads.filter(l => Object.values(l).some(v => v && String(v).toLowerCase().includes(q))) : newLeads;
  const isSelectAllChecked = el('checkAll')?.checked === true;

  toShow.forEach(lead => {
    rowCount++;
    const tmp = document.createElement('tbody');
    if (isSelectAllChecked) {
      selectedLeadIds.add(String(lead.id));
    }
    tmp.innerHTML = buildRow(lead, rowCount);
    const row = tmp.firstElementChild;
    if (!row) return;
    row.classList.add('new-row');
    tbody.appendChild(row);
  });

  const wrap = document.querySelector('.table-wrap');
  if (wrap && wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 80) {
    wrap.scrollTop = wrap.scrollHeight;
  }
}

function buildRow(lead, idx) {
  const e  = v => String(v||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const d  = `<span style="color:#3d444d">—</span>`;
  const su = url => { try { return new URL(url).hostname.replace('www.',''); } catch { return url; } };

  // Source badge
  let srcBadge = `<span class="src-badge bing" title="Bing Maps">B</span>`;
  if (lead.platform === 'gmaps' || lead.source === 'google_maps') {
    srcBadge = `<span class="src-badge gmaps" title="Google Maps">G</span>`;
  } else if (lead.platform === 'trustpilot' || lead.source === 'trustpilot') {
    srcBadge = `<span class="src-badge trustpilot" style="background:rgba(0,182,122,.2);color:#00b67a;border:1px solid rgba(0,182,122,.4);font-weight:800;padding:1px 5px;border-radius:3px" title="Trustpilot">T</span>`;
  } else if (lead.platform === 'linkedin' || lead.source === 'linkedin') {
    srcBadge = `<span class="src-badge linkedin" style="background:rgba(10,102,194,.2);color:#0a66c2;border:1px solid rgba(10,102,194,.4);font-weight:800;padding:1px 5px;border-radius:3px" title="LinkedIn">L</span>`;
  }

  const isChecked = selectedLeadIds.has(String(lead.id)) ? 'checked' : '';

  return `<tr>
    <td class="tc"><input type="checkbox" class="row-ck" data-id="${e(lead.id)}" value="${e(lead.id)}" ${isChecked}></td>
    <td class="tn">${idx}</td>
    <td class="tp">${srcBadge}</td>
    <td title="${e(lead.name)}">${e(lead.name)}</td>
    <td>${lead.phone   ? `<a href="tel:${e(lead.phone)}">${e(lead.phone)}</a>` : d}</td>
    <td title="${e(lead.address)}">${e(lead.address)||d}</td>
    <td title="${e(lead.category)}">${e(lead.category)||d}</td>
    <td>${lead.rating  ? `<span style="color:#f0b429">${e(lead.rating)}</span>${lead.reviews ? ` <span style="color:#484f58">(${e(lead.reviews)})</span>` : ''}` : d}</td>
    <td title="${e(lead.email)}">${lead.email   ? `<a href="mailto:${e(lead.email)}">${e(lead.email)}</a>`       : d}</td>
    <td title="${e(lead.website)}">${lead.website ? `<a href="${e(lead.website)}" target="_blank">${e(su(lead.website))}</a>` : d}</td>
  </tr>`;
}

// ─── Stats ────────────────────────────────────────────────────────────────────
function refreshStats() {
  const tc = el('totalLeadsCount'); if (tc) tc.textContent = allLeads.length;
  const tb = el('tabCount');
  if (tb) { tb.textContent = allLeads.length; tb.style.display = allLeads.length > 0 ? 'inline' : 'none'; }
  updateExportStats();
}

// ─── Export ───────────────────────────────────────────────────────────────────
function setupExport() {
  el('btnCSV') ?.addEventListener('click', exportCSV);
  el('btnXLSX')?.addEventListener('click', exportXLSX);
}
function updateExportStats() {
  const s = id => el(id);
  if (s('xTotal')) s('xTotal').textContent = allLeads.length;
  if (s('xPhone')) s('xPhone').textContent = allLeads.filter(l => l.phone).length;
  if (s('xEmail')) s('xEmail').textContent = allLeads.filter(l => l.email).length;
  if (s('xWeb'))   s('xWeb').textContent   = allLeads.filter(l => l.website).length;
}
function getFilteredExportLeads() {
  let leads = [...allLeads];
  if (el('fPhone')?.checked) leads = leads.filter(l => l.phone);
  if (el('fEmail')?.checked) leads = leads.filter(l => l.email);
  if (el('fWeb')?.checked)   leads = leads.filter(l => l.website);
  if (el('fDedup')?.checked) {
    const seen = new Set();
    leads = leads.filter(l => { const k=(l.name||'').toLowerCase().trim(); if(seen.has(k)) return false; seen.add(k); return true; });
  }
  return leads;
}
function getExportCols() {
  const keys   = ['name','phone','address','email','website','category','rating','reviews','hours','keyword','source'];
  const labels = {name:'Business Name',phone:'Phone',address:'Address',email:'Email',website:'Website',category:'Category',rating:'Rating',reviews:'Reviews',hours:'Business Hours',keyword:'Search Keyword',source:'Source'};
  return keys.filter(k => { const e2 = el(`col-${k}`); return !e2 || e2.checked; }).map(k => ({ key:k, label:labels[k] }));
}
function exportCSV() {
  const leads=getFilteredExportLeads(), cols=getExportCols();
  if (!leads.length) { alert('No leads to export.'); return; }
  // Add source column data
  const leadsWithSource = leads.map(l => ({
    ...l,
    source: (l.platform === 'gmaps' || l.source === 'google_maps') ? 'Google Maps' : 'Bing Maps'
  }));
  const rows=[cols.map(c=>`"${c.label}"`).join(','),...leadsWithSource.map(l=>cols.map(c=>`"${String(l[c.key]||'').replace(/"/g,'""')}"`).join(','))];
  triggerDownload('leads_export.csv', new Blob(['\uFEFF'+rows.join('\r\n')],{type:'text/csv;charset=utf-8;'}));
}
function exportXLSX() {
  const leads=getFilteredExportLeads(), cols=getExportCols();
  if (!leads.length) { alert('No leads to export.'); return; }
  const leadsWithSource = leads.map(l => ({
    ...l,
    source: (l.platform === 'gmaps' || l.source === 'google_maps') ? 'Google Maps' : 'Bing Maps'
  }));
  const data=[cols.map(c=>c.label),...leadsWithSource.map(l=>cols.map(c=>l[c.key]||''))];
  const bytes=Uint8Array.from(atob(buildXLSX(data)),c=>c.charCodeAt(0));
  triggerDownload('leads_export.xlsx',new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
}
function triggerDownload(name,blob) {
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

// ─── Keywords ─────────────────────────────────────────────────────────────────
function setupKeywords() {
  el('btnGenKw')?.addEventListener('click', () => {
    const types=lines(el('bizTypes')?.value||'');
    const locs =lines(el('locations')?.value||'');
    const tmpl =el('kwTemplate')?.value||'{business} in {location}';
    if (!types.length||!locs.length) { alert('Enter at least one business type and one location.'); return; }
    const kws=[];
    types.forEach(t=>locs.forEach(l=>kws.push(tmpl.replace('{business}',t).replace('{location}',l))));
    const out=el('kwOutput'); if(out) out.value=kws.join('\n');
    const cnt=el('kwCount');  if(cnt) cnt.textContent=kws.length;
    const res=el('kwResult'); if(res) res.style.display='block';
  });
  el('btnCopyKw')?.addEventListener('click',()=>{
    const v=el('kwOutput')?.value||''; 
    if(!v) return;
    // Try modern API first, fallback to textarea select
    if(navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(v).catch(() => fallbackCopy(v));
    } else {
      fallbackCopy(v);
    }
  });
  function fallbackCopy(text) {
    const ta=document.createElement('textarea');
    ta.value=text; ta.style.position='fixed'; ta.style.opacity='0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch(e){}
    document.body.removeChild(ta);
  }
  el('btnUseKw')?.addEventListener('click',()=>{
    const v=el('kwOutput')?.value||'';
    const ki=el('keywordsInput'); if(ki) ki.value=v;
    document.querySelector('[data-tab="search"]')?.click();
  });
}
function lines(s) { return s.trim().split('\n').map(x=>x.trim()).filter(Boolean); }

// ─── Enrichment ───────────────────────────────────────────────────────────────
let isEnriching = false;

function setupEnrich() {
  const chkIncognito = el('chkIncognito');
  const incognitoText = el('incognitoText');

  if (chkIncognito) {
    // Load saved preference, defaulting to true to protect search history
    chrome.storage.local.get(['enrichIncognito'], (res) => {
      chkIncognito.checked = res.enrichIncognito !== false;
      chrome.storage.local.set({ enrichIncognito: chkIncognito.checked });
    });

    // Check if allowed in extension details page
    chrome.extension.isAllowedIncognitoAccess((isAllowed) => {
      if (!isAllowed) {
        if (incognitoText) {
          incognitoText.innerHTML = 'Incognito <span style="color:#f59e0b;font-size:8px;font-weight:bold;">(Allow in Details)</span>';
        }
      } else {
        if (incognitoText) {
          incognitoText.innerHTML = 'Incognito 🕶️';
        }
      }
    });

    chkIncognito.addEventListener('change', () => {
      chrome.storage.local.set({ enrichIncognito: chkIncognito.checked });
      if (chkIncognito.checked) {
        chrome.extension.isAllowedIncognitoAccess((isAllowed) => {
          if (!isAllowed) {
            alert("Incognito mode requested!\n\nTo allow private window searches, please:\n1. Right-click the extension icon -> Manage Extension\n2. Scroll down and enable 'Allow in Incognito'.\n\nUntil allowed, the extension will fall back to normal browser windows.");
          }
        });
      }
    });
  }

  el('btnEnrich')?.addEventListener('click', () => {
    if (allLeads.length === 0) { alert('No leads to enrich. Extract some first.'); return; }
    
    // Check selection
    let targetLeads = allLeads;
    let usingSelection = false;
    if (selectedLeadIds.size > 0) {
      const selectedSet = new Set(selectedLeadIds);
      targetLeads = allLeads.filter(l => selectedSet.has(String(l.id)));
      usingSelection = true;
    }

    const missing = targetLeads.filter(l => !l.email || !l.phone).length;
    if (!missing) {
      if (usingSelection) {
        alert('All selected leads already have email & phone!');
      } else {
        alert('All leads already have email & phone!');
      }
      return;
    }

    const confirmMsg = usingSelection
      ? `Enrich ${missing} selected leads with missing data?\n\nThis will:\n• Scrape business websites for email/phone\n• Search Google & Bing for contact info\n\nTabs will open in the background.`
      : `Enrich ${missing} leads with missing data?\n\nThis will:\n• Scrape business websites for email/phone\n• Search Google & Bing for contact info\n\nTabs will open in the background.`;

    if (!confirm(confirmMsg)) return;
    
    isEnriching = true;
    const threads = parseInt(el('enrichThreads')?.value || '3');
    chrome.runtime.sendMessage({ 
      action: 'startEnrich', 
      targetKey: 'leads',
      targetIds: usingSelection ? Array.from(selectedLeadIds) : null,
      threads: threads 
    });
    el('btnEnrich').style.display = 'none';
    el('btnStopEnrich').style.display = 'inline-flex';
    el('enrichBar').style.display = 'block';
  });
  el('btnStopEnrich')?.addEventListener('click', () => {
    isEnriching = false;
    chrome.runtime.sendMessage({ action: 'stopEnrich' });
    el('btnEnrich').style.display = 'inline-flex';
    el('btnStopEnrich').style.display = 'none';
    el('enrichBar').style.display = 'none';
  });
}

function handleEnrichUpdate(s) {
  const { done, total, detail } = s;
  const bar = el('enrichBar');
  const doneEl = el('enrichDone');
  const totalEl = el('enrichTotal');
  const detailEl = el('enrichDetail');
  const progBar = el('enrichProgressBar');

  // Update generic enrich bar if visible
  if (bar && el('btnEnrich')?.style.display === 'none') {
    bar.style.display = 'block';
  }
  if (doneEl) doneEl.textContent = done;
  if (totalEl) totalEl.textContent = total;
  if (detailEl) detailEl.textContent = detail || '';
  if (progBar && total > 0) {
    progBar.style.width = Math.min(100, Math.round((done / total) * 100)) + '%';
  }

  // Also update LinkedIn UI if applicable
  if (el('liEnrichedNum')) el('liEnrichedNum').textContent = done;
  if (el('liPendingNum')) el('liPendingNum').textContent = total - done;

  // Done state
  if (detail && detail.startsWith('Done!')) {
    isEnriching = false;
    if (el('btnEnrich')) el('btnEnrich').style.display = 'inline-flex';
    if (el('btnEnrichLinkedIn')) el('btnEnrichLinkedIn').style.display = 'inline-flex';
    if (el('btnStopEnrich')) el('btnStopEnrich').style.display = 'none';
    setTimeout(() => { if (bar) bar.style.display = 'none'; }, 4000);

    // Reload leads table
    loadLeads().then(() => { renderTableFull(); refreshStats(); });
  }
  if (detail && detail.startsWith('Nothing to enrich')) {
    if (bar) bar.style.display = 'none';
    el('btnEnrich').style.display = 'inline-flex';
    el('btnStopEnrich').style.display = 'none';
    alert(detail);
  }
}

// ─── Campaign ─────────────────────────────────────────────────────────────────
let campMethod = 'gmail';

// ── Predefined HTML email templates ──
const EMAIL_TEMPLATES = {
  intro: {
    subject: 'Quick intro — let\'s connect, {name}',
    body: `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e8e8">
<div style="background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);padding:32px 28px;text-align:center">
<h1 style="color:#fff;margin:0;font-size:22px;font-weight:700">Hello, {name}! 👋</h1>
<p style="color:rgba(255,255,255,.85);margin:8px 0 0;font-size:14px">We'd love to introduce ourselves</p>
</div>
<div style="padding:28px">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">I recently came across your business and was truly impressed by what you do. We believe there's a great opportunity for us to work together and create mutual value.</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">We specialize in helping businesses like yours grow their reach and streamline operations. I'd love to schedule a quick 15-minute call to explore how we can help.</p>
<div style="text-align:center;margin:24px 0">
<a href="mailto:{email}" style="display:inline-block;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">Let's Connect →</a>
</div>
<p style="color:#666;font-size:13px;line-height:1.6;margin:0">Looking forward to hearing from you!</p>
</div>
<div style="background:#f8f9fa;padding:16px 28px;text-align:center;border-top:1px solid #e8e8e8">
<p style="color:#999;font-size:11px;margin:0">Sent with ❤️ — Reply directly to this email</p>
</div></div>`
  },
  service: {
    subject: 'Boost your business, {name} — here\'s how',
    body: `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e8e8">
<div style="background:linear-gradient(135deg,#11998e 0%,#38ef7d 100%);padding:32px 28px">
<h1 style="color:#fff;margin:0;font-size:22px;font-weight:700">🚀 Ready to Grow?</h1>
<p style="color:rgba(255,255,255,.9);margin:8px 0 0;font-size:14px">Hi {name}, we have something special for you</p>
</div>
<div style="padding:28px">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 20px">Running a business is hard work — we get it. That's why we've built solutions specifically designed to help businesses like yours save time and increase revenue.</p>
<table style="width:100%;border-collapse:collapse;margin:0 0 20px" cellpadding="0" cellspacing="0">
<tr><td style="padding:12px;background:#f0fdf4;border-radius:8px 8px 0 0;border-bottom:1px solid #e8e8e8"><strong style="color:#16a34a">✓ Increase Visibility</strong><br><span style="color:#666;font-size:13px">Get found by more customers online</span></td></tr>
<tr><td style="padding:12px;background:#f0fdf4;border-bottom:1px solid #e8e8e8"><strong style="color:#16a34a">✓ Save Time</strong><br><span style="color:#666;font-size:13px">Automate repetitive tasks and focus on growth</span></td></tr>
<tr><td style="padding:12px;background:#f0fdf4;border-radius:0 0 8px 8px"><strong style="color:#16a34a">✓ Boost Revenue</strong><br><span style="color:#666;font-size:13px">Convert more leads into paying customers</span></td></tr>
</table>
<div style="text-align:center;margin:24px 0">
<a href="mailto:{email}" style="display:inline-block;background:linear-gradient(135deg,#11998e,#38ef7d);color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">Get Started Today →</a>
</div>
</div>
<div style="background:#f8f9fa;padding:16px 28px;text-align:center;border-top:1px solid #e8e8e8">
<p style="color:#999;font-size:11px;margin:0">Reply to this email or call us anytime</p>
</div></div>`
  },
  collab: {
    subject: 'Collaboration idea for {name}',
    body: `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e8e8">
<div style="background:linear-gradient(135deg,#f093fb 0%,#f5576c 100%);padding:32px 28px;text-align:center">
<h1 style="color:#fff;margin:0;font-size:22px;font-weight:700">🌟 Let's Create Something Amazing</h1>
</div>
<div style="padding:28px">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">Hi {name},</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">I've been following your work and I'm genuinely impressed. I believe our businesses share a similar vision, and I think there's an exciting opportunity to collaborate.</p>
<div style="background:linear-gradient(135deg,#fdf2f8,#fce7f3);padding:20px;border-radius:10px;margin:20px 0;border-left:4px solid #f5576c">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0"><strong>Here's what I'm thinking:</strong><br>A strategic partnership where we combine our strengths to reach new audiences and deliver even more value to our customers.</p>
</div>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">Would you be open to a quick chat this week? I promise it'll be worth your time.</p>
<div style="text-align:center;margin:24px 0">
<a href="mailto:{email}" style="display:inline-block;background:linear-gradient(135deg,#f093fb,#f5576c);color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">I'm Interested! →</a>
</div>
</div>
<div style="background:#f8f9fa;padding:16px 28px;text-align:center;border-top:1px solid #e8e8e8">
<p style="color:#999;font-size:11px;margin:0">Looking forward to connecting! ✨</p>
</div></div>`
  },
  followup: {
    subject: 'Following up — {name}',
    body: `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e8e8">
<div style="background:linear-gradient(135deg,#4facfe 0%,#00f2fe 100%);padding:28px;text-align:center">
<h1 style="color:#fff;margin:0;font-size:20px;font-weight:700">📬 Just Checking In</h1>
</div>
<div style="padding:28px">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">Hi {name},</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">I reached out recently and wanted to follow up. I understand you're busy — running a business is no small feat!</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">I genuinely believe we can add value to what you're already doing. Even a quick 10-minute conversation could uncover some great opportunities.</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 4px"><strong>Would any of these times work?</strong></p>
<ul style="color:#555;font-size:14px;line-height:1.8;margin:0 0 16px;padding-left:20px">
<li>This week — mornings or afternoons</li>
<li>Next week — flexible on timing</li>
</ul>
<div style="text-align:center;margin:24px 0">
<a href="mailto:{email}" style="display:inline-block;background:linear-gradient(135deg,#4facfe,#00f2fe);color:#fff;padding:12px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">Reply to Schedule →</a>
</div>
</div>
<div style="background:#f8f9fa;padding:16px 28px;text-align:center;border-top:1px solid #e8e8e8">
<p style="color:#999;font-size:11px;margin:0">No pressure — just let me know 😊</p>
</div></div>`
  },
  promo: {
    subject: '🎯 Exclusive offer for {name} — limited time',
    body: `<div style="font-family:'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e8e8e8">
<div style="background:linear-gradient(135deg,#fa709a 0%,#fee140 100%);padding:32px 28px;text-align:center">
<p style="color:#fff;font-size:13px;margin:0 0 4px;text-transform:uppercase;letter-spacing:2px;font-weight:600">Limited Time Offer</p>
<h1 style="color:#fff;margin:0;font-size:28px;font-weight:800">🎯 Special Deal Inside</h1>
</div>
<div style="padding:28px">
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 16px">Hi {name},</p>
<p style="color:#333;font-size:14px;line-height:1.7;margin:0 0 20px">We're running an exclusive promotion for select businesses in your area, and yours made the list! For a limited time, you can take advantage of our premium services at a special rate.</p>
<div style="background:linear-gradient(135deg,#fff9e6,#fff3cd);padding:20px;border-radius:10px;margin:20px 0;text-align:center;border:2px dashed #f59e0b">
<p style="font-size:28px;font-weight:800;color:#d97706;margin:0">Save 30%</p>
<p style="color:#92400e;font-size:13px;margin:6px 0 0">On your first month — use code: <strong>WELCOME30</strong></p>
</div>
<div style="text-align:center;margin:24px 0">
<a href="mailto:{email}" style="display:inline-block;background:linear-gradient(135deg,#fa709a,#fee140);color:#fff;padding:14px 36px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;text-shadow:0 1px 2px rgba(0,0,0,.15)">Claim Your Offer →</a>
</div>
<p style="color:#999;font-size:12px;text-align:center;margin:0">⏰ Offer expires in 7 days</p>
</div>
<div style="background:#f8f9fa;padding:16px 28px;text-align:center;border-top:1px solid #e8e8e8">
<p style="color:#999;font-size:11px;margin:0">Reply to learn more or unsubscribe anytime</p>
</div></div>`
  }
};

function setupCampaign() {
  // Method toggle
  el('btnMethodGmail')?.addEventListener('click', () => { campMethod = 'gmail'; updateMethodUI(); });
  el('btnMethodSMTP')?.addEventListener('click',  () => { campMethod = 'smtp';  updateMethodUI(); });

  // Template selector
  el('campTemplate')?.addEventListener('change', (e) => {
    const key = e.target.value;
    if (key === 'custom') return;
    const t = EMAIL_TEMPLATES[key];
    if (t) {
      el('campSubject').value = t.subject;
      el('campBody').value = t.body;
    }
  });

  // Save Template
  el('btnSaveTemplate')?.addEventListener('click', async () => {
    const name = prompt('Enter a name for this custom template:');
    if (!name) return;
    const key = 'custom_' + Date.now();
    const data = await chrome.storage.local.get(['customTemplates']);
    const custom = data.customTemplates || {};
    custom[key] = {
      name: name,
      subject: el('campSubject')?.value || '',
      body: el('campBody')?.value || ''
    };
    await chrome.storage.local.set({ customTemplates: custom });
    EMAIL_TEMPLATES[key] = custom[key];
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `⭐ ${name}`;
    el('campTemplate')?.appendChild(opt);
    if (el('campTemplate')) el('campTemplate').value = key;
    showStaticStatus('done', '✓ Template saved!');
  });

  // Preview
  el('btnPreviewEmail')?.addEventListener('click', previewEmail);

  // Save config
  el('btnSaveSmtp')?.addEventListener('click', saveCampConfig);
  // Test send
  el('btnTestEmail')?.addEventListener('click', testEmail);
  // Start campaign
  el('btnStartCamp')?.addEventListener('click', startCampaign);
  el('btnPauseCamp')?.addEventListener('click', () => chrome.runtime.sendMessage({ action: 'pauseCampaign' }));
  el('btnResumeCamp')?.addEventListener('click', () => chrome.runtime.sendMessage({ action: 'resumeCampaign' }));
  el('btnStopCamp')?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'stopCampaign' });
    setCampRunUI(false);
  });
  el('btnExportSent')?.addEventListener('click', exportSentLog);

  // Load saved config
  loadCampConfig();
}

function updateMethodUI() {
  el('btnMethodGmail')?.classList.toggle('active', campMethod === 'gmail');
  el('btnMethodSMTP')?.classList.toggle('active', campMethod === 'smtp');
  const gc = el('gmailConfig'); if (gc) gc.style.display = campMethod === 'gmail' ? 'block' : 'none';
  const sc = el('smtpConfig');  if (sc) sc.style.display = campMethod === 'smtp'  ? 'block' : 'none';
}

async function saveCampConfig() {
  const config = campMethod === 'gmail'
    ? { method: 'gmail', host: 'smtp.gmail.com', port: 465, username: el('gmailEmail')?.value || '', password: el('gmailAppPass')?.value || '', from: el('gmailEmail')?.value || '' }
    : { method: 'smtp', host: el('smtpHost')?.value || '', port: parseInt(el('smtpPort')?.value) || 587, username: el('smtpUser')?.value || '', password: el('smtpPass')?.value || '', from: el('smtpFrom')?.value || '' };
  
  await chrome.storage.local.set({ campConfig: config });
  showStaticStatus('done', '✓ Email config saved.');
}

async function loadCampConfig() {
  const data = await chrome.storage.local.get(['campConfig', 'campCompose', 'campSentLog', 'customTemplates']);
  const c = data.campConfig;
  if (c) {
    campMethod = c.method || 'gmail';
    updateMethodUI();
    if (c.method === 'gmail') {
      if (el('gmailEmail'))  el('gmailEmail').value  = c.username || '';
      if (el('gmailAppPass')) el('gmailAppPass').value = c.password || '';
    } else {
      if (el('smtpHost')) el('smtpHost').value = c.host || '';
      if (el('smtpPort')) el('smtpPort').value = c.port || 587;
      if (el('smtpUser')) el('smtpUser').value = c.username || '';
      if (el('smtpPass')) el('smtpPass').value = c.password || '';
      if (el('smtpFrom')) el('smtpFrom').value = c.from || '';
    }
  }
  
  // Load custom templates
  const customTpl = data.customTemplates;
  if (customTpl) {
    for (const [key, tpl] of Object.entries(customTpl)) {
      EMAIL_TEMPLATES[key] = tpl;
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = `⭐ ${tpl.name}`;
      el('campTemplate')?.appendChild(opt);
    }
  }

  // Set default delay if not already set by HTML
  if (el('campDelay') && !el('campDelay').value) {
    el('campDelay').value = '5000';
  }
  updateRecipientCount();
  if (data.campSentLog && data.campSentLog.length > 0) renderSentLog(data.campSentLog);
}

function previewEmail() {
  const body = el('campBody')?.value || '';
  const subject = el('campSubject')?.value || '';
  // Fill with sample data
  const sample = { name: 'John\'s Pizza', email: 'john@pizzashop.com', phone: '+1 555-1234', address: '123 Main St' };
  const filled = body.replace(/\{name\}/gi, sample.name).replace(/\{email\}/gi, sample.email)
    .replace(/\{phone\}/gi, sample.phone).replace(/\{address\}/gi, sample.address);
  const win = window.open('', '_blank', 'width=660,height=600');
  win.document.write(`<!DOCTYPE html><html><head><title>Preview: ${subject}</title>
<style>body{margin:0;padding:20px;background:#f5f5f5;font-family:Arial,sans-serif}
.subj{padding:12px 20px;background:#fff;border-bottom:1px solid #ddd;font-size:14px;color:#333}
.subj strong{color:#666;font-size:12px}</style></head><body>
<div class="subj"><strong>Subject:</strong> ${subject.replace(/\{name\}/gi, sample.name)}</div>
<div style="padding:20px">${filled}</div></body></html>`);
  win.document.close();
}

function updateRecipientCount() {
  const count = allLeads.filter(l => l.email).length;
  const info = el('campRecipientInfo');
  if (info) info.textContent = `${count} leads with email`;
}

async function testEmail() {
  await saveCampConfig();
  const to = prompt('Enter test email address:');
  if (!to) return;
  const subject = el('campSubject')?.value || 'Test Email';
  const body = el('campBody')?.value || 'This is a test email from NexbotX Leads Generator.';
  showStaticStatus('running', 'Sending test email...');
  chrome.runtime.sendMessage({ action: 'sendTestEmail', to, subject, body }, r => {
    if (r && r.ok) showStaticStatus('done', 'Test email sent successfully!');
    else showStaticStatus('error', 'Test failed: ' + (r?.error || 'Unknown error'));
  });
}

async function startCampaign() {
  const recipients = allLeads.filter(l => l.email);
  if (!recipients.length) { alert('No leads with email addresses.'); return; }
  const subject = el('campSubject')?.value;
  const body    = el('campBody')?.value;
  if (!subject || !body) { alert('Please enter subject and body.'); return; }
  const delay = parseInt(el('campDelay')?.value) || 5000;

  // Use NexBotix API if connected (no SMTP setup needed)
  if (nbApiKey) {
    if (!confirm(`Send email campaign to ${recipients.length} recipients via NexBotix?\n\nDelay: ${delay / 1000}s between batches.`)) return;
    setCampRunUI(true);
    await nbSendEmailCampaign(
      recipients.map(l => ({ email: l.email, name: l.name || '', phone: l.phone || '', address: l.address || '' })),
      subject, body, delay
    );
    setCampRunUI(false);
    return;
  }

  // Fallback: legacy SMTP via background.js
  await saveCampConfig();
  const skipSent = el('campSkipSent')?.checked;
  if (!confirm(`Send to ${recipients.length} recipients?\n\nDelay: ${delay / 1000}s between emails.`)) return;
  setCampRunUI(true);
  chrome.runtime.sendMessage({
    action: 'startCampaign',
    recipients: recipients.map(l => ({ email: l.email, name: l.name, phone: l.phone || '', address: l.address || '' })),
    subject, body, delay, skipSent
  });
}

function setCampRunUI(running) {
  const main = el('btnStartCamp')?.parentElement;
  const run  = el('campRunBtns');
  const prog = el('campProgress');
  if (main) main.style.display = running ? 'none' : 'flex';
  if (run)  run.style.display  = running ? 'flex' : 'none';
  if (prog) prog.style.display = running ? 'block' : (prog.style.display === 'block' ? 'block' : 'none');
}

function handleCampUpdate(s) {
  const { sent, failed, pending, current, status, log } = s;
  const prog = el('campProgress');
  if (prog) prog.style.display = 'block';
  if (el('cSent'))    el('cSent').textContent    = sent || 0;
  if (el('cFailed'))  el('cFailed').textContent  = failed || 0;
  if (el('cPending')) el('cPending').textContent = pending || 0;
  if (el('campCurrent')) el('campCurrent').textContent = current || '';
  const total = (sent||0) + (failed||0) + (pending||0);
  const pct = total > 0 ? Math.round(((sent||0) + (failed||0)) / total * 100) : 0;
  if (el('campBar')) el('campBar').style.width = pct + '%';
  if (log && log.length) renderSentLog(log);

  // Handle pause/resume button state
  if (status === 'paused') {
    if (el('btnPauseCamp'))  el('btnPauseCamp').style.display  = 'none';
    if (el('btnResumeCamp')) el('btnResumeCamp').style.display = 'inline-flex';
  } else if (status === 'running') {
    if (el('btnPauseCamp'))  el('btnPauseCamp').style.display  = 'inline-flex';
    if (el('btnResumeCamp')) el('btnResumeCamp').style.display = 'none';
  }
  if (status === 'done' || status === 'stopped') {
    setCampRunUI(false);
    if (prog) prog.style.display = 'block'; // keep showing final stats
  }
}

function renderSentLog(log) {
  const sec = el('campSentSection');
  const wrap = el('campLog');
  const count = el('sentLogCount');
  if (sec) sec.style.display = 'block';
  if (count) count.textContent = log.length;
  if (!wrap) return;
  wrap.innerHTML = log.slice(-50).reverse().map(item => {
    const icon = item.ok ? '✓' : '✗';
    const cls  = item.ok ? 'camp-log-ok' : 'camp-log-fail';
    const time = new Date(item.ts).toLocaleTimeString();
    return `<div class="camp-log-item"><span class="${cls}">${icon}</span><span class="camp-log-email">${item.email}</span><span class="camp-log-time">${time}</span></div>`;
  }).join('');
}

async function exportSentLog() {
  const data = await chrome.storage.local.get(['campSentLog']);
  const log = (data.campSentLog || []).filter(l => l.ok);
  if (!log.length) { alert('No successful sends to export.'); return; }
  const rows = ['Email,Name,Sent At', ...log.map(l =>
    `"${l.email}","${(l.name||'').replace(/"/g,'""')}","${new Date(l.ts).toISOString()}"`
  )];
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'sent_emails.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ─── LINKEDIN TAB ────────────────────────────────────────────────────────────

function setupLinkedIn() {
  const btnStart  = el('btnStartLinkedIn');
  const btnStop   = el('btnStopLinkedIn');
  const btnExport = el('btnExportLinkedIn');
  const btnEnrich = el('btnEnrichLinkedIn');
  const btnOpenLi = el('btnOpenLinkedIn');
  const liCheckAll= el('liCheckAll');
  const btnDelSel = el('btnLiDelSel');
  const liSearch  = el('liSearch');

  chrome.storage.local.get(['liStatus', 'liLeads'], (data) => {
    handleLinkedInUpdate(data.liStatus || {});
    renderLinkedInTable(data.liLeads || []);
  });

  btnStart?.addEventListener('click', () => {
    if (!requireNbApiKey()) return;
    const kw = el('liKeyword').value.trim();
    const loc = el('liLocation').value.trim();
    if (!kw && !loc) { alert('Enter a keyword or location.'); return; }

    const limit = parseInt(el('liLimit').value, 10) || 0;
    const degs = Array.from(document.querySelectorAll('.li-deg:checked')).map(cb => cb.value);
    const visitProfiles = el('liVisitProfiles').checked;

    let searchUrl = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(kw)}`;
    if (degs.length) {
      searchUrl += `&network=%5B${degs.map(d=>`"${d}"`).join('%2C')}%5D`;
    }
    // Location would require complex URN mapping, simplified for demo:
    if (loc) searchUrl += `&geoUrn=%5B"103644278"%5D`; // example geoUrn for testing

    chrome.runtime.sendMessage({
      action: 'startLinkedInMain',
      url: searchUrl,
      limit: limit,
      options: { visitProfiles }
    });
  });

  btnStop?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'stopLinkedInMain' });
  });

  btnOpenLi?.addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://www.linkedin.com' });
    // Clear the error state so the user can search again
    chrome.storage.local.set({ liStatus: {} });
  });

  btnEnrich?.addEventListener('click', async () => {
    const { liLeads } = await chrome.storage.local.get('liLeads');
    if (!liLeads || !liLeads.length) return alert('No leads to enrich.');

    const sel = Array.from(document.querySelectorAll('.li-row-chk:checked')).map(cb => cb.value);
    let targetLeads = liLeads;
    let usingSelection = false;
    if (sel.length > 0) {
      targetLeads = liLeads.filter(l => sel.includes(l.id));
      usingSelection = true;
    }

    const missing = targetLeads.filter(l => !l.email || !l.phone).length;
    if (!missing) {
      if (usingSelection) {
        alert('All selected LinkedIn profiles already have email & phone!');
      } else {
        alert('All profiles already have email & phone!');
      }
      return;
    }

    const confirmMsg = usingSelection
      ? `Enrich the ${missing} selected LinkedIn profiles with missing data?\n\nThis will search Google & Bing for their contact info.`
      : `Enrich ${missing} LinkedIn profiles with missing data?\n\nThis will search Google & Bing for their contact info.`;

    if (!confirm(confirmMsg)) return;
    
    // Start enrichment targeting liLeads
    isEnriching = true;
    const threads = parseInt(el('enrichThreadsLinkedIn')?.value || '3');
    chrome.runtime.sendMessage({ 
      action: 'startEnrich', 
      targetKey: 'liLeads', 
      targetIds: usingSelection ? sel : null,
      threads: threads 
    });
    btnEnrich.style.display = 'none';
  });

  btnExport?.addEventListener('click', async () => {
    const { liLeads } = await chrome.storage.local.get('liLeads');
    if (!liLeads || !liLeads.length) return alert('No LinkedIn data to export.');
    exportLinkedIn(liLeads);
  });

  // Bulk Delete
  liCheckAll?.addEventListener('change', (e) => {
    const isChecked = e.target.checked;
    document.querySelectorAll('.li-row-chk').forEach(cb => cb.checked = isChecked);
  });

  btnDelSel?.addEventListener('click', async () => {
    const sel = Array.from(document.querySelectorAll('.li-row-chk:checked')).map(cb => cb.value);
    if (!sel.length) return alert('Select rows to delete.');
    if (!confirm(`Delete ${sel.length} selected profiles?`)) return;
    
    const { liLeads } = await chrome.storage.local.get('liLeads');
    const remaining = (liLeads || []).filter(l => !sel.includes(l.id));
    await chrome.storage.local.set({ liLeads: remaining });
    if (liCheckAll) liCheckAll.checked = false;
  });

  liSearch?.addEventListener('input', (e) => {
    chrome.storage.local.get('liLeads', (d) => {
      renderLinkedInTable(d.liLeads || [], e.target.value);
    });
  });
}

function handleLinkedInUpdate(s) {
  const { status, collected, newLeads, message } = s;
  
  if (status === 'error_login') {
    if (el('liLoginWarn')) el('liLoginWarn').style.display = 'block';
    // Let the config stay visible so they can click search again
  } else {
    if (el('liLoginWarn')) el('liLoginWarn').style.display = 'none';
  }

  if (el('liConfig')) el('liConfig').style.display = 'block';

  if (status === 'running') {
    if (el('btnStartLinkedIn')) el('btnStartLinkedIn').style.display = 'none';
    if (el('btnStopLinkedIn'))  el('btnStopLinkedIn').style.display = 'inline-flex';
    if (el('liStatusRow')) el('liStatusRow').style.display = 'flex';
  } else {
    if (el('btnStartLinkedIn')) el('btnStartLinkedIn').style.display = 'inline-flex';
    if (el('btnStopLinkedIn'))  el('btnStopLinkedIn').style.display = 'none';
  }

  if (el('liCollectedNum')) el('liCollectedNum').textContent = collected || 0;
  if (el('liMsg')) el('liMsg').textContent = message || '';
}

function renderLinkedInTable(leads, filterQuery = '') {
  const wrap = el('liResultsWrap');
  const empty = el('liEmpty');
  if (!wrap || !empty) return;

  if (!leads || !leads.length) {
    wrap.style.display = 'none';
    empty.style.display = 'block';
    return;
  }

  wrap.style.display = 'block';
  empty.style.display = 'none';

  let displayLeads = leads;
  if (filterQuery) {
    const q = filterQuery.toLowerCase();
    displayLeads = leads.filter(l => 
      (l.name||'').toLowerCase().includes(q) || 
      (l.title||'').toLowerCase().includes(q) || 
      (l.company||'').toLowerCase().includes(q)
    );
  }

  if (el('liResultCount')) el('liResultCount').textContent = `${displayLeads.length} profiles`;

  const tbody = el('liTbody');
  if (!tbody) return;

  tbody.innerHTML = displayLeads.map(l => `
    <tr>
      <td class="tc"><input type="checkbox" class="li-row-chk" value="${l.id}"></td>
      <td title="${l.name || ''}"><b>${l.name || ''}</b></td>
      <td title="${l.title || ''}">${l.title || ''}</td>
      <td title="${l.company || ''}">${l.company || ''}</td>
      <td title="${l.location || ''}">${l.location || ''}</td>
      <td>${l.email ? `✓ ${l.email}` : '<span style="color:#6e7681">-</span>'}</td>
      <td>${l.phone ? `✓ ${l.phone}` : '<span style="color:#6e7681">-</span>'}</td>
      <td>${l.linkedinUrl ? `<a href="${l.linkedinUrl}" target="_blank">View ↗</a>` : ''}</td>
    </tr>
  `).join('');
}

function exportLinkedIn(leads) {
  const rows = ['Name,Title,Company,Location,Email,Phone,LinkedIn URL'];
  leads.forEach(l => {
    rows.push(`"${(l.name||'').replace(/"/g,'""')}","${(l.title||'').replace(/"/g,'""')}","${(l.company||'').replace(/"/g,'""')}","${(l.location||'').replace(/"/g,'""')}","${l.email||''}","${l.phone||''}","${l.linkedinUrl||''}"`);
  });
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'linkedin_leads.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ─── TRUSTPILOT TAB ──────────────────────────────────────────────────────────

function setupTrustpilot() {
  const btnStart  = el('btnStartTrustpilot');
  const btnStop   = el('btnStopTrustpilot');
  const btnExport = el('btnExportTrustpilot');
  const btnEnrich = el('btnEnrichTrustpilot');
  const tpCheckAll= el('tpCheckAll');
  const btnDelSel = el('btnTpDelSel');
  const tpSearch  = el('tpSearch');

  chrome.storage.local.get(['tpStatus', 'tpLeads'], (data) => {
    handleTrustpilotUpdate(data.tpStatus || {});
    renderTrustpilotTable(data.tpLeads || []);
  });

  el('btnGotoResultsFromTp')?.addEventListener('click', () => switchTab('results'));

  btnStart?.addEventListener('click', () => {
    if (!requireNbApiKey()) return;
    const kw  = el('tpKeyword').value.trim();
    const loc = el('tpLocation').value.trim();
    if (!kw && !loc) { alert('Enter a keyword, location, or Trustpilot search URL.'); return; }

    const limit = parseInt(el('tpLimit').value, 10) || 0;

    let searchUrl = '';
    if (kw.startsWith('http://') || kw.startsWith('https://')) {
      searchUrl = kw;
    } else {
      const queryStr = (kw + ' ' + loc).trim();
      searchUrl = `https://www.trustpilot.com/search?experiment=semantic_search_enabled&query=${encodeURIComponent(queryStr)}`;
    }

    chrome.runtime.sendMessage({
      action: 'startTrustpilotMain',
      url: searchUrl,
      limit: limit
    });
  });

  btnStop?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'stopTrustpilotMain' });
  });

  btnEnrich?.addEventListener('click', async () => {
    const { tpLeads } = await chrome.storage.local.get('tpLeads');
    if (!tpLeads || !tpLeads.length) return alert('No Trustpilot leads to enrich.');
    const missing = tpLeads.filter(l => !l.email || !l.phone).length;
    if (!missing) return alert('All leads already have email & phone!');
    if (!confirm(`Enrich ${missing} Trustpilot business leads with missing data?\n\nThis will search Google & Bing for their emails & phone numbers.`)) return;
    
    isEnriching = true;
    const threads = parseInt(el('enrichThreadsTrustpilot')?.value || '3');
    chrome.runtime.sendMessage({ action: 'startEnrich', targetKey: 'tpLeads', threads: threads });
    btnEnrich.style.display = 'none';
  });

  btnExport?.addEventListener('click', async () => {
    const { tpLeads } = await chrome.storage.local.get('tpLeads');
    if (!tpLeads || !tpLeads.length) return alert('No Trustpilot data to export.');
    exportTrustpilot(tpLeads);
  });

  const btnSync = el('btnSyncTrustpilot');
  btnSync?.addEventListener('click', async () => {
    if (!requireNbApiKey()) return;
    const { tpLeads } = await chrome.storage.local.get('tpLeads');
    if (!tpLeads || !tpLeads.length) return alert('No Trustpilot leads to sync.');
    
    const sel = Array.from(document.querySelectorAll('.tp-row-chk:checked')).map(cb => cb.value);
    let toSync = tpLeads;
    if (sel.length > 0) {
      toSync = tpLeads.filter(l => sel.includes(l.trustpilotUrl || l.website || l.name));
    }

    btnSync.disabled = true;
    btnSync.textContent = 'Syncing...';

    try {
      const items = toSync.map(l => ({
        name:     l.name     || '',
        phone:    l.phone    || '',
        address:  l.address  || '',
        website:  l.website  || '',
        category: l.category || '',
        rating:   String(l.rating   || ''),
        reviews:  String(l.reviews  || ''),
        email:    l.email    || '',
        keyword:  l.keyword  || '',
        platform: 'trustpilot',
      }));

      const res = await fetch(`${nbServerUrl}/api/leads/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': nbApiKey },
        body: JSON.stringify({ leads: items })
      });

      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          const ins = json.inserted || 0;
          const upd = json.updated || 0;
          alert(`Successfully synced ${toSync.length} Trustpilot leads to NexBotix Lead Management!\n\n• New leads: ${ins}\n• Updated leads: ${upd}`);
          if (json.data) nbRenderStats(json.data);
        } else {
          alert('Failed to sync leads: ' + (json.error || 'Unknown error'));
        }
      } else {
        alert(`Failed to sync leads: Server returned ${res.status}`);
      }
    } catch (err) {
      alert('Failed to sync: ' + err.message);
    } finally {
      btnSync.disabled = false;
      btnSync.textContent = 'Sync to NexBotix';
    }
  });

  // Bulk Delete
  tpCheckAll?.addEventListener('change', (e) => {
    const isChecked = e.target.checked;
    document.querySelectorAll('.tp-row-chk').forEach(cb => cb.checked = isChecked);
  });

  btnDelSel?.addEventListener('click', async () => {
    const sel = Array.from(document.querySelectorAll('.tp-row-chk:checked')).map(cb => cb.value);
    if (!sel.length) return alert('Select rows to delete.');
    if (!confirm(`Delete ${sel.length} selected leads?`)) return;
    
    const { tpLeads } = await chrome.storage.local.get('tpLeads');
    const remaining = (tpLeads || []).filter(l => !sel.includes(l.trustpilotUrl || l.website || l.name));
    await chrome.storage.local.set({ tpLeads: remaining });
    if (tpCheckAll) tpCheckAll.checked = false;
  });

  tpSearch?.addEventListener('input', (e) => {
    chrome.storage.local.get('tpLeads', (d) => {
      renderTrustpilotTable(d.tpLeads || [], e.target.value);
    });
  });
}

function handleTrustpilotUpdate(s) {
  const row    = el('tpStatusRow');
  const numColl= el('tpCollectedNum');
  const msgEl  = el('tpMsg');

  if (row) row.style.display = s.status ? 'flex' : 'none';
  if (numColl) numColl.textContent = s.collected || 0;
  if (msgEl)   msgEl.textContent   = s.message || '';

  if (s.status === 'running') {
    if (el('btnStartTrustpilot')) el('btnStartTrustpilot').style.display = 'none';
    if (el('btnStopTrustpilot'))  el('btnStopTrustpilot').style.display = 'inline-flex';
  } else {
    if (el('btnStartTrustpilot')) el('btnStartTrustpilot').style.display = 'inline-flex';
    if (el('btnStopTrustpilot'))  el('btnStopTrustpilot').style.display = 'none';
  }
}

function renderTrustpilotTable(leads, filterQuery = '') {
  const wrap  = el('tpResultsWrap');
  const empty = el('tpEmpty');
  const count = el('tpResultCount');
  const tbody = el('tpTbody');

  if (!leads || !leads.length) {
    if (wrap) wrap.style.display = 'none';
    if (empty) empty.style.display = 'block';
    return;
  }

  if (wrap) wrap.style.display = 'block';
  if (empty) empty.style.display = 'none';

  let displayLeads = leads;
  if (filterQuery.trim()) {
    const q = filterQuery.toLowerCase();
    displayLeads = leads.filter(l => 
      (l.name || '').toLowerCase().includes(q) ||
      (l.website || '').toLowerCase().includes(q) ||
      (l.category || '').toLowerCase().includes(q) ||
      (l.address || '').toLowerCase().includes(q) ||
      (l.email || '').toLowerCase().includes(q)
    );
  }

  if (count) count.textContent = `${displayLeads.length} leads`;
  if (!tbody) return;

  tbody.innerHTML = displayLeads.map((l, i) => {
    const id = l.trustpilotUrl || l.website || l.name || String(i);
    return `
      <tr>
        <td class="tc"><input type="checkbox" class="tp-row-chk" value="${id}"></td>
        <td title="${l.name || ''}"><b>${l.name || ''}</b></td>
        <td title="${l.website || ''}">${l.website ? `<a href="${l.website}" target="_blank" style="color:#00b67a">${l.website} ↗</a>` : ''}</td>
        <td>${l.rating ? `⭐ ${l.rating}` : '<span style="color:#6e7681">0.0</span>'}</td>
        <td>${l.reviews != null ? l.reviews : 0}</td>
        <td title="${l.category || ''}">${l.category || ''}</td>
        <td title="${l.address || ''}">${l.address || ''}</td>
        <td>${l.email ? `✓ ${l.email}` : '<span style="color:#6e7681">-</span>'}</td>
        <td>${l.phone ? `✓ ${l.phone}` : '<span style="color:#6e7681">-</span>'}</td>
      </tr>
    `;
  }).join('');
}

function exportTrustpilot(leads) {
  const rows = ['Company Name,Website,Rating,Reviews,Category,Location,Email,Phone,Trustpilot URL'];
  leads.forEach(l => {
    rows.push(`"${(l.name||'').replace(/"/g,'""')}","${(l.website||'').replace(/"/g,'""')}","${l.rating||'0.0'}","${l.reviews||'0'}","${(l.category||'').replace(/"/g,'""')}","${(l.address||'').replace(/"/g,'""')}","${l.email||''}","${l.phone||''}","${l.trustpilotUrl||''}"`);
  });
  const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'trustpilot_leads.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
// \u2500\u2500 NexBotix Integration \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550

let nbApiKey    = '';
let nbServerUrl = 'https://nexbotix.online';
let nbConnected = false;

async function setupNexBotix() {
  const data = await chrome.storage.local.get(['nb_api_key', 'nb_server_url']);
  nbApiKey    = data.nb_api_key    || '';
  nbServerUrl = data.nb_server_url || 'https://nexbotix.online';

  if (el('nbApiKeyInput'))    el('nbApiKeyInput').value    = nbApiKey;
  if (el('nbServerUrlInput')) el('nbServerUrlInput').value = nbServerUrl;

  el('btnNbSave')?.addEventListener('click', async () => {
    nbApiKey    = (el('nbApiKeyInput')?.value    || '').trim();
    nbServerUrl = (el('nbServerUrlInput')?.value || '').trim();
    await chrome.storage.local.set({ nb_api_key: nbApiKey, nb_server_url: nbServerUrl });
    nbFetchStats();
  });

  el('btnNbRefresh')?.addEventListener('click', () => nbFetchStats());

  async function performNbSync(btnId) {
    const { leads, liLeads, tpLeads } = await chrome.storage.local.get(['leads', 'liLeads', 'tpLeads']);
    const combinedLeads = [
      ...(allLeads || leads || []),
      ...(liLeads || []),
      ...(tpLeads || [])
    ];

    if (!combinedLeads || combinedLeads.length === 0) {
      alert('No leads to sync. Scrape some listings first.');
      return;
    }

    const selectedCbs = document.querySelectorAll('input[type="checkbox"]:checked:not(#checkAll):not(#liCheckAll):not(#tpCheckAll)');
    let leadsToSync = [];
    const selectedVals = new Set();

    if (selectedCbs.length > 0) {
      selectedCbs.forEach(cb => {
        const id = cb.dataset?.id || cb.getAttribute('value');
        if (id && id !== 'on') {
          selectedVals.add(String(id));
        } else if (cb.value && cb.value !== 'on') {
          selectedVals.add(String(cb.value));
        }
      });
    }

    if (typeof selectedLeadIds !== 'undefined' && selectedLeadIds && selectedLeadIds.size > 0) {
      selectedLeadIds.forEach(id => selectedVals.add(String(id)));
    }

    if (selectedVals.size > 0) {
      leadsToSync = combinedLeads.filter(l => 
        selectedVals.has(String(l.id)) || 
        selectedVals.has(String(l.trustpilotUrl)) || 
        selectedVals.has(String(l.website)) || 
        selectedVals.has(String(l.name))
      );
    } else {
      leadsToSync = combinedLeads;
    }

    if (leadsToSync.length === 0) {
      alert('No leads selected to sync.');
      return;
    }

    const btn = el(btnId);
    const originalText = btn ? btn.textContent : 'Sync';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Syncing...';
    }
    try {
      const items = leadsToSync.map(l => ({
        name:     l.name     || '',
        phone:    l.phone    || '',
        address:  l.address  || '',
        website:  l.website  || '',
        category: l.category || '',
        rating:   String(l.rating   || ''),
        reviews:  String(l.reviews  || ''),
        email:    l.email    || '',
        keyword:  l.keyword  || '',
        platform: l.platform || selectedPlatform || 'bing',
      }));
      const res = await fetch(`${nbServerUrl}/api/leads/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': nbApiKey },
        body: JSON.stringify({ leads: items })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          const ins = json.inserted || 0;
          const upd = json.updated || 0;
          alert(`Successfully synced leads to NexBotix!\n\n• New leads: ${ins}\n• Updated leads: ${upd}`);
          const stats = json.data || json.stats;
          if (stats) nbRenderStats(stats);
        } else {
          alert('Failed to sync leads: ' + (json.error || 'Unknown error'));
        }
      } else {
        alert(`Failed to sync leads: Server returned ${res.status}`);
      }
    } catch (err) {
      alert('Failed to sync leads: ' + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    }
  }

  el('btnNbSync')?.addEventListener('click', () => performNbSync('btnNbSync'));
  el('btnNbSyncDirect')?.addEventListener('click', () => performNbSync('btnNbSyncDirect'));

  if (nbApiKey) nbFetchStats();
  else nbRenderStatus(false);

  updateCampNbBanner();
}

async function nbFetchStats() {
  if (!nbApiKey) { nbRenderStatus(false); return; }
  try {
    const res = await fetch(`${nbServerUrl}/api/v1/leads/stats`, {
      headers: { 'X-API-Key': nbApiKey }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.success && json.data) {
      nbConnected = true;
      nbRenderStatus(true);
      nbRenderStats(json.data);
      await chrome.storage.local.set({ nb_stats: json.data });
    } else {
      nbConnected = false;
      nbRenderStatus(false);
    }
  } catch {
    nbConnected = false;
    nbRenderStatus(false);
  }
  updateCampNbBanner();
  checkQuoraSubscription();
}

function nbRenderStatus(connected) {
  const dot   = el('nbStatusDot');
  const icon  = el('nbConnIcon');
  const title = el('nbConnTitle');
  const sub   = el('nbConnSub');
  const banner = el('nbConnBanner');

  if (dot) dot.style.background = connected ? '#22c55e' : '#ef4444';
  if (banner) banner.style.background = connected ? 'rgba(16,185,129,.1)' : 'rgba(239,68,68,.1)';
  if (banner) banner.style.borderColor = connected ? 'rgba(16,185,129,.3)' : 'rgba(239,68,68,.3)';
  if (icon)   icon.textContent  = connected ? '\uD83D\uDFE2' : '\uD83D\uDD34';
  if (title)  title.textContent = connected ? 'Connected to NexBotix' : 'Not Connected';
  if (sub)    sub.textContent   = connected ? `Sending to ${nbServerUrl}` : 'Enter your API key below to connect';
}

function nbRenderStats(stats) {
  const usage   = el('nbUsageSection');
  const label   = el('nbUsageLabel');
  const bar     = el('nbUsageBar');
  const total   = el('nbTotalCount');
  const limLabel = el('nbTotalLimitLabel');

  if (!usage) return;
  usage.style.display = 'block';

  const pct = stats.dailyLimit > 0 ? Math.min(100, Math.round(stats.todayCount / stats.dailyLimit * 100)) : 0;
  if (label)    label.textContent    = `${stats.todayCount} / ${stats.dailyLimit}`;
  if (bar)      bar.style.width      = pct + '%';
  if (bar)      bar.style.background = pct >= 90 ? 'linear-gradient(90deg,#ef4444,#f97316)' : 'linear-gradient(90deg,#7c3aed,#a855f7)';
  if (total)    total.textContent    = stats.totalCount;
  if (limLabel) limLabel.textContent = stats.totalLimit === -1 ? 'Unlimited (Pro)' : `Limit: ${stats.totalLimit}`;
}

// Called when new leads arrive from scraping \u2014 pushes batch to NexBotix
async function nbSendLeads(newLeads) {
  if (!nbApiKey || !newLeads || newLeads.length === 0) return;
  try {
    const items = newLeads.map(l => ({
      name:     l.name     || '',
      phone:    l.phone    || '',
      address:  l.address  || '',
      website:  l.website  || '',
      category: l.category || '',
      rating:   String(l.rating   || ''),
      reviews:  String(l.reviews  || ''),
      email:    l.email    || '',
      keyword:  l.keyword  || '',
      platform: l.platform || 'bing',
    }));
    const res = await fetch(`${nbServerUrl}/api/leads/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': nbApiKey },
      body: JSON.stringify({ leads: items })
    });
    if (res.ok) {
      const json = await res.json();
      if (json.data) nbRenderStats(json.data);
    }
  } catch { /* silent \u2014 don't block the UI */ }
}

// \u2500\u2500 NexBotix Email Campaign \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

async function nbSendEmailCampaign(contacts, subject, bodyHtml, delayMs) {
  const total = contacts.length;
  let sent = 0, failed = 0;

  for (let i = 0; i < contacts.length; i += 50) {
    const batch = contacts.slice(i, i + 50);
    try {
      await fetch(`${nbServerUrl}/api/v1/email/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': nbApiKey },
        body: JSON.stringify({
          contacts: batch.map(c => ({ email: c.email, name: c.name || '' })),
          message: { subject, bodyHtml }
        })
      }).then(r => r.json()).then(j => { sent += j.sent || 0; failed += j.failed || 0; });
    } catch { failed += batch.length; }

    // Update campaign progress
    const pending = total - sent - failed;
    chrome.storage.local.set({ campStatus: { sent, failed, pending, status: pending > 0 ? 'running' : 'done' } });

    if (i + 50 < contacts.length) await sleep(delayMs);
  }

  chrome.storage.local.set({ campStatus: { sent, failed, pending: 0, status: 'done' } });
}

// \u2500\u2500 NexBotix WhatsApp Campaign \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

let waRunning = false;

function setupCampaignTypeToggle() {
  el('btnCampEmail')?.addEventListener('click', () => {
    el('campEmailSection').style.display = 'block';
    el('campWaSection').style.display    = 'none';
    el('btnCampEmail').classList.add('active');
    el('btnCampWhatsApp').classList.remove('active');
    updateRecipientCount();
  });

  el('btnCampWhatsApp')?.addEventListener('click', () => {
    el('campEmailSection').style.display = 'none';
    el('campWaSection').style.display    = 'block';
    el('btnCampEmail').classList.remove('active');
    el('btnCampWhatsApp').classList.add('active');
    updateWaRecipientCount();
  });

  el('btnStartWaCamp')?.addEventListener('click', startWhatsAppCampaign);
  el('btnStopWaCamp')?.addEventListener('click',  () => { waRunning = false; });
}

function updateWaRecipientCount() {
  const count = allLeads.filter(l => l.phone).length;
  if (el('waRecipientInfo')) el('waRecipientInfo').textContent = `${count} leads with phone`;
}

async function startWhatsAppCampaign() {
  if (!nbApiKey) { alert('Please connect NexBotix first (NexBotix tab \u2192 Save & Connect).'); return; }
  const message = el('waMsg')?.value?.trim();
  if (!message) { alert('Please enter a message.'); return; }
  const contacts = allLeads.filter(l => l.phone);
  if (!contacts.length) { alert('No leads with phone numbers.'); return; }
  const delayMs = parseInt(el('waCampDelay')?.value) || 5000;
  if (!confirm(`Send WhatsApp message to ${contacts.length} contacts?\n\nDelay: ${delayMs / 1000}s between sends.`)) return;

  waRunning = true;
  el('btnStartWaCamp').style.display = 'none';
  el('btnStopWaCamp').style.display  = 'inline-flex';
  el('waCampProgress').style.display = 'block';

  let sent = 0, failed = 0;
  const total = contacts.length;

  for (let i = 0; i < contacts.length; i += 50) {
    if (!waRunning) break;
    const batch = contacts.slice(i, i + 50);

    try {
      const res = await fetch(`${nbServerUrl}/api/v1/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': nbApiKey },
        body: JSON.stringify({
          contacts: batch.map(c => ({ phone: c.phone, name: c.name || '' })),
          message:  { text: message.replace(/\{\{name\}\}/gi, '{name}').replace(/\{\{phone\}\}/gi, '{phone}').replace(/\{\{address\}\}/gi, '{address}') }
        })
      });
      const j = await res.json();
      sent   += j.sent   || 0;
      failed += j.failed || 0;
    } catch { failed += batch.length; }

    const pending = total - sent - failed;
    if (el('waSent'))    el('waSent').textContent    = sent;
    if (el('waFailed'))  el('waFailed').textContent  = failed;
    if (el('waPending')) el('waPending').textContent = pending;
    const pct = Math.round((sent + failed) / total * 100);
    if (el('waBar'))     el('waBar').style.width     = pct + '%';
    if (el('waCurrent')) el('waCurrent').textContent = `Processing batch ${Math.floor(i / 50) + 1}\u2026`;

    if (i + 50 < contacts.length) await sleep(delayMs);
  }

  if (el('waCurrent')) el('waCurrent').textContent = waRunning ? `Done \u2014 ${sent} sent, ${failed} failed` : 'Stopped.';
  el('btnStartWaCamp').style.display = 'inline-flex';
  el('btnStopWaCamp').style.display  = 'none';
  waRunning = false;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function updateCampNbBanner() {
  const warn  = el('campNbWarn');
  const conn  = el('campNbConnected');
  if (!warn || !conn) return;
  warn.style.display = nbConnected ? 'none'  : 'block';
  conn.style.display = nbConnected ? 'block' : 'none';
}

// ─── Quora Backlink Automation ────────────────────────────────────────────────
let quoraBase64Image = '';

async function setupQuora() {
  const saved = await chrome.storage.local.get([
    'quora_backlink_url',
    'quora_auto_target_blog',
    'quora_image_name',
    'quora_image_base64',
    'quora_auto_generate_image',
    'quora_schedule',
    'quora_max_per_day'
  ]);
  
  if (saved.quora_backlink_url && el('quoraBacklinkUrl')) {
    el('quoraBacklinkUrl').value = saved.quora_backlink_url;
  }
  if (el('quoraAutoTargetBlog')) {
    el('quoraAutoTargetBlog').checked = !!saved.quora_auto_target_blog;
    if (saved.quora_auto_target_blog && el('quoraBacklinkUrl')) {
      el('quoraBacklinkUrl').disabled = true;
      el('quoraBacklinkUrl').placeholder = 'Auto-targeting latest SEO blog post...';
    }
  }
  if (saved.quora_image_name && el('quoraImageName')) {
    el('quoraImageName').textContent = saved.quora_image_name;
  }
  if (saved.quora_image_base64) {
    quoraBase64Image = saved.quora_image_base64;
  }
  if (el('quoraAutoGenerateImage')) {
    el('quoraAutoGenerateImage').checked = !!saved.quora_auto_generate_image;
  }
  if (el('quoraSchedule')) {
    el('quoraSchedule').value = saved.quora_schedule || 'manual';
  }
  if (el('quoraMaxPerDay')) {
    el('quoraMaxPerDay').value = saved.quora_max_per_day || 3;
  }

  // Check subscription plan on init
  checkQuoraSubscription();

  el('quoraBacklinkUrl')?.addEventListener('input', (e) => {
    chrome.storage.local.set({ quora_backlink_url: e.target.value });
  });

  el('quoraAutoTargetBlog')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    chrome.storage.local.set({ quora_auto_target_blog: checked });
    if (el('quoraBacklinkUrl')) {
      el('quoraBacklinkUrl').disabled = checked;
      el('quoraBacklinkUrl').placeholder = checked ? 'Auto-targeting latest SEO blog post...' : 'e.g. https://nexbotix.online';
    }
  });

  el('quoraAutoGenerateImage')?.addEventListener('change', (e) => {
    chrome.storage.local.set({ quora_auto_generate_image: e.target.checked });
  });

  el('quoraSchedule')?.addEventListener('change', (e) => {
    const schedule = e.target.value;
    chrome.storage.local.set({ quora_schedule: schedule });
    chrome.runtime.sendMessage({ action: 'updateQuoraSchedule', schedule });
  });

  el('quoraMaxPerDay')?.addEventListener('input', (e) => {
    let val = parseInt(e.target.value, 10);
    if (isNaN(val) || val < 1) val = 1;
    if (val > 3) val = 3;
    e.target.value = val;
    chrome.storage.local.set({ quora_max_per_day: val });
  });

  el('btnQuoraUpload')?.addEventListener('click', () => {
    el('quoraImage')?.click();
  });

  el('quoraImage')?.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (el('quoraImageName')) {
      el('quoraImageName').textContent = file.name;
    }
    chrome.storage.local.set({ quora_image_name: file.name });

    const reader = new FileReader();
    reader.onload = function(evt) {
      quoraBase64Image = evt.target.result;
      chrome.storage.local.set({ quora_image_base64: quoraBase64Image });
    };
    reader.readAsDataURL(file);
  });

  el('btnStartQuora')?.addEventListener('click', async () => {
    const backlinkUrl = (el('quoraBacklinkUrl')?.value || '').trim();
    const autoGenImage = !!el('quoraAutoGenerateImage')?.checked;
    const autoTargetBlog = !!el('quoraAutoTargetBlog')?.checked;
    
    if (!backlinkUrl && !autoTargetBlog) {
      alert('Please provide a Target Backlink URL or check "Auto-target latest generated blog post".');
      return;
    }

    const statusEl = el('quoraStatus');
    const startBtn = el('btnStartQuora');

    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.style.background = 'rgba(124,58,237,0.1)';
      statusEl.style.color = '#a78bfa';
      statusEl.style.borderColor = 'rgba(124,58,237,0.2)';
      statusEl.textContent = 'Launching browser and starting Quora automation... Please wait.';
    }
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.textContent = 'Automating...';
    }

    chrome.runtime.sendMessage({
      action: 'startQuora',
      backlinkUrl,
      image: quoraBase64Image,
      autoGenImage
    }, (res) => {
      if (startBtn) {
        startBtn.disabled = false;
        startBtn.textContent = 'Start Quora Automation';
      }

      if (chrome.runtime.lastError) {
        if (statusEl) {
          statusEl.style.background = 'rgba(239,68,68,0.1)';
          statusEl.style.color = '#f87171';
          statusEl.style.borderColor = 'rgba(239,68,68,0.2)';
          statusEl.textContent = 'Error: ' + chrome.runtime.lastError.message;
        }
      } else if (res && res.ok) {
        if (statusEl) {
          statusEl.style.background = 'rgba(16,185,129,0.1)';
          statusEl.style.color = '#34d399';
          statusEl.style.borderColor = 'rgba(16,185,129,0.2)';
          statusEl.innerHTML = `Success! Answer posted successfully.<br><a href="${res.postUrl}" target="_blank" style="color:#34d399;text-decoration:underline;word-break:break-all;">${res.postUrl}</a>`;
        }
        fetchQuoraLogs();
      } else {
        if (statusEl) {
          statusEl.style.background = 'rgba(239,68,68,0.1)';
          statusEl.style.color = '#f87171';
          statusEl.style.borderColor = 'rgba(239,68,68,0.2)';
          statusEl.textContent = 'Error: ' + (res ? res.error : 'Unknown error occurred.');
        }
      }
    });
  });

  el('btnRefreshQuoraLogs')?.addEventListener('click', fetchQuoraLogs);

  const savedTab = await chrome.storage.local.get(['activeTab']);
  if (savedTab.activeTab === 'quora') {
    fetchQuoraLogs();
  }
}

async function fetchQuoraLogs() {
  const tbody = el('quoraLogsBody');
  if (!tbody) return;

  const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
  const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
  const apiKey = storage.nb_api_key;

  if (!apiKey) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">NexBotix API Key not found. Please set it in NexBotix tab.</td></tr>`;
    return;
  }

  tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#94a3b8;">Loading history...</td></tr>`;

  try {
    const res = await fetch(`${serverUrl}/api/v1/quora/logs`, {
      headers: { 'X-API-Key': apiKey }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.success && json.data) {
      if (json.data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#64748b;">No history logs found</td></tr>`;
        return;
      }
      tbody.innerHTML = json.data.map(log => {
        const dateStr = new Date(log.createdAt).toLocaleDateString();
        const statusColor = log.status === 'success' ? '#10b981' : '#ef4444';
        const linkHtml = log.postUrl 
          ? `<a href="${log.postUrl}" target="_blank" style="color:#a78bfa;text-decoration:underline;">View Link</a>`
          : (log.errorMsg ? `<span title="${log.errorMsg}" style="color:#ef4444;cursor:help;">Hover for Error</span>` : '-');
          
        return `
          <tr style="border-bottom:1px solid #1e293b;">
            <td style="padding:8px 10px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${log.question}">${log.question}</td>
            <td style="padding:8px 10px;color:${statusColor};font-weight:600;">${log.status.toUpperCase()}</td>
            <td style="padding:8px 10px;">${linkHtml}</td>
          </tr>
        `;
      }).join('');
    } else {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">Failed to fetch history</td></tr>`;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">Error: ${err.message}</td></tr>`;
  }
}

async function checkQuoraSubscription() {
  const noticeEl = el('quoraPlanNotice');
  if (!noticeEl) return;

  const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
  const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
  const apiKey = storage.nb_api_key;

  if (!apiKey) {
    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(239,68,68,0.1)';
    noticeEl.style.color = '#f87171';
    noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
    noticeEl.innerHTML = `❌ NexBotix API Key required to check plan.`;
    return;
  }

  try {
    const res = await fetch(`${serverUrl}/api/v1/quora/logs`, {
      headers: { 'X-API-Key': apiKey }
    });
    
    if (res.status === 403) {
      const json = await res.json().catch(() => ({}));
      if (json.error === 'service_not_active') {
        noticeEl.style.display = 'flex';
        noticeEl.style.background = 'rgba(239,68,68,0.1)';
        noticeEl.style.color = '#f87171';
        noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
        noticeEl.innerHTML = `❌ Requires Quora Pro Plan ($99/mo). <a href="https://nexbotix.online/pricing" target="_blank" style="color:#fca5a5;text-decoration:underline;">Upgrade here</a>`;
        
        const btnStart = el('btnStartQuora');
        if (btnStart) {
          btnStart.disabled = true;
          btnStart.textContent = 'Upgrade Plan to Automate';
          btnStart.style.background = '#475569';
        }
        return;
      }
    }

    // Subscribed or active!
    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(34,197,94,0.1)';
    noticeEl.style.color = '#4ade80';
    noticeEl.style.borderColor = 'rgba(34,197,94,0.2)';
    noticeEl.innerHTML = `✅ Quora Pro Plan Active ($99/mo)`;
    
    const btnStart = el('btnStartQuora');
    if (btnStart) {
      btnStart.disabled = false;
      btnStart.textContent = 'Start Quora Automation';
      btnStart.style.background = 'linear-gradient(135deg,#7c3aed,#6d28d9)';
    }
  } catch (e) {
    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(239,68,68,0.1)';
    noticeEl.style.color = '#f87171';
    noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
    noticeEl.innerHTML = `⚠️ Plan verification failed (connection error).`;
  }
}

// ─── Medium Backlink Automation ───────────────────────────────────────────────
let mediumBase64Image = '';

async function setupMedium() {
  const saved = await chrome.storage.local.get([
    'medium_backlink_url',
    'medium_auto_target_blog',
    'medium_topic',
    'medium_image_name',
    'medium_image_base64',
    'medium_auto_generate_image',
    'medium_schedule',
    'medium_max_per_day'
  ]);

  if (saved.medium_backlink_url && el('mediumBacklinkUrl')) {
    el('mediumBacklinkUrl').value = saved.medium_backlink_url;
  }
  if (el('mediumAutoTargetBlog')) {
    el('mediumAutoTargetBlog').checked = !!saved.medium_auto_target_blog;
    if (saved.medium_auto_target_blog && el('mediumBacklinkUrl')) {
      el('mediumBacklinkUrl').disabled = true;
      el('mediumBacklinkUrl').placeholder = 'Auto-targeting latest SEO blog post...';
    }
  }
  if (saved.medium_topic && el('mediumTopic')) {
    el('mediumTopic').value = saved.medium_topic;
  }
  if (saved.medium_image_name && el('mediumImageName')) {
    el('mediumImageName').textContent = saved.medium_image_name;
  }
  if (saved.medium_image_base64) {
    mediumBase64Image = saved.medium_image_base64;
  }
  if (el('mediumAutoGenerateImage')) {
    el('mediumAutoGenerateImage').checked = !!saved.medium_auto_generate_image;
  }
  if (el('mediumSchedule')) {
    el('mediumSchedule').value = saved.medium_schedule || 'manual';
  }
  if (el('mediumMaxPerDay')) {
    el('mediumMaxPerDay').value = saved.medium_max_per_day || 3;
  }

  checkMediumSubscription();

  el('mediumBacklinkUrl')?.addEventListener('input', (e) => {
    chrome.storage.local.set({ medium_backlink_url: e.target.value });
  });

  el('mediumAutoTargetBlog')?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    chrome.storage.local.set({ medium_auto_target_blog: checked });
    if (el('mediumBacklinkUrl')) {
      el('mediumBacklinkUrl').disabled = checked;
      el('mediumBacklinkUrl').placeholder = checked ? 'Auto-targeting latest SEO blog post...' : 'e.g. https://nexbotix.online';
    }
  });

  el('mediumTopic')?.addEventListener('input', (e) => {
    chrome.storage.local.set({ medium_topic: e.target.value });
  });

  el('mediumAutoGenerateImage')?.addEventListener('change', (e) => {
    chrome.storage.local.set({ medium_auto_generate_image: e.target.checked });
  });

  el('mediumSchedule')?.addEventListener('change', (e) => {
    const schedule = e.target.value;
    chrome.storage.local.set({ medium_schedule: schedule });
    chrome.runtime.sendMessage({ action: 'updateMediumSchedule', schedule });
  });

  el('mediumMaxPerDay')?.addEventListener('input', (e) => {
    let val = parseInt(e.target.value, 10);
    if (isNaN(val) || val < 1) val = 1;
    if (val > 3) val = 3;
    e.target.value = val;
    chrome.storage.local.set({ medium_max_per_day: val });
  });

  el('btnMediumUpload')?.addEventListener('click', () => {
    el('mediumImage')?.click();
  });

  el('mediumImage')?.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (el('mediumImageName')) {
      el('mediumImageName').textContent = file.name;
    }
    chrome.storage.local.set({ medium_image_name: file.name });

    const reader = new FileReader();
    reader.onload = (evt) => {
      mediumBase64Image = evt.target.result;
      chrome.storage.local.set({ medium_image_base64: mediumBase64Image });
    };
    reader.readAsDataURL(file);
  });

  el('btnStartMedium')?.addEventListener('click', async () => {
    let backlinkUrl = '';
    const autoGenImage = el('mediumAutoGenerateImage')?.checked || false;

    if (el('mediumAutoTargetBlog')?.checked) {
      const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
      const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
      const apiKey = storage.nb_api_key;
      if (!apiKey) {
        alert('API Key is required to fetch latest blog post URL.');
        return;
      }
      try {
        const res = await fetch(`${serverUrl}/api/v1/quora/latest-blog-post`, {
          headers: { 'X-API-Key': apiKey }
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.json();
        if (json.success && json.data && json.data.postUrl) {
          backlinkUrl = json.data.postUrl;
        } else {
          throw new Error('No published blog posts found. Please publish a blog first.');
        }
      } catch (e) {
        alert('Failed to get latest blog post URL: ' + e.message);
        return;
      }
    } else {
      backlinkUrl = el('mediumBacklinkUrl')?.value.trim() || '';
      if (!backlinkUrl) {
        alert('Please enter a target backlink URL.');
        return;
      }
    }

    const statusEl = el('mediumStatus');
    const startBtn = el('btnStartMedium');

    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.style.background = 'rgba(16,185,129,0.1)';
      statusEl.style.color = '#34d399';
      statusEl.style.borderColor = 'rgba(16,185,129,0.2)';
      statusEl.textContent = 'Launching browser and starting Medium automation... Please wait.';
    }
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.textContent = 'Automating...';
    }

    chrome.runtime.sendMessage({
      action: 'startMedium',
      backlinkUrl,
      image: mediumBase64Image,
      autoGenImage
    }, (res) => {
      if (startBtn) {
        startBtn.disabled = false;
        startBtn.textContent = 'Start Medium Automation';
      }

      if (chrome.runtime.lastError) {
        if (statusEl) {
          statusEl.style.background = 'rgba(239,68,68,0.1)';
          statusEl.style.color = '#f87171';
          statusEl.style.borderColor = 'rgba(239,68,68,0.2)';
          statusEl.textContent = 'Error: ' + chrome.runtime.lastError.message;
        }
      } else if (res && res.ok) {
        if (statusEl) {
          statusEl.style.background = 'rgba(16,185,129,0.1)';
          statusEl.style.color = '#34d399';
          statusEl.style.borderColor = 'rgba(16,185,129,0.2)';
          statusEl.innerHTML = `Success! Story posted successfully.<br><a href="${res.postUrl}" target="_blank" style="color:#34d399;text-decoration:underline;word-break:break-all;">${res.postUrl}</a>`;
        }
        fetchMediumLogs();
      } else {
        if (statusEl) {
          statusEl.style.background = 'rgba(239,68,68,0.1)';
          statusEl.style.color = '#f87171';
          statusEl.style.borderColor = 'rgba(239,68,68,0.2)';
          statusEl.textContent = 'Error: ' + (res ? res.error : 'Unknown error occurred.');
        }
      }
    });
  });

  el('btnRefreshMediumLogs')?.addEventListener('click', fetchMediumLogs);

  const savedTab = await chrome.storage.local.get(['activeTab']);
  if (savedTab.activeTab === 'medium') {
    fetchMediumLogs();
  }
}

async function fetchMediumLogs() {
  const tbody = el('mediumLogsBody');
  if (!tbody) return;

  const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
  const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
  const apiKey = storage.nb_api_key;

  if (!apiKey) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">NexBotix API Key not found. Please set it in NexBotix tab.</td></tr>`;
    return;
  }

  tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#94a3b8;">Loading history...</td></tr>`;

  try {
    const res = await fetch(`${serverUrl}/api/v1/medium/logs`, {
      headers: { 'X-API-Key': apiKey }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.success && json.data) {
      if (json.data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#64748b;">No history logs found</td></tr>`;
        return;
      }
      tbody.innerHTML = json.data.map(log => {
        const dateStr = new Date(log.createdAt).toLocaleDateString();
        const statusColor = log.status === 'success' ? '#10b981' : '#ef4444';
        const linkHtml = log.postUrl 
          ? `<a href="${log.postUrl}" target="_blank" style="color:#10b981;text-decoration:underline;">View Link</a>`
          : (log.errorMsg ? `<span title="${log.errorMsg}" style="color:#ef4444;cursor:help;">Hover for Error</span>` : '-');
          
        return `
          <tr style="border-bottom:1px solid #1e293b;">
            <td style="padding:8px 10px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${log.title}">${log.title}</td>
            <td style="padding:8px 10px;color:${statusColor};font-weight:600;">${log.status.toUpperCase()}</td>
            <td style="padding:8px 10px;">${linkHtml}</td>
          </tr>
        `;
      }).join('');
    } else {
      tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">Failed to fetch history</td></tr>`;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:12px;color:#ef4444;">Error: ${err.message}</td></tr>`;
  }
}

async function checkMediumSubscription() {
  const noticeEl = el('mediumPlanNotice');
  if (!noticeEl) return;

  const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
  const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
  const apiKey = storage.nb_api_key;

  if (!apiKey) {
    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(239,68,68,0.1)';
    noticeEl.style.color = '#f87171';
    noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
    noticeEl.innerHTML = `❌ NexBotix API Key required to check plan.`;
    return;
  }

  try {
    const res = await fetch(`${serverUrl}/api/v1/medium/logs`, {
      headers: { 'X-API-Key': apiKey }
    });
    
    if (res.status === 403) {
      const json = await res.json().catch(() => ({}));
      if (json.error === 'service_not_active') {
        noticeEl.style.display = 'flex';
        noticeEl.style.background = 'rgba(239,68,68,0.1)';
        noticeEl.style.color = '#f87171';
        noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
        noticeEl.innerHTML = `❌ Requires Medium Pro Plan ($99/mo). <a href="https://nexbotix.online/pricing" target="_blank" style="color:#fca5a5;text-decoration:underline;">Upgrade here</a>`;
        
        const btnStart = el('btnStartMedium');
        if (btnStart) {
          btnStart.disabled = true;
          btnStart.textContent = 'Upgrade Plan to Automate';
          btnStart.style.background = '#475569';
        }
        return;
      }
    }

    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(34,197,94,0.1)';
    noticeEl.style.color = '#4ade80';
    noticeEl.style.borderColor = 'rgba(34,197,94,0.2)';
    noticeEl.innerHTML = `✅ Medium Pro Plan Active ($99/mo)`;
    
    const btnStart = el('btnStartMedium');
    if (btnStart) {
      btnStart.disabled = false;
      btnStart.textContent = 'Start Medium Automation';
      btnStart.style.background = 'linear-gradient(135deg,#059669,#10b981)';
    }
  } catch (e) {
    noticeEl.style.display = 'flex';
    noticeEl.style.background = 'rgba(239,68,68,0.1)';
    noticeEl.style.color = '#f87171';
    noticeEl.style.borderColor = 'rgba(239,68,68,0.2)';
    noticeEl.innerHTML = `⚠️ Plan verification failed (connection error).`;
  }
}
