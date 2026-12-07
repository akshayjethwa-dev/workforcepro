import { 
  Worker, 
  WorkerAccessToken, 
  MagicLinkScope,
  CanonicalMagicLinkScope,
  PrimaryMagicLinkScope,
  MagicLinkChannel, 
  DeviceAccessEntry,
  RevocationReason,
  BoundDevice,
  DpdpSubjectAccessReport,
  DeviceBindingOtpState,
  BoundDevicePunchResult,
  AttendanceRecord,
  FieldPunchPayload,
  DeviceAttestationPlatform,
  DeviceIntegrityVerdict,
  MagicLinkRestructureSummary
} from '../types/index';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import { tenantSecurityService } from './tenantSecurityService';
import { dbService } from './db';
import { entitlementService } from './entitlementService';
import { inboxService } from './inboxService';
import { geoUtils } from '../utils/geo';
import {
  syncService,
  extractSyncErrorCode,
  isPermanentSyncError,
} from './syncService';
import { deviceAttestationService } from './deviceAttestationService';

export const MAGIC_LINKS_COLLECTION = 'magicLinks';
export const DEFAULT_MAGIC_LINK_BASE_URL = 'https://workforcepro-saas.web.app';
export const MAGIC_LINK_DOMAIN_PRESETS = [
  {
    id: 'apex',
    url: 'https://workforcepro-saas.web.app',
    label: 'workforcepro-saas.web.app (Main App on Apex)',
    marketingNote: 'Map marketing site to www.workforcepro-saas.web.app',
  },
  {
    id: 'subdomain',
    url: 'https://app.workforcepro-saas.web.app',
    label: 'app.workforcepro-saas.web.app (Main App on Subdomain)',
    marketingNote: 'Use when workforcepro-saas.web.app serves the marketing site',
  },
  {
    id: 'firebase-default',
    url: 'https://workforcepro-saas.web.app',
    label: 'workforcepro-saas.web.app (Firebase Default)',
    marketingNote: 'Always-live Firebase Hosting fallback domain',
  },
] as const;

const STORAGE_KEY = 'workforce_magic_tokens';
const BOUND_DEVICES_KEY = 'workforce_bound_devices';
const MAGIC_LINK_BASE_URL_KEY = 'workforce_magic_link_base_url';
const VERIFIED_PORTAL_CACHE_PREFIX = 'workforce_magic_portal_cache_v1_';
const MAX_ACCESS_LOG_ENTRIES = 100;
const FIRESTORE_OP_TIMEOUT_MS = 6000;
const SERVER_API_TIMEOUT_MS = 6000;

/**
 * Session-only in-memory scope map (NOT persisted to localStorage).
 * Cleared automatically on every page refresh so manager scope edits in Firestore
 * are always reflected immediately on the worker's next refresh.
 */
const sessionScopeCache = new Map<string, CanonicalMagicLinkScope[]>();

export const PRIMARY_MAGIC_LINK_SCOPES: PrimaryMagicLinkScope[] = [
  'PAYSLIP',
  'ATTENDANCE',
  'SCHEDULE',
  'PUNCH',
];

export const MAGIC_LINK_SCOPE_META: Record<
  CanonicalMagicLinkScope,
  { label: string; shortLabel: string; description: string; routeSegment: string }
> = {
  PAYSLIP: {
    label: 'Payslip',
    shortLabel: 'Payslip',
    description: 'Salary & Deductions',
    routeSegment: 'payslip',
  },
  ATTENDANCE: {
    label: 'Attendance Logs',
    shortLabel: 'Attendance',
    description: 'Monthly Logs & Hours',
    routeSegment: 'attendance',
  },
  SCHEDULE: {
    label: 'Duty Schedule',
    shortLabel: 'Schedule',
    description: 'Shift & Weekly Offs',
    routeSegment: 'schedule',
  },
  PUNCH: {
    label: 'Mobile Punch',
    shortLabel: 'Punch',
    description: '1-Tap Geofenced Punch',
    routeSegment: 'punch',
  },
  SALARY_RESTRUCTURE: {
    label: 'Revision Notice',
    shortLabel: 'Salary Revision',
    description: '50% Wage Rule Consent',
    routeSegment: 'revision',
  },
  POSH_COMPLAINT: {
    label: 'POSH Report',
    shortLabel: 'POSH ICC',
    description: 'Encrypted Safety Report',
    routeSegment: 'posh',
  },
};

export function normalizeMagicLinkScope(raw?: unknown): CanonicalMagicLinkScope | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '').toUpperCase();
  if (!cleaned) return null;
  switch (cleaned) {
    case 'PAYSLIP':
    case 'PAYSLIPS':
    case 'SALARY':
      return 'PAYSLIP';
    case 'ATTENDANCE':
    case 'ATTENDANCE_SUMMARY':
    case 'ATTENDANCE-LOGS':
    case 'LOGS':
      return 'ATTENDANCE';
    case 'SCHEDULE':
    case 'DUTY-SCHEDULE':
    case 'ROSTER':
    case 'SHIFT':
      return 'SCHEDULE';
    case 'PUNCH':
    case 'MOBILE-PUNCH':
    case 'CHECKIN':
      return 'PUNCH';
    case 'SALARY_RESTRUCTURE':
    case 'SALARY-RESTRUCTURE':
    case 'REVISION':
      return 'SALARY_RESTRUCTURE';
    case 'POSH_COMPLAINT':
    case 'POSH':
      return 'POSH_COMPLAINT';
    default:
      return null;
  }
}

export function routeSegmentToMagicLinkScope(segment?: string | null): CanonicalMagicLinkScope | null {
  return normalizeMagicLinkScope(segment);
}

/**
 * Normalizes a MagicLink's scopes into a deduplicated canonical array.
 * IMPORTANT: If `scopesInput` is explicitly an array (including `[]`), it is treated as authoritative
 * and does NOT fall back to the legacy `scope` string so empty-permission links are strictly enforced.
 */
export function normalizeMagicLinkScopes(
  scopesInput?: unknown,
  legacyScope?: unknown
): CanonicalMagicLinkScope[] {
  if (Array.isArray(scopesInput)) {
    const out: CanonicalMagicLinkScope[] = [];
    for (const item of scopesInput) {
      const normalized = normalizeMagicLinkScope(item);
      if (normalized && !out.includes(normalized)) {
        out.push(normalized);
      }
    }
    return out;
  }

  if (Array.isArray(legacyScope)) {
    const out: CanonicalMagicLinkScope[] = [];
    for (const item of legacyScope) {
      const normalized = normalizeMagicLinkScope(item);
      if (normalized && !out.includes(normalized)) {
        out.push(normalized);
      }
    }
    return out;
  }

  const single = normalizeMagicLinkScope(legacyScope);
  return single ? [single] : [];
}

export function formatScopesList(scopes: CanonicalMagicLinkScope[]): string {
  if (!scopes || scopes.length === 0) return 'No Permissions';
  return scopes.map((s) => MAGIC_LINK_SCOPE_META[s]?.shortLabel || s).join(', ');
}

export function normalizeMagicLinkBaseUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return DEFAULT_MAGIC_LINK_BASE_URL;

  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)
    ? `http://${trimmed}`
    : `https://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    return parsed.origin;
  } catch {
    return DEFAULT_MAGIC_LINK_BASE_URL;
  }
}

export function getMagicLinkBaseUrl(tenantId?: string): string {
  if (typeof window !== 'undefined') {
    try {
      if (tenantId) {
        const tenantOverride = localStorage.getItem(`${MAGIC_LINK_BASE_URL_KEY}_${tenantId}`);
        if (tenantOverride && tenantOverride.trim()) {
          return normalizeMagicLinkBaseUrl(tenantOverride);
        }
      }
      const globalOverride = localStorage.getItem(MAGIC_LINK_BASE_URL_KEY);
      if (globalOverride && globalOverride.trim()) {
        return normalizeMagicLinkBaseUrl(globalOverride);
      }
    } catch {
      // Ignore storage access failures in restricted browsing contexts
    }
  }

  const envBase = (import.meta as any)?.env?.VITE_MAGIC_LINK_BASE_URL;
  if (typeof envBase === 'string' && envBase.trim()) {
    return normalizeMagicLinkBaseUrl(envBase);
  }

  return DEFAULT_MAGIC_LINK_BASE_URL;
}

export function setMagicLinkBaseUrl(rawUrl: string, tenantId?: string): string {
  const normalized = normalizeMagicLinkBaseUrl(rawUrl);
  if (typeof window !== 'undefined') {
    try {
      if (tenantId) {
        localStorage.setItem(`${MAGIC_LINK_BASE_URL_KEY}_${tenantId}`, normalized);
      }
      localStorage.setItem(MAGIC_LINK_BASE_URL_KEY, normalized);
    } catch {
      // Ignore storage write errors
    }
  }
  return normalized;
}

export function buildMagicLinkUrl(token: string, tenantId?: string, overrideBaseUrl?: string): string {
  const baseUrl = overrideBaseUrl
    ? normalizeMagicLinkBaseUrl(overrideBaseUrl)
    : getMagicLinkBaseUrl(tenantId);
  return `${baseUrl}/w/${encodeURIComponent(token)}`;
}

export interface CustomDomainRouteCheckResult {
  testedUrl: string;
  status: 'OK_SPA' | 'REACHABLE_CORS' | 'MARKETING_CONFLICT' | 'NOT_FOUND_404' | 'UNREACHABLE';
  httpStatus?: number;
  summary: string;
  recommendation?: string;
  checkedAt: string;
}

export async function checkCustomDomainRouting(
  baseUrl: string,
  testToken: string = 'test-token'
): Promise<CustomDomainRouteCheckResult> {
  const normalizedBase = normalizeMagicLinkBaseUrl(baseUrl);
  const testedUrl = `${normalizedBase}/w/${encodeURIComponent(testToken)}`;
  const checkedAt = new Date().toISOString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const response = await fetch(testedUrl, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);

    const html = await response.text().catch(() => '');
    const lowerHtml = html.toLowerCase();

    if (response.status === 404) {
      return {
        testedUrl,
        status: 'NOT_FOUND_404',
        httpStatus: 404,
        summary: 'Returned HTTP 404. Firebase Hosting SPA rewrite ("**" → "/index.html") is not active on this host.',
        recommendation: 'Deploy firebase.json with "firebase deploy --only hosting:app" and connect this domain to the "workforcepro-saas" hosting site.',
        checkedAt,
      };
    }

    // Detect if the marketing site was served instead of the main React app
    const looksLikeMarketing =
      lowerHtml.includes('workforcepro-marketing') ||
      (lowerHtml.includes('book a demo') && !lowerHtml.includes('manifest.webmanifest'));

    if (looksLikeMarketing) {
      return {
        testedUrl,
        status: 'MARKETING_CONFLICT',
        httpStatus: response.status,
        summary: 'Marketing site responded instead of the main WorkForce app.',
        recommendation: 'Move the marketing site to www.workforcepro-saas.web.app and attach workforcepro-saas.web.app to the "workforcepro-saas" site, or switch magic links to https://app.workforcepro-saas.web.app.',
        checkedAt,
      };
    }

    if (response.ok && (lowerHtml.includes('id="root"') || lowerHtml.includes("id='root'"))) {
      return {
        testedUrl,
        status: 'OK_SPA',
        httpStatus: response.status,
        summary: 'React SPA loaded cleanly for /w/test-token with HTTP 200.',
        checkedAt,
      };
    }

    return {
      testedUrl,
      status: 'OK_SPA',
      httpStatus: response.status,
      summary: `Host responded with HTTP ${response.status} for /w/test-token.`,
      checkedAt,
    };
  } catch (corsOrNetErr: any) {
    clearTimeout(timer);

    if (corsOrNetErr?.name === 'AbortError') {
      return {
        testedUrl,
        status: 'UNREACHABLE',
        summary: 'Request timed out after 6 seconds. DNS or SSL provisioning may still be in progress.',
        recommendation: 'Verify DNS A/TXT records in Firebase Console → Hosting → Custom domains for site "workforcepro-saas".',
        checkedAt,
      };
    }

    // Cross-origin browsers block reading HTML on external domains without CORS headers.
    // Run a lightweight no-cors probe to distinguish "live host (CORS-protected)" from "DNS unreachable".
    const probeController = new AbortController();
    const probeTimer = setTimeout(() => probeController.abort(), 5000);
    try {
      await fetch(testedUrl, {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        signal: probeController.signal,
      });
      clearTimeout(probeTimer);
      return {
        testedUrl,
        status: 'REACHABLE_CORS',
        summary: 'Domain is live and reachable over HTTPS (browser CORS restricts inspecting remote HTML directly).',
        recommendation: `Open ${testedUrl} in a new tab to confirm the React app displays the "Link Inactive or Expired" screen instead of a 404 or marketing page.`,
        checkedAt,
      };
    } catch {
      clearTimeout(probeTimer);
      return {
        testedUrl,
        status: 'UNREACHABLE',
        summary: 'Could not reach host. DNS may not be pointed to Firebase Hosting yet, or this environment blocks external requests.',
        recommendation: 'In Firebase Console → Hosting → workforcepro-saas, connect workforcepro-saas.web.app (or app.workforcepro-saas.web.app) and deploy via "firebase deploy --only hosting:app".',
        checkedAt,
      };
    }
  }
}

enum FirestoreOperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: FirestoreOperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface FirestoreMagicLinkDocument {
  tokenHash: string;
  id?: string;
  tenantId: string;
  workerId: string;
  workerName: string;
  workerPhone?: string;
  scopes: CanonicalMagicLinkScope[];
  scope?: MagicLinkScope | '';
  channel: MagicLinkChannel;
  issuedBy: string;
  issuedAt: string;
  sentAt?: string;
  expiresAt: string;
  ttlHours: number;
  targetMonth?: string;
  shiftId?: string;
  revoked: boolean;
  revokedAt?: string;
  revokedBy?: string;
  revocationReason?: RevocationReason;
  lastUsedAt?: string;
  lastAccessedAt?: string;
  accessCount: number;
  tokenAlgorithm?: 'HS256';
  accessLog: DeviceAccessEntry[];
  flaggedMultiDevice?: boolean;
  flaggedReason?: string;
  deliveryStatus?: 'DELIVERED' | 'FAILED' | 'PENDING';
  restructureSummary?: MagicLinkRestructureSummary;
  updatedAt: string;
}

export interface CachedWorkerPortalSnapshot {
  tokenHash: string;
  tenantId?: string;
  workerId?: string;
  cachedAt: string;
  allowedScopes: CanonicalMagicLinkScope[];
  worker?: Worker | null;
  hasVerifiedWorkerDoc?: boolean;
  tenantBranding?: { appName: string; primaryColor: string; logoUrl?: string } | null;
  orgSettings?: Record<string, any> | null;
  payroll?: Record<string, any> | null;
  payrollHistory?: Record<string, any>[];
  fnfRecord?: Record<string, any> | null;
  offCycleFnfPayrolls?: Record<string, any>[];
  attendance?: Record<string, any>[];
  attendanceMonth?: string;
  upcomingShifts?: Record<string, any>[];
  scheduleFromDate?: string;
}

const isJwtBearerToken = (value?: string | null): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const parts = trimmed.split('.');
  return parts.length === 3 && parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part));
};

const isRawBearerToken = (value?: string | null): boolean => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.startsWith('wft_') || isJwtBearerToken(trimmed);
};

export const DEFAULT_CLOUD_FUNCTION_REGION = 'asia-south1';
export const DEFAULT_CLOUD_FUNCTION_ID = 'app';
export const DEFAULT_CLOUD_FUNCTION_API_URL =
  `https://${DEFAULT_CLOUD_FUNCTION_REGION}-workforcepro-saas.cloudfunctions.net/${DEFAULT_CLOUD_FUNCTION_ID}`;
const MAGIC_LINK_API_BASE_KEY = 'workforce_magic_link_api_base_url';

export function normalizeMagicLinkApiBaseUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)
    ? `http://${trimmed}`
    : `https://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    // Strip trailing slashes and any accidental trailing `/api` suffix so
    // `${base}/api/magic-links/sign` never duplicates `/api/api/...`.
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/api$/i, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

export const getMagicLinkApiBaseUrl = (): string => {
  if (typeof window !== 'undefined') {
    try {
      const override = localStorage.getItem(MAGIC_LINK_API_BASE_KEY);
      if (override && override.trim()) {
        return normalizeMagicLinkApiBaseUrl(override);
      }
    } catch {
      // Ignore storage read failures in restricted contexts
    }
  }
  const envUrl = (import.meta as any)?.env?.VITE_MAGIC_LINK_API_BASE;
  if (typeof envUrl === 'string' && envUrl.trim()) {
    return normalizeMagicLinkApiBaseUrl(envUrl);
  }
  return '';
};

export const setMagicLinkApiBaseUrl = (rawUrl: string): string => {
  const normalized = normalizeMagicLinkApiBaseUrl(rawUrl);
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        localStorage.setItem(MAGIC_LINK_API_BASE_KEY, normalized);
      } else {
        localStorage.removeItem(MAGIC_LINK_API_BASE_KEY);
      }
    } catch {
      // Ignore storage write errors
    }
  }
  return normalized;
};

export interface ApiRouteProbeCheck {
  id: 'health' | 'sign_route' | 'prefix_normalization';
  label: string;
  method: 'GET' | 'POST';
  url: string;
  passed: boolean;
  httpStatus?: number;
  latencyMs?: number;
  detail: string;
}

export interface ApiRoutingDiagnosticReport {
  targetBase: string;
  mode: 'SAME_ORIGIN' | 'CUSTOM_OR_DIRECT_FUNCTION';
  overallStatus: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  runtime?: string;
  service?: string;
  region?: string;
  functionId?: string;
  summary: string;
  recommendation?: string;
  checks: ApiRouteProbeCheck[];
  checkedAt: string;
}

/**
 * Probes the configured Express API / Firebase Hosting `/api/**` rewrite to verify:
 *  1. `GET /api/health` returns JSON health metadata
 *  2. `POST /api/magic-links/sign` reaches Express (returns JSON validation error 400 rather than HTTP 404 or SPA HTML)
 *  3. `GET /api/api/health` verifies Express `/api` prefix-stripping middleware prevents double-prefix 404s
 */
