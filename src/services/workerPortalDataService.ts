// src/services/workerPortalDataService.ts
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  QueryConstraint,
} from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import {
  AttendanceRecord,
  FnfSettlementRecord,
  MonthlyPayroll,
  OrgSettings,
  Worker,
} from '../types/index';
import { normalizeWorker } from './db';

export const PAYROLL_RECORDS_COLLECTION = 'payroll_records';
export const LEGACY_PAYROLLS_COLLECTION = 'payrolls';
export const ATTENDANCE_COLLECTION = 'attendance';
export const SHIFTS_COLLECTION = 'shifts';
export const WORKERS_COLLECTION = 'workers';
export const SETTINGS_COLLECTION = 'settings';
export const TENANTS_COLLECTION = 'tenants';
export const FNF_SETTLEMENTS_COLLECTION = 'fnf_settlements';
export const FNF_OFFCYCLE_PAYROLLS_COLLECTION = 'fnf_offcycle_payrolls';

const FIRESTORE_QUERY_TIMEOUT_MS = 8000;

export enum PortalFirestoreOperationType {
  GET = 'get',
  LIST = 'list',
}

interface PortalFirestoreErrorInfo {
  error: string;
  code?: string;
  operationType: PortalFirestoreOperationType;
  path: string;
  authInfo: {
    userId: string | null;
    email: string | null;
    isAnonymous: boolean | null;
  };
}

export interface WorkerShiftRecord {
  id: string;
  tenantId: string;
  workerId: string;
  assignedWorkerId?: string;
  workerName?: string;
  date: string; // YYYY-MM-DD
  shiftConfigId?: string;
  shiftName: string;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  durationHours: number;
  department?: string;
  location?: string;
  status: 'PUBLISHED' | 'SCHEDULED' | 'DRAFT' | 'WEEKLY_OFF' | 'COMPLETED' | 'CANCELLED';
  isWeeklyOff?: boolean;
  notes?: string;
  rosterScheduleId?: string;
  updatedAt?: string;
}

export interface WorkerPayslipFetchResult {
  latest: MonthlyPayroll | null;
  history: MonthlyPayroll[];
  sourceCollection: 'payroll_records' | 'payrolls' | null;
  error?: string;
}

export interface WorkerAttendanceFetchResult {
  records: AttendanceRecord[];
  month: string; // YYYY-MM
  error?: string;
}

export interface WorkerScheduleFetchResult {
  shifts: WorkerShiftRecord[];
  fromDate: string; // YYYY-MM-DD
  error?: string;
}

export interface WorkerTenantContextResult {
  branding: { appName: string; primaryColor: string; logoUrl?: string } | null;
  orgSettings: OrgSettings | null;
}

export function getCurrentLocalMonthIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getTodayLocalDateIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function withQueryTimeout<T>(promise: Promise<T>, timeoutMs = FIRESTORE_QUERY_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Firestore query timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function logPortalFirestoreError(
  error: unknown,
  operationType: PortalFirestoreOperationType,
  path: string
): PortalFirestoreErrorInfo {
  const errCode =
    error && typeof error === 'object' && 'code' in error ? String((error as any).code) : undefined;
  const info: PortalFirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    code: errCode,
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
    },
  };
  console.warn('[WorkerPortalDataService] Firestore read error:', JSON.stringify(info));
  return info;
}

function isMissingIndexError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as any).code || '').toLowerCase();
  const message = String((error as any).message || '').toLowerCase();
  return (
    code === 'failed-precondition' ||
    message.includes('requires an index') ||
    message.includes('failed-precondition')
  );
}

function toNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toIsoDateString(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 10);
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return getTodayLocalDateIso(parsed);
    }
    return trimmed;
  }
  if (typeof value === 'object' && value !== null) {
    if ('toDate' in value && typeof (value as any).toDate === 'function') {
      const d = (value as any).toDate() as Date;
      return getTodayLocalDateIso(d);
    }
    if ('seconds' in value && typeof (value as any).seconds === 'number') {
      return getTodayLocalDateIso(new Date((value as any).seconds * 1000));
    }
  }
  return '';
}

