'use strict';

const path = require('node:path');
const express = require('express');
const { initDatabase } = require('./src/db');
const { createAuthRouter } = require('./src/routes/auth');
const { createProjectsRouter } = require('./src/routes/projects');
const { createDashboardRouter } = require('./src/routes/dashboard');
const { createBugsRouter } = require('./src/routes/bugs');

const PORT = Number(process.env.PORT) || 3000;
const { db, dbPath } = initDatabase();

const app = express();
app.disable('x-powered-by');

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '1mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  const version = db.prepare('SELECT sqlite_version() AS v').get().v;
  res.json({ status: 'ok', database: 'sqlite3', sqliteVersion: version });
});

// API Routes
app.use('/api', createAuthRouter(db));
app.use('/api', createProjectsRouter(db));
app.use('/api', createDashboardRouter(db));
app.use('/api', createBugsRouter(db));

// Unknown API routes -> 404 JSON
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Static frontend
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

// SPA fallback for non-API GET routes
app.get('*', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Global error handler
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  console.error('Unhandled error:', err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error.' });
});

const MAX_PORT_ATTEMPTS = 50;
let server = null;

function startServer(port, attempt = 0) {
  const srv = app.listen(port, () => {
    server = srv;
    console.log(`BugReporter running at http://localhost:${port}`);
    console.log(`SQLite 3 database: ${dbPath}`);
  });

  srv.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && attempt < MAX_PORT_ATTEMPTS && port < 65535) {
      const nextPort = port + 1;
      console.log(`Port ${port} is already in use, trying port ${nextPort}...`);
      startServer(nextPort, attempt + 1);
      return;
    }
    console.error('Failed to start server:', err);
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    process.exit(1);
  });
}

startServer(PORT);

function shutdown() {
  if (!server) {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
    return;
  }
  server.close(() => {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
