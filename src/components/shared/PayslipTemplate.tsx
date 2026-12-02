// src/components/shared/PayslipTemplate.tsx
import React, { useMemo, useState } from 'react';
import {
  X,
  Printer,
  Share2,
  Download,
  FileText,
  RefreshCw,
  Plus,
  Trash2,
  Edit3,
  AlertCircle,
  ShieldCheck,
  Building2,
  Landmark,
  CreditCard,
  Loader2,
  Lock,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { toPng } from 'html-to-image';
import jsPDF from 'jspdf';
import {
  MonthlyPayroll,
  OrgSettings,
  PayslipCustomColumn,
  Worker,
} from '../../types/index';
import { useToast } from '../../contexts/ToastContext';
import {
  applyCustomColumnsToPayroll,
  buildCanonicalDeductionItems,
  formatMaskedBankAccount,
  formatPayslipNumber,
  formatSignedPayslipAmount,
  getCustomEarningColumns,
  resolvePayslipCurrency,
} from '../../utils/payslipFormatting';

export interface PayslipTemplateProps {
  data: MonthlyPayroll | null | undefined;
  companyName: string;
  companyLogoUrl?: string;
  brandPrimaryColor?: string;
  siteAddress?: string;
  worker?: Partial<Worker> | null;
  orgSettings?: OrgSettings | null;
  currencySymbol?: string;
  currencyCode?: string;
  currencyLocale?: string;
  /**
   * When true (Worker Magic Link Portal), hides all edit controls and enforces
   * worker PDF download restrictions.
   */
  readOnly?: boolean;
  /**
   * Explicitly disables Download PDF / Print / Share controls when true.
   * When readOnly is true, also automatically respects orgSettings.payslipConfig.restrictWorkerPdfDownload.
   */
  restrictPdfDownload?: boolean;
  /** Render inside a modal backdrop (Manager PayrollScreen) or inline card (Worker MagicLinkPortal). */
  variant?: 'inline' | 'modal';
  /** Manager-only callback when custom columns (e.g., Loan Recovery, Bonus) are added or removed. */
  onUpdatePayroll?: (updated: MonthlyPayroll) => Promise<void> | void;
  /** Manager-only callback to open salary/wage structure editor. */
  onEditWorkerWage?: () => void;
  /** Close handler (used for modal variant). */
  onClose?: () => void;
  /** Optional refresh callback shown on the empty state. */
  onRetry?: () => void;
  /** Optional pre-flight guard before download/print (e.g., live MagicLink token check). Return false to cancel. */
  onBeforeDownloadOrPrint?: () => Promise<boolean> | boolean;
  /** Displays the PROVISIONAL draft watermark and warning banner. */
  isProvisional?: boolean;
  /** Optional target month (YYYY-MM) displayed in the empty state if payroll has not been run yet. */
  targetMonth?: string;
  /** Unique DOM id used for PDF capture and print targeting. */
  contentId?: string;
}

const CUSTOM_COLUMN_PRESETS: Array<{ label: string; type: 'EARNING' | 'DEDUCTION' }> = [
  { label: 'Loan Recovery', type: 'DEDUCTION' },
  { label: 'Uniform Recovery', type: 'DEDUCTION' },
  { label: 'Canteen Deduction', type: 'DEDUCTION' },
  { label: 'Shift Incentive', type: 'EARNING' },
  { label: 'Attendance Bonus', type: 'EARNING' },
];

function formatMonthLong(monthIso?: string): string {
  if (!monthIso) return '';
  const parts = monthIso.split('-');
  if (parts.length < 2) return monthIso;
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  if (Number.isNaN(year) || Number.isNaN(month)) return monthIso;
  const date = new Date(year, month - 1, 1);
  return date.toLocaleString('default', { month: 'long', year: 'numeric' });
}

export const PayslipTemplate: React.FC<PayslipTemplateProps> = ({
  data,
  companyName,
  companyLogoUrl,
  brandPrimaryColor = '#2563eb',
  siteAddress,
  worker,
  orgSettings,
  currencySymbol,
  currencyCode,
  currencyLocale,
  readOnly = false,
  restrictPdfDownload,
  variant = 'inline',
  onUpdatePayroll,
  onEditWorkerWage,
  onClose,
  onRetry,
  onBeforeDownloadOrPrint,
  isProvisional = false,
  targetMonth,
  contentId = 'payslip-content',
}) => {
  const { toast } = useToast();
  const [isProcessing, setIsProcessing] = useState(false);

  // Manager-only custom column form state (never rendered when readOnly === true)
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customLabel, setCustomLabel] = useState('');
  const [customType, setCustomType] = useState<'EARNING' | 'DEDUCTION'>('DEDUCTION');
  const [customAmount, setCustomAmount] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [savingCustom, setSavingCustom] = useState(false);

  const effectiveRestrictPdf = Boolean(
    restrictPdfDownload ??
      (readOnly && orgSettings?.payslipConfig?.restrictWorkerPdfDownload)
  );

  const currency = useMemo(
    () =>
      resolvePayslipCurrency({
        payroll: data,
        orgSettings,
        currencySymbol,
        currencyCode,
        currencyLocale,
      }),
    [data, orgSettings, currencySymbol, currencyCode, currencyLocale]
  );

  const formattedMonth = useMemo(() => formatMonthLong(data?.month), [data?.month]);
  const formattedTargetMonth = useMemo(() => formatMonthLong(targetMonth), [targetMonth]);

  const resolvedCompanyName = (companyName || 'WorkForce Pro').trim();
  const resolvedWorkerName = data?.workerName || worker?.name || 'Employee';
  const resolvedWorkerId = data?.workerId || worker?.id || '—';
  const resolvedDesignation = data?.workerDesignation || worker?.designation || 'Worker';
  const resolvedDepartment = data?.workerDepartment || worker?.department || 'General';
  const resolvedUan = (data?.workerUan || worker?.uan || '').trim() || 'Not Provided';
  const resolvedMaskedBank = useMemo(
    () => formatMaskedBankAccount({ payroll: data, worker }),
    [data, worker]
  );

  const canonicalDeductions = useMemo(
    () => (data ? buildCanonicalDeductionItems(data) : []),
    [data]
  );
  const customEarnings = useMemo(
    () => (data ? getCustomEarningColumns(data) : []),
    [data]
  );

  // Generates a formal A4 PDF capturing 100% of the rendered payslip without clipping
  const getPayslipPDF = async (): Promise<string | null> => {
    const element = document.getElementById(contentId);
    if (!element) return null;

    let offscreenHost: HTMLDivElement | null = null;
    try {
      const TARGET_WIDTH_PX = 794;
      const PIXEL_RATIO = 2;

      // Mount an isolated off-screen clone at exact A4-proportional width so modal width,
      // scrollbars, or viewport constraints never clip the right or bottom edges.
      offscreenHost = document.createElement('div');
      offscreenHost.style.position = 'fixed';
      offscreenHost.style.left = '-100000px';
      offscreenHost.style.top = '0';
      offscreenHost.style.width = `${TARGET_WIDTH_PX}px`;
      offscreenHost.style.backgroundColor = '#ffffff';
      offscreenHost.style.pointerEvents = 'none';
      offscreenHost.style.zIndex = '-1';
      offscreenHost.style.overflow = 'visible';

      const clone = element.cloneNode(true) as HTMLElement;
      clone.removeAttribute('id');
      // Strip non-export UI (custom column editor, delete buttons, etc.) before measuring height
      clone.querySelectorAll('[data-no-export="true"]').forEach((node) => node.remove());
      // Ensure A4 PDF always uses the full multi-column desktop layout even when exported from a narrow mobile viewport
      clone.querySelectorAll<HTMLElement>('[data-pdf-cols="3"]').forEach((el) => {
        el.style.gridTemplateColumns = 'repeat(3, minmax(0, 1fr))';
      });
      clone.querySelectorAll<HTMLElement>('[data-pdf-cols="4"]').forEach((el) => {
        el.style.gridTemplateColumns = 'repeat(4, minmax(0, 1fr))';
      });
      clone.querySelectorAll<HTMLElement>('[data-pdf-tile="true"]').forEach((el) => {
        el.style.display = 'block';
      });

      clone.style.width = `${TARGET_WIDTH_PX}px`;
      clone.style.minWidth = `${TARGET_WIDTH_PX}px`;
      clone.style.maxWidth = `${TARGET_WIDTH_PX}px`;
      clone.style.height = 'auto';
      clone.style.maxHeight = 'none';
      clone.style.overflowX = 'hidden';
      clone.style.overflowY = 'visible';
      clone.style.margin = '0';
      clone.style.boxSizing = 'border-box';
      clone.style.backgroundColor = '#ffffff';

      offscreenHost.appendChild(clone);
      document.body.appendChild(offscreenHost);

      // Wait for web fonts & images inside the clone to settle before measuring
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready.catch(() => undefined);
      }
      const imgs = Array.from(clone.querySelectorAll('img'));
      if (imgs.length > 0) {
        await Promise.race([
          Promise.all(
            imgs.map(
              (im) =>
                im.complete
                  ? Promise.resolve()
                  : new Promise<void>((res) => {
                      im.onload = () => res();
                      im.onerror = () => res();
                    })
            )
          ),
          new Promise<void>((res) => setTimeout(res, 1500)),
        ]);
      }

      await new Promise<void>((res) =>
        requestAnimationFrame(() => requestAnimationFrame(() => res()))
      );

      const captureWidth = TARGET_WIDTH_PX;
      const captureHeight = Math.max(1, Math.ceil(clone.scrollHeight));

      const toPngOptions = {
        quality: 1.0,
        pixelRatio: PIXEL_RATIO,
        width: captureWidth,
        height: captureHeight,
        canvasWidth: captureWidth * PIXEL_RATIO,
        canvasHeight: captureHeight * PIXEL_RATIO,
        backgroundColor: '#ffffff',
        style: {
          width: `${captureWidth}px`,
          height: `${captureHeight}px`,
          margin: '0',
          boxSizing: 'border-box',
        },
      };

      let dataUrl: string;
      try {
        dataUrl = await toPng(clone, toPngOptions);
      } catch (captureErr) {
        // Fallback if an external company logo URL blocks CORS canvas export
        console.warn('Retrying payslip PDF capture with image placeholder fallback:', captureErr);
        dataUrl = await toPng(clone, {
          ...toPngOptions,
          filter: (node) => !(node instanceof HTMLImageElement),
        });
      }

      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = (err) => reject(err);
        img.src = dataUrl;
      });

      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'pt',
        format: 'a4',
      });

      const pageWidth = pdf.internal.pageSize.getWidth(); // 595.28pt
      const pageHeight = pdf.internal.pageSize.getHeight(); // 841.89pt
      const marginX = 20;
      const marginY = 20;
      const usableWidth = pageWidth - marginX * 2;
      const usableHeight = pageHeight - marginY * 2;

      const naturalHeightPt = (img.height * usableWidth) / img.width;

      if (naturalHeightPt <= usableHeight) {
        // Fits naturally on a single A4 page at full width
        pdf.addImage(dataUrl, 'PNG', marginX, marginY, usableWidth, naturalHeightPt, undefined, 'FAST');
      } else if (naturalHeightPt <= usableHeight * 1.45) {
        // Standard payslip slightly taller than 1 page: scale proportionally so all sections
        // (including Employer CTC, Net Payout & Footer) stay complete on 1 clean A4 page
        const scale = usableHeight / naturalHeightPt;
        const renderWidth = usableWidth * scale;
        const renderHeight = usableHeight;
        const offsetX = (pageWidth - renderWidth) / 2;
        pdf.addImage(dataUrl, 'PNG', offsetX, marginY, renderWidth, renderHeight, undefined, 'FAST');
      } else {
        // Very long payslip (many custom items/reimbursements/FnF): cleanly paginate across A4 pages
        const pxPerPt = img.width / usableWidth;
        const pageSliceHeightPx = Math.max(1, Math.floor(usableHeight * pxPerPt));

        let yPx = 0;
        let pageIndex = 0;
        while (yPx < img.height) {
          const sliceHeightPx = Math.min(pageSliceHeightPx, img.height - yPx);
          const sliceCanvas = document.createElement('canvas');
          sliceCanvas.width = img.width;
          sliceCanvas.height = sliceHeightPx;
          const ctx = sliceCanvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
            ctx.drawImage(
              img,
              0,
              yPx,
              img.width,
              sliceHeightPx,
              0,
              0,
              img.width,
              sliceHeightPx
            );
          }

          if (pageIndex > 0) {
            pdf.addPage();
          }
          const sliceHeightPt = sliceHeightPx / pxPerPt;
          pdf.addImage(
            sliceCanvas.toDataURL('image/png'),
            'PNG',
            marginX,
            marginY,
            usableWidth,
            sliceHeightPt,
            undefined,
            'FAST'
          );

          yPx += sliceHeightPx;
          pageIndex += 1;
        }
      }

      return pdf.output('datauristring').split(',')[1];
    } catch (error) {
      console.error('Failed to generate PDF:', error);
      return null;
    } finally {
      if (offscreenHost && offscreenHost.parentNode) {
        offscreenHost.parentNode.removeChild(offscreenHost);
      }
    }
  };

  const runPreFlightGuard = async (): Promise<boolean> => {
    if (!onBeforeDownloadOrPrint) return true;
    try {
      const allowed = await onBeforeDownloadOrPrint();
      return Boolean(allowed);
    } catch {
      return false;
    }
  };

  const handleDownload = async () => {
    if (effectiveRestrictPdf || isProcessing || !data) return;
    setIsProcessing(true);
    try {
      const ok = await runPreFlightGuard();
      if (!ok) return;

      const pdfBase64 = await getPayslipPDF();
      if (!pdfBase64) throw new Error('Failed to generate PDF');

      const fileName = `Payslip_${resolvedWorkerName.replace(/\s+/g, '_')}_${data.month}.pdf`;

      if (Capacitor.isNativePlatform()) {
        await Filesystem.writeFile({
          path: fileName,
          data: pdfBase64,
          directory: Directory.Documents,
        });
        toast.success('Payslip PDF saved to Documents folder.');
      } else {
        const link = document.createElement('a');
        link.download = fileName;
        link.href = `data:application/pdf;base64,${pdfBase64}`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    } catch (error) {
      console.error('Error downloading payslip:', error);
      toast.error('Failed to download the payslip. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleShare = async () => {
    if (effectiveRestrictPdf || isProcessing || !data) return;
    setIsProcessing(true);
    try {
      const ok = await runPreFlightGuard();
      if (!ok) return;

      const pdfBase64 = await getPayslipPDF();
      if (!pdfBase64) throw new Error('Failed to generate PDF');

      const fileName = `Payslip_${resolvedWorkerName.replace(/\s+/g, '_')}_${data.month}.pdf`;

      if (Capacitor.isNativePlatform()) {
        const savedFile = await Filesystem.writeFile({
          path: fileName,
          data: pdfBase64,
          directory: Directory.Cache,
        });
        await Share.share({
          title: `Payslip - ${resolvedWorkerName}`,
          text: `Here is the payslip for ${resolvedWorkerName} for ${formattedMonth}.`,
          url: savedFile.uri,
          dialogTitle: 'Share Payslip',
        });
      } else {
        const byteCharacters = atob(pdfBase64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const blob = new Blob([new Uint8Array(byteNumbers)], { type: 'application/pdf' });
        const file = new File([blob], fileName, { type: 'application/pdf' });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: `Payslip - ${resolvedWorkerName}`,
            text: `Here is the payslip for ${resolvedWorkerName} for ${formattedMonth}.`,
          });
        } else {
          toast.info('Browser file sharing unsupported — please use Download PDF instead.');
        }
      }
    } catch (error) {
      console.error('Error sharing payslip:', error);
      toast.error('Failed to share the payslip. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePrint = async () => {
    if (effectiveRestrictPdf || isProcessing || !data) return;
    const ok = await runPreFlightGuard();
    if (!ok) return;

    if (!Capacitor.isNativePlatform()) {
      window.print();
    } else {
      toast.info("Preparing PDF — choose 'Print' from the share sheet.");
      await handleShare();
    }
  };

  const handleAddCustomColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || !data || !onUpdatePayroll) return;
    const cleanLabel = customLabel.trim();
    const numericAmount = parseFloat(customAmount);
    if (!cleanLabel) {
      toast.error('Enter a line item label (e.g., Loan Recovery).');
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      toast.error('Enter a valid positive amount.');
      return;
    }

    setSavingCustom(true);
    try {
      const nextCol: PayslipCustomColumn = {
        id: `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: cleanLabel,
        type: customType,
        amount: Math.round(numericAmount * 100) / 100,
        note: customNote.trim() || undefined,
      };
      const updated = applyCustomColumnsToPayroll(data, [
        ...(data.customColumns || []),
        nextCol,
      ]);
      await onUpdatePayroll(updated);
      setCustomLabel('');
      setCustomAmount('');
      setCustomNote('');
      setShowCustomForm(false);
      toast.success(`Added "${cleanLabel}" to payslip.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not update payslip custom item.');
    } finally {
      setSavingCustom(false);
    }
  };

  const handleRemoveCustomColumn = async (colId: string) => {
    if (readOnly || !data || !onUpdatePayroll) return;
    setSavingCustom(true);
    try {
      const remaining = (data.customColumns || []).filter((c) => c.id !== colId);
      const updated = applyCustomColumnsToPayroll(data, remaining);
      await onUpdatePayroll(updated);
      toast.success('Removed custom line item from payslip.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not remove custom item.');
    } finally {
      setSavingCustom(false);
    }
  };

  // Edge Case: Payslip not generated yet
  if (!data) {
    const emptyBody = (
      <div className="bg-white rounded-3xl p-8 sm:p-10 shadow-sm border border-slate-200 text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
          <FileText size={22} />
        </div>
        <h3 className="text-base font-bold text-slate-900">Payslip not available yet.</h3>
        <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
          {formattedTargetMonth
            ? `Payroll for ${formattedTargetMonth} has not been finalized by your manager yet. Once payroll is run, your payslip will appear here automatically.`
            : 'Your manager has not run payroll for this pay period yet. Once payroll is finalized, your payslip will appear here automatically.'}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
          >
            <RefreshCw size={13} />
            <span>Check Again</span>
          </button>
        )}
      </div>
    );

    if (variant === 'modal') {
      return (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden my-auto">
            <div className="bg-slate-900 text-white p-3 flex justify-between items-center">
              <h3 className="font-bold text-sm">Payslip Preview</h3>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="p-2 hover:bg-red-600 bg-slate-700 rounded-full cursor-pointer"
                  title="Close"
                >
                  <X size={18} />
                </button>
              )}
            </div>
            <div className="p-4">{emptyBody}</div>
          </div>
        </div>
      );
    }

    return emptyBody;
  }

  const fmtAmt = (val: number, digits = 2) => formatSignedPayslipAmount(val, currency, digits);
  const fmtNum = (val: number, digits = 2) => formatPayslipNumber(val, currency, digits);
  const fmtWhole = (val: number) => `${currency.symbol}${formatPayslipNumber(val, currency, 0)}`;

  const taxableExpenseAdd = data.taxableExpenseAdditions || 0;
  const taxableExpenseItems = data.taxableExpenseItems || [];
  const baseAllowances = Math.max(
    0,
    Math.round(
      ((data.earnings?.allowances?.travel || 0) +
        (data.earnings?.allowances?.food || 0) +
        (data.earnings?.allowances?.other || 0) -
        taxableExpenseAdd) *
        100
    ) / 100
  );
  const hasReimbOrTaxable = (data.expenseReimbursements || 0) > 0 || taxableExpenseAdd > 0;

  const notionalAdd =
    data.statutory?.notionalWageAddition ??
    data.notionalWageAddition ??
    data.wageComplianceAudit?.notionalWageAddition ??
    0;

  const totalReimbursements = data.expenseReimbursements || 0;
  const gratuityAmt = data.gratuitySettlement || 0;
  const totalSalaryNet =
    typeof data.salaryNetPay === 'number'
      ? data.salaryNetPay
      : Math.round((data.netPayable - totalReimbursements - gratuityAmt) * 100) / 100;
  const isNegative = Boolean(data.isNegativeNetPayout || data.netPayable < 0);
  const expenseExceedsSalary = Boolean(
    data.expenseExceedsSalary ||
      (totalReimbursements > 0 && totalReimbursements > Math.max(0, totalSalaryNet))
  );

  const att = data.attendanceSummary || {
    totalDays: 0,
    presentDays: 0,
    absentDays: 0,
    halfDays: 0,
    weeklyOffs: 0,
    publicHolidays: 0,
    holidayWorkedDays: 0,
    payableDays: 0,
    totalRegularHours: 0,
    totalOvertimeHours: 0,
    paidLeaves: 0,
    unpaidLeaves: 0,
  };

  const payslipDocument = (
    <div
      className="bg-white relative overflow-hidden"
      id={contentId}
    >
      {/* PROVISIONAL WATERMARK (when draft / pending supervisor review) */}
      {isProvisional && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center z-10 select-none overflow-hidden"
          >
            <div className="transform -rotate-25 border-8 border-dashed border-rose-500/25 text-rose-500/20 font-black text-5xl sm:text-7xl tracking-widest px-8 py-3 rounded-3xl uppercase">
              PROVISIONAL
            </div>
          </div>
          <div
            data-no-export="true"
            className="mx-5 sm:mx-8 mt-5 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2.5 text-xs print:hidden"
          >
            <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-bold text-amber-800">
                PROVISIONAL PAYSLIP — PENDING SUPERVISOR REVIEW
              </h4>
              <p className="text-[11px] text-amber-700 mt-0.5">
                This statement is currently marked as draft while final month-end attendance audits are being processed. Values may update upon final managerial signoff.
              </p>
            </div>
          </div>
        </>
      )}

      <div className="p-5 sm:p-8 print:p-0 bg-white">
        {/* BRANDED COMPANY HEADER — Identical in Manager & Worker views */}
        <div className="border-b-2 border-slate-900 pb-4 mb-6">
          <div className="flex flex-col sm:flex-row items-center sm:items-start justify-between gap-3">
            <div className="flex items-center gap-3 text-center sm:text-left min-w-0 flex-1">
              {companyLogoUrl ? (
                <div className="w-12 h-12 rounded-xl border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0 p-1">
                  <img
                    src={companyLogoUrl}
                    alt={`${resolvedCompanyName} Logo`}
                    className="max-w-full max-h-full object-contain"
                  />
                </div>
              ) : (
                <div
                  className="w-12 h-12 rounded-xl flex items-center justify-center text-white font-black text-lg shrink-0 shadow-xs"
                  style={{ backgroundColor: brandPrimaryColor }}
                  aria-hidden="true"
                >
                  {resolvedCompanyName.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-extrabold uppercase tracking-wider text-slate-900 leading-tight break-words">
                  {resolvedCompanyName}
                </h1>
                {siteAddress && (
                  <p className="text-xs text-slate-500 mt-0.5 flex items-start justify-center sm:justify-start gap-1">
                    <Building2 size={11} className="shrink-0 text-slate-400 mt-0.5" />
                    <span className="break-words">{siteAddress}</span>
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold uppercase tracking-wider border whitespace-nowrap ${
                  data.status === 'PAID'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : data.status === 'LOCKED'
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {data.status}
              </span>
              {currency.code !== 'INR' && (
                <span className="px-2 py-1 rounded-lg font-mono text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                  {currency.code} ({currency.symbol})
                </span>
              )}
            </div>
          </div>

          <h2 className="text-sm sm:text-base font-bold mt-4 bg-slate-100 py-1.5 px-3 rounded-lg text-center uppercase tracking-wide text-slate-900">
            {data.fnfSummary?.isFnF
              ? `FULL & FINAL SETTLEMENT PAYSLIP — ${formattedMonth}`
              : `PAYSLIP — ${formattedMonth}`}
          </h2>

          {data.fnfSummary?.isFnF && (
            <p className="text-xs text-slate-600 mt-1.5 text-center font-mono">
              Exit Date: {data.fnfSummary.exitDate} · Reason:{' '}
              {data.fnfSummary.exitReason || 'RESIGNATION'}
              {data.fnfSummary.deathInService && data.fnfSummary.nomineeName
                ? ` · Payable to Nominee: ${data.fnfSummary.nomineeName} (${
                    data.fnfSummary.nomineeRelation || 'Nominee'
                  })`
                : ''}
            </p>
          )}
        </div>

        {/* WORKER IDENTITY, STATUTORY UAN & BANK LAST-4 GRID — Identical in Manager & Worker views */}
        <div
          data-pdf-cols="3"
          className={`grid ${
            variant === 'inline' ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3'
          } gap-3 text-sm mb-6 bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5`}
        >
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
              Employee Name
            </p>
            <p className="font-bold text-slate-900 mt-0.5">{resolvedWorkerName}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
              Employee ID
            </p>
            <p className="font-bold text-xs font-mono text-slate-900 mt-0.5 break-all">
              {resolvedWorkerId}
            </p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
              Designation
            </p>
            <p className="font-bold text-slate-900 mt-0.5">{resolvedDesignation}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
              Department
            </p>
            <p className="font-bold text-slate-900 mt-0.5">{resolvedDepartment}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 flex items-center gap-1">
              <Landmark size={11} className="text-slate-400 shrink-0" />
              <span>UAN</span>
            </p>
            <p className="font-bold text-xs font-mono tabular-nums text-slate-900 mt-0.5">
              {resolvedUan}
            </p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-500 flex items-center gap-1">
              <CreditCard size={11} className="text-slate-400 shrink-0" />
              <span>Bank Account</span>
            </p>
            <p className="font-bold text-xs font-mono tabular-nums text-slate-900 mt-0.5">
              {resolvedMaskedBank}
            </p>
          </div>
        </div>

        {/* ATTENDANCE SUMMARY */}
        <div className="mb-6">
          <h3 className="font-bold text-xs uppercase tracking-wider text-slate-500 mb-2 border-b border-slate-200 pb-1">
            Attendance Summary
          </h3>
          <div
            data-pdf-cols="4"
            className={`grid ${
              variant === 'inline' ? 'grid-cols-1 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-4'
            } gap-2 text-sm`}
          >
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Total Days</span>
              <span className="font-bold font-mono tabular-nums text-slate-900">
                {att.totalDays}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Payable Days</span>
              <span className="font-bold font-mono tabular-nums text-slate-900">
                {att.payableDays}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Present</span>
              <span className="font-bold font-mono tabular-nums text-emerald-700">
                {att.presentDays + att.halfDays * 0.5}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Absent</span>
              <span className="font-bold font-mono tabular-nums text-rose-700">
                {att.absentDays}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Paid Leaves</span>
              <span className="font-bold font-mono tabular-nums text-slate-900">
                {att.paidLeaves}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Unpaid Leaves</span>
              <span className="font-bold font-mono tabular-nums text-slate-900">
                {att.unpaidLeaves}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">Holidays &amp; W.Offs</span>
              <span className="font-bold font-mono tabular-nums text-slate-900">
                {att.publicHolidays + att.weeklyOffs + att.holidayWorkedDays}
              </span>
            </div>
            <div
              data-pdf-tile="true"
              className={`bg-slate-50 border border-slate-100 p-2.5 rounded-lg ${
                variant === 'inline' ? 'flex items-center justify-between sm:block' : ''
              }`}
            >
              <span className="block text-[11px] text-slate-500">OT Hours</span>
              <span className="font-bold font-mono tabular-nums text-blue-700">
                {att.totalOvertimeHours}
              </span>
            </div>
          </div>
        </div>

        {/* EARNINGS TABLE */}
        <div className="mb-6">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left py-2 text-slate-500 font-bold uppercase text-xs">
                  {hasReimbOrTaxable ? 'Earnings (Gross Taxable Salary)' : 'Earnings'}
                </th>
                <th className="text-right py-2 pl-4 text-slate-500 font-bold uppercase text-xs whitespace-nowrap">
                  Amount ({currency.symbol})
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-2 text-slate-800">Basic Wages</td>
                <td className="text-right py-2 pl-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {fmtNum(data.earnings?.basic ?? 0)}
                </td>
              </tr>
              <tr>
                <td className="py-2 text-slate-800">Overtime</td>
                <td className="text-right py-2 pl-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {fmtNum(data.earnings?.overtime ?? 0)}
                </td>
              </tr>
              <tr>
                <td className="py-2 text-slate-800">Allowances</td>
                <td className="text-right py-2 pl-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                  {fmtNum(baseAllowances)}
                </td>
              </tr>

              {/* Custom Earnings Columns added by Manager (visible identically to Worker) */}
              {customEarnings.map((col) => (
                <tr key={col.id} className="bg-blue-50/40">
                  <td className="py-2 pl-2 text-slate-900">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium">{col.label}</span>
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                        Custom
                      </span>
                    </div>
                    {col.note && (
                      <span className="block text-[11px] text-slate-500">{col.note}</span>
                    )}
                  </td>
                  <td className="text-right py-2 pr-2 font-mono tabular-nums font-semibold text-slate-900">
                    <div className="inline-flex items-center gap-2">
                      <span>{fmtNum(col.amount)}</span>
                      {!readOnly && onUpdatePayroll && (
                        <button
                          type="button"
                          data-no-export="true"
                          disabled={savingCustom}
                          onClick={() => handleRemoveCustomColumn(col.id)}
                          className="p-1 rounded hover:bg-rose-100 text-rose-600 print:hidden cursor-pointer"
                          title={`Remove ${col.label}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}

              {/* Taxable Expense Additions */}
              {taxableExpenseItems.length > 0 ? (
                taxableExpenseItems.map((item) => (
                  <tr key={item.claimId} className="bg-amber-50/60">
                    <td className="py-2 pl-2">
                      <span className="font-semibold text-amber-950">{item.description}</span>
                      <span className="block text-[10px] font-bold text-amber-700 uppercase">
                        Flagged Taxable by Finance · Included in Gross Taxable Salary
                      </span>
                    </td>
                    <td className="text-right py-2 pr-2 font-mono tabular-nums font-semibold text-amber-950">
                      {fmtNum(item.amount)}
                    </td>
                  </tr>
                ))
              ) : taxableExpenseAdd > 0 ? (
                <tr className="bg-amber-50/60">
                  <td className="py-2 pl-2">
                    <span className="font-semibold text-amber-950">
                      Taxable Expense Perquisite (Flagged by Finance)
                    </span>
                    <span className="block text-[10px] font-bold text-amber-700 uppercase">
                      Included in Gross Taxable Salary
                    </span>
                  </td>
                  <td className="text-right py-2 pr-2 font-mono tabular-nums font-semibold text-amber-950">
                    {fmtNum(taxableExpenseAdd)}
                  </td>
                </tr>
              ) : null}

              <tr className="bg-emerald-50 font-bold">
                <td className="py-2.5 pl-2 text-emerald-950">
                  {hasReimbOrTaxable ? 'GROSS TAXABLE SALARY' : 'GROSS EARNINGS'}
                </td>
                <td className="text-right py-2.5 pl-4 pr-2 font-mono tabular-nums text-emerald-950 whitespace-nowrap">
                  {fmtAmt(data.earnings?.gross ?? 0)}
                </td>
              </tr>

              {notionalAdd > 0 && (
                <tr className="bg-amber-50/90 border-t border-amber-200">
                  <td className="py-2 pl-2 text-amber-950 font-semibold">
                    Notional Wage Addition (50% Rule Excess Allowance Add-Back)
                    <span className="block text-[10px] font-normal text-amber-800">
                      Non-cash statutory base adjustment added to PF/ESI qualifying wages (Labour Codes eff. 21 Nov 2025)
                    </span>
                  </td>
                  <td className="text-right py-2 pr-2 font-mono tabular-nums font-bold text-amber-950">
                    +{fmtNum(notionalAdd)}*
                  </td>
                </tr>
              )}

              {(data.gratuitySettlement || data.fnfSummary?.gratuityPayable || 0) > 0 && (
                <tr className="bg-emerald-50/80 border-t border-emerald-200">
                  <td className="py-2 pl-2 text-emerald-950 font-semibold">
                    Gratuity Settlement (Full &amp; Final · Exempt under Sec 10(10))
                    <span className="block text-[10px] font-normal text-emerald-800 font-mono">
                      (Last Basic+DA {fmtWhole(data.fnfSummary?.lastDrawnBasicPlusDa || 0)} × 15/26 ×{' '}
                      {data.fnfSummary?.roundedYears || 0} yrs)
                      {data.fnfSummary?.ceilingApplied
                        ? ` · ${fmtWhole(2000000)} Statutory Ceiling Applied`
                        : ''}
                    </span>
                  </td>
                  <td className="text-right py-2 pr-2 font-mono tabular-nums font-bold text-emerald-950">
                    +{fmtNum(data.gratuitySettlement ?? data.fnfSummary?.gratuityPayable ?? 0)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {notionalAdd > 0 && (() => {
            const origBase =
              data.statutory?.originalWageBase ??
              data.wageComplianceAudit?.originalWageBase ??
              data.earnings.basic;
            const compBase =
              data.statutory?.compliantWageBase ??
              data.wageComplianceAudit?.recalculatedWageBase ??
              origBase + notionalAdd;
            const origPfBase =
              data.statutory?.originalPfWageBase ??
              data.wageComplianceAudit?.originalPfWageBase ??
              origBase;
            const recPfBase =
              data.statutory?.pfWageBase ??
              data.wageComplianceAudit?.recalculatedPfWageBase ??
              compBase;
            return (
              <div className="mt-2.5 p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-950 space-y-1">
                <div className="font-bold flex flex-wrap justify-between gap-2">
                  <span>*Statutory Wage Recalculation (Why PF/ESI Increased):</span>
                  <span className="font-mono">
                    Orig Base {fmtWhole(origBase)} + Notional {fmtWhole(notionalAdd)} = Compliant Base{' '}
                    {fmtWhole(compBase)}
                  </span>
                </div>
                <div className="text-amber-800 flex flex-wrap justify-between gap-2">
                  <span>
                    PF Qualifying Base:{' '}
                    <strong>
                      {fmtWhole(origPfBase)} → {fmtWhole(recPfBase)}
                    </strong>
                    {data.statutory?.isEsiApplicable && (
                      <>
                        {' '}
                        · ESI Base: <strong>{fmtWhole(data.statutory.esiWageBase)}</strong>
                      </>
                    )}
                  </span>
                  <span>*Notional addition does not increase cash Gross Earnings.</span>
                </div>
              </div>
            );
          })()}

          {data.statutory?.isRetrospectivePeriod && data.statutory?.retrospectiveWarning && (
            <div className="mt-2.5 p-2.5 bg-slate-100 border border-slate-300 rounded-lg text-[11px] text-slate-800">
              <strong>Retrospective Period Notice:</strong> {data.statutory.retrospectiveWarning}
            </div>
          )}
        </div>

        {/* ESI Dropped Note */}
        {data.statutory?.esiDroppedNote && (
          <div className="mb-4 p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-xs text-amber-900 flex items-start gap-2">
            <span className="font-bold shrink-0">Statutory Notice:</span>
            <span>{data.statutory.esiDroppedNote}</span>
          </div>
        )}

        {/* DEDUCTIONS TABLE — Exact same PF, ESI, PT, LWF, TDS, Advances, Loan Recovery & Custom Columns */}
        <div className="mb-6">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left py-2 text-slate-500 font-bold uppercase text-xs">
                  Deductions
                </th>
                <th className="text-right py-2 pl-4 text-slate-500 font-bold uppercase text-xs whitespace-nowrap">
                  Amount ({currency.symbol})
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {canonicalDeductions.map((item) => {
                const customColId = item.isCustom
                  ? item.id.replace(/^custom_ded_/, '')
                  : null;
                return (
                  <tr key={item.id} className={item.isCustom ? 'bg-amber-50/40' : undefined}>
                    <td className={`py-2 text-slate-800 ${item.isCustom ? 'pl-2' : ''}`}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span>{item.description}</span>
                        {item.isCustom && (
                          <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
                            Custom
                          </span>
                        )}
                      </div>
                      {item.note && (
                        <span className="block text-[11px] text-slate-500">{item.note}</span>
                      )}
                    </td>
                    <td
                      className={`text-right py-2 pl-4 font-mono tabular-nums text-slate-900 whitespace-nowrap ${
                        item.isCustom ? 'pr-2 font-semibold' : ''
                      }`}
                    >
                      <div className="inline-flex items-center gap-2">
                        <span>{fmtNum(item.amount)}</span>
                        {!readOnly && customColId && onUpdatePayroll && (
                          <button
                            type="button"
                            data-no-export="true"
                            disabled={savingCustom}
                            onClick={() => handleRemoveCustomColumn(customColId)}
                            className="p-1 rounded hover:bg-rose-100 text-rose-600 print:hidden cursor-pointer"
                            title={`Remove ${item.description}`}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {canonicalDeductions.length === 0 && (data.deductions?.total ?? 0) === 0 && (
                <tr>
                  <td className="py-2 text-slate-400 italic">No deductions</td>
                  <td className="text-right py-2 font-mono text-slate-400">—</td>
                </tr>
              )}

              <tr className="bg-rose-50 font-bold">
                <td className="py-2.5 pl-2 text-rose-950">TOTAL DEDUCTIONS</td>
                <td className="text-right py-2.5 pl-4 pr-2 font-mono tabular-nums text-rose-950 whitespace-nowrap">
                  {fmtAmt(data.deductions?.total ?? 0)}
                </td>
              </tr>
            </tbody>
          </table>

          {(data.statutory?.isPtExempt ||
            data.statutory?.ptProratedInfo ||
            data.statutory?.isContractorExcludedFromLwf ||
            data.statutory?.lwfTransferSplit ||
            data.statutory?.lwfSkippedReason === 'WAGE_CEILING_EXCEEDED' ||
            data.statutory?.lwfSkippedReason === 'BELOW_WAGE_THRESHOLD' ||
            data.statutory?.lwfSkippedReason === 'STATE_NO_LWF') && (
            <div className="mt-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700 space-y-0.5">
              {data.statutory?.isPtExempt && (
                <div>
                  <strong>PT Exempt (PT_EXEMPT):</strong>{' '}
                  {data.statutory.ptExemptionNote || 'Previous employer PT declaration verified.'}
                </div>
              )}
              {data.statutory?.ptProratedInfo && (
                <div>
                  <strong>Mid-Month PT Pro-Rating:</strong>{' '}
                  {data.statutory.ptProratedInfo.daysWorked}/
                  {data.statutory.ptProratedInfo.totalDaysInMonth} days worked (Full-month slab{' '}
                  {fmtWhole(data.statutory.ptProratedInfo.fullMonthPt)} → Pro-rated{' '}
                  {fmtWhole(data.statutory.ptProratedInfo.proratedPt)})
                </div>
              )}
              {data.statutory?.isContractorExcludedFromLwf && (
                <div>
                  <strong>CONTRACTOR LWF Exemption:</strong> LWF excluded for contractor personnel
                  under {data.statutory.state} state rules.
                </div>
              )}
              {data.statutory?.lwfTransferSplit && (
                <div>
                  <strong>Mid-Year State Transfer LWF Split:</strong>{' '}
                  {data.statutory.lwfTransferSplit.splitSummary}
                </div>
              )}
              {data.statutory?.lwfSkippedReason === 'WAGE_CEILING_EXCEEDED' && (
                <div>
                  <strong>LWF Wage Ceiling Exempt:</strong> Salary exceeds {data.statutory.state}{' '}
                  LWF ceiling ({fmtWhole(data.statutory.lwfWageCeilingApplied || 0)}/mo).
                </div>
              )}
              {data.statutory?.lwfSkippedReason === 'BELOW_WAGE_THRESHOLD' && (
                <div>
                  <strong>LWF Wage Threshold Exempt:</strong> Salary is below {data.statutory.state}{' '}
                  LWF minimum wage threshold ({fmtWhole(data.statutory.lwfWageCeilingApplied || 0)}
                  /mo).
                </div>
              )}
              {data.statutory?.lwfSkippedReason === 'STATE_NO_LWF' && (
                <div>
                  <strong>No Active State LWF:</strong> Work location state ({data.statutory.state})
                  has no active LWF levy ({currency.symbol}0).
                </div>
              )}
            </div>
          )}
        </div>

        {/* MANAGER-ONLY CUSTOM COLUMN EDITOR (STRICTLY HIDDEN WHEN readOnly === true) */}
        {!readOnly && onUpdatePayroll && (
          <div
            data-no-export="true"
            className="mb-6 print:hidden border border-dashed border-slate-300 rounded-xl p-3.5 bg-slate-50/70"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h4 className="text-xs font-bold text-slate-800">
                  Custom Payslip Columns (Synced to Worker Portal)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Add custom earning or deduction items (e.g., Loan Recovery, Bonus). Workers see the exact same line items.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomForm((prev) => !prev)}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus size={13} />
                <span>{showCustomForm ? 'Cancel' : 'Add Custom Item'}</span>
              </button>
            </div>

            {showCustomForm && (
              <form onSubmit={handleAddCustomColumn} className="mt-3 pt-3 border-t border-slate-200 space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {CUSTOM_COLUMN_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setCustomLabel(preset.label);
                        setCustomType(preset.type);
                      }}
                      className="px-2 py-1 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700 cursor-pointer"
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    placeholder="Column name (e.g., Loan Recovery)"
                    className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                  <select
                    value={customType}
                    onChange={(e) => setCustomType(e.target.value as 'EARNING' | 'DEDUCTION')}
                    className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="DEDUCTION">Deduction (-)</option>
                    <option value="EARNING">Earning (+)</option>
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    placeholder={`Amount (${currency.symbol})`}
                    className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={customNote}
                    onChange={(e) => setCustomNote(e.target.value)}
                    placeholder="Optional note (e.g., Installment 2 of 6)"
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="submit"
                    disabled={savingCustom}
                    className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {savingCustom ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                    <span>Save to Payslip</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* EMPLOYER STATUTORY CONTRIBUTIONS & CTC BREAKDOWN */}
        {data.statutory && (
          <div className="mb-6 border border-slate-200 rounded-xl p-3.5 bg-slate-50/80">
            <div className="flex justify-between items-center mb-2 gap-2 flex-wrap">
              <span className="font-bold text-xs uppercase text-slate-600">
                Employer Contributions (Company Liability)
              </span>
              <span className="font-bold text-xs font-mono tabular-nums text-slate-800">
                Total: {fmtAmt(data.statutory.totalEmployerStatutory)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600">
              <div>
                EPF (3.67%):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerEpf)}
                </span>
              </div>
              <div>
                EPS (8.33% Capped):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerEps)}
                </span>
              </div>
              <div>
                EDLI (0.5%):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerEdli)}
                </span>
              </div>
              <div>
                Admin (0.5%):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerAdminCharges)}
                </span>
              </div>
              <div>
                Employer ESI (3.25%):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerEsi)}
                </span>
              </div>
              <div>
                Employer LWF ({data.statutory.state}
                {data.statutory.lwfCycleLabel ? ` · ${data.statutory.lwfCycleLabel}` : ''}):{' '}
                <span className="font-mono tabular-nums font-semibold text-slate-800">
                  {fmtAmt(data.statutory.employerLwf || 0)}
                </span>
              </div>
              <div>
                Work Location State:{' '}
                <span className="font-semibold text-slate-900">{data.statutory.state}</span>
              </div>
            </div>
            <div className="mt-2 pt-2 border-t border-slate-200 flex justify-between items-center text-xs font-bold text-slate-800 gap-2">
              <span>Gross Cost To Company (CTC):</span>
              <span className="font-mono tabular-nums text-sm text-indigo-700">
                {fmtAmt(
                  data.employerCostToCompany ||
                    (data.earnings?.gross || 0) + (data.statutory.totalEmployerStatutory || 0)
                )}
              </span>
            </div>
          </div>
        )}

        {/* REIMBURSEMENTS (TAX-FREE) */}
        {(totalReimbursements > 0 ||
          (data.reimbursementItems && data.reimbursementItems.length > 0)) && (
          <div className="mb-6 border border-emerald-200 rounded-xl overflow-hidden bg-emerald-50/30">
            <div className="px-3.5 py-2.5 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-bold text-xs uppercase tracking-wider text-emerald-900">
                Reimbursements (Tax-Free)
              </h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-emerald-800 border border-emerald-200">
                0% Tax · Excluded from Gross Taxable Salary
              </span>
            </div>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-emerald-100/80">
                {data.reimbursementItems && data.reimbursementItems.length > 0 ? (
                  data.reimbursementItems.map((item) => (
                    <tr key={item.claimId}>
                      <td className="py-2 px-3.5 text-slate-800">
                        <span className="font-medium">{item.description}</span>
                        <span className="ml-2 text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-100/80 text-emerald-800 font-bold">
                          {data.status === 'PAID' || data.status === 'LOCKED'
                            ? 'PAID'
                            : item.status}
                        </span>
                      </td>
                      <td className="text-right py-2 px-3.5 font-mono tabular-nums font-semibold text-emerald-900">
                        +{fmtNum(item.amount)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td className="py-2 px-3.5 text-slate-800 font-medium">
                      Approved Expense Reimbursements
                    </td>
                    <td className="text-right py-2 px-3.5 font-mono tabular-nums font-semibold text-emerald-900">
                      +{fmtNum(totalReimbursements)}
                    </td>
                  </tr>
                )}
                <tr className="bg-emerald-100/70 font-bold">
                  <td className="py-2 px-3.5 text-emerald-950">
                    TOTAL REIMBURSEMENTS (TAX-FREE)
                  </td>
                  <td className="text-right py-2 px-3.5 font-mono tabular-nums text-emerald-950">
                    +{fmtAmt(totalReimbursements)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* NET PAYOUT BREAKDOWN & HIGHLIGHT BANNER */}
        <div className="mb-6 mt-4 space-y-2.5">
          {(totalReimbursements > 0 || gratuityAmt > 0 || isNegative) && (
            <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50 text-xs space-y-1.5">
              <div className="font-bold uppercase tracking-wider text-[10px] text-slate-500">
                Payout Breakdown (Added After Net Salary Calculation)
              </div>
              <div className="flex justify-between items-center text-slate-700">
                <span>Total Salary (Net of Deductions &amp; Taxes)</span>
                <span
                  className={`font-mono tabular-nums font-bold ${
                    totalSalaryNet < 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {fmtAmt(totalSalaryNet)}
                </span>
              </div>
              {totalReimbursements > 0 && (
                <div className="flex justify-between items-center text-emerald-800">
                  <span>+ Total Reimbursements (Tax-Free)</span>
                  <span className="font-mono tabular-nums font-bold">
                    +{fmtAmt(totalReimbursements)}
                  </span>
                </div>
              )}
              {gratuityAmt > 0 && (
                <div className="flex justify-between items-center text-emerald-800">
                  <span>+ Gratuity Settlement (Exempt)</span>
                  <span className="font-mono tabular-nums font-bold">
                    +{fmtAmt(gratuityAmt)}
                  </span>
                </div>
              )}
              <div className="pt-1.5 border-t border-slate-200 flex justify-between items-center font-extrabold text-slate-900">
                <span>= Net Payout</span>
                <span
                  className={`font-mono tabular-nums ${
                    isNegative ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {fmtAmt(data.netPayable)}
                </span>
              </div>
            </div>
          )}

          {expenseExceedsSalary && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950">
              <strong>Expenses Exceed Monthly Salary:</strong> Approved tax-free reimbursements (
              {fmtAmt(totalReimbursements)}) exceed net monthly salary ({fmtAmt(totalSalaryNet)}).
              Reimbursements are allowed in full without tax impact.
            </div>
          )}

          {isNegative && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-xs text-rose-950">
              <strong>Negative Net Payout ({fmtAmt(data.netPayable)}):</strong> Total deductions
              exceed net salary and reimbursements for this pay period. Allowed and recorded cleanly
              for payroll reconciliation.
            </div>
          )}

          <div
            className={`${
              isNegative ? 'bg-rose-900' : 'bg-slate-900'
            } text-white p-4 rounded-xl flex justify-between items-center gap-3`}
          >
            <div>
              <span className="font-bold uppercase tracking-widest text-sm block">Net Payout</span>
              {totalReimbursements > 0 ? (
                <span className="text-[11px] text-slate-300 font-mono">
                  Total Salary {fmtAmt(totalSalaryNet)} + Reimbursements {fmtAmt(totalReimbursements)}
                </span>
              ) : (
                <span className="text-[11px] text-slate-300">
                  Bank Account: {resolvedMaskedBank}
                </span>
              )}
            </div>
            <span className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-emerald-400">
              {fmtAmt(data.netPayable)}
            </span>
          </div>
        </div>

        {/* FOOTER */}
        <div className="text-xs text-slate-400 text-center pt-6 border-t border-slate-200">
          <p>
            Payment Mode: Bank Transfer ({resolvedMaskedBank}) • Generated on{' '}
            {new Date().toLocaleDateString()}
          </p>
          <p className="mt-1">This is a system generated payslip.</p>
        </div>
      </div>
    </div>
  );

  const actionToolbar = (
    <div
      className={`${
        variant === 'modal'
          ? 'bg-slate-900 text-white px-4 py-3'
          : 'bg-slate-50 border-b border-slate-200 text-slate-800 px-4 sm:px-6 py-3'
      } flex justify-between items-center gap-2 flex-wrap print:hidden`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <h3 className="font-bold text-sm truncate">
          {variant === 'modal' ? 'Payslip Preview' : 'Payslip Details'}
        </h3>
        {readOnly && variant === 'modal' && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/10 text-slate-200">
            <ShieldCheck size={11} />
            <span>Read-Only</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Manager-only Edit Salary button (NEVER shown when readOnly === true) */}
        {!readOnly && onEditWorkerWage && (
          <button
            type="button"
            onClick={onEditWorkerWage}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              variant === 'modal'
                ? 'bg-white/10 hover:bg-white/20 text-white'
                : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200'
            }`}
            title="Edit Worker Wage Structure"
          >
            <Edit3 size={14} />
            <span className="hidden sm:inline">Edit Wage</span>
          </button>
        )}

        {/* Download / Share / Print actions — hidden whenever restrictPdfDownload is true */}
        {!effectiveRestrictPdf ? (
          <>
            <button
              type="button"
              onClick={handleShare}
              disabled={isProcessing}
              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                isProcessing ? 'opacity-50 cursor-wait' : ''
              } ${
                variant === 'modal'
                  ? 'hover:bg-slate-700 text-white'
                  : 'bg-white hover:bg-slate-100 border border-slate-200 text-slate-700'
              }`}
              title="Share PDF"
              aria-label="Share Payslip PDF"
            >
              <Share2 size={16} />
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={isProcessing}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                isProcessing ? 'opacity-50 cursor-wait' : ''
              } ${
                variant === 'modal'
                  ? 'bg-blue-600 hover:bg-blue-500 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
              title="Download as PDF"
            >
              {isProcessing ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span className="hidden sm:inline">Download PDF</span>
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={isProcessing}
              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                isProcessing ? 'opacity-50 cursor-wait' : ''
              } ${
                variant === 'modal'
                  ? 'hover:bg-slate-700 text-white'
                  : 'bg-white hover:bg-slate-100 border border-slate-200 text-slate-700'
              }`}
              title="Print"
              aria-label="Print Payslip"
            >
              <Printer size={16} />
            </button>
          </>
        ) : (
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
              variant === 'modal'
                ? 'bg-white/10 text-slate-300'
                : 'bg-slate-100 text-slate-500 border border-slate-200'
            }`}
            title="PDF download is restricted by your organization policy"
          >
            <Lock size={12} />
            <span>PDF Download Restricted</span>
          </span>
        )}

        {variant === 'modal' && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-2 hover:bg-rose-600 bg-slate-700 ml-1 rounded-full text-white transition-colors cursor-pointer"
            title="Close"
            aria-label="Close Payslip Preview"
          >
            <X size={18} />
          </button>
        )}
      </div>
    </div>
  );

  const printStyles = (
    <style>{`
      @media print {
        @page { size: A4 portrait; margin: 12mm; }
        body * { visibility: hidden; }
        #${contentId}, #${contentId} * { visibility: visible; }
        #${contentId} {
          position: absolute;
          left: 0;
          top: 0;
          width: 100%;
          max-width: none !important;
          height: auto !important;
          max-height: none !important;
          overflow: visible !important;
          padding: 0 !important;
          margin: 0 !important;
        }
      }
    `}</style>
  );

  if (variant === 'modal') {
    return (
      <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4 overflow-y-auto print:static print:inset-auto print:bg-white print:p-0 print:overflow-visible">
        <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden animate-fadeIn my-auto print:max-w-none print:shadow-none print:rounded-none print:overflow-visible">
          {actionToolbar}
          <div className="max-h-[85vh] overflow-y-auto print:max-h-none print:overflow-visible">
            {payslipDocument}
          </div>
        </div>
        {printStyles}
      </div>
    );
  }

  return (
    <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden print:border-0 print:shadow-none print:rounded-none print:overflow-visible">
      {actionToolbar}
      {payslipDocument}
      {printStyles}
    </div>
  );
};
