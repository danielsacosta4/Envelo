'use strict';

// Envelo server: accounts, sessions and per-user budget storage.
// Dependency-free (Node 18+). All data lives in one JSON file under DATA_DIR,
// written atomically. Fine for a household; swap the store for a database if
// you ever need more.

const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { importActualZipJson, reserveImportSlot, TEMP_PREFIX: IMPORT_TEMP_PREFIX } = require('./actual-import.js');
const Budget = require('../src/budget.js');
const store = require('./secure-store.js');
const totp = require('./totp.js');

// Version from package.json, shown by `update` and the app.
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || 'dev';
  } catch {
    return 'dev';
  }
})();

const COOKIE = 'envelo_session';
const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY_MS;
// Every JSON request except a whole budget is small (sign-in, two-step codes,
// settings): anything bigger, even from someone not signed in, is refused
// before it is held in memory.
const MAX_BODY_BYTES = 64 * 1024;
// Connections: one client address (an IPv6 client by its /64) may hold
// MAX_CONNECTIONS_PER_ADDRESS at once, far more than a household's browsers
// use, and all addresses together MAX_CONNECTIONS, so no one address can keep
// the others out. A trusted reverse proxy carries everyone and is held to
// neither: TRUST_PROXY's addresses, or with TRUST_PROXY=1 (any address) only
// one on this machine. A connection that sends nothing for FIRST_REQUEST_MS
// before its first request is closed. Request headers must arrive within 20
// seconds; a whole request (a large budget or import on a slow line) within
// 5 minutes.
const MAX_CONNECTIONS = 2000;
const MAX_CONNECTIONS_PER_ADDRESS = 200;
const FIRST_REQUEST_MS = 10 * 1000;
const WAITING_FIRST = Symbol('connection waiting for its first request');
const HEADERS_TIMEOUT_MS = 20 * 1000;
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
// A whole budget: about 150,000 transactions. A reverse proxy in front needs
// a body limit at least this big (nginx: client_max_body_size 50m).
const MAX_BUDGET_BYTES = 50 * 1024 * 1024;
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 3 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const RECEIPT_TYPES = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
const RECOVERY_CODES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// Per-account backoff: after this many failures from anywhere, each further
// try waits 2^(n - 10) seconds, at most LOGIN_WINDOW_MS. Forgotten a day
// after the last failure.
const ACCT_BACKOFF_AFTER = 10;
// ...and only for an address that has itself failed at the account this often,
// so one typo by the owner never inherits a stranger's backoff.
const ACCT_BACKOFF_OWN_MIN = 3;
const ACCT_MEMORY_MS = 24 * 60 * 60 * 1000;
const BACKUPS_KEPT = 14;
// Live updates: tabs per person and in all; a tab over the limit is asked to
// reconnect after STREAM_BUSY_RETRY_MS.
const STREAMS_PER_USER = 8;
const STREAMS_TOTAL = 1000;
const STREAM_BUSY_RETRY_MS = 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEARTBEAT_MS = 25 * 1000;
const SHARE_ROLES = ['view', 'edit'];
// An invite is a one-time link (/?invite=<token>) for one email. Only the
// token's hash is stored, and the link works for this long.
const INVITE_MS = 14 * DAY_MS;
// Links kept per sender (an account, or the admin): far more than a household
// sends, and one sender can never push out anyone else's.
const INVITES_PER_SENDER = 50;
const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url
const INVITE_GONE = 'This invite link has expired or was already used. Ask the person who sent it for a new one.';
const INVITE_OTHER = 'This invite link is for a different email address. Use the address the invite was sent to.';
const MAX_MEMBER_CENTS = 1e10; // 100 million: anything above is a typo or an attack
// A calendar date that exists (not 2026-02-31).
function realDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// CRM connection: business documents (Moloni invoices, Shopify payouts)
// pulled from the owner's own CRM. The connection lives in db.finance[email];
// the documents, a cache that can always be pulled again, live in their own
// encrypted file per user (DATA_DIR/finance/), never in the budget.
const CRM_PAGE_LIMIT = 500;
const CRM_PAGES_PER_RUN = 50; // the next run goes on from the saved cursor
const CRM_SAVE_EVERY_PAGES = 10;
const CRM_TIMEOUT_MS = 15 * 1000; // per request
const CRM_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const CRM_MAX_HEALTH_BYTES = 4 * 1024;
const CRM_SYNC_EVERY_MS = 15 * 60 * 1000;
const CRM_FIRST_SYNC_MS = 60 * 1000;
const CRM_SYNC_WAIT_MS = 45 * 1000; // "Sync now" answers 202 after this
const CRM_MAX_TOKEN = 512;
const FINANCE_MAX_DOCS = 50000; // per user
const FINANCE_MAX_BYTES = 32 * 1024 * 1024; // per user, as saved
// Skipped documents followed until they arrive valid: this many with their
// name and reason, and this many more by a short key only. Past both, the
// warning says "more than".
const CRM_MAX_SKIPS = 200;
const CRM_MAX_SKIP_KEYS = 5000;
const DOC_ID_RE = /^[A-Za-z0-9_.:/ -]{1,120}$/; // the budget's ID rule, plus "/" and spaces
const DOC_SOURCES = ['moloni', 'shopify'];
const DOC_KINDS = ['sale_invoice', 'sale_credit_note', 'purchase_invoice', 'purchase_credit_note', 'receipt', 'payout', 'fee', 'refund'];
const DOC_STATUSES = ['open', 'partial', 'paid', 'void'];
const MAX_DOC_CENTS = 1e13; // the budget's own limit (src/budget.js)
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

// The CRM address: http(s), no user or password, nothing after the host but "/".
function crmUrl(value) {
  let u;
  try { u = new URL(String(value || '').trim()); } catch { u = null; }
  if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash || String(value).length > 300) {
    throw new HttpError(400, 'The CRM address must look like http://192.168.1.65:8080 (no path, no user name or password).');
  }
  return u.href;
}

// Addresses on this machine or its local network: loopback, private, link-local (cloud metadata
// included), shared (CGNAT), unique-local, multicast and the like. Not every account may point the
// CRM at them (CO-12, see crmLocalOk): Sync's answers ("refused", "not HTTP", "error 404") would
// map the services on the server's network.
const CRM_LOCAL_REFUSED = 'This CRM address is on Envelo\'s own network, which only the owner\'s account and accounts with a CRM from before 0.4.2 may use. To allow every account, set CRM_LOCAL_NETWORK=everyone in /etc/envelo/envelo.env, then run: systemctl restart envelo';
// CRM_LOCAL_NETWORK as written in envelo.env: unset or blank is null; owner or everyone (any case,
// spaces around) is that. Anything else fails closed to owner, and is kept (`bad`) for a warning at
// startup and a health note, since every other mistyped setting stops the start.
function parseCrmLocalNetwork(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { value: null, bad: null };
  const value = raw.toLowerCase();
  return value === 'owner' || value === 'everyone' ? { value, bad: null } : { value: 'owner', bad: raw };
}
const LOCAL_NETS = (() => {
  const list = new net.BlockList();
  for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) list.addSubnet(a, p, 'ipv4');
  for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) list.addSubnet(a, p, 'ipv6');
  return list;
})();
function isLocalAddress(addr) {
  const ip = canonicalIp(addr); // ::ffff:10.0.0.1 is 10.0.0.1
  if (!ip) return false;
  if (net.isIPv4(ip)) return LOCAL_NETS.check(ip, 'ipv4');
  // NAT64 (64:ff9b::/96) reaches the IPv4 address in its last 32 bits.
  const nat64 = /^0064:ff9b:0000:0000:0000:0000:([0-9a-f]{4}):([0-9a-f]{4})$/.exec(ip);
  if (nat64) {
    const n = parseInt(nat64[1] + nat64[2], 16);
    return LOCAL_NETS.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'), 'ipv4');
  }
  return LOCAL_NETS.check(ip, 'ipv6');
}
// The CRM address's host when it is an IP address or "localhost" (no lookup needed): local or not.
// A name is looked up when connecting (crmGet).
function crmHostIsLocal(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || isLocalAddress(host);
}
// Whether a CRM address's name leads to the local network now (every address it has). A name
// that is not found, or not within 5 seconds, is not refused here: the sync checks again.
function crmNameIsLocal(url, lookup) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    timer.unref();
    const done = (v) => { clearTimeout(timer); resolve(v); };
    try {
      lookup(host, { all: true }, (err, addresses) => {
        if (err) return done(false);
        const all = Array.isArray(addresses) ? addresses : [{ address: addresses }];
        done(all.some((a) => isLocalAddress(a && a.address)));
      });
    } catch {
      done(false);
    }
  });
}
// An account as CO-12 keeps it: its email and when it was made, so a new account with a deleted
// one's email (also one made by 0.4.1 after a rollback) is another account.
const accountIn = (data, email) => ({ email, createdAt: (data.users[email] && data.users[email].createdAt) || null });
// The accounts whose CRM data passes `test`, as accountIn gives them.
const crmUsersIn = (data, test) => Object.keys(data.finance)
  .filter((email) => !!data.users[email] && !!data.finance[email] && test(data.finance[email]))
  .map((email) => accountIn(data, email));

// A date ("YYYY-MM-DD") as it is, or a date and time with "T" or a space
// between ("2026-12-09 10:00:00", as databases print it), seconds and a zone
// optional; no zone means UTC. Times come back in one spelling every browser
// reads the same way, "YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)". null when it is
// not one of these.
const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
function crmStamp(v) {
  if (typeof v !== 'string' || v.length > 40) return null;
  const m = STAMP_RE.exec(v);
  if (!m || !realDate(m[1]) || m[1] < '1900' || m[1] >= '2200') return null;
  const [, day, hh, mi, ss = '00', frac, zone] = m;
  if (hh === undefined) return day;
  if (Number(hh) > 23 || Number(mi) > 59 || Number(ss) > 59) return null;
  let offset = 'Z';
  if (zone && zone.toUpperCase() !== 'Z') {
    const [, sign, zh, zm = '00'] = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone);
    if (Number(zh) > 23 || Number(zm) > 59) return null;
    offset = `${sign}${zh}:${zm}`;
  }
  const out = `${day}T${hh}:${mi}:${ss}${frac ? `.${frac.slice(0, 3)}` : ''}${offset}`;
  return Number.isNaN(Date.parse(out)) ? null : out;
}

// One document from the feed, checked field by field and copied with only
// the known fields. Throws an Error naming what is wrong.
function cleanDocument(d) {
  const fail = (what) => { throw new Error(what); };
  if (!d || typeof d !== 'object' || Array.isArray(d)) fail('not a record');
  if (typeof d.id !== 'string' || !DOC_ID_RE.test(d.id) || FORBIDDEN_NAMES.has(d.id)) fail('bad id');
  const absent = (v) => v === undefined || v === null;
  // Optional fields some CRMs send as "" when there is nothing: read as missing.
  const blank = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
  const text = (v, max, what) => {
    if (absent(v)) return null;
    if (typeof v !== 'string' || v.length > max) fail(`bad ${what}`);
    return v;
  };
  // Never negative: the kind says which way the money goes.
  const cents = (v, what) => {
    if (!Number.isInteger(v) || v < 0 || v > MAX_DOC_CENTS) fail(`bad ${what}`);
    return v;
  };
  const date = (v, what) => {
    if (!realDate(v) || v < '1900' || v > '2200') fail(`bad ${what}`);
    return v;
  };
  const stamp = (v, what) => {
    if (absent(v)) return null;
    return crmStamp(v) || fail(`bad ${what}`);
  };
  if (!DOC_SOURCES.includes(d.source)) fail('bad source');
  if (!DOC_KINDS.includes(d.kind)) fail('bad kind');
  if (!DOC_STATUSES.includes(d.status)) fail('bad status');
  if (d.currency !== 'EUR') fail('currency is not EUR');
  let party = null;
  if (!absent(d.party)) {
    if (typeof d.party !== 'object' || Array.isArray(d.party)) fail('bad party');
    party = { name: text(d.party.name, 200, 'party name'), nif: text(blank(d.party.nif), 32, 'party NIF'), country: text(blank(d.party.country), 60, 'party country') };
  }
  if (!Array.isArray(d.vat) || d.vat.length > 50) fail('bad vat');
  const vat = d.vat.map((v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail('bad vat line');
    if (typeof v.rate !== 'number' || !Number.isFinite(v.rate) || v.rate < 0 || v.rate > 100) fail('bad vat rate');
    const line = { rate: v.rate, base: cents(v.base, 'vat base'), amount: cents(v.amount, 'vat amount') };
    if (v.exemption_code !== undefined) line.exemption_code = text(v.exemption_code, 20, 'exemption code');
    return line;
  });
  const url = text(blank(d.url), 500, 'url');
  if (url !== null) {
    let ok = false;
    try { ok = ['http:', 'https:'].includes(new URL(url).protocol); } catch { /* not a URL */ }
    if (!ok) fail('bad url');
  }
  return {
    id: d.id,
    source: d.source,
    kind: d.kind,
    number: text(d.number, 60, 'number'),
    date: date(d.date, 'date'),
    due_date: absent(blank(d.due_date)) ? null : date(d.due_date, 'due date'),
    party,
    currency: 'EUR',
    net: cents(d.net, 'net'),
    vat,
    total: cents(d.total, 'total'),
    status: d.status,
    paid_amount: absent(d.paid_amount) ? null : cents(d.paid_amount, 'paid amount'),
    paid_at: stamp(blank(d.paid_at), 'paid date'),
    updated_at: stamp(d.updated_at, 'updated date'),
    url,
  };
}

