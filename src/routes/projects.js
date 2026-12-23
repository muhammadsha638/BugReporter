'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../auth');
const {
  AVATAR_COLORS,
  EXT_MIME_MAP,
  UPLOADS_DIR,
  ensureDir,
  isPositiveInt,
  safeUnlinkUpload,
} = require('../helpers');

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

function createProjectImageUpload() {
  ensureDir(UPLOADS_DIR);
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = IMAGE_EXTENSIONS.has(ext) ? ext : '.png';
      cb(null, `proj-${crypto.randomUUID()}${safeExt}`);
    },
  });
  return multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) {
        const err = new Error('Only PNG, JPG, JPEG, GIF, and WebP images are allowed.');
        err.status = 400;
        return cb(err);
      }
      cb(null, true);
    },
  });
}

function fetchProjectWithStats(db, projectId) {
  return db.prepare(`
    SELECT
      p.id, p.project_key, p.name, p.description, p.color, p.created_by, p.created_at,
      CASE WHEN p.image_name IS NOT NULL AND p.image_name != '' THEN 1 ELSE 0 END AS has_image,
      p.image_name AS image_version,
      u.name AS created_by_name,
      COUNT(b.id) AS total_bugs,
      SUM(CASE WHEN b.status = 'open' THEN 1 ELSE 0 END) AS open_bugs,
      SUM(CASE WHEN b.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_bugs,
      SUM(CASE WHEN b.status = 'in_review' THEN 1 ELSE 0 END) AS in_review_bugs,
      SUM(CASE WHEN b.status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS resolved_bugs,
      SUM(CASE WHEN b.priority = 'critical' AND b.status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS critical_active,
      MAX(b.updated_at) AS last_updated
    FROM projects p
    LEFT JOIN users u ON u.id = p.created_by
    LEFT JOIN bugs b ON b.project_id = p.id
    WHERE p.id = ?
    GROUP BY p.id
  `).get(projectId);
}