function extractPayPeriodKey(raw: Record<string, any>): string {
  const candidate =
    raw.payPeriod ||
    raw.month ||
    raw.payrollMonth ||
    raw.period ||
    raw.periodEnd ||
    raw.periodStart ||
    '';
  if (typeof candidate === 'string' && candidate.trim()) {
    const trimmed = candidate.trim();
    const ymMatch = trimmed.match(/^(\d{4}-\d{2})/);
    if (ymMatch) return ymMatch[1];
    return trimmed;
  }
  const parsedDate = toIsoDateString(candidate);
  return parsedDate ? parsedDate.slice(0, 7) : '';
}

function extractPayPeriodSortKey(raw: Record<string, any>): string {
  const periodKey = extractPayPeriodKey(raw);
  const periodEnd = toIsoDateString(raw.periodEnd || raw.payDate || raw.paidAt);
  const updatedAt =
    typeof raw.updatedAt === 'string'
      ? raw.updatedAt
      : typeof raw.createdAt === 'string'
      ? raw.createdAt
      : '';
  return `${periodKey}|${periodEnd}|${updatedAt}`;
}

function normalizePayrollRecord(
  docId: string,
  raw: Record<string, any>,
  fallbackTenantId: string,
  fallbackWorkerId: string
): MonthlyPayroll {
  const month = extractPayPeriodKey(raw) || getCurrentLocalMonthIso();
  const rawAttendance = raw.attendanceSummary || {};
  const rawEarnings = raw.earnings || {};
  const rawAllowances = rawEarnings.allowances || raw.allowances || {};
  const rawDeductions = raw.deductions || {};

  const basic = toNumber(rawEarnings.basic ?? raw.basicPay ?? raw.basic);
  const overtime = toNumber(rawEarnings.overtime ?? raw.overtimePay ?? raw.overtime);
  const travel = toNumber(rawAllowances.travel ?? raw.travelAllowance);
  const food = toNumber(rawAllowances.food ?? raw.foodAllowance);
  const otherAllowances = toNumber(rawAllowances.other ?? raw.otherAllowances);
  const computedGross = basic + overtime + travel + food + otherAllowances;
  const gross = toNumber(rawEarnings.gross ?? raw.grossPay ?? raw.grossEarnings, computedGross);

  const advances = toNumber(rawDeductions.advances ?? raw.advancesDeduction ?? raw.advances);
  const processingFee = toNumber(rawDeductions.processingFee ?? raw.processingFee);
  const canteen = toNumber(rawDeductions.canteen ?? raw.canteenDeduction);
  const statutoryDeductionsTotal = raw.statutory
    ? toNumber(raw.statutory.employeePf) +
      toNumber(raw.statutory.employeeEsi) +
      toNumber(raw.statutory.professionalTax) +
      toNumber(raw.statutory.employeeLwf) +
      toNumber(raw.statutory.tds)
    : 0;
  const computedDeductions = advances + processingFee + canteen + statutoryDeductionsTotal;
  const deductionsTotal = toNumber(
    rawDeductions.total ?? (typeof raw.deductions === 'number' ? raw.deductions : undefined) ?? raw.totalDeductions,
    computedDeductions
  );

  const netPayable = toNumber(
    raw.netPayable ?? raw.netPay ?? raw.netSalary ?? raw.takeHomePay,
    Math.max(0, gross - deductionsTotal)
  );

  const presentDays = toNumber(rawAttendance.presentDays ?? raw.presentDays);
  const absentDays = toNumber(rawAttendance.absentDays ?? raw.absentDays);
  const halfDays = toNumber(rawAttendance.halfDays ?? raw.halfDays);
  const weeklyOffs = toNumber(rawAttendance.weeklyOffs ?? raw.weeklyOffs);
  const publicHolidays = toNumber(rawAttendance.publicHolidays ?? raw.publicHolidays);
  const holidayWorkedDays = toNumber(rawAttendance.holidayWorkedDays ?? raw.holidayWorkedDays);
  const paidLeaves = toNumber(rawAttendance.paidLeaves ?? raw.paidLeaves);
  const unpaidLeaves = toNumber(rawAttendance.unpaidLeaves ?? raw.unpaidLeaves);
  const payableDays = toNumber(
    rawAttendance.payableDays ?? raw.payableDays,
    presentDays + halfDays * 0.5 + weeklyOffs + publicHolidays + paidLeaves
  );
  const totalRegularHours = toNumber(rawAttendance.totalRegularHours ?? raw.totalRegularHours);
  const totalOvertimeHours = toNumber(
    rawAttendance.totalOvertimeHours ?? raw.overtimeHours ?? raw.totalOvertimeHours
  );
  const totalDays = toNumber(
    rawAttendance.totalDays ?? raw.totalDays,
    presentDays + absentDays + halfDays + weeklyOffs + publicHolidays + paidLeaves + unpaidLeaves
  );

  return {
    ...(raw as MonthlyPayroll),
    id: raw.id || docId,
    tenantId: raw.tenantId || fallbackTenantId,
    workerId: raw.workerId || fallbackWorkerId,
    workerName: raw.workerName || '',
    workerDesignation: raw.workerDesignation || raw.designation || '',
    workerDepartment: raw.workerDepartment || raw.department || '',
    workerUan: raw.workerUan || raw.uan || undefined,
    workerBankAccountLast4: raw.workerBankAccountLast4 || undefined,
    workerBankName: raw.workerBankName || undefined,
    currencyCode: raw.currencyCode || undefined,
    currencySymbol: raw.currencySymbol || undefined,
    currencyLocale: raw.currencyLocale || undefined,
    customColumns: Array.isArray(raw.customColumns) ? raw.customColumns : undefined,
    month,
    attendanceSummary: {
      totalDays,
      presentDays,
      absentDays,
      halfDays,
      weeklyOffs,
      publicHolidays,
      holidayWorkedDays,
      payableDays,
      totalRegularHours,
      totalOvertimeHours,
      paidLeaves,
      unpaidLeaves,
    },
    earnings: {
      ...rawEarnings,
      basic,
      overtime,
      allowances: {
        travel,
        food,
        other: otherAllowances,
      },
      gross,
    },
    deductions: {
      ...rawDeductions,
      advances,
      ...(typeof rawDeductions.loanRecovery === 'number'
        ? { loanRecovery: toNumber(rawDeductions.loanRecovery) }
        : {}),
      processingFee,
      canteen,
      total: deductionsTotal,
      details: Array.isArray(rawDeductions.details) ? rawDeductions.details : [],
    },
    netPayable,
    status: raw.status || 'FINALIZED',
  };
}