// One page of the feed: { documents, cursor, hasMore, skipped, firstSkip,
// bad }. A document that is not valid is left out and counted (firstSkip
// names the first one and why; bad lists each as { key, text }: key is
// skipKey of its id, or of the whole document when it has no id, so it is
// known again when sent again), so one odd document never holds the sync
// up. If more
// than half of a page of CRM_REFUSE_MIN_PAGE or more documents is not valid,
// the CRM itself is sending documents wrong: the whole page is refused,
// naming the first bad one. A smaller page (an incremental sync whose only
// change is one bad document) is never refused, or it would stall the sync.
const CRM_REFUSE_MIN_PAGE = 10;
function cleanFeedPage(body) {
  const absent = (v) => v === undefined || v === null;
  if (!body || typeof body !== 'object' || !Array.isArray(body.documents)) throw new Error('The CRM answer is not a page of documents.');
  if (body.documents.length > CRM_PAGE_LIMIT) throw new Error('The CRM sent more documents than asked for.');
  const hasMore = body.has_more === true;
  const raw = body.cursor;
  if (!(absent(raw) || (typeof raw === 'string' && raw.length <= 500) || Number.isSafeInteger(raw))) throw new Error('The CRM sent a cursor Envelo cannot use.');
  const cursor = absent(raw) ? null : String(raw);
  if (hasMore && cursor === null) throw new Error('The CRM said there is more but sent no cursor.');
  const documents = [];
  const bad = [];
  body.documents.forEach((d, i) => {
    try {
      documents.push(cleanDocument(d));
    } catch (err) {
      // Named by its id when that is plain text (an id Envelo refuses, such
      // as one with an accented letter, helps find it in the CRM).
      const id = d && typeof d === 'object' ? d.id : undefined;
      const named = typeof id === 'string' && id.length <= 120 && /^[^\p{C}<>"]+$/u.test(id);
      const key = typeof id === 'string' ? skipKey(id) : skipKey(`\0${JSON.stringify(d)}`);
      bad.push({ id: named ? id : null, key, place: `number ${i + 1} on the page`, why: err.message });
    }
  });
  if (body.documents.length >= CRM_REFUSE_MIN_PAGE && bad.length * 2 > body.documents.length) {
    const [first] = bad;
    throw new Error(`${bad.length} of ${body.documents.length} documents on a page from the CRM are not valid (first: ${first.id ?? first.place}: ${first.why}); this page was not saved.`);
  }
  const named = bad.map((b) => ({ key: b.key, text: `${b.id ?? b.place}: ${b.why}` }));
  return { documents, cursor, hasMore, skipped: bad.length, firstSkip: named.length ? named[0].text : null, bad: named };
}
// A skipped document's key: short, and the same each time it is sent.
function skipKey(id) {
  return crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
}

// The CRM's health check, kept to the known fields (shown in Settings):
// { moloni: { ok, last_sync, error }, shopify: { ... }, documents }.
function cleanHealth(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('The CRM health answer is not an object.');
  const out = {};
  for (const source of DOC_SOURCES) {
    const h = v[source];
    out[source] = h && typeof h === 'object' && !Array.isArray(h) ? {
      ok: typeof h.ok === 'boolean' ? h.ok : null,
      last_sync: crmStamp(h.last_sync),
      error: typeof h.error === 'string' ? h.error.slice(0, 200) : null,
    } : null;
  }
  out.documents = Number.isSafeInteger(v.documents) && v.documents >= 0 ? v.documents : null;
  return out;
}

// GET a JSON answer from the CRM. The token goes only in the header; error
// messages are short and never include it. Redirects are not followed (the
// token would go wherever they point). An abort through `signal` rejects
// with an error marked `aborted`. Without `localOk`, an address on the local
// network is refused before anything is sent to it, also when a name leads
// there (looked up with `lookup`, dns.lookup by default).
function crmGet(base, pathAndQuery, token, { timeoutMs, maxBytes, signal, localOk = true, lookup = dns.lookup }) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathAndQuery, base);
    let done = false;
    let req = null;
    let timer = null;
    const onAbort = () => {
      const err = new Error('The sync was stopped.');
      err.aborted = true;
      finish(err);
    };
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        if (req) req.destroy();
        reject(err);
      } else resolve(value);
    };
    if (signal && signal.aborted) { onAbort(); return; }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(new Error(`The CRM did not answer within ${timeoutMs / 1000} seconds.`)), timeoutMs);
    const limit = maxBytes >= 1048576 ? `${maxBytes / 1048576} MB` : `${maxBytes / 1024} KB`;
    const tooLarge = () => new Error(`The CRM answer is too large (over ${limit}).`);
    if (!localOk && crmHostIsLocal(u.href)) { finish(new Error(CRM_LOCAL_REFUSED)); return; }
    // Every address a name leads to is checked before connecting to any of them.
    const checkedLookup = (hostname, options, callback) => lookup(hostname, options, (err, address, family) => {
      if (err) { callback(err, address, family); return; }
      const all = Array.isArray(address) ? address : [{ address, family }];
      if (all.some((a) => isLocalAddress(a && a.address))) {
        const local = new Error(CRM_LOCAL_REFUSED);
        local.code = 'ELOCAL';
        callback(local);
        return;
      }
      callback(null, address, family);
    });
    try {
      // Checked, a connection of its own (no kept-alive socket from another user's sync skips the lookup).
      const options = { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, ...(localOk ? { lookup } : { lookup: checkedLookup, agent: false }) };
      req = (u.protocol === 'https:' ? https : http).request(u, options, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          const code = res.statusCode;
          finish(new Error(code === 401 || code === 403 ? `The CRM refused the token (${code}). Check the token in Settings.`
            : code >= 300 && code < 400 ? `The CRM answered with a redirect (${code}), which Envelo does not follow. Enter the address it redirects to.`
              : `The CRM answered with an error (${code}).`));
          return;
        }
        if (Number(res.headers['content-length']) > maxBytes) { finish(tooLarge()); return; }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) finish(tooLarge());
          else chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            finish(new Error('The CRM answer is not JSON.'));
          }
        });
        res.on('error', () => finish(new Error('The connection to the CRM broke off.')));
      });
      req.on('error', (err) => finish(new Error(err.code === 'ELOCAL' ? CRM_LOCAL_REFUSED : `Could not reach the CRM (${err.code || 'network error'}).`)));
      req.end();
    } catch {
      finish(new Error('Could not send the request to the CRM.'));
    }
  });
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers; // sent with the answer (Retry-After)
  }
}

