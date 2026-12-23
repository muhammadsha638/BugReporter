'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const { requireAuth } = require('../auth');
const { withTransaction } = require('../db');
const {
  STATUSES,
  PRIORITIES,
  SEVERITIES,
  CATEGORIES,
  ALLOWED_EXTENSIONS,
  INLINE_SAFE_MIMES,
  EXT_MIME_MAP,
  UPLOADS_DIR,
  ensureDir,
  sanitizeOriginalFilename,
  safeUnlinkUpload,
  isPositiveInt,
  logActivity,
  csvCell,
} = require('../helpers');

const SORT_EXPRESSIONS = {
  created_desc: 'b.created_at DESC, b.id DESC',
  created_asc: 'b.created_at ASC, b.id ASC',
  updated_desc: 'b.updated_at DESC, b.id DESC',
  priority_desc: `CASE b.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END DESC, b.updated_at DESC`,
  priority_asc: `CASE b.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END ASC, b.updated_at DESC`,
  severity_desc: `CASE b.severity WHEN 'blocker' THEN 4 WHEN 'major' THEN 3 WHEN 'moderate' THEN 2 WHEN 'minor' THEN 1 ELSE 0 END DESC, b.updated_at DESC`,
  severity_asc: `CASE b.severity WHEN 'blocker' THEN 4 WHEN 'major' THEN 3 WHEN 'moderate' THEN 2 WHEN 'minor' THEN 1 ELSE 0 END ASC, b.updated_at DESC`,
  status_asc: `CASE b.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'in_review' THEN 3 WHEN 'resolved' THEN 4 WHEN 'closed' THEN 5 ELSE 6 END ASC, b.updated_at DESC`,
  title_asc: 'LOWER(b.title) ASC',
  title_desc: 'LOWER(b.title) DESC',
  due_asc: `CASE WHEN b.due_date IS NULL OR b.due_date = '' THEN 1 ELSE 0 END ASC, b.due_date ASC`,
};

function createUploadMiddleware() {
  ensureDir(UPLOADS_DIR);
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: 10 * 1024 * 1024, // 10 MB per file
      files: 5,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        const err = new Error(
          `File type "${ext || 'unknown'}" is not allowed. Allowed: ${Array.from(ALLOWED_EXTENSIONS).join(', ')}`
        );
        err.status = 400;
        return cb(err);
      }
      cb(null, true);
    },
  });
}

