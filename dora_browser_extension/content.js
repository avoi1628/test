(() => {
  'use strict';

  if (window.__DORA_EXTRACTOR_CONTENT__) return;
  window.__DORA_EXTRACTOR_CONTENT__ = true;

  const CONFIG_KEY = 'doraExtractorConfigV1';
  const STATE_KEY = 'doraExtractorStateV1';
  const PANEL_ID = 'dora-extractor-panel';
  const MAX_NETWORK_RECORDS = 50;
  const KNOWN_STATUSES = [
    'In Bearbeitung',
    'Freigegeben',
    'Vorabstimmung',
    'Freigabe',
    'Importiert',
    'Archiviert'
  ];

  const DEFAULT_CONFIG = {
    maxPages: 250,
    pageDelayMs: 1200,
    reportingDate: new Date().toISOString().slice(0, 10),
    dueSoonDays: 30,
    completedStatuses: ['Freigegeben', 'Erledigt', 'Abgeschlossen', 'Done', 'Completed'],
    modules: {
      schutzbedarf: {
        label: 'Schutzbedarfsfeststellungen',
        routeHint: '/#/infosec/list',
        row: '',
        title: '',
        status: '',
        due: '',
        detailLink: 'a[href]',
        next: '',
        extra: {}
      },
      siko: {
        label: 'Soll-/Ist-Abgleiche (SiKo)',
        routeHint: '/#/infosec/listSecurityConcept',
        row: '',
        title: '',
        status: '',
        due: '',
        detailLink: 'a[href*="securityConceptOverview"], a[href]',
        next: '',
        extra: {}
      },
      massnahmen: {
        label: 'Maßnahmen',
        routeHint: '/#/aufgaben/list',
        row: '',
        title: '',
        status: '',
        due: '',
        detailLink: 'a[href]',
        next: '',
        extra: {
          risk_reference: '',
          asset_reference: '',
          siko_reference: ''
        }
      }
    },
    detail: {
      scalars: {
        title: 'h1',
        status: '',
        progress_percent: '',
        total_requirements: '',
        completed_requirements: '',
        outstanding_requirements: '',
        deviations: '',
        risk_score: '',
        linked_measures: ''
      },
      deviations: {
        row: '',
        category: '',
        requirement: '',
        risk: '',
        measure: ''
      }
    }
  };

  const DEFAULT_STATE = {
    discoveryEnabled: false,
    network: [],
    listRecords: {
      schutzbedarf: [],
      siko: [],
      massnahmen: []
    },
    sikoDetails: [],
    deviations: [],
    detailQueue: null,
    logs: []
  };

  let config = structuredClone(DEFAULT_CONFIG);
  let state = structuredClone(DEFAULT_STATE);
  let panel = null;
  let currentModule = 'siko';
  let isCrawling = false;
  let saveTimer = null;
  let pickerCleanup = null;

  function mergeDeep(target, source) {
    if (!source || typeof source !== 'object') return target;
    for (const [key, value] of Object.entries(source)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (!target[key] || typeof target[key] !== 'object') target[key] = {};
        mergeDeep(target[key], value);
      } else {
        target[key] = value;
      }
    }
    return target;
  }

  async function loadStoredData() {
    const stored = await chrome.storage.local.get([CONFIG_KEY, STATE_KEY]);
    config = mergeDeep(structuredClone(DEFAULT_CONFIG), stored[CONFIG_KEY] || {});
    state = mergeDeep(structuredClone(DEFAULT_STATE), stored[STATE_KEY] || {});
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      chrome.storage.local.set({ [STATE_KEY]: state }).catch(console.error);
    }, 300);
  }

  async function saveConfig() {
    await chrome.storage.local.set({ [CONFIG_KEY]: config });
  }

  function log(message, level = 'info') {
    const entry = {
      at: new Date().toISOString(),
      level,
      message: String(message)
    };
    state.logs.push(entry);
    if (state.logs.length > 100) state.logs.splice(0, state.logs.length - 100);
    scheduleSave();
    renderLog();
  }

  function normalizeText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function selectorText(root, selector) {
    if (!selector) return '';
    try {
      const element = root.querySelector(selector);
      return normalizeText(element?.innerText || element?.textContent || '');
    } catch (error) {
      log(`Invalid selector: ${selector}`, 'error');
      return '';
    }
  }

  function selectorHref(root, selector) {
    if (!selector) return '';
    try {
      const element = root.querySelector(selector);
      if (!element) return '';
      const href = element.getAttribute('href') || '';
      return href ? new URL(href, location.href).href : '';
    } catch {
      return '';
    }
  }

  function parseDate(text) {
    const match = String(text).match(/\b(\d{2}\.\d{2}\.\d{4})\b/);
    return match ? match[1] : '';
  }

  function parseInteger(text) {
    const match = String(text).match(/-?\d[\d.\s]*/);
    if (!match) return null;
    const value = Number(match[0].replace(/[.\s]/g, ''));
    return Number.isFinite(value) ? value : null;
  }

  function findStatus(text) {
    const normalized = normalizeText(text).toLowerCase();
    return KNOWN_STATUSES.find((status) => normalized.includes(status.toLowerCase())) || '';
  }


  function normalizeWorkflowStatus(rawStatus) {
    const normalized = normalizeText(rawStatus).toUpperCase();
    const mapping = {
      'IN BEARBEITUNG': 'In progress',
      'FREIGEGEBEN': 'Completed',
      'VORABSTIMMUNG': 'Under review',
      'FREIGABE': 'Awaiting approval',
      'IMPORTIERT': 'Imported',
      'ARCHIVIERT': 'Archived'
    };
    return mapping[normalized] || normalizeText(rawStatus) || 'Unknown';
  }

  function germanDateToDate(value) {
    const match = String(value || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if (!match) return null;
    const parsed = new Date(`${match[3]}-${match[2]}-${match[1]}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function classifyMeasure(statusRaw, dueDate) {
    const completed = (config.completedStatuses || [])
      .map((item) => normalizeText(item).toLowerCase())
      .includes(normalizeText(statusRaw).toLowerCase());
    if (completed || normalizeWorkflowStatus(statusRaw) === 'Completed') return 'Completed';

    const due = germanDateToDate(dueDate);
    if (!due) return 'No due date';
    const reporting = new Date(`${config.reportingDate || new Date().toISOString().slice(0, 10)}T00:00:00`);
    const dueSoon = new Date(reporting);
    dueSoon.setDate(dueSoon.getDate() + Number(config.dueSoonDays || 30));
    if (due < reporting) return 'Overdue';
    if (due <= dueSoon) return 'Due soon';
    return 'On track';
  }

  function objectIdFromText(text) {
    const bracket = String(text).match(/\[(\d+)\]/);
    if (bracket) return bracket[1];
    const hash = String(text).match(/#(\d+)/);
    return hash ? hash[1] : '';
  }

  function csvEscape(value) {
    const text = value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  }

  function toCsv(rows) {
    if (!rows.length) return '';
    const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    return [
      headers.map(csvEscape).join(','),
      ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(','))
    ].join('\r\n');
  }

  function downloadFile(filename, content, type = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.documentElement.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function timestamp() {
    return new Date().toISOString().replace(/[:.]/g, '-');
  }

  function injectPageBridge() {
    if (document.documentElement.dataset.doraBridgeInjected === 'true') return;
    document.documentElement.dataset.doraBridgeInjected = 'true';
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('page-bridge.js');
    script.onload = () => script.remove();
    (document.head || document.documentElement).appendChild(script);
  }

  function sendBridgeCommand(type) {
    window.postMessage({ source: 'DORA_EXTRACTOR_CONTENT', type }, '*');
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.data?.source !== 'DORA_EXTRACTOR_PAGE') return;
    if (event.data.type === 'BRIDGE_READY' && state.discoveryEnabled) {
      sendBridgeCommand('START_NETWORK_CAPTURE');
      return;
    }
    if (event.data.type !== 'NETWORK_RESPONSE' || !state.discoveryEnabled) return;

    const payload = event.data.payload;
    if (!payload?.url) return;
    state.network.push(payload);
    if (state.network.length > MAX_NETWORK_RECORDS) {
      state.network.splice(0, state.network.length - MAX_NETWORK_RECORDS);
    }
    scheduleSave();
    updateCounters();
  });

  function moduleConfig() {
    return config.modules[currentModule];
  }

  function safeJsonObject(text, fallback = {}) {
    try {
      const parsed = JSON.parse(text || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function extractRowsFromCurrentPage(moduleName = currentModule, persist = true) {
    const module = config.modules[moduleName];
    if (!module.row) throw new Error('Set the row selector first.');

    let rows;
    try {
      rows = [...document.querySelectorAll(module.row)];
    } catch {
      throw new Error(`Invalid row selector: ${module.row}`);
    }

    const extractedAt = new Date().toISOString();
    const records = rows.map((row, index) => {
      const rowText = normalizeText(row.innerText || row.textContent || '');
      const title = selectorText(row, module.title) || rowText.split(/\n/)[0] || rowText.slice(0, 180);
      const statusRaw = selectorText(row, module.status) || findStatus(rowText);
      const dueDate = selectorText(row, module.due) || parseDate(rowText);
      const detailUrl = selectorHref(row, module.detailLink);
      const normalizedDueDate = parseDate(dueDate) || dueDate;
      const record = {
        module: moduleName,
        object_id: objectIdFromText(title) || objectIdFromText(rowText),
        title,
        status: statusRaw,
        reporting_status: normalizeWorkflowStatus(statusRaw),
        due_date: normalizedDueDate,
        timing_status: moduleName === 'massnahmen' ? classifyMeasure(statusRaw, normalizedDueDate) : '',
        detail_url: detailUrl,
        source_page: location.href,
        row_number: index + 1,
        row_text: rowText,
        extracted_at: extractedAt
      };
      for (const [field, selector] of Object.entries(module.extra || {})) {
        record[field] = selector ? selectorText(row, selector) : '';
      }
      return record;
    });

    if (persist) {
      const existing = state.listRecords[moduleName] || [];
      const map = new Map(existing.map((record) => [recordKey(record), record]));
      for (const record of records) map.set(recordKey(record), record);
      state.listRecords[moduleName] = [...map.values()];
      scheduleSave();
      updateCounters();
    }
    return records;
  }

  function recordKey(record) {
    return record.detail_url || record.object_id || `${record.title}|${record.due_date}|${record.status}`;
  }

  function currentPageSignature(moduleName = currentModule) {
    try {
      const records = extractRowsFromCurrentPage(moduleName, false);
      return records.map((record) => `${record.title}|${record.status}`).join('||');
    } catch {
      return '';
    }
  }

  function isDisabled(element) {
    if (!element) return true;
    return element.hasAttribute('disabled') ||
      element.getAttribute('aria-disabled') === 'true' ||
      /disabled|inactive/i.test(element.className || '');
  }

  async function waitForSignatureChange(oldSignature, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await sleep(300);
      const next = currentPageSignature();
      if (next && next !== oldSignature) return true;
    }
    return false;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function crawlListPages() {
    if (isCrawling) return;
    const module = moduleConfig();
    if (!module.row || !module.next) {
      log('Configure both row and next-page selectors before crawling.', 'error');
      return;
    }

    isCrawling = true;
    setBusy(true);
    const visited = new Set();
    let pages = 0;

    try {
      while (pages < Number(config.maxPages || 250)) {
        const signature = currentPageSignature();
        if (!signature || visited.has(signature)) break;
        visited.add(signature);

        const records = extractRowsFromCurrentPage(currentModule, true);
        pages += 1;
        log(`${module.label}: page ${pages}, ${records.length} visible rows.`);

        const next = document.querySelector(module.next);
        if (!next || isDisabled(next)) break;
        next.click();
        const changed = await waitForSignatureChange(signature);
        if (!changed) {
          log('Next-page click did not change the result list.', 'warn');
          break;
        }
        await sleep(Number(config.pageDelayMs || 1200));
      }
      log(`${module.label}: crawl finished after ${pages} page(s).`);
    } catch (error) {
      log(`Crawl failed: ${error.message}`, 'error');
    } finally {
      isCrawling = false;
      setBusy(false);
    }
  }

  function leafTexts() {
    const selector = 'th,td,span,div,p,strong,label';
    return [...document.querySelectorAll(selector)]
      .filter((element) => {
        if (!isVisible(element)) return false;
        const own = normalizeText(element.innerText || element.textContent || '');
        if (!own || own.length > 120) return false;
        const childText = [...element.children].some((child) => normalizeText(child.innerText || child.textContent || ''));
        return !childText;
      })
      .map((element) => normalizeText(element.innerText || element.textContent || ''));
  }

  function summaryHeuristics() {
    const result = {};
    const text = normalizeText(document.body.innerText || '');

    const risk = text.match(/Risiko-Score\s*:\s*(\d+)\s*\(([^)]+)\)/i);
    if (risk) result.risk_score = `${risk[1]} (${risk[2]})`;

    const measures = text.match(/Maßnahmen\s*:\s*(\d+)/i);
    if (measures) result.linked_measures = Number(measures[1]);

    const percent = text.match(/Bearbeitungsstand(?:\s+in\s+Prozent)?\s*(\d+)\s*%/i);
    if (percent) result.progress_percent = Number(percent[1]);

    const leaves = leafTexts();
    const headers = [
      'Bearbeitungsstand in Prozent',
      'Gesamt',
      'Vollständig ausgefüllt',
      'noch auszufüllen',
      'Abweichungen'
    ];
    const positions = headers.map((header) => leaves.findIndex((value) => value.toLowerCase() === header.toLowerCase()));
    if (positions.every((position) => position >= 0)) {
      const lastHeader = Math.max(...positions);
      const numeric = [];
      for (let i = lastHeader + 1; i < Math.min(leaves.length, lastHeader + 80); i += 1) {
        if (/^\d+\s*%?$/.test(leaves[i])) numeric.push(leaves[i]);
        if (numeric.length >= 5) break;
      }
      if (numeric.length >= 5) {
        result.progress_percent = parseInteger(numeric[0]);
        result.total_requirements = parseInteger(numeric[1]);
        result.completed_requirements = parseInteger(numeric[2]);
        result.outstanding_requirements = parseInteger(numeric[3]);
        result.deviations = parseInteger(numeric[4]);
      }
    }

    if (!result.status) {
      const buttons = [...document.querySelectorAll('button, [role="button"]')];
      for (const button of buttons) {
        const status = findStatus(button.innerText || button.textContent || '');
        if (status) {
          result.status = status;
          break;
        }
      }
    }
    return result;
  }

  function extractDetailData() {
    const heuristics = summaryHeuristics();
    const detail = {
      detail_url: location.href,
      extracted_at: new Date().toISOString()
    };

    for (const [field, selector] of Object.entries(config.detail.scalars || {})) {
      const raw = selector ? selectorText(document, selector) : '';
      const value = raw || heuristics[field] || '';
      if (['progress_percent', 'total_requirements', 'completed_requirements', 'outstanding_requirements', 'deviations', 'linked_measures'].includes(field)) {
        detail[field] = typeof value === 'number' ? value : parseInteger(value);
      } else {
        detail[field] = value;
      }
    }

    if (!detail.title) detail.title = normalizeText(document.querySelector('h1,h2')?.innerText || document.title);
    if (!detail.status) detail.status = heuristics.status || findStatus(document.body.innerText || '');

    const deviationRows = [];
    const deviationConfig = config.detail.deviations || {};
    if (deviationConfig.row) {
      try {
        [...document.querySelectorAll(deviationConfig.row)].forEach((row, index) => {
          const rowText = normalizeText(row.innerText || row.textContent || '');
          deviationRows.push({
            detail_url: location.href,
            siko_title: detail.title,
            deviation_number: index + 1,
            category: selectorText(row, deviationConfig.category),
            requirement: selectorText(row, deviationConfig.requirement) || rowText,
            risk: selectorText(row, deviationConfig.risk),
            measure: selectorText(row, deviationConfig.measure),
            row_text: rowText,
            extracted_at: detail.extracted_at
          });
        });
      } catch (error) {
        log(`Deviation selector failed: ${error.message}`, 'error');
      }
    }

    return { detail, deviationRows };
  }

  function storeCurrentDetail() {
    const { detail, deviationRows } = extractDetailData();
    const detailsMap = new Map(state.sikoDetails.map((item) => [item.detail_url, item]));
    detailsMap.set(detail.detail_url, detail);
    state.sikoDetails = [...detailsMap.values()];

    const deviationsMap = new Map(state.deviations.map((item) => [`${item.detail_url}|${item.deviation_number}`, item]));
    for (const item of deviationRows) deviationsMap.set(`${item.detail_url}|${item.deviation_number}`, item);
    state.deviations = [...deviationsMap.values()];
    scheduleSave();
    updateCounters();
    log(`Stored SiKo detail: ${detail.title || detail.detail_url}; Abweichungen: ${detail.deviations ?? 'unknown'}.`);
    return detail;
  }

  async function startDetailQueue() {
    const urls = [...new Set((state.listRecords.siko || []).map((item) => item.detail_url).filter(Boolean))];
    if (!urls.length) {
      log('No SiKo detail URLs are stored. Extract the SiKo list first.', 'error');
      return;
    }
    state.detailQueue = {
      active: true,
      urls,
      index: 0,
      returnUrl: location.href,
      startedAt: new Date().toISOString()
    };
    await chrome.storage.local.set({ [STATE_KEY]: state });
    log(`Starting detail crawl for ${urls.length} SiKo records.`);
    location.href = urls[0];
    setTimeout(() => runDetailQueueIfNeeded().catch(console.error), 1200);
  }

  function normalizeUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      return `${parsed.origin}${parsed.pathname}${parsed.hash}`.replace(/\/$/, '');
    } catch {
      return String(url).replace(/\/$/, '');
    }
  }

  async function runDetailQueueIfNeeded() {
    const queue = state.detailQueue;
    if (!queue?.active || !queue.urls?.length) return;

    const target = queue.urls[queue.index];
    if (!target) {
      queue.active = false;
      await chrome.storage.local.set({ [STATE_KEY]: state });
      chrome.runtime.sendMessage({ type: 'DORA_BADGE', text: '' });
      return;
    }

    if (normalizeUrl(target) !== normalizeUrl(location.href)) return;

    await sleep(Number(config.pageDelayMs || 1200) + 800);
    try {
      storeCurrentDetail();
    } catch (error) {
      log(`Detail extraction failed on ${location.href}: ${error.message}`, 'error');
    }

    queue.index += 1;
    await chrome.storage.local.set({ [STATE_KEY]: state });
    chrome.runtime.sendMessage({ type: 'DORA_BADGE', text: `${queue.index}/${queue.urls.length}` });

    if (queue.index < queue.urls.length) {
      await sleep(Number(config.pageDelayMs || 1200));
      location.href = queue.urls[queue.index];
      setTimeout(() => runDetailQueueIfNeeded().catch(console.error), 1200);
    } else {
      queue.active = false;
      await chrome.storage.local.set({ [STATE_KEY]: state });
      chrome.runtime.sendMessage({ type: 'DORA_BADGE', text: 'OK' });
      log(`Detail crawl completed: ${queue.urls.length} records.`);
      if (queue.returnUrl) {
        await sleep(1000);
        location.href = queue.returnUrl;
      }
    }
  }

  function isVisible(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
  }

  function attrSelector(name, value) {
    return `[${name}="${CSS.escape(value)}"]`;
  }

  function uniqueSelector(element, root = document) {
    if (!(element instanceof Element)) return '';
    const testId = element.getAttribute('data-testid');
    if (testId) {
      const candidate = attrSelector('data-testid', testId);
      if (root.querySelectorAll(candidate).length === 1) return candidate;
    }
    if (element.id) {
      const candidate = `#${CSS.escape(element.id)}`;
      if (root.querySelectorAll(candidate).length === 1) return candidate;
    }
    const aria = element.getAttribute('aria-label');
    if (aria) {
      const candidate = attrSelector('aria-label', aria);
      if (root.querySelectorAll(candidate).length === 1) return candidate;
    }
    const name = element.getAttribute('name');
    if (name) {
      const candidate = `${element.tagName.toLowerCase()}${attrSelector('name', name)}`;
      if (root.querySelectorAll(candidate).length === 1) return candidate;
    }

    const path = [];
    let current = element;
    while (current && current !== root && current !== document.documentElement) {
      let part = current.tagName.toLowerCase();
      const classes = [...current.classList].filter((item) => !/\d{4,}|^css-|^ng-|^_/.test(item)).slice(0, 2);
      if (classes.length) part += `.${classes.map((item) => CSS.escape(item)).join('.')}`;
      const parent = current.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((item) => item.tagName === current.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
      path.unshift(part);
      const candidate = path.join(' > ');
      try {
        if (root.querySelectorAll(candidate).length === 1) return candidate;
      } catch {
        // Continue building the path.
      }
      current = parent;
    }
    return path.join(' > ');
  }

  function repeatableSelector(element) {
    if (!(element instanceof Element)) return '';
    const candidates = [];
    const testId = element.getAttribute('data-testid');
    if (testId) candidates.push(attrSelector('data-testid', testId));
    const role = element.getAttribute('role');
    if (role) candidates.push(`${element.tagName.toLowerCase()}${attrSelector('role', role)}`);
    const classes = [...element.classList].filter((item) => !/\d{4,}|^css-|^ng-|^_/.test(item));
    for (let count = Math.min(3, classes.length); count >= 1; count -= 1) {
      candidates.push(`${element.tagName.toLowerCase()}.${classes.slice(0, count).map((item) => CSS.escape(item)).join('.')}`);
    }
    for (const candidate of candidates) {
      try {
        const matches = document.querySelectorAll(candidate).length;
        if (matches >= 2 && matches <= 1000) return candidate;
      } catch {
        // Ignore invalid candidate.
      }
    }
    return uniqueSelector(element);
  }

  function relativeSelector(element, root) {
    if (!root || !root.contains(element)) return uniqueSelector(element);
    return uniqueSelector(element, root);
  }

  function snapshotElements() {
    const elements = [...document.querySelectorAll('button,a,input,select,textarea,[role],[data-testid],[aria-label]')]
      .filter(isVisible)
      .slice(0, 3000)
      .map((element, index) => ({
        index,
        selector: uniqueSelector(element),
        tag: element.tagName,
        text: normalizeText(element.innerText || element.textContent || '').slice(0, 300),
        id: element.id || '',
        class: typeof element.className === 'string' ? element.className : '',
        role: element.getAttribute('role') || '',
        aria_label: element.getAttribute('aria-label') || '',
        data_testid: element.getAttribute('data-testid') || '',
        href: element.getAttribute('href') || ''
      }));
    downloadFile(`dora-elements-${timestamp()}.json`, JSON.stringify(elements, null, 2), 'application/json');
    log(`Exported ${elements.length} visible element descriptors.`);
  }

  function startSelectorPicker(field) {
    if (pickerCleanup) pickerCleanup();
    const highlight = document.createElement('div');
    highlight.id = 'dora-selector-highlight';
    document.documentElement.appendChild(highlight);
    panel.classList.add('dora-picking');

    let target = null;
    const move = (event) => {
      const candidate = event.target;
      if (!(candidate instanceof Element) || candidate.closest(`#${PANEL_ID}`)) return;
      target = candidate;
      const rect = candidate.getBoundingClientRect();
      Object.assign(highlight.style, {
        left: `${rect.left + scrollX}px`,
        top: `${rect.top + scrollY}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`
      });
    };

    const click = (event) => {
      if (!target || target.closest(`#${PANEL_ID}`)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      let selector = '';
      if (field === 'row') {
        selector = repeatableSelector(target);
      } else if (['title', 'status', 'due', 'detailLink'].includes(field)) {
        const rowSelector = getField('row');
        let row = null;
        try {
          row = rowSelector ? target.closest(rowSelector) : null;
        } catch {
          row = null;
        }
        selector = row ? relativeSelector(target, row) : uniqueSelector(target);
      } else {
        selector = uniqueSelector(target);
      }
      setField(field, selector);
      cleanup();
      log(`Picked selector for ${field}: ${selector}`);
    };

    const key = (event) => {
      if (event.key === 'Escape') cleanup();
    };

    function cleanup() {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      highlight.remove();
      panel.classList.remove('dora-picking');
      pickerCleanup = null;
    }

    pickerCleanup = cleanup;
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    log(`Click an element for ${field}; press Escape to cancel.`);
  }

  function createPanel() {
    if (panel) return;
    panel = document.createElement('aside');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <header>
        <strong>DORA Status Extractor</strong>
        <div>
          <button type="button" data-action="minimize" title="Minimize">−</button>
          <button type="button" data-action="close" title="Close">×</button>
        </div>
      </header>
      <div class="dora-body">
        <label>Area
          <select id="dora-module">
            <option value="schutzbedarf">Schutzbedarfsfeststellungen</option>
            <option value="siko" selected>Soll-/Ist-Abgleiche (SiKo)</option>
            <option value="massnahmen">Maßnahmen</option>
          </select>
        </label>

        <section>
          <h3>List selectors</h3>
          ${selectorFieldHtml('row', 'Result row')}
          ${selectorFieldHtml('title', 'Title within row')}
          ${selectorFieldHtml('status', 'Status within row')}
          ${selectorFieldHtml('due', 'Due date within row')}
          ${selectorFieldHtml('detailLink', 'Detail link within row')}
          ${selectorFieldHtml('next', 'Next-page button')}
          <label>Extra fields as JSON
            <textarea id="dora-extra" rows="3" spellcheck="false"></textarea>
          </label>
          <div class="dora-grid">
            <label>Max pages<input id="dora-max-pages" type="number" min="1" max="2000"></label>
            <label>Delay ms<input id="dora-delay" type="number" min="200" max="30000"></label>
            <label>Reporting date<input id="dora-reporting-date" type="date"></label>
            <label>Due soon days<input id="dora-due-soon" type="number" min="0" max="365"></label>
          </div>
          <label>Completed measure statuses, comma separated
            <input id="dora-completed-statuses" type="text">
          </label>
          <div class="dora-actions">
            <button type="button" data-action="save-config">Save settings</button>
            <button type="button" data-action="test-selectors">Test</button>
            <button type="button" data-action="extract-current">Extract page</button>
            <button type="button" data-action="crawl-pages">Crawl pages</button>
          </div>
        </section>

        <section>
          <h3>SiKo details</h3>
          <label>Scalar selectors as JSON
            <textarea id="dora-detail-scalars" rows="6" spellcheck="false"></textarea>
          </label>
          <label>Deviation selectors as JSON
            <textarea id="dora-deviation-selectors" rows="5" spellcheck="false"></textarea>
          </label>
          <div class="dora-actions">
            <button type="button" data-action="extract-detail">Extract current detail</button>
            <button type="button" data-action="crawl-details">Crawl stored SiKo details</button>
          </div>
        </section>

        <section>
          <h3>API discovery</h3>
          <div class="dora-actions">
            <button type="button" data-action="start-discovery">Start</button>
            <button type="button" data-action="stop-discovery">Stop</button>
            <button type="button" data-action="export-network">Export JSON</button>
            <button type="button" data-action="snapshot-elements">Element snapshot</button>
          </div>
          <p class="dora-note">Start capture, then reload or navigate through the tool. Only JSON responses after capture starts are stored.</p>
        </section>

        <section>
          <h3>Exports</h3>
          <div class="dora-actions">
            <button type="button" data-action="export-list">Current area CSV</button>
            <button type="button" data-action="export-details">SiKo details CSV</button>
            <button type="button" data-action="export-deviations">Abweichungen CSV</button>
            <button type="button" data-action="export-summary">Summary CSV</button>
            <button type="button" data-action="export-bundle">All data JSON</button>
            <button type="button" class="danger" data-action="clear-data">Clear extracted data</button>
          </div>
        </section>

        <section class="dora-counters">
          <h3>Stored records</h3>
          <div id="dora-counts"></div>
        </section>

        <section>
          <h3>Log</h3>
          <pre id="dora-log"></pre>
        </section>
      </div>
    `;
    document.documentElement.appendChild(panel);
    bindPanelEvents();
    loadConfigIntoPanel();
    updateCounters();
    renderLog();
  }

  function selectorFieldHtml(id, label) {
    return `<label>${label}<span class="dora-selector-line"><input id="dora-${id}" type="text" spellcheck="false"><button type="button" data-pick="${id}" title="Pick from page">Pick</button></span></label>`;
  }

  function getField(name) {
    return panel?.querySelector(`#dora-${name}`)?.value.trim() || '';
  }

  function setField(name, value) {
    const input = panel?.querySelector(`#dora-${name}`);
    if (input) input.value = value || '';
  }

  function loadConfigIntoPanel() {
    if (!panel) return;
    panel.querySelector('#dora-module').value = currentModule;
    const module = moduleConfig();
    for (const field of ['row', 'title', 'status', 'due', 'detailLink', 'next']) setField(field, module[field] || '');
    panel.querySelector('#dora-extra').value = JSON.stringify(module.extra || {}, null, 2);
    panel.querySelector('#dora-max-pages').value = config.maxPages;
    panel.querySelector('#dora-delay').value = config.pageDelayMs;
    panel.querySelector('#dora-reporting-date').value = config.reportingDate || new Date().toISOString().slice(0, 10);
    panel.querySelector('#dora-due-soon').value = config.dueSoonDays ?? 30;
    panel.querySelector('#dora-completed-statuses').value = (config.completedStatuses || []).join(', ');
    panel.querySelector('#dora-detail-scalars').value = JSON.stringify(config.detail.scalars || {}, null, 2);
    panel.querySelector('#dora-deviation-selectors').value = JSON.stringify(config.detail.deviations || {}, null, 2);
  }

  function readConfigFromPanel() {
    const module = moduleConfig();
    for (const field of ['row', 'title', 'status', 'due', 'detailLink', 'next']) module[field] = getField(field);
    const extraText = panel.querySelector('#dora-extra').value;
    const scalarsText = panel.querySelector('#dora-detail-scalars').value;
    const deviationsText = panel.querySelector('#dora-deviation-selectors').value;

    const extra = safeJsonObject(extraText, null);
    const scalars = safeJsonObject(scalarsText, null);
    const deviations = safeJsonObject(deviationsText, null);
    if (extra === null || scalars === null || deviations === null) throw new Error('One of the JSON configuration fields is invalid.');

    module.extra = extra;
    config.detail.scalars = scalars;
    config.detail.deviations = deviations;
    config.maxPages = Number(panel.querySelector('#dora-max-pages').value || 250);
    config.pageDelayMs = Number(panel.querySelector('#dora-delay').value || 1200);
    config.reportingDate = panel.querySelector('#dora-reporting-date').value || new Date().toISOString().slice(0, 10);
    config.dueSoonDays = Number(panel.querySelector('#dora-due-soon').value || 30);
    config.completedStatuses = panel.querySelector('#dora-completed-statuses').value.split(',').map((item) => normalizeText(item)).filter(Boolean);
  }

  async function saveConfigFromPanel() {
    readConfigFromPanel();
    await saveConfig();
    log('Configuration saved.');
  }

  function testSelectors() {
    readConfigFromPanel();
    const module = moduleConfig();
    if (!module.row) throw new Error('Row selector is empty.');
    const rows = [...document.querySelectorAll(module.row)];
    const preview = extractRowsFromCurrentPage(currentModule, false).slice(0, 3);
    log(`Selector test: ${rows.length} row(s). Preview: ${preview.map((item) => item.title).join(' | ') || 'no titles'}.`);
  }

  function setBusy(busy) {
    if (!panel) return;
    panel.classList.toggle('dora-busy', busy);
  }

  function updateCounters() {
    if (!panel) return;
    const counts = panel.querySelector('#dora-counts');
    counts.textContent = [
      `Schutzbedarf: ${(state.listRecords.schutzbedarf || []).length}`,
      `SiKo: ${(state.listRecords.siko || []).length}`,
      `Maßnahmen: ${(state.listRecords.massnahmen || []).length}`,
      `SiKo details: ${state.sikoDetails.length}`,
      `Abweichungen: ${state.deviations.length}`,
      `Network responses: ${state.network.length}`
    ].join('\n');
  }

  function renderLog() {
    if (!panel) return;
    const element = panel.querySelector('#dora-log');
    const entries = state.logs.slice(-15).map((entry) => `${entry.at.slice(11, 19)} ${entry.level.toUpperCase()} ${entry.message}`);
    element.textContent = entries.join('\n');
    element.scrollTop = element.scrollHeight;
  }

  async function clearData() {
    const confirmed = confirm('Clear all extracted rows, details, deviations, network captures and logs?');
    if (!confirmed) return;
    const discoveryEnabled = state.discoveryEnabled;
    state = structuredClone(DEFAULT_STATE);
    state.discoveryEnabled = discoveryEnabled;
    await chrome.storage.local.set({ [STATE_KEY]: state });
    updateCounters();
    renderLog();
  }

  function exportCurrentList() {
    const records = state.listRecords[currentModule] || [];
    downloadFile(`dora-${currentModule}-${timestamp()}.csv`, '\uFEFF' + toCsv(records), 'text/csv;charset=utf-8');
  }

  function exportDetails() {
    downloadFile(`dora-siko-details-${timestamp()}.csv`, '\uFEFF' + toCsv(state.sikoDetails), 'text/csv;charset=utf-8');
  }

  function exportDeviations() {
    downloadFile(`dora-abweichungen-${timestamp()}.csv`, '\uFEFF' + toCsv(state.deviations), 'text/csv;charset=utf-8');
  }


  function buildSummaryRows() {
    const rows = [];
    for (const [moduleName, records] of Object.entries(state.listRecords)) {
      rows.push({ area: moduleName, metric: 'Total', value: records.length, percentage: records.length ? 100 : 0 });
      const statuses = new Map();
      for (const record of records) {
        const status = record.reporting_status || normalizeWorkflowStatus(record.status);
        statuses.set(status, (statuses.get(status) || 0) + 1);
      }
      for (const [status, count] of statuses) {
        rows.push({
          area: moduleName,
          metric: `Status: ${status}`,
          value: count,
          percentage: records.length ? Number((count / records.length * 100).toFixed(2)) : 0
        });
      }
      if (moduleName === 'massnahmen') {
        const timings = new Map();
        for (const record of records) {
          const timing = classifyMeasure(record.status, record.due_date);
          timings.set(timing, (timings.get(timing) || 0) + 1);
        }
        for (const [timing, count] of timings) {
          rows.push({
            area: moduleName,
            metric: `Timing: ${timing}`,
            value: count,
            percentage: records.length ? Number((count / records.length * 100).toFixed(2)) : 0
          });
        }
      }
    }

    const deviationValues = state.sikoDetails
      .map((item) => Number(item.deviations))
      .filter((value) => Number.isFinite(value));
    rows.push({ area: 'siko_details', metric: 'Total detail records', value: state.sikoDetails.length, percentage: '' });
    rows.push({ area: 'siko_details', metric: 'SiKos with deviations', value: deviationValues.filter((value) => value > 0).length, percentage: state.sikoDetails.length ? Number((deviationValues.filter((value) => value > 0).length / state.sikoDetails.length * 100).toFixed(2)) : 0 });
    rows.push({ area: 'siko_details', metric: 'Total deviations', value: deviationValues.reduce((sum, value) => sum + value, 0), percentage: '' });
    rows.push({ area: 'deviations', metric: 'Extracted individual deviation rows', value: state.deviations.length, percentage: '' });
    return rows;
  }

  function exportSummary() {
    downloadFile(`dora-summary-${timestamp()}.csv`, '\uFEFF' + toCsv(buildSummaryRows()), 'text/csv;charset=utf-8');
  }

  function bindPanelEvents() {
    panel.addEventListener('click', async (event) => {
      const picker = event.target.closest('[data-pick]');
      if (picker) {
        startSelectorPicker(picker.dataset.pick);
        return;
      }

      const button = event.target.closest('[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      try {
        if (action === 'close') panel.classList.add('dora-hidden');
        else if (action === 'minimize') panel.classList.toggle('dora-minimized');
        else if (action === 'save-config') await saveConfigFromPanel();
        else if (action === 'test-selectors') testSelectors();
        else if (action === 'extract-current') {
          readConfigFromPanel();
          const records = extractRowsFromCurrentPage(currentModule, true);
          log(`Extracted ${records.length} visible ${moduleConfig().label} rows.`);
        }
        else if (action === 'crawl-pages') {
          await saveConfigFromPanel();
          await crawlListPages();
        }
        else if (action === 'extract-detail') {
          await saveConfigFromPanel();
          storeCurrentDetail();
        }
        else if (action === 'crawl-details') {
          await saveConfigFromPanel();
          await startDetailQueue();
        }
        else if (action === 'start-discovery') {
          state.discoveryEnabled = true;
          scheduleSave();
          sendBridgeCommand('START_NETWORK_CAPTURE');
          log('API discovery started. Reload or navigate to generate requests.');
        }
        else if (action === 'stop-discovery') {
          state.discoveryEnabled = false;
          scheduleSave();
          sendBridgeCommand('STOP_NETWORK_CAPTURE');
          log('API discovery stopped.');
        }
        else if (action === 'export-network') {
          downloadFile(`dora-network-${timestamp()}.json`, JSON.stringify(state.network, null, 2), 'application/json');
        }
        else if (action === 'snapshot-elements') snapshotElements();
        else if (action === 'export-list') exportCurrentList();
        else if (action === 'export-details') exportDetails();
        else if (action === 'export-deviations') exportDeviations();
        else if (action === 'export-summary') exportSummary();
        else if (action === 'export-bundle') downloadFile(`dora-extract-${timestamp()}.json`, JSON.stringify({ config, state }, null, 2), 'application/json');
        else if (action === 'clear-data') await clearData();
      } catch (error) {
        log(error.message || String(error), 'error');
      }
    });

    panel.querySelector('#dora-module').addEventListener('change', (event) => {
      try {
        readConfigFromPanel();
      } catch {
        // Preserve prior valid configuration when changing modules.
      }
      currentModule = event.target.value;
      loadConfigIntoPanel();
      updateCounters();
    });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'DORA_TOGGLE_PANEL') return;
    createPanel();
    panel.classList.remove('dora-hidden');
  });

  async function initialize() {
    await loadStoredData();
    if (state.discoveryEnabled) setTimeout(() => sendBridgeCommand('START_NETWORK_CAPTURE'), 300);
    await runDetailQueueIfNeeded();
  }

  initialize().catch((error) => console.error('DORA extractor initialization failed', error));
})();
