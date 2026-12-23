'use strict';

const express = require('express');
const { requireAuth } = require('../auth');
const { STATUSES, PRIORITIES, SEVERITIES, CATEGORIES, isPositiveInt } = require('../helpers');

function toCountMap(rows, keys) {
  const map = {};
  for (const k of keys) map[k] = 0;
  for (const row of rows) {
    if (row.key in map) map[row.key] = row.count;
  }
  return map;
}

function createDashboardRouter(db) {
  const router = express.Router();

  router.get('/dashboard', requireAuth(db), (req, res) => {
    const userId = req.user.id;
    const projectId = isPositiveInt(req.query.project_id) ? Number(req.query.project_id) : null;
    const whereBug = projectId ? 'WHERE project_id = ?' : '';
    const whereBugAlias = projectId ? 'WHERE b.project_id = ?' : '';
    const bugParams = projectId ? [projectId] : [];

    const totals = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_count,
        SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
        SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) AS in_review_count,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved_count,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_count,
        SUM(CASE WHEN priority IN ('critical', 'high') AND status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS urgent_active_count,
        SUM(CASE WHEN assignee_id = ? AND status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS my_open_assigned,
        SUM(CASE WHEN assignee_id IS NULL AND status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS unassigned_active
      FROM bugs
      ${whereBug}
    `).get(userId, ...bugParams);

    const statusRows = db.prepare(`SELECT status AS key, COUNT(*) AS count FROM bugs ${whereBug} GROUP BY status`).all(...bugParams);
    const priorityRows = db.prepare(`SELECT priority AS key, COUNT(*) AS count FROM bugs ${whereBug} GROUP BY priority`).all(...bugParams);
    const severityRows = db.prepare(`SELECT severity AS key, COUNT(*) AS count FROM bugs ${whereBug} GROUP BY severity`).all(...bugParams);
    const categoryRows = db.prepare(`SELECT category AS key, COUNT(*) AS count FROM bugs ${whereBug} GROUP BY category`).all(...bugParams);

    const recentBugs = db.prepare(`
      SELECT
        b.id, b.project_id, b.bug_key, b.title, b.status, b.priority, b.severity, b.category,
        b.created_at, b.updated_at,
        r.name AS reporter_name, r.avatar_color AS reporter_color,
        a.name AS assignee_name, a.avatar_color AS assignee_color
      FROM bugs b
      JOIN users r ON r.id = b.reporter_id
      LEFT JOIN users a ON a.id = b.assignee_id
      ${whereBugAlias}
      ORDER BY b.updated_at DESC
      LIMIT 6
    `).all(...bugParams);

    const recentActivity = db.prepare(`
      SELECT
        al.id, al.bug_id, al.action, al.field, al.old_value, al.new_value, al.details, al.created_at,
        b.bug_key, b.title AS bug_title,
        u.name AS user_name, u.avatar_color AS user_color
      FROM activity_logs al
      JOIN bugs b ON b.id = al.bug_id
      JOIN users u ON u.id = al.user_id
      ${whereBugAlias}
      ORDER BY al.created_at DESC
      LIMIT 10
    `).all(...bugParams);

    const workload = db.prepare(`
      SELECT
        u.id, u.name, u.avatar_color,
        SUM(CASE WHEN b.status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS active_count,
        SUM(CASE WHEN b.status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS done_count
      FROM users u
      LEFT JOIN bugs b ON b.assignee_id = u.id ${projectId ? 'AND b.project_id = ?' : ''}
      GROUP BY u.id
      ORDER BY active_count DESC, u.name ASC
    `).all(...bugParams);

    res.json({
      summary: {
        total: totals.total || 0,
        open: totals.open_count || 0,
        in_progress: totals.in_progress_count || 0,
        in_review: totals.in_review_count || 0,
        resolved: totals.resolved_count || 0,
        closed: totals.closed_count || 0,
        urgent_active: totals.urgent_active_count || 0,
        my_open_assigned: totals.my_open_assigned || 0,
        unassigned_active: totals.unassigned_active || 0,
      },
      byStatus: toCountMap(statusRows, STATUSES),
      byPriority: toCountMap(priorityRows, PRIORITIES),
      bySeverity: toCountMap(severityRows, SEVERITIES),
      byCategory: toCountMap(categoryRows, CATEGORIES),
      recentBugs,
      recentActivity,
      workload,
    });
  });

  return router;
}

module.exports = { createDashboardRouter };
