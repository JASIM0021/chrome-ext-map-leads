// =============================================
// Background Service Worker — Dual Platform
// Supports Bing Maps & Google Maps
// =============================================

let sessions           = {};    // sessionId -> session object
let enrichRunning      = false;
let campRunning        = false;
let campPaused         = false;
let progressWindowId   = null;  // tracks the floating progress window
let currentPlatform    = 'bing';

/// Load sessions on startup
let sessionsLoaded = false;
let sessionsLoadingPromise = null;

function ensureSessionsLoaded() {
  if (sessionsLoaded) return Promise.resolve(sessions);
  if (sessionsLoadingPromise) return sessionsLoadingPromise;

  sessionsLoadingPromise = new Promise((resolve) => {
    chrome.storage.local.get(['sessions'], (data) => {
      sessions = data.sessions || {};
      // Set all previously running sessions to stopped on SW boot/restart
      let changed = false;
      Object.keys(sessions).forEach(id => {
        if (sessions[id].isRunning) {
          sessions[id].isRunning = false;
          sessions[id].status = 'stopped';
          sessions[id].message = 'Worker restarted.';
          changed = true;
        }
      });
      if (changed) {
        chrome.storage.local.set({ sessions });
      }
      sessionsLoaded = true;
      resolve(sessions);
    });
  });

  return sessionsLoadingPromise;
}

// Tab close listener to handle user manually closing Maps tabs
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === progressWindowId) {
    progressWindowId = null;
    return;
  }
  ensureSessionsLoaded().then(() => {
    const session = Object.values(sessions).find(s => s.tabId === tabId);
    if (session && session.isRunning) {
      session.isRunning = false;
      session.tabId = null;
      setSessionStatus(session.id, 'stopped', 'Tab was closed.');
      stopKeepalive();
    }
  });
});

// ─── Keepalive: prevent service-worker suspension ────────────────────────────
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'keepalive') {
    console.log('[BG] keepalive tick');
    return;
  }
  if (alarm.name === 'quora_alarm') {
    triggerScheduledQuora();
  }
  if (alarm.name === 'medium_alarm') {
    triggerScheduledMedium();
  }
});

function startKeepalive() {
  chrome.alarms.create('keepalive', { periodInMinutes: 0.4 }); // every ~24s
}
function stopKeepalive() {
  const activeSessions = Object.values(sessions).some(s => s.isRunning);
  if (!campRunning && !enrichRunning && !activeSessions) {
    chrome.alarms.clear('keepalive');
    console.log('[BG] keepalive cleared');
  }
}

// ─── Dedicated Windows for Scraping and Enrichment ───────────────────────────
let scrapingWindowPromise = null;
let enrichmentWindowPromise = null;

async function getScrapingWindow() {
  if (scrapingWindowPromise) {
    try {
      const winId = await scrapingWindowPromise;
      await chrome.windows.get(winId);
      return winId;
    } catch (_) {
      scrapingWindowPromise = null;
    }
  }

  scrapingWindowPromise = (async () => {
    const data = await chrome.storage.local.get(['scrapingWindowId', 'enrichIncognito']);
    let winId = data.scrapingWindowId || null;
    if (winId !== null) {
      try {
        await chrome.windows.get(winId);
        return winId;
      } catch (_) {
        winId = null;
      }
    }
    const wantIncognito = (data.enrichIncognito === true);
    try {
      const win = await chrome.windows.create({
        type: 'normal',
        focused: true,
        incognito: wantIncognito
      });
      await chrome.storage.local.set({ scrapingWindowId: win.id });
      return win.id;
    } catch (err) {
      console.warn('[BG] Failed to create scraping window with incognito:', wantIncognito, err);
      // Fallback to normal window
      const win = await chrome.windows.create({
        type: 'normal',
        focused: true,
        incognito: false
      });
      await chrome.storage.local.set({ scrapingWindowId: win.id });
      return win.id;
    }
  })();

  return scrapingWindowPromise;
}

async function getEnrichmentWindow() {
  if (enrichmentWindowPromise) {
    try {
      const winId = await enrichmentWindowPromise;
      await chrome.windows.get(winId);
      return winId;
    } catch (_) {
      enrichmentWindowPromise = null;
    }
  }

  enrichmentWindowPromise = (async () => {
    const data = await chrome.storage.local.get(['enrichmentWindowId', 'enrichIncognito']);
    let winId = data.enrichmentWindowId || null;
    if (winId !== null) {
      try {
        await chrome.windows.get(winId);
        return winId;
      } catch (_) {
        winId = null;
      }
    }
    const wantIncognito = (data.enrichIncognito === true);
    try {
      const win = await chrome.windows.create({
        type: 'normal',
        focused: false,
        incognito: wantIncognito
      });
      await chrome.storage.local.set({ enrichmentWindowId: win.id });
      return win.id;
    } catch (err) {
      console.warn('[BG] Failed to create enrichment window with incognito:', wantIncognito, err);
      // Fallback to normal window
      const win = await chrome.windows.create({
        type: 'normal',
        focused: false,
        incognito: false
      });
      await chrome.storage.local.set({ enrichmentWindowId: win.id });
      return win.id;
    }
  })();

  return enrichmentWindowPromise;
}

async function createOrUpdateScrapeTab(sessionId, url, active) {
  const winId = await getScrapingWindow();
  let tabId = null;
  const session = sessions[sessionId];
  if (session && session.tabId !== null) {
    try {
      const t = await chrome.tabs.get(session.tabId);
      if (t.windowId === winId) {
        tabId = session.tabId;
      }
    } catch (_) {}
  }

  if (!tabId) {
    const tabs = await chrome.tabs.query({ windowId: winId });
    const isGmaps = url.includes('google.com/maps');
    const existing = tabs.find(t => isGmaps ? t.url.includes('google.com/maps') : t.url.includes('bing.com/maps'));
    if (existing) {
      tabId = existing.id;
    }
  }

  if (tabId) {
    await chrome.tabs.update(tabId, { url, active });
    return tabId;
  } else {
    const tab = await chrome.tabs.create({ windowId: winId, url, active });
    try {
      const allTabs = await chrome.tabs.query({ windowId: winId });
      const blankTab = allTabs.find(t => t.url === 'about:blank' || t.url.startsWith('chrome://newtab'));
      if (blankTab && allTabs.length > 1) {
        await chrome.tabs.remove(blankTab.id);
      }
    } catch (_) {}
    return tab.id;
  }
}

