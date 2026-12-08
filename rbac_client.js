/**
 * ============================================================================
 * SIFU RBAC CLIENT v1.0
 * Autenticación real contra FastAPI (/api/v2/auth/*), gestión de sesiones JWT,
 * control de permisos dinámicos, vistas filtradas por HO SAP y Módulo 5 Brigada BCN.
 * ============================================================================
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
  const OFFLINE_SESSION_KEY = 'sifu_rbac_offline_session';
  let _cachedStaticStore = null;

  const state = {
    accessToken: sessionStorage.getItem(TOKEN_KEY) || '',
    user: null,
    roles: [],
    roleCodes: [],
    permissions: new Set(),
    modules: [],
    scope: null,
    canAccessAdmin: false,
    authenticated: false,
  };

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function applyAuthPayload(data) {
    if (data.access_token) {
      state.accessToken = data.access_token;
      sessionStorage.setItem(TOKEN_KEY, data.access_token);
    }
    state.user = data.user || null;
    state.roles = data.roles || [];
    state.roleCodes = data.role_codes || [];
    state.permissions = new Set(data.permissions || []);
    state.modules = data.modules || [];
    state.scope = data.scope || null;
    state.canAccessAdmin = Boolean(data.can_access_admin);
    state.authenticated = Boolean(state.user);
    syncLegacySecurityBridge();
  }

  function clearAuthState() {
    state.accessToken = '';
    state.user = null;
    state.roles = [];
    state.roleCodes = [];
    state.permissions = new Set();
    state.modules = [];
    state.scope = null;
    state.canAccessAdmin = false;
    state.authenticated = false;
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(OFFLINE_SESSION_KEY);
    sessionStorage.removeItem('sifu_auth_granted');
  }

  function syncLegacySecurityBridge() {
    if (!state.user) return;
    sessionStorage.setItem('sifu_auth_granted', 'true');
    if (window.SecurityManager) {
      window.SecurityManager.currentUser = {
        id: state.user.id,
        name: state.user.full_name,
        email: state.user.email,
        role: state.roleCodes[0] || 'VIEWER',
      };
    }
    const badge = document.getElementById('user-security-badge');
    if (badge) {
      const roleName = (state.roles[0] && state.roles[0].name) || state.roleCodes[0] || 'Usuario';
      const adminUrl = window.location.hostname.endsWith('github.io') ? 'admin.html' : `${API_BASE}/admin`;
      const adminBtn = state.canAccessAdmin
        ? `<a href="${adminUrl}" target="_blank" style="background:#0f172a;color:#38bdf8;border:1px solid #38bdf8;padding:4px 10px;border-radius:6px;font-size:11px;font-weight:700;text-decoration:none;">⚙️ Admin</a>`
        : '';
      badge.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;font-family:Inter,system-ui,sans-serif;">
          <div style="background:rgba(15,23,42,0.08);padding:4px 10px;border-radius:8px;font-size:11px;line-height:1.2;">
            <strong style="color:#0f172a;">${esc(state.user.full_name)}</strong>
            <span style="color:#2563eb;font-weight:700;margin-left:6px;">${esc(roleName)}</span>
          </div>
          ${adminBtn}
          <button onclick="window.SifuRBAC.logout()" style="background:#fee2e2;color:#b91c1c;border:1px solid #fecaca;padding:4px 9px;border-radius:6px;font-size:11px;font-weight:700;cursor:pointer;">Salir</button>
        </div>
      `;
    }

    // Actualizar también el chip de usuario en la cabecera superior derecha
    const fullName = state.user.full_name || state.user.email || 'Usuario SIFU';
    const roleNameTop = (state.roles[0] && state.roles[0].name) || state.roleCodes[0] || 'Usuario';
    const nameParts = String(fullName).trim().split(/\s+/).filter(Boolean);
    const initials = nameParts.length >= 2
      ? (nameParts[0][0] + nameParts[1][0]).toUpperCase()
      : String(fullName).slice(0, 2).toUpperCase();
    const hdrChip = document.getElementById('ent-header-user-chip') || document.querySelector('.ent-user-chip');
    const hdrAvatar = document.getElementById('ent-header-user-avatar') || document.querySelector('.ent-user-avatar');
    const hdrName = document.getElementById('ent-header-user-name') || document.querySelector('.ent-user-name');
    const hdrRole = document.getElementById('ent-header-user-role') || document.querySelector('.ent-user-role');
    if (hdrChip) hdrChip.title = `${fullName} · ${roleNameTop}${state.user.email ? ` (${state.user.email})` : ''}`;
    if (hdrAvatar) hdrAvatar.textContent = initials || 'US';
    if (hdrName) hdrName.textContent = fullName;
    if (hdrRole) hdrRole.textContent = roleNameTop;
    if (window.SifuEnterprisePlatform && typeof window.SifuEnterprisePlatform.syncHeaderUser === 'function') {
      window.SifuEnterprisePlatform.syncHeaderUser();
    }
  }

  async function apiFetch(path, options = {}, _retried = false) {
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (state.accessToken) {
      headers['Authorization'] = `Bearer ${state.accessToken}`;
    }
    const fetchOpts = {
      ...options,
      headers,
    };
    const isCrossOriginLocal = window.location.origin !== API_BASE;
    if (!isCrossOriginLocal) {
      fetchOpts.credentials = 'include';
    }
    let timeoutId = null;
    if (isCrossOriginLocal && !fetchOpts.signal && typeof AbortController !== 'undefined') {
      const ctrl = new AbortController();
      fetchOpts.signal = ctrl.signal;
      timeoutId = setTimeout(() => ctrl.abort(), 1600);
    }
    let res;
    try {
      res = await fetch(url, fetchOpts);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    if (res.status === 401 && !_retried && !path.includes('/auth/login') && !path.includes('/auth/refresh')) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        return apiFetch(path, options, true);
      }
      clearAuthState();
      showLoginOverlay('Tu sesión ha expirado. Inicia sesión de nuevo.');
    }

    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { detail: text }; }
    if (!res.ok) {
      const err = new Error(json.detail || `Error HTTP ${res.status}`);
      err.status = res.status;
      err.payload = json;
      throw err;
    }
    return json;
  }

  async function tryRefreshSession() {
    if (window.location.origin !== API_BASE) return false;
    try {
      const res = await fetch(`${API_BASE}/api/v2/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) return false;
      const data = await res.json();
      applyAuthPayload(data);
      return true;
    } catch (e) {
      return false;
    }
  }

  function normIdentifier(val) {
    return String(val || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  async function loadStaticRbacStore() {
    if (_cachedStaticStore) return _cachedStaticStore;
    const res = await fetch(`./rbac_store.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('No se pudo cargar el directorio de cuentas web.');
    _cachedStaticStore = await res.json();
    return _cachedStaticStore;
  }

  function buildOfflineAuthPayload(store, user) {
    const allRoles = Array.isArray(store.roles) ? store.roles : [];
    const allModules = Array.isArray(store.modules) ? store.modules : [];
    const userRoleIds = new Set(user.role_ids || []);
    const userRoleCodes = new Set(user.role_codes || []);

    const roles = allRoles.filter(r => userRoleIds.has(r.id) || userRoleCodes.has(r.code));
    const roleCodes = roles.length
      ? roles.map(r => r.code)
      : (Array.isArray(user.role_codes) && user.role_codes.length ? user.role_codes : ['VIEWER']);

    const isAdmin = roleCodes.includes('ADMIN');
    const permSet = new Set();
    if (isAdmin) {
      permSet.add('*');
    } else {
      roles.forEach(r => (r.permission_codes || []).forEach(p => permSet.add(p)));
      // Control Horario (Módulo 4) habilitado en todas las cuentas autenticadas
      ['time_tracking:view', 'time_tracking:create', 'time_tracking:edit', 'time_tracking:export'].forEach(p => permSet.add(p));
    }

    const activeModules = allModules.filter(m => m.is_active !== 0);
    const modules = isAdmin
      ? activeModules
      : activeModules.filter(m => {
          if (m.code === 'admin') return Array.from(permSet).some(p => p.startsWith('admin:'));
          return Array.from(permSet).some(p => p.startsWith(`${m.code}:`));
        });

    const primaryRole = roles.slice().sort((a, b) => (b.priority || 0) - (a.priority || 0))[0] || {};
    const scopeType = isAdmin ? 'ALL' : (primaryRole.default_scope_type || 'SAP_GESTOR');
    const scopeLabels = {
      ALL: 'Acceso Global (Toda la Delegación)',
      SAP_GESTOR: `Cartera HO SAP (${user.full_name || user.sap_gestor_id || 'Gestor'})`,
      ASSIGNED_CLIENTS: 'Clientes Asignados',
      TEAM_GESTORES: 'Equipo de Gestores',
      BRIGADA_ONLY: 'Módulo 5 · Brigada BCN',
    };

    const canAccessAdmin = isAdmin || Array.from(permSet).some(p => p.startsWith('admin:'));

    return {
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name || user.username || user.email,
        sap_gestor_id: user.sap_gestor_id || '',
        must_change_password: false,
      },
      roles: roles.map(r => ({
        id: r.id,
        code: r.code,
        name: r.name,
        default_scope_type: r.default_scope_type,
      })),
      role_codes: roleCodes,
      permissions: Array.from(permSet),
      modules: modules.map(m => ({ code: m.code, name: m.name })),
      scope: {
        scope_type: scopeType,
        is_unrestricted: isAdmin || scopeType === 'ALL',
        display_label: scopeLabels[scopeType] || 'Acceso Autorizado',
        sap_gestor_id: user.sap_gestor_id || '',
        scopes: user.scopes || [],
      },
      can_access_admin: canAccessAdmin,
      offline_mode: true,
    };
  }

  async function authenticateOfflineWithStore(identifier, password) {
    const store = await loadStaticRbacStore();
    const users = Array.isArray(store.users) ? store.users : [];
    const target = normIdentifier(identifier);
    const hashed = await sha256Hex(password);

    // Si viene sin identificador (modo PIN rápido), buscar cualquier usuario activo con ese PIN/clave
    if (!target) {
      const matched = users.find(u => {
        if (u.is_active === 0) return false;
        if (u.password_sha256 && u.password_sha256 === hashed) return true;
        if (u.legacy_pin_sha256 && u.legacy_pin_sha256 === hashed) return true;
        if (u.id === 'usr_admin_root' && hashed === LEGACY_PIN_SHA256) return true;
        return false;
      });
      if (!matched) {
        return { ok: false, error: 'PIN incorrecto.' };
      }
      const payload = buildOfflineAuthPayload(store, matched);
      sessionStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify(payload));
      return { ok: true, payload };
    }

    const user = users.find(u => {
      const emailNorm = normIdentifier(u.email);
      const emailLocal = emailNorm.includes('@') ? emailNorm.split('@')[0] : emailNorm;
      const userNorm = normIdentifier(u.username);
      const nameNorm = normIdentifier(u.full_name);
      return target === emailNorm || target === emailLocal || target === userNorm || target === nameNorm;
    });

    if (!user) {
      return { ok: false, error: 'Usuario o contraseña incorrectos.' };
    }
    if (user.is_active === 0) {
      return { ok: false, error: 'Esta cuenta está desactivada.' };
    }

    const validHashes = [user.password_sha256, user.legacy_pin_sha256].filter(Boolean);
    if (user.id === 'usr_admin_root') validHashes.push(LEGACY_PIN_SHA256);

    if (validHashes.length === 0) {
      return {
        ok: false,
        error: 'Esta cuenta aún no tiene clave sincronizada para acceso web. El administrador debe actualizar su clave en el Panel Admin.',
      };
    }

    if (!validHashes.includes(hashed)) {
      return { ok: false, error: 'Usuario o contraseña incorrectos.' };
    }

    const payload = buildOfflineAuthPayload(store, user);
    sessionStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify(payload));
    return { ok: true, payload };
  }

  async function bootstrapSession() {
    if (state.accessToken) {
      try {
        const data = await apiFetch('/api/v2/auth/me');
        applyAuthPayload(data);
        onAuthenticated();
        return true;
      } catch (e) {
        // Intentar refresh cookie o sesión web
      }
    }
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      onAuthenticated();
      return true;
    }
    try {
      const savedOffline = sessionStorage.getItem(OFFLINE_SESSION_KEY);
      if (savedOffline) {
        const parsed = JSON.parse(savedOffline);
        if (parsed && parsed.user) {
          applyAuthPayload(parsed);
          onAuthenticated();
          return true;
        }
      }
    } catch (e) {}
    showLoginOverlay();
    return false;
  }

  function getFirstAllowedModule() {
    const opModules = state.modules.filter(m => m.code !== 'admin');
    if (opModules.length > 0) return opModules[0].code;
    return 'brigada_bcn';
  }

  function refreshEnterpriseShell() {
    if (window.SifuEnterprisePlatform) {
      try {
        if (typeof window.SifuEnterprisePlatform.syncHeaderUser === 'function') {
          window.SifuEnterprisePlatform.syncHeaderUser();
        }
        const navContainer = document.querySelector('.ent-sidebar-nav');
        if (navContainer && typeof window.SifuEnterprisePlatform.renderSidebarItems === 'function') {
          navContainer.innerHTML = window.SifuEnterprisePlatform.renderSidebarItems();
          if (typeof window.SifuEnterprisePlatform.bindSidebarEvents === 'function') {
            window.SifuEnterprisePlatform.bindSidebarEvents();
          }
        }
        const targetMod = getFirstAllowedModule();
        if (typeof window.SifuEnterprisePlatform.switchModule === 'function') {
          window.SifuEnterprisePlatform.switchModule(targetMod);
        }
      } catch (e) {
        console.warn('[RBAC] Error refrescando shell:', e);
      }
    }
  }

  function onAuthenticated() {
    if (state.user && state.user.must_change_password) {
      showForceChangePasswordModal();
      return;
    }
    // Si el usuario acaba de hacer login desde la pantalla sin sesión, los *_data.js
    // llegaron vacíos antes de tener cookie; recargar 1 sola vez ya autenticado para cargar toda su cartera.
    const checkAndReloadIfMissingData = () => {
      if (!window.HO_CARTERAS_PAYLOAD) {
        try {
          const lastTs = Number(sessionStorage.getItem('sifu_post_login_reload_ts') || '0');
          if (Date.now() - lastTs > 8000) {
            sessionStorage.setItem('sifu_post_login_reload_ts', String(Date.now()));
            window.location.reload();
            return true;
          }
        } catch (_) {}
      }
      return false;
    };
    if (document.readyState === 'complete') {
      if (checkAndReloadIfMissingData()) return;
    } else {
      window.addEventListener('load', () => { checkAndReloadIfMissingData(); }, { once: true });
    }

    const overlay = document.getElementById('auth-overlay');
    if (overlay) {
      overlay.style.opacity = '0';
      setTimeout(() => { overlay.style.display = 'none'; }, 180);
    }
    syncLegacySecurityBridge();
    setTimeout(refreshEnterpriseShell, 60);
  }

  const LEGACY_PIN_SHA256 = 'b8dc2c143be8994682b08461f46487e05874e59dd9ab65cf973e3a3c67a763aa';

  async function sha256Hex(text) {
    const buf = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function enterOfflineAdminFallback() {
    applyAuthPayload({
      user: { id: 'usr_admin_root', email: 'admin@gruposifu.com', full_name: 'Alejandro Coscolin (Modo Local)', sap_gestor_id: '00062620', must_change_password: false },
      roles: [{ id: 'role_admin', code: 'ADMIN', name: 'Administrador', default_scope_type: 'ALL' }],
      role_codes: ['ADMIN'],
      permissions: ['*'],
      modules: [
        { code: 'war_room', name: 'Centro de Control' },
        { code: 'censo_gestores', name: 'Censo por Gestor' },
        { code: 'operations', name: 'Cartera Operativa' },
        { code: 'sap_ho', name: 'SAP S/4HANA Suite' },
        { code: 'cmh', name: 'Control Mensual (CMH)' },
        { code: 'time_tracking', name: 'Control Horario' },
        { code: 'brigada_bcn', name: 'Brigada BCN' },
      ],
      scope: { scope_type: 'ALL', is_unrestricted: true, display_label: 'Acceso Global (Modo Local)' },
      can_access_admin: true,
    });
    onAuthenticated();
  }

  function showLoginOverlay(noticeMsg = '') {
    let overlay = document.getElementById('auth-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'auth-overlay';
      document.body.prepend(overlay);
    }
    overlay.style.cssText = 'position:fixed;inset:0;z-index:999999;background:radial-gradient(circle at top,#1e293b 0%,#0f172a 70%);display:flex;align-items:center;justify-content:center;font-family:Inter,Outfit,system-ui,sans-serif;transition:opacity 0.3s ease;padding:20px;';
    overlay.style.display = 'flex';
    overlay.style.opacity = '1';

    overlay.innerHTML = `
      <div style="background:rgba(15,23,42,0.92);backdrop-filter:blur(16px);padding:34px 30px;border-radius:20px;border:1px solid rgba(148,163,184,0.2);max-width:390px;width:100%;box-shadow:0 25px 50px -12px rgba(0,0,0,0.6);color:#f8fafc;">
        <div style="text-align:center;margin-bottom:20px;">
          <div style="font-size:34px;margin-bottom:8px;">🔒</div>
          <h2 style="margin:0 0 4px;font-size:21px;font-weight:800;letter-spacing:0.5px;">SIFU OPERACIONES</h2>
          <p style="margin:0;color:#94a3b8;font-size:12.5px;">Acceso rápido por PIN o Usuario</p>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;background:rgba(2,6,23,0.6);padding:4px;border-radius:10px;margin-bottom:18px;">
          <button type="button" id="tab-pin-btn" style="padding:8px;border:none;border-radius:8px;font-weight:700;font-size:12.5px;cursor:pointer;background:#2563eb;color:#fff;">⚡ PIN Rápido</button>
          <button type="button" id="tab-user-btn" style="padding:8px;border:none;border-radius:8px;font-weight:700;font-size:12.5px;cursor:pointer;background:transparent;color:#94a3b8;">👤 Usuario</button>
        </div>

        ${noticeMsg ? `<div style="background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#fcd34d;padding:9px 11px;border-radius:10px;font-size:12px;margin-bottom:14px;">${esc(noticeMsg)}</div>` : ''}

        <div id="rbac-pin-view">
          <form id="rbac-pin-form" style="display:flex;flex-direction:column;gap:12px;">
            <input type="password" id="rbac-quick-pin" inputmode="numeric" maxlength="16" placeholder="••••" autocomplete="off"
              style="width:100%;box-sizing:border-box;padding:15px;font-size:26px;text-align:center;letter-spacing:12px;border-radius:12px;border:2px solid rgba(148,163,184,0.22);background:rgba(2,6,23,0.7);color:#fff;outline:none;">
            <div id="rbac-pin-error" style="color:#f87171;font-size:12.5px;min-height:18px;text-align:center;font-weight:600;"></div>
            <button type="submit" id="rbac-pin-submit"
              style="background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#fff;border:none;padding:13px;border-radius:10px;font-weight:700;font-size:14px;cursor:pointer;">
              ENTRAR
            </button>
          </form>
        </div>

        <div id="rbac-login-view" style="display:none;">
          <form id="rbac-login-form" style="display:flex;flex-direction:column;gap:12px;">
            <div>
              <label style="display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin-bottom:5px;">Usuario o correo</label>
              <input type="text" id="rbac-email" required autocomplete="username" placeholder="Ej. admin, jordi o correo"
                style="width:100%;box-sizing:border-box;padding:11px 13px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#fff;font-size:14px;outline:none;">
            </div>
            <div>
              <label style="display:block;font-size:12px;font-weight:600;color:#cbd5e1;margin-bottom:5px;">PIN o Contraseña</label>
              <input type="password" id="rbac-password" required autocomplete="current-password" placeholder="••••"
                style="width:100%;box-sizing:border-box;padding:11px 13px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#fff;font-size:14px;outline:none;">
            </div>
            <div id="rbac-login-error" style="color:#f87171;font-size:12.5px;min-height:18px;font-weight:600;"></div>
            <button type="submit" id="rbac-login-btn"
              style="background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#fff;border:none;padding:13px;border-radius:10px;font-weight:700;font-size:14px;cursor:pointer;">
              INICIAR SESIÓN
            </button>
          </form>
          <div style="text-align:center;margin-top:12px;">
            <button type="button" id="rbac-show-forgot" style="background:none;border:none;color:#60a5fa;font-size:12px;cursor:pointer;text-decoration:underline;">
              ¿Olvidaste tu clave?
            </button>
          </div>
        </div>

        <div id="rbac-forgot-view" style="display:none;">
          <div style="display:flex;flex-direction:column;gap:9px;">
            <input type="text" id="rbac-forgot-email" placeholder="Tu usuario o correo"
              style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#fff;font-size:13px;">
            <button type="button" id="rbac-forgot-submit"
              style="background:#0ea5e9;color:#fff;border:none;padding:10px;border-radius:10px;font-weight:700;cursor:pointer;">Solicitar recuperación</button>
            <input type="text" id="rbac-reset-token" placeholder="Código recibido"
              style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#fff;font-size:13px;">
            <input type="password" id="rbac-reset-newpass" placeholder="Nueva clave (mín. 4 caracteres)"
              style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.25);background:rgba(2,6,23,0.65);color:#fff;font-size:13px;">
            <button type="button" id="rbac-reset-submit"
              style="background:#10b981;color:#fff;border:none;padding:10px;border-radius:10px;font-weight:700;cursor:pointer;">Cambiar clave</button>
            <div id="rbac-forgot-msg" style="font-size:12px;color:#cbd5e1;min-height:16px;"></div>
            <button type="button" id="rbac-back-login" style="background:none;border:none;color:#94a3b8;font-size:12px;cursor:pointer;">← Volver</button>
          </div>
        </div>
      </div>
    `;

    const tabPinBtn = document.getElementById('tab-pin-btn');
    const tabUserBtn = document.getElementById('tab-user-btn');
    const pinView = document.getElementById('rbac-pin-view');
    const userView = document.getElementById('rbac-login-view');
    const forgotView = document.getElementById('rbac-forgot-view');

    function setTab(mode) {
      forgotView.style.display = 'none';
      if (mode === 'pin') {
        pinView.style.display = 'block';
        userView.style.display = 'none';
        tabPinBtn.style.background = '#2563eb'; tabPinBtn.style.color = '#fff';
        tabUserBtn.style.background = 'transparent'; tabUserBtn.style.color = '#94a3b8';
        setTimeout(() => document.getElementById('rbac-quick-pin')?.focus(), 50);
      } else {
        pinView.style.display = 'none';
        userView.style.display = 'block';
        tabUserBtn.style.background = '#2563eb'; tabUserBtn.style.color = '#fff';
        tabPinBtn.style.background = 'transparent'; tabPinBtn.style.color = '#94a3b8';
        setTimeout(() => document.getElementById('rbac-email')?.focus(), 50);
      }
    }
    tabPinBtn.onclick = () => setTab('pin');
    tabUserBtn.onclick = () => setTab('user');
    setTimeout(() => document.getElementById('rbac-quick-pin')?.focus(), 50);

    // 1. Acceso rápido por PIN (intenta backend primero; si está en internet/móvil, valida contra rbac_store.json)
    document.getElementById('rbac-pin-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pinVal = document.getElementById('rbac-quick-pin').value.trim();
      const errEl = document.getElementById('rbac-pin-error');
      const btn = document.getElementById('rbac-pin-submit');
      errEl.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Entrando...';
      try {
        const data = await apiFetch('/api/v2/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: 'admin', password: pinVal }),
        });
        applyAuthPayload(data);
        onAuthenticated();
        return;
      } catch (err) {
        const isNetworkErr = !err.status;
        if (isNetworkErr) {
          try {
            const offlineRes = await authenticateOfflineWithStore('', pinVal);
            if (offlineRes.ok) {
              applyAuthPayload(offlineRes.payload);
              onAuthenticated();
              return;
            }
            errEl.textContent = offlineRes.error || 'PIN incorrecto.';
          } catch (storeErr) {
            const hashed = await sha256Hex(pinVal);
            if (hashed === LEGACY_PIN_SHA256) {
              enterOfflineAdminFallback();
              return;
            }
            errEl.textContent = 'PIN incorrecto.';
          }
        } else {
          errEl.textContent = err.message || 'PIN incorrecto.';
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'ENTRAR';
      }
    });

    // 2. Acceso por Usuario + Clave/PIN (funciona tanto con servidor local como en Internet/Móvil vía rbac_store.json)
    document.getElementById('rbac-login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const errEl = document.getElementById('rbac-login-error');
      const btn = document.getElementById('rbac-login-btn');
      errEl.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Entrando...';
      try {
        const email = document.getElementById('rbac-email').value.trim();
        const password = document.getElementById('rbac-password').value;
        try {
          const data = await apiFetch('/api/v2/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email, password }),
          });
          applyAuthPayload(data);
          onAuthenticated();
          return;
        } catch (err) {
          if (!err.status) {
            const offlineRes = await authenticateOfflineWithStore(email, password);
            if (offlineRes.ok) {
              applyAuthPayload(offlineRes.payload);
              onAuthenticated();
              return;
            }
            errEl.textContent = offlineRes.error || 'Usuario o clave incorrectos.';
          } else {
            errEl.textContent = err.message || 'Usuario o clave incorrectos.';
          }
        }
      } catch (outerErr) {
        errEl.textContent = outerErr.message || 'No se pudo iniciar sesión.';
      } finally {
        btn.disabled = false;
        btn.textContent = 'INICIAR SESIÓN';
      }
    });

    document.getElementById('rbac-show-forgot').onclick = () => {
      userView.style.display = 'none';
      forgotView.style.display = 'block';
    };
    document.getElementById('rbac-back-login').onclick = () => setTab('user');
    document.getElementById('rbac-forgot-submit').onclick = async () => {
      const msgEl = document.getElementById('rbac-forgot-msg');
      try {
        const email = document.getElementById('rbac-forgot-email').value.trim();
        const res = await apiFetch('/api/v2/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        msgEl.style.color = '#34d399';
        msgEl.textContent = res.message || 'Solicitud procesada.';
      } catch (e) {
        msgEl.style.color = '#f87171';
        msgEl.textContent = e.message;
      }
    };
    document.getElementById('rbac-reset-submit').onclick = async () => {
      const msgEl = document.getElementById('rbac-forgot-msg');
      try {
        const token = document.getElementById('rbac-reset-token').value.trim();
        const new_password = document.getElementById('rbac-reset-newpass').value;
        const res = await apiFetch('/api/v2/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token, new_password }),
        });
        msgEl.style.color = '#34d399';
        msgEl.textContent = res.message;
      } catch (e) {
        msgEl.style.color = '#f87171';
        msgEl.textContent = e.message;
      }
    };
  }

  function showForceChangePasswordModal() {
    const overlay = document.getElementById('auth-overlay');
    if (!overlay) return;
    overlay.style.display = 'flex';
    overlay.style.opacity = '1';
    overlay.innerHTML = `
      <div style="background:#0f172a;padding:36px;border-radius:20px;border:1px solid rgba(56,189,248,0.3);max-width:420px;width:100%;color:#f8fafc;font-family:Inter,system-ui,sans-serif;">
        <h3 style="margin:0 0 8px;font-size:19px;">🔑 Cambio obligatorio de contraseña</h3>
        <p style="margin:0 0 18px;font-size:13px;color:#94a3b8;">Por seguridad, debes establecer una contraseña personal antes de continuar.</p>
        <form id="rbac-force-pw-form" style="display:flex;flex-direction:column;gap:12px;">
          <input type="password" id="rbac-cur-pw" required placeholder="Contraseña temporal actual"
            style="padding:11px;border-radius:8px;border:1px solid #334155;background:#020617;color:#fff;">
          <input type="password" id="rbac-new-pw" required minlength="8" placeholder="Nueva contraseña (mín. 8 caracteres)"
            style="padding:11px;border-radius:8px;border:1px solid #334155;background:#020617;color:#fff;">
          <div id="rbac-pw-err" style="color:#f87171;font-size:12px;min-height:16px;"></div>
          <button type="submit" style="background:#2563eb;color:#fff;border:none;padding:12px;border-radius:8px;font-weight:700;cursor:pointer;">Guardar y entrar</button>
        </form>
      </div>
    `;
    document.getElementById('rbac-force-pw-form').onsubmit = async (ev) => {
      ev.preventDefault();
      const errEl = document.getElementById('rbac-pw-err');
      try {
        await apiFetch('/api/v2/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({
            current_password: document.getElementById('rbac-cur-pw').value,
            new_password: document.getElementById('rbac-new-pw').value,
          }),
        });
        state.user.must_change_password = false;
        onAuthenticated();
      } catch (e) {
        errEl.textContent = e.message;
      }
    };
  }

  function renderAccessDenied(viewport, moduleId) {
    const firstMod = getFirstAllowedModule();
    viewport.innerHTML = `
      <div style="max-width:560px;margin:60px auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:36px;text-align:center;box-shadow:0 10px 25px rgba(15,23,42,0.06);font-family:Inter,system-ui,sans-serif;">
        <div style="font-size:44px;margin-bottom:12px;">🚫</div>
        <h2 style="margin:0 0 8px;color:#0f172a;font-size:20px;">Acceso restringido</h2>
        <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.6;">
          Tu perfil actual (<strong>${esc((state.roles[0] && state.roles[0].name) || 'Usuario')}</strong>) no tiene permisos para acceder al módulo <code>${esc(moduleId)}</code>.
        </p>
        <button onclick="SifuEnterprisePlatform.switchModule('${esc(firstMod)}')"
          style="background:#2563eb;color:#fff;border:none;padding:11px 22px;border-radius:10px;font-weight:700;cursor:pointer;">
          Ir a mi módulo autorizado
        </button>
      </div>
    `;
  }

  // ============================================================================
  // VISTAS OPERATIVAS FILTRADAS EN SERVIDOR (HO SAP ROW-LEVEL SECURITY)
  // ============================================================================

  async function renderScopedCarteraModule(viewport) {
    viewport.innerHTML = `<div style="padding:32px;font-family:Inter,sans-serif;">⏳ Cargando tu Cartera Operativa desde HO SAP...</div>`;
    try {
      const data = await apiFetch('/api/v2/data/cartera');
      const k = data.kpis || {};
      viewport.innerHTML = `
        <div style="padding:24px;font-family:Inter,system-ui,sans-serif;color:#0f172a;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px;">
            <div>
              <h2 style="margin:0;font-size:22px;font-weight:800;">💼 Módulo 1 · Cartera Operativa</h2>
              <div style="font-size:13px;color:#475569;margin-top:4px;">🔒 Alcance HO SAP activo: <strong>${esc(data.scope.display_label)}</strong></div>
            </div>
            <input id="rbac-cartera-q" type="search" placeholder="Buscar trabajador, DNI o cliente..."
              style="padding:10px 14px;border:1px solid #cbd5e1;border-radius:10px;min-width:260px;font-size:13px;">
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:22px;">
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Trabajadores Asignados</div><div style="font-size:26px;font-weight:800;color:#2563eb;">${k.trabajadores || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Clientes Asociados</div><div style="font-size:26px;font-weight:800;color:#0f172a;">${k.clientes || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Proyectos / Servicios</div><div style="font-size:26px;font-weight:800;color:#0284c7;">${k.proyectos || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Bajas IT</div><div style="font-size:26px;font-weight:800;color:#dc2626;">${k.bajas_it || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Vacaciones</div><div style="font-size:26px;font-weight:800;color:#d97706;">${k.vacaciones || 0}</div></div>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;margin-bottom:20px;">
            <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;font-weight:700;background:#f8fafc;">👥 Trabajadores en tu Cartera HO SAP (${data.workers.length})</div>
            <div style="overflow-x:auto;max-height:460px;">
              <table id="rbac-cartera-table" style="width:100%;border-collapse:collapse;font-size:12.5px;">
                <thead>
                  <tr style="background:#f1f5f9;text-align:left;">
                    <th style="padding:10px 12px;">Trabajador</th>
                    <th style="padding:10px 12px;">Cliente / Centro</th>
                    <th style="padding:10px 12px;">Gestor HO SAP</th>
                    <th style="padding:10px 12px;">Sociedad</th>
                    <th style="padding:10px 12px;">Estado Hoy</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.workers.map(w => `
                    <tr data-search="${esc((w.nombre + ' ' + w.cliente + ' ' + w.centro + ' ' + w.dni).toLowerCase())}" style="border-top:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;font-weight:600;">${esc(w.nombre)}</td>
                      <td style="padding:9px 12px;">${esc(w.cliente || w.centro || '-')}</td>
                      <td style="padding:9px 12px;">${esc(w.gestor || '-')}</td>
                      <td style="padding:9px 12px;">${esc(w.sociedad_code || 'P1')}</td>
                      <td style="padding:9px 12px;">${w.is_baja_it ? '🩺 Baja IT' : (w.is_vacaciones ? '🏖️ Vacaciones' : esc(w.estado_hoy || 'ACTIVO'))}</td>
                    </tr>
                  `).join('') || '<tr><td colspan="5" style="padding:20px;text-align:center;color:#64748b;">No hay trabajadores asignados a tu alcance actual en HO SAP.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
            <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;font-weight:700;background:#f8fafc;">🏢 Clientes Asociados (${data.clients.length})</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;padding:14px;">
              ${data.clients.slice(0, 60).map(c => `
                <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;">
                  <div style="font-weight:700;font-size:13px;">${esc(c.cliente)}</div>
                  <div style="font-size:12px;color:#64748b;margin-top:4px;">👥 ${c.trabajadores} operarios · 🩺 ${c.bajas_it} IT · 🏖️ ${c.vacaciones} vac.</div>
                </div>
              `).join('') || '<p style="color:#64748b;">Sin clientes asociados.</p>'}
            </div>
          </div>
        </div>
      `;

      const qInput = document.getElementById('rbac-cartera-q');
      if (qInput) {
        qInput.addEventListener('input', () => {
          const val = qInput.value.trim().toLowerCase();
          document.querySelectorAll('#rbac-cartera-table tbody tr[data-search]').forEach(tr => {
            tr.style.display = (!val || tr.getAttribute('data-search').includes(val)) ? '' : 'none';
          });
        });
      }
    } catch (e) {
      viewport.innerHTML = `<div style="padding:32px;color:#b91c1c;">Error cargando Cartera Operativa: ${esc(e.message)}</div>`;
    }
  }

  async function renderScopedControlHorarioModule(viewport) {
    viewport.innerHTML = `<div style="padding:32px;font-family:Inter,sans-serif;">⏳ Cargando Control Horario filtrado por HO SAP...</div>`;
    try {
      const data = await apiFetch('/api/v2/data/control-horario');
      const k = data.kpis || {};
      viewport.innerHTML = `
        <div style="padding:24px;font-family:Inter,system-ui,sans-serif;color:#0f172a;">
          <div style="margin-bottom:20px;">
            <h2 style="margin:0;font-size:22px;font-weight:800;">⏱️ Módulo 4 · Control Horario & CTI</h2>
            <div style="font-size:13px;color:#475569;margin-top:4px;">🔒 Alcance HO SAP activo: <strong>${esc(data.scope.display_label)}</strong></div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin-bottom:22px;">
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Plantilla Controlada</div><div style="font-size:26px;font-weight:800;">${k.total || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Fichados Hoy</div><div style="font-size:26px;font-weight:800;color:#16a34a;">${k.fichados || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">No Fichados</div><div style="font-size:26px;font-weight:800;color:#dc2626;">${k.no_fichados || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Regularizaciones</div><div style="font-size:26px;font-weight:800;color:#2563eb;">${k.regularizaciones || 0}</div></div>
          </div>
          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
            <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;font-weight:700;background:#f8fafc;">Seguimiento de Fichajes (${data.workers.length})</div>
            <div style="overflow-x:auto;max-height:500px;">
              <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                <thead>
                  <tr style="background:#f1f5f9;text-align:left;">
                    <th style="padding:10px 12px;">Operario</th>
                    <th style="padding:10px 12px;">Cliente / Centro</th>
                    <th style="padding:10px 12px;">Horas Contrato</th>
                    <th style="padding:10px 12px;">Horas Fichadas</th>
                    <th style="padding:10px 12px;">Estado Hoy</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.workers.map(w => `
                    <tr style="border-top:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;font-weight:600;">${esc(w.nombre)}</td>
                      <td style="padding:9px 12px;">${esc(w.cliente || w.centro || '-')}</td>
                      <td style="padding:9px 12px;">${Number(w.contrato_horas || 0).toFixed(1)} h</td>
                      <td style="padding:9px 12px;">${Number(w.horas_fichadas || 0).toFixed(1)} h</td>
                      <td style="padding:9px 12px;">${esc(w.estado_hoy || 'SIN DATO')}</td>
                    </tr>
                  `).join('') || '<tr><td colspan="5" style="padding:20px;text-align:center;color:#64748b;">Sin operarios en tu alcance.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      viewport.innerHTML = `<div style="padding:32px;color:#b91c1c;">Error cargando Control Horario: ${esc(e.message)}</div>`;
    }
  }

  async function renderBrigadaModule(viewport) {
    viewport.innerHTML = `<div style="padding:32px;font-family:Inter,sans-serif;">⏳ Cargando Módulo 5 · Brigada BCN...</div>`;
    try {
      const data = await apiFetch('/api/v2/data/brigada');
      const k = data.kpis || {};
      const today = new Date().toISOString().slice(0, 10);
      viewport.innerHTML = `
        <div style="padding:24px;font-family:Inter,system-ui,sans-serif;color:#0f172a;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px;">
            <div>
              <h2 style="margin:0;font-size:22px;font-weight:800;">🛠️ Módulo 5 · Brigada BCN</h2>
              <div style="font-size:13px;color:#475569;margin-top:4px;">Supervisión operativa, partes de brigada y trabajos especiales · <strong>${esc(data.scope.display_label)}</strong></div>
            </div>
            ${data.can_create ? `<button id="btn-new-brigada-part" style="background:#2563eb;color:#fff;border:none;padding:10px 16px;border-radius:10px;font-weight:700;cursor:pointer;">+ Nuevo Parte de Brigada</button>` : ''}
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:22px;">
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Operarios Brigada</div><div style="font-size:26px;font-weight:800;color:#2563eb;">${k.operarios_brigada || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Partes Pendientes</div><div style="font-size:26px;font-weight:800;color:#d97706;">${k.partes_pendientes || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">En Curso</div><div style="font-size:26px;font-weight:800;color:#0284c7;">${k.partes_en_curso || 0}</div></div>
            <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;"><div style="font-size:12px;color:#64748b;">Completados / Aprobados</div><div style="font-size:26px;font-weight:800;color:#16a34a;">${k.partes_completados || 0}</div></div>
          </div>

          <div id="brigada-create-box" style="display:none;background:#f8fafc;border:1px solid #cbd5e1;border-radius:14px;padding:18px;margin-bottom:20px;">
            <h4 style="margin:0 0 12px;">Registrar Parte Operativo de Brigada</h4>
            <form id="brigada-create-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;">
              <input type="date" name="fecha" value="${today}" required style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <input type="text" name="cliente" placeholder="Cliente *" required style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <input type="text" name="centro" placeholder="Centro / Dirección" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <input type="text" name="operario_nombre" placeholder="Operario asignado" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <select name="tipo_trabajo" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
                <option value="CRISTALES / ALTURAS">Cristales / Alturas</option>
                <option value="LIMPIEZA ESPECIAL">Limpieza Especial</option>
                <option value="ABRILLANTADO / FREGADORA">Abrillantado / Fregadora</option>
                <option value="URGENCIA / REFUERZO">Urgencia / Refuerzo</option>
              </select>
              <select name="prioridad" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
                <option value="MEDIA">Prioridad Media</option>
                <option value="ALTA">Prioridad Alta</option>
                <option value="URGENTE">Urgente</option>
              </select>
              <input type="number" step="0.5" name="horas_estimadas" placeholder="Horas estimadas" value="2" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <input type="text" name="observaciones" placeholder="Observaciones" style="padding:9px;border:1px solid #cbd5e1;border-radius:8px;">
              <button type="submit" style="background:#16a34a;color:#fff;border:none;padding:10px 14px;border-radius:8px;font-weight:700;cursor:pointer;">Guardar Parte</button>
            </form>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;margin-bottom:20px;">
            <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;font-weight:700;background:#f8fafc;">📋 Partes y Órdenes de Brigada BCN (${data.parts.length})</div>
            <div style="overflow-x:auto;">
              <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                <thead>
                  <tr style="background:#f1f5f9;text-align:left;">
                    <th style="padding:10px 12px;">Fecha</th>
                    <th style="padding:10px 12px;">Cliente / Centro</th>
                    <th style="padding:10px 12px;">Trabajo</th>
                    <th style="padding:10px 12px;">Operario</th>
                    <th style="padding:10px 12px;">Estado</th>
                    <th style="padding:10px 12px;">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.parts.map(p => `
                    <tr style="border-top:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;">${esc(p.fecha)}</td>
                      <td style="padding:9px 12px;"><strong>${esc(p.cliente)}</strong><div style="font-size:11px;color:#64748b;">${esc(p.centro || '')}</div></td>
                      <td style="padding:9px 12px;">${esc(p.tipo_trabajo)} (${p.horas_estimadas || 0}h)</td>
                      <td style="padding:9px 12px;">${esc(p.operario_nombre || '-')}</td>
                      <td style="padding:9px 12px;"><strong>${esc(p.estado)}</strong></td>
                      <td style="padding:9px 12px;display:flex;gap:6px;">
                        ${data.can_edit && p.estado === 'PENDIENTE' ? `<button onclick="window.SifuRBAC.updateBrigadaStatus(${p.id},'EN_CURSO')" style="padding:4px 8px;border-radius:6px;border:1px solid #0284c7;background:#e0f2fe;color:#0369a1;cursor:pointer;font-size:11px;">Iniciar</button>` : ''}
                        ${data.can_edit && p.estado !== 'COMPLETADO' && p.estado !== 'APROBADO' ? `<button onclick="window.SifuRBAC.updateBrigadaStatus(${p.id},'COMPLETADO')" style="padding:4px 8px;border-radius:6px;border:1px solid #16a34a;background:#dcfce7;color:#15803d;cursor:pointer;font-size:11px;">Completar</button>` : ''}
                        ${data.can_approve && p.estado === 'COMPLETADO' ? `<button onclick="window.SifuRBAC.updateBrigadaStatus(${p.id},'APROBADO')" style="padding:4px 8px;border-radius:6px;border:1px solid #7c3aed;background:#f3e8ff;color:#6d28d9;cursor:pointer;font-size:11px;">Aprobar</button>` : ''}
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="6" style="padding:20px;text-align:center;color:#64748b;">No hay partes registrados todavía. Usa "+ Nuevo Parte de Brigada" para crear el primero.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
            <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;font-weight:700;background:#f8fafc;">👷 Equipo Operativo de Brigada (${data.workers.length})</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;padding:14px;">
              ${data.workers.map(w => `
                <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;">
                  <div style="font-weight:700;font-size:13px;">${esc(w.nombre)}</div>
                  <div style="font-size:12px;color:#64748b;margin-top:3px;">${esc(w.cliente || w.centro || 'Brigada BCN')}</div>
                  <div style="font-size:11px;color:#2563eb;margin-top:4px;">Gestor: ${esc(w.gestor || '-')}</div>
                </div>
              `).join('') || '<p style="color:#64748b;">No se detectaron operarios con etiqueta Brigada en el censo actual.</p>'}
            </div>
          </div>
        </div>
      `;

      const toggleBtn = document.getElementById('btn-new-brigada-part');
      if (toggleBtn) {
        toggleBtn.onclick = () => {
          const box = document.getElementById('brigada-create-box');
          box.style.display = box.style.display === 'none' ? 'block' : 'none';
        };
      }
      const createForm = document.getElementById('brigada-create-form');
      if (createForm) {
        createForm.onsubmit = async (ev) => {
          ev.preventDefault();
          const fd = new FormData(createForm);
          const payload = Object.fromEntries(fd.entries());
          payload.horas_estimadas = parseFloat(payload.horas_estimadas || '0');
          await apiFetch('/api/v2/data/brigada/parts', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          renderBrigadaModule(viewport);
        };
      }
    } catch (e) {
      viewport.innerHTML = `<div style="padding:32px;color:#b91c1c;">Error cargando Brigada BCN: ${esc(e.message)}</div>`;
    }
  }

  async function updateBrigadaStatus(partId, estado) {
    try {
      await apiFetch(`/api/v2/data/brigada/parts/${partId}`, {
        method: 'PUT',
        body: JSON.stringify({ estado }),
      });
      const vp = document.getElementById('ent-main-viewport');
      if (vp) renderBrigadaModule(vp);
    } catch (e) {
      alert(e.message);
    }
  }

  const SifuRBAC = {
    API_BASE,
    apiFetch,
    bootstrapSession,
    isAuthenticated: () => state.authenticated,
    isUnrestricted: () => Boolean(state.scope && state.scope.is_unrestricted),
    canAccessAdmin: () => state.canAccessAdmin,
    getUser: () => state.user,
    getRoles: () => state.roles,
    getScope: () => state.scope,
    getModules: () => state.modules,
    hasPermission: (code) => {
      if (!state.authenticated) return false;
      if (state.roleCodes.includes('ADMIN')) return true;
      if (['time_tracking:view', 'time_tracking:create', 'time_tracking:edit', 'time_tracking:export'].includes(code)) return true;
      return state.permissions.has(code);
    },
    canAccessModule: (moduleId) => {
      if (!state.authenticated) return false;
      if (state.roleCodes.includes('ADMIN')) return true;
      // Módulo 4 - Control Horario y Módulo 5 - Brigada BCN habilitados para TODAS las cuentas autenticadas
      if (moduleId === 'brigada_bcn' || moduleId === 'time_tracking') return true;
      return state.modules.some(m => m.code === moduleId);
    },
    renderAccessDenied,
    renderScopedCarteraModule,
    renderScopedControlHorarioModule,
    renderBrigadaModule,
    updateBrigadaStatus,
    async logout() {
      try {
        await apiFetch('/api/v2/auth/logout', { method: 'POST' });
      } catch (e) {}
      clearAuthState();
      window.location.reload();
    },
    renderSidebarFooterHtml() {
      if (!state.authenticated || !state.user) return '';
      const roleName = (state.roles[0] && state.roles[0].name) || 'Usuario';
      const scopeLabel = (state.scope && state.scope.display_label) || '';
      const fullName = state.user.full_name || state.user.email || 'Usuario';
      const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
      const initials = (parts.length >= 2 ? parts[0][0] + parts[1][0] : fullName.slice(0, 2)).toUpperCase();
      return `
        <div class="ent-rbac-sidebar-footer">
          <div class="ent-rbac-footer-full" style="margin:14px 10px 8px;padding:12px;border-radius:12px;background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.18);color:#e2e8f0;font-size:11.5px;">
            <div style="font-weight:700;color:#fff;font-size:12.5px;">${esc(fullName)}</div>
            <div style="color:#60a5fa;font-weight:600;margin-top:2px;">${esc(roleName)}</div>
            <div style="color:#94a3b8;font-size:10.5px;margin-top:4px;line-height:1.35;">${esc(scopeLabel)}</div>
            <div style="display:flex;gap:6px;margin-top:10px;">
              ${state.canAccessAdmin ? `<a href="${window.location.hostname.endsWith('github.io') ? 'admin.html' : `${API_BASE}/admin`}" target="_blank" style="flex:1;text-align:center;background:#0ea5e9;color:#0f172a;font-weight:800;padding:6px 8px;border-radius:7px;text-decoration:none;font-size:11px;">⚙️ Admin</a>` : ''}
              <button onclick="window.SifuRBAC.logout()" style="flex:1;background:rgba(239,68,68,0.18);color:#fca5a5;border:1px solid rgba(239,68,68,0.35);padding:6px 8px;border-radius:7px;font-weight:700;cursor:pointer;font-size:11px;">Salir</button>
            </div>
          </div>
          <div class="ent-rbac-footer-mini" title="${esc(fullName)} · ${esc(roleName)}">
            <div class="ent-rbac-mini-avatar">${esc(initials)}</div>
            <button onclick="window.SifuRBAC.logout()" class="ent-rbac-mini-logout" title="Cerrar sesión (${esc(fullName)})">⏻</button>
          </div>
        </div>
      `;
    },
  };

  window.SifuRBAC = SifuRBAC;

  document.addEventListener('DOMContentLoaded', () => {
    bootstrapSession();
  });
})();
