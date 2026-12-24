'use strict';

const express = require('express');
const {
  hashPassword,
  verifyPassword,
  createSession,
  setSessionCookie,
  clearSessionCookie,
  destroySession,
  getAuthenticatedUser,
  requireAuth,
} = require('../auth');
const { isValidEmail, pickAvatarColor, AVATAR_COLORS } = require('../helpers');

function createAuthRouter(db) {
  const router = express.Router();

  // Public registration is disabled
  router.post('/auth/register', (_req, res) => {
    return res.status(403).json({ error: 'Account registration is disabled.' });
  });

  const isQuickLoginEnabled = () =>
    process.env.NODE_ENV !== 'production' && process.env.DISABLE_QUICK_LOGIN !== 'true';

  // List accounts available for quick login (disabled in production)
  router.get('/auth/quick-accounts', (_req, res) => {
    if (!isQuickLoginEnabled()) {
      return res.json({ enabled: false, accounts: [] });
    }
    const accounts = db.prepare(`
      SELECT id, name, email, role, avatar_color
      FROM users
      ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, name ASC
    `).all();
    res.json({ enabled: true, accounts });
  });

  // One-click quick login for local/dev workspaces (disabled in production)
  router.post('/auth/quick-login', (req, res) => {
    if (!isQuickLoginEnabled()) {
      return res.status(403).json({ error: 'Quick login is disabled.' });
    }

    const userId = Number(req.body?.user_id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user_id is required.' });
    }

    const row = db.prepare(`
      SELECT id, name, email, role, avatar_color, created_at
      FROM users WHERE id = ?
    `).get(userId);

    if (!row) {
      return res.status(404).json({ error: 'Account not found.' });
    }

    const { token } = createSession(db, row.id);
    setSessionCookie(res, token);

    res.json({ user: row });
  });

  // Sign in
  router.post('/auth/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const row = db.prepare(`
      SELECT id, name, email, password_hash, role, avatar_color, created_at
      FROM users WHERE email = ?
    `).get(email);

    if (!row || !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const { token } = createSession(db, row.id);
    setSessionCookie(res, token);

    res.json({
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        avatar_color: row.avatar_color,
        created_at: row.created_at,
      },
    });
  });

  // Sign out
  router.post('/auth/logout', (req, res) => {
    destroySession(db, req);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Get current authenticated user
  router.get('/auth/me', (req, res) => {
    const user = getAuthenticatedUser(db, req);
    if (!user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    res.json({ user });
  });

  // Update current user's profile (name, email, avatar color)
  router.patch('/auth/profile', requireAuth(db), (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const avatarColor = typeof req.body?.avatar_color === 'string' ? req.body.avatar_color.trim().toLowerCase() : req.user.avatar_color;

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    }
    if (!isValidEmail(email) || email.length > 120) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const allowedColors = (AVATAR_COLORS || [
      '#4f46e5', '#0891b2', '#059669', '#d97706',
      '#dc2626', '#7c3aed', '#db2777', '#2563eb',
    ]).map((c) => c.toLowerCase());
    if (!allowedColors.includes(avatarColor)) {
      return res.status(400).json({ error: 'Please select a valid avatar color.' });
    }

    const emailTaken = db.prepare(`SELECT id FROM users WHERE email = ? AND id != ?`).get(email, req.user.id);
    if (emailTaken) {
      return res.status(409).json({ error: 'Another account is already using this email address.' });
    }

    db.prepare(`
      UPDATE users SET name = ?, email = ?, avatar_color = ? WHERE id = ?
    `).run(name, email, avatarColor, req.user.id);

    const user = db.prepare(`
      SELECT id, name, email, role, avatar_color, created_at FROM users WHERE id = ?
    `).get(req.user.id);

    res.json({ user });
  });

  // Change current user's password
  router.patch('/auth/password', requireAuth(db), (req, res) => {
    const currentPassword = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
    const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must be different from your current password.' });
    }

    const row = db.prepare(`SELECT id, password_hash FROM users WHERE id = ?`).get(req.user.id);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(newPassword), req.user.id);

    // Keep current session valid while logging out other sessions
    const { parseCookies } = require('../helpers');
    const crypto = require('node:crypto');
    const { SESSION_COOKIE_NAME } = require('../auth');
    const rawToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    if (rawToken) {
      const currentHash = crypto.createHash('sha256').update(String(rawToken)).digest('hex');
      db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).run(req.user.id, currentHash);
    }

    res.json({ ok: true });
  });

  // Create a new user (admin only)
  router.post('/users', requireAuth(db), (req, res) => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admins can add new users.' });
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = req.body?.role === 'admin' ? 'admin' : 'member';
    const requestedColor = typeof req.body?.avatar_color === 'string' ? req.body.avatar_color.trim().toLowerCase() : '';

    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    }
    if (!isValidEmail(email) || email.length > 120) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
    }

    const allowedColors = (AVATAR_COLORS || [
      '#4f46e5', '#0891b2', '#059669', '#d97706',
      '#dc2626', '#7c3aed', '#db2777', '#2563eb',
    ]).map((c) => c.toLowerCase());
    const avatarColor = allowedColors.includes(requestedColor) ? requestedColor : pickAvatarColor(name);

    const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email address already exists.' });
    }

    const result = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, avatar_color)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, email, hashPassword(password), role, avatarColor);

    const user = db.prepare(`
      SELECT id, name, email, role, avatar_color, created_at
      FROM users WHERE id = ?
    `).get(Number(result.lastInsertRowid));

    res.status(201).json({
      user: {
        ...user,
        active_assigned_count: 0,
        reported_count: 0,
      },
    });
  });

  // List team members (for assignment dropdowns & team page)
  router.get('/users', requireAuth(db), (req, res) => {
    const users = db.prepare(`
      SELECT
        u.id,
        u.name,
        u.email,
        u.role,
        u.avatar_color,
        u.created_at,
        (SELECT COUNT(*) FROM bugs b WHERE b.assignee_id = u.id AND b.status IN ('open', 'in_progress', 'in_review')) AS active_assigned_count,
        (SELECT COUNT(*) FROM bugs b WHERE b.reporter_id = u.id) AS reported_count
      FROM users u
      ORDER BY u.name ASC
    `).all();
    res.json({ users });
  });

  return router;
}

module.exports = { createAuthRouter };