function createProjectsRouter(db) {
  const router = express.Router();
  const allowedColors = AVATAR_COLORS.map((c) => c.toLowerCase());
  const uploadImage = createProjectImageUpload();

  // List all projects with live bug stats
  router.get('/projects', requireAuth(db), (_req, res) => {
    const projects = db.prepare(`
      SELECT
        p.id, p.project_key, p.name, p.description, p.color, p.created_by, p.created_at,
        CASE WHEN p.image_name IS NOT NULL AND p.image_name != '' THEN 1 ELSE 0 END AS has_image,
        p.image_name AS image_version,
        u.name AS created_by_name,
        COUNT(b.id) AS total_bugs,
        SUM(CASE WHEN b.status = 'open' THEN 1 ELSE 0 END) AS open_bugs,
        SUM(CASE WHEN b.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_bugs,
        SUM(CASE WHEN b.status = 'in_review' THEN 1 ELSE 0 END) AS in_review_bugs,
        SUM(CASE WHEN b.status IN ('resolved', 'closed') THEN 1 ELSE 0 END) AS resolved_bugs,
        SUM(CASE WHEN b.priority = 'critical' AND b.status IN ('open', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS critical_active,
        MAX(b.updated_at) AS last_updated
      FROM projects p
      LEFT JOIN users u ON u.id = p.created_by
      LEFT JOIN bugs b ON b.project_id = p.id
      GROUP BY p.id
      ORDER BY p.id ASC
    `).all();

    res.json({ projects });
  });

  // Get single project
  router.get('/projects/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const project = fetchProjectWithStats(db, Number(req.params.id));
    if (!project) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    res.json({ project });
  });

  // Create a new project
  router.post('/projects', requireAuth(db), (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const rawKey = typeof req.body?.project_key === 'string' ? req.body.project_key.trim().toUpperCase() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const color = typeof req.body?.color === 'string' ? req.body.color.trim().toLowerCase() : '#4f46e5';

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Project name must be between 2 and 80 characters.' });
    }
    if (!/^[A-Z0-9]{2,10}$/.test(rawKey)) {
      return res.status(400).json({ error: 'Project key must be 2–10 uppercase letters or numbers (e.g. WEB, API).' });
    }
    if (description.length > 300) {
      return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
    }
    if (!allowedColors.includes(color)) {
      return res.status(400).json({ error: 'Please select a valid color.' });
    }

    const exists = db.prepare(`SELECT id FROM projects WHERE project_key = ?`).get(rawKey);
    if (exists) {
      return res.status(409).json({ error: `Project key "${rawKey}" is already in use.` });
    }

    const result = db.prepare(`
      INSERT INTO projects (project_key, name, description, color, created_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(rawKey, name, description, color, req.user.id);

    const project = fetchProjectWithStats(db, Number(result.lastInsertRowid));
    res.status(201).json({ project });
  });

  // Update a project
  router.patch('/projects/:id', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const projectId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(projectId);
    if (!existing) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    const name = 'name' in req.body ? String(req.body.name || '').trim() : existing.name;
    const description = 'description' in req.body ? String(req.body.description || '').trim() : (existing.description || '');
    const color = 'color' in req.body ? String(req.body.color || '').trim().toLowerCase() : existing.color;

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Project name must be between 2 and 80 characters.' });
    }
    if (description.length > 300) {
      return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
    }
    if (!allowedColors.includes(color)) {
      return res.status(400).json({ error: 'Please select a valid color.' });
    }

    db.prepare(`
      UPDATE projects SET name = ?, description = ?, color = ? WHERE id = ?
    `).run(name, description, color, projectId);

    res.json({ project: fetchProjectWithStats(db, projectId) });
  });

  // Upload or replace project cover image
  router.post('/projects/:id/image', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const projectId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, image_name FROM projects WHERE id = ?`).get(projectId);
    if (!existing) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    uploadImage.single('image')(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({ error: 'Image must be 10 MB or smaller.' });
        }
        return res.status(err.status || 400).json({ error: err.message || 'Image upload failed.' });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'Please select an image file.' });
      }

      db.prepare(`UPDATE projects SET image_name = ? WHERE id = ?`).run(req.file.filename, projectId);
      if (existing.image_name) {
        safeUnlinkUpload(existing.image_name);
      }
      res.json({ project: fetchProjectWithStats(db, projectId) });
    });
  });

  // Serve project cover image (authenticated)
  router.get('/projects/:id/image', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const proj = db.prepare(`SELECT image_name FROM projects WHERE id = ?`).get(Number(req.params.id));
    if (!proj || !proj.image_name) {
      return res.status(404).json({ error: 'Project image not found.' });
    }
    const filePath = path.resolve(UPLOADS_DIR, path.basename(proj.image_name));
    if (!filePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Image file not found on disk.' });
    }
    const ext = path.extname(proj.image_name).toLowerCase();
    res.setHeader('Content-Type', EXT_MIME_MAP[ext] || 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  });

  // Remove project cover image
  router.delete('/projects/:id/image', requireAuth(db), (req, res) => {
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const projectId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, image_name FROM projects WHERE id = ?`).get(projectId);
    if (!existing) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    db.prepare(`UPDATE projects SET image_name = NULL WHERE id = ?`).run(projectId);
    if (existing.image_name) {
      safeUnlinkUpload(existing.image_name);
    }
    res.json({ project: fetchProjectWithStats(db, projectId) });
  });

  // Delete a project (admin only)
  router.delete('/projects/:id', requireAuth(db), (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admins can delete projects.' });
    }
    if (!isPositiveInt(req.params.id)) {
      return res.status(400).json({ error: 'Invalid project ID.' });
    }
    const projectId = Number(req.params.id);
    const existing = db.prepare(`SELECT id, name, image_name FROM projects WHERE id = ?`).get(projectId);
    if (!existing) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    const { count: bugCount } = db.prepare(`SELECT COUNT(*) AS count FROM bugs WHERE project_id = ?`).get(projectId);
    if (bugCount > 0) {
      return res.status(409).json({
        error: `Cannot delete "${existing.name}" because it contains ${bugCount} bug${bugCount === 1 ? '' : 's'}. Delete all bugs in this project first.`,
      });
    }

    const files = db.prepare(`
      SELECT a.stored_name
      FROM attachments a
      JOIN bugs b ON b.id = a.bug_id
      WHERE b.project_id = ?
    `).all(projectId);

    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId);
    for (const f of files) {
      safeUnlinkUpload(f.stored_name);
    }
    if (existing.image_name) {
      safeUnlinkUpload(existing.image_name);
    }

    res.json({ ok: true });
  });

  return router;
}

module.exports = { createProjectsRouter };
