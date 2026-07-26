// =============================================================================
// content-medium.js — Robust Medium Story Automation Script
// =============================================================================

console.log('[Medium Content Script] Injected and active.');

// Helper: robust text-based element search
function findElementByText(selector, text, caseSensitive = false, parent = document) {
  const elements = parent.querySelectorAll(selector);
  const target = caseSensitive ? text : text.toLowerCase();
  
  for (const el of elements) {
    const elText = (el.innerText || el.textContent || '').trim();
    const match = caseSensitive ? elText === target : elText.toLowerCase() === target;
    if (match && el.offsetWidth > 0 && el.offsetHeight > 0) {
      return el;
    }
  }
  
  for (const el of elements) {
    const elText = (el.innerText || el.textContent || '').trim();
    const match = caseSensitive ? elText.includes(target) : elText.toLowerCase().includes(target);
    if (match && el.offsetWidth > 0 && el.offsetHeight > 0) {
      return el;
    }
  }
  return null;
}

// Helper: sleep utility
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Helper: simulate mouse click
function simulateClick(element) {
  if (!element) return;
  const events = ['mousedown', 'mouseup', 'click'];
  events.forEach(type => {
    const event = new MouseEvent(type, {
      view: window,
      bubbles: true,
      cancelable: true,
      buttons: 1
    });
    element.dispatchEvent(event);
  });
}

