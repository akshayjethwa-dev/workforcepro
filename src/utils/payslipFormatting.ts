// src/utils/payslipFormatting.ts
import { MonthlyPayroll, OrgSettings, PayslipCustomColumn, Worker } from '../types/index';

export interface ResolvedCurrencyConfig {
  code: string;
  symbol: string;
  locale: string;
  label: string;
}

export const SUPPORTED_CURRENCIES: ResolvedCurrencyConfig[] = [
  { code: 'INR', symbol: '₹', locale: 'en-IN', label: 'Indian Rupee (₹)' },
  { code: 'USD', symbol: '$', locale: 'en-US', label: 'US Dollar ($)' },
  { code: 'EUR', symbol: '€', locale: 'de-DE', label: 'Euro (€)' },
  { code: 'GBP', symbol: '£', locale: 'en-GB', label: 'British Pound (£)' },
  { code: 'AED', symbol: 'د.إ', locale: 'en-AE', label: 'UAE Dirham (د.إ)' },
  { code: 'SGD', symbol: 'S$', locale: 'en-SG', label: 'Singapore Dollar (S$)' },
  { code: 'SAR', symbol: '﷼', locale: 'en-SA', label: 'Saudi Riyal (﷼)' },
  { code: 'AUD', symbol: 'A$', locale: 'en-AU', label: 'Australian Dollar (A$)' },
  { code: 'CAD', symbol: 'C$', locale: 'en-CA', label: 'Canadian Dollar (C$)' },
];

export const DEFAULT_CURRENCY: ResolvedCurrencyConfig = SUPPORTED_CURRENCIES[0];

const round2 = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;

/**
 * Resolves the authoritative currency configuration for a payslip.
 * Priority: explicit overrides -> orgSettings.payslipConfig -> orgSettings -> payroll snapshot -> INR default.
 * Keeping tenant orgSettings ahead of stale defaults ensures multi-currency tenants render the exact same symbol
 * in both Manager PayrollScreen and Worker MagicLinkPortal.
 */
export function resolvePayslipCurrency(options: {
  payroll?: MonthlyPayroll | null;
  orgSettings?: OrgSettings | null;
  currencySymbol?: string;
  currencyCode?: string;
  currencyLocale?: string;
}): ResolvedCurrencyConfig {
  const { payroll, orgSettings, currencySymbol, currencyCode, currencyLocale } = options;

  const explicitCode =
    currencyCode ||
    orgSettings?.payslipConfig?.currencyCode ||
    orgSettings?.currencyCode ||
    payroll?.currencyCode;

  const explicitSymbol =
    currencySymbol ||
    orgSettings?.payslipConfig?.currencySymbol ||
    orgSettings?.currencySymbol ||
    payroll?.currencySymbol;

  const explicitLocale =
    currencyLocale ||
    orgSettings?.payslipConfig?.currencyLocale ||
    orgSettings?.currencyLocale ||
    payroll?.currencyLocale;

  const matchedByCode = explicitCode
    ? SUPPORTED_CURRENCIES.find((c) => c.code.toUpperCase() === explicitCode.toUpperCase())
    : undefined;

  const matchedBySymbol =
    !matchedByCode && explicitSymbol
      ? SUPPORTED_CURRENCIES.find((c) => c.symbol === explicitSymbol)
      : undefined;

  const base = matchedByCode || matchedBySymbol || DEFAULT_CURRENCY;

  return {
    code: explicitCode || base.code,
    symbol: explicitSymbol || base.symbol,
    locale: explicitLocale || base.locale,
    label: base.label,
  };
}

/**
 * Formats a numeric value using the tenant's locale without a currency prefix.
 */
export function formatPayslipNumber(
  amount: number,
  currency: Pick<ResolvedCurrencyConfig, 'locale'> = DEFAULT_CURRENCY,
  fractionDigits = 2
): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  try {
    return safe.toLocaleString(currency.locale || 'en-IN', {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
  } catch {
    return safe.toFixed(fractionDigits);
  }
}

/**
 * Formats a monetary value with the tenant's currency symbol, cleanly handling negative signs
 * (e.g., "-$1,250.00" or "₹18,500.00").
 */
export function formatSignedPayslipAmount(
  amount: number,
  currency: Pick<ResolvedCurrencyConfig, 'symbol' | 'locale'> = DEFAULT_CURRENCY,
  fractionDigits = 2
): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const absFormatted = formatPayslipNumber(Math.abs(safe), currency, fractionDigits);
  return safe < 0 ? `-${currency.symbol}${absFormatted}` : `${currency.symbol}${absFormatted}`;
}

