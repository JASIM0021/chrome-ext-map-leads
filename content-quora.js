// =============================================================================
// content-quora.js — Robust Quora Outreach Automation Script
// =============================================================================

console.log('[Quora Content Script] Injected and active.');

// Helper: robust text-based element search
function findElementByText(selector, text, caseSensitive = false, parent = document) {
  const elements = parent.querySelectorAll(selector);
  const target = caseSensitive ? text : text.toLowerCase();
  
  // Try exact match first to target leaf buttons rather than parent wrapper containers
  for (const el of elements) {
    const elText = (el.innerText || el.textContent || '').trim();
    const match = caseSensitive ? elText === target : elText.toLowerCase() === target;
    if (match && el.offsetWidth > 0 && el.offsetHeight > 0) {
      return el;
    }
  }
  
  // Fallback to substring match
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

// Helper: simulate a realistic mouse click using MouseEvent sequence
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

// Helper: Show overlay banner to guide user
let overlayBanner = null;
function showOverlay(message, isSuccess = false) {
  if (overlayBanner) overlayBanner.remove();
  
  overlayBanner = document.createElement('div');
  overlayBanner.style.position = 'fixed';
  overlayBanner.style.top = '16px';
  overlayBanner.style.right = '16px';
  overlayBanner.style.zIndex = '999999';
  overlayBanner.style.background = isSuccess ? 'linear-gradient(135deg, #06b6d4, #0891b2)' : 'linear-gradient(135deg, #7c3aed, #6d28d9)';
  overlayBanner.style.color = '#ffffff';
  overlayBanner.style.padding = '12px 20px';
  overlayBanner.style.borderRadius = '8px';
  overlayBanner.style.boxShadow = '0 10px 15px -3px rgba(0, 0, 0, 0.3)';
  overlayBanner.style.fontFamily = 'system-ui, -apple-system, sans-serif';
  overlayBanner.style.fontSize = '13px';
  overlayBanner.style.fontWeight = '500';
  overlayBanner.style.border = '1px solid rgba(255, 255, 255, 0.1)';
  
  overlayBanner.innerHTML = `
    <div style="display: flex; align-items: center; gap: 8px;">
      <div class="spinner" style="width: 14px; height: 14px; border: 2px solid rgba(255,255,255,0.3); border-top-color: white; border-radius: 50%; animation: spin 0.8s linear infinite; display: ${isSuccess ? 'none' : 'block'};"></div>
      <div>${message}</div>
    </div>
    <style>
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
  `;
  
  document.body.appendChild(overlayBanner);
}

function removeOverlay() {
  if (overlayBanner) {
    overlayBanner.remove();
    overlayBanner = null;
  }
}

// Helper: Find questions and their corresponding "Answer" buttons on the /answer page
function findQuestionsToAnswer() {
  const links = Array.from(document.querySelectorAll('a'));
  const questions = [];
  
  for (const link of links) {
    const text = (link.innerText || link.textContent || '').trim();
    // Match titles that look like questions (ends with '?') and are of reasonable length
    if (text.endsWith('?') && text.length > 10) {
      let container = link;
      let answerBtn = null;
      
      // Traverse up to 8 levels to locate the container of the question card
      for (let i = 0; i < 8; i++) {
        if (!container.parentElement) break;
        container = container.parentElement;
        
        // Find the "Answer" button within this card
        answerBtn = Array.from(container.querySelectorAll('button, div[role="button"], span')).find(el => {
          const elText = (el.innerText || el.textContent || '').trim();
          return elText === 'Answer';
        });
        
        if (answerBtn) break;
      }
      
      if (answerBtn) {
        questions.push({
          questionText: text,
          answerButton: answerBtn,
          linkElement: link
        });
      }
    }
  }
  return questions;
}

// Check if user is logged in
function isLoggedIn() {
  if (document.querySelector('input[type="email"], input[type="password"]')) {
    return false;
  }
  return true;
}

// Main message listener
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'startQuora') {
    handleQuoraAutomation(msg.backlinkUrl, msg.image, msg.autoGenImage)
      .then(res => sendResponse({ 
        ok: true, 
        postUrl: res.postUrl, 
        question: res.question, 
        answer: res.answer,
        hasGeneratedImage: res.hasGeneratedImage 
      }))
      .catch(err => sendResponse({ 
        ok: false, 
        error: err.message, 
        question: err.question || '', 
        answer: err.answer || '' 
      }));
    return true; // Keep message channel open for async response
  }
});