function normalizeAttendanceRecord(
  docId: string,
  raw: Record<string, any>,
  fallbackTenantId: string,
  fallbackWorkerId: string
): AttendanceRecord {
  const normalizedDate = toIsoDateString(raw.date);
  const rawHours = raw.hours || {};
  const rawTimeline = Array.isArray(raw.timeline) ? raw.timeline : [];

  return {
    ...(raw as AttendanceRecord),
    id: raw.id || docId,
    tenantId: raw.tenantId || fallbackTenantId,
    workerId: raw.workerId || fallbackWorkerId,
    workerName: raw.workerName || '',
    date: normalizedDate || String(raw.date || ''),
    shiftId: raw.shiftId || '',
    status: raw.status || 'PRESENT',
    timeline: rawTimeline,
    lateStatus: raw.lateStatus || {
      isLate: false,
      lateByMins: 0,
      penaltyApplied: false,
    },
    hours: {
      gross: toNumber(rawHours.gross ?? raw.grossHours),
      net: toNumber(rawHours.net ?? raw.netHours),
      overtime: toNumber(rawHours.overtime ?? raw.overtimeHours),
    },
  };
}

function computeDurationHours(startTime: string, endTime: string): number {
  const startParts = startTime.split(':').map(Number);
  const endParts = endTime.split(':').map(Number);
  if (
    startParts.length < 2 ||
    endParts.length < 2 ||
    startParts.some(Number.isNaN) ||
    endParts.some(Number.isNaN)
  ) {
    return 0;
  }
  const startMins = startParts[0] * 60 + startParts[1];
  let endMins = endParts[0] * 60 + endParts[1];
  if (endMins <= startMins) {
    endMins += 24 * 60;
  }
  return Math.round(((endMins - startMins) / 60) * 10) / 10;
}

