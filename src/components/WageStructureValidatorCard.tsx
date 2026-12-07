import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Wand2,
  Info,
  Scale,
} from 'lucide-react';
import { WageStructureAuditResult } from '../types/index';
import {
  formatMinimumWageSoftWarning,
  MINIMUM_WAGE_OVERRIDE_REASON_PRESETS,
  MINIMUM_WAGE_OVERRIDE_STATEMENT,
  MINIMUM_WAGE_PF_ESI_IMPACT_WARNING,
} from '../services/wageStructureValidationService';

export interface MinimumWageOverrideBannerProps {
  id?: string;
  salaryMonthlyEquivalent: number;
  state: string;
  wageZone?: string;
  skillLabel?: string;
  scheduledEmployment?: string;
  statutoryMinimumWageMonthly: number;
  statutoryMinimumWageDaily?: number;
  notificationDate?: string;
  notificationRef?: string;
  wageType?: 'MONTHLY' | 'DAILY';
  dailyRateEntered?: number;
  dailyMultiplier?: 26 | 30;
  isOnProbation?: boolean;
  midMonthRevisionInfo?: WageStructureAuditResult['midMonthRevisionInfo'];
  overrideChecked: boolean;
  onOverrideCheckedChange: (checked: boolean) => void;
  overrideReason: string;
  onOverrideReasonChange: (reason: string) => void;
  overrideCheckboxError?: string;
  overrideReasonError?: string;
  onMatchMinimumWage?: () => void;
  matchButtonLabel?: string;
  showOverrideControls?: boolean;
}

