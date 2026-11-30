'use strict';

/**
 * Normalize a Russian phone number to +7XXXXXXXXXX.
 * Accepts 10 national digits, 11 digits starting with 7 or 8,
 * and formatted strings containing punctuation/spaces.
 */
function normalizePhone(value) {
  if (value === null || value === undefined) return null;

  const digits = String(value).replace(/\D/g, '');
  let national;

  if (digits.length === 10) {
    national = digits;
  } else if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) {
    national = digits.slice(1);
  } else {
    return null;
  }

  // Russian national numbers start with 3-9 after the country code.
  if (!/^[3-9]\d{9}$/.test(national)) return null;
  return `+7${national}`;
}

/** Trim and lowercase an email; reject malformed addresses. */
function normalizeEmail(value) {
  if (value === null || value === undefined) return null;

  const email = String(value).trim().toLowerCase();
  if (!email || email.length > 254 || /\s/.test(email)) return null;

  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@')) return null;

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);

  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return null;
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return null;

  if (!domain || domain.length > 253 || !domain.includes('.')) return null;
  const labels = domain.split('.');
  if (labels.some((label) => (
    !label || label.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  ))) return null;

  return email;
}

function toCents(value) {
  if (value === null || value === undefined || value === '') return 0;
  const number = typeof value === 'number'
    ? value
    : Number(String(value).trim().replace(/\s/g, '').replace(',', '.'));

  if (!Number.isFinite(number)) return 0;
  // Convert to integer minor units to avoid floating-point accumulation drift.
  return Math.round((number + Math.sign(number) * Number.EPSILON) * 100);
}

function unique(values) {
  return [...new Set(values)];
}

function normalizeCrmRecord(record) {
  const phones = unique([normalizePhone(record.phone)].filter(Boolean));
  const emails = unique([normalizeEmail(record.email)].filter(Boolean));

  return {
    source: 'crm',
    name: String(record.name ?? '').trim(),
    phones,
    emails,
    amountCents: toCents(record.amount),
    timestamp: parseTimestamp(record.updated_at),
  };
}

function normalizeErpRecord(record) {
  const contacts = record.contacts && typeof record.contacts === 'object'
    ? record.contacts
    : {};
  const phones = unique((Array.isArray(contacts.phones) ? contacts.phones : [])
    .map(normalizePhone).filter(Boolean));
  const emails = unique((Array.isArray(contacts.emails) ? contacts.emails : [])
    .map(normalizeEmail).filter(Boolean));

  return {
    source: 'erp',
    name: String(record.full_name ?? '').trim(),
    phones,
    emails,
    amountCents: toCents(record.balance),
    timestamp: parseTimestamp(record.changed),
  };
}

