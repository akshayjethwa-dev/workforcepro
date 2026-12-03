// src/components/OfflineBanner.tsx
import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  WifiOff,
  RefreshCw,
  AlertTriangle,
  Database,
  Clock,
  HardDrive,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  syncService,
  SYNC_STALE_THRESHOLD_MS,
  canViewSyncBanner,
  filterQueueItemsForRole,
} from '../services/syncService';
import { OfflineQueueItem } from '../types/index';
import { OfflineQueueModal } from './OfflineQueueModal';
import { triggerFrontlineHaptic } from '../utils/frontlineTouch';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';

export const OfflineBanner: React.FC = () => {
  const location = useLocation();
  const { toast } = useToast();
  const { user, profile, activeRole, loading } = useAuth();
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [queueItems, setQueueItems] = useState<OfflineQueueItem[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [showOfflineTooltip, setShowOfflineTooltip] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const tooltipTimerRef = useRef<number | null>(null);

  const isWorkerPortalRoute =
    /^\/w(\/|$)/i.test(location.pathname) ||
    new URLSearchParams(location.search).has('w') ||
    new URLSearchParams(location.search).has('token');

  // Story E503-S1: Visible ONLY when authenticated with TENANT_ADMIN, MANAGER, or FINANCE role.
  // Hidden completely for unauthenticated users (e.g. worker magic links) and WORKER role.
  // Edge case: If an authenticated manager opens a magic link in the same session to test,
  // canShowBanner remains true; if viewing unauthenticated as a worker, it is hidden.
  const canShowBanner = !loading && canViewSyncBanner({ user, profile, activeRole });
  const tenantId = profile?.tenantId;

  // Keep syncService aware of current auth/role context so admin-only MAGIC_LINK writes
  // never execute or emit admin error toasts during unauthenticated/worker sessions.
  useEffect(() => {
    if (loading) return;
    const isAuthenticated = Boolean(user && profile);
    syncService.setActiveSessionContext({
      isAuthenticated,
      role: isAuthenticated ? activeRole : null,
      tenantId: isAuthenticated ? profile?.tenantId : undefined,
    });
    if (canShowBanner && typeof navigator !== 'undefined' && navigator.onLine) {
      void syncService.syncPendingData({ tenantId: profile?.tenantId });
    }
  }, [user, profile, activeRole, loading, canShowBanner]);

  // Always initialize background auto-sync engine so worker punches/expenses still sync
  // seamlessly even when the global admin sync banner is hidden.
  useEffect(() => {
    syncService.initAutoSync();

    const unsubscribe = syncService.subscribe((items) => {
      setQueueItems(items);
    });

    const handleOnline = () => {
      setIsOffline(false);
      setShowOfflineTooltip(false);
      if (syncService.canCurrentSessionSyncAdminEntities()) {
        syncService.flushQueue({ tenantId: syncService.sessionContext.tenantId });
      }
    };
    const handleOffline = () => setIsOffline(true);

    const handleSyncStatus = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && typeof detail.syncing === 'boolean') {
        setIsSyncing(detail.syncing);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('syncStatus', handleSyncStatus);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('syncStatus', handleSyncStatus);
      if (tooltipTimerRef.current) {
        window.clearTimeout(tooltipTimerRef.current);
      }
      unsubscribe();
    };
  }, []);

  if (!canShowBanner) {
    return null;
  }

  const scopedQueueItems = filterQueueItemsForRole(queueItems, {
    isAuthenticated: true,
    role: activeRole,
    tenantId,
  });

  const pendingItems = scopedQueueItems.filter(
    (i) => i.syncStatus === 'PENDING_LOCAL' || i.syncStatus === 'SYNCING' || i.syncStatus === 'FAILED'
  );
  const failedItems = scopedQueueItems.filter(
    (i) => i.syncStatus === 'FAILED' || i.syncStatus === 'CONFLICT'
  );
  const staleItems = pendingItems.filter((i) =>
    syncService.isItemStale(i, SYNC_STALE_THRESHOLD_MS)
  );

  // Don't render banner if online and nothing is pending/failed/error
  if (!isOffline && pendingItems.length === 0 && failedItems.length === 0 && !isSyncing && !syncFailed) {
    return null;
  }

  const triggerOfflineTooltip = () => {
    setShowOfflineTooltip(true);
    if (tooltipTimerRef.current) {
      window.clearTimeout(tooltipTimerRef.current);
    }
    tooltipTimerRef.current = window.setTimeout(() => {
      setShowOfflineTooltip(false);
    }, 4500);
  };

  const handleManualSync = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (pendingItems.length === 0 || isSyncing) return;
    triggerFrontlineHaptic('light');

    if (isOffline || !navigator.onLine) {
      triggerOfflineTooltip();
      return;
    }

    setSyncFailed(false);
    setShowOfflineTooltip(false);
    setIsSyncing(true);
    try {
      const res = await syncService.flushQueue({ tenantId });
      if (res.offline) {
        triggerOfflineTooltip();
      } else if (res.success) {
        setSyncFailed(false);
        if (!res.skippedEmpty) {
          toast.success('All data synced.');
        }
      } else if (res.permanentFailureCount > 0 && res.failedCount === 0 && res.remainingPendingCount === 0) {
        // Permanent failures were removed from the queue and surfaced via the dedicated error toast
        setSyncFailed(false);
      } else {
        setSyncFailed(true);
      }
    } catch {
      setSyncFailed(true);
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <>
      <aside
        aria-label="Offline connection notice"
        className="fixed top-0 left-0 right-0 z-50 flex flex-col items-center gap-2 w-full px-3 pt-2 pointer-events-none"
      >
        {syncFailed && (
          <div
            role="alert"
            className="bg-rose-600 text-white rounded-2xl shadow-xl pointer-events-auto px-4 py-2.5 flex items-center justify-between gap-3 max-w-2xl w-full text-xs"
          >
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle size={16} className="shrink-0" />
              <span>Sync failed. Please try again.</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncFailed(false)}
              aria-label="Dismiss sync error"
              className="p-1 rounded-lg hover:bg-white/15 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {(isOffline || pendingItems.length > 0 || failedItems.length > 0 || isSyncing) && (
          <div
            role="status"
            className="bg-slate-900/95 backdrop-blur-md text-white rounded-2xl shadow-2xl border border-slate-700 pointer-events-auto px-4 py-2.5 flex items-center justify-between gap-3 max-w-2xl w-full transition-all duration-300 text-xs"
          >
            {/* Status Icon & Message */}
            <div className="flex items-center gap-2.5 min-w-0">
              {isSyncing ? (
                <div className="flex items-center text-blue-400 font-semibold gap-2 min-w-0">
                  <Loader2 size={16} className="animate-spin shrink-0" />
                  <span className="truncate">
                    Syncing {pendingItems.length} saved {pendingItems.length === 1 ? 'item' : 'items'}...
                  </span>
                </div>
              ) : isOffline ? (
                <div className="flex items-center text-amber-400 font-semibold gap-2 min-w-0">
                  <WifiOff size={18} className="shrink-0" />
                  <span className="truncate">You&apos;re offline</span>
                </div>
              ) : failedItems.length > 0 ? (
                <div className="flex items-center text-rose-400 font-semibold gap-2 min-w-0">
                  <AlertTriangle size={18} className="shrink-0" />
                  <span className="truncate">
                    {failedItems.length} {failedItems.length === 1 ? 'entry needs' : 'entries need'} manager review
                  </span>
                </div>
              ) : (
                <div className="flex items-center text-slate-200 font-semibold gap-2 min-w-0">
                  <HardDrive size={18} className="text-amber-400 shrink-0" />
                  <span className="truncate">
                    {pendingItems.length} {pendingItems.length === 1 ? 'item' : 'items'} waiting to sync
                  </span>
                </div>
              )}

              {/* Context indicator when an authenticated manager previews a worker magic link */}
              {isWorkerPortalRoute && (
                <span
                  title="Visible only because you are signed in as an admin/manager in this browser session. Workers do not see this banner."
                  className="hidden sm:inline-flex items-center gap-1 font-semibold text-[11px] px-2 py-0.5 rounded-lg bg-slate-800 text-slate-300 border border-slate-600 shrink-0"
                >
                  <ShieldCheck size={11} className="text-emerald-400" />
                  <span>Admin Session</span>
                </span>
              )}

              {/* Shift Threshold Alert (>4h unsynced) */}
              {staleItems.length > 0 && (
                <span className="hidden sm:inline-flex items-center gap-1 font-semibold text-[11px] px-2 py-0.5 rounded-lg bg-rose-600 text-white shrink-0">
                  <Clock size={11} />
                  <span>{staleItems.length} waiting &gt;4h</span>
                </span>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2 shrink-0">
              {pendingItems.length > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={handleManualSync}
                    disabled={isSyncing}
                    aria-disabled={isOffline}
                    title={
                      isOffline
                        ? 'You are offline. Sync will happen automatically when you reconnect.'
                        : `Sync Now (${pendingItems.length})`
                    }
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                      isOffline
                        ? 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                        : 'bg-blue-600 hover:bg-blue-500 active:scale-95 text-white'
                    }`}
                  >
                    {isSyncing ? (
                      <>
                        <Loader2 size={13} className="animate-spin" />
                        <span>Syncing...</span>
                      </>
                    ) : (
                      <>
                        <RefreshCw size={13} />
                        <span>Sync Now ({pendingItems.length})</span>
                      </>
                    )}
                  </button>

                  {showOfflineTooltip && (
                    <div
                      role="tooltip"
                      className="absolute right-0 top-full mt-2 w-64 p-3 rounded-xl bg-slate-950 text-white text-xs leading-relaxed shadow-xl border border-slate-700 z-50"
                    >
                      You are offline. Sync will happen automatically when you reconnect.
                    </div>
                  )}
                </div>
              )}

              {scopedQueueItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    triggerFrontlineHaptic('light');
                    setIsModalOpen(true);
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 hover:text-white font-semibold text-xs flex items-center gap-1.5 border border-slate-600 cursor-pointer"
                >
                  <Database size={13} />
                  <span>View ({scopedQueueItems.length})</span>
                </button>
              )}
            </div>
          </div>
        )}
      </aside>

      <OfflineQueueModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        tenantId={tenantId}
      />
    </>
  );
};

export const SyncBanner = OfflineBanner;

