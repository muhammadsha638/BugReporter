'use strict';

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DATA_DIR, UPLOADS_DIR, ensureDir } = require('./helpers');
const { hashPassword } = require('./auth');

const DB_PATH = process.env.BUGREPORTER_DB_PATH
  ? path.resolve(process.env.BUGREPORTER_DB_PATH)
  : path.join(DATA_DIR, 'bugreporter.db');

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure if already rolled back
    }
    throw err;
  }
}

function initDatabase(customPath) {
  const targetPath = customPath ? path.resolve(customPath) : DB_PATH;
  ensureDir(path.dirname(targetPath));
  ensureDir(UPLOADS_DIR);

  const db = new DatabaseSync(targetPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
      avatar_color TEXT NOT NULL DEFAULT '#4f46e5',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      color TEXT NOT NULL DEFAULT '#4f46e5',
      image_name TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bugs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      bug_key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      steps_to_reproduce TEXT DEFAULT '',
      expected_behavior TEXT DEFAULT '',
      actual_behavior TEXT DEFAULT '',
      environment TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'in_progress', 'in_review', 'resolved', 'closed')),
      priority TEXT NOT NULL DEFAULT 'medium'
        CHECK (priority IN ('low', 'medium', 'high', 'critical')),
      severity TEXT NOT NULL DEFAULT 'moderate'
        CHECK (severity IN ('minor', 'moderate', 'major', 'blocker')),
      category TEXT NOT NULL DEFAULT 'bug'
        CHECK (category IN ('bug', 'ui', 'performance', 'security', 'api', 'database', 'feature', 'other')),
      reporter_id INTEGER NOT NULL,
      assignee_id INTEGER,
      due_date TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      resolved_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (reporter_id) REFERENCES users(id),
      FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bug_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (bug_id) REFERENCES bugs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bug_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (bug_id) REFERENCES bugs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bug_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      field TEXT,
      old_value TEXT,
      new_value TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      FOREIGN KEY (bug_id) REFERENCES bugs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_bugs_status ON bugs(status);
    CREATE INDEX IF NOT EXISTS idx_bugs_priority ON bugs(priority);
    CREATE INDEX IF NOT EXISTS idx_bugs_severity ON bugs(severity);
    CREATE INDEX IF NOT EXISTS idx_bugs_assignee ON bugs(assignee_id);
    CREATE INDEX IF NOT EXISTS idx_bugs_reporter ON bugs(reporter_id);
    CREATE INDEX IF NOT EXISTS idx_bugs_updated ON bugs(updated_at);
    CREATE INDEX IF NOT EXISTS idx_comments_bug ON comments(bug_id);
    CREATE INDEX IF NOT EXISTS idx_attachments_bug ON attachments(bug_id);
    CREATE INDEX IF NOT EXISTS idx_activity_bug ON activity_logs(bug_id);
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at);
  `);

  // Safe migration for existing databases missing bugs.project_id
  const bugCols = db.prepare(`PRAGMA table_info(bugs)`).all();
  if (!bugCols.some((c) => c.name === 'project_id')) {
    db.exec(`ALTER TABLE bugs ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_bugs_project ON bugs(project_id)`);

  // Safe migration for existing databases missing projects.image_name
  const projCols = db.prepare(`PRAGMA table_info(projects)`).all();
  if (!projCols.some((c) => c.name === 'image_name')) {
    db.exec(`ALTER TABLE projects ADD COLUMN image_name TEXT`);
  }

  seedIfEmpty(db);
  ensureProjectsMigrated(db);

  return { db, dbPath: targetPath };
}

function ensureProjectsMigrated(db) {
  const projectCount = db.prepare(`SELECT COUNT(*) AS count FROM projects`).get().count;
  const admin = db.prepare(`SELECT id FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, id ASC LIMIT 1`).get();
  const createdBy = admin ? admin.id : null;

  if (projectCount === 0) {
    const existingBugCount = db.prepare(`SELECT COUNT(*) AS count FROM bugs`).get().count;
    withTransaction(db, () => {
      const insertProject = db.prepare(`
        INSERT INTO projects (project_key, name, description, color, created_by)
        VALUES (?, ?, ?, ?, ?)
      `);
      if (existingBugCount > 0) {
        const defaultId = Number(
          insertProject.run('BUG', 'Main Project', 'Default project containing existing bug reports.', '#4f46e5', createdBy).lastInsertRowid
        );
        db.prepare(`UPDATE bugs SET project_id = ? WHERE project_id IS NULL`).run(defaultId);
      } else {
        insertProject.run('WEB', 'Web Application', 'Frontend UI, checkout flows, and browser compatibility bugs.', '#4f46e5', createdBy);
        insertProject.run('API', 'Backend API', 'REST endpoints, authentication, and SQLite database issues.', '#0891b2', createdBy);
        insertProject.run('MOB', 'Mobile App', 'iOS and Android responsive layout and interaction issues.', '#059669', createdBy);
      }
    });
  } else {
    const nullCount = db.prepare(`SELECT COUNT(*) AS count FROM bugs WHERE project_id IS NULL`).get().count;
    if (nullCount > 0) {
      const firstProj = db.prepare(`SELECT id FROM projects ORDER BY id ASC LIMIT 1`).get();
      if (firstProj) {
        db.prepare(`UPDATE bugs SET project_id = ? WHERE project_id IS NULL`).run(firstProj.id);
      }
    }
  }
}

function seedIfEmpty(db) {
  const userCount = db.prepare(`SELECT COUNT(*) AS count FROM users`).get().count;
  if (userCount > 0) return;

  withTransaction(db, () => {
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, avatar_color)
      VALUES (?, ?, ?, ?, ?)
    `);

    const adminId = Number(
      insertUser.run('Hariprasad Admin', 'admin@bugreporter.local', hashPassword('Admin@123'), 'admin', '#4f46e5').lastInsertRowid
    );
    const alexId = Number(
      insertUser.run('Alex Rivera', 'alex@bugreporter.local', hashPassword('Demo@123'), 'member', '#0891b2').lastInsertRowid
    );
    const priyaId = Number(
      insertUser.run('Priya Sharma', 'priya@bugreporter.local', hashPassword('Demo@123'), 'member', '#059669').lastInsertRowid
    );

    const insertProject = db.prepare(`
      INSERT INTO projects (project_key, name, description, color, created_by)
      VALUES (?, ?, ?, ?, ?)
    `);
    const webProjectId = Number(
      insertProject.run('WEB', 'Web Application', 'Frontend UI, checkout flows, and browser compatibility issues.', '#4f46e5', adminId).lastInsertRowid
    );
    const apiProjectId = Number(
      insertProject.run('API', 'Backend API', 'REST endpoints, authentication, security, and database performance.', '#0891b2', adminId).lastInsertRowid
    );
    const mobProjectId = Number(
      insertProject.run('MOB', 'Mobile App', 'iOS and Android responsive layouts and touch interactions.', '#059669', adminId).lastInsertRowid
    );

    const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
    const daysFromNow = (d) => new Date(Date.now() + d * 86400 * 1000).toISOString().slice(0, 10);

    const insertBug = db.prepare(`
      INSERT INTO bugs (
        project_id, bug_key, title, description, steps_to_reproduce, expected_behavior, actual_behavior,
        environment, status, priority, severity, category, reporter_id, assignee_id,
        due_date, created_at, updated_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedBugs = [
      {
        projectId: apiProjectId,
        key: 'BUG-101',
        title: 'Checkout crashes when applying expired promo code',
        description: 'Submitting an expired coupon on the checkout page returns an unhandled 500 error instead of showing a friendly validation message.',
        steps: '1. Add any item to cart\n2. Proceed to checkout\n3. Enter promo code SUMMER2020\n4. Click Apply',
        expected: 'Inline error message saying "This promo code has expired."',
        actual: 'Server returns HTTP 500 and the checkout spinner stays stuck forever.',
        env: 'Chrome 131 / Windows 11 / Staging',
        status: 'open',
        priority: 'critical',
        severity: 'blocker',
        category: 'api',
        reporter: priyaId,
        assignee: alexId,
        dueDate: daysFromNow(1),
        createdAt: hoursAgo(96),
        updatedAt: hoursAgo(6),
        resolvedAt: null,
      },
      {
        projectId: mobProjectId,
        key: 'BUG-102',
        title: 'Mobile navigation drawer overlaps bug title on narrow screens',
        description: 'On viewports below 400px wide, the hamburger drawer leaves a transparent gap and overlaps the top header title when scrolled.',
        steps: '1. Open app at 375px viewport width\n2. Scroll down the bug list\n3. Open sidebar menu',
        expected: 'Drawer renders cleanly above content with a dimmed backdrop.',
        actual: 'Header z-index fights with the drawer and clips the title text.',
        env: 'Safari 18 / iOS 18',
        status: 'in_progress',
        priority: 'high',
        severity: 'major',
        category: 'ui',
        reporter: alexId,
        assignee: priyaId,
        dueDate: daysFromNow(3),
        createdAt: hoursAgo(72),
        updatedAt: hoursAgo(12),
        resolvedAt: null,
      },
      {
        projectId: apiProjectId,
        key: 'BUG-103',
        title: 'Dashboard query slows down above 5,000 bug records',
        description: 'Aggregate counts on the summary page take over 1.8s once the table grows past a few thousand rows because of unindexed filtering.',
        steps: '1. Seed 5,000+ rows in SQLite\n2. Open Dashboard view\n3. Observe API response latency',
        expected: 'Summary metrics load in under 100ms.',
        actual: 'Response takes 1.8–2.4 seconds under concurrent requests.',
        env: 'Node 22 / SQLite 3 / Production',
        status: 'in_review',
        priority: 'high',
        severity: 'major',
        category: 'database',
        reporter: adminId,
        assignee: alexId,
        dueDate: daysFromNow(2),
        createdAt: hoursAgo(120),
        updatedAt: hoursAgo(4),
        resolvedAt: null,
      },
      {
        projectId: webProjectId,
        key: 'BUG-104',
        title: 'CSV export drops double quotes in bug descriptions',
        description: 'Exporting bugs containing quoted error logs produces malformed rows in Excel when quotes are not properly escaped.',
        steps: '1. Create a bug with quotes in description\n2. Click Export CSV\n3. Open file in Excel',
        expected: 'CSV fields follow RFC 4180 escaping with doubled quotes.',
        actual: 'Single quote splits the row across columns.',
        env: 'Windows 11 / Excel 365',
        status: 'resolved',
        priority: 'medium',
        severity: 'moderate',
        category: 'bug',
        reporter: priyaId,
        assignee: adminId,
        dueDate: daysFromNow(-1),
        createdAt: hoursAgo(144),
        updatedAt: hoursAgo(20),
        resolvedAt: hoursAgo(20),
      },
      {
        projectId: apiProjectId,
        key: 'BUG-105',
        title: 'Password reset link accepts reused tokens within 5 minutes',
        description: 'Security review noted that reset tokens should be invalidated immediately after first successful use rather than waiting for TTL expiry.',
        steps: '1. Request password reset email\n2. Complete reset once\n3. Open the same link again in a new tab',
        expected: 'Token is rejected as already used.',
        actual: 'Form still loads and allows another reset.',
        env: 'API v2 / Staging',
        status: 'open',
        priority: 'critical',
        severity: 'blocker',
        category: 'security',
        reporter: adminId,
        assignee: adminId,
        dueDate: daysFromNow(0),
        createdAt: hoursAgo(36),
        updatedAt: hoursAgo(8),
        resolvedAt: null,
      },
      {
        projectId: webProjectId,
        key: 'BUG-106',
        title: 'Keyboard shortcut "N" triggers while typing inside comment box',
        description: 'Global hotkey listener does not check whether an input or textarea is focused before opening the new bug modal.',
        steps: '1. Open any bug detail view\n2. Focus comment textarea\n3. Type a word containing "n"',
        expected: 'Letter "n" is inserted into comment text.',
        actual: 'New Bug modal opens unexpectedly.',
        env: 'Firefox 133 / macOS 15',
        status: 'closed',
        priority: 'low',
        severity: 'minor',
        category: 'ui',
        reporter: alexId,
        assignee: priyaId,
        dueDate: null,
        createdAt: hoursAgo(190),
        updatedAt: hoursAgo(48),
        resolvedAt: hoursAgo(50),
      },
      {
        projectId: webProjectId,
        key: 'BUG-107',
        title: 'Image preview modal does not close on Escape key',
        description: 'Clicking a screenshot attachment opens the lightbox overlay, and users expect Escape to dismiss it without reaching for the close icon.',
        steps: '1. Open a bug with a PNG screenshot\n2. Click thumbnail to preview\n3. Press Escape',
        expected: 'Preview overlay closes and focus returns to thumbnail.',
        actual: 'Nothing happens until user clicks the X button.',
        env: 'Edge 131 / Windows 11',
        status: 'open',
        priority: 'low',
        severity: 'minor',
        category: 'feature',
        reporter: priyaId,
        assignee: null,
        dueDate: daysFromNow(7),
        createdAt: hoursAgo(18),
        updatedAt: hoursAgo(18),
        resolvedAt: null,
      },
    ];

    const insertComment = db.prepare(`
      INSERT INTO comments (bug_id, user_id, body, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    const insertActivity = db.prepare(`
      INSERT INTO activity_logs (bug_id, user_id, action, field, old_value, new_value, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const b of seedBugs) {
      const bugId = Number(
        insertBug.run(
          b.projectId, b.key, b.title, b.description, b.steps, b.expected, b.actual,
          b.env, b.status, b.priority, b.severity, b.category,
          b.reporter, b.assignee, b.dueDate, b.createdAt, b.updatedAt, b.resolvedAt
        ).lastInsertRowid
      );

      insertActivity.run(bugId, b.reporter, 'created', null, null, b.key, `Created ${b.key}`, b.createdAt);

      if (b.status !== 'open') {
        insertActivity.run(bugId, b.assignee || adminId, 'updated', 'status', 'open', b.status, null, b.updatedAt);
      }
    }

    insertComment.run(1, alexId, 'Reproduced on staging! The coupon expiry check throws a TypeError when `coupon.endsAt` is null for legacy codes. Preparing a fix.', hoursAgo(10), hoursAgo(10));
    insertComment.run(1, priyaId, 'Thanks Alex — please also add a unit test covering expired and revoked codes.', hoursAgo(6), hoursAgo(6));
    insertActivity.run(1, alexId, 'commented', null, null, null, 'Added a comment', hoursAgo(10));
    insertActivity.run(1, priyaId, 'commented', null, null, null, 'Added a comment', hoursAgo(6));

    insertComment.run(3, alexId, 'Added composite covering index on `(status, priority, updated_at)` and latency dropped to ~12ms locally.', hoursAgo(4), hoursAgo(4));
    insertActivity.run(3, alexId, 'commented', null, null, null, 'Added a comment', hoursAgo(4));

    insertComment.run(4, adminId, 'Fixed with RFC 4180 quoting and verified spreadsheet formula injection escaping.', hoursAgo(20), hoursAgo(20));
    insertActivity.run(4, adminId, 'commented', null, null, null, 'Added a comment', hoursAgo(20));
  });
}

module.exports = {
  DB_PATH,
  initDatabase,
  withTransaction,
};
