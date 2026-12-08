/**
 * SIFU PANEL DE ADMINISTRACIÓN (/admin)
 * Interfaz clara (fondo blanco, letras negras) y sencilla para gestionar
 * Roles, Permisos por Módulo, Usuarios, Alcances HO SAP, Sesiones e Historial.
 */
(function () {
  'use strict';

  const API_BASE = (() => {
    if (window.SIFU_API_BASE) return window.SIFU_API_BASE.replace(/\/$/, '');
    const loc = window.location;
    if ((loc.protocol === 'http:' || loc.protocol === 'https:') && !loc.hostname.endsWith('github.io')) {
      if (loc.port === '5010' || (loc.hostname !== '127.0.0.1' && loc.hostname !== 'localhost')) {
        return loc.origin;
      }
    }
    return 'http://127.0.0.1:5010';
  })();
  const TOKEN_KEY = 'sifu_rbac_access_token';
  let accessToken = sessionStorage.getItem(TOKEN_KEY) || '';
  let currentTab = 'dashboard';
  let currentUser = null;

  let cacheRoles = [];
  let cachePerms = [];
  let cacheModules = [];
  let cacheUsers = [];
  let cacheHoCatalog = { gestores: [], clientes: [], proyectos: [] };
  let selectedRoleId = null;
  let roleHasUnsavedChanges = false;
  let userSearchQuery = '';
  let auditSearchQuery = '';

  // Traducciones a español claro y humano (sin códigos técnicos en inglés)
  const SCOPE_META = {
    ALL: {
      short: 'Toda la delegación',
      label: 'Toda la delegación (sin restricciones)',
      help: 'Puede ver todos los trabajadores, clientes y servicios de toda la delegación.',
      badge: 'ok',
    },
    SAP_GESTOR: {
      short: 'Su cartera de HO SAP',
      label: 'Solo su cartera asignada en HO SAP',
      help: 'Ve automáticamente los trabajadores, clientes y proyectos vinculados a su ficha de Gestor en HO SAP.',
      badge: '',
    },
    ASSIGNED_CLIENTS: {
      short: 'Solo clientes asignados',
      label: 'Solo los clientes que le asignes manualmente',
      help: 'Únicamente ve los clientes que le asignes en su ficha de usuario y los trabajadores de esos clientes.',
      badge: 'warn',
    },
    TEAM_GESTORES: {
      short: 'Su equipo de gestores',
      label: 'Su cartera + los gestores bajo su coordinación',
      help: 'Ve su propia cartera y también las de los gestores que le asignes en su ficha de usuario.',
      badge: 'purple',
    },
    BRIGADA_ONLY: {
      short: 'Solo Brigada BCN',
      label: 'Acceso exclusivo a Brigada BCN',
      help: 'Trabaja únicamente con partes, incidencias y seguimiento del Módulo 5 (Brigada BCN).',
      badge: 'gray',
    },
  };

  const USER_SCOPE_LABELS = {
    SAP_GESTOR: 'Gestor a cargo',
    CLIENT: 'Cliente',
    PROJECT: 'Proyecto',
    TERRITORY: 'Territorio',
  };

  const ACTION_META = {
    view: { label: 'Consultar / Ver', badge: '' },
    create: { label: 'Crear nuevos', badge: 'ok' },
    edit: { label: 'Modificar / Editar', badge: 'warn' },
    delete: { label: 'Eliminar', badge: 'err' },
    export: { label: 'Exportar', badge: 'gray' },
    approve: { label: 'Aprobar / Validar', badge: 'purple' },
  };

  function getScopeInfo(code) {
    return SCOPE_META[code] || {
      short: code || 'Sin definir',
      label: code || 'Sin definir',
      help: 'Alcance personalizado.',
      badge: 'gray',
    };
  }

  function getActionInfo(action) {
    return ACTION_META[action] || { label: action, badge: 'gray' };
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }

  function slugifyRoleCode(name) {
    return String(name || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'ROL_PERSONALIZADO';
  }

  function formatDateShort(iso) {
    if (!iso) return 'Nunca';
    return String(iso).replace('T', ' ').slice(0, 16);
  }

  function openModal(title, bodyHtml, wide = false) {
    const root = document.getElementById('adm-modal-root');
    root.innerHTML = `
      <div class="modal-backdrop" id="adm-modal-backdrop">
        <div class="modal-box ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3>${title}</h3>
            <button type="button" class="modal-close" id="adm-modal-close" title="Cerrar">×</button>
          </div>
          <div class="modal-body">${bodyHtml}</div>
        </div>
      </div>
    `;
    document.getElementById('adm-modal-close').onclick = closeModal;
    document.getElementById('adm-modal-backdrop').onclick = (e) => {
      if (e.target.id === 'adm-modal-backdrop') closeModal();
    };
  }

  function closeModal() {
    document.getElementById('adm-modal-root').innerHTML = '';
  }

  const IS_STATIC_HOST = window.location.hostname.endsWith('github.io');
  let _staticStoreCache = null;
  let _isCloudReadOnly = false;

  async function sha256Hex(text) {
    const enc = new TextEncoder().encode(String(text || ''));
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function loadStaticStore() {
    if (_staticStoreCache) return _staticStoreCache;
    const res = await fetch(`./rbac_store.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('No se pudo cargar rbac_store.json');
    _staticStoreCache = await res.json();
    return _staticStoreCache;
  }

  async function staticApiFallback(path, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    const store = await loadStaticStore();
    _isCloudReadOnly = true;

    if (path === '/api/v2/auth/login' && method === 'POST') {
      const body = opts.body ? JSON.parse(opts.body) : {};
      const ident = String(body.email || '').trim().toLowerCase();
      const pwd = String(body.password || '');
      const hash = await sha256Hex(pwd);
      const user = (store.users || []).find(u =>
        u.is_active !== 0 && (
          String(u.email || '').toLowerCase() === ident ||
          String(u.username || '').toLowerCase() === ident
        )
      );
      if (!user) throw new Error('Usuario no encontrado.');
      const validHash = (user.password_sha256 && user.password_sha256 === hash) ||
                        (user.legacy_pin_sha256 && user.legacy_pin_sha256 === hash);
      if (!validHash) throw new Error('PIN o contraseña incorrectos.');
      const isAdmin = (user.role_codes || []).includes('ADMIN') || (user.role_ids || []).includes('role_admin');
      if (!isAdmin) throw new Error('Tu cuenta no tiene permisos de Administrador.');
      return { access_token: 'cloud-static-admin', can_access_admin: true, user, offline_mode: true };
    }

    if (path === '/api/v2/auth/me') {
      const raw = sessionStorage.getItem('sifu_rbac_offline_session');
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.can_access_admin && parsed.user) return parsed;
        } catch (_) {}
      }
      if (accessToken === 'cloud-static-admin' && currentUser) {
        return { user: currentUser, can_access_admin: true, offline_mode: true };
      }
      throw new Error('Sesión no iniciada');
    }

    if (path === '/api/v2/auth/refresh' || path === '/api/v2/auth/logout') {
      return {};
    }

    if (method !== 'GET') {
      throw new Error('Modo consulta Web (GitHub Pages): para guardar cambios en usuarios o permisos ejecuta Abrir_App_SIFU.bat en tu PC.');
    }

    const users = store.users || [];
    const roles = store.roles || [];
    const perms = store.permissions || [];
    const modules = store.modules || [];
    const audit = store.audit_log || [];

    if (path === '/api/v2/admin/summary') {
      return {
        users_total: users.length,
        users_active: users.filter(u => u.is_active !== 0).length,
        roles_total: roles.length,
        sessions_active: 1,
        workers_ho: 'Web',
        services_ho: 'Web',
        audit_events: audit.length,
      };
    }
    if (path === '/api/v2/admin/roles') {
      const roleUserCount = {};
      users.forEach(u => (u.role_ids || []).forEach(rid => { roleUserCount[rid] = (roleUserCount[rid] || 0) + 1; }));
      return {
        items: roles.map(r => ({
          ...r,
          permission_ids: r.permission_ids || [],
          permission_codes: r.permission_codes || [],
          user_count: roleUserCount[r.id] || 0,
          users_count: roleUserCount[r.id] || 0,
        })),
      };
    }
    if (path === '/api/v2/admin/permissions') return { permissions: perms, modules };
    if (path === '/api/v2/admin/users') {
      const roleMap = new Map(roles.map(r => [r.id, r]));
      return {
        items: users.map(u => ({
          ...u,
          scopes: u.scopes || [],
          roles: (u.role_ids || []).map(rid => roleMap.get(rid)).filter(Boolean),
        })),
      };
    }
    if (path === '/api/v2/admin/ho-catalog') return { gestores: [], clientes: [], proyectos: [] };
    if (path === '/api/v2/admin/sessions') return { items: [] };
    if (path.startsWith('/api/v2/admin/audit')) return { items: audit, total: audit.length };
    return {};
  }

  async function api(path, opts = {}) {
    if (IS_STATIC_HOST || _isCloudReadOnly) {
      return staticApiFallback(path, opts);
    }
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;
    const fetchOpts = { ...opts, headers };
    if (window.location.origin === API_BASE) {
      fetchOpts.credentials = 'include';
    }
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, fetchOpts);
    } catch (netErr) {
      return staticApiFallback(path, opts);
    }
    const txt = await res.text();
    let json = {};
    try { json = txt ? JSON.parse(txt) : {}; } catch (e) { json = { detail: txt.includes('<html') ? `Error HTTP ${res.status} del servidor` : txt }; }
    if (!res.ok) {
      throw new Error(json.detail || `Error HTTP ${res.status}`);
    }
    return json;
  }

  async function initAdmin() {
    // Si ya inició sesión como Admin en la app web (GitHub Pages), entrar directo
    const offlineRaw = sessionStorage.getItem('sifu_rbac_offline_session');
    if (IS_STATIC_HOST && offlineRaw) {
      try {
        const parsed = JSON.parse(offlineRaw);
        if (parsed && parsed.can_access_admin && parsed.user) {
          accessToken = 'cloud-static-admin';
          enterShell(parsed);
          return;
        }
      } catch (_) {}
    }
    if (accessToken) {
      try {
        const me = await api('/api/v2/auth/me');
        if (me.can_access_admin) {
          enterShell(me);
          return;
        }
      } catch (e) {}
    }
    if (IS_STATIC_HOST) return;
    try {
      const ref = await api('/api/v2/auth/refresh', { method: 'POST' });
      if (ref.access_token && ref.can_access_admin) {
        accessToken = ref.access_token;
        sessionStorage.setItem(TOKEN_KEY, accessToken);
        enterShell(ref);
        return;
      }
    } catch (e) {}
  }

  function enterShell(me) {
    currentUser = me.user;
    document.getElementById('admin-login-gate').style.display = 'none';
    document.getElementById('admin-shell').style.display = 'grid';
    document.getElementById('adm-current-user').innerHTML = `
      <strong>${esc(me.user.full_name)}</strong>
      <span>${esc(me.user.email)}</span>
    `;
    loadTab('dashboard');
  }

  document.getElementById('admin-login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errEl = document.getElementById('adm-login-err');
    errEl.textContent = '';
    try {
      const data = await api('/api/v2/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: document.getElementById('adm-email').value.trim(),
          password: document.getElementById('adm-password').value,
        }),
      });
      if (!data.can_access_admin) {
        errEl.textContent = 'Tu cuenta no tiene permisos de Administrador.';
        return;
      }
      accessToken = data.access_token;
      sessionStorage.setItem(TOKEN_KEY, accessToken);
      enterShell(data);
    } catch (e) {
      errEl.textContent = e.message;
    }
  });

  document.getElementById('adm-logout-btn').onclick = async () => {
    try { await api('/api/v2/auth/logout', { method: 'POST' }); } catch (e) {}
    sessionStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  };

  document.getElementById('adm-refresh-btn').onclick = () => loadTab(currentTab);

  function activateNavButton(tab) {
    document.querySelectorAll('.nav-btn[data-tab]').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
  }

  document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
      if (roleHasUnsavedChanges && currentTab === 'roles' && targetTab !== 'roles') {
        if (!confirm('Tienes cambios sin guardar en el rol actual. ¿Salir sin guardar?')) return;
        roleHasUnsavedChanges = false;
      }
      loadTab(targetTab);
    });
  });

  async function loadTab(tab) {
    currentTab = tab;
    activateNavButton(tab);
    const content = document.getElementById('adm-content');
    const title = document.getElementById('adm-page-title');
    const sub = document.getElementById('adm-page-sub');
    const extra = document.getElementById('adm-topbar-extra');
    extra.innerHTML = '';
    content.innerHTML = '<div class="card" style="color:var(--muted);">⏳ Cargando información...</div>';

    try {
      if (tab === 'dashboard') {
        title.textContent = '📊 Resumen de Administración';
        sub.textContent = 'Estado general del sistema y accesos directos a la gestión diaria';
        await renderDashboard(content);
      } else if (tab === 'roles') {
        title.textContent = '🔑 Roles y Permisos';
        sub.textContent = 'Elige un perfil a la izquierda para ver o cambiar fácilmente a qué secciones puede entrar';
        await renderRoles(content, extra);
      } else if (tab === 'users') {
        title.textContent = '👥 Usuarios y Accesos';
        sub.textContent = 'Crea personas, asígnales su rol y vincula sus clientes o su cartera de HO SAP';
        await renderUsers(content, extra);
      } else if (tab === 'modules') {
        title.textContent = '🧩 Módulos Activos';
        sub.textContent = 'Activa o desactiva módulos completos para toda la aplicación';
        await renderModules(content);
      } else if (tab === 'sessions') {
        title.textContent = '🖥️ Sesiones Abiertas';
        sub.textContent = 'Consulta quién está conectado ahora mismo y cierra sesiones si es necesario';
        await renderSessions(content);
      } else if (tab === 'audit') {
        title.textContent = '📜 Historial de Cambios';
        sub.textContent = 'Registro de acciones realizadas en el sistema (quién hizo qué y cuándo)';
        await renderAudit(content);
      }
    } catch (e) {
      content.innerHTML = `<div class="card" style="border-color:var(--danger-border);background:var(--danger-soft);color:var(--danger);font-weight:600;">⚠️ Error: ${esc(e.message)}</div>`;
    }
  }

  // ============================================================================
  // 1. RESUMEN (DASHBOARD)
  // ============================================================================
  async function renderDashboard(container) {
    const s = await api('/api/v2/admin/summary');
    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card clickable" onclick="window.AdminApp.goTab('users')">
          <div class="label">Usuarios Activos</div>
          <div class="val">${s.users_active} <span style="font-size:16px;color:var(--muted);font-weight:600;">/ ${s.users_total}</span></div>
          <div class="hint">Gestionar usuarios →</div>
        </div>
        <div class="kpi-card clickable" onclick="window.AdminApp.goTab('roles')">
          <div class="label">Roles Configurados</div>
          <div class="val">${s.roles_total}</div>
          <div class="hint">Configurar permisos →</div>
        </div>
        <div class="kpi-card clickable" onclick="window.AdminApp.goTab('sessions')">
          <div class="label">Sesiones Abiertas</div>
          <div class="val">${s.sessions_active}</div>
          <div class="hint">Ver conexiones →</div>
        </div>
        <div class="kpi-card">
          <div class="label">Operarios en HO SAP</div>
          <div class="val">${s.workers_ho}</div>
          <div class="hint" style="color:var(--muted);">Sincronizados</div>
        </div>
        <div class="kpi-card">
          <div class="label">Servicios en HO SAP</div>
          <div class="val">${s.services_ho}</div>
          <div class="hint" style="color:var(--muted);">Cartera activa</div>
        </div>
        <div class="kpi-card clickable" onclick="window.AdminApp.goTab('audit')">
          <div class="label">Eventos Registrados</div>
          <div class="val">${s.audit_events}</div>
          <div class="hint">Ver historial →</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>¿Qué quieres hacer hoy?</h3>
            <div style="font-size:13px;color:var(--muted);">Acciones habituales de administración</div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn" onclick="window.AdminApp.goTab('roles')">🔑 Gestionar Roles y Permisos</button>
            <button class="btn btn-success" onclick="window.AdminApp.goTab('users')">➕ Crear o Editar Usuarios</button>
          </div>
        </div>
      </div>

      <div class="card">
        <h3>Guía sencilla: ¿cómo funciona cada perfil?</h3>
        <p style="margin:0 0 12px;color:var(--muted);font-size:13.5px;">
          Cada usuario tiene un <strong>Rol</strong> (qué pantallas puede usar y qué acciones puede hacer) y un <strong>Alcance</strong> (qué clientes o trabajadores ve).
        </p>
        <div class="guide-grid">
          <div class="guide-item">
            <h4>👑 Administrador</h4>
            <p>Tiene acceso total a todos los módulos, todos los clientes y este panel de administración.</p>
          </div>
          <div class="guide-item">
            <h4>🧭 Coordinador</h4>
            <p>Supervisa su propia cartera y la de los gestores que le asignes en <strong>Usuarios y Accesos</strong>. Puede aprobar acciones sin ser administrador.</p>
          </div>
          <div class="guide-item">
            <h4>💼 Gestor de Servicios</h4>
            <p>Al vincular su usuario a su ficha de <strong>Gestor HO SAP</strong>, el sistema filtra automáticamente solo sus trabajadores, clientes y proyectos.</p>
          </div>
          <div class="guide-item">
            <h4>📋 Gestor Básico</h4>
            <p>Solo ve los clientes concretos que le asignes manualmente (y sus trabajadores), para gestión diaria simplificada.</p>
          </div>
          <div class="guide-item">
            <h4>🛠️ Supervisor</h4>
            <p>Acceso directo y exclusivo al <strong>Módulo 5 (Brigada BCN)</strong> para partes y seguimiento de trabajos.</p>
          </div>
        </div>
      </div>
    `;
  }

  // ============================================================================
  // 2. ROLES Y PERMISOS (INTERFAZ CLARA MAESTRO-DETALLE)
  // ============================================================================
  async function renderRoles(container, topbarExtra) {
    const [rRes, pRes] = await Promise.all([
      api('/api/v2/admin/roles'),
      api('/api/v2/admin/permissions'),
    ]);
    cacheRoles = rRes.items;
    cachePerms = pRes.permissions;
    cacheModules = pRes.modules;
    roleHasUnsavedChanges = false;

    if (!selectedRoleId || !cacheRoles.some(r => r.id === selectedRoleId)) {
      selectedRoleId = cacheRoles.length ? cacheRoles[0].id : null;
    }

    if (topbarExtra) {
      topbarExtra.innerHTML = `
        <button class="btn btn-ghost" onclick="window.AdminApp.openRolesComparison()">📊 Comparar todos los roles</button>
        <button class="btn btn-success" onclick="window.AdminApp.openCreateRoleModal()">➕ Crear nuevo rol</button>
      `;
    }

    const totalPerms = cachePerms.length;

    container.innerHTML = `
      <div class="info-banner">
        <strong>Cómo gestionar roles en 3 pasos:</strong>
        1) Haz clic en un rol de la columna izquierda ·
        2) Elige qué datos puede ver y marca o desmarca los módulos/permisos que necesite ·
        3) Pulsa <strong>Guardar cambios</strong>. Los cambios se aplican al instante.
      </div>

      <div class="roles-workspace">
        <div class="roles-list-panel">
          <div class="roles-list-title">Roles disponibles (${cacheRoles.length})</div>
          ${cacheRoles.map(role => {
            const sc = getScopeInfo(role.default_scope_type);
            const activeCount = role.code === 'ADMIN' ? totalPerms : role.permission_ids.length;
            const isSelected = role.id === selectedRoleId;
            return `
              <button type="button" class="role-selector-item ${isSelected ? 'active' : ''}" onclick="window.AdminApp.selectRole('${esc(role.id)}')">
                <div class="role-selector-name">
                  <span>${esc(role.name)}</span>
                  ${role.code === 'ADMIN' ? '<span class="badge ok">Total</span>' : `<span class="badge gray">${activeCount}/${totalPerms}</span>`}
                </div>
                <div class="role-selector-scope">👁️ ${esc(sc.short)}</div>
                <div class="role-selector-meta">
                  <span>👥 ${role.users_count} ${role.users_count === 1 ? 'usuario' : 'usuarios'}</span>
                  <span>·</span>
                  <span>${role.is_system ? 'Rol base' : 'Personalizado'}</span>
                </div>
              </button>
            `;
          }).join('')}
        </div>

        <div id="role-editor-mount"></div>
      </div>
    `;

    renderSelectedRoleEditor();
  }

  function renderSelectedRoleEditor() {
    const mount = document.getElementById('role-editor-mount');
    if (!mount) return;
    const role = cacheRoles.find(r => r.id === selectedRoleId);
    if (!role) {
      mount.innerHTML = '<div class="card">Selecciona un rol para ver sus permisos.</div>';
      return;
    }

    const isAdmin = role.code === 'ADMIN';
    const permsByMod = {};
    cachePerms.forEach(p => {
      if (!permsByMod[p.module_code]) permsByMod[p.module_code] = [];
      permsByMod[p.module_code].push(p);
    });

    const scopeInfo = getScopeInfo(role.default_scope_type);

    mount.innerHTML = `
      <div class="role-editor-panel" id="role-editor-panel" data-role-id="${esc(role.id)}">
        <div class="role-editor-header">
          <div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <h3 style="margin:0;font-size:20px;font-weight:800;">${esc(role.name)}</h3>
              <span class="badge ${scopeInfo.badge}">${esc(scopeInfo.short)}</span>
              <span class="badge gray">👥 ${role.users_count} ${role.users_count === 1 ? 'usuario asignado' : 'usuarios asignados'}</span>
            </div>
            <p style="margin:6px 0 0;color:var(--muted);font-size:13.5px;">${esc(role.description || 'Sin descripción')}</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-sm" onclick="window.AdminApp.openCreateRoleModal('${esc(role.id)}')">📋 Duplicar rol</button>
            ${!role.is_system ? `<button type="button" class="btn btn-danger btn-sm" onclick="window.AdminApp.deleteRole('${esc(role.id)}')">🗑️ Eliminar rol</button>` : ''}
            ${!isAdmin ? `<button type="button" class="btn btn-success" onclick="window.AdminApp.saveCurrentRole('${esc(role.id)}')">💾 Guardar cambios</button>` : '<span class="badge ok" style="padding:7px 12px;font-size:13px;">🔒 Acceso Total Protegido</span>'}
          </div>
        </div>

        ${isAdmin ? `
          <div class="info-banner" style="background:var(--success-soft);border-color:var(--success-border);border-left-color:var(--success);">
            <strong style="color:var(--success);">Rol de Administrador protegido:</strong>
            Por seguridad, el Administrador siempre mantiene acceso completo a todos los módulos y permisos para evitar bloqueos accidentales.
          </div>
        ` : `
          <div class="role-meta-grid">
            <div class="field">
              <label for="role-edit-name">Nombre del rol</label>
              <input type="text" id="role-edit-name" value="${esc(role.name)}" oninput="window.AdminApp.markRoleDirty()">
            </div>
            <div class="field">
              <label for="role-edit-scope">¿Qué datos puede ver este rol?</label>
              <select id="role-edit-scope" onchange="window.AdminApp.onScopeChange()">
                ${Object.entries(SCOPE_META).map(([k, v]) => `
                  <option value="${esc(k)}" ${role.default_scope_type === k ? 'selected' : ''}>${esc(v.label)}</option>
                `).join('')}
              </select>
              <div class="help" id="role-scope-help">${esc(scopeInfo.help)}</div>
            </div>
            <div class="field" style="grid-column:1 / -1;">
              <label for="role-edit-desc">Descripción sencilla (para recordar qué hace este perfil)</label>
              <input type="text" id="role-edit-desc" value="${esc(role.description || '')}" placeholder="Ej. Supervisa clientes de zona norte y aprueba horas" oninput="window.AdminApp.markRoleDirty()">
            </div>
          </div>

          <div class="quick-presets">
            <div style="font-size:13px;font-weight:700;color:var(--text);">⚡ Ajustes rápidos de permisos:</div>
            <div class="quick-presets-btns">
              <button type="button" class="btn btn-sm btn-ghost" onclick="window.AdminApp.applyRolePreset('readonly')">👁️ Solo consultar</button>
              <button type="button" class="btn btn-sm btn-ghost" onclick="window.AdminApp.applyRolePreset('operative')">✏️ Operativo estándar</button>
              <button type="button" class="btn btn-sm btn-ghost" onclick="window.AdminApp.applyRolePreset('all_no_admin')">✅ Todo (sin Admin)</button>
              <button type="button" class="btn btn-sm btn-ghost" onclick="window.AdminApp.applyRolePreset('none')">🧹 Quitar todos</button>
            </div>
          </div>
        `}

        <h4 style="margin:0 0 12px;font-size:15px;font-weight:800;color:var(--text);">
          Permisos por módulo
          <span id="role-perm-counter" style="font-weight:600;color:var(--muted);font-size:13px;margin-left:6px;"></span>
        </h4>

        <div class="modules-perm-grid" id="role-perms-grid">
          ${cacheModules.map(m => {
            const mPerms = permsByMod[m.code] || [];
            if (!mPerms.length) return '';
            const activeInMod = mPerms.filter(p => isAdmin || role.permission_ids.includes(p.id)).length;
            const allInMod = activeInMod === mPerms.length;
            return `
              <div class="module-perm-card ${activeInMod > 0 ? 'has-perms' : ''}" data-mod-card="${esc(m.code)}">
                <div class="module-perm-head">
                  <div class="module-perm-title">
                    <span>${esc(m.icon)}</span>
                    <span>${esc(m.num_label && m.code !== 'admin' ? 'Módulo ' + m.num_label + ' · ' : '')}${esc(m.name)}</span>
                  </div>
                  ${isAdmin ? `<span class="badge ok">Todos</span>` : `
                    <label class="switch-label" title="Activar o desactivar todo este módulo">
                      <input type="checkbox" data-mod-toggle="${esc(m.code)}" ${allInMod ? 'checked' : ''} onchange="window.AdminApp.toggleModulePerms('${esc(m.code)}', this.checked)">
                      <span>Todo (<span data-mod-count="${esc(m.code)}">${activeInMod}</span>/${mPerms.length})</span>
                    </label>
                  `}
                </div>
                <div class="module-perm-body">
                  ${mPerms.map(p => {
                    const checked = isAdmin || role.permission_ids.includes(p.id);
                    const act = getActionInfo(p.action);
                    return `
                      <label class="perm-row ${checked ? 'checked' : ''}">
                        <input type="checkbox" data-perm-cb="1" data-mod="${esc(m.code)}" data-action="${esc(p.action)}" value="${esc(p.id)}" ${checked ? 'checked' : ''} ${isAdmin ? 'disabled' : ''} onchange="window.AdminApp.onPermCheckboxChange(this)">
                        <div class="perm-row-text">
                          <div class="perm-row-top">
                            <span class="badge ${act.badge}">${esc(act.label)}</span>
                          </div>
                          <span class="perm-desc">${esc(p.description || p.action)}</span>
                        </div>
                      </label>
                    `;
                  }).join('')}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div id="role-unsaved-bar" class="unsaved-bar" style="display:none;">
          <div style="font-weight:700;color:var(--text);">
            ⚠️ Tienes cambios sin guardar en <span>${esc(role.name)}</span>
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" onclick="window.AdminApp.discardRoleChanges()">Descartar</button>
            <button type="button" class="btn btn-success btn-sm" onclick="window.AdminApp.saveCurrentRole('${esc(role.id)}')">💾 Guardar cambios ahora</button>
          </div>
        </div>
      </div>
    `;

    updateRolePermCounters();
  }

  function updateRolePermCounters() {
    const grid = document.getElementById('role-perms-grid');
    if (!grid) return;
    const allCbs = Array.from(grid.querySelectorAll('input[data-perm-cb="1"]'));
    const totalChecked = allCbs.filter(cb => cb.checked).length;
    const counter = document.getElementById('role-perm-counter');
    if (counter) {
      counter.textContent = `(${totalChecked} de ${allCbs.length} permisos activos)`;
    }

    const byMod = {};
    allCbs.forEach(cb => {
      const m = cb.getAttribute('data-mod');
      if (!byMod[m]) byMod[m] = { total: 0, checked: 0 };
      byMod[m].total++;
      if (cb.checked) byMod[m].checked++;
      const row = cb.closest('.perm-row');
      if (row) row.classList.toggle('checked', cb.checked);
    });

    Object.entries(byMod).forEach(([m, st]) => {
      const card = grid.querySelector(`[data-mod-card="${m}"]`);
      if (card) card.classList.toggle('has-perms', st.checked > 0);
      const cnt = grid.querySelector(`[data-mod-count="${m}"]`);
      if (cnt) cnt.textContent = String(st.checked);
      const toggle = grid.querySelector(`[data-mod-toggle="${m}"]`);
      if (toggle) {
        toggle.checked = st.checked === st.total;
        toggle.indeterminate = st.checked > 0 && st.checked < st.total;
      }
    });
  }

  function showUnsavedBar(show) {
    roleHasUnsavedChanges = show;
    const bar = document.getElementById('role-unsaved-bar');
    if (bar) bar.style.display = show ? 'flex' : 'none';
  }

  function openCreateRoleModal(copyFromRoleId = null) {
    const sourceRole = copyFromRoleId ? cacheRoles.find(r => r.id === copyFromRoleId) : null;
    const title = sourceRole ? `📋 Duplicar rol "${esc(sourceRole.name)}"` : '➕ Crear nuevo rol';

    openModal(title, `
      <form id="adm-modal-create-role-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field">
          <label for="new-role-name">Nombre del nuevo rol *</label>
          <input type="text" id="new-role-name" name="name" placeholder="Ej. Responsable de Zona, Auditor de Calidad..." value="${sourceRole ? esc(sourceRole.name + ' (Copia)') : ''}" required>
          <div class="help">Pon un nombre fácil de reconocer para ti y tu equipo.</div>
        </div>

        <div class="field">
          <label for="new-role-scope">¿Qué datos podrá ver este rol? *</label>
          <select id="new-role-scope" name="default_scope_type">
            ${Object.entries(SCOPE_META).map(([k, v]) => `
              <option value="${esc(k)}" ${(sourceRole ? sourceRole.default_scope_type : 'SAP_GESTOR') === k ? 'selected' : ''}>${esc(v.label)}</option>
            `).join('')}
          </select>
        </div>

        <div class="field">
          <label for="new-role-desc">Descripción (opcional)</label>
          <input type="text" id="new-role-desc" name="description" placeholder="Ej. Puede consultar fichajes y exportar informes" value="${sourceRole ? esc(sourceRole.description || '') : ''}">
        </div>

        ${!sourceRole ? `
          <div class="field">
            <label for="new-role-template">Empezar con los permisos de otro rol (opcional)</label>
            <select id="new-role-template" name="template_role_id">
              <option value="">— Empezar en blanco (sin permisos) —</option>
              ${cacheRoles.filter(r => r.code !== 'ADMIN').map(r => `<option value="${esc(r.id)}">Copiar permisos de: ${esc(r.name)}</option>`).join('')}
            </select>
          </div>
        ` : `<input type="hidden" name="template_role_id" value="${esc(sourceRole.id)}">`}

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
          <button type="button" class="btn btn-ghost" onclick="window.AdminApp.closeModal()">Cancelar</button>
          <button type="submit" class="btn btn-success">Crear rol</button>
        </div>
      </form>
    `);

    document.getElementById('adm-modal-create-role-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const name = String(fd.get('name') || '').trim();
      const tplId = String(fd.get('template_role_id') || '');
      const tplRole = cacheRoles.find(r => r.id === tplId);
      const permIds = tplRole ? (tplRole.code === 'ADMIN' ? cachePerms.map(p => p.id) : tplRole.permission_ids) : [];

      let code = slugifyRoleCode(name);
      if (cacheRoles.some(r => r.code === code)) {
        code = `${code}_${Math.floor(10 + Math.random() * 89)}`;
      }

      try {
        const res = await api('/api/v2/admin/roles', {
          method: 'POST',
          body: JSON.stringify({
            code,
            name,
            description: String(fd.get('description') || '').trim(),
            default_scope_type: String(fd.get('default_scope_type') || 'SAP_GESTOR'),
            permission_ids: permIds,
          }),
        });
        selectedRoleId = res.id;
        closeModal();
        toast(`Rol "${name}" creado. Ya puedes ajustar sus permisos.`);
        loadTab('roles');
      } catch (e) {
        alert(`No se pudo crear el rol: ${e.message}`);
      }
    };
  }

  function openRolesComparison() {
    const permsByMod = {};
    cachePerms.forEach(p => {
      if (!permsByMod[p.module_code]) permsByMod[p.module_code] = [];
      permsByMod[p.module_code].push(p);
    });

    const summaryCell = (role, modCode) => {
      const mPerms = permsByMod[modCode] || [];
      if (!mPerms.length) return '<span style="color:var(--muted);">—</span>';
      if (role.code === 'ADMIN') return '<span class="badge ok">✅ Completo</span>';
      const active = mPerms.filter(p => role.permission_ids.includes(p.id));
      if (!active.length) return '<span style="color:#94a3b8;">— Sin acceso</span>';
      if (active.length === mPerms.length) return '<span class="badge ok">✅ Completo</span>';
      const actions = active.map(p => p.action);
      if (actions.every(a => a === 'view' || a === 'export')) {
        return `<span class="badge">👁️ Solo ver (${active.length}/${mPerms.length})</span>`;
      }
      return `<span class="badge warn">✏️ Parcial (${active.length}/${mPerms.length})</span>`;
    };

    openModal('📊 Comparativa rápida de todos los roles', `
      <p style="margin:0 0 14px;color:var(--muted);font-size:13.5px;">
        Vista resumida de a qué módulos tiene acceso cada rol y qué datos puede ver.
      </p>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Módulo / Datos</th>
              ${cacheRoles.map(r => `<th>${esc(r.name)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>👁️ Datos que ve</strong></td>
              ${cacheRoles.map(r => `<td><span class="badge ${getScopeInfo(r.default_scope_type).badge}">${esc(getScopeInfo(r.default_scope_type).short)}</span></td>`).join('')}
            </tr>
            ${cacheModules.map(m => `
              <tr>
                <td><strong>${esc(m.icon)} ${esc(m.num_label && m.code !== 'admin' ? 'M' + m.num_label + ' · ' : '')}${esc(m.name)}</strong></td>
                ${cacheRoles.map(r => `<td>${summaryCell(r, m.code)}</td>`).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `, true);
  }

  // ============================================================================
  // 3. USUARIOS Y ACCESOS
  // ============================================================================
  async function renderUsers(container, topbarExtra) {
    const [uRes, rRes, hoRes] = await Promise.all([
      api('/api/v2/admin/users'),
      api('/api/v2/admin/roles'),
      api('/api/v2/admin/ho-catalog'),
    ]);
    cacheUsers = uRes.items;
    cacheRoles = rRes.items;
    cacheHoCatalog = hoRes;

    if (topbarExtra) {
      topbarExtra.innerHTML = `
        <button class="btn btn-success" onclick="window.AdminApp.openCreateUserModal()">➕ Crear nuevo usuario</button>
      `;
    }

    container.innerHTML = `
      <div id="adm-temp-pass-box" style="margin-bottom:16px;display:none;background:var(--success-soft);border:1.5px solid var(--success-border);color:var(--text);padding:14px 16px;border-radius:12px;font-size:14px;"></div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Usuarios registrados (${cacheUsers.length})</h3>
            <div style="font-size:13px;color:var(--muted);">Edita el rol de cada persona o asígnale clientes y gestores a su cargo</div>
          </div>
          <div style="min-width:260px;">
            <input type="search" id="adm-user-search" placeholder="🔍 Buscar por nombre, correo o rol..." value="${esc(userSearchQuery)}">
          </div>
        </div>
        <div style="overflow-x:auto;" id="adm-users-table-wrap"></div>
      </div>
    `;

    document.getElementById('adm-user-search').addEventListener('input', (e) => {
      userSearchQuery = e.target.value;
      renderUsersTable();
    });

    renderUsersTable();
  }

  function renderUsersTable() {
    const wrap = document.getElementById('adm-users-table-wrap');
    if (!wrap) return;
    const q = userSearchQuery.trim().toLowerCase();
    const filtered = cacheUsers.filter(u => {
      if (!q) return true;
      const hay = [
        u.full_name,
        u.email,
        u.sap_gestor_id,
        ...u.roles.map(r => r.name),
        ...u.scopes.map(s => s.scope_value),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    if (!filtered.length) {
      wrap.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted);">No se encontraron usuarios con ese criterio.</div>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Persona</th>
            <th>Rol asignado</th>
            <th>Qué datos ve (HO SAP y asignaciones)</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map(u => `
            <tr>
              <td>
                <strong style="font-size:14.5px;">${esc(u.full_name)}</strong>
                <div style="color:var(--muted);font-size:12.5px;">${esc(u.email)}</div>
                <div style="color:var(--muted);font-size:11.5px;">Último acceso: ${esc(formatDateShort(u.last_login_at))}</div>
              </td>
              <td>
                ${u.roles.map(r => `<span class="badge">${esc(r.name)}</span>`).join(' ') || '<span class="badge gray">Sin rol</span>'}
              </td>
              <td>
                ${u.sap_gestor_id ? `<div style="font-size:12.5px;margin-bottom:4px;"><strong>Gestor HO SAP:</strong> <code>${esc(u.sap_gestor_id)}</code></div>` : ''}
                <div style="display:flex;flex-wrap:wrap;gap:5px;">
                  ${u.scopes.map(s => `
                    <span class="badge warn">
                      ${esc(USER_SCOPE_LABELS[s.scope_type] || s.scope_type)}: ${esc(s.scope_value)}
                      <a href="#" onclick="window.AdminApp.delScope(${s.id});return false;" title="Quitar asignación" style="color:var(--danger);text-decoration:none;font-weight:900;margin-left:4px;">×</a>
                    </span>
                  `).join('')}
                  ${!u.sap_gestor_id && !u.scopes.length ? '<span style="color:var(--muted);font-size:12.5px;">Según su rol</span>' : ''}
                </div>
              </td>
              <td>
                ${u.is_active ? '<span class="badge ok">Activo</span>' : '<span class="badge err">Inactivo</span>'}
                ${u.locked_until ? '<div class="badge err" style="margin-top:4px;">Bloqueado</div>' : ''}
              </td>
              <td>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">
                  <button class="btn btn-sm btn-ghost" onclick="window.AdminApp.openEditUserModal('${esc(u.id)}')">✏️ Editar</button>
                  <button class="btn btn-sm btn-ghost" onclick="window.AdminApp.openAddScopeModal('${esc(u.id)}')">+ Asignar clientes/equipo</button>
                  <button class="btn btn-sm btn-ghost" onclick="window.AdminApp.resetPass('${esc(u.id)}')">🔑 Nueva clave</button>
                  <button class="btn btn-sm ${u.is_active ? 'btn-danger' : 'btn-success'}" onclick="window.AdminApp.toggleActive('${esc(u.id)}',${u.is_active ? 'false' : 'true'})">${u.is_active ? 'Desactivar' : 'Activar'}</button>
                </div>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  function openCreateUserModal() {
    openModal('➕ Crear nuevo usuario', `
      <form id="adm-create-user-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="form-grid">
          <div class="field">
            <label>Nombre y apellidos *</label>
            <input type="text" name="full_name" placeholder="Ej. Jordi Martínez" required>
          </div>
          <div class="field">
            <label>Usuario de acceso o correo *</label>
            <input type="text" name="email" placeholder="Ej. jordi (o correo completo)" required>
          </div>
        </div>

        <div class="field">
          <label>Rol (qué puede hacer) *</label>
          <select name="role_id" required>
            ${cacheRoles.map(r => `<option value="${esc(r.id)}">${esc(r.name)} — ${esc(getScopeInfo(r.default_scope_type).short)}</option>`).join('')}
          </select>
        </div>

        <div class="field">
          <label>Vincular a su ficha de Gestor HO SAP (opcional)</label>
          <select name="sap_gestor_select">
            <option value="">— No vincular ahora —</option>
            ${cacheHoCatalog.gestores.map(g => `<option value="${esc(g.gestor_id || '')}|${esc(g.gestor || '')}">${esc(g.gestor)} (${esc(g.gestor_id || 'sin ID')}${g.workers_count > 0 ? ` · ${g.workers_count} operarios` : ' · SAP HO'})</option>`).join('')}
          </select>
          <div class="help">Recomendado si el usuario es Gestor de Servicios o Coordinador.</div>
        </div>

        <div class="field">
          <label>PIN o Contraseña inicial (opcional)</label>
          <input type="text" name="password" placeholder="Ej. 1234 (si lo dejas vacío se genera una automática)">
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
          <button type="button" class="btn btn-ghost" onclick="window.AdminApp.closeModal()">Cancelar</button>
          <button type="submit" class="btn btn-success">Crear usuario</button>
        </div>
      </form>
    `);

    document.getElementById('adm-create-user-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const sapSel = String(fd.get('sap_gestor_select') || '').split('|');
      try {
        const res = await api('/api/v2/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            email: fd.get('email'),
            full_name: fd.get('full_name'),
            password: fd.get('password') || null,
            sap_gestor_id: sapSel[0] || '',
            sap_match_name: sapSel[1] || fd.get('full_name'),
            role_ids: [fd.get('role_id')],
            must_change_password: false,
          }),
        });
        closeModal();
        await loadTab('users');
        if (res.temp_password) {
          const box = document.getElementById('adm-temp-pass-box');
          if (box) {
            box.style.display = 'block';
            box.innerHTML = `✅ Usuario creado. Contraseña temporal de 1 uso: <strong style="font-size:16px;color:var(--success);">${esc(res.temp_password)}</strong> (cópiala ahora).`;
          }
        } else {
          toast('Usuario creado correctamente.');
        }
      } catch (e) {
        alert(`No se pudo crear el usuario: ${e.message}`);
      }
    };
  }

  function openEditUserModal(uid) {
    const u = cacheUsers.find(x => x.id === uid);
    if (!u) return;
    const currentRoleId = u.roles.length ? u.roles[0].id : '';

    openModal(`✏️ Editar usuario · ${esc(u.full_name)}`, `
      <form id="adm-edit-user-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field">
          <label>Nombre y apellidos *</label>
          <input type="text" name="full_name" value="${esc(u.full_name)}" required>
        </div>

        <div class="field">
          <label>Rol asignado *</label>
          <select name="role_id" required>
            ${cacheRoles.map(r => `<option value="${esc(r.id)}" ${r.id === currentRoleId ? 'selected' : ''}>${esc(r.name)} — ${esc(getScopeInfo(r.default_scope_type).short)}</option>`).join('')}
          </select>
        </div>

        <div class="field">
          <label>Vínculo con ficha de Gestor HO SAP</label>
          <select name="sap_gestor_select">
            <option value="">— Sin vínculo directo —</option>
            ${cacheHoCatalog.gestores.map(g => {
              const selected = u.sap_gestor_id && g.gestor_id === u.sap_gestor_id;
              return `<option value="${esc(g.gestor_id || '')}|${esc(g.gestor || '')}" ${selected ? 'selected' : ''}>${esc(g.gestor)} (${esc(g.gestor_id || 'sin ID')} · ${g.workers_count} operarios)</option>`;
            }).join('')}
          </select>
        </div>

        ${u.locked_until ? `
          <label style="display:flex;align-items:center;gap:8px;font-weight:700;color:var(--warning);cursor:pointer;">
            <input type="checkbox" name="unlock" value="1" checked style="width:16px;height:16px;">
            Desbloquear cuenta bloqueada por intentos fallidos
          </label>
        ` : ''}

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
          <button type="button" class="btn btn-ghost" onclick="window.AdminApp.closeModal()">Cancelar</button>
          <button type="submit" class="btn btn-success">Guardar cambios</button>
        </div>
      </form>
    `);

    document.getElementById('adm-edit-user-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const sapSel = String(fd.get('sap_gestor_select') || '').split('|');
      try {
        await api(`/api/v2/admin/users/${uid}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name: fd.get('full_name'),
            role_ids: [fd.get('role_id')],
            sap_gestor_id: sapSel[0] || '',
            sap_match_name: sapSel[1] || fd.get('full_name'),
            unlock: Boolean(fd.get('unlock')),
          }),
        });
        closeModal();
        toast('Usuario actualizado correctamente.');
        loadTab('users');
      } catch (e) {
        alert(`No se pudo actualizar: ${e.message}`);
      }
    };
  }

  function openAddScopeModal(uid) {
    const u = cacheUsers.find(x => x.id === uid);
    if (!u) return;

    openModal(`📌 Asignar clientes o equipo a ${esc(u.full_name)}`, `
      <p style="margin:0 0 14px;color:var(--muted);font-size:13.5px;">
        Elige qué quieres asignarle a esta persona sin tener que escribir códigos de memoria.
      </p>
      <form id="adm-add-scope-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="field">
          <label>¿Qué tipo de asignación quieres añadir?</label>
          <select id="scope-type-sel" name="scope_type">
            <option value="CLIENT">Cliente concreto (ideal para Gestor Básico)</option>
            <option value="SAP_GESTOR">Gestor HO SAP a su cargo (ideal para Coordinador)</option>
            <option value="PROJECT">Proyecto concreto</option>
            <option value="TERRITORY">Territorio / Zona</option>
          </select>
        </div>

        <div class="field" id="scope-value-wrap"></div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px;">
          <button type="button" class="btn btn-ghost" onclick="window.AdminApp.closeModal()">Cancelar</button>
          <button type="submit" class="btn btn-success">Añadir asignación</button>
        </div>
      </form>
    `);

    const renderValueInput = () => {
      const type = document.getElementById('scope-type-sel').value;
      const wrap = document.getElementById('scope-value-wrap');
      if (type === 'CLIENT' && cacheHoCatalog.clientes.length) {
        wrap.innerHTML = `
          <label>Selecciona el cliente</label>
          <select name="scope_value" required>
            <option value="">— Elige un cliente de HO SAP —</option>
            ${cacheHoCatalog.clientes.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
          </select>
        `;
      } else if (type === 'SAP_GESTOR' && cacheHoCatalog.gestores.length) {
        wrap.innerHTML = `
          <label>Selecciona el gestor a su cargo</label>
          <select name="scope_value" required>
            <option value="">— Elige un gestor de HO SAP —</option>
            ${cacheHoCatalog.gestores.map(g => `<option value="${esc(g.gestor_id || g.gestor)}">${esc(g.gestor)} (${esc(g.gestor_id || 'sin ID')}${g.workers_count > 0 ? ` · ${g.workers_count} op.` : ' · SAP HO'})</option>`).join('')}
          </select>
        `;
      } else if (type === 'PROJECT' && cacheHoCatalog.proyectos.length) {
        wrap.innerHTML = `
          <label>Selecciona el proyecto</label>
          <select name="scope_value" required>
            <option value="">— Elige un proyecto —</option>
            ${cacheHoCatalog.proyectos.map(p => `<option value="${esc(p.id_proyecto || p.denominacion)}">${esc(p.cliente)} · ${esc(p.denominacion || p.id_proyecto)}</option>`).join('')}
          </select>
        `;
      } else {
        wrap.innerHTML = `
          <label>Nombre o código</label>
          <input type="text" name="scope_value" placeholder="Ej. BARCELONA, GIRONA..." required>
        `;
      }
    };

    document.getElementById('scope-type-sel').onchange = renderValueInput;
    renderValueInput();

    document.getElementById('adm-add-scope-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        await api(`/api/v2/admin/users/${uid}/scopes`, {
          method: 'POST',
          body: JSON.stringify({
            scope_type: String(fd.get('scope_type') || '').trim().toUpperCase(),
            scope_value: String(fd.get('scope_value') || '').trim(),
          }),
        });
        closeModal();
        toast('Asignación añadida correctamente.');
        loadTab('users');
      } catch (e) {
        alert(`No se pudo añadir: ${e.message}`);
      }
    };
  }

  // ============================================================================
  // 4. MÓDULOS ACTIVOS
  // ============================================================================
  async function renderModules(container) {
    const pRes = await api('/api/v2/admin/permissions');
    container.innerHTML = `
      <div class="card">
        <h3>Módulos de la aplicación</h3>
        <p style="margin:0 0 14px;color:var(--muted);font-size:13.5px;">
          Si desactivas un módulo aquí, quedará oculto temporalmente para todos los usuarios.
        </p>
        <table>
          <thead><tr><th>Módulo</th><th>Identificador</th><th>Estado</th><th>Acción</th></tr></thead>
          <tbody>
            ${pRes.modules.map(m => `
              <tr>
                <td>
                  <strong style="font-size:14.5px;">${esc(m.icon)} ${esc(m.num_label && m.code !== 'admin' ? 'Módulo ' + m.num_label + ' · ' : '')}${esc(m.name)}</strong>
                </td>
                <td><code>${esc(m.code)}</code></td>
                <td>${m.is_active ? '<span class="badge ok">Activo</span>' : '<span class="badge err">Desactivado</span>'}</td>
                <td>
                  ${m.code !== 'admin'
                    ? `<button class="btn btn-sm ${m.is_active ? 'btn-danger' : 'btn-success'}" onclick="window.AdminApp.toggleModule('${esc(m.code)}',${m.is_active ? 'false' : 'true'})">${m.is_active ? 'Desactivar' : 'Activar'}</button>`
                    : '<span class="badge gray">Siempre activo</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // ============================================================================
  // 5. SESIONES ABIERTAS
  // ============================================================================
  async function renderSessions(container) {
    const res = await api('/api/v2/admin/sessions');
    container.innerHTML = `
      <div class="card">
        <h3>Sesiones recientes y abiertas (${res.items.length})</h3>
        <div style="overflow-x:auto;">
          <table>
            <thead><tr><th>Usuario</th><th>Dirección IP</th><th>Inicio</th><th>Caduca</th><th>Estado</th><th>Acción</th></tr></thead>
            <tbody>
              ${res.items.map(s => `
                <tr>
                  <td>
                    <strong>${esc(s.full_name)}</strong>
                    <div style="font-size:12px;color:var(--muted);">${esc(s.email)}</div>
                  </td>
                  <td><code>${esc(s.ip_address || '-')}</code></td>
                  <td>${esc(formatDateShort(s.created_at))}</td>
                  <td>${esc(formatDateShort(s.expires_at))}</td>
                  <td>${s.revoked_at ? '<span class="badge err">Cerrada</span>' : '<span class="badge ok">Activa</span>'}</td>
                  <td>${!s.revoked_at ? `<button class="btn btn-sm btn-danger" onclick="window.AdminApp.revokeSession('${esc(s.id)}')">Cerrar sesión</button>` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ============================================================================
  // 6. HISTORIAL DE CAMBIOS (AUDITORÍA)
  // ============================================================================
  async function renderAudit(container) {
    const res = await api('/api/v2/admin/audit?limit=150');
    const items = res.items || [];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Historial de cambios (${res.total} eventos)</h3>
            <div style="font-size:13px;color:var(--muted);">Registro automático de accesos, cambios de permisos y acciones críticas</div>
          </div>
          <div style="min-width:260px;">
            <input type="search" id="adm-audit-search" placeholder="🔍 Filtrar por usuario, acción o detalle..." value="${esc(auditSearchQuery)}">
          </div>
        </div>
        <div style="overflow-x:auto;" id="adm-audit-table-wrap"></div>
      </div>
    `;

    const drawAuditTable = () => {
      const q = auditSearchQuery.trim().toLowerCase();
      const rows = items.filter(a => {
        if (!q) return true;
        return [a.actor, a.module, a.action, a.details, a.ip_address].join(' ').toLowerCase().includes(q);
      });
      document.getElementById('adm-audit-table-wrap').innerHTML = `
        <table>
          <thead><tr><th>Fecha</th><th>Usuario</th><th>Sección</th><th>Acción</th><th>Detalle</th><th>IP</th></tr></thead>
          <tbody>
            ${rows.map(a => `
              <tr>
                <td style="white-space:nowrap;">${esc(formatDateShort(a.ts))}</td>
                <td><strong>${esc(a.actor)}</strong><div style="font-size:11.5px;color:var(--muted);">${esc(a.role_code || '')}</div></td>
                <td><span class="badge gray">${esc(a.module)}</span></td>
                <td><strong>${esc(a.action)}</strong></td>
                <td>${esc(a.details)}</td>
                <td><code>${esc(a.ip_address || '-')}</code></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    };

    document.getElementById('adm-audit-search').addEventListener('input', (e) => {
      auditSearchQuery = e.target.value;
      drawAuditTable();
    });
    drawAuditTable();
  }

  // ============================================================================
  // ACCIONES EXPUESTAS
  // ============================================================================
  window.AdminApp = {
    goTab(tab) {
      loadTab(tab);
    },
    closeModal,

    // Roles
    selectRole(roleId) {
      if (roleHasUnsavedChanges && roleId !== selectedRoleId) {
        if (!confirm('Tienes cambios sin guardar en el rol actual. ¿Cambiar de rol sin guardar?')) return;
      }
      selectedRoleId = roleId;
      roleHasUnsavedChanges = false;
      document.querySelectorAll('.role-selector-item').forEach(el => {
        el.classList.toggle('active', el.getAttribute('onclick')?.includes(`'${roleId}'`));
      });
      renderSelectedRoleEditor();
    },
    markRoleDirty() {
      showUnsavedBar(true);
    },
    onScopeChange() {
      const sel = document.getElementById('role-edit-scope');
      const help = document.getElementById('role-scope-help');
      if (sel && help) {
        help.textContent = getScopeInfo(sel.value).help;
      }
      showUnsavedBar(true);
    },
    onPermCheckboxChange() {
      updateRolePermCounters();
      showUnsavedBar(true);
    },
    toggleModulePerms(modCode, checked) {
      const grid = document.getElementById('role-perms-grid');
      if (!grid) return;
      grid.querySelectorAll(`input[data-perm-cb="1"][data-mod="${modCode}"]`).forEach(cb => {
        if (!cb.disabled) cb.checked = checked;
      });
      updateRolePermCounters();
      showUnsavedBar(true);
    },
    applyRolePreset(mode) {
      const grid = document.getElementById('role-perms-grid');
      if (!grid) return;
      grid.querySelectorAll('input[data-perm-cb="1"]').forEach(cb => {
        if (cb.disabled) return;
        const mod = cb.getAttribute('data-mod');
        const act = cb.getAttribute('data-action');
        if (mode === 'none') {
          cb.checked = false;
        } else if (mode === 'readonly') {
          cb.checked = mod !== 'admin' && (act === 'view' || act === 'export');
        } else if (mode === 'operative') {
          cb.checked = ['operations', 'time_tracking', 'brigada_bcn'].includes(mod) && ['view', 'create', 'edit', 'export'].includes(act);
        } else if (mode === 'all_no_admin') {
          cb.checked = mod !== 'admin';
        }
      });
      updateRolePermCounters();
      showUnsavedBar(true);
    },
    discardRoleChanges() {
      roleHasUnsavedChanges = false;
      renderSelectedRoleEditor();
    },
    async saveCurrentRole(roleId) {
      const nameEl = document.getElementById('role-edit-name');
      const descEl = document.getElementById('role-edit-desc');
      const scopeEl = document.getElementById('role-edit-scope');
      const grid = document.getElementById('role-perms-grid');
      const checkedIds = Array.from(grid.querySelectorAll('input[data-perm-cb="1"]:checked')).map(cb => cb.value);

      try {
        if (nameEl && scopeEl) {
          await api(`/api/v2/admin/roles/${roleId}`, {
            method: 'PUT',
            body: JSON.stringify({
              name: nameEl.value.trim(),
              description: descEl ? descEl.value.trim() : '',
              default_scope_type: scopeEl.value,
            }),
          });
        }
        await api(`/api/v2/admin/roles/${roleId}/permissions`, {
          method: 'PUT',
          body: JSON.stringify({ permission_ids: checkedIds }),
        });
        roleHasUnsavedChanges = false;
        toast('✅ Cambios del rol guardados correctamente.');
        loadTab('roles');
      } catch (e) {
        alert(`No se pudieron guardar los cambios: ${e.message}`);
      }
    },
    openCreateRoleModal,
    openRolesComparison,
    async deleteRole(roleId) {
      const role = cacheRoles.find(r => r.id === roleId);
      if (!confirm(`¿Seguro que quieres eliminar el rol "${role ? role.name : ''}"?`)) return;
      await api(`/api/v2/admin/roles/${roleId}`, { method: 'DELETE' });
      selectedRoleId = null;
      roleHasUnsavedChanges = false;
      toast('Rol eliminado.');
      loadTab('roles');
    },

    // Usuarios
    openCreateUserModal,
    openEditUserModal,
    openAddScopeModal,
    async toggleActive(uid, isActive) {
      await api(`/api/v2/admin/users/${uid}`, { method: 'PUT', body: JSON.stringify({ is_active: isActive }) });
      toast(isActive ? 'Usuario activado.' : 'Usuario desactivado y sesiones cerradas.');
      loadTab('users');
    },
    async resetPass(uid) {
      const res = await api(`/api/v2/admin/users/${uid}/reset-temp-password`, { method: 'POST' });
      openModal('🔑 Nueva clave temporal generada', `
        <p style="margin:0 0 12px;">Se ha generado una clave temporal de 1 uso para <strong>${esc(res.email)}</strong> y se han cerrado sus sesiones anteriores.</p>
        <div style="background:var(--success-soft);border:1.5px solid var(--success-border);border-radius:10px;padding:14px;text-align:center;font-size:20px;font-weight:800;letter-spacing:1px;color:var(--success);margin-bottom:14px;">
          ${esc(res.temp_password)}
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn" onclick="window.AdminApp.closeModal()">Entendido</button>
        </div>
      `);
      loadTab('users');
    },
    async delScope(sid) {
      await api(`/api/v2/admin/scopes/${sid}`, { method: 'DELETE' });
      toast('Asignación eliminada.');
      loadTab('users');
    },

    // Módulos y Sesiones
    async toggleModule(code, isActive) {
      await api(`/api/v2/admin/modules/${code}`, { method: 'PUT', body: JSON.stringify({ is_active: isActive }) });
      toast(`Módulo actualizado.`);
      loadTab('modules');
    },
    async revokeSession(sid) {
      await api(`/api/v2/admin/sessions/${sid}/revoke`, { method: 'POST' });
      toast('Sesión cerrada correctamente.');
      loadTab('sessions');
    },
  };

  initAdmin();
})();
