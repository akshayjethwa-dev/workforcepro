// src/services/syncService.ts
import {
  collection,
  doc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { conflictService } from './conflictService';
import { inboxService } from './inboxService';
import { dbService } from './db';
import {
  SyncStatus,
  OfflineQueueItem,
  StorageHealth,
  AttendanceRecord,
  SyncFailureRecord,
  CanonicalRole,
  UserProfile,
} from '../types/index';

const DB_NAME = 'WorkforceOfflineDB_v2';
const QUEUE_STORE = 'offlineQueue';
const DB_VERSION = 2;

const SYNC_FAILURES_COLLECTION = 'syncFailures';
const LOCAL_DLQ_STORAGE_KEY = 'workforce_sync_failures_dlq_v1';
const STALE_PURGE_NOTICE_KEY = 'workforce_stale_sync_purge_notified_v1';
const MAX_LOCAL_DLQ_ENTRIES = 100;
const FIRESTORE_CHECK_TIMEOUT_MS = 5000;

/** Configurable threshold in milliseconds for marking an unsynced punch as stale (default 4 hours) */
export const SYNC_STALE_THRESHOLD_MS = 4 * 60 * 60 * 1000;

/** Maximum age in milliseconds before an unsynced queue item is discarded on startup/login (24 hours) */
export const SYNC_MAX_QUEUE_AGE_MS = 24 * 60 * 60 * 1000;

/** Exponential backoff configuration for temporary sync failures (e.g. unavailable, deadline-exceeded) */
const BASE_RETRY_BACKOFF_MS = 2000;
const MAX_RETRY_BACKOFF_MS = 30 * 60 * 1000;

/** Firestore error codes that represent permanent failures and must never be retried */
export const PERMANENT_SYNC_ERROR_CODES = new Set<string>([
  'permission-denied',
  'invalid-argument',
]);

/** Story E503-S1: Roles permitted to view the global admin SyncBanner */
export const SYNC_BANNER_ALLOWED_ROLES: ReadonlySet<CanonicalRole> = new Set<CanonicalRole>([
  'TENANT_ADMIN',
  'MANAGER',
  'FINANCE',
]);

/** Entity types belonging to frontline worker portal offline sync */
export const WORKER_SYNC_ENTITY_TYPES: ReadonlySet<OfflineQueueItem['entityType']> = new Set([
  'ATTENDANCE',
  'EXPENSE',
  'PUNCH_CORRECTION',
]);

/** Entity types created exclusively by authenticated admin/manager sessions */
export const ADMIN_ONLY_SYNC_ENTITY_TYPES: ReadonlySet<OfflineQueueItem['entityType']> = new Set([
  'MAGIC_LINK',
]);

export interface SyncSessionContext {
  isAuthenticated: boolean;
  role: CanonicalRole | null;
  tenantId?: string;
}

/**
 * Story E503-S1: Global SyncBanner renders ONLY when an authenticated user
 * has an active role of TENANT_ADMIN, MANAGER, or FINANCE.
 * Completely hidden for unauthenticated visitors (including Worker Magic Link portal)
 * and WORKER (or other non-admin) roles.
 */
export function canViewSyncBanner(params: {
  user: unknown;
  profile: Pick<UserProfile, 'role' | 'activeRole'> | null | undefined;
  activeRole?: CanonicalRole | null;
}): boolean {
  if (!params.user || !params.profile || !params.activeRole) {
    return false;
  }
  return SYNC_BANNER_ALLOWED_ROLES.has(params.activeRole);
}

/**
 * Filters offline queue items for the active user role and scope so admin-only
 * writes (such as failed MAGIC_LINK records) are never counted against a worker's queue.
 */
export function filterQueueItemsForRole(
  items: OfflineQueueItem[],
  options: {
    isAuthenticated: boolean;
    role?: CanonicalRole | null;
    tenantId?: string;
    workerId?: string;
  }
): OfflineQueueItem[] {
  const { isAuthenticated, role, tenantId, workerId } = options;

  if (isAuthenticated && role && SYNC_BANNER_ALLOWED_ROLES.has(role)) {
    return items.filter((item) => {
      if (item.syncStatus === 'PERMANENT_FAILURE') return false;
      if (tenantId && item.tenantId && item.tenantId !== tenantId) return false;
      return true;
    });
  }

  // Worker portal or WORKER role: strictly require matching workerId and worker entities only
  if (!workerId) {
    return [];
  }

  return items.filter((item) => {
    if (item.syncStatus === 'PERMANENT_FAILURE') return false;
    if (!WORKER_SYNC_ENTITY_TYPES.has(item.entityType)) return false;
    if (item.workerId !== workerId) return false;
    if (tenantId && item.tenantId && item.tenantId !== tenantId) return false;
    return true;
  });
}

export interface FlushQueueResult {
  success: boolean;
  offline: boolean;
  skippedEmpty: boolean;
  syncedCount: number;
  failedCount: number;
  permanentFailureCount: number;
  conflictCount: number;
  remainingPendingCount: number;
}

export interface SyncPendingResult {
  syncedCount: number;
  failedCount: number;
  permanentFailureCount: number;
  conflictCount: number;
}

export interface PurgeStaleResult {
  removedCount: number;
  removedItems: OfflineQueueItem[];
}

function withTimeout<T>(promise: Promise<T>, timeoutMs = FIRESTORE_CHECK_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const timeoutErr = new Error(`Firestore operation timed out after ${timeoutMs}ms`);
      (timeoutErr as any).code = 'deadline-exceeded';
      reject(timeoutErr);
    }, timeoutMs);
    promise
      .then((val) => {
        window.clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        window.clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Extracts and normalizes Firestore/network error codes (e.g. 'permission-denied', 'invalid-argument',
 * 'unavailable', 'deadline-exceeded'). Strips optional 'firestore/' prefixes.
 */
export function extractSyncErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const rawCode = (error as { code?: unknown }).code;
    if (typeof rawCode === 'string' && rawCode.trim()) {
      return rawCode.trim().toLowerCase().replace(/^firestore\//, '');
    }
  }
  const msg = String((error as { message?: unknown })?.message || error || '').toLowerCase();
  if (
    msg.includes('permission-denied') ||
    msg.includes('permission denied') ||
    msg.includes('missing or insufficient permissions')
  ) {
    return 'permission-denied';
  }
  if (msg.includes('invalid-argument') || msg.includes('invalid argument') || msg.includes('invalid queued')) {
    return 'invalid-argument';
  }
  if (msg.includes('deadline-exceeded') || msg.includes('timed out') || msg.includes('timeout')) {
    return 'deadline-exceeded';
  }
  if (msg.includes('unavailable') || msg.includes('offline') || msg.includes('failed to fetch')) {
    return 'unavailable';
  }
  return 'unknown';
}

export function isPermanentSyncError(errorCode: string): boolean {
  return PERMANENT_SYNC_ERROR_CODES.has(errorCode);
}

export function computeExponentialBackoffMs(attempts: number): number {
  const safeAttempts = Math.max(1, attempts);
  return Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * Math.pow(2, safeAttempts - 1));
}

