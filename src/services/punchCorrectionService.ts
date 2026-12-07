import { doc, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  AttendanceAuditTrailEntry,
  AttendanceRecord,
  DailyWageRecord,
  InboxItem,
  OrgSettings,
  Punch,
  PunchCorrectionAuditEntry,
  PunchCorrectionRequest,
  PunchCorrectionRequestStatus,
  Worker,
} from '../types/index';
import { attendanceLogic } from './attendanceLogic';
import { dbService } from './db';
import { inboxService } from './inboxService';
import { syncService } from './syncService';
import { tenantSecurityService } from './tenantSecurityService';
import { wageService } from './wageService';

export const PUNCH_CORRECTION_REASONS: readonly string[] = [
  'Worker forgot to punch out',
  'Worker forgot to punch in',
  'Network / offline sync issue',
  'Kiosk / biometric device malfunction',
  'GPS / geofence drift error',
  'Shift schedule / supervisor adjustment',
  'Wrong punch type recorded',
] as const;

export const WORKER_CORRECTION_REASONS: readonly string[] = [
  'Worker forgot to punch out',
  'Network / offline sync issue',
  'Phone battery died before shift end',
  'Kiosk / biometric device did not register punch',
  'GPS / location error at shift end',
] as const;

export const APPROVED_LEAVE_CANCEL_WARNING =
  'This worker is on approved leave. Correcting this punch will cancel their leave for this day.';

const E25_AUDIT_STORAGE_PREFIX = 'workforce_e25_punch_correction_audit_v1';
const WORKER_REQUESTS_STORAGE_PREFIX = 'workforce_punch_correction_requests_v1';

const getE25AuditKey = (tenantId: string) => `${E25_AUDIT_STORAGE_PREFIX}_${tenantId}`;
const getWorkerRequestsKey = (tenantId: string) => `${WORKER_REQUESTS_STORAGE_PREFIX}_${tenantId}`;

function stripUndefinedDeep<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(obj as Record<string, any>)) {
      if (val !== undefined) {
        out[key] = stripUndefinedDeep(val);
      }
    }
    return out as T;
  }
  return obj;
}