/**
 * Extracts only the last 4 digits of a worker's bank account number for safe payslip display.
 */
export function extractBankAccountLast4(
  accountNumber?: string | null,
  fallbackLast4?: string | null
): string | null {
  const candidate = (accountNumber || fallbackLast4 || '').replace(/\s+/g, '').trim();
  if (!candidate) return null;
  const digitsOnly = candidate.replace(/[^0-9A-Za-z]/g, '');
  if (digitsOnly.length === 0) return null;
  return digitsOnly.slice(-4);
}

/**
 * Formats a masked bank account string (e.g. "HDFC Bank · •••• 4821" or "•••• 4821").
 */
export function formatMaskedBankAccount(options: {
  payroll?: MonthlyPayroll | null;
  worker?: Partial<Worker> | null;
}): string {
  const { payroll, worker } = options;
  const last4 = extractBankAccountLast4(
    worker?.bankDetails?.accountNumber,
    payroll?.workerBankAccountLast4
  );
  if (!last4) return 'Not Linked';
  const bankName = (payroll?.workerBankName || worker?.bankDetails?.bankName || '').trim();
  return bankName ? `${bankName} · •••• ${last4}` : `•••• ${last4}`;
}

export interface CanonicalPayslipLineItem {
  id: string;
  description: string;
  amount: number;
  note?: string;
  isCustom?: boolean;
}

/**
 * Builds the canonical, deduplicated list of deduction line items for a MonthlyPayroll record.
 * Guarantees that Manager's PayrollScreen and Worker's MagicLinkPortal display the EXACT same
 * deduction line items (PF, ESI, PT, LWF, TDS, Advances, Loan Recovery, Canteen, and Custom Columns).
 */
export function buildCanonicalDeductionItems(data: MonthlyPayroll): CanonicalPayslipLineItem[] {
  const items: CanonicalPayslipLineItem[] = [];
  const rawDetails = Array.isArray(data.deductions?.details) ? data.deductions.details : [];

  if (rawDetails.length > 0) {
    rawDetails.forEach((d, idx) => {
      if (!d || typeof d.amount !== 'number' || !Number.isFinite(d.amount)) return;
      items.push({
        id: `ded_${idx}_${d.description}`,
        description: d.description,
        amount: round2(d.amount),
      });
    });
  } else {
    // Fallback synthesis for legacy records where deductions.details was not populated
    if ((data.deductions?.advances || 0) > 0) {
      items.push({
        id: 'ded_advances',
        description: 'Advances (Kharchi) Recovered',
        amount: round2(data.deductions.advances),
      });
    }
    if ((data.deductions?.loanRecovery || 0) > 0) {
      items.push({
        id: 'ded_loan_recovery',
        description: 'Loan Recovery',
        amount: round2(data.deductions.loanRecovery || 0),
      });
    }
    if (data.statutory) {
      if ((data.statutory.employeePf || 0) > 0) {
        items.push({
          id: 'ded_pf',
          description: `Provident Fund (EPF 12%${data.statutory.isPfCapped ? ' Capped' : ''})`,
          amount: round2(data.statutory.employeePf),
        });
      }
      if ((data.statutory.employeeEsi || 0) > 0) {
        items.push({
          id: 'ded_esi',
          description: 'Employee State Insurance (ESI 0.75%)',
          amount: round2(data.statutory.employeeEsi),
        });
      }
      if ((data.statutory.professionalTax || 0) > 0) {
        items.push({
          id: 'ded_pt',
          description: `Professional Tax (${data.statutory.state})`,
          amount: round2(data.statutory.professionalTax),
        });
      }
      if ((data.statutory.employeeLwf || 0) > 0) {
        items.push({
          id: 'ded_lwf',
          description: `Labour Welfare Fund (LWF · ${data.statutory.state})`,
          amount: round2(data.statutory.employeeLwf),
        });
      }
      if ((data.statutory.tds || 0) > 0) {
        items.push({
          id: 'ded_tds',
          description: `TDS Income Tax (${data.statutory.taxRegime} Regime)`,
          amount: round2(data.statutory.tds),
        });
      }
    }
    if ((data.deductions?.canteen || 0) > 0) {
      items.push({
        id: 'ded_canteen',
        description: 'Canteen Deduction',
        amount: round2(data.deductions.canteen),
      });
    }
    if ((data.deductions?.processingFee || 0) > 0) {
      items.push({
        id: 'ded_fee',
        description: 'Processing Fee',
        amount: round2(data.deductions.processingFee),
      });
    }
  }

  // Include manager-added custom deduction columns (ensuring no duplicate if already mirrored in details)
  const customDeductions = (data.customColumns || []).filter((c) => c.type === 'DEDUCTION');
  for (const col of customDeductions) {
    const normalizedLabel = col.label.trim().toLowerCase();
    const alreadyPresent = items.some(
      (it) =>
        it.description.trim().toLowerCase() === normalizedLabel &&
        Math.abs(it.amount - round2(col.amount)) < 0.01
    );
    if (!alreadyPresent) {
      items.push({
        id: `custom_ded_${col.id}`,
        description: col.label.trim(),
        amount: round2(col.amount),
        note: col.note,
        isCustom: true,
      });
    }
  }

  return items;
}