export function resolveItemFirestoreTarget(item: OfflineQueueItem): {
  collectionName: string;
  docId: string;
  path: string;
} {
  const rawId =
    item.entityType === 'MAGIC_LINK'
      ? String(item.payload?.tokenHash || item.recordId || item.id || 'unknown')
      : String(item.recordId || item.payload?.id || item.id || 'unknown');

  switch (item.entityType) {
    case 'MAGIC_LINK':
      return { collectionName: 'magicLinks', docId: rawId, path: `magicLinks/${rawId}` };
    case 'ATTENDANCE':
      return { collectionName: 'attendance', docId: rawId, path: `attendance/${rawId}` };
    case 'ADVANCE':
      return { collectionName: 'advances', docId: rawId, path: `advances/${rawId}` };
    case 'EXPENSE':
      return { collectionName: 'expenses', docId: rawId, path: `expenses/${rawId}` };
    case 'PUNCH_CORRECTION':
      return { collectionName: 'punchCorrectionRequests', docId: rawId, path: `punchCorrectionRequests/${rawId}` };
    case 'TASK':
      return { collectionName: 'tasks', docId: rawId, path: `tasks/${rawId}` };
    default:
      return { collectionName: 'syncQueue', docId: rawId, path: `syncQueue/${rawId}` };
  }
}

function formatQueueItemLabel(item: OfflineQueueItem): string {
  const entityLabelMap: Record<OfflineQueueItem['entityType'], string> = {
    MAGIC_LINK: 'magic link',
    ATTENDANCE: 'attendance record',
    ADVANCE: 'wage advance',
    EXPENSE: 'expense claim',
    PUNCH_CORRECTION: 'punch correction request',
    TASK: 'task update',
  };
  const base = entityLabelMap[item.entityType] || 'record';
  const worker = item.workerName?.trim();
  return worker ? `${base} for ${worker}` : base;
}

function buildIdempotencyKey(
  entityType: OfflineQueueItem['entityType'],
  tenantId: string,
  recordId: string,
  payload?: any
): string {
  if (typeof payload?.idempotencyKey === 'string' && payload.idempotencyKey.trim()) {
    return payload.idempotencyKey.trim();
  }
  const canonicalId =
    entityType === 'MAGIC_LINK'
      ? String(payload?.tokenHash || recordId || Date.now())
      : String(recordId || payload?.id || Date.now());
  return `${entityType}:${tenantId || 'default'}:${canonicalId}`;
}

function readLocalSyncFailures(): SyncFailureRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_DLQ_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncFailureRecord[]) : [];
  } catch {
    return [];
  }
}

function saveLocalSyncFailure(entry: SyncFailureRecord): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const existing = readLocalSyncFailures().filter((r) => r.id !== entry.id);
    const updated = [entry, ...existing].slice(0, MAX_LOCAL_DLQ_ENTRIES);
    localStorage.setItem(LOCAL_DLQ_STORAGE_KEY, JSON.stringify(updated));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('syncFailuresChanged', { detail: { failures: updated } }));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function emitSyncToast(
  message: string,
  type: 'error' | 'warning' | 'info' | 'success' = 'error',
  title?: string,
  options?: { adminOnly?: boolean }
): void {
  if (typeof window === 'undefined') return;
  if (options?.adminOnly && !syncService.canCurrentSessionSyncAdminEntities()) {
    return;
  }
  window.dispatchEvent(
    new CustomEvent('syncQueueToast', {
      detail: { message, type, title, duration: 6000 },
    })
  );
}

