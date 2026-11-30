'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/clients');

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    async json() { return payload; },
  };
}

async function invoke(request) {
  const headers = {};
  let body = '';
  const response = {
    statusCode: 0,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value = '') { body = value; },
  };
  await handler(request, response);
  return { statusCode: response.statusCode, headers, body: body ? JSON.parse(body) : null };
}

test('normal endpoint returns only the strict clients/stats schema', async (t) => {
  const previousFetch = globalThis.fetch;
  const previousToken = process.env.API_TOKEN;
  process.env.API_TOKEN = 'test-secret';
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/crm')) {
      return jsonResponse({ page: 1, total_pages: 1, total: 1, items: [{
        id: 'crm-1', name: 'Test Client', phone: '89990000000', email: 'test@example.ru',
        amount: 125, updated_at: '2026-01-01T00:00:00Z', status: 'new',
      }] });
    }
    return jsonResponse({ page: 1, total_pages: 1, total: 0, items: [] });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = previousToken;
  });

  const response = await invoke({ method: 'GET', url: '/api/clients' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(Object.keys(response.body).sort(), ['clients', 'stats']);
  assert.equal(response.body.stats.unique_clients, 1);
  assert.equal(response.headers['cache-control'].includes('no-store'), true);
});

test('debug endpoint adds service contacts and fetch diagnostics only when requested', async (t) => {
  const previousFetch = globalThis.fetch;
  const previousToken = process.env.API_TOKEN;
  process.env.API_TOKEN = 'test-secret';
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/crm')) {
      return jsonResponse({ page: 1, total_pages: 1, total: 0, items: [] });
    }
    return jsonResponse({ page: 1, total_pages: 1, total: 0, items: [] });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = previousToken;
  });

  const response = await invoke({ method: 'GET', url: '/api/clients?debug=1' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(Object.keys(response.body).sort(), [
    'clients', 'fetch_diagnostics', 'shared_contacts', 'stats',
  ]);
  assert.deepEqual(response.body.shared_contacts, []);
  assert.equal(response.body.fetch_diagnostics.crm_total_pages, 1);
});