export function extractTimeHHMM(isoOrTime?: string | null): string {
  if (!isoOrTime) return '';
  const trimmed = String(isoOrTime).trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return '';
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatDisplayTime(isoOrTime?: string | null): string {
  if (!isoOrTime) return '—';
  const trimmed = String(isoOrTime).trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) {
    const [h, m] = trimmed.split(':').map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function combineDateAndTimeToISO(
  dateStr: string,
  timeHHMM: string,
  referenceInHHMM?: string
): string {
  const cleanDate = (dateStr || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const [year, month, day] = cleanDate.split('-').map(Number);
  const [hours, minutes] = timeHHMM.split(':').map(Number);

  const localDate = new Date(year, (month || 1) - 1, day || 1, hours || 0, minutes || 0, 0, 0);

  // Overnight shift handling: if punch-out time is earlier than punch-in time, roll to next calendar day
  if (referenceInHHMM && /^\d{2}:\d{2}$/.test(referenceInHHMM)) {
    const [inH, inM] = referenceInHHMM.split(':').map(Number);
    const inTotalMins = inH * 60 + inM;
    const outTotalMins = (hours || 0) * 60 + (minutes || 0);
    if (outTotalMins < inTotalMins) {
      localDate.setDate(localDate.getDate() + 1);
    }
  }

  return localDate.toISOString();
}

export function getOriginalInOutTimes(record?: AttendanceRecord | null): {
  inTimeIso: string | null;
  outTimeIso: string | null;
} {
  if (!record) return { inTimeIso: null, outTimeIso: null };

  const timeline = Array.isArray(record.timeline) ? record.timeline : [];
  const inPunches = timeline.filter((p) => p.type === 'IN');
  const outPunches = timeline.filter((p) => p.type === 'OUT');

  const legacyIn =
    typeof record.inTime === 'string'
      ? record.inTime
      : record.inTime?.timestamp || record.checkIn || null;
  const legacyOut =
    typeof record.outTime === 'string'
      ? record.outTime
      : record.outTime?.timestamp || record.checkOut || null;

  const firstIn = inPunches[0]?.timestamp || legacyIn;
  const lastOut =
    outPunches.length > 0 ? outPunches[outPunches.length - 1].timestamp : legacyOut;

  return {
    inTimeIso: firstIn,
    outTimeIso: lastOut,
  };
}

export function formatTimePairSummary(inTime?: string | null, outTime?: string | null): string {
  const inStr = inTime ? formatDisplayTime(inTime) : 'No In';
  const outStr = outTime ? formatDisplayTime(outTime) : 'No Out';
  return `In: ${inStr} | Out: ${outStr}`;
}

export function hasMissingPunchOut(record?: AttendanceRecord | null): boolean {
  if (!record) return false;
  if (record.status === 'ON_LEAVE') return false;
  const timeline = Array.isArray(record.timeline) ? record.timeline : [];
  if (timeline.length > 0) {
    const hasIn = timeline.some((p) => p.type === 'IN');
    const lastPunch = timeline[timeline.length - 1];
    return hasIn && lastPunch.type === 'IN';
  }
  return Boolean((record.inTime || record.checkIn) && !record.outTime && !record.checkOut);
}

export interface PunchCorrectionPreviewResult {
  processedRecord: AttendanceRecord | null;
  dailyWage: DailyWageRecord | null;
  previousStatus: string;
  newStatus: string;
  previousNetHours: number;
  newNetHours: number;
  previousOvertimeHours: number;
  newOvertimeHours: number;
  willCancelLeave: boolean;
  cancelledLeaveType?: string;
  validationError: string | null;
}

export interface ApplyManualPunchCorrectionParams {
  tenantId: string;
  worker: Worker;
  date: string; // YYYY-MM-DD
  existingRecord?: AttendanceRecord | null;
  newInTimeHHMM: string;
  newOutTimeHHMM: string;
  reason: string;
  notes?: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  orgSettings: OrgSettings;
  monthlyLateCount?: number;
  source?: 'MANAGER_MANUAL_EDIT' | 'WORKER_REQUEST_APPROVED';
  requestId?: string;
}

export interface ApplyManualPunchCorrectionResult {
  record: AttendanceRecord;
  auditEntry: PunchCorrectionAuditEntry;
  updatedWorker?: Worker;
  dailyWage: DailyWageRecord;
  leaveCancelled: boolean;
  cancelledLeaveType?: string;
  queuedOffline?: boolean;
}

function buildCorrectedTimeline(
  existingRecord: AttendanceRecord | null | undefined,
  date: string,
  newInTimeHHMM: string,
  newOutTimeHHMM: string,
  actorName: string,
  reason: string
): Punch[] {
  const existingTimeline = Array.isArray(existingRecord?.timeline) ? existingRecord!.timeline : [];
  const existingFirstIn = existingTimeline.find((p) => p.type === 'IN');
  const existingLastOut = [...existingTimeline].reverse().find((p) => p.type === 'OUT');

  const inIso = combineDateAndTimeToISO(date, newInTimeHHMM);
  const inPunch: Punch = {
    ...(existingFirstIn || {}),
    timestamp: inIso,
    type: 'IN',
    device: 'MANUAL_CORRECTION_BY_MANAGER',
    method: 'SUPERVISOR',
    isSupervisorOverridden: true,
    overrideReason: `${reason} (by ${actorName})`,
  };

  const timeline: Punch[] = [inPunch];

  if (newOutTimeHHMM && /^\d{2}:\d{2}$/.test(newOutTimeHHMM)) {
    const outIso = combineDateAndTimeToISO(date, newOutTimeHHMM, newInTimeHHMM);
    const outPunch: Punch = {
      ...(existingLastOut || {}),
      timestamp: outIso,
      type: 'OUT',
      device: 'MANUAL_CORRECTION_BY_MANAGER',
      method: 'SUPERVISOR',
      isSupervisorOverridden: true,
      overrideReason: `${reason} (by ${actorName})`,
    };
    timeline.push(outPunch);
  }

  return timeline.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
}

export const punchCorrectionService = {
  /**
   * Computes a non-mutating live preview of the recalculated attendance status,
   * net hours, overtime, and payroll daily wage (preserving 50% Wage & OT rules).
   */
  previewManualPunchCorrection(params: {
    tenantId: string;
    worker: Worker;
    date: string;
    existingRecord?: AttendanceRecord | null;
    newInTimeHHMM: string;
    newOutTimeHHMM: string;
    orgSettings: OrgSettings;
    monthlyLateCount?: number;
  }): PunchCorrectionPreviewResult {
    const {
      tenantId,
      worker,
      date,
      existingRecord,
      newInTimeHHMM,
      newOutTimeHHMM,
      orgSettings,
      monthlyLateCount = 0,
    } = params;

    const willCancelLeave = existingRecord?.status === 'ON_LEAVE';
    const cancelledLeaveType = existingRecord?.leaveInfo?.type;
    const previousStatus = existingRecord?.status || 'ABSENT';
    const previousNetHours = existingRecord?.hours?.net ?? 0;
    const previousOvertimeHours = existingRecord?.hours?.overtime ?? 0;

    if (!newInTimeHHMM || !/^\d{2}:\d{2}$/.test(newInTimeHHMM)) {
      return {
        processedRecord: null,
        dailyWage: null,
        previousStatus,
        newStatus: previousStatus,
        previousNetHours,
        newNetHours: previousNetHours,
        previousOvertimeHours,
        newOvertimeHours: previousOvertimeHours,
        willCancelLeave,
        cancelledLeaveType,
        validationError: 'Please enter a valid Punch In time.',
      };
    }

    if (newOutTimeHHMM && !/^\d{2}:\d{2}$/.test(newOutTimeHHMM)) {
      return {
        processedRecord: null,
        dailyWage: null,
        previousStatus,
        newStatus: previousStatus,
        previousNetHours,
        newNetHours: previousNetHours,
        previousOvertimeHours,
        newOvertimeHours: previousOvertimeHours,
        willCancelLeave,
        cancelledLeaveType,
        validationError: 'Please enter a valid Punch Out time.',
      };
    }

    if (newOutTimeHHMM && newOutTimeHHMM === newInTimeHHMM) {
      return {
        processedRecord: null,
        dailyWage: null,
        previousStatus,
        newStatus: previousStatus,
        previousNetHours,
        newNetHours: 0,
        previousOvertimeHours,
        newOvertimeHours: 0,
        willCancelLeave,
        cancelledLeaveType,
        validationError: 'Punch Out time must be different from Punch In time.',
      };
    }

    const timeline = buildCorrectedTimeline(
      existingRecord,
      date,
      newInTimeHHMM,
      newOutTimeHHMM,
      'Preview',
      'Preview'
    );

    const shift =
      orgSettings.shifts?.find((s) => s.id === worker.shiftId) ||
      orgSettings.shifts?.[0] || {
        id: 'default',
        name: 'General Shift',
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMins: 15,
        maxGraceAllowed: 3,
        breakDurationMins: 60,
        minOvertimeMins: 60,
        minHalfDayHours: 4,
      };

    const candidate: AttendanceRecord = {
      ...(existingRecord || {}),
      id: existingRecord?.id || `${tenantId}_${worker.id}_${date}`,
      tenantId,
      branchId: existingRecord?.branchId || worker.branchId || 'default',
      workerId: worker.id,
      workerName: existingRecord?.workerName || worker.name,
      date,
      shiftId: existingRecord?.shiftId || worker.shiftId || shift.id || 'default',
      status: 'PRESENT',
      lateStatus: existingRecord?.lateStatus || {
        isLate: false,
        lateByMins: 0,
        penaltyApplied: false,
      },
      hours: existingRecord?.hours || { gross: 0, net: 0, overtime: 0 },
      timeline,
      syncStatus: 'SYNCED',
    };
    delete candidate.leaveInfo;

    const processed = attendanceLogic.processDailyStatus(
      candidate,
      shift,
      monthlyLateCount,
      orgSettings.enableBreakTracking,
      worker,
      orgSettings
    );

    const inIso = timeline.find((p) => p.type === 'IN')?.timestamp;
    const outIso = [...timeline].reverse().find((p) => p.type === 'OUT')?.timestamp;
    processed.checkIn = inIso ? formatDisplayTime(inIso) : undefined;
    processed.checkOut = outIso ? formatDisplayTime(outIso) : undefined;

    const dailyWage = wageService.calculateDailyWage(worker, processed, orgSettings);

    return {
      processedRecord: processed,
      dailyWage,
      previousStatus,
      newStatus: processed.status,
      previousNetHours,
      newNetHours: processed.hours?.net ?? 0,
      previousOvertimeHours,
      newOvertimeHours: processed.hours?.overtime ?? 0,
      willCancelLeave,
      cancelledLeaveType,
      validationError: null,
    };
  },

  /**
   * Applies a manual punch correction directly (Manager edit or Manager approving Worker request).
   * - Never bypasses 50% Wage Rule or Overtime calculations (always recalculates via attendanceLogic + wageService)
   * - Cancels approved leave & refunds paid leave balance when editing an ON_LEAVE record
   * - Logs an immutable E25 audit trail entry with actorId, originalTime, newTime, and reason
   */
  async applyManualPunchCorrection(
    params: ApplyManualPunchCorrectionParams
  ): Promise<ApplyManualPunchCorrectionResult> {
    const {
      tenantId,
      worker,
      date,
      existingRecord,
      newInTimeHHMM,
      newOutTimeHHMM,
      reason,
      notes,
      actorId,
      actorName,
      actorRole,
      orgSettings,
      monthlyLateCount = 0,
      source = 'MANAGER_MANUAL_EDIT',
      requestId,
    } = params;

    const cleanReason = (reason || '').trim();
    if (!cleanReason) {
      throw new Error('Please select a Reason for Correction before saving.');
    }

    const preview = this.previewManualPunchCorrection({
      tenantId,
      worker,
      date,
      existingRecord,
      newInTimeHHMM,
      newOutTimeHHMM,
      orgSettings,
      monthlyLateCount,
    });

    if (preview.validationError || !preview.processedRecord || !preview.dailyWage) {
      throw new Error(preview.validationError || 'Invalid punch correction times.');
    }

    const nowIso = new Date().toISOString();
    const { inTimeIso: origInIso, outTimeIso: origOutIso } = getOriginalInOutTimes(existingRecord);

    const correctedTimeline = buildCorrectedTimeline(
      existingRecord,
      date,
      newInTimeHHMM,
      newOutTimeHHMM,
      actorName,
      cleanReason
    );

    const newInIso = correctedTimeline.find((p) => p.type === 'IN')?.timestamp || null;
    const newOutIso =
      [...correctedTimeline].reverse().find((p) => p.type === 'OUT')?.timestamp || null;

    const originalTimeSummary = formatTimePairSummary(origInIso, origOutIso);
    const newTimeSummary = formatTimePairSummary(newInIso, newOutIso);

    const shift =
      orgSettings.shifts?.find((s) => s.id === worker.shiftId) ||
      orgSettings.shifts?.[0] || {
        id: 'default',
        name: 'General Shift',
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMins: 15,
        maxGraceAllowed: 3,
        breakDurationMins: 60,
        minOvertimeMins: 60,
        minHalfDayHours: 4,
      };

    const recordId = existingRecord?.id || `${tenantId}_${worker.id}_${date}`;
    const baseRecord: AttendanceRecord = {
      ...(existingRecord || {}),
      id: recordId,
      tenantId,
      branchId: existingRecord?.branchId || worker.branchId || 'default',
      workerId: worker.id,
      workerName: existingRecord?.workerName || worker.name,
      date,
      shiftId: existingRecord?.shiftId || worker.shiftId || shift.id || 'default',
      status: 'PRESENT',
      lateStatus: existingRecord?.lateStatus || {
        isLate: false,
        lateByMins: 0,
        penaltyApplied: false,
      },
      hours: existingRecord?.hours || { gross: 0, net: 0, overtime: 0 },
      timeline: correctedTimeline,
      syncStatus: navigator.onLine ? 'SYNCED' : 'PENDING_LOCAL',
    };

    const leaveCancelled = existingRecord?.status === 'ON_LEAVE';
    const cancelledLeaveType = existingRecord?.leaveInfo?.type;
    delete baseRecord.leaveInfo;

    // Recalculate strictly via attendanceLogic so Overtime & Payroll 50% Wage rules apply cleanly
    const processedRecord = attendanceLogic.processDailyStatus(
      baseRecord,
      shift,
      monthlyLateCount,
      orgSettings.enableBreakTracking,
      worker,
      orgSettings
    );

    processedRecord.checkIn = newInIso ? formatDisplayTime(newInIso) : undefined;
    processedRecord.checkOut = newOutIso ? formatDisplayTime(newOutIso) : undefined;

    // Append immutable record-level audit trail entry
    const recordAuditEntry: AttendanceAuditTrailEntry = {
      id: `aud_pc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      channel: 'MANAGER_PORTAL',
      source: source === 'WORKER_REQUEST_APPROVED' ? 'E3_INBOX_APPROVAL' : 'ATTENDANCE_MANUAL_EDIT',
      timestamp: nowIso,
      action: 'MANUAL_CORRECTION',
      actorId,
      actorName,
      actorRole,
      originalTime: originalTimeSummary,
      newTime: newTimeSummary,
      reason: cleanReason,
      notes: notes?.trim() || undefined,
    };

    processedRecord.auditTrail = [
      ...(Array.isArray(existingRecord?.auditTrail) ? existingRecord!.auditTrail : []),
      recordAuditEntry,
    ];

    // Refund paid leave balance if editing an approved leave day
    let updatedWorker: Worker | undefined;
    if (leaveCancelled && existingRecord?.leaveInfo) {
      const lType = existingRecord.leaveInfo.type;
      const balanceKey = String(lType).toLowerCase() as 'cl' | 'sl' | 'pl' | 'lwp';
      if (existingRecord.leaveInfo.isPaid && balanceKey !== 'lwp') {
        const currentBal = worker.leaveBalances || { cl: 6, sl: 6, pl: 12 };
        const updatedBalances = {
          ...currentBal,
          [balanceKey]: (currentBal[balanceKey] || 0) + 1,
        };
        try {
          await dbService.updateWorker(worker.id, { leaveBalances: updatedBalances });
          updatedWorker = { ...worker, leaveBalances: updatedBalances };
        } catch (err) {
          console.warn('[PunchCorrection] Failed to refund leave balance:', err);
        }
      }

      try {
        await dbService.addNotification({
          tenantId,
          title: 'Approved Leave Cancelled by Manual Punch Correction',
          message: `${worker.name}'s approved ${String(lType).toUpperCase()} leave on ${date} was cancelled because ${actorName} recorded a manual punch correction (${newTimeSummary}).`,
          type: 'WARNING',
          read: false,
          createdAt: nowIso,
        });
      } catch (err) {
        console.warn('[PunchCorrection] Notification write skipped:', err);
      }
    }

    const sanitizedRecord = stripUndefinedDeep(processedRecord);
    let queuedOffline = false;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await syncService.savePunchOffline(sanitizedRecord);
      queuedOffline = true;
    } else {
      await dbService.markAttendance(sanitizedRecord);
    }

    const dailyWage = wageService.calculateDailyWage(
      updatedWorker || worker,
      sanitizedRecord,
      orgSettings
    );

    // Build & persist immutable E25 Audit Trail entry
    const auditEntry: PunchCorrectionAuditEntry = Object.freeze({
      id: `e25_pc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      tenantId,
      branchId: sanitizedRecord.branchId || worker.branchId || 'default',
      attendanceRecordId: sanitizedRecord.id,
      workerId: worker.id,
      workerName: worker.name,
      date,
      actorId,
      actorName,
      actorRole,
      originalInTime: origInIso,
      originalOutTime: origOutIso,
      originalTime: originalTimeSummary,
      newInTime: newInIso,
      newOutTime: newOutIso,
      newTime: newTimeSummary,
      reason: cleanReason,
      notes: notes?.trim() || undefined,
      leaveCancelled,
      cancelledLeaveType,
      previousStatus: preview.previousStatus,
      newStatus: sanitizedRecord.status,
      previousNetHours: preview.previousNetHours,
      newNetHours: sanitizedRecord.hours?.net ?? 0,
      previousOvertimeHours: preview.previousOvertimeHours,
      newOvertimeHours: sanitizedRecord.hours?.overtime ?? 0,
      source,
      requestId,
      createdAt: nowIso,
      immutable: true as const,
    });

    await this.appendE25AuditEntry(auditEntry);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('attendanceUpdated', {
          detail: {
            tenantId,
            workerId: worker.id,
            date,
            record: sanitizedRecord,
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('punchCorrectionAuditUpdated', {
          detail: { tenantId, entry: auditEntry },
        })
      );
    }

    return {
      record: sanitizedRecord,
      auditEntry,
      updatedWorker,
      dailyWage,
      leaveCancelled,
      cancelledLeaveType,
      queuedOffline,
    };
  },

  /**
   * Append-only immutable E25 Audit Trail logger
   */
  async appendE25AuditEntry(entry: PunchCorrectionAuditEntry): Promise<void> {
    const key = getE25AuditKey(entry.tenantId);
    try {
      const raw = localStorage.getItem(key);
      const existing: PunchCorrectionAuditEntry[] = raw ? JSON.parse(raw) : [];
      // Strictly append-only; preserve existing entries without mutation
      const next = [entry, ...existing];
      localStorage.setItem(key, JSON.stringify(next));
    } catch (err) {
      console.warn('[E25 Audit] Failed to write localStorage audit log:', err);
    }

    // Also record in enterprise Tenant Security Audit Log (E25)
    try {
      tenantSecurityService.logTenantAccess({
        userId: entry.actorId,
        userEmail: entry.actorName,
        userRole: entry.actorRole,
        tenantId: entry.tenantId,
        action: 'MANUAL_PUNCH_CORRECTION',
        resource: `attendance/${entry.attendanceRecordId}`,
        status: 'SUCCESS',
        details: {
          actorId: entry.actorId,
          date: entry.date,
          workerId: entry.workerId,
          workerName: entry.workerName,
          originalTime: entry.originalTime,
          newTime: entry.newTime,
          reason: entry.reason,
          previousNetHours: entry.previousNetHours,
          newNetHours: entry.newNetHours,
          previousOvertimeHours: entry.previousOvertimeHours,
          newOvertimeHours: entry.newOvertimeHours,
          leaveCancelled: Boolean(entry.leaveCancelled),
        },
      });
    } catch (err) {
      console.warn('[E25 Audit] tenantSecurityService log skipped:', err);
    }

    // Best-effort immutable write to Firestore `punch_correction_audit`
    if (entry.tenantId !== 'demo-tenant-id' && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        await setDoc(doc(db, 'punch_correction_audit', entry.id), stripUndefinedDeep(entry));
      } catch (err) {
        console.warn('[E25 Audit] Firestore audit write fallback:', err);
      }
    }
  },

  getE25AuditEntries(
    tenantId: string,
    options?: { workerId?: string; date?: string; attendanceRecordId?: string; branchId?: string }
  ): PunchCorrectionAuditEntry[] {
    if (!tenantId) return [];
    try {
      const raw = localStorage.getItem(getE25AuditKey(tenantId));
      const all: PunchCorrectionAuditEntry[] = raw ? JSON.parse(raw) : [];
      return all
        .filter((e) => {
          if (options?.workerId && e.workerId !== options.workerId) return false;
          if (options?.date && e.date !== options.date) return false;
          if (options?.attendanceRecordId && e.attendanceRecordId !== options.attendanceRecordId)
            return false;
          if (options?.branchId && e.branchId && e.branchId !== options.branchId) return false;
          return true;
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } catch {
      return [];
    }
  },

  // --- WORKER CORRECTION REQUESTS (E3 INBOX + E2 OFFLINE QUEUE) ---

  getWorkerCorrectionRequests(
    tenantId: string,
    workerId?: string
  ): PunchCorrectionRequest[] {
    if (!tenantId) return [];
    try {
      const raw = localStorage.getItem(getWorkerRequestsKey(tenantId));
      const all: PunchCorrectionRequest[] = raw ? JSON.parse(raw) : [];
      return all
        .filter((r) => (!workerId ? true : r.workerId === workerId))
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    } catch {
      return [];
    }
  },

  saveWorkerCorrectionRequestLocal(req: PunchCorrectionRequest): void {
    const key = getWorkerRequestsKey(req.tenantId);
    try {
      const raw = localStorage.getItem(key);
      const existing: PunchCorrectionRequest[] = raw ? JSON.parse(raw) : [];
      const idx = existing.findIndex((r) => r.id === req.id);
      if (idx >= 0) {
        existing[idx] = { ...existing[idx], ...req };
      } else {
        existing.unshift(req);
      }
      localStorage.setItem(key, JSON.stringify(existing.slice(0, 200)));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('workerCorrectionRequestsUpdated', {
            detail: { tenantId: req.tenantId, workerId: req.workerId, request: req },
          })
        );
      }
    } catch (err) {
      console.warn('[PunchCorrection] Failed to cache worker request locally:', err);
    }
  },

  updateWorkerCorrectionRequestStatus(
    tenantId: string,
    requestId: string,
    status: PunchCorrectionRequestStatus,
    resolvedBy?: string,
    resolutionNotes?: string
  ): PunchCorrectionRequest | null {
    const key = getWorkerRequestsKey(tenantId);
    try {
      const raw = localStorage.getItem(key);
      const existing: PunchCorrectionRequest[] = raw ? JSON.parse(raw) : [];
      let updated: PunchCorrectionRequest | null = null;
      const next = existing.map((r) => {
        if (r.id !== requestId) return r;
        updated = {
          ...r,
          status,
          offlineQueued: status === 'PENDING_LOCAL',
          resolvedAt: status === 'APPROVED' || status === 'REJECTED' ? new Date().toISOString() : r.resolvedAt,
          resolvedBy: resolvedBy || r.resolvedBy,
          resolutionNotes: resolutionNotes || r.resolutionNotes,
        };
        return updated;
      });
      localStorage.setItem(key, JSON.stringify(next));
      if (updated && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('workerCorrectionRequestsUpdated', {
            detail: { tenantId, workerId: (updated as PunchCorrectionRequest).workerId, request: updated },
          })
        );
      }
      return updated;
    } catch {
      return null;
    }
  },

  async routeCorrectionRequestToInbox(req: PunchCorrectionRequest): Promise<InboxItem> {
    const inboxId = req.inboxItemId || `inbox-pcr-${req.id}`;
    const originalSummary = formatTimePairSummary(req.originalInTime, req.originalOutTime);
    const requestedSummary = formatTimePairSummary(req.requestedInTime, req.requestedOutTime);

    const inboxItem: InboxItem = {
      id: inboxId,
      tenantId: req.tenantId,
      branchId: req.branchId || 'default',
      assignedToRole: 'MANAGER',
      actionType: 'PUNCH_CORRECTION',
      urgency: 'HIGH',
      status: 'PENDING',
      workerId: req.workerId,
      workerName: req.workerName,
      workerPhone: req.workerPhone,
      workerDesignation: req.workerDesignation,
      title: `${req.workerName} requested punch correction for ${req.date}`,
      description: `${originalSummary} → ${requestedSummary} • Reason: ${req.reason}`,
      timestamp: req.submittedAt || new Date().toISOString(),
      isLowRisk: false,
      details: {
        reason: req.reason,
        punchCorrection: {
          ...req,
          status: 'PENDING',
          offlineQueued: false,
          inboxItemId: inboxId,
        },
      },
    };

    await inboxService.createCustomItem(req.tenantId, inboxItem);

    // Best-effort Firestore persistence for cross-device visibility
    if (req.tenantId !== 'demo-tenant-id' && (typeof navigator === 'undefined' || navigator.onLine)) {
      try {
        await setDoc(
          doc(db, 'punchCorrectionRequests', req.id),
          stripUndefinedDeep({
            ...req,
            status: 'PENDING',
            offlineQueued: false,
            inboxItemId: inboxId,
          }),
          { merge: true }
        );
      } catch (err) {
        console.warn('[PunchCorrection] Firestore request write skipped (local inbox active):', err);
      }
    }

    this.saveWorkerCorrectionRequestLocal({
      ...req,
      status: 'PENDING',
      offlineQueued: false,
      inboxItemId: inboxId,
    });

    return inboxItem;
  },

  /**
   * Worker submits a correction request from the Magic Link portal.
   * Online -> routes immediately to Manager E3 Action Inbox.
   * Offline -> queues locally in E2 syncService IndexedDB queue and auto-submits when back online.
   */
  async submitWorkerCorrectionRequest(params: {
    tenantId: string;
    branchId?: string;
    workerId: string;
    workerName: string;
    workerPhone?: string;
    workerDesignation?: string;
    record: AttendanceRecord;
    requestedInTimeHHMM: string;
    requestedOutTimeHHMM: string;
    reason: string;
    notes?: string;
    source?: 'WORKER_MAGIC_LINK' | 'WORKER_APP';
  }): Promise<{ request: PunchCorrectionRequest; queuedOffline: boolean }> {
    const cleanReason = (params.reason || '').trim();
    if (!cleanReason) {
      throw new Error('Please select a reason for your correction request.');
    }
    if (!params.requestedOutTimeHHMM || !/^\d{2}:\d{2}$/.test(params.requestedOutTimeHHMM)) {
      throw new Error('Please enter the time you punched out.');
    }

    const { inTimeIso: origInIso, outTimeIso: origOutIso } = getOriginalInOutTimes(params.record);
    const effectiveInHHMM =
      params.requestedInTimeHHMM || extractTimeHHMM(origInIso) || '09:00';
    const requestedInIso = combineDateAndTimeToISO(params.record.date, effectiveInHHMM);
    const requestedOutIso = combineDateAndTimeToISO(
      params.record.date,
      params.requestedOutTimeHHMM,
      effectiveInHHMM
    );

    const reqId = `pcr_${params.tenantId}_${params.workerId}_${params.record.date}_${Date.now()}`;
    const baseReq: PunchCorrectionRequest = {
      id: reqId,
      tenantId: params.tenantId,
      branchId: params.branchId || params.record.branchId || 'default',
      workerId: params.workerId,
      workerName: params.workerName,
      workerPhone: params.workerPhone,
      workerDesignation: params.workerDesignation,
      attendanceRecordId: params.record.id || `${params.tenantId}_${params.workerId}_${params.record.date}`,
      date: params.record.date,
      originalInTime: origInIso || undefined,
      originalOutTime: origOutIso || undefined,
      requestedInTime: requestedInIso,
      requestedOutTime: requestedOutIso,
      reason: cleanReason,
      notes: params.notes?.trim() || undefined,
      status: 'PENDING',
      source: params.source || 'WORKER_MAGIC_LINK',
      submittedAt: new Date().toISOString(),
      offlineQueued: false,
    };

    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (isOffline) {
      const offlineReq: PunchCorrectionRequest = {
        ...baseReq,
        status: 'PENDING_LOCAL',
        offlineQueued: true,
      };
      this.saveWorkerCorrectionRequestLocal(offlineReq);
      await syncService.enqueueRecord(
        'PUNCH_CORRECTION',
        offlineReq.id,
        offlineReq.tenantId,
        offlineReq.workerId,
        offlineReq.workerName,
        offlineReq
      );
      return { request: offlineReq, queuedOffline: true };
    }

    try {
      await this.routeCorrectionRequestToInbox(baseReq);
      return { request: baseReq, queuedOffline: false };
    } catch (err) {
      console.warn('[PunchCorrection] Online routing failed, falling back to E2 offline queue:', err);
      const offlineReq: PunchCorrectionRequest = {
        ...baseReq,
        status: 'PENDING_LOCAL',
        offlineQueued: true,
      };
      this.saveWorkerCorrectionRequestLocal(offlineReq);
      await syncService.enqueueRecord(
        'PUNCH_CORRECTION',
        offlineReq.id,
        offlineReq.tenantId,
        offlineReq.workerId,
        offlineReq.workerName,
        offlineReq
      );
      return { request: offlineReq, queuedOffline: true };
    }
  },

  /**
   * Called by E2 syncService when a queued PUNCH_CORRECTION item flushes online.
   */
  async syncQueuedCorrectionRequest(payload: PunchCorrectionRequest): Promise<void> {
    if (!payload || !payload.tenantId || !payload.workerId) {
      throw new Error('Invalid punch correction payload');
    }
    await this.routeCorrectionRequestToInbox(payload);
  },
};
