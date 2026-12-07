import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  Clock,
  History,
  Pencil,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  AttendanceRecord,
  OrgSettings,
  PunchCorrectionAuditEntry,
  Worker,
} from '../types/index';
import {
  APPROVED_LEAVE_CANCEL_WARNING,
  ApplyManualPunchCorrectionResult,
  PUNCH_CORRECTION_REASONS,
  extractTimeHHMM,
  formatDisplayTime,
  getOriginalInOutTimes,
  punchCorrectionService,
} from '../services/punchCorrectionService';

export interface ManualPunchCorrectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  worker: Worker;
  date: string; // YYYY-MM-DD
  existingRecord?: AttendanceRecord | null;
  orgSettings: OrgSettings;
  actorId: string;
  actorName: string;
  actorRole: string;
  monthlyLateCount?: number;
  onSaved: (result: ApplyManualPunchCorrectionResult) => void;
}

export const ManualPunchCorrectionModal: React.FC<ManualPunchCorrectionModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  worker,
  date,
  existingRecord,
  orgSettings,
  actorId,
  actorName,
  actorRole,
  monthlyLateCount = 0,
  onSaved,
}) => {
  const defaultShift = useMemo(() => {
    return (
      orgSettings.shifts?.find((s) => s.id === worker.shiftId) ||
      orgSettings.shifts?.[0] || {
        startTime: '09:00',
        endTime: '18:00',
        name: 'General Shift',
      }
    );
  }, [orgSettings.shifts, worker.shiftId]);

  const originalTimes = useMemo(() => getOriginalInOutTimes(existingRecord), [existingRecord]);

  const [inTime, setInTime] = useState<string>('');
  const [outTime, setOutTime] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAuditHistory, setShowAuditHistory] = useState(false);

  const priorAudits: PunchCorrectionAuditEntry[] = useMemo(() => {
    if (!isOpen || !tenantId || !worker?.id) return [];
    return punchCorrectionService.getE25AuditEntries(tenantId, {
      workerId: worker.id,
      date,
    });
  }, [isOpen, tenantId, worker?.id, date]);

  useEffect(() => {
    if (!isOpen) return;
    const origInHHMM = extractTimeHHMM(originalTimes.inTimeIso);
    const origOutHHMM = extractTimeHHMM(originalTimes.outTimeIso);

    setInTime(origInHHMM || defaultShift.startTime || '09:00');
    setOutTime(origOutHHMM || defaultShift.endTime || '18:00');
    setReason('');
    setNotes('');
    setError(null);
    setShowAuditHistory(false);
  }, [isOpen, originalTimes.inTimeIso, originalTimes.outTimeIso, defaultShift.startTime, defaultShift.endTime, date, worker.id]);

  const preview = useMemo(() => {
    if (!isOpen) return null;
    return punchCorrectionService.previewManualPunchCorrection({
      tenantId,
      worker,
      date,
      existingRecord,
      newInTimeHHMM: inTime,
      newOutTimeHHMM: outTime,
      orgSettings,
      monthlyLateCount,
    });
  }, [isOpen, tenantId, worker, date, existingRecord, inTime, outTime, orgSettings, monthlyLateCount]);

  if (!isOpen) return null;

  const isOnApprovedLeave = existingRecord?.status === 'ON_LEAVE';
  const canSubmit = !saving && Boolean(reason.trim()) && Boolean(inTime) && !preview?.validationError;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Please select a Reason for Correction.');
      return;
    }
    if (preview?.validationError) {
      setError(preview.validationError);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const result = await punchCorrectionService.applyManualPunchCorrection({
        tenantId,
        worker,
        date,
        existingRecord,
        newInTimeHHMM: inTime,
        newOutTimeHHMM: outTime,
        reason,
        notes,
        actorId,
        actorName,
        actorRole,
        orgSettings,
        monthlyLateCount,
        source: 'MANAGER_MANUAL_EDIT',
      });
      onSaved(result);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not save manual punch correction.');
    } finally {
      setSaving(false);
    }
  };

  const formattedDate = (() => {
    try {
      const [y, m, d] = date.split('-').map(Number);
      return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return date;
    }
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-punch-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center shrink-0">
              <Pencil size={18} />
            </div>
            <div className="min-w-0">
              <h3 id="manual-punch-modal-title" className="text-base font-bold truncate">
                Edit Punch Record
              </h3>
              <p className="text-xs text-slate-300 truncate">
                {worker.name} • {formattedDate}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Edge Case: Approved Leave Warning */}
          {isOnApprovedLeave && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-amber-50 border-2 border-amber-400 text-amber-950 flex items-start gap-3"
            >
              <AlertTriangle size={20} className="text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs sm:text-sm space-y-1">
                <p className="font-bold text-amber-950">{APPROVED_LEAVE_CANCEL_WARNING}</p>
                {existingRecord?.leaveInfo?.isPaid && existingRecord.leaveInfo.type !== 'LWP' && (
                  <p className="text-xs text-amber-800">
                    1 day of {String(existingRecord.leaveInfo.type).toUpperCase()} leave will be
                    automatically refunded to {worker.name}&apos;s balance.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Original Recorded Times */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 block">
                Original Punch Recorded
              </span>
              <span className="font-mono font-bold text-slate-800 text-sm">
                In: {formatDisplayTime(originalTimes.inTimeIso)} · Out:{' '}
                {formatDisplayTime(originalTimes.outTimeIso)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 block">
                Current Status
              </span>
              <span className="font-bold text-slate-800">
                {existingRecord?.status ? existingRecord.status.replace(/_/g, ' ') : 'ABSENT'} (
                {existingRecord?.hours?.net ?? 0}h)
              </span>
            </div>
          </div>

          {/* Punch In & Punch Out Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="manual-punch-in-time"
                className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5"
              >
                Punch In Time <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <Clock
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  id="manual-punch-in-time"
                  type="time"
                  required
                  value={inTime}
                  onChange={(e) => setInTime(e.target.value)}
                  className="w-full min-h-[48px] pl-10 pr-3 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="manual-punch-out-time"
                className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5"
              >
                Punch Out Time
              </label>
              <div className="relative">
                <Clock
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  id="manual-punch-out-time"
                  type="time"
                  value={outTime}
                  onChange={(e) => setOutTime(e.target.value)}
                  className="w-full min-h-[48px] pl-10 pr-3 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Leave blank if shift is still in progress.
              </p>
            </div>
          </div>

          {/* Mandatory Reason for Correction Dropdown */}
          <div>
            <label
              htmlFor="manual-punch-reason"
              className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5"
            >
              Reason for Correction <span className="text-rose-600">*</span>
            </label>
            <select
              id="manual-punch-reason"
              required
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError(null);
              }}
              className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              <option value="">Select a mandatory reason...</option>
              {PUNCH_CORRECTION_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          {/* Optional Note */}
          <div>
            <label
              htmlFor="manual-punch-notes"
              className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1.5"
            >
              Additional Notes (Optional)
            </label>
            <input
              id="manual-punch-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Verified with gate register or shift supervisor"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          {/* Live Payroll & Overtime Recalculation Preview */}
          {preview && !preview.validationError && preview.processedRecord && (
            <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-blue-950 flex items-center gap-1.5">
                  <Calculator size={15} className="text-blue-700" />
                  <span>Recalculated Hours &amp; Payroll Impact</span>
                </span>
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-blue-100 text-blue-800">
                  {preview.newStatus.replace(/_/g, ' ')}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="p-2.5 rounded-lg bg-white border border-blue-100">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 block">
                    Net Hours
                  </span>
                  <div className="font-mono font-bold text-slate-900 flex items-center gap-1 mt-0.5">
                    <span className="text-slate-400">{preview.previousNetHours}h</span>
                    <ArrowRight size={11} className="text-blue-500" />
                    <span className="text-blue-700">{preview.newNetHours}h</span>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-white border border-blue-100">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 block">
                    Overtime
                  </span>
                  <div className="font-mono font-bold text-slate-900 flex items-center gap-1 mt-0.5">
                    <span className="text-slate-400">{preview.previousOvertimeHours}h</span>
                    <ArrowRight size={11} className="text-blue-500" />
                    <span
                      className={
                        preview.newOvertimeHours > 0 ? 'text-indigo-700' : 'text-slate-700'
                      }
                    >
                      +{preview.newOvertimeHours}h
                    </span>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-white border border-blue-100">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 block">
                    Est. Day Pay
                  </span>
                  <div className="font-mono font-bold text-emerald-700 mt-0.5">
                    ₹{(preview.dailyWage?.breakdown.total ?? 0).toLocaleString('en-IN')}
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-blue-900/80 flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-blue-700 shrink-0" />
                <span>
                  Payroll recalculates automatically using full 50% Wage Rule &amp; Overtime rules.
                  Logged to immutable E25 audit trail.
                </span>
              </p>
            </div>
          )}

          {/* Validation / Save Error */}
          {(error || preview?.validationError) && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800">
              {error || preview?.validationError}
            </div>
          )}

          {/* Prior E25 Audit Entries for this Date (if any) */}
          {priorAudits.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAuditHistory((prev) => !prev)}
                className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-bold text-slate-700 cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <History size={14} className="text-slate-500" />
                  <span>Previous Corrections ({priorAudits.length})</span>
                </span>
                <span className="text-blue-600">{showAuditHistory ? 'Hide' : 'View'}</span>
              </button>
              {showAuditHistory && (
                <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto bg-white">
                  {priorAudits.map((entry) => (
                    <div key={entry.id} className="p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-800">{entry.reason}</span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(entry.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-600">
                        {entry.originalTime} → {entry.newTime} ({entry.previousNetHours}h →{' '}
                        {entry.newNetHours}h)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        By {entry.actorName} ({entry.actorId})
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-sm transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className={`min-h-[48px] px-5 py-2.5 rounded-xl font-bold text-sm text-white flex items-center gap-2 transition-all cursor-pointer ${
                canSubmit
                  ? isOnApprovedLeave
                    ? 'bg-amber-600 hover:bg-amber-700 shadow-sm'
                    : 'bg-blue-600 hover:bg-blue-700 shadow-sm'
                  : 'bg-slate-300 cursor-not-allowed'
              }`}
            >
              <CheckCircle2 size={16} />
              <span>
                {saving
                  ? 'Saving...'
                  : isOnApprovedLeave
                  ? 'Cancel Leave & Save Punch'
                  : 'Save Correction'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