async function createEnrichTab(url) {
  const winId = await getEnrichmentWindow();
  const tab = await chrome.tabs.create({ windowId: winId, url, active: false });
  try {
    const allTabs = await chrome.tabs.query({ windowId: winId });
    const blankTab = allTabs.find(t => t.url === 'about:blank' || t.url.startsWith('chrome://newtab'));
    if (blankTab && allTabs.length > 1) {
      await chrome.tabs.remove(blankTab.id);
    }
  } catch (_) {}
  return tab;
}

// ─── Progress Window ─────────────────────────────────────────────────────────
async function getProgressWindowId() {
  const data = await chrome.storage.local.get(['progressWindowId']);
  return data.progressWindowId || null;
}

async function setProgressWindowId(val) {
  await chrome.storage.local.set({ progressWindowId: val });
}

async function openProgressWindow() {
  let winId = await getProgressWindowId();
  if (winId !== null) {
    try {
      await chrome.windows.get(winId);
      chrome.windows.update(winId, { focused: true });
      return;
    } catch (_) {
      await setProgressWindowId(null);
    }
  }
  const win = await chrome.windows.create({
    url:    chrome.runtime.getURL('progress.html'),
    type:   'popup',
    width:  420,
    height: 560,
    top:    40,
    left:   40,
    focused: false
  });
  await setProgressWindowId(win.id);
}

async function closeProgressWindow() {
  let winId = await getProgressWindowId();
  if (winId === null) return;
  const activeSessions = Object.values(sessions).some(s => s.isRunning);
  if (campRunning || enrichRunning || activeSessions) return;
  try { await chrome.windows.remove(winId); } catch (_) {}
  await setProgressWindowId(null);
}

// Clean up references if user manually closes windows
chrome.windows.onRemoved.addListener(async (winId) => {
  const data = await chrome.storage.local.get(['progressWindowId', 'scrapingWindowId', 'enrichmentWindowId']);
  if (winId === data.progressWindowId) {
    await chrome.storage.local.set({ progressWindowId: null });
  }
  if (winId === data.scrapingWindowId) {
    await chrome.storage.local.set({ scrapingWindowId: null });
    scrapingWindowPromise = null;
  }
  if (winId === data.enrichmentWindowId) {
    await chrome.storage.local.set({ enrichmentWindowId: null });
    enrichmentWindowPromise = null;
  }
});

// ─── Message handlers ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessageAsync(msg, sender, sendResponse);
  return true; // Keep channel open for asynchronous responses
});

