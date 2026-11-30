'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePhone,
  normalizeEmail,
  mergeRecords,
} = require('../lib/merge');

const crm = (overrides = {}) => ({
  id: 'crm-1',
  name: 'CRM Name',
  phone: '+7 (999) 123-45-67',
  email: ' CRM@Example.RU ',
  amount: 100.25,
  updated_at: '2026-01-01T10:00:00Z',
  status: 'new',
  ...overrides,
});

const erp = (overrides = {}) => ({
  code: 'erp-1',
  full_name: 'ERP Name',
  contacts: {
    phones: ['89991234567'],
    emails: ['erp@example.ru'],
  },
  balance: 50.5,
  changed: '2026-02-01T10:00:00Z',
  ...overrides,
});

test('normalizes valid Russian phone formats and rejects invalid numbers', () => {
  assert.equal(normalizePhone('+7 (999) 123-45-67'), '+79991234567');
  assert.equal(normalizePhone('8 999 123 45 67'), '+79991234567');
  assert.equal(normalizePhone('9991234567'), '+79991234567');
  assert.equal(normalizePhone('+1 202 555 0100'), null);
  assert.equal(normalizePhone('1234567890'), null);
  assert.equal(normalizePhone('899912345'), null);
  assert.equal(normalizePhone(null), null);
});

test('trims and lowercases valid email addresses, rejects malformed addresses', () => {
  assert.equal(normalizeEmail('  Ivan.Doe+tag@Example.RU  '), 'ivan.doe+tag@example.ru');
  assert.equal(normalizeEmail('bad email@example.ru'), null);
  assert.equal(normalizeEmail('a@@example.ru'), null);
  assert.equal(normalizeEmail('a@localhost'), null);
  assert.equal(normalizeEmail('a..b@example.ru'), null);
  assert.equal(normalizeEmail(null), null);
});

test('merges CRM and ERP records transitively through phone/email contacts', () => {
  const crmRecords = [crm({
    id: 'c1', name: 'First', phone: '9991234567', email: 'first@example.ru',
    amount: 100, updated_at: '2026-01-01T00:00:00Z',
  })];
  const erpRecords = [
    erp({
      code: 'e1', full_name: 'Middle',
      contacts: { phones: ['+7 999 123 45 67'], emails: ['first@example.ru', 'middle@example.ru'] },
      balance: 200, changed: '2026-02-01T00:00:00Z',
    }),
    erp({
      code: 'e2', full_name: 'Newest',
      contacts: { phones: ['+7 999 765 43 21'], emails: ['middle@example.ru'] },
      balance: 300.25, changed: '2026-03-01T00:00:00Z',
    }),
  ];

  const result = mergeRecords(crmRecords, erpRecords);
  assert.equal(result.clients.length, 1);
  assert.equal(result.clients[0].name, 'Newest');
  assert.deepEqual(result.clients[0].phones, ['+79991234567', '+79997654321']);
  assert.deepEqual(result.clients[0].emails, ['first@example.ru', 'middle@example.ru']);
  assert.equal(result.clients[0].amount, 600.25);
  assert.deepEqual(result.clients[0].sources, ['crm', 'erp']);
  assert.equal(result.stats.duplicates_merged, 2);
  assert.equal(result.stats.unique_clients, 1);
});

test('excludes a contact that links three distinct clients', () => {
  const commonPhone = '89990000000';
  const crmRecords = [
    crm({ id: 'c1', name: 'A', phone: commonPhone, email: 'a@example.ru' }),
    crm({ id: 'c2', name: 'B', phone: commonPhone, email: 'b@example.ru' }),
  ];
  const erpRecords = [
    erp({ code: 'e1', full_name: 'C', contacts: { phones: [commonPhone], emails: ['c@example.ru'] } }),
  ];

  const result = mergeRecords(crmRecords, erpRecords);
  assert.equal(result.clients.length, 3);
  assert.deepEqual(result.shared_contacts, ['+79990000000']);
  assert.ok(result.clients.every((client) => !client.phones.includes('+79990000000')));
  assert.equal(result.stats.duplicates_merged, 0);
});

test('does not classify a 3-record contact as service when records are one client via private emails', () => {
  const phone = '+7 999 000 00 01';
  const erpRecords = [
    erp({ code: '1', full_name: 'A', contacts: { phones: [phone], emails: ['a@example.ru'] } }),
    erp({ code: '2', full_name: 'B', contacts: { phones: [phone], emails: ['a@example.ru', 'b@example.ru'] } }),
    erp({ code: '3', full_name: 'C', contacts: { phones: [phone], emails: ['b@example.ru'] } }),
  ];

  const result = mergeRecords([], erpRecords);
  assert.equal(result.clients.length, 1);
  assert.deepEqual(result.shared_contacts, []);
  assert.deepEqual(result.clients[0].phones, ['+79990000001']);
  assert.equal(result.stats.duplicates_merged, 2);
});

test('a 3-record contact joining two already-known clients is not treated as service', () => {
  const phone = '89990000002';
  const erpRecords = [
    erp({ code: '1', full_name: 'A', contacts: { phones: [phone], emails: ['same@example.ru'] } }),
    erp({ code: '2', full_name: 'B', contacts: { phones: [phone], emails: ['same@example.ru'] } }),
    erp({ code: '3', full_name: 'C', contacts: { phones: [phone], emails: ['other@example.ru'] } }),
  ];

  const result = mergeRecords([], erpRecords);
  assert.equal(result.clients.length, 1);
  assert.deepEqual(result.shared_contacts, []);
  assert.deepEqual(result.clients[0].phones, ['+79990000002']);
  assert.equal(result.stats.duplicates_merged, 2);
});

test('drops CRM spam and records without any valid contact', () => {
  const crmRecords = [
    crm({ id: 'spam', status: ' SPAM ', phone: '89991234567', email: 'spam@example.ru' }),
    crm({ id: 'empty', phone: '123', email: 'not-an-email' }),
    crm({ id: 'valid-email-only', phone: 'bad', email: 'valid@example.ru' }),
  ];
  const erpRecords = [erp({ code: 'empty-erp', contacts: { phones: ['123'], emails: ['bad'] } })];

  const result = mergeRecords(crmRecords, erpRecords);
  assert.equal(result.stats.records_dropped, 3);
  assert.equal(result.stats.crm_fetched, 3);
  assert.equal(result.stats.erp_fetched, 1);
  assert.equal(result.clients.length, 1);
  assert.deepEqual(result.clients[0].emails, ['valid@example.ru']);
});

test('counts record collapses before any optional downstream filtering', () => {
  const result = mergeRecords([
    crm({ id: '1', phone: '89990000003', email: 'x@example.ru' }),
    crm({ id: '2', phone: '89990000003', email: 'y@example.ru' }),
  ], []);

  assert.equal(result.stats.duplicates_merged, 1);
  assert.equal(result.stats.unique_clients, 1);
});

test('uses the freshest record name and sums money to cents', () => {
  const result = mergeRecords(
    [crm({ id: '1', phone: '89990000004', email: 'same@example.ru', amount: '0.10', updated_at: '2026-01-01' })],
    [erp({ code: '2', full_name: 'Fresh ERP', contacts: { phones: [], emails: ['same@example.ru'] }, balance: '0.20', changed: '2026-02-01' })],
  );

  assert.equal(result.clients[0].name, 'Fresh ERP');
  assert.equal(result.clients[0].amount, 0.3);
});
