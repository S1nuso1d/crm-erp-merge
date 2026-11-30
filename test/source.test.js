'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchAll, getPage } = require('../lib/source');

function jsonResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) { return headers[name.toLowerCase()] ?? null; },
    },
    async json() { return payload; },
  };
}

test('fetches all pages with the auth header and deduplicates overlapping IDs', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const page = Number(new URL(url).searchParams.get('page'));
    if (page === 1) return jsonResponse({ page: 1, total_pages: 2, total: 3, items: [{ id: 1 }, { id: 2 }] });
    return jsonResponse({ page: 2, total_pages: 2, total: 3, items: [{ id: 2 }, { id: 3 }] });
  };

  const result = await fetchAll('crm', 'id', {
    token: 'test-secret',
    baseUrl: 'https://example.test/api/v3',
    fetchImpl,
    sleepFn: async () => {},
  });

  assert.deepEqual(result.items.map((row) => row.id), [1, 2, 3]);
  assert.equal(result.rawCount, 4);
  assert.equal(result.duplicateRows, 1);
  assert.equal(result.reportedTotal, 3);
  assert.equal(result.totalPages, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.options.headers['X-Auth-Token'] === 'test-secret'));
});

test('retries rate limits and then succeeds', async () => {
  let calls = 0;
  const result = await getPage('erp', 1, {
    token: 'secret',
    baseUrl: 'https://example.test/api/v3',
    retries: 2,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({}, 429);
      return jsonResponse({ page: 1, total_pages: 1, items: [] });
    },
    sleepFn: async () => {},
  });

  assert.equal(calls, 2);
  assert.equal(result.page, 1);
});

test('does not retry non-retryable client errors', async () => {
  let calls = 0;
  await assert.rejects(() => getPage('crm', 1, {
    token: 'secret',
    baseUrl: 'https://example.test/api/v3',
    retries: 4,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({}, 401);
    },
    sleepFn: async () => {},
  }), /HTTP 401/);
  assert.equal(calls, 1);
});

test('fails clearly when pagination metadata is invalid', async () => {
  await assert.rejects(() => fetchAll('crm', 'id', {
    token: 'secret',
    baseUrl: 'https://example.test/api/v3',
    fetchImpl: async () => jsonResponse({ page: 1, total_pages: 'not-a-number', items: [] }),
    sleepFn: async () => {},
  }), /invalid total_pages/);
});