// A date a member of a share typed: a real day with a year from 1900 to 2200,
// the range the owner's own transactions take (budget.js). The form's date
// field takes a year like 0226, and one such row upsets every month's figures.
function checkMemberDate(v) {
  if (!realDate(v)) throw new HttpError(400, 'Date must be YYYY-MM-DD.');
  const year = Number(v.slice(0, 4));
  if (year < 1900 || year > 2200) throw new HttpError(400, 'Year must be between 1900 and 2200.');
}

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Passwords: scrypt, run off the main thread so a login never stalls other
// requests. New hashes use a higher cost; older ones (no `kdf` on the user)
// are checked with the old cost and upgraded at the next sign-in.
const KDF = { N: 2 ** 16, r: 8, p: 1 };
const LEGACY_KDF = { N: 2 ** 14, r: 8, p: 1 };
// At most this many hashes run at once; the rest wait their turn. scrypt
// runs on Node's small shared thread pool (4 threads), which also reads the
// app's files: a burst of sign-ins must never take all of it, or every page
// load waits behind them.
const KDF_PARALLEL = 2;
// And at most this many wait. A hash takes 0.1 to 0.2 s, so the last one in
// line is answered within about 1.5 s; more is refused at once (503, not a
// failed attempt) instead of holding its connection. A household never has
// that many sign-ins at once, and 18 held requests stay far below the 200
// connections one address (such as a reverse proxy) may hold.
const KDF_WAITING_MAX = 16;
let kdfRunning = 0;
const kdfWaiting = [];
const kdfBusy = () => Object.assign(
  new HttpError(503, 'Envelo is busy checking other sign-ins. Try again in a moment.', { 'Retry-After': '2' }),
  { kdfBusy: true },
);
function scryptHex(password, salt, kdf) {
  if (kdfRunning >= KDF_PARALLEL && kdfWaiting.length >= KDF_WAITING_MAX) return Promise.reject(kdfBusy());
  return new Promise((resolve, reject) => {
    const next = () => {
      kdfRunning -= 1;
      const waiting = kdfWaiting.shift();
      if (waiting) waiting();
    };
    const run = () => {
      kdfRunning += 1;
      try {
        crypto.scrypt(password, salt, 64, { ...kdf, maxmem: 256 * 1024 * 1024 }, (err, buf) => {
          next();
          if (err) reject(err);
          else resolve(buf.toString('hex'));
        });
      } catch (err) {
        next();
        reject(err);
      }
    };
    if (kdfRunning < KDF_PARALLEL) run();
    else kdfWaiting.push(run);
  });
}
function hashPassword(password, salt) {
  return scryptHex(password, salt, KDF);
}
async function checkPassword(password, user) {
  // Overlong input is never a valid password; still spend the time.
  if (typeof password !== 'string' || password.length > 200 || !user) {
    await scryptHex('not-a-password', 'envelo-dummy-salt', KDF);
    return false;
  }
  const actual = Buffer.from(await scryptHex(password, user.salt, user.kdf || LEGACY_KDF), 'hex');
  const expected = Buffer.from(user.hash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Shape check plus the shared safety check (forbidden property names, plain
// IDs, sane values). Clients are never trusted with what reaches other users.
function isBudget(b) {
  return !!b && typeof b === 'object'
    && Array.isArray(b.envelopes) && Array.isArray(b.transactions)
    && !!b.assignments && typeof b.assignments === 'object' && !Array.isArray(b.assignments);
}
function budgetProblems(b) {
  if (!isBudget(b)) return ['not a budget'];
  return Budget.validateBudget(b);
}

// Lookup tables keyed by email or token hash never inherit anything, so a key
// like "__proto__" or "constructor" can only ever be missing.
function table(obj) {
  const t = Object.create(null);
  if (obj && typeof obj === 'object') for (const k of Object.keys(obj)) t[k] = obj[k];
  return t;
}

// One spelling per address, or null if it is not an IP address: IPv4 as
// is (also when a dual-stack socket shows it as ::ffff:1.2.3.4), IPv6
// lowercase with all eight groups written out in full.
function canonicalIp(addr) {
  let a = String(addr || '').trim().toLowerCase();
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  if (net.isIPv4(a)) return a;
  if (!net.isIPv6(a)) return null;
  const dotted = a.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const o = dotted.slice(2).map(Number);
    a = `${dotted[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? null : (tail ? tail.split(':') : []);
  const groups = (t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t]).map((g) => g.padStart(4, '0'));
  if (groups.slice(0, 5).every((g) => g === '0000') && groups[5] === 'ffff') {
    const n = parseInt(groups[6] + groups[7], 16);
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  return groups.join(':');
}

// This machine, as canonicalIp spells it (127.0.0.1 also when a dual-stack
// socket shows it as ::ffff:127.0.0.1).
const LOOPBACK = new Set(['127.0.0.1', canonicalIp('::1')]);

// Sign-in limits count an IPv6 client by its /64 (one home or one server
// gets a whole /64), an IPv4 client by its address.
function rateAddress(ip) {
  return ip.includes(':') && /^[0-9a-f]{4}(:[0-9a-f]{4}){7}$/.test(ip) ? `${ip.split(':').slice(0, 4).join(':')}::/64` : ip;
}

function badTrustProxy(entry) {
  return new Error(`TRUST_PROXY must be 0, 1 or a comma-separated list of the proxy's IP addresses; "${entry}" is not an IP address.`);
}
// Trusted proxy addresses, in canonical form; anything else stops startup.
function trustedList(list) {
  return list.map((entry) => {
    const ip = canonicalIp(entry);
    if (!ip) throw badTrustProxy(entry);
    return ip;
  });
}

// The PUBLIC_ORIGIN setting as an origin ("https://host[:port]"), or null.
function originOf(value) {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

// The host name in a Host header ("Budget.Example.com.:3000" ->
// "budget.example.com", "[::1]:3000" -> "::1"), or null if it holds none.
function hostName(value) {
  const m = /^(\[[0-9a-f:.]*\]|[^:[\]]*)(?::\d*)?$/.exec(String(value).trim().toLowerCase());
  return m ? m[1].replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '') : null;
}
// Names no site on the internet can point at this machine (DNS rebinding):
// localhost, IP addresses, one-word names (a Docker service, the machine's
// own name) and names under domains that only exist on a home network.
const LOCAL_DOMAINS = ['.localhost', '.local', '.lan', '.home', '.home.arpa', '.internal', '.localdomain'];
function localHostName(name) {
  return name === 'localhost' || net.isIP(name) !== 0 || !name.includes('.') || LOCAL_DOMAINS.some((d) => name.endsWith(d));
}
// One ALLOWED_HOSTS entry as hostName spells it ("Budget.Example.com.:443"
// and "https://budget.example.com" -> "budget.example.com"); anything that is
// not a host name stops startup.
function allowedName(entry) {
  const text = String(entry).trim();
  let name = null;
  try {
    const u = new URL(text.includes('://') ? text : `http://${text}`);
    if (u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password) name = hostName(u.host);
  } catch { /* not a name */ }
  if (!name || !(net.isIP(name) || /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(name))) {
    throw new Error(`ALLOWED_HOSTS must be a comma-separated list of host names, like budget.example.com,envelo.example.net (each name in full); "${text}" is not one.`);
  }
  return name;
}

// TRUST_PROXY from the environment: "1" trusts any socket (the old setting),
// a comma-separated list trusts only those proxy addresses.
function parseTrustProxy(value) {
  const v = String(value || '').trim();
  if (!v || v === '0') return false;
  if (v === '1') return true;
  return trustedList(v.split(',').map((x) => x.trim()).filter(Boolean));
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

//   trustProxy: requests come through a reverse proxy; take the client
//     address from X-Forwarded-For and HTTPS from X-Forwarded-Proto. true
//     trusts any socket; a list of addresses trusts only those proxies.
//   publicOrigin: the address browsers use (https://envelo.example.com); a
//     request whose Origin matches it passes the cross-site check even when a
//     proxy rewrites Host.
//   allowedHosts: host names this Envelo answers at (ALLOWED_HOSTS). Empty
//     or unset, every name is answered; set, other names are refused, except
//     local ones (localHostName) and PUBLIC_ORIGIN's (refusedHost).
//   registration: 'open' | 'invite' | 'closed' (the first account can always register)
//   crm*, financeMax*: CRM sync timings and per-user document limits (the
//     defaults above; tests use smaller ones)
//   crmLocalNetwork: who may connect a CRM on this server's own network
//     (CO-12, see crmLocalOk): null (unset), 'owner' or 'everyone'
//   crmLocalNetworkBad: the CRM_LOCAL_NETWORK value that counted as 'owner'
//     because it is neither (parseCrmLocalNetwork): warned about and noted
//   crmLookup: how CRM host names are looked up (dns.lookup; tests fake it)
//   firstRequestMs: how long a new connection may stay silent (FIRST_REQUEST_MS)
function createApp({
  dataDir, publicDir, secureCookies = false, keyFile, trustProxy = false, publicOrigin = null, allowedHosts = null, registration = 'invite', receiptQuotaMb = 200, maxTracked = 20000,
  crmTimeoutMs = CRM_TIMEOUT_MS, crmFirstSyncMs = CRM_FIRST_SYNC_MS, crmSyncEveryMs = CRM_SYNC_EVERY_MS, crmSyncWaitMs = CRM_SYNC_WAIT_MS,
  financeMaxDocs = FINANCE_MAX_DOCS, financeMaxBytes = FINANCE_MAX_BYTES, firstRequestMs = FIRST_REQUEST_MS,
  crmLocalNetwork = null, crmLocalNetworkBad = null, crmLookup = dns.lookup,
}) {
  // Checked first: a bad setting is reported before anything is touched.
  if (crmLocalNetwork != null && !['owner', 'everyone'].includes(crmLocalNetwork)) throw new Error(`CRM_LOCAL_NETWORK must be "owner" or "everyone" (got "${crmLocalNetwork}").`);
  const trustedProxies = Array.isArray(trustProxy) ? new Set(trustedList(trustProxy)) : null;
  const ownOrigin = originOf(publicOrigin);
  if (publicOrigin && !ownOrigin) throw new Error(`PUBLIC_ORIGIN must look like https://envelo.example.com (got "${publicOrigin}").`);
  const allowedNames = Array.isArray(allowedHosts) && allowedHosts.length ? new Set(allowedHosts.map(allowedName)) : null;
  if (allowedNames && ownOrigin) allowedNames.add(hostName(new URL(ownOrigin).host));
  // Startup problems with the files get a message that says what to fix.
  const denied = (err) => err && (err.code === 'EACCES' || err.code === 'EPERM');
  const deniedMessage = (file) => `Envelo cannot read ${file}: permission denied (a permission problem, not damaged data). The user Envelo runs as must own it (as root: chown envelo:envelo ${file}, or for the whole data folder: chown -R envelo:envelo ${dataDir}).`;
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // Leftovers from an import stopped half way (a stop or an update during
    // it): each holds a plain-text copy of an Actual budget. Only the import's
    // own folders go; anything else in DATA_DIR/tmp stays. A plain file named
    // tmp (not a link) would make every import fail, so it goes as before.
    const importTmp = path.join(dataDir, 'tmp');
    const importDir = new RegExp(`^${IMPORT_TEMP_PREFIX}[A-Za-z0-9]{6}$`);
    let entries = [];
    try {
      if (fs.lstatSync(importTmp).isFile()) fs.rmSync(importTmp, { force: true });
      else entries = fs.readdirSync(importTmp, { withFileTypes: true });
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && importDir.test(entry.name)) fs.rmSync(path.join(importTmp, entry.name), { recursive: true, force: true });
    }
  } catch (err) {
    if (denied(err)) throw new Error(deniedMessage(dataDir));
    throw err;
  }
  // Written once the data has been saved encrypted. From then on a plain-text
  // db.json is refused: it would mean someone put it there.
  const encryptedMark = path.join(dataDir, '.encrypted');
  let encryptedMarked = fs.existsSync(encryptedMark);
  const dbFile = path.join(dataDir, 'db.json');
  const backupsDir = path.join(dataDir, 'backups');
  // Backup copies of the data file, newest first.
  function backupFiles() {
    let names = [];
    try { names = fs.readdirSync(backupsDir); } catch { return []; }
    return names.filter((f) => f.endsWith('.json')).map((f) => {
      const file = path.join(backupsDir, f);
      try { return { file, mtimeMs: fs.statSync(file).mtimeMs }; } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }
  // The encryption key lives outside the data folder when the installer set
  // one up; otherwise it is created next to the data.
  const localKey = path.join(dataDir, 'secret.key');
  // Without its key file, encrypted data can never be read again: a new key
  // made now would only hide that (and the next save would bury the data).
  const keyPath = keyFile || localKey;
  if (!fs.existsSync(keyPath) && !(keyFile && fs.existsSync(localKey))) {
    const encryptedFile = (file) => {
      try {
        const fd = fs.openSync(file, 'r');
        try {
          const head = Buffer.alloc(32);
          return store.isEncrypted(head.subarray(0, fs.readSync(fd, head, 0, 32, 0)));
        } finally { fs.closeSync(fd); }
      } catch (err) {
        return err.code !== 'ENOENT'; // unreadable: assume it holds data
      }
    };
    const data = [];
    if (encryptedMarked) data.push(encryptedMark);
    if (encryptedFile(dbFile)) data.push(dbFile);
    const backups = backupFiles().filter((b) => encryptedFile(b.file));
    if (backups.length) data.push(`${backups.length} backup${backups.length === 1 ? '' : 's'} in ${backupsDir}`);
    if (data.length) {
      throw new Error(`Envelo's encryption key file missing at ${keyPath}, but encrypted data exists (${data.join(', ')}). Refusing to start, and no new key was made: a new key could not read that data. Put the key file back from your backup, or set KEY_FILE to where it is.`);
    }
  }
  let key;
  try {
    key = store.loadKey(keyFile || localKey, keyFile ? localKey : null);
  } catch (err) {
    if (denied(err)) throw new Error(deniedMessage(err.path || keyFile || localKey));
    throw err;
  }
  const keyName = keyFile || localKey;
  const decryptDb = (buf, allowPlain) => store.decrypt(key, buf, { context: 'envelo:db', allowPlain });
  // A header (4 + 12 + 16 bytes) and at least "{}" make the smallest file.
  const cutShort = (buf) => buf.length === 0 || (buf.length <= 34 && 'ENV'.startsWith(buf.subarray(0, 3).toString('latin1')));
  // `envelo restore` takes a daily copy (only db.json is replaced; the key
  // and receipts stay) as well as a .tar.gz made by `envelo backup`.
  const restoreHint = `To put back the newest daily copy that works, run as root: envelo restore ${path.join(backupsDir, 'db-YYYY-MM-DD.json')} (changes made after that copy are lost), or envelo restore <file> with a .tar.gz made by envelo backup.`;
  // Every load comes through here: at startup, and when a failed save reads
  // the last good copy back. So the 0.4.0 data is brought up to date each
  // time, not only once (a reload must not bring back what 0.4.0 left).
  function readDb() {
    const loaded = readDbFile();
    if (!Array.isArray(loaded.shares)) loaded.shares = [];
    if (!Array.isArray(loaded.invites)) loaded.invites = [];
    // Before 0.4.1 an invite was just an email, and whoever registered it
    // first got the account and whatever was shared with it. Such invites (no
    // token hash) count as expired: the sender makes a new link. A share that
    // still waits for its member's account is only attached through a link.
    for (const sh of loaded.shares) if (!loaded.users[sh.member]) sh.pending = true;
    if (!['open', 'invite', 'closed'].includes(loaded.registration)) loaded.registration = registration;
    // CO-12: these accounts keep using a CRM on the server's own network for good (crmLocalOk),
    // whatever the setting says: those that had a CRM connection, or its documents, when 0.4.2
    // first ran on this data; and on every load, those whose connection 0.4.1 saved (it has no
    // lanChecked mark: after a rollback to 0.4.1, or in a restored copy), since 0.4.1 let every
    // account. An entry whose account was deleted (also by 0.4.1) is dropped.
    if (!Array.isArray(loaded.crmKept)) loaded.crmKept = crmUsersIn(loaded, (f) => !!(f.crm || f.financeId || f.lastSyncAt));
    loaded.crmKept = loaded.crmKept.filter((k) => k && loaded.users[k.email] && k.createdAt === accountIn(loaded, k.email).createdAt);
    for (const k of crmUsersIn(loaded, (f) => !!f.crm && !f.crm.lanChecked)) {
      if (!loaded.crmKept.some((x) => x.email === k.email)) loaded.crmKept.push(k);
    }
    // The owner (CO-12 rule c): the first account, recorded once (here, or when the first account
    // signs up). null once that account is deleted: nobody else becomes the owner.
    if (loaded.owner === undefined && Object.keys(loaded.users).length) loaded.owner = accountIn(loaded, Object.keys(loaded.users)[0]);
    return loaded;
  }
  function readDbFile() {
    let buf;
    try {
      buf = fs.readFileSync(dbFile);
    } catch (err) {
      if (err.code === 'ENOENT') return { users: table(), budgets: table(), sessions: table(), finance: table() };
      if (denied(err)) throw new Error(deniedMessage(dbFile));
      throw err;
    }
    if (cutShort(buf)) throw new Error(`${dbFile} is cut short (${buf.length} bytes): it was not written completely. ${restoreHint}`);
    let text;
    try {
      text = decryptDb(buf, !fs.existsSync(encryptedMark)).toString('utf8');
    } catch (err) {
      if (/not encrypted/.test(err.message)) throw new Error(`${dbFile} is not encrypted, but this Envelo has saved encrypted data before. ${restoreHint}`);
      // Wrong key or a damaged file look the same; a backup that this key
      // opens tells them apart.
      const opens = backupFiles().find((b) => {
        try { decryptDb(fs.readFileSync(b.file), false); return true; } catch { return false; }
      });
      if (opens) throw new Error(`${dbFile} is damaged or cut short: the encryption key is right (it opens ${opens.file}), but this file does not decrypt. ${restoreHint}`);
      throw new Error(`Cannot decrypt ${dbFile}: the encryption key does not match (or the file is damaged). Check KEY_FILE (${keyName}).`);
    }
    let loaded;
    try {
      loaded = JSON.parse(text);
    } catch {
      throw new Error(`${dbFile} is damaged or cut short: it decrypts but is not complete data. ${restoreHint}`);
    }
    if (!loaded || typeof loaded !== 'object') throw new Error(`${dbFile} is damaged: it holds no data. ${restoreHint}`);
    loaded.users = table(loaded.users);
    loaded.budgets = table(loaded.budgets);
    loaded.sessions = table(loaded.sessions);
    // CRM connections; the documents themselves are in DATA_DIR/finance/.
    loaded.finance = table(loaded.finance);
    for (const [email, f] of Object.entries(loaded.finance)) {
      if (!f || typeof f !== 'object') delete loaded.finance[email];
      else {
        delete f.documents;
        delete f.cursor;
        // Skipped documents noted before 0.4.1 were only counted (with the
        // first one's name): they stay as that (skipsOld) until the
        // connection changes.
        if (!Array.isArray(f.skips)) {
          f.skips = [];
          f.skipsOld = Number.isSafeInteger(f.skipped) && f.skipped > 0
            ? { count: f.skipped, first: typeof f.firstSkip === 'string' ? f.firstSkip : null } : null;
        }
        if (!Array.isArray(f.skipKeys)) f.skipKeys = [];
      }
    }
    return loaded;
  }
  // No data file, but signs that there was one: starting empty would look
  // like every account had gone, and the next save would bury the old data.
  if (!fs.existsSync(dbFile)) {
    const backups = backupFiles();
    if (encryptedMarked || backups.length) {
      throw new Error(`${dbFile} is missing, but this Envelo has saved data before (${encryptedMarked ? `${encryptedMark} exists` : ''}${encryptedMarked && backups.length ? ' and ' : ''}${backups.length ? `${backupsDir} holds ${backups.length} backup${backups.length === 1 ? '' : 's'}` : ''}). Refusing to start with an empty database. ${restoreHint} To really start over, move ${backupsDir} and ${encryptedMark} away first.`);
    }
  }
  let db = readDb();
  // When the data was last saved: this run's last save, else the file's age.
  let lastWriteAt = null;
  try { lastWriteAt = fs.statSync(dbFile).mtime.toISOString(); } catch { /* no data yet */ }
  const receiptsDir = path.join(dataDir, 'receipts');
  // Local admin commands (`envelo reset-password ...`) prove themselves with
  // this token, which only root and the service can read.
  const adminToken = crypto.randomBytes(24).toString('hex');
  try {
    const tokenFile = path.join(dataDir, 'admin.token');
    fs.writeFileSync(tokenFile, adminToken, { mode: 0o600 });
    fs.chmodSync(tokenFile, 0o600); // the mode above only applies to a new file
  } catch (err) {
    console.error('Could not write the admin token:', err.message);
  }

  // Failed sign-ins and password checks. Three counts:
  //   ip:<addr>             any failure from an address (30 per 15 minutes)
  //   acctip:<email>|<addr> failures at one account from one address (6 per
  //                         15 minutes): a guesser is stopped there, while the
  //                         owner signing in from anywhere else is not
  //   acct:<email>          failures at one account from anywhere: after 10,
  //                         each further try waits 1, 2, 4 ... seconds (at
  //                         most 15 minutes) since that address's own last
  //                         failure. It applies only to an address with 3 or
  //                         more failures of its own at the account, so a
  //                         stranger cannot lock out or stall the owner.
  // An IPv6 client counts by its /64.
  // A success clears that account's counts only, so signing in to an account
  // of your own never resets the count for guesses at someone else's.
  // An attempt counts from the moment it starts (beginAttempt), not only once
  // it has failed: checking a password takes a while, and requests sent all
  // at once must not all pass before the first failure is counted. Attempts
  // still being checked are held in `pending` and count against every limit.
  const attempts = new Map(); // key -> { count, since, last }
  const pending = new Map(); // key -> attempts being checked right now
  const LIMIT = { ip: 30, acctip: 6 };
  const MAX_TRACKED = maxTracked; // how many counts are kept (tests use a small number)
  // trustProxy: true (any socket) or a list of proxy addresses (trustedProxies).
  function viaTrustedProxy(req) {
    if (trustedProxies) return trustedProxies.has(canonicalIp(req.socket.remoteAddress));
    return trustProxy === true;
  }
  function clientIp(req) {
    let ip = req.socket.remoteAddress;
    if (viaTrustedProxy(req)) {
      const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (hops.length) ip = hops[hops.length - 1];
    }
    return canonicalIp(ip) || String(ip || 'unknown').trim().toLowerCase().slice(0, 100);
  }
  function isHttps(req) {
    return !!req.socket.encrypted || (viaTrustedProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  }
  function limitKeys(req, email) {
    const ip = rateAddress(clientIp(req));
    const keys = [`ip:${ip}`];
    if (email) keys.push(`acctip:${email}|${ip}`, `acct:${email}`);
    return keys;
  }
  // The entry for a key, or null once it has expired.
  function liveEntry(k, now) {
    const e = attempts.get(k);
    if (!e) return null;
    const expired = k.startsWith('acct:') ? now - e.last > ACCT_MEMORY_MS : now - e.since > LOGIN_WINDOW_MS;
    if (expired) { attempts.delete(k); return null; }
    return e;
  }
  function acctDelay(e) {
    if (!e || e.count < ACCT_BACKOFF_AFTER) return 0;
    return Math.min(1000 * 2 ** (e.count - ACCT_BACKOFF_AFTER), LOGIN_WINDOW_MS);
  }
  // Failures so far plus attempts still being checked.
  const countOf = (k, now) => {
    const e = liveEntry(k, now);
    return (e ? e.count : 0) + (pending.get(k) || 0);
  };
  function checkLimit(keys) {
    const now = Date.now();
    const acctipKey = keys.find((k) => k.startsWith('acctip:'));
    for (const k of keys) {
      const kind = k.slice(0, k.indexOf(':'));
      if (kind === 'acct') {
        // Only an address that has itself failed (or is trying) at this
        // account a few times waits, counted from its own last failure.
        if (!acctipKey || countOf(acctipKey, now) < ACCT_BACKOFF_OWN_MIN) continue;
        const delay = acctDelay({ count: countOf(k, now) });
        if (!delay) continue;
        const own = liveEntry(acctipKey, now);
        // While it has to wait, an address gets one try at a time.
        const wait = pending.get(acctipKey) ? delay : (own ? own.last : now) + delay - now;
        if (wait > 0) {
          throw new HttpError(429, `Too many wrong attempts for this account. Wait ${wait < 60000 ? `${Math.ceil(wait / 1000)} seconds` : `${Math.ceil(wait / 60000)} minutes`} and try again.`);
        }
      } else if (countOf(k, now) >= LIMIT[kind]) {
        // Over only because of attempts still being checked: nothing has
        // failed yet, and a place is free again in a moment.
        const failed = liveEntry(k, now);
        if (!failed || failed.count < LIMIT[kind]) throw new HttpError(429, 'Too many attempts at once. Try again in a moment.');
        throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
      }
    }
  }
  // A sign-in or password check starts: refused (429) if over a limit, else
  // counted as pending until it ends. The caller must end it on every path:
  // fail() records a failure, release() just gives the place back (success,
  // or any other answer); a second call does nothing.
  function beginAttempt(keys) {
    checkLimit(keys);
    for (const k of keys) pending.set(k, (pending.get(k) || 0) + 1);
    let open = true;
    const release = () => {
      if (!open) return;
      open = false;
      for (const k of keys) {
        const n = (pending.get(k) || 0) - 1;
        if (n > 0) pending.set(k, n);
        else pending.delete(k);
      }
    };
    return {
      fail() {
        if (!open) return;
        recordFailure(keys);
        release();
      },
      release,
    };
  }
  function recordFailure(keys) {
    const now = Date.now();
    for (const k of keys) {
      const e = liveEntry(k, now);
      if (!e) {
        attempts.delete(k);
        attempts.set(k, { count: 1, since: now, last: now });
      } else {
        e.count += 1;
        e.last = now;
        // Moved to the end: the map is kept in order of last use.
        attempts.delete(k);
        attempts.set(k, e);
      }
    }
    if (attempts.size > MAX_TRACKED) {
      // Expired counts go first, then the least recently used.
      for (const k of [...attempts.keys()]) liveEntry(k, now);
      while (attempts.size > MAX_TRACKED) attempts.delete(attempts.keys().next().value);
    }
  }
  // A success: this account's count, and this address's count at it, start over.
  function clearFailures(req, email) {
    attempts.delete(`acctip:${email}|${rateAddress(clientIp(req))}`);
    attempts.delete(`acct:${email}`);
  }
  // `envelo unlock`: every count for the account, from every address.
  function unlockAccount(email) {
    attempts.delete(`acct:${email}`);
    const prefix = `acctip:${email}|`;
    for (const k of [...attempts.keys()]) if (k.startsWith(prefix)) attempts.delete(k);
  }
  // A password check on a signed-in request (change password, delete
  // account, two-step changes): limited like sign-in.
  async function confirmPassword(req, user, password, message = 'Your password is not right.') {
    const attempt = beginAttempt(limitKeys(req, user.email));
    try {
      if (!(await checkPassword(String(password || ''), user))) {
        attempt.fail();
        throw new HttpError(403, message);
      }
    } finally {
      attempt.release();
    }
  }

  // Live updates: every open tab keeps an event stream; a save is announced
  // to the owner's other tabs and to everyone the budget is shared with.
  const streams = new Map(); // email -> Set of responses
  function dropStream(email, res) {
    const set = streams.get(email);
    if (!set) return;
    set.delete(res);
    if (!set.size) streams.delete(email);
  }
  // A tab can go away at any moment; writing to its ended stream must never
  // take the server down.
  function sendTo(res, text) {
    if (res.writableEnded || res.destroyed) {
      dropStream(res.streamEmail, res);
      return;
    }
    try { res.write(text); } catch { dropStream(res.streamEmail, res); }
  }
  function notify(email, event, data) {
    for (const res of [...(streams.get(email) || [])]) sendTo(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function announceBudget(owner, revision, clientId) {
    notify(owner, 'budget', { revision, clientId: clientId || null });
    for (const sh of db.shares) if (sh.owner === owner && !sh.pending) notify(sh.member, 'shared', { shareId: sh.id });
  }
  const heartbeat = setInterval(() => {
    for (const set of [...streams.values()]) for (const res of [...set]) sendTo(res, ': keep-alive\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  // Sharing: an owner shares some envelopes with another user, who can view
  // them or also add spending to them. The owner's Ready to Assign pays for
  // them; only the owner assigns money.
  // A share made for an email with no account yet is pending: its member
  // sees it only after registering or signing in through the invite link.
  const shareById = (id) => db.shares.find((sh) => sh.id === id);
  // The share as its member may use it (not one still waiting for the link).
  const memberShare = (id, email) => {
    const sh = shareById(id);
    return sh && sh.member === email && !sh.pending ? sh : null;
  };
  function shareOut(sh) {
    const out = { id: sh.id, owner: sh.owner, member: sh.member, role: sh.role, envelopeIds: sh.envelopeIds, createdAt: sh.createdAt };
    if (sh.pending) {
      // Only the owner ever sees a pending share.
      const inv = db.invites.find((i) => i.by === sh.owner && i.email === sh.member);
      out.pending = true;
      out.invite = inv && inviteLive(inv) ? { status: 'waiting', expiresAt: new Date(inv.expires).toISOString() } : { status: 'expired' };
      // Someone made an account for this email without the owner's link: it
      // may not be theirs, and a share made again would go to it at once.
      // (Sharing already tells the owner whether an account exists.)
      if (db.users[sh.member]) out.accountMade = true;
    }
    return out;
  }
  function ownerBudget(owner) {
    const record = db.budgets[owner];
    if (!record || !record.budget) throw new HttpError(404, 'The shared budget no longer exists.');
    return { record, budget: Budget.fromJSON(record.budget, { trusted: true }) };
  }
  // What a member may see: the shared envelopes, their assignments and their
  // transactions, plus the owner's on-budget accounts to pay from.
  function sharedView(sh) {
    const { record, budget } = ownerBudget(sh.owner);
    const ids = new Set(sh.envelopeIds.filter((id) => budget.envelopes.some((e) => e.id === id)));
    const assignments = Object.create(null);
    for (const [month, byEnv] of Object.entries(budget.assignments)) {
      if (!/^\d{4}-\d{2}$/.test(month) || !byEnv || typeof byEnv !== 'object') continue;
      for (const [envId, cents] of Object.entries(byEnv)) {
        if (!ids.has(envId)) continue;
        if (!assignments[month]) assignments[month] = Object.create(null);
        assignments[month][envId] = cents;
      }
    }
    return {
      share: shareOut(sh),
      revision: record.revision || 0,
      budget: {
        version: 1,
        currency: budget.currency,
        envelopes: budget.envelopes.filter((e) => ids.has(e.id)).map((e) => ({ ...e, hidden: false })),
        transactions: budget.transactions.filter((t) => ids.has(t.envelopeId)).map((t) => ({
          id: t.id, date: t.date, payee: t.payee, note: t.note, amount: t.amount,
          envelopeId: t.envelopeId, accountId: t.accountId, createdBy: t.createdBy || sh.owner, contribution: !!t.contribution,
        })),
        assignments,
        accounts: budget.accounts.filter((a) => !a.offBudget).map((a) => ({ id: a.id, name: a.name, offBudget: false })),
        recurring: [],
        hiddenGroups: [],
      },
    };
  }
  function saveOwnerBudget(owner, budget, clientId) {
    const record = db.budgets[owner];
    const revision = (record.revision || 0) + 1;
    db.budgets[owner] = { budget, savedAt: new Date().toISOString(), revision };
    persist();
    announceBudget(owner, revision, clientId);
    return revision;
  }

  // Write a file whole or not at all: to a temporary file first, flushed to
  // the disk, then renamed over the old one, so a crash or full disk never
  // leaves a half written file. Throws, leaving the old file, on failure.
  function writeAtomic(file, buf) {
    const tmp = `${file}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'w', 0o600);
      try {
        fs.writeFileSync(fd, buf);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
    try {
      const dirFd = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* some filesystems cannot sync a folder */ }
  }

  // Write the database with writeAtomic. If the write fails, the change made
  // in memory is undone (the last good copy is read back) and the request
  // gets a 503, so the server never says "saved" about something that is not
  // on disk.
  function persist() {
    const now = Date.now();
    for (const [k, s2] of Object.entries(db.sessions)) {
      if (s2.expires < now) delete db.sessions[k];
    }
    // Today's copy is made before the day's first write, so it holds the data
    // as it was before anything changed today.
    backupDaily();
    try {
      writeAtomic(dbFile, store.encrypt(key, Buffer.from(JSON.stringify(db)), 'envelo:db'));
    } catch (err) {
      console.error('Could not save the data file:', err.message);
      db = readDb();
      throw new HttpError(503, 'Envelo could not save to its disk (is it full?). Nothing was changed; try again shortly.');
    }
    lastWriteAt = new Date().toISOString();
    if (!encryptedMarked) {
      try { fs.writeFileSync(encryptedMark, '', { mode: 0o600 }); } catch { /* read-only data dir */ }
      encryptedMarked = true;
    }
    // The very first save has nothing to copy beforehand; copy it now.
    backupDaily();
  }

  // Keep one copy of the data file per day, for the last BACKUPS_KEPT days.
  // Does nothing once today's copy exists.
  let backedUpDay = null;
  function backupDaily() {
    const dir = backupsDir;
    const today = new Date().toISOString().slice(0, 10);
    if (backedUpDay === today) return;
    const file = path.join(dir, `db-${today}.json`);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!fs.existsSync(file) && fs.existsSync(dbFile)) {
        // Copied under another name first, so a crash never leaves a half
        // copy that would stand in for today's backup.
        const part = `${file}.part`;
        fs.copyFileSync(dbFile, part);
        fs.chmodSync(part, 0o600);
        fs.renameSync(part, file);
      }
      if (fs.existsSync(file)) backedUpDay = today;
      const all = fs.readdirSync(dir).filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEPT))) {
        fs.unlinkSync(path.join(dir, old));
      }
    } catch (err) {
      console.error('Backup failed:', err.message);
    }
  }
  // Data without today's copy gets it at startup when it changed after the
  // newest copy (or there is none): nothing has changed yet today, so it is
  // the copy the day's first write would take. After `envelo restore`, which
  // sets the old copies aside or puts back a db.json newer than all of them,
  // `envelo health` then shows a backup instead of warning about data with
  // none. Restarts with nothing changed take no copy, so they never push
  // older, different copies out of the BACKUPS_KEPT days.
  function changedSinceNewestCopy() {
    try {
      const copies = fs.readdirSync(backupsDir).filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      if (!copies.length) return true;
      return fs.statSync(dbFile).mtimeMs > fs.statSync(path.join(backupsDir, copies[copies.length - 1])).mtimeMs;
    } catch {
      return true; // no copies yet (or they cannot be read): take one, as before
    }
  }
  if (fs.existsSync(dbFile) && changedSinceNewestCopy()) backupDaily();

  function sendJson(res, status, body, extraHeaders = {}) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data),
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    });
    res.end(data);
  }

  function sessionCookie(token, maxAgeSeconds, req) {
    const secure = secureCookies || (req && isHttps(req));
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
  }

  // Past the limit the rest of the body is read and dropped (up to a point),
  // so the browser gets a 413 answer instead of a broken connection.
  function readJson(req, limit = MAX_BODY_BYTES) {
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new HttpError(415, 'Send JSON.');
    }
    const tooLarge = () => new HttpError(413, limit === MAX_BUDGET_BYTES
      ? `This budget is too large to save (the limit is ${Math.round(limit / 1048576)} MB).`
      : 'Request is too large.');
    // A body that says it is too large is refused before any of it is read.
    if (Number(req.headers['content-length']) > limit) throw tooLarge();
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
        else if (size > limit * 2) { reject(tooLarge()); req.destroy(); }
      });
      req.on('end', () => {
        if (size > limit) { reject(tooLarge()); return; }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
        } catch {
          reject(new HttpError(400, 'Invalid JSON.'));
        }
      });
      req.on('error', reject);
    });
  }

  function readRaw(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      // Past the limit, keep reading but drop the bytes, so the browser gets
      // the 413 answer instead of a broken connection.
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size <= limit) chunks.push(chunk);
      });
      req.on('end', () => {
        if (size > limit) reject(new HttpError(413, `The file is too large (the limit is ${Math.round(limit / 1048576)} MB).`));
        else resolve(Buffer.concat(chunks));
      });
      req.on('error', reject);
    });
  }

  function currentUser(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const session = db.sessions[sha256(token)];
    const now = Date.now();
    if (!session || session.expires < now) return null;
    // Sessions slide: used at least once a day, they never end mid-work.
    if (session.expires - now < SESSION_MS - DAY_MS && db.users[session.email]) {
      session.expires = now + SESSION_MS;
      try { persist(); } catch { /* the old expiry still holds */ }
      if (req.envRes && !req.envRes.headersSent) req.envRes.setHeader('Set-Cookie', sessionCookie(token, SESSION_MS / 1000, req));
    }
    return db.users[session.email] || null;
  }

  function requireUser(req) {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, 'Sign in first.');
    return user;
  }

  function userOut(user) {
    return { email: user.email, twofa: !!user.totp, recoveryLeft: user.totp ? (user.recovery || []).length : 0 };
  }

  function currentToken(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    return token ? sha256(token) : null;
  }

  function endSessions(email, exceptKey = null) {
    for (const [k, sess] of Object.entries(db.sessions)) {
      if (sess.email === email && k !== exceptKey) delete db.sessions[k];
    }
    closeStreams(email, (res) => res.sessionKey !== exceptKey);
  }
  // Live-update streams belong to a session and end with it.
  function closeStreams(email, which = () => true) {
    for (const res of [...(streams.get(email) || [])]) {
      if (!which(res)) continue;
      dropStream(email, res);
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }

  function validPassword(password) {
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw new HttpError(400, 'Password must be 8 to 200 characters.');
    }
  }

  // A new password, checked and hashed but not stored yet: { salt, hash }.
  async function hashNewPassword(password) {
    validPassword(password);
    const salt = crypto.randomBytes(16).toString('hex');
    return { salt, hash: await hashPassword(password, salt) };
  }
  // Worked out first and stored together: a sign-in checked during the
  // await must never see a new salt with the old hash.
  function applyPassword(user, { salt, hash }) {
    user.salt = salt;
    user.hash = hash;
    user.kdf = { ...KDF };
    delete user.mustChangePassword;
  }
  async function setPassword(user, password) {
    applyPassword(user, await hashNewPassword(password));
  }

  function newRecoveryCodes(user) {
    const codes = [];
    for (let i = 0; i < RECOVERY_CODES; i++) {
      const c = crypto.randomBytes(5).toString('hex').toUpperCase();
      codes.push(`${c.slice(0, 5)}-${c.slice(5)}`);
    }
    user.recoverySalt = crypto.randomBytes(16).toString('hex');
    user.recovery = codes.map((c) => sha256(`${user.recoverySalt}:${c}`));
    return codes;
  }

  // A 6-digit code from the app, or an unused recovery code (used up).
  function checkSecondFactor(user, code) {
    const clean = String(code || '').trim().toUpperCase();
    const step = totp.verify(user.totp, clean, { lastStep: user.totpLastStep || -1 });
    if (step >= 0) {
      user.totpLastStep = step;
      return true;
    }
    const typed = clean.replace(/\s/g, '');
    // Codes from before salting are unsalted hashes.
    const hashed = user.recoverySalt ? sha256(`${user.recoverySalt}:${typed}`) : sha256(typed);
    const i = (user.recovery || []).indexOf(hashed);
    if (i >= 0) {
      user.recovery.splice(i, 1);
      return true;
    }
    return false;
  }

  function receiptDir(email) {
    return path.join(receiptsDir, sha256(email).slice(0, 32));
  }
  function receiptBytes(email) {
    let total = 0;
    try {
      for (const f of fs.readdirSync(receiptDir(email))) total += fs.statSync(path.join(receiptDir(email), f)).size;
    } catch { /* no folder yet */ }
    return total;
  }
  // Attachment files that no transaction or scheduled transaction uses any
  // more are deleted once they are a week old (a fresh upload is not yet
  // saved in the budget, and undo may bring a transaction back).
  // A receipt no budget uses any more is kept for as long as the backups
  // are, plus a day, so restoring a backup (or pressing Undo) never points
  // at a deleted file. "Unused" is counted from the last save that still
  // used it: every save marks the files it uses as fresh.
  const RECEIPT_GRACE_MS = (BACKUPS_KEPT + 1) * DAY_MS;
  function cleanReceipts(email, budget) {
    const used = new Set();
    for (const t of budget.transactions || []) if (t && t.receiptId) used.add(t.receiptId);
    for (const r of budget.recurring || []) if (r && r.receiptId) used.add(r.receiptId);
    const dir = receiptDir(email);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { return; }
    const now = Date.now();
    const fresh = new Date(now);
    for (const f of files) {
      const id = f.replace(/\.bin$/, '');
      const file = path.join(dir, f);
      try {
        const age = now - fs.statSync(file).mtimeMs;
        if (used.has(id)) { if (age > DAY_MS) fs.utimesSync(file, fresh, fresh); continue; }
        if (age > RECEIPT_GRACE_MS) fs.rmSync(file, { force: true });
      } catch { /* gone already */ }
    }
  }

  // CRM connection, per user, in the database:
  //   db.finance[email] = { financeId, crm: { url, token, lanChecked }, lastSyncAt,
  //                         lastError, lastHealth, healthAt, healthError,
  //                         skips, skipKeys, skipsLost, skipsOld,
  //                         skipped, firstSkip, lastWarning }
  // crm is missing while disconnected (the rest stays until another CRM is
  // connected). The documents the CRM sent in a form Envelo can't read and
  // has not received valid since: skips lists the first CRM_MAX_SKIPS as
  // [{ key, text }], oldest first (key from skipKey; text is "<id or place>:
  // <what is wrong>"); skipKeys the next CRM_MAX_SKIP_KEYS by key only;
  // skipsLost is true once there were more than both hold. skipsOld is what
  // 0.4.0 noted ({ count, first }, no list) or null. skipped, firstSkip and
  // lastWarning sum them up for the app (setSkipNotes).
  // The token is sealed with its own context, so it stays encrypted even in a
  // decrypted copy of the data, and is never sent to the browser.
  // The documents are a cache of the CRM, kept out of db.json and its
  // backups: one encrypted file per user, DATA_DIR/finance/<sha256>.json,
  // holding { owner, url, cursor, documents }, loaded when first needed. A
  // missing or unreadable file is pulled again from the start, and so is one
  // whose owner stamp is not this connection's financeId (a file left behind
  // by a deleted account with the same email, or one from before stamps).
  const crmContext = (email) => `envelo:crm:${email}`;
  const financeDir = path.join(dataDir, 'finance');
  const financeFile = (email) => path.join(financeDir, `${sha256(email)}.json`);
  const financeContext = (email) => `envelo:finance:${email}`;
  const financeCache = new Map(); // email -> state
  // A state: { owner, url, cursor, documents, sizes: id -> saved bytes, bytes }.
  const docBytes = (id, doc) => Buffer.byteLength(JSON.stringify(id)) + Buffer.byteLength(JSON.stringify(doc)) + 2;
  function setDoc(state, id, doc) {
    const old = state.sizes.get(id);
    if (old !== undefined) {
      state.bytes -= old;
      state.sizes.delete(id);
      delete state.documents[id];
    }
    if (doc !== undefined) {
      const size = docBytes(id, doc);
      state.documents[id] = doc;
      state.sizes.set(id, size);
      state.bytes += size;
    }
  }
  function newState(owner, url = null, cursor = null, documents = null) {
    const state = { owner, url, cursor, documents: table(), sizes: new Map(), bytes: 0 };
    if (documents) for (const [id, doc] of Object.entries(documents)) setDoc(state, id, doc);
    return state;
  }
  // Documents are never changed in place, so a shallow copy is a full one.
  const copyState = (st) => ({ owner: st.owner, url: st.url, cursor: st.cursor, documents: Object.assign(table(), st.documents), sizes: new Map(st.sizes), bytes: st.bytes });
  function loadFinance(email) {
    const owner = (db.finance[email] && db.finance[email].financeId) || null;
    let state = financeCache.get(email);
    if (state && state.owner === owner) return state;
    state = null;
    const again = 'they will be pulled from the CRM again';
    let buf = null;
    // No connection was ever saved for this account: nothing on disk is its.
    if (owner) {
      try {
        buf = fs.readFileSync(financeFile(email));
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn(`Cannot read the business documents of ${email} (${err.code}); ${again}.`);
        else if (db.finance[email].lastSyncAt) console.warn(`The business documents of ${email} are missing; ${again}.`);
      }
    }
    if (buf) {
      try {
        const data = JSON.parse(store.decrypt(key, buf, { context: financeContext(email), allowPlain: false }).toString('utf8'));
        if (!data || typeof data !== 'object' || !data.documents || typeof data.documents !== 'object') throw new Error('not documents');
        if (data.owner !== owner) {
          console.warn(`The business documents file of ${email} belongs to an earlier account or has no owner stamp; ${again}.`);
        } else {
          state = newState(owner, typeof data.url === 'string' ? data.url : null, typeof data.cursor === 'string' ? data.cursor : null, data.documents);
        }
      } catch {
        console.warn(`The business documents of ${email} cannot be read (damaged, or saved with another key); ${again}.`);
      }
    }
    state = state || newState(owner);
    financeCache.set(email, state);
    return state;
  }
  function saveFinance(email, state) {
    try {
      fs.mkdirSync(financeDir, { recursive: true, mode: 0o700 });
      const plain = Buffer.from(JSON.stringify({ owner: state.owner, url: state.url, cursor: state.cursor, documents: state.documents }));
      writeAtomic(financeFile(email), store.encrypt(key, plain, financeContext(email)));
    } catch (err) {
      console.error(`Could not save the business documents of ${email}:`, err.message);
      throw new Error('Envelo could not save the documents to its disk (is it full?).');
    }
    financeCache.set(email, state);
  }
  // Removes the documents file, then forgets the cache. Throws (changing
  // nothing) if the file stays.
  function deleteFinance(email) {
    fs.rmSync(financeFile(email), { force: true });
    financeCache.delete(email);
  }
  // Adds a page of documents. Over a limit, paid and void documents go
  // first, oldest first; if only open ones are left, the page is undone and
  // refused.
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function addDocuments(state, docs) {
    const undo = [];
    const set = (id, doc) => {
      undo.push([id, state.documents[id]]);
      setDoc(state, id, doc);
    };
    const over = () => state.sizes.size > financeMaxDocs || state.bytes > financeMaxBytes;
    for (const d of docs) set(d.id, d);
    if (over()) {
      const done = Object.values(state.documents).filter((d) => d.status === 'paid' || d.status === 'void').sort(byDate);
      for (const d of done) {
        if (!over()) break;
        set(d.id, undefined);
      }
    }
    if (!over()) return;
    const limit = state.sizes.size > financeMaxDocs ? financeMaxDocs.toLocaleString('en-US') : `${Math.round(financeMaxBytes / 104857.6) / 10} MB`;
    for (const [id, prev] of undo.reverse()) setDoc(state, id, prev);
    throw new Error(`The CRM sent more documents than Envelo keeps (limit ${limit}).`);
  }

  const newFinanceId = () => crypto.randomBytes(16).toString('hex');
  function financeFor(email) {
    if (!db.finance[email]) {
      db.finance[email] = {
        financeId: newFinanceId(), lastSyncAt: null, lastError: null, skips: [], skipKeys: [], skipsLost: false, skipsOld: null,
        skipped: 0, firstSkip: null, lastWarning: null, lastHealth: null, healthAt: null, healthError: null,
      };
    }
    return db.finance[email];
  }
  // The skipped documents still missing (see db.finance above), and the
  // count and warning the app shows for them: exact while all are followed,
  // "more than" once some were not.
  function setSkipNotes(f, { skips = [], keys = [], lost = false, old = null } = {}) {
    f.skips = skips;
    f.skipKeys = keys;
    f.skipsLost = lost;
    f.skipsOld = old;
    const total = skips.length + keys.length + (old ? old.count : 0);
    const first = skips.length ? skips[0].text : (old && old.first) || null;
    f.skipped = total;
    f.firstSkip = first;
    if (!total && !lost) {
      f.lastWarning = null;
      return;
    }
    const count = total.toLocaleString('en-US');
    const what = lost ? (total ? `more than ${count} documents` : 'documents') : `${count} document${total === 1 ? '' : 's'}`;
    const which = first ? ` (${total === 1 && !lost ? '' : 'first: '}${first})` : lost ? ' (more than Envelo can follow)' : '';
    f.lastWarning = `Skipped ${what} the CRM sent in a form Envelo can't read${which}`.slice(0, 300);
  }
  const clearSkipNotes = (f) => setSkipNotes(f);
  // Whether this account's CRM may be on the server's own network (CO-12): with
  // CRM_LOCAL_NETWORK=everyone, any account; unset, any account while sign-up is by invite or
  // closed (everyone was invited, as in 0.4.1); and always the owner (db.owner, the first account)
  // and the accounts kept from 0.4.1 (db.crmKept). Checked on every connect and sync.
  const isAccount = (k, email) => !!k && k.email === email && !!db.users[email] && k.createdAt === accountIn(db, email).createdAt;
  const crmLocalOk = (email) => crmLocalNetwork === 'everyone' || (crmLocalNetwork == null && db.registration !== 'open')
    || isAccount(db.owner, email) || db.crmKept.some((k) => isAccount(k, email));
  // For `envelo health`: a value it does not know counts as owner; open sign-up with the setting
  // unset limits new accounts.
  const crmLocalNote = () => {
    if (crmLocalNetworkBad) return `CRM_LOCAL_NETWORK="${crmLocalNetworkBad}" is neither owner nor everyone, so it counts as owner: only the owner's account and accounts with a CRM from before 0.4.2 can connect a CRM on this server's own network. Set CRM_LOCAL_NETWORK=everyone (or owner) in /etc/envelo/envelo.env, then run: systemctl restart envelo`;
    return crmLocalNetwork == null && db.registration === 'open'
      ? 'Sign-up is open, so only the owner\'s account and accounts with a CRM from before 0.4.2 can connect a CRM on this server\'s own network. To allow every account, set CRM_LOCAL_NETWORK=everyone in /etc/envelo/envelo.env (CRM_LOCAL_NETWORK=owner keeps this and ends this note), then run: systemctl restart envelo'
      : null;
  };
  function crmStatus(email) {
    const f = db.finance[email];
    return {
      configured: !!(f && f.crm),
      url: f && f.crm ? f.crm.url : null,
      lastSyncAt: (f && f.lastSyncAt) || null,
      lastError: (f && f.lastError) || null,
      // Documents left out because they were not valid, and not received
      // valid since (see runCrmSync).
      skipped: (f && Number.isSafeInteger(f.skipped) && f.skipped) || 0,
      lastWarning: (f && f.lastWarning) || null,
      documentCount: loadFinance(email).sizes.size,
      health: (f && f.lastHealth) || null,
      healthAt: (f && f.healthAt) || null,
      healthError: (f && f.healthError) || null,
      // A stopped run that is still letting go no longer counts.
      running: !!crmRuns.get(email) && crmRuns.get(email).gen === genOf(email),
    };
  }

  // Each connection has a generation, raised when it is changed or removed;
  // a run belongs to the generation it started with and stops (storing
  // nothing more) as soon as that is no longer the current one.
  const crmGens = new Map(); // email -> number
  const genOf = (email) => crmGens.get(email) || 0;
  const crmRuns = new Map(); // email -> { gen, controller, promise }
  function stopCrm(email) {
    crmGens.set(email, genOf(email) + 1);
    const run = crmRuns.get(email);
    if (run) run.controller.abort();
  }
  // One run per user: asking again joins the running one, unless that one
  // belongs to an older connection; then it is stopped and, once it has let
  // go, a new run starts.
  function syncCrm(email) {
    const gen = genOf(email);
    const older = crmRuns.get(email);
    if (older && older.gen === gen) return older.promise;
    if (older) older.controller.abort();
    const run = { gen, controller: new AbortController() };
    run.promise = (async () => {
      if (older) await older.promise;
      await runCrmSync(email, gen, run.controller.signal);
    })()
      .catch((err) => console.error(`CRM sync for ${email} failed unexpectedly:`, err && err.message))
      .finally(() => { if (crmRuns.get(email) === run) crmRuns.delete(email); });
    crmRuns.set(email, run);
    return run.promise;
  }
  // Reads pages while has_more says so, at most CRM_PAGES_PER_RUN; the next
  // run goes on from the saved cursor. Pages are added to a copy, which is
  // saved every CRM_SAVE_EVERY_PAGES pages and at the end. A bad page or a
  // failed request stops the run: the pages before it are kept, and
  // lastError says what went wrong. Documents left out of the pages that
  // were kept are added to the skipped list (db.finance above), and
  // lastWarning names the first. Each stays, so the owner gets to see it,
  // until the same document arrives valid (an id is crossed off when it
  // does), or the CRM address changes or the CRM is disconnected. A run that
  // finds nothing new leaves the list as it is: the documents are still
  // missing. A run from the beginning of the feed (no cursor yet) reads every
  // document again, so the list starts over with what that run finds.
  async function runCrmSync(email, gen, signal) {
    const current = () => genOf(email) === gen && !signal.aborted;
    const f = db.finance[email];
    const conn = f && f.crm;
    if (!conn || !current()) return;
    if (!f.financeId) f.financeId = newFinanceId(); // a connection saved before stamps
    let work = copyState(loadFinance(email));
    // Documents from another CRM: none of them belong here. Start empty, from
    // its beginning (PUT /api/crm already drops them; this is the safety net).
    if (work.url !== conn.url) work = newState(work.owner, conn.url);
    // The skipped documents still missing (db.finance above): named ones
    // (key -> text, oldest first), ones followed by key only, and whether
    // there were more than both hold.
    const fromStart = work.cursor === null;
    const named = new Map(fromStart ? [] : (f.skips || []).map((s) => [s.key, s.text]));
    const keys = new Set(fromStart ? [] : f.skipKeys || []);
    let lost = !fromStart && f.skipsLost === true;
    const old = fromStart ? null : f.skipsOld || null;
    let unsaved = 0;
    // The skipped list is saved together with the documents it is about.
    const save = () => {
      if (!unsaved || !current()) return;
      saveFinance(email, work);
      setSkipNotes(f, { skips: [...named].map(([key, text]) => ({ key, text })), keys: [...keys], lost, old });
      work = copyState(work);
      unsaved = 0;
    };
    const opts = { timeoutMs: crmTimeoutMs, maxBytes: CRM_MAX_RESPONSE_BYTES, signal, localOk: crmLocalOk(email), lookup: crmLookup };
    let error = null;
    let health;
    let healthError = null;
    let skipped = 0;
    let firstSkip = null;
    try {
      let token;
      try {
        token = store.openText(key, conn.token, crmContext(email));
      } catch {
        throw new Error('The stored CRM token cannot be read; enter it again in Settings.');
      }
      for (let page = 0; page < CRM_PAGES_PER_RUN; page++) {
        const query = `${work.cursor === null ? '' : `since=${encodeURIComponent(work.cursor)}&`}limit=${CRM_PAGE_LIMIT}`;
        const body = await crmGet(conn.url, `/api/finance/feed?${query}`, token, opts);
        if (!current()) return;
        const pageData = cleanFeedPage(body);
        if (pageData.hasMore && pageData.cursor === work.cursor) throw new Error('The CRM sent the same cursor twice.');
        addDocuments(work, pageData.documents);
        // Skipped before and valid now: no longer missing.
        if (named.size || keys.size) {
          for (const d of pageData.documents) {
            const k = skipKey(d.id);
            named.delete(k);
            keys.delete(k);
          }
        }
        // Still not valid: counted once (named again if there is room).
        for (const { key: k, text } of pageData.bad) {
          if (named.has(k)) named.set(k, text);
          else if (keys.has(k)) {
            if (named.size < CRM_MAX_SKIPS) {
              keys.delete(k);
              named.set(k, text);
            }
          } else if (named.size < CRM_MAX_SKIPS) named.set(k, text);
          else if (keys.size < CRM_MAX_SKIP_KEYS) keys.add(k);
          else lost = true;
        }
        skipped += pageData.skipped;
        firstSkip = firstSkip || pageData.firstSkip;
        if (pageData.cursor !== null) work.cursor = pageData.cursor;
        unsaved += 1;
        if (!pageData.hasMore) break;
        if (unsaved >= CRM_SAVE_EVERY_PAGES) save();
      }
      try {
        health = cleanHealth(await crmGet(conn.url, '/api/finance/health', token, { ...opts, maxBytes: CRM_MAX_HEALTH_BYTES }));
      } catch (err) {
        if (err.aborted) throw err;
        // Only informative: the documents came through.
        healthError = String(err.message).slice(0, 300);
      }
    } catch (err) {
      if (err && err.aborted) return;
      error = String((err && err.message) || 'The sync failed.').slice(0, 300);
    }
    if (!current() || db.finance[email] !== f) return;
    try {
      save();
    } catch (err) {
      error = error || err.message;
    }
    const now = new Date().toISOString();
    f.lastError = error;
    if (skipped) console.warn(`CRM sync for ${email}: skipped ${skipped} document${skipped === 1 ? '' : 's'} (${firstSkip}).`);
    if (!error) f.lastSyncAt = now;
    if (health) {
      f.lastHealth = health;
      f.healthAt = now;
      f.healthError = null;
    } else if (healthError) f.healthError = healthError;
    if (error) console.warn(`CRM sync for ${email} failed: ${error}`);
    try { persist(); } catch { /* reported by persist; the next sync tries again */ }
  }
  function syncAllCrm() {
    for (const [email, f] of Object.entries(db.finance)) if (f.crm && db.users[email]) syncCrm(email);
  }
  let crmInterval = null;
  const crmFirst = setTimeout(() => {
    syncAllCrm();
    crmInterval = setInterval(syncAllCrm, crmSyncEveryMs);
    crmInterval.unref();
  }, crmFirstSyncMs);
  crmFirst.unref();

  function removeUser(email) {
    stopCrm(email);
    delete db.users[email];
    delete db.budgets[email];
    delete db.finance[email];
    db.crmKept = db.crmKept.filter((k) => k.email !== email);
    if (db.owner && db.owner.email === email) db.owner = null;
    endSessions(email);
    // A share still waiting for its link was never this account's: it stays
    // for the person it was meant for. The invites this account sent end.
    db.shares = db.shares.filter((sh) => sh.owner !== email && !(sh.member === email && !sh.pending));
    db.invites = db.invites.filter((i) => i.by !== email);
    fs.rmSync(receiptDir(email), { recursive: true, force: true });
    // The documents file is only a cache: last, and never a reason to fail.
    try {
      deleteFinance(email);
    } catch (err) {
      financeCache.delete(email);
      console.error(`Could not delete the business documents of ${email}; delete ${financeFile(email)} by hand (${err.code || err.message}).`);
    }
  }

  // Invites: { hash, email, by, at, expires }. One per sender and email; a
  // new link replaces the old one. `by` is an account's email, or 'admin'.
  function inviteLive(inv) {
    return typeof inv.hash === 'string' && typeof inv.expires === 'number' && inv.expires > Date.now();
  }
  function findInvite(token) {
    const t = typeof token === 'string' ? token : '';
    if (!INVITE_TOKEN_RE.test(t)) return null;
    const hash = sha256(t);
    return db.invites.find((i) => i.hash === hash && inviteLive(i)) || null;
  }
  const pendingShareFor = (inv) => db.shares.some((sh) => sh.pending && sh.owner === inv.by && sh.member === inv.email);
  // Makes a new link and returns { path, url, expiresAt, replaced }: the only
  // time the token is seen. url is only known when PUBLIC_ORIGIN is set;
  // replaced says that this sender's earlier link for the email, still live
  // until now, stopped working.
  function addInvite(email, by) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + INVITE_MS;
    const replaced = db.invites.some((i) => i.email === email && i.by === by && inviteLive(i));
    db.invites = db.invites.filter((i) => !(i.email === email && i.by === by));
    // Over the sender's cap: their expired links go first, then their oldest.
    const mine = db.invites.filter((i) => i.by === by);
    if (mine.length >= INVITES_PER_SENDER) {
      const order = [...mine.filter((i) => !inviteLive(i)), ...mine.filter(inviteLive)];
      const drop = new Set(order.slice(0, mine.length - INVITES_PER_SENDER + 1));
      db.invites = db.invites.filter((i) => !drop.has(i));
    }
    db.invites.push({ hash: sha256(token), email, by, at: new Date().toISOString(), expires });
    const linkPath = `/?invite=${token}`;
    return { path: linkPath, url: ownOrigin ? ownOrigin + linkPath : null, expiresAt: new Date(expires).toISOString(), replaced };
  }
  // Using a link: the sender's shares that wait for this email are attached,
  // and the link is gone.
  function acceptInvite(inv) {
    const attached = db.shares.filter((sh) => sh.pending && sh.owner === inv.by && sh.member === inv.email);
    for (const sh of attached) delete sh.pending;
    db.invites = db.invites.filter((i) => i !== inv);
    // Open tabs of both see it (the owner's share list stops saying "waiting").
    if (attached.length) for (const who of [inv.email, inv.by]) notify(who, 'shared', { shareId: attached[0].id });
    return attached;
  }

  function startSession(req, email) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.sessions[sha256(token)] = { email, expires: Date.now() + SESSION_MS };
    return sessionCookie(token, SESSION_MS / 1000, req);
  }

  function credentials(body) {
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Enter a valid email address.');
    return { email, password };
  }

  async function api(req, res, pathname) {
    if (req.method === 'POST' && pathname === '/api/register') {
      // Every attempt counts against the address, so accounts cannot be
      // created (or probed) in bulk.
      const ipKeys = limitKeys(req);
      checkLimit(ipKeys);
      recordFailure(ipKeys);
      const body = await readJson(req);
      const { email, password } = credentials(body);
      if (password.length < 8 || password.length > 200) {
        throw new HttpError(400, 'Password must be 8 to 200 characters.');
      }
      const first = Object.keys(db.users).length === 0;
      if (!first && db.registration === 'closed') throw new HttpError(403, 'New accounts are switched off on this Envelo.');
      // An invite link: valid, and for this very email. Knowing an invited
      // address is not enough, whatever the sign-up mode.
      const given = body?.invite !== undefined && body?.invite !== null && body?.invite !== '';
      const found = given ? findInvite(body.invite) : null;
      if (given && !found) throw new HttpError(403, INVITE_GONE);
      // With open sign-up a link for another email is just not used, so the
      // tab it was opened in can still register any address (the link stays
      // for its own email). Otherwise the link is the way in: it says whose it is.
      if (found && found.email !== email && !first && db.registration !== 'open') throw new HttpError(403, INVITE_OTHER);
      const inv = found && found.email === email ? found : null;
      if (!first && db.registration === 'invite' && !inv) {
        throw new HttpError(403, 'Signing up here needs an invite link. Ask the owner of this Envelo to send you one.');
      }
      if (db.users[email]) throw new HttpError(409, 'This email cannot be used. If it is yours, sign in instead.');
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      // Two sign-ups for one email at once: the second must not replace the first.
      if (db.users[email]) throw new HttpError(409, 'This email cannot be used. If it is yours, sign in instead.');
      // The link was cancelled (or its share stopped) while the password was hashed.
      if (inv && !db.invites.includes(inv)) throw new HttpError(403, INVITE_GONE);
      db.users[email] = { email, salt, hash, kdf: { ...KDF }, createdAt: new Date().toISOString() };
      if (db.owner === undefined) db.owner = accountIn(db, email); // the first account (CO-12)
      if (inv) acceptInvite(inv);
      // Plain invites for this email are done with. Links that carry a share
      // stay: the share waits for its link (signing in through it attaches it).
      db.invites = db.invites.filter((i) => i.email !== email || pendingShareFor(i));
      // A documents file an earlier account with this email left behind
      // (it never shows here anyway: it carries the old owner stamp).
      try { deleteFinance(email); } catch { /* best effort */ }
      const cookie = startSession(req, email);
      persist();
      return sendJson(res, 201, { user: userOut(db.users[email]) }, { 'Set-Cookie': cookie });
    }

    if (req.method === 'GET' && pathname === '/api/registration') {
      return sendJson(res, 200, { mode: Object.keys(db.users).length === 0 ? 'open' : db.registration });
    }

    if (req.method === 'POST' && pathname === '/api/login') {
      // An address over its limit is refused before its body is read.
      checkLimit(limitKeys(req));
      const body = await readJson(req);
      const { email, password } = credentials(body);
      const attempt = beginAttempt(limitKeys(req, email));
      try {
        const user = db.users[email];
        // Always hash, so unknown emails take as long as wrong passwords.
        if (!(await checkPassword(password, user))) {
          attempt.fail();
          throw new HttpError(401, 'Email or password is wrong.');
        }
        // After an admin reset, a new password must be chosen before going on.
        // Asked before the code, so the code is not used up by this round trip.
        if (user.mustChangePassword && !body.newPassword) {
          return sendJson(res, 403, { error: 'Choose a new password.', needNewPassword: true, needCode: !!user.totp && !body.code });
        }
        // Two-step sign-in: the password was right, now the code is needed.
        if (user.totp && !body.code) return sendJson(res, 401, { error: 'Enter the code from your authenticator app.', needCode: true });
        // The new password is checked and hashed before the code is used up:
        // a refusal there (too short, or "busy" with the hashing queue full)
        // leaves the code (a recovery code is used once) for the next try.
        const fresh = user.mustChangePassword ? await hashNewPassword(body.newPassword) : null;
        if (user.totp && !checkSecondFactor(user, body.code)) {
          attempt.fail();
          persist();
          return sendJson(res, 401, { error: 'That code is not right. Try the newest one.', needCode: true });
        }
        if (fresh) applyPassword(user, fresh);
        else if (!user.kdf) {
          // Upgrade an older, cheaper hash now that the password is known,
          // unless the password changed meanwhile (the salt says so). The
          // upgrade is optional: while Envelo is too busy to hash, or if the
          // hash fails, it waits for a later sign-in, and this sign-in (whose
          // two-step code is already used up) still goes through.
          const salt = user.salt;
          const hash = await hashPassword(password, salt).catch((err) => {
            if (!err.kdfBusy) console.error('Could not upgrade a password hash:', err.message);
            return null;
          });
          if (hash && user.salt === salt && !user.kdf) {
            user.hash = hash;
            user.kdf = { ...KDF };
          }
        }
        clearFailures(req, email);
        const cookie = startSession(req, email);
        persist();
        return sendJson(res, 200, { user: userOut(user) }, { 'Set-Cookie': cookie });
      } finally {
        attempt.release();
      }
    }

    if (req.method === 'POST' && pathname === '/api/logout') {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token) {
        const key = sha256(token);
        const sess = db.sessions[key];
        delete db.sessions[key];
        if (sess) closeStreams(sess.email, (r) => r.sessionKey === key);
        persist();
      }
      // The browser also drops anything it cached for this site.
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0, req), 'Clear-Site-Data': '"cache"' });
    }

    if (req.method === 'POST' && pathname === '/api/sessions/revoke') {
      const user = requireUser(req);
      endSessions(user.email, currentToken(req));
      persist();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/version') {
      return sendJson(res, 200, { version: VERSION });
    }

    // For the installer and monitoring: no sign-in, and nothing personal.
    // Everyone gets { ok, version }; when and how the data was saved and the
    // free disk only go to the machine itself (`envelo health`), told by the
    // socket's own address. X-Forwarded-For never counts (it could say
    // anything), and a request that a proxy on this machine forwards for
    // someone else is not local either.
    if (req.method === 'GET' && pathname === '/api/health') {
      const ip = canonicalIp(req.socket.remoteAddress);
      const forwarded = ['x-forwarded-for', 'forwarded', 'x-real-ip'].some((h) => req.headers[h] !== undefined);
      if (!LOOPBACK.has(ip) || forwarded) return sendJson(res, 200, { ok: true, version: VERSION });
      const newest = backupFiles()[0];
      let freeDiskBytes = null;
      if (typeof fs.statfsSync === 'function') {
        try {
          const st = fs.statfsSync(dataDir);
          freeDiskBytes = Number(st.bavail) * Number(st.bsize);
        } catch { /* not supported here */ }
      }
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        lastWriteAt,
        lastBackupAt: newest ? new Date(newest.mtimeMs).toISOString() : null,
        backupAgeHours: newest ? Math.round((Date.now() - newest.mtimeMs) / 36e3) / 100 : null,
        freeDiskBytes,
        notes: [...setupNotes(), crmLocalNote()].filter(Boolean),
      });
    }

    if (req.method === 'GET' && pathname === '/api/me') {
      const user = requireUser(req);
      return sendJson(res, 200, { user: userOut(user) });
    }

    if (req.method === 'GET' && pathname === '/api/budget') {
      const user = requireUser(req);
      const record = db.budgets[user.email] || null;
      return sendJson(res, 200, {
        budget: record ? record.budget : null,
        savedAt: record ? record.savedAt : null,
        revision: record ? record.revision || 0 : 0,
      });
    }

    if (req.method === 'PUT' && pathname === '/api/budget') {
      const user = requireUser(req);
      const budget = await readJson(req, MAX_BUDGET_BYTES);
      const problems = budgetProblems(budget);
      if (problems.length) throw new HttpError(400, `This budget has data Envelo cannot accept: ${problems.slice(0, 3).join('; ')}.`);
      // Optimistic locking: a save based on an older revision is refused, so
      // two devices cannot silently overwrite each other.
      const current = db.budgets[user.email];
      const currentRevision = current ? current.revision || 0 : 0;
      const ifMatch = req.headers['if-match'];
      if (ifMatch !== undefined && Number(ifMatch) !== currentRevision) {
        return sendJson(res, 409, {
          error: 'Your budget was changed on another device.',
          budget: current ? current.budget : null,
          savedAt: current ? current.savedAt : null,
          revision: currentRevision,
        });
      }
      const savedAt = new Date().toISOString();
      const revision = currentRevision + 1;
      db.budgets[user.email] = { budget, savedAt, revision };
      persist();
      announceBudget(user.email, revision, req.headers['x-client-id']);
      setImmediate(() => cleanReceipts(user.email, budget));
      return sendJson(res, 200, { savedAt, revision });
    }

    // CRM connection settings. The token is write-only.
    if (pathname === '/api/crm') {
      const user = requireUser(req);
      if (req.method === 'GET') return sendJson(res, 200, crmStatus(user.email));
      if (req.method === 'PUT') {
        const body = await readJson(req);
        const url = crmUrl(body?.url);
        const token = typeof body?.token === 'string' ? body.token.trim() : '';
        if (!token || token.length > CRM_MAX_TOKEN || !/^[\x21-\x7e]+$/.test(token)) {
          throw new HttpError(400, `The CRM token must be 1 to ${CRM_MAX_TOKEN} characters, without spaces.`);
        }
        // An address on the server's own network, for an account that may not use one (CO-12):
        // refused here (a name by where it leads now) and again on every sync.
        if (!crmLocalOk(user.email) && (crmHostIsLocal(url) || await crmNameIsLocal(url, crmLookup))) throw new HttpError(403, CRM_LOCAL_REFUSED);
        const old = db.finance[user.email];
        // A sync for the old connection stops here.
        stopCrm(user.email);
        // The CRM the documents came from: the one connected, else (after a
        // Disconnect that kept them) the one the documents file names.
        const previous = (old && old.crm && old.crm.url) || loadFinance(user.email).url;
        if (previous !== url) {
          // Another CRM: the documents, health, last sync and notes of the
          // old one are not this one's, and it is read from its beginning.
          // The file first: if it stays, nothing else changes either.
          try {
            deleteFinance(user.email);
          } catch (err) {
            console.error(`Could not delete the business documents of ${user.email}:`, err.code || err.message);
            throw new HttpError(503, 'Envelo could not delete the previous CRM\'s documents from its disk. Nothing was changed; try again shortly.');
          }
        }
        const f = financeFor(user.email);
        if (previous !== url) {
          f.lastSyncAt = null;
          f.lastHealth = null;
          f.healthAt = null;
          f.healthError = null;
          clearSkipNotes(f);
        }
        // A new token for the same CRM keeps all that: the documents are
        // the same, and so are the ones still missing.
        // lanChecked: saved by a version that checks who may use the server's own network (CO-12).
        f.crm = { url, token: store.sealText(key, token, crmContext(user.email)), lanChecked: true };
        f.lastError = null;
        persist();
        return sendJson(res, 200, crmStatus(user.email));
      }
      if (req.method === 'DELETE') {
        const purge = new URL(req.url, 'http://localhost').searchParams.get('purge') === '1';
        stopCrm(user.email);
        if (purge) {
          // The file first: if it stays, nothing else changes either.
          try {
            deleteFinance(user.email);
          } catch (err) {
            console.error(`Could not delete the business documents of ${user.email}:`, err.code || err.message);
            throw new HttpError(503, 'Envelo could not delete the documents from its disk. Nothing was changed; try again shortly.');
          }
          delete db.finance[user.email];
        } else if (db.finance[user.email]) {
          // The documents stay; the sync's notes end with the connection.
          delete db.finance[user.email].crm;
          db.finance[user.email].lastError = null;
          clearSkipNotes(db.finance[user.email]);
        }
        persist();
        return sendJson(res, 200, crmStatus(user.email));
      }
    }

    // Sync now. A long first sync answers 202 { running: true } after
    // crmSyncWaitMs and goes on; GET /api/crm says when it is done.
    if (req.method === 'POST' && pathname === '/api/crm/sync') {
      const user = requireUser(req);
      if (!crmStatus(user.email).configured) throw new HttpError(400, 'Connect the CRM first.');
      const gen = genOf(user.email);
      let timer;
      const finished = await Promise.race([
        syncCrm(user.email).then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), crmSyncWaitMs); timer.unref(); }),
      ]);
      clearTimeout(timer);
      // Changed or disconnected meanwhile: that run stopped, storing nothing.
      if (genOf(user.email) !== gen) throw new HttpError(409, 'The connection changed during the sync. Press Sync now again.');
      if (!finished) return sendJson(res, 202, { ...crmStatus(user.email), running: true });
      return sendJson(res, 200, crmStatus(user.email));
    }

    // Business documents, by date, for the Company page to work from.
    if (req.method === 'GET' && pathname === '/api/finance') {
      const user = requireUser(req);
      return sendJson(res, 200, { documents: Object.values(loadFinance(user.email).documents).sort(byDate) });
    }

    if (req.method === 'POST' && pathname === '/api/password') {
      const user = requireUser(req);
      const body = await readJson(req);
      await confirmPassword(req, user, body?.current, 'Your current password is not right.');
      await setPassword(user, body?.next);
      // Other devices must sign in again with the new password.
      endSessions(user.email, currentToken(req));
      persist();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/account/delete') {
      const user = requireUser(req);
      const body = await readJson(req);
      await confirmPassword(req, user, body?.password);
      removeUser(user.email);
      persist();
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0, req), 'Clear-Site-Data': '"cache"' });
    }

    if (req.method === 'POST' && pathname === '/api/2fa/setup') {
      const user = requireUser(req);
      const body = await readJson(req);
      if (user.totp) throw new HttpError(409, 'Two-step sign-in is already on.');
      // A stolen session alone must not be enough to change how you sign in.
      await confirmPassword(req, user, body?.password);
      user.totpPending = totp.newSecret();
      persist();
      return sendJson(res, 200, { secret: user.totpPending, uri: totp.otpauthUri(user.totpPending, user.email) });
    }

    if (req.method === 'POST' && pathname === '/api/2fa/enable') {
      const user = requireUser(req);
      const body = await readJson(req);
      if (!user.totpPending) throw new HttpError(400, 'Start the setup again.');
      const step = totp.verify(user.totpPending, body?.code);
      if (step < 0) throw new HttpError(400, 'That code is not right. Check the time on your phone and try the newest code.');
      user.totp = user.totpPending;
      user.totpLastStep = step;
      delete user.totpPending;
      const codes = newRecoveryCodes(user);
      // Anyone else signed in must now go through the second step too.
      endSessions(user.email, currentToken(req));
      persist();
      return sendJson(res, 200, { recoveryCodes: codes, user: userOut(user) });
    }

    if (req.method === 'POST' && pathname === '/api/2fa/disable') {
      const user = requireUser(req);
      const body = await readJson(req);
      await confirmPassword(req, user, body?.password);
      delete user.totp;
      delete user.totpLastStep;
      delete user.recovery;
      delete user.recoverySalt;
      endSessions(user.email, currentToken(req));
      persist();
      return sendJson(res, 200, { user: userOut(user) });
    }

    if (req.method === 'POST' && pathname === '/api/2fa/recovery') {
      const user = requireUser(req);
      const body = await readJson(req);
      if (!user.totp) throw new HttpError(400, 'Two-step sign-in is off.');
      await confirmPassword(req, user, body?.password);
      const codes = newRecoveryCodes(user);
      persist();
      return sendJson(res, 200, { recoveryCodes: codes, user: userOut(user) });
    }

    // Receipts: stored encrypted, one folder per user.
    if (req.method === 'POST' && pathname === '/api/receipts') {
      const user = requireUser(req);
      const type = String(req.headers['content-type'] || '').split(';')[0].trim();
      if (!RECEIPT_TYPES[type]) throw new HttpError(415, 'Attachments must be a photo (WebP, JPEG or PNG) or a PDF.');
      const isPdf = type === 'application/pdf';
      const bytes = await readRaw(req, isPdf ? MAX_PDF_BYTES : MAX_RECEIPT_BYTES);
      if (!bytes.length) throw new HttpError(400, 'The file is empty.');
      if (isPdf && bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(415, 'That file is not a PDF.');
      if (receiptBytes(user.email) + bytes.length > receiptQuotaMb * 1024 * 1024) {
        throw new HttpError(413, `Your attachments use all the space allowed (${receiptQuotaMb} MB). Remove some old ones first.`);
      }
      const id = crypto.randomUUID();
      const dir = receiptDir(user.email);
      const payload = Buffer.concat([Buffer.from(`${type}\n`), bytes]);
      // Whole or not at all (writeAtomic: a .tmp file, renamed when complete
      // and removed if not), so a full disk never leaves half a receipt.
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeAtomic(path.join(dir, `${id}.bin`), store.encrypt(key, payload, `envelo:receipt:${path.basename(dir)}:${id}`));
      } catch (err) {
        console.error('Could not save an attachment:', err.message);
        throw new HttpError(503, 'Envelo could not save the attachment to its disk (is it full?). Try again shortly.');
      }
      return sendJson(res, 201, { id });
    }

    const receiptMatch = pathname.match(/^\/api\/receipts\/([0-9a-f-]{36})$/);
    if (receiptMatch) {
      const user = requireUser(req);
      const file = path.join(receiptDir(user.email), `${receiptMatch[1]}.bin`);
      if (!fs.existsSync(file)) throw new HttpError(404, 'Receipt not found.');
      if (req.method === 'DELETE') {
        fs.rmSync(file, { force: true });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'GET') {
        const plain = store.decrypt(key, fs.readFileSync(file), { context: `envelo:receipt:${path.basename(path.dirname(file))}:${receiptMatch[1]}` });
        const nl = plain.indexOf(10);
        const type = plain.subarray(0, nl).toString('utf8');
        const body = plain.subarray(nl + 1);
        const headers = {
          'Content-Type': RECEIPT_TYPES[type] ? type : 'application/octet-stream',
          'Content-Length': body.length,
          'Cache-Control': 'private, max-age=86400',
          ...SECURITY_HEADERS,
        };
        if (type === 'application/pdf') {
          // The page policy (object-src 'none') would stop the browser's PDF
          // viewer. A PDF opens on its own, outside the app, so it goes without.
          delete headers['Content-Security-Policy'];
          headers['Content-Disposition'] = 'inline; filename="attachment.pdf"';
        }
        res.writeHead(200, headers);
        return res.end(body);
      }
    }

    // Admin commands from the `envelo` tool on the server itself.
    if (req.method === 'POST' && pathname.startsWith('/api/admin/')) {
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const given = Buffer.from(String(req.headers['x-admin-token'] || ''));
      const want = Buffer.from(adminToken);
      if (!local || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        throw new HttpError(403, 'Not allowed.');
      }
      const body = await readJson(req);
      if (pathname === '/api/admin/users') {
        return sendJson(res, 200, {
          users: Object.values(db.users).map((u) => ({ email: u.email, createdAt: u.createdAt, twofa: !!u.totp })),
          invites: [...new Set(db.invites.filter((i) => inviteLive(i) && !db.users[i.email]).map((i) => i.email))], registration: db.registration,
        });
      }
      if (pathname === '/api/admin/registration') {
        const mode = String(body?.mode || '');
        if (!['open', 'invite', 'closed'].includes(mode)) throw new HttpError(400, 'Use open, invite or closed.');
        db.registration = mode;
        persist();
        return sendJson(res, 200, { registration: mode });
      }
      if (pathname === '/api/admin/invite') {
        const email = String(body?.email || '').trim().toLowerCase();
        if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Give an email address.');
        if (db.users[email]) throw new HttpError(409, `${email} already has an account.`);
        const link = addInvite(email, 'admin');
        persist();
        return sendJson(res, 200, { email, ...link });
      }
      const email = String(body?.email || '').trim().toLowerCase();
      const user = db.users[email];
      if (!user) throw new HttpError(404, `No account for ${email}.`);
      if (pathname === '/api/admin/reset-password') {
        const temp = crypto.randomBytes(9).toString('base64url');
        await setPassword(user, temp);
        user.mustChangePassword = true;
        endSessions(email);
        persist();
        return sendJson(res, 200, { email, temporaryPassword: temp });
      }
      if (pathname === '/api/admin/unlock') {
        unlockAccount(email);
        return sendJson(res, 200, { email });
      }
      if (pathname === '/api/admin/reset-2fa') {
        delete user.totp;
        delete user.totpLastStep;
        delete user.recovery;
        delete user.recoverySalt;
        delete user.totpPending;
        persist();
        return sendJson(res, 200, { email });
      }
      if (pathname === '/api/admin/delete-user') {
        removeUser(email);
        persist();
        return sendJson(res, 200, { email });
      }
      throw new HttpError(404, 'Unknown command.');
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      const user = requireUser(req);
      const mine = streams.get(user.email);
      let total = 0;
      for (const set of streams.values()) total += set.size;
      const streamHeaders = {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...SECURITY_HEADERS,
      };
      // Too many tabs: this one is asked to come back later, which the
      // browser does by itself (an error would stop it reconnecting).
      if ((mine && mine.size >= STREAMS_PER_USER) || total >= STREAMS_TOTAL) {
        res.writeHead(200, streamHeaders);
        return res.end(`retry: ${STREAM_BUSY_RETRY_MS}\n\n`);
      }
      res.sessionKey = currentToken(req);
      res.streamEmail = user.email;
      res.writeHead(200, streamHeaders);
      res.write('retry: 3000\n\n');
      if (!streams.has(user.email)) streams.set(user.email, new Set());
      streams.get(user.email).add(res);
      const drop = () => dropStream(user.email, res);
      res.on('close', drop);
      res.on('finish', drop);
      res.on('error', drop);
      req.on('close', drop);
      return undefined;
    }

    // Invites: one-time links that let one email create an account (while
    // sign-up is invite-only) and take up the shares their sender made for it.
    if (req.method === 'GET' && pathname === '/api/invites') {
      const user = requireUser(req);
      const mine = db.invites.filter((i) => i.by === user.email);
      return sendJson(res, 200, {
        mode: db.registration,
        invites: mine.map((i) => i.email),
        items: mine.map((i) => ({
          email: i.email,
          status: inviteLive(i) ? 'waiting' : 'expired',
          expiresAt: inviteLive(i) ? new Date(i.expires).toISOString() : null,
          sharing: pendingShareFor(i),
        })),
      });
    }
    if (req.method === 'POST' && pathname === '/api/invites') {
      const user = requireUser(req);
      const body = await readJson(req);
      const email = String(body?.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Enter an email address.');
      // A link is made whether or not the email has an account: a share that
      // waits for it is attached by signing in through the link.
      const link = addInvite(email, user.email);
      persist();
      return sendJson(res, 200, { email, ...link });
    }
    // What a link is for, so the sign-up page can say so (no sign-in: the
    // token itself is the proof).
    if (req.method === 'POST' && pathname === '/api/invites/check') {
      const body = await readJson(req);
      const inv = findInvite(body?.invite);
      if (!inv) throw new HttpError(403, INVITE_GONE);
      return sendJson(res, 200, {
        email: inv.email, from: inv.by === 'admin' ? null : inv.by, sharing: pendingShareFor(inv), expiresAt: new Date(inv.expires).toISOString(),
      });
    }
    // Signed in to the invited email: the link attaches what was shared.
    if (req.method === 'POST' && pathname === '/api/invites/accept') {
      const user = requireUser(req);
      const body = await readJson(req);
      const inv = findInvite(body?.invite);
      if (!inv) throw new HttpError(403, INVITE_GONE);
      if (inv.email !== user.email) throw new HttpError(403, 'This invite link is for a different email address. Sign in with the address it was sent to.');
      const attached = acceptInvite(inv);
      persist();
      return sendJson(res, 200, { ok: true, from: inv.by === 'admin' ? null : inv.by, shares: attached.map(shareOut) });
    }
    const inviteMatch = pathname.match(/^\/api\/invites\/(.+)$/);
    if (inviteMatch && req.method === 'DELETE') {
      const user = requireUser(req);
      let email;
      try {
        email = decodeURIComponent(inviteMatch[1]).toLowerCase();
      } catch {
        throw new HttpError(400, 'Not an email address.');
      }
      db.invites = db.invites.filter((i) => !(i.email === email && i.by === user.email));
      persist();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/shares') {
      const user = requireUser(req);
      return sendJson(res, 200, {
        outgoing: db.shares.filter((sh) => sh.owner === user.email).map(shareOut),
        incoming: db.shares.filter((sh) => sh.member === user.email && !sh.pending).map(shareOut),
      });
    }

    if (req.method === 'POST' && pathname === '/api/shares') {
      const user = requireUser(req);
      const body = await readJson(req);
      const member = String(body?.member || '').trim().toLowerCase();
      if (!EMAIL_RE.test(member) || member.length > 254) throw new HttpError(400, 'Enter the email address of the person to share with.');
      if (member === user.email) throw new HttpError(400, 'You cannot share with yourself.');
      const role = SHARE_ROLES.includes(body?.role) ? body.role : 'view';
      const { budget } = ownerBudget(user.email);
      const envelopeIds = [...new Set(Array.isArray(body?.envelopeIds) ? body.envelopeIds : [])]
        .filter((id) => budget.envelopes.some((e) => e.id === id));
      if (!envelopeIds.length) throw new HttpError(400, 'Pick at least one envelope to share.');
      // One share per person: sharing again updates it.
      let sh = db.shares.find((x) => x.owner === user.email && x.member === member);
      let invite = null;
      if (sh) Object.assign(sh, { role, envelopeIds });
      else {
        sh = { id: crypto.randomUUID(), owner: user.email, member, role, envelopeIds, createdAt: new Date().toISOString() };
        // An email with an account sees the share at once. Otherwise the share
        // waits, and comes with a one-time link for the owner to send: only
        // registering (or signing in) through it attaches the share.
        if (!db.users[member]) {
          sh.pending = true;
          invite = addInvite(member, user.email);
        }
        db.shares.push(sh);
      }
      persist();
      if (!sh.pending) notify(member, 'shared', { shareId: sh.id });
      return sendJson(res, 200, invite ? { share: shareOut(sh), invite } : { share: shareOut(sh) });
    }

    const shareMatch = pathname.match(/^\/api\/shares\/([\w-]+)$/);
    if (shareMatch && req.method === 'DELETE') {
      const user = requireUser(req);
      const sh = shareById(shareMatch[1]);
      // The owner can stop sharing; the member can leave.
      if (!sh || (sh.owner !== user.email && !memberShare(sh.id, user.email))) throw new HttpError(404, 'Not found.');
      db.shares = db.shares.filter((x) => x !== sh);
      // The link that came with the share ends with it.
      db.invites = db.invites.filter((i) => !(i.by === sh.owner && i.email === sh.member));
      persist();
      if (!sh.pending) notify(sh.member, 'shared', { shareId: sh.id, removed: true });
      return sendJson(res, 200, { ok: true });
    }

    // Adding money to a shared envelope: the member put money into one of the
    // owner's accounts for that envelope (say, a transfer to the joint
    // account). It raises the envelope and the account, not Ready to Assign.
    const moneyMatch = pathname.match(/^\/api\/shared\/([\w-]+)\/money$/);
    if (moneyMatch && req.method === 'POST') {
      const user = requireUser(req);
      const sh = memberShare(moneyMatch[1], user.email);
      if (!sh) throw new HttpError(404, 'Not found.');
      if (sh.role !== 'edit') throw new HttpError(403, 'You can only view these envelopes.');
      // Read the request first, then the owner's latest budget, so a slow
      // request can never save an old copy over newer changes.
      const body = await readJson(req);
      const { budget } = ownerBudget(sh.owner);
      const amount = Number(body?.amount);
      if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_MEMBER_CENTS) throw new HttpError(400, 'Enter an amount to add.');
      if (!sh.envelopeIds.includes(body?.envelopeId) || !budget.envelopes.some((e) => e.id === body.envelopeId)) throw new HttpError(400, 'Pick one of the shared envelopes.');
      if (!budget.accounts.some((a) => a.id === body?.accountId && !a.offBudget)) throw new HttpError(400, 'Pick the account the money went into.');
      checkMemberDate(body?.date);
      budget.transactions.push({
        id: crypto.randomUUID(),
        date: body.date,
        payee: String(body.payee || `From ${user.email}`).slice(0, 80),
        note: String(body.note || '').slice(0, 140),
        amount,
        envelopeId: body.envelopeId,
        accountId: body.accountId,
        createdBy: user.email,
        contribution: true,
      });
      saveOwnerBudget(sh.owner, budget, req.headers['x-client-id']);
      return sendJson(res, 201, sharedView(sh));
    }

    const sharedMatch = pathname.match(/^\/api\/shared\/([\w-]+)(\/transactions(?:\/([\w:-]+))?)?$/);
    if (sharedMatch) {
      const user = requireUser(req);
      const sh = memberShare(sharedMatch[1], user.email);
      if (!sh) throw new HttpError(404, 'Not found.');
      if (req.method === 'GET' && !sharedMatch[2]) return sendJson(res, 200, sharedView(sh));
      if (sh.role !== 'edit') throw new HttpError(403, 'You can only view these envelopes.');
      const clientId = req.headers['x-client-id'];
      // As above: the request body first, then the owner's latest budget.
      const body = req.method === 'POST' ? await readJson(req) : null;
      const { budget } = ownerBudget(sh.owner);

      if (req.method === 'POST' && sharedMatch[2] && !sharedMatch[3]) {
        const amount = Number(body?.amount);
        if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_MEMBER_CENTS) throw new HttpError(400, 'Enter an amount.');
        checkMemberDate(body?.date);
        if (!sh.envelopeIds.includes(body?.envelopeId)) throw new HttpError(400, 'Pick one of the shared envelopes.');
        if (!budget.accounts.some((a) => a.id === body?.accountId && !a.offBudget)) throw new HttpError(400, 'Pick an account.');
        let tx;
        try {
          tx = Budget.addTransaction(budget, {
            kind: 'spend', date: body.date, payee: String(body.payee || '').slice(0, 80), note: String(body.note || '').slice(0, 140),
            amount, envelopeId: body.envelopeId, accountId: body.accountId,
          });
        } catch (err) {
          throw new HttpError(400, err instanceof Error && err.message.length < 120 ? err.message : 'That transaction could not be added.');
        }
        tx.createdBy = user.email;
        saveOwnerBudget(sh.owner, budget, clientId);
        return sendJson(res, 201, sharedView(sh));
      }

      if (req.method === 'DELETE' && sharedMatch[3]) {
        const tx = budget.transactions.find((t) => t.id === sharedMatch[3]);
        if (!tx || !sh.envelopeIds.includes(tx.envelopeId) || tx.createdBy !== user.email) {
          throw new HttpError(403, 'You can only delete spending you added.');
        }
        Budget.removeTransaction(budget, tx.id);
        saveOwnerBudget(sh.owner, budget, clientId);
        return sendJson(res, 200, sharedView(sh));
      }
      throw new HttpError(404, 'Not found.');
    }

    if (req.method === 'POST' && pathname === '/api/import/actual') {
      const user = requireUser(req);
      // A zip content type also keeps plain cross-site forms from posting here.
      if (!/application\/(zip|x-zip-compressed|octet-stream)/.test(String(req.headers['content-type'] || ''))) {
        throw new HttpError(415, 'Send the .zip file exported from Actual.');
      }
      // A place is taken before the upload is read: a busy server says so at
      // once instead of receiving up to 50 MB first.
      let slot;
      try { slot = reserveImportSlot(user.email); } catch (err) { throw new HttpError(err.status || 503, err.message, { Connection: 'close' }); }
      // A client that goes away (closed tab, lost line) stops its import.
      const gone = new AbortController();
      let handedOver = false;
      res.once('close', () => {
        if (!res.writableEnded) gone.abort();
        if (!handedOver) slot.release(); // an upload that never finished
      });
      let zip;
      try {
        zip = await readRaw(req, MAX_IMPORT_BYTES);
      } catch (err) {
        slot.release();
        throw err;
      }
      const current = db.budgets[user.email];
      let result;
      try {
        // Runs in a separate process with time and memory limits, so the
        // server keeps answering everyone else meanwhile.
        handedOver = true;
        result = await importActualZipJson(zip, {
          currency: current && current.budget ? current.budget.currency : 'EUR',
          tmpDir: path.join(dataDir, 'tmp'),
          slot,
          signal: gone.signal,
        });
      } catch (err) {
        if (err && err.code === 'ACTUAL_IMPORT_ABORTED') return; // nobody is listening
        // Messages written for people pass through; anything else (a database
        // or parser error) is logged and replaced, so internals do not leak.
        const friendly = err && err.constructor === Error && !err.code && err.message.length < 200;
        if (!friendly) console.error('Actual import failed:', err);
        throw new HttpError((err && err.status) || 400, friendly ? err.message : 'This file could not be read as an Actual export.');
      }
      // Not saved here: the app shows a summary and saves after the user confirms.
      // The result is already JSON; it is sent as is, not parsed and rewritten.
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': result.length,
        'Cache-Control': 'no-store',
        ...SECURITY_HEADERS,
      });
      return res.end(result);
    }

    throw new HttpError(404, 'Not found.');
  }

  const prints = new Map(); // relative path -> { mtime, hash }
  function fingerprint(rel) {
    const file = path.join(publicDir, rel);
    try {
      const { mtimeMs } = fs.statSync(file);
      const known = prints.get(rel);
      if (known && known.mtime === mtimeMs) return known.hash;
      const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
      prints.set(rel, { mtime: mtimeMs, hash });
      return hash;
    } catch {
      return VERSION;
    }
  }

  function serveStatic(req, res, pathname) {
    // The installable-app files live in src/ but must be served from the root
    // so the service worker can look after the whole app.
    const ROOT_FILES = { '/': '/index.html', '/manifest.webmanifest': '/src/manifest.webmanifest', '/sw.js': '/src/sw.js' };
    const requested = ROOT_FILES[pathname] || pathname;
    // Only the app is public: index.html and files under src/.
    if (requested !== '/index.html' && !requested.startsWith('/src/')) {
      res.writeHead(404, SECURITY_HEADERS).end('Not found');
      return;
    }
    const file = path.normalize(path.join(publicDir, requested));
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, SECURITY_HEADERS).end('Not found');
      return;
    }
    const type = CONTENT_TYPES[path.extname(file)] || 'application/octet-stream';
    if (requested === '/index.html') {
      // Every script and stylesheet link carries a fingerprint of the file, so
      // after an update no browser or proxy can keep serving an old copy next
      // to the new page. The page also says which version it belongs to.
      const html = fs.readFileSync(file, 'utf8')
        .replace(/(src|href)="(src\/[^"?]+\.(?:js|css))"/g, (m, attr, rel) => `${attr}="${rel}?v=${fingerprint(rel)}"`)
        .replace('<head>', `<head>\n  <meta name="envelo-version" content="${VERSION}">`);
      res.writeHead(200, { 'Content-Type': type, ...SECURITY_HEADERS, 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    const extra = pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {};
    res.writeHead(200, { 'Content-Type': type, ...SECURITY_HEADERS, 'Cache-Control': 'no-cache', ...extra });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  // ALLOWED_HOSTS set: a request for another host name is refused, and this
  // returns what to answer (null: the name is fine). A page on another site
  // whose name now points at this machine (DNS rebinding) sends its own name,
  // and to the browser its requests are "same-origin". Local names
  // (localHostName) and a missing Host always pass, so the machine's own
  // address and `envelo` itself still work. From a proxy in TRUST_PROXY's
  // list, a listed name in X-Forwarded-Host counts too (the last one: the
  // nearest proxy's); with TRUST_PROXY=1 anyone could send that header.
  const refusedHosts = new Set(); // logged once each (at most 20)
  function refusedHost(req) {
    if (!allowedNames || req.headers.host === undefined) return null;
    const passes = (value) => {
      const name = hostName(value);
      return name !== null && (allowedNames.has(name) || localHostName(name));
    };
    if (passes(req.headers.host)) return null;
    // The forwarded name must be listed itself (PUBLIC_ORIGIN's counts): a
    // local name, an IP or an empty value there proves nothing.
    const xfh = req.headers['x-forwarded-host'];
    const forwarded = trustedProxies && xfh !== undefined && viaTrustedProxy(req) ? String(xfh).split(',').pop() : null;
    if (forwarded !== null && allowedNames.has(hostName(forwarded))) return null;
    const asked = forwarded ?? req.headers.host;
    const shown = JSON.stringify(String(hostName(asked) ?? asked).trim().slice(0, 100));
    if (refusedHosts.size < 20 && !refusedHosts.has(shown)) {
      refusedHosts.add(shown);
      console.warn(`Refused a request for the host name ${shown}: it is not in ALLOWED_HOSTS (IP addresses, localhost and local names are always answered).`);
    }
    return `Envelo does not answer at the name ${shown}. Open it at its usual address, or at the server's IP address. (Whoever runs this Envelo can add the name to ALLOWED_HOSTS.)`;
  }
  // TRUST_PROXY=1 believes X-Forwarded-For from every connection. That is
  // only safe while nothing but a proxy on this machine can connect.
  function openTrustNote() {
    const addr = trustProxy === true && server.listening ? server.address() : null;
    if (!addr || typeof addr !== 'object' || LOOPBACK.has(canonicalIp(addr.address))) return null;
    const where = ['0.0.0.0', '::'].includes(addr.address) ? 'every address' : addr.address;
    return `TRUST_PROXY=1 believes X-Forwarded-For from every connection, and Envelo listens on ${where} (port ${addr.port}): any device that reaches that port directly can claim to be anyone and get past the sign-in limits. Set TRUST_PROXY=<the proxy's IP address> (in /etc/envelo/envelo.env, then systemctl restart envelo; see "The address for TRUST_PROXY" in the README).`;
  }
  // Advice about how this Envelo is set up, in the health details.
  function setupNotes() {
    const notes = [];
    if (!allowedNames) notes.push('ALLOWED_HOSTS is not set, so Envelo answers requests for any host name, also one that a site on the internet points at this machine (DNS rebinding). To refuse other names, set ALLOWED_HOSTS to the names people open Envelo at (ALLOWED_HOSTS=budget.example.com in /etc/envelo/envelo.env, then systemctl restart envelo); behind a proxy that rewrites Host, also add the name it passes on, or list the proxy in TRUST_PROXY. IP addresses, localhost and local names are always answered.');
    const trust = openTrustNote();
    if (trust) notes.push(trust);
    return notes;
  }

  // A request target the app cannot route ("//", "///", a bad port, a bad
  // percent-escape) gets a 400. A target starting with "//" is refused too:
  // the URL parser would read its first part as a host name. It takes "\"
  // for "/", so "/\x/" and "\\x" are refused alike.
  function routePath(req) {
    let pathname;
    try {
      if (/^[/\\]{2}/.test(String(req.url))) throw new Error('not a path');
      ({ pathname } = new URL(req.url, 'http://localhost'));
      decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'Bad request.');
    }
    return pathname;
  }

  async function handle(req, res) {
    try {
      const pathname = routePath(req);
      // Monitoring may ask for health by any name: it answers { ok, version }.
      const refused = req.method === 'GET' && pathname === '/api/health' ? null : refusedHost(req);
      if (refused && !pathname.startsWith('/api/')) {
        // A page opened at that name: a short text, not JSON.
        res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(refused), 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : refused);
      }
      if (refused) throw new HttpError(403, refused);
      if (pathname.startsWith('/api/')) {
        // Requests that change something must come from this site's own pages.
        // Browsers always send Origin on such requests; tools like the admin
        // CLI send none and authenticate otherwise.
        if (!['GET', 'HEAD'].includes(req.method)) {
          // Modern browsers say where a request comes from (Sec-Fetch-Site),
          // unaffected by a proxy that rewrites Host; older ones send Origin.
          const site = req.headers['sec-fetch-site'];
          if (site !== undefined) {
            if (site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'This request did not come from Envelo.');
          } else if (req.headers.origin !== undefined) {
            // PUBLIC_ORIGIN, when set, is the site's own address whatever Host
            // a proxy passes on.
            if (!ownOrigin || originOf(req.headers.origin) !== ownOrigin) {
              let host = '';
              try { host = new URL(req.headers.origin).host; } catch { /* not a URL */ }
              const expected = (viaTrustedProxy(req) && req.headers['x-forwarded-host']) || req.headers.host;
              if (!host || host !== expected) throw new HttpError(403, 'This request did not come from Envelo.');
            }
          }
        }
        if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
        req.envRes = res;
        await api(req, res, pathname);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, pathname);
      } else {
        res.writeHead(405, SECURITY_HEADERS).end('Method not allowed');
      }
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message }, err.headers);
      } else if (err instanceof URIError) {
        // A route that decodes part of the path met a bad percent-escape.
        sendJson(res, 400, { error: 'Bad request.' });
      } else {
        console.error(err);
        sendJson(res, 500, { error: 'Something went wrong on the server.' });
      }
    }
  }

  // The last line of defence: nothing one request does may stop the server
  // for everyone else (an unhandled rejection would end the process).
  const server = http.createServer((req, res) => {
    // Its first request came: from now on only Node's own timeouts apply (a
    // live-update stream stays quiet for long stretches).
    if (req.socket[WAITING_FIRST]) {
      req.socket[WAITING_FIRST] = false;
      req.socket.setTimeout(0);
    }
    handle(req, res).catch((err) => {
      console.error('Unexpected error while answering a request:', err);
      try {
        if (res.headersSent) res.destroy();
        else sendJson(res, 500, { error: 'Something went wrong on the server.' });
      } catch {
        res.destroy();
      }
    });
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  // Connection limits (MAX_CONNECTIONS above). A trusted proxy is counted
  // nowhere: it carries every visitor, and is itself bounded by its own
  // settings and STREAMS_TOTAL.
  const openPerAddress = new Map(); // address (IPv6: its /64) -> open connections
  let openCounted = 0;
  const notCapped = (ip) => (trustedProxies ? trustedProxies.has(ip) : trustProxy === true && LOOPBACK.has(ip));
  server.on('connection', (socket) => {
    // Closed (by Node's own timeout handling) if it stays silent this long
    // before its first request.
    socket[WAITING_FIRST] = true;
    socket.setTimeout(firstRequestMs);
    const raw = String(socket.remoteAddress || '');
    const ip = canonicalIp(raw) || raw.toLowerCase();
    if (notCapped(ip)) return;
    const address = rateAddress(ip);
    const open = openPerAddress.get(address) || 0;
    if (open >= MAX_CONNECTIONS_PER_ADDRESS || openCounted >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    openPerAddress.set(address, open + 1);
    openCounted += 1;
    socket.once('close', () => {
      openCounted -= 1;
      const left = openPerAddress.get(address) - 1;
      if (left > 0) openPerAddress.set(address, left);
      else openPerAddress.delete(address);
    });
  });

  server.on('listening', () => {
    const trust = openTrustNote();
    if (trust) console.warn(`Warning: ${trust}`);
    if (crmLocalNetworkBad) console.warn(`Warning: ${crmLocalNote()}`);
  });
  server.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(crmFirst);
    clearInterval(crmInterval);
    for (const email of [...crmRuns.keys()]) stopCrm(email);
  });
  return server;
}