async function handleMessageAsync(msg, sender, sendResponse) {
  try {
    await ensureSessionsLoaded();

    if (msg.action === 'scrape') {
      const sessionId = 'session_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const newSession = {
        id: sessionId,
        platform: msg.platform || 'bing',
        keywords: msg.keywords || [],
        currentKeywordIdx: 0,
        limit: msg.limit != null ? msg.limit : 50,
        options: msg.options || {},
        delay: msg.delay || 2000,
        isRunning: true,
        tabId: null,
        collected: 0,
        total: msg.keywords ? msg.keywords.length : 0,
        status: 'loading',
        message: 'Starting search...',
        progress: 0,
        timestamp: Date.now()
      };

      sessions[sessionId] = newSession;
      await chrome.storage.local.set({ sessions });

      startKeepalive();

      if (newSession.keywords.length === 0) {
        startSessionMonitorMode(sessionId).catch(e => console.error('[BG] monitor error:', e));
      } else {
        startSessionNextKeyword(sessionId).catch(e => console.error('[BG] start error:', e));
      }
      sendResponse({ ok: true, sessionId });
      return;
    }

    if (msg.action === 'generateAnswer') {
      const { question, backlinkUrl } = msg;
      (async () => {
        try {
          const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
          const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
          const apiKey = storage.nb_api_key;
          
          if (!apiKey) {
            sendResponse({ ok: false, error: 'NexBotix API Key is missing. Set it in the extension settings.' });
            return;
          }
          
          const res = await fetch(`${serverUrl}/api/v1/quora/generate-answer`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-API-Key': apiKey
            },
            body: JSON.stringify({ question, backlinkUrl })
          });
          
          const json = await res.json();
          if (json && json.success) {
            sendResponse({ ok: true, data: json.data });
          } else {
            sendResponse({ ok: false, error: json.error || 'Failed to generate answer via NexBotix AI' });
          }
        } catch (e) {
          sendResponse({ ok: false, error: 'Connection error: ' + e.message });
        }
      })();
      return true; // Keep message channel open for async response
    }

    if (msg.action === 'startQuora') {
      (async () => {
        let backlinkUrl = msg.backlinkUrl;
        const autoGenImage = msg.autoGenImage;
        const image = msg.image;

        const storageData = await chrome.storage.local.get(['quora_auto_target_blog']);
        if (storageData.quora_auto_target_blog) {
          const fetchedUrl = await getLatestBlogUrl();
          if (fetchedUrl) {
            backlinkUrl = fetchedUrl;
          } else {
            sendResponse({ ok: false, error: 'Failed to fetch the latest SEO blog URL. Make sure SEO Blog is generated and API Key is valid.' });
            return;
          }
        }

        if (!backlinkUrl) {
          sendResponse({ ok: false, error: 'Please provide a Target Backlink URL.' });
          return;
        }

        chrome.windows.create({
          url: 'https://www.quora.com/answer',
          focused: true,
          type: 'normal',
          width: 1024,
          height: 768
        }, (windowObj) => {
          const tab = windowObj.tabs ? windowObj.tabs[0] : null;
          if (!tab) {
            console.error('[BG] No tabs returned from chrome.windows.create');
            sendResponse({ ok: false, error: 'Failed to launch Quora window.' });
            return;
          }
          const tabId = tab.id;
          const windowId = windowObj.id;
          
          chrome.tabs.onUpdated.addListener(function listener(updatedTabId, info) {
            if (updatedTabId === tabId && info.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(listener);
              
              // Allow script to load fully
              setTimeout(() => {
                chrome.tabs.sendMessage(tabId, { action: 'startQuora', backlinkUrl, image, autoGenImage }, async (response) => {
                let status = 'failed';
                let errorMsg = '';
                let postUrl = '';
                let question = '';
                let answer = '';
                
                if (chrome.runtime.lastError) {
                  errorMsg = chrome.runtime.lastError.message;
                } else if (response && response.ok) {
                  status = 'success';
                  postUrl = response.postUrl;
                  question = response.question;
                  answer = response.answer;
                  
                  // Increment daily limit counter
                  try {
                    const today = new Date().toDateString();
                    const countData = await chrome.storage.local.get(['quora_today_count', 'quora_last_run_date']);
                    let tc = countData.quora_today_count || 0;
                    if (countData.quora_last_run_date !== today) {
                      tc = 0;
                    }
                    await chrome.storage.local.set({ quora_today_count: tc + 1, quora_last_run_date: today });
                  } catch (e) {
                    console.error('[BG] Failed to increment Quora count:', e);
                  }

                  // Auto-close the window on success after a brief delay
                  setTimeout(() => {
                    chrome.windows.remove(windowId, () => {
                      if (chrome.runtime.lastError) {
                        console.log('[BG] Window already closed or failed to close');
                      }
                    });
                  }, 3000);
                } else {
                  errorMsg = response ? response.error : 'Unknown content script automation error';
                  if (response) {
                    question = response.question || '';
                    answer = response.answer || '';
                  }
                  // Close the window on failure after 10 seconds for user inspection
                  setTimeout(() => {
                    chrome.windows.remove(windowId, () => {
                      if (chrome.runtime.lastError) {
                        console.log('[BG] Window failed to close on error');
                      }
                    });
                  }, 10000);
                }
                
                try {
                  const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
                  const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
                  const apiKey = storage.nb_api_key;
                  
                  if (apiKey) {
                    await fetch(`${serverUrl}/api/v1/quora/logs`, {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        'X-API-Key': apiKey
                      },
                      body: JSON.stringify({
                        question: question || 'Suggested Question Answered',
                        answer: answer || '',
                        imageUrl: image || (response && response.hasGeneratedImage) ? '[Image Embedded]' : '',
                        postUrl,
                        status,
                        errorMsg
                      })
                    });
                  }
                } catch (e) {
                  console.error('[BG] Failed to log Quora action to backend:', e);
                }
                
                // Notify popup
                sendResponse({ ok: status === 'success', error: errorMsg, postUrl });
              });
            }, 2000);
          }
        });
      });
      })();
      return true; // Keep message channel open
    }

    if (msg.action === 'updateQuoraSchedule') {
      const { schedule } = msg;
      chrome.alarms.clear('quora_alarm');
      if (schedule === '5hours') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 300 });
      } else if (schedule === 'daily') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 1440 });
      } else if (schedule === 'weekly') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 10080 });
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'updateMediumSchedule') {
      const { schedule } = msg;
      chrome.alarms.clear('medium_alarm');
      if (schedule === '5hours') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 300 });
      } else if (schedule === 'daily') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 1440 });
      } else if (schedule === 'weekly') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 10080 });
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'generateMediumPost') {
      const { backlinkUrl } = msg;
      (async () => {
        try {
          const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key', 'medium_topic']);
          const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
          const apiKey = storage.nb_api_key;
          const topic = storage.medium_topic || '';
          
          if (!apiKey) {
            sendResponse({ ok: false, error: 'NexBotix API Key is missing. Set it in the extension settings.' });
            return;
          }
          
          const res = await fetch(`${serverUrl}/api/v1/medium/generate-post`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-API-Key': apiKey
            },
            body: JSON.stringify({ backlinkUrl, topic })
          });
          
          const json = await res.json();
          if (json && json.success) {
            sendResponse({ ok: true, data: json.data });
          } else {
            sendResponse({ ok: false, error: json.error || 'Failed to generate Medium post via NexBotix AI' });
          }
        } catch (e) {
          sendResponse({ ok: false, error: 'Connection error: ' + e.message });
        }
      })();
      return true; // Keep message channel open for async response
    }

    if (msg.action === 'startMedium') {
      (async () => {
        let backlinkUrl = msg.backlinkUrl;
        const autoGenImage = msg.autoGenImage;
        const image = msg.image;

        const storageData = await chrome.storage.local.get(['medium_auto_target_blog']);
        if (storageData.medium_auto_target_blog) {
          const fetchedUrl = await getLatestBlogUrl();
          if (fetchedUrl) {
            backlinkUrl = fetchedUrl;
          } else {
            sendResponse({ ok: false, error: 'Failed to fetch the latest SEO blog URL. Make sure SEO Blog is generated and API Key is valid.' });
            return;
          }
        }

        if (!backlinkUrl) {
          sendResponse({ ok: false, error: 'Please provide a Target Backlink URL.' });
          return;
        }

        chrome.windows.create({
          url: 'https://medium.com/new-story',
          focused: true,
          type: 'normal',
          width: 1024,
          height: 768
        }, (windowObj) => {
          const tab = windowObj.tabs ? windowObj.tabs[0] : null;
          if (!tab) {
            console.error('[BG] No tabs returned from chrome.windows.create');
            sendResponse({ ok: false, error: 'Failed to launch Medium window.' });
            return;
          }
          const tabId = tab.id;
          const windowId = windowObj.id;
          
          chrome.tabs.onUpdated.addListener(function listener(updatedTabId, info) {
            if (updatedTabId === tabId && info.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(listener);
              
              setTimeout(() => {
                chrome.tabs.sendMessage(tabId, { action: 'startMedium', backlinkUrl, image, autoGenImage }, async (response) => {
                  let status = 'failed';
                  let errorMsg = '';
                  let postUrl = '';
                  let title = '';
                  let story = '';
                  
                  if (chrome.runtime.lastError) {
                    errorMsg = chrome.runtime.lastError.message;
                  } else if (response && response.ok) {
                    status = 'success';
                    postUrl = response.postUrl;
                    title = response.title;
                    story = response.story;
                    
                    // Increment daily limit counter
                    try {
                      const today = new Date().toDateString();
                      const countData = await chrome.storage.local.get(['medium_today_count', 'medium_last_run_date']);
                      let tc = countData.medium_today_count || 0;
                      if (countData.medium_last_run_date !== today) {
                        tc = 0;
                      }
                      await chrome.storage.local.set({ medium_today_count: tc + 1, medium_last_run_date: today });
                    } catch (e) {
                      console.error('[BG] Failed to increment Medium count:', e);
                    }

                    // Close the window on success after 3 seconds
                    setTimeout(() => {
                      chrome.windows.remove(windowId, () => {
                        if (chrome.runtime.lastError) {
                          console.log('[BG] Window already closed or failed to close');
                        }
                      });
                    }, 3000);
                  } else {
                    errorMsg = response ? response.error : 'Unknown content script automation error';
                    if (response) {
                      title = response.title || '';
                      story = response.story || '';
                    }
                    // Close the window on failure after 10 seconds
                    setTimeout(() => {
                      chrome.windows.remove(windowId, () => {
                        if (chrome.runtime.lastError) {
                          console.log('[BG] Window failed to close on error');
                        }
                      });
                    }, 10000);
                  }
                  
                  try {
                    const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
                    const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
                    const apiKey = storage.nb_api_key;
                    
                    if (apiKey) {
                      await fetch(`${serverUrl}/api/v1/medium/logs`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          'X-API-Key': apiKey
                        },
                        body: JSON.stringify({
                          title: title || 'Medium Story Published',
                          story: story || '',
                          imageUrl: image ? '[Image Embedded]' : '',
                          postUrl,
                          status,
                          errorMsg
                        })
                      });
                    }
                  } catch (e) {
                    console.error('[BG] Failed to log Medium action to backend:', e);
                  }
                  
                  sendResponse({ ok: status === 'success', error: errorMsg, postUrl });
                });
              }, 2000);
            }
          });
        });
      })();
      return true; // Keep message channel open
    }

    if (msg.action === 'stop') {
      Object.keys(sessions).forEach(id => {
        stopSession(id);
      });
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'stopSession') {
      if (msg.sessionId) {
        stopSession(msg.sessionId);
      }
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'scrapeProgress') {
      try {
        await handleProgress(msg, sender.tab.id);
        sendResponse({ ok: true });
      } catch (e) {
        console.error('[BG] progress error:', e);
        sendResponse({ ok: false });
      }
      return;
    }

    if (msg.action === 'ping') {
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'getPlatform') {
      sendResponse({ platform: currentPlatform });
      return;
    }

    if (msg.action === 'detectTabs') {
      try {
        const result = await detectMapsTabs();
        sendResponse(result);
      } catch (_) {
        sendResponse({ bing: false, gmaps: false });
      }
      return;
    }

    if (msg.action === 'startEnrich') {
      enrichRunning = true;
      startKeepalive();
      openProgressWindow().catch(() => {});
      runEnrichment(msg.targetKey || 'leads', msg.threads || 3, msg.targetIds).catch(e => console.error('[BG] enrich error:', e));
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'stopEnrich') {
      enrichRunning = false;
      stopKeepalive();
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'startCampaign') {
      campRunning = true; campPaused = false;
      startKeepalive();
      openProgressWindow().catch(() => {});
      runCampaign(msg).catch(e => console.error('[BG] campaign error:', e));
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'pauseCampaign') {
      campPaused = true;
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'resumeCampaign') {
      campPaused = false;
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'stopCampaign') {
      campRunning = false; campPaused = false;
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'sendTestEmail') {
      try {
        const r = await sendSingleEmail(msg.to, msg.subject, msg.body);
        sendResponse(r);
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
      return;
    }

    if (msg.action === 'openProgressWindow') {
      openProgressWindow().catch(() => {});
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'startLinkedInMain') {
      startLinkedInScraper(msg.url, msg.limit, msg.options).catch(console.error);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'stopLinkedInMain') {
      stopLinkedInScraper();
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'liProgress') {
      handleLiProgress(msg).catch(console.error);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'liNotLoggedIn') {
      chrome.storage.local.set({ liStatus: { status: 'error_login' } });
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'startTrustpilotMain') {
      startTrustpilotScraper(msg.url, msg.limit, msg.options).catch(console.error);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'stopTrustpilotMain') {
      stopTrustpilotScraper();
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'tpProgress') {
      handleTpProgress(msg).catch(console.error);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'liGetContactInfo') {
      try {
        const res = await fetchLiContactInfo(msg.url);
        sendResponse(res);
      } catch (_) {
        sendResponse({});
      }
      return;
    }
  } catch (err) {
    console.error('[BG] Error inside message listener:', err);
    sendResponse({ ok: false, error: err.message });
  }
}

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

