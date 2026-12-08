# -*- coding: utf-8 -*-
"""
Sincronización automática del directorio RBAC (SQLite -> rbac_store.json -> GitHub Pages).

Cuando un usuario entra desde Internet (GitHub Pages), rbac_client.js autentica
usando `rbac_store.json` (con `password_sha256`). Este módulo mantiene siempre
`rbac_store.json` sincronizado tras cualquier alta, edición, cambio de clave,
login local o ajuste de roles/alcances, y publica el archivo en GitHub en
segundo plano.
"""

import os
import json
import hashlib
import sqlite3
import subprocess
import threading
from datetime import datetime
from typing import Optional, Dict, Any

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RBAC_STORE_PATH = os.path.join(BASE_DIR, "rbac_store.json")
LEGACY_ADMIN_PIN_SHA256 = "b8dc2c143be8994682b08461f46487e05874e59dd9ab65cf973e3a3c67a763aa"

_WRITE_LOCK = threading.Lock()
_GIT_LOCK = threading.Lock()


def sha256_password(plain: str) -> str:
    return hashlib.sha256(plain.encode("utf-8")).hexdigest()


def _load_existing_store() -> Dict[str, Any]:
    if not os.path.exists(RBAC_STORE_PATH):
        return {}
    try:
        with open(RBAC_STORE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _find_git_exe() -> str:
    """Resuelve git.exe incluso si solo está instalado vía GitHub Desktop."""
    import glob
    import shutil
    found = shutil.which("git")
    if found:
        return found
    candidates = [
        r"C:\Program Files\Git\cmd\git.exe",
        r"C:\Program Files (x86)\Git\cmd\git.exe",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Git", "cmd", "git.exe"),
    ]
    ghd_glob = os.path.join(os.environ.get("LOCALAPPDATA", ""), "GitHubDesktop", "app-*", "resources", "app", "git", "cmd", "git.exe")
    candidates.extend(sorted(glob.glob(ghd_glob), reverse=True))
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return "git"


def _git_push_rbac_store(reason: str) -> None:
    """Hace commit y push únicamente de rbac_store.json en segundo plano."""
    if os.environ.get("SIFU_DISABLE_AUTO_GIT_PUSH", "").strip() in ("1", "true", "yes"):
        return
    with _GIT_LOCK:
        try:
            git_exe = _find_git_exe()
            creationflags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
            run_kw = dict(
                cwd=BASE_DIR,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=35,
                creationflags=creationflags,
            )
            subprocess.run([git_exe, "add", "--", "rbac_store.json"], **run_kw)
            diff_res = subprocess.run(
                [git_exe, "diff", "--cached", "--quiet", "--", "rbac_store.json"],
                **run_kw,
            )
            if diff_res.returncode == 0:
                return  # Sin cambios en rbac_store.json

            msg = f"Auto-sync RBAC: {reason}".strip() if reason else "Auto-sync RBAC"
            commit_res = subprocess.run(
                [git_exe, "commit", "-m", msg, "--", "rbac_store.json"],
                **run_kw,
            )
            if commit_res.returncode != 0:
                print(f"[RBAC-SYNC] git commit falló: {commit_res.stderr.strip()}")
                return

            push_res = subprocess.run([git_exe, "push", "origin", "main"], **run_kw)
            if push_res.returncode != 0:
                # Reintento tras pull --rebase --autostash si el remoto avanzó
                pull_res = subprocess.run(
                    [git_exe, "pull", "--rebase", "--autostash", "origin", "main"],
                    **run_kw,
                )
                if pull_res.returncode == 0:
                    push_res = subprocess.run([git_exe, "push", "origin", "main"], **run_kw)
            if push_res.returncode == 0:
                print(f"[RBAC-SYNC] rbac_store.json publicado en GitHub ({msg})")
            else:
                print(f"[RBAC-SYNC] git push falló: {push_res.stderr.strip()}")
        except Exception as exc:
            print(f"[RBAC-SYNC] Error publicando rbac_store.json en GitHub: {exc}")


def sync_rbac_store(
    conn: sqlite3.Connection,
    password_updates: Optional[Dict[str, str]] = None,
    push_github: bool = True,
    reason: str = "",
) -> bool:
    """
    Exporta el estado actual de RBAC en SQLite a `rbac_store.json`, preservando
    los hashes web (`password_sha256`) existentes y actualizando los indicados en
    `password_updates` ({user_id: plain_password}).
    """
    now_iso = datetime.now().isoformat(timespec="seconds")
    password_updates = password_updates or {}

    with _WRITE_LOCK:
        existing = _load_existing_store()
        prev_users_by_id: Dict[str, Dict[str, Any]] = {}
        prev_users_by_email: Dict[str, Dict[str, Any]] = {}
        for u in existing.get("users") or []:
            if not isinstance(u, dict):
                continue
            if u.get("id"):
                prev_users_by_id[str(u["id"])] = u
            if u.get("email"):
                prev_users_by_email[str(u["email"]).strip().lower()] = u

        # 1. Modules
        modules = [
            {
                "code": r["code"],
                "num_label": r["num_label"] or "",
                "name": r["name"],
                "icon": r["icon"] or "",
                "is_active": int(r["is_active"] if r["is_active"] is not None else 1),
                "sort_order": int(r["sort_order"] if r["sort_order"] is not None else 100),
            }
            for r in conn.execute(
                "SELECT code, num_label, name, icon, is_active, sort_order FROM modules ORDER BY sort_order, code"
            ).fetchall()
        ]

        # 2. Permissions
        perm_rows = conn.execute(
            "SELECT id, code, module_code, action, description FROM permissions ORDER BY module_code, code"
        ).fetchall()
        permissions = [
            {
                "id": r["id"],
                "code": r["code"],
                "module_code": r["module_code"],
                "action": r["action"],
                "description": r["description"] or "",
            }
            for r in perm_rows
        ]
        perm_code_by_id = {r["id"]: r["code"] for r in perm_rows}

        # 3. Roles + permissions
        rp_map: Dict[str, list] = {}
        for r in conn.execute("SELECT role_id, permission_id FROM role_permissions ORDER BY permission_id").fetchall():
            rp_map.setdefault(r["role_id"], []).append(r["permission_id"])

        roles = []
        role_code_by_id: Dict[str, str] = {}
        for r in conn.execute(
            "SELECT id, code, name, description, default_scope_type, is_system, priority FROM roles ORDER BY priority DESC, name"
        ).fetchall():
            role_code_by_id[r["id"]] = r["code"]
            pids = rp_map.get(r["id"], [])
            pcodes = [perm_code_by_id[pid] for pid in pids if pid in perm_code_by_id]
            roles.append(
                {
                    "id": r["id"],
                    "code": r["code"],
                    "name": r["name"],
                    "description": r["description"] or "",
                    "default_scope_type": r["default_scope_type"] or "SAP_GESTOR",
                    "is_system": int(r["is_system"] or 0),
                    "priority": int(r["priority"] or 10),
                    "permission_ids": pids,
                    "permission_codes": pcodes,
                }
            )

        # 4. Users + roles + scopes
        ur_map: Dict[str, list] = {}
        for r in conn.execute("SELECT user_id, role_id FROM user_roles").fetchall():
            ur_map.setdefault(r["user_id"], []).append(r["role_id"])

        us_map: Dict[str, list] = {}
        for r in conn.execute(
            "SELECT id, user_id, scope_type, scope_value, notes FROM user_scopes ORDER BY id"
        ).fetchall():
            us_map.setdefault(r["user_id"], []).append(
                {
                    "id": r["id"],
                    "scope_type": r["scope_type"],
                    "scope_value": r["scope_value"],
                    "notes": r["notes"] or "",
                }
            )

        users = []
        for u in conn.execute(
            """SELECT id, email, full_name, sap_gestor_id, sap_match_name,
                      is_active, must_change_password, last_login_at, created_at, updated_at
               FROM users ORDER BY created_at, email"""
        ).fetchall():
            uid = u["id"]
            email = (u["email"] or "").strip().lower()
            username = email.split("@", 1)[0] if "@" in email else email
            rids = ur_map.get(uid, [])
            rcodes = [role_code_by_id[rid] for rid in rids if rid in role_code_by_id]

            prev = prev_users_by_id.get(uid) or prev_users_by_email.get(email) or {}
            pwd_sha256 = str(prev.get("password_sha256") or "")
            pwd_updated_at = prev.get("password_updated_at")

            if uid in password_updates and password_updates[uid]:
                pwd_sha256 = sha256_password(password_updates[uid])
                pwd_updated_at = now_iso

            entry: Dict[str, Any] = {
                "id": uid,
                "email": email,
                "username": username,
                "full_name": u["full_name"] or "",
                "sap_gestor_id": u["sap_gestor_id"] or "",
                "sap_match_name": u["sap_match_name"] or "",
                "role_ids": rids,
                "role_codes": rcodes,
                "scopes": us_map.get(uid, []),
                "is_active": int(u["is_active"] if u["is_active"] is not None else 1),
                "must_change_password": int(u["must_change_password"] or 0),
                "password_sha256": pwd_sha256,
                "last_login_at": u["last_login_at"],
                "created_at": u["created_at"],
                "updated_at": u["updated_at"],
            }
            if pwd_updated_at:
                entry["password_updated_at"] = pwd_updated_at
            if uid == "usr_admin_root":
                entry["legacy_pin_sha256"] = prev.get("legacy_pin_sha256") or LEGACY_ADMIN_PIN_SHA256
            elif prev.get("legacy_pin_sha256"):
                entry["legacy_pin_sha256"] = prev["legacy_pin_sha256"]

            users.append(entry)

        payload = {
            "version": 2,
            "updated_at": now_iso,
            "modules": modules,
            "permissions": permissions,
            "roles": roles,
            "users": users,
            "brigada_parts": existing.get("brigada_parts") if isinstance(existing.get("brigada_parts"), list) else [],
            "audit_log": existing.get("audit_log") if isinstance(existing.get("audit_log"), list) else [],
        }

        tmp_path = f"{RBAC_STORE_PATH}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, RBAC_STORE_PATH)

    if push_github:
        t = threading.Thread(
            target=_git_push_rbac_store,
            args=(reason,),
            daemon=True,
            name="rbac-git-sync",
        )
        t.start()

    return True


def sync_password_if_missing(
    conn: sqlite3.Connection,
    user_id: str,
    plain_password: str,
    email: str = "",
) -> bool:
    """
    Si el usuario inició sesión correctamente en local pero aún no existía en
    rbac_store.json o su password_sha256 no coincide, actualiza rbac_store.json
    y lo publica en GitHub automáticamente.
    """
    if not user_id or not plain_password:
        return False
    expected_sha = sha256_password(plain_password)
    existing = _load_existing_store()
    for u in existing.get("users") or []:
        if isinstance(u, dict) and u.get("id") == user_id:
            if u.get("password_sha256") == expected_sha:
                return False  # Ya sincronizado
            break
    return sync_rbac_store(
        conn,
        password_updates={user_id: plain_password},
        push_github=True,
        reason=f"sync_login {email or user_id}",
    )

