// src/components/OfflineSyncBanner.tsx
import React, { useState, useEffect, useRef } from 'react';
import {
  WifiOff,
  RefreshCw,
  AlertTriangle,
  HardDrive,
  Clock,
  Database,
  Loader2,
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

interface Props {
  tenantId?: string;
  className?: string;
}

export const OfflineSyncBanner: React.FC<Props> = ({ tenantId, className = '' }) => {
  const { toast } = useToast();
  const { user, profile, activeRole, loading } = useAuth();
  const [queueItems, setQueueItems] = useState<OfflineQueueItem[]>([]);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [showOfflineTooltip, setShowOfflineTooltip] = useState(false);
  const [isQueueModalOpen, setIsQueueModalOpen] = useState(false);
  const tooltipTimerRef = useRef<number | null>(null);

  const canShowBanner = !loading && canViewSyncBanner({ user, profile, activeRole });
  const effectiveTenantId = tenantId || profile?.tenantId;

  useEffect(() => {
    if (!canShowBanner) return;

    const handleOnline = () => {
      setIsOnline(true);
      setShowOfflineTooltip(false);
      syncService.flushQueue({ tenantId: effectiveTenantId });
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const handleSyncStatus = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.syncing !== undefined) {
        setIsSyncing(detail.syncing);
      }
    };
    window.addEventListener('syncStatus', handleSyncStatus);

    const unsubscribe = syncService.subscribe((items) => {
      setQueueItems(items);
    });

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('syncStatus', handleSyncStatus);
      if (tooltipTimerRef.current) {
        window.clearTimeout(tooltipTimerRef.current);
      }
      unsubscribe();
    };
  }, [canShowBanner, effectiveTenantId]);

  // Story E503-S1: Hide inline sync banner for unauthenticated users and non-admin roles (e.g. WORKER)
  if (!canShowBanner) {
    return null;
  }

  const scopedQueueItems = filterQueueItemsForRole(queueItems, {
    isAuthenticated: true,
    role: activeRole,
    tenantId: effectiveTenantId,
  });

  const pendingItems = scopedQueueItems.filter(
    (i) => i.syncStatus === 'PENDING_LOCAL' || i.syncStatus === 'SYNCING' || i.syncStatus === 'FAILED'
  );
  const failedItems = scopedQueueItems.filter((i) => i.syncStatus === 'FAILED' || i.syncStatus === 'CONFLICT');
  const staleItems = pendingItems.filter((i) => syncService.isItemStale(i, SYNC_STALE_THRESHOLD_MS));

  // Only render banner if device is offline OR if there are pending/failed items or a sync error
  if (isOnline && pendingItems.length === 0 && failedItems.length === 0 && !syncFailed) {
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

  const handleManualSync = async () => {
    if (pendingItems.length === 0 || isSyncing) return;
    triggerFrontlineHaptic('light');

    if (!isOnline || !navigator.onLine) {
      triggerOfflineTooltip();
      return;
    }

    setSyncFailed(false);
    setShowOfflineTooltip(false);
    setIsSyncing(true);
    try {
      const res = await syncService.flushQueue({ tenantId: effectiveTenantId });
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
    <div className={`space-y-2 ${className}`}>
      {syncFailed && (
        <div
          role="alert"
          className="w-full rounded-2xl p-3 sm:px-4 bg-rose-600 text-white shadow-sm flex items-center justify-between gap-3 text-xs font-semibold"
        >
          <div className="flex items-center gap-2">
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

      {(!isOnline || pendingItems.length > 0 || failedItems.length > 0) && (
        <div
          className={`w-full rounded-2xl p-3.5 sm:px-5 sm:py-3.5 border-2 shadow-sm transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${
            !isOnline
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : failedItems.length > 0
              ? 'bg-rose-50 border-rose-300 text-rose-950'
              : 'bg-blue-50 border-blue-300 text-blue-950'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-bold ${
                !isOnline
                  ? 'bg-amber-500 text-slate-950'
                  : failedItems.length > 0
                  ? 'bg-rose-600 text-white'
                  : 'bg-blue-600 text-white'
              }`}
            >
              {!isOnline ? (
                <WifiOff size={18} />
              ) : isSyncing ? (
                <Loader2 size={18} className="animate-spin" />
              ) : failedItems.length > 0 ? (
                <AlertTriangle size={18} />
              ) : (
                <HardDrive size={18} />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-xs sm:text-sm">
                  {!isOnline
                    ? "You're offline"
                    : isSyncing
                    ? 'Syncing your updates...'
                    : 'Saved on your phone'}
                </span>

                {/* Pending Count */}
                {pendingItems.length > 0 && (
                  <span className="font-semibold text-xs px-2 py-0.5 rounded-md bg-black/10">
                    {pendingItems.length} waiting to sync
                  </span>
                )}

                {/* Stale Warning (>4h shift threshold) */}
                {staleItems.length > 0 && (
                  <span className="inline-flex items-center gap-1 font-semibold text-[11px] px-2 py-0.5 rounded-md bg-rose-600 text-white">
                    <Clock size={11} />
                    <span>{staleItems.length} waiting &gt;4h</span>
                  </span>
                )}

                {/* Failed Items Warning */}
                {failedItems.length > 0 && (
                  <span className="font-semibold text-[11px] px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-300">
                    {failedItems.length} need review
                  </span>
                )}
              </div>

              <p className="text-xs opacity-80 mt-0.5">
                {!isOnline
                  ? "Your check-ins are saved on your phone and will sync automatically when you're back online."
                  : isSyncing
                  ? 'Sending your saved check-ins now.'
                  : failedItems.length > 0
                  ? 'Some saved entries need your manager to review them.'
                  : 'Tap Sync Now to send your saved updates.'}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            {pendingItems.length > 0 && (
              <div className="relative">
                <button
                  onClick={handleManualSync}
                  disabled={isSyncing}
                  aria-disabled={!isOnline}
                  type="button"
                  title={
                    !isOnline
                      ? 'You are offline. Sync will happen automatically when you reconnect.'
                      : `Sync Now (${pendingItems.length})`
                  }
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 text-slate-900 font-bold text-xs border border-slate-300 shadow-xs flex items-center gap-1.5 active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  {isSyncing ? (
                    <>
                      <Loader2 size={13} className="animate-spin text-blue-600" />
                      <span>Syncing...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw size={13} className="text-slate-600" />
                      <span>Sync Now ({pendingItems.length})</span>
                    </>
                  )}
                </button>

                {showOfflineTooltip && (
                  <div
                    role="tooltip"
                    className="absolute right-0 top-full mt-2 w-64 p-3 rounded-xl bg-slate-900 text-white text-xs leading-relaxed shadow-xl border border-slate-700 z-50"
                  >
                    You are offline. Sync will happen automatically when you reconnect.
                  </div>
                )}
              </div>
            )}

            {scopedQueueItems.length > 0 && (
              <button
                onClick={() => {
                  triggerFrontlineHaptic('light');
                  setIsQueueModalOpen(true);
                }}
                type="button"
                className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-xs flex items-center gap-1.5 active:scale-95 cursor-pointer"
              >
                <Database size={13} />
                <span>View Saved</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Offline Queue Modal */}
      <OfflineQueueModal
        isOpen={isQueueModalOpen}
        onClose={() => setIsQueueModalOpen(false)}
        tenantId={effectiveTenantId}
      />
    </div>
  );
};

