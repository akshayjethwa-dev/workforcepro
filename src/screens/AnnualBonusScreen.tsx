// src/screens/AnnualBonusScreen.tsx
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  IndianRupee,
  Landmark,
  Printer,
  Save,
  Search,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { dbService } from '../services/db';
import {
  BONUS_CALCULATION_CEILING,
  BONUS_ELIGIBILITY_CEILING,
  CUSTOM_BONUS_RANGE_WARNING,
  MAX_STATUTORY_BONUS_PCT,
  MIN_STATUTORY_BONUS_PCT,
  ZERO_BONUS_EXEMPTION_WARNING,
  calculateAnnualBonusRun,
  exportBonusRegistersWorkbook,
  getBonusOffCycleRuns,
  isBonusRateOutsideStatutoryRange,
  saveBonusOffCycleRun,
  updateBonusRunStatus,
} from '../services/annualBonusService';
import {
  AttendanceRecord,
  BonusAllocableSurplusInput,
  BonusOffCycleRun,
  OrgSettings,
  ScreenName,
  Worker,
} from '../types/index';
import { ResponsiveDataTable } from '../components/ResponsiveDataTable';
import { TruncatedText } from '../components/TruncatedText';

interface Props {
  onNavigate?: (screen: ScreenName) => void;
}

const FINANCIAL_YEARS = ['2024-25', '2025-26', '2026-27'];

