// src/components/WorkerMagicLinkPortalView.tsx
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck, Calendar, Clock, AlertTriangle,
  CheckCircle2, IndianRupee, Smartphone,
  AlertCircle, RefreshCw, Lock, Send, ShieldAlert,
  CalendarClock, ClipboardList, WifiOff, Loader2, X, Pencil
} from 'lucide-react';
import {
  WorkerAccessToken,
  CanonicalMagicLinkScope,
  Worker,
  MonthlyPayroll,
  AttendanceRecord,
  OrgSettings,
  FnfSettlementRecord,
  ShiftConfig,
  OfflineQueueItem,
  PunchCorrectionRequest,
} from '../types/index';
import {
  magicLinkService,
  MagicLinkVerificationErrorCode,
  normalizeMagicLinkScopes,
  routeSegmentToMagicLinkScope,
  formatScopesList,
  formatExactExpiryDate,
  CachedWorkerPortalSnapshot,
} from '../services/magicLinkService';
import {
  workerPortalDataService,
  WorkerShiftRecord,
  getCurrentLocalMonthIso,
  getTodayLocalDateIso,
} from '../services/workerPortalDataService';
import { syncService, filterQueueItemsForRole } from '../services/syncService';
import { expenseService } from '../services/expenseService';
import { ctcSimulatorService } from '../services/ctcSimulatorService';
import { evaluateFnfDeadline } from '../services/fnfService';
import { DeviceBoundPunchView } from './DeviceBoundPunchView';
import { PoshComplaintForm } from './PoshComplaintForm';
import { WorkerExpenseQuickPanel } from './WorkerExpenseQuickPanel';
import { WorkerCorrectionRequestModal } from './WorkerCorrectionRequestModal';
import { PayslipTemplate } from './shared/PayslipTemplate';
import { hasMissingPunchOut, punchCorrectionService } from '../services/punchCorrectionService';
import { formatSignedPayslipAmount, resolvePayslipCurrency } from '../utils/payslipFormatting';
import { useToast } from '../contexts/ToastContext';

interface Props {
  token: string;
  requestedRoute?: string | null;
  onExitToLogin?: () => void;
}

function formatMonthLabel(monthIso: string): string {
  const parts = (monthIso || '').split('-');
  if (parts.length < 2) return monthIso || '';
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  if (Number.isNaN(year) || Number.isNaN(month)) return monthIso;
  const date = new Date(year, month - 1, 1);
  return date.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
}

function formatSimpleValidUntilDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatFriendlyDate(dateIso?: string): string {
  if (!dateIso) return '';
  const parts = dateIso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateIso;
  const d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatAttendanceStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    PRESENT: 'Present',
    HALF_DAY: 'Half Day',
    ABSENT: 'Absent',
    WEEKLY_OFF: 'Weekly Off',
    PUBLIC_HOLIDAY: 'Public Holiday',
    UNPAID_HOLIDAY: 'Holiday',
    HOLIDAY_WORKED: 'Holiday Worked',
    ON_LEAVE: 'On Leave',
  };
  return labels[status] || status.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatShiftTime12h(time24?: string): string {
  if (!time24 || !time24.includes(':')) return time24 || '—';
  const [hStr, mStr] = time24.split(':');
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10);
  if (Number.isNaN(h) || Number.isNaN(m)) return time24;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(hour12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function formatShiftDateMeta(dateIso: string, todayIso: string): {
  weekday: string;
  shortWeekday: string;
  formattedDate: string;
  relativeBadge: 'Today' | 'Tomorrow' | null;
} {
  const parts = (dateIso || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return {
      weekday: dateIso || 'Scheduled',
      shortWeekday: '--',
      formattedDate: dateIso || '',
      relativeBadge: null,
    };
  }
  const d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  const weekday = d.toLocaleDateString('en-GB', { weekday: 'long' });
  const shortWeekday = d.toLocaleDateString('en-GB', { weekday: 'short' }).slice(0, 2);
  const formattedDate = d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  let relativeBadge: 'Today' | 'Tomorrow' | null = null;
  if (dateIso === todayIso) {
    relativeBadge = 'Today';
  } else {
    const todayParts = todayIso.split('-').map(Number);
    if (todayParts.length === 3 && !todayParts.some(Number.isNaN)) {
      const tomorrow = new Date(todayParts[0], todayParts[1] - 1, todayParts[2] + 1);
      const tomorrowIso = getTodayLocalDateIso(tomorrow);
      if (dateIso === tomorrowIso) {
        relativeBadge = 'Tomorrow';
      }
    }
  }

  return { weekday, shortWeekday, formattedDate, relativeBadge };
}

/**
 * Shape-matched Loading Skeleton for the Payslip section (zero layout shift).
 */
const PayslipSectionSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading payslip data"
    className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 animate-pulse"
  >
    <span className="sr-only">Loading your payslip...</span>
    <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-5 border-b border-slate-100 gap-3">
      <div className="space-y-2">
        <div className="h-3 w-36 rounded-md bg-slate-200" />
        <div className="h-6 w-52 rounded-lg bg-slate-200" />
        <div className="h-3.5 w-44 rounded-md bg-slate-100" />
      </div>
      <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-100 w-full sm:w-44 space-y-2">
        <div className="h-2.5 w-20 sm:ml-auto rounded bg-slate-200" />
        <div className="h-8 w-32 sm:ml-auto rounded-lg bg-slate-200" />
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 my-5">
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="bg-slate-50 p-3 rounded-2xl border border-slate-100 space-y-2">
          <div className="h-3 w-16 rounded bg-slate-200" />
          <div className="h-6 w-12 rounded-md bg-slate-200" />
        </div>
      ))}
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
      {[0, 1].map((col) => (
        <div key={col} className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 space-y-3">
          <div className="flex justify-between pb-2 border-b border-slate-200">
            <div className="h-3.5 w-24 rounded bg-slate-200" />
            <div className="h-3.5 w-16 rounded bg-slate-200" />
          </div>
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex justify-between">
              <div className="h-3 w-32 rounded bg-slate-200/80" />
              <div className="h-3 w-14 rounded bg-slate-200" />
            </div>
          ))}
        </div>
      ))}
    </div>

    <div className="mt-5 p-4 rounded-2xl bg-slate-100 flex items-center justify-between">
      <div className="space-y-1.5">
        <div className="h-3 w-32 rounded bg-slate-200" />
        <div className="h-3 w-48 rounded bg-slate-200/70" />
      </div>
      <div className="h-7 w-24 rounded-lg bg-slate-200" />
    </div>
  </div>
);

/**
 * Shape-matched Loading Skeleton for the Schedule section (zero layout shift).
 */
const ScheduleSectionSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading upcoming schedule"
    className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5 animate-pulse"
  >
    <span className="sr-only">Loading your schedule...</span>
    <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-2">
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-slate-200" />
        <div className="h-6 w-48 rounded-lg bg-slate-200" />
      </div>
      <div className="h-7 w-32 rounded-xl bg-slate-100" />
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      {[0, 1, 2].map((idx) => (
        <div key={idx} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100 space-y-2">
          <div className="h-3 w-20 rounded bg-slate-200" />
          <div className="h-5 w-32 rounded bg-slate-200" />
        </div>
      ))}
    </div>

    <div className="space-y-2">
      <div className="h-3 w-40 rounded bg-slate-200 mb-3" />
      {[0, 1, 2, 3, 4].map((row) => (
        <div
          key={row}
          className="p-3 rounded-2xl border border-slate-100 flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-slate-200" />
            <div className="space-y-1.5">
              <div className="h-3.5 w-28 rounded bg-slate-200" />
              <div className="h-2.5 w-20 rounded bg-slate-100" />
            </div>
          </div>
          <div className="space-y-1.5 text-right">
            <div className="h-3.5 w-24 ml-auto rounded bg-slate-200" />
            <div className="h-2.5 w-20 ml-auto rounded bg-slate-100" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

/**
 * Shape-matched Loading Skeleton for the Attendance section (zero layout shift).
 */
const AttendanceSectionSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading current month attendance"
    className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5 animate-pulse"
  >
    <span className="sr-only">Loading your attendance...</span>
    <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-2">
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-slate-200" />
        <div className="h-6 w-56 rounded-lg bg-slate-200" />
      </div>
      <div className="h-7 w-36 rounded-xl bg-slate-100" />
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="p-3 bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
          <div className="h-3 w-16 rounded bg-slate-200" />
          <div className="h-6 w-10 rounded bg-slate-200" />
        </div>
      ))}
    </div>

    <div className="space-y-2">
      <div className="h-3 w-48 rounded bg-slate-200 mb-3" />
      {[0, 1, 2, 3, 4].map((row) => (
        <div
          key={row}
          className="p-3 rounded-2xl border border-slate-100 flex items-center justify-between"
        >
          <div className="flex items-center gap-2.5">
            <div className="space-y-1.5">
              <div className="h-3.5 w-24 rounded bg-slate-200" />
              <div className="h-2.5 w-16 rounded bg-slate-100" />
            </div>
          </div>
          <div className="space-y-1.5 text-right">
            <div className="h-3.5 w-28 ml-auto rounded bg-slate-200" />
            <div className="h-2.5 w-16 ml-auto rounded bg-slate-100" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

/**
 * Full-Portal Loading Skeleton rendered while verifying the link so
 * the portal chrome and content geometry never shift when loaded.
 */
const PortalVerificationSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading worker portal"
    className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 flex flex-col font-sans pb-12"
  >
    <span className="sr-only">Opening your worker portal...</span>

    {/* Header Skeleton */}
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-xs w-full">
      <div className="max-w-3xl mx-auto px-3 sm:px-4 py-3 flex items-center justify-between gap-2 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-slate-200 shrink-0" />
          <div className="space-y-1.5">
            <div className="h-4 w-36 rounded bg-slate-200" />
            <div className="h-3 w-44 rounded bg-slate-100" />
          </div>
        </div>
        <div className="h-8 w-24 rounded-xl bg-slate-100" />
      </div>
    </header>

    {/* Worker Identity Bar Skeleton */}
    <div className="bg-white border-b border-slate-200/80">
      <div className="max-w-3xl mx-auto px-4 py-3 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-pulse">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-slate-200 shrink-0" />
          <div className="space-y-2">
            <div className="h-4 w-44 rounded bg-slate-200" />
            <div className="h-3 w-52 rounded bg-slate-100" />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="h-7 w-28 rounded-xl bg-slate-100" />
          <div className="h-7 w-28 rounded-xl bg-slate-100" />
        </div>
      </div>
    </div>

    {/* Scope Tabs Skeleton */}
    <div className="max-w-3xl mx-auto px-4 mt-4 w-full">
      <div className="bg-slate-200/80 p-1 rounded-2xl flex gap-1 animate-pulse">
        {[0, 1, 2].map((tab) => (
          <div key={tab} className="flex-1 h-9 rounded-xl bg-white/70" />
        ))}
      </div>
    </div>

    {/* Main Content Card Skeleton */}
    <main className="max-w-3xl mx-auto px-4 mt-4 w-full flex-1">
      <PayslipSectionSkeleton />
    </main>

    {/* Footer Skeleton */}
    <footer className="max-w-3xl mx-auto px-4 mt-8 w-full">
      <div className="p-3 bg-white rounded-2xl border border-slate-200/80 animate-pulse space-y-2">
        <div className="h-3.5 w-64 mx-auto rounded bg-slate-200" />
        <div className="h-3 w-52 mx-auto rounded bg-slate-100" />
      </div>
    </footer>
  </div>
);

export const WorkerMagicLinkPortalView: React.FC<Props> = ({ token, requestedRoute, onExitToLogin }) => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [verifying, setVerifying] = useState<boolean>(true);
  const [payslipLoading, setPayslipLoading] = useState<boolean>(false);
  const [attendanceLoading, setAttendanceLoading] = useState<boolean>(false);
  const [scheduleLoading, setScheduleLoading] = useState<boolean>(false);

  const [payslipError, setPayslipError] = useState<string | null>(null);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<MagicLinkVerificationErrorCode | null>(null);
  const [errorHttpStatus, setErrorHttpStatus] = useState<number | null>(null);
  const [errorForbiddenScope, setErrorForbiddenScope] = useState<string | null>(null);
  const [errorAllowedScopes, setErrorAllowedScopes] = useState<CanonicalMagicLinkScope[]>([]);
  const [errorRevocationReason, setErrorRevocationReason] = useState<string | null>(null);
  const [errorExpiresAt, setErrorExpiresAt] = useState<string | null>(null);
  const [errorTokenMeta, setErrorTokenMeta] = useState<WorkerAccessToken | null>(null);
  const [canRetryVerify, setCanRetryVerify] = useState<boolean>(false);
  const [retryCount, setRetryCount] = useState<number>(0);
  const [dataRefreshCount, setDataRefreshCount] = useState<number>(0);

  const [tokenRecord, setTokenRecord] = useState<WorkerAccessToken | null>(null);
  const [worker, setWorker] = useState<Worker | null>(null);
  const [hasVerifiedWorkerDoc, setHasVerifiedWorkerDoc] = useState<boolean>(false);
  const [tenantWorkers, setTenantWorkers] = useState<Worker[]>([]);
  const [payroll, setPayroll] = useState<MonthlyPayroll | null>(null);
  const [payrollHistory, setPayrollHistory] = useState<MonthlyPayroll[]>([]);
  const [fnfRecord, setFnfRecord] = useState<FnfSettlementRecord | null>(null);
  const [offCycleFnfPayrolls, setOffCycleFnfPayrolls] = useState<MonthlyPayroll[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [attendanceMonth, setAttendanceMonth] = useState<string>(getCurrentLocalMonthIso());
  const [upcomingShifts, setUpcomingShifts] = useState<WorkerShiftRecord[]>([]);
  const [scheduleFromDate, setScheduleFromDate] = useState<string>(getTodayLocalDateIso());
  const [orgSettings, setOrgSettings] = useState<OrgSettings | null>(null);
  const [tenantBranding, setTenantBranding] = useState<{ appName: string; primaryColor: string; logoUrl?: string }>({
    appName: 'WorkForce Pro',
    primaryColor: '#2563eb'
  });

  const [activeTab, setActiveTab] = useState<CanonicalMagicLinkScope | null>(null);
  const [consentDecision, setConsentDecision] = useState<'SENT_WHATSAPP' | 'ACKNOWLEDGED' | 'DISPUTED' | undefined>(undefined);
  const [consentRespondedAt, setConsentRespondedAt] = useState<string | undefined>(undefined);
  const [workerNote, setWorkerNote] = useState<string>('');
  const [submittingConsent, setSubmittingConsent] = useState<boolean>(false);
  const [isFlaggedMultiDevice, setIsFlaggedMultiDevice] = useState<boolean>(false);
  const [isCachedOffline, setIsCachedOffline] = useState<boolean>(false);
  const [cachedAtIso, setCachedAtIso] = useState<string | null>(null);
  const [isRevokedGracefully, setIsRevokedGracefully] = useState<boolean>(false);
  const [revokedOverlayMessage, setRevokedOverlayMessage] = useState<string>('This link has been disabled.');
  const [sendingRenewal, setSendingRenewal] = useState<boolean>(false);
  const [renewalSent, setRenewalSent] = useState<boolean>(false);

  // Track genuinely un-synced offline items (PENDING_LOCAL punches / expense claims) so "Sync Now (N)" ONLY appears when pending > 0
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isSyncingOffline, setIsSyncingOffline] = useState<boolean>(false);
  const [syncFailed, setSyncFailed] = useState<boolean>(false);
  const [showOfflineSyncTooltip, setShowOfflineSyncTooltip] = useState<boolean>(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const payslipRef = useRef<HTMLDivElement>(null);
  const activeAttemptIdRef = useRef<number>(0);
  const activeDataAttemptIdRef = useRef<number>(0);
  const hydratedFromOfflineSnapshotRef = useRef<boolean>(false);
  const offlineTooltipTimerRef = useRef<number | null>(null);
  const manualSyncInFlightRef = useRef<boolean>(false);
  const prevPendingCountRef = useRef<number>(0);
  const toastRef = useRef(toast);
  toastRef.current = toast;

  // Worker Punch Correction Request state (P0 + E2 offline queue)
  const [correctionModalRecord, setCorrectionModalRecord] = useState<AttendanceRecord | null>(null);
  const [workerCorrectionRequests, setWorkerCorrectionRequests] = useState<PunchCorrectionRequest[]>([]);

  useEffect(() => {
    const tenantId = tokenRecord?.tenantId;
    const workerId = tokenRecord?.workerId;
    if (!tenantId || !workerId) {
      setWorkerCorrectionRequests([]);
      return;
    }
    const refreshRequests = () => {
      setWorkerCorrectionRequests(
        punchCorrectionService.getWorkerCorrectionRequests(tenantId, workerId)
      );
    };
    refreshRequests();
    window.addEventListener('workerCorrectionRequestsUpdated', refreshRequests);
    window.addEventListener('attendanceUpdated', refreshRequests);
    return () => {
      window.removeEventListener('workerCorrectionRequestsUpdated', refreshRequests);
      window.removeEventListener('attendanceUpdated', refreshRequests);
    };
  }, [tokenRecord?.tenantId, tokenRecord?.workerId]);

  // Authoritative scopes for this verified link (never cached in localStorage)
  const allowedScopes = useMemo<CanonicalMagicLinkScope[]>(() => {
    if (!tokenRecord) return [];
    return normalizeMagicLinkScopes(tokenRecord.scopes, tokenRecord.scope);
  }, [tokenRecord]);

  const allowedScopesKey = allowedScopes.join('|');

  const triggerOfflineSyncTooltip = () => {
    setShowOfflineSyncTooltip(true);
    if (offlineTooltipTimerRef.current) {
      window.clearTimeout(offlineTooltipTimerRef.current);
    }
    offlineTooltipTimerRef.current = window.setTimeout(() => {
      setShowOfflineSyncTooltip(false);
    }, 4500);
  };

  // On load and on queue updates, check local offline queue for any PENDING_LOCAL punches or expense claims
  useEffect(() => {
    const computePendingCount = (queueItems: OfflineQueueItem[]) => {
      const workerId = tokenRecord?.workerId;
      const tenantId = tokenRecord?.tenantId;

      const workerScopedItems = filterQueueItemsForRole(queueItems, {
        isAuthenticated: false,
        role: 'WORKER',
        tenantId,
        workerId,
      });

      const pendingIds = new Set<string>();
      workerScopedItems.forEach((item) => {
        const isPending =
          item.syncStatus === 'PENDING_LOCAL' ||
          item.syncStatus === 'SYNCING' ||
          item.syncStatus === 'FAILED';
        if (!isPending) return;
        pendingIds.add(item.recordId || String(item.id ?? pendingIds.size));
      });

      if (tenantId && workerId) {
        const localClaims = expenseService
          .getClaimsForWorker(tenantId, workerId)
          .filter((c) => c.status === 'PENDING_LOCAL');
        localClaims.forEach((claim) => pendingIds.add(claim.id));

        const localCorrections = punchCorrectionService
          .getWorkerCorrectionRequests(tenantId, workerId)
          .filter((r) => r.status === 'PENDING_LOCAL');
        localCorrections.forEach((req) => pendingIds.add(req.id));
      }

      const nextCount = pendingIds.size;
      const prevCount = prevPendingCountRef.current;
      prevPendingCountRef.current = nextCount;
      setPendingSyncCount(nextCount);

      if (nextCount === 0) {
        setSyncFailed(false);
        setShowOfflineSyncTooltip(false);
        // If background reconnect auto-sync cleared previously queued items, confirm with toast
        if (prevCount > 0 && !manualSyncInFlightRef.current && navigator.onLine) {
          toastRef.current.success('All data synced.');
        }
      }
    };

    let latestQueueItems: OfflineQueueItem[] = [];
    // Immediately check local IndexedDB queue on load and subscribe to live updates
    const unsubscribe = syncService.subscribe((items) => {
      latestQueueItems = items;
      computePendingCount(items);
    });

    const onExpenseChange = () => computePendingCount(latestQueueItems);
    const onOnline = () => {
      setIsOnline(true);
      setShowOfflineSyncTooltip(false);
    };
    const onOffline = () => setIsOnline(false);
    const onSyncStatus = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && typeof detail.syncing === 'boolean') {
        setIsSyncingOffline(detail.syncing);
      }
    };

    window.addEventListener('expenseClaimsChanged', onExpenseChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('syncStatus', onSyncStatus);

    return () => {
      unsubscribe();
      if (offlineTooltipTimerRef.current) {
        window.clearTimeout(offlineTooltipTimerRef.current);
      }
      window.removeEventListener('expenseClaimsChanged', onExpenseChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('syncStatus', onSyncStatus);
    };
  }, [tokenRecord?.tenantId, tokenRecord?.workerId]);

  const handleSyncNow = async () => {
    if (pendingSyncCount === 0 || isSyncingOffline || !tokenRecord?.workerId) return;

    // Edge Case: Worker taps "Sync Now" while offline -> show tooltip
    if (!isOnline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      triggerOfflineSyncTooltip();
      return;
    }

    setSyncFailed(false);
    setShowOfflineSyncTooltip(false);
    setIsSyncingOffline(true);
    manualSyncInFlightRef.current = true;

    try {
      const result = await syncService.flushQueue({
        workerId: tokenRecord.workerId,
        tenantId: tokenRecord.tenantId,
      });

      if (result.offline) {
        triggerOfflineSyncTooltip();
      } else if (result.success) {
        setSyncFailed(false);
        if (!result.skippedEmpty) {
          toast.success('All data synced.');
          setDataRefreshCount((c) => c + 1);
        }
      } else if (
        result.permanentFailureCount > 0 &&
        result.failedCount === 0 &&
        result.remainingPendingCount === 0
      ) {
        setSyncFailed(false);
      } else {
        setSyncFailed(true);
      }
    } catch {
      setSyncFailed(true);
    } finally {
      setIsSyncingOffline(false);
      manualSyncInFlightRef.current = false;
    }
  };

  // Real-time lifecycle & live scope polling (within 10s of manager revocation or scope edit)
  useEffect(() => {
    if (!token || error) return;
    const interval = setInterval(async () => {
      const st = await magicLinkService.checkTokenStatus(token);
      if (
        !st.active &&
        st.errorCode !== 'FIRESTORE_READ_ERROR' &&
        st.errorCode !== 'NETWORK_TIMEOUT'
      ) {
        if (st.errorCode === 'EMPTY_SCOPE') {
          setError('This link has no permissions. Please contact your manager.');
          setErrorCode('EMPTY_SCOPE');
          setErrorHttpStatus(403);
          setErrorAllowedScopes([]);
          setTokenRecord(null);
          setPayroll(null);
          setPayrollHistory([]);
          setAttendance([]);
          setUpcomingShifts([]);
          return;
        }
        setRevokedOverlayMessage(
          st.error ||
            (st.errorCode === 'REVOKED'
              ? 'This link has been disabled.'
              : 'This link has expired. Ask your manager for a new one.')
        );
        setIsRevokedGracefully(true);
        return;
      }

      if (st.active && st.tokenRecord && Array.isArray(st.scopes)) {
        const nextScopes = st.scopes;
        setTokenRecord((prev) => {
          if (!prev) return st.tokenRecord || prev;
          const prevScopes = normalizeMagicLinkScopes(prev.scopes, prev.scope);
          const changed =
            prevScopes.length !== nextScopes.length ||
            prevScopes.some((s, idx) => s !== nextScopes[idx]);
          return changed ? { ...prev, scopes: nextScopes, scope: nextScopes[0] } : prev;
        });

        if (!nextScopes.includes('PAYSLIP')) {
          setPayroll(null);
          setPayrollHistory([]);
          setFnfRecord(null);
          setOffCycleFnfPayrolls([]);
        }
        if (!nextScopes.includes('ATTENDANCE') && !nextScopes.includes('PAYSLIP')) {
          setAttendance([]);
        }
        if (!nextScopes.includes('SCHEDULE')) {
          setUpcomingShifts([]);
        }
        setActiveTab((curr) => (curr && nextScopes.includes(curr) ? curr : nextScopes[0] || null));
      }
    }, 10000); // 10s polling interval

    return () => clearInterval(interval);
  }, [token, error]);

  // Phase 1: Verify MagicLink token directly against Firestore
  useEffect(() => {
    const attemptId = ++activeAttemptIdRef.current;

    // 10-second verification timeout safeguard
    const timeoutId = setTimeout(() => {
      if (activeAttemptIdRef.current !== attemptId) return;
      activeAttemptIdRef.current += 1;
      setError('Unable to verify link. Please check your connection.');
      setErrorCode('NETWORK_TIMEOUT');
      setErrorHttpStatus(503);
      setCanRetryVerify(true);
      setTokenRecord(null);
      setVerifying(false);
    }, 10000);

    async function verifyMagicLink() {
      setVerifying(true);
      setError(null);
      setErrorCode(null);
      setErrorHttpStatus(null);
      setErrorForbiddenScope(null);
      setErrorAllowedScopes([]);
      setErrorRevocationReason(null);
      setErrorExpiresAt(null);
      setErrorTokenMeta(null);
      setCanRetryVerify(false);
      setIsCachedOffline(false);
      setCachedAtIso(null);
      hydratedFromOfflineSnapshotRef.current = false;
      setPayroll(null);
      setPayrollHistory([]);
      setFnfRecord(null);
      setOffCycleFnfPayrolls([]);
      setAttendance([]);
      setUpcomingShifts([]);
      setWorker(null);
      setHasVerifiedWorkerDoc(false);

      try {
        const verification = await magicLinkService.verifyAndTrackAccess(
          token,
          undefined,
          requestedRoute
        );
        if (activeAttemptIdRef.current !== attemptId) return;

        if (!verification.isValid || !verification.tokenRecord) {
          setError(verification.error || 'Invalid or expired magic link.');
          setErrorCode(verification.errorCode || null);
          setErrorHttpStatus(verification.httpStatus || null);
          setErrorForbiddenScope(verification.forbiddenScope || null);
          setErrorAllowedScopes(verification.allowedScopes || []);
          setErrorRevocationReason(verification.revocationReason || null);
          setErrorExpiresAt(verification.expiresAt || null);
          setErrorTokenMeta(verification.tokenRecord || null);
          setCanRetryVerify(Boolean(verification.canRetry));
          setTokenRecord(null);
          setVerifying(false);
          return;
        }

        const tRecord = verification.tokenRecord;
        const verifiedScopes = verification.allowedScopes || normalizeMagicLinkScopes(tRecord.scopes, tRecord.scope);

        if (verifiedScopes.length === 0) {
          setError('This link has no permissions. Please contact your manager.');
          setErrorCode('EMPTY_SCOPE');
          setErrorHttpStatus(403);
          setErrorAllowedScopes([]);
          setErrorTokenMeta(tRecord);
          setTokenRecord(null);
          setVerifying(false);
          return;
        }

        if (activeAttemptIdRef.current !== attemptId) return;
        setTokenRecord({ ...tRecord, scopes: verifiedScopes, scope: verifiedScopes[0] });
        setIsFlaggedMultiDevice(verification.isFlagged || false);

        // If verified offline against a previously cached real portal snapshot, hydrate directly (no dummy data)
        if (verification.isCachedOffline) {
          setIsCachedOffline(true);
          setCachedAtIso(verification.cachedAt || verification.cachedPortalSnapshot?.cachedAt || null);
          const snap = verification.cachedPortalSnapshot;
          if (snap) {
            hydratedFromOfflineSnapshotRef.current = true;
            if (snap.worker) {
              setWorker(snap.worker as Worker);
              setHasVerifiedWorkerDoc(true);
            }
            if (snap.tenantBranding) {
              setTenantBranding(snap.tenantBranding);
            }
            if (snap.orgSettings) {
              setOrgSettings(snap.orgSettings as OrgSettings);
            }
            if (verifiedScopes.includes('PAYSLIP')) {
              setPayroll((snap.payroll as MonthlyPayroll) || null);
              setPayrollHistory(Array.isArray(snap.payrollHistory) ? (snap.payrollHistory as MonthlyPayroll[]) : []);
              setFnfRecord((snap.fnfRecord as FnfSettlementRecord) || null);
              setOffCycleFnfPayrolls(
                Array.isArray(snap.offCycleFnfPayrolls) ? (snap.offCycleFnfPayrolls as MonthlyPayroll[]) : []
              );
            }
            if (verifiedScopes.includes('ATTENDANCE') || verifiedScopes.includes('PAYSLIP')) {
              setAttendance(Array.isArray(snap.attendance) ? (snap.attendance as AttendanceRecord[]) : []);
              if (snap.attendanceMonth) setAttendanceMonth(snap.attendanceMonth);
            }
            if (verifiedScopes.includes('SCHEDULE')) {
              setUpcomingShifts(Array.isArray(snap.upcomingShifts) ? (snap.upcomingShifts as WorkerShiftRecord[]) : []);
              if (snap.scheduleFromDate) setScheduleFromDate(snap.scheduleFromDate);
            }
          }
        }

        // Select requested permitted tab or first permitted scope
        const normalizedReq = routeSegmentToMagicLinkScope(requestedRoute);
        const initialTab =
          normalizedReq && verifiedScopes.includes(normalizedReq)
            ? normalizedReq
            : verifiedScopes[0];
        setActiveTab(initialTab);

        if (tRecord.restructureSummary) {
          setConsentDecision(tRecord.restructureSummary.consentStatus);
          setConsentRespondedAt(tRecord.restructureSummary.respondedAt);
          if (tRecord.restructureSummary.workerNote) {
            setWorkerNote(tRecord.restructureSummary.workerNote);
          }
        }
      } catch (err: any) {
        if (activeAttemptIdRef.current !== attemptId) return;
        console.error('Portal verification failed:', err);
        const msg = String(err?.message || '').toLowerCase();
        const isNetTimeout =
          msg.includes('timed out') || msg.includes('timeout') || msg.includes('network') || msg.includes('offline');
        setError(
          isNetTimeout
            ? 'Unable to verify link. Please check your connection.'
            : err?.message || 'Unable to verify link. Please check your connection.'
        );
        setErrorCode(isNetTimeout ? 'NETWORK_TIMEOUT' : 'FIRESTORE_READ_ERROR');
        setCanRetryVerify(true);
      } finally {
        clearTimeout(timeoutId);
        if (activeAttemptIdRef.current === attemptId) {
          setVerifying(false);
        }
      }
    }

    verifyMagicLink();

    return () => {
      clearTimeout(timeoutId);
      activeAttemptIdRef.current += 1;
    };
  }, [token, requestedRoute, retryCount]);

  // Phase 2: Firestore-Backed Data Fetching strictly scoped by workerId & tenantId from MagicLink document
  useEffect(() => {
    if (!tokenRecord?.tenantId || !tokenRecord?.workerId || allowedScopes.length === 0) {
      return;
    }

    // If verified from an offline cached snapshot and device is still offline on initial load,
    // keep the real cached snapshot intact without overwriting it with network errors.
    if (
      hydratedFromOfflineSnapshotRef.current &&
      dataRefreshCount === 0 &&
      typeof navigator !== 'undefined' &&
      !navigator.onLine
    ) {
      setPayslipLoading(false);
      setAttendanceLoading(false);
      setScheduleLoading(false);
      return;
    }

    const dataAttemptId = ++activeDataAttemptIdRef.current;
    const { tenantId, workerId, workerName, workerPhone, shiftId, tokenHash } = tokenRecord;
    const canAccessPayslip = allowedScopes.includes('PAYSLIP');
    const canAccessAttendance = allowedScopes.includes('ATTENDANCE');
    const canAccessSchedule = allowedScopes.includes('SCHEDULE');
    const canAccessPosh = allowedScopes.includes('POSH_COMPLAINT');

    const currentMonthIso = getCurrentLocalMonthIso();
    const todayIso = getTodayLocalDateIso();
    setAttendanceMonth(currentMonthIso);
    setScheduleFromDate(todayIso);

    if (canAccessPayslip) {
      setPayslipLoading(true);
      setPayslipError(null);
    }
    if (canAccessAttendance || canAccessPayslip) {
      setAttendanceLoading(true);
      setAttendanceError(null);
    }
    if (canAccessSchedule) {
      setScheduleLoading(true);
      setScheduleError(null);
    }

    // Collect real fetched results so we can save a verified offline cache snapshot
    let fetchedWorkerSnapshot: Worker | null = null;
    let fetchedBrandingSnapshot: { appName: string; primaryColor: string; logoUrl?: string } | null = null;
    let fetchedOrgSettingsSnapshot: OrgSettings | null = null;
    let fetchedPayrollSnapshot: MonthlyPayroll | null = null;
    let fetchedPayrollHistorySnapshot: MonthlyPayroll[] = [];
    let fetchedFnfSnapshot: FnfSettlementRecord | null = null;
    let fetchedOffCycleFnfSnapshot: MonthlyPayroll[] = [];
    let fetchedAttendanceSnapshot: AttendanceRecord[] = [];
    let fetchedAttendanceMonthSnapshot = currentMonthIso;
    let fetchedShiftsSnapshot: WorkerShiftRecord[] = [];
    let fetchedScheduleFromDateSnapshot = todayIso;
    let hadOnlineDataSuccess = false;

    // 1. Worker profile & tenant branding / settings from Firestore
    const loadIdentityAndSettings = async () => {
      const [fetchedWorker, tenantCtx] = await Promise.all([
        workerPortalDataService.fetchWorkerProfile(tenantId, workerId),
        workerPortalDataService.fetchTenantBrandingAndSettings(tenantId),
      ]);
      if (activeDataAttemptIdRef.current !== dataAttemptId) return;

      if (fetchedWorker) {
        setWorker(fetchedWorker);
        setHasVerifiedWorkerDoc(true);
        fetchedWorkerSnapshot = fetchedWorker;
        hadOnlineDataSuccess = true;
      } else if (!hydratedFromOfflineSnapshotRef.current) {
        setHasVerifiedWorkerDoc(false);
        // Minimal identity metadata derived strictly from the verified MagicLink document (no fabricated wages)
        setWorker({
          id: workerId,
          tenantId,
          name: workerName || 'Worker',
          phone: workerPhone || '',
          status: 'ACTIVE',
          dob: '',
          gender: 'Other',
          category: 'Daily Wage',
          department: '',
          designation: '',
          joinedDate: '',
          shiftId: shiftId || '',
          wageConfig: {
            type: 'DAILY',
            amount: 0,
            overtimeEligible: false,
            workingDaysPerMonth: 26,
            allowances: { travel: 0, food: 0, nightShift: 0 },
          },
        });
      }

      if (tenantCtx.branding) {
        setTenantBranding(tenantCtx.branding);
        fetchedBrandingSnapshot = tenantCtx.branding;
        hadOnlineDataSuccess = true;
      }
      if (tenantCtx.orgSettings) {
        setOrgSettings(tenantCtx.orgSettings);
        fetchedOrgSettingsSnapshot = tenantCtx.orgSettings;
      }
    };

    // 2. Payslip: Query `payroll_records` for the latest pay period matching workerId & tenantId
    const loadPayslip = async () => {
      if (!canAccessPayslip) return;
      try {
        const [payslipResult, fnfResult] = await Promise.all([
          workerPortalDataService.fetchLatestWorkerPayslip(tenantId, workerId),
          workerPortalDataService.fetchWorkerFnfData(tenantId, workerId),
        ]);
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;

        setFnfRecord(fnfResult.fnfRecord);
        setOffCycleFnfPayrolls(fnfResult.offCyclePayrolls);
        setPayrollHistory(payslipResult.history);
        fetchedFnfSnapshot = fnfResult.fnfRecord;
        fetchedOffCycleFnfSnapshot = fnfResult.offCyclePayrolls;
        fetchedPayrollHistorySnapshot = payslipResult.history;

        if (payslipResult.error) {
          setPayslipError(payslipResult.error);
          if (!hydratedFromOfflineSnapshotRef.current) {
            setPayroll(null);
          }
        } else {
          const targetMonth = tokenRecord.targetMonth;
          if (targetMonth) {
            const matchedRegular = payslipResult.history.find((p) => p.month === targetMonth) || null;
            const matchedFnf =
              fnfResult.offCyclePayrolls.find((p) => p.month === targetMonth) || null;
            const resolvedTarget = matchedRegular || matchedFnf;
            setPayroll(resolvedTarget);
            fetchedPayrollSnapshot = resolvedTarget;
            hadOnlineDataSuccess = true;
          } else if (payslipResult.latest) {
            setPayroll(payslipResult.latest);
            fetchedPayrollSnapshot = payslipResult.latest;
            hadOnlineDataSuccess = true;
          } else if (fnfResult.offCyclePayrolls.length > 0) {
            setPayroll(fnfResult.offCyclePayrolls[0]);
            fetchedPayrollSnapshot = fnfResult.offCyclePayrolls[0];
            hadOnlineDataSuccess = true;
          } else {
            setPayroll(null);
            hadOnlineDataSuccess = true;
          }
        }
      } catch (err: any) {
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;
        setPayslipError(err?.message || 'Unable to load payslip records.');
        if (!hydratedFromOfflineSnapshotRef.current) {
          setPayroll(null);
        }
      } finally {
        if (activeDataAttemptIdRef.current === dataAttemptId) {
          setPayslipLoading(false);
        }
      }
    };

    // 3. Attendance: Query `attendance` collection for the current month filtered by workerId & tenantId
    const loadAttendance = async () => {
      if (!canAccessAttendance && !canAccessPayslip) return;
      try {
        const attResult = await workerPortalDataService.fetchCurrentMonthWorkerAttendance(
          tenantId,
          workerId,
          currentMonthIso
        );
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;

        setAttendanceMonth(attResult.month);
        fetchedAttendanceMonthSnapshot = attResult.month;
        if (attResult.error) {
          setAttendanceError(attResult.error);
        } else {
          setAttendance(attResult.records);
          fetchedAttendanceSnapshot = attResult.records;
          hadOnlineDataSuccess = true;
        }
      } catch (err: any) {
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;
        setAttendanceError(err?.message || 'Unable to load attendance logs.');
        if (!hydratedFromOfflineSnapshotRef.current) {
          setAttendance([]);
        }
      } finally {
        if (activeDataAttemptIdRef.current === dataAttemptId) {
          setAttendanceLoading(false);
        }
      }
    };

    // 4. Schedule: Query `shifts` collection for upcoming dates filtered by workerId & tenantId
    const loadSchedule = async () => {
      if (!canAccessSchedule) return;
      try {
        const shiftResult = await workerPortalDataService.fetchUpcomingWorkerShifts(
          tenantId,
          workerId,
          todayIso
        );
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;

        setScheduleFromDate(shiftResult.fromDate);
        fetchedScheduleFromDateSnapshot = shiftResult.fromDate;
        if (shiftResult.error) {
          setScheduleError(shiftResult.error);
        } else {
          setUpcomingShifts(shiftResult.shifts);
          fetchedShiftsSnapshot = shiftResult.shifts;
          hadOnlineDataSuccess = true;
        }
      } catch (err: any) {
        if (activeDataAttemptIdRef.current !== dataAttemptId) return;
        setScheduleError(err?.message || 'Unable to load upcoming shifts.');
        if (!hydratedFromOfflineSnapshotRef.current) {
          setUpcomingShifts([]);
        }
      } finally {
        if (activeDataAttemptIdRef.current === dataAttemptId) {
          setScheduleLoading(false);
        }
      }
    };

    // 5. POSH respondent roster strictly when POSH_COMPLAINT is authorized
    const loadPoshWorkers = async () => {
      if (!canAccessPosh) {
        setTenantWorkers([]);
        return;
      }
      const list = await workerPortalDataService.fetchTenantWorkersForPosh(tenantId);
      if (activeDataAttemptIdRef.current !== dataAttemptId) return;
      setTenantWorkers(list);
    };

    void Promise.all([
      loadIdentityAndSettings(),
      loadPayslip(),
      loadAttendance(),
      loadSchedule(),
      loadPoshWorkers(),
    ]).then(() => {
      if (activeDataAttemptIdRef.current !== dataAttemptId) return;
      // Save real Firestore-loaded data as an offline cache snapshot for this verified tokenHash
      if (hadOnlineDataSuccess && tokenHash) {
        const snapshot: CachedWorkerPortalSnapshot = {
          cachedAt: new Date().toISOString(),
          tokenHash,
          tenantId,
          workerId,
          allowedScopes,
          worker: fetchedWorkerSnapshot,
          tenantBranding: fetchedBrandingSnapshot,
          orgSettings: fetchedOrgSettingsSnapshot,
          payroll: canAccessPayslip ? fetchedPayrollSnapshot : null,
          payrollHistory: canAccessPayslip ? fetchedPayrollHistorySnapshot : [],
          fnfRecord: canAccessPayslip ? fetchedFnfSnapshot : null,
          offCycleFnfPayrolls: canAccessPayslip ? fetchedOffCycleFnfSnapshot : [],
          attendance: canAccessAttendance || canAccessPayslip ? fetchedAttendanceSnapshot : [],
          attendanceMonth: fetchedAttendanceMonthSnapshot,
          upcomingShifts: canAccessSchedule ? fetchedShiftsSnapshot : [],
          scheduleFromDate: fetchedScheduleFromDateSnapshot,
        };
        magicLinkService.saveVerifiedPortalCache(tokenHash, snapshot);
        if (isCachedOffline && typeof navigator !== 'undefined' && navigator.onLine) {
          setIsCachedOffline(false);
          setCachedAtIso(null);
        }
      }
    });

    return () => {
      activeDataAttemptIdRef.current += 1;
    };
  }, [
    tokenRecord?.tenantId,
    tokenRecord?.workerId,
    tokenRecord?.workerName,
    tokenRecord?.workerPhone,
    tokenRecord?.shiftId,
    tokenRecord?.tokenHash,
    allowedScopesKey,
    dataRefreshCount,
  ]);

  const verifyActiveTokenBeforeExport = async (): Promise<boolean> => {
    const st = await magicLinkService.checkTokenStatus(token);
    if (
      !st.active &&
      st.errorCode !== 'FIRESTORE_READ_ERROR' &&
      st.errorCode !== 'NETWORK_TIMEOUT'
    ) {
      setRevokedOverlayMessage(
        st.error ||
          (st.errorCode === 'REVOKED'
            ? 'This link has been disabled.'
            : 'This link has expired. Ask your manager for a new one.')
      );
      setIsRevokedGracefully(true);
      return false;
    }
    return true;
  };

  const portalCurrency = useMemo(
    () => resolvePayslipCurrency({ payroll, orgSettings }),
    [payroll, orgSettings]
  );

  const isWorkerPdfRestricted = Boolean(orgSettings?.payslipConfig?.restrictWorkerPdfDownload);

  // Format active payslip pay period label (e.g., "October 2026")
  const formattedPayslipPeriod = useMemo(() => {
    const periodStr = payroll?.month || tokenRecord?.targetMonth || getCurrentLocalMonthIso();
    return formatMonthLabel(periodStr);
  }, [payroll?.month, tokenRecord?.targetMonth]);

  // Format current month label for Attendance (e.g., "October 2026")
  const formattedAttendanceMonth = useMemo(() => {
    return formatMonthLabel(attendanceMonth || getCurrentLocalMonthIso());
  }, [attendanceMonth]);

  // Resolve real shift rule configuration from orgSettings
  const matchedShiftConfig = useMemo<ShiftConfig | null>(() => {
    const shiftList = orgSettings?.shifts || [];
    if (shiftList.length === 0) return null;
    const preferredShiftId =
      upcomingShifts[0]?.shiftConfigId || worker?.shiftId || tokenRecord?.shiftId;
    if (preferredShiftId) {
      const exact = shiftList.find((s) => s.id === preferredShiftId);
      if (exact) return exact;
    }
    return shiftList[0] || null;
  }, [orgSettings?.shifts, upcomingShifts, worker?.shiftId, tokenRecord?.shiftId]);

  const nextScheduledShift = useMemo<WorkerShiftRecord | null>(() => {
    return upcomingShifts.find((s) => !s.isWeeklyOff && s.status !== 'WEEKLY_OFF') || upcomingShifts[0] || null;
  }, [upcomingShifts]);

  // Simple link status date (e.g., "20 Nov 2026" -> "Valid until 20 Nov 2026")
  const formattedValidUntil = useMemo(
    () => formatSimpleValidUntilDate(tokenRecord?.expiresAt),
    [tokenRecord?.expiresAt]
  );

  // Edge case 3: Unresolved anomaly check on payslip
  const isProvisional =
    Boolean(payroll) &&
    (payroll?.status === 'DRAFT' ||
      attendance.some((a) => a.status === 'ABSENT' && (a.hours?.gross || 0) > 0));

  // Render Zero-CLS Skeleton while verifying MagicLink token (no spinner)
  if (verifying) {
    return <PortalVerificationSkeleton />;
  }

  // One-tap notification to manager when link expired or revoked (Key AC 7)
  const handleAskManagerForNewLink = async () => {
    const meta = tokenRecord || errorTokenMeta;
    if (!meta?.tenantId || !meta?.workerId) return;
    setSendingRenewal(true);
    try {
      const workerName = meta.workerName || worker?.name || 'Field Worker';
      await magicLinkService.requestNewLinkNotification(meta.workerId, meta.tenantId, workerName);
      setRenewalSent(true);
    } catch (e) {
      console.warn('Renewal request error:', e);
    } finally {
      setSendingRenewal(false);
    }
  };

  // Render Error / Inactive / Expired / Revoked / Forged / 403 Forbidden / Empty Scope / Network Timeout View
  if (error || !tokenRecord || allowedScopes.length === 0) {
    const isNetworkTimeout = errorCode === 'NETWORK_TIMEOUT';
    const isReadFailure = isNetworkTimeout || errorCode === 'FIRESTORE_READ_ERROR' || canRetryVerify;
    const isRevokedError = errorCode === 'REVOKED';
    const isExpiredError = errorCode === 'EXPIRED';
    const isInvalidSignatureError = errorCode === 'INVALID_SIGNATURE';
    const isEmptyScopeError = errorCode === 'EMPTY_SCOPE' || (!error && tokenRecord && allowedScopes.length === 0);
    const isForbiddenScopeError = errorCode === 'FORBIDDEN_SCOPE';

    const errorHeading = isEmptyScopeError
      ? 'No Sections Available'
      : isForbiddenScopeError
      ? 'Page Not Available on This Link'
      : isInvalidSignatureError
      ? 'Invalid Link'
      : isRevokedError
      ? 'Link Disabled'
      : isExpiredError
      ? 'Link Expired'
      : isNetworkTimeout || isReadFailure
      ? 'Unable to Open Link'
      : 'Link No Longer Active';

    const displayMessage = isEmptyScopeError
      ? 'Nothing has been shared on this link yet. Please ask your manager.'
      : error ||
        (isRevokedError
          ? 'This link has been disabled by your manager.'
          : isExpiredError && errorExpiresAt
          ? `This link expired on ${formatSimpleValidUntilDate(errorExpiresAt) || formatExactExpiryDate(errorExpiresAt)}. Ask your manager for a new one.`
          : isNetworkTimeout || isReadFailure
          ? 'Could not connect right now. Please check your internet and try again.'
          : 'This link has expired. Please ask your manager for a new one.');

    const formattedExactErrorExpiry = errorExpiresAt
      ? formatSimpleValidUntilDate(errorExpiresAt) || formatExactExpiryDate(errorExpiresAt)
      : null;

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-8 shadow-sm border border-slate-200 text-center">
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4 border ${
              isReadFailure
                ? 'bg-amber-50 text-amber-600 border-amber-200'
                : 'bg-rose-50 text-rose-600 border-rose-100'
            }`}
          >
            {isForbiddenScopeError ? (
              <ShieldAlert size={26} />
            ) : isReadFailure ? (
              <AlertTriangle size={26} />
            ) : (
              <Lock size={26} />
            )}
          </div>

          <h2 className="text-xl font-bold text-slate-900">{errorHeading}</h2>
          <p className="text-sm text-slate-600 mt-2 leading-relaxed">
            {displayMessage}
          </p>

          {isExpiredError && formattedExactErrorExpiry && (
            <p className="mt-4 text-sm text-slate-600">
              Expired on <span className="font-semibold text-slate-900">{formattedExactErrorExpiry}</span>
            </p>
          )}

          {isRevokedError && errorRevocationReason && (
            <p className="mt-3 text-sm text-slate-600">
              Reason: <span className="font-semibold text-slate-900 capitalize">{errorRevocationReason}</span>
            </p>
          )}

          {isForbiddenScopeError && token && errorAllowedScopes.length > 0 && (
            <div className="mt-6">
              <button
                type="button"
                onClick={() => navigate(`/w/${encodeURIComponent(token)}`, { replace: true })}
                className="w-full min-h-[44px] py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span>Open Available Sections ({formatScopesList(errorAllowedScopes)})</span>
              </button>
            </div>
          )}

          {isReadFailure && (
            <div className="mt-6">
              <button
                type="button"
                onClick={() => setRetryCount((c) => c + 1)}
                className="w-full min-h-[44px] py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <RefreshCw size={15} />
                <span>Try Again</span>
              </button>
            </div>
          )}

          {!isReadFailure && !isForbiddenScopeError && (
            <div className="mt-6">
              {renewalSent ? (
                <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium rounded-xl flex items-center justify-center gap-2">
                  <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                  <span>Request sent to your manager.</span>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={sendingRenewal}
                  onClick={handleAskManagerForNewLink}
                  className="w-full min-h-[44px] py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {sendingRenewal ? <RefreshCw size={15} className="animate-spin" /> : <Send size={15} />}
                  <span>
                    {isEmptyScopeError ? 'Ask Manager to Update Access' : 'Ask Manager for a New Link'}
                  </span>
                </button>
              )}
            </div>
          )}

          {onExitToLogin && (
            <button
              type="button"
              onClick={onExitToLogin}
              className="mt-3 w-full min-h-[44px] py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold text-sm transition-colors cursor-pointer"
            >
              Back to Sign In
            </button>
          )}
        </div>
      </div>
    );
  }

  const effectiveActiveTab: CanonicalMagicLinkScope =
    activeTab && allowedScopes.includes(activeTab) ? activeTab : allowedScopes[0];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 text-slate-900 flex flex-col font-sans pb-12 print:bg-white print:p-0">
      
      {/* GRACEFUL REVOCATION OVERLAY */}
      {isRevokedGracefully && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 sm:p-8 max-w-sm w-full text-center shadow-2xl border border-slate-200">
            <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4 border border-rose-100">
              <Lock size={26} />
            </div>
            <h3 className="text-lg font-bold text-slate-900">Link No Longer Active</h3>
            <p className="text-sm text-slate-600 mt-2 leading-relaxed">
              {revokedOverlayMessage}
            </p>
          </div>
        </div>
      )}

      {/* COMPACT TOP HEADER: COMPANY BRANDING + CONDITIONAL SYNC NOW (ONLY WHEN UNSYNCED DATA EXISTS) */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 print:static print:border-none w-full">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {tenantBranding.logoUrl ? (
              <div className="w-8 h-8 rounded-lg border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 p-0.5">
                <img
                  src={tenantBranding.logoUrl}
                  alt={`${tenantBranding.appName} Logo`}
                  className="max-w-full max-h-full object-contain"
                />
              </div>
            ) : (
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center text-white font-bold text-sm shrink-0"
                style={{ backgroundColor: tenantBranding.primaryColor }}
              >
                {tenantBranding.appName.charAt(0)}
              </div>
            )}
            <span className="font-bold text-slate-900 text-base tracking-tight truncate">
              {tenantBranding.appName}
            </span>
          </div>

          {pendingSyncCount > 0 && (
            <div className="relative shrink-0 print:hidden">
              <button
                type="button"
                onClick={handleSyncNow}
                disabled={isSyncingOffline}
                aria-disabled={!isOnline}
                aria-busy={isSyncingOffline}
                title={
                  !isOnline
                    ? 'You are offline. Sync will happen automatically when you reconnect.'
                    : `Sync Now (${pendingSyncCount})`
                }
                className={`min-h-[40px] px-3.5 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  !isOnline
                    ? 'bg-slate-600 hover:bg-slate-700 text-white'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                } disabled:opacity-75`}
              >
                {isSyncingOffline ? (
                  <>
                    <Loader2 size={14} className="animate-spin shrink-0" />
                    <span>Syncing...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw size={14} className="shrink-0" />
                    <span>Sync Now</span>
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-white/20 text-[11px] font-bold tabular-nums">
                      ({pendingSyncCount})
                    </span>
                  </>
                )}
              </button>

              {showOfflineSyncTooltip && (
                <div
                  role="tooltip"
                  className="absolute right-0 top-full mt-2 w-64 sm:w-72 p-3 rounded-xl bg-slate-900 text-white text-xs leading-relaxed shadow-xl border border-slate-700 z-50 animate-in fade-in"
                >
                  <div className="flex items-start gap-2">
                    <WifiOff size={14} className="text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      You are offline. Sync will happen automatically when you reconnect.
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* CLEAN WORKER SUMMARY BAR — SINGLE-COLUMN ON MOBILE, SIMPLE LINK VALIDITY */}
      <section className="bg-white border-b border-slate-200/80 print:border-none">
        <div className="max-w-2xl mx-auto px-4 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="min-w-0">
            <p className="text-lg font-bold text-slate-900 leading-snug truncate">
              {worker?.name || tokenRecord.workerName}
            </p>
            <p className="text-sm text-slate-600 mt-0.5">
              {[worker?.designation || 'Employee', worker?.department].filter(Boolean).join(' · ')}
            </p>
          </div>

          {formattedValidUntil && (
            <p className="text-sm text-slate-500 font-medium whitespace-nowrap shrink-0">
              Valid until <span className="text-slate-800 font-semibold">{formattedValidUntil}</span>
            </p>
          )}
        </div>
      </section>

      {/* SYNC FAILURE RED BANNER */}
      {syncFailed && (
        <div className="max-w-2xl mx-auto px-4 mt-4 w-full print:hidden">
          <div
            role="alert"
            className="p-3.5 sm:px-4 rounded-2xl bg-rose-600 text-white shadow-sm flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle size={18} className="shrink-0 text-rose-100" />
              <span className="text-sm font-semibold">Sync failed. Please try again.</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {pendingSyncCount > 0 && (
                <button
                  type="button"
                  onClick={handleSyncNow}
                  disabled={isSyncingOffline}
                  className="min-h-[36px] px-3 py-1 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => setSyncFailed(false)}
                aria-label="Dismiss error"
                className="p-1.5 rounded-lg hover:bg-white/15 text-rose-100 hover:text-white transition-colors cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OFFLINE SAVED COPY NOTICE */}
      {isCachedOffline && (
        <div className="max-w-2xl mx-auto px-4 mt-4 w-full print:hidden">
          <div className="p-4 bg-blue-50 border border-blue-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-blue-950">
            <div className="flex items-start gap-2.5">
              <AlertCircle size={18} className="text-blue-600 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-semibold">You&apos;re offline</p>
                <p className="text-xs text-blue-800 mt-0.5">
                  Showing your last saved copy
                  {cachedAtIso
                    ? ` from ${new Date(cachedAtIso).toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}`
                    : ''}
                  .
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
            >
              <RefreshCw size={14} />
              <span>Try Again</span>
            </button>
          </div>
        </div>
      )}

      {/* MULTI-DEVICE NOTICE */}
      {isFlaggedMultiDevice && (
        <div className="max-w-2xl mx-auto px-4 mt-4 w-full print:hidden">
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-2.5 text-amber-950 text-sm">
            <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Opened on another device</p>
              <p className="text-xs text-amber-800 mt-0.5">
                This link was recently opened on more than one phone or browser.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SECTION TABS — SHOWN ONLY WHEN MORE THAN ONE SECTION IS AVAILABLE */}
      {allowedScopes.length > 1 && (
        <nav
          aria-label="Portal sections"
          className="max-w-2xl mx-auto px-4 mt-5 w-full print:hidden"
        >
          <div
            role="tablist"
            className="bg-slate-200/70 p-1 rounded-2xl flex items-center gap-1 overflow-x-auto"
          >
            {allowedScopes.includes('PAYSLIP') && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'PAYSLIP'}
                onClick={() => setActiveTab('PAYSLIP')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'PAYSLIP'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <IndianRupee size={15} />
                <span>Payslip</span>
              </button>
            )}

            {allowedScopes.includes('ATTENDANCE') && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'ATTENDANCE'}
                onClick={() => setActiveTab('ATTENDANCE')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'ATTENDANCE'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Clock size={15} />
                <span>Attendance</span>
              </button>
            )}

            {allowedScopes.includes('SCHEDULE') && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'SCHEDULE'}
                onClick={() => setActiveTab('SCHEDULE')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'SCHEDULE'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Calendar size={15} />
                <span>Schedule</span>
              </button>
            )}

            {allowedScopes.includes('PUNCH') && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'PUNCH'}
                onClick={() => setActiveTab('PUNCH')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'PUNCH'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Smartphone size={15} />
                <span>Check In</span>
              </button>
            )}

            {allowedScopes.includes('SALARY_RESTRUCTURE') && tokenRecord.restructureSummary && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'SALARY_RESTRUCTURE'}
                onClick={() => setActiveTab('SALARY_RESTRUCTURE')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'SALARY_RESTRUCTURE'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShieldCheck size={15} />
                <span>Salary Update</span>
              </button>
            )}

            {allowedScopes.includes('POSH_COMPLAINT') && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveActiveTab === 'POSH_COMPLAINT'}
                onClick={() => setActiveTab('POSH_COMPLAINT')}
                className={`flex-1 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveActiveTab === 'POSH_COMPLAINT'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lock size={15} />
                <span>Report</span>
              </button>
            )}
          </div>
        </nav>
      )}

      {/* MAIN SINGLE-COLUMN CONTAINER */}
      <main className="max-w-2xl mx-auto px-4 mt-6 w-full flex-1 space-y-6">
        
        {/* ================================================================= */}
        {/* TAB 0A: CONFIDENTIAL POSH COMPLAINT FORM (WORKER APP / PWA)       */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'POSH_COMPLAINT' && allowedScopes.includes('POSH_COMPLAINT') && (
          <PoshComplaintForm
            tenantId={tokenRecord.tenantId}
            workers={tenantWorkers}
            filedVia="WORKER_PWA"
            prefillWorker={worker}
            compactMobile
          />
        )}

        {/* ================================================================= */}
        {/* TAB 0B: SALARY RESTRUCTURE ACKNOWLEDGEMENT (WHATSAPP CONSENT)     */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'SALARY_RESTRUCTURE' && allowedScopes.includes('SALARY_RESTRUCTURE') && tokenRecord.restructureSummary && (
          <div className="space-y-4">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
              Your Salary Update
            </h1>
            <div className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5">
              <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {tokenRecord.restructureSummary.templateLabel}
                  </h2>
                  <p className="text-sm text-slate-600 mt-0.5">
                    Effective {formatFriendlyDate(tokenRecord.restructureSummary.effectiveDate)} · Total pay unchanged
                  </p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 text-left sm:text-right">
                  <span className="text-xs font-medium text-slate-500 block">
                    Monthly Total Pay
                  </span>
                  <span className="text-xl font-bold font-mono tabular-nums text-slate-900">
                    ₹{tokenRecord.restructureSummary.totalRemuneration.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/70 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Previous Breakup
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">Basic Pay</span>
                  <span className="font-mono font-semibold text-slate-900">
                    ₹{tokenRecord.restructureSummary.oldBasic.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">HRA &amp; Allowances</span>
                  <span className="font-mono font-semibold text-slate-900">
                    ₹{tokenRecord.restructureSummary.oldExcluded.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              <div className="border border-emerald-200 rounded-2xl p-4 bg-emerald-50/50 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                  Revised Compliant Breakup
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-emerald-900 font-medium">Basic Pay</span>
                  <span className="font-mono font-bold text-emerald-800">
                    ₹{tokenRecord.restructureSummary.newBasic.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-emerald-900 font-medium">HRA &amp; Allowances</span>
                  <span className="font-mono font-bold text-emerald-800">
                    ₹{tokenRecord.restructureSummary.newExcluded.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-1.5">
              <p className="font-semibold text-slate-900">
                What changed for you (आपकी सैलरी में बदलाव):
              </p>
              <p>
                ₹{tokenRecord.restructureSummary.shiftAmount.toLocaleString('en-IN')}/month has been shifted from allowances into Basic Pay so your compensation meets the Labour Code 50% Wage Rule. Your Total Monthly Remuneration stays at ₹{tokenRecord.restructureSummary.totalRemuneration.toLocaleString('en-IN')}.
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                Annual Gratuity Benefit Accrual Increase: +₹{tokenRecord.restructureSummary.gratuityDeltaAnnual.toLocaleString('en-IN')}/yr
              </p>
            </div>

            {consentDecision === 'ACKNOWLEDGED' ? (
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-start gap-3">
                <CheckCircle2 size={20} className="text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-bold text-emerald-900">
                    Acknowledgement Recorded / सहमति दर्ज हो गई है
                  </h4>
                  <p className="text-xs text-emerald-800 mt-0.5">
                    Confirmed on {consentRespondedAt ? new Date(consentRespondedAt).toLocaleString('en-IN') : 'just now'}. You may download your updated payslips from the Payslip tab.
                  </p>
                </div>
              </div>
            ) : consentDecision === 'DISPUTED' ? (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3">
                <AlertCircle size={20} className="text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-bold text-amber-900">
                    Supervisor Review Requested
                  </h4>
                  <p className="text-xs text-amber-800 mt-0.5">
                    Your HR / Payroll supervisor has been notified{workerNote ? ` with your note: "${workerNote}"` : ''}.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <label className="block text-xs font-semibold text-slate-700">
                  Optional Note or Question for HR / Payroll (वैकल्पिक टिप्पणी)
                </label>
                <input
                  type="text"
                  value={workerNote}
                  onChange={(e) => setWorkerNote(e.target.value)}
                  placeholder="e.g., Received and understood / Please clarify PF deduction"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                />
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    disabled={submittingConsent}
                    onClick={async () => {
                      setSubmittingConsent(true);
                      try {
                        const res = await ctcSimulatorService.acknowledgeRestructureConsent({
                          token,
                          decision: 'ACKNOWLEDGED',
                          workerNote: workerNote.trim() || undefined,
                        });
                        if (res.success) {
                          setConsentDecision('ACKNOWLEDGED');
                          setConsentRespondedAt(new Date().toISOString());
                        }
                      } finally {
                        setSubmittingConsent(false);
                      }
                    }}
                    className="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-60"
                  >
                    <CheckCircle2 size={16} />
                    <span>Acknowledge &amp; Confirm Receipt (सहमति दें)</span>
                  </button>
                  <button
                    type="button"
                    disabled={submittingConsent}
                    onClick={async () => {
                      setSubmittingConsent(true);
                      try {
                        const res = await ctcSimulatorService.acknowledgeRestructureConsent({
                          token,
                          decision: 'DISPUTED',
                          workerNote: workerNote.trim() || 'Requested clarification from HR',
                        });
                        if (res.success) {
                          setConsentDecision('DISPUTED');
                          setConsentRespondedAt(new Date().toISOString());
                        }
                      } finally {
                        setSubmittingConsent(false);
                      }
                    }}
                    className="py-3 px-4 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-60"
                  >
                    <AlertCircle size={15} className="text-amber-600" />
                    <span>Request HR Clarification</span>
                  </button>
                </div>
              </div>
            )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 0: ONE-TAP MOBILE PUNCH (PUNCH SCOPE / TAB)                   */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'PUNCH' && allowedScopes.includes('PUNCH') && worker && (
          <div className="space-y-4">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
              Your Daily Check-In
            </h1>
            <DeviceBoundPunchView
              tokenRecord={tokenRecord}
              worker={worker}
              tenantBranding={tenantBranding}
              embedded={true}
              onExit={onExitToLogin}
            />
            {(() => {
              const latestMissingOut = attendance.find((rec) => hasMissingPunchOut(rec));
              if (!latestMissingOut) return null;
              const existingReq = workerCorrectionRequests.find(
                (r) => r.date === latestMissingOut.date && (r.status === 'PENDING' || r.status === 'PENDING_LOCAL')
              );
              return (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-amber-950">
                      Forgot to punch out on {formatFriendlyDate(latestMissingOut.date)}?
                    </p>
                    <p className="text-xs text-amber-800">
                      {existingReq
                        ? existingReq.status === 'PENDING_LOCAL'
                          ? 'Your correction request is saved offline and will submit when connected.'
                          : 'Correction request sent to your manager for approval.'
                        : 'Send your actual punch-out time to your manager for approval.'}
                    </p>
                  </div>
                  {!existingReq && (
                    <button
                      type="button"
                      onClick={() => setCorrectionModalRecord(latestMissingOut)}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 shadow-xs cursor-pointer"
                    >
                      <Pencil size={14} />
                      <span>Request Correction</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}
        
        {/* ================================================================= */}
        {/* TAB 1: PAYSLIP VIEW (UNIFIED SHARED PayslipTemplate, readOnly)    */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'PAYSLIP' && allowedScopes.includes('PAYSLIP') && (
          payslipLoading ? (
            <PayslipSectionSkeleton />
          ) : payslipError ? (
            <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-rose-200 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center mx-auto">
                <AlertTriangle size={22} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Unable to Load Payslip</h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto">{payslipError}</p>
              <button
                type="button"
                onClick={() => setDataRefreshCount((c) => c + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <div ref={payslipRef} className="space-y-5">
              {/* Large, Clear Section Heading */}
              <div className="space-y-1 print:hidden">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
                  Your Payslip for {formattedPayslipPeriod}
                </h1>
              </div>

              {/* Pay Period Selector (only shown when previous pay periods exist) */}
              {(payrollHistory.length > 1 || (payrollHistory.length > 0 && !payroll)) && (
                <div className="flex items-center gap-2 overflow-x-auto pb-1 print:hidden">
                  {tokenRecord.targetMonth &&
                    !payrollHistory.some((item) => item.month === tokenRecord.targetMonth) && (
                      <button
                        type="button"
                        onClick={() => setPayroll(null)}
                        className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                          !payroll
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {formatMonthLabel(tokenRecord.targetMonth)} (Not Ready)
                      </button>
                    )}
                  {payrollHistory.slice(0, 6).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setPayroll(item)}
                      className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        payroll?.id === item.id
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {formatMonthLabel(item.month)}
                    </button>
                  ))}
                </div>
              )}

              {/* UNIFIED PAYSLIP COMPONENT — Exact layout, branding, currency & numbers as Manager PayrollScreen */}
              <PayslipTemplate
                data={payroll}
                companyName={tenantBranding.appName}
                companyLogoUrl={tenantBranding.logoUrl}
                brandPrimaryColor={tenantBranding.primaryColor}
                siteAddress={orgSettings?.baseLocation?.address}
                worker={worker}
                orgSettings={orgSettings}
                readOnly={true}
                restrictPdfDownload={isWorkerPdfRestricted}
                variant="inline"
                isProvisional={isProvisional}
                targetMonth={tokenRecord.targetMonth}
                onBeforeDownloadOrPrint={verifyActiveTokenBeforeExport}
                onRetry={() => setDataRefreshCount((c) => c + 1)}
              />

              {/* Expense Claims Panel placed cleanly below the payslip */}
              {worker && tokenRecord && (
                <div className="pt-2 print:hidden">
                  <WorkerExpenseQuickPanel
                    tenantId={tokenRecord.tenantId}
                    worker={worker}
                    orgSettings={orgSettings}
                  />
                </div>
              )}

              {/* FULL & FINAL SETTLEMENT & NOTICE PAY RECOVERY BREAKDOWN (EMPLOYEE VISIBILITY) */}
              {fnfRecord && (() => {
                const fnfEval = evaluateFnfDeadline(fnfRecord, Date.now(), orgSettings);
                const fmtFnf = (amt: number) => formatSignedPayslipAmount(amt, portalCurrency, 0);
                return (
                  <div className="rounded-3xl border-2 border-slate-200 bg-white p-5 sm:p-6 space-y-3 shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                          Full &amp; Final Settlement Breakdown (Sec 17(2) Code on Wages)
                        </span>
                        <h4 className="text-sm font-black text-slate-900">
                          Exit Status: {fnfRecord.separationStatus || fnfRecord.exitReason} · Exit Date: {fnfRecord.exitDate}
                        </h4>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold ${
                          fnfRecord.status === 'SETTLED'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : fnfRecord.status === 'LEGAL_HOLD'
                            ? 'bg-amber-100 text-amber-950 border border-amber-300'
                            : fnfEval.isBreached
                            ? 'bg-rose-100 text-rose-800 border border-rose-300'
                            : 'bg-blue-100 text-blue-800 border border-blue-200'
                        }`}
                      >
                        {fnfRecord.status === 'LEGAL_HOLD'
                          ? 'LEGAL_HOLD (Paused)'
                          : fnfRecord.status === 'SETTLED'
                          ? 'SETTLED'
                          : `Wage FnF Due: ${fnfEval.effectiveDeadlineLabel}`}
                      </span>
                    </div>

                    {fnfRecord.legalHold?.active && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950">
                        <strong>Settlement Hold Notice ({fnfRecord.legalHold.category}):</strong>{' '}
                        {fnfRecord.legalHold.reason}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 space-y-1.5">
                        <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                          FnF Credits &amp; Recoveries (Schedule A · 2 Working Days)
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Pending Salary ({fnfRecord.pendingSalaryDays}d)</span>
                          <span className="font-mono font-semibold text-emerald-700">+{fmtFnf(fnfRecord.pendingWagesEarned)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Leave Encashment ({fnfRecord.leaveEncashmentDays}d)</span>
                          <span className="font-mono font-semibold text-emerald-700">+{fmtFnf(fnfRecord.leaveEncashmentAmount)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Advance / Loan Recovery</span>
                          <span className="font-mono font-semibold text-rose-700">-{fmtFnf(fnfRecord.advanceAndEwaRecovery)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Statutory Deductions</span>
                          <span className="font-mono font-semibold text-rose-700">-{fmtFnf(fnfRecord.statutoryDeductions)}</span>
                        </div>
                      </div>

                      <div className="bg-slate-50 rounded-xl border border-amber-200 p-3 space-y-1.5">
                        <div className="font-bold text-amber-900 uppercase text-[10px] tracking-wider">
                          Notice Period Deduction Breakdown
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Required Notice Period</span>
                          <span className="font-mono font-semibold text-slate-900">{fnfRecord.noticePeriodRequiredDays || 0} days</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Notice Served</span>
                          <span className="font-mono font-semibold text-slate-900">{fnfRecord.noticePeriodServedDays || 0} days</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Unserved Shortfall × Daily Rate</span>
                          <span className="font-mono font-semibold text-slate-900">
                            {fnfRecord.noticeShortfallDays || 0}d × {fmtFnf(fnfRecord.noticePayDailyRate || 0)}/d
                          </span>
                        </div>
                        <div className="flex justify-between pt-1 border-t border-amber-100 font-bold">
                          <span className="text-amber-950">Notice Pay Recovery Deducted</span>
                          <span className="font-mono text-rose-700">
                            {fnfRecord.noticePayWaived
                              ? `Waived (${portalCurrency.symbol}0)`
                              : `-${fmtFnf(fnfRecord.noticePayRecovery || 0)}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                        <div>
                          <span className="block font-sans text-[10px] font-bold uppercase text-slate-500">Schedule A · Net Wage FnF</span>
                          <span className="text-[11px] font-sans text-slate-600">2 Working Days ({fnfRecord.paymentSchedules?.wageFnf.status || 'PENDING'})</span>
                        </div>
                        <span className="text-base font-black text-slate-900">
                          {fmtFnf(fnfRecord.fnfWageNetPayable ?? fnfRecord.netFnfPayable)}
                        </span>
                      </div>

                      <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                        <div>
                          <span className="block font-sans text-[10px] font-bold uppercase text-emerald-800">Schedule B · Gratuity (30d)</span>
                          <span className="text-[11px] font-sans text-emerald-700">
                            {fnfRecord.gratuityPayable > 0
                              ? `Due ${fnfEval.gratuityDeadlineLabel} (${fnfRecord.paymentSchedules?.gratuity.status || 'PENDING'})`
                              : 'Not Eligible (<5 yrs)'}
                          </span>
                        </div>
                        <span className="text-base font-black text-emerald-800">
                          {fmtFnf(fnfRecord.gratuityPayable)}
                        </span>
                      </div>
                    </div>

                    {offCycleFnfPayrolls.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 print:hidden">
                        <span className="text-[11px] font-bold text-slate-600">Off-Cycle FnF Payslips:</span>
                        {offCycleFnfPayrolls.map((op) => (
                          <button
                            key={op.id}
                            type="button"
                            onClick={() => setPayroll(op)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                              payroll?.id === op.id
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {op.offCycleType === 'GRATUITY_SETTLEMENT' ? 'Gratuity Slip' : 'Wage FnF Slip'} · {fmtFnf(op.netPayable)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )
        )}

        {/* ================================================================= */}
        {/* TAB 2: SCHEDULE VIEW (FIRESTORE `shifts`, UPCOMING DATES)         */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'SCHEDULE' && allowedScopes.includes('SCHEDULE') && (
          scheduleLoading ? (
            <ScheduleSectionSkeleton />
          ) : scheduleError ? (
            <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-rose-200 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center mx-auto">
                <AlertTriangle size={22} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Unable to Load Schedule</h3>
              <p className="text-xs text-slate-600 max-w-md mx-auto">{scheduleError}</p>
              <button
                type="button"
                onClick={() => setDataRefreshCount((c) => c + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-1">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
                  Your Upcoming Schedule
                </h1>
                {(matchedShiftConfig?.name || nextScheduledShift?.shiftName) && (
                  <p className="text-sm text-slate-600">
                    {matchedShiftConfig?.name || nextScheduledShift?.shiftName}
                  </p>
                )}
              </div>

              <div className="bg-white rounded-3xl p-5 sm:p-7 shadow-sm border border-slate-200 space-y-6">
                {/* Shift Rules — Single-column on mobile, 3-column on desktop */}
                {(matchedShiftConfig || nextScheduledShift) && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex sm:block items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500">Shift Hours</span>
                      <span className="text-sm font-bold text-slate-900 font-mono tabular-nums sm:mt-1 block">
                        {matchedShiftConfig
                          ? `${formatShiftTime12h(matchedShiftConfig.startTime)} – ${formatShiftTime12h(matchedShiftConfig.endTime)}`
                          : nextScheduledShift?.startTime && nextScheduledShift?.endTime
                          ? `${formatShiftTime12h(nextScheduledShift.startTime)} – ${formatShiftTime12h(nextScheduledShift.endTime)}`
                          : '—'}
                      </span>
                    </div>
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex sm:block items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500">Grace Time</span>
                      <span className="text-sm font-bold text-slate-900 font-mono tabular-nums sm:mt-1 block">
                        {typeof matchedShiftConfig?.gracePeriodMins === 'number'
                          ? `${matchedShiftConfig.gracePeriodMins} mins`
                          : '—'}
                      </span>
                    </div>
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100 flex sm:block items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500">Break Time</span>
                      <span className="text-sm font-bold text-slate-900 font-mono tabular-nums sm:mt-1 block">
                        {typeof matchedShiftConfig?.breakDurationMins === 'number'
                          ? `${matchedShiftConfig.breakDurationMins} mins`
                          : nextScheduledShift?.durationHours
                          ? `${nextScheduledShift.durationHours}h shift`
                          : '—'}
                      </span>
                    </div>
                  </div>
                )}

                {/* Upcoming Shifts List */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h2 className="text-sm font-semibold text-slate-800">
                      Upcoming Shifts
                    </h2>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {upcomingShifts.length} {upcomingShifts.length === 1 ? 'shift' : 'shifts'}
                    </span>
                  </div>

                  {upcomingShifts.length === 0 ? (
                    <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
                      <CalendarClock size={26} className="mx-auto text-slate-400" />
                      <p className="text-sm font-semibold text-slate-800">No upcoming shifts yet</p>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                        Your next shifts will appear here as soon as your manager shares the schedule.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-2xl overflow-hidden">
                      {upcomingShifts.map((shift) => {
                        const meta = formatShiftDateMeta(shift.date, scheduleFromDate);
                        const isOff = shift.isWeeklyOff || shift.status === 'WEEKLY_OFF';
                        const timeDisplay = isOff
                          ? 'Weekly Off'
                          : shift.startTime && shift.endTime
                          ? `${shift.startTime} – ${shift.endTime}`
                          : shift.shiftName;

                        return (
                          <div
                            key={shift.id}
                            className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-900">
                                {meta.weekday}
                                {meta.relativeBadge ? (
                                  <span className="text-emerald-700 font-medium"> · {meta.relativeBadge}</span>
                                ) : null}
                              </p>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {meta.formattedDate}
                                {shift.shiftName && !isOff ? ` · ${shift.shiftName}` : ''}
                              </p>
                              {shift.notes && (
                                <p className="text-xs text-slate-500 mt-1">{shift.notes}</p>
                              )}
                            </div>

                            <div className="sm:text-right shrink-0">
                              <p
                                className={`text-sm font-mono font-semibold tabular-nums ${
                                  isOff ? 'text-amber-700' : 'text-slate-900'
                                }`}
                              >
                                {timeDisplay}
                              </p>
                              <p className="text-xs text-slate-500">
                                {isOff
                                  ? 'Rest Day'
                                  : [
                                      shift.department || shift.location || 'Scheduled',
                                      shift.durationHours > 0 ? `${shift.durationHours}h` : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        )}

        {/* ================================================================= */}
        {/* TAB 3: ATTENDANCE SUMMARY (SINGLE-COLUMN ON MOBILE)               */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'ATTENDANCE' && allowedScopes.includes('ATTENDANCE') && (
          attendanceLoading ? (
            <AttendanceSectionSkeleton />
          ) : attendanceError ? (
            <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-rose-200 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center mx-auto">
                <AlertTriangle size={22} />
              </div>
              <h3 className="text-base font-bold text-slate-900">Unable to Load Attendance</h3>
              <p className="text-sm text-slate-600 max-w-md mx-auto">{attendanceError}</p>
              <button
                type="button"
                onClick={() => setDataRefreshCount((c) => c + 1)}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw size={14} />
                <span>Try Again</span>
              </button>
            </div>
          ) : (() => {
            const fullDaysCount = attendance.filter((a) => a.status === 'PRESENT').length;
            const halfDaysCount = attendance.filter((a) => a.status === 'HALF_DAY').length;
            const absentDaysCount = attendance.filter((a) => a.status === 'ABSENT').length;
            const totalOvertimeHours = Math.round(
              attendance.reduce((sum, a) => sum + (a.hours?.overtime || 0), 0) * 10
            ) / 10;

            return (
              <div className="space-y-5">
                <div className="space-y-1">
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 leading-tight text-balance">
                    Your Attendance for {formattedAttendanceMonth}
                  </h1>
                  <p className="text-sm text-slate-600">
                    {attendance.length} {attendance.length === 1 ? 'day' : 'days'} recorded
                  </p>
                </div>

                <div className="bg-white rounded-3xl p-5 sm:p-7 shadow-sm border border-slate-200 space-y-6">
                  {/* Single-column summary rows on mobile, 4-column grid on desktop */}
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div className="px-4 py-3.5 bg-emerald-50/70 rounded-2xl border border-emerald-100 flex sm:flex-col items-center justify-between sm:text-center">
                      <span className="text-sm sm:text-xs font-medium text-emerald-900">Full Days</span>
                      <span className="text-xl font-bold text-emerald-700 font-mono tabular-nums">
                        {fullDaysCount}
                      </span>
                    </div>
                    <div className="px-4 py-3.5 bg-amber-50/70 rounded-2xl border border-amber-100 flex sm:flex-col items-center justify-between sm:text-center">
                      <span className="text-sm sm:text-xs font-medium text-amber-900">Half Days</span>
                      <span className="text-xl font-bold text-amber-700 font-mono tabular-nums">
                        {halfDaysCount}
                      </span>
                    </div>
                    <div className="px-4 py-3.5 bg-rose-50/70 rounded-2xl border border-rose-100 flex sm:flex-col items-center justify-between sm:text-center">
                      <span className="text-sm sm:text-xs font-medium text-rose-900">Absent Days</span>
                      <span className="text-xl font-bold text-rose-700 font-mono tabular-nums">
                        {absentDaysCount}
                      </span>
                    </div>
                    <div className="px-4 py-3.5 bg-blue-50/70 rounded-2xl border border-blue-100 flex sm:flex-col items-center justify-between sm:text-center">
                      <span className="text-sm sm:text-xs font-medium text-blue-900">Overtime</span>
                      <span className="text-xl font-bold text-blue-700 font-mono tabular-nums">
                        {totalOvertimeHours}h
                      </span>
                    </div>
                  </div>

                  {/* Missing Punch-Out Prompt Banner */}
                  {(() => {
                    const missingRecords = attendance.filter((rec) => hasMissingPunchOut(rec));
                    if (missingRecords.length === 0) return null;
                    const primaryMissing = missingRecords[0];
                    const activeReq = workerCorrectionRequests.find(
                      (r) =>
                        r.date === primaryMissing.date &&
                        (r.status === 'PENDING' || r.status === 'PENDING_LOCAL')
                    );
                    return (
                      <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                          <div>
                            <p className="text-sm font-bold text-amber-950">
                              Missing Punch Out Detected ({missingRecords.length}{' '}
                              {missingRecords.length === 1 ? 'day' : 'days'})
                            </p>
                            <p className="text-xs text-amber-800 mt-0.5">
                              {activeReq
                                ? activeReq.status === 'PENDING_LOCAL'
                                  ? `Correction for ${formatFriendlyDate(primaryMissing.date)} is queued offline and will submit when online.`
                                  : `Your correction request for ${formatFriendlyDate(primaryMissing.date)} is awaiting manager approval.`
                                : `Forgot to punch out on ${formatFriendlyDate(primaryMissing.date)}? Request a punch correction so your hours are counted accurately.`}
                            </p>
                          </div>
                        </div>
                        {!activeReq && (
                          <button
                            type="button"
                            onClick={() => setCorrectionModalRecord(primaryMissing)}
                            className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                          >
                            <Pencil size={14} />
                            <span>Request Correction</span>
                          </button>
                        )}
                      </div>
                    );
                  })()}

                  {/* Daily Check-In & Check-Out History */}
                  <div>
                    <h2 className="text-sm font-semibold text-slate-800 mb-3">
                      Daily History
                    </h2>
                    {attendance.length === 0 ? (
                      <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
                        <ClipboardList size={26} className="mx-auto text-slate-400" />
                        <p className="text-sm font-semibold text-slate-800">
                          No attendance recorded for {formattedAttendanceMonth}
                        </p>
                        <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                          Your daily check-ins and check-outs will appear here once recorded.
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 border border-slate-100 rounded-2xl overflow-hidden">
                        {attendance.map((rec) => {
                          const netHours = rec.hours?.net ?? 0;
                          const otHours = rec.hours?.overtime ?? 0;
                          const missingOut = hasMissingPunchOut(rec);
                          const latestReq = workerCorrectionRequests.find(
                            (r) => r.date === rec.date
                          );
                          const statusColor =
                            rec.status === 'PRESENT' || rec.status === 'HOLIDAY_WORKED'
                              ? 'text-emerald-700'
                              : rec.status === 'HALF_DAY'
                              ? 'text-amber-700'
                              : rec.status === 'ABSENT'
                              ? 'text-rose-700'
                              : 'text-slate-600';

                          return (
                            <div
                              key={rec.id || rec.date}
                              className="p-4 flex flex-col gap-2.5 hover:bg-slate-50 transition-colors"
                            >
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                                <div>
                                  <p className="text-sm font-semibold text-slate-900">
                                    {formatFriendlyDate(rec.date)}
                                  </p>
                                  <p className={`text-xs font-medium mt-0.5 ${statusColor}`}>
                                    {formatAttendanceStatusLabel(rec.status)}
                                    {rec.lateStatus?.isLate && rec.lateStatus.lateByMins > 0
                                      ? ` · Late ${rec.lateStatus.lateByMins}m`
                                      : ''}
                                    {missingOut ? ' · Missing Punch Out' : ''}
                                  </p>
                                </div>

                                <div className="sm:text-right font-mono text-sm text-slate-800 tabular-nums">
                                  {rec.timeline && rec.timeline.length > 0 ? (
                                    <p>
                                      {new Date(rec.timeline[0].timestamp).toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                      {' – '}
                                      {rec.timeline.length > 1 &&
                                      rec.timeline[rec.timeline.length - 1].type === 'OUT'
                                        ? new Date(
                                            rec.timeline[rec.timeline.length - 1].timestamp
                                          ).toLocaleTimeString([], {
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })
                                        : 'Missing Out'}
                                    </p>
                                  ) : rec.checkIn ? (
                                    <p>
                                      {rec.checkIn}
                                      {rec.checkOut ? ` – ${rec.checkOut}` : ' – Missing Out'}
                                    </p>
                                  ) : (
                                    <p className="text-xs font-sans text-slate-400">
                                      No check-in times
                                    </p>
                                  )}
                                  <p className="text-xs font-sans text-slate-500 mt-0.5 tabular-nums">
                                    {netHours} hrs worked
                                    {otHours > 0 ? ` · +${otHours}h overtime` : ''}
                                  </p>
                                </div>
                              </div>

                              {(missingOut || latestReq) && (
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                                  {latestReq ? (
                                    <span
                                      className={`text-xs font-semibold inline-flex items-center gap-1.5 ${
                                        latestReq.status === 'PENDING_LOCAL'
                                          ? 'text-amber-700'
                                          : latestReq.status === 'PENDING'
                                          ? 'text-blue-700'
                                          : latestReq.status === 'APPROVED'
                                          ? 'text-emerald-700'
                                          : 'text-rose-700'
                                      }`}
                                    >
                                      {latestReq.status === 'PENDING_LOCAL' && (
                                        <>
                                          <WifiOff size={13} />
                                          <span>Correction Queued Offline — will send when online</span>
                                        </>
                                      )}
                                      {latestReq.status === 'PENDING' && (
                                        <>
                                          <Clock size={13} />
                                          <span>Correction Requested — awaiting manager approval</span>
                                        </>
                                      )}
                                      {latestReq.status === 'APPROVED' && (
                                        <>
                                          <CheckCircle2 size={13} />
                                          <span>Punch Correction Approved</span>
                                        </>
                                      )}
                                      {latestReq.status === 'REJECTED' && (
                                        <>
                                          <AlertCircle size={13} />
                                          <span>
                                            Correction Rejected
                                            {latestReq.resolutionNotes
                                              ? ` (${latestReq.resolutionNotes})`
                                              : ''}
                                          </span>
                                        </>
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-xs text-amber-800 font-medium">
                                      Forgot to punch out?
                                    </span>
                                  )}

                                  {missingOut &&
                                    (!latestReq || latestReq.status === 'REJECTED') && (
                                      <button
                                        type="button"
                                        onClick={() => setCorrectionModalRecord(rec)}
                                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                                      >
                                        <Pencil size={13} />
                                        <span>Request Correction</span>
                                      </button>
                                    )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()
        )}

      </main>

      {/* SIMPLE, CLEAR FOOTER */}
      <footer className="max-w-2xl mx-auto px-4 mt-10 w-full text-center text-xs text-slate-500 space-y-1 print:mt-4">
        {formattedValidUntil && (
          <p className="text-sm text-slate-600 font-medium">
            Valid until <span className="font-semibold text-slate-900">{formattedValidUntil}</span>
          </p>
        )}
        <p className="text-xs text-slate-500">
          Need a new link? Ask your manager.
        </p>
      </footer>

      {/* WORKER PUNCH CORRECTION REQUEST MODAL (E3 INBOX + E2 OFFLINE QUEUE) */}
      {tokenRecord && worker && (
        <WorkerCorrectionRequestModal
          isOpen={Boolean(correctionModalRecord)}
          onClose={() => setCorrectionModalRecord(null)}
          tenantId={tokenRecord.tenantId}
          branchId={worker.branchId}
          workerId={tokenRecord.workerId}
          workerName={worker.name || tokenRecord.workerName}
          workerPhone={worker.phone}
          workerDesignation={worker.designation}
          record={correctionModalRecord}
          onSubmitted={({ request, queuedOffline }) => {
            setWorkerCorrectionRequests((prev) => [
              request,
              ...prev.filter((r) => r.id !== request.id),
            ]);
            if (queuedOffline) {
              toast.info(
                'Request saved offline. It will automatically route to your manager when you are back online.'
              );
            } else {
              toast.success('Correction request sent to your manager’s Action Inbox.');
            }
          }}
        />
      )}
    </div>
  );
};
