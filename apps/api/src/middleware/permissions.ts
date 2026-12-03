import type { Context, Next } from 'hono';
import { getDb } from '../db/index.js';
import { DEFAULT_PERMISSIONS, PERMISSION_VIEW_DEPENDENCIES, isSuperAdmin, type PermissionAction } from '../lib/permissions.js';
import type { Role } from '../types.js';

const cache = new Map<string, { allowed: boolean; at: number }>();
const TTL_MS = 30_000;

export async function hasPermission(role: string, action: PermissionAction): Promise<boolean> {
  if (isSuperAdmin(role as Role)) return true;
  const key = `${role}:${action}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.allowed;
  const row = await getDb().one<{ allowed: boolean }>(
    'SELECT allowed FROM role_permissions WHERE role = $1 AND action = $2',
    [role, action],
  );
  // fall back to the default role map when no explicit override exists
  let allowed = row ? row.allowed : (DEFAULT_PERMISSIONS[action] ?? []).includes(role as Role);
  if (!allowed) {
    const impliedBy = PERMISSION_VIEW_DEPENDENCIES[action] ?? [];
    for (const childAction of impliedBy) {
      if (await hasPermission(role, childAction)) {
        allowed = true;
        break;
      }
    }
  }
  cache.set(key, { allowed, at: Date.now() });
  return allowed;
}

export function invalidatePermissionCache(): void {
  cache.clear();
}

export function requirePerm(action: PermissionAction) {
  return async (c: Context, next: Next) => {
    const state = c.get('auth');
    if (!state) return c.json({ error: 'Authentification requise.' }, 401);
    const ok = await hasPermission(state.user.role, action);
    if (!ok) return c.json({ error: 'Droit insuffisant pour cette opération.' }, 403);
    await next();
  };
}

export function requireAnyPerm(actions: readonly PermissionAction[]) {
  return async (c: Context, next: Next) => {
    const state = c.get('auth');
    if (!state) return c.json({ error: 'Authentification requise.' }, 401);
    for (const action of actions) {
      if (await hasPermission(state.user.role, action)) {
        await next();
        return;
      }
    }
    return c.json({ error: 'Droit insuffisant pour cette opération.' }, 403);
  };
}