// ─── Monitor mode: use existing Maps tab without navigating ─────────────────
async function startSessionMonitorMode(sessionId) {
  const session = sessions[sessionId];
  if (!session || !session.isRunning) return;

  const platformName = session.platform === 'gmaps' ? 'Google Maps' : 'Bing Maps';
  await setSessionStatus(sessionId, 'running', `Looking for ${platformName} tab...`, 0);

  const url = session.platform === 'gmaps' ? 'https://www.google.com/maps' : 'https://www.bing.com/maps';
  session.tabId = await createOrUpdateScrapeTab(sessionId, url, true);

  await chrome.storage.local.set({ sessions });
  await setSessionStatus(sessionId, 'running', `Monitoring ${platformName} tab — drag map to load results.`, 0);

  const contentScript = session.platform === 'gmaps' ? 'content-gmaps.js' : 'content.js';
  try {
    await waitForTabLoad(session.tabId, 15000);
    await sleep(2000);
    await sendToContentScript(session.tabId, {
      action: 'startMonitor',
      options: session.options
    }, contentScript);
  } catch (err) {
    await setSessionStatus(sessionId, 'error', `Failed to start monitor: ${err.message}`);
  }
}

// ─── Start scraping the next keyword ─────────────────────────────────────────
async function startSessionNextKeyword(sessionId) {
  const session = sessions[sessionId];
  if (!session || !session.isRunning) return;

  if (session.currentKeywordIdx >= session.keywords.length) {
    await setSessionStatus(sessionId, 'done', `Finished. ${session.collected} leads collected in this session.`, 100);
    session.isRunning = false;
    if (session.tabId) {
      chrome.tabs.remove(session.tabId).catch(() => {});
      session.tabId = null;
    }
    await chrome.storage.local.set({ sessions });
    return;
  }

  const keyword = session.keywords[session.currentKeywordIdx];
  const keywordNum = session.currentKeywordIdx + 1;
  const total = session.keywords.length;

  await setSessionStatus(
    sessionId,
    'running',
    `Searching "${keyword}" (${keywordNum}/${total})...`,
    Math.round((session.currentKeywordIdx / total) * 100)
  );

  const url = session.platform === 'gmaps'
    ? `https://www.google.com/maps/search/${encodeURIComponent(keyword)}/`
    : `https://www.bing.com/maps?q=${encodeURIComponent(keyword)}`;

  const contentScript = session.platform === 'gmaps' ? 'content-gmaps.js' : 'content.js';

  try {
    session.tabId = await createOrUpdateScrapeTab(sessionId, url, false);

    await waitForTabLoad(session.tabId, 15000);
    await sleep(session.platform === 'gmaps' ? 4000 : 2500);

    await sendToContentScript(session.tabId, {
      action:  'startScrape',
      keyword,
      limit:   session.limit,
      options: session.options
    }, contentScript);

  } catch (err) {
    console.error(`[BG] session ${sessionId} keyword error:`, keyword, err.message);
    await setSessionStatus(sessionId, 'error', `Error on "${keyword}": ${err.message}`);
    session.currentKeywordIdx++;
    await chrome.storage.local.set({ sessions });
    setTimeout(() => startSessionNextKeyword(sessionId).catch(console.error), 1000);
  }
}