export const syncService = {
  dbInstance: null as IDBDatabase | null,
  isSyncingNow: false,
  autoSyncInitialized: false,
  backoffTimerId: null as number | null,
  queueCache: [] as OfflineQueueItem[],
  listeners: new Set<(items: OfflineQueueItem[]) => void>(),
  sessionContext: {
    isAuthenticated: false,
    role: null,
    tenantId: undefined,
  } as SyncSessionContext,

  setActiveSessionContext(ctx: SyncSessionContext): void {
    this.sessionContext = {
      isAuthenticated: Boolean(ctx.isAuthenticated),
      role: ctx.isAuthenticated ? ctx.role : null,
      tenantId: ctx.isAuthenticated ? ctx.tenantId : undefined,
    };
  },

  canCurrentSessionSyncAdminEntities(): boolean {
    return (
      this.sessionContext.isAuthenticated &&
      Boolean(this.sessionContext.role && SYNC_BANNER_ALLOWED_ROLES.has(this.sessionContext.role))
    );
  },

  getCachedQueue(): OfflineQueueItem[] {
    return this.queueCache;
  },

  // 1. Initialize Durable IndexedDB
  async initDB(): Promise<IDBDatabase> {
    if (this.dbInstance) return this.dbInstance;

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event: any) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(QUEUE_STORE)) {
          const store = db.createObjectStore(QUEUE_STORE, { keyPath: 'id', autoIncrement: true });
          store.createIndex('syncStatus', 'syncStatus', { unique: false });
          store.createIndex('tenantId', 'tenantId', { unique: false });
          store.createIndex('workerId', 'workerId', { unique: false });
          store.createIndex('recordId', 'recordId', { unique: false });
        }
      };

      request.onsuccess = () => {
        this.dbInstance = request.result;
        resolve(request.result);
      };

      request.onerror = () => reject(request.error);
    });
  },

  // 2. Request Persistent Storage (Guards against iOS WebKit Storage Eviction under memory pressure)
  async requestPersistentStorage(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
      try {
        const isPersisted = await navigator.storage.persist();
        console.log(`[SyncManager] Storage persistence granted: ${isPersisted}`);
        return isPersisted;
      } catch (e) {
        console.warn('[SyncManager] Error requesting persistent storage:', e);
      }
    }
    return false;
  },

  // 3. Storage Health & Quota Diagnostics
  async getStorageHealth(): Promise<StorageHealth> {
    const health: StorageHealth = {
      isPersistent: false,
      persistedChecked: false,
      usageBytes: 0,
      quotaBytes: 0,
      percentUsed: 0,
      isLowStorage: false,
    };

    if (typeof navigator !== 'undefined' && navigator.storage) {
      try {
        if (navigator.storage.persisted) {
          health.isPersistent = await navigator.storage.persisted();
          health.persistedChecked = true;
        }

        if (navigator.storage.estimate) {
          const estimate = await navigator.storage.estimate();
          health.usageBytes = estimate.usage || 0;
          health.quotaBytes = estimate.quota || 0;
          if (health.quotaBytes > 0) {
            health.percentUsed = Math.round((health.usageBytes / health.quotaBytes) * 100);
            health.isLowStorage = health.percentUsed > 85;
          }
        }
      } catch (err) {
        console.warn('[SyncManager] Could not query storage estimate:', err);
      }
    }

    if (!health.isPersistent) {
      health.warning = 'Persistent storage not locked. On iOS, keep device charged to prevent cache clearing.';
    }

    return health;
  },

  // 3b. Dead-Letter Queue (syncFailures) audit logging & retrieval
  async logSyncFailure(params: {
    item: OfflineQueueItem;
    errorCode: string;
    errorMessage?: string;
    reason: 'PERMANENT_FAILURE' | 'STALE_EXPIRED';
  }): Promise<SyncFailureRecord> {
    const { item, errorCode, errorMessage, reason } = params;
    const target = resolveItemFirestoreTarget(item);
    const nowIso = new Date().toISOString();
    const itemId = String(item.recordId || item.id || target.docId);
    const failureId = `sf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const record: SyncFailureRecord = {
      id: failureId,
      itemId,
      path: item.firestorePath || target.path,
      errorCode,
      ...(errorMessage ? { errorMessage: errorMessage.slice(0, 512) } : {}),
      entityType: item.entityType,
      workerName: item.workerName,
      tenantId: item.tenantId || 'unknown',
      reason,
      createdAt: nowIso,
      originalCreatedAt: item.createdAt || item.offlineTimestamp,
    };

    // Always record locally so managers/users can review failed/discarded items immediately
    saveLocalSyncFailure(record);

    // Best-effort audit write to Firestore `syncFailures` collection (never blocks or loops queue)
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        await withTimeout(
          setDoc(doc(db, SYNC_FAILURES_COLLECTION, failureId), {
            itemId: record.itemId,
            path: record.path,
            errorCode: record.errorCode,
            errorMessage: record.errorMessage || '',
            entityType: record.entityType,
            workerName: record.workerName || '',
            tenantId: record.tenantId,
            reason: record.reason,
            createdAt: record.createdAt,
            originalCreatedAt: record.originalCreatedAt || record.createdAt,
          }),
          FIRESTORE_CHECK_TIMEOUT_MS
        );
      } catch (logErr) {
        console.warn('[SyncManager] Could not write syncFailures audit log to Firestore:', logErr);
      }
    }

    return record;
  },

  getLocalSyncFailures(tenantId?: string): SyncFailureRecord[] {
    const all = readLocalSyncFailures();
    if (!tenantId) return all;
    return all.filter((f) => !f.tenantId || f.tenantId === tenantId || f.tenantId === 'unknown');
  },

  async getSyncFailures(tenantId?: string): Promise<SyncFailureRecord[]> {
    const localList = this.getLocalSyncFailures(tenantId);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return localList;
    }

    try {
      const baseRef = collection(db, SYNC_FAILURES_COLLECTION);
      const q = tenantId
        ? query(baseRef, where('tenantId', '==', tenantId), limit(50))
        : query(baseRef, limit(50));
      const snap = await withTimeout(getDocs(q), 4000);
      const remoteList: SyncFailureRecord[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, any>;
        return {
          id: d.id,
          itemId: String(data.itemId || d.id),
          path: String(data.path || ''),
          errorCode: String(data.errorCode || 'unknown'),
          errorMessage: typeof data.errorMessage === 'string' ? data.errorMessage : undefined,
          entityType: (data.entityType || 'MAGIC_LINK') as OfflineQueueItem['entityType'],
          workerName: typeof data.workerName === 'string' ? data.workerName : undefined,
          tenantId: String(data.tenantId || tenantId || ''),
          reason: data.reason === 'STALE_EXPIRED' ? 'STALE_EXPIRED' : 'PERMANENT_FAILURE',
          createdAt: String(data.createdAt || ''),
          originalCreatedAt:
            typeof data.originalCreatedAt === 'string' ? data.originalCreatedAt : undefined,
        };
      });

      const merged = new Map<string, SyncFailureRecord>();
      for (const entry of [...localList, ...remoteList]) {
        const dedupeKey = `${entry.itemId}|${entry.errorCode}|${entry.createdAt}`;
        if (!merged.has(dedupeKey)) {
          merged.set(dedupeKey, entry);
        }
      }
      return Array.from(merged.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    } catch {
      return localList;
    }
  },

  clearLocalSyncFailures(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.removeItem(LOCAL_DLQ_STORAGE_KEY);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('syncFailuresChanged', { detail: { failures: [] } }));
      }
    } catch {
      // Ignore storage errors
    }
  },

  /**
   * Edge Case: Item was already written to Firestore but the network response was lost.
   * Checks whether the document already exists on the server by idempotencyKey / document ID
   * before re-executing a write, preventing duplicate writes.
   */
  async checkDocumentAlreadyWritten(item: OfflineQueueItem): Promise<boolean> {
    if (!item.idempotencyKey && !item.recordId) return false;
    const target = resolveItemFirestoreTarget(item);

    // 1. Direct document lookup by deterministic ID
    try {
      const docRef = doc(db, target.collectionName, target.docId);
      const snap = await withTimeout(getDocFromServer(docRef), FIRESTORE_CHECK_TIMEOUT_MS);
      if (snap.exists()) {
        const remote = snap.data() as Record<string, any>;

        // For MAGIC_LINK, ensure we don't skip a newer revocation or scope edit
        if (item.entityType === 'MAGIC_LINK') {
          const localRevoked = Boolean(item.payload?.revoked || item.payload?.revokedAt);
          const remoteRevoked = Boolean(remote?.revoked || remote?.revokedAt);
          if (localRevoked && !remoteRevoked) {
            return false;
          }
          const localUpdatedAt = item.payload?.updatedAt ? new Date(item.payload.updatedAt).getTime() : 0;
          const remoteUpdatedAt = remote?.updatedAt ? new Date(remote.updatedAt).getTime() : 0;
          if (localUpdatedAt > remoteUpdatedAt) {
            return false;
          }
          return true;
        }

        if (!item.idempotencyKey || remote?.idempotencyKey === item.idempotencyKey) {
          return true;
        }
        // Document with same deterministic ID already exists on server
        return true;
      }
    } catch (err) {
      const code = extractSyncErrorCode(err);
      if (isPermanentSyncError(code)) {
        // Propagate permanent permission/argument errors immediately so item is removed from queue
        throw err;
      }
      // Transient read error: proceed to normal write path
      return false;
    }

    // 2. Secondary lookup by idempotencyKey field if server assigned a different doc ID
    if (item.idempotencyKey && item.entityType !== 'MAGIC_LINK') {
      try {
        const q = query(
          collection(db, target.collectionName),
          where('idempotencyKey', '==', item.idempotencyKey),
          limit(1)
        );
        const querySnap = await withTimeout(getDocs(q), FIRESTORE_CHECK_TIMEOUT_MS);
        if (!querySnap.empty) {
          return true;
        }
      } catch (err) {
        const code = extractSyncErrorCode(err);
        if (isPermanentSyncError(code)) {
          throw err;
        }
      }
    }

    return false;
  },

  /**
   * Story E502-S2: Clear stale queue items older than 24 hours on startup and login.
   * Discarded items are logged to `syncFailures` for audit purposes, and the user receives
   * a one-time notification toast.
   */
  async purgeStaleQueueItems(options?: {
    maxAgeMs?: number;
    suppressToast?: boolean;
  }): Promise<PurgeStaleResult> {
    const maxAgeMs = options?.maxAgeMs ?? SYNC_MAX_QUEUE_AGE_MS;
    const cutoffMs = Date.now() - maxAgeMs;
    const allItems = await this.getQueueItems();
    const removedItems: OfflineQueueItem[] = [];

    for (const item of allItems) {
      const createdRaw = item.createdAt || item.offlineTimestamp;
      const createdMs = createdRaw ? new Date(createdRaw).getTime() : Number.NaN;
      if (!Number.isFinite(createdMs) || createdMs < cutoffMs) {
        if (typeof item.id === 'number') {
          await this.removeItem(item.id);
        }
        removedItems.push(item);
        await this.logSyncFailure({
          item,
          errorCode: 'STALE_EXPIRED_24H',
          errorMessage: `Discarded unsynced queue item older than ${Math.round(maxAgeMs / 3600000)} hours.`,
          reason: 'STALE_EXPIRED',
        });
      }
    }

    if (removedItems.length > 0 && !options?.suppressToast) {
      const batchKey = removedItems
        .map((i) => `${i.id ?? i.recordId}`)
        .sort()
        .join(',');
      let alreadyNotified = false;
      try {
        if (typeof sessionStorage !== 'undefined') {
          alreadyNotified = sessionStorage.getItem(STALE_PURGE_NOTICE_KEY) === batchKey;
          if (!alreadyNotified) {
            sessionStorage.setItem(STALE_PURGE_NOTICE_KEY, batchKey);
          }
        }
      } catch {
        // Ignore sessionStorage restrictions
      }

      if (!alreadyNotified) {
        const onlyAdminItemsRemoved = removedItems.every((i) =>
          ADMIN_ONLY_SYNC_ENTITY_TYPES.has(i.entityType)
        );
        emitSyncToast(
          'Some old unsynced items were discarded. Please re-enter them if needed.',
          'warning',
          'Old Offline Items Cleared',
          { adminOnly: onlyAdminItemsRemoved }
        );
      }
    }

    return {
      removedCount: removedItems.length,
      removedItems,
    };
  },

  // 4. Save a new punch or record to the offline queue immediately (Optimistic Local Write)
  async enqueueRecord(
    entityType: 'ATTENDANCE' | 'ADVANCE' | 'TASK' | 'EXPENSE' | 'MAGIC_LINK' | 'PUNCH_CORRECTION',
    recordId: string,
    tenantId: string,
    workerId: string,
    workerName: string,
    payload: any
  ): Promise<OfflineQueueItem | null> {
    try {
      const dbInstance = await this.initDB();
      const now = new Date().toISOString();
      const idempotencyKey = buildIdempotencyKey(entityType, tenantId, recordId, payload);
      const enrichedPayload =
        payload && typeof payload === 'object'
          ? { ...payload, idempotencyKey: payload.idempotencyKey || idempotencyKey }
          : payload;
      const target = resolveItemFirestoreTarget({
        entityType,
        recordId,
        tenantId,
        workerId,
        workerName,
        payload: enrichedPayload,
        syncStatus: 'PENDING_LOCAL',
        createdAt: now,
        offlineTimestamp: now,
        attempts: 0,
      });

      // Deduplicate MAGIC_LINK queue entries by tokenHash (recordId) so retries never queue duplicates
      if (entityType === 'MAGIC_LINK' && recordId) {
        const existingItems = await this.getQueueItems();
        const existing = existingItems.find(
          (i) =>
            i.entityType === 'MAGIC_LINK' &&
            i.recordId === recordId &&
            (i.syncStatus === 'PENDING_LOCAL' || i.syncStatus === 'SYNCING' || i.syncStatus === 'FAILED')
        );
        if (existing) {
          const mergedItem: OfflineQueueItem = {
            ...existing,
            idempotencyKey: existing.idempotencyKey || idempotencyKey,
            firestorePath: target.path,
            payload: {
              ...(existing.payload || {}),
              ...(enrichedPayload || {}),
              revoked: Boolean(existing.payload?.revoked || enrichedPayload?.revoked),
            },
            syncStatus: 'PENDING_LOCAL',
            lastError: undefined,
            errorCode: undefined,
            nextRetryAt: undefined,
            offlineTimestamp: now,
          };
          await this.updateItem(mergedItem);
          return mergedItem;
        }
      }

      const newItem: Omit<OfflineQueueItem, 'id'> = {
        entityType,
        recordId,
        tenantId,
        workerId,
        workerName,
        payload: enrichedPayload,
        syncStatus: 'PENDING_LOCAL',
        createdAt: now,
        offlineTimestamp: now,
        attempts: 0,
        idempotencyKey,
        firestorePath: target.path,
      };

      return new Promise((resolve, reject) => {
        const tx = dbInstance.transaction(QUEUE_STORE, 'readwrite');
        const store = tx.objectStore(QUEUE_STORE);
        const addReq = store.add(newItem);

        addReq.onsuccess = () => {
          const queuedItem: OfflineQueueItem = {
            ...newItem,
            id: addReq.result as number,
          };
          this.notifyQueueChanged();
          resolve(queuedItem);
        };

        addReq.onerror = () => reject(addReq.error);
      });
    } catch (error) {
      console.error('[SyncManager] Failed to enqueue offline record:', error);
      return null;
    }
  },

  // Backwards compatibility helper for existing savePunchOffline calls
  async savePunchOffline(record: AttendanceRecord): Promise<boolean> {
    const item = await this.enqueueRecord(
      'ATTENDANCE',
      record.id,
      record.tenantId,
      record.workerId,
      record.workerName,
      record
    );
    return !!item;
  },

  // 5. Query all queue items
  async getQueueItems(): Promise<OfflineQueueItem[]> {
    try {
      const dbInstance = await this.initDB();
      return new Promise((resolve, reject) => {
        const tx = dbInstance.transaction(QUEUE_STORE, 'readonly');
        const store = tx.objectStore(QUEUE_STORE);
        const req = store.getAll();

        req.onsuccess = () => {
          const items: OfflineQueueItem[] = req.result || [];
          // Sort with oldest pending first
          items.sort(
            (a, b) => new Date(a.offlineTimestamp).getTime() - new Date(b.offlineTimestamp).getTime()
          );
          this.queueCache = items;
          resolve(items);
        };
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.error('[SyncManager] Error getting queue items:', e);
      return [];
    }
  },

  // Backwards compatibility helper for existing getPendingPunches calls
  async getPendingPunches(): Promise<any[]> {
    const items = await this.getQueueItems();
    return items
      .filter((i) => i.syncStatus === 'PENDING_LOCAL' || i.syncStatus === 'SYNCING')
      .map((i) => ({ ...i.payload, id: i.id }));
  },

  // 6. Update single item in IndexedDB
  async updateItem(item: OfflineQueueItem): Promise<boolean> {
    try {
      const dbInstance = await this.initDB();
      return new Promise((resolve, reject) => {
        const tx = dbInstance.transaction(QUEUE_STORE, 'readwrite');
        const store = tx.objectStore(QUEUE_STORE);
        const req = store.put(item);
        req.onsuccess = () => {
          this.notifyQueueChanged();
          resolve(true);
        };
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.error('[SyncManager] Failed to update queue item:', e);
      return false;
    }
  },

  // 7. Delete an item from the queue
  async removeItem(id: number): Promise<boolean> {
    try {
      const dbInstance = await this.initDB();
      return new Promise((resolve, reject) => {
        const tx = dbInstance.transaction(QUEUE_STORE, 'readwrite');
        const store = tx.objectStore(QUEUE_STORE);
        const req = store.delete(id);
        req.onsuccess = () => {
          this.notifyQueueChanged();
          resolve(true);
        };
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.error('[SyncManager] Failed to remove queue item:', e);
      return false;
    }
  },

  // Backwards compatibility helper
  async removePunch(id: number): Promise<boolean> {
    return this.removeItem(id);
  },

  scheduleNextBackoffFlush(items: OfflineQueueItem[]): void {
    if (typeof window === 'undefined' || !navigator.onLine) return;
    if (this.backoffTimerId !== null) {
      window.clearTimeout(this.backoffTimerId);
      this.backoffTimerId = null;
    }

    const now = Date.now();
    let earliestRetryMs: number | null = null;
    for (const item of items) {
      if (item.syncStatus !== 'PENDING_LOCAL' || !item.nextRetryAt) continue;
      const retryAtMs = new Date(item.nextRetryAt).getTime();
      if (Number.isFinite(retryAtMs) && retryAtMs > now) {
        if (earliestRetryMs === null || retryAtMs < earliestRetryMs) {
          earliestRetryMs = retryAtMs;
        }
      }
    }

    if (earliestRetryMs !== null) {
      const delay = Math.max(1000, Math.min(earliestRetryMs - now + 250, MAX_RETRY_BACKOFF_MS));
      this.backoffTimerId = window.setTimeout(() => {
        this.backoffTimerId = null;
        if (navigator.onLine && !this.isSyncingNow) {
          this.syncPendingData();
        }
      }, delay);
    }
  },

  // 8. Auto-flush queue on network restoration or manual trigger
  async syncPendingData(options?: {
    forceRetryNow?: boolean;
    workerId?: string;
    tenantId?: string;
    entityTypes?: OfflineQueueItem['entityType'][];
  }): Promise<SyncPendingResult> {
    if (!navigator.onLine || this.isSyncingNow) {
      return { syncedCount: 0, failedCount: 0, permanentFailureCount: 0, conflictCount: 0 };
    }

    this.isSyncingNow = true;
    let syncedCount = 0;
    let failedCount = 0;
    let permanentFailureCount = 0;
    let conflictCount = 0;

    try {
      const forceRetryNow = Boolean(options?.forceRetryNow);
      const scopedWorkerId = options?.workerId;
      const scopedTenantId = options?.tenantId;
      const allowedEntityTypes = options?.entityTypes
        ? new Set<OfflineQueueItem['entityType']>(options.entityTypes)
        : scopedWorkerId
        ? WORKER_SYNC_ENTITY_TYPES
        : null;
      const allowAdminEntities =
        !scopedWorkerId &&
        (allowedEntityTypes ? true : this.canCurrentSessionSyncAdminEntities());

      const nowMs = Date.now();
      const allItems = await this.getQueueItems();
      const pendingItems = allItems.filter((i) => {
        if (i.syncStatus !== 'PENDING_LOCAL' && i.syncStatus !== 'SYNCING') {
          return false;
        }
        // Story E503-S1: Never sync admin-only MAGIC_LINK items during unauthenticated/worker sessions
        if (ADMIN_ONLY_SYNC_ENTITY_TYPES.has(i.entityType) && !allowAdminEntities) {
          return false;
        }
        if (allowedEntityTypes && !allowedEntityTypes.has(i.entityType)) {
          return false;
        }
        if (scopedWorkerId && i.workerId !== scopedWorkerId) {
          return false;
        }
        if (scopedTenantId && i.tenantId && i.tenantId !== scopedTenantId) {
          return false;
        }
        // Respect exponential backoff window for automatic passes unless explicitly triggered
        if (!forceRetryNow && i.nextRetryAt) {
          const retryMs = new Date(i.nextRetryAt).getTime();
          if (Number.isFinite(retryMs) && retryMs > nowMs) {
            return false;
          }
        }
        return true;
      });

      if (pendingItems.length === 0) {
        this.scheduleNextBackoffFlush(allItems);
        this.isSyncingNow = false;
        return { syncedCount: 0, failedCount: 0, permanentFailureCount: 0, conflictCount: 0 };
      }

      window.dispatchEvent(
        new CustomEvent('syncStatus', {
          detail: { syncing: true, count: pendingItems.length },
        })
      );

      for (const item of pendingItems) {
        // Transition card state: "Syncing"
        const previousAttempts = item.attempts || 0;
        item.syncStatus = 'SYNCING';
        item.attempts = previousAttempts + 1;
        await this.updateItem(item);

        try {
          // Edge Case: Before retrying (lost response on prior write), check if document already exists on server by idempotencyKey
          if (previousAttempts > 0) {
            const alreadyExists = await this.checkDocumentAlreadyWritten(item);
            if (alreadyExists) {
              console.log(
                `[SyncManager] Idempotency check confirmed item ${item.recordId} already exists on server; skipping duplicate write.`
              );
              item.syncStatus = 'SYNCED';
              item.lastError = undefined;
              item.errorCode = undefined;
              item.nextRetryAt = undefined;
              await this.updateItem(item);
              setTimeout(() => this.removeItem(item.id!), 1500);
              syncedCount++;
              continue;
            }
          }

          if (item.entityType === 'ATTENDANCE') {
            // Edge Case 2: Worker exits while an offline punch is queued
            try {
              const allWorkers = await dbService.getWorkers(item.tenantId);
              const targetWorker = allWorkers.find((w) => w.id === item.workerId);
              if (
                targetWorker &&
                (targetWorker.status === 'INACTIVE' || targetWorker.isActive === false)
              ) {
                console.warn(
                  `[SyncManager] Worker ${item.workerName} is inactive at punch sync time. Rejecting with WORKER_INACTIVE_AT_PUNCH_TIME`
                );
                item.syncStatus = 'CONFLICT';
                item.lastError = 'WORKER_INACTIVE_AT_PUNCH_TIME: Worker is inactive';
                item.conflictDetails = {
                  serverTimestamp: new Date().toISOString(),
                  message:
                    'WORKER_INACTIVE_AT_PUNCH_TIME: Punch occurred while worker was marked inactive or pending exit.',
                };
                await this.updateItem(item);

                try {
                  await inboxService.createCustomItem(item.tenantId, {
                    id: `inbox-inactive-punch-${item.recordId || item.id || Date.now()}`,
                    tenantId: item.tenantId,
                    type: 'PUNCH_ANOMALY',
                    title: `Offline Punch Rejected: Worker Inactive (${item.workerName})`,
                    description: `An offline punch for ${item.workerName} was rejected with WORKER_INACTIVE_AT_PUNCH_TIME. Worker was marked inactive. Supervisor review required.`,
                    status: 'PENDING',
                    urgency: 'URGENT',
                    timestamp: new Date().toISOString(),
                    workerId: item.workerId,
                    workerName: item.workerName,
                    source: 'OFFLINE_SYNC_ENGINE',
                    actionPayload: {
                      attendanceRecord: item.payload,
                      reason: 'WORKER_INACTIVE_AT_PUNCH_TIME',
                    },
                  } as any);
                } catch (inboxErr) {
                  console.warn('Failed to route inactive punch to inbox:', inboxErr);
                }
                conflictCount++;
                continue;
              }
            } catch (workerCheckErr) {
              console.warn('[SyncManager] Worker active check skipped:', workerCheckErr);
            }

            // AC 1: Server-authoritative conflict strategy with user-visible review
            try {
              const serverAttendance = await dbService.getTodayAttendance(item.tenantId);
              const serverRecord = serverAttendance.find((r) => r.workerId === item.workerId);
              const detectedConflict = conflictService.detectPunchConflict(
                item.payload,
                serverRecord,
                item.payload?.timeline?.slice(-1)[0]?.device
              );

              if (detectedConflict) {
                await conflictService.saveConflict(detectedConflict);
                item.syncStatus = 'CONFLICT';
                item.lastError = detectedConflict.conflictReason;
                item.conflictDetails = {
                  serverTimestamp: detectedConflict.serverData.serverTimestamp,
                  message: detectedConflict.conflictReason,
                };
                await this.updateItem(item);
                conflictCount++;
                continue;
              }
            } catch (conflictCheckErr) {
              console.warn('[SyncManager] Conflict check skipped:', conflictCheckErr);
            }

            const payloadRecord: AttendanceRecord = {
              ...item.payload,
              syncStatus: 'SYNCED',
            };

            await dbService.markAttendance(payloadRecord);

            item.syncStatus = 'SYNCED';
            item.nextRetryAt = undefined;
            item.lastError = undefined;
            item.errorCode = undefined;
            await this.updateItem(item);
            setTimeout(() => this.removeItem(item.id!), 2000);
            syncedCount++;
          } else if (item.entityType === 'ADVANCE') {
            await dbService.addAdvance(item.payload);
            item.syncStatus = 'SYNCED';
            item.nextRetryAt = undefined;
            item.lastError = undefined;
            item.errorCode = undefined;
            await this.updateItem(item);
            setTimeout(() => this.removeItem(item.id!), 2000);
            syncedCount++;
          } else if (item.entityType === 'EXPENSE') {
            const { expenseService } = await import('./expenseService');
            await expenseService.syncExpenseClaimToServer(item.payload);
            item.syncStatus = 'SYNCED';
            item.nextRetryAt = undefined;
            item.lastError = undefined;
            item.errorCode = undefined;
            await this.updateItem(item);
            setTimeout(() => this.removeItem(item.id!), 2000);
            syncedCount++;
          } else if (item.entityType === 'MAGIC_LINK') {
            const { magicLinkService } = await import('./magicLinkService');
            await magicLinkService.syncQueuedMagicLinkToFirestore(item.payload);
            item.syncStatus = 'SYNCED';
            item.nextRetryAt = undefined;
            item.lastError = undefined;
            item.errorCode = undefined;
            await this.updateItem(item);
            setTimeout(() => this.removeItem(item.id!), 2000);
            syncedCount++;
          } else if (item.entityType === 'PUNCH_CORRECTION') {
            const { punchCorrectionService } = await import('./punchCorrectionService');
            await punchCorrectionService.syncQueuedCorrectionRequest(item.payload);
            item.syncStatus = 'SYNCED';
            item.nextRetryAt = undefined;
            item.lastError = undefined;
            item.errorCode = undefined;
            await this.updateItem(item);
            setTimeout(() => this.removeItem(item.id!), 2000);
            syncedCount++;
          }
        } catch (error: any) {
          const errorCode = extractSyncErrorCode(error);
          const errorMsg = String(error?.message || error || 'Network or Server Error');
          console.warn(`[SyncManager] Sync failed for item ${item.id} (${errorCode}):`, error);

          // Story E502-S1: Permanent failures (permission-denied, invalid-argument) must NEVER be retried
          if (isPermanentSyncError(errorCode)) {
            item.syncStatus = 'PERMANENT_FAILURE';
            item.errorCode = errorCode;
            item.lastError = `Permanent failure (${errorCode}): ${errorMsg}`;

            // Remove PERMANENT_FAILURE item from the queue immediately
            if (typeof item.id === 'number') {
              await this.removeItem(item.id);
            }

            // Log failure to Firestore `syncFailures` collection & local dead-letter queue
            await this.logSyncFailure({
              item,
              errorCode,
              errorMessage: errorMsg,
              reason: 'PERMANENT_FAILURE',
            });

            // Notify user with a clear toast (suppress admin-only MAGIC_LINK toasts in worker sessions)
            emitSyncToast(
              `Unable to save ${formatQueueItemLabel(item)}. Please contact your manager.`,
              'error',
              errorCode === 'permission-denied' ? 'Permission Denied' : 'Invalid Sync Data',
              { adminOnly: ADMIN_ONLY_SYNC_ENTITY_TYPES.has(item.entityType) }
            );

            permanentFailureCount++;
            continue;
          }

          // Detect Server Conflict
          const isConflict =
            errorMsg.toLowerCase().includes('already exists') ||
            errorMsg.toLowerCase().includes('duplicate') ||
            errorMsg.toLowerCase().includes('conflict') ||
            errorMsg.toLowerCase().includes('locked');

          if (isConflict) {
            item.syncStatus = 'CONFLICT';
            item.errorCode = errorCode;
            item.lastError = `Server Conflict: ${errorMsg}`;
            item.conflictDetails = {
              serverTimestamp: new Date().toISOString(),
              message: errorMsg,
            };
            conflictCount++;
          } else if (item.attempts >= 5) {
            item.syncStatus = 'FAILED';
            item.errorCode = errorCode;
            item.nextRetryAt = undefined;
            item.lastError = `Failed after ${item.attempts} retries (${errorCode}): ${errorMsg}`;
            failedCount++;
          } else {
            // Temporary failure (e.g. unavailable, deadline-exceeded): exponential backoff retry
            const backoffMs = computeExponentialBackoffMs(item.attempts);
            item.syncStatus = 'PENDING_LOCAL';
            item.errorCode = errorCode;
            item.nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
            item.lastError = `${errorMsg} (retrying in ${Math.round(backoffMs / 1000)}s)`;
            failedCount++;
          }

          await this.updateItem(item);

          // Break loop if connection dropped during sync
          if (!navigator.onLine) break;
        }
      }
    } finally {
      this.isSyncingNow = false;
      const latestItems = await this.getQueueItems();
      this.scheduleNextBackoffFlush(latestItems);
      this.notifyQueueChanged();
      window.dispatchEvent(
        new CustomEvent('syncStatus', {
          detail: { syncing: false, count: 0 },
        })
      );
    }

    return { syncedCount, failedCount, permanentFailureCount, conflictCount };
  },

  // 8b. Explicit manual queue flush (used by Conditional "Sync Now" buttons)
  async flushQueue(options?: { workerId?: string; tenantId?: string }): Promise<FlushQueueResult> {
    const workerId = options?.workerId;
    const tenantId = options?.tenantId;

    const countScopedPending = (items: OfflineQueueItem[]): number => {
      return items.filter((item) => {
        const isPending =
          item.syncStatus === 'PENDING_LOCAL' ||
          item.syncStatus === 'SYNCING' ||
          item.syncStatus === 'FAILED';
        if (!isPending) return false;
        if (tenantId && item.tenantId && item.tenantId !== tenantId) return false;
        if (workerId) {
          return WORKER_SYNC_ENTITY_TYPES.has(item.entityType) && item.workerId === workerId;
        }
        if (
          ADMIN_ONLY_SYNC_ENTITY_TYPES.has(item.entityType) &&
          !this.canCurrentSessionSyncAdminEntities()
        ) {
          return false;
        }
        return true;
      }).length;
    };

    try {
      const existingItems = await this.getQueueItems();

      // Reconcile any PENDING_LOCAL expense claims stored locally that aren't yet in IndexedDB
      if (tenantId && workerId) {
        try {
          const { expenseService } = await import('./expenseService');
          const localClaims = expenseService
            .getClaimsForWorker(tenantId, workerId)
            .filter((c) => c.status === 'PENDING_LOCAL');
          const queuedIds = new Set(
            existingItems
              .filter((i) => i.entityType === 'EXPENSE')
              .map((i) => i.recordId)
          );
          for (const claim of localClaims) {
            if (!queuedIds.has(claim.id)) {
              await this.enqueueRecord(
                'EXPENSE',
                claim.id,
                tenantId,
                workerId,
                claim.workerName,
                claim
              );
            }
          }
        } catch (err) {
          console.warn('[SyncManager] Expense claim reconciliation skipped:', err);
        }
      }

      const itemsBefore = await this.getQueueItems();
      const pendingBefore = countScopedPending(itemsBefore);

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return {
          success: false,
          offline: true,
          skippedEmpty: pendingBefore === 0,
          syncedCount: 0,
          failedCount: 0,
          permanentFailureCount: 0,
          conflictCount: 0,
          remainingPendingCount: pendingBefore,
        };
      }

      if (pendingBefore === 0) {
        return {
          success: true,
          offline: false,
          skippedEmpty: true,
          syncedCount: 0,
          failedCount: 0,
          permanentFailureCount: 0,
          conflictCount: 0,
          remainingPendingCount: 0,
        };
      }

      // Reset any FAILED items in scope back to PENDING_LOCAL so manual Sync Now retries them immediately
      for (const item of itemsBefore) {
        if (item.syncStatus !== 'FAILED') continue;
        if (tenantId && item.tenantId && item.tenantId !== tenantId) continue;
        if (workerId) {
          if (!WORKER_SYNC_ENTITY_TYPES.has(item.entityType) || item.workerId !== workerId) {
            continue;
          }
        } else if (
          ADMIN_ONLY_SYNC_ENTITY_TYPES.has(item.entityType) &&
          !this.canCurrentSessionSyncAdminEntities()
        ) {
          continue;
        }
        item.syncStatus = 'PENDING_LOCAL';
        item.attempts = 0;
        item.lastError = undefined;
        item.nextRetryAt = undefined;
        await this.updateItem(item);
      }

      const result = await this.syncPendingData({
        forceRetryNow: true,
        workerId,
        tenantId,
        entityTypes: workerId ? ['ATTENDANCE', 'EXPENSE', 'PUNCH_CORRECTION'] : undefined,
      });
      const itemsAfter = await this.getQueueItems();
      const remainingPendingCount = countScopedPending(itemsAfter);

      const success =
        result.failedCount === 0 &&
        result.permanentFailureCount === 0 &&
        result.conflictCount === 0 &&
        remainingPendingCount === 0;

      return {
        success,
        offline: false,
        skippedEmpty: false,
        syncedCount: result.syncedCount,
        failedCount: result.failedCount,
        permanentFailureCount: result.permanentFailureCount,
        conflictCount: result.conflictCount,
        remainingPendingCount,
      };
    } catch (error) {
      console.error('[SyncManager] flushQueue failed:', error);
      const itemsAfter = await this.getQueueItems().catch(() => [] as OfflineQueueItem[]);
      return {
        success: false,
        offline: typeof navigator !== 'undefined' && !navigator.onLine,
        skippedEmpty: false,
        syncedCount: 0,
        failedCount: 1,
        permanentFailureCount: 0,
        conflictCount: 0,
        remainingPendingCount: countScopedPending(itemsAfter),
      };
    }
  },

  // 9. Manual Item Actions
  async retryItem(id: number): Promise<void> {
    const items = await this.getQueueItems();
    const item = items.find((i) => i.id === id);
    if (!item || item.syncStatus === 'PERMANENT_FAILURE') return;

    item.syncStatus = 'PENDING_LOCAL';
    item.lastError = undefined;
    item.nextRetryAt = undefined;
    await this.updateItem(item);
    if (navigator.onLine) {
      this.syncPendingData({ forceRetryNow: true });
    }
  },

  async retryAllFailed(): Promise<void> {
    const items = await this.getQueueItems();
    for (const item of items) {
      if (item.syncStatus === 'FAILED' || item.syncStatus === 'CONFLICT') {
        item.syncStatus = 'PENDING_LOCAL';
        item.lastError = undefined;
        item.nextRetryAt = undefined;
        await this.updateItem(item);
      }
    }
    if (navigator.onLine) {
      this.syncPendingData({ forceRetryNow: true });
    }
  },

  async forceOverrideServer(id: number): Promise<boolean> {
    const items = await this.getQueueItems();
    const item = items.find((i) => i.id === id);
    if (!item) return false;

    try {
      if (item.entityType === 'ATTENDANCE') {
        const payloadRecord: AttendanceRecord = {
          ...item.payload,
          syncStatus: 'SYNCED',
        };
        await dbService.markAttendance(payloadRecord);
      } else if (item.entityType === 'MAGIC_LINK') {
        const { magicLinkService } = await import('./magicLinkService');
        await magicLinkService.syncQueuedMagicLinkToFirestore(item.payload);
      }
      await this.removeItem(id);
      return true;
    } catch (e: any) {
      const errorCode = extractSyncErrorCode(e);
      if (isPermanentSyncError(errorCode)) {
        await this.removeItem(id);
        await this.logSyncFailure({
          item,
          errorCode,
          errorMessage: String(e?.message || e),
          reason: 'PERMANENT_FAILURE',
        });
        emitSyncToast(
          `Unable to save ${formatQueueItemLabel(item)}. Please contact your manager.`,
          'error',
          errorCode === 'permission-denied' ? 'Permission Denied' : 'Invalid Sync Data'
        );
        return false;
      }
      item.syncStatus = 'FAILED';
      item.errorCode = errorCode;
      item.lastError = `Manual override rejected: ${e?.message || e}`;
      await this.updateItem(item);
      return false;
    }
  },

  // 10. Check if an item is stale beyond the configured shift threshold
  isItemStale(item: OfflineQueueItem, thresholdMs = SYNC_STALE_THRESHOLD_MS): boolean {
    const age = Date.now() - new Date(item.createdAt || item.offlineTimestamp).getTime();
    return age > thresholdMs;
  },

  // 11. Event Subscriptions & Auto-Sync Initializer
  subscribe(listener: (items: OfflineQueueItem[]) => void): () => void {
    this.listeners.add(listener);
    this.getQueueItems().then((items) => listener(items));
    return () => this.listeners.delete(listener);
  },

  notifyQueueChanged() {
    this.getQueueItems().then((items) => {
      this.listeners.forEach((listener) => {
        try {
          listener(items);
        } catch (e) {
          console.warn('[SyncManager] Error in listener:', e);
        }
      });
      window.dispatchEvent(new CustomEvent('offlineQueueChanged', { detail: { items } }));
    });
  },

  // Recovers pending entries on launch, purges >24h stale items, requests persistent storage, binds network listeners
  async initAutoSync(): Promise<void> {
    if (this.autoSyncInitialized) return;
    this.autoSyncInitialized = true;
    await this.requestPersistentStorage();
    await this.initDB();

    // Story E502-S2: Discard any unsynced queue items older than 24 hours on startup
    await this.purgeStaleQueueItems();

    // Recover queue from IndexedDB on launch: reset any items left in 'SYNCING' state back to 'PENDING_LOCAL',
    // and clean up any leftover PERMANENT_FAILURE entries
    const items = await this.getQueueItems();
    for (const item of items) {
      if (item.syncStatus === 'PERMANENT_FAILURE' && typeof item.id === 'number') {
        await this.removeItem(item.id);
      } else if (item.syncStatus === 'SYNCING') {
        item.syncStatus = 'PENDING_LOCAL';
        await this.updateItem(item);
      }
    }

    // Auto-flush when network is restored
    window.addEventListener('online', () => {
      console.log('[SyncManager] Network restored! Auto-flushing offline queue...');
      this.syncPendingData();
    });

    window.addEventListener('offline', () => {
      console.log('[SyncManager] Device went offline. Queueing writes to IndexedDB.');
      this.notifyQueueChanged();
    });

    // Initial flush if online on boot
    if (navigator.onLine) {
      this.syncPendingData();
    }

    // Background heartbeat check (every 2 minutes)
    setInterval(() => {
      if (navigator.onLine && !this.isSyncingNow) {
        this.syncPendingData();
      }
    }, 2 * 60 * 1000);
  },
};