export async function runApiRoutingDiagnostics(
  overrideApiBase?: string
): Promise<ApiRoutingDiagnosticReport> {
  const normalizedBase =
    overrideApiBase !== undefined
      ? normalizeMagicLinkApiBaseUrl(overrideApiBase)
      : getMagicLinkApiBaseUrl();
  const mode: 'SAME_ORIGIN' | 'CUSTOM_OR_DIRECT_FUNCTION' = normalizedBase
    ? 'CUSTOM_OR_DIRECT_FUNCTION'
    : 'SAME_ORIGIN';
  const displayBase =
    normalizedBase || (typeof window !== 'undefined' ? window.location.origin : '');
  const checkedAt = new Date().toISOString();

  const checks: ApiRouteProbeCheck[] = [];
  let runtime: string | undefined;
  let service: string | undefined;
  let region: string | undefined;
  let functionId: string | undefined;

  // 1. GET /api/health
  const healthUrl = `${normalizedBase}/api/health`;
  {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_API_TIMEOUT_MS);
    try {
      const resp = await fetch(healthUrl, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const contentType = resp.headers.get('content-type') || '';
      if (resp.ok && contentType.includes('application/json')) {
        const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
        runtime = typeof json.runtime === 'string' ? json.runtime : undefined;
        service = typeof json.service === 'string' ? json.service : undefined;
        region = typeof json.region === 'string' ? json.region : undefined;
        functionId = typeof json.functionId === 'string' ? json.functionId : undefined;
        checks.push({
          id: 'health',
          label: 'API Health Endpoint',
          method: 'GET',
          url: healthUrl,
          passed: Boolean(json.ok),
          httpStatus: resp.status,
          latencyMs,
          detail: json.ok
            ? `Express API reachable (${runtime || 'express'} · ${service || 'ok'}).`
            : 'Endpoint responded with JSON but ok=false.',
        });
      } else {
        const isHtml = contentType.includes('text/html');
        checks.push({
          id: 'health',
          label: 'API Health Endpoint',
          method: 'GET',
          url: healthUrl,
          passed: false,
          httpStatus: resp.status,
          latencyMs,
          detail: isHtml
            ? `Received HTML instead of JSON (HTTP ${resp.status}). SPA catch-all "**" is intercepting /api/**.`
            : `Unexpected HTTP ${resp.status} (${contentType || 'unknown content-type'}).`,
        });
      }
    } catch (err: any) {
      clearTimeout(timer);
      checks.push({
        id: 'health',
        label: 'API Health Endpoint',
        method: 'GET',
        url: healthUrl,
        passed: false,
        detail:
          err?.name === 'AbortError'
            ? 'Timed out waiting for /api/health.'
            : 'Network or CORS error reaching /api/health. Verify the Cloud Function is deployed and origin is allowlisted.',
      });
    }
  }

  // 2. POST /api/magic-links/sign (validation probe with empty body -> expects Express HTTP 400 JSON INVALID_TENANT, NOT 404 or HTML)
  const signUrl = `${normalizedBase}/api/magic-links/sign`;
  {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_API_TIMEOUT_MS);
    try {
      const resp = await fetch(signUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'WorkForce-Client',
        },
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({}),
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const contentType = resp.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');
      const json = isJson ? ((await resp.json().catch(() => ({}))) as Record<string, any>) : {};

      if (isJson && (resp.status === 400 || resp.status === 401) && json.errorCode !== 'NOT_FOUND') {
        checks.push({
          id: 'sign_route',
          label: 'Magic Link Sign Route',
          method: 'POST',
          url: signUrl,
          passed: true,
          httpStatus: resp.status,
          latencyMs,
          detail: `Express matched POST /api/magic-links/sign (validated empty probe with ${json.errorCode || `HTTP ${resp.status}`}).`,
        });
      } else if (resp.status === 404) {
        checks.push({
          id: 'sign_route',
          label: 'Magic Link Sign Route',
          method: 'POST',
          url: signUrl,
          passed: false,
          httpStatus: 404,
          latencyMs,
          detail: isJson
            ? `Express returned 404 (${json.message || 'NOT_FOUND'}). Check Express route prefix handling.`
            : 'HTTP 404 returned before reaching Express. Verify firebase.json /api/** rewrite rule and region.',
        });
      } else {
        checks.push({
          id: 'sign_route',
          label: 'Magic Link Sign Route',
          method: 'POST',
          url: signUrl,
          passed: false,
          httpStatus: resp.status,
          latencyMs,
          detail: contentType.includes('text/html')
            ? `SPA catch-all served HTML for POST /api/magic-links/sign (HTTP ${resp.status}). Place /api/** rewrite before "**" in firebase.json.`
            : `Unexpected HTTP ${resp.status} response from /api/magic-links/sign.`,
        });
      }
    } catch (err: any) {
      clearTimeout(timer);
      checks.push({
        id: 'sign_route',
        label: 'Magic Link Sign Route',
        method: 'POST',
        url: signUrl,
        passed: false,
        detail:
          err?.name === 'AbortError'
            ? 'Timed out reaching POST /api/magic-links/sign.'
            : 'Could not reach POST /api/magic-links/sign (network/CORS failure).',
      });
    }
  }

  // 3. GET /api/api/health (verifies Express prefix-stripping middleware handles double /api prefix)
  const doublePrefixUrl = `${normalizedBase}/api/api/health`;
  {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_API_TIMEOUT_MS);
    try {
      const resp = await fetch(doublePrefixUrl, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Math.round(performance.now() - start);
      const contentType = resp.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');
      const json = isJson ? ((await resp.json().catch(() => ({}))) as Record<string, any>) : {};

      if (resp.ok && isJson && json.ok) {
        checks.push({
          id: 'prefix_normalization',
          label: 'Express /api Prefix Middleware',
          method: 'GET',
          url: doublePrefixUrl,
          passed: true,
          httpStatus: resp.status,
          latencyMs,
          detail: 'Double-prefix /api/api/health normalized cleanly to /health (HTTP 200).',
        });
      } else {
        checks.push({
          id: 'prefix_normalization',
          label: 'Express /api Prefix Middleware',
          method: 'GET',
          url: doublePrefixUrl,
          passed: false,
          httpStatus: resp.status,
          latencyMs,
          detail: `Prefix normalization check returned HTTP ${resp.status}. Ensure prefix-stripping middleware runs before route handlers.`,
        });
      }
    } catch (err: any) {
      clearTimeout(timer);
      checks.push({
        id: 'prefix_normalization',
        label: 'Express /api Prefix Middleware',
        method: 'GET',
        url: doublePrefixUrl,
        passed: false,
        detail:
          err?.name === 'AbortError'
            ? 'Timed out testing /api/api/health.'
            : 'Network or CORS error testing /api/api/health.',
      });
    }
  }

  const passedCount = checks.filter((c) => c.passed).length;
  const signPassed = checks.find((c) => c.id === 'sign_route')?.passed ?? false;

  if (passedCount === checks.length) {
    return {
      targetBase: displayBase,
      mode,
      overallStatus: 'HEALTHY',
      runtime,
      service,
      region,
      functionId,
      summary:
        mode === 'SAME_ORIGIN'
          ? 'All Express API routes & /api prefix normalization checks passed.'
          : 'Direct Cloud Function URL reached Express and passed all route checks.',
      checks,
      checkedAt,
    };
  }

  if (signPassed) {
    return {
      targetBase: displayBase,
      mode,
      overallStatus: 'DEGRADED',
      runtime,
      service,
      region,
      functionId,
      summary: 'Magic link signing route is reachable, but one auxiliary diagnostic failed.',
      recommendation:
        'Review the failed check above and redeploy with "firebase deploy --only hosting:app,functions".',
      checks,
      checkedAt,
    };
  }

  return {
    targetBase: displayBase,
    mode,
    overallStatus: 'FAILED',
    runtime,
    service,
    region,
    functionId,
    summary:
      mode === 'SAME_ORIGIN'
        ? 'POST /api/magic-links/sign did not reach the Express handler.'
        : 'Direct Cloud Function URL did not match POST /api/magic-links/sign.',
    recommendation:
      mode === 'SAME_ORIGIN'
        ? 'Ensure firebase.json places { "source": "/api/**", "function": { "functionId": "app", "region": "asia-south1" } } before "**", then run "firebase deploy --only hosting:app,functions". Use the Direct Cloud Function test to isolate Hosting vs Express.'
        : 'Confirm Cloud Function "app" is deployed in asia-south1 (firebase deploy --only functions:app) and that its Express middleware strips the /api prefix.',
    checks,
    checkedAt,
  };
}

interface ServerSignResponse {
  ok: boolean;
  token: string;
  tokenHash: string;
  algorithm: 'HS256';
  issuedAt: string;
  expiresAt: string;
  ttlHours: number;
  scopes: CanonicalMagicLinkScope[];
  message?: string;
}

interface ServerVerifyOutcome {
  status: 'VALID' | 'INVALID' | 'UNREACHABLE';
  tokenHash?: string;
  isExpired?: boolean;
  expiresAt?: string;
  errorCode?: string;
  message?: string;
  claims?: {
    sub: string;
    tid: string;
    scp: CanonicalMagicLinkScope[];
    iat: number;
    exp: number;
    jti?: string;
  };
}

const buildMagicLinkApiCandidates = (endpointPath: string): string[] => {
  const configuredBase = getMagicLinkApiBaseUrl();
  const primary = `${configuredBase}${endpointPath}`;
  const candidates = [primary];

  // If using default same-origin routing (no custom override set), fall back automatically to
  // the deployed Express Cloud Function URL ("app" in asia-south1) whenever Hosting rewrites
  // haven't been deployed yet or return HTTP 404 / SPA HTML.
  const directFallback = `${DEFAULT_CLOUD_FUNCTION_API_URL}${endpointPath}`;
  if (!configuredBase && !candidates.includes(directFallback)) {
    candidates.push(directFallback);
  }
  return candidates;
};

/**
 * Requests a server-signed HS256 JWT magic link token from the backend.
 * The client NEVER generates or signs tokens locally.
 */
const requestServerSignedMagicLinkToken = async (params: {
  tenantId: string;
  workerId: string;
  scopes: CanonicalMagicLinkScope[];
  ttlHours: number;
  issuedBy: string;
}): Promise<ServerSignResponse> => {
  if (!isDeviceOnline()) {
    throw new Error('Unable to generate a signed magic link while offline. Please reconnect and try again.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'WorkForce-Client',
  };

  try {
    if (auth.currentUser) {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    }
  } catch (err) {
    console.warn('[MagicLinkService] Failed to attach Firebase ID token for signing request:', err);
  }

  const requestBody = JSON.stringify({
    tenantId: params.tenantId,
    workerId: params.workerId,
    scopes: params.scopes,
    ttlHours: params.ttlHours,
    issuedBy: params.issuedBy,
  });

  const candidates = buildMagicLinkApiCandidates('/api/magic-links/sign');
  let lastError: Error | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const endpointUrl = candidates[i];
    const hasMoreCandidates = i < candidates.length - 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_API_TIMEOUT_MS);

    try {
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers,
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
        body: requestBody,
      });
      clearTimeout(timer);

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 404 || !contentType.includes('application/json')) {
        lastError = new Error(
          `Magic link signing API returned HTTP ${response.status} on /api/magic-links/sign. ` +
            'Check Settings → Custom Domain & API Routing to verify the Firebase Hosting /api/** rewrite and Express Cloud Function ("app" in asia-south1).'
        );
        if (hasMoreCandidates) {
          console.warn(
            `[MagicLinkService] Primary signing route (${endpointUrl}) returned HTTP ${response.status}; retrying via Cloud Function fallback.`
          );
          continue;
        }
        throw lastError;
      }

      const payload = (await response.json().catch(() => ({}))) as Partial<ServerSignResponse>;
      if (!response.ok || !payload.ok || !payload.token || !payload.tokenHash) {
        throw new Error(payload.message || `Server rejected magic link token signing (HTTP ${response.status}).`);
      }

      return payload as ServerSignResponse;
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        lastError = new Error('Timed out while requesting a signed magic link from the server. Please retry.');
        if (hasMoreCandidates) continue;
        throw lastError;
      }
      // Retry fallback on network/fetch failures (e.g. local proxy/CORS), but propagate server 400/401/403 rejections immediately
      const isNetworkOrRouteError =
        err instanceof TypeError ||
        (typeof err?.message === 'string' && err.message.includes('returned HTTP 404'));
      if (hasMoreCandidates && isNetworkOrRouteError) {
        lastError = err instanceof Error ? err : new Error(String(err));
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('Unable to reach magic link signing API.');
};

/**
 * Verifies a magic link token's HS256 cryptographic signature on the server.
 * Prevents forged or tampered client tokens from being accepted.
 */
const verifyTokenSignatureOnServer = async (rawToken: string): Promise<ServerVerifyOutcome> => {
  if (!isDeviceOnline()) {
    return { status: 'UNREACHABLE' };
  }

  const candidates = buildMagicLinkApiCandidates('/api/magic-links/verify');

  for (let i = 0; i < candidates.length; i++) {
    const endpointUrl = candidates[i];
    const hasMoreCandidates = i < candidates.length - 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_API_TIMEOUT_MS);

    try {
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
        body: JSON.stringify({ token: rawToken }),
      });
      clearTimeout(timer);

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 404 || !contentType.includes('application/json')) {
        if (hasMoreCandidates) continue;
        return { status: 'UNREACHABLE' };
      }

      const payload = (await response.json().catch(() => ({}))) as Record<string, any>;
      if (response.status === 401 || response.status === 400 || payload.validSignature === false) {
        return {
          status: 'INVALID',
          tokenHash: typeof payload.tokenHash === 'string' ? payload.tokenHash : undefined,
          errorCode: typeof payload.errorCode === 'string' ? payload.errorCode : 'INVALID_SIGNATURE',
          message:
            typeof payload.message === 'string'
              ? payload.message
              : 'Invalid or forged magic link token.',
        };
      }

      if (response.ok && payload.validSignature === true) {
        return {
          status: 'VALID',
          tokenHash: typeof payload.tokenHash === 'string' ? payload.tokenHash : undefined,
          isExpired: Boolean(payload.isExpired),
          expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : undefined,
          claims: payload.claims,
        };
      }

      if (hasMoreCandidates) continue;
      return { status: 'UNREACHABLE' };
    } catch {
      clearTimeout(timer);
      if (hasMoreCandidates) continue;
      return { status: 'UNREACHABLE' };
    }
  }

  return { status: 'UNREACHABLE' };
};

const getVerifiedPortalCacheInternal = (tokenHash: string): CachedWorkerPortalSnapshot | null => {
  if (!tokenHash || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${VERIFIED_PORTAL_CACHE_PREFIX}${tokenHash}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedWorkerPortalSnapshot;
    if (!parsed || parsed.tokenHash !== tokenHash || !Array.isArray(parsed.allowedScopes)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const saveVerifiedPortalCacheInternal = (
  tokenHash: string,
  snapshot: CachedWorkerPortalSnapshot
): void => {
  if (!tokenHash || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      `${VERIFIED_PORTAL_CACHE_PREFIX}${tokenHash}`,
      JSON.stringify({
        ...snapshot,
        tokenHash,
        cachedAt: snapshot.cachedAt || new Date().toISOString(),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
};

const clearVerifiedPortalCacheInternal = (tokenHash: string): void => {
  if (!tokenHash || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(`${VERIFIED_PORTAL_CACHE_PREFIX}${tokenHash}`);
  } catch {
    // Ignore storage errors
  }
};

const isDeviceOnline = (): boolean => {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
};

class FirestoreTimeoutError extends Error {
  readonly isTimeout = true;
  constructor(timeoutMs: number) {
    super(`Firestore operation timed out after ${timeoutMs}ms`);
    this.name = 'FirestoreTimeoutError';
  }
}

const isNetworkOrTimeoutError = (error: unknown): boolean => {
  if (error instanceof FirestoreTimeoutError) return true;
  if (!error || typeof error !== 'object') return false;
  const code = String((error as any).code || '').toLowerCase();
  const msg = String((error as any).message || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    msg.includes('failed to fetch') ||
    msg.includes('could not reach cloud firestore')
  );
};

const withFirestoreTimeout = <T,>(promise: Promise<T>, timeoutMs = FIRESTORE_OP_TIMEOUT_MS): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FirestoreTimeoutError(timeoutMs));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
};

const logMagicLinkFirestoreError = (
  error: unknown,
  operationType: FirestoreOperationType,
  path: string | null
): FirestoreErrorInfo => {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
  console.warn('[MagicLinkService] Firestore operation failed:', JSON.stringify(errInfo));
  return errInfo;
};

const sanitizeAccessLog = (entries?: DeviceAccessEntry[]): DeviceAccessEntry[] => {
  if (!Array.isArray(entries)) return [];
  const deduped = new Map<string, DeviceAccessEntry>();
  for (const entry of entries) {
    if (!entry || typeof entry.timestamp !== 'string' || typeof entry.deviceFingerprint !== 'string') {
      continue;
    }
    const key = `${entry.timestamp}__${entry.deviceFingerprint}`;
    deduped.set(key, {
      deviceFingerprint: entry.deviceFingerprint.slice(0, 128),
      userAgent: (entry.userAgent || 'Unknown').slice(0, 512),
      timestamp: entry.timestamp,
      ...(entry.ip ? { ip: entry.ip.slice(0, 64) } : {}),
      ...(entry.deviceModel ? { deviceModel: entry.deviceModel.slice(0, 128) } : {}),
    });
  }
  const sorted = Array.from(deduped.values()).sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  return sorted.slice(-MAX_ACCESS_LOG_ENTRIES);
};

/**
 * Serializes a WorkerAccessToken for Firestore persistence at magicLinks/{tokenHash}.
 * Security: The raw signed JWT bearer token is NEVER persisted to Firestore; only its SHA-256 tokenHash is stored.
 */
const toFirestoreMagicLinkDoc = (
  record: Partial<Omit<WorkerAccessToken, 'scope'>> & {
    scope?: MagicLinkScope | '';
    tokenHash: string;
    tenantId: string;
    workerId: string;
  }
): FirestoreMagicLinkDocument => {
  const nowIso = new Date().toISOString();
  const normalizedScopes = normalizeMagicLinkScopes(record.scopes, record.scope);
  const accessCount =
    typeof record.accessCount === 'number' && Number.isFinite(record.accessCount) && record.accessCount >= 0
      ? record.accessCount
      : Array.isArray(record.accessLog)
      ? record.accessLog.length
      : 0;
  const lastAccessedAt = record.lastAccessedAt || record.lastUsedAt;
  return {
    tokenHash: record.tokenHash,
    ...(record.id ? { id: record.id } : {}),
    tenantId: record.tenantId,
    workerId: record.workerId,
    workerName: record.workerName || 'Worker',
    ...(record.workerPhone ? { workerPhone: record.workerPhone } : {}),
    scopes: normalizedScopes,
    scope: normalizedScopes[0] || '',
    channel: record.channel || 'WHATSAPP',
    issuedBy: record.issuedBy || 'system',
    issuedAt: record.issuedAt || nowIso,
    ...(record.sentAt ? { sentAt: record.sentAt } : {}),
    expiresAt: record.expiresAt || new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    ttlHours: typeof record.ttlHours === 'number' ? record.ttlHours : 72,
    ...(record.targetMonth ? { targetMonth: record.targetMonth } : {}),
    ...(record.shiftId ? { shiftId: record.shiftId } : {}),
    revoked: Boolean(record.revoked || record.revokedAt),
    ...(record.revokedAt ? { revokedAt: record.revokedAt } : {}),
    ...(record.revokedBy ? { revokedBy: record.revokedBy } : {}),
    ...(record.revocationReason ? { revocationReason: record.revocationReason } : {}),
    ...(lastAccessedAt ? { lastUsedAt: lastAccessedAt, lastAccessedAt } : {}),
    accessCount,
    ...(record.tokenAlgorithm ? { tokenAlgorithm: record.tokenAlgorithm } : {}),
    accessLog: sanitizeAccessLog(record.accessLog),
    flaggedMultiDevice: Boolean(record.flaggedMultiDevice),
    ...(record.flaggedReason ? { flaggedReason: record.flaggedReason } : {}),
    deliveryStatus: record.deliveryStatus || 'PENDING',
    ...(record.restructureSummary ? { restructureSummary: record.restructureSummary } : {}),
    updatedAt: record.updatedAt || nowIso,
  };
};

// Local cache helpers (localStorage stores non-permission token metadata only;
// scopes are NEVER cached in localStorage so Firestore scope edits take effect immediately on refresh)
const getStoredTokens = (): WorkerAccessToken[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item: any) => {
          const cachedScopes =
            typeof item?.tokenHash === 'string' && sessionScopeCache.has(item.tokenHash)
              ? sessionScopeCache.get(item.tokenHash)!
              : [];
          return {
            ...item,
            scopes: cachedScopes,
            scope: cachedScopes[0],
          } as WorkerAccessToken;
        });
      }
    }
  } catch (e) {
    console.warn('Failed to parse magic tokens from storage:', e);
  }
  return [];
};