async function handleQuoraAutomation(backlinkUrl, customImage, autoGenImage) {
  console.log('[Quora Automation] Starting workflow...');
  
  // 1. Wait for Login if not logged in
  while (!isLoggedIn()) {
    showOverlay('Please log in to your Quora account to start automation...');
    await sleep(2000);
  }
  
  removeOverlay();
  
  // 2. Search for suggested questions on the page
  showOverlay('Searching for questions to answer...');
  let questions = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    questions = findQuestionsToAnswer();
    if (questions.length > 0) break;
    await sleep(1000);
  }
  
  if (questions.length === 0) {
    throw new Error('No answerable questions found on the page. Please ensure you are on the "Answer" tab with suggested questions.');
  }
  
  // Pick the first suggested question
  const target = questions[0];
  const questionText = target.questionText;
  console.log('[Quora Automation] Selected question:', questionText);
  
  // 3. Automatically generate answer using NexBotix AI
  showOverlay('Asking NexBotix AI to generate answer...');
  const aiRes = await new Promise((resolve) => {
    chrome.runtime.sendMessage({
      action: 'generateAnswer',
      question: questionText,
      backlinkUrl: backlinkUrl
    }, (res) => {
      resolve(res);
    });
  });

  if (!aiRes || !aiRes.ok) {
    const err = new Error(aiRes ? aiRes.error : 'Failed to generate answer from NexBotix AI.');
    err.question = questionText;
    throw err;
  }

  const generatedAnswer = aiRes.data.answer;
  const generatedImage = aiRes.data.imageBase64;
  console.log('[Quora Automation] Answer generated successfully.');
  
  // 4. Click the "Answer" button for the selected question card
  showOverlay('Opening answer editor...');
  simulateClick(target.answerButton);
  await sleep(3500); // Wait for the modal/popup to open
  
  // Find modal wrapper context
  const modalContainer = document.querySelector('[role="dialog"]') || 
                         document.querySelector('.modal') || 
                         document.querySelector('.qu-modal') ||
                         document.body;
  
  // 5. Find the rich text editor contenteditable
  let editor = modalContainer.querySelector('.public-DraftEditor-content[contenteditable="true"]') ||
               modalContainer.querySelector('[contenteditable="true"]') ||
               document.querySelector('.public-DraftEditor-content[contenteditable="true"]') ||
               document.querySelector('[contenteditable="true"]');
               
  if (!editor) {
    const err = new Error('Could not find the answer rich text editor container.');
    err.question = questionText;
    err.answer = generatedAnswer;
    throw err;
  }
  
  editor.focus();
  await sleep(500);
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await sleep(500);
  // Simulate a genuine paste event to let Quora natively parse paragraphs and auto-detect raw URLs as hyperlinks
  const textDataTransfer = new DataTransfer();
  textDataTransfer.setData('text/plain', generatedAnswer);
  const textPasteEvent = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData: textDataTransfer
  });
  editor.dispatchEvent(textPasteEvent);
  await sleep(1500);
  
  // 6. Inject custom uploaded image or AI-generated image
  const finalImage = autoGenImage ? generatedImage : customImage;
  let hasGeneratedImage = false;
  
  if (finalImage) {
    showOverlay('Uploading/Attaching backlink image...');
    try {
      const blob = await (await fetch(finalImage)).blob();
      const file = new File([blob], "seo_image.png", { type: "image/png" });
      
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer
      });
      
      editor.dispatchEvent(pasteEvent);
      console.log('[Quora Automation] Injected image into editor.');
      hasGeneratedImage = true;
      await sleep(4000); // Wait for image processing/upload
    } catch (e) {
      console.error('[Quora Automation] Image attachment error:', e.message);
    }
  }
  
  // 7. Click "Post"
  showOverlay('Posting answer...');
  let postBtn = findElementByText('button, div[role="button"], span', 'Post', true, modalContainer) ||
                findElementByText('button, div[role="button"], span', 'Submit', true, modalContainer);
                
  if (!postBtn) {
    postBtn = findElementByText('button, div[role="button"], span', 'Post', true, document) ||
              findElementByText('button, div[role="button"], span', 'Submit', true, document);
  }
  
  if (!postBtn) {
    // Fallback: try finding any button in the document that says "Post"
    postBtn = Array.from(modalContainer.querySelectorAll('button')).find(b => {
      const text = (b.innerText || b.textContent || '').trim().toLowerCase();
      return text === 'post' || text === 'submit';
    }) || Array.from(document.querySelectorAll('button')).find(b => {
      const text = (b.innerText || b.textContent || '').trim().toLowerCase();
      return text === 'post' || text === 'submit';
    });
  }
  
  if (!postBtn) {
    const err = new Error('Could not find the "Post" submit button.');
    err.question = questionText;
    err.answer = generatedAnswer;
    throw err;
  }
  
  simulateClick(postBtn);
  await sleep(4000); // Wait for post to submit
  
  showOverlay('Answer posted successfully!', true);
  await sleep(2000);
  removeOverlay();
  
  return {
    postUrl: window.location.href,
    question: questionText,
    answer: generatedAnswer,
    hasGeneratedImage: hasGeneratedImage
  };
}