export const AnnualBonusScreen: React.FC<Props> = ({ onNavigate }) => {
  const { profile } = useAuth();
  const { toast } = useToast();

  const tenantId = profile?.tenantId || 'demo-tenant-id';
  const actorEmail = profile?.email || 'admin@workforcepro.in';

  const [loading, setLoading] = useState(true);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [orgSettings, setOrgSettings] = useState<OrgSettings | null>(null);
  const [savedRuns, setSavedRuns] = useState<BonusOffCycleRun[]>([]);

  // Configuration state
  const [financialYear, setFinancialYear] = useState<string>('2025-26');
  const [payoutDate, setPayoutDate] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
  });
  const [bonusRatePct, setBonusRatePct] = useState<number>(MIN_STATUTORY_BONUS_PCT);
  const [bonusRateInput, setBonusRateInput] = useState<string>(String(MIN_STATUTORY_BONUS_PCT));
  const [applyCustomRateOverride, setApplyCustomRateOverride] = useState<boolean>(false);
  const [customRateReason, setCustomRateReason] = useState<string>('');
  const [includeAbove21kOptIn, setIncludeAbove21kOptIn] = useState<boolean>(false);
  const [surplusInput, setSurplusInput] = useState<BonusAllocableSurplusInput>({
    financialYear: '2025-26',
    companyType: 'DOMESTIC_60_PCT',
    grossProfit: 1850000,
    depreciation: 320000,
    directTaxes: 380000,
    returnOnCapital: 210000,
    priorSetOnCarriedForward: 0,
    priorSetOffCarriedForward: 0,
    isEmployerLossMaking: false,
    formCExemptionFiledRef: '',
  });

  // Per-worker editable overrides: Ex-Gratia for >₹21k & Working Days override for part-year
  const [exGratiaMap, setExGratiaMap] = useState<Record<string, number>>({});
  const [workedDaysOverrideMap, setWorkedDaysOverrideMap] = useState<Record<string, number>>({});

  // UI state
  const [activeTab, setActiveTab] = useState<'WORKSHEET' | 'REGISTERS' | 'HISTORY'>('WORKSHEET');
  const [activeFormTab, setActiveFormTab] = useState<'FORM_A' | 'FORM_B' | 'FORM_C' | 'FORM_D'>('FORM_C');
  const [searchQuery, setSearchQuery] = useState('');
  const [eligibilityFilter, setEligibilityFilter] = useState<'ALL' | 'ELIGIBLE' | 'DISQUALIFIED'>('ALL');
  const [savingRun, setSavingRun] = useState(false);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      setLoading(true);
      try {
        const [wList, attList, settings, runs] = await Promise.all([
          dbService.getWorkers(tenantId),
          dbService.getAttendanceHistory(tenantId),
          dbService.getOrgSettings(tenantId),
          getBonusOffCycleRuns(tenantId),
        ]);
        if (!mounted) return;
        setWorkers(wList);
        setAttendance(attList);
        setOrgSettings(settings);
        setSavedRuns(runs);
      } catch (err) {
        console.error('Failed to load annual bonus workspace:', err);
        if (mounted) toast.error('Could not load worker and bonus register data.');
      } finally {
        if (mounted) setLoading(false);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, [tenantId]);

  const companyName = profile?.companyName || 'Apex Precision Engineering Pvt Ltd';
  const employerName = profile?.email?.split('@')[0] || 'Managing Director';
  const companyAddress =
    orgSettings?.baseLocation?.address || 'Plot 42, MIDC Industrial Area, Pune, Maharashtra';

  const isOutsideStatutoryRange = isBonusRateOutsideStatutoryRange(bonusRatePct);
  const isZeroRate = bonusRatePct === 0;
  const isLossMakingRateOverride =
    surplusInput.isEmployerLossMaking && Math.abs(bonusRatePct - MIN_STATUTORY_BONUS_PCT) >= 0.01;
  const requiresCustomRateOverride = isOutsideStatutoryRange || isLossMakingRateOverride;
  const isCustomRateBlocked = requiresCustomRateOverride && !applyCustomRateOverride;

  const updateBonusRate = (nextRate: number) => {
    const safeRate = Number.isFinite(nextRate) ? Math.max(0, Math.min(100, Math.round(nextRate * 100) / 100)) : 0;
    setBonusRatePct(safeRate);
    setBonusRateInput(String(safeRate));
    if (
      !isBonusRateOutsideStatutoryRange(safeRate) &&
      !(surplusInput.isEmployerLossMaking && Math.abs(safeRate - MIN_STATUTORY_BONUS_PCT) >= 0.01)
    ) {
      setApplyCustomRateOverride(false);
    }
  };

  const liveRun = useMemo(() => {
    return calculateAnnualBonusRun({
      tenantId,
      financialYear,
      payoutDate,
      workers,
      bonusRatePct,
      applyCustomRateOverride,
      includeAbove21kOptIn,
      customRateReason,
      surplusInput: { ...surplusInput, financialYear },
      exGratiaMap,
      workedDaysOverrideMap,
      companyName,
      employerName,
      address: companyAddress,
      orgSettings: orgSettings || undefined,
      attendanceRecords: attendance,
      actorEmail,
    });
  }, [
    tenantId,
    financialYear,
    payoutDate,
    workers,
    bonusRatePct,
    applyCustomRateOverride,
    includeAbove21kOptIn,
    customRateReason,
    surplusInput,
    exGratiaMap,
    workedDaysOverrideMap,
    companyName,
    employerName,
    companyAddress,
    orgSettings,
    attendance,
    actorEmail,
  ]);

  const filteredItems = useMemo(() => {
    return liveRun.items.filter((item) => {
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        item.workerName.toLowerCase().includes(q) ||
        item.designation.toLowerCase().includes(q) ||
        item.department.toLowerCase().includes(q);
      const matchesFilter =
        eligibilityFilter === 'ALL'
          ? true
          : eligibilityFilter === 'ELIGIBLE'
          ? item.isStatutoryEligible
          : !item.isStatutoryEligible;
      return matchesSearch && matchesFilter;
    });
  }, [liveRun.items, searchQuery, eligibilityFilter]);

  const handleSaveRun = async (targetStatus: 'DRAFT' | 'DISBURSED') => {
    if (liveRun.items.length === 0) {
      toast.warning('No employees found to process bonus run.');
      return;
    }
    if (isCustomRateBlocked) {
      toast.error('Please check "Apply Custom Rate" to proceed with a custom bonus rate override.');
      return;
    }
    setSavingRun(true);
    try {
      const nowIso = new Date().toISOString();
      const recordToSave: BonusOffCycleRun = {
        ...liveRun,
        status: targetStatus,
        disbursedAt: targetStatus === 'DISBURSED' ? nowIso : undefined,
      };
      await saveBonusOffCycleRun(recordToSave, actorEmail);
      const refreshed = await getBonusOffCycleRuns(tenantId);
      setSavedRuns(refreshed);
      const overrideNote = requiresCustomRateOverride ? ' (Custom Rate override logged to audit trail)' : '';
      if (targetStatus === 'DISBURSED') {
        toast.success(
          `Off-cycle bonus disbursed for FY ${financialYear} @ ${recordToSave.bonusRatePct}%: ₹${recordToSave.totalNetOffCycleDisbursed.toLocaleString(
            'en-IN'
          )} net${overrideNote}.`
        );
      } else {
        toast.success(`Saved draft off-cycle bonus run for FY ${financialYear}${overrideNote}.`);
      }
      setActiveTab('HISTORY');
    } catch (err: any) {
      toast.error(`Failed to save off-cycle bonus run: ${err?.message || 'Unknown error'}`);
    } finally {
      setSavingRun(false);
    }
  };

  const handleStatusChange = async (runId: string, nextStatus: BonusOffCycleRun['status']) => {
    try {
      const updated = await updateBonusRunStatus(tenantId, runId, nextStatus, actorEmail);
      setSavedRuns(updated);
      toast.success(`Off-cycle run status updated to ${nextStatus}.`);
    } catch (err: any) {
      toast.error(`Status update failed: ${err?.message || 'Unknown error'}`);
    }
  };

  const handleExportWorkbook = (runToExport: BonusOffCycleRun = liveRun) => {
    if (runToExport === liveRun && isCustomRateBlocked) {
      toast.error('Please check "Apply Custom Rate" before exporting Forms A–D with a custom rate.');
      return;
    }
    try {
      const fileName = exportBonusRegistersWorkbook(runToExport);
      toast.success(`Downloaded ${fileName} (Forms A, B, C, D).`);
    } catch (err: any) {
      toast.error(`Export failed: ${err?.message || 'Unable to generate workbook'}`);
    }
  };

  const handlePrintRegister = () => {
    window.print();
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-20 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-96 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  const win = liveRun.windowInfo;
  const windowBannerClasses =
    win.windowStatus === 'OVERDUE_PENALTY_RISK'
      ? 'bg-rose-50 border-rose-300 text-rose-950'
      : win.windowStatus === 'URGENT_DUE_SOON'
      ? 'bg-amber-50 border-amber-300 text-amber-950'
      : 'bg-white border-slate-200 text-slate-900';

  return (
    <div className="space-y-5 pb-12">
      {/* HEADER BAR */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('DASHBOARD')}
              className="mt-0.5 p-2 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
              title="Back to Dashboard"
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              Annual Statutory Bonus Engine
            </h1>
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-1">
              <span>Payment of Bonus Act &amp; Code on Wages</span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-mono tabular-nums text-slate-700">
                Eligibility ≤ ₹{BONUS_ELIGIBILITY_CEILING.toLocaleString('en-IN')}/mo
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-mono tabular-nums text-slate-700">
                Wage Cap ₹{BONUS_CALCULATION_CEILING.toLocaleString('en-IN')}/mo
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-mono tabular-nums text-slate-700">
                Band {MIN_STATUTORY_BONUS_PCT}%–{MAX_STATUTORY_BONUS_PCT}%
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 h-9">
            <Calendar size={14} className="text-slate-500" />
            <select
              value={financialYear}
              onChange={(e) => setFinancialYear(e.target.value)}
              aria-label="Financial Year"
              className="text-xs font-mono font-semibold text-slate-800 bg-transparent outline-none cursor-pointer"
            >
              {FINANCIAL_YEARS.map((fy) => (
                <option key={fy} value={fy}>
                  FY {fy}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 h-9">
            <span className="text-[11px] font-medium text-slate-500">Payout:</span>
            <input
              type="date"
              value={payoutDate}
              onChange={(e) => setPayoutDate(e.target.value)}
              aria-label="Off-Cycle Payout Date"
              className="text-xs font-mono font-semibold text-slate-800 bg-transparent outline-none cursor-pointer"
            />
          </div>

          <button
            type="button"
            onClick={() => handleExportWorkbook(liveRun)}
            className="h-9 px-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download size={14} className="text-blue-600" />
            <span>Forms A–D (.xlsx)</span>
          </button>

          <button
            type="button"
            onClick={() => handleSaveRun('DISBURSED')}
            disabled={savingRun || isCustomRateBlocked}
            title={isCustomRateBlocked ? 'Check "Apply Custom Rate" to confirm custom rate override' : undefined}
            className="h-9 px-3.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Send size={13} />
            <span>Disburse Off-Cycle Bonus</span>
          </button>
        </div>
      </div>

      {/* 8-MONTH STATUTORY WINDOW BANNER */}
      <div className={`border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${windowBannerClasses}`}>
        <div className="flex items-start gap-3">
          <div className="mt-0.5 shrink-0">
            {win.windowStatus === 'OVERDUE_PENALTY_RISK' ? (
              <ShieldAlert size={18} className="text-rose-600" />
            ) : win.windowStatus === 'URGENT_DUE_SOON' ? (
              <Clock size={18} className="text-amber-600" />
            ) : (
              <CheckCircle2 size={18} className="text-emerald-600" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span>8-Month Statutory Payout Window (FY {win.financialYear})</span>
              <span aria-hidden="true" className="opacity-40">·</span>
              <span className="font-mono tabular-nums">
                FY Close: {win.fyEndDate}
              </span>
              <span aria-hidden="true" className="opacity-40">·</span>
              <span className="font-mono tabular-nums">
                Deadline: {win.statutoryDeadlineDate}
              </span>
            </div>
            <p className="text-xs opacity-85 mt-0.5">{win.statusMessage}</p>
          </div>
        </div>
        <div className="text-right shrink-0 font-mono tabular-nums">
          {win.windowStatus === 'OVERDUE_PENALTY_RISK' ? (
            <span className="text-sm font-bold text-rose-700">
              {win.daysOverdue}d Overdue
            </span>
          ) : (
            <span
              className={`text-sm font-bold ${
                win.windowStatus === 'URGENT_DUE_SOON' ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {win.daysRemaining}d Remaining
            </span>
          )}
        </div>
      </div>

      {/* LOSS-MAKING / 0% RATE LEGAL EXEMPTION BANNER */}
      {liveRun.formCExemptionRequired && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-amber-950">
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs">
              <div className="font-bold">
                {liveRun.isEmployerLossMaking && liveRun.isZeroRateExemptionRequired
                  ? 'Employer Loss-Making & 0% Bonus Rate — Statutory Legal Exemption Form Required'
                  : liveRun.isEmployerLossMaking
                    ? 'Employer Loss-Making Mode Active — Statutory Form C Exemption Filing Required'
                    : '0% Custom Bonus Rate — Statutory Legal Exemption Form Required'}
              </div>
              <p className="mt-0.5 text-amber-900">
                {liveRun.isEmployerLossMaking ? (
                  <>
                    Applying{' '}
                    <span className="font-mono font-bold tabular-nums">{liveRun.bonusRatePct}%</span>{' '}
                    {Math.abs(liveRun.bonusRatePct - 8.33) < 0.01
                      ? 'statutory minimum bonus'
                      : 'custom overridden bonus rate (statutory minimum is 8.33%)'}{' '}
                    without positive profit / allocable surplus. Deficiency of{' '}
                    <span className="font-mono font-bold tabular-nums">
                      ₹{liveRun.formB[liveRun.formB.length - 1]?.setOffForYear.toLocaleString('en-IN') || 0}
                    </span>{' '}
                    is carried forward as Set-Off in Form B. File statutory exemption Form C before {win.statutoryDeadlineDate}.
                  </>
                ) : (
                  <>
                    Statutory bonus (minimum 8.33%) is mandatory for eligible employees under the Payment of Bonus Act.
                    Applying <span className="font-mono font-bold tabular-nums">0%</span> requires filing a legal
                    exemption form before {win.statutoryDeadlineDate} and is recorded in the deviation footnote across Forms A–D.
                  </>
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="text"
              placeholder="Legal Exemption Ref #"
              value={surplusInput.formCExemptionFiledRef || ''}
              onChange={(e) =>
                setSurplusInput((prev) => ({ ...prev, formCExemptionFiledRef: e.target.value }))
              }
              className="h-8 px-2.5 bg-white border border-amber-300 rounded-lg text-xs font-mono text-slate-900 outline-none focus:border-amber-600 w-44"
            />
          </div>
        </div>
      )}

      {/* 4-COLUMN KPI SUMMARY STRIP */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Statutory Bonus Liability
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            ₹{liveRun.totalStatutoryBonusGross.toLocaleString('en-IN')}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            Declared Rate: {liveRun.bonusRatePct}% · PF ₹0 · ESI ₹0
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {includeAbove21kOptIn ? 'Covered Headcount (Incl. >₹21k Opt-In)' : 'Eligible Headcount (≤ ₹21k)'}
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {liveRun.eligibleCount} / {liveRun.items.length}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {includeAbove21kOptIn
              ? `${liveRun.includedAbove21kCount || 0} Opted-In (> ₹21k/mo)`
              : `${liveRun.disqualifiedAbove21kCount} Filtered Out (> ₹21k/mo)`}
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Non-Statutory Ex-Gratia Pool
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
            ₹{liveRun.totalExGratiaGross.toLocaleString('en-IN')}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Excluded from Form C &amp; D registers
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Off-Cycle Sec 192 TDS &amp; Net
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            ₹{liveRun.totalNetOffCycleDisbursed.toLocaleString('en-IN')}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            TDS Withheld: ₹{liveRun.totalBonusTdsDeducted.toLocaleString('en-IN')}
          </div>
        </div>
      </div>

      {/* BONUS RATE, ALLOCABLE SURPLUS & LOSS-MAKING CONTROLS */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-2 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="bonus-rate-input" className="text-xs font-semibold text-slate-700">
                Bonus Rate (%)
              </label>
              <div className="relative inline-flex items-center">
                <input
                  id="bonus-rate-input"
                  type="number"
                  min={0}
                  max={100}
                  step={0.01}
                  value={bonusRateInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setBonusRateInput(raw);
                    if (raw === '') return;
                    const parsed = parseFloat(raw);
                    if (Number.isFinite(parsed)) {
                      const clamped = Math.max(0, Math.min(100, Math.round(parsed * 100) / 100));
                      setBonusRatePct(clamped);
                      if (
                        !isBonusRateOutsideStatutoryRange(clamped) &&
                        !(surplusInput.isEmployerLossMaking && Math.abs(clamped - MIN_STATUTORY_BONUS_PCT) >= 0.01)
                      ) {
                        setApplyCustomRateOverride(false);
                      }
                    }
                  }}
                  onBlur={() => setBonusRateInput(String(bonusRatePct))}
                  className={`w-24 h-9 pl-2.5 pr-6 border rounded-lg text-sm font-mono tabular-nums font-bold outline-none transition-colors ${
                    isOutsideStatutoryRange
                      ? 'border-amber-400 bg-amber-50/70 text-amber-950 focus:border-amber-600'
                      : 'border-slate-300 bg-white text-slate-900 focus:border-slate-600'
                  }`}
                />
                <span className="absolute right-2.5 text-xs font-mono font-bold text-slate-500 pointer-events-none">
                  %
                </span>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                Statutory band: {MIN_STATUTORY_BONUS_PCT}%–{MAX_STATUTORY_BONUS_PCT}%
              </span>
              {isOutsideStatutoryRange && (
                <span className="text-[11px] font-mono font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded">
                  Custom Rate
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <input
                id="bonus-rate-range"
                type="range"
                min={0}
                max={35}
                step={0.01}
                value={Math.min(35, bonusRatePct)}
                onChange={(e) => updateBonusRate(Number(e.target.value))}
                className="w-56 accent-slate-900 cursor-pointer"
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                {[0, 8.33, 10, 12, 15, 20, 25].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateBonusRate(preset)}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-semibold border cursor-pointer ${
                      Math.abs(bonusRatePct - preset) < 0.01
                        ? isBonusRateOutsideStatutoryRange(preset)
                          ? 'bg-amber-700 text-white border-amber-700'
                          : 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {preset}%
                    {preset === 0
                      ? ' Exempt'
                      : preset === 8.33
                      ? ' Min'
                      : preset === 20
                      ? ' Max'
                      : preset === 25
                      ? ' Custom'
                      : ''}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
            <label className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={surplusInput.isEmployerLossMaking}
                onChange={(e) => {
                  const nextLoss = e.target.checked;
                  setSurplusInput((prev) => ({
                    ...prev,
                    isEmployerLossMaking: nextLoss,
                  }));
                  if (nextLoss && !isOutsideStatutoryRange) {
                    updateBonusRate(MIN_STATUTORY_BONUS_PCT);
                  }
                }}
                className="accent-amber-600"
              />
              <span>Employer Loss-Making (8.33% Statutory Min)</span>
            </label>

            <select
              value={surplusInput.companyType}
              onChange={(e) =>
                setSurplusInput((prev) => ({
                  ...prev,
                  companyType: e.target.value as 'DOMESTIC_60_PCT' | 'NON_DOMESTIC_67_PCT',
                }))
              }
              aria-label="Allocable Surplus Rate"
              className="h-9 px-2.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-800 outline-none cursor-pointer"
            >
              <option value="DOMESTIC_60_PCT">Domestic Co. (60% Allocable)</option>
              <option value="NON_DOMESTIC_67_PCT">Non-Domestic (67% Allocable)</option>
            </select>
          </div>
        </div>

        {/* YELLOW WARNING & APPLY CUSTOM RATE OVERRIDE PANEL */}
        {requiresCustomRateOverride && (
          <div
            role="alert"
            className="bg-amber-50 border-2 border-amber-400 rounded-xl p-4 space-y-3 text-amber-950"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 flex-1 min-w-0">
                <AlertTriangle size={18} className="text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  {isOutsideStatutoryRange && (
                    <p className="text-sm font-extrabold text-amber-950">
                      {CUSTOM_BONUS_RANGE_WARNING}
                    </p>
                  )}
                  {isZeroRate && (
                    <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-300 text-xs font-bold text-rose-900">
                      {ZERO_BONUS_EXEMPTION_WARNING}
                    </div>
                  )}
                  {isLossMakingRateOverride && (
                    <p className="text-xs text-amber-900 leading-relaxed">
                      <strong>Profitability Notice:</strong> The Payment of Bonus Act mandates 8.33% even if the company makes a loss (with statutory exemptions). Proceeding at{' '}
                      <span className="font-mono font-bold">{bonusRatePct}%</span> will be logged in the audit trail and noted on Forms A–D.
                    </p>
                  )}
                  <p className="text-xs text-amber-900">
                    Generated statutory forms (Form A, B, C, and D) will reflect the actual rate applied (
                    <span className="font-mono font-bold">{bonusRatePct}%</span>) along with a statutory deviation footnote.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => updateBonusRate(MIN_STATUTORY_BONUS_PCT)}
                className="px-3 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-xs font-bold text-amber-950 shrink-0 cursor-pointer"
              >
                Reset to 8.33%
              </button>
            </div>

            <div className="bg-white rounded-lg border border-amber-300 p-3 space-y-2.5">
              <label
                htmlFor="apply-custom-rate-override"
                className="flex items-start gap-2.5 cursor-pointer select-none"
              >
                <input
                  id="apply-custom-rate-override"
                  type="checkbox"
                  checked={applyCustomRateOverride}
                  onChange={(e) => setApplyCustomRateOverride(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-amber-700 rounded shrink-0 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-bold text-slate-900">
                      Apply Custom Rate ({bonusRatePct}%)
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                        applyCustomRateOverride
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-amber-50 text-amber-800 border border-amber-300'
                      }`}
                    >
                      {applyCustomRateOverride ? 'Override Confirmed' : 'Required to Proceed'}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Confirms deviation from the statutory 8.33%–20% range and logs a <span className="font-mono font-semibold">COMPLIANCE_OVERRIDE</span> audit event.
                  </span>
                </div>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Policy / Override Reason (Logged on Forms A–D &amp; Audit)
                  </label>
                  <input
                    type="text"
                    value={customRateReason}
                    onChange={(e) => setCustomRateReason(e.target.value)}
                    placeholder={
                      isZeroRate
                        ? 'e.g., Sec 36 exemption / infancy exemption'
                        : bonusRatePct > MAX_STATUTORY_BONUS_PCT
                        ? 'e.g., Company ex-gratia bonus policy'
                        : 'e.g., Approved settlement / custom policy'
                    }
                    className="w-full h-8 px-2.5 border border-slate-200 rounded-lg text-xs text-slate-900 outline-none focus:border-amber-600"
                  />
                </div>
                {isZeroRate && (
                  <div>
                    <label className="block text-[11px] font-semibold text-rose-800 mb-1">
                      Legal Exemption Form Ref # (Recommended for 0%)
                    </label>
                    <input
                      type="text"
                      value={surplusInput.formCExemptionFiledRef || ''}
                      onChange={(e) =>
                        setSurplusInput((prev) => ({ ...prev, formCExemptionFiledRef: e.target.value }))
                      }
                      placeholder="e.g., EXEMPT-2026-001"
                      className="w-full h-8 px-2.5 border border-rose-300 rounded-lg text-xs font-mono text-slate-900 outline-none focus:border-rose-600"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* EMPLOYEE ELIGIBILITY (> ₹21,000/mo) EXPLICIT EMPLOYER OPT-IN */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200">
          <label className="flex items-start sm:items-center gap-2.5 cursor-pointer text-xs text-slate-800">
            <input
              type="checkbox"
              checked={includeAbove21kOptIn}
              onChange={(e) => setIncludeAbove21kOptIn(e.target.checked)}
              className="w-4 h-4 mt-0.5 sm:mt-0 accent-slate-900 rounded shrink-0 cursor-pointer"
            />
            <span>
              <strong className="font-semibold">Include employees earning &gt; ₹21,000/month</strong>{' '}
              <span className="text-slate-500">
                (Optional employer opt-in — by default, &gt;₹21k employees are filtered out even with a custom rate)
              </span>
            </span>
          </label>
          <span className="text-[11px] font-mono text-slate-600 shrink-0">
            {includeAbove21kOptIn
              ? `${liveRun.includedAbove21kCount || 0} >₹21k Included`
              : `${liveRun.disqualifiedAbove21kCount} >₹21k Excluded`}
          </span>
        </div>

        {/* Form A Financial Inputs */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Gross Profit (₹)
            </label>
            <input
              type="number"
              min={0}
              value={surplusInput.grossProfit}
              onChange={(e) =>
                setSurplusInput((prev) => ({ ...prev, grossProfit: Number(e.target.value) || 0 }))
              }
              className="w-full h-9 px-2.5 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-slate-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Depreciation (₹)
            </label>
            <input
              type="number"
              min={0}
              value={surplusInput.depreciation}
              onChange={(e) =>
                setSurplusInput((prev) => ({ ...prev, depreciation: Number(e.target.value) || 0 }))
              }
              className="w-full h-9 px-2.5 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-slate-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Direct Taxes (₹)
            </label>
            <input
              type="number"
              min={0}
              value={surplusInput.directTaxes}
              onChange={(e) =>
                setSurplusInput((prev) => ({ ...prev, directTaxes: Number(e.target.value) || 0 }))
              }
              className="w-full h-9 px-2.5 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-slate-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Return on Capital (₹)
            </label>
            <input
              type="number"
              min={0}
              value={surplusInput.returnOnCapital}
              onChange={(e) =>
                setSurplusInput((prev) => ({
                  ...prev,
                  returnOnCapital: Number(e.target.value) || 0,
                }))
              }
              className="w-full h-9 px-2.5 border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-slate-500"
            />
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 flex flex-col justify-center">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Form A Allocable Surplus
            </span>
            <span className="text-sm font-bold font-mono tabular-nums text-slate-900">
              ₹{liveRun.formA.allocableSurplus.toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </div>

      {/* SECTION TABS */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="flex items-center gap-1">
          {[
            { id: 'WORKSHEET', label: `Eligibility & Off-Cycle Worksheet (${liveRun.items.length})` },
            { id: 'REGISTERS', label: 'Statutory Registers (Forms A, B, C, D)' },
            { id: 'HISTORY', label: `Off-Cycle Bonus Runs (${savedRuns.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'WORKSHEET' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSaveRun('DRAFT')}
              disabled={savingRun || isCustomRateBlocked}
              className="h-8 px-3 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer"
            >
              <Save size={13} />
              <span>Save Draft Run</span>
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: WORKSHEET */}
      {activeTab === 'WORKSHEET' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search worker, designation, or department..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-9 pl-8 pr-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 outline-none focus:bg-white focus:border-slate-400"
              />
            </div>

            <div className="flex items-center gap-1.5">
              {[
                { key: 'ALL', label: `All (${liveRun.items.length})` },
                { key: 'ELIGIBLE', label: `Statutory Eligible (${liveRun.eligibleCount})` },
                {
                  key: 'DISQUALIFIED',
                  label: `Disqualified / >₹21k (${
                    liveRun.items.length - liveRun.eligibleCount
                  })`,
                },
              ].map((flt) => (
                <button
                  key={flt.key}
                  type="button"
                  onClick={() => setEligibilityFilter(flt.key as any)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                    eligibilityFilter === flt.key
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {flt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-3 sm:p-4">
            <ResponsiveDataTable
              data={filteredItems}
              keyExtractor={(item) => item.workerId}
              stickyHeader={true}
              maxHeightClassName="max-h-[65vh]"
              tableMinWidthClassName="min-w-[1040px]"
              paginationMode="pages"
              initialPageSize={20}
              pageSizeOptions={[10, 20, 50, 100]}
              itemLabel="employees"
              ariaLabel="Annual statutory bonus eligibility ledger"
              emptyState={{
                icon: <IndianRupee size={22} className="text-slate-400" />,
                title: 'No workers match the selected filter criteria',
                description: 'Try switching the eligibility filter or clearing your search query.',
              }}
              columns={[
                {
                  key: 'employee',
                  header: 'Employee',
                  stickyLeft: true,
                  isPrimary: true,
                  mobilePriority: true,
                  minWidth: 'min-w-[205px]',
                  render: (item) => {
                    const isOver21k = item.eligibilityStatus === 'DISQUALIFIED_ABOVE_21K';
                    return (
                      <div className="min-w-0">
                        <TruncatedText
                          text={item.workerName}
                          modalTitle="Annual Bonus Profile"
                          subtitle={`${item.designation} · ${item.department}`}
                          details={[
                            { label: 'Monthly Gross', value: `₹${item.monthlyGrossEarning.toLocaleString('en-IN')}`, mono: true },
                            { label: 'Statutory Bonus', value: `₹${item.statutoryBonusAmount.toLocaleString('en-IN')}`, mono: true },
                            { label: 'Net Off-Cycle Pay', value: `₹${item.netOffCyclePayout.toLocaleString('en-IN')}`, mono: true },
                          ]}
                          className="font-semibold text-slate-900 text-xs"
                        />
                        <div className="text-[11px] text-slate-500 truncate">
                          {item.designation} · {item.department}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px]">
                          {item.includedViaAbove21kOptIn ? (
                            <span className="text-blue-700 font-semibold">
                              EMPLOYER OPT-IN (&gt; ₹21k){item.isPartYearProrated ? ' · PRO-RATED' : ''}
                            </span>
                          ) : item.isStatutoryEligible ? (
                            <span className="text-emerald-700 font-semibold">
                              STATUTORY ELIGIBLE{item.isPartYearProrated ? ' · PRO-RATED' : ''}
                            </span>
                          ) : isOver21k ? (
                            <span className="text-amber-700 font-semibold">
                              DISQUALIFIED (&gt; ₹21k) · Ex-Gratia
                            </span>
                          ) : (
                            <span className="text-rose-700 font-semibold">
                              INELIGIBLE (&lt; 30 Working Days)
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  },
                  renderPriority: (item) => (
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-xs truncate">{item.workerName}</div>
                      <div className="text-[10px] text-slate-500 truncate">{item.designation}</div>
                    </div>
                  ),
                },
                {
                  key: 'eligibilityStatus',
                  header: 'Eligibility',
                  mobileLabel: 'Status',
                  mobilePriority: true,
                  hideInMobileCard: true,
                  minWidth: 'min-w-[115px]',
                  render: (item) => {
                    const isOver21k = item.eligibilityStatus === 'DISQUALIFIED_ABOVE_21K';
                    return item.includedViaAbove21kOptIn ? (
                      <span className="text-[11px] font-bold text-blue-700">Opt-In (&gt;₹21k)</span>
                    ) : item.isStatutoryEligible ? (
                      <span className="text-[11px] font-bold text-emerald-700">Eligible</span>
                    ) : isOver21k ? (
                      <span className="text-[11px] font-bold text-amber-700">Ex-Gratia</span>
                    ) : (
                      <span className="text-[11px] font-bold text-rose-700">&lt;30 Days</span>
                    );
                  },
                },
                {
                  key: 'monthlyGross',
                  header: 'Monthly Gross vs ₹21k',
                  mobileLabel: 'Monthly Gross',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[140px]',
                  render: (item) => {
                    const isOver21k = item.monthlyGrossEarning > BONUS_ELIGIBILITY_CEILING;
                    return (
                      <div>
                        <div className={isOver21k ? 'text-amber-700 font-semibold' : 'text-slate-900'}>
                          ₹{item.monthlyGrossEarning.toLocaleString('en-IN')}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {item.includedViaAbove21kOptIn
                            ? 'Above ₹21,000 (Opt-In)'
                            : isOver21k
                            ? 'Above ₹21,000'
                            : 'Within ₹21,000'}
                        </div>
                      </div>
                    );
                  },
                },
                {
                  key: 'cappedBase',
                  header: 'Basic+DA → Cap ₹7k',
                  mobileLabel: 'Capped Base',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[135px]',
                  render: (item) => (
                    <div>
                      <div className="text-slate-900 font-semibold">
                        ₹{item.cappedMonthlyBonusWageBase.toLocaleString('en-IN')}/mo
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Actual ₹{item.monthlyBasicPlusDa.toLocaleString('en-IN')}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'fyDays',
                  header: 'FY Working Days',
                  mobileLabel: 'FY Days',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[135px]',
                  render: (item) => (
                    <div>
                      <div className="inline-flex items-center justify-end gap-1">
                        <input
                          type="number"
                          min={0}
                          max={item.totalCalendarDaysInFy}
                          value={workedDaysOverrideMap[item.workerId] ?? item.workedDaysInFy}
                          onChange={(e) => {
                            const val = e.target.value;
                            setWorkedDaysOverrideMap((prev) => {
                              if (val === '') {
                                const copy = { ...prev };
                                delete copy[item.workerId];
                                return copy;
                              }
                              return { ...prev, [item.workerId]: Number(val) };
                            });
                          }}
                          aria-label={`Worked days in FY for ${item.workerName}`}
                          className="w-14 h-7 px-1.5 text-right border border-slate-200 rounded bg-white text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-slate-500"
                        />
                        <span className="text-slate-400">/{item.totalCalendarDaysInFy}</span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {(item.prorationRatio * 100).toFixed(1)}% FY
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'statutoryBonus',
                  header: 'Statutory Bonus',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[130px]',
                  render: (item) => (
                    <div>
                      <div className="font-bold text-slate-900">
                        ₹{item.statutoryBonusAmount.toLocaleString('en-IN')}
                      </div>
                      {item.isStatutoryEligible && (
                        <div className="text-[10px] text-slate-400">
                          {item.bonusRatePct}% on ₹{item.annualCappedBonusWageBase.toLocaleString('en-IN')}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'exGratia',
                  header: 'Ex-Gratia (>₹21k)',
                  mobileLabel: 'Ex-Gratia',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[130px]',
                  render: (item) => {
                    const isOver21k = item.eligibilityStatus === 'DISQUALIFIED_ABOVE_21K';
                    return isOver21k ? (
                      <div>
                        <input
                          type="number"
                          min={0}
                          step={500}
                          placeholder="0"
                          value={exGratiaMap[item.workerId] || ''}
                          onChange={(e) =>
                            setExGratiaMap((prev) => ({
                              ...prev,
                              [item.workerId]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          aria-label={`Ex-Gratia amount for ${item.workerName}`}
                          className="w-24 h-7 px-2 text-right border border-slate-300 rounded bg-white text-xs font-mono tabular-nums text-blue-800 font-semibold outline-none focus:border-blue-600"
                        />
                        <div className="text-[10px] text-slate-400 mt-0.5">Not in Form C/D</div>
                      </div>
                    ) : (
                      <span className="text-slate-300">—</span>
                    );
                  },
                },
                {
                  key: 'tds',
                  header: 'Sec 192 TDS',
                  align: 'right',
                  numeric: true,
                  minWidth: 'min-w-[105px]',
                  render: (item) => (
                    <div>
                      <div className={item.bonusTdsDeduction > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                        ₹{item.bonusTdsDeduction.toLocaleString('en-IN')}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {item.taxRegime} · {item.effectiveTdsRatePct}%
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'netPay',
                  header: 'Net Off-Cycle Pay',
                  mobileLabel: 'Net Pay',
                  align: 'right',
                  numeric: true,
                  isHeaderMetric: true,
                  mobilePriority: true,
                  minWidth: 'min-w-[125px]',
                  render: (item) => {
                    const isBelow30Days = item.eligibilityStatus === 'PART_YEAR_BELOW_30_DAYS';
                    return (
                      <div>
                        <div className="font-bold text-emerald-700">
                          ₹{item.netOffCyclePayout.toLocaleString('en-IN')}
                        </div>
                        {isBelow30Days && <div className="text-[10px] text-rose-600">Below 30d</div>}
                      </div>
                    );
                  },
                  renderPriority: (item) => (
                    <span className="font-bold text-xs text-emerald-700">
                      ₹{item.netOffCyclePayout.toLocaleString('en-IN')}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}

      {/* TAB 2: STATUTORY REGISTERS (FORMS A, B, C, D) */}
      {activeTab === 'REGISTERS' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50">
            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { id: 'FORM_A', label: 'Form A · Allocable Surplus' },
                { id: 'FORM_B', label: 'Form B · Set On & Set Off' },
                { id: 'FORM_C', label: `Form C · Bonus Register (${liveRun.formC.length})` },
                { id: 'FORM_D', label: 'Form D · Annual Return' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setActiveFormTab(f.id as any)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                    activeFormTab === f.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrintRegister}
                className="h-8 px-3 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer"
              >
                <Printer size={13} />
                <span>Print</span>
              </button>
              <button
                type="button"
                onClick={() => handleExportWorkbook(liveRun)}
                className="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet size={13} />
                <span>Download All 4 Forms (.xlsx)</span>
              </button>
            </div>
          </div>

          <div className="p-5">
            {activeFormTab === 'FORM_A' && (
              <div className="space-y-3">
                <div className="text-xs text-slate-600">
                  <strong>Form A</strong> — Computation of Available &amp; Allocable Surplus under Section 2(4) / Payment of Bonus Rules for FY {liveRun.formA.financialYear}.
                </div>
                <table className="w-full max-w-2xl border border-slate-200 text-xs">
                  <tbody className="divide-y divide-slate-200">
                    <tr>
                      <td className="py-2.5 px-4 font-medium text-slate-700">Gross Profit (Sec 4)</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                        ₹{liveRun.formA.grossProfit.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Less: Depreciation (Sec 6(a))</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                        -₹{liveRun.formA.lessDepreciation.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Less: Direct Taxes (Sec 6(c))</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                        -₹{liveRun.formA.lessDirectTaxes.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Less: Return on Capital &amp; Reserves (Sec 6(d))</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                        -₹{liveRun.formA.lessReturnOnCapital.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr className="bg-slate-50">
                      <td className="py-2.5 px-4 font-bold text-slate-900">Available Surplus (Sec 5)</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                        ₹{liveRun.formA.availableSurplus.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr className="bg-slate-900 text-white">
                      <td className="py-3 px-4 font-bold">
                        Allocable Surplus ({liveRun.formA.allocableSurplusPercentage}%)
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-bold">
                        ₹{liveRun.formA.allocableSurplus.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr className="bg-slate-50">
                      <td className="py-2.5 px-4 font-semibold text-slate-700">
                        Actual Bonus Rate Applied
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                        {liveRun.bonusRatePct}%
                      </td>
                    </tr>
                  </tbody>
                </table>
                {liveRun.deviationFootnote && (
                  <div className="max-w-2xl p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950">
                    <strong>Footnote (Form A):</strong> {liveRun.deviationFootnote}
                  </div>
                )}
              </div>
            )}

            {activeFormTab === 'FORM_B' && (
              <div className="space-y-3 overflow-x-auto">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    <strong>Form B</strong> — Set-On and Set-Off of Allocable Surplus (Section 15) · Applied Rate:{' '}
                    <strong className="font-mono text-slate-900">{liveRun.bonusRatePct}%</strong>.
                  </span>
                </div>
                <table className="w-full text-left border border-slate-200 text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                      <th className="py-2.5 px-3">Accounting Year</th>
                      <th className="py-2.5 px-3 text-right">Allocable Surplus</th>
                      <th className="py-2.5 px-3 text-right">Bonus Payable ({liveRun.bonusRatePct}%)</th>
                      <th className="py-2.5 px-3 text-right">Set-On</th>
                      <th className="py-2.5 px-3 text-right">Set-Off</th>
                      <th className="py-2.5 px-3 text-right">Net Set-On C/F</th>
                      <th className="py-2.5 px-3 text-right">Net Set-Off C/F</th>
                      <th className="py-2.5 px-3">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {liveRun.formB.map((row) => (
                      <tr key={row.accountingYear}>
                        <td className="py-2.5 px-3 font-mono font-semibold text-slate-900">
                          {row.accountingYear}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          ₹{row.amountAllocableAsBonus.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          ₹{row.amountPayableAsBonus.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                          ₹{row.setOnForYear.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-700">
                          ₹{row.setOffForYear.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                          ₹{row.netSetOnCarriedForward.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold">
                          ₹{row.netSetOffCarriedForward.toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">{row.remarks}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {liveRun.deviationFootnote && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950">
                    <strong>Footnote (Form B):</strong> {liveRun.deviationFootnote}
                  </div>
                )}
              </div>
            )}

            {activeFormTab === 'FORM_C' && (
              <div className="space-y-3 overflow-x-auto">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    <strong>Form C</strong> — Register of Bonus Paid to Employees @{' '}
                    <strong className="font-mono text-slate-900">{liveRun.bonusRatePct}%</strong>{' '}
                    {liveRun.includeAbove21kOptIn
                      ? '(includes >₹21,000/mo employer opt-in employees).'
                      : '(strictly excludes disqualified >₹21,000/mo ex-gratia payouts).'}
                  </span>
                  {liveRun.formCExemptionRequired && (
                    <span className="font-mono font-bold text-amber-700">
                      {liveRun.isZeroRateExemptionRequired
                        ? 'Legal Exemption Form Required (0% Rate)'
                        : 'Form C Statutory Exemption Filing Required (Loss-Making)'}
                    </span>
                  )}
                </div>
                {liveRun.formC.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                    No employees qualified for the Form C statutory bonus register.
                  </div>
                ) : (
                  <table className="w-full text-left border border-slate-200 text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                        <th className="py-2.5 px-3">Sl.</th>
                        <th className="py-2.5 px-3">Name &amp; Father&apos;s Name</th>
                        <th className="py-2.5 px-3">Designation</th>
                        <th className="py-2.5 px-3 text-right">Days Worked</th>
                        <th className="py-2.5 px-3 text-right">Capped Wages</th>
                        <th className="py-2.5 px-3 text-right">Bonus Payable ({liveRun.bonusRatePct}%)</th>
                        <th className="py-2.5 px-3 text-right">TDS Deducted</th>
                        <th className="py-2.5 px-3 text-right">Net Paid</th>
                        <th className="py-2.5 px-3">Payment Date &amp; Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {liveRun.formC.map((row) => (
                        <tr key={row.workerId}>
                          <td className="py-2.5 px-3 font-mono tabular-nums">{row.slNo}</td>
                          <td className="py-2.5 px-3">
                            <div className="font-semibold text-slate-900">{row.workerName}</div>
                            <div className="text-[11px] text-slate-500">S/o {row.fatherOrHusbandName}</div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">{row.designation}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {row.daysWorkedInYear}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            ₹{row.totalSalaryOrWageInYear.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                            ₹{row.statutoryBonusPayable.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-700">
                            ₹{row.tdsIncomeTaxDeducted.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                            ₹{row.actualAmountPaid.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-600">
                            <div className="font-mono">{row.dateOfPayment}</div>
                            <div>{row.remarks}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {liveRun.deviationFootnote && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950">
                    <strong>Footnote (Form C):</strong> {liveRun.deviationFootnote}
                  </div>
                )}
              </div>
            )}

            {activeFormTab === 'FORM_D' && (
              <div className="space-y-3">
                <div className="text-xs text-slate-600">
                  <strong>Form D</strong> — Unified Annual Return Summary under Payment of Bonus Rules / Code on Wages.
                </div>
                <table className="w-full max-w-3xl border border-slate-200 text-xs">
                  <tbody className="divide-y divide-slate-200">
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Establishment &amp; Employer</td>
                      <td className="py-2.5 px-4 text-right font-semibold text-slate-900">
                        {liveRun.formD.establishmentName} ({liveRun.formD.employerName})
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Accounting Year Ended On</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {liveRun.formD.accountingYearEndedOn}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">
                        {liveRun.includeAbove21kOptIn
                          ? 'Total Covered Employees (Includes > ₹21,000/mo Employer Opt-In)'
                          : 'Total Statutory Eligible Employees (≤ ₹21,000/mo)'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold">
                        {liveRun.formD.totalEligibleEmployees}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Total Qualifying Wages (Capped at ₹7,000/mo)</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        ₹{liveRun.formD.totalEligibleSalaryOrWage.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Bonus Percentage Declared / Applied</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold">
                        {liveRun.formD.bonusPercentageDeclared}%
                        {liveRun.formD.isCustomRateDeviation && (
                          <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
                            Custom Deviation
                          </span>
                        )}
                      </td>
                    </tr>
                    <tr className="bg-slate-50">
                      <td className="py-2.5 px-4 font-bold text-slate-900">Total Statutory Bonus Payable</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                        ₹{liveRun.formD.totalStatutoryBonusPayable.toLocaleString('en-IN')}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">8-Month Window Deadline &amp; Compliance</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {liveRun.formD.statutoryDeadlineDate} ·{' '}
                        <span className={liveRun.formD.paidWithinEightMonths ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                          {liveRun.formD.paidWithinEightMonths ? 'Within 8-Month Window' : 'Overdue'}
                        </span>
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-600">Statutory / Legal Exemption Form</td>
                      <td className="py-2.5 px-4 text-right font-mono">
                        {liveRun.formD.formCExemptionRequired
                          ? `REQUIRED (${liveRun.formD.formCExemptionFiledRef || 'Pending Filing'})`
                          : 'Not Required'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-500">
                        Separate Non-Statutory Ex-Gratia Memo (&gt;₹21k, Excluded from Statutory Return)
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-blue-700">
                        ₹{liveRun.formD.totalExGratiaPaidSeparately.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  </tbody>
                </table>
                {liveRun.deviationFootnote && (
                  <div className="max-w-3xl p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950">
                    <strong>Footnote (Form D):</strong> {liveRun.deviationFootnote}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: SAVED OFF-CYCLE RUNS HISTORY */}
      {activeTab === 'HISTORY' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {savedRuns.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <Landmark size={28} className="mx-auto text-slate-300" />
              <div className="text-sm font-semibold text-slate-800">No Off-Cycle Bonus Runs Saved Yet</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Review worker eligibility and rates on the Off-Cycle Bonus Worksheet, then save a draft or disburse an off-cycle bonus batch.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('WORKSHEET')}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
              >
                Open Bonus Worksheet
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {savedRuns.map((run) => (
                <div
                  key={run.id}
                  className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-slate-900 font-mono">
                        FY {run.financialYear} Off-Cycle Bonus Run
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span
                        className={`font-mono text-xs font-bold ${
                          run.status === 'DISBURSED'
                            ? 'text-emerald-700'
                            : run.status === 'APPROVED'
                            ? 'text-blue-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {run.status}
                      </span>
                      {run.isCustomRateOutsideRange && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-xs text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded font-semibold">
                            Custom Rate ({run.bonusRatePct}%)
                          </span>
                        </>
                      )}
                      {run.formCExemptionRequired && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-xs text-amber-700 font-semibold">
                            {run.isZeroRateExemptionRequired ? '0% Exemption Required' : 'Form C Exemption Flagged'}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 font-mono tabular-nums flex flex-wrap items-center gap-2">
                      <span>Payout: {run.payoutDate}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>Rate: {run.bonusRatePct}%</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>Eligible: {run.eligibleCount}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>Statutory: ₹{run.totalStatutoryBonusGross.toLocaleString('en-IN')}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>Ex-Gratia: ₹{run.totalExGratiaGross.toLocaleString('en-IN')}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>TDS: ₹{run.totalBonusTdsDeducted.toLocaleString('en-IN')}</span>
                    </div>
                    {run.deviationFootnote && (
                      <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1">
                        {run.deviationFootnote}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="text-right mr-2 font-mono tabular-nums">
                      <div className="text-[10px] uppercase text-slate-400">Net Disbursed</div>
                      <div className="text-sm font-bold text-emerald-700">
                        ₹{run.totalNetOffCycleDisbursed.toLocaleString('en-IN')}
                      </div>
                    </div>

                    {run.status === 'DRAFT' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange(run.id, 'APPROVED')}
                        className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        Approve
                      </button>
                    )}
                    {run.status !== 'DISBURSED' && (
                      <button
                        type="button"
                        onClick={() => handleStatusChange(run.id, 'DISBURSED')}
                        className="h-8 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        Mark Disbursed
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleExportWorkbook(run)}
                      className="h-8 px-3 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer"
                    >
                      <IndianRupee size={12} className="text-slate-500" />
                      <span>Forms A–D</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