// Helper: Focus contenteditable and place caret at the end
function focusAndSelect(element) {
  if (!element) return;
  element.focus();
  try {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch (e) {
    console.error('[Medium Automation] Range selection helper failed:', e);
  }
}

// Helper: Show overlay banner
let overlayBanner = null;
function showOverlay(message, isSuccess = false) {
  if (overlayBanner) overlayBanner.remove();
  
  overlayBanner = document.createElement('div');
  overlayBanner.style.position = 'fixed';
  overlayBanner.style.top = '16px';
  overlayBanner.style.right = '16px';
  overlayBanner.style.zIndex = '999999';
  overlayBanner.style.background = isSuccess ? 'linear-gradient(135deg, #059669, #10b981)' : 'linear-gradient(135deg, #0284c7, #0ea5e9)';
  overlayBanner.style.color = '#ffffff';
  overlayBanner.style.padding = '12px 20px';
  overlayBanner.style.borderRadius = '8px';
  overlayBanner.style.boxShadow = '0 10px 15px -3px rgba(0, 0, 0, 0.3)';
  overlayBanner.style.fontFamily = 'system-ui, -apple-system, sans-serif';
  overlayBanner.style.fontSize = '13px';
  overlayBanner.style.fontWeight = '500';
  overlayBanner.style.border = '1px solid rgba(255, 255, 255, 0.1)';
  
  overlayBanner.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="font-size:16px;">${isSuccess ? '✅' : '🚀'}</span>
      <span>${message}</span>
    </div>
  `;
  document.body.appendChild(overlayBanner);
}

function removeOverlay() {
  if (overlayBanner) {
    overlayBanner.remove();
    overlayBanner = null;
  }
}

// Check if user is logged in
function isLoggedIn() {
  if (document.querySelector('button[data-action="sign-in-prompt"]') || findElementByText('button', 'Sign in')) {
    return false;
  }
  return true;
}

// Listen for action triggers
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'startMedium') {
    handleMediumAutomation(msg.backlinkUrl, msg.image, msg.autoGenImage)
      .then(res => sendResponse({
        ok: true,
        postUrl: res.postUrl,
        title: res.title,
        story: res.story
      }))
      .catch(err => sendResponse({
        ok: false,
        error: err.message,
        title: err.title || '',
        story: err.story || ''
      }));
    return true; // Keep channel open
  }
});

async function handleMediumAutomation(backlinkUrl, customImage, autoGenImage) {
  console.log('[Medium Automation] Starting workflow...');

  while (!isLoggedIn()) {
    showOverlay('Please log in to your Medium account to start automation...');
    await sleep(2000);
  }

  removeOverlay();

  // 1. Verify editor elements are loaded
  showOverlay('Locating Medium editor components...');
  let titleEl = null;
  let bodyEl = null;

  for (let attempt = 0; attempt < 15; attempt++) {
    titleEl = document.querySelector('[data-testid="editorTitleParagraph"]') ||
              document.querySelector('[data-placeholder="Title"]') || 
              document.querySelector('h3.graf--title') || 
              document.querySelector('.graf--title') || 
              document.querySelector('h3[contenteditable="true"]');
              
    bodyEl = document.querySelector('[data-testid="editorParagraphText"]') ||
             document.querySelector('[data-placeholder="Tell your story..."]') || 
             document.querySelector('.graf--p') || 
             document.querySelector('p.graf--p') || 
             document.querySelector('p[contenteditable="true"]');

    if (titleEl && bodyEl) break;
    await sleep(1000);
  }

  if (!titleEl) {
    throw new Error('Could not find Medium editor input elements. Ensure you are on medium.com/new-story');
  }

  // 2. Fetch AI post details from server via background service worker
  showOverlay('Generating AI Story content and illustrations...');
  let apiRes;
  try {
    apiRes = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        action: 'generateMediumPost',
        backlinkUrl
      }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (response && response.ok) {
          resolve(response.data);
        } else {
          reject(new Error(response ? response.error : 'Failed to generate Medium story'));
        }
      });
    });
  } catch (e) {
    throw new Error('AI Story Generation Failed: ' + e.message);
  }

  const generatedTitle = apiRes.title || 'Organic growth strategies';
  const generatedBody = apiRes.body || '';
  const generatedTags = apiRes.tags || ['marketing', 'seo', 'growth'];
  const generatedImage = apiRes.imageBase64 || '';

  console.log('[Medium Automation] Title:', generatedTitle);
  console.log('[Medium Automation] Tags:', generatedTags);

  // 3. Insert Title
  showOverlay('Writing article title...');
  focusAndSelect(titleEl);
  await sleep(300);
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await sleep(300);

  const titleDT = new DataTransfer();
  titleDT.setData('text/plain', generatedTitle);
  titleEl.dispatchEvent(new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData: titleDT
  }));
  await sleep(1000);

  // Press Enter key from Title to ensure the body editor paragraph is generated
  titleEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  await sleep(1000);

  // Re-evaluate bodyEl if it was not present before typing the title
  if (!bodyEl) {
    bodyEl = document.querySelector('[data-testid="editorParagraphText"]') ||
             document.querySelector('[data-placeholder="Tell your story..."]') || 
             document.querySelector('.graf--p') || 
             document.querySelector('p.graf--p') || 
             document.querySelector('p[contenteditable="true"]');
  }

  if (!bodyEl) {
    throw new Error('Could not focus or create the story body paragraph element.');
  }

  // 4. Insert Body
  showOverlay('Writing article body...');
  focusAndSelect(bodyEl);
  await sleep(300);

  const bodyDT = new DataTransfer();
  bodyDT.setData('text/plain', generatedBody);
  bodyEl.dispatchEvent(new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData: bodyDT
  }));
  await sleep(2000);

  // 5. Inject Image if available
  const finalImage = autoGenImage ? generatedImage : customImage;
  if (finalImage && finalImage.startsWith('data:image')) {
    showOverlay('Pasting generated article illustration...');
    try {
      const imgParts = finalImage.split(',');
      const byteString = atob(imgParts[1]);
      const mimeString = imgParts[0].split(':')[1].split(';')[0];
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) {
        ia[i] = byteString.charCodeAt(i);
      }
      const blob = new Blob([ab], { type: mimeString });
      const file = new File([blob], "illustration.png", { type: mimeString });

      // First try placing image via standard File Input change event
      let fileInput = document.querySelector('input[type="file"]') || document.querySelector('input[accept^="image/"]');
      if (fileInput) {
        const fileDT = new DataTransfer();
        fileDT.items.add(file);
        fileInput.files = fileDT.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(3000);
      } else {
        // Fallback to ClipboardEvent paste
        const imageDT = new DataTransfer();
        imageDT.items.add(file);
        const imagePasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: imageDT
        });
        const activeEl = document.activeElement || bodyEl;
        activeEl.dispatchEvent(imagePasteEvent);
        await sleep(3000);
      }
    } catch (e) {
      console.error('[Medium Automation] Image insertion failed:', e);
    }
  }

  // 6. Click Publish button to open publish settings
  showOverlay('Opening Publish settings panel...');
  let publishBtn = document.querySelector('button[data-action="publish-settings"]') || 
                     findElementByText('button', 'Publish') || 
                     findElementByText('a', 'Publish');

  if (!publishBtn) {
    publishBtn = [...document.querySelectorAll('button, a')].find(b => 
      (b.textContent || b.innerText || '').trim().toLowerCase() === 'publish'
    );
  }

  if (!publishBtn) {
    throw new Error('Publish button not found on Medium page.');
  }

  simulateClick(publishBtn);
  await sleep(4000);

  // 7. Input Tags / Topics on settings screen
  showOverlay('Tagging article topics...');
  let tagsInput = document.querySelector('input[placeholder*="topic"]') || 
                  document.querySelector('input[placeholder*="tag"]') || 
                  document.querySelector('input[aria-label="tags"]') ||
                  document.querySelector('[role="combobox"] input') ||
                  document.querySelector('.tags-input input');

  if (tagsInput) {
    for (const tag of generatedTags) {
      tagsInput.focus();
      tagsInput.value = tag;
      tagsInput.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(500);

      // Press Enter key to show suggestions
      const enterDown = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true });
      tagsInput.dispatchEvent(enterDown);
      await sleep(1000);

      // Look for autocomplete suggestions button and click it to confirm tag
      const suggestionBtn = [...document.querySelectorAll('button')].find(btn => 
        (btn.textContent || '').trim().toLowerCase().includes(tag.toLowerCase())
      );
      if (suggestionBtn) {
        simulateClick(suggestionBtn);
      } else {
        // Fallback press enter key again
        tagsInput.dispatchEvent(enterDown);
      }
      await sleep(800);
    }
  } else {
    console.warn('[Medium Automation] Topics input field not found on submission page.');
  }

  // 8. Click final Publish button
  showOverlay('Publishing story to Medium live...');
  let finalPublishBtn = document.querySelector('button[data-action="publish"]') || 
                        findElementByText('button', 'Publish now', true) ||
                        findElementByText('button', 'Publish', true);

  if (!finalPublishBtn) {
    const scheduleBtn = [...document.querySelectorAll('button, a')].find(b => 
      (b.textContent || b.innerText || '').trim().toLowerCase() === 'schedule for later'
    );
    if (scheduleBtn && scheduleBtn.parentElement) {
      finalPublishBtn = [...scheduleBtn.parentElement.querySelectorAll('button')].find(b => {
        const text = (b.textContent || b.innerText || '').trim().toLowerCase();
        return text === 'publish' || text === 'publish now';
      });
    }
  }

  if (!finalPublishBtn) {
    finalPublishBtn = [...document.querySelectorAll('button')].find(b => {
      const text = (b.textContent || b.innerText || '').trim();
      return text === 'Publish now' || text === 'Publish';
    });
  }

  if (!finalPublishBtn) {
    throw new Error('Publish button not found in settings panel.');
  }

  simulateClick(finalPublishBtn);
  await sleep(6000);

  showOverlay('Story posted successfully!', true);
  await sleep(1500);

  removeOverlay();

  return {
    postUrl: window.location.href || 'https://medium.com',
    title: generatedTitle,
    story: generatedBody
  };
}