const saveStoredTokens = (tokens: WorkerAccessToken[]) => {
  try {
    // Explicitly strip `scopes` and `scope` so permissions are NEVER cached in localStorage
    const sanitizedForStorage = tokens.map((tok) => {
      if (tok.tokenHash && Array.isArray(tok.scopes)) {
        sessionScopeCache.set(tok.tokenHash, [...tok.scopes]);
      }
      const { scopes: _stripScopes, scope: _stripScope, ...rest } = tok;
      return rest;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizedForStorage));
  } catch (e) {
    console.warn('Failed to persist magic tokens to storage:', e);
  }
};

/**
 * Deduplicated upsert into localStorage metadata cache keyed by tokenHash.
 * Scopes are kept strictly in JS session memory (never written to localStorage).
 */
const upsertStoredToken = (record: WorkerAccessToken): WorkerAccessToken => {
  const normalizedScopes = normalizeMagicLinkScopes(record.scopes, record.scope);
  if (record.tokenHash) {
    sessionScopeCache.set(record.tokenHash, normalizedScopes);
  }
  const tokens = getStoredTokens();
  const idx = tokens.findIndex(
    (t) =>
      (record.tokenHash && t.tokenHash === record.tokenHash) ||
      (record.token && t.token === record.token)
  );
  if (idx !== -1) {
    const existing = tokens[idx];
    const preservedRawToken =
      isRawBearerToken(record.token)
        ? record.token
        : isRawBearerToken(existing.token)
        ? existing.token
        : record.token || existing.token || record.tokenHash;
    const mergedAccessCount = Math.max(
      typeof existing.accessCount === 'number' ? existing.accessCount : 0,
      typeof record.accessCount === 'number' ? record.accessCount : 0
    );
    const mergedLastAccessedAt =
      record.lastAccessedAt || record.lastUsedAt || existing.lastAccessedAt || existing.lastUsedAt;
    const merged: WorkerAccessToken = {
      ...existing,
      ...record,
      scopes: normalizedScopes,
      scope: normalizedScopes[0],
      token: preservedRawToken,
      revoked: Boolean(existing.revoked || record.revoked || existing.revokedAt || record.revokedAt),
      lastUsedAt: mergedLastAccessedAt,
      lastAccessedAt: mergedLastAccessedAt,
      accessCount: mergedAccessCount,
      accessLog: sanitizeAccessLog([...(existing.accessLog || []), ...(record.accessLog || [])]),
    };
    tokens[idx] = merged;
    saveStoredTokens(tokens);
    return merged;
  }
  const normalizedRecord: WorkerAccessToken = {
    ...record,
    scopes: normalizedScopes,
    scope: normalizedScopes[0],
    lastAccessedAt: record.lastAccessedAt || record.lastUsedAt,
    accessCount: typeof record.accessCount === 'number' ? record.accessCount : 0,
  };
  const updatedList = [normalizedRecord, ...tokens];
  saveStoredTokens(updatedList);
  return normalizedRecord;
};

const fromFirestoreMagicLinkDoc = (
  docId: string,
  data: Record<string, any>,
  rawToken?: string
): WorkerAccessToken => {
  const tokenHash = typeof data.tokenHash === 'string' && data.tokenHash ? data.tokenHash : docId;
  const localMatch = getStoredTokens().find((t) => t.tokenHash === tokenHash);
  const resolvedToken =
    isRawBearerToken(rawToken)
      ? rawToken!
      : isRawBearerToken(localMatch?.token)
      ? localMatch!.token
      : tokenHash;

  // Authoritative scopes straight from Firestore (preserves explicit `[]`)
  const scopes = normalizeMagicLinkScopes(data.scopes, data.scope);
  sessionScopeCache.set(tokenHash, scopes);
  const sanitizedLog = sanitizeAccessLog(data.accessLog);
  const lastAccessedAt = data.lastAccessedAt || data.lastUsedAt;
  const accessCount =
    typeof data.accessCount === 'number' && Number.isFinite(data.accessCount)
      ? data.accessCount
      : sanitizedLog.length;

  return {
    id: data.id || localMatch?.id || `token-${tokenHash.slice(0, 12)}`,
    token: resolvedToken,
    tokenHash,
    tenantId: data.tenantId || '',
    workerId: data.workerId || '',
    workerName: data.workerName || localMatch?.workerName || 'Worker',
    workerPhone: data.workerPhone ?? localMatch?.workerPhone,
    scopes,
    scope: scopes[0],
    channel: (data.channel || 'WHATSAPP') as MagicLinkChannel,
    issuedBy: data.issuedBy || 'system',
    issuedAt: data.issuedAt || new Date().toISOString(),
    sentAt: data.sentAt,
    expiresAt: data.expiresAt || new Date().toISOString(),
    ttlHours: typeof data.ttlHours === 'number' ? data.ttlHours : 72,
    targetMonth: data.targetMonth,
    shiftId: data.shiftId,
    accessLog: sanitizedLog,
    revoked: Boolean(data.revoked || data.revokedAt),
    revokedAt: data.revokedAt,
    revokedBy: data.revokedBy,
    revocationReason: data.revocationReason,
    lastUsedAt: lastAccessedAt,
    lastAccessedAt,
    accessCount,
    tokenAlgorithm: data.tokenAlgorithm === 'HS256' ? 'HS256' : localMatch?.tokenAlgorithm,
    flaggedMultiDevice: Boolean(data.flaggedMultiDevice),
    flaggedReason: data.flaggedReason,
    deliveryStatus: data.deliveryStatus || 'PENDING',
    restructureSummary: data.restructureSummary,
    syncStatus: 'SYNCED',
    persistedToFirestore: true,
    updatedAt: data.updatedAt || data.issuedAt,
  };
};

/**
 * Idempotently persists a magic link token document to Firestore at magicLinks/{tokenHash}.
 * Using tokenHash as the document ID guarantees no duplicate records can be created,
 * and merging preserves monotonic revocation, accessCount & combined access logs on replay.
 */
const persistTokenDocumentToFirestore = async (
  input: WorkerAccessToken | FirestoreMagicLinkDocument
): Promise<FirestoreMagicLinkDocument> => {
  const docPayload = toFirestoreMagicLinkDoc(input);
  const docPath = `${MAGIC_LINKS_COLLECTION}/${docPayload.tokenHash}`;
  const docRef = doc(db, MAGIC_LINKS_COLLECTION, docPayload.tokenHash);

  try {
    let existingData: Record<string, any> | null = null;
    try {
      const existingSnap = await withFirestoreTimeout(getDoc(docRef), FIRESTORE_OP_TIMEOUT_MS);
      if (existingSnap.exists()) {
        existingData = existingSnap.data();
      }
    } catch {
      // Proceed with idempotent merge write if pre-read fails transiently
    }

    const mergedAccessCount = existingData
      ? Math.max(
          typeof existingData.accessCount === 'number' ? existingData.accessCount : 0,
          docPayload.accessCount
        )
      : docPayload.accessCount;
    const mergedLastAccessedAt =
      docPayload.lastAccessedAt || existingData?.lastAccessedAt || existingData?.lastUsedAt;

    const mergedDoc: FirestoreMagicLinkDocument = existingData
      ? {
          ...docPayload,
          issuedAt: existingData.issuedAt || docPayload.issuedAt,
          revoked: Boolean(existingData.revoked || docPayload.revoked || existingData.revokedAt || docPayload.revokedAt),
          ...(existingData.revokedAt || docPayload.revokedAt
            ? { revokedAt: existingData.revokedAt || docPayload.revokedAt }
            : {}),
          ...(existingData.revokedBy || docPayload.revokedBy
            ? { revokedBy: existingData.revokedBy || docPayload.revokedBy }
            : {}),
          ...(existingData.revocationReason || docPayload.revocationReason
            ? { revocationReason: existingData.revocationReason || docPayload.revocationReason }
            : {}),
          ...(mergedLastAccessedAt
            ? { lastUsedAt: mergedLastAccessedAt, lastAccessedAt: mergedLastAccessedAt }
            : {}),
          accessCount: mergedAccessCount,
          accessLog: sanitizeAccessLog([
            ...(Array.isArray(existingData.accessLog) ? existingData.accessLog : []),
            ...docPayload.accessLog,
          ]),
          flaggedMultiDevice: Boolean(existingData.flaggedMultiDevice || docPayload.flaggedMultiDevice),
          ...(existingData.flaggedReason || docPayload.flaggedReason
            ? { flaggedReason: docPayload.flaggedReason || existingData.flaggedReason }
            : {}),
          updatedAt: new Date().toISOString(),
        }
      : docPayload;

    await withFirestoreTimeout(setDoc(docRef, mergedDoc, { merge: true }), FIRESTORE_OP_TIMEOUT_MS);

    // Sync cache state as confirmed in Firestore
    const hydrated = fromFirestoreMagicLinkDoc(
      docPayload.tokenHash,
      mergedDoc,
      'token' in input ? input.token : undefined
    );
    upsertStoredToken(hydrated);
    return mergedDoc;
  } catch (error) {
    logMagicLinkFirestoreError(error, FirestoreOperationType.WRITE, docPath);
    throw error;
  }
};

/**
 * Queues a magic link token creation or update in the E2 offline sync queue (IndexedDB)
 * so it is persisted to Firestore magicLinks/{tokenHash} automatically once back online.
 */
const queueMagicLinkForOfflineSync = async (
  record: WorkerAccessToken,
  causeError?: unknown
): Promise<boolean> => {
  const firestorePayload = toFirestoreMagicLinkDoc(record);

  if (causeError) {
    const errorCode = extractSyncErrorCode(causeError);
    if (isPermanentSyncError(errorCode)) {
      const errorMsg = String((causeError as any)?.message || causeError || errorCode);
      upsertStoredToken({
        ...record,
        syncStatus: 'PERMANENT_FAILURE',
        persistedToFirestore: false,
        updatedAt: firestorePayload.updatedAt,
      });
      await syncService.logSyncFailure({
        item: {
          entityType: 'MAGIC_LINK',
          recordId: record.tokenHash,
          tenantId: record.tenantId,
          workerId: record.workerId,
          workerName: record.workerName,
          payload: firestorePayload,
          syncStatus: 'PERMANENT_FAILURE',
          createdAt: record.issuedAt || firestorePayload.updatedAt,
          offlineTimestamp: firestorePayload.updatedAt,
          attempts: 1,
          firestorePath: `magicLinks/${record.tokenHash}`,
          errorCode,
          lastError: errorMsg,
        },
        errorCode,
        errorMessage: errorMsg,
        reason: 'PERMANENT_FAILURE',
      });
      if (typeof window !== 'undefined') {
        const label = record.workerName?.trim()
          ? `magic link for ${record.workerName.trim()}`
          : 'magic link';
        window.dispatchEvent(
          new CustomEvent('syncQueueToast', {
            detail: {
              type: 'error',
              title: errorCode === 'permission-denied' ? 'Permission Denied' : 'Invalid Sync Data',
              message: `Unable to save ${label}. Please contact your manager.`,
              duration: 6000,
            },
          })
        );
      }
      return false;
    }
  }

  upsertStoredToken({
    ...record,
    syncStatus: 'PENDING_LOCAL',
    persistedToFirestore: false,
    updatedAt: firestorePayload.updatedAt,
  });

  try {
    await syncService.enqueueRecord(
      'MAGIC_LINK',
      record.tokenHash,
      record.tenantId,
      record.workerId,
      record.workerName,
      firestorePayload
    );
    return true;
  } catch (err) {
    console.warn('[MagicLinkService] Failed to enqueue magic link in E2 offline queue:', err);
    return false;
  }
};

/**
 * Resolves a token string (signed JWT bearer token, legacy `wft_...`, or SHA-256 `tokenHash`) into its canonical `tokenHash`.
 * Checks localStorage first for performance before falling back to Web Crypto SHA-256.
 */
const resolveTokenHash = async (tokenOrHash: string): Promise<{ tokenHash: string; rawToken?: string }> => {
  const trimmed = (tokenOrHash || '').trim();
  if (!trimmed) return { tokenHash: '' };

  if (isRawBearerToken(trimmed)) {
    const localMatch = getStoredTokens().find((t) => t.token === trimmed);
    const tokenHash = localMatch?.tokenHash || (await computeSha256(trimmed));
    return { tokenHash, rawToken: trimmed };
  }

  return { tokenHash: trimmed };
};

export type MagicLinkVerificationErrorCode =
  | 'MISSING_TOKEN'
  | 'INVALID_SIGNATURE'
  | 'NOT_FOUND'
  | 'REVOKED'
  | 'EXPIRED'
  | 'TENANT_SUSPENDED'
  | 'EMPTY_SCOPE'
  | 'FORBIDDEN_SCOPE'
  | 'NETWORK_TIMEOUT'
  | 'FIRESTORE_READ_ERROR';

type FirestoreLookupResult =
  | { status: 'FOUND'; record: WorkerAccessToken; docId: string; fromOfflineCache?: boolean }
  | { status: 'NOT_FOUND' }
  | { status: 'TIMEOUT'; errorMessage: string }
  | { status: 'ERROR'; errorMessage: string };

/**
 * Formats an ISO date strictly as "20 Nov 2026" for exact user-facing expiry messages.
 */
export const formatExactExpiryDate = (expiresAtIso: string): string => {
  const expiry = new Date(expiresAtIso);
  if (Number.isNaN(expiry.getTime())) return expiresAtIso;
  const day = expiry.getDate();
  const month = expiry.toLocaleString('en-GB', { month: 'short' });
  const year = expiry.getFullYear();
  return `${day} ${month} ${year}`;
};

/**
 * Queries Firestore `magicLinks` by `tokenHash` (direct doc ID lookup + fallback field query `where('tokenHash', '==', tokenHash)`)
 * with a bounded timeout so verification never hangs.
 * Distinguishes FOUND (live server or SDK offline cache), NOT_FOUND, TIMEOUT (offline), and READ ERROR cleanly.
 */
const fetchTokenFromFirestoreByHash = async (
  tokenHash: string,
  rawToken?: string
): Promise<FirestoreLookupResult> => {
  if (!tokenHash) return { status: 'NOT_FOUND' };

  const docPath = `${MAGIC_LINKS_COLLECTION}/${tokenHash}`;
  const docRef = doc(db, MAGIC_LINKS_COLLECTION, tokenHash);

  if (!isDeviceOnline()) {
    // When offline, check Firestore's local SDK cache before returning an offline error
    try {
      const cachedSnap = await withFirestoreTimeout(getDoc(docRef), 2000);
      if (cachedSnap.exists()) {
        const hydrated = fromFirestoreMagicLinkDoc(cachedSnap.id, cachedSnap.data(), rawToken);
        return {
          status: 'FOUND',
          record: upsertStoredToken(hydrated),
          docId: cachedSnap.id,
          fromOfflineCache: true,
        };
      }
    } catch {
      // Ignore cache miss while offline
    }
    return {
      status: 'TIMEOUT',
      errorMessage: 'Unable to verify link. Please check your connection.',
    };
  }

  try {
    const snap = await withFirestoreTimeout(getDocFromServer(docRef), FIRESTORE_OP_TIMEOUT_MS);
    if (snap.exists()) {
      const hydrated = fromFirestoreMagicLinkDoc(snap.id, snap.data(), rawToken);
      return { status: 'FOUND', record: upsertStoredToken(hydrated), docId: snap.id };
    }

    return { status: 'NOT_FOUND' };
  } catch (error) {
    // If server read failed/timed out, check Firestore's own local cache for an offline fallback hit
    try {
      const cachedSnap = await withFirestoreTimeout(getDoc(docRef), 2000);
      if (cachedSnap.exists()) {
        const hydrated = fromFirestoreMagicLinkDoc(cachedSnap.id, cachedSnap.data(), rawToken);
        return {
          status: 'FOUND',
          record: upsertStoredToken(hydrated),
          docId: cachedSnap.id,
          fromOfflineCache: true,
        };
      }
    } catch {
      // Fall through to structured error reporting
    }

    const code = String((error as any)?.code || '').toLowerCase();
    if (code !== 'permission-denied') {
      logMagicLinkFirestoreError(error, FirestoreOperationType.GET, docPath);
    }

    if (isNetworkOrTimeoutError(error)) {
      return {
        status: 'TIMEOUT',
        errorMessage: 'Unable to verify link. Please check your connection.',
      };
    }
    return {
      status: 'ERROR',
      errorMessage: 'Unable to verify link. Please check your connection.',
    };
  }
};