// ─── Handle live progress messages from content script ───────────────────────
async function handleProgress(msg, tabId) {
  const { collected, total, newLeads, status, message } = msg;

  const session = Object.values(sessions).find(s => s.tabId === tabId);
  if (!session) {
    console.warn(`[BG] Progress received for unknown session tab: ${tabId}`);
    return;
  }
  const sessionId = session.id;
  const isMonitorMode = session.keywords.length === 0;

  if (status === 'loading' && message) {
    await setSessionStatus(sessionId, 'loading', message, session.progress, collected, total);
    return;
  }

  if (newLeads && newLeads.length > 0) {
    const keyword = isMonitorMode ? 'monitor' : (session.keywords[session.currentKeywordIdx] || '');
    const data    = await chrome.storage.local.get(['leads']);
    const existing = data.leads || [];

    const existingKeys = new Set(
      existing.map(l =>
        (l.name || '').toLowerCase().trim() + '|' + (l.address || '').toLowerCase().trim()
      )
    );

    const toAdd = newLeads
      .map(l => ({ ...l, keyword, platform: session.platform }))
      .filter(l => {
        const key = (l.name || '').toLowerCase().trim() + '|' + (l.address || '').toLowerCase().trim();
        if (!key || key === '|' || existingKeys.has(key)) return false;
        existingKeys.add(key);
        return true;
      });

    if (toAdd.length > 0) {
      await chrome.storage.local.set({ leads: [...existing, ...toAdd] });
      session.collected += toAdd.length;
    }

    const totalStored = existing.length + toAdd.length;
    const platformName = session.platform === 'gmaps' ? 'Google Maps' : 'Bing Maps';

    if (isMonitorMode) {
      await setSessionStatus(
        sessionId,
        'running',
        message || `Monitoring ${platformName} — ${totalStored} leads collected.`,
        session.progress, collected, total
      );
    } else {
      await setSessionStatus(
        sessionId,
        'running',
        `"${session.keywords[session.currentKeywordIdx] || ''}" — Collected ${collected} / ${total}`,
        session.progress, collected, total
      );
    }
  }

  if (status === 'done' && session.isRunning) {
    if (isMonitorMode) {
      await setSessionStatus(sessionId, 'done', `Finished. ${session.collected} leads collected.`);
      session.isRunning = false;
      await chrome.storage.local.set({ sessions });
    } else {
      if (session.options && session.options.email) {
        await fetchEmailsForBatch(sessionId).catch(e => console.error('[BG] email err:', e));
      }
      await sleep(session.delay || 2000);
      session.currentKeywordIdx++;
      await chrome.storage.local.set({ sessions });
      await startSessionNextKeyword(sessionId);
    }

  } else if (status === 'error' && session.isRunning) {
    if (isMonitorMode) {
      await setSessionStatus(sessionId, 'error', message || 'Error during monitoring.');
      session.isRunning = false;
      await chrome.storage.local.set({ sessions });
    } else {
      session.currentKeywordIdx++;
      await chrome.storage.local.set({ sessions });
      await startSessionNextKeyword(sessionId);
    }

  } else if (status === 'stopped') {
    session.isRunning = false;
    await setSessionStatus(sessionId, 'stopped', message || 'Stopped.');
  }
}

