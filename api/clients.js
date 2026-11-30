'use strict';

const { fetchAll } = require('../lib/source');
const { mergeRecords } = require('../lib/merge');

function wantsDebug(request) {
  if (request?.query && request.query.debug !== undefined) {
    return String(request.query.debug) === '1' || request.query.debug === 'true';
  }

  try {
    const url = new URL(request?.url || '/', 'http://localhost');
    const value = url.searchParams.get('debug');
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}

function sendJson(response, statusCode, payload) {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  response.end(JSON.stringify(payload));
}

module.exports = async function clientsHandler(request, response) {
  if (request.method === 'OPTIONS') {
    response.statusCode = 204;
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.end();
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD, OPTIONS');
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  if (!process.env.API_TOKEN) {
    sendJson(response, 500, { error: 'Server configuration error: API_TOKEN is not configured' });
    return;
  }

  try {
    const [crmResult, erpResult] = await Promise.all([
      fetchAll('crm', 'id'),
      fetchAll('erp', 'code'),
    ]);

    const result = mergeRecords(crmResult.items, erpResult.items);
    const responseBody = {
      clients: result.clients,
      stats: result.stats,
    };

    if (wantsDebug(request)) {
      responseBody.shared_contacts = result.shared_contacts;
      responseBody.fetch_diagnostics = {
        crm_raw_rows: crmResult.rawCount,
        erp_raw_rows: erpResult.rawCount,
        crm_duplicate_rows: crmResult.duplicateRows,
        erp_duplicate_rows: erpResult.duplicateRows,
        crm_reported_total: crmResult.reportedTotal,
        erp_reported_total: erpResult.reportedTotal,
        crm_total_pages: crmResult.totalPages,
        erp_total_pages: erpResult.totalPages,
      };
    }

    if (request.method === 'HEAD') {
      response.statusCode = 200;
      response.setHeader('Cache-Control', 'no-store');
      response.end();
      return;
    }

    sendJson(response, 200, responseBody);
  } catch (error) {
    // Keep diagnostic details in platform logs; return a concise error to callers.
    console.error('[crm-erp-merge] Failed to build result:', error);
    sendJson(response, 502, { error: 'Unable to retrieve or process CRM/ERP data' });
  }
};
