// =============================================
// Progress Window JS — NO inline handlers
// =============================================

// ── helpers ──────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

function setBadge(id, status) {
  const el  = $(id);
  if (!el) return;
  const map = {
    running: ['badge-running', 'Running'],
    paused:  ['badge-paused',  'Paused'],
    done:    ['badge-done',    'Done'],
    error:   ['badge-error',   'Error'],
    idle:    ['badge-idle',    'Idle'],
    stopped: ['badge-idle',    'Stopped'],
  };
  const [cls, text] = map[status] || map.idle;
  el.className = `sec-badge ${cls}`;
  el.textContent = text;
}

function pct(done, total) {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.round((done / total) * 100));
}

function esc(s) {
  return String(s || '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Live dot state ────────────────────────────────────────────────────────────
let campActive   = false;
let enrichActive = false;

function refreshDot() {
  const dot = $('liveDot');
  if (!dot) return;
  const any = campActive || enrichActive;
  dot.className = any ? 'live-dot' : 'live-dot idle';
}

// ── Campaign UI ───────────────────────────────────────────────────────────────
function updateCamp(s) {
  const { sent = 0, failed = 0, pending = 0, current = '', status = 'idle', log = [] } = s;
  const total    = sent + failed + pending;
  const isActive = status === 'running' || status === 'paused';
  const isDone   = status === 'done';

  campActive = isActive;
  refreshDot();

  // Section dim / highlight
  $('campSection').classList.toggle('idle', !isActive && !isDone);

  // Panel visibility
  $('campBody').style.display = (isActive || isDone) ? 'block' : 'none';
  $('campIdle').style.display = (isActive || isDone) ? 'none'  : 'block';

  // Badge
  setBadge('campBadge', status);

  // Progress bar
  const p = pct(sent + failed, total);
  $('campBar').style.width = p + '%';
  $('campCurrentLabel').textContent = isDone
    ? `Done — ${sent} sent, ${failed} failed`
    : `${p}% complete`;
  $('campSentNum').textContent  = sent + failed;
  $('campTotalNum').textContent = total;

  // Stat pills
  $('csSent').textContent    = sent;
  $('csFailed').textContent  = failed;
  $('csPending').textContent = pending;

  // Current activity
  if (current) {
    $('campCurrentLine').innerHTML = `<span>${esc(current)}</span>`;
  }

  // Controls
  const ctrl = $('campControls');
  ctrl.style.display = isActive ? 'flex' : 'none';
  if (status === 'paused') {
    $('btnCampPause').style.display  = 'none';
    $('btnCampResume').style.display = 'inline-flex';
  } else {
    $('btnCampPause').style.display  = 'inline-flex';
    $('btnCampResume').style.display = 'none';
  }

  // Mini log
  if (log && log.length) renderLog(log);
}

function renderLog(log) {
  const wrap = $('campLog');
  if (!wrap) return;
  wrap.innerHTML = log.slice(-40).reverse().map(item => {
    const icon = item.ok ? '✓' : '✗';
    const cls  = item.ok ? 'log-ok' : 'log-fail';
    const time = new Date(item.ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' });
    return `<div class="log-item">
      <span class="${cls}">${icon}</span>
      <span class="log-em">${esc(item.email)}</span>
      <span class="log-time">${time}</span>
    </div>`;
  }).join('');
}

// ── Enrich UI ─────────────────────────────────────────────────────────────────
function updateEnrich(s) {
  const { done = 0, total = 0, detail = '' } = s;
  const isDone    = detail && (detail.startsWith('Done!') || detail.startsWith('Nothing'));
  const isActive  = total > 0 && !isDone;

  enrichActive = isActive;
  refreshDot();

  $('enrichSection').classList.toggle('idle', !isActive && !isDone);
  $('enrichBody').style.display = (isActive || isDone) ? 'block' : 'none';
  $('enrichIdle').style.display = (isActive || isDone) ? 'none'  : 'block';

  setBadge('enrichBadge', isDone ? 'done' : isActive ? 'running' : 'idle');

  const p = pct(done, total);
  $('enrichBar').style.width    = p + '%';
  $('enrichDoneNum').textContent  = done;
  $('enrichTotalNum').textContent = total;

  if (detail) {
    $('enrichCurrentLine').innerHTML = `<span>${esc(detail)}</span>`;
  }

  $('enrichControls').style.display = isActive ? 'flex' : 'none';
}

// ── Message helpers ───────────────────────────────────────────────────────────
function sendMsg(action) {
  chrome.runtime.sendMessage({ action }).catch(() => {});
}

// ── Button wiring (no inline handlers) ───────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  $('btnCampPause') ?.addEventListener('click', () => sendMsg('pauseCampaign'));
  $('btnCampResume')?.addEventListener('click', () => sendMsg('resumeCampaign'));
  $('btnCampStop')  ?.addEventListener('click', () => sendMsg('stopCampaign'));
  $('btnEnrichStop')?.addEventListener('click', () => sendMsg('stopEnrich'));

  $('btnOpenPopup')?.addEventListener('click', () => {
    // Open the popup as a standard extension page tab
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') });
  });
});

// ── Boot: read current state then listen for live changes ────────────────────
async function boot() {
  try {
    const data = await chrome.storage.local.get(['campStatus', 'enrichStatus']);
    if (data.campStatus)   updateCamp(data.campStatus);
    if (data.enrichStatus) updateEnrich(data.enrichStatus);
  } catch (e) {
    console.error('[progress] boot error:', e);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.campStatus)   updateCamp(changes.campStatus.newValue   || {});
    if (changes.enrichStatus) updateEnrich(changes.enrichStatus.newValue || {});
  });
}

boot();