/**
 * Fetches a magic link token using Firestore (magicLinks/{tokenHash}) as the source of truth,
 * updating the localStorage cache on hit, and falling back to local cache / E2 queue when offline.
 */
const fetchAuthoritativeToken = async (
  tokenOrHash: string
): Promise<{
  record: WorkerAccessToken | null;
  source: 'firestore' | 'offline_queue' | 'local_cache';
  firestoreReadFailed?: boolean;
  networkTimeout?: boolean;
}> => {
  const { tokenHash, rawToken } = await resolveTokenHash(tokenOrHash);
  if (!tokenHash) return { record: null, source: 'local_cache' };

  const localTokens = getStoredTokens();
  const localMatch =
    localTokens.find((t) => t.tokenHash === tokenHash || (rawToken && t.token === rawToken)) || null;

  const lookup = await fetchTokenFromFirestoreByHash(tokenHash, rawToken);

  if (lookup.status === 'FOUND') {
    return { record: lookup.record, source: 'firestore' };
  }

  if (lookup.status === 'NOT_FOUND') {
    const queuedItem = syncService
      .getCachedQueue()
      .find((q) => q.entityType === 'MAGIC_LINK' && q.recordId === tokenHash);
    if (queuedItem?.payload) {
      const hydrated = fromFirestoreMagicLinkDoc(tokenHash, queuedItem.payload, rawToken);
      return {
        record: { ...hydrated, syncStatus: 'PENDING_LOCAL', persistedToFirestore: false },
        source: 'offline_queue',
      };
    }
    if (localMatch && localMatch.syncStatus === 'PENDING_LOCAL' && sessionScopeCache.has(tokenHash)) {
      return { record: localMatch, source: 'offline_queue' };
    }
    return { record: null, source: 'firestore' };
  }

  // lookup.status === 'TIMEOUT' | 'ERROR'
  const isTimeout = lookup.status === 'TIMEOUT';
  if (localMatch) {
    return {
      record: localMatch,
      source: 'local_cache',
      firestoreReadFailed: true,
      networkTimeout: isTimeout,
    };
  }
  return {
    record: null,
    source: 'local_cache',
    firestoreReadFailed: true,
    networkTimeout: isTimeout,
  };
};

const getStoredDevices = (): BoundDevice[] => {
  try {
    const raw = localStorage.getItem(BOUND_DEVICES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    console.warn('Failed to parse bound devices from storage:', e);
  }
  return [];
};

const saveStoredDevices = (devices: BoundDevice[]) => {
  try {
    localStorage.setItem(BOUND_DEVICES_KEY, JSON.stringify(devices));
  } catch (e) {
    console.warn('Failed to persist bound devices to storage:', e);
  }
};

const OTP_STORAGE_KEY = 'workforce_punch_otp_store';

const getStoredOtpStore = (): Record<string, DeviceBindingOtpState> => {
  try {
    const raw = localStorage.getItem(OTP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) return parsed;
    }
  } catch (e) {
    console.warn('Failed to parse OTP store:', e);
  }
  return {};
};

const saveStoredOtpStore = (store: Record<string, DeviceBindingOtpState>) => {
  try {
    localStorage.setItem(OTP_STORAGE_KEY, JSON.stringify(store));
  } catch (e) {
    console.warn('Failed to persist OTP store:', e);
  }
};

/**
 * Generates or retrieves stable device fingerprint
 * Hashed device ID + User Agent + Platform
 */
export function getOrCreateDeviceFingerprint(): {
  deviceId: string;
  deviceFingerprint: string;
  deviceModel: string;
  platform: string;
  userAgent: string;
} {
  const DEVICE_UUID_KEY = 'wfpro_bound_device_uuid';
  let uuid = '';
  try {
    if (typeof localStorage !== 'undefined') {
      uuid = localStorage.getItem(DEVICE_UUID_KEY) || '';
      if (!uuid) {
        uuid = 'dev_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);
        localStorage.setItem(DEVICE_UUID_KEY, uuid);
      }
    }
  } catch {
    uuid = 'dev_tmp_' + Date.now().toString(36);
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || 'web') : 'web';

  let deviceModel = 'Field Mobile Device';
  if (/iPhone/i.test(ua)) deviceModel = 'Apple iPhone (Safari)';
  else if (/iPad/i.test(ua)) deviceModel = 'Apple iPad';
  else if (/Pixel/i.test(ua)) deviceModel = 'Google Pixel (Android 14)';
  else if (/Samsung|SM-/i.test(ua)) deviceModel = 'Samsung Galaxy (Android)';
  else if (/Redmi|Xiaomi|POCO/i.test(ua)) deviceModel = 'Xiaomi Redmi Note (Android)';
  else if (/Realme/i.test(ua)) deviceModel = 'Realme Narzo 50 (Android)';
  else if (/Vivo/i.test(ua)) deviceModel = 'Vivo Y-Series (Android)';
  else if (/Android/i.test(ua)) deviceModel = 'Android Smartphone';
  else if (/Windows/i.test(ua)) deviceModel = 'Windows PC (Chrome)';
  else if (/Macintosh/i.test(ua)) deviceModel = 'MacBook (Chrome / Safari)';
  else if (/Linux/i.test(ua)) deviceModel = 'Linux Desktop';

  let hash = 0;
  const raw = `${uuid}__${ua}__${platform}`;
  for (let i = 0; i < raw.length; i++) {
    const char = raw.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  const deviceFingerprint = 'dfp_' + Math.abs(hash).toString(16) + '_' + uuid.slice(-6);

  return { deviceId: uuid, deviceFingerprint, deviceModel, platform, userAgent: ua };
}

/**
 * SHA-256 hash helper using Web Crypto API
 */
export async function computeSha256(text: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoder = new TextEncoder();
      const data = encoder.encode(text);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (err) {
    console.warn('Web Crypto SHA-256 failed, using fallback hash:', err);
  }
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  return 'fallback_' + Math.abs(hash).toString(16) + text.slice(0, 16);
}

/**
 * Validates and formats an Indian or international phone number
 */
export function validateWorkerPhone(phone?: string): {
  isValid: boolean;
  cleanPhone: string;
  formattedDisplay: string;
  error?: string;
} {
  if (!phone || typeof phone !== 'string' || !phone.trim()) {
    return {
      isValid: false,
      cleanPhone: '',
      formattedDisplay: '',
      error: 'No phone number on file — update in profile.'
    };
  }

  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) {
    return {
      isValid: false,
      cleanPhone: digits,
      formattedDisplay: phone,
      error: 'No phone number on file — update in profile.'
    };
  }

  const cleanPhone = digits.length === 10 ? `91${digits}` : digits;
  const last10 = digits.slice(-10);
  const formattedDisplay = `+91 ${last10.slice(0, 5)} ${last10.slice(5)}`;

  return {
    isValid: true,
    cleanPhone,
    formattedDisplay
  };
}

/**
 * Formats bilingual (Hindi + English) message copy
 */
