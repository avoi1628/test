'use strict';

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'DORA_TOGGLE_PANEL' });
  } catch (error) {
    console.warn('DORA extractor is not available on this page.', error);
  }
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'DORA_BADGE') return;
  const tabId = sender.tab?.id;
  if (!tabId) return;
  const text = String(message.text ?? '').slice(0, 4);
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#34568B' });
});
