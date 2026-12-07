import React, { useEffect, useState } from 'react';
import { Clock, Send, WifiOff, X } from 'lucide-react';
import { AttendanceRecord, PunchCorrectionRequest } from '../types/index';
import {
  WORKER_CORRECTION_REASONS,
  extractTimeHHMM,
  formatDisplayTime,
  getOriginalInOutTimes,
  punchCorrectionService,
} from '../services/punchCorrectionService';

export interface WorkerCorrectionRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  branchId?: string;
  workerId: string;
  workerName: string;
  workerPhone?: string;
  workerDesignation?: string;
  record: AttendanceRecord | null;
  onSubmitted: (result: { request: PunchCorrectionRequest; queuedOffline: boolean }) => void;
}

export const WorkerCorrectionRequestModal: React.FC<WorkerCorrectionRequestModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  branchId,
  workerId,
  workerName,
  workerPhone,
  workerDesignation,
  record,
  onSubmitted,
}) => {
  const [inTime, setInTime] = useState('09:00');
  const [outTime, setOutTime] = useState('17:00');
  const [reason, setReason] = useState<string>(WORKER_CORRECTION_REASONS[0]);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!isOpen || !record) return;
    const { inTimeIso, outTimeIso } = getOriginalInOutTimes(record);
    setInTime(extractTimeHHMM(inTimeIso) || '09:00');
    setOutTime(extractTimeHHMM(outTimeIso) || '17:00');
    setReason(WORKER_CORRECTION_REASONS[0]);
    setNotes('');
    setError(null);
  }, [isOpen, record]);

  if (!isOpen || !record) return null;

  const { inTimeIso, outTimeIso } = getOriginalInOutTimes(record);

  const formattedDate = (() => {
    try {
      const [y, m, d] = record.date.slice(0, 10).split('-').map(Number);
      return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return record.date;
    }
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!outTime) {
      setError('Please enter the time you finished work.');
      return;
    }
    if (!reason.trim()) {
      setError('Please select a reason for this correction request.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await punchCorrectionService.submitWorkerCorrectionRequest({
        tenantId,
        branchId: branchId || record.branchId,
        workerId,
        workerName,
        workerPhone,
        workerDesignation,
        record,
        requestedInTimeHHMM: inTime,
        requestedOutTimeHHMM: outTime,
        reason,
        notes,
        source: 'WORKER_MAGIC_LINK',
      });
      onSubmitted(result);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Unable to submit correction request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="worker-correction-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3">
          <div>
            <h3 id="worker-correction-modal-title" className="text-base font-bold">
              Request Punch Correction
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">{formattedDate}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-5 space-y-4">
          {/* Offline Queue Notice (E2) */}
          {isOffline && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 flex items-start gap-2.5 text-xs">
              <WifiOff size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">You are currently offline</p>
                <p className="text-amber-800 mt-0.5">
                  Your correction request will be saved locally and automatically sent to your
                  manager&apos;s Action Inbox once your phone reconnects.
                </p>
              </div>
            </div>
          )}

          {/* Recorded Punch Summary */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between">
            <div>
              <span className="text-slate-500 font-semibold block">Recorded Punch In</span>
              <span className="font-mono font-bold text-slate-900 text-sm">
                {formatDisplayTime(inTimeIso)}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-500 font-semibold block">Recorded Punch Out</span>
              <span className="font-mono font-bold text-rose-600 text-sm">
                {outTimeIso ? formatDisplayTime(outTimeIso) : 'Missing'}
              </span>
            </div>
          </div>

          {/* Requested Times */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="worker-req-in-time"
                className="block text-xs font-bold text-slate-700 mb-1.5"
              >
                Punch In Time
              </label>
              <div className="relative">
                <Clock
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  id="worker-req-in-time"
                  type="time"
                  value={inTime}
                  onChange={(e) => setInTime(e.target.value)}
                  className="w-full min-h-[48px] pl-9 pr-2.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="worker-req-out-time"
                className="block text-xs font-bold text-slate-700 mb-1.5"
              >
                Actual Punch Out <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <Clock
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  id="worker-req-out-time"
                  type="time"
                  required
                  value={outTime}
                  onChange={(e) => setOutTime(e.target.value)}
                  className="w-full min-h-[48px] pl-9 pr-2.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Reason Dropdown */}
          <div>
            <label
              htmlFor="worker-req-reason"
              className="block text-xs font-bold text-slate-700 mb-1.5"
            >
              Reason <span className="text-rose-600">*</span>
            </label>
            <select
              id="worker-req-reason"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {WORKER_CORRECTION_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          {/* Optional Note */}
          <div>
            <label
              htmlFor="worker-req-notes"
              className="block text-xs font-bold text-slate-700 mb-1.5"
            >
              Note for Manager (Optional)
            </label>
            <input
              id="worker-req-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Finished evening shift at 5:00 PM"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
              {error}
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-sm cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-[1.5] min-h-[48px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 cursor-pointer"
            >
              <Send size={15} />
              <span>
                {submitting
                  ? 'Sending...'
                  : isOffline
                  ? 'Queue Request Offline'
                  : 'Send to Manager'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
