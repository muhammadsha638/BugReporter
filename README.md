# BugReporter

A full-featured Bug & Issue Tracking web application built with **Node.js**, **Express**, and **SQLite 3** (via Node.js 22's built-in `node:sqlite` module — zero native compilation required).

## Features

- **Bug CRUD**: Create, view, edit, and delete bugs with auto-generated keys (`BUG-101`, `BUG-102`, ...), steps to reproduce, expected vs. actual behavior, environment, due date, category, status, priority, severity, and assignee.
- **Search, Filter & Sort**: Keyword search across bug keys, titles, descriptions, and environments; filter by status, priority, severity, category, and assignee/reporter; sort by updated date, created date, priority, severity, status, due date, or title; pagination + RFC 4180 CSV export.
- **Dashboard Summary**: Live KPI cards, clickable breakdown bar charts by status, priority, and severity, team workload overview, recently updated bugs, and recent activity feed.
- **Authentication & Team**: Account registration, sign-in/sign-out with salted `scrypt` password hashing, SHA-256 hashed session tokens stored in SQLite (`HttpOnly; SameSite=Lax` cookies), role-aware delete permissions (`admin` / `member`), and a Team directory page.
- **Comments & Activity Log**: Threaded comments on every bug plus an automatic audit trail logging creations, field-by-field updates, comments, and attachment changes.
- **File & Screenshot Attachments**: Drag-and-drop or click-to-upload up to 5 files (max 10 MB each; safe allowlist of images, PDFs, logs, text, CSV, JSON, MD, ZIP). Image thumbnails preview in an Escape-dismissible lightbox. Files are served only through authenticated endpoints with path-traversal protection.

## Demo Accounts

Seeded automatically on first run:

| Role   | Email                     | Password    |
|--------|---------------------------|-------------|
| Admin  | `admin@bugreporter.local` | `Admin@123` |
| Member | `alex@bugreporter.local`  | `Demo@123`  |
| Member | `priya@bugreporter.local` | `Demo@123`  |

## Requirements

- **Node.js** `>= 22.5.0` (uses built-in `node:sqlite` for SQLite 3)

## Getting Started

```powershell
# Install dependencies (express, multer)
npm install

# Start the server
npm start

# Or with auto-reload during development
npm run dev
```

Open **http://localhost:3000** in your browser.

To wipe and re-seed the local SQLite database:

```powershell
npm run reset-db
npm start
```

## Project Structure

```
d:\Bug-Reporter\
├── server.js               # Express entry point & security headers
├── data/bugreporter.db     # SQLite 3 database (auto-created & seeded)
├── uploads/                # Uploaded attachment storage (UUID filenames)
├── src/
│   ├── db.js               # SQLite 3 schema, WAL, foreign keys, seed data
│   ├── auth.js             # scrypt hashing & SQLite-backed sessions
│   ├── helpers.js          # Validation, constants, CSV & file safety helpers
│   └── routes/
│       ├── auth.js         # /api/auth/* & /api/users
│       ├── dashboard.js    # /api/dashboard
│       └── bugs.js         # /api/bugs, comments, attachments, CSV export
└── public/
    ├── index.html          # SPA shell
    ├── css/styles.css      # Responsive UI styling
    └── js/
        ├── api.js          # Fetch API wrapper
        └── app.js          # Client-side state & views
```

## API Overview

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/health` | Health check + SQLite 3 version |
| `POST` | `/api/auth/register` | Create member account & sign in |
| `POST` | `/api/auth/login` | Sign in with email/password |
| `POST` | `/api/auth/logout` | Destroy session & clear cookie |
| `GET` | `/api/auth/me` | Current authenticated user |
| `GET` | `/api/users` | List team members & counts |
| `GET` | `/api/dashboard` | Summary KPIs, breakdowns, activity, workload |
| `GET` | `/api/bugs` | List bugs (search, filters, sort, pagination) |
| `GET` | `/api/bugs/export.csv` | Export filtered bugs to CSV |
| `POST` | `/api/bugs` | Create a bug |
| `GET` | `/api/bugs/:id` | Bug details with comments, attachments, activity |
| `PATCH` | `/api/bugs/:id` | Update bug fields (logs every change) |
| `DELETE` | `/api/bugs/:id` | Delete bug (reporter or admin) |
| `POST` | `/api/bugs/:id/comments` | Add a comment |
| `DELETE` | `/api/comments/:commentId` | Delete a comment (author or admin) |
| `POST` | `/api/bugs/:id/attachments` | Upload 1–5 attachments |
| `GET` | `/api/attachments/:id/file` | Stream or download attachment |
| `DELETE` | `/api/attachments/:id` | Delete attachment |
