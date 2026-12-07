import { OrgSettings, Role } from '../types/index';

const SUPER_ADMIN_DEV_TOOLS_KEY = 'workforce_super_admin_dev_tools_v1';
export const DEV_TOOLS_VISIBILITY_EVENT = 'workforce_dev_tools_visibility_changed';
export const ORG_SETTINGS_UPDATED_EVENT = 'workforce_org_settings_updated';

/**
 * Returns true when running in a local/development environment
 * (supports both process.env.NODE_ENV === 'development' and Vite import.meta.env.DEV).
 */
export function isDevelopmentEnvironment(): boolean {
  try {
    if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'development') {
      return true;
    }
  } catch {
    // ignore in browser environments without process polyfill
  }
  try {
    const metaEnv = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } })?.env;
    if (metaEnv && (metaEnv.DEV === true || metaEnv.MODE === 'development')) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Reads the secret Super Admin Developer Tools toggle persisted in localStorage.
 */
export function getSuperAdminDevToolsFlag(): boolean {
  try {
    return localStorage.getItem(SUPER_ADMIN_DEV_TOOLS_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Updates the secret Super Admin Developer Tools toggle and broadcasts a change event.
 */
export function setSuperAdminDevToolsFlag(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.setItem(SUPER_ADMIN_DEV_TOOLS_KEY, 'true');
    } else {
      localStorage.removeItem(SUPER_ADMIN_DEV_TOOLS_KEY);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(DEV_TOOLS_VISIBILITY_EVENT, { detail: { enabled } }));
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Developer Audit Tools (/dev-tools) are strictly hidden from production SMB UI.
 * Accessible ONLY when:
 * 1. Running in development mode (process.env.NODE_ENV === 'development' / import.meta.env.DEV), OR
 * 2. Signed in as SUPER_ADMIN with the secret Super Admin Developer Tools toggle enabled.
 */
export function isDevToolsAccessible(activeRole?: Role | string | null): boolean {
  if (isDevelopmentEnvironment()) {
    return true;
  }
  return activeRole === 'SUPER_ADMIN' && getSuperAdminDevToolsFlag();
}

/**
 * Story E402-S2: Field Operations (Live Location Map, Breadcrumbs & Lone Worker SOS)
 * is ONLY visible if the tenant has the Pro/Enterprise plan OR the explicit
 * `enableFieldOperations` feature flag enabled in Settings.
 */
export function isFieldOperationsEnabled(params: {
  tenantPlan?: string | null;
  orgSettings?: OrgSettings | null;
}): boolean {
  const normalizedPlan = (params.tenantPlan || '').toUpperCase();
  if (normalizedPlan === 'PRO' || normalizedPlan === 'ENTERPRISE') {
    return true;
  }
  if (params.orgSettings?.enableFieldOperations === true) {
    return true;
  }
  return false;
}

/**
 * Notifies Sidebar, AttendanceScreen, and RootNavigator when orgSettings feature flags change.
 */
export function broadcastOrgSettingsUpdated(tenantId?: string, settings?: OrgSettings): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(ORG_SETTINGS_UPDATED_EVENT, {
          detail: { tenantId, settings },
        })
      );
    }
  } catch {
    // ignore
  }
}
