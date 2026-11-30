'use strict';

const DEFAULT_BASE_URL = 'https://test.ooobs.ru/api/v3';
const DEFAULT_RETRIES = 4;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_CONCURRENCY = 3;
const MAX_PAGES = 10_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(response) {
  const value = response?.headers?.get?.('retry-after');
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 10_000);

  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - Date.now(), 10_000)) : null;
}

function isRetryableStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function getPage(source, page, options = {}) {
  const {
    token = process.env.API_TOKEN,
    baseUrl = process.env.SOURCE_API_BASE_URL || DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    retries = DEFAULT_RETRIES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    sleepFn = sleep,
  } = options;

  if (!token) throw new Error('API_TOKEN is not configured');
  if (typeof fetchImpl !== 'function') throw new Error('This runtime does not provide fetch()');
  if (!['crm', 'erp'].includes(source)) throw new Error(`Unsupported source: ${source}`);

  const url = `${String(baseUrl).replace(/\/$/, '')}/${source}?page=${page}`;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let delay = Math.min(250 * (2 ** attempt), 4_000);

    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'X-Auth-Token': token,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = `HTTP ${response.status}`;
        if (!isRetryableStatus(response.status)) {
          const fatalError = new Error(`${source} page ${page}: ${detail}`);
          fatalError.retryable = false;
          throw fatalError;
        }
        lastError = new Error(`${source} page ${page}: ${detail}`);
        delay = retryAfterMs(response) ?? delay;
      } else {
        const payload = await response.json();
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new Error(`${source} page ${page}: response is not a JSON object`);
        }
        return payload;
      }
    } catch (error) {
      if (error?.retryable === false) throw error;
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }

    if (attempt < retries) await sleepFn(delay);
  }

  throw new Error(`Failed to fetch ${source} page ${page} after ${retries + 1} attempts: ${lastError?.message || 'unknown error'}`);
}

async function mapLimit(values, limit, mapper) {
  const output = new Array(values.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= values.length) return;
      output[current] = await mapper(values[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, values.length) }, () => worker());
  await Promise.all(workers);
  return output;
}

function uniqueByPrimaryKey(pages, keyField) {
  const records = new Map();
  let rawCount = 0;
  let missingKeyIndex = 0;

  for (const page of pages) {
    for (const item of page.items) {
      rawCount += 1;
      const rawKey = item?.[keyField];
      const hasKey = rawKey !== null && rawKey !== undefined && String(rawKey).trim() !== '';
      // Preserve malformed records without an ID instead of collapsing all of them under "undefined".
      const key = hasKey ? String(rawKey) : `__missing_${missingKeyIndex++}`;
      records.set(key, item);
    }
  }

  return {
    items: [...records.values()],
    rawCount,
    duplicateRows: rawCount - records.size,
  };
}

async function fetchAll(source, keyField, options = {}) {
  const {
    concurrency = DEFAULT_CONCURRENCY,
    maxPages = MAX_PAGES,
  } = options;

  const first = await getPage(source, 1, options);
  if (!Array.isArray(first.items)) {
    throw new Error(`${source} page 1: missing items[]`);
  }
  if (first.page !== undefined && Number(first.page) !== 1) {
    throw new Error(`${source} page 1: response page does not match request`);
  }

  const totalPages = Number(first.total_pages);
  if (!Number.isInteger(totalPages) || totalPages < 1 || totalPages > maxPages) {
    throw new Error(`${source} page 1: invalid total_pages (${String(first.total_pages)})`);
  }

  const pageNumbers = Array.from({ length: totalPages - 1 }, (_, index) => index + 2);
  const otherPages = await mapLimit(pageNumbers, concurrency, async (pageNumber) => {
    const page = await getPage(source, pageNumber, options);
    if (!Array.isArray(page.items)) {
      throw new Error(`${source} page ${pageNumber}: missing items[]`);
    }
    if (page.page !== undefined && Number(page.page) !== pageNumber) {
      throw new Error(`${source} page ${pageNumber}: response page does not match request`);
    }
    if (page.total_pages !== undefined && Number(page.total_pages) !== totalPages) {
      throw new Error(`${source} page ${pageNumber}: total_pages changed during fetch`);
    }
    return page;
  });

  const result = uniqueByPrimaryKey([first, ...otherPages], keyField);
  return {
    items: result.items,
    rawCount: result.rawCount,
    duplicateRows: result.duplicateRows,
    reportedTotal: Number.isFinite(Number(first.total)) ? Number(first.total) : null,
    totalPages,
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  getPage,
  fetchAll,
  mapLimit,
  uniqueByPrimaryKey,
};
