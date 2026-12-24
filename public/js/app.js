/* BugReporter SPA Application */
(function () {
  'use strict';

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

  const CATEGORY_LABELS = {
    bug: 'Bug',
    ui: 'UI',
    performance: 'Performance',
    security: 'Security',
    api: 'API',
    database: 'Database',
    feature: 'Feature',
    other: 'Other',
  };

  const BAR_COLORS = {
    open: '#2563eb',
    in_progress: '#d97706',
    in_review: '#7c3aed',
    resolved: '#059669',
    closed: '#64748b',
    critical: '#dc2626',
    high: '#ea580c',
    medium: '#0284c7',
    low: '#64748b',
    blocker: '#991b1b',
    major: '#ea580c',
    moderate: '#ca8a04',
    minor: '#94a3b8',
  };

  const ACTIVE_PROJECT_KEY = 'br_active_project_id';

  const state = {
    user: null,
    users: [],
    projects: [],
    activeProjectId: (() => {
      const saved = localStorage.getItem(ACTIVE_PROJECT_KEY);
      return saved && /^\d+$/.test(saved) ? Number(saved) : null;
    })(),
    view: 'projects', // projects | dashboard | bugs | assigned | reported | detail | team | profile
    activeBugId: null,
    detailTab: 'comments', // comments | activity
    filters: {
      search: '',
      status: '',
      priority: '',
      severity: '',
      category: '',
      assignee: '',
      reporter: '',
      sort: 'updated_desc',
      page: 1,
      limit: 12,
    },
    pendingModalFiles: [],
    pendingModalUrls: [],
    confirmCallback: null,
  };

  const IMAGE_MIME_EXT = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
  };

  function extractClipboardImages(event) {
    const dt = event.clipboardData;
    if (!dt) return [];
    const results = [];
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    const fromItems = [];
    if (dt.items && dt.items.length > 0) {
      for (const item of dt.items) {
        if (item.kind === 'file' && IMAGE_MIME_EXT[item.type]) {
          const f = item.getAsFile();
          if (f) fromItems.push(f);
        }
      }
    }
    const source = fromItems.length > 0 ? fromItems : Array.from(dt.files || []).filter((f) => IMAGE_MIME_EXT[f.type]);

    source.forEach((file, idx) => {
      const ext = IMAGE_MIME_EXT[file.type] || '.png';
      const hasCustomName = file.name && !/^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
      const filename = hasCustomName ? file.name : `screenshot-${stamp}${source.length > 1 ? `-${idx + 1}` : ''}${ext}`;
      results.push(new File([file], filename, { type: file.type }));
    });

    return results;
  }

  function clearPendingModalFiles() {
    for (const url of state.pendingModalUrls) {
      URL.revokeObjectURL(url);
    }
    state.pendingModalUrls = [];
    state.pendingModalFiles = [];
    const preview = document.getElementById('bf-files-preview');
    if (preview) {
      preview.innerHTML = '';
      preview.classList.add('hidden');
    }
  }

  function renderPendingModalFiles() {
    const preview = document.getElementById('bf-files-preview');
    if (!preview) return;
    for (const url of state.pendingModalUrls) {
      URL.revokeObjectURL(url);
    }
    state.pendingModalUrls = [];

    if (state.pendingModalFiles.length === 0) {
      preview.innerHTML = '';
      preview.classList.add('hidden');
      return;
    }

    preview.classList.remove('hidden');
    preview.innerHTML = state.pendingModalFiles.map((file, idx) => {
      const isImg = Boolean(IMAGE_MIME_EXT[file.type]);
      let thumbHtml;
      if (isImg) {
        const url = URL.createObjectURL(file);
        state.pendingModalUrls.push(url);
        thumbHtml = `<img class="pending-file-thumb" src="${url}" alt="${escapeHtml(file.name)}" />`;
      } else {
        const ext = (file.name.split('.').pop() || 'FILE').slice(0, 5);
        thumbHtml = `<div class="pending-file-ext">${escapeHtml(ext)}</div>`;
      }
      return `
        <div class="pending-file-chip">
          ${thumbHtml}
          <div class="pending-file-meta">
            <div class="pending-file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
            <div class="pending-file-size">${formatBytes(file.size)}</div>
          </div>
          <button type="button" class="pending-file-remove" data-remove-pending="${idx}" title="Remove">&times;</button>
        </div>
      `;
    }).join('');

    preview.querySelectorAll('[data-remove-pending]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removePending);
        state.pendingModalFiles.splice(idx, 1);
        renderPendingModalFiles();
      });
    });
  }

  function addPendingModalFiles(files) {
    const maxFiles = 5;
    const maxSize = 10 * 1024 * 1024;
    let added = 0;

    for (const file of files) {
      if (state.pendingModalFiles.length >= maxFiles) {
        showToast('Maximum 5 attachments allowed per bug.', 'error');
        break;
      }
      if (file.size > maxSize) {
        showToast(`"${file.name}" exceeds the 10 MB limit.`, 'error');
        continue;
      }
      state.pendingModalFiles.push(file);
      added++;
    }

    renderPendingModalFiles();
    return added;
  }

  // ---------- Utility Helpers ----------
  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function initials(name) {
    if (!name) return '?';
    const parts = String(name).trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function timeAgo(iso) {
    if (!iso) return '';
    const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return new Date(iso).toLocaleDateString();
  }

  function formatDate(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function statusBadge(status) {
    const label = STATUS_LABELS[status] || status;
    return `<span class="badge status-${escapeHtml(status)}"><span class="badge-dot"></span>${escapeHtml(label)}</span>`;
  }

  function priorityBadge(priority) {
    const label = PRIORITY_LABELS[priority] || priority;
    return `<span class="badge priority-${escapeHtml(priority)}">${escapeHtml(label)}</span>`;
  }

  function severityBadge(severity) {
    const label = SEVERITY_LABELS[severity] || severity;
    return `<span class="badge severity-${escapeHtml(severity)}">${escapeHtml(label)}</span>`;
  }

  function avatarHtml(name, color, extraClass = '') {
    return `<span class="avatar ${extraClass}" style="background:${escapeHtml(color || '#4f46e5')}">${escapeHtml(initials(name))}</span>`;
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    const modal = id ? document.getElementById(id) : null;
    if (!modal) return;
    modal.classList.add('hidden');
    modal.querySelector('.modal-panel')?.classList.remove('modal-static-bounce');
  }

  function bounceModal(modal) {
    const panel = modal?.querySelector('.modal-panel');
    if (!panel) return;
    panel.classList.remove('modal-static-bounce');
    void panel.offsetWidth; // restart animation on repeated outside clicks
    panel.classList.add('modal-static-bounce');
  }

  function confirmAction(title, message, okLabel, onConfirm) {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    document.getElementById('confirm-ok-btn').textContent = okLabel || 'Confirm';
    state.confirmCallback = onConfirm;
    openModal('confirm-modal');
  }

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  }

  function debounce(fn, delay) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  // ---------- Activity Description Formatter ----------
  function formatActivitySentence(item) {
    const actor = `<strong>${escapeHtml(item.user_name)}</strong>`;
    if (item.action === 'created') {
      return `${actor} created ${escapeHtml(item.details || item.new_value || 'this bug')}`;
    }
    if (item.action === 'commented') {
      return `${actor} added a comment`;
    }
    if (item.action === 'comment_deleted') {
      return `${actor} removed a comment`;
    }
    if (item.action === 'attached') {
      return `${actor} attached <strong>${escapeHtml(item.new_value || 'a file')}</strong>`;
    }
    if (item.action === 'attachment_deleted') {
      return `${actor} removed attachment <strong>${escapeHtml(item.old_value || 'a file')}</strong>`;
    }
    if (item.action === 'updated') {
      if (item.details) return `${actor} ${escapeHtml(item.details.toLowerCase())}`;
      const fieldLabel = String(item.field || 'field').replace(/_/g, ' ');
      const fromVal = item.old_value ? `<code>${escapeHtml(String(item.old_value).replace(/_/g, ' '))}</code>` : 'none';
      const toVal = item.new_value ? `<code>${escapeHtml(String(item.new_value).replace(/_/g, ' '))}</code>` : 'none';
      return `${actor} changed <strong>${escapeHtml(fieldLabel)}</strong> from ${fromVal} to ${toVal}`;
    }
    return `${actor} ${escapeHtml(item.action)}`;
  }

  // ---------- URL Routing ----------
  function defaultFilters() {
    return {
      search: '',
      status: '',
      priority: '',
      severity: '',
      category: '',
      assignee: '',
      reporter: '',
      sort: 'updated_desc',
      page: 1,
      limit: 12,
    };
  }

  function buildFilterQuery(filters, view) {
    const qs = new URLSearchParams();
    if (filters.search) qs.set('search', filters.search);
    if (filters.status) qs.set('status', filters.status);
    if (filters.priority) qs.set('priority', filters.priority);
    if (filters.severity) qs.set('severity', filters.severity);
    if (filters.category) qs.set('category', filters.category);
    if (view === 'bugs' && filters.assignee) qs.set('assignee', filters.assignee);
    if (filters.sort && filters.sort !== 'updated_desc') qs.set('sort', filters.sort);
    if (filters.page && Number(filters.page) > 1) qs.set('page', String(filters.page));
    const str = qs.toString();
    return str ? `?${str}` : '';
  }

  const AVATAR_COLOR_OPTIONS = [
    '#4f46e5', '#0891b2', '#059669', '#d97706',
    '#dc2626', '#7c3aed', '#db2777', '#2563eb',
  ];

  function buildRouteUrl(view, opts = {}) {
    if (view === 'projects') return '/projects';
    if (view === 'dashboard') return '/dashboard';
    if (view === 'team') return '/team';
    if (view === 'profile') return '/profile';
    if (view === 'detail' && opts.bugId) {
      return opts.tab === 'activity' ? `/bugs/${opts.bugId}/activity` : `/bugs/${opts.bugId}`;
    }
    if (view === 'bugs' || view === 'assigned' || view === 'reported') {
      const f = opts.filters || state.filters;
      return `/${view}${buildFilterQuery(f, view)}`;
    }
    return '/dashboard';
  }

  function parseLocation() {
    const rawPath = window.location.pathname.replace(/\/+$/, '') || '/';
    const params = new URLSearchParams(window.location.search);

    if (rawPath === '/login' || rawPath === '/register') return { view: 'login', next: params.get('next') || '' };
    if (rawPath === '/projects') return { view: 'projects' };
    if (rawPath === '/' || rawPath === '/dashboard') return { view: 'dashboard' };
    if (rawPath === '/team') return { view: 'team' };
    if (rawPath === '/profile') return { view: 'profile' };

    const detailMatch = rawPath.match(/^\/bugs\/(\d+)(?:\/(activity|comments))?$/);
    if (detailMatch) {
      return {
        view: 'detail',
        bugId: Number(detailMatch[1]),
        tab: detailMatch[2] === 'activity' ? 'activity' : 'comments',
      };
    }

    if (rawPath === '/bugs' || rawPath === '/assigned' || rawPath === '/reported') {
      const filters = defaultFilters();
      filters.search = params.get('search') || '';
      filters.status = params.get('status') || '';
      filters.priority = params.get('priority') || '';
      filters.severity = params.get('severity') || '';
      filters.category = params.get('category') || '';
      filters.sort = params.get('sort') || 'updated_desc';
      filters.page = Math.max(1, parseInt(params.get('page'), 10) || 1);
      if (rawPath === '/assigned') {
        filters.assignee = 'me';
      } else if (rawPath === '/reported') {
        filters.reporter = 'me';
      } else {
        filters.assignee = params.get('assignee') || '';
      }
      return { view: rawPath.slice(1), filters };
    }

    return { view: 'dashboard' };
  }

  function syncUrl(url, replace = false) {
    if (window.location.pathname + window.location.search === url) return;
    if (replace) {
      window.history.replaceState(null, '', url);
    } else {
      window.history.pushState(null, '', url);
    }
  }

  function updateDocumentTitle(title) {
    document.title = title ? `${title} — BugReporter` : 'BugReporter — Issue & Bug Tracker';
  }

  // ---------- Auth & Boot ----------
  function showAuthScreen(replaceUrl = true) {
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('projects-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-error').classList.add('hidden');
    const currentNext = new URLSearchParams(window.location.search).get('next');
    syncUrl(currentNext ? `/login?next=${encodeURIComponent(currentNext)}` : '/login', replaceUrl);
    updateDocumentTitle('Sign In');
    loadQuickLoginAccounts();
  }

  async function completeLogin(user, nextUrl) {
    state.user = user;
    await refreshProjects();
    if (nextUrl && nextUrl.startsWith('/') && !nextUrl.startsWith('//') && nextUrl !== '/login' && nextUrl !== '/dashboard' && nextUrl !== '/') {
      showAppShell();
      await refreshUsersAndCounts();
      syncUrl(nextUrl, true);
      const route = parseLocation();
      await navigate(route.view === 'login' ? 'projects' : route.view, { ...route, replaceHistory: true });
    } else {
      await navigate('projects', { replaceHistory: true });
    }
  }

  async function loadQuickLoginAccounts() {
    const section = document.getElementById('quick-login-section');
    const list = document.getElementById('quick-login-list');
    if (!section || !list) return;

    try {
      const res = await API.quickAccounts();
      const accounts = Array.isArray(res?.accounts) ? res.accounts : [];
      if (!res?.enabled || accounts.length === 0) {
        section.classList.add('hidden');
        list.innerHTML = '';
        return;
      }

      list.innerHTML = accounts.map((acc) => `
        <button type="button" class="demo-pill" data-quick-login="${acc.id}">
          <span class="quick-user-info">
            ${avatarHtml(acc.name, acc.avatar_color, 'avatar-sm')}
            <span class="quick-user-meta">
              <span class="quick-user-name">${escapeHtml(acc.name)}</span>
              <span class="quick-user-email">${escapeHtml(acc.email)}</span>
            </span>
          </span>
          <span class="quick-role-badge ${acc.role === 'admin' ? 'role-admin' : ''}">${escapeHtml(acc.role)}</span>
        </button>
      `).join('');

      list.querySelectorAll('[data-quick-login]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const errBox = document.getElementById('auth-error');
          errBox.classList.add('hidden');
          const submitBtn = document.getElementById('login-submit');
          const allPills = list.querySelectorAll('[data-quick-login]');
          allPills.forEach((p) => { p.disabled = true; });
          submitBtn.disabled = true;
          try {
            const nextUrl = new URLSearchParams(window.location.search).get('next');
            const loginRes = await API.quickLogin(Number(btn.dataset.quickLogin));
            await completeLogin(loginRes.user, nextUrl);
          } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
          } finally {
            allPills.forEach((p) => { p.disabled = false; });
            submitBtn.disabled = false;
          }
        });
      });

      section.classList.remove('hidden');
    } catch {
      section.classList.add('hidden');
    }
  }

  function getActiveProject() {
    if (!state.activeProjectId) return null;
    return state.projects.find((p) => p.id === state.activeProjectId) || null;
  }

  function setActiveProject(projectId) {
    state.activeProjectId = projectId ? Number(projectId) : null;
    if (state.activeProjectId) {
      localStorage.setItem(ACTIVE_PROJECT_KEY, String(state.activeProjectId));
    } else {
      localStorage.removeItem(ACTIVE_PROJECT_KEY);
    }
    updateSidebarProject();
  }

  function updateSidebarProject() {
    const proj = getActiveProject();
    const dot = document.getElementById('sidebar-project-dot');
    const nameEl = document.getElementById('sidebar-project-name');
    const keyEl = document.getElementById('sidebar-project-key');
    if (!dot || !nameEl || !keyEl) return;
    if (proj) {
      dot.style.background = proj.color || '#4f46e5';
      nameEl.textContent = proj.name;
      keyEl.textContent = proj.project_key;
    } else {
      dot.style.background = '#94a3b8';
      nameEl.textContent = 'Select Project';
      keyEl.textContent = '—';
    }
  }

  function showProjectsScreenShell() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('projects-screen').classList.remove('hidden');

    const av = document.getElementById('projects-avatar');
    av.textContent = initials(state.user.name);
    av.style.background = state.user.avatar_color || '#4f46e5';
    document.getElementById('projects-user-name').textContent = state.user.name;
  }

  function showAppShell() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('projects-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');

    const av = document.getElementById('sidebar-avatar');
    av.textContent = initials(state.user.name);
    av.style.background = state.user.avatar_color || '#4f46e5';
    document.getElementById('sidebar-user-name').textContent = state.user.name;
    document.getElementById('sidebar-user-role').textContent = state.user.role;
    updateSidebarProject();
  }

  async function refreshProjects() {
    try {
      const res = await API.listProjects();
      state.projects = res.projects || [];
      if (state.activeProjectId && !state.projects.some((p) => p.id === state.activeProjectId)) {
        setActiveProject(null);
      }
      updateSidebarProject();
    } catch {
      // handled elsewhere
    }
  }

  async function refreshUsersAndCounts() {
    try {
      const [usersRes, dashRes] = await Promise.all([
        API.getUsers(),
        API.getDashboard(state.activeProjectId || undefined),
      ]);
      state.users = usersRes.users || [];
      document.getElementById('nav-count-all').textContent = dashRes.summary.total;
      document.getElementById('nav-count-assigned').textContent = dashRes.summary.my_open_assigned;
    } catch {
      // handled elsewhere
    }
  }

  function populateAssigneeSelect(selectEl, includeUnassignedLabel = 'Unassigned', includeMe = false) {
    const currentVal = selectEl.value;
    let html = `<option value="">${escapeHtml(includeUnassignedLabel)}</option>`;
    if (includeMe) {
      html += `<option value="me">Assigned to me</option>`;
      html += `<option value="unassigned">Unassigned only</option>`;
    }
    for (const u of state.users) {
      html += `<option value="${u.id}">${escapeHtml(u.name)}</option>`;
    }
    selectEl.innerHTML = html;
    selectEl.value = currentVal;
  }

  // ---------- Navigation ----------
  function setActiveNav(navKey) {
    document.querySelectorAll('.nav-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === navKey);
    });
  }

  async function navigate(view, opts = {}) {
    closeMobileSidebar();
    state.view = view;
    const skipHistory = Boolean(opts.skipHistory);
    const replaceHistory = Boolean(opts.replaceHistory);

    if (view === 'projects') {
      showProjectsScreenShell();
      updateDocumentTitle('Select Project');
      if (!skipHistory) syncUrl('/projects', replaceHistory);
      await renderProjectsScreen();
      return;
    }

    // Require an active project for dashboard/bug views
    if ((view === 'dashboard' || view === 'bugs' || view === 'assigned' || view === 'reported') && !getActiveProject()) {
      await refreshProjects();
      if (!getActiveProject()) {
        state.view = 'projects';
        showProjectsScreenShell();
        updateDocumentTitle('Select Project');
        if (!skipHistory) syncUrl('/projects', true);
        await renderProjectsScreen();
        return;
      }
    }

    showAppShell();

    if (view === 'dashboard') {
      setActiveNav('dashboard');
      updateDocumentTitle('Dashboard');
      if (!skipHistory) syncUrl('/dashboard', replaceHistory);
      await renderDashboard();
    } else if (view === 'bugs' || view === 'assigned' || view === 'reported') {
      setActiveNav(view);
      if (opts.filters) {
        state.filters = { ...defaultFilters(), ...opts.filters };
      } else if (opts.resetFilters) {
        state.filters = defaultFilters();
      }
      if (opts.preset) {
        Object.assign(state.filters, opts.preset, { page: 1 });
      }
      if (view === 'assigned') {
        state.filters.assignee = 'me';
        state.filters.reporter = '';
        updateDocumentTitle('Assigned to Me');
      } else if (view === 'reported') {
        state.filters.reporter = 'me';
        state.filters.assignee = '';
        updateDocumentTitle('Reported by Me');
      } else {
        updateDocumentTitle('All Bugs');
      }
      document.getElementById('global-search-input').value = state.filters.search;
      if (!skipHistory) {
        syncUrl(buildRouteUrl(view, { filters: state.filters }), replaceHistory);
      }
      await renderBugList();
    } else if (view === 'detail' && opts.bugId) {
      state.activeBugId = opts.bugId;
      state.detailTab = opts.tab === 'activity' ? 'activity' : 'comments';
      setActiveNav('bugs');
      if (!skipHistory) {
        syncUrl(buildRouteUrl('detail', { bugId: opts.bugId, tab: state.detailTab }), replaceHistory);
      }
      await renderBugDetail(opts.bugId);
    } else if (view === 'team') {
      setActiveNav('team');
      updateDocumentTitle('Team');
      if (!skipHistory) syncUrl('/team', replaceHistory);
      await renderTeam();
    } else if (view === 'profile') {
      setActiveNav('profile');
      updateDocumentTitle('Profile Settings');
      if (!skipHistory) syncUrl('/profile', replaceHistory);
      await renderProfile();
    }
  }

  // ---------- Render: Projects Selection Card View ----------
  async function renderProjectsScreen() {
    const grid = document.getElementById('projects-grid');
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p>Loading projects…</p></div>`;

    try {
      const res = await API.listProjects();
      state.projects = res.projects || [];
      const isAdmin = state.user.role === 'admin';

      const cardsHtml = state.projects.map((p) => {
        const isActive = state.activeProjectId === p.id;
        const total = p.total_bugs || 0;
        const open = p.open_bugs || 0;
        const active = p.in_progress_bugs || 0;
        const done = p.resolved_bugs || 0;
        const critical = p.critical_active || 0;
        const color = p.color || '#4f46e5';
        const statusPillClass = open > 0 ? 'pc-pill-crimson' : 'pc-pill-green';
        const bannerBg = p.has_image
          ? `<img class="project-banner-img" src="${API.projectImageUrl(p.id, p.image_version)}" alt="${escapeHtml(p.name)}" loading="lazy" />`
          : `<div class="project-banner-pattern"></div>
             <svg class="project-banner-watermark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
               <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>
             </svg>`;
        return `
          <div class="project-card ${isActive ? 'project-card-active' : ''}" data-select-project="${p.id}" style="--proj-color:${escapeHtml(color)}">
            <div class="project-card-banner ${p.has_image ? 'has-image' : ''}">
              ${bannerBg}
              <div class="project-banner-top">
                <div class="project-card-identity">
                  <span class="pc-badge ${statusPillClass}">${open} Open</span>
                  ${critical > 0 ? `
                    <span class="pc-icon-badge" title="${critical} Critical active bug${critical === 1 ? '' : 's'}" aria-label="${critical} Critical">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/></svg>
                    </span>
                  ` : ''}
                  ${isActive ? `<span class="pc-badge pc-pill-white">Active</span>` : ''}
                </div>
                <span class="pc-badge pc-pill-navy">${escapeHtml(p.project_key)}</span>
              </div>
              <div class="project-banner-bottom">
                <span class="pc-badge pc-pill-teal">${total} Issue${total === 1 ? '' : 's'}</span>
                <div class="project-card-actions">
                  <button type="button" class="pc-white-circle-btn" data-edit-project="${p.id}" title="Edit project" aria-label="Edit ${escapeHtml(p.name)}">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                  </button>
                  ${isAdmin ? `
                    <button type="button" class="pc-white-circle-btn ${total > 0 ? 'pc-white-circle-btn-locked' : 'pc-white-circle-btn-danger'}" data-delete-project="${p.id}" ${total > 0 ? 'aria-disabled="true"' : ''} title="${total > 0 ? `Cannot delete: ${total} bug${total === 1 ? '' : 's'} exist in this project` : 'Delete project'}" aria-label="Delete ${escapeHtml(p.name)}">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                    </button>
                  ` : ''}
                </div>
              </div>
            </div>
            <div class="project-card-body">
              <div class="project-card-meta-top">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
                <span class="project-card-desc">${escapeHtml(p.description || 'Bug tracking workspace for this project.')}</span>
              </div>
              <h2 class="project-card-title">${escapeHtml(p.name)}</h2>
              <div class="project-card-owner-row">
                <span class="project-owner-info">
                  ${avatarHtml(p.created_by_name || p.name, color, 'project-owner-avatar')}
                  <span>${escapeHtml(p.created_by_name || 'Workspace')}</span>
                </span>
                <span class="project-date-info">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>
                  <span>${p.last_updated ? timeAgo(p.last_updated) : 'New'}</span>
                </span>
              </div>
            </div>
            <div class="project-card-footer">
              <span class="project-footer-stat" title="Open bugs">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>
                <span>${open} Open</span>
              </span>
              <span class="project-footer-stat" title="In progress / review">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                <span>${active} Active</span>
              </span>
              <span class="project-footer-stat" title="Resolved & closed">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>
                <span>${done} Done</span>
              </span>
            </div>
          </div>
        `;
      }).join('');

      grid.innerHTML = `
        ${cardsHtml}
        <button type="button" class="project-card project-card-create" id="grid-new-project-card">
          <div class="project-create-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
          </div>
          <div class="project-create-title">New Project</div>
          <div class="project-create-sub">Create a new bug tracking workspace</div>
        </button>
      `;

      grid.querySelectorAll('[data-select-project]').forEach((card) => {
        card.addEventListener('click', async () => {
          setActiveProject(Number(card.dataset.selectProject));
          await refreshUsersAndCounts();
          await navigate('dashboard');
        });
      });

      grid.querySelectorAll('[data-edit-project]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const proj = state.projects.find((p) => p.id === Number(btn.dataset.editProject));
          if (proj) openProjectModal(proj);
        });
      });

      grid.querySelectorAll('[data-delete-project]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const proj = state.projects.find((p) => p.id === Number(btn.dataset.deleteProject));
          if (!proj) return;
          const bugCount = Number(proj.total_bugs) || 0;
          if (bugCount > 0) {
            showToast(
              `Cannot delete "${proj.name}" because it contains ${bugCount} bug${bugCount === 1 ? '' : 's'}. Delete all bugs in this project first.`,
              'error'
            );
            return;
          }
          confirmAction(
            `Delete "${proj.name}"?`,
            `This will permanently delete project ${proj.project_key}. This action cannot be undone.`,
            'Delete Project',
            async () => {
              await API.deleteProject(proj.id);
              if (state.activeProjectId === proj.id) setActiveProject(null);
              showToast(`Deleted project "${proj.name}"`, 'success');
              await renderProjectsScreen();
            }
          );
        });
      });

      grid.querySelector('#grid-new-project-card').addEventListener('click', () => openProjectModal());
    } catch (err) {
      grid.innerHTML = `<div class="alert alert-error" style="grid-column:1/-1;">${escapeHtml(err.message)}</div>`;
    }
  }

  let projectModalColor = '#4f46e5';
  let pendingProjectImage = null;
  let pendingProjectImageUrl = null;
  let removeExistingProjectImage = false;

  function setProjectImagePreview(srcUrl) {
    const img = document.getElementById('pf-image-preview');
    const ph = document.getElementById('pf-image-placeholder');
    const actions = document.getElementById('pf-image-actions');
    if (srcUrl) {
      img.src = srcUrl;
      img.classList.remove('hidden');
      ph.classList.add('hidden');
      actions.classList.remove('hidden');
    } else {
      img.src = '';
      img.classList.add('hidden');
      ph.classList.remove('hidden');
      actions.classList.add('hidden');
    }
  }

  function clearPendingProjectImage() {
    if (pendingProjectImageUrl) {
      URL.revokeObjectURL(pendingProjectImageUrl);
      pendingProjectImageUrl = null;
    }
    pendingProjectImage = null;
    const input = document.getElementById('pf-image');
    if (input) input.value = '';
  }

  function selectPendingProjectImage(file) {
    if (!file) return;
    if (!IMAGE_MIME_EXT[file.type]) {
      showToast('Only PNG, JPG, GIF, and WebP images are allowed.', 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      showToast('Project image must be 10 MB or smaller.', 'error');
      return;
    }
    clearPendingProjectImage();
    pendingProjectImage = file;
    removeExistingProjectImage = false;
    pendingProjectImageUrl = URL.createObjectURL(file);
    setProjectImagePreview(pendingProjectImageUrl);
  }

  function openProjectModal(project = null) {
    const form = document.getElementById('project-form');
    form.reset();
    clearPendingProjectImage();
    removeExistingProjectImage = false;
    document.getElementById('project-form-error').classList.add('hidden');
    const keyGroup = document.getElementById('pf-key-group');
    const keyInput = document.getElementById('pf-key');

    if (project) {
      document.getElementById('project-modal-title').textContent = `Edit ${project.project_key}`;
      document.getElementById('pf-submit').textContent = 'Save Changes';
      document.getElementById('pf-id').value = project.id;
      document.getElementById('pf-name').value = project.name || '';
      keyInput.value = project.project_key || '';
      keyInput.disabled = true;
      keyGroup.classList.add('hidden');
      document.getElementById('pf-description').value = project.description || '';
      projectModalColor = (project.color || '#4f46e5').toLowerCase();
      setProjectImagePreview(project.has_image ? API.projectImageUrl(project.id, project.image_version) : '');
    } else {
      document.getElementById('project-modal-title').textContent = 'Create New Project';
      document.getElementById('pf-submit').textContent = 'Create Project';
      document.getElementById('pf-id').value = '';
      keyInput.disabled = false;
      keyGroup.classList.remove('hidden');
      projectModalColor = '#4f46e5';
      setProjectImagePreview('');
    }

    const swatchesEl = document.getElementById('pf-color-swatches');
    swatchesEl.innerHTML = AVATAR_COLOR_OPTIONS.map((hex) => `
      <button
        type="button"
        class="color-swatch ${hex.toLowerCase() === projectModalColor ? 'active' : ''}"
        data-pcolor="${hex}"
        style="background:${hex}"
        aria-label="Select color ${hex}"
      ></button>
    `).join('');
    swatchesEl.querySelectorAll('[data-pcolor]').forEach((btn) => {
      btn.addEventListener('click', () => {
        projectModalColor = btn.dataset.pcolor.toLowerCase();
        swatchesEl.querySelectorAll('[data-pcolor]').forEach((s) => s.classList.toggle('active', s === btn));
      });
    });

    openModal('project-modal');
    setTimeout(() => document.getElementById('pf-name').focus(), 40);
  }

  // ---------- Render: Dashboard ----------
  async function renderDashboard() {
    const main = document.getElementById('main-content');
    main.innerHTML = `<div class="empty-state"><p>Loading dashboard…</p></div>`;

    try {
      const data = await API.getDashboard(state.activeProjectId || undefined);
      const proj = getActiveProject();
      const s = data.summary;
      document.getElementById('nav-count-all').textContent = s.total;
      document.getElementById('nav-count-assigned').textContent = s.my_open_assigned;

      const buildBars = (map, labels, filterKey) => {
        const entries = Object.entries(map);
        const maxVal = Math.max(1, ...entries.map(([, v]) => v));
        return entries.map(([key, count]) => {
          const pct = Math.round((count / maxVal) * 100);
          return `
            <div class="bar-row" data-jump-filter="${escapeHtml(filterKey)}" data-jump-value="${escapeHtml(key)}">
              <div class="bar-meta">
                <span class="bar-label">${escapeHtml(labels[key] || key)}</span>
                <span class="bar-count">${count}</span>
              </div>
              <div class="bar-track">
                <div class="bar-fill" style="width:${count === 0 ? 0 : Math.max(6, pct)}%; background:${BAR_COLORS[key] || '#4f46e5'}"></div>
              </div>
            </div>
          `;
        }).join('');
      };

      const recentBugsHtml = data.recentBugs.length
        ? data.recentBugs.map((b) => `
            <tr class="bug-row-clickable" data-open-bug="${b.id}">
              <td><span class="bug-key">${escapeHtml(b.bug_key)}</span></td>
              <td class="bug-title-cell">
                <div class="bug-title-text">${escapeHtml(b.title)}</div>
                <div class="bug-meta-inline">${escapeHtml(CATEGORY_LABELS[b.category] || b.category)} · Updated ${timeAgo(b.updated_at)}</div>
              </td>
              <td>${statusBadge(b.status)}</td>
              <td>${priorityBadge(b.priority)}</td>
            </tr>
          `).join('')
        : `<tr><td colspan="4" class="empty-state">No bugs reported yet.</td></tr>`;

      const activityHtml = data.recentActivity.length
        ? data.recentActivity.map((al) => `
            <div class="activity-item">
              ${avatarHtml(al.user_name, al.user_color, 'avatar-sm')}
              <div class="activity-text">
                ${formatActivitySentence(al)}
                <div class="bug-meta-inline">
                  <a href="/bugs/${al.bug_id}" data-open-bug="${al.bug_id}">${escapeHtml(al.bug_key)}</a> · ${timeAgo(al.created_at)}
                </div>
              </div>
            </div>
          `).join('')
        : `<p class="unassigned-text">No recent activity yet.</p>`;

      const workloadHtml = data.workload.map((w) => `
        <div class="workload-row">
          <div class="assignee-cell">
            ${avatarHtml(w.name, w.avatar_color, 'avatar-sm')}
            <strong>${escapeHtml(w.name)}</strong>
          </div>
          <div style="font-size:12.5px; color:var(--text-muted)">
            <strong style="color:var(--text)">${w.active_count || 0}</strong> active · ${w.done_count || 0} done
          </div>
        </div>
      `).join('');

      main.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">${proj ? `${escapeHtml(proj.name)} — Dashboard` : 'Dashboard'}</h1>
            <p class="page-subtitle">Overview of reported bugs, priorities, and recent activity${proj ? ` for ${escapeHtml(proj.project_key)}` : ''}.</p>
          </div>
          <div class="header-actions">
            <a href="/projects" class="btn btn-secondary" id="dash-switch-proj">Switch Project</a>
            <button type="button" class="btn btn-secondary" id="dash-view-all-btn">View All Bugs</button>
          </div>
        </div>

        <section class="kpi-grid">
          <button type="button" class="kpi-card kpi-primary" data-jump-all="1">
            <div class="kpi-label">Total Bugs</div>
            <div class="kpi-value">${s.total}</div>
            <div class="kpi-foot">${s.unassigned_active} active unassigned</div>
          </button>
          <button type="button" class="kpi-card kpi-info" data-jump-filter="status" data-jump-value="open">
            <div class="kpi-label">Open</div>
            <div class="kpi-value">${s.open}</div>
            <div class="kpi-foot">Awaiting triage or fix</div>
          </button>
          <button type="button" class="kpi-card kpi-warning" data-jump-filter="status" data-jump-value="in_progress">
            <div class="kpi-label">In Progress</div>
            <div class="kpi-value">${s.in_progress}</div>
            <div class="kpi-foot">${s.in_review} in review</div>
          </button>
          <button type="button" class="kpi-card kpi-danger" data-jump-filter="priority" data-jump-value="critical">
            <div class="kpi-label">High / Critical Active</div>
            <div class="kpi-value">${s.urgent_active}</div>
            <div class="kpi-foot">Needs urgent attention</div>
          </button>
          <button type="button" class="kpi-card kpi-success" data-jump-filter="status" data-jump-value="resolved">
            <div class="kpi-label">Resolved &amp; Closed</div>
            <div class="kpi-value">${s.resolved + s.closed}</div>
            <div class="kpi-foot">${s.resolved} resolved · ${s.closed} closed</div>
          </button>
        </section>

        <section class="dashboard-charts-grid">
          <div class="card">
            <div class="card-header"><h2 class="card-title">By Status</h2></div>
            <div class="card-body"><div class="bar-list">${buildBars(data.byStatus, STATUS_LABELS, 'status')}</div></div>
          </div>
          <div class="card">
            <div class="card-header"><h2 class="card-title">By Priority</h2></div>
            <div class="card-body"><div class="bar-list">${buildBars(data.byPriority, PRIORITY_LABELS, 'priority')}</div></div>
          </div>
          <div class="card">
            <div class="card-header"><h2 class="card-title">By Severity</h2></div>
            <div class="card-body"><div class="bar-list">${buildBars(data.bySeverity, SEVERITY_LABELS, 'severity')}</div></div>
          </div>
        </section>

        <section class="dashboard-bottom-grid">
          <div class="card">
            <div class="card-header">
              <h2 class="card-title">Recently Updated Bugs</h2>
              <button type="button" class="btn btn-ghost btn-sm" id="dash-recent-all">See all</button>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>Key</th><th>Title</th><th>Status</th><th>Priority</th></tr>
                </thead>
                <tbody>${recentBugsHtml}</tbody>
              </table>
            </div>
          </div>

          <div style="display:flex; flex-direction:column; gap:16px;">
            <div class="card">
              <div class="card-header"><h2 class="card-title">Recent Activity</h2></div>
              <div class="card-body"><div class="activity-list">${activityHtml}</div></div>
            </div>
            <div class="card">
              <div class="card-header"><h2 class="card-title">Team Workload</h2></div>
              <div class="card-body"><div class="workload-list">${workloadHtml}</div></div>
            </div>
          </div>
        </section>
      `;

      main.querySelector('#dash-switch-proj')?.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        navigate('projects');
      });
      main.querySelector('#dash-view-all-btn')?.addEventListener('click', () => navigate('bugs', { resetFilters: true }));
      main.querySelector('#dash-recent-all')?.addEventListener('click', () => navigate('bugs', { resetFilters: true }));

      main.querySelectorAll('[data-jump-all]').forEach((el) => {
        el.addEventListener('click', () => navigate('bugs', { resetFilters: true }));
      });
      main.querySelectorAll('[data-jump-filter]').forEach((el) => {
        el.addEventListener('click', () => {
          navigate('bugs', {
            resetFilters: true,
            preset: { [el.dataset.jumpFilter]: el.dataset.jumpValue },
          });
        });
      });
      main.querySelectorAll('[data-open-bug]').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.preventDefault();
          navigate('detail', { bugId: Number(el.dataset.openBug) });
        });
      });
    } catch (err) {
      main.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  }

  // ---------- Render: Bug List ----------
  async function renderBugList() {
    const main = document.getElementById('main-content');
    const heading =
      state.view === 'assigned'
        ? { title: 'Assigned to Me', sub: 'Bugs currently assigned to your account.' }
        : state.view === 'reported'
          ? { title: 'Reported by Me', sub: 'Bugs you have submitted to the tracker.' }
          : { title: 'All Bugs', sub: 'Search, filter, sort, and manage all tracked issues.' };

    const f = state.filters;
    const csvUrl = API.exportCsvUrl({ ...f, project_id: state.activeProjectId || undefined });

    main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">${heading.title}</h1>
          <p class="page-subtitle">${heading.sub}</p>
        </div>
        <div class="header-actions">
          <a href="${escapeHtml(csvUrl)}" class="btn btn-secondary" download>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
            Export CSV
          </a>
        </div>
      </div>

      <div class="card">
        <div class="filters-bar">
          <input type="search" id="f-search" placeholder="Filter by keyword or key…" value="${escapeHtml(f.search)}" />
          <select id="f-status">
            <option value="">All Statuses</option>
            ${Object.entries(STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <select id="f-priority">
            <option value="">All Priorities</option>
            ${Object.entries(PRIORITY_LABELS).map(([k, v]) => `<option value="${k}" ${f.priority === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <select id="f-severity">
            <option value="">All Severities</option>
            ${Object.entries(SEVERITY_LABELS).map(([k, v]) => `<option value="${k}" ${f.severity === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <select id="f-category">
            <option value="">All Categories</option>
            ${Object.entries(CATEGORY_LABELS).map(([k, v]) => `<option value="${k}" ${f.category === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          ${state.view === 'bugs' ? `<select id="f-assignee" title="Filter by assignee"></select>` : ''}
          <select id="f-sort" title="Sort order">
            <option value="updated_desc" ${f.sort === 'updated_desc' ? 'selected' : ''}>Recently Updated</option>
            <option value="created_desc" ${f.sort === 'created_desc' ? 'selected' : ''}>Newest First</option>
            <option value="created_asc" ${f.sort === 'created_asc' ? 'selected' : ''}>Oldest First</option>
            <option value="priority_desc" ${f.sort === 'priority_desc' ? 'selected' : ''}>Priority (High→Low)</option>
            <option value="severity_desc" ${f.sort === 'severity_desc' ? 'selected' : ''}>Severity (Blocker→Minor)</option>
            <option value="status_asc" ${f.sort === 'status_asc' ? 'selected' : ''}>Status</option>
            <option value="title_asc" ${f.sort === 'title_asc' ? 'selected' : ''}>Title (A→Z)</option>
          </select>
          <button type="button" class="btn btn-ghost btn-sm" id="f-clear">Clear</button>
        </div>

        <div id="bugs-table-container">
          <div class="empty-state"><p>Loading bugs…</p></div>
        </div>
      </div>
    `;

    const applyAndLoad = async () => {
      state.filters.page = 1;
      syncUrl(buildRouteUrl(state.view, { filters: state.filters }), true);
      await loadBugsTable();
    };

    const debouncedSearch = debounce(async (val) => {
      state.filters.search = val;
      document.getElementById('global-search-input').value = val;
      await applyAndLoad();
    }, 240);

    const assigneeFilterEl = main.querySelector('#f-assignee');
    if (assigneeFilterEl) {
      populateAssigneeSelect(assigneeFilterEl, 'All Assignees', true);
      assigneeFilterEl.value = f.assignee || '';
    }

    main.querySelector('#f-search').addEventListener('input', (e) => debouncedSearch(e.target.value));
    ['status', 'priority', 'severity', 'category', 'assignee', 'sort'].forEach((key) => {
      const el = main.querySelector(`#f-${key}`);
      if (el) {
        el.addEventListener('change', (e) => {
          state.filters[key] = e.target.value;
          applyAndLoad();
        });
      }
    });

    main.querySelector('#f-clear').addEventListener('click', () => {
      state.filters.search = '';
      state.filters.status = '';
      state.filters.priority = '';
      state.filters.severity = '';
      state.filters.category = '';
      if (state.view === 'bugs') state.filters.assignee = '';
      state.filters.sort = 'updated_desc';
      state.filters.page = 1;
      document.getElementById('global-search-input').value = '';
      syncUrl(buildRouteUrl(state.view, { filters: state.filters }), true);
      renderBugList();
    });

    await loadBugsTable();
  }

  async function loadBugsTable() {
    const container = document.getElementById('bugs-table-container');
    if (!container) return;

    try {
      const scopedFilters = { ...state.filters, project_id: state.activeProjectId || undefined };
      const data = await API.listBugs(scopedFilters);
      const { bugs, pagination } = data;

      const exportBtn = document.querySelector('a[href^="/api/bugs/export.csv"]');
      if (exportBtn) exportBtn.href = API.exportCsvUrl(scopedFilters);

      if (bugs.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <h3>No bugs match your filters</h3>
            <p>Try adjusting your search criteria or report a new bug.</p>
            <button type="button" class="btn btn-primary" id="empty-new-bug">Report Bug</button>
          </div>
        `;
        container.querySelector('#empty-new-bug')?.addEventListener('click', () => openBugModal());
        return;
      }

      const rowsHtml = bugs.map((b) => `
        <tr class="bug-row-clickable" data-open-bug="${b.id}">
          <td><span class="bug-key">${escapeHtml(b.bug_key)}</span></td>
          <td class="bug-title-cell">
            <div class="bug-title-text">${escapeHtml(b.title)}</div>
            <div class="bug-meta-inline">
              <span class="category-tag">${escapeHtml(CATEGORY_LABELS[b.category] || b.category)}</span>
              <span>💬 ${b.comment_count}</span>
              <span>📎 ${b.attachment_count}</span>
            </div>
          </td>
          <td>${statusBadge(b.status)}</td>
          <td>${priorityBadge(b.priority)}</td>
          <td>${severityBadge(b.severity)}</td>
          <td>
            ${b.assignee_name ? `
              <div class="assignee-cell">
                ${avatarHtml(b.assignee_name, b.assignee_color, 'avatar-sm')}
                <span>${escapeHtml(b.assignee_name)}</span>
              </div>
            ` : `<span style="color:var(--text-muted); font-size:12.5px;">Unassigned</span>`}
          </td>
          <td style="white-space:nowrap; color:var(--text-muted); font-size:12.5px;">${timeAgo(b.updated_at)}</td>
        </tr>
      `).join('');

      container.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Bug</th>
                <th>Status</th>
                <th>Priority</th>
                <th>Severity</th>
                <th>Assignee</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="pagination">
          <span>Showing ${(pagination.page - 1) * pagination.limit + 1}–${Math.min(pagination.page * pagination.limit, pagination.total)} of ${pagination.total} bugs</span>
          <div class="pagination-controls">
            <button type="button" class="btn btn-secondary btn-sm" id="pg-prev" ${pagination.page <= 1 ? 'disabled' : ''}>Previous</button>
            <span style="padding:0 6px;">Page ${pagination.page} / ${pagination.totalPages}</span>
            <button type="button" class="btn btn-secondary btn-sm" id="pg-next" ${pagination.page >= pagination.totalPages ? 'disabled' : ''}>Next</button>
          </div>
        </div>
      `;

      container.querySelectorAll('[data-open-bug]').forEach((row) => {
        row.addEventListener('click', () => navigate('detail', { bugId: Number(row.dataset.openBug) }));
      });
      container.querySelector('#pg-prev')?.addEventListener('click', () => {
        if (state.filters.page > 1) {
          state.filters.page--;
          syncUrl(buildRouteUrl(state.view, { filters: state.filters }), true);
          loadBugsTable();
        }
      });
      container.querySelector('#pg-next')?.addEventListener('click', () => {
        if (state.filters.page < pagination.totalPages) {
          state.filters.page++;
          syncUrl(buildRouteUrl(state.view, { filters: state.filters }), true);
          loadBugsTable();
        }
      });
    } catch (err) {
      container.innerHTML = `<div class="alert alert-error" style="margin:16px;">${escapeHtml(err.message)}</div>`;
    }
  }

  // ---------- Render: Bug Detail ----------
  async function renderBugDetail(bugId) {
    const main = document.getElementById('main-content');
    main.innerHTML = `<div class="empty-state"><p>Loading bug details…</p></div>`;

    try {
      const { bug, comments, attachments, activity } = await API.getBug(bugId);
      if (bug.project_id && bug.project_id !== state.activeProjectId) {
        if (state.projects.length === 0) await refreshProjects();
        setActiveProject(bug.project_id);
        await refreshUsersAndCounts();
      }
      updateDocumentTitle(`${bug.bug_key} · ${bug.title}`);
      const canDeleteBug = state.user.role === 'admin' || bug.reporter_id === state.user.id;

      const attachmentsHtml = attachments.length
        ? `<div class="attachments-grid">
            ${attachments.map((att) => {
          const isImg = att.mime_type.startsWith('image/');
          const ext = (att.original_name.split('.').pop() || 'FILE').slice(0, 6);
          const canDel = state.user.role === 'admin' || att.user_id === state.user.id || bug.reporter_id === state.user.id;
          return `
                <div class="attachment-card">
                  <div class="attachment-preview" ${isImg ? `data-preview-img="${API.attachmentUrl(att.id)}" data-preview-name="${escapeHtml(att.original_name)}"` : `data-open-file="${API.attachmentUrl(att.id)}"`}>
                    ${isImg
              ? `<img src="${API.attachmentUrl(att.id)}" alt="${escapeHtml(att.original_name)}" loading="lazy" />`
              : `<span class="attachment-file-icon">${escapeHtml(ext)}</span>`}
                  </div>
                  <div class="attachment-info">
                    <div class="attachment-name" title="${escapeHtml(att.original_name)}">${escapeHtml(att.original_name)}</div>
                    <div class="attachment-meta">${formatBytes(att.size_bytes)} · ${escapeHtml(att.user_name)}</div>
                  </div>
                  <div class="attachment-actions">
                    <a href="${API.attachmentUrl(att.id, true)}" download>Download</a>
                    ${canDel ? `<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger); padding:0 4px; height:auto;" data-del-att="${att.id}">Delete</button>` : ''}
                  </div>
                </div>
              `;
        }).join('')}
          </div>`
        : `<p class="unassigned-text" style="margin:0;">No attachments yet. Upload screenshots, logs, or PDFs above.</p>`;

      const commentsHtml = comments.length
        ? comments.map((c) => {
          const canDel = state.user.role === 'admin' || c.user_id === state.user.id;
          return `
              <div class="comment-item">
                ${avatarHtml(c.user_name, c.user_color)}
                <div class="comment-bubble">
                  <div class="comment-header">
                    <div>
                      <span class="comment-author">${escapeHtml(c.user_name)}</span>
                      <span class="comment-time"> · ${timeAgo(c.created_at)}</span>
                    </div>
                    ${canDel ? `<button type="button" class="btn btn-ghost btn-sm" style="height:24px; padding:0 6px; color:var(--danger);" data-del-comment="${c.id}">Delete</button>` : ''}
                  </div>
                  <p class="comment-body">${escapeHtml(c.body)}</p>
                </div>
              </div>
            `;
        }).join('')
        : `<p class="unassigned-text" style="margin:0 0 14px;">No comments yet. Start the discussion below.</p>`;

      const activityHtml = activity.length
        ? activity.map((al) => `
            <div class="activity-item">
              ${avatarHtml(al.user_name, al.user_color, 'avatar-sm')}
              <div class="activity-text">${formatActivitySentence(al)}</div>
              <span class="activity-time" title="${escapeHtml(formatDate(al.created_at))}">${timeAgo(al.created_at)}</span>
            </div>
          `).join('')
        : `<p class="unassigned-text">No activity recorded.</p>`;

      main.innerHTML = `
        <div class="page-header" style="margin-bottom:14px;">
          <button type="button" class="btn btn-secondary btn-sm" id="back-to-bugs">
            ← Back to Bugs
          </button>
          <div class="header-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="detail-edit-btn">Edit Bug</button>
            ${canDeleteBug ? `<button type="button" class="btn btn-danger-outline btn-sm" id="detail-delete-btn">Delete</button>` : ''}
          </div>
        </div>

        <div class="detail-layout">
          <div class="detail-main">
            <div class="card detail-header-card">
              <div class="detail-key-row">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span class="bug-key" style="font-size:13.5px;">${escapeHtml(bug.bug_key)}</span>
                  ${statusBadge(bug.status)}
                  ${priorityBadge(bug.priority)}
                  ${severityBadge(bug.severity)}
                  <span class="category-tag">${escapeHtml(CATEGORY_LABELS[bug.category] || bug.category)}</span>
                </div>
                <span style="font-size:12px; color:var(--text-muted);">Updated ${timeAgo(bug.updated_at)}</span>
              </div>

              <h1 class="detail-title">${escapeHtml(bug.title)}</h1>

              <div>
                <h3 class="detail-section-title">Description</h3>
                <p class="detail-prose">${escapeHtml(bug.description)}</p>
              </div>

              ${bug.steps_to_reproduce ? `
                <div class="detail-subsection">
                  <h3 class="detail-section-title">Steps to Reproduce</h3>
                  <p class="detail-prose">${escapeHtml(bug.steps_to_reproduce)}</p>
                </div>
              ` : ''}

              ${(bug.expected_behavior || bug.actual_behavior) ? `
                <div class="detail-subsection form-grid-2">
                  <div>
                    <h3 class="detail-section-title">Expected Behavior</h3>
                    <p class="detail-prose">${escapeHtml(bug.expected_behavior || '—')}</p>
                  </div>
                  <div>
                    <h3 class="detail-section-title">Actual Behavior</h3>
                    <p class="detail-prose">${escapeHtml(bug.actual_behavior || '—')}</p>
                  </div>
                </div>
              ` : ''}
            </div>

            <!-- Attachments -->
            <div class="card">
              <div class="card-header">
                <h2 class="card-title">Attachments (${attachments.length})</h2>
                <button type="button" class="btn btn-secondary btn-sm" id="att-trigger-btn">Upload Files</button>
              </div>
              <div class="card-body">
                <div class="dropzone" id="att-dropzone" tabindex="0">
                  Drag &amp; drop screenshots or logs here, <strong>click to browse</strong>, or press <span class="paste-hint">Ctrl+V</span> to paste<br />
                  <small>PNG, JPG, GIF, WebP, PDF, TXT, LOG, CSV, JSON, MD, ZIP · Max 10 MB each</small>
                  <input type="file" id="att-file-input" multiple class="hidden" accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log,.csv,.json,.md,.zip" />
                </div>
                ${attachmentsHtml}
              </div>
            </div>

            <!-- Comments & Activity -->
            <div class="card">
              <div class="detail-tabs">
                <button type="button" class="detail-tab ${state.detailTab === 'comments' ? 'active' : ''}" data-dtab="comments">
                  Comments (${comments.length})
                </button>
                <button type="button" class="detail-tab ${state.detailTab === 'activity' ? 'active' : ''}" data-dtab="activity">
                  Activity Log (${activity.length})
                </button>
              </div>
              <div class="card-body">
                <div id="dtab-comments" class="${state.detailTab === 'comments' ? '' : 'hidden'}">
                  <div class="comment-list">${commentsHtml}</div>
                  <form id="comment-form" class="comment-form">
                    <textarea id="comment-body" rows="3" required placeholder="Write a comment or update…"></textarea>
                    <div style="display:flex; justify-content:flex-end;">
                      <button type="submit" class="btn btn-primary btn-sm" id="comment-submit">Post Comment</button>
                    </div>
                  </form>
                </div>
                <div id="dtab-activity" class="${state.detailTab === 'activity' ? '' : 'hidden'}">
                  <div class="activity-list">${activityHtml}</div>
                </div>
              </div>
            </div>
          </div>

          <!-- Metadata Sidebar -->
          <div class="detail-sidebar">
            <div class="card">
              <div class="card-header"><h2 class="card-title">Details</h2></div>
              <div class="card-body">
                <div class="meta-field">
                  <label class="meta-label" for="dm-status">Status</label>
                  <select id="dm-status" data-patch-field="status">
                    ${Object.entries(STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${bug.status === k ? 'selected' : ''}>${v}</option>`).join('')}
                  </select>
                </div>
                <div class="meta-field">
                  <label class="meta-label" for="dm-priority">Priority</label>
                  <select id="dm-priority" data-patch-field="priority">
                    ${Object.entries(PRIORITY_LABELS).map(([k, v]) => `<option value="${k}" ${bug.priority === k ? 'selected' : ''}>${v}</option>`).join('')}
                  </select>
                </div>
                <div class="meta-field">
                  <label class="meta-label" for="dm-severity">Severity</label>
                  <select id="dm-severity" data-patch-field="severity">
                    ${Object.entries(SEVERITY_LABELS).map(([k, v]) => `<option value="${k}" ${bug.severity === k ? 'selected' : ''}>${v}</option>`).join('')}
                  </select>
                </div>
                <div class="meta-field">
                  <label class="meta-label" for="dm-category">Category</label>
                  <select id="dm-category" data-patch-field="category">
                    ${Object.entries(CATEGORY_LABELS).map(([k, v]) => `<option value="${k}" ${bug.category === k ? 'selected' : ''}>${v}</option>`).join('')}
                  </select>
                </div>
                <div class="meta-field">
                  <label class="meta-label" for="dm-assignee">Assign To</label>
                  <select id="dm-assignee" data-patch-field="assignee_id">
                    <option value="">Unassigned</option>
                    ${state.users.map((u) => `<option value="${u.id}" ${Number(bug.assignee_id) === Number(u.id) ? 'selected' : ''}>${escapeHtml(u.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="meta-field" style="padding-top:12px; border-top:1px solid var(--border);">
                  <span class="meta-label">Reporter</span>
                  <div class="meta-static">
                    ${avatarHtml(bug.reporter_name, bug.reporter_color, 'avatar-sm')}
                    <span>${escapeHtml(bug.reporter_name)}</span>
                  </div>
                </div>
                <div class="meta-field">
                  <span class="meta-label">Created</span>
                  <div class="meta-static" style="color:var(--text-muted); font-size:12.5px;">${formatDate(bug.created_at)}</div>
                </div>
                ${bug.resolved_at ? `
                  <div class="meta-field">
                    <span class="meta-label">Resolved</span>
                    <div class="meta-static" style="color:var(--success); font-size:12.5px;">${formatDate(bug.resolved_at)}</div>
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        </div>
      `;

      // Bind actions
      main.querySelector('#back-to-bugs').addEventListener('click', () => navigate('bugs'));
      main.querySelector('#detail-edit-btn').addEventListener('click', () => openBugModal(bug));
      main.querySelector('#detail-delete-btn')?.addEventListener('click', () => {
        confirmAction(
          `Delete ${bug.bug_key}?`,
          'This will permanently delete this bug, all comments, activity logs, and attachments.',
          'Delete Bug',
          async () => {
            await API.deleteBug(bug.id);
            showToast(`Deleted ${bug.bug_key}`, 'success');
            await refreshUsersAndCounts();
            await navigate('bugs');
          }
        );
      });

      // Inline sidebar metadata patch
      main.querySelectorAll('[data-patch-field]').forEach((el) => {
        el.addEventListener('change', async () => {
          const field = el.dataset.patchField;
          try {
            await API.updateBug(bug.id, { [field]: el.value || null });
            showToast('Bug updated', 'success');
            await refreshUsersAndCounts();
            await renderBugDetail(bug.id);
          } catch (err) {
            showToast(err.message, 'error');
            await renderBugDetail(bug.id);
          }
        });
      });

      // Tabs
      main.querySelectorAll('[data-dtab]').forEach((tab) => {
        tab.addEventListener('click', () => {
          state.detailTab = tab.dataset.dtab;
          main.querySelectorAll('[data-dtab]').forEach((t) => t.classList.toggle('active', t === tab));
          main.querySelector('#dtab-comments').classList.toggle('hidden', state.detailTab !== 'comments');
          main.querySelector('#dtab-activity').classList.toggle('hidden', state.detailTab !== 'activity');
          syncUrl(buildRouteUrl('detail', { bugId: bug.id, tab: state.detailTab }), true);
        });
      });

      // Comments
      main.querySelector('#comment-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const bodyEl = main.querySelector('#comment-body');
        const body = bodyEl.value.trim();
        if (!body) return;
        const btn = main.querySelector('#comment-submit');
        btn.disabled = true;
        try {
          await API.addComment(bug.id, body);
          showToast('Comment added', 'success');
          await renderBugDetail(bug.id);
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });

      main.querySelectorAll('[data-del-comment]').forEach((btn) => {
        btn.addEventListener('click', () => {
          confirmAction('Delete Comment?', 'This comment will be permanently removed.', 'Delete', async () => {
            await API.deleteComment(Number(btn.dataset.delComment));
            showToast('Comment removed', 'success');
            await renderBugDetail(bug.id);
          });
        });
      });

      // Attachments upload
      const fileInput = main.querySelector('#att-file-input');
      const dropzone = main.querySelector('#att-dropzone');
      const handleFiles = async (fileList) => {
        if (!fileList || fileList.length === 0) return;
        try {
          await API.uploadAttachments(bug.id, Array.from(fileList));
          showToast(`Uploaded ${fileList.length} file(s)`, 'success');
          await renderBugDetail(bug.id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };

      main.querySelector('#att-trigger-btn').addEventListener('click', () => fileInput.click());
      dropzone.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', (e) => handleFiles(e.target.files));

      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        handleFiles(e.dataTransfer.files);
      });

      main.querySelectorAll('[data-preview-img]').forEach((el) => {
        el.addEventListener('click', () => {
          document.getElementById('lightbox-img').src = el.dataset.previewImg;
          document.getElementById('lightbox-caption').textContent = el.dataset.previewName;
          document.getElementById('lightbox').classList.remove('hidden');
        });
      });
      main.querySelectorAll('[data-open-file]').forEach((el) => {
        el.addEventListener('click', () => window.open(el.dataset.openFile, '_blank', 'noopener'));
      });
      main.querySelectorAll('[data-del-att]').forEach((btn) => {
        btn.addEventListener('click', () => {
          confirmAction('Delete Attachment?', 'The file will be permanently deleted from disk.', 'Delete', async () => {
            await API.deleteAttachment(Number(btn.dataset.delAtt));
            showToast('Attachment deleted', 'success');
            await renderBugDetail(bug.id);
          });
        });
      });
    } catch (err) {
      main.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  }

  // ---------- Render: Team ----------
  let userModalColor = '#4f46e5';

  function openUserModal() {
    const form = document.getElementById('user-form');
    form.reset();
    document.getElementById('user-form-error').classList.add('hidden');
    document.getElementById('uf-role').value = 'member';
    userModalColor = AVATAR_COLOR_OPTIONS[Math.floor(Math.random() * AVATAR_COLOR_OPTIONS.length)] || '#4f46e5';

    const swatchesEl = document.getElementById('uf-color-swatches');
    swatchesEl.innerHTML = AVATAR_COLOR_OPTIONS.map((hex) => `
      <button
        type="button"
        class="color-swatch ${hex.toLowerCase() === userModalColor.toLowerCase() ? 'active' : ''}"
        style="background:${hex};"
        data-ucolor="${hex}"
        title="${hex}"
        aria-label="Choose avatar color ${hex}"
      ></button>
    `).join('');
    swatchesEl.querySelectorAll('[data-ucolor]').forEach((btn) => {
      btn.addEventListener('click', () => {
        userModalColor = btn.dataset.ucolor.toLowerCase();
        swatchesEl.querySelectorAll('[data-ucolor]').forEach((s) => s.classList.toggle('active', s === btn));
      });
    });

    openModal('user-modal');
    setTimeout(() => document.getElementById('uf-name').focus(), 40);
  }

  async function renderTeam() {
    const main = document.getElementById('main-content');
    main.innerHTML = `<div class="empty-state"><p>Loading team members…</p></div>`;

    try {
      const { users } = await API.getUsers();
      state.users = users;
      const isAdmin = state.user?.role === 'admin';

      main.innerHTML = `
        <div class="page-header">
          <div>
            <h1 class="page-title">Team Members</h1>
            <p class="page-subtitle">${users.length} registered account${users.length === 1 ? '' : 's'} in this BugReporter workspace.</p>
          </div>
          ${isAdmin ? `
            <div class="header-actions">
              <button type="button" class="btn btn-primary" id="team-add-user-btn">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
                <span>Add User</span>
              </button>
            </div>
          ` : ''}
        </div>
        <div class="team-grid">
          ${users.map((u) => `
            <div class="card team-card">
              <div class="team-card-top">
                ${avatarHtml(u.name, u.avatar_color, 'avatar-lg')}
                <div style="min-width:0;">
                  <div style="font-weight:700; font-size:15px;">${escapeHtml(u.name)}</div>
                  <div style="font-size:12.5px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis;">${escapeHtml(u.email)}</div>
                  <span class="category-tag" style="margin-top:4px;">${escapeHtml(u.role)}</span>
                </div>
              </div>
              <div class="team-stats">
                <div>
                  <div class="team-stat-num">${u.active_assigned_count || 0}</div>
                  <div class="team-stat-label">Active Assigned</div>
                </div>
                <div>
                  <div class="team-stat-num">${u.reported_count || 0}</div>
                  <div class="team-stat-label">Bugs Reported</div>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      `;

      main.querySelector('#team-add-user-btn')?.addEventListener('click', () => openUserModal());
    } catch (err) {
      main.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  }

  // ---------- Render: Profile ----------
  async function renderProfile() {
    const main = document.getElementById('main-content');
    const u = state.user;
    let selectedColor = (u.avatar_color || '#4f46e5').toLowerCase();

    main.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Profile Settings</h1>
          <p class="page-subtitle">Update your account details, avatar color, and password.</p>
        </div>
      </div>

      <div class="profile-layout">
        <div class="card">
          <div class="card-header"><h2 class="card-title">Profile Information</h2></div>
          <div class="card-body">
            <div class="profile-hero">
              <span class="avatar avatar-lg" id="prof-preview-avatar" style="background:${escapeHtml(selectedColor)}">${escapeHtml(initials(u.name))}</span>
              <div style="min-width:0;">
                <div style="font-weight:700; font-size:16px;" id="prof-preview-name">${escapeHtml(u.name)}</div>
                <div style="font-size:12.5px; color:var(--text-muted);" id="prof-preview-email">${escapeHtml(u.email)}</div>
                <div style="margin-top:4px; display:flex; align-items:center; gap:8px;">
                  <span class="category-tag">${escapeHtml(u.role)}</span>
                  <span style="font-size:11.5px; color:var(--text-muted);">Joined ${formatDate(u.created_at)}</span>
                </div>
              </div>
            </div>

            <div id="prof-msg" class="alert hidden"></div>

            <form id="profile-form">
              <div class="form-group">
                <label for="prof-name">Full Name</label>
                <input id="prof-name" type="text" required minlength="2" maxlength="80" value="${escapeHtml(u.name)}" />
              </div>
              <div class="form-group">
                <label for="prof-email">Email</label>
                <input id="prof-email" type="email" required maxlength="120" value="${escapeHtml(u.email)}" />
              </div>
              <div class="form-group">
                <label>Avatar Color</label>
                <div class="color-swatches" id="prof-color-swatches">
                  ${AVATAR_COLOR_OPTIONS.map((hex) => `
                    <button
                      type="button"
                      class="color-swatch ${hex.toLowerCase() === selectedColor ? 'active' : ''}"
                      data-color="${hex}"
                      style="background:${hex}"
                      aria-label="Select color ${hex}"
                    ></button>
                  `).join('')}
                </div>
              </div>
              <button type="submit" class="btn btn-primary" id="prof-save-btn">Save Profile</button>
            </form>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">Change Password</h2></div>
          <div class="card-body">
            <div id="pwd-msg" class="alert hidden"></div>
            <form id="password-form">
              <div class="form-group">
                <label for="pwd-current">Current Password</label>
                <input id="pwd-current" type="password" required autocomplete="current-password" placeholder="Enter current password" />
              </div>
              <div class="form-group">
                <label for="pwd-new">New Password</label>
                <input id="pwd-new" type="password" required minlength="6" maxlength="128" autocomplete="new-password" placeholder="Minimum 6 characters" />
              </div>
              <div class="form-group">
                <label for="pwd-confirm">Confirm New Password</label>
                <input id="pwd-confirm" type="password" required minlength="6" maxlength="128" autocomplete="new-password" placeholder="Re-enter new password" />
              </div>
              <button type="submit" class="btn btn-primary" id="pwd-save-btn">Update Password</button>
            </form>
          </div>
        </div>
      </div>
    `;

    const nameInput = main.querySelector('#prof-name');
    const emailInput = main.querySelector('#prof-email');
    const previewAv = main.querySelector('#prof-preview-avatar');
    const previewName = main.querySelector('#prof-preview-name');
    const previewEmail = main.querySelector('#prof-preview-email');

    nameInput.addEventListener('input', () => {
      previewName.textContent = nameInput.value.trim() || u.name;
      previewAv.textContent = initials(nameInput.value.trim() || u.name);
    });
    emailInput.addEventListener('input', () => {
      previewEmail.textContent = emailInput.value.trim() || u.email;
    });

    main.querySelectorAll('.color-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedColor = btn.dataset.color.toLowerCase();
        previewAv.style.background = selectedColor;
        main.querySelectorAll('.color-swatch').forEach((s) => s.classList.toggle('active', s === btn));
      });
    });

    // Save profile info
    main.querySelector('#profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msgBox = main.querySelector('#prof-msg');
      msgBox.classList.add('hidden');
      const saveBtn = main.querySelector('#prof-save-btn');
      saveBtn.disabled = true;
      try {
        const res = await API.updateProfile({
          name: nameInput.value.trim(),
          email: emailInput.value.trim(),
          avatar_color: selectedColor,
        });
        state.user = res.user;
        showAppShell();
        await refreshUsersAndCounts();
        msgBox.className = 'alert alert-success';
        msgBox.textContent = 'Profile updated successfully.';
        showToast('Profile saved', 'success');
      } catch (err) {
        msgBox.className = 'alert alert-error';
        msgBox.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    });

    // Change password
    main.querySelector('#password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msgBox = main.querySelector('#pwd-msg');
      msgBox.classList.add('hidden');

      const current_password = main.querySelector('#pwd-current').value;
      const new_password = main.querySelector('#pwd-new').value;
      const confirm_password = main.querySelector('#pwd-confirm').value;

      if (new_password !== confirm_password) {
        msgBox.className = 'alert alert-error';
        msgBox.textContent = 'New password and confirmation do not match.';
        return;
      }

      const saveBtn = main.querySelector('#pwd-save-btn');
      saveBtn.disabled = true;
      try {
        await API.changePassword({ current_password, new_password });
        main.querySelector('#password-form').reset();
        msgBox.className = 'alert alert-success';
        msgBox.textContent = 'Password updated successfully. Other sessions have been signed out.';
        showToast('Password updated', 'success');
      } catch (err) {
        msgBox.className = 'alert alert-error';
        msgBox.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  // ---------- Bug Create / Edit Modal ----------
  function openBugModal(bug = null) {
    const form = document.getElementById('bug-form');
    form.reset();
    clearPendingModalFiles();
    document.getElementById('bug-form-error').classList.add('hidden');

    const filesGroup = document.getElementById('bf-files-group');
    const assigneeSelect = document.getElementById('bf-assignee');
    populateAssigneeSelect(assigneeSelect, 'Unassigned');

    if (bug) {
      document.getElementById('bug-modal-title').textContent = `Edit ${bug.bug_key}`;
      document.getElementById('bug-form-submit').textContent = 'Save Changes';
      document.getElementById('bug-form-id').value = bug.id;
      document.getElementById('bf-title').value = bug.title || '';
      document.getElementById('bf-description').value = bug.description || '';
      document.getElementById('bf-status').value = bug.status || 'open';
      document.getElementById('bf-priority').value = bug.priority || 'medium';
      document.getElementById('bf-severity').value = bug.severity || 'moderate';
      document.getElementById('bf-category').value = bug.category || 'bug';
      assigneeSelect.value = bug.assignee_id ? String(bug.assignee_id) : '';
      document.getElementById('bf-steps').value = bug.steps_to_reproduce || '';
      document.getElementById('bf-expected').value = bug.expected_behavior || '';
      document.getElementById('bf-actual').value = bug.actual_behavior || '';
      filesGroup.classList.add('hidden');
    } else {
      document.getElementById('bug-modal-title').textContent = 'Report a New Bug';
      document.getElementById('bug-form-submit').textContent = 'Create Bug';
      document.getElementById('bug-form-id').value = '';
      document.getElementById('bf-status').value = 'open';
      document.getElementById('bf-priority').value = 'medium';
      document.getElementById('bf-severity').value = 'moderate';
      document.getElementById('bf-category').value = 'bug';
      assigneeSelect.value = '';
      filesGroup.classList.remove('hidden');
    }

    if (state.users.length === 0) {
      API.getUsers().then((res) => {
        state.users = res.users || [];
        populateAssigneeSelect(assigneeSelect, 'Unassigned');
        assigneeSelect.value = bug && bug.assignee_id ? String(bug.assignee_id) : '';
      }).catch(() => {});
    }

    openModal('bug-modal');
    setTimeout(() => document.getElementById('bf-title').focus(), 40);
  }

  // ---------- Event Wiring ----------
  function bindStaticEvents() {
    // Login submit
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('auth-error');
      errBox.classList.add('hidden');
      const btn = document.getElementById('login-submit');
      btn.disabled = true;
      try {
        const nextUrl = new URLSearchParams(window.location.search).get('next');
        const res = await API.login(
          document.getElementById('login-email').value.trim(),
          document.getElementById('login-password').value
        );
        await completeLogin(res.user, nextUrl);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    // Projects screen actions
    document.getElementById('projects-new-btn').addEventListener('click', () => openProjectModal());
    document.getElementById('projects-profile-link').addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate('profile');
    });
    document.getElementById('projects-logout-btn').addEventListener('click', async () => {
      try {
        await API.logout();
      } catch {
        // ignore
      }
      state.user = null;
      syncUrl('/login', true);
      showAuthScreen(true);
      showToast('Signed out');
    });
    document.getElementById('sidebar-project-switch').addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate('projects');
    });

    // Project image picker
    document.getElementById('pf-image-picker').addEventListener('click', () => {
      document.getElementById('pf-image').click();
    });
    document.getElementById('pf-image-change').addEventListener('click', () => {
      document.getElementById('pf-image').click();
    });
    document.getElementById('pf-image').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) selectPendingProjectImage(file);
    });
    document.getElementById('pf-image-remove').addEventListener('click', () => {
      clearPendingProjectImage();
      removeExistingProjectImage = true;
      setProjectImagePreview('');
    });

    // Project form submit
    document.getElementById('project-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('project-form-error');
      errBox.classList.add('hidden');
      const submitBtn = document.getElementById('pf-submit');
      submitBtn.disabled = true;

      const editId = document.getElementById('pf-id').value;
      const name = document.getElementById('pf-name').value.trim();
      const description = document.getElementById('pf-description').value.trim();

      try {
        if (editId) {
          const projectId = Number(editId);
          await API.updateProject(projectId, { name, description, color: projectModalColor });
          if (pendingProjectImage) {
            await API.uploadProjectImage(projectId, pendingProjectImage);
          } else if (removeExistingProjectImage) {
            await API.deleteProjectImage(projectId);
          }
          clearPendingProjectImage();
          closeModal('project-modal');
          showToast('Project updated', 'success');
        } else {
          const project_key = document.getElementById('pf-key').value.trim().toUpperCase();
          const { project } = await API.createProject({ name, project_key, description, color: projectModalColor });
          if (pendingProjectImage) {
            await API.uploadProjectImage(project.id, pendingProjectImage);
          }
          clearPendingProjectImage();
          closeModal('project-modal');
          showToast(`Created project ${project.project_key}`, 'success');
        }
        await refreshProjects();
        if (state.view === 'projects') await renderProjectsScreen();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Logout
    document.getElementById('logout-btn').addEventListener('click', async () => {
      try {
        await API.logout();
      } catch {
        // ignore
      }
      state.user = null;
      syncUrl('/login', true);
      showAuthScreen(true);
      showToast('Signed out');
    });

    // Sidebar navigation (real <a> links with SPA interception; supports Ctrl/middle-click new tab)
    document.querySelectorAll('.nav-item').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        const nav = link.dataset.nav;
        if (nav === 'bugs' || nav === 'assigned' || nav === 'reported') {
          navigate(nav, { resetFilters: true });
        } else {
          navigate(nav);
        }
      });
    });

    // Browser Back / Forward navigation
    window.addEventListener('popstate', async () => {
      const route = parseLocation();
      if (!state.user) {
        showAuthScreen(true);
        return;
      }
      if (route.view === 'login') {
        await navigate('dashboard', { replaceHistory: true });
        return;
      }
      await navigate(route.view, { ...route, skipHistory: true });
    });

    // Sidebar user card -> Profile
    document.getElementById('sidebar-profile-link').addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate('profile');
    });

    // Mobile drawer
    document.getElementById('mobile-menu-btn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('open');
      document.getElementById('sidebar-backdrop').classList.toggle('hidden');
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

    // Global search
    const globalSearch = document.getElementById('global-search-input');
    const handleGlobalSearch = debounce(async (val) => {
      state.filters.search = val;
      state.filters.page = 1;
      if (state.view === 'bugs' || state.view === 'assigned' || state.view === 'reported') {
        const listSearch = document.getElementById('f-search');
        if (listSearch) listSearch.value = val;
        syncUrl(buildRouteUrl(state.view, { filters: state.filters }), true);
        await loadBugsTable();
      } else {
        await navigate('bugs', { preset: { search: val } });
      }
    }, 300);
    globalSearch.addEventListener('input', (e) => handleGlobalSearch(e.target.value));

    // New Bug button
    document.getElementById('new-bug-btn').addEventListener('click', () => openBugModal());

    // Modal file input picker
    document.getElementById('bf-files').addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        addPendingModalFiles(Array.from(e.target.files));
        e.target.value = '';
      }
    });

    // Global clipboard image paste (Ctrl+V) for Project modal, Bug Detail attachments & New Bug modal
    document.addEventListener('paste', async (e) => {
      if (!state.user) return;
      const images = extractClipboardImages(e);
      if (images.length === 0) return;

      const projectModalOpen = !document.getElementById('project-modal').classList.contains('hidden');
      if (projectModalOpen) {
        e.preventDefault();
        selectPendingProjectImage(images[0]);
        showToast('Project image pasted!', 'success');
        return;
      }

      const bugModalOpen = !document.getElementById('bug-modal').classList.contains('hidden');
      if (bugModalOpen) {
        const isEdit = Boolean(document.getElementById('bug-form-id').value);
        if (isEdit) return;
        e.preventDefault();
        const added = addPendingModalFiles(images);
        if (added > 0) {
          showToast(`Pasted ${added} screenshot${added > 1 ? 's' : ''} (will upload on Create Bug)`, 'success');
        }
        return;
      }

      if (state.view === 'detail' && state.activeBugId) {
        e.preventDefault();
        const bugId = state.activeBugId;
        try {
          await API.uploadAttachments(bugId, images);
          showToast(`Pasted & uploaded ${images.length} screenshot${images.length > 1 ? 's' : ''}`, 'success');
          if (state.view === 'detail' && state.activeBugId === bugId) {
            await renderBugDetail(bugId);
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    // Bug form submit
    document.getElementById('bug-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('bug-form-error');
      errBox.classList.add('hidden');
      const submitBtn = document.getElementById('bug-form-submit');
      submitBtn.disabled = true;

      const editId = document.getElementById('bug-form-id').value;
      const payload = {
        project_id: state.activeProjectId || undefined,
        title: document.getElementById('bf-title').value.trim(),
        description: document.getElementById('bf-description').value.trim(),
        status: document.getElementById('bf-status').value,
        priority: document.getElementById('bf-priority').value,
        severity: document.getElementById('bf-severity').value,
        category: document.getElementById('bf-category').value,
        assignee_id: document.getElementById('bf-assignee').value ? Number(document.getElementById('bf-assignee').value) : null,
        steps_to_reproduce: document.getElementById('bf-steps').value.trim(),
        expected_behavior: document.getElementById('bf-expected').value.trim(),
        actual_behavior: document.getElementById('bf-actual').value.trim(),
      };

      try {
        if (editId) {
          await API.updateBug(Number(editId), payload);
          closeModal('bug-modal');
          showToast('Bug updated successfully', 'success');
          await refreshUsersAndCounts();
          await renderBugDetail(Number(editId));
        } else {
          const { bug } = await API.createBug(payload);
          if (state.pendingModalFiles.length > 0) {
            try {
              await API.uploadAttachments(bug.id, state.pendingModalFiles);
            } catch (uploadErr) {
              showToast(`Bug created, but upload failed: ${uploadErr.message}`, 'error');
            }
          }
          clearPendingModalFiles();
          closeModal('bug-modal');
          showToast(`Created ${bug.bug_key}`, 'success');
          await refreshUsersAndCounts();
          await navigate('detail', { bugId: bug.id });
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Add User form submit
    document.getElementById('user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('user-form-error');
      errBox.classList.add('hidden');
      const submitBtn = document.getElementById('uf-submit');
      submitBtn.disabled = true;

      const payload = {
        name: document.getElementById('uf-name').value.trim(),
        email: document.getElementById('uf-email').value.trim(),
        password: document.getElementById('uf-password').value,
        role: document.getElementById('uf-role').value,
        avatar_color: userModalColor,
      };

      try {
        const { user } = await API.createUser(payload);
        closeModal('user-modal');
        showToast(`Added user ${user.name}`, 'success');
        if (state.activeProjectId) {
          await refreshUsersAndCounts();
        }
        if (state.view === 'team') {
          await renderTeam();
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Modal close triggers (only explicit close/cancel buttons — outside clicks bounce instead of closing)
    let modalMouseDownTarget = null;
    document.addEventListener('mousedown', (e) => {
      modalMouseDownTarget = e.target;
    });
    document.querySelectorAll('[data-close-modal]').forEach((el) => {
      el.addEventListener('click', () => closeModal(el.dataset.closeModal));
    });
    document.querySelectorAll('.modal').forEach((modal) => {
      const panel = modal.querySelector('.modal-panel');
      if (panel) {
        panel.addEventListener('animationend', (e) => {
          if (e.animationName === 'modalStaticBounce') {
            panel.classList.remove('modal-static-bounce');
          }
        });
      }
      modal.addEventListener('click', (e) => {
        const target = e.target;
        const downTarget = modalMouseDownTarget;
        modalMouseDownTarget = null;
        if (!(target instanceof Element)) return;
        const isOutside = target === modal || target.classList.contains('modal-backdrop');
        if (!isOutside) return;
        if (downTarget instanceof Element && downTarget.closest('.modal-panel')) return;
        if (!modal.classList.contains('hidden')) {
          bounceModal(modal);
        }
      });
    });

    // Confirm OK
    document.getElementById('confirm-ok-btn').addEventListener('click', async () => {
      const cb = state.confirmCallback;
      state.confirmCallback = null;
      closeModal('confirm-modal');
      if (typeof cb === 'function') {
        try {
          await cb();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    // Lightbox close
    const closeLightbox = () => {
      document.getElementById('lightbox').classList.add('hidden');
      document.getElementById('lightbox-img').src = '';
    };
    document.getElementById('lightbox-close').addEventListener('click', closeLightbox);
    document.getElementById('lightbox').addEventListener('click', (e) => {
      if (e.target.id === 'lightbox') closeLightbox();
    });

    // Global keyboard shortcuts (ignores inputs/textareas/selects)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!document.getElementById('lightbox').classList.contains('hidden')) {
          closeLightbox();
          return;
        }
        closeModal('confirm-modal');
        closeModal('user-modal');
        closeModal('project-modal');
        closeModal('bug-modal');
        closeMobileSidebar();
        return;
      }
      if (!state.user) return;
      const tag = document.activeElement?.tagName;
      const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
      if (isEditable || e.ctrlKey || e.metaKey || e.altKey || state.view === 'projects') return;

      if (e.key === '/') {
        e.preventDefault();
        document.getElementById('global-search-input').focus();
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openBugModal();
      }
    });
  }

  // ---------- Init ----------
  async function init() {
    bindStaticEvents();
    const initialRoute = parseLocation();
    try {
      const res = await API.me();
      state.user = res.user;
      await refreshProjects();
      if (initialRoute.view === 'login' || window.location.pathname === '/') {
        await navigate('projects', { replaceHistory: true });
      } else if (initialRoute.view === 'projects') {
        await navigate('projects', { replaceHistory: true });
      } else {
        if (state.activeProjectId) await refreshUsersAndCounts();
        await navigate(initialRoute.view, { ...initialRoute, replaceHistory: true });
      }
    } catch {
      const original = window.location.pathname + window.location.search;
      if (original && original !== '/' && original !== '/login' && original !== '/register' && original !== '/dashboard' && original !== '/projects') {
        syncUrl(`/login?next=${encodeURIComponent(original)}`, true);
      } else {
        syncUrl('/login', true);
      }
      showAuthScreen(true);
    }
  }

  init();
})();