// ─── Email extraction from websites ──────────────────────────────────────────
async function fetchEmailsForBatch(sessionId) {
  const session = sessions[sessionId];
  if (!session) return;
  const data    = await chrome.storage.local.get(['leads']);
  const leads   = data.leads || [];
  const noEmail = leads.filter(l => l.website && !l.email).slice(0, 20);
  let changed   = false;

  for (let i = 0; i < noEmail.length; i++) {
    if (!session.isRunning) break;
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
function stopSession(sessionId) {
  const session = sessions[sessionId];
  if (!session) return;
  session.isRunning = false;
  if (session.tabId) {
    chrome.tabs.sendMessage(session.tabId, { action: 'stopScrape' }).catch(() => {});
    chrome.tabs.remove(session.tabId).catch(() => {});
    session.tabId = null;
  }
  setSessionStatus(sessionId, 'stopped', 'Stopped.');
  stopKeepalive();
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
  const scriptFile = contentScriptFile;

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

async function setSessionStatus(sessionId, status, message, progress, collected, total) {
  const session = sessions[sessionId];
  if (!session) return;

  session.status = status;
  session.message = message || '';
  if (progress !== undefined && progress !== null) session.progress = progress;
  if (collected !== undefined && collected !== null) session.collected = collected;
  if (total !== undefined && total !== null) session.total = total;
  session.lastUpdated = Date.now();

  await chrome.storage.local.set({ sessions });

  // Update legacy scrapeStatus for compatibility
  chrome.storage.local.set({
    scrapeStatus: {
      type: status,
      message: message || '',
      progress: session.progress,
      kCollected: session.collected,
      kTotal: session.total,
      platform: session.platform,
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

async function runEnrichment(storageKey = 'leads', concurrency = 3, targetIds = null) {
  const data = await chrome.storage.local.get([storageKey]);
  let leads = data[storageKey] || [];
  
  let targeted = leads;
  if (targetIds && targetIds.length > 0) {
    const idSet = new Set(targetIds.map(String));
    targeted = leads.filter(l => idSet.has(String(l.id)));
  }

  const toEnrich = targeted.filter(l => !l.email || !l.phone);
  if (!toEnrich.length) {
    setEnrichStatus(0, 0, 'Nothing to enrich — all leads have email & phone.');
    return;
  }

  let done = 0;
  const total = toEnrich.length;
  setEnrichStatus(done, total, `Starting enrichment with ${concurrency} threads...`);

  // Promise Chain lock for storage saves to avoid concurrent write conflicts
  let storageLock = Promise.resolve();
  const safeSaveLeads = (leadsArray) => {
    storageLock = storageLock.then(async () => {
      await chrome.storage.local.set({ [storageKey]: leadsArray });
    });
    return storageLock;
  };

  let queue = [...toEnrich];
  let queueIndex = 0;

  const worker = async () => {
    while (queueIndex < queue.length && enrichRunning) {
      const lead = queue[queueIndex++];
      if (!lead) continue;

      setEnrichStatus(done, total, `Enriching: ${lead.name}`);

      let foundEmail = lead.email || '';
      let foundPhone = lead.phone || '';
      let foundWebsite = lead.website || '';

      const promises = [];

      // 1. Scrape existing website (if any)
      if (foundWebsite && foundWebsite !== 'None' && (!foundEmail || !foundPhone)) {
        promises.push((async () => {
          try {
            // Ensure website has a valid protocol prefix
            let siteUrl = foundWebsite;
            if (!/^https?:\/\//i.test(siteUrl)) {
              siteUrl = 'http://' + siteUrl;
            }

            // Fetch homepage first
            const r = await scrapePageContact(siteUrl);
            if (r.email && !foundEmail) foundEmail = r.email;
            if (r.phone && !foundPhone) foundPhone = r.phone;

            if (foundEmail && foundPhone) return;

            // Gather secondary page URLs
            let pages = [...(r.links || [])];
            
            try {
              const base = new URL(siteUrl).origin;
              const defaults = [base + '/contact', base + '/contact-us', base + '/about', base + '/privacy-statement', base + '/privacy-policy'];
              
              // Add defaults that are not already present
              defaults.forEach(dUrl => {
                if (!pages.includes(dUrl)) pages.push(dUrl);
              });
            } catch (_) {
              // If base URL parsing fails, just use the extracted links
            }

            // Limit to max 6 secondary pages to prevent endless scraping
            pages = pages.slice(0, 6);

            for (const pageUrl of pages) {
              if (!enrichRunning) break;
              if (foundEmail && foundPhone) break;
              try {
                if (/^https?:\/\//i.test(pageUrl)) {
                  const rSec = await scrapePageContact(pageUrl);
                  if (rSec.email && !foundEmail) foundEmail = rSec.email;
                  if (rSec.phone && !foundPhone) foundPhone = rSec.phone;
                }
              } catch (_) {}
            }
          } catch(err) {
            console.error('[BG] Scraping site pages error:', foundWebsite, err);
          }
        })());
      }

      // 2. Google Search OSINT / Dorking
      promises.push((async () => {
        if (!enrichRunning) return;
        const q = `${lead.name} ${lead.address || ''}`;
        const googleRes = await searchDork(q, 'google');
        if (googleRes.email && !foundEmail) foundEmail = googleRes.email;
        if (googleRes.phone && !foundPhone) foundPhone = googleRes.phone;
        if (googleRes.website && !foundWebsite) foundWebsite = googleRes.website;
      })());

      // 3. Bing Search OSINT / Dorking
      promises.push((async () => {
        if (!enrichRunning) return;
        const q = `${lead.name} ${lead.address || ''}`;
        const bingRes = await searchDork(q, 'bing');
        if (bingRes.email && !foundEmail) foundEmail = bingRes.email;
        if (bingRes.phone && !foundPhone) foundPhone = bingRes.phone;
        if (bingRes.website && !foundWebsite) foundWebsite = bingRes.website;
      })());

      // Run techniques concurrently
      await Promise.all(promises);

      // Save details to leads array
      const idx = leads.findIndex(x => x.id === lead.id);
      if (idx >= 0) {
        if (foundEmail) leads[idx].email = foundEmail;
        if (foundPhone) leads[idx].phone = foundPhone;
        if (foundWebsite) leads[idx].website = foundWebsite;
      }

      done++;
      setEnrichStatus(done, total, `Completed: ${lead.name}`);

      if (done % 2 === 0 || done === total) {
        await safeSaveLeads(leads);
      }

      await sleep(300);
    }
  };

  // Spawn worker threads
  const workers = [];
  const activeConcurrency = Math.min(concurrency, toEnrich.length);
  for (let i = 0; i < activeConcurrency; i++) {
    workers.push(worker());
  }

  await Promise.all(workers);
  await safeSaveLeads(leads);

  enrichRunning = false;
  stopKeepalive();
  setEnrichStatus(done, total, 'Done! Reload results to see updates.');
}

function setEnrichStatus(done, total, detail) {
  chrome.storage.local.set({
    enrichStatus: { done, total, detail, ts: Date.now() }
  });
}

async function scrapePageContact(url) {
  let tabId = null;
  try {
    const tab = await createEnrichTab(url);
    tabId = tab.id;
    await waitForTabLoad(tabId, 8000);
    await sleep(500);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractContactFromPage
    });
    await chrome.tabs.remove(tabId).catch(() => {});
    const d = results?.[0]?.result || {};
    return { email: d.emails?.[0] || '', phone: d.phones?.[0] || '', links: d.links || [] };
  } catch(e) {
    if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
    return { email: '', phone: '', links: [] };
  }
}

function extractContactFromPage() {
  const res = { emails: [], phones: [], links: [] };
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
  // Find important links
  const homepageOrigin = window.location.origin;
  document.querySelectorAll('a[href]').forEach(a => {
    try {
      const url = new URL(a.href, window.location.href);
      if (url.origin === homepageOrigin) {
        const path = url.pathname.toLowerCase();
        if (
          path.includes('contact') || 
          path.includes('about') || 
          path.includes('privacy') || 
          path.includes('terms') || 
          path.includes('legal') || 
          path.includes('policy') || 
          path.includes('statement')
        ) {
          res.links.push(url.href);
        }
      }
    } catch (_) {}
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
  res.links = [...new Set(res.links)];
  return res;
}

async function searchDork(qTerm, engine) {
  const q = encodeURIComponent('"' + qTerm + '" email OR contact OR website OR phone');
  const url = engine === 'google'
    ? 'https://www.google.com/search?q=' + q
    : 'https://www.bing.com/search?q=' + q;
  let tabId = null;
  try {
    const tab = await createEnrichTab(url);
    tabId = tab.id;
    await waitForTabLoad(tabId, 8000);
    await sleep(1000);
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractDetailsFromSearch
    });
    await chrome.tabs.remove(tabId).catch(() => {});
    const d = results?.[0]?.result || {};
    return {
      email: d.emails?.[0] || '',
      phone: d.phones?.[0] || '',
      website: d.websites?.[0] || ''
    };
  } catch(e) {
    if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
    return { email: '', phone: '', website: '' };
  }
}

function extractDetailsFromSearch() {
  const text = document.body?.innerText || '';
  const emails = [...new Set(
    (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
      .map(e => e.toLowerCase())
  )].filter(e =>
    !e.endsWith('@google.com') && !e.endsWith('@bing.com') &&
    !e.includes('example') && !e.includes('sentry') &&
    !/\.(png|jpg|gif|svg|css|js)$/i.test(e)
  );

  const phones = [];
  (text.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,5}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}/g) || []).forEach(p => {
    const raw = p.replace(/\D/g, '');
    if (raw.length >= 7 && raw.length <= 15) {
      phones.push(p.trim());
    }
  });

  const websites = [];
  document.querySelectorAll('a').forEach(a => {
    try {
      const url = a.href;
      if (!url || url.startsWith('javascript:') || url.startsWith('#')) return;
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();
      if (host.includes('google.') || host.includes('bing.') || host.includes('yahoo.') || 
          host.includes('facebook.com') || host.includes('instagram.com') || host.includes('linkedin.com') ||
          host.includes('twitter.com') || host.includes('yelp.com') || host.includes('youtube.com') || 
          host.includes('tripadvisor.com') || host.includes('mapquest.com') || host.includes('pinterest.com')) {
        return;
      }
      websites.push(parsed.origin);
    } catch(_) {}
  });

  return {
    emails,
    phones: [...new Set(phones)],
    websites: [...new Set(websites)]
  };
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

// ─── Trustpilot Scraper Runner ────────────────────────────────────────────────
let tpRunning = false;
let tpTabId   = null;

async function startTrustpilotScraper(url, limit, options) {
  tpRunning = true;
  startKeepalive();
  openProgressWindow().catch(() => {});

  await chrome.storage.local.set({ 
    tpStatus: { status: 'running', collected: 0, newLeads: 0, message: 'Opening Trustpilot…' } 
  });

  const tab = await chrome.tabs.create({ url, active: true });
  tpTabId = tab.id;

  setTimeout(() => {
    chrome.tabs.sendMessage(tpTabId, { action: 'startTrustpilot', limit, options }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        chrome.scripting.executeScript({
          target: { tabId: tpTabId },
          files: ['content-trustpilot.js']
        }).then(() => {
          chrome.tabs.sendMessage(tpTabId, { action: 'startTrustpilot', limit, options });
        }).catch(err => {
          chrome.storage.local.set({ tpStatus: { status: 'error', message: err.message } });
        });
      }
    });
  }, 3000);
}

function stopTrustpilotScraper() {
  tpRunning = false;
  stopKeepalive();
  if (tpTabId) {
    chrome.tabs.sendMessage(tpTabId, { action: 'stopTrustpilot' }).catch(()=>{});
  }
  chrome.storage.local.set({ tpStatus: { status: 'stopped', message: 'Stopped by user' } });
}

async function handleTpProgress(msg) {
  const { collected, newLeads, status, message } = msg;
  
  if (newLeads && newLeads.length > 0) {
    const data = await chrome.storage.local.get(['leads']);
    const existing = data.leads || [];
    
    const existingKeys = new Set(
      existing.map(l =>
        (l.name || '').toLowerCase().trim() + '|' + (l.website || l.trustpilotUrl || l.address || '').toLowerCase().trim()
      )
    );
    
    const toAdd = newLeads.map(l => ({
      id: 'tp_' + Date.now() + '_' + Math.floor(Math.random() * 100000),
      name: l.name || '',
      website: l.website || '',
      trustpilotUrl: l.trustpilotUrl || '',
      rating: String(l.rating || '0.0'),
      reviews: String(l.reviews || '0'),
      category: l.category || '',
      address: l.address || '',
      email: l.email || '',
      phone: l.phone || '',
      keyword: l.keyword || '',
      platform: 'trustpilot',
      source: 'trustpilot',
      scrapedAt: new Date().toISOString()
    })).filter(l => {
      const key = (l.name || '').toLowerCase().trim() + '|' + (l.website || l.trustpilotUrl || l.address || '').toLowerCase().trim();
      if (!key || key === '|' || existingKeys.has(key)) return false;
      existingKeys.add(key);
      return true;
    });

    if (toAdd.length > 0) {
      await chrome.storage.local.set({ leads: [...existing, ...toAdd] });
    }
  }

  await chrome.storage.local.set({ 
    tpStatus: { status, collected, message } 
  });

  if (status === 'stopped' || status === 'done' || status === 'error') {
    tpRunning = false;
    stopKeepalive();
  }
}

async function triggerScheduledQuora() {
  try {
    const data = await chrome.storage.local.get([
      'quora_backlink_url',
      'quora_auto_target_blog',
      'quora_image_base64',
      'quora_auto_generate_image',
      'quora_max_per_day',
      'quora_today_count',
      'quora_last_run_date'
    ]);

    let backlinkUrl = data.quora_backlink_url;
    if (data.quora_auto_target_blog) {
      const fetchedUrl = await getLatestBlogUrl();
      if (fetchedUrl) {
        backlinkUrl = fetchedUrl;
      } else {
        console.log('[BG Scheduled Quora] Failed to fetch latest blog post URL. Skipping.');
        return;
      }
    }

    if (!backlinkUrl) {
      console.log('[BG Scheduled Quora] No backlink URL saved and auto-targeting failed. Skipping.');
      return;
    }

    const today = new Date().toDateString();
    let todayCount = data.quora_today_count || 0;
    if (data.quora_last_run_date !== today) {
      todayCount = 0;
      await chrome.storage.local.set({ quora_today_count: 0, quora_last_run_date: today });
    }

    const maxPerDay = parseInt(data.quora_max_per_day || 3, 10);
    if (todayCount >= maxPerDay) {
      console.log(`[BG Scheduled Quora] Daily limit reached (${todayCount}/${maxPerDay}). Skipping.`);
      return;
    }

    console.log('[BG Scheduled Quora] Launching scheduled automation...');

    const image = data.quora_image_base64 || '';
    const autoGenImage = !!data.quora_auto_generate_image;

    chrome.windows.create({
      url: 'https://www.quora.com/answer',
      focused: true,
      type: 'normal',
      width: 1024,
      height: 768
    }, (windowObj) => {
      const tab = windowObj.tabs ? windowObj.tabs[0] : null;
      if (!tab) return;
      const tabId = tab.id;
      const windowId = windowObj.id;

      chrome.tabs.onUpdated.addListener(function listener(updatedTabId, info) {
        if (updatedTabId === tabId && info.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);

          setTimeout(() => {
            chrome.tabs.sendMessage(tabId, { action: 'startQuora', backlinkUrl, image, autoGenImage }, async (response) => {
              let status = 'failed';
              let errorMsg = '';
              let postUrl = '';
              let question = '';
              let answer = '';

              if (chrome.runtime.lastError) {
                errorMsg = chrome.runtime.lastError.message;
              } else if (response && response.ok) {
                status = 'success';
                postUrl = response.postUrl;
                question = response.question;
                answer = response.answer;

                const newCount = todayCount + 1;
                await chrome.storage.local.set({ quora_today_count: newCount, quora_last_run_date: today });

                setTimeout(() => {
                  chrome.windows.remove(windowId, () => {});
                }, 3000);
              } else {
                errorMsg = response ? response.error : 'Unknown content script automation error';
                if (response) {
                  question = response.question || '';
                  answer = response.answer || '';
                }
                setTimeout(() => {
                  chrome.windows.remove(windowId, () => {});
                }, 10000);
              }

              try {
                const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
                const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
                const apiKey = storage.nb_api_key;
                if (apiKey) {
                  await fetch(`${serverUrl}/api/v1/quora/logs`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
                    body: JSON.stringify({
                      question: question || 'Scheduled Question Answered',
                      answer: answer || '',
                      imageUrl: image || (response && response.hasGeneratedImage) ? '[Image Embedded]' : '',
                      postUrl,
                      status,
                      errorMsg
                    })
                  });
                }
              } catch (e) {
                console.error('[BG] Failed to log scheduled Quora action to backend:', e);
              }
            });
          }, 3000);
        }
      });
    });
  } catch (e) {
    console.error('[BG Scheduled Quora] Error during scheduled job:', e);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['quora_schedule'], (data) => {
    if (data.quora_schedule && data.quora_schedule !== 'manual') {
      chrome.alarms.clear('quora_alarm');
      if (data.quora_schedule === '5hours') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 300 });
      } else if (data.quora_schedule === 'daily') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 1440 });
      } else if (data.quora_schedule === 'weekly') {
        chrome.alarms.create('quora_alarm', { periodInMinutes: 10080 });
      }
    }
  });

  chrome.storage.local.get(['medium_schedule'], (data) => {
    if (data.medium_schedule && data.medium_schedule !== 'manual') {
      chrome.alarms.clear('medium_alarm');
      if (data.medium_schedule === '5hours') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 300 });
      } else if (data.medium_schedule === 'daily') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 1440 });
      } else if (data.medium_schedule === 'weekly') {
        chrome.alarms.create('medium_alarm', { periodInMinutes: 10080 });
      }
    }
  });
});