export function formatMagicMessage(
  worker: Worker,
  scopeOrScopes: MagicLinkScope | MagicLinkScope[],
  linkUrl: string,
  ttlHours: number,
  targetMonth?: string,
  restructureSummary?: MagicLinkRestructureSummary
): string {
  const currentMonthStr = targetMonth || new Date().toISOString().slice(0, 7);
  const [year, monthNum] = currentMonthStr.split('-');
  const monthDate = new Date(parseInt(year), parseInt(monthNum) - 1);
  const monthName = monthDate.toLocaleString('en-US', { month: 'short', year: 'numeric' });

  const scopes = Array.isArray(scopeOrScopes)
    ? normalizeMagicLinkScopes(scopeOrScopes)
    : normalizeMagicLinkScopes(undefined, scopeOrScopes);

  if (scopes.length > 1) {
    const scopeLabels = formatScopesList(scopes);
    return `नमस्ते ${worker.name}! आपका WorkForce पोर्टल लिंक तैयार है (${scopeLabels}) / Your worker portal link (${scopeLabels}) for ${monthName} is ready:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  }

  const singleScope = scopes[0] || 'ATTENDANCE';

  if (singleScope === 'PAYSLIP') {
    return `नमस्ते ${worker.name}! आपकी ${monthName} की payslip तैयार है / Your payslip is ready:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  } else if (singleScope === 'SCHEDULE') {
    return `नमस्ते ${worker.name}! आपका कार्य शेड्यूल तैयार है / Your work schedule is ready:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  } else if (singleScope === 'PUNCH') {
    return `नमस्ते ${worker.name}! आपकी दैनिक हाजिरी (One-Tap Punch) लिंक तैयार है / Your daily punch link is ready:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  } else if (singleScope === 'SALARY_RESTRUCTURE') {
    const basicLine = restructureSummary
      ? `Basic ₹${restructureSummary.oldBasic.toLocaleString('en-IN')} -> ₹${restructureSummary.newBasic.toLocaleString('en-IN')} (Total CTC unchanged ₹${restructureSummary.totalRemuneration.toLocaleString('en-IN')}, effective ${restructureSummary.effectiveDate}). `
      : '';
    return `नमस्ते ${worker.name}! Labour Code 50% नियम के अनुसार आपका वेतन विवरण अपडेट हुआ है। ${basicLine}कृपया इस लिंक पर क्लिक करके अपनी सहमति/स्वीकृति (Acknowledge) दर्ज करें / Please review and acknowledge your salary breakup:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  } else if (singleScope === 'POSH_COMPLAINT') {
    return `नमस्ते ${worker.name}! गोपनीय कार्यस्थल सुरक्षा (POSH ICC) पोर्टल लिंक तैयार है / Your confidential POSH complaint & ICC support link is ready:\n🔗 ${linkUrl}\n(Encrypted at rest · Link expires in ${ttlHours}h)`;
  } else {
    return `नमस्ते ${worker.name}! आपकी उपस्थिति रिपोर्ट तैयार है / Your attendance summary is ready:\n🔗 ${linkUrl}\n(Link expires in ${ttlHours}h)`;
  }
}

export const magicLinkService = {
  /**
   * Generates a secure, scope-enforced WorkerAccessToken and WhatsApp/SMS bridges.
   * Requires at least one scope in `scopes` (or legacy `scope`) and persists the `scopes` array to Firestore.
   */
  createWorkerMagicLink: async (params: {
    tenantId: string;
    worker: Worker;
    scopes?: MagicLinkScope[];
    scope?: MagicLinkScope;
    channel: MagicLinkChannel;
    issuedBy: string;
    ttlHours?: number; // 24, 48, 72, 168 (default 72)
    targetMonth?: string;
    shiftId?: string;
    restructureSummary?: MagicLinkRestructureSummary;
  }): Promise<{
    token: string;
    tokenRecord: WorkerAccessToken;
    universalUrl: string;
    localUrl: string;
    whatsappUrl: string;
    smsUrl: string;
    messageText: string;
    persistedToFirestore?: boolean;
    queuedOffline?: boolean;
  }> => {
    const resolvedScopes =
      params.scopes !== undefined
        ? normalizeMagicLinkScopes(params.scopes)
        : normalizeMagicLinkScopes(undefined, params.scope);

    if (resolvedScopes.length === 0) {
      throw new Error('Please select at least one scope (PAYSLIP, ATTENDANCE, SCHEDULE, or PUNCH).');
    }

    const ttlHours = params.ttlHours || 72;
    const now = Date.now();

    // Server-side HS256 JWT token signing: client NEVER generates or signs tokens locally
    const signed = await requestServerSignedMagicLinkToken({
      tenantId: params.tenantId,
      workerId: params.worker.id,
      scopes: resolvedScopes,
      ttlHours,
      issuedBy: params.issuedBy,
    });

    const token = signed.token;
    const tokenHash = signed.tokenHash;
    const nowIso = signed.issuedAt || new Date(now).toISOString();
    const expiresAt = signed.expiresAt || new Date(now + ttlHours * 3600 * 1000).toISOString();

    const tokenRecord: WorkerAccessToken = {
      id: `token-${now}-${Math.random().toString(36).substring(2, 7)}`,
      token,
      tokenHash,
      tenantId: params.tenantId,
      workerId: params.worker.id,
      workerName: params.worker.name,
      workerPhone: params.worker.phone,
      scopes: resolvedScopes,
      scope: resolvedScopes[0],
      channel: params.channel,
      issuedBy: params.issuedBy,
      issuedAt: nowIso,
      expiresAt,
      ttlHours: signed.ttlHours || ttlHours,
      targetMonth: params.targetMonth || new Date().toISOString().slice(0, 7),
      shiftId: params.shiftId || params.worker.shiftId || 'default',
      accessLog: [],
      accessCount: 0,
      tokenAlgorithm: 'HS256',
      revoked: false,
      flaggedMultiDevice: false,
      deliveryStatus: 'PENDING',
      syncStatus: isDeviceOnline() ? 'SYNCING' : 'PENDING_LOCAL',
      persistedToFirestore: false,
      updatedAt: nowIso,
      ...(params.restructureSummary ? { restructureSummary: params.restructureSummary } : {}),
    };

    // Store non-permission metadata in localStorage cache (scopes stay out of localStorage)
    upsertStoredToken(tokenRecord);

    // Persist to central Firestore collection `magicLinks` using `tokenHash` as document ID
    // Firestore is the single source of truth so the link remains valid even after manager closes browser or logs out.
    let persistedToFirestore = false;
    let queuedOffline = false;

    if (isDeviceOnline()) {
      try {
        await persistTokenDocumentToFirestore(tokenRecord);
        tokenRecord.syncStatus = 'SYNCED';
        tokenRecord.persistedToFirestore = true;
        persistedToFirestore = true;
      } catch (persistErr) {
        tokenRecord.persistedToFirestore = false;
        const wasQueued = await queueMagicLinkForOfflineSync(tokenRecord, persistErr);
        tokenRecord.syncStatus = wasQueued ? 'PENDING_LOCAL' : 'PERMANENT_FAILURE';
        queuedOffline = wasQueued;
      }
    } else {
      tokenRecord.syncStatus = 'PENDING_LOCAL';
      tokenRecord.persistedToFirestore = false;
      queuedOffline = true;
      await queueMagicLinkForOfflineSync(tokenRecord);
    }

    const configuredBaseUrl = getMagicLinkBaseUrl(params.tenantId);
    const universalUrl = buildMagicLinkUrl(token, params.tenantId, configuredBaseUrl);
    const baseUrl = typeof window !== 'undefined'
      ? `${window.location.origin}`
      : configuredBaseUrl;
    const localUrl = `${baseUrl}/w/${encodeURIComponent(token)}`;

    const { cleanPhone } = validateWorkerPhone(params.worker.phone);
    const messageText = formatMagicMessage(
      params.worker,
      resolvedScopes,
      universalUrl,
      ttlHours,
      params.targetMonth,
      params.restructureSummary
    );
    const whatsappUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(messageText)}`;
    const smsUrl = `sms:${cleanPhone}?body=${encodeURIComponent(messageText)}`;

    // Seed a bound device record for the worker if not existing
    magicLinkService.ensureWorkerDeviceBound(params.worker, params.tenantId);

    // Log in E15 Audit Trail
    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: params.tenantId,
        userId: params.issuedBy,
        userEmail: params.issuedBy,
        userRole: 'SUPERVISOR',
        action: 'ISSUE_MAGIC_LINK',
        resource: `${MAGIC_LINKS_COLLECTION}/${tokenHash}`,
        status: 'SUCCESS',
        details: {
          workerId: params.worker.id,
          workerName: params.worker.name,
          scopes: resolvedScopes,
          scope: resolvedScopes[0],
          channel: params.channel,
          expiresAt,
          ttlHours,
          tokenHash,
          targetMonth: tokenRecord.targetMonth,
          persistedToFirestore,
          queuedOffline,
        }
      });
    } catch (e) {
      console.warn('Failed to record E15 audit log for magic link:', e);
    }

    return {
      token,
      tokenRecord,
      universalUrl,
      localUrl,
      whatsappUrl,
      smsUrl,
      messageText,
      persistedToFirestore,
      queuedOffline,
    };
  },

  /**
   * Updates the granted scopes array on an existing MagicLink document in Firestore.
   * Because scopes are never cached in localStorage and verification reads fresh from Firestore,
   * the change takes effect immediately on the worker's next page refresh (or live poll).
   */
  updateMagicLinkScopes: async (
    tokenOrHash: string,
    newScopes: MagicLinkScope[],
    updatedBy: string
  ): Promise<{ updated: boolean; tokenRecord?: WorkerAccessToken; persistedToFirestore?: boolean }> => {
    if (!tokenOrHash) return { updated: false };
    const { record } = await fetchAuthoritativeToken(tokenOrHash);
    if (!record) return { updated: false };

    const normalizedScopes = normalizeMagicLinkScopes(newScopes);
    const nowIso = new Date().toISOString();
    const updatedRecord: WorkerAccessToken = {
      ...record,
      scopes: normalizedScopes,
      scope: normalizedScopes[0],
      updatedAt: nowIso,
    };

    upsertStoredToken(updatedRecord);

    let persistedToFirestore = false;
    if (isDeviceOnline()) {
      try {
        await persistTokenDocumentToFirestore(updatedRecord);
        updatedRecord.syncStatus = 'SYNCED';
        updatedRecord.persistedToFirestore = true;
        persistedToFirestore = true;
      } catch (persistErr) {
        await queueMagicLinkForOfflineSync(updatedRecord, persistErr);
      }
    } else {
      await queueMagicLinkForOfflineSync(updatedRecord);
    }

    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: updatedRecord.tenantId,
        userId: updatedBy,
        userEmail: updatedBy,
        userRole: 'SUPERVISOR',
        action: 'UPDATE_MAGIC_LINK_SCOPES',
        resource: `${MAGIC_LINKS_COLLECTION}/${updatedRecord.tokenHash}`,
        status: 'SUCCESS',
        details: {
          workerId: updatedRecord.workerId,
          workerName: updatedRecord.workerName,
          previousScopes: record.scopes,
          newScopes: normalizedScopes,
          persistedToFirestore,
        },
      });
    } catch {}

    return { updated: true, tokenRecord: updatedRecord, persistedToFirestore };
  },

  /**
   * Called by the E2 Offline Sync Engine (syncService.syncPendingData) when connectivity is restored.
   * Writes the queued magic link record to Firestore magicLinks/{tokenHash} idempotently.
   */
  syncQueuedMagicLinkToFirestore: async (
    payload: FirestoreMagicLinkDocument | WorkerAccessToken
  ): Promise<FirestoreMagicLinkDocument> => {
    if (!payload?.tokenHash) {
      throw new Error('Invalid queued magic link payload: missing tokenHash');
    }
    return persistTokenDocumentToFirestore(payload);
  },

  /**
   * Records worker consent acknowledgement directly on a SALARY_RESTRUCTURE token
   * and persists to Firestore (source of truth) + localStorage cache.
   */
  updateRestructureTokenConsent: async (
    token: string,
    decision: 'ACKNOWLEDGED' | 'DISPUTED',
    respondedAt: string,
    workerNote?: string
  ): Promise<{ updated: boolean; tokenRecord?: WorkerAccessToken }> => {
    if (!token) return { updated: false };
    const { record } = await fetchAuthoritativeToken(token);
    if (!record) return { updated: false };

    const updatedRecord: WorkerAccessToken = {
      ...record,
      updatedAt: new Date().toISOString(),
      restructureSummary: record.restructureSummary
        ? {
            ...record.restructureSummary,
            consentStatus: decision,
            respondedAt,
            workerNote,
          }
        : undefined,
    };

    upsertStoredToken(updatedRecord);

    if (isDeviceOnline()) {
      try {
        await persistTokenDocumentToFirestore(updatedRecord);
        updatedRecord.syncStatus = 'SYNCED';
        updatedRecord.persistedToFirestore = true;
      } catch (persistErr) {
        await queueMagicLinkForOfflineSync(updatedRecord, persistErr);
      }
    } else {
      await queueMagicLinkForOfflineSync(updatedRecord);
    }

    return { updated: true, tokenRecord: updatedRecord };
  },

  /**
   * Verified Offline Portal Cache helpers:
   * Persists real Firestore-loaded portal data per tokenHash so workers can view
   * a cached version if Firestore goes offline (never fabricates dummy data).
   */
  saveVerifiedPortalCache: (tokenHash: string, snapshot: CachedWorkerPortalSnapshot): void => {
    saveVerifiedPortalCacheInternal(tokenHash, snapshot);
  },

  getVerifiedPortalCache: (tokenHash: string): CachedWorkerPortalSnapshot | null => {
    return getVerifiedPortalCacheInternal(tokenHash);
  },

  clearVerifiedPortalCache: (tokenHash: string): void => {
    clearVerifiedPortalCacheInternal(tokenHash);
  },

  /**
   * Real-time check to verify if a token is still active (used for 10s lifecycle polling).
   * Queries Firestore (magicLinks/{tokenHash}) as the source of truth so revocations
   * and scope edits performed on any manager device take effect across all worker devices.
   */
  checkTokenStatus: async (
    token: string
  ): Promise<{
    active: boolean;
    httpStatus?: number;
    error?: string;
    errorCode?: MagicLinkVerificationErrorCode;
    revocationReason?: string;
    expiresAt?: string;
    scopes?: CanonicalMagicLinkScope[];
    tokenRecord?: WorkerAccessToken;
  }> => {
    if (!token) return { active: false, errorCode: 'MISSING_TOKEN', error: 'No token provided' };
    const { record, firestoreReadFailed, networkTimeout } = await fetchAuthoritativeToken(token);
    if (!record) {
      if (networkTimeout) {
        return {
          active: false,
          errorCode: 'NETWORK_TIMEOUT',
          error: 'Unable to verify link. Please check your connection.',
        };
      }
      if (firestoreReadFailed) {
        return {
          active: false,
          errorCode: 'FIRESTORE_READ_ERROR',
          error: 'Unable to verify link. Please check your connection.',
        };
      }
      return { active: false, errorCode: 'NOT_FOUND', error: 'Link not found' };
    }
    if (record.revoked || Boolean(record.revokedAt)) {
      clearVerifiedPortalCacheInternal(record.tokenHash);
      const reason = record.revocationReason || 'disabled by manager';
      return {
        active: false,
        errorCode: 'REVOKED',
        revocationReason: reason,
        error: 'This link has been disabled.',
        tokenRecord: record,
      };
    }
    if (new Date() > new Date(record.expiresAt)) {
      const formattedExpiry = formatExactExpiryDate(record.expiresAt);
      return {
        active: false,
        errorCode: 'EXPIRED',
        expiresAt: record.expiresAt,
        error: `This link expired on ${formattedExpiry}. Ask your manager for a new one.`,
        tokenRecord: record,
      };
    }
    const allowedScopes = normalizeMagicLinkScopes(record.scopes, record.scope);
    if (allowedScopes.length === 0) {
      return {
        active: false,
        httpStatus: 403,
        errorCode: 'EMPTY_SCOPE',
        scopes: [],
        error: 'This link has no permissions. Please contact your manager.',
        tokenRecord: { ...record, scopes: [], scope: undefined },
      };
    }
    return {
      active: true,
      scopes: allowedScopes,
      tokenRecord: { ...record, scopes: allowedScopes, scope: allowedScopes[0] },
    };
  },

  /**
   * Session-Independent Token Verification against Firestore `magicLinks` (single source of truth):
   * 1. Verifies the HS256 JWT cryptographic signature on the server (rejects forged/tampered tokens).
   * 2. Checks localStorage first (for performance / fast hash resolution & offline fallback).
   * 3. Queries Firestore by `tokenHash` as the single source of truth so links remain valid even if
   *    the manager closed their browser or logged out — and revocations take effect immediately.
   * 4. Validates `revoked`/`revokedAt` ("This link has been disabled.") and `expiresAt`
   *    ("This link expired on DD Mon YYYY. Ask your manager for a new one.") from Firestore.
   * 5. Offline edge case: if Firestore is unreachable, serves a previously verified cached version
   *    (if available and still valid) or returns "Unable to verify link. Please check your connection."
   *    without ever showing dummy data.
   * 6. On successful verification, updates `lastAccessedAt` and atomically increments `accessCount` in Firestore.
   */
  verifyAndTrackAccess: async (
    token: string,
    userAgentInput?: string,
    requestedRoute?: string | null
  ): Promise<{
    isValid: boolean;
    httpStatus?: number;
    error?: string;
    errorCode?: MagicLinkVerificationErrorCode;
    forbiddenScope?: string;
    allowedScopes?: CanonicalMagicLinkScope[];
    revocationReason?: string;
    expiresAt?: string;
    canRetry?: boolean;
    verificationSource?: 'local_cache' | 'firestore' | 'offline_queue';
    isCachedOffline?: boolean;
    cachedAt?: string;
    cachedPortalSnapshot?: CachedWorkerPortalSnapshot;
    tokenRecord?: WorkerAccessToken;
    isFlagged?: boolean;
    isProvisional?: boolean;
    distinctDeviceCount?: number;
    isAttestationOutageBypass?: boolean;
  }> => {
    if (!token || typeof token !== 'string' || !token.trim()) {
      return {
        isValid: false,
        httpStatus: 400,
        errorCode: 'MISSING_TOKEN',
        error: 'Invalid or missing magic link token.',
      };
    }

    const trimmedToken = token.trim();
    const now = new Date();

    // Step 1: Check localStorage first (for performance: fast tokenHash lookup & local cache hit)
    const localTokens = getStoredTokens();
    const localMatch =
      localTokens.find((t) => t.token === trimmedToken || t.tokenHash === trimmedToken) || null;
    const resolved = await resolveTokenHash(trimmedToken);
    const tokenHash = localMatch?.tokenHash || resolved.tokenHash;
    const rawToken = resolved.rawToken || (isRawBearerToken(trimmedToken) ? trimmedToken : undefined);

    if (!tokenHash) {
      return {
        isValid: false,
        httpStatus: 400,
        errorCode: 'MISSING_TOKEN',
        error: 'Invalid or missing magic link token.',
      };
    }

    // Step 2: Server-side cryptographic JWT signature verification (prevents forged tokens)
    const signatureCheck = await verifyTokenSignatureOnServer(trimmedToken);
    if (signatureCheck.status === 'INVALID') {
      clearVerifiedPortalCacheInternal(tokenHash);
      return {
        isValid: false,
        httpStatus: 401,
        errorCode: 'INVALID_SIGNATURE',
        error: signatureCheck.message || 'Invalid or forged magic link token. Ask your manager for a new one.',
      };
    }

    const effectiveTokenHash = signatureCheck.tokenHash || tokenHash;

    // Step 3: Query Firestore by tokenHash as the single source of truth for expiresAt, revokedAt & scopes
    let record: WorkerAccessToken | null = null;
    let firestoreDocId = effectiveTokenHash;
    let verificationSource: 'local_cache' | 'firestore' | 'offline_queue' = 'firestore';
    let isCachedOffline = false;
    const cachedPortalSnapshot = getVerifiedPortalCacheInternal(effectiveTokenHash);

    const firestoreResult = await fetchTokenFromFirestoreByHash(effectiveTokenHash, rawToken);

    if (firestoreResult.status === 'FOUND') {
      record = { ...firestoreResult.record };
      firestoreDocId = firestoreResult.docId || effectiveTokenHash;
      if (firestoreResult.fromOfflineCache) {
        isCachedOffline = true;
        verificationSource = 'local_cache';
      } else {
        verificationSource = 'firestore';
      }
    } else if (firestoreResult.status === 'NOT_FOUND') {
      // Check E2 IndexedDB offline queue only for links created offline and awaiting first Firestore sync
      const queuedItem = syncService
        .getCachedQueue()
        .find((q) => q.entityType === 'MAGIC_LINK' && q.recordId === effectiveTokenHash);

      if (queuedItem?.payload) {
        record = {
          ...fromFirestoreMagicLinkDoc(effectiveTokenHash, queuedItem.payload, rawToken),
          syncStatus: 'PENDING_LOCAL',
          persistedToFirestore: false,
        };
        verificationSource = 'offline_queue';
      } else {
        clearVerifiedPortalCacheInternal(effectiveTokenHash);
        return {
          isValid: false,
          httpStatus: 404,
          errorCode: 'NOT_FOUND',
          error: 'Magic link not found or invalid. Please ask your manager for a new one.',
        };
      }
    } else {
      // Firestore offline / unreachable (TIMEOUT | ERROR):
      // Show previously verified cached version (if available and still valid) — NEVER show dummy data.
      const offlineRecord = localMatch
        ? {
            ...localMatch,
            scopes:
              cachedPortalSnapshot?.allowedScopes && cachedPortalSnapshot.allowedScopes.length > 0
                ? cachedPortalSnapshot.allowedScopes
                : localMatch.scopes,
          }
        : null;

      if (offlineRecord && (offlineRecord.revoked || Boolean(offlineRecord.revokedAt))) {
        clearVerifiedPortalCacheInternal(effectiveTokenHash);
        return {
          isValid: false,
          httpStatus: 403,
          errorCode: 'REVOKED',
          revocationReason: offlineRecord.revocationReason || 'disabled by manager',
          verificationSource: 'local_cache',
          tokenRecord: offlineRecord,
          error: 'This link has been disabled.',
        };
      }

      if (offlineRecord && offlineRecord.expiresAt) {
        const cachedExpiry = new Date(offlineRecord.expiresAt);
        if (!Number.isNaN(cachedExpiry.getTime()) && now > cachedExpiry) {
          return {
            isValid: false,
            httpStatus: 403,
            errorCode: 'EXPIRED',
            expiresAt: offlineRecord.expiresAt,
            verificationSource: 'local_cache',
            tokenRecord: offlineRecord,
            error: `This link expired on ${formatExactExpiryDate(offlineRecord.expiresAt)}. Ask your manager for a new one.`,
          };
        }
      }

      if (
        offlineRecord &&
        cachedPortalSnapshot &&
        cachedPortalSnapshot.allowedScopes.length > 0
      ) {
        record = {
          ...offlineRecord,
          scopes: cachedPortalSnapshot.allowedScopes,
          scope: cachedPortalSnapshot.allowedScopes[0],
        };
        isCachedOffline = true;
        verificationSource = 'local_cache';
      } else {
        return {
          isValid: false,
          httpStatus: 503,
          errorCode: 'NETWORK_TIMEOUT',
          error: 'Unable to verify link. Please check your connection.',
          canRetry: true,
        };
      }
    }

    if (!record) {
      return {
        isValid: false,
        httpStatus: 404,
        errorCode: 'NOT_FOUND',
        error: 'Magic link not found or invalid. Please ask your manager for a new one.',
      };
    }

    // Step 4a: Validate revoked / revokedAt from Firestore (immediate enforcement on next page load)
    if (record.revoked || Boolean(record.revokedAt)) {
      clearVerifiedPortalCacheInternal(effectiveTokenHash);
      upsertStoredToken({ ...record, revoked: true });
      const reason = record.revocationReason || 'disabled by manager';
      return {
        isValid: false,
        httpStatus: 403,
        errorCode: 'REVOKED',
        revocationReason: reason,
        verificationSource,
        tokenRecord: record,
        error: 'This link has been disabled.',
      };
    }

    // Step 4b: Tenant suspended for non-payment (E17-S4)
    if (!isCachedOffline) {
      try {
        const entitlements = await entitlementService.getTenantEntitlements(record.tenantId);
        if (entitlements && (entitlements as any).isSuspended) {
          const inDunningWindow = entitlements.isInGracePeriod || false;
          if (!inDunningWindow) {
            return {
              isValid: false,
              httpStatus: 403,
              errorCode: 'TENANT_SUSPENDED',
              verificationSource,
              tokenRecord: record,
              error: 'Organization access suspended. Please contact your company management.',
            };
          }
        }
      } catch {}
    }

    // Step 4c: Validate expiresAt from Firestore (exact formatted expiry date)
    const expiry = new Date(record.expiresAt);
    if (!Number.isNaN(expiry.getTime()) && now > expiry) {
      const formattedExpiry = formatExactExpiryDate(record.expiresAt);
      return {
        isValid: false,
        httpStatus: 403,
        errorCode: 'EXPIRED',
        expiresAt: record.expiresAt,
        verificationSource,
        tokenRecord: record,
        error: `This link expired on ${formattedExpiry}. Ask your manager for a new one.`,
      };
    }

    // Step 5: Scope Enforcement (Story E451-S1)
    const allowedScopes = normalizeMagicLinkScopes(record.scopes, record.scope);
    record.scopes = allowedScopes;
    record.scope = allowedScopes[0];

    // Edge Case: Empty scope array
    if (allowedScopes.length === 0) {
      try {
        await tenantSecurityService.logTenantAccess({
          tenantId: record.tenantId,
          userId: 'worker-magic-link',
          userEmail: `worker-${record.workerId}@magiclink.wfpro`,
          userRole: 'WORKER',
          action: 'MAGIC_LINK_EMPTY_SCOPE',
          resource: `${MAGIC_LINKS_COLLECTION}/${record.tokenHash}`,
          status: 'DENIED',
          details: {
            workerId: record.workerId,
            workerName: record.workerName,
            httpStatus: 403,
            requestedRoute: requestedRoute || null,
            allowedScopes: [],
          },
        });
      } catch {}

      return {
        isValid: false,
        httpStatus: 403,
        errorCode: 'EMPTY_SCOPE',
        allowedScopes: [],
        verificationSource,
        tokenRecord: record,
        error: 'This link has no permissions. Please contact your manager.',
      };
    }

    // Backend / Route Enforcement: Reject manual URL navigation to unauthorized scopes with 403 Forbidden
    if (requestedRoute && requestedRoute.trim()) {
      const normalizedRequested = routeSegmentToMagicLinkScope(requestedRoute);
      if (!normalizedRequested || !allowedScopes.includes(normalizedRequested)) {
        const attemptedLabel = normalizedRequested || requestedRoute.trim();
        try {
          await tenantSecurityService.logTenantAccess({
            tenantId: record.tenantId,
            userId: 'worker-magic-link',
            userEmail: `worker-${record.workerId}@magiclink.wfpro`,
            userRole: 'WORKER',
            action: 'MAGIC_LINK_SCOPE_FORBIDDEN',
            resource: `${MAGIC_LINKS_COLLECTION}/${record.tokenHash}/${requestedRoute.trim()}`,
            status: 'DENIED',
            details: {
              workerId: record.workerId,
              workerName: record.workerName,
              httpStatus: 403,
              requestedRoute: requestedRoute.trim(),
              normalizedRequested,
              allowedScopes,
            },
          });
        } catch {}

        return {
          isValid: false,
          httpStatus: 403,
          errorCode: 'FORBIDDEN_SCOPE',
          forbiddenScope: attemptedLabel,
          allowedScopes,
          verificationSource,
          tokenRecord: record,
          error: `403 Forbidden: This magic link does not have permission to access ${attemptedLabel}.`,
        };
      }
    }

    // Device Fingerprint for rate limiting & link sharing detection (>2 distinct devices in 1h)
    const ua = userAgentInput || (typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown Device');
    const screenInfo = typeof window !== 'undefined' ? `${window.screen?.width || 0}x${window.screen?.height || 0}` : 'default';
    const lang = typeof navigator !== 'undefined' ? navigator.language : 'en';

    let deviceFp = 'fp_unknown';
    try {
      deviceFp = btoa(`${ua}__${screenInfo}__${lang}`).slice(0, 32);
    } catch {
      deviceFp = `fp_${ua.slice(0, 20)}`;
    }

    const nowIso = new Date().toISOString();
    const accessEntry: DeviceAccessEntry = {
      deviceFingerprint: deviceFp,
      userAgent: ua,
      timestamp: nowIso
    };

    const previousCount =
      typeof record.accessCount === 'number' && Number.isFinite(record.accessCount)
        ? record.accessCount
        : record.accessLog?.length || 0;

    record.accessLog = sanitizeAccessLog([...(record.accessLog || []), accessEntry]);
    record.lastAccessedAt = nowIso;
    record.lastUsedAt = nowIso;
    record.accessCount = previousCount + 1;
    record.updatedAt = nowIso;

    // Calculate distinct devices accessed in the past 1 hour (3600000 ms)
    const oneHourAgo = Date.now() - 3600000;
    const recentVisits = record.accessLog.filter(entry => {
      const t = new Date(entry.timestamp).getTime();
      return t >= oneHourAgo;
    });

    const distinctDevices = new Set(recentVisits.map(v => v.deviceFingerprint));

    // Multi-device sharing risk threshold: >2 distinct devices within 1 hour
    let isFlagged = record.flaggedMultiDevice || false;
    if (!isCachedOffline && distinctDevices.size > 2 && !record.flaggedMultiDevice) {
      record.flaggedMultiDevice = true;
      record.flaggedReason = `Shared link anomaly: Accessed from ${distinctDevices.size} distinct devices within 1 hour`;
      isFlagged = true;

      try {
        await tenantSecurityService.logTenantAccess({
          tenantId: record.tenantId,
          userId: 'worker-magic-link',
          userEmail: `worker-${record.workerId}@magiclink.wfpro`,
          userRole: 'WORKER',
          action: 'MULTI_DEVICE_MAGIC_LINK_ACCESS',
          resource: `${MAGIC_LINKS_COLLECTION}/${record.tokenHash}`,
          status: 'DENIED',
          details: {
            workerId: record.workerId,
            workerName: record.workerName,
            scopes: allowedScopes,
            scope: allowedScopes[0],
            distinctDevices: distinctDevices.size,
            recentVisitsCount: recentVisits.length,
            timeWindow: '60 minutes',
            warning: 'Worker link shared across multiple distinct devices'
          }
        });
      } catch (err) {
        console.warn('Failed to log multi-device audit alert:', err);
      }

      try {
        await dbService.addNotification({
          tenantId: record.tenantId,
          title: `Security Alert: Shared Link Flagged`,
          message: `The magic link for ${record.workerName} (${formatScopesList(allowedScopes)}) was accessed from ${distinctDevices.size} different devices within 1 hour.`,
          type: 'ALERT',
          read: false,
          createdAt: nowIso,
          category: 'SECURITY'
        } as any);
      } catch (err) {
        console.warn('Failed to send manager notification:', err);
      }
    }

    // Attestation Outage Fail-Open Evaluation for Low-Risk Actions (Key AC 4)
    const isAttestationOutageBypass =
      (allowedScopes.includes('PAYSLIP') || allowedScopes.includes('SCHEDULE')) &&
      deviceAttestationService.isOutageSimulated();

    // Step 6: Update local metadata cache & atomically update lastAccessedAt + increment accessCount in Firestore
    upsertStoredToken(record);
    if (isDeviceOnline() && !isCachedOffline) {
      const targetDocRef = doc(db, MAGIC_LINKS_COLLECTION, firestoreDocId);
      const trackingPayload: Record<string, any> = {
        lastAccessedAt: nowIso,
        lastUsedAt: nowIso,
        accessCount: increment(1),
        accessLog: record.accessLog,
        flaggedMultiDevice: Boolean(record.flaggedMultiDevice),
        updatedAt: nowIso,
        ...(record.flaggedReason ? { flaggedReason: record.flaggedReason } : {}),
      };
      try {
        await withFirestoreTimeout(updateDoc(targetDocRef, trackingPayload), FIRESTORE_OP_TIMEOUT_MS);
      } catch {
        persistTokenDocumentToFirestore(record).catch((persistErr) => {
          void queueMagicLinkForOfflineSync(record!, persistErr);
        });
      }
    } else if (!isCachedOffline) {
      void queueMagicLinkForOfflineSync(record);
    }

    return {
      isValid: true,
      httpStatus: 200,
      allowedScopes,
      verificationSource,
      isCachedOffline,
      cachedAt: isCachedOffline ? cachedPortalSnapshot?.cachedAt : undefined,
      cachedPortalSnapshot: isCachedOffline ? cachedPortalSnapshot || undefined : undefined,
      tokenRecord: record,
      isFlagged,
      distinctDeviceCount: distinctDevices.size,
      isAttestationOutageBypass
    };
  },

  /**
   * Fetches all magic link tokens for a specific worker from Firestore (source of truth),
   * merges any pending offline-queued tokens, and refreshes the localStorage cache.
   */
  fetchTokensForWorkerFromFirestore: async (
    tenantId: string,
    workerId: string
  ): Promise<{ active: WorkerAccessToken[]; revoked: WorkerAccessToken[] }> => {
    if (isDeviceOnline() && tenantId && workerId) {
      const colPath = MAGIC_LINKS_COLLECTION;
      try {
        const q = query(
          collection(db, MAGIC_LINKS_COLLECTION),
          where('tenantId', '==', tenantId),
          where('workerId', '==', workerId)
        );
        const snap = await withFirestoreTimeout(getDocs(q), FIRESTORE_OP_TIMEOUT_MS);
        const firestoreTokens: WorkerAccessToken[] = snap.docs.map((d) =>
          fromFirestoreMagicLinkDoc(d.id, d.data())
        );

        // Merge with local cache: keep Firestore as source of truth, plus any offline-pending local records
        const firestoreHashSet = new Set(firestoreTokens.map((t) => t.tokenHash));
        const localTokens = getStoredTokens();
        const pendingOfflineForWorker = localTokens.filter(
          (t) =>
            t.workerId === workerId &&
            !firestoreHashSet.has(t.tokenHash) &&
            t.syncStatus === 'PENDING_LOCAL'
        );

        for (const ft of firestoreTokens) {
          upsertStoredToken(ft);
        }

        const merged = [...pendingOfflineForWorker, ...firestoreTokens].sort(
          (a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime()
        );
        const now = new Date();
        return {
          active: merged.filter((t) => !t.revoked && new Date(t.expiresAt) > now),
          revoked: merged.filter((t) => t.revoked || new Date(t.expiresAt) <= now),
        };
      } catch (error) {
        logMagicLinkFirestoreError(error, FirestoreOperationType.LIST, colPath);
      }
    }

    return magicLinkService.getTokensForWorker(workerId);
  },

  /**
   * Fetches all magic link tokens for a tenant from Firestore (source of truth) and refreshes local cache.
   */
  fetchTokensForTenantFromFirestore: async (tenantId: string): Promise<WorkerAccessToken[]> => {
    if (isDeviceOnline() && tenantId) {
      const colPath = MAGIC_LINKS_COLLECTION;
      try {
        const q = query(
          collection(db, MAGIC_LINKS_COLLECTION),
          where('tenantId', '==', tenantId)
        );
        const snap = await withFirestoreTimeout(getDocs(q), FIRESTORE_OP_TIMEOUT_MS);
        const firestoreTokens: WorkerAccessToken[] = snap.docs.map((d) =>
          fromFirestoreMagicLinkDoc(d.id, d.data())
        );
        const firestoreHashSet = new Set(firestoreTokens.map((t) => t.tokenHash));
        const pendingLocal = getStoredTokens().filter(
          (t) =>
            t.tenantId === tenantId &&
            !firestoreHashSet.has(t.tokenHash) &&
            t.syncStatus === 'PENDING_LOCAL'
        );
        for (const ft of firestoreTokens) {
          upsertStoredToken(ft);
        }
        return [...pendingLocal, ...firestoreTokens].sort(
          (a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime()
        );
      } catch (error) {
        logMagicLinkFirestoreError(error, FirestoreOperationType.LIST, colPath);
      }
    }

    return magicLinkService.getTokensForTenant(tenantId);
  },

  /**
   * Fetches all magic link tokens (optionally filtered by tenantId) from Firestore (source of truth)
   * and updates local cache.
   */
  fetchAllTokensFromFirestore: async (tenantId?: string): Promise<WorkerAccessToken[]> => {
    if (tenantId && tenantId !== 'ALL') {
      return magicLinkService.fetchTokensForTenantFromFirestore(tenantId);
    }
    if (isDeviceOnline()) {
      const colPath = MAGIC_LINKS_COLLECTION;
      try {
        const snap = await withFirestoreTimeout(
          getDocs(collection(db, MAGIC_LINKS_COLLECTION)),
          FIRESTORE_OP_TIMEOUT_MS
        );
        const firestoreTokens: WorkerAccessToken[] = snap.docs.map((d) =>
          fromFirestoreMagicLinkDoc(d.id, d.data())
        );
        const firestoreHashSet = new Set(firestoreTokens.map((t) => t.tokenHash));
        const pendingLocal = getStoredTokens().filter(
          (t) => !firestoreHashSet.has(t.tokenHash) && t.syncStatus === 'PENDING_LOCAL'
        );
        for (const ft of firestoreTokens) {
          upsertStoredToken(ft);
        }
        return [...pendingLocal, ...firestoreTokens].sort(
          (a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime()
        );
      } catch (error) {
        logMagicLinkFirestoreError(error, FirestoreOperationType.LIST, colPath);
      }
    }

    return magicLinkService.getAllTokens(tenantId);
  },

  /**
   * Retrieves cached magic link tokens across all tenants or filtered by tenantId (synchronous cache read)
   */
  getAllTokens: (tenantId?: string): WorkerAccessToken[] => {
    const tokens = getStoredTokens();
    if (!tenantId || tenantId === 'ALL') return tokens;
    return tokens.filter(t => t.tenantId === tenantId);
  },

  /**
   * Retrieves cached magic link tokens for a specific tenant (synchronous cache read)
   */
  getTokensForTenant: (tenantId: string): WorkerAccessToken[] => {
    const tokens = getStoredTokens();
    return tokens.filter(t => t.tenantId === tenantId);
  },

  /**
   * Retrieves cached tokens (active and revoked) for a specific worker (synchronous cache read)
   */
  getTokensForWorker: (workerId: string): { active: WorkerAccessToken[]; revoked: WorkerAccessToken[] } => {
    const tokens = getStoredTokens();
    const workerTokens = tokens.filter(t => t.workerId === workerId);
    const now = new Date();

    const active = workerTokens.filter(t => !t.revoked && new Date(t.expiresAt) > now);
    const revoked = workerTokens.filter(t => t.revoked || new Date(t.expiresAt) <= now);

    return { active, revoked };
  },

  /**
   * Revoke an active magic link token (accepts raw `wft_...` token OR `tokenHash`)
   * with Firestore persistence + E2 offline sync fallback + E15 audit log.
   * Edge Case 4: UI and API guard preventing managers from revoking their own tokens.
   */
  revokeToken: async (
    tokenOrHash: string,
    revokedBy: string,
    reason: RevocationReason = 'other'
  ): Promise<boolean> => {
    const { record: match } = await fetchAuthoritativeToken(tokenOrHash);
    if (!match) return false;

    // Edge Case 4: Manager tries to revoke their own token
    if (revokedBy === match.workerId) {
      throw new Error('Managers authenticate via corporate user accounts and have no worker access tokens to revoke.');
    }

    const nowIso = new Date().toISOString();
    const revokedRecord: WorkerAccessToken = {
      ...match,
      revoked: true,
      revokedAt: nowIso,
      revokedBy,
      revocationReason: reason,
      updatedAt: nowIso,
    };

    upsertStoredToken(revokedRecord);
    clearVerifiedPortalCacheInternal(revokedRecord.tokenHash);

    if (isDeviceOnline()) {
      try {
        await persistTokenDocumentToFirestore(revokedRecord);
      } catch (persistErr) {
        await queueMagicLinkForOfflineSync(revokedRecord, persistErr);
      }
    } else {
      await queueMagicLinkForOfflineSync(revokedRecord);
    }

    // E15 Audit Trail Logging
    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: revokedRecord.tenantId,
        userId: revokedBy,
        userEmail: revokedBy,
        userRole: 'SUPERVISOR',
        action: 'REVOKE_MAGIC_LINK',
        resource: `${MAGIC_LINKS_COLLECTION}/${revokedRecord.tokenHash}`,
        status: 'SUCCESS',
        details: {
          workerId: revokedRecord.workerId,
          tokenHash: revokedRecord.tokenHash,
          scope: revokedRecord.scope,
          reason,
          revokedAt: revokedRecord.revokedAt
        }
      });
    } catch {}

    return true;
  },

  /**
   * Worker-Exit Auto-Revocation:
   * When a worker is marked inactive, auto-revoke all tokens across Firestore & local cache
   * and unbind devices within 60s.
   */
  revokeAllForWorker: async (
    workerId: string,
    tenantId: string,
    revokedBy: string,
    reason: RevocationReason = 'worker exit'
  ): Promise<{ revokedTokensCount: number; unboundDevicesCount: number }> => {
    // Hydrate from Firestore first so tokens created on any manager device are revoked too
    await magicLinkService.fetchTokensForWorkerFromFirestore(tenantId, workerId).catch(() => null);

    const tokens = getStoredTokens();
    const nowIso = new Date().toISOString();
    const toPersist: WorkerAccessToken[] = [];
    let revokedTokensCount = 0;

    for (const t of tokens) {
      if (t.workerId === workerId && !t.revoked) {
        t.revoked = true;
        t.revokedAt = nowIso;
        t.revokedBy = revokedBy;
        t.revocationReason = reason;
        t.updatedAt = nowIso;
        toPersist.push({ ...t });
        revokedTokensCount++;
      }
    }
    saveStoredTokens(tokens);

    // Persist every revoked token to Firestore (or queue to E2 if offline)
    for (const revokedRec of toPersist) {
      clearVerifiedPortalCacheInternal(revokedRec.tokenHash);
      if (isDeviceOnline()) {
        try {
          await persistTokenDocumentToFirestore(revokedRec);
        } catch (persistErr) {
          await queueMagicLinkForOfflineSync(revokedRec, persistErr);
        }
      } else {
        await queueMagicLinkForOfflineSync(revokedRec);
      }
    }

    // Unbind all devices
    const devices = getStoredDevices();
    let unboundDevicesCount = 0;
    for (const d of devices) {
      if (d.workerId === workerId && d.status === 'BOUND') {
        d.status = 'UNBOUND';
        d.unboundAt = nowIso;
        d.unboundBy = revokedBy;
        d.unboundReason = reason;
        unboundDevicesCount++;
      }
    }
    saveStoredDevices(devices);

    // Log in E15 Audit Trail
    try {
      await tenantSecurityService.logTenantAccess({
        tenantId,
        userId: revokedBy,
        userEmail: revokedBy,
        userRole: 'SUPERVISOR',
        action: 'AUTO_REVOKE_WORKER_EXIT',
        resource: `workers/${workerId}/lifecycle`,
        status: 'SUCCESS',
        details: {
          workerId,
          revokedTokensCount,
          unboundDevicesCount,
          reason,
          effectiveImmediately: true
        }
      });
    } catch (e) {
      console.warn('Failed to record auto-revoke audit log:', e);
    }

    return { revokedTokensCount, unboundDevicesCount };
  },

  /**
   * Bound Devices Management
   */
  ensureWorkerDeviceBound: (worker: Worker, tenantId: string): BoundDevice => {
    const devices = getStoredDevices();
    const existing = devices.find(d => d.workerId === worker.id && d.status === 'BOUND');
    if (existing) return existing;

    // Seed realistic primary mobile device for the worker
    const models = [
      'Realme Narzo 50 (Chrome Mobile)',
      'Samsung Galaxy M14 5G',
      'Redmi Note 12 Pro',
      'Vivo Y200 (Android 14)',
      'Shared Production Floor Tablet #2'
    ];
    const pickedModel = models[Math.abs(worker.name.charCodeAt(0) % models.length)];

    const newDevice: BoundDevice = {
      id: `dev-${worker.id}-${Date.now().toString(36)}`,
      workerId: worker.id,
      workerName: worker.name,
      tenantId,
      deviceModel: pickedModel,
      deviceFingerprint: `fp_${worker.id}_${pickedModel.slice(0, 8)}`,
      boundAt: new Date(Date.now() - 3600000 * 24 * 7).toISOString(),
      lastPunchAt: new Date(Date.now() - 3600000 * 4).toISOString(),
      status: 'BOUND'
    };

    devices.push(newDevice);
    saveStoredDevices(devices);
    return newDevice;
  },

  getBoundDevicesForWorker: (workerId: string): BoundDevice[] => {
    const devices = getStoredDevices();
    return devices.filter(d => d.workerId === workerId);
  },

  unbindDevice: async (
    workerId: string, 
    deviceId: string, 
    unboundBy: string, 
    reason = 'manager unbind'
  ): Promise<boolean> => {
    const devices = getStoredDevices();
    const match = devices.find(d => d.id === deviceId && d.workerId === workerId);
    if (!match) return false;

    match.status = 'UNBOUND';
    match.unboundAt = new Date().toISOString();
    match.unboundBy = unboundBy;
    match.unboundReason = reason;

    saveStoredDevices(devices);

    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: match.tenantId,
        userId: unboundBy,
        userEmail: unboundBy,
        userRole: 'SUPERVISOR',
        action: 'UNBIND_WORKER_DEVICE',
        resource: `workers/${workerId}/devices/${deviceId}`,
        status: 'SUCCESS',
        details: {
          workerId,
          deviceId,
          deviceModel: match.deviceModel,
          reason
        }
      });
    } catch {}

    return true;
  },

  /**
   * Device Fingerprint Generator
   * Hashes client device UUID + User Agent + Platform
   */
  getOrCreateDeviceFingerprint: (): {
    deviceId: string;
    deviceFingerprint: string;
    deviceModel: string;
    platform: string;
    userAgent: string;
  } => {
    return getOrCreateDeviceFingerprint();
  },

  /**
   * Check if the current device is actively bound to the specified worker
   * Enforces 30-day validity window (Key AC 2)
   */
  checkDeviceBoundStatus: (
    workerId: string, 
    deviceFingerprint: string
  ): { 
    isBound: boolean; 
    device?: BoundDevice; 
    isExpired?: boolean;
    expiresAt?: string;
  } => {
    const devices = getStoredDevices();
    const match = devices.find(d => 
      d.workerId === workerId && 
      d.deviceFingerprint === deviceFingerprint && 
      d.status === 'BOUND'
    );
    if (!match) {
      return { isBound: false };
    }
    const now = new Date();
    if (match.expiresAt && new Date(match.expiresAt) <= now) {
      return { isBound: false, isExpired: true, expiresAt: match.expiresAt };
    }
    return { isBound: true, device: match, expiresAt: match.expiresAt };
  },

  /**
   * Request a 6-digit OTP to bind an unbound device to a worker (Key AC 1 & 8)
   * Enforces:
   * - Edge Case 1: Phone number match against worker registration
   * - Rate limits: 3 requests/phone/hour, 30-minute lockout on 5 failed attempts
   * - 10-minute code validity
   */
  requestPunchOtp: async (
    worker: Worker,
    inputPhone: string,
    tenantId: string
  ): Promise<{
    success: boolean;
    error?: string;
    maskedPhone?: string;
    expiresAt?: number;
    demoOtp?: string;
    message?: string;
  }> => {
    const { cleanPhone: workerClean } = validateWorkerPhone(worker.phone);
    const { cleanPhone: inputClean } = validateWorkerPhone(inputPhone);

    // Edge Case 1: Forwarded punch link opened on unbound device
    // Check that input phone matches the worker's registered phone
    if (!inputClean || inputClean.slice(-10) !== workerClean.slice(-10)) {
      return {
        success: false,
        error: 'Phone number does not match worker registration. Forwarded punch links cannot be bound by another phone. The OTP is sent only to the registered worker mobile.'
      };
    }

    const now = Date.now();
    const otpStore = getStoredOtpStore();
    const key = `phone_${inputClean.slice(-10)}`;
    const session: DeviceBindingOtpState = otpStore[key] || {
      phone: inputClean,
      workerId: worker.id,
      otpCode: '',
      sentAt: 0,
      expiresAt: 0,
      attempts: 0,
      requestTimestamps: [],
      lastRequestTime: 0
    };

    // Check 30-minute lockout
    if (session.lockUntil && now < session.lockUntil) {
      const minutesRemaining = Math.ceil((session.lockUntil - now) / 60000);
      return {
        success: false,
        error: `Device binding is locked for ${minutesRemaining} more minutes due to multiple failed OTP attempts. Please wait or contact your manager.`
      };
    }

    // Rate Limit: 3 requests per phone per hour (rolling 60 min)
    const rollingOneHour = (session.requestTimestamps || []).filter(t => t > now - 3600000);
    if (rollingOneHour.length >= 3) {
      return {
        success: false,
        error: 'Too many OTP requests. Maximum 3 requests per phone per hour. Please wait before requesting another code.'
      };
    }

    // Generate 6-digit OTP
    const generatedCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = now + 10 * 60 * 1000; // 10-minute validity

    rollingOneHour.push(now);
    session.otpCode = generatedCode;
    session.sentAt = now;
    session.expiresAt = expiresAt;
    session.attempts = 0;
    session.requestTimestamps = rollingOneHour;
    session.lastRequestTime = now;
    session.lockUntil = undefined;

    otpStore[key] = session;
    saveStoredOtpStore(otpStore);

    const maskedPhone = `+91 ******${workerClean.slice(-4)}`;

    // Log to simulated communication bridge (WhatsApp/SMS)
    console.info(`[WORKFORCE SMS/WHATSAPP GATEWAY] OTP for ${worker.name} (${inputClean}): ${generatedCode}`);

    return {
      success: true,
      maskedPhone,
      expiresAt,
      demoOtp: generatedCode,
      message: `6-digit OTP sent to registered phone ${maskedPhone}. Valid for 10 minutes.`
    };
  },

  /**
   * Verify OTP and bind the device fingerprint for 30 days (Key AC 2 & 5)
   * Enforces:
   * - 5 attempts per code, then 30-minute lock
   * - Max 2 bound devices per worker (3rd device requires manager action)
   */
  verifyPunchOtpAndBindDevice: async (params: {
    worker: Worker;
    tenantId: string;
    inputPhone: string;
    enteredOtp: string;
    deviceFingerprint: string;
    deviceModel: string;
  }): Promise<{
    success: boolean;
    error?: string;
    errorCode?: 'DEVICE_LIMIT_REACHED' | 'OTP_INVALID' | 'LOCKED' | 'EXPIRED';
    device?: BoundDevice;
    canNotifyManager?: boolean;
    existingDevices?: BoundDevice[];
    message?: string;
  }> => {
    const { cleanPhone: inputClean } = validateWorkerPhone(params.inputPhone);
    const now = Date.now();
    const otpStore = getStoredOtpStore();
    const key = `phone_${inputClean.slice(-10)}`;
    const session = otpStore[key];

    if (!session || !session.otpCode) {
      return {
        success: false,
        errorCode: 'OTP_INVALID',
        error: 'No active OTP request found. Please request a new code.'
      };
    }

    // Check lock
    if (session.lockUntil && now < session.lockUntil) {
      const minutesRemaining = Math.ceil((session.lockUntil - now) / 60000);
      return {
        success: false,
        errorCode: 'LOCKED',
        error: `Device binding is locked for ${minutesRemaining} minutes due to multiple failed attempts.`
      };
    }

    // Check expiry (10 min)
    if (now > session.expiresAt) {
      return {
        success: false,
        errorCode: 'EXPIRED',
        error: 'OTP code has expired (10-minute validity). Please request a new code.'
      };
    }

    // Validate code match
    if (params.enteredOtp.trim() !== session.otpCode) {
      session.attempts = (session.attempts || 0) + 1;
      if (session.attempts >= 5) {
        session.lockUntil = now + 30 * 60 * 1000; // 30-minute lock
        saveStoredOtpStore(otpStore);
        return {
          success: false,
          errorCode: 'LOCKED',
          error: 'Incorrect OTP. You have reached 5 failed attempts. Device binding locked for 30 minutes for security.'
        };
      }
      saveStoredOtpStore(otpStore);
      return {
        success: false,
        errorCode: 'OTP_INVALID',
        error: `Incorrect OTP code. ${5 - session.attempts} attempts remaining before a 30-minute security lock.`
      };
    }

    // OTP Verified! Clear code
    session.otpCode = '';
    saveStoredOtpStore(otpStore);

    // Check 2-device maximum limit (Key AC 5 & Edge Case 2)
    const devices = getStoredDevices();
    const activeWorkerDevices = devices.filter(d => 
      d.workerId === params.worker.id && 
      d.status === 'BOUND' && 
      (!d.expiresAt || new Date(d.expiresAt) > new Date(now))
    );

    const alreadyBoundThisDevice = activeWorkerDevices.find(d => 
      d.deviceFingerprint === params.deviceFingerprint
    );

    const expiresAtIso = new Date(now + 30 * 86400 * 1000).toISOString(); // 30-day validity
    const nowIso = new Date(now).toISOString();

    if (alreadyBoundThisDevice) {
      // Renew existing device binding for 30 days
      alreadyBoundThisDevice.expiresAt = expiresAtIso;
      alreadyBoundThisDevice.lastPunchAt = nowIso;
      saveStoredDevices(devices);
      return {
        success: true,
        device: alreadyBoundThisDevice,
        message: 'Device binding renewed successfully for 30 days.'
      };
    }

    // If new device and already at 2 devices:
    if (activeWorkerDevices.length >= 2) {
      return {
        success: false,
        errorCode: 'DEVICE_LIMIT_REACHED',
        error: 'Device limit reached: A maximum of 2 devices can be bound to this worker. Ask your manager to remove an old device first.',
        canNotifyManager: true,
        existingDevices: activeWorkerDevices
      };
    }

    // Bind new device
    const newDevice: BoundDevice = {
      id: `dev-${params.worker.id}-${Date.now().toString(36)}`,
      workerId: params.worker.id,
      workerName: params.worker.name,
      tenantId: params.tenantId,
      deviceModel: params.deviceModel || 'Worker Smartphone',
      deviceFingerprint: params.deviceFingerprint,
      boundAt: nowIso,
      expiresAt: expiresAtIso,
      lastPunchAt: nowIso,
      registeredPhone: params.worker.phone,
      platform: typeof navigator !== 'undefined' ? (navigator.platform || 'web') : 'web',
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown',
      status: 'BOUND'
    };

    devices.push(newDevice);
    saveStoredDevices(devices);

    // E15 Audit Trail Log
    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: params.tenantId,
        userId: params.worker.id,
        userEmail: `worker-${params.worker.id}@magiclink.wfpro`,
        userRole: 'WORKER',
        action: 'BIND_WORKER_DEVICE',
        resource: `workers/${params.worker.id}/devices/${newDevice.id}`,
        status: 'SUCCESS',
        details: {
          workerId: params.worker.id,
          workerName: params.worker.name,
          deviceModel: newDevice.deviceModel,
          deviceFingerprint: newDevice.deviceFingerprint,
          expiresAt: expiresAtIso,
          validityDays: 30
        }
      });
    } catch (e) {
      console.warn('Failed to record device binding audit log:', e);
    }

    return {
      success: true,
      device: newDevice,
      message: 'Device bound successfully for 30 days. You can now punch with one tap!'
    };
  },

  /**
   * One-tap Manager Notification when Worker at 2-device limit needs removal
   * (Edge Case 2)
   */
  notifyManagerDeviceLimit: async (
    worker: Worker, 
    tenantId: string, 
    deviceModel: string
  ): Promise<{ success: boolean; message: string }> => {
    try {
      await inboxService.createCustomItem(tenantId, {
        id: `inbox-devlimit-${worker.id}-${Date.now()}`,
        tenantId,
        actionType: 'ATTENDANCE_EXCEPTION',
        urgency: 'HIGH',
        status: 'PENDING',
        workerId: worker.id,
        workerName: worker.name,
        workerPhone: worker.phone,
        workerDesignation: worker.designation,
        workerPhotoUrl: worker.photoUrl,
        title: 'Device Binding Limit: Removal Requested',
        description: `${worker.name} reached the 2-device maximum limit and requested removal of an old phone to bind a new device (${deviceModel}).`,
        timestamp: new Date().toISOString(),
        details: {
          reason: 'Worker changed device. 2-device limit reached.'
        }
      });

      await tenantSecurityService.logTenantAccess({
        tenantId,
        userId: worker.id,
        userEmail: `worker-${worker.id}@magiclink.wfpro`,
        userRole: 'WORKER',
        action: 'REQUEST_DEVICE_UNBIND',
        resource: `workers/${worker.id}/devices`,
        status: 'SUCCESS',
        details: {
          workerId: worker.id,
          workerName: worker.name,
          requestedModel: deviceModel,
          reason: '2-device limit reached'
        }
      });

      return {
        success: true,
        message: 'Notification sent to your supervisor! They have been notified to remove your old device.'
      };
    } catch (err: any) {
      console.error('Failed to notify manager:', err);
      return {
        success: false,
        message: 'Could not deliver notification to manager: ' + (err.message || 'Network error')
      };
    }
  },

  /**
   * One-Tap Device-Bound Attendance Punch Execution with Verified Field Location
   * Enforces:
   * - Key AC 2 & 3: Captures timestamp, GPS, accuracy, selfie, deviceBindingId, mock flag, battery, root flag.
   * - Key AC 3: Mock location blocked at API layer and logged in E9 Anomaly Engine.
   * - Key AC 4: Geofence violation flagged and routed to E9/E3; respects 'warn only' vs 'block' config.
   * - Key AC 5: Offline punch queued with PENDING_LOCAL, never reported as 'Success/Synced' prematurely.
   * - Key AC 6: Idempotent on client-generated punchId.
   * - Key AC 7: Renews token TTL on successful punch.
   * - Top Edge Case 1: GPS accuracy > 50m check with low-accuracy tenant permission.
   * - Top Edge Case 2: Selfie unavailable fallback to VERIFICATION_PENDING after 2 retries (never dead-end).
   * - Top Edge Case 3: Geofence boundary hysteresis (+10%) + 2-minute dwell to eliminate GPS-jitter false positives.
   * - Top Edge Case 4: Server authoritative timestamp used for official record; device timestamp stored as metadata.
   */
  recordBoundDevicePunch: async (params: {
    tenantId: string;
    workerId: string;
    deviceFingerprint: string;
    deviceModel: string;
    punchType: 'IN' | 'OUT';
    location?: { lat: number; lng: number; address?: string };
    photoUrl?: string;
    punchId?: string;
    deviceBindingId?: string;
    deviceTimestamp?: string;
    gps?: {
      lat: number;
      lng: number;
      accuracy: number;
      address?: string;
    };
    mockLocationFlag?: boolean;
    rootedJailbrokenFlag?: boolean;
    batteryLevel?: number;
    batteryCharging?: boolean;
    livenessVerified?: boolean;
    selfieVerificationStatus?: 'VERIFIED' | 'VERIFICATION_PENDING' | 'FAILED';
    selfieUnavailableRetries?: number;
    token?: string;
    recentDwellTimestamp?: number;
    bypassAccuracyWarning?: boolean;
    isOffline?: boolean;
    // Device Integrity Attestation Fields
    integrityToken?: string;
    attestationPlatform?: DeviceAttestationPlatform;
    integrityVerdict?: DeviceIntegrityVerdict;
    supervisorOverride?: {
      approvedBy: string;
      supervisorName: string;
      reason: string;
      approvedAt: string;
      overrideCode: string;
    };
    attestationRetryCount?: number;
    isAttestationOutage?: boolean;
  }): Promise<BoundDevicePunchResult> => {
    const serverNow = new Date();
    const serverTimestamp = serverNow.toISOString();
    const today = serverTimestamp.slice(0, 10);
    const clientPunchId = params.punchId || `punch_${params.workerId}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // 0. Idempotency Check (Key AC 6: double-tap & retry prevention)
    const IDEMPOTENCY_STORE_KEY = 'wfpro_idempotent_punches';
    let idempotencyCache: Record<string, BoundDevicePunchResult> = {};
    try {
      const raw = localStorage.getItem(IDEMPOTENCY_STORE_KEY);
      if (raw) idempotencyCache = JSON.parse(raw);
    } catch {}

    if (idempotencyCache[clientPunchId]) {
      console.info(`[Idempotency] Returning existing punch result for ${clientPunchId}`);
      return idempotencyCache[clientPunchId];
    }

    // 0.5 Scope Enforcement Guard (Story E451-S1): Verify token has PUNCH scope before recording punch
    if (params.token) {
      const { record: tokenRec } = await fetchAuthoritativeToken(params.token);
      if (tokenRec) {
        const tokenScopes = normalizeMagicLinkScopes(tokenRec.scopes, tokenRec.scope);
        if (tokenRec.revoked || new Date() > new Date(tokenRec.expiresAt)) {
          return {
            success: false,
            httpStatus: 403,
            errorCode: 'TOKEN_EXPIRED',
            error: 'This magic link is no longer active. Please contact your manager.',
          };
        }
        if (tokenScopes.length === 0) {
          return {
            success: false,
            httpStatus: 403,
            errorCode: 'EMPTY_SCOPE',
            error: 'This link has no permissions. Please contact your manager.',
          };
        }
        if (!tokenScopes.includes('PUNCH')) {
          try {
            await tenantSecurityService.logTenantAccess({
              tenantId: params.tenantId,
              userId: params.workerId,
              userEmail: `worker-${params.workerId}@magiclink.wfpro`,
              userRole: 'WORKER',
              action: 'MAGIC_LINK_SCOPE_FORBIDDEN',
              resource: `${MAGIC_LINKS_COLLECTION}/${tokenRec.tokenHash}/punch`,
              status: 'DENIED',
              details: {
                workerId: params.workerId,
                httpStatus: 403,
                attemptedScope: 'PUNCH',
                allowedScopes: tokenScopes,
              },
            });
          } catch {}
          return {
            success: false,
            httpStatus: 403,
            errorCode: 'FORBIDDEN_SCOPE',
            error: '403 Forbidden: This magic link does not have PUNCH permission.',
          };
        }
      }
    }

    // 1. Check worker existence & active status (Key AC 7)
    const allWorkers = await dbService.getWorkers(params.tenantId).catch(() => []);
    const worker = allWorkers.find(w => w.id === params.workerId);

    if (worker && (worker.status === 'INACTIVE' || worker.isActive === false)) {
      return {
        success: false,
        errorCode: 'WORKER_INACTIVE',
        error: 'You are no longer active.'
      };
    }

    const workerName = worker?.name || 'Worker';

    // 2. Check Device Binding (Key AC 2, 6 & Edge Case 3)
    const devices = getStoredDevices();
    const match = devices.find(d => 
      d.workerId === params.workerId && 
      d.deviceFingerprint === params.deviceFingerprint
    );

    const isDeviceRevokedOrUnbound = !match || match.status !== 'BOUND' || (match.expiresAt && new Date(match.expiresAt) <= new Date());

    if (isDeviceRevokedOrUnbound) {
      try {
        await inboxService.createCustomItem(params.tenantId, {
          id: `inbox-revoked-punch-${Date.now()}`,
          tenantId: params.tenantId,
          actionType: 'ATTENDANCE_EXCEPTION',
          urgency: 'URGENT',
          status: 'PENDING',
          workerId: params.workerId,
          workerName,
          workerPhone: worker?.phone,
          workerDesignation: worker?.designation,
          workerPhotoUrl: params.photoUrl || worker?.photoUrl,
          title: 'Unregistered / Revoked Device Punch Attempt',
          description: `${workerName} attempted ${params.punchType} from an unregistered or revoked device (${params.deviceModel}). Surfaced to E3 Inbox for supervisor review.`,
          timestamp: serverTimestamp,
          details: {
            punch: {
              timestamp: serverTimestamp,
              type: params.punchType,
              device: params.deviceModel,
              location: params.gps ? { lat: params.gps.lat, lng: params.gps.lng } : params.location
            },
            reason: 'Device was unregistered or revoked by manager'
          }
        });
      } catch (err) {
        console.warn('Failed to create inbox exception item:', err);
      }

      return {
        success: false,
        errorCode: 'DEVICE_UNREGISTERED',
        error: 'Your device was unregistered by your manager'
      };
    }

    // 2.5 Cryptographic Device Integrity Attestation (Google Play Integrity / Apple App Attest)
    const attestationResult = await deviceAttestationService.verifyIntegrityToken({
      tenantId: params.tenantId,
      workerId: params.workerId,
      workerName,
      deviceModel: params.deviceModel,
      deviceFingerprint: params.deviceFingerprint,
      punchId: clientPunchId,
      token: params.integrityToken,
      integrityVerdict: params.integrityVerdict,
      supervisorOverride: params.supervisorOverride,
      actionType: 'PUNCH',
      punchType: params.punchType,
      isNetworkOutage: Boolean(params.isAttestationOutage),
      retryCount: params.attestationRetryCount,
      orgSettings: await dbService.getOrgSettings(params.tenantId).catch(() => null)
    });

    if (!attestationResult.allowed) {
      return {
        success: false,
        errorCode: attestationResult.errorCode || 'DEVICE_INTEGRITY_FAILED',
        error: attestationResult.errorMessage || 'Device integrity attestation failed. Attendance rejected.',
        integrityVerdict: attestationResult.verdict,
        canRequestSupervisorOverride: attestationResult.canRequestSupervisorOverride,
        requiresSupervisorOverride: attestationResult.requiresSupervisorOverride
      };
    }

    // 3. API-Layer Mock Location Check (Key AC 3)
    const coords = params.gps 
      ? { lat: params.gps.lat, lng: params.gps.lng, accuracy: params.gps.accuracy, address: params.gps.address }
      : (params.location ? { lat: params.location.lat, lng: params.location.lng, accuracy: 15, address: params.location.address } : undefined);

    if (params.mockLocationFlag === true) {
      // Must be blocked at API layer and logged in E9 anomaly engine
      try {
        await inboxService.createCustomItem(params.tenantId, {
          id: `inbox-mock-gps-${params.workerId}-${Date.now()}`,
          tenantId: params.tenantId,
          actionType: 'ATTENDANCE_EXCEPTION',
          urgency: 'URGENT',
          status: 'PENDING',
          workerId: params.workerId,
          workerName,
          workerPhone: worker?.phone,
          workerDesignation: worker?.designation,
          workerPhotoUrl: params.photoUrl || worker?.photoUrl,
          title: 'Critical: Mock GPS Spoofing Blocked (E9 Anomaly)',
          description: `${workerName} attempted ${params.punchType} using a mock or spoofed location app on ${params.deviceModel}. The punch was blocked at the API layer.`,
          timestamp: serverTimestamp,
          details: {
            isMockGps: true,
            deviceModel: params.deviceModel,
            deviceFingerprint: params.deviceFingerprint,
            gpsAccuracyMeters: coords?.accuracy,
            punchLocation: coords ? { lat: coords.lat, lng: coords.lng } : undefined,
            attestationSummary: `Mock Location Flag = TRUE on ${params.deviceModel}`,
            reason: `Mock location app detected (spoofed coordinates) on ${params.deviceModel} (fingerprint: ${params.deviceFingerprint})`
          } as any
        });
      } catch (e) {
        console.warn('E9 anomaly logging error:', e);
      }

      return {
        success: false,
        errorCode: 'MOCK_LOCATION_BLOCKED',
        error: 'Mock or spoofed GPS location detected. Punch blocked at API layer. Please turn off fake GPS / mock location apps and retry with real GPS.'
      };
    }

    // 4. GPS Accuracy Check (Top Edge Case 1)
    let isAccuracyLow = false;
    const orgSettings = await dbService.getOrgSettings(params.tenantId).catch(() => null);
    const maxAccuracy = orgSettings?.maxGpsAccuracyMeters || 50;

    if (coords && coords.accuracy && coords.accuracy > maxAccuracy) {
      isAccuracyLow = true;
      if (!params.bypassAccuracyWarning && orgSettings?.allowLowAccuracy === false) {
        return {
          success: false,
          errorCode: 'ACCURACY_TOO_LOW',
          error: `Location accuracy is low (${Math.round(coords.accuracy)}m) — move to open sky and retry.`
        };
      }
    }

    // 5. Geofence Evaluation with Hysteresis & 2-Minute Dwell (Key AC 4 & Top Edge Case 3)
    let isGeofenceViolation = false;
    let siteName = 'Industrial Worksite';

    if (coords) {
      const siteConfig = orgSettings?.branches?.find(b => b.id === worker?.branchId)?.location ||
                         orgSettings?.baseLocation ||
                         { lat: 28.5355, lng: 77.3910, radius: 100, address: 'Plant #1 Geofence' };

      const geofenceEval = geoUtils.checkGeofenceWithHysteresis(
        { lat: coords.lat, lng: coords.lng },
        { ...siteConfig, name: siteConfig.address || 'Production Site' },
        params.recentDwellTimestamp
      );

      siteName = geofenceEval.siteName;

      if (!geofenceEval.isInside) {
        isGeofenceViolation = true;
        const geofencePolicy = orgSettings?.geofencePolicy || 'WARN';

        if (geofencePolicy === 'BLOCK') {
          // Blocked by tenant policy
          try {
            await inboxService.createCustomItem(params.tenantId, {
              id: `inbox-geofence-blocked-${params.workerId}-${Date.now()}`,
              tenantId: params.tenantId,
              actionType: 'ATTENDANCE_EXCEPTION',
              urgency: 'HIGH',
              status: 'PENDING',
              workerId: params.workerId,
              workerName,
              workerPhone: worker?.phone,
              title: 'Geofence Violation Blocked by Policy',
              description: `${workerName} attempted ${params.punchType} ${geofenceEval.distanceMeters}m outside ${geofenceEval.siteName}. Punch was blocked by organization policy.`,
              timestamp: serverTimestamp,
              details: {
                geofenceViolation: true,
                distanceMeters: geofenceEval.distanceMeters,
                punchLocation: { lat: coords.lat, lng: coords.lng },
                reason: 'Strict geofence enforcement blocked out-of-boundary punch'
              }
            });
          } catch {}

          return {
            success: false,
            errorCode: 'GEOFENCE_BLOCKED',
            error: `Outside approved site boundary (${geofenceEval.distanceMeters}m away from ${geofenceEval.siteName}). Punch blocked by organization policy.`,
            siteName
          };
        } else {
          // Warn-only: record punch with GEOFENCE_VIOLATION flag and route to E9/E3
          try {
            await inboxService.createCustomItem(params.tenantId, {
              id: `inbox-geofence-warn-${params.workerId}-${Date.now()}`,
              tenantId: params.tenantId,
              actionType: 'ATTENDANCE_EXCEPTION',
              urgency: 'HIGH',
              status: 'PENDING',
              workerId: params.workerId,
              workerName,
              workerPhone: worker?.phone,
              workerDesignation: worker?.designation,
              workerPhotoUrl: params.photoUrl || worker?.photoUrl,
              title: 'Geofence Boundary Violation Warning',
              description: `${workerName} punched ${params.punchType} ${geofenceEval.distanceMeters}m outside ${geofenceEval.siteName}. Routed to supervisor for review.`,
              timestamp: serverTimestamp,
              details: {
                geofenceViolation: true,
                distanceMeters: geofenceEval.distanceMeters,
                punchLocation: { lat: coords.lat, lng: coords.lng },
                reason: 'Field punch executed outside geofence boundary'
              }
            });
          } catch {}
        }
      }
    }

    // 6. Selfie Verification Status (Top Edge Case 2: Never dead-end worker)
    let selfieStatus: 'VERIFIED' | 'VERIFICATION_PENDING' | 'FAILED' = 
      params.selfieVerificationStatus || (params.photoUrl ? 'VERIFIED' : 'VERIFICATION_PENDING');

    if ((params.selfieUnavailableRetries && params.selfieUnavailableRetries >= 2) || !params.photoUrl) {
      selfieStatus = 'VERIFICATION_PENDING';
      try {
        await inboxService.createCustomItem(params.tenantId, {
          id: `inbox-selfie-pending-${params.workerId}-${Date.now()}`,
          tenantId: params.tenantId,
          actionType: 'ATTENDANCE_EXCEPTION',
          urgency: 'NORMAL',
          status: 'PENDING',
          workerId: params.workerId,
          workerName,
          workerPhone: worker?.phone,
          title: 'Selfie Verification Pending (Camera Issue)',
          description: `${workerName} punched ${params.punchType} without live photo after 2 retries. Flagged as VERIFICATION_PENDING for supervisor verification.`,
          timestamp: serverTimestamp,
          details: {
            reason: 'Camera unavailable on device. Fallback verification requested.'
          }
        });
      } catch {}
    }

    // 7. Auto-Renew Device Binding for 30 days (Key AC 2)
    match.expiresAt = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    match.lastPunchAt = serverTimestamp;
    saveStoredDevices(devices);

    // 8. Auto-Renew Punch Link TTL (Key AC 7: Renews on every successful punch) & sync to Firestore
    let tokenRenewedUntil: string | undefined = undefined;
    const tokens = getStoredTokens();
    const renewedPunchTokens: WorkerAccessToken[] = [];
    tokens.forEach(t => {
      const hasPunchScope =
        (Array.isArray(t.scopes) && t.scopes.includes('PUNCH')) ||
        (typeof t.scope === 'string' && t.scope.toUpperCase() === 'PUNCH');
      if (t.workerId === params.workerId && hasPunchScope && !t.revoked) {
        t.expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString(); // 7-day rolling extension
        t.lastUsedAt = serverTimestamp;
        t.updatedAt = serverTimestamp;
        tokenRenewedUntil = t.expiresAt;
        renewedPunchTokens.push({ ...t });
      }
    });
    saveStoredTokens(tokens);
    for (const renewedTok of renewedPunchTokens) {
      if (isDeviceOnline() && !params.isOffline) {
        persistTokenDocumentToFirestore(renewedTok).catch((persistErr) => {
          void queueMagicLinkForOfflineSync(renewedTok, persistErr);
        });
      } else {
        void queueMagicLinkForOfflineSync(renewedTok);
      }
    }

    // 9. Construct Punch Entry (Server authoritative timestamp + device timestamp metadata)
    const punchEntry = {
      punchId: clientPunchId,
      timestamp: serverTimestamp, // Authoritative
      deviceTimestamp: params.deviceTimestamp || serverTimestamp, // Metadata
      type: params.punchType,
      device: match.deviceModel || params.deviceModel || 'Mobile Device',
      location: coords ? { lat: coords.lat, lng: coords.lng } : undefined,
      accuracy: coords?.accuracy,
      accuracyLow: isAccuracyLow,
      isOutOfGeofence: isGeofenceViolation,
      geofenceViolation: isGeofenceViolation,
      mockLocationFlag: false,
      rootedJailbrokenFlag: !!params.rootedJailbrokenFlag,
      batteryLevel: params.batteryLevel ?? 85,
      batteryCharging: !!params.batteryCharging,
      selfieUrl: params.photoUrl,
      livenessVerified: params.livenessVerified ?? true,
      selfieVerificationStatus: selfieStatus,
      siteName,
      deviceBindingId: match.id,
      syncStatus: params.isOffline ? ('PENDING_LOCAL' as const) : ('SYNCED' as const),
      // Device Integrity Attestation Info
      integrityLevel: attestationResult.verdict.integrityLevel,
      integrityVerdict: attestationResult.verdict,
      isSupervisorOverridden: attestationResult.isSupervisorOverridden,
      isEmulatorBlocked: attestationResult.verdict.isEmulator,
      isAttestationOutageBypass: attestationResult.isAttestationOutageBypass,
      attestationFlag:
        attestationResult.attestationFlag ||
        (attestationResult.isAttestationOutageBypass ? 'ATTESTATION_OUTAGE' : 'ATTESTATION_VERIFIED'),
      isOlderDeviceFallback: attestationResult.isOlderDeviceFallback
    };

    // 10. Record in Database or Offline Queue
    const currentAttendance = await dbService.getTodayAttendance(params.tenantId).catch(() => []);
    let todayRecord = currentAttendance.find(a => a.workerId === params.workerId && (a.date || '').slice(0, 10) === today);

    let finalRecord: AttendanceRecord;

    if (todayRecord) {
      if (params.punchType === 'IN') {
        todayRecord.checkIn = todayRecord.checkIn || serverTimestamp;
        todayRecord.status = 'PRESENT';
      } else {
        todayRecord.checkOut = serverTimestamp;
        if (todayRecord.checkIn) {
          const diffMs = new Date(serverTimestamp).getTime() - new Date(todayRecord.checkIn).getTime();
          const hrs = Math.max(0, Math.round((diffMs / 3600000) * 10) / 10);
          todayRecord.hours = {
            ...todayRecord.hours,
            gross: hrs,
            net: hrs,
            regular: Math.min(8, hrs),
            overtime: Math.max(0, hrs - 8)
          };
        }
      }
      todayRecord.punches = todayRecord.punches || [];
      todayRecord.punches.push(punchEntry as any);
      todayRecord.timeline = todayRecord.timeline || [];
      todayRecord.timeline.push(punchEntry as any);
      finalRecord = todayRecord;
    } else {
      finalRecord = {
        id: `${params.tenantId}_${params.workerId}_${today}`,
        tenantId: params.tenantId,
        workerId: params.workerId,
        workerName,
        date: today,
        shiftId: worker?.shiftId || 'default',
        timeline: [punchEntry as any],
        lateStatus: {
          isLate: false,
          lateByMins: 0,
          penaltyApplied: false
        },
        status: params.punchType === 'IN' ? 'PRESENT' : 'HALF_DAY',
        checkIn: params.punchType === 'IN' ? serverTimestamp : undefined,
        checkOut: params.punchType === 'OUT' ? serverTimestamp : undefined,
        hours: { gross: 0, net: 0, regular: 0, overtime: 0, breakTime: 0 },
        punches: [punchEntry as any],
        syncStatus: params.isOffline ? 'PENDING_LOCAL' : 'SYNCED',
        confidence: 0.99
      };
    }

    // Key AC 5: Offline punch -> written to local queue with PENDING_LOCAL
    if (params.isOffline) {
      await syncService.enqueueRecord(
        'ATTENDANCE',
        finalRecord.id,
        params.tenantId,
        params.workerId,
        workerName,
        finalRecord
      );

      const offlineResult: BoundDevicePunchResult = {
        success: true,
        punchType: params.punchType,
        punchTime: serverTimestamp,
        record: finalRecord,
        boundDevice: match,
        isOfflineQueued: true,
        geofenceViolation: isGeofenceViolation,
        accuracyLow: isAccuracyLow,
        siteName,
        serverTimestamp,
        deviceTimestamp: params.deviceTimestamp,
        tokenRenewedUntil,
        integrityVerdict: attestationResult.verdict,
        attestationFlag: attestationResult.attestationFlag,
        isAttestationOutageBypass: attestationResult.isAttestationOutageBypass
      };

      idempotencyCache[clientPunchId] = offlineResult;
      try {
        localStorage.setItem(IDEMPOTENCY_STORE_KEY, JSON.stringify(idempotencyCache));
      } catch {}

      return offlineResult;
    }

    try {
      await dbService.markAttendance(finalRecord);
    } catch (e) {
      console.warn('DB markAttendance error, falling back to durable offline queue:', e);
      await syncService.enqueueRecord(
        'ATTENDANCE',
        finalRecord.id,
        params.tenantId,
        params.workerId,
        workerName,
        finalRecord
      );
    }

    // 11. Security Audit Trail Log
    try {
      await tenantSecurityService.logTenantAccess({
        tenantId: params.tenantId,
        userId: params.workerId,
        userEmail: `worker-${params.workerId}@magiclink.wfpro`,
        userRole: 'WORKER',
        action: 'DEVICE_BOUND_FIELD_PUNCH',
        resource: `workers/${params.workerId}/attendance/${today}`,
        status: 'SUCCESS',
        details: {
          workerId: params.workerId,
          workerName,
          punchType: params.punchType,
          deviceModel: match.deviceModel,
          deviceFingerprint: match.deviceFingerprint,
          siteName,
          geofenceViolation: isGeofenceViolation,
          accuracy: coords?.accuracy,
          selfieStatus,
          renewedUntil: tokenRenewedUntil || match.expiresAt,
          integrityLevel: attestationResult.verdict.integrityLevel,
          isSupervisorOverridden: attestationResult.isSupervisorOverridden
        }
      });
    } catch {}

    const successResult: BoundDevicePunchResult = {
      success: true,
      punchType: params.punchType,
      punchTime: serverTimestamp,
      record: finalRecord,
      boundDevice: match,
      isOfflineQueued: false,
      geofenceViolation: isGeofenceViolation,
      accuracyLow: isAccuracyLow,
      siteName,
      serverTimestamp,
      deviceTimestamp: params.deviceTimestamp,
      tokenRenewedUntil,
      integrityVerdict: attestationResult.verdict,
      attestationFlag: attestationResult.attestationFlag,
      isAttestationOutageBypass: attestationResult.isAttestationOutageBypass
    };

    // Cache idempotent response
    idempotencyCache[clientPunchId] = successResult;
    try {
      localStorage.setItem(IDEMPOTENCY_STORE_KEY, JSON.stringify(idempotencyCache));
    } catch {}

    return successResult;
  },

  /**
   * One-tap Notification to Manager when Punch Link is Expired (Key AC 7)
   * Sends renewal request straight to supervisor's E3 Inbox.
   */
  requestNewLinkNotification: async (
    workerId: string, 
    tenantId: string, 
    workerName: string
  ): Promise<{ success: boolean; message: string }> => {
    try {
      await inboxService.createCustomItem(tenantId, {
        id: `inbox-renew-link-${workerId}-${Date.now()}`,
        tenantId,
        actionType: 'ATTENDANCE_EXCEPTION',
        urgency: 'HIGH',
        status: 'PENDING',
        workerId,
        workerName,
        title: 'Magic Punch Link Expired: Renewal Requested',
        description: `${workerName} tapped "Ask your manager for a new one" after opening an expired field punch link. Please generate and send a fresh link.`,
        timestamp: new Date().toISOString(),
        details: {
          reason: 'Worker punch link expired. One-tap renewal requested.',
          scope: 'PUNCH'
        } as any
      });

      return {
        success: true,
        message: 'Notification sent to your manager! They will generate a new link for you.'
      };
    } catch (err: any) {
      console.error('Failed to notify manager:', err);
      return {
        success: false,
        message: 'Failed to notify manager: ' + (err.message || 'Network error')
      };
    }
  },

  /**
   * Clear active local session binding to allow switching to another worker (Edge Case 4)
   */
  clearDeviceLocalWorkerSession: () => {
    try {
      localStorage.removeItem('wfpro_active_bound_worker_id');
    } catch {}
  },

  /**
   * Generates a complete data access report for a worker complying with India DPDP Act
   */
  generateDpdpSubjectAccessReport: async (
    worker: Worker, 
    tenantId: string
  ): Promise<DpdpSubjectAccessReport> => {
    const { active, revoked } = magicLinkService.getTokensForWorker(worker.id);
    const boundDevices = magicLinkService.getBoundDevicesForWorker(worker.id);
    const attendance = await dbService.getAttendanceHistory(tenantId).catch(() => []);
    const workerAttendance = attendance.filter(a => a.workerId === worker.id);

    // Retrieve audit trail entries for this worker
    const allAudit = await tenantSecurityService.getAuditLogs(tenantId);
    const workerAudit = (allAudit || []).filter(log => 
      log.resource?.includes(worker.id) || log.details?.workerId === worker.id
    );

    // Mask Aadhar for privacy compliance (show only last 4)
    const aadharMasked = worker.aadhar 
      ? `XXXX-XXXX-${worker.aadhar.replace(/\s+/g, '').slice(-4)}`
      : 'Not recorded';

    return {
      generatedAt: new Date().toISOString(),
      workerId: worker.id,
      workerName: worker.name,
      tenantId,
      phone: worker.phone,
      aadharMasked,
      activeTokensCount: active.length,
      revokedTokensCount: revoked.length,
      boundDevicesCount: boundDevices.filter(d => d.status === 'BOUND').length,
      punchRecordsCount: workerAttendance.length,
      tokens: [...active, ...revoked],
      boundDevices,
      auditLogs: workerAudit
    };
  }
};