function normalizeShiftRecord(
  docId: string,
  raw: Record<string, any>,
  fallbackTenantId: string,
  fallbackWorkerId: string
): WorkerShiftRecord {
  const date = toIsoDateString(raw.date || raw.shiftDate);
  const startTime = typeof raw.startTime === 'string' ? raw.startTime.trim() : '';
  const endTime = typeof raw.endTime === 'string' ? raw.endTime.trim() : '';
  const isWeeklyOff =
    Boolean(raw.isWeeklyOff) ||
    String(raw.status || '').toUpperCase() === 'WEEKLY_OFF' ||
    String(raw.type || '').toUpperCase() === 'WEEKLY_OFF';
  const durationHours =
    typeof raw.durationHours === 'number' && Number.isFinite(raw.durationHours)
      ? raw.durationHours
      : startTime && endTime
      ? computeDurationHours(startTime, endTime)
      : 0;

  return {
    id: raw.id || docId,
    tenantId: raw.tenantId || fallbackTenantId,
    workerId: raw.workerId || raw.assignedWorkerId || fallbackWorkerId,
    assignedWorkerId: raw.assignedWorkerId,
    workerName: raw.workerName || raw.assignedWorkerName,
    date,
    shiftConfigId: raw.shiftConfigId || raw.shiftId,
    shiftName: raw.shiftName || raw.name || (isWeeklyOff ? 'Weekly Off' : 'Assigned Shift'),
    startTime,
    endTime,
    durationHours,
    department: raw.department,
    location: raw.location || raw.branchName || raw.siteName,
    status: (isWeeklyOff ? 'WEEKLY_OFF' : raw.status || 'PUBLISHED') as WorkerShiftRecord['status'],
    isWeeklyOff,
    notes: raw.notes,
    rosterScheduleId: raw.rosterScheduleId,
    updatedAt: raw.updatedAt,
  };
}

async function runIndexedOrFallbackQuery(
  collectionName: string,
  primaryConstraints: QueryConstraint[],
  fallbackConstraints: QueryConstraint[]
) {
  const colRef = collection(db, collectionName);
  try {
    return await withQueryTimeout(getDocs(query(colRef, ...primaryConstraints)));
  } catch (err) {
    if (isMissingIndexError(err) && fallbackConstraints.length > 0) {
      return await withQueryTimeout(getDocs(query(colRef, ...fallbackConstraints)));
    }
    throw err;
  }
}