function parseTimestamp(value) {
  if (value === null || value === undefined || value === '') return Number.NEGATIVE_INFINITY;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

function createDisjointSet(size) {
  const parent = Array.from({ length: size }, (_, index) => index);
  const rank = new Uint8Array(size);

  function find(value) {
    let root = value;
    while (parent[root] !== root) root = parent[root];

    // Path compression.
    while (parent[value] !== value) {
      const next = parent[value];
      parent[value] = root;
      value = next;
    }
    return root;
  }

  function union(left, right) {
    let a = find(left);
    let b = find(right);
    if (a === b) return false;

    // Union by rank keeps operations close to O(α(n)).
    if (rank[a] < rank[b]) [a, b] = [b, a];
    parent[b] = a;
    if (rank[a] === rank[b]) rank[a] += 1;
    return true;
  }

  return { find, union };
}

/**
 * Build an index from normalized contact to records containing it.
 * Each record contributes at most once to a given contact.
 */
function buildContactIndex(records) {
  const index = new Map();

  records.forEach((record, recordIndex) => {
    const contacts = unique([...record.phones, ...record.emails]);
    for (const contact of contacts) {
      if (!index.has(contact)) index.set(contact, []);
      index.get(contact).push(recordIndex);
    }
  });

  return index;
}

/**
 * Contacts shared by 3+ distinct customers must not connect records.
 *
 * We repeatedly merge contacts that currently touch fewer than 3 connected
 * components. Only after reaching a fixed point do we classify the remaining
 * contacts (3+ components) as service contacts. This avoids marking a contact
 * as shared too early when its records later become one/two clients through
 * independent personal contacts.
 */
function resolveServiceContacts(records, contactIndex) {
  const dsu = createDisjointSet(records.length);
  let changed;

  do {
    changed = false;

    for (const recordIndexes of contactIndex.values()) {
      const roots = new Set(recordIndexes.map((index) => dsu.find(index)));

      if (roots.size < 3 && recordIndexes.length > 1) {
        const first = recordIndexes[0];
        for (let i = 1; i < recordIndexes.length; i += 1) {
          if (dsu.union(first, recordIndexes[i])) changed = true;
        }
      }
    }
  } while (changed);

  const serviceContacts = new Set();
  for (const [contact, recordIndexes] of contactIndex) {
    const roots = new Set(recordIndexes.map((index) => dsu.find(index)));
    if (roots.size >= 3) serviceContacts.add(contact);
  }

  return { dsu, serviceContacts };
}

function chooseLatestName(group) {
  // Stable tie-break: keep the first record when timestamps are equal.
  let latest = group[0];
  for (let i = 1; i < group.length; i += 1) {
    if (group[i].timestamp > latest.timestamp) latest = group[i];
  }

  if (latest.name) return latest.name;
  // Do not return an empty name when an older record has a usable one.
  const named = group.find((record) => record.name);
  return named ? named.name : '';
}

function buildClients(records, dsu, serviceContacts) {
  const grouped = new Map();

  records.forEach((record, index) => {
    const root = dsu.find(index);
    if (!grouped.has(root)) grouped.set(root, []);
    grouped.get(root).push(record);
  });

  const clients = [...grouped.values()].map((group) => {
    const phones = unique(group.flatMap((record) => record.phones))
      .filter((contact) => !serviceContacts.has(contact))
      .sort();
    const emails = unique(group.flatMap((record) => record.emails))
      .filter((contact) => !serviceContacts.has(contact))
      .sort();
    const amountCents = group.reduce((sum, record) => sum + record.amountCents, 0);
    const sources = unique(group.map((record) => record.source)).sort();

    return {
      name: chooseLatestName(group),
      phones,
      emails,
      amount: amountCents / 100,
      sources,
    };
  });

  // Stable output ordering, independent of source page ordering.
  clients.sort((left, right) => {
    const leftKey = left.phones[0] || left.emails[0] || left.name;
    const rightKey = right.phones[0] || right.emails[0] || right.name;
    return leftKey.localeCompare(rightKey, 'en');
  });

  return { clients, groupCount: grouped.size };
}

/**
 * Merge already-fetched CRM and ERP records.
 * Returns only the strict public schema plus debug-only service contact data.
 */
function mergeRecords(crmRecords, erpRecords) {
  const records = [];
  let recordsDropped = 0;

  for (const record of crmRecords) {
    if (String(record.status ?? '').trim().toLowerCase() === 'spam') {
      recordsDropped += 1;
      continue;
    }

    const normalized = normalizeCrmRecord(record);
    if (!normalized.phones.length && !normalized.emails.length) {
      recordsDropped += 1;
      continue;
    }
    records.push(normalized);
  }

  for (const record of erpRecords) {
    const normalized = normalizeErpRecord(record);
    if (!normalized.phones.length && !normalized.emails.length) {
      recordsDropped += 1;
      continue;
    }
    records.push(normalized);
  }

  const contactIndex = buildContactIndex(records);
  const { dsu, serviceContacts } = resolveServiceContacts(records, contactIndex);
  const { clients, groupCount } = buildClients(records, dsu, serviceContacts);

  const stats = {
    crm_fetched: crmRecords.length,
    erp_fetched: erpRecords.length,
    records_dropped: recordsDropped,
    // Count records collapsed into groups before any optional downstream filtering.
    duplicates_merged: records.length - groupCount,
    unique_clients: clients.length,
  };

  return {
    clients,
    stats,
    shared_contacts: [...serviceContacts].sort(),
  };
}

module.exports = {
  normalizePhone,
  normalizeEmail,
  toCents,
  buildContactIndex,
  resolveServiceContacts,
  mergeRecords,
};