/**
 * Returns manager-added custom earning columns for a MonthlyPayroll record.
 */
export function getCustomEarningColumns(data: MonthlyPayroll): PayslipCustomColumn[] {
  return (data.customColumns || []).filter((c) => c.type === 'EARNING' && Number.isFinite(c.amount));
}

/**
 * Applies an updated list of manager custom columns onto a MonthlyPayroll record,
 * recalculating gross earnings, total deductions, salary net pay, and net payable cleanly
 * without losing base values.
 */
export function applyCustomColumnsToPayroll(
  payroll: MonthlyPayroll,
  nextCustomColumns: PayslipCustomColumn[]
): MonthlyPayroll {
  const prevCustom = payroll.customColumns || [];
  const prevCustomEarnings = round2(
    prevCustom.filter((c) => c.type === 'EARNING').reduce((sum, c) => sum + (c.amount || 0), 0)
  );
  const prevCustomDeductions = round2(
    prevCustom.filter((c) => c.type === 'DEDUCTION').reduce((sum, c) => sum + (c.amount || 0), 0)
  );

  const sanitizedNext: PayslipCustomColumn[] = nextCustomColumns
    .map((c) => ({
      ...c,
      label: c.label.trim(),
      amount: round2(Math.max(0, Number(c.amount) || 0)),
    }))
    .filter((c) => c.label.length > 0 && c.amount > 0);

  const nextCustomEarnings = round2(
    sanitizedNext.filter((c) => c.type === 'EARNING').reduce((sum, c) => sum + c.amount, 0)
  );
  const nextCustomDeductions = round2(
    sanitizedNext.filter((c) => c.type === 'DEDUCTION').reduce((sum, c) => sum + c.amount, 0)
  );

  const baseGross = round2((payroll.earnings?.gross || 0) - prevCustomEarnings);
  const nextGross = round2(Math.max(0, baseGross + nextCustomEarnings));

  const baseDeductionsTotal = round2((payroll.deductions?.total || 0) - prevCustomDeductions);
  const nextDeductionsTotal = round2(Math.max(0, baseDeductionsTotal + nextCustomDeductions));

  const reimbursements = round2(payroll.expenseReimbursements || 0);
  const gratuity = round2(payroll.gratuitySettlement || 0);

  const rawSalaryNetPay = round2(nextGross - nextDeductionsTotal);
  const hasReimbursements = reimbursements > 0 || (payroll.taxableExpenseAdditions || 0) > 0;
  const nextSalaryNetPay =
    hasReimbursements || rawSalaryNetPay < 0 ? rawSalaryNetPay : rawSalaryNetPay;
  const nextNetPayable = round2(nextSalaryNetPay + reimbursements + gratuity);

  const nextIsNegative = nextNetPayable < 0;
  const nextExpenseExceedsSalary =
    reimbursements > 0 && reimbursements > Math.max(0, nextSalaryNetPay);

  const nextEmployerCtc = payroll.statutory
    ? round2(nextGross + (payroll.statutory.totalEmployerStatutory || 0))
    : payroll.employerCostToCompany;

  return {
    ...payroll,
    customColumns: sanitizedNext,
    earnings: {
      ...payroll.earnings,
      gross: nextGross,
    },
    deductions: {
      ...payroll.deductions,
      total: nextDeductionsTotal,
    },
    salaryNetPay: nextSalaryNetPay,
    netPayable: nextNetPayable,
    isNegativeNetPayout: nextIsNegative || undefined,
    expenseExceedsSalary: nextExpenseExceedsSalary || undefined,
    employerCostToCompany: nextEmployerCtc,
  };
}
