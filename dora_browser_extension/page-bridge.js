(() => {
  'use strict';

  if (window.__DORA_EXTRACTOR_BRIDGE__) return;
  window.__DORA_EXTRACTOR_BRIDGE__ = true;

  let enabled = false;
  const buffer = [];
  const MAX_BUFFERED = 30;
  const MAX_BODY_CHARS = 100000;

  function safeJson(text) {
    if (!text || text.length > MAX_BODY_CHARS) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  function post(payload) {
    window.postMessage({
      source: 'DORA_EXTRACTOR_PAGE',
      type: 'NETWORK_RESPONSE',
      payload
    }, '*');
  }

  function emit(payload) {
    if (enabled) {
      post(payload);
      return;
    }
    buffer.push(payload);
    if (buffer.length > MAX_BUFFERED) buffer.splice(0, buffer.length - MAX_BUFFERED);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.data?.source !== 'DORA_EXTRACTOR_CONTENT') return;
    if (event.data.type === 'START_NETWORK_CAPTURE') {
      enabled = true;
      while (buffer.length) post(buffer.shift());
    }
    if (event.data.type === 'STOP_NETWORK_CAPTURE') enabled = false;
  });

  const originalFetch = window.fetch;
  window.fetch = async function patchedFetch(...args) {
    const request = args[0];
    const init = args[1] || {};
    const method = init.method || (request && request.method) || 'GET';
    const url = typeof request === 'string' ? request : request?.url || '';
    const response = await originalFetch.apply(this, args);

    try {
      const clone = response.clone();
      const contentType = clone.headers.get('content-type') || '';
      if (contentType.toLowerCase().includes('json')) {
        const text = await clone.text();
        const body = safeJson(text);
        if (body !== null) {
          emit({
            transport: 'fetch',
            method,
            url: new URL(url, location.href).href,
            status: clone.status,
            body,
            capturedAt: new Date().toISOString()
          });
        }
      }
    } catch (error) {
      console.debug('DORA fetch capture skipped', error);
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
    this.__doraMethod = method;
    this.__doraUrl = url;
    return originalOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function patchedSend(...args) {
    this.addEventListener('load', function onLoad() {
      try {
        const contentType = this.getResponseHeader('content-type') || '';
        if (!contentType.toLowerCase().includes('json')) return;
        let body = null;
        if (this.responseType === 'json') body = this.response;
        else body = safeJson(this.responseText);
        if (body !== null) {
          emit({
            transport: 'xhr',
            method: this.__doraMethod || 'GET',
            url: new URL(this.__doraUrl || '', location.href).href,
            status: this.status,
            body,
            capturedAt: new Date().toISOString()
          });
        }
      } catch (error) {
        console.debug('DORA XHR capture skipped', error);
      }
    }, { once: true });
    return originalSend.apply(this, args);
  };

  window.postMessage({ source: 'DORA_EXTRACTOR_PAGE', type: 'BRIDGE_READY' }, '*');
})();