async function getLatestBlogUrl() {
  try {
    const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
    const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
    const apiKey = storage.nb_api_key;
    if (!apiKey) {
      throw new Error('API key not set');
    }
    const res = await fetch(`${serverUrl}/api/v1/quora/latest-blog-post`, {
      method: 'GET',
      headers: {
        'X-API-Key': apiKey
      }
    });
    if (!res.ok) {
      throw new Error(`Server returned status ${res.status}`);
    }
    const json = await res.json();
    if (json.success && json.data && json.data.url) {
      return json.data.url;
    }
    throw new Error('No URL in response');
  } catch (e) {
    console.error('[BG] Failed to get latest blog post URL:', e);
    return null;
  }
}

async function triggerScheduledMedium() {
  try {
    const data = await chrome.storage.local.get([
      'medium_backlink_url',
      'medium_auto_target_blog',
      'medium_image_base64',
      'medium_auto_generate_image',
      'medium_max_per_day',
      'medium_today_count',
      'medium_last_run_date'
    ]);

    let backlinkUrl = data.medium_backlink_url;
    if (data.medium_auto_target_blog) {
      const fetchedUrl = await getLatestBlogUrl();
      if (fetchedUrl) {
        backlinkUrl = fetchedUrl;
      } else {
        console.log('[BG Scheduled Medium] Failed to fetch latest blog post URL. Skipping.');
        return;
      }
    }

    if (!backlinkUrl) {
      console.log('[BG Scheduled Medium] No backlink URL saved and auto-targeting failed. Skipping.');
      return;
    }

    const today = new Date().toDateString();
    let todayCount = data.medium_today_count || 0;
    if (data.medium_last_run_date !== today) {
      todayCount = 0;
      await chrome.storage.local.set({ medium_today_count: 0, medium_last_run_date: today });
    }

    const maxPerDay = parseInt(data.medium_max_per_day || 3, 10);
    if (todayCount >= maxPerDay) {
      console.log(`[BG Scheduled Medium] Daily limit reached (${todayCount}/${maxPerDay}). Skipping.`);
      return;
    }

    console.log('[BG Scheduled Medium] Launching scheduled automation...');

    const image = data.medium_image_base64 || '';
    const autoGenImage = !!data.medium_auto_generate_image;

    chrome.windows.create({
      url: 'https://medium.com/new-story',
      focused: true,
      type: 'normal',
      width: 1024,
      height: 768
    }, (windowObj) => {
      const tab = windowObj.tabs ? windowObj.tabs[0] : null;
      if (!tab) return;
      const tabId = tab.id;
      const windowId = windowObj.id;

      chrome.tabs.onUpdated.addListener(function listener(updatedTabId, info) {
        if (updatedTabId === tabId && info.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);

          setTimeout(() => {
            chrome.tabs.sendMessage(tabId, { action: 'startMedium', backlinkUrl, image, autoGenImage }, async (response) => {
              let status = 'failed';
              let errorMsg = '';
              let postUrl = '';
              let title = '';
              let story = '';

              if (chrome.runtime.lastError) {
                errorMsg = chrome.runtime.lastError.message;
              } else if (response && response.ok) {
                status = 'success';
                postUrl = response.postUrl;
                title = response.title;
                story = response.story;

                const newCount = todayCount + 1;
                await chrome.storage.local.set({ medium_today_count: newCount, medium_last_run_date: today });

                setTimeout(() => {
                  chrome.windows.remove(windowId, () => {});
                }, 3000);
              } else {
                errorMsg = response ? response.error : 'Unknown content script automation error';
                if (response) {
                  title = response.title || '';
                  story = response.story || '';
                }
                setTimeout(() => {
                  chrome.windows.remove(windowId, () => {});
                }, 10000);
              }

              try {
                const storage = await chrome.storage.local.get(['nb_server_url', 'nb_api_key']);
                const serverUrl = storage.nb_server_url || 'https://nexbotix.online';
                const apiKey = storage.nb_api_key;
                if (apiKey) {
                  await fetch(`${serverUrl}/api/v1/medium/logs`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
                    body: JSON.stringify({
                      title: title || 'Medium Story Published',
                      story: story || '',
                      imageUrl: image ? '[Image Embedded]' : '',
                      postUrl,
                      status,
                      errorMsg
                    })
                  });
                }
              } catch (e) {
                console.error('[BG] Failed to log scheduled Medium action to backend:', e);
              }
            });
          }, 3000);
        }
      });
    });
  } catch (e) {
    console.error('[BG Scheduled Medium] Error during scheduled job:', e);
  }
}
