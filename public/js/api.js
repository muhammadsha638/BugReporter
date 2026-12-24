/* BugReporter API Client */
(function () {
  'use strict';

  async function request(url, options = {}) {
    const config = {
      credentials: 'same-origin',
      headers: { ...(options.headers || {}) },
      ...options,
    };

    if (config.body && !(config.body instanceof FormData) && typeof config.body !== 'string') {
      config.headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(config.body);
    }

    const res = await fetch(url, config);
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const data = isJson ? await res.json() : null;

    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    return data;
  }

  function buildQuery(params = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        qs.set(k, String(v));
      }
    }
    const str = qs.toString();
    return str ? `?${str}` : '';
  }

  window.API = {
    // Auth
    me: () => request('/api/auth/me'),
    login: (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } }),
    quickAccounts: () => request('/api/auth/quick-accounts'),
    quickLogin: (userId) => request('/api/auth/quick-login', { method: 'POST', body: { user_id: userId } }),
    register: (name, email, password) => request('/api/auth/register', { method: 'POST', body: { name, email, password } }),
    logout: () => request('/api/auth/logout', { method: 'POST' }),
    updateProfile: (payload) => request('/api/auth/profile', { method: 'PATCH', body: payload }),
    changePassword: (payload) => request('/api/auth/password', { method: 'PATCH', body: payload }),
    getUsers: () => request('/api/users'),
    createUser: (payload) => request('/api/users', { method: 'POST', body: payload }),

    // Projects
    listProjects: () => request('/api/projects'),
    getProject: (id) => request(`/api/projects/${id}`),
    createProject: (payload) => request('/api/projects', { method: 'POST', body: payload }),
    updateProject: (id, payload) => request(`/api/projects/${id}`, { method: 'PATCH', body: payload }),
    deleteProject: (id) => request(`/api/projects/${id}`, { method: 'DELETE' }),
    uploadProjectImage: (id, file) => {
      const formData = new FormData();
      formData.append('image', file);
      return request(`/api/projects/${id}/image`, { method: 'POST', body: formData });
    },
    deleteProjectImage: (id) => request(`/api/projects/${id}/image`, { method: 'DELETE' }),
    projectImageUrl: (id, version) => `/api/projects/${id}/image${version ? `?v=${encodeURIComponent(version)}` : ''}`,

    // Dashboard
    getDashboard: (projectId) => request(`/api/dashboard${buildQuery({ project_id: projectId })}`),

    // Bugs
    listBugs: (params) => request(`/api/bugs${buildQuery(params)}`),
    exportCsvUrl: (params) => `/api/bugs/export.csv${buildQuery(params)}`,
    getBug: (id) => request(`/api/bugs/${id}`),
    createBug: (payload) => request('/api/bugs', { method: 'POST', body: payload }),
    updateBug: (id, payload) => request(`/api/bugs/${id}`, { method: 'PATCH', body: payload }),
    deleteBug: (id) => request(`/api/bugs/${id}`, { method: 'DELETE' }),

    // Comments
    addComment: (bugId, body) => request(`/api/bugs/${bugId}/comments`, { method: 'POST', body: { body } }),
    deleteComment: (commentId) => request(`/api/comments/${commentId}`, { method: 'DELETE' }),

    // Attachments
    uploadAttachments: (bugId, files) => {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      return request(`/api/bugs/${bugId}/attachments`, { method: 'POST', body: formData });
    },
    deleteAttachment: (attId) => request(`/api/attachments/${attId}`, { method: 'DELETE' }),
    attachmentUrl: (attId, download = false) => `/api/attachments/${attId}/file${download ? '?download=1' : ''}`,
  };
})();