export const MinimumWageOverrideBanner: React.FC<MinimumWageOverrideBannerProps> = ({
  id = 'worker-min-wage-warning',
  salaryMonthlyEquivalent,
  state,
  wageZone,
  skillLabel,
  scheduledEmployment,
  statutoryMinimumWageMonthly,
  statutoryMinimumWageDaily,
  notificationDate,
  notificationRef,
  wageType = 'MONTHLY',
  dailyRateEntered,
  dailyMultiplier = 26,
  isOnProbation = false,
  midMonthRevisionInfo,
  overrideChecked,
  onOverrideCheckedChange,
  overrideReason,
  onOverrideReasonChange,
  overrideCheckboxError,
  overrideReasonError,
  onMatchMinimumWage,
  matchButtonLabel,
  showOverrideControls = true,
}) => {
  const shortfall = Math.max(0, Math.round(statutoryMinimumWageMonthly - salaryMonthlyEquivalent));
  const warningTitle = formatMinimumWageSoftWarning(
    salaryMonthlyEquivalent,
    state,
    statutoryMinimumWageMonthly
  );
  const isOverrideComplete = overrideChecked && overrideReason.trim().length > 0;

  return (
    <div
      id={id}
      role="alert"
      className="bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 shadow-xs space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 flex-1 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-500 text-amber-950 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
            <AlertTriangle size={19} />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-200/90 text-amber-950">
                Minimum Wage Soft Warning
              </span>
              {wageZone && (
                <span className="text-[11px] font-mono tabular-nums font-semibold text-amber-900">
                  {state} · {wageZone}
                  {skillLabel ? ` · ${skillLabel}` : ''}
                  {scheduledEmployment ? ` · ${scheduledEmployment}` : ''}
                </span>
              )}
            </div>

            <p className="text-sm font-extrabold text-amber-950 leading-snug">
              {warningTitle}
            </p>

            {/* Daily Wage Equivalent Breakdown */}
            {wageType === 'DAILY' && typeof dailyRateEntered === 'number' && dailyRateEntered > 0 ? (
              <p className="text-xs font-mono tabular-nums text-amber-900 bg-amber-100/80 border border-amber-300/80 rounded-lg px-2.5 py-1.5 inline-block">
                Daily Wage Equivalent: ₹{dailyRateEntered.toLocaleString('en-IN')}/day × {dailyMultiplier} days ={' '}
                <strong>₹{Math.round(salaryMonthlyEquivalent).toLocaleString('en-IN')}/mo</strong>{' '}
                (Shortfall: ₹{shortfall.toLocaleString('en-IN')}/mo)
              </p>
            ) : (
              <p className="text-xs font-mono tabular-nums text-amber-900">
                State floor: ₹{statutoryMinimumWageMonthly.toLocaleString('en-IN')}/mo
                {statutoryMinimumWageDaily
                  ? ` (₹${statutoryMinimumWageDaily.toLocaleString('en-IN')}/day)`
                  : ''}{' '}
                · Shortfall: <strong>₹{shortfall.toLocaleString('en-IN')}/mo</strong>
                {notificationDate ? ` · Notif. ${notificationDate}` : ''}
              </p>
            )}

            {notificationRef && (
              <p className="text-[11px] text-amber-800/90 truncate" title={notificationRef}>
                Ref: {notificationRef}
              </p>
            )}

            {midMonthRevisionInfo?.isRevisedInMonth && (
              <div className="bg-white/90 border border-amber-300 rounded-xl px-3 py-2 text-[11px] font-mono tabular-nums text-amber-950">
                <strong>Mid-Month Revision Pro-Rated (eff. {midMonthRevisionInfo.revisionDate}):</strong>{' '}
                {midMonthRevisionInfo.daysAtPreviousRate}d @ ₹
                {midMonthRevisionInfo.previousMonthlyFloor.toLocaleString('en-IN')} +{' '}
                {midMonthRevisionInfo.daysAtRevisedRate}d @ ₹
                {midMonthRevisionInfo.revisedMonthlyFloor.toLocaleString('en-IN')} ={' '}
                <strong>₹{midMonthRevisionInfo.proratedMonthlyFloor.toLocaleString('en-IN')}/mo</strong>
              </div>
            )}

            {isOnProbation && (
              <p className="text-[11px] font-semibold text-amber-950">
                Probation Notice: Employees on probation are not exempt from statutory minimum wage laws.
              </p>
            )}
          </div>
        </div>

        {onMatchMinimumWage && (
          <button
            type="button"
            onClick={onMatchMinimumWage}
            className="px-3.5 py-2 rounded-xl bg-amber-800 hover:bg-amber-900 text-white text-xs font-bold shrink-0 cursor-pointer transition-colors shadow-xs"
          >
            {matchButtonLabel || `Set to ₹${statutoryMinimumWageMonthly.toLocaleString('en-IN')}`}
          </button>
        )}
      </div>

      {/* PF / ESI Statutory Impact Warning */}
      <div className="px-3.5 py-2.5 rounded-xl bg-yellow-100/80 border border-amber-300 flex items-start gap-2 text-amber-950">
        <Info size={15} className="text-amber-800 shrink-0 mt-0.5" />
        <p className="text-xs leading-relaxed">
          <strong className="font-bold">PF/ESI Impact:</strong>{' '}
          {MINIMUM_WAGE_PF_ESI_IMPACT_WARNING.replace(/^PF\/ESI Impact:\s*/i, '')}
        </p>
      </div>

      {/* Mandatory Compliance Override Controls */}
      {showOverrideControls && (
        <div className="bg-white rounded-xl border border-amber-300 p-3.5 space-y-3">
          <div data-field="minWageOverrideAck">
            <label className="flex items-start gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={overrideChecked}
                onChange={(e) => onOverrideCheckedChange(e.target.checked)}
                aria-invalid={Boolean(overrideCheckboxError)}
                className="w-5 h-5 mt-0.5 accent-amber-700 rounded shrink-0 cursor-pointer"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-sm font-bold text-slate-900">
                    {MINIMUM_WAGE_OVERRIDE_STATEMENT}
                  </span>
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md ${
                      isOverrideComplete
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-amber-50 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {isOverrideComplete ? 'Override Ready' : 'Required to Proceed'}
                  </span>
                </div>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  Saving below minimum wage logs a <span className="font-mono font-semibold">COMPLIANCE_OVERRIDE</span> event in the audit trail.
                </span>
              </div>
            </label>
            {overrideCheckboxError && (
              <p className="text-xs font-semibold text-rose-700 mt-1.5 ml-8">
                {overrideCheckboxError}
              </p>
            )}
          </div>

          <div data-field="minWageOverrideReason" className="space-y-1.5">
            <label className="text-xs font-bold text-slate-800 block">
              Reason for Override <span className="text-rose-600">*</span>
            </label>
            <div className="flex flex-wrap gap-1.5">
              {MINIMUM_WAGE_OVERRIDE_REASON_PRESETS.map((preset) => {
                const isSelected = overrideReason.trim().toLowerCase() === preset.toLowerCase();
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => onOverrideReasonChange(preset)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-amber-700 text-white border-amber-700'
                        : 'bg-amber-50/70 text-amber-950 border-amber-300 hover:bg-amber-100'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={overrideReason}
              onChange={(e) => onOverrideReasonChange(e.target.value)}
              placeholder='Enter reason (e.g., "Trainee stipend", "Apprentice", "Local wage agreement")'
              aria-invalid={Boolean(overrideReasonError)}
              className={`w-full px-3 py-2.5 min-h-11 rounded-xl border text-xs font-medium outline-none transition-colors ${
                overrideReasonError
                  ? 'border-rose-400 bg-rose-50/50 focus:border-rose-500'
                  : 'border-amber-300 bg-white focus:border-amber-600 focus:ring-2 focus:ring-amber-200'
              }`}
            />
            {overrideReasonError && (
              <p className="text-xs font-semibold text-rose-700">
                {overrideReasonError}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

interface Props {
  audit: WageStructureAuditResult;
  acknowledgedNonCompliant?: boolean;
  onAcknowledgeChange?: (checked: boolean) => void;
  minimumWageOverrideChecked?: boolean;
  onMinimumWageOverrideChange?: (checked: boolean) => void;
  minimumWageOverrideReason?: string;
  onMinimumWageOverrideReasonChange?: (reason: string) => void;
  minimumWageOverrideCheckboxError?: string;
  minimumWageOverrideReasonError?: string;
  onAutoRebalance?: () => void;
  onMatchMinimumWage?: () => void;
  compact?: boolean;
}

export const WageStructureValidatorCard: React.FC<Props> = ({
  audit,
  acknowledgedNonCompliant = false,
  onAcknowledgeChange,
  minimumWageOverrideChecked = false,
  onMinimumWageOverrideChange,
  minimumWageOverrideReason = '',
  onMinimumWageOverrideReasonChange,
  minimumWageOverrideCheckboxError,
  minimumWageOverrideReasonError,
  onAutoRebalance,
  onMatchMinimumWage,
  compact = false,
}) => {
  const basicPctClamped = Math.min(100, Math.max(0, audit.wageBasePercentage));
  const excludedPctClamped = Math.min(100, Math.max(0, audit.excludedPercentage));

  return (
    <div className="space-y-3">
      {/* LIVE 50% RULE METRICS CARD */}
      <div
        className={`rounded-2xl border p-4 transition-all ${
          audit.isFiftyPercentNonCompliant
            ? 'bg-rose-50/70 border-rose-200'
            : 'bg-emerald-50/60 border-emerald-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            {audit.isFiftyPercentNonCompliant ? (
              <ShieldAlert size={18} className="text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
            )}
            <div>
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-900">
                Code on Wages 50% Rule Audit
              </h4>
              <p className="text-[11px] text-slate-600">
                {audit.wageType === 'DAILY'
                  ? `Daily Wage Monthly Equivalent (Daily Rate × ${audit.dailyMultiplier || 26} days)`
                  : 'Monthly Salary Structure'}
                {audit.effectiveRevisionDate && (
                  <span className="ml-1.5 font-mono text-indigo-700 font-semibold">
                    · Effective {audit.effectiveRevisionDate}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`px-2.5 py-1 rounded-lg text-[11px] font-black font-mono uppercase border ${
                audit.isFiftyPercentNonCompliant
                  ? 'bg-rose-600 text-white border-rose-700'
                  : 'bg-emerald-600 text-white border-emerald-700'
              }`}
            >
              {audit.status}
            </span>
            {audit.isMinimumWageViolation && (
              <span className="px-2.5 py-1 rounded-lg text-[11px] font-black font-mono uppercase bg-amber-600 text-white border border-amber-700">
                MINIMUM_WAGE_VIOLATION
              </span>
            )}
          </div>
        </div>

        {/* 50% RATIO VISUAL BAR */}
        <div className="mb-3">
          <div className="flex justify-between text-[11px] font-mono font-bold mb-1">
            <span className="text-slate-700">
              WageBase: {audit.wageBasePercentage}% (Min 50%)
            </span>
            <span
              className={
                audit.isFiftyPercentNonCompliant ? 'text-rose-700' : 'text-slate-600'
              }
            >
              Excluded: {audit.excludedPercentage}% (Max 50%)
            </span>
          </div>
          <div className="w-full h-3 rounded-full bg-slate-200 overflow-hidden flex relative">
            <div
              className={`h-full transition-all duration-300 ${
                audit.isFiftyPercentNonCompliant ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${basicPctClamped}%` }}
            />
            <div
              className={`h-full transition-all duration-300 ${
                audit.isFiftyPercentNonCompliant ? 'bg-rose-500' : 'bg-slate-400'
              }`}
              style={{ width: `${excludedPctClamped}%` }}
            />
            {/* 50% Midline Marker */}
            <div
              className="absolute top-0 bottom-0 left-1/2 w-0.5 bg-slate-900/70"
              title="50% Statutory Threshold"
            />
          </div>
        </div>

        {/* FORMULA GRID */}
        <div
          className={`grid ${
            compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'
          } gap-2.5 text-xs`}
        >
          <div className="bg-white/90 rounded-xl p-2.5 border border-slate-200/80">
            <span className="text-[10px] font-bold text-slate-500 uppercase block">
              WageBase (Basic+DA+Ret)
            </span>
            <span className="font-mono font-extrabold text-sm text-slate-900">
              ₹{audit.wageBase.toLocaleString('en-IN')}
            </span>
          </div>

          <div className="bg-white/90 rounded-xl p-2.5 border border-slate-200/80">
            <span className="text-[10px] font-bold text-slate-500 uppercase block">
              Excluded Allowances
            </span>
            <span
              className={`font-mono font-extrabold text-sm ${
                audit.isFiftyPercentNonCompliant ? 'text-rose-700' : 'text-slate-900'
              }`}
            >
              ₹{audit.excludedComponents.toLocaleString('en-IN')}
            </span>
          </div>

          <div className="bg-white/90 rounded-xl p-2.5 border border-slate-200/80">
            <span className="text-[10px] font-bold text-slate-500 uppercase block">
              50% Threshold
            </span>
            <span className="font-mono font-extrabold text-sm text-slate-900">
              ₹{audit.fiftyPercentThreshold.toLocaleString('en-IN')}
            </span>
          </div>

          <div className="bg-white/90 rounded-xl p-2.5 border border-slate-200/80">
            <span className="text-[10px] font-bold text-slate-500 uppercase block">
              Remuneration (Denom.)
            </span>
            <span className="font-mono font-extrabold text-sm text-slate-900">
              ₹{audit.totalRemuneration.toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        {/* EMPLOYER CONTRIBUTIONS EXCLUSION NOTICE */}
        <div className="mt-2.5 flex items-center justify-between flex-wrap gap-2 text-[11px] text-slate-600 bg-white/70 px-3 py-2 rounded-xl border border-slate-200/70">
          <span className="flex items-center gap-1.5">
            <Info size={13} className="text-blue-600 shrink-0" />
            <span>
              Employer PF (₹{audit.employerPf.toLocaleString('en-IN')}) + Gratuity (₹
              {audit.employerGratuity.toLocaleString('en-IN')}) are{' '}
              <strong>excluded</strong> from Total Remuneration denominator.
            </span>
          </span>
          {audit.employerContributionsExcluded > 0 && (
            <span className="font-mono font-bold text-slate-800">
              Total Package CTC: ₹{audit.totalCtcWithEmployer.toLocaleString('en-IN')}
            </span>
          )}
        </div>
      </div>

      {/* NON_COMPLIANT WARNING BANNER (EXACT AC WORDING + GAP AMOUNT) */}
      {audit.isFiftyPercentNonCompliant && (
        <div className="bg-rose-50 border-2 border-rose-300 rounded-2xl p-4 space-y-3 shadow-xs">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <h5 className="text-xs sm:text-sm font-black text-rose-950">
                Your basic pay is less than 50% of CTC. This will increase PF/Gratuity liabilities.
              </h5>
              <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div className="bg-white rounded-xl px-3 py-2 border border-rose-200">
                  <span className="text-[10px] font-bold text-rose-700 uppercase block">
                    Compliance Gap Amount
                  </span>
                  <span className="font-mono font-black text-base text-rose-700">
                    ₹{audit.gapAmount.toLocaleString('en-IN')} / mo
                  </span>
                </div>
                <div className="bg-white rounded-xl px-3 py-2 border border-rose-200">
                  <span className="text-[10px] font-bold text-slate-500 uppercase block">
                    Est. Extra PF Impact
                  </span>
                  <span className="font-mono font-bold text-sm text-slate-900">
                    +₹{audit.estimatedAdditionalPfMonthly.toLocaleString('en-IN')} / mo
                  </span>
                </div>
                <div className="bg-white rounded-xl px-3 py-2 border border-rose-200">
                  <span className="text-[10px] font-bold text-slate-500 uppercase block">
                    Est. Extra Gratuity
                  </span>
                  <span className="font-mono font-bold text-sm text-slate-900">
                    +₹{audit.estimatedAdditionalGratuityMonthly.toLocaleString('en-IN')} / mo
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-rose-800 mt-2">
                Excluded components (₹{audit.excludedComponents.toLocaleString('en-IN')}) exceed 50% of Total Remuneration (₹
                {audit.fiftyPercentThreshold.toLocaleString('en-IN')}) by{' '}
                <strong>₹{audit.gapAmount.toLocaleString('en-IN')}</strong>. Shift ₹
                {audit.gapAmount.toLocaleString('en-IN')} into Basic Pay, DA, or Retaining Allowance to become compliant.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-rose-200">
            {onAutoRebalance && (
              <button
                type="button"
                onClick={onAutoRebalance}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer"
              >
                <Wand2 size={14} className="text-amber-300" />
                <span>Auto-Adjust Basic to 50% (+₹{audit.gapAmount.toLocaleString('en-IN')})</span>
              </button>
            )}

            {onAcknowledgeChange && (
              <label className="flex items-center gap-2 text-xs font-bold text-rose-900 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={acknowledgedNonCompliant}
                  onChange={(e) => onAcknowledgeChange(e.target.checked)}
                  className="w-4 h-4 accent-rose-600 rounded"
                />
                <span>Save anyway as NON_COMPLIANT (flagged in payroll)</span>
              </label>
            )}
          </div>
        </div>
      )}

      {/* MINIMUM WAGE SOFT WARNING (OVERRIDE ALLOWED WITH ACKNOWLEDGEMENT & REASON) */}
      {audit.isMinimumWageViolation ? (
        <MinimumWageOverrideBanner
          salaryMonthlyEquivalent={audit.minimumWageComparableMonthly ?? audit.totalRemuneration}
          state={audit.state}
          wageZone={audit.wageZone}
          skillLabel={audit.skillCategory.replace('_', '-')}
          scheduledEmployment={audit.scheduledEmployment}
          statutoryMinimumWageMonthly={audit.statutoryMinimumWageMonthly}
          statutoryMinimumWageDaily={audit.statutoryMinimumWageDaily}
          notificationDate={audit.minimumWageNotificationDate}
          notificationRef={audit.minimumWageNotificationRef}
          wageType={audit.wageType}
          dailyRateEntered={audit.dailyRateEntered}
          dailyMultiplier={audit.dailyMultiplier || 26}
          isOnProbation={audit.isOnProbation}
          midMonthRevisionInfo={audit.midMonthRevisionInfo}
          overrideChecked={minimumWageOverrideChecked}
          onOverrideCheckedChange={onMinimumWageOverrideChange || (() => {})}
          overrideReason={minimumWageOverrideReason}
          onOverrideReasonChange={onMinimumWageOverrideReasonChange || (() => {})}
          overrideCheckboxError={minimumWageOverrideCheckboxError}
          overrideReasonError={minimumWageOverrideReasonError}
          onMatchMinimumWage={onMatchMinimumWage}
          matchButtonLabel={
            audit.wageType === 'DAILY'
              ? `Set to ₹${Math.ceil(audit.statutoryMinimumWageMonthly / (audit.dailyMultiplier || 26)).toLocaleString('en-IN')}/day`
              : `Set to ₹${audit.statutoryMinimumWageMonthly.toLocaleString('en-IN')}/mo`
          }
          showOverrideControls={Boolean(onMinimumWageOverrideChange && onMinimumWageOverrideReasonChange)}
        />
      ) : (
        <div className="bg-slate-50 border border-slate-200/80 rounded-2xl px-4 py-3 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Scale size={14} className="text-emerald-600 shrink-0" />
            <span className="font-bold text-slate-800">Minimum Wage Cleared</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>{audit.state} ({audit.wageZone})</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>{audit.scheduledEmployment}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono tabular-nums">
              Floor ₹{audit.statutoryMinimumWageMonthly.toLocaleString('en-IN')}/mo
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono tabular-nums text-slate-500">
              Notif. {audit.minimumWageNotificationDate}
            </span>
          </div>
          {audit.isOnProbation && (
            <span className="text-[10px] font-semibold text-slate-700">
              Probation active (Min wage enforced)
            </span>
          )}
        </div>
      )}
    </div>
  );
};