if (require.main === module) {
  // A bad setting, or data that cannot be read, stops the server with its
  // message alone and exit code 1: a stack trace would only bury the message
  // in the journal. (An unexpected kind of error still shows its stack.)
  const stop = (message) => {
    console.error(`Envelo did not start: ${message}`);
    process.exit(1);
  };
  try {
    const root = path.join(__dirname, '..');
    const portText = String(process.env.PORT || '3000').trim();
    const port = Number(portText);
    if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw new Error(`PORT must be a port number from 1 to 65535 (got "${process.env.PORT}").`);
    const host = process.env.HOST || '0.0.0.0';
    const crmLocal = parseCrmLocalNetwork(process.env.CRM_LOCAL_NETWORK);
    const server = createApp({
      dataDir: process.env.DATA_DIR || path.join(root, 'data'),
      publicDir: root,
      secureCookies: process.env.SECURE_COOKIES === '1',
      keyFile: process.env.KEY_FILE || undefined,
      trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
      publicOrigin: process.env.PUBLIC_ORIGIN || null,
      allowedHosts: String(process.env.ALLOWED_HOSTS || '').split(',').map((x) => x.trim()).filter(Boolean),
      receiptQuotaMb: Number(process.env.RECEIPT_QUOTA_MB) > 0 ? Number(process.env.RECEIPT_QUOTA_MB) : 200,
      registration: ['open', 'invite', 'closed'].includes(process.env.REGISTRATION) ? process.env.REGISTRATION : 'invite',
      crmLocalNetwork: crmLocal.value,
      crmLocalNetworkBad: crmLocal.bad,
    });
    const cannotListen = (err) => stop(err.code === 'EADDRINUSE' ? `port ${port} is already in use (PORT=${port}): is Envelo, or another program, already running on it?`
      : err.code === 'EACCES' ? `no permission to listen on port ${port} (PORT=${port}): ports below 1024 need root or the CAP_NET_BIND_SERVICE capability.`
        : ['EADDRNOTAVAIL', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.code) ? `HOST=${host} is not an address of this machine (${err.code}).`
          : `cannot listen on ${host} port ${port} (HOST, PORT): ${err.message}`);
    server.once('error', cannotListen);
    server.listen(port, host, () => {
      server.off('error', cannotListen);
      console.log(`Envelo listening on http://${host}:${port}`);
    });
  } catch (err) {
    stop(err && err.constructor === Error ? err.message : (err && err.stack) || String(err));
  }
}

module.exports = { createApp, isBudget, parseTrustProxy, canonicalIp, crmStamp };
