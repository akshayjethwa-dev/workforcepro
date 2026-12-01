// src/components/WorkerMagicLinkPortalView.tsx
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck, Calendar, Clock, AlertTriangle,
  CheckCircle2, IndianRupee, Printer, Smartphone, X,
  AlertCircle, RefreshCw, Lock, Send, ShieldAlert,
  FileText, CalendarClock, ClipboardList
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
import { ctcSimulatorService } from '../services/ctcSimulatorService';
import { evaluateFnfDeadline } from '../services/fnfService';
import { DeviceBoundPunchView } from './DeviceBoundPunchView';
import { PoshComplaintForm } from './PoshComplaintForm';
import { WorkerExpenseQuickPanel } from './WorkerExpenseQuickPanel';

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
  return date.toLocaleString('en-IN', { month: 'long', year: 'numeric' });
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
  const weekday = d.toLocaleDateString('en-IN', { weekday: 'long' });
  const shortWeekday = d.toLocaleDateString('en-IN', { weekday: 'short' }).slice(0, 2);
  const formattedDate = d.toLocaleDateString('en-IN', {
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
    <span className="sr-only">Loading your latest payslip from Firestore...</span>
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

    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 my-5">
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="bg-slate-50 p-3 rounded-2xl border border-slate-100 space-y-2">
          <div className="h-3 w-16 mx-auto rounded bg-slate-200" />
          <div className="h-6 w-12 mx-auto rounded-md bg-slate-200" />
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
    <span className="sr-only">Loading your upcoming shifts from Firestore...</span>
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
    <span className="sr-only">Loading your current month attendance logs from Firestore...</span>
    <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-2">
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-slate-200" />
        <div className="h-6 w-56 rounded-lg bg-slate-200" />
      </div>
      <div className="h-7 w-36 rounded-xl bg-slate-100" />
    </div>

    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="p-3 bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
          <div className="h-3 w-16 mx-auto rounded bg-slate-200" />
          <div className="h-6 w-10 mx-auto rounded bg-slate-200" />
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
            <div className="w-2.5 h-2.5 rounded-full bg-slate-200" />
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
 * Full-Portal Loading Skeleton rendered while verifying the MagicLink token so
 * the portal chrome and content geometry never shift when loaded.
 */
const PortalVerificationSkeleton: React.FC = () => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading verified worker portal"
    className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-100/70 flex flex-col font-sans pb-12"
  >
    <span className="sr-only">Verifying secure magic link and loading your portal data...</span>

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
  const [showPwaPrompt, setShowPwaPrompt] = useState<boolean>(true);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);
  const [isRevokedGracefully, setIsRevokedGracefully] = useState<boolean>(false);
  const [revokedOverlayMessage, setRevokedOverlayMessage] = useState<string>('This link has been disabled.');
  const [sendingRenewal, setSendingRenewal] = useState<boolean>(false);
  const [renewalSent, setRenewalSent] = useState<boolean>(false);

  const payslipRef = useRef<HTMLDivElement>(null);
  const activeAttemptIdRef = useRef<number>(0);
  const activeDataAttemptIdRef = useRef<number>(0);
  const hydratedFromOfflineSnapshotRef = useRef<boolean>(false);

  // Authoritative scopes for this verified link (never cached in localStorage)
  const allowedScopes = useMemo<CanonicalMagicLinkScope[]>(() => {
    if (!tokenRecord) return [];
    return normalizeMagicLinkScopes(tokenRecord.scopes, tokenRecord.scope);
  }, [tokenRecord]);

  const allowedScopesKey = allowedScopes.join('|');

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

  // Download / Print handler (Edge Case 1: verifies token active before proceeding)
  const handlePrint = async () => {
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
      return;
    }
    setIsPrinting(true);
    setTimeout(() => {
      window.print();
      setIsPrinting(false);
    }, 200);
  };

  // Format active payslip pay period label
  const formattedPayslipPeriod = useMemo(() => {
    const periodStr = payroll?.month || tokenRecord?.targetMonth || getCurrentLocalMonthIso();
    return formatMonthLabel(periodStr);
  }, [payroll?.month, tokenRecord?.targetMonth]);

  // Format current month label for Attendance
  const formattedAttendanceMonth = useMemo(() => {
    return formatMonthLabel(attendanceMonth || getCurrentLocalMonthIso());
  }, [attendanceMonth]);

  // Resolve real shift rule configuration from Firestore orgSettings (never hardcoded timings)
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

  // Format expiry date for footer
  const formattedExpiry = useMemo(() => {
    if (!tokenRecord?.expiresAt) return '';
    const d = new Date(tokenRecord.expiresAt);
    return d.toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }, [tokenRecord?.expiresAt]);

  // Edge case 3: Unresolved anomaly check on payslip
  const isProvisional =
    Boolean(payroll) &&
    (payroll?.status === 'DRAFT' ||
      attendance.some((a) => a.status === 'ABSENT' && (a.hours?.gross || 0) > 0));

  const isAnySectionLoading = payslipLoading || attendanceLoading || scheduleLoading;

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
      ? 'No Permissions Assigned'
      : isForbiddenScopeError
      ? '403 Forbidden — Access Restricted'
      : isInvalidSignatureError
      ? 'Invalid or Forged Link'
      : isRevokedError
      ? 'Link Disabled'
      : isExpiredError
      ? 'Link Expired'
      : isNetworkTimeout || isReadFailure
      ? 'Unable to Verify Link'
      : 'Link Inactive or Expired';

    const displayMessage = isEmptyScopeError
      ? 'This link has no permissions. Please contact your manager.'
      : error ||
        (isRevokedError
          ? 'This link has been disabled.'
          : isExpiredError && errorExpiresAt
          ? `This link expired on ${formatExactExpiryDate(errorExpiresAt)}. Ask your manager for a new one.`
          : isNetworkTimeout || isReadFailure
          ? 'Unable to verify link. Please check your connection.'
          : 'This magic link has expired or reached its maximum validity window.');

    const formattedExactErrorExpiry = errorExpiresAt
      ? formatExactExpiryDate(errorExpiresAt)
      : null;

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-8 shadow-xl border border-slate-100 text-center">
          <div
            className={`w-16 h-16 rounded-3xl flex items-center justify-center mx-auto mb-4 border shadow-sm ${
              isReadFailure
                ? 'bg-amber-50 text-amber-600 border-amber-200'
                : 'bg-rose-50 text-rose-600 border-rose-100'
            }`}
          >
            {isForbiddenScopeError ? (
              <ShieldAlert size={28} />
            ) : isReadFailure ? (
              <AlertTriangle size={28} />
            ) : (
              <Lock size={28} />
            )}
          </div>

          {(isForbiddenScopeError || isEmptyScopeError) && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 font-mono text-[11px] font-bold mb-2">
              <span>HTTP {errorHttpStatus || 403} FORBIDDEN</span>
            </div>
          )}

          <h2 className="text-lg sm:text-xl font-bold text-slate-900">{errorHeading}</h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-2 leading-relaxed">
            {displayMessage}
          </p>

          {isForbiddenScopeError && (
            <div className="mt-4 p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-950 text-left space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-rose-800">Blocked Resource:</span>
                <span className="font-mono font-bold text-rose-950 uppercase">
                  {errorForbiddenScope || requestedRoute || 'RESTRICTED'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-rose-200/70">
                <span className="font-semibold text-rose-800">Permitted Scopes:</span>
                <span className="font-mono font-bold text-slate-800">
                  {formatScopesList(errorAllowedScopes)}
                </span>
              </div>
            </div>
          )}

          {isExpiredError && formattedExactErrorExpiry && (
            <div className="mt-4 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-center justify-between gap-2 text-left">
              <span className="font-semibold text-amber-800">Expired On:</span>
              <span className="font-mono font-bold text-amber-950">{formattedExactErrorExpiry}</span>
            </div>
          )}

          {isRevokedError && errorRevocationReason && (
            <div className="mt-4 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-950 flex items-center justify-between gap-2 text-left">
              <span className="font-semibold text-rose-800">Revocation Reason:</span>
              <span className="font-bold capitalize text-rose-950">{errorRevocationReason}</span>
            </div>
          )}

          <div className="mt-5 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 text-xs text-slate-500 text-left space-y-1">
            <p className="font-semibold text-slate-700">Security Notice:</p>
            <p>
              {isForbiddenScopeError
                ? 'This magic link enforces strict least-privilege scope checks on both UI and API layers. Unauthorized URL routes are automatically blocked and audited.'
                : isEmptyScopeError
                ? 'Your manager has not enabled any feature scopes on this link yet. Please contact your manager to grant access.'
                : isReadFailure
                ? 'Verification took longer than expected or could not reach the server. Check your internet connection and tap Retry.'
                : 'Magic links are time-limited and revocable to protect worker earnings and punch data.'}
            </p>
          </div>

          {/* Return to allowed portal sections when blocked by 403 Forbidden route */}
          {isForbiddenScopeError && token && errorAllowedScopes.length > 0 && (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => navigate(`/w/${encodeURIComponent(token)}`, { replace: true })}
                className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold text-xs shadow-md shadow-blue-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <ShieldCheck size={15} />
                <span>Open Permitted Sections ({formatScopesList(errorAllowedScopes)})</span>
              </button>
            </div>
          )}

          {/* Retry button on timeout or Firestore read failure */}
          {isReadFailure && (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => setRetryCount((c) => c + 1)}
                className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold text-xs shadow-md shadow-blue-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <RefreshCw size={14} />
                <span>Retry</span>
              </button>
            </div>
          )}

          {/* ONE-TAP MANAGER RENEWAL NOTIFICATION */}
          {!isReadFailure && !isForbiddenScopeError && (
            <div className="mt-4">
              {renewalSent ? (
                <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold rounded-2xl flex items-center justify-center gap-2">
                  <CheckCircle2 size={16} className="text-emerald-600" />
                  <span>Request sent to manager&apos;s E3 Inbox!</span>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={sendingRenewal}
                  onClick={handleAskManagerForNewLink}
                  className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl font-bold text-xs shadow-md shadow-blue-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
                >
                  {sendingRenewal ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
                  <span>
                    {isEmptyScopeError ? 'Notify Manager to Update Permissions' : 'Ask your manager for a new one'}
                  </span>
                </button>
              )}
            </div>
          )}

          {onExitToLogin && (
            <button
              type="button"
              onClick={onExitToLogin}
              className="mt-3 w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold text-xs transition-colors cursor-pointer"
            >
              Go to Manager Login
            </button>
          )}
        </div>
      </div>
    );
  }

  const effectiveActiveTab: CanonicalMagicLinkScope =
    activeTab && allowedScopes.includes(activeTab) ? activeTab : allowedScopes[0];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-100/70 text-slate-900 flex flex-col font-sans pb-12 print:bg-white print:p-0">
      
      {/* GRACEFUL REVOCATION OVERLAY (EDGE CASE 1: TOKEN REVOKED WHILE WORKER ON VIEW) */}
      {isRevokedGracefully && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl p-6 sm:p-8 max-w-sm w-full text-center shadow-2xl border border-slate-100 animate-in fade-in zoom-in-95">
            <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4 border border-rose-100 shadow-sm">
              <Lock size={28} />
            </div>
            <h3 className="text-fluid-lg font-bold text-slate-900">Link No Longer Active</h3>
            <p className="text-fluid-xs text-slate-600 mt-2 leading-relaxed">
              {revokedOverlayMessage}
            </p>
            <div className="mt-5 p-3 rounded-xl bg-slate-50 text-fluid-2xs text-slate-500 font-mono">
              Status: ACCESS_REVOKED
            </div>
          </div>
        </div>
      )}

      {/* SOFT PWA PROMPT FOR FIRST-TIME USERS */}
      {showPwaPrompt && (
        <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white px-3 sm:px-4 py-2.5 text-fluid-xs flex items-center justify-between flex-wrap gap-2 shadow-md print:hidden">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center shrink-0">
              <Smartphone size={15} className="text-white" />
            </div>
            <div className="min-w-0 break-words">
              <span className="font-bold">Add to Home Screen / Install App</span>
              <span className="hidden sm:inline text-slate-300 ml-1.5">— Access your slips and schedule anytime offline</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button 
              onClick={() => {
                setShowPwaPrompt(false);
              }}
              className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold text-fluid-2xs transition-colors"
            >
              Got it
            </button>
            <button 
              onClick={() => setShowPwaPrompt(false)}
              aria-label="Dismiss install prompt"
              className="text-slate-400 hover:text-white p-1"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* TOP HEADER: TENANT BRANDING ONLY (E5-S2 RESTRICTION) */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-xs print:static print:border-none w-full max-w-full">
        <div className="max-w-3xl mx-auto px-3 sm:px-4 py-3 flex items-center justify-between gap-2 flex-wrap min-w-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <div 
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-white font-black text-fluid-lg shadow-sm shrink-0"
              style={{ backgroundColor: tenantBranding.primaryColor }}
            >
              {tenantBranding.appName.charAt(0)}
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="font-bold text-slate-900 text-fluid-base leading-tight truncate" title={tenantBranding.appName}>
                {tenantBranding.appName}
              </h1>
              <span className="text-fluid-2xs text-slate-500 font-medium flex items-center gap-1 min-w-0">
                <ShieldCheck size={11} className="text-emerald-600 shrink-0" />
                <span className="truncate">Verified Worker Portal • Read-Only</span>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 print:hidden">
            <button
              type="button"
              onClick={() => setDataRefreshCount((c) => c + 1)}
              disabled={isAnySectionLoading}
              className="px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
              title="Refresh data from Firestore"
            >
              <RefreshCw size={13} className="text-slate-500" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting}
              className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
              title="Print or Save PDF"
            >
              <Printer size={13} className="text-slate-500" />
              <span className="hidden sm:inline">Print / Save PDF</span>
            </button>
          </div>
        </div>
      </header>

      {/* WORKER IDENTITY BAR */}
      <div className="bg-white border-b border-slate-200/80 print:border-none">
        <div className="max-w-3xl mx-auto px-4 py-3 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-700 flex items-center justify-center font-bold text-base border border-blue-100">
              {(worker?.name || tokenRecord.workerName || 'W').charAt(0)}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <span>{worker?.name || tokenRecord.workerName}</span>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono text-[10px]">
                  ID: {(worker?.id || tokenRecord.workerId).replace('worker-', '#')}
                </span>
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5 flex-wrap">
                <span>{worker?.designation || 'Employee'}</span>
                {worker?.department && (
                  <>
                    <span>•</span>
                    <span>{worker.department}</span>
                  </>
                )}
                {allowedScopes.includes('PAYSLIP') && hasVerifiedWorkerDoc && worker?.wageConfig?.type && (
                  <>
                    <span>•</span>
                    <span className="font-mono">
                      {worker.wageConfig.type === 'MONTHLY' ? 'Monthly Salary' : 'Daily Wage'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto text-xs font-mono text-slate-600 flex-wrap">
            <span className="px-2.5 py-1 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 font-semibold text-[11px]">
              Scope: {formatScopesList(allowedScopes)}
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-slate-50 border border-slate-200">
              Period: <strong className="text-slate-900 font-bold">{formattedPayslipPeriod}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* OFFLINE CACHED SNAPSHOT NOTICE (ONLY REAL PREVIOUSLY VERIFIED DATA — NEVER DUMMY DATA) */}
      {isCachedOffline && (
        <div className="max-w-3xl mx-auto px-4 mt-3 w-full print:hidden">
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl flex items-start justify-between gap-2.5 text-blue-900 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertCircle size={16} className="text-blue-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-blue-900">Offline Mode — Showing Cached Version</p>
                <p className="text-[11px] text-blue-800 mt-0.5">
                  Firestore is currently unreachable. Displaying your last verified portal snapshot
                  {cachedAtIso
                    ? ` saved on ${new Date(cachedAtIso).toLocaleString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                  . Reconnect and tap Retry to re-verify live data.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRetryCount((c) => c + 1)}
              className="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] shrink-0 flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw size={12} />
              <span>Reconnect</span>
            </button>
          </div>
        </div>
      )}

      {/* SECURITY ANOMALY WARNING (EDGE CASE 2: MULTI-DEVICE DETECTED) */}
      {isFlaggedMultiDevice && (
        <div className="max-w-3xl mx-auto px-4 mt-3 w-full print:hidden">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-2.5 text-amber-900 text-xs">
            <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-amber-800">Security Notice: Link Accessed on Multiple Devices</p>
              <p className="text-[11px] text-amber-700 mt-0.5">
                This magic link was accessed from multiple distinct browsers or phones within 1 hour. This access has been logged for supervisor security.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ONE-TAP EXPENSE CLAIM CTA — ONLY SHOWN WHEN PAYSLIP SCOPE IS PERMITTED */}
      {worker && tokenRecord && allowedScopes.includes('PAYSLIP') && (
        <div className="max-w-3xl mx-auto px-4 mt-4 w-full print:hidden">
          <WorkerExpenseQuickPanel
            tenantId={tokenRecord.tenantId}
            worker={worker}
            orgSettings={orgSettings}
          />
        </div>
      )}

      {/* DYNAMIC SCOPE TABS — ONLY PERMITTED SCOPES ARE RENDERED IN THE DOM */}
      <div className="max-w-3xl mx-auto px-4 mt-4 w-full print:hidden">
        <div
          role="tablist"
          aria-label="Permitted Worker Portal Sections"
          className="bg-slate-200/80 p-1 rounded-2xl flex gap-1 flex-wrap"
        >
          {allowedScopes.includes('PAYSLIP') && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'PAYSLIP'}
              onClick={() => setActiveTab('PAYSLIP')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'PAYSLIP'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <IndianRupee size={13} />
              <span>Payslip</span>
            </button>
          )}

          {allowedScopes.includes('ATTENDANCE') && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'ATTENDANCE'}
              onClick={() => setActiveTab('ATTENDANCE')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'ATTENDANCE'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Clock size={13} />
              <span>Attendance Logs</span>
            </button>
          )}

          {allowedScopes.includes('SCHEDULE') && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'SCHEDULE'}
              onClick={() => setActiveTab('SCHEDULE')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'SCHEDULE'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Calendar size={13} />
              <span>Duty Schedule</span>
            </button>
          )}

          {allowedScopes.includes('PUNCH') && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'PUNCH'}
              onClick={() => setActiveTab('PUNCH')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'PUNCH'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Smartphone size={13} />
              <span>Mobile Punch</span>
            </button>
          )}

          {allowedScopes.includes('SALARY_RESTRUCTURE') && tokenRecord.restructureSummary && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'SALARY_RESTRUCTURE'}
              onClick={() => setActiveTab('SALARY_RESTRUCTURE')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'SALARY_RESTRUCTURE'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck size={13} />
              <span>Revision Notice</span>
            </button>
          )}

          {allowedScopes.includes('POSH_COMPLAINT') && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveActiveTab === 'POSH_COMPLAINT'}
              onClick={() => setActiveTab('POSH_COMPLAINT')}
              className={`flex-1 min-w-[110px] py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                effectiveActiveTab === 'POSH_COMPLAINT'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Lock size={13} />
              <span>POSH Report</span>
            </button>
          )}
        </div>
      </div>

      {/* MAIN CONTAINER — EACH PANEL IS STRICTLY GUARDED BY BOTH effectiveActiveTab AND allowedScopes */}
      <main className="max-w-3xl mx-auto px-4 mt-4 w-full flex-1">
        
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
          <div className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5">
            <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-3">
              <div>
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
                  Code on Wages 50% Rule · Compensation Revision Notice
                </span>
                <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                  Salary Breakup Revision ({tokenRecord.restructureSummary.templateLabel})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Effective Date: <span className="font-mono font-semibold text-slate-700">{tokenRecord.restructureSummary.effectiveDate}</span> · Total Remuneration Unchanged
                </p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-2.5 text-left sm:text-right">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                  Total Gross CTC / Mo
                </span>
                <span className="text-xl font-black font-mono tabular-nums text-slate-900">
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
        )}

        {/* ================================================================= */}
        {/* TAB 0: ONE-TAP MOBILE PUNCH (PUNCH SCOPE / TAB)                   */}
        {/* ================================================================= */}
        {effectiveActiveTab === 'PUNCH' && allowedScopes.includes('PUNCH') && worker && (
          <DeviceBoundPunchView
            tokenRecord={tokenRecord}
            worker={worker}
            tenantBranding={tenantBranding}
            embedded={true}
            onExit={onExitToLogin}
          />
        )}
        
        {/* ================================================================= */}
        {/* TAB 1: PAYSLIP VIEW (FIRESTORE `payroll_records`, LATEST PERIOD)  */}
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
          ) : !payroll && !fnfRecord ? (
            <div className="bg-white rounded-3xl p-8 sm:p-10 shadow-sm border border-slate-200 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                <FileText size={22} />
              </div>
              <h3 className="text-base font-bold text-slate-900">No Payslip Published Yet</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                No finalized payroll record was found for your account yet. Once your employer processes and publishes your salary statement, the latest pay period will appear here automatically.
              </p>
              <button
                type="button"
                onClick={() => setDataRefreshCount((c) => c + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>Check Again</span>
              </button>
            </div>
          ) : (
            <div
              ref={payslipRef}
              className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 relative overflow-hidden"
            >
              {/* PROVISIONAL WATERMARK (EDGE CASE 3) */}
              {isProvisional && (
                <>
                  {/* Diagonal Watermark Stamp */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-center justify-center z-10 select-none overflow-hidden"
                  >
                    <div className="transform -rotate-25 border-8 border-dashed border-rose-500/25 text-rose-500/20 font-black text-5xl sm:text-7xl tracking-widest px-8 py-3 rounded-3xl uppercase">
                      PROVISIONAL
                    </div>
                  </div>

                  {/* Top Warning Banner */}
                  <div className="mb-5 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2.5 text-xs">
                    <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="font-bold text-amber-800">PROVISIONAL PAYSLIP — PENDING SUPERVISOR REVIEW</h4>
                      <p className="text-[11px] text-amber-700 mt-0.5">
                        This statement is currently marked as draft while final month-end attendance audits are being processed. Values may update upon final managerial signoff.
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Pay Period Selector (when multiple real pay periods exist in Firestore) */}
              {payrollHistory.length > 1 && (
                <div className="mb-4 flex items-center gap-2 flex-wrap print:hidden">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Pay Periods:
                  </span>
                  {payrollHistory.slice(0, 6).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setPayroll(item)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
                        payroll?.id === item.id
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {formatMonthLabel(item.month)}
                    </button>
                  ))}
                </div>
              )}

              {payroll && (
                <>
                  {/* Payslip Header */}
                  <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-5 border-b border-slate-100 gap-3">
                    <div>
                      <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
                        Monthly Earnings Statement • {payroll.status}
                      </span>
                      <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                        Payslip for {formattedPayslipPeriod}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">{tenantBranding.appName} • Payroll Division</p>
                    </div>

                    <div className="text-left sm:text-right bg-emerald-50/70 p-3 rounded-2xl border border-emerald-100/80">
                      <span className="text-[10px] uppercase tracking-wider text-emerald-800 font-bold block">Take-Home Pay</span>
                      <div className="text-2xl sm:text-3xl font-black text-emerald-700 font-mono tabular-nums">
                        ₹{(payroll.netPayable ?? 0).toLocaleString('en-IN')}
                      </div>
                    </div>
                  </div>

                  {/* Attendance & Days Summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 my-5 text-center">
                    <div className="bg-slate-50 p-3 rounded-2xl border border-slate-100">
                      <span className="text-[11px] text-slate-500 block">Payable Days</span>
                      <span className="text-base sm:text-lg font-bold text-slate-900 font-mono tabular-nums">
                        {payroll.attendanceSummary?.payableDays ?? 0}
                      </span>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-2xl border border-slate-100">
                      <span className="text-[11px] text-slate-500 block">Present Days</span>
                      <span className="text-base sm:text-lg font-bold text-emerald-700 font-mono tabular-nums">
                        {payroll.attendanceSummary?.presentDays ?? 0}
                      </span>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-2xl border border-slate-100">
                      <span className="text-[11px] text-slate-500 block">Overtime Hours</span>
                      <span className="text-base sm:text-lg font-bold text-blue-700 font-mono tabular-nums">
                        {payroll.attendanceSummary?.totalOvertimeHours ?? 0} hrs
                      </span>
                    </div>
                    <div className="bg-slate-50 p-3 rounded-2xl border border-slate-100">
                      <span className="text-[11px] text-slate-500 block">Absent / LWP</span>
                      <span className="text-base sm:text-lg font-bold text-rose-600 font-mono tabular-nums">
                        {payroll.attendanceSummary?.absentDays ?? 0}
                      </span>
                    </div>
                  </div>

                  {/* Earnings & Deductions Breakdown */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    {/* Earnings */}
                    <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50">
                      <h4 className="font-bold text-xs text-slate-900 uppercase tracking-wider mb-3 pb-2 border-b border-slate-200 flex justify-between">
                        <span>Gross Earnings</span>
                        <span className="text-emerald-700 font-mono tabular-nums">
                          ₹{(payroll.earnings?.gross ?? 0).toLocaleString('en-IN')}
                        </span>
                      </h4>
                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between text-slate-600">
                          <span>Base Wages</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            ₹{(payroll.earnings?.basic ?? 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Overtime Wages</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            ₹{(payroll.earnings?.overtime ?? 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Allowances (Travel / Food / Other)</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            ₹{(
                              (payroll.earnings?.allowances?.travel ?? 0) +
                              (payroll.earnings?.allowances?.food ?? 0) +
                              (payroll.earnings?.allowances?.other ?? 0)
                            ).toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Deductions */}
                    <div className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50">
                      <h4 className="font-bold text-xs text-slate-900 uppercase tracking-wider mb-3 pb-2 border-b border-slate-200 flex justify-between">
                        <span>Deductions</span>
                        <span className="text-rose-700 font-mono tabular-nums">
                          ₹{(payroll.deductions?.total ?? 0).toLocaleString('en-IN')}
                        </span>
                      </h4>
                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between text-slate-600">
                          <span>Advances (Kharchi) Recovered</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            ₹{(payroll.deductions?.advances ?? 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                        {payroll.statutory && (
                          <>
                            <div className="flex justify-between text-slate-600">
                              <span>Provident Fund (EPF)</span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900">
                                ₹{(payroll.statutory.employeePf || 0).toLocaleString('en-IN')}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-600">
                              <span>ESIC Contribution</span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900">
                                ₹{(payroll.statutory.employeeEsi || 0).toLocaleString('en-IN')}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-600">
                              <span>
                                Professional Tax ({payroll.statutory.state})
                                {payroll.statutory.isPtExempt ? ' · PT_EXEMPT' : ''}
                                {payroll.statutory.ptProratedInfo
                                  ? ` · Pro-rated (${payroll.statutory.ptProratedInfo.daysWorked}/${payroll.statutory.ptProratedInfo.totalDaysInMonth}d)`
                                  : ''}
                              </span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900">
                                ₹{(payroll.statutory.professionalTax || 0).toLocaleString('en-IN')}
                              </span>
                            </div>
                            <div className="flex justify-between text-slate-600">
                              <span>
                                Labour Welfare Fund (LWF · {payroll.statutory.state}
                                {payroll.statutory.lwfCycleLabel ? ` · ${payroll.statutory.lwfCycleLabel}` : ''})
                                {payroll.statutory.isContractorExcludedFromLwf ? ' · Contractor Exempt' : ''}
                                {payroll.statutory.lwfSkippedReason === 'WAGE_CEILING_EXCEEDED' ? ' · Above Wage Ceiling' : ''}
                                {payroll.statutory.lwfSkippedReason === 'BELOW_WAGE_THRESHOLD' ? ' · Below Wage Threshold' : ''}
                                {payroll.statutory.lwfSkippedReason === 'STATE_NO_LWF' ? ' · No State LWF' : ''}
                                {payroll.statutory.lwfTransferSplit
                                  ? ` · Split (${payroll.statutory.lwfTransferSplit.previousState} ${payroll.statutory.lwfTransferSplit.monthsWorkedInPreviousState}m + ${payroll.statutory.lwfTransferSplit.currentState} ${payroll.statutory.lwfTransferSplit.monthsWorkedInCurrentState}m)`
                                  : ''}
                              </span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900">
                                ₹{(payroll.statutory.employeeLwf || 0).toLocaleString('en-IN')}
                              </span>
                            </div>
                          </>
                        )}
                        <div className="flex justify-between text-slate-600">
                          <span>Canteen / Other Deductions</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            ₹{(payroll.deductions?.canteen ?? 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* FULL & FINAL SETTLEMENT & NOTICE PAY RECOVERY BREAKDOWN (EMPLOYEE VISIBILITY) */}
              {fnfRecord && (() => {
                const fnfEval = evaluateFnfDeadline(fnfRecord, Date.now(), orgSettings);
                return (
                  <div className="mt-5 rounded-2xl border-2 border-slate-200 bg-slate-50/70 p-4 sm:p-5 space-y-3">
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
                      <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-1.5">
                        <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                          FnF Credits &amp; Recoveries (Schedule A · 2 Working Days)
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Pending Salary ({fnfRecord.pendingSalaryDays}d)</span>
                          <span className="font-mono font-semibold text-emerald-700">+₹{fnfRecord.pendingWagesEarned.toLocaleString('en-IN')}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Leave Encashment ({fnfRecord.leaveEncashmentDays}d)</span>
                          <span className="font-mono font-semibold text-emerald-700">+₹{fnfRecord.leaveEncashmentAmount.toLocaleString('en-IN')}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Advance / Loan Recovery</span>
                          <span className="font-mono font-semibold text-rose-700">-₹{fnfRecord.advanceAndEwaRecovery.toLocaleString('en-IN')}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>Statutory Deductions</span>
                          <span className="font-mono font-semibold text-rose-700">-₹{fnfRecord.statutoryDeductions.toLocaleString('en-IN')}</span>
                        </div>
                      </div>

                      <div className="bg-white rounded-xl border border-amber-200 p-3 space-y-1.5">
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
                            {fnfRecord.noticeShortfallDays || 0}d × ₹{(fnfRecord.noticePayDailyRate || 0).toLocaleString('en-IN')}/d
                          </span>
                        </div>
                        <div className="flex justify-between pt-1 border-t border-amber-100 font-bold">
                          <span className="text-amber-950">Notice Pay Recovery Deducted</span>
                          <span className="font-mono text-rose-700">
                            {fnfRecord.noticePayWaived
                              ? 'Waived (₹0)'
                              : `-₹${(fnfRecord.noticePayRecovery || 0).toLocaleString('en-IN')}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                      <div className="p-3 rounded-xl bg-white border border-slate-200 flex items-center justify-between">
                        <div>
                          <span className="block font-sans text-[10px] font-bold uppercase text-slate-500">Schedule A · Net Wage FnF</span>
                          <span className="text-[11px] font-sans text-slate-600">2 Working Days ({fnfRecord.paymentSchedules?.wageFnf.status || 'PENDING'})</span>
                        </div>
                        <span className="text-base font-black text-slate-900">
                          ₹{(fnfRecord.fnfWageNetPayable ?? fnfRecord.netFnfPayable).toLocaleString('en-IN')}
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
                          ₹{fnfRecord.gratuityPayable.toLocaleString('en-IN')}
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
                            {op.offCycleType === 'GRATUITY_SETTLEMENT' ? 'Gratuity Slip' : 'Wage FnF Slip'} · ₹{op.netPayable.toLocaleString('en-IN')}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Bottom Total Bar */}
              {payroll && (
                <div className="mt-5 p-4 rounded-2xl bg-slate-900 text-white flex items-center justify-between">
                  <div>
                    <span className="text-[11px] text-slate-400 block font-medium">Net Disbursed Amount</span>
                    <span className="text-xs text-slate-300">Credited to Bank / Handed over in Cash</span>
                  </div>
                  <div className="text-xl sm:text-2xl font-black font-mono tabular-nums text-emerald-400">
                    ₹{(payroll.netPayable ?? 0).toLocaleString('en-IN')}
                  </div>
                </div>
              )}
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
            <div className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5">
              <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-2">
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
                    Assigned Shift Roster
                  </span>
                  <h3 className="text-lg sm:text-xl font-bold text-slate-900">Your Upcoming Schedule</h3>
                </div>
                <span className="px-3 py-1 bg-blue-50 text-blue-700 rounded-xl text-xs font-semibold self-start sm:self-auto">
                  {matchedShiftConfig?.name ||
                    nextScheduledShift?.shiftName ||
                    (upcomingShifts.length > 0 ? `${upcomingShifts.length} Upcoming` : 'No Shift Assigned')}
                </span>
              </div>

              {/* Shift Rules Card — Derived strictly from Firestore ShiftConfig / upcoming shift */}
              {(matchedShiftConfig || nextScheduledShift) && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Shift Timings</span>
                    <span className="text-sm font-bold text-slate-900 font-mono">
                      {matchedShiftConfig
                        ? `${formatShiftTime12h(matchedShiftConfig.startTime)} – ${formatShiftTime12h(matchedShiftConfig.endTime)}`
                        : nextScheduledShift?.startTime && nextScheduledShift?.endTime
                        ? `${formatShiftTime12h(nextScheduledShift.startTime)} – ${formatShiftTime12h(nextScheduledShift.endTime)}`
                        : '—'}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Grace Period</span>
                    <span className="text-sm font-bold text-slate-900 font-mono">
                      {typeof matchedShiftConfig?.gracePeriodMins === 'number'
                        ? `${matchedShiftConfig.gracePeriodMins} Minutes`
                        : '—'}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Lunch &amp; Breaks</span>
                    <span className="text-sm font-bold text-slate-900 font-mono">
                      {typeof matchedShiftConfig?.breakDurationMins === 'number'
                        ? `${matchedShiftConfig.breakDurationMins} Mins`
                        : nextScheduledShift?.durationHours
                        ? `${nextScheduledShift.durationHours}h Shift`
                        : '—'}
                    </span>
                  </div>
                </div>
              )}

              {/* Upcoming Shifts from Firestore `shifts` collection */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Upcoming Shifts (From {scheduleFromDate})
                  </h4>
                  <span className="text-[11px] font-mono text-slate-500">
                    {upcomingShifts.length} {upcomingShifts.length === 1 ? 'shift' : 'shifts'}
                  </span>
                </div>

                {upcomingShifts.length === 0 ? (
                  <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
                    <CalendarClock size={26} className="mx-auto text-slate-400" />
                    <p className="text-xs font-bold text-slate-700">No Upcoming Shifts Scheduled</p>
                    <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
                      No upcoming shift assignments were found for your account from {scheduleFromDate} onwards. Check back once your manager publishes the next roster.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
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
                          className="p-3 rounded-2xl border border-slate-100 flex items-center justify-between gap-3 text-xs hover:bg-slate-50 transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                                isOff
                                  ? 'bg-amber-100 text-amber-800'
                                  : meta.relativeBadge === 'Today'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-blue-100 text-blue-800'
                              }`}
                            >
                              {meta.shortWeekday}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-slate-900">{meta.weekday}</span>
                                {meta.relativeBadge && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                                      meta.relativeBadge === 'Today'
                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                        : 'bg-blue-50 text-blue-700 border border-blue-200'
                                    }`}
                                  >
                                    {meta.relativeBadge}
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-slate-500 font-mono block">
                                {meta.formattedDate}
                                {shift.shiftName && !isOff ? ` · ${shift.shiftName}` : ''}
                              </span>
                              {shift.notes && (
                                <span className="text-[10px] text-slate-400 block truncate">
                                  {shift.notes}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span
                              className={`font-mono font-semibold block ${
                                isOff ? 'text-amber-700' : 'text-slate-800'
                              }`}
                            >
                              {timeDisplay}
                            </span>
                            <span className="block text-[10px] text-slate-500">
                              {isOff
                                ? 'Rest Day'
                                : [
                                    shift.department || shift.location || 'Scheduled',
                                    shift.durationHours > 0 ? `${shift.durationHours}h` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {/* ================================================================= */}
        {/* TAB 3: ATTENDANCE SUMMARY (FIRESTORE `attendance`, CURRENT MONTH) */}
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
              <p className="text-xs text-slate-600 max-w-md mx-auto">{attendanceError}</p>
              <button
                type="button"
                onClick={() => setDataRefreshCount((c) => c + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>Retry</span>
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
              <div className="bg-white rounded-3xl p-5 sm:p-8 shadow-sm border border-slate-200 space-y-5">
                <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-2">
                  <div>
                    <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">
                      Current Month Attendance Register
                    </span>
                    <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                      Punch Records for {formattedAttendanceMonth}
                    </h3>
                  </div>
                  <span className="px-3 py-1 bg-emerald-50 text-emerald-700 rounded-xl text-xs font-semibold self-start sm:self-auto font-mono">
                    {attendance.length} {attendance.length === 1 ? 'Log' : 'Logs'} Recorded
                  </span>
                </div>

                {/* Attendance Metrics — Real counts strictly from Firestore */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 bg-emerald-50 rounded-2xl border border-emerald-100 text-center">
                    <span className="text-[11px] text-emerald-800 block">Full Days</span>
                    <span className="text-lg font-bold text-emerald-700 font-mono tabular-nums">
                      {fullDaysCount}
                    </span>
                  </div>
                  <div className="p-3 bg-amber-50 rounded-2xl border border-amber-100 text-center">
                    <span className="text-[11px] text-amber-800 block">Half Days</span>
                    <span className="text-lg font-bold text-amber-700 font-mono tabular-nums">
                      {halfDaysCount}
                    </span>
                  </div>
                  <div className="p-3 bg-rose-50 rounded-2xl border border-rose-100 text-center">
                    <span className="text-[11px] text-rose-800 block">Absent Days</span>
                    <span className="text-lg font-bold text-rose-700 font-mono tabular-nums">
                      {absentDaysCount}
                    </span>
                  </div>
                  <div className="p-3 bg-blue-50 rounded-2xl border border-blue-100 text-center">
                    <span className="text-[11px] text-blue-800 block">Overtime</span>
                    <span className="text-lg font-bold text-blue-700 font-mono tabular-nums">
                      {totalOvertimeHours}h
                    </span>
                  </div>
                </div>

                {/* Daily Punch List */}
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                    Daily Check-In &amp; Check-Out History
                  </h4>
                  <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                    {attendance.length === 0 ? (
                      <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
                        <ClipboardList size={26} className="mx-auto text-slate-400" />
                        <p className="text-xs font-bold text-slate-700">
                          No Attendance Logs for {formattedAttendanceMonth}
                        </p>
                        <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
                          Your daily check-in and check-out punches for this month will appear here as soon as they are recorded.
                        </p>
                      </div>
                    ) : (
                      attendance.map((rec) => {
                        const netHours = rec.hours?.net ?? 0;
                        const otHours = rec.hours?.overtime ?? 0;

                        return (
                          <div
                            key={rec.id || rec.date}
                            className="p-3 rounded-2xl border border-slate-100 flex items-center justify-between text-xs hover:bg-slate-50 transition-colors"
                          >
                            <div className="flex items-center gap-2.5">
                              <div
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                  rec.status === 'PRESENT' || rec.status === 'HOLIDAY_WORKED'
                                    ? 'bg-emerald-500'
                                    : rec.status === 'HALF_DAY'
                                    ? 'bg-amber-500'
                                    : rec.status === 'WEEKLY_OFF' ||
                                      rec.status === 'PUBLIC_HOLIDAY' ||
                                      rec.status === 'UNPAID_HOLIDAY'
                                    ? 'bg-slate-300'
                                    : rec.status === 'ON_LEAVE'
                                    ? 'bg-blue-400'
                                    : 'bg-rose-500'
                                }`}
                              />
                              <div>
                                <span className="font-bold text-slate-900 font-mono">{rec.date}</span>
                                <span className="text-[10px] text-slate-500 block">
                                  {rec.status.replace(/_/g, ' ')}
                                  {rec.lateStatus?.isLate && rec.lateStatus.lateByMins > 0
                                    ? ` · Late ${rec.lateStatus.lateByMins}m`
                                    : ''}
                                </span>
                              </div>
                            </div>

                            <div className="text-right font-mono text-slate-700">
                              {rec.timeline && rec.timeline.length > 0 ? (
                                <span>
                                  {new Date(rec.timeline[0].timestamp).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                  {' → '}
                                  {rec.timeline.length > 1
                                    ? new Date(rec.timeline[rec.timeline.length - 1].timestamp).toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })
                                    : 'Pending Out'}
                                </span>
                              ) : rec.checkIn ? (
                                <span>
                                  {rec.checkIn}
                                  {rec.checkOut ? ` → ${rec.checkOut}` : ' → Pending Out'}
                                </span>
                              ) : (
                                <span className="text-slate-400">No Punch Timestamps</span>
                              )}
                              <span className="block text-[10px] text-slate-500 tabular-nums">
                                Net: {netHours} hrs
                                {otHours > 0 ? ` · +${otHours}h OT` : ''}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            );
          })()
        )}

      </main>

      {/* ================================================================= */}
      {/* MANDATORY FOOTER: EXACT TEXT REQUIRED IN ACCEPTANCE CRITERIA      */}
      {/* "This link expires on [date]. Ask your manager for a new one."    */}
      {/* ================================================================= */}
      <footer className="max-w-3xl mx-auto px-4 mt-8 w-full text-center text-xs text-slate-500 space-y-1.5 print:mt-4">
        <div className="p-3 bg-white rounded-2xl border border-slate-200/80 shadow-xs">
          <p className="font-semibold text-slate-700">
            This link expires on <span className="font-mono text-slate-900 font-bold">{formattedExpiry}</span>. Ask your manager for a new one.
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Cryptographically signed &amp; scoped read-only view. No login or password required.
          </p>
        </div>

        <div className="text-[11px] text-slate-400 pt-1">
          Powered by WorkforcePro • Industrial Workforce Automation
        </div>
      </footer>
    </div>
  );
};
