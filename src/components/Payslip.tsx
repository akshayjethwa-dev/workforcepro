// src/components/Payslip.tsx
import React from 'react';
import { MonthlyPayroll, OrgSettings, Worker } from '../types/index';
import { PayslipTemplate } from './shared/PayslipTemplate';
import { useTheme } from '../contexts/ThemeContext';

interface Props {
  data: MonthlyPayroll | null;
  companyName: string;
  companyLogoUrl?: string;
  brandPrimaryColor?: string;
  siteAddress?: string;
  worker?: Partial<Worker> | null;
  orgSettings?: OrgSettings | null;
  readOnly?: boolean;
  restrictPdfDownload?: boolean;
  onUpdatePayroll?: (updated: MonthlyPayroll) => Promise<void> | void;
  onEditWorkerWage?: () => void;
  onClose: () => void;
}

/**
 * Modal wrapper delegating to the unified shared PayslipTemplate component.
 */
export const Payslip: React.FC<Props> = ({
  data,
  companyName,
  companyLogoUrl,
  brandPrimaryColor,
  siteAddress,
  worker,
  orgSettings,
  readOnly = false,
  restrictPdfDownload,
  onUpdatePayroll,
  onEditWorkerWage,
  onClose,
}) => {
  const { effectiveBranding } = useTheme();

  return (
    <PayslipTemplate
      data={data}
      companyName={companyName || effectiveBranding.appName || 'WorkForce Pro'}
      companyLogoUrl={companyLogoUrl ?? effectiveBranding.logoUrl}
      brandPrimaryColor={brandPrimaryColor ?? effectiveBranding.primaryColor}
      siteAddress={siteAddress}
      worker={worker}
      orgSettings={orgSettings}
      readOnly={readOnly}
      restrictPdfDownload={restrictPdfDownload}
      variant="modal"
      onUpdatePayroll={onUpdatePayroll}
      onEditWorkerWage={onEditWorkerWage}
      onClose={onClose}
    />
  );
};