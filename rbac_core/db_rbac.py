# -*- coding: utf-8 -*-
"""
Esquema relacional RBAC dinámico, catálogo de módulos/permisos,
roles iniciales (incluyendo Coordinador) y seed idempotente en SQLite WAL.
"""

import os
import uuid
import sqlite3
from datetime import datetime
from typing import Dict, List, Any

from .security import hash_password, norm_text

# ==============================================================================
# CATÁLOGO INICIAL DE MÓDULOS Y PERMISOS (100% DIRIGIDO POR BASE DE DATOS)
# ==============================================================================

DEFAULT_MODULES = [
    ("war_room", "", "Centro de Control (War Room)", "🏛️", 10),
    ("censo_gestores", "", "Censo por Gestor", "👥", 20),
    ("operations", "1", "Cartera Operativa", "💼", 30),
    ("sap_ho", "2", "SAP S/4HANA Suite", "🛰️", 40),
    ("cmh", "3", "Control Mensual (CMH)", "📊", 50),
    ("time_tracking", "4", "Control Horario & CTI", "⏱️", 60),
    ("brigada_bcn", "5", "Brigada BCN", "🛠️", 70),
    ("admin", "⚙️", "Administración (Backoffice)", "⚙️", 99),
]

DEFAULT_PERMISSIONS = [
    # War Room
    ("war_room:view", "war_room", "view", "Ver Centro de Control Operativo"),
    ("war_room:export", "war_room", "export", "Exportar informes del War Room"),
    # Censo Gestores
    ("censo_gestores:view", "censo_gestores", "view", "Ver Censo de Plantilla por Gestor"),
    # Módulo 1 - Cartera Operativa
    ("operations:view", "operations", "view", "Ver Cartera Operativa (trabajadores, clientes y proyectos)"),
    ("operations:create", "operations", "create", "Crear registros operativos y coberturas en Cartera"),
    ("operations:edit", "operations", "edit", "Editar servicios y coberturas en Cartera"),
    ("operations:delete", "operations", "delete", "Eliminar registros en Cartera Operativa"),
    ("operations:export", "operations", "export", "Exportar Cartera Operativa"),
    ("operations:approve", "operations", "approve", "Aprobar coberturas y acciones de otros gestores"),
    # Módulo 2 - SAP S/4HANA HO
    ("sap_ho:view", "sap_ho", "view", "Ver Suite SAP S/4HANA HO"),
    ("sap_ho:create", "sap_ho", "create", "Ejecutar sincronizaciones y órdenes SAP HO"),
    ("sap_ho:edit", "sap_ho", "edit", "Modificar y revertir órdenes SAP HO"),
    ("sap_ho:approve", "sap_ho", "approve", "Aprobar pre-cierres y vacaciones en SAP HO"),
    # Módulo 3 - CMH
    ("cmh:view", "cmh", "view", "Ver Control Mensual de Horas (CMH)"),
    ("cmh:edit", "cmh", "edit", "Editar conciliaciones CMH"),
    ("cmh:export", "cmh", "export", "Exportar CMH"),
    # Módulo 4 - Control Horario
    ("time_tracking:view", "time_tracking", "view", "Ver Control Horario y Fichajes"),
    ("time_tracking:create", "time_tracking", "create", "Registrar regularizaciones horarias"),
    ("time_tracking:edit", "time_tracking", "edit", "Editar fichajes y justificaciones"),
    ("time_tracking:delete", "time_tracking", "delete", "Eliminar regularizaciones"),
    ("time_tracking:export", "time_tracking", "export", "Exportar Control Horario"),
    ("time_tracking:approve", "time_tracking", "approve", "Aprobar regularizaciones horarias del equipo"),
    # Módulo 5 - Brigada BCN
    ("brigada_bcn:view", "brigada_bcn", "view", "Ver Módulo 5 - Brigada BCN"),
    ("brigada_bcn:create", "brigada_bcn", "create", "Crear partes, trabajos e incidencias de Brigada BCN"),
    ("brigada_bcn:edit", "brigada_bcn", "edit", "Editar partes y seguimiento de Brigada BCN"),
    ("brigada_bcn:delete", "brigada_bcn", "delete", "Eliminar partes de Brigada BCN"),
    ("brigada_bcn:approve", "brigada_bcn", "approve", "Validar/aprobar partes de Brigada BCN"),
    # Backoffice Admin
    ("admin:panel:view", "admin", "view", "Acceder al Backoffice de Administración (/admin)"),
    ("admin:users:manage", "admin", "edit", "Gestionar usuarios, credenciales y bloqueos"),
    ("admin:roles:manage", "admin", "edit", "Crear y modificar roles y matriz de permisos"),
    ("admin:scopes:manage", "admin", "edit", "Asignar alcances HO SAP, clientes y equipos"),
    ("admin:config:manage", "admin", "edit", "Modificar configuración general y tarifas P&L"),
    ("admin:sessions:manage", "admin", "delete", "Consultar y revocar sesiones activas"),
    ("admin:audit:view", "admin", "view", "Consultar registro forense de auditoría"),
]

DEFAULT_ROLES = [
    {
        "code": "ADMIN",
        "name": "Administrador",
        "description": "Acceso total a todos los módulos, trabajadores, clientes, proyectos, configuración y Backoffice Admin.",
        "default_scope_type": "ALL",
        "is_system": 1,
        "priority": 100,
        "permissions": [p[0] for p in DEFAULT_PERMISSIONS],
    },
    {
        "code": "COORDINATOR",
        "name": "Coordinador",
        "description": "Supervisa su cartera y las de los gestores asignados; puede aprobar acciones operativas sin permisos de administrador.",
        "default_scope_type": "TEAM_GESTORES",
        "is_system": 1,
        "priority": 80,
        "permissions": [
            "war_room:view",
            "operations:view", "operations:create", "operations:edit", "operations:export", "operations:approve",
            "cmh:view", "cmh:export",
            "time_tracking:view", "time_tracking:create", "time_tracking:edit", "time_tracking:export", "time_tracking:approve",
            "brigada_bcn:view", "brigada_bcn:create", "brigada_bcn:edit", "brigada_bcn:approve",
        ],
    },
    {
        "code": "SERVICE_MANAGER",
        "name": "Gestor de Servicios",
        "description": "Acceso limitado a trabajadores, clientes y proyectos asignados a su nombre en HO SAP (M1, M4 y M5).",
        "default_scope_type": "SAP_GESTOR",
        "is_system": 1,
        "priority": 60,
        "permissions": [
            "operations:view", "operations:create", "operations:edit", "operations:export",
            "time_tracking:view", "time_tracking:create", "time_tracking:edit", "time_tracking:export",
            "brigada_bcn:view", "brigada_bcn:create", "brigada_bcn:edit",
        ],
    },
    {
        "code": "BASIC_MANAGER",
        "name": "Gestor Básico",
        "description": "Acceso operativo simplificado a sus clientes asignados y trabajadores vinculados (M1, M4 Control Horario y M5).",
        "default_scope_type": "ASSIGNED_CLIENTS",
        "is_system": 1,
        "priority": 40,
        "permissions": [
            "operations:view", "operations:edit",
            "time_tracking:view", "time_tracking:create", "time_tracking:edit", "time_tracking:export",
            "brigada_bcn:view", "brigada_bcn:create", "brigada_bcn:edit",
        ],
    },
    {
        "code": "SUPERVISOR",
        "name": "Supervisor",
        "description": "Acceso operativo en Módulo 4 - Control Horario y Módulo 5 - Brigada BCN.",
        "default_scope_type": "BRIGADA_ONLY",
        "is_system": 1,
        "priority": 20,
        "permissions": [
            "time_tracking:view", "time_tracking:create", "time_tracking:edit", "time_tracking:export",
            "brigada_bcn:view", "brigada_bcn:create", "brigada_bcn:edit",
        ],
    },
]


def init_rbac_db(conn: sqlite3.Connection) -> None:
    """Crea tablas RBAC, extiende audit_log y ejecuta el seed inicial idempotente."""
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            full_name TEXT NOT NULL,
            sap_gestor_id TEXT DEFAULT '',
            sap_match_name TEXT DEFAULT '',
            is_active INTEGER DEFAULT 1,
            must_change_password INTEGER DEFAULT 0,
            failed_attempts INTEGER DEFAULT 0,
            locked_until TEXT DEFAULT NULL,
            last_login_at TEXT DEFAULT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
        CREATE INDEX IF NOT EXISTS idx_users_sap_id ON users(sap_gestor_id);

        CREATE TABLE IF NOT EXISTS roles (
            id TEXT PRIMARY KEY,
            code TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            default_scope_type TEXT NOT NULL DEFAULT 'SAP_GESTOR',
            is_system INTEGER DEFAULT 0,
            priority INTEGER DEFAULT 10,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS modules (
            code TEXT PRIMARY KEY,
            num_label TEXT DEFAULT '',
            name TEXT NOT NULL,
            icon TEXT DEFAULT '',
            is_active INTEGER DEFAULT 1,
            sort_order INTEGER DEFAULT 100
        );

        CREATE TABLE IF NOT EXISTS permissions (
            id TEXT PRIMARY KEY,
            code TEXT UNIQUE NOT NULL,
            module_code TEXT NOT NULL,
            action TEXT NOT NULL,
            description TEXT DEFAULT '',
            FOREIGN KEY (module_code) REFERENCES modules(code) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_perm_module ON permissions(module_code);

        CREATE TABLE IF NOT EXISTS user_roles (
            user_id TEXT NOT NULL,
            role_id TEXT NOT NULL,
            assigned_by TEXT DEFAULT 'system',
            assigned_at TEXT NOT NULL,
            PRIMARY KEY (user_id, role_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS role_permissions (
            role_id TEXT NOT NULL,
            permission_id TEXT NOT NULL,
            PRIMARY KEY (role_id, permission_id),
            FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
            FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS user_scopes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            scope_type TEXT NOT NULL,
            scope_value TEXT NOT NULL,
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_user_scopes_uid ON user_scopes(user_id);

        CREATE TABLE IF NOT EXISTS user_sessions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            refresh_token_hash TEXT NOT NULL,
            ip_address TEXT DEFAULT '',
            user_agent TEXT DEFAULT '',
            expires_at TEXT NOT NULL,
            revoked_at TEXT DEFAULT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);

        CREATE TABLE IF NOT EXISTS password_resets (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT DEFAULT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS brigada_parts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            created_by_user_id TEXT,
            created_by_name TEXT,
            fecha TEXT NOT NULL,
            cliente TEXT NOT NULL,
            proyecto TEXT DEFAULT '',
            centro TEXT DEFAULT '',
            operario_id TEXT DEFAULT '',
            operario_nombre TEXT DEFAULT '',
            gestor_id TEXT DEFAULT '',
            gestor_nombre TEXT DEFAULT '',
            tipo_trabajo TEXT DEFAULT 'LIMPIEZA ESPECIAL',
            estado TEXT DEFAULT 'PENDIENTE',
            prioridad TEXT DEFAULT 'MEDIA',
            horas_estimadas REAL DEFAULT 0,
            observaciones TEXT DEFAULT '',
            approved_by TEXT DEFAULT NULL,
            approved_at TEXT DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_brigada_fecha ON brigada_parts(fecha);
        CREATE INDEX IF NOT EXISTS idx_brigada_gestor ON brigada_parts(gestor_id);
        """
    )

    # Migración segura de columnas adicionales en audit_log existente
    existing_audit_cols = {r[1] for r in cur.execute("PRAGMA table_info(audit_log)").fetchall()}
    for col_name, col_def in [
        ("user_id", "TEXT DEFAULT NULL"),
        ("role_code", "TEXT DEFAULT NULL"),
        ("ip_address", "TEXT DEFAULT NULL"),
        ("before_json", "TEXT DEFAULT NULL"),
        ("after_json", "TEXT DEFAULT NULL"),
    ]:
        if col_name not in existing_audit_cols:
            cur.execute(f"ALTER TABLE audit_log ADD COLUMN {col_name} {col_def}")

    now_iso = datetime.now().isoformat(timespec="seconds")

    # 1. Seed de módulos
    for code, num_label, name, icon, sort_order in DEFAULT_MODULES:
        cur.execute(
            """INSERT OR IGNORE INTO modules (code, num_label, name, icon, is_active, sort_order)
               VALUES (?, ?, ?, ?, 1, ?)""",
            (code, num_label, name, icon, sort_order),
        )

    # 2. Seed de permisos
    perm_code_to_id: Dict[str, str] = {}
    for p_code, m_code, action, desc in DEFAULT_PERMISSIONS:
        row = cur.execute("SELECT id FROM permissions WHERE code = ?", (p_code,)).fetchone()
        if row:
            perm_code_to_id[p_code] = row[0]
        else:
            pid = f"perm_{uuid.uuid4().hex[:12]}"
            cur.execute(
                """INSERT INTO permissions (id, code, module_code, action, description)
                   VALUES (?, ?, ?, ?, ?)""",
                (pid, p_code, m_code, action, desc),
            )
            perm_code_to_id[p_code] = pid

    # 3. Seed de roles y relación rol-permisos
    role_code_to_id: Dict[str, str] = {}
    for r_def in DEFAULT_ROLES:
        row = cur.execute("SELECT id FROM roles WHERE code = ?", (r_def["code"],)).fetchone()
        if row:
            rid = row[0]
        else:
            rid = f"role_{r_def['code'].lower()}"
            cur.execute(
                """INSERT INTO roles (id, code, name, description, default_scope_type, is_system, priority, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    rid,
                    r_def["code"],
                    r_def["name"],
                    r_def["description"],
                    r_def["default_scope_type"],
                    r_def["is_system"],
                    r_def["priority"],
                    now_iso,
                ),
            )
            # Solo asignamos permisos por defecto al crear el rol por primera vez
            # para respetar ediciones posteriores hechas desde el Backoffice /admin
            for p_code in r_def["permissions"]:
                pid = perm_code_to_id.get(p_code)
                if pid:
                    cur.execute(
                        "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                        (rid, pid),
                    )
        role_code_to_id[r_def["code"]] = rid

    # 3b. Garantizar Módulo 4 (Control Horario) habilitado en TODOS los roles existentes
    tt_universal_perms = [
        "time_tracking:view",
        "time_tracking:create",
        "time_tracking:edit",
        "time_tracking:export",
    ]
    all_role_rows = cur.execute("SELECT id FROM roles").fetchall()
    for (rid_any,) in all_role_rows:
        for p_code in tt_universal_perms:
            pid = perm_code_to_id.get(p_code)
            if pid:
                cur.execute(
                    "INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)",
                    (rid_any, pid),
                )

    # 4. Seed de usuario Administrador inicial (solo si no existe ningún usuario aún)
    user_count = cur.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if user_count == 0:
        admin_email = os.environ.get("SIFU_ADMIN_EMAIL", "admin@gruposifu.com").strip().lower()
        admin_pass = os.environ.get("SIFU_ADMIN_INITIAL_PASSWORD", "SifuAdmin2026!")
        admin_name = os.environ.get("SIFU_ADMIN_NAME", "Alejandro Coscolin")
        admin_sap_id = os.environ.get("SIFU_ADMIN_SAP_ID", "00062620")
        uid = "usr_admin_root"
        cur.execute(
            """INSERT INTO users
               (id, email, password_hash, full_name, sap_gestor_id, sap_match_name, is_active, must_change_password, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, ?)""",
            (
                uid,
                admin_email,
                hash_password(admin_pass),
                admin_name,
                admin_sap_id,
                norm_text(admin_name),
                now_iso,
                now_iso,
            ),
        )
        cur.execute(
            "INSERT OR IGNORE INTO user_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, 'system', ?)",
            (uid, role_code_to_id["ADMIN"], now_iso),
        )

    conn.commit()
