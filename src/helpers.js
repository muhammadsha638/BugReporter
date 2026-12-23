'use strict';

const path = require('node:path');
const fs = require('node:fs');

const STATUSES = ['open', 'in_progress', 'in_review', 'resolved', 'closed'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const SEVERITIES = ['minor', 'moderate', 'major', 'blocker'];
const CATEGORIES = ['bug', 'ui', 'performance', 'security', 'api', 'database', 'feature', 'other'];

const STATUS_LABELS = {
  open: 'Open',
  in_progress: 'In Progress',
  in_review: 'In Review',
  resolved: 'Resolved',
  closed: 'Closed',
};

const PRIORITY_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

const SEVERITY_LABELS = {
  minor: 'Minor',
  moderate: 'Moderate',
  major: 'Major',
  blocker: 'Blocker',
};

const AVATAR_COLORS = [
  '#4f46e5', '#0891b2', '#059669', '#d97706',
  '#dc2626', '#7c3aed', '#db2777', '#2563eb',
];

const ALLOWED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.pdf', '.txt', '.log', '.csv', '.json', '.md', '.zip',
]);

const INLINE_SAFE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
]);

const EXT_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.md': 'text/plain',
  '.zip': 'application/zip',
};

const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');
const DATA_DIR = path.resolve(__dirname, '..', 'data');

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function pickAvatarColor(seedStr) {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function sanitizeOriginalFilename(name) {
  const base = path.basename(String(name || 'file')).replace(/[\r\n"]/g, '_');
  return base.slice(0, 180) || 'file';
}

function safeUnlinkUpload(storedName) {
  if (!storedName || typeof storedName !== 'string') return;
  const resolved = path.resolve(UPLOADS_DIR, path.basename(storedName));
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch (err) {
    console.warn(`Could not delete upload ${storedName}:`, err.message);
  }
}

function isPositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0;
}

function logActivity(db, { bugId, userId, action, field = null, oldValue = null, newValue = null, details = null }) {
  db.prepare(`
    INSERT INTO activity_logs (bug_id, user_id, action, field, old_value, new_value, details)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    bugId,
    userId,
    action,
    field,
    oldValue === undefined || oldValue === null ? null : String(oldValue),
    newValue === undefined || newValue === null ? null : String(newValue),
    details
  );
}

function csvCell(value) {
  const str = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

module.exports = {
  STATUSES,
  PRIORITIES,
  SEVERITIES,
  CATEGORIES,
  STATUS_LABELS,
  PRIORITY_LABELS,
  SEVERITY_LABELS,
  AVATAR_COLORS,
  ALLOWED_EXTENSIONS,
  INLINE_SAFE_MIMES,
  EXT_MIME_MAP,
  UPLOADS_DIR,
  DATA_DIR,
  ensureDir,
  parseCookies,
  isValidEmail,
  pickAvatarColor,
  sanitizeOriginalFilename,
  safeUnlinkUpload,
  isPositiveInt,
  logActivity,
  csvCell,
};