export const workerPortalDataService = {
  /**
   * Fetches the verified worker profile directly from Firestore using workerId + tenantId.
   * Returns null if not found (never fabricates hardcoded wage data).
   */
  fetchWorkerProfile: async (tenantId: string, workerId: string): Promise<Worker | null> => {
    if (!tenantId || !workerId) return null;

    const docPath = `${WORKERS_COLLECTION}/${workerId}`;
    try {
      const snap = await withQueryTimeout(getDoc(doc(db, WORKERS_COLLECTION, workerId)));
      if (snap.exists()) {
        const data = snap.data();
        if ((!data.tenantId || data.tenantId === tenantId) && !data.deletedAt) {
          return normalizeWorker({ id: snap.id, ...data });
        }
      }
    } catch (error) {
      logPortalFirestoreError(error, PortalFirestoreOperationType.GET, docPath);
    }

    // Secondary lookup in case worker doc ID differs from stored `id` field
    try {
      const snap = await runIndexedOrFallbackQuery(
        WORKERS_COLLECTION,
        [where('tenantId', '==', tenantId), where('id', '==', workerId)],
        [where('tenantId', '==', tenantId)]
      );
      const match = snap.docs.find((d) => {
        const data = d.data();
        return !data.deletedAt && (d.id === workerId || data.id === workerId);
      });
      if (match) {
        return normalizeWorker({ id: match.id, ...match.data() });
      }
    } catch (error) {
      logPortalFirestoreError(error, PortalFirestoreOperationType.LIST, WORKERS_COLLECTION);
    }

    return null;
  },

  /**
   * Fetches tenant workers list strictly for POSH_COMPLAINT respondent selection when authorized.
   */
  fetchTenantWorkersForPosh: async (tenantId: string): Promise<Worker[]> => {
    if (!tenantId) return [];
    try {
      const snap = await withQueryTimeout(
        getDocs(query(collection(db, WORKERS_COLLECTION), where('tenantId', '==', tenantId)))
      );
      return snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((d: any) => !d.deletedAt)
        .map((d) => normalizeWorker(d));
    } catch (error) {
      logPortalFirestoreError(error, PortalFirestoreOperationType.LIST, WORKERS_COLLECTION);
      return [];
    }
  },

  /**
   * Fetches real tenant branding and organization settings from Firestore (tenants/{tenantId} & settings/{tenantId}).
   */
  fetchTenantBrandingAndSettings: async (tenantId: string): Promise<WorkerTenantContextResult> => {
    if (!tenantId) return { branding: null, orgSettings: null };

    let branding: WorkerTenantContextResult['branding'] = null;
    let orgSettings: OrgSettings | null = null;

    await Promise.all([
      (async () => {
        const path = `${TENANTS_COLLECTION}/${tenantId}`;
        try {
          const snap = await withQueryTimeout(getDoc(doc(db, TENANTS_COLLECTION, tenantId)));
          if (snap.exists()) {
            const data = snap.data();
            const b = data.branding || {};
            if (b.appName || b.primaryColor || data.companyName || data.name) {
              branding = {
                appName: b.appName || data.companyName || data.name || 'WorkForce Pro',
                primaryColor: b.primaryColor || '#2563eb',
                logoUrl: b.logoUrl || undefined,
              };
            }
          }
        } catch (error) {
          logPortalFirestoreError(error, PortalFirestoreOperationType.GET, path);
        }
      })(),
      (async () => {
        const path = `${SETTINGS_COLLECTION}/${tenantId}`;
        try {
          const snap = await withQueryTimeout(getDoc(doc(db, SETTINGS_COLLECTION, tenantId)));
          if (snap.exists()) {
            const data = snap.data();
            orgSettings = {
              shifts: Array.isArray(data.shifts) ? data.shifts : [],
              enableBreakTracking: Boolean(data.enableBreakTracking),
              strictLiveness: Boolean(data.strictLiveness),
              baseLocation: data.baseLocation,
              branches: Array.isArray(data.branches) ? data.branches : [],
              departments: Array.isArray(data.departments) ? data.departments : [],
              weeklyOffs: data.weeklyOffs,
              holidays: Array.isArray(data.holidays) ? data.holidays : [],
              enableSandwichRule: Boolean(data.enableSandwichRule),
              holidayPayMultiplier: data.holidayPayMultiplier,
              compliance: data.compliance,
              expensePolicy: data.expensePolicy,
              leavePolicy: data.leavePolicy,
              ewaConfig: data.ewaConfig,
              geofencePolicy: data.geofencePolicy,
              maxGpsAccuracyMeters: data.maxGpsAccuracyMeters,
              allowLowAccuracy: data.allowLowAccuracy,
              currencyCode: data.currencyCode,
              currencySymbol: data.currencySymbol,
              currencyLocale: data.currencyLocale,
              payslipConfig: data.payslipConfig,
            };
          }
        } catch (error) {
          logPortalFirestoreError(error, PortalFirestoreOperationType.GET, path);
        }
      })(),
    ]);

    // Demo-tenant local fallback so Magic Link previews mirror manager branding & currency settings
    if (tenantId === 'demo-tenant-id' && typeof window !== 'undefined') {
      if (!branding) {
        try {
          const cachedBranding = window.localStorage.getItem(`tenant_branding_${tenantId}`);
          if (cachedBranding) {
            const parsed = JSON.parse(cachedBranding);
            branding = {
              appName: parsed.appName || 'WorkForce Pro',
              primaryColor: parsed.primaryColor || '#2563eb',
              logoUrl: parsed.logoUrl || undefined,
            };
          }
        } catch {
          // ignore localStorage errors
        }
      }
      if (!orgSettings) {
        try {
          const cachedSettings = window.localStorage.getItem(`demo_settings_${tenantId}`);
          if (cachedSettings) {
            orgSettings = JSON.parse(cachedSettings) as OrgSettings;
          }
        } catch {
          // ignore localStorage errors
        }
      }
    }

    return { branding, orgSettings };
  },

  /**
   * Payslip: Queries Firestore `payroll_records` collection for the latest pay period
   * where `workerId` and `tenantId` match.
   * Falls back strictly to the legacy Firestore `payrolls` collection only if `payroll_records`
   * has zero documents for this worker (never fabricates hardcoded/dummy payslip values).
   */
  fetchLatestWorkerPayslip: async (
    tenantId: string,
    workerId: string
  ): Promise<WorkerPayslipFetchResult> => {
    if (!tenantId || !workerId) {
      return { latest: null, history: [], sourceCollection: null };
    }

    const queryCollection = async (
      collectionName: 'payroll_records' | 'payrolls'
    ): Promise<MonthlyPayroll[]> => {
      const snap = await runIndexedOrFallbackQuery(
        collectionName,
        [where('tenantId', '==', tenantId), where('workerId', '==', workerId)],
        [where('workerId', '==', workerId)]
      );

      const matched = snap.docs
        .map((d) => ({ docId: d.id, raw: d.data() as Record<string, any> }))
        .filter(({ raw }) => !raw.deletedAt && (!raw.tenantId || raw.tenantId === tenantId));

      matched.sort((a, b) =>
        extractPayPeriodSortKey(b.raw).localeCompare(extractPayPeriodSortKey(a.raw))
      );

      return matched.map(({ docId, raw }) =>
        normalizePayrollRecord(docId, raw, tenantId, workerId)
      );
    };

    try {
      const primaryRecords = await queryCollection(PAYROLL_RECORDS_COLLECTION);
      if (primaryRecords.length > 0) {
        return {
          latest: primaryRecords[0],
          history: primaryRecords,
          sourceCollection: 'payroll_records',
        };
      }

      // Read-only fallback to legacy Firestore `payrolls` collection if tenant has pre-migration docs
      try {
        const legacyRecords = await queryCollection(LEGACY_PAYROLLS_COLLECTION);
        if (legacyRecords.length > 0) {
          return {
            latest: legacyRecords[0],
            history: legacyRecords,
            sourceCollection: 'payrolls',
          };
        }
      } catch (legacyErr) {
        logPortalFirestoreError(
          legacyErr,
          PortalFirestoreOperationType.LIST,
          LEGACY_PAYROLLS_COLLECTION
        );
      }

      // Demo-tenant local fallback: read only real payrolls saved by the manager (never fabricates unrun months)
      if (tenantId === 'demo-tenant-id' && typeof window !== 'undefined') {
        try {
          const demoMatched: MonthlyPayroll[] = [];
          for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i);
            if (!key || !key.startsWith('demo_payrolls_')) continue;
            const rawList = window.localStorage.getItem(key);
            if (!rawList) continue;
            const parsed = JSON.parse(rawList);
            if (!Array.isArray(parsed)) continue;
            parsed.forEach((item: Record<string, any>) => {
              if (item && item.workerId === workerId && !item.deletedAt) {
                demoMatched.push(
                  normalizePayrollRecord(item.id || `${key}_${workerId}`, item, tenantId, workerId)
                );
              }
            });
          }
          if (demoMatched.length > 0) {
            demoMatched.sort((a, b) =>
              extractPayPeriodSortKey(b as Record<string, any>).localeCompare(
                extractPayPeriodSortKey(a as Record<string, any>)
              )
            );
            return {
              latest: demoMatched[0],
              history: demoMatched,
              sourceCollection: 'payroll_records',
            };
          }
        } catch {
          // ignore localStorage parse errors
        }
      }

      return {
        latest: null,
        history: [],
        sourceCollection: null,
      };
    } catch (error) {
      logPortalFirestoreError(
        error,
        PortalFirestoreOperationType.LIST,
        PAYROLL_RECORDS_COLLECTION
      );
      return {
        latest: null,
        history: [],
        sourceCollection: null,
        error: 'Unable to load payslip records from Firestore. Please tap Refresh to retry.',
      };
    }
  },

  /**
   * Attendance: Queries Firestore `attendance` collection for the current month (`YYYY-MM`),
   * strictly filtered by `workerId` and `tenantId`.
   */
  fetchCurrentMonthWorkerAttendance: async (
    tenantId: string,
    workerId: string,
    monthOverride?: string
  ): Promise<WorkerAttendanceFetchResult> => {
    const month = monthOverride || getCurrentLocalMonthIso();
    if (!tenantId || !workerId) {
      return { records: [], month };
    }

    const monthStart = `${month}-01`;
    const monthEnd = `${month}-31`;

    try {
      let snap;
      try {
        snap = await withQueryTimeout(
          getDocs(
            query(
              collection(db, ATTENDANCE_COLLECTION),
              where('tenantId', '==', tenantId),
              where('workerId', '==', workerId),
              where('date', '>=', monthStart),
              where('date', '<=', monthEnd)
            )
          )
        );
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        snap = await runIndexedOrFallbackQuery(
          ATTENDANCE_COLLECTION,
          [where('tenantId', '==', tenantId), where('workerId', '==', workerId)],
          [where('workerId', '==', workerId)]
        );
      }

      const byDateMap = new Map<string, AttendanceRecord>();
      for (const d of snap.docs) {
        const raw = d.data() as Record<string, any>;
        if (raw.deletedAt) continue;
        if (raw.tenantId && raw.tenantId !== tenantId) continue;
        if (raw.workerId && raw.workerId !== workerId) continue;

        const normalized = normalizeAttendanceRecord(d.id, raw, tenantId, workerId);
        if (!normalized.date.startsWith(month)) continue;
        byDateMap.set(normalized.date, normalized);
      }

      const records = Array.from(byDateMap.values()).sort((a, b) =>
        b.date.localeCompare(a.date)
      );

      return { records, month };
    } catch (error) {
      logPortalFirestoreError(error, PortalFirestoreOperationType.LIST, ATTENDANCE_COLLECTION);
      return {
        records: [],
        month,
        error: 'Unable to load attendance logs from Firestore. Please tap Refresh to retry.',
      };
    }
  },

  /**
   * Schedule: Queries Firestore `shifts` collection for upcoming dates (`date >= today`),
   * strictly filtered by `workerId` (and compatible `assignedWorkerId`) and `tenantId`.
   */
  fetchUpcomingWorkerShifts: async (
    tenantId: string,
    workerId: string,
    fromDateOverride?: string
  ): Promise<WorkerScheduleFetchResult> => {
    const fromDate = fromDateOverride || getTodayLocalDateIso();
    if (!tenantId || !workerId) {
      return { shifts: [], fromDate };
    }

    const queryByField = async (field: 'workerId' | 'assignedWorkerId') => {
      try {
        return await withQueryTimeout(
          getDocs(
            query(
              collection(db, SHIFTS_COLLECTION),
              where('tenantId', '==', tenantId),
              where(field, '==', workerId),
              where('date', '>=', fromDate)
            )
          )
        );
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        return await runIndexedOrFallbackQuery(
          SHIFTS_COLLECTION,
          [where('tenantId', '==', tenantId), where(field, '==', workerId)],
          [where(field, '==', workerId)]
        );
      }
    };

    try {
      const [primarySnap, assignedSnap] = await Promise.all([
        queryByField('workerId'),
        queryByField('assignedWorkerId').catch(() => null),
      ]);

      const deduped = new Map<string, WorkerShiftRecord>();

      const ingestDocs = (docs: Array<{ id: string; data: () => Record<string, any> }>) => {
        for (const d of docs) {
          const raw = d.data();
          if (raw.deletedAt) continue;
          if (raw.tenantId && raw.tenantId !== tenantId) continue;
          const docWorkerId = raw.workerId || raw.assignedWorkerId;
          if (docWorkerId && docWorkerId !== workerId) continue;

          const normalized = normalizeShiftRecord(d.id, raw, tenantId, workerId);
          if (!normalized.date || normalized.date < fromDate) continue;
          if (normalized.status === 'CANCELLED') continue;

          deduped.set(normalized.id, normalized);
        }
      };

      ingestDocs(primarySnap.docs);
      if (assignedSnap) {
        ingestDocs(assignedSnap.docs);
      }

      const shifts = Array.from(deduped.values()).sort((a, b) => {
        const dateCmp = a.date.localeCompare(b.date);
        if (dateCmp !== 0) return dateCmp;
        return (a.startTime || '').localeCompare(b.startTime || '');
      });

      return { shifts, fromDate };
    } catch (error) {
      logPortalFirestoreError(error, PortalFirestoreOperationType.LIST, SHIFTS_COLLECTION);
      return {
        shifts: [],
        fromDate,
        error: 'Unable to load upcoming shifts from Firestore. Please tap Refresh to retry.',
      };
    }
  },

  /**
   * Fetches Full & Final settlement and off-cycle FnF payrolls for this worker directly from Firestore.
   */
  fetchWorkerFnfData: async (
    tenantId: string,
    workerId: string
  ): Promise<{ fnfRecord: FnfSettlementRecord | null; offCyclePayrolls: MonthlyPayroll[] }> => {
    if (!tenantId || !workerId) {
      return { fnfRecord: null, offCyclePayrolls: [] };
    }

    let fnfRecord: FnfSettlementRecord | null = null;
    let offCyclePayrolls: MonthlyPayroll[] = [];

    await Promise.all([
      (async () => {
        try {
          const snap = await runIndexedOrFallbackQuery(
            FNF_SETTLEMENTS_COLLECTION,
            [where('tenantId', '==', tenantId), where('workerId', '==', workerId)],
            [where('workerId', '==', workerId)]
          );
          const list = snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as FnfSettlementRecord))
            .filter((r) => !r.tenantId || r.tenantId === tenantId)
            .sort((a, b) => (b.triggeredAt || b.exitDate || '').localeCompare(a.triggeredAt || a.exitDate || ''));
          fnfRecord = list[0] || null;
        } catch (error) {
          logPortalFirestoreError(
            error,
            PortalFirestoreOperationType.LIST,
            FNF_SETTLEMENTS_COLLECTION
          );
        }
      })(),
      (async () => {
        try {
          const snap = await runIndexedOrFallbackQuery(
            FNF_OFFCYCLE_PAYROLLS_COLLECTION,
            [where('tenantId', '==', tenantId), where('workerId', '==', workerId)],
            [where('workerId', '==', workerId)]
          );
          offCyclePayrolls = snap.docs
            .map((d) => normalizePayrollRecord(d.id, d.data(), tenantId, workerId))
            .filter((p) => !p.tenantId || p.tenantId === tenantId)
            .sort((a, b) => (b.paidAt || b.month).localeCompare(a.paidAt || a.month));
        } catch (error) {
          logPortalFirestoreError(
            error,
            PortalFirestoreOperationType.LIST,
            FNF_OFFCYCLE_PAYROLLS_COLLECTION
          );
        }
      })(),
    ]);

    return { fnfRecord, offCyclePayrolls };
  },
};