function buildBugFilters(query, currentUserId) {
  const clauses = [];
  const params = [];

  if (query.project_id && isPositiveInt(query.project_id)) {
    clauses.push('b.project_id = ?');
    params.push(Number(query.project_id));
  }
  if (query.search && typeof query.search === 'string' && query.search.trim()) {
    const term = `%${query.search.trim()}%`;
    clauses.push('(b.bug_key LIKE ? OR b.title LIKE ? OR b.description LIKE ? OR b.environment LIKE ?)');
    params.push(term, term, term, term);
  }
  if (query.status && STATUSES.includes(query.status)) {
    clauses.push('b.status = ?');
    params.push(query.status);
  }
  if (query.priority && PRIORITIES.includes(query.priority)) {
    clauses.push('b.priority = ?');
    params.push(query.priority);
  }
  if (query.severity && SEVERITIES.includes(query.severity)) {
    clauses.push('b.severity = ?');
    params.push(query.severity);
  }
  if (query.category && CATEGORIES.includes(query.category)) {
    clauses.push('b.category = ?');
    params.push(query.category);
  }
  if (query.assignee === 'unassigned') {
    clauses.push('b.assignee_id IS NULL');
  } else if (query.assignee === 'me') {
    clauses.push('b.assignee_id = ?');
    params.push(currentUserId);
  } else if (query.assignee && isPositiveInt(query.assignee)) {
    clauses.push('b.assignee_id = ?');
    params.push(Number(query.assignee));
  }
  if (query.reporter === 'me') {
    clauses.push('b.reporter_id = ?');
    params.push(currentUserId);
  } else if (query.reporter && isPositiveInt(query.reporter)) {
    clauses.push('b.reporter_id = ?');
    params.push(Number(query.reporter));
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function generateNextBugKey(db, projectKey = 'BUG') {
  const prefix = /^[A-Z0-9]{2,10}$/.test(projectKey) ? projectKey : 'BUG';
  const row = db.prepare(`
    SELECT COALESCE(MAX(CAST(SUBSTR(bug_key, ?) AS INTEGER)), 100) AS max_num
    FROM bugs
    WHERE bug_key LIKE ?
  `).get(prefix.length + 2, `${prefix}-%`);
  return `${prefix}-${(row?.max_num || 100) + 1}`;
}

function fetchBugById(db, bugId) {
  return db.prepare(`
    SELECT
      b.*,
      p.name AS project_name, p.project_key AS project_key, p.color AS project_color,
      r.name AS reporter_name, r.email AS reporter_email, r.avatar_color AS reporter_color,
      a.name AS assignee_name, a.email AS assignee_email, a.avatar_color AS assignee_color,
      (SELECT COUNT(*) FROM comments c WHERE c.bug_id = b.id) AS comment_count,
      (SELECT COUNT(*) FROM attachments att WHERE att.bug_id = b.id) AS attachment_count
    FROM bugs b
    LEFT JOIN projects p ON p.id = b.project_id
    JOIN users r ON r.id = b.reporter_id
    LEFT JOIN users a ON a.id = b.assignee_id
    WHERE b.id = ?
  `).get(bugId);
}

function createBugsRouter(db) {
  const router = express.Router();
  const upload = createUploadMiddleware();

  // Export filtered bugs as CSV (must be before /:id)
  router.get('/bugs/export.csv', requireAuth(db), (req, res) => {
    const { whereSql, params } = buildBugFilters(req.query, req.user.id);
    const sortKey = SORT_EXPRESSIONS[req.query.sort] ? req.query.sort : 'updated_desc';
    const orderSql = SORT_EXPRESSIONS[sortKey];

    const rows = db.prepare(`
      SELECT
        b.bug_key, b.title, b.status, b.priority, b.severity, b.category,
        r.name AS reporter_name,
        COALESCE(a.name, '') AS assignee_name,
        COALESCE(b.environment, '') AS environment,
        COALESCE(b.due_date, '') AS due_date,
        b.created_at, b.updated_at,
        b.description
      FROM bugs b
      JOIN users r ON r.id = b.reporter_id
      LEFT JOIN users a ON a.id = b.assignee_id
      ${whereSql}
      ORDER BY ${orderSql}
    `).all(...params);

    const header = [
      'Key', 'Title', 'Status', 'Priority', 'Severity', 'Category',
      'Reporter', 'Assignee', 'Environment', 'Due Date', 'Created At', 'Updated At', 'Description',
    ].join(',');

    const lines = rows.map((row) => [
      csvCell(row.bug_key),
      csvCell(row.title),
      csvCell(row.status),
      csvCell(row.priority),
      csvCell(row.severity),
      csvCell(row.category),
      csvCell(row.reporter_name),
      csvCell(row.assignee_name),
      csvCell(row.environment),
      csvCell(row.due_date),
      csvCell(row.created_at),
      csvCell(row.updated_at),
      csvCell(row.description),
    ].join(','));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bugreporter-export.csv"');
    res.send([header, ...lines].join('\r\n'));
  });

  // List bugs with search, filters, sorting, pagination
  router.get('/bugs', requireAuth(db), (req, res) => {
    const { whereSql, params } = buildBugFilters(req.query, req.user.id);
    const sortKey = SORT_EXPRESSIONS[req.query.sort] ? req.query.sort : 'updated_desc';
    const orderSql = SORT_EXPRESSIONS[sortKey];

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;

    const total = db.prepare(`SELECT COUNT(*) AS count FROM bugs b ${whereSql}`).get(...params).count;

    const bugs = db.prepare(`
      SELECT
        b.*,
        r.name AS reporter_name, r.avatar_color AS reporter_color,
        a.name AS assignee_name, a.avatar_color AS assignee_color,
        (SELECT COUNT(*) FROM comments c WHERE c.bug_id = b.id) AS comment_count,
        (SELECT COUNT(*) FROM attachments att WHERE att.bug_id = b.id) AS attachment_count
      FROM bugs b
      JOIN users r ON r.id = b.reporter_id
      LEFT JOIN users a ON a.id = b.assignee_id
      ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    res.json({
      bugs,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  });

  // Create a bug
  router.post('/bugs', requireAuth(db), (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const steps = typeof req.body?.steps_to_reproduce === 'string' ? req.body.steps_to_reproduce.trim() : '';
    const expected = typeof req.body?.expected_behavior === 'string' ? req.body.expected_behavior.trim() : '';
    const actual = typeof req.body?.actual_behavior === 'string' ? req.body.actual_behavior.trim() : '';
    const environment = typeof req.body?.environment === 'string' ? req.body.environment.trim() : '';

    const status = STATUSES.includes(req.body?.status) ? req.body.status : 'open';
    const priority = PRIORITIES.includes(req.body?.priority) ? req.body.priority : 'medium';
    const severity = SEVERITIES.includes(req.body?.severity) ? req.body.severity : 'moderate';
    const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'bug';

    if (title.length < 3 || title.length > 180) {
      return res.status(400).json({ error: 'Title must be between 3 and 180 characters.' });
    }
    if (description.length < 3 || description.length > 10000) {
      return res.status(400).json({ error: 'Description must be between 3 and 10,000 characters.' });
    }

    let assigneeId = null;
    if (req.body?.assignee_id !== undefined && req.body?.assignee_id !== null && req.body?.assignee_id !== '') {
      if (!isPositiveInt(req.body.assignee_id)) {
        return res.status(400).json({ error: 'Invalid assignee ID.' });
      }
      const userExists = db.prepare(`SELECT id FROM users WHERE id = ?`).get(Number(req.body.assignee_id));
      if (!userExists) {
        return res.status(400).json({ error: 'Selected assignee does not exist.' });
      }
      assigneeId = Number(req.body.assignee_id);
    }

    let dueDate = null;
    if (typeof req.body?.due_date === 'string' && req.body.due_date.trim()) {
      const d = req.body.due_date.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        return res.status(400).json({ error: 'Due date must be in YYYY-MM-DD format.' });
      }
      dueDate = d;
    }

    let project = null;
    if (req.body?.project_id !== undefined && req.body?.project_id !== null && req.body?.project_id !== '') {
      if (!isPositiveInt(req.body.project_id)) {
        return res.status(400).json({ error: 'Invalid project ID.' });
      }
      project = db.prepare(`SELECT id, project_key FROM projects WHERE id = ?`).get(Number(req.body.project_id));
      if (!project) {
        return res.status(400).json({ error: 'Selected project does not exist.' });
      }
    } else {
      project = db.prepare(`SELECT id, project_key FROM projects ORDER BY id ASC LIMIT 1`).get();
    }

    const nowIso = new Date().toISOString();
    const resolvedAt = status === 'resolved' || status === 'closed' ? nowIso : null;

    const bugId = withTransaction(db, () => {
      const bugKey = generateNextBugKey(db, project ? project.project_key : 'BUG');
      const result = db.prepare(`
        INSERT INTO bugs (
          project_id, bug_key, title, description, steps_to_reproduce, expected_behavior, actual_behavior,
          environment, status, priority, severity, category, reporter_id, assignee_id,
          due_date, created_at, updated_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        project ? project.id : null,
        bugKey, title, description, steps, expected, actual,
        environment, status, priority, severity, category, req.user.id, assigneeId,
        dueDate, nowIso, nowIso, resolvedAt
      );

      const newId = Number(result.lastInsertRowid);
      logActivity(db, {
        bugId: newId,
        userId: req.user.id,
        action: 'created',
        newValue: bugKey,
        details: `Created ${bugKey}`,
      });
      return newId;
    });

    const bug = fetchBugById(db, bugId);
    res.status(201).json({ bug });
  });

  // Get single bug with comments, attachments, and activity log
  router.get('/bugs/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid bug ID.' });
    }
    const bugId = Number(req.params.id);
    const bug = fetchBugById(db, bugId);
    if (!bug) {
      return res.status(404).json({ error: 'Bug not found.' });
    }

    const comments = db.prepare(`
      SELECT
        c.id, c.bug_id, c.user_id, c.body, c.created_at, c.updated_at,
        u.name AS user_name, u.avatar_color AS user_color, u.role AS user_role
      FROM comments c
      JOIN users u ON u.id = c.user_id
      WHERE c.bug_id = ?
      ORDER BY c.created_at ASC
    `).all(bugId);

    const attachments = db.prepare(`
      SELECT
        a.id, a.bug_id, a.user_id, a.original_name, a.mime_type, a.size_bytes, a.created_at,
        u.name AS user_name
      FROM attachments a
      JOIN users u ON u.id = a.user_id
      WHERE a.bug_id = ?
      ORDER BY a.created_at DESC
    `).all(bugId);

    const activity = db.prepare(`
      SELECT
        al.id, al.bug_id, al.user_id, al.action, al.field, al.old_value, al.new_value, al.details, al.created_at,
        u.name AS user_name, u.avatar_color AS user_color
      FROM activity_logs al
      JOIN users u ON u.id = al.user_id
      WHERE al.bug_id = ?
      ORDER BY al.created_at DESC
    `).all(bugId);

    res.json({ bug, comments, attachments, activity });
  });

  // Update bug fields with full activity logging
  router.patch('/bugs/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid bug ID.' });
    }
    const bugId = Number(req.params.id);
    const existing = fetchBugById(db, bugId);
    if (!existing) {
      return res.status(404).json({ error: 'Bug not found.' });
    }

    const updates = {};
    const changes = [];

    const setField = (col, newVal, label = col, oldDisplay = existing[col], newDisplay = newVal) => {
      const prevNorm = existing[col] === null || existing[col] === undefined ? '' : String(existing[col]);
      const nextNorm = newVal === null || newVal === undefined ? '' : String(newVal);
      if (prevNorm !== nextNorm) {
        updates[col] = newVal;
        changes.push({ field: label, oldValue: oldDisplay, newValue: newDisplay });
      }
    };

    if ('title' in req.body) {
      const val = typeof req.body.title === 'string' ? req.body.title.trim() : '';
      if (val.length < 3 || val.length > 180) {
        return res.status(400).json({ error: 'Title must be between 3 and 180 characters.' });
      }
      setField('title', val, 'title');
    }
    if ('description' in req.body) {
      const val = typeof req.body.description === 'string' ? req.body.description.trim() : '';
      if (val.length < 3 || val.length > 10000) {
        return res.status(400).json({ error: 'Description must be between 3 and 10,000 characters.' });
      }
      if (val !== existing.description) {
        updates.description = val;
        changes.push({ field: 'description', oldValue: null, newValue: null, details: 'Updated description' });
      }
    }
    if ('steps_to_reproduce' in req.body) {
      const val = typeof req.body.steps_to_reproduce === 'string' ? req.body.steps_to_reproduce.trim() : '';
      if (val !== (existing.steps_to_reproduce || '')) {
        updates.steps_to_reproduce = val;
        changes.push({ field: 'steps_to_reproduce', oldValue: null, newValue: null, details: 'Updated steps to reproduce' });
      }
    }
    if ('expected_behavior' in req.body) {
      const val = typeof req.body.expected_behavior === 'string' ? req.body.expected_behavior.trim() : '';
      if (val !== (existing.expected_behavior || '')) {
        updates.expected_behavior = val;
        changes.push({ field: 'expected_behavior', oldValue: null, newValue: null, details: 'Updated expected behavior' });
      }
    }
    if ('actual_behavior' in req.body) {
      const val = typeof req.body.actual_behavior === 'string' ? req.body.actual_behavior.trim() : '';
      if (val !== (existing.actual_behavior || '')) {
        updates.actual_behavior = val;
        changes.push({ field: 'actual_behavior', oldValue: null, newValue: null, details: 'Updated actual behavior' });
      }
    }
    if ('environment' in req.body) {
      const val = typeof req.body.environment === 'string' ? req.body.environment.trim() : '';
      setField('environment', val, 'environment');
    }
    if ('status' in req.body) {
      if (!STATUSES.includes(req.body.status)) {
        return res.status(400).json({ error: 'Invalid status value.' });
      }
      setField('status', req.body.status, 'status');
    }
    if ('priority' in req.body) {
      if (!PRIORITIES.includes(req.body.priority)) {
        return res.status(400).json({ error: 'Invalid priority value.' });
      }
      setField('priority', req.body.priority, 'priority');
    }
    if ('severity' in req.body) {
      if (!SEVERITIES.includes(req.body.severity)) {
        return res.status(400).json({ error: 'Invalid severity value.' });
      }
      setField('severity', req.body.severity, 'severity');
    }
    if ('category' in req.body) {
      if (!CATEGORIES.includes(req.body.category)) {
        return res.status(400).json({ error: 'Invalid category value.' });
      }
      setField('category', req.body.category, 'category');
    }
    if ('assignee_id' in req.body) {
      const raw = req.body.assignee_id;
      let nextAssigneeId = null;
      let nextAssigneeName = 'Unassigned';
      if (raw !== null && raw !== '' && raw !== undefined) {
        if (!isPositiveInt(raw)) {
          return res.status(400).json({ error: 'Invalid assignee ID.' });
        }
        const targetUser = db.prepare(`SELECT id, name FROM users WHERE id = ?`).get(Number(raw));
        if (!targetUser) {
          return res.status(400).json({ error: 'Selected assignee does not exist.' });
        }
        nextAssigneeId = targetUser.id;
        nextAssigneeName = targetUser.name;
      }
      setField(
        'assignee_id',
        nextAssigneeId,
        'assignee',
        existing.assignee_name || 'Unassigned',
        nextAssigneeName
      );
    }
    if ('due_date' in req.body) {
      const raw = typeof req.body.due_date === 'string' ? req.body.due_date.trim() : '';
      if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        return res.status(400).json({ error: 'Due date must be in YYYY-MM-DD format.' });
      }
      setField('due_date', raw || null, 'due_date', existing.due_date || 'None', raw || 'None');
    }

    if (changes.length === 0) {
      return res.json({ bug: existing, changed: false });
    }

    const nowIso = new Date().toISOString();
    updates.updated_at = nowIso;

    if ('status' in updates) {
      if (updates.status === 'resolved' || updates.status === 'closed') {
        updates.resolved_at = existing.resolved_at || nowIso;
      } else {
        updates.resolved_at = null;
      }
    }

    const cols = Object.keys(updates);
    const values = cols.map((c) => updates[c]);
    const setSql = cols.map((c) => `${c} = ?`).join(', ');

    withTransaction(db, () => {
      db.prepare(`UPDATE bugs SET ${setSql} WHERE id = ?`).run(...values, bugId);
      for (const ch of changes) {
        logActivity(db, {
          bugId,
          userId: req.user.id,
          action: 'updated',
          field: ch.field,
          oldValue: ch.oldValue,
          newValue: ch.newValue,
          details: ch.details || null,
        });
      }
    });

    res.json({ bug: fetchBugById(db, bugId), changed: true });
  });

  // Delete a bug (reporter or admin only)
  router.delete('/bugs/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid bug ID.' });
    }
    const bugId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, bug_key, reporter_id FROM bugs WHERE id = ?`).get(bugId);
    if (!existing) {
      return res.status(404).json({ error: 'Bug not found.' });
    }
    if (existing.reporter_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only the reporter or an admin can delete this bug.' });
    }

    const files = db.prepare(`SELECT stored_name FROM attachments WHERE bug_id = ?`).all(bugId);
    db.prepare(`DELETE FROM bugs WHERE id = ?`).run(bugId);
    for (const f of files) {
      safeUnlinkUpload(f.stored_name);
    }

    res.json({ ok: true, deletedKey: existing.bug_key });
  });

  // Add a comment to a bug
  router.post('/bugs/:id/comments', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid bug ID.' });
    }
    const bugId = Number(req.params.id);
    const bug = db.prepare(`SELECT id FROM bugs WHERE id = ?`).get(bugId);
    if (!bug) {
      return res.status(404).json({ error: 'Bug not found.' });
    }

    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!body || body.length > 5000) {
      return res.status(400).json({ error: 'Comment must be between 1 and 5,000 characters.' });
    }

    const nowIso = new Date().toISOString();
    const commentId = withTransaction(db, () => {
      const result = db.prepare(`
        INSERT INTO comments (bug_id, user_id, body, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(bugId, req.user.id, body, nowIso, nowIso);

      db.prepare(`UPDATE bugs SET updated_at = ? WHERE id = ?`).run(nowIso, bugId);
      logActivity(db, {
        bugId,
        userId: req.user.id,
        action: 'commented',
        details: 'Added a comment',
      });
      return Number(result.lastInsertRowid);
    });

    const comment = db.prepare(`
      SELECT
        c.id, c.bug_id, c.user_id, c.body, c.created_at, c.updated_at,
        u.name AS user_name, u.avatar_color AS user_color, u.role AS user_role
      FROM comments c
      JOIN users u ON u.id = c.user_id
      WHERE c.id = ?
    `).get(commentId);

    res.status(201).json({ comment });
  });

  // Delete a comment (author or admin)
  router.delete('/comments/:commentId', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.commentId)) {
      return res.status(400).json({ error: 'Invalid comment ID.' });
    }
    const commentId = Number(req.params.commentId);
    const existing = db.prepare(`SELECT id, bug_id, user_id FROM comments WHERE id = ?`).get(commentId);
    if (!existing) {
      return res.status(404).json({ error: 'Comment not found.' });
    }
    if (existing.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only the comment author or an admin can delete this comment.' });
    }

    withTransaction(db, () => {
      db.prepare(`DELETE FROM comments WHERE id = ?`).run(commentId);
      db.prepare(`UPDATE bugs SET updated_at = ? WHERE id = ?`).run(new Date().toISOString(), existing.bug_id);
      logActivity(db, {
        bugId: existing.bug_id,
        userId: req.user.id,
        action: 'comment_deleted',
        details: 'Removed a comment',
      });
    });

    res.json({ ok: true });
  });

  // Upload attachments (1 to 5 files)
  router.post('/bugs/:id/attachments', requireAuth(db), (req, res, next) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid bug ID.' });
    }
    const bugId = Number(req.params.id);
    const bug = db.prepare(`SELECT id FROM bugs WHERE id = ?`).get(bugId);
    if (!bug) {
      return res.status(404).json({ error: 'Bug not found.' });
    }

    upload.array('files', 5)(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'Each file must be 10 MB or smaller.' });
          }
          if (err.code === 'LIMIT_FILE_COUNT') {
            return res.status(400).json({ error: 'You can upload up to 5 files at once.' });
          }
          return res.status(400).json({ error: err.message });
        }
        return res.status(err.status || 400).json({ error: err.message || 'Upload failed.' });
      }

      const files = req.files || [];
      if (files.length === 0) {
        return res.status(400).json({ error: 'Please select at least one file to upload.' });
      }

      const nowIso = new Date().toISOString();
      const created = [];

      try {
        withTransaction(db, () => {
          const insertAtt = db.prepare(`
            INSERT INTO attachments (bug_id, user_id, original_name, stored_name, mime_type, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `);

          for (const file of files) {
            const origName = sanitizeOriginalFilename(file.originalname);
            const ext = path.extname(origName).toLowerCase();
            const safeMime = EXT_MIME_MAP[ext] || 'application/octet-stream';

            const result = insertAtt.run(
              bugId,
              req.user.id,
              origName,
              file.filename,
              safeMime,
              file.size,
              nowIso
            );

            created.push({
              id: Number(result.lastInsertRowid),
              bug_id: bugId,
              user_id: req.user.id,
              original_name: origName,
              mime_type: safeMime,
              size_bytes: file.size,
              created_at: nowIso,
              user_name: req.user.name,
            });

            logActivity(db, {
              bugId,
              userId: req.user.id,
              action: 'attached',
              newValue: origName,
              details: `Attached "${origName}"`,
            });
          }

          db.prepare(`UPDATE bugs SET updated_at = ? WHERE id = ?`).run(nowIso, bugId);
        });
      } catch (dbErr) {
        for (const f of files) {
          safeUnlinkUpload(f.filename);
        }
        return next(dbErr);
      }

      res.status(201).json({ attachments: created });
    });
  });

  // Download or preview an attachment (authenticated)
  router.get('/attachments/:id/file', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid attachment ID.' });
    }
    const att = db.prepare(`SELECT * FROM attachments WHERE id = ?`).get(Number(req.params.id));
    if (!att) {
      return res.status(404).json({ error: 'Attachment not found.' });
    }

    const filePath = path.resolve(UPLOADS_DIR, path.basename(att.stored_name));
    if (!filePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File not found on disk.' });
    }

    const forceDownload = req.query.download === '1';
    const disposition = !forceDownload && INLINE_SAFE_MIMES.has(att.mime_type) ? 'inline' : 'attachment';
    const safeName = sanitizeOriginalFilename(att.original_name);

    res.setHeader('Content-Type', att.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
    res.sendFile(filePath);
  });

  // Delete an attachment (uploader, bug reporter, or admin)
  router.delete('/attachments/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid attachment ID.' });
    }
    const attId = Number(req.params.id);
    const att = db.prepare(`
      SELECT a.*, b.reporter_id
      FROM attachments a
      JOIN bugs b ON b.id = a.bug_id
      WHERE a.id = ?
    `).get(attId);

    if (!att) {
      return res.status(404).json({ error: 'Attachment not found.' });
    }
    if (att.user_id !== req.user.id && att.reporter_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'You do not have permission to delete this attachment.' });
    }

    withTransaction(db, () => {
      db.prepare(`DELETE FROM attachments WHERE id = ?`).run(attId);
      db.prepare(`UPDATE bugs SET updated_at = ? WHERE id = ?`).run(new Date().toISOString(), att.bug_id);
      logActivity(db, {
        bugId: att.bug_id,
        userId: req.user.id,
        action: 'attachment_deleted',
        oldValue: att.original_name,
        details: `Removed attachment "${att.original_name}"`,
      });
    });

    safeUnlinkUpload(att.stored_name);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createBugsRouter };
