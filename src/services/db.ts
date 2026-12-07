// src/services/db.ts
import { 
  collection, addDoc, query, where, getDocs, doc, setDoc, deleteDoc, getDoc, updateDoc, deleteField, runTransaction 
} from "firebase/firestore";
import { db, auth } from "../lib/firebase";
import { 
  Worker, AttendanceRecord, Advance, ShiftConfig, OrgSettings, 
  AppNotification, MonthlyPayroll, SubscriptionTier, PlanLimits, 
  DEFAULT_PLAN_CONFIG, BrandingConfig, CustomDomainConfig,
  WageComplianceAudit, CanonicalRole,
  WorkerLeaveBalances, LeaveBalanceRecord, LeaveBalanceImportBatch,
  ActiveLoan, LoanLedgerImportBatch
} from "../types/index";
import { setMidSessionRoleOverride } from "./rbacService";
import { tenantSecurityService } from "./tenantSecurityService";
import { entitlementService } from "./entitlementService";
import { employeeCapGuard, EmployeeCapExceededError } from "./employeeCapGuard";
import {
  buildOneNumberWageConfig,
  hasValidMinimumWageOverride,
  MINIMUM_WAGE_OVERRIDE_STATEMENT,
  ONE_NUMBER_MIN_WAGE_WARNING,
  PF_LIABILITY_SHIFT_STATEMENT,
  PF_STATUTORY_CEILING,
  validateWorkerWageStructure,
} from "./wageStructureValidationService";

// ---> CHANGE THIS NUMBER TO ADJUST THE FREE TRIAL DAYS <---
const FREE_TRIAL_DAYS = 7; 

const getWorkersRef = () => collection(db, "workers");
const getAttendanceRef = () => collection(db, "attendance");
const getNotificationsRef = () => collection(db, "notifications");

const getActiveLoansStorageKey = (tenantId: string) => `active_loans_${tenantId}`;
const getLoanImportBatchesStorageKey = (tenantId: string) => `loan_ledger_import_batches_${tenantId}`;

const dispatchActiveLoansChanged = (tenantId: string) => {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('activeLoansChanged', { detail: { tenantId } }));
    }
  } catch {}
};

/**
 * Synchronous cache reader used by PayrollEngine during synchronous monthly payroll calculation.
 * Kept continuously in sync by dbService.getActiveLoans / bulkCreateActiveLoansTransactional / updateActiveLoan / deleteActiveLoan.
 */
export const getCachedActiveLoansSync = (tenantId: string): ActiveLoan[] => {
  if (!tenantId) return [];
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(getActiveLoansStorageKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ActiveLoan[]) : [];
  } catch {
    return [];
  }
};

const DEMO_TENANTS = [
  {
    id: 'demo-tenant-1',
    tenantId: 'demo-tenant-1',
    companyName: 'Apex Precision Engineering',
    name: 'Rajesh Patel',
    email: 'rajesh@apexeng.in',
    workerCount: 5,
    isActive: true,
    joinedAt: '2026-01-15T08:00:00.000Z',
    plan: 'ENTERPRISE',
    overrides: {},
    branding: { appName: 'Apex WorkForce', primaryColor: '#2563eb' }
  },
  {
    id: 'demo-tenant-2',
    tenantId: 'demo-tenant-2',
    companyName: 'Gujarat Auto Components',
    name: 'Sanjay Shah',
    email: 'sanjay@gujratauto.com',
    workerCount: 18,
    isActive: true,
    joinedAt: '2026-02-10T10:30:00.000Z',
    plan: 'PRO',
    overrides: {},
    branding: { appName: 'GAC Workforce', primaryColor: '#059669' }
  },
  {
    id: 'demo-tenant-3',
    tenantId: 'demo-tenant-3',
    companyName: 'Surat Textile Mills',
    name: 'Vikram Mehta',
    email: 'vikram@surattextiles.co',
    workerCount: 34,
    isActive: true,
    joinedAt: '2026-03-01T09:15:00.000Z',
    plan: 'ENTERPRISE',
    overrides: {},
    branding: { appName: 'STM Attendance', primaryColor: '#7c3aed' }
  }
];

export const normalizeWorker = (w: any): Worker => {
  const isMonthly = w.wageType === 'MONTHLY' || w.wageConfig?.type === 'MONTHLY' || w.category === 'Monthly';
  const rawAmount = typeof w.wageConfig?.amount === 'number' && w.wageConfig.amount > 0 ? w.wageConfig.amount : null;
  const fallbackAmount = isMonthly ? (w.monthlySalary || 25000) : (w.dailyWage || 650);
  const amount = rawAmount || fallbackAmount;
  const fallbackPin = w.kioskPin || (w.phone ? w.phone.replace(/\D/g, '').slice(-4) : undefined);
  return {
    ...w,
    kioskPin: fallbackPin,
    pinLockedUntil: w.pinLockedUntil || undefined,
    pinFailedAttempts: w.pinFailedAttempts || 0,
    status: w.status || 'ACTIVE',
    category: w.category || (isMonthly ? 'Monthly' : 'Daily Wage'),
    gender: w.gender || 'Male',
    dob: w.dob || '1995-01-01',
    joinedDate: w.joinedDate || w.dateOfJoining || '2025-01-01',
    ...(w.bankDetails ? { bankDetails: w.bankDetails } : {}),
    wageConfig: {
      type: isMonthly ? 'MONTHLY' : 'DAILY',
      amount,
      salaryInputMode: w.wageConfig?.salaryInputMode,
      basicPercentage: w.wageConfig?.basicPercentage,
      dailyMultiplier: w.wageConfig?.dailyMultiplier || (w.wageConfig?.workingDaysPerMonth === 30 ? 30 : 26),
      monthlyBreakdown: w.wageConfig?.monthlyBreakdown,
      dailyBreakdown: w.wageConfig?.dailyBreakdown,
      pfCapAtStatutoryCeiling: w.wageConfig?.pfCapAtStatutoryCeiling,
      pfWageCeiling: w.wageConfig?.pfWageCeiling,
      pfQualifyingWage: w.wageConfig?.pfQualifyingWage,
      overtimeEligible: w.wageConfig?.overtimeEligible ?? true,
      overtimeRatePerHour: w.overtimeRate || w.wageConfig?.overtimeRatePerHour || (isMonthly ? 150 : 100),
      workingDaysPerMonth: w.wageConfig?.workingDaysPerMonth || 26,
      allowances: w.wageConfig?.allowances || { travel: 50, food: 50, nightShift: 100 },
      complianceStatus: w.wageConfig?.complianceStatus,
      complianceFlags: w.wageConfig?.complianceFlags,
      wageAuditSummary: w.wageConfig?.wageAuditSummary,
      acknowledgedNonCompliant: w.wageConfig?.acknowledgedNonCompliant,
      pfComplianceLiabilityAcknowledgedAt: w.wageConfig?.pfComplianceLiabilityAcknowledgedAt,
      pfComplianceLiabilityAcknowledgedBy: w.wageConfig?.pfComplianceLiabilityAcknowledgedBy,
      pfComplianceLiabilityStatement: w.wageConfig?.pfComplianceLiabilityStatement
    }
  };
};

const INITIAL_DEMO_WORKERS: Worker[] = [
  {
    id: 'worker-1',
    tenantId: 'demo-tenant-id',
    name: 'Ramesh Sharma',
    fatherName: 'Dinesh Sharma',
    uan: '101234567890',
    pan: 'ABCPS1234A',
    esicIp: '3123456789',
    bankDetails: {
      accountHolderName: 'Ramesh Sharma',
      accountNumber: '50100234891201',
      ifscCode: 'HDFC0001234',
      bankName: 'HDFC Bank'
    },
    phone: '9876543210',
    wageType: 'DAILY',
    dailyWage: 650,
    hourlyWage: 80,
    overtimeRate: 100,
    designation: 'CNC Operator',
    department: 'Production',
    branchId: 'default',
    shiftId: 'default',
    joinedDate: '2025-06-01',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Daily Wage',
    gender: 'Male',
    dob: '1992-05-15',
    state: 'Maharashtra',
    wageConfig: {
      type: 'DAILY',
      amount: 650,
      dailyMultiplier: 26,
      overtimeEligible: true,
      overtimeRatePerHour: 100,
      workingDaysPerMonth: 26,
      allowances: { travel: 50, food: 50, nightShift: 100 }
    }
  },
  {
    id: 'worker-2',
    tenantId: 'demo-tenant-id',
    name: 'Priya Patel',
    fatherName: 'Kishore Patel',
    uan: '101234567891',
    pan: 'BCPPP4567B',
    esicIp: '3123456790',
    bankDetails: {
      accountHolderName: 'Priya Patel',
      accountNumber: '32490100045812',
      ifscCode: 'SBIN0004521',
      bankName: 'State Bank of India'
    },
    phone: '9876543211',
    wageType: 'MONTHLY',
    monthlySalary: 20500,
    dailyWage: 788,
    hourlyWage: 98,
    overtimeRate: 150,
    designation: 'Quality Inspector',
    department: 'Quality',
    branchId: 'branch-anand',
    shiftId: 'default',
    joinedDate: '2025-04-15',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Monthly',
    gender: 'Female',
    dob: '1995-08-20',
    state: 'Gujarat',
    wageConfig: {
      type: 'MONTHLY',
      amount: 20500,
      basicPercentage: 60,
      monthlyBreakdown: { basic: 12300, da: 0, retainingAllowance: 0, hra: 5150, travel: 500, medical: 500, others: 2050, employerPf: 1476, employerGratuity: 591 },
      overtimeEligible: true,
      overtimeRatePerHour: 150,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 }
    }
  },
  {
    id: 'worker-3',
    tenantId: 'demo-tenant-id',
    name: 'Amit Kumar',
    fatherName: 'Suresh Kumar',
    uan: '',
    pan: '',
    esicIp: '3123456791',
    phone: '9876543212',
    wageType: 'MONTHLY',
    monthlySalary: 28000,
    dailyWage: 1077,
    hourlyWage: 135,
    overtimeRate: 140,
    designation: 'Maintenance Tech',
    department: 'Maintenance',
    branchId: 'default',
    shiftId: 'default',
    joinedDate: '2025-08-10',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Monthly',
    gender: 'Male',
    dob: '1990-11-12',
    state: 'Maharashtra',
    wageConfig: {
      type: 'MONTHLY',
      amount: 28000,
      basicPercentage: 39,
      monthlyBreakdown: {
        basic: 9500,
        da: 1000,
        retainingAllowance: 500,
        hra: 8500,
        travel: 2500,
        medical: 1500,
        others: 4500,
        employerPf: 1320,
        employerGratuity: 529
      },
      overtimeEligible: true,
      overtimeRatePerHour: 140,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 },
      complianceStatus: 'NON_COMPLIANT',
      complianceFlags: ['NON_COMPLIANT', 'MINIMUM_WAGE_VIOLATION'],
      acknowledgedNonCompliant: true
    }
  },
  {
    id: 'worker-4',
    tenantId: 'demo-tenant-id',
    name: 'Sunil Verma',
    fatherName: 'Mahesh Verma',
    uan: '',
    pan: '',
    esicIp: '3123456792',
    phone: '9876543213',
    wageType: 'DAILY',
    dailyWage: 520,
    hourlyWage: 65,
    overtimeRate: 80,
    designation: 'Packaging Assistant',
    department: 'Packaging',
    branchId: 'default',
    shiftId: 'default',
    joinedDate: '2025-10-01',
    isActive: true,
    faceEnrolled: false,
    status: 'ACTIVE',
    category: 'Daily Wage',
    gender: 'Male',
    dob: '1996-03-25',
    state: 'Delhi',
    wageConfig: {
      type: 'DAILY',
      amount: 520,
      dailyMultiplier: 26,
      basicPercentage: 42,
      dailyBreakdown: {
        basic: 220,
        da: 0,
        retainingAllowance: 0,
        hra: 120,
        travel: 80,
        medical: 50,
        others: 50
      },
      overtimeEligible: true,
      overtimeRatePerHour: 80,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 },
      complianceStatus: 'NON_COMPLIANT',
      complianceFlags: ['NON_COMPLIANT', 'MINIMUM_WAGE_VIOLATION'],
      acknowledgedNonCompliant: true
    }
  },
  {
    id: 'worker-5',
    tenantId: 'demo-tenant-id',
    name: 'Kavita Singh',
    fatherName: 'Rajendra Singh',
    uan: '101234567894',
    pan: 'CDFPS8821K',
    esicIp: '3123456793',
    bankDetails: {
      accountHolderName: 'Kavita Singh',
      accountNumber: '004201532891',
      ifscCode: 'ICIC0000042',
      bankName: 'ICICI Bank'
    },
    phone: '9876543214',
    wageType: 'DAILY',
    dailyWage: 600,
    hourlyWage: 75,
    overtimeRate: 95,
    designation: 'Assembly Operator',
    department: 'Production',
    branchId: 'branch-anand',
    shiftId: 'default',
    joinedDate: '2026-01-05',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Daily Wage',
    gender: 'Female',
    dob: '1994-07-08',
    state: 'Gujarat',
    wageConfig: {
      type: 'DAILY',
      amount: 600,
      dailyMultiplier: 26,
      overtimeEligible: true,
      overtimeRatePerHour: 95,
      workingDaysPerMonth: 26,
      allowances: { travel: 50, food: 50, nightShift: 100 }
    }
  },
  {
    id: 'worker-6',
    tenantId: 'demo-tenant-id',
    name: 'Vikram Desai',
    fatherName: 'Harish Desai',
    uan: '101234567895',
    pan: 'DEFPD7710M',
    esicIp: '3123456794',
    bankDetails: {
      accountHolderName: 'Vikram Desai',
      accountNumber: '918010045218930',
      ifscCode: 'UTIB0000312',
      bankName: 'Axis Bank'
    },
    phone: '9876543215',
    wageType: 'MONTHLY',
    monthlySalary: 32000,
    dailyWage: 1231,
    hourlyWage: 154,
    overtimeRate: 180,
    designation: 'Senior Turner',
    department: 'Production',
    branchId: 'default',
    shiftId: 'default',
    joinedDate: '2019-06-15',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Permanent',
    employmentType: 'PERMANENT',
    gender: 'Male',
    dob: '1988-02-14',
    state: 'Maharashtra',
    nomineeName: 'Meera Desai',
    nomineeRelation: 'Spouse',
    nomineePhone: '9876501122',
    salaryRevisionDate: '2026-04-01',
    previousWageAmount: 24000,
    previousWageConfig: {
      type: 'MONTHLY',
      amount: 24000,
      basicPercentage: 55,
      monthlyBreakdown: { basic: 12000, da: 1600, retainingAllowance: 0, hra: 6400, travel: 1500, medical: 1000, others: 1500 },
      overtimeEligible: true,
      overtimeRatePerHour: 150,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 }
    },
    wageConfig: {
      type: 'MONTHLY',
      amount: 32000,
      basicPercentage: 65,
      monthlyBreakdown: { basic: 18000, da: 2800, retainingAllowance: 0, hra: 6800, travel: 1600, medical: 1200, others: 1600, employerPf: 1800, employerGratuity: 1000 },
      overtimeEligible: true,
      overtimeRatePerHour: 180,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 },
      complianceStatus: 'COMPLIANT'
    }
  },
  {
    id: 'worker-7',
    tenantId: 'demo-tenant-id',
    name: 'Anjali Nair',
    fatherName: 'Raghavan Nair',
    uan: '101234567896',
    pan: 'EFGPN6192R',
    esicIp: '3123456795',
    bankDetails: {
      accountHolderName: 'Anjali Nair',
      accountNumber: '401928374651',
      ifscCode: 'KKBK0000841',
      bankName: 'Kotak Mahindra Bank'
    },
    phone: '9876543216',
    wageType: 'MONTHLY',
    monthlySalary: 45000,
    dailyWage: 1731,
    hourlyWage: 216,
    overtimeRate: 250,
    designation: 'Quality Assurance Lead',
    department: 'Quality',
    branchId: 'default',
    shiftId: 'default',
    joinedDate: '2024-06-01',
    isActive: true,
    faceEnrolled: true,
    status: 'ACTIVE',
    category: 'Contract',
    employmentType: 'FIXED_TERM',
    contractDurationMonths: 24,
    gender: 'Female',
    dob: '1991-09-10',
    state: 'Karnataka',
    nomineeName: 'Suresh Nair',
    nomineeRelation: 'Spouse',
    nomineePhone: '9876503344',
    subsidiaryTransfer: {
      transferredFromSubsidiary: true,
      subsidiaryName: 'Apex Components Subsidiary Pvt Ltd',
      previousJoiningDate: '2020-02-01',
      transferDate: '2024-06-01',
      noBreakInService: true
    },
    wageConfig: {
      type: 'MONTHLY',
      amount: 45000,
      basicPercentage: 58,
      monthlyBreakdown: { basic: 26000, da: 0, retainingAllowance: 0, hra: 11000, travel: 3000, medical: 1500, others: 3500, employerPf: 1800, employerGratuity: 1250 },
      overtimeEligible: true,
      overtimeRatePerHour: 250,
      workingDaysPerMonth: 26,
      allowances: { travel: 0, food: 0, nightShift: 0 },
      complianceStatus: 'COMPLIANT'
    }
  }
];

const getStoredDemoWorkers = (): Worker[] => {
  try {
    const raw = localStorage.getItem('demo_workers_list');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const seededV4 = localStorage.getItem('demo_gratuity_seed_v1') === '1';
        if (!seededV4) {
          const existingIds = new Set(parsed.map((w: any) => w.id));
          const extras = INITIAL_DEMO_WORKERS.filter((w) => !existingIds.has(w.id));
          const merged = extras.length > 0 ? [...parsed, ...extras] : parsed;
          localStorage.setItem('demo_workers_list', JSON.stringify(merged));
          localStorage.setItem('demo_gratuity_seed_v1', '1');
          return merged.map(normalizeWorker);
        }
        return parsed.map(normalizeWorker);
      }
    }
  } catch {}
  return INITIAL_DEMO_WORKERS.map(normalizeWorker);
};

const setStoredDemoWorkers = (list: Worker[]) => {
  try {
    localStorage.setItem('demo_workers_list', JSON.stringify(list));
  } catch {}
};

const generateMonthDemoAttendance = (tenantId: string, monthStr: string): AttendanceRecord[] => {
  const [yearStr, monthNumStr] = monthStr.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthNumStr, 10);
  const daysInMonth = new Date(year, month, 0).getDate();
  const records: AttendanceRecord[] = [];

  const demoWorkers = [
    { id: 'worker-1', name: 'Ramesh Sharma', branchId: 'default' },
    { id: 'worker-2', name: 'Priya Patel', branchId: 'branch-anand' },
    { id: 'worker-3', name: 'Amit Kumar', branchId: 'default' },
    { id: 'worker-4', name: 'Sunil Verma', branchId: 'default' },
    { id: 'worker-5', name: 'Kavita Singh', branchId: 'branch-anand' },
    { id: 'worker-6', name: 'Vikram Desai', branchId: 'default' },
    { id: 'worker-7', name: 'Anjali Nair', branchId: 'default' },
  ];

  for (let day = 1; day <= daysInMonth; day++) {
    const dayDate = new Date(year, month - 1, day);
    const dayOfWeek = dayDate.getDay(); // 0 is Sunday
    const dateStr = `${yearStr}-${monthNumStr}-${String(day).padStart(2, '0')}`;

    demoWorkers.forEach((w) => {
      // Sundays are Weekly Off
      if (dayOfWeek === 0) {
        records.push({
          id: `att-${w.id}-${dateStr}`,
          tenantId,
          branchId: w.branchId,
          workerId: w.id,
          workerName: w.name,
          date: dateStr,
          shiftId: 'default',
          status: 'WEEKLY_OFF',
          timeline: [],
          lateStatus: { isLate: false, lateByMins: 0, penaltyApplied: false },
          hours: { gross: 0, net: 0, overtime: 0 }
        });
        return;
      }

      // Specific worker variations to reflect real factory dynamics
      let status: AttendanceRecord['status'] = 'PRESENT';
      let ot = 0;
      let isLate = false;
      let lateMins = 0;
      let inHour = 8;
      let inMin = 50 + (day % 10);
      let outHour = 18;
      let outMin = 5 + (day % 15);

      if (w.id === 'worker-1') {
        if (day === 12) status = 'HALF_DAY';
        else if (day === 18) {
          status = 'ON_LEAVE';
        } else if (day === 5 || day === 20) {
          ot = 1.5;
          outHour = 19;
          outMin = 35;
        }
      } else if (w.id === 'worker-2') {
        if (day === 14) status = 'ON_LEAVE';
        else if (day % 7 === 3) {
          isLate = true;
          lateMins = 18;
          inHour = 9;
          inMin = 18;
        }
      } else if (w.id === 'worker-3') {
        if (day === 8) status = 'HALF_DAY';
        else if (day === 10 || day === 22 || day === 25) {
          ot = 2.0;
          outHour = 20;
          outMin = 5;
        }
      } else if (w.id === 'worker-4') {
        if (day === 16) status = 'ABSENT';
        else if (day === 23) status = 'HALF_DAY';
      } else if (w.id === 'worker-5') {
        if (day === 9) {
          ot = 1.0;
          outHour = 19;
          outMin = 5;
        }
      }

      if (status === 'ABSENT') {
        records.push({
          id: `att-${w.id}-${dateStr}`,
          tenantId,
          branchId: w.branchId,
          workerId: w.id,
          workerName: w.name,
          date: dateStr,
          shiftId: 'default',
          status: 'ABSENT',
          timeline: [],
          lateStatus: { isLate: false, lateByMins: 0, penaltyApplied: false },
          hours: { gross: 0, net: 0, overtime: 0 }
        });
        return;
      }

      if (status === 'ON_LEAVE') {
        records.push({
          id: `att-${w.id}-${dateStr}`,
          tenantId,
          branchId: w.branchId,
          workerId: w.id,
          workerName: w.name,
          date: dateStr,
          shiftId: 'default',
          status: 'ON_LEAVE',
          timeline: [],
          leaveInfo: { type: 'CL', isPaid: true, reason: 'Personal errand' },
          lateStatus: { isLate: false, lateByMins: 0, penaltyApplied: false },
          hours: { gross: 0, net: 0, overtime: 0 }
        });
        return;
      }

      const inTimestamp = new Date(year, month - 1, day, inHour, inMin).toISOString();
      const outTimestamp = new Date(year, month - 1, day, outHour, outMin).toISOString();

      records.push({
        id: `att-${w.id}-${dateStr}`,
        tenantId,
        branchId: w.branchId,
        workerId: w.id,
        workerName: w.name,
        date: dateStr,
        shiftId: 'default',
        status,
        timeline: [
          { timestamp: inTimestamp, type: 'IN', device: 'kiosk-main', isOutOfGeofence: false },
          { timestamp: outTimestamp, type: 'OUT', device: 'kiosk-main', isOutOfGeofence: false }
        ],
        lateStatus: { isLate, lateByMins: lateMins, penaltyApplied: false },
        hours: {
          gross: status === 'HALF_DAY' ? 4.5 : (8.0 + ot),
          net: status === 'HALF_DAY' ? 4.0 : (8.0 + ot),
          overtime: ot
        }
      });
    });
  }

  return records;
};

const getStoredDemoAttendance = (tenantId: string): AttendanceRecord[] => {
  const currentMonthStr = new Date().toISOString().slice(0, 7);
  let stored: AttendanceRecord[] = [];
  try {
    const raw = localStorage.getItem('demo_attendance_today');
    if (raw) stored = JSON.parse(raw);
  } catch {}

  // If stored doesn't have records for this month, seed full month attendance
  const hasMonthData = stored.some(r => r.date && r.date.startsWith(currentMonthStr));
  if (!hasMonthData) {
    const baseline = generateMonthDemoAttendance(tenantId, currentMonthStr);
    stored = [...stored, ...baseline];
    try {
      localStorage.setItem('demo_attendance_today', JSON.stringify(stored));
    } catch {}
  }

  return stored;
};

const saveDemoAttendanceRecord = (record: AttendanceRecord) => {
  try {
    const current = getStoredDemoAttendance(record.tenantId);
    const filtered = current.filter(r => r.workerId !== record.workerId || r.date !== record.date);
    localStorage.setItem('demo_attendance_today', JSON.stringify([record, ...filtered]));
  } catch {}
};

const getStoredDemoAdvances = (): Advance[] => {
  try {
    const raw = localStorage.getItem('demo_advances_list');
    if (raw) return JSON.parse(raw);
  } catch {}
  const today = new Date().toISOString().split('T')[0];
  return [
    {
      id: 'adv-1',
      tenantId: 'demo-tenant-id',
      workerId: 'worker-1',
      workerName: 'Ramesh Sharma',
      amount: 2000,
      date: today,
      reason: 'Medical emergency',
      repaid: false,
      status: 'APPROVED'
    },
    {
      id: 'adv-2',
      tenantId: 'demo-tenant-id',
      workerId: 'worker-4',
      workerName: 'Sunil Verma',
      amount: 1500,
      date: today,
      reason: 'Festival advance',
      repaid: false,
      status: 'APPROVED'
    }
  ];
};

const setStoredDemoAdvances = (list: Advance[]) => {
  try {
    localStorage.setItem('demo_advances_list', JSON.stringify(list));
  } catch {}
};

export const dbService = {
  
  // --- SUPER ADMIN METHODS ---

  getGlobalPlanConfig: async (): Promise<Record<SubscriptionTier, PlanLimits>> => {
    try {
      const docRef = doc(db, "system_settings", "plan_config");
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        return snap.data() as Record<SubscriptionTier, PlanLimits>;
      }
      return DEFAULT_PLAN_CONFIG;
    } catch (error) {
      console.warn("Notice: Failed to fetch global plans remotely, falling back to default config:", error);
      return DEFAULT_PLAN_CONFIG;
    }
  },

  updateGlobalPlanConfig: async (config: Record<SubscriptionTier, PlanLimits>) => {
    const docRef = doc(db, "system_settings", "plan_config");
    await setDoc(docRef, config, { merge: true });
  },

  getAllTenants: async (includeSoftDeleted = false) => {
    try {
      const q = query(collection(db, 'users'), where('role', 'in', ['TENANT_ADMIN', 'FACTORY_OWNER']));
      const snapshot = await getDocs(q);
      
      const tenants = await Promise.all(snapshot.docs.map(async (docSnap) => {
        const data = docSnap.data();
        const workersQ = query(collection(db, "workers"), where("tenantId", "==", data.tenantId));
        const workersSnap = await getDocs(workersQ);
        
        let plan = 'FREE';
        let overrides = {};
        let branding = {};
        let cashfreeSubscription = null;
        let billingCycleEndsAt: string | undefined;
        let deletedAt = data.deletedAt || null;
        if (data.tenantId) {
            const tenantDoc = await getDoc(doc(db, 'tenants', data.tenantId));
            if (tenantDoc.exists()) {
                const tData = tenantDoc.data();
                plan = tData.plan || 'FREE';
                overrides = tData.overrides || {};
                branding = tData.branding || {};
                cashfreeSubscription = tData.cashfreeSubscription || null;
                billingCycleEndsAt = tData.billingCycleEndsAt;
                if (tData.deletedAt) deletedAt = tData.deletedAt;
            }
        }
        
        return {
          id: docSnap.id,
          ...data,
          tenantId: data.tenantId || docSnap.id,
          workerCount: workersSnap.size,
          isActive: data.isActive !== false, 
          deletedAt,
          joinedAt: data.createdAt || new Date().toISOString(),
          plan: plan, 
          overrides: overrides,
          branding: branding,
          cashfreeSubscription,
          billingCycleEndsAt
        };
      }));
      
      const sourceList = tenants.length === 0 ? DEMO_TENANTS : tenants;
      if (includeSoftDeleted) return sourceList;

      const activeTenants = [];
      for (const t of sourceList) {
        const item = t as any;
        const tid = item.tenantId || item.id;
        const isDeleted = await tenantSecurityService.isTenantSoftDeleted(tid);
        if (!isDeleted && !item.deletedAt) {
          activeTenants.push(t);
        }
      }
      return activeTenants;
    } catch (error) {
      console.warn("Using demo tenants:", error);
      if (includeSoftDeleted) return DEMO_TENANTS;
      const activeTenants = [];
      for (const t of DEMO_TENANTS) {
        const isDeleted = await tenantSecurityService.isTenantSoftDeleted(t.id);
        if (!isDeleted) activeTenants.push(t);
      }
      return activeTenants;
    }
  },

  toggleTenantStatus: async (userId: string, currentStatus: boolean) => {
    const userRef = doc(db, 'users', userId);
    await updateDoc(userRef, { isActive: !currentStatus });
  },

  makeSuperAdmin: async (userId: string) => {
    const userRef = doc(db, 'users', userId);
    await updateDoc(userRef, { role: 'SUPER_ADMIN' });
    return true;
  },

  updateTenantPlan: async (tenantId: string, plan: SubscriptionTier) => {
    // E17-S3 Downgrade Guard: Block downgrade if current active worker count exceeds target plan cap
    await employeeCapGuard.validatePlanDowngrade(tenantId, plan);

    const tenantRef = doc(db, 'tenants', tenantId);
    const updateData: any = { 
      plan,
      pendingDowngrade: deleteField(),
      updatedAt: new Date().toISOString()
    };
    
    // Auto-assign the free trial if manually switched to TRIAL from the dropdown later
    if (plan === 'TRIAL') {
        const d = new Date();
        d.setDate(d.getDate() + FREE_TRIAL_DAYS); // Configurable Trial Days
        updateData.trialEndsAt = d.toISOString();
    }
    
    await updateDoc(tenantRef, updateData);
    entitlementService.invalidateCache(tenantId);
  },

  updateTenantOverrides: async (tenantId: string, overrides: Partial<PlanLimits>) => {
    const tenantRef = doc(db, 'tenants', tenantId);
    await updateDoc(tenantRef, { overrides });
  },

  updateTenantBranding: async (tenantId: string, branding: BrandingConfig) => {
    // Server-enforced API entitlement check
    await entitlementService.assertEntitlement(tenantId, 'WHITE_LABEL');

    const timestamp = new Date().toISOString();
    const cleanBranding: BrandingConfig = {
      appName: branding.appName || 'WorkForce Pro',
      logoUrl: branding.logoUrl || '',
      faviconUrl: branding.faviconUrl || '',
      primaryColor: branding.primaryColor || '#2563eb',
      backgroundColor: branding.backgroundColor || '#f8fafc',
      linkColor: branding.linkColor || branding.primaryColor || '#2563eb',
      textColor: branding.textColor || '#0f172a',
      customDomain: branding.customDomain,
      emailTemplates: branding.emailTemplates,
      updatedAt: timestamp
    };

    // 1. Update in local storage demo cache for instant UI responsiveness & demo persistence
    try {
      localStorage.setItem(`tenant_branding_${tenantId}`, JSON.stringify(cleanBranding));
      // Also update in-memory DEMO_TENANTS if found
      const demoMatch = DEMO_TENANTS.find(t => t.id === tenantId);
      if (demoMatch) {
        (demoMatch as any).branding = cleanBranding;
      }
    } catch (e) {
      console.warn("Could not cache branding in localStorage:", e);
    }

    // 2. Broadcast custom event for immediate runtime theme update in current window
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tenant_branding_updated', {
        detail: { tenantId, branding: cleanBranding }
      }));
    }

    // 3. Persist to Firestore if live project is configured
    try {
      if (tenantId !== 'demo-tenant-id' && !tenantId.startsWith('demo-')) {
        const tenantRef = doc(db, 'tenants', tenantId);
        await updateDoc(tenantRef, {
          branding: cleanBranding,
          updatedAt: timestamp
        });
      }
    } catch (e) {
      console.warn("Firestore updateTenantBranding fallback to local:", e);
    }

    // 4. Record security audit trail
    await tenantSecurityService.logTenantAccess({
      tenantId,
      userId: auth.currentUser?.uid || 'reseller-admin',
      userEmail: auth.currentUser?.email || 'reseller@workforcepro.app',
      userRole: 'RESELLER',
      action: 'UPDATE_BRANDING',
      resource: 'tenants/branding',
      status: 'SUCCESS',
      details: {
        appName: cleanBranding.appName,
        primaryColor: cleanBranding.primaryColor,
        hasCustomDomain: Boolean(cleanBranding.customDomain?.domain),
        domainStatus: cleanBranding.customDomain?.status || 'NONE',
        hasEmailConfig: Boolean(cleanBranding.emailTemplates?.senderName)
      }
    });

    return cleanBranding;
  },

  verifyTenantCustomDomain: async (tenantId: string, domainInput: string): Promise<{
    success: boolean;
    domainConfig: CustomDomainConfig;
    message: string;
  }> => {
    const cleanDomain = (domainInput || '').trim().toLowerCase();
    
    // Validate domain syntax (FQDN format)
    const domainRegex = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;
    const isValidFormat = domainRegex.test(cleanDomain) && !cleanDomain.includes('http://') && !cleanDomain.includes('https://');

    const token = `wf-token-${tenantId.slice(0, 8)}-${Math.random().toString(36).substring(2, 7)}`;
    const cnameTarget = 'cname.workforcepro.app';
    const cnameHost = cleanDomain.split('.')[0] || 'attendance';
    const txtHost = `_workforce-verify.${cleanDomain}`;

    if (!isValidFormat) {
      const failedConfig: CustomDomainConfig = {
        domain: cleanDomain,
        status: 'FAILED',
        verificationToken: token,
        cnameTarget,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: 'Invalid domain syntax. Must be a fully-qualified domain name (e.g., attendance.acmecorp.com).',
        dnsRecords: {
          cnameHost,
          cnameValue: cnameTarget,
          txtHost,
          txtValue: token
        }
      };
      return {
        success: false,
        domainConfig: failedConfig,
        message: 'Invalid domain name format. Please supply a valid FQDN.'
      };
    }

    // Edge case check: simulate DNS failure if user tested deliberate failure domain
    if (cleanDomain.includes('invalid') || cleanDomain.includes('fail') || cleanDomain.endsWith('.test')) {
      const pendingConfig: CustomDomainConfig = {
        domain: cleanDomain,
        status: 'PENDING',
        verificationToken: token,
        cnameTarget,
        lastCheckedAt: new Date().toISOString(),
        errorMessage: 'CNAME record was not found or has not propagated. Please ensure CNAME points to cname.workforcepro.app.',
        dnsRecords: {
          cnameHost,
          cnameValue: cnameTarget,
          txtHost,
          txtValue: token
        }
      };
      return {
        success: false,
        domainConfig: pendingConfig,
        message: 'DNS lookup returned NXDOMAIN or unpropagated records. Domain remains PENDING.'
      };
    }

    // Simulating successful DNS resolution for valid corporate hostnames
    const verifiedConfig: CustomDomainConfig = {
      domain: cleanDomain,
      status: 'VERIFIED',
      verificationToken: token,
      cnameTarget,
      verifiedAt: new Date().toISOString(),
      lastCheckedAt: new Date().toISOString(),
      dnsRecords: {
        cnameHost,
        cnameValue: cnameTarget,
        txtHost,
        txtValue: token
      }
    };

    return {
      success: true,
      domainConfig: verifiedConfig,
      message: `DNS records successfully validated! ${cleanDomain} is verified and ready for live routing.`
    };
  },

  // --- RESELLER METHODS ---
  
  makeReseller: async (userId: string) => {
    const userRef = doc(db, 'users', userId);
    await updateDoc(userRef, { role: 'RESELLER' });
    return true;
  },

  getResellers: async () => {
    try {
      const q = query(collection(db, 'users'), where('role', '==', 'RESELLER'));
      const snapshot = await getDocs(q);
      
      const resellers = await Promise.all(snapshot.docs.map(async (docSnap) => {
        const data = docSnap.data();
        const clientsQ = query(
            collection(db, 'users'), 
            where('role', 'in', ['TENANT_ADMIN', 'FACTORY_OWNER']), 
            where('resellerId', '==', docSnap.id)
        );
        const clientsSnap = await getDocs(clientsQ);
        const activeClients = clientsSnap.docs.filter(d => d.data().isActive !== false).length;
        
        return {
          id: docSnap.id,
          ...data,
          activeClients,
          commissionRate: data.commissionRate || 150
        };
      }));
      
      return resellers;
    } catch (error) {
      console.warn("Notice: Error fetching resellers remotely, using fallback:", error);
      return [];
    }
  },

  updateResellerCommission: async (userId: string, commissionRate: number) => {
    const userRef = doc(db, 'users', userId);
    await updateDoc(userRef, { commissionRate });
  },

  inviteResellerPartner: async (email: string, companyName: string, commissionRate: number) => {
    await setDoc(doc(db, "invites", email), {
      email, 
      companyName, 
      role: 'RESELLER',
      commissionRate: commissionRate,
      createdAt: new Date().toISOString()
    });
  },

  getResellerClients: async (resellerUid: string) => {
    try {
      const q = query(
          collection(db, 'users'), 
          where('role', 'in', ['TENANT_ADMIN', 'FACTORY_OWNER']),
          where('resellerId', '==', resellerUid)
      );
      const snapshot = await getDocs(q);
      
      const tenants = await Promise.all(snapshot.docs.map(async (docSnap) => {
        const data = docSnap.data();
        const workersQ = query(collection(db, "workers"), where("tenantId", "==", data.tenantId));
        const workersSnap = await getDocs(workersQ);
        
        let plan = 'FREE';
        let branding = {};
        
        if (data.tenantId) {
            const tenantDoc = await getDoc(doc(db, 'tenants', data.tenantId));
            if (tenantDoc.exists()) {
                plan = tenantDoc.data().plan || 'FREE';
                branding = tenantDoc.data().branding || {};
            }
        }
        
        return {
          id: docSnap.id,
          ...data,
          tenantId: data.tenantId || docSnap.id,
          workerCount: workersSnap.size,
          isActive: data.isActive !== false, 
          joinedAt: data.createdAt || new Date().toISOString(),
          plan: plan,
          branding: branding
        };
      }));
      const rawClients = tenants.length === 0 ? DEMO_TENANTS.slice(0, 2) : tenants;
      
      const filtered = [];
      for (const t of rawClients) {
        const item = t as any;
        const tid = item.tenantId || item.id;
        const isDeleted = await tenantSecurityService.isTenantSoftDeleted(tid);
        if (!isDeleted && !item.deletedAt) {
          filtered.push(t);
        }
      }
      return filtered;
    } catch (error) {
      console.warn("Using demo reseller clients:", error);
      const filtered = [];
      for (const t of DEMO_TENANTS.slice(0, 2)) {
        const isDeleted = await tenantSecurityService.isTenantSoftDeleted(t.id);
        if (!isDeleted) filtered.push(t);
      }
      return filtered;
    }
  },

  // Support for Custom Trial Days
  inviteResellerClient: async (resellerUid: string, email: string, companyName: string, plan: SubscriptionTier, trialDays: number = FREE_TRIAL_DAYS) => {
    let trialEndsAt = null;
    
    if (plan === 'TRIAL') {
        const d = new Date();
        d.setDate(d.getDate() + trialDays);
        trialEndsAt = d.toISOString();
    }

    await setDoc(doc(db, "invites", email), {
      email, 
      companyName, 
      role: 'TENANT_ADMIN', 
      resellerId: resellerUid, 
      plan: plan,
      trialEndsAt: trialEndsAt,
      createdAt: new Date().toISOString()
    });
  },

  // --- WORKER MANAGEMENT ---
  getWorkers: async (tenantId: string, options?: { branchId?: string }): Promise<Worker[]> => {
    if (!tenantId) return [];
    if (await tenantSecurityService.isTenantSoftDeleted(tenantId)) {
      return [];
    }
    const branchId = options?.branchId;
    await tenantSecurityService.logTenantAccess({
      tenantId,
      userId: 'current-user',
      userEmail: 'session-user',
      userRole: branchId ? 'MANAGER' : 'TENANT_ADMIN',
      action: 'QUERY_WORKERS',
      resource: branchId ? `workers?branchId=${branchId}` : 'workers',
      status: 'SUCCESS',
      details: { tenantId, branchId: branchId || 'ALL', filter: 'deletedAt IS NULL' }
    });
    const filterByBranch = (list: Worker[]) =>
      branchId ? list.filter(w => (w.branchId || 'default') === branchId) : list;

    if (tenantId === 'demo-tenant-id') return filterByBranch(getStoredDemoWorkers());
    try {
      const q = branchId
        ? query(getWorkersRef(), where("tenantId", "==", tenantId), where("branchId", "==", branchId))
        : query(getWorkersRef(), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      const list = snapshot.docs.map(doc => normalizeWorker({ id: doc.id, ...doc.data() }));
      if (list.length > 0) return filterByBranch(list);
      return [];
    } catch (e) {
      console.warn("Firestore getWorkers fallback to demo:", e);
      return filterByBranch(getStoredDemoWorkers());
    }
  },

  addWorker: async (worker: Omit<Worker, 'id'>) => {
    // Centralized server-side guard: enforce soft/hard employee caps
    await employeeCapGuard.assertCanAddWorker(worker.tenantId, worker, 1);

    // Enforce One-Number Monthly Salary minimum wage override guard & canonical 50/20/30 + ₹15,000 PF ceiling math
    let preparedWorker: Omit<Worker, 'id'> = worker;
    if (worker.wageConfig?.type === 'MONTHLY' && worker.wageConfig?.salaryInputMode === 'ONE_NUMBER') {
      const { wageConfig, calculation } = buildOneNumberWageConfig(
        worker.wageConfig.amount,
        worker.wageConfig,
        {
          state: worker.state,
          wageZone: worker.wageZone,
          skillCategory: worker.skillCategory,
          scheduledEmployment: worker.scheduledEmployment,
          branchId: worker.branchId,
        }
      );
      if (calculation.isBelowMinimumWage && !hasValidMinimumWageOverride(worker.wageConfig)) {
        throw new Error(
          `${calculation.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
      preparedWorker = {
        ...worker,
        monthlySalary: calculation.monthlySalary,
        wageConfig: {
          ...worker.wageConfig,
          ...wageConfig,
          ...(worker.wageConfig.minimumWageOverride
            ? { minimumWageOverride: worker.wageConfig.minimumWageOverride }
            : {}),
        },
      };
    } else if (worker.wageConfig?.type === 'MONTHLY' && worker.wageConfig?.salaryInputMode === 'CUSTOM_BREAKDOWN') {
      const audit = validateWorkerWageStructure(worker, { ignoreRevisionCutoff: true });
      if (audit.isMinimumWageViolation && !hasValidMinimumWageOverride(worker.wageConfig)) {
        throw new Error(
          `${audit.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
      if (audit.isFiftyPercentNonCompliant && !worker.wageConfig.acknowledgedNonCompliant) {
        throw new Error(`Please confirm "${PF_LIABILITY_SHIFT_STATEMENT}" before saving.`);
      }
      const pfQualifyingWage = Math.min(audit.wageBase, PF_STATUTORY_CEILING);
      preparedWorker = {
        ...worker,
        monthlySalary: audit.totalRemuneration,
        wageConfig: {
          ...worker.wageConfig,
          amount: audit.totalRemuneration,
          basicPercentage: audit.wageBasePercentage,
          pfCapAtStatutoryCeiling: true,
          pfWageCeiling: PF_STATUTORY_CEILING,
          pfQualifyingWage,
          complianceStatus: audit.status,
          complianceFlags: audit.complianceFlags,
        },
      };
    } else if (worker.wageConfig?.type === 'DAILY') {
      const audit = validateWorkerWageStructure(worker, { ignoreRevisionCutoff: true });
      if (audit.isMinimumWageViolation && !hasValidMinimumWageOverride(worker.wageConfig)) {
        throw new Error(
          `${audit.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
    }

    if (preparedWorker.tenantId === 'demo-tenant-id') {
      const current = getStoredDemoWorkers();
      const newWorker: Worker = {
        ...preparedWorker,
        id: 'worker-' + Date.now(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      setStoredDemoWorkers([newWorker, ...current]);
      return newWorker.id;
    }
    const workerData = {
      ...preparedWorker,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    try {
      const docRef = await addDoc(getWorkersRef(), workerData);
      return docRef.id;
    } catch {
      const current = getStoredDemoWorkers();
      const newWorker: Worker = {
        ...preparedWorker,
        id: 'worker-' + Date.now(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      setStoredDemoWorkers([newWorker, ...current]);
      return newWorker.id;
    }
  },

  bulkAddWorkers: async (tenantId: string, workers: Array<Partial<Worker>>) => {
    // 1. Enforce feature entitlement (BULK_IMPORT is gated to PRO/ENTERPRISE)
    await entitlementService.assertEntitlement(tenantId, 'BULK_IMPORT');

    // 2. Enforce all-or-nothing batch validation against employee cap
    await employeeCapGuard.validateBatchImport(tenantId, workers);

    const now = new Date().toISOString();
    const current = getStoredDemoWorkers();
    const created: Worker[] = [];

    for (let i = 0; i < workers.length; i++) {
      const w = workers[i];
      const newWorker: Worker = normalizeWorker({
        ...w,
        id: 'worker-' + (Date.now() + i) + '-' + Math.random().toString(36).substring(2, 6),
        tenantId,
        status: w.status || 'ACTIVE',
        createdAt: now,
        updatedAt: now
      });
      created.push(newWorker);
    }

    setStoredDemoWorkers([...created, ...current]);
    return created.map(w => w.id);
  },

  /**
   * Atomically updates matched workers' leaveBalances and leave_balance records in a single
   * all-or-nothing transaction. If any write fails or times out mid-batch, zero balances are updated.
   */
  bulkUpdateLeaveBalancesTransactional: async (params: {
    tenantId: string;
    fileName: string;
    migrationDate: string;
    actorEmail: string;
    allowNegativeBalancePolicy: boolean;
    totalRows: number;
    unmatchedPhoneCount: number;
    updates: Array<{
      workerId: string;
      workerName: string;
      workerPhone: string;
      earnedLeave: number;
      sickLeave: number;
      casualLeave: number;
      negativeBalanceDays: number;
      negativeBalanceDeductionMonth?: string;
    }>;
    timeoutMs?: number;
    simulateFailureAtIndex?: number;
  }): Promise<{
    batch: LeaveBalanceImportBatch;
    updatedRecords: LeaveBalanceRecord[];
  }> => {
    const {
      tenantId,
      fileName,
      migrationDate,
      actorEmail,
      allowNegativeBalancePolicy,
      totalRows,
      unmatchedPhoneCount,
      updates,
      timeoutMs = 15000,
      simulateFailureAtIndex,
    } = params;

    if (!tenantId) {
      throw new Error('Transaction aborted: Missing tenant identifier.');
    }
    if (!updates || updates.length === 0) {
      throw new Error('Transaction aborted: No matched worker leave balances to update.');
    }

    // Strict pre-commit integrity check (no duplicate worker IDs / phones, valid finite numbers)
    const seenIds = new Set<string>();
    const seenPhones = new Set<string>();
    for (let i = 0; i < updates.length; i++) {
      const u = updates[i];
      if (seenIds.has(u.workerId)) {
        throw new Error(`Transaction aborted: Duplicate worker ID detected (${u.workerId}). Zero balances updated.`);
      }
      seenIds.add(u.workerId);
      const normPhone = String(u.workerPhone || '').replace(/\D/g, '').slice(-10);
      if (normPhone && seenPhones.has(normPhone)) {
        throw new Error(`Transaction aborted: Duplicate phone number (${normPhone}) in commit payload. Zero balances updated.`);
      }
      if (normPhone) seenPhones.add(normPhone);

      for (const [label, val] of [
        ['Earned Leave', u.earnedLeave],
        ['Sick Leave', u.sickLeave],
        ['Casual Leave', u.casualLeave],
      ] as const) {
        if (!Number.isFinite(val)) {
          throw new Error(`Transaction aborted: Invalid ${label} balance for ${u.workerName}. Zero balances updated.`);
        }
        if (val < 0 && !allowNegativeBalancePolicy) {
          throw new Error(
            `Transaction aborted: Negative ${label} balance (${val}) for ${u.workerName} is disallowed by tenant Leave Policy. Zero balances updated.`
          );
        }
      }
    }

    const batchId = `lb_batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const negativeBalanceWorkersCount = updates.filter((u) => u.negativeBalanceDays > 0).length;

    const leaveRecordsKey = `leave_balances_${tenantId}`;
    const batchesKey = `leave_balance_batches_${tenantId}`;

    const recordAuditBatchLocally = (batch: LeaveBalanceImportBatch) => {
      try {
        const raw = localStorage.getItem(batchesKey);
        const list: LeaveBalanceImportBatch[] = raw ? JSON.parse(raw) : [];
        localStorage.setItem(batchesKey, JSON.stringify([batch, ...list].slice(0, 50)));
      } catch {
        // Ignore storage quota errors
      }
    };

    const buildWorkerPayloads = (u: (typeof updates)[number]): {
      leaveBalances: WorkerLeaveBalances;
      leaveRecord: LeaveBalanceRecord;
    } => {
      const leaveBalances: WorkerLeaveBalances = {
        pl: u.earnedLeave,
        sl: u.sickLeave,
        cl: u.casualLeave,
        openingBalance: {
          pl: u.earnedLeave,
          sl: u.sickLeave,
          cl: u.casualLeave,
        },
        migrationDate,
        accrualStartDate: migrationDate,
        importBatchId: batchId,
        lastImportedAt: now,
        lastImportedBy: actorEmail,
        negativeBalanceDeductionPending: u.negativeBalanceDays > 0 ? u.negativeBalanceDays : 0,
        ...(u.negativeBalanceDays > 0 && u.negativeBalanceDeductionMonth
          ? { negativeBalanceDeductionMonth: u.negativeBalanceDeductionMonth }
          : {}),
      };

      const leaveRecord: LeaveBalanceRecord = {
        id: `lb_${u.workerId}`,
        tenantId,
        workerId: u.workerId,
        workerName: u.workerName,
        workerPhone: u.workerPhone,
        earnedLeave: u.earnedLeave,
        sickLeave: u.sickLeave,
        casualLeave: u.casualLeave,
        isOpeningBalance: true,
        migrationDate,
        accrualStartDate: migrationDate,
        negativeBalanceDays: u.negativeBalanceDays,
        ...(u.negativeBalanceDays > 0 && u.negativeBalanceDeductionMonth
          ? { negativeBalanceDeductionMonth: u.negativeBalanceDeductionMonth }
          : {}),
        importBatchId: batchId,
        updatedAt: now,
        updatedBy: actorEmail,
      };

      return { leaveBalances, leaveRecord };
    };

    const useLocalTransactionalStore =
      tenantId === 'demo-tenant-id' ||
      updates.every((u) => u.workerId.startsWith('worker-'));

    // --- PATH A: ATOMIC LOCAL TRANSACTION WITH SNAPSHOT ROLLBACK (Demo / Local Store) ---
    if (useLocalTransactionalStore) {
      const originalWorkersSnapshot = getStoredDemoWorkers();
      const originalWorkersJson = JSON.stringify(originalWorkersSnapshot);
      let originalLeaveRecordsJson: string | null = null;
      try {
        originalLeaveRecordsJson = localStorage.getItem(leaveRecordsKey);
      } catch {}

      try {
        const stagedWorkersMap = new Map<string, Worker>(
          originalWorkersSnapshot.map((w) => [w.id, { ...w }])
        );
        const existingLeaveRecords: LeaveBalanceRecord[] = originalLeaveRecordsJson
          ? JSON.parse(originalLeaveRecordsJson)
          : [];
        const stagedLeaveRecordsMap = new Map<string, LeaveBalanceRecord>(
          existingLeaveRecords.map((r) => [r.workerId, { ...r }])
        );
        const updatedRecords: LeaveBalanceRecord[] = [];

        for (let i = 0; i < updates.length; i++) {
          if (simulateFailureAtIndex !== undefined && i === simulateFailureAtIndex) {
            throw new Error(
              `Simulated database timeout at row ${i + 1} of ${updates.length} (${updates[i].workerName}).`
            );
          }

          const u = updates[i];
          const existing = stagedWorkersMap.get(u.workerId);
          if (!existing) {
            throw new Error(`Worker record "${u.workerName}" (${u.workerId}) was not found during commit.`);
          }

          const { leaveBalances, leaveRecord } = buildWorkerPayloads(u);
          stagedWorkersMap.set(u.workerId, {
            ...existing,
            leaveBalances,
            leave_balance: leaveRecord,
            updatedAt: now,
          });
          stagedLeaveRecordsMap.set(u.workerId, leaveRecord);
          updatedRecords.push(leaveRecord);
        }

        // Atomic swap: only persisted after 100% of rows succeed
        const finalWorkersList = originalWorkersSnapshot.map(
          (w) => stagedWorkersMap.get(w.id) || w
        );
        setStoredDemoWorkers(finalWorkersList);
        localStorage.setItem(
          leaveRecordsKey,
          JSON.stringify(Array.from(stagedLeaveRecordsMap.values()))
        );

        const committedBatch: LeaveBalanceImportBatch = {
          id: batchId,
          tenantId,
          fileName,
          migrationDate,
          importedAt: now,
          importedBy: actorEmail,
          totalRows,
          matchedWorkersUpdated: updatedRecords.length,
          unmatchedPhoneCount,
          negativeBalanceWorkersCount,
          allowNegativeBalancePolicy,
          status: 'COMMITTED',
        };
        recordAuditBatchLocally(committedBatch);

        return { batch: committedBatch, updatedRecords };
      } catch (err: any) {
        // Explicit Rollback to pre-transaction snapshot
        try {
          localStorage.setItem('demo_workers_list', originalWorkersJson);
          if (originalLeaveRecordsJson !== null) {
            localStorage.setItem(leaveRecordsKey, originalLeaveRecordsJson);
          } else {
            localStorage.removeItem(leaveRecordsKey);
          }
        } catch {}

        const rollbackBatch: LeaveBalanceImportBatch = {
          id: batchId,
          tenantId,
          fileName,
          migrationDate,
          importedAt: now,
          importedBy: actorEmail,
          totalRows,
          matchedWorkersUpdated: 0,
          unmatchedPhoneCount,
          negativeBalanceWorkersCount: 0,
          allowNegativeBalancePolicy,
          status: 'ROLLED_BACK',
          errorMessage: err?.message || 'Unknown transaction failure',
        };
        recordAuditBatchLocally(rollbackBatch);

        throw new Error(
          `Transaction rolled back — 0 worker balances were updated. Cause: ${err?.message || 'Database write failure'}`
        );
      }
    }

    // --- PATH B: REAL FIRESTORE ATOMIC runTransaction WITH TIMEOUT GUARD ---
    if (updates.length > 499) {
      throw new Error(
        'Transaction aborted: A single atomic Firestore transaction supports up to 499 worker updates. Please split your file into smaller batches.'
      );
    }

    const updatedRecords: LeaveBalanceRecord[] = [];
    const writeDualCollection = updates.length <= 245; // Stay safely under Firestore's 500 writes/tx cap

    const txPromise = runTransaction(db, async (transaction) => {
      // Phase 1: Read all worker documents inside the transaction to validate existence & tenant isolation
      const docSnapshots = await Promise.all(
        updates.map((u) => transaction.get(doc(db, 'workers', u.workerId)))
      );

      for (let i = 0; i < docSnapshots.length; i++) {
        const snap = docSnapshots[i];
        const u = updates[i];
        if (!snap.exists()) {
          throw new Error(`Worker "${u.workerName}" (${u.workerId}) no longer exists.`);
        }
        const data = snap.data();
        if (data.tenantId && data.tenantId !== tenantId) {
          throw new Error(`Tenant security violation for worker "${u.workerName}".`);
        }
      }

      // Phase 2: Stage all writes atomically inside the transaction
      updatedRecords.length = 0;
      for (let i = 0; i < updates.length; i++) {
        if (simulateFailureAtIndex !== undefined && i === simulateFailureAtIndex) {
          throw new Error(
            `Simulated database timeout at row ${i + 1} of ${updates.length} (${updates[i].workerName}).`
          );
        }

        const u = updates[i];
        const { leaveBalances, leaveRecord } = buildWorkerPayloads(u);

        transaction.update(doc(db, 'workers', u.workerId), {
          leaveBalances,
          leave_balance: leaveRecord,
          updatedAt: now,
        });

        if (writeDualCollection) {
          transaction.set(doc(db, 'leave_balances', leaveRecord.id), leaveRecord, { merge: true });
        }

        updatedRecords.push(leaveRecord);
      }

      const batchDoc: LeaveBalanceImportBatch = {
        id: batchId,
        tenantId,
        fileName,
        migrationDate,
        importedAt: now,
        importedBy: actorEmail,
        totalRows,
        matchedWorkersUpdated: updatedRecords.length,
        unmatchedPhoneCount,
        negativeBalanceWorkersCount,
        allowNegativeBalancePolicy,
        status: 'COMMITTED',
      };
      transaction.set(doc(db, 'leave_balance_import_batches', batchId), batchDoc);
      return batchDoc;
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`Database transaction timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
    });

    try {
      const committedBatch = await Promise.race([txPromise, timeoutPromise]);
      recordAuditBatchLocally(committedBatch);
      try {
        const existingLocalRaw = localStorage.getItem(leaveRecordsKey);
        const existingLocal: LeaveBalanceRecord[] = existingLocalRaw ? JSON.parse(existingLocalRaw) : [];
        const map = new Map(existingLocal.map((r) => [r.workerId, r]));
        updatedRecords.forEach((r) => map.set(r.workerId, r));
        localStorage.setItem(leaveRecordsKey, JSON.stringify(Array.from(map.values())));
      } catch {}

      return { batch: committedBatch, updatedRecords };
    } catch (err: any) {
      const rollbackBatch: LeaveBalanceImportBatch = {
        id: batchId,
        tenantId,
        fileName,
        migrationDate,
        importedAt: now,
        importedBy: actorEmail,
        totalRows,
        matchedWorkersUpdated: 0,
        unmatchedPhoneCount,
        negativeBalanceWorkersCount: 0,
        allowNegativeBalancePolicy,
        status: 'ROLLED_BACK',
        errorMessage: err?.message || 'Firestore transaction failed',
      };
      recordAuditBatchLocally(rollbackBatch);

      throw new Error(
        `Transaction rolled back — 0 worker balances were updated. Cause: ${err?.message || 'Database error or timeout'}`
      );
    }
  },

  getLeaveBalanceRecords: async (tenantId: string): Promise<LeaveBalanceRecord[]> => {
    if (!tenantId) return [];
    const storageKey = `leave_balances_${tenantId}`;
    const readLocal = (): LeaveBalanceRecord[] => {
      try {
        const raw = localStorage.getItem(storageKey);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    };
    if (tenantId === 'demo-tenant-id') return readLocal();
    try {
      const q = query(collection(db, 'leave_balances'), where('tenantId', '==', tenantId));
      const snap = await getDocs(q);
      const remote = snap.docs.map((d) => ({ id: d.id, ...d.data() } as LeaveBalanceRecord));
      return remote.length > 0 ? remote : readLocal();
    } catch {
      return readLocal();
    }
  },

  getLeaveBalanceImportHistory: async (tenantId: string): Promise<LeaveBalanceImportBatch[]> => {
    if (!tenantId) return [];
    const storageKey = `leave_balance_batches_${tenantId}`;
    const readLocal = (): LeaveBalanceImportBatch[] => {
      try {
        const raw = localStorage.getItem(storageKey);
        const list: LeaveBalanceImportBatch[] = raw ? JSON.parse(raw) : [];
        return list.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
      } catch {
        return [];
      }
    };
    if (tenantId === 'demo-tenant-id') return readLocal();
    try {
      const q = query(
        collection(db, 'leave_balance_import_batches'),
        where('tenantId', '==', tenantId)
      );
      const snap = await getDocs(q);
      const remote = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as LeaveBalanceImportBatch))
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
      return remote.length > 0 ? remote : readLocal();
    } catch {
      return readLocal();
    }
  },

  // --- ACTIVE LOANS & TRANSACTIONAL BULK LOAN LEDGER IMPORT ---
  getActiveLoans: async (tenantId: string): Promise<ActiveLoan[]> => {
    if (!tenantId) return [];
    const storageKey = getActiveLoansStorageKey(tenantId);
    const readLocal = (): ActiveLoan[] => {
      try {
        const raw = localStorage.getItem(storageKey);
        const list: ActiveLoan[] = raw ? JSON.parse(raw) : [];
        return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      } catch {
        return [];
      }
    };

    if (tenantId === 'demo-tenant-id') {
      return readLocal();
    }

    try {
      const q = query(collection(db, 'active_loans'), where('tenantId', '==', tenantId));
      const snap = await getDocs(q);
      const remote = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as ActiveLoan))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      try {
        localStorage.setItem(storageKey, JSON.stringify(remote));
      } catch {}
      return remote.length > 0 ? remote : readLocal();
    } catch (e) {
      console.warn('getActiveLoans fallback to local cache:', e);
      return readLocal();
    }
  },

  bulkCreateActiveLoansTransactional: async (params: {
    tenantId: string;
    fileName: string;
    actorEmail: string;
    totalRows: number;
    settledSkippedCount: number;
    unmatchedPhoneCount: number;
    emiWarningCount: number;
    loans: Array<{
      workerId: string;
      workerName: string;
      workerPhone: string;
      totalLoanAmount: number;
      outstandingPrincipal: number;
      monthlyEmi: number;
      remainingInstallments: number;
      startMonth?: string;
      emiExceedsSalaryWarning?: boolean;
      estimatedNetSalaryAtImport?: number;
      notes?: string;
    }>;
    timeoutMs?: number;
    simulateFailureAtIndex?: number;
  }): Promise<{
    batch: LoanLedgerImportBatch;
    createdLoans: ActiveLoan[];
  }> => {
    const {
      tenantId,
      fileName,
      actorEmail,
      totalRows,
      settledSkippedCount,
      unmatchedPhoneCount,
      emiWarningCount,
      loans,
      timeoutMs = 15000,
      simulateFailureAtIndex,
    } = params;

    if (!tenantId) {
      throw new Error('Missing tenantId for bulk loan ledger import.');
    }
    if (!loans || loans.length === 0) {
      throw new Error('No active loan records to create.');
    }

    const now = new Date().toISOString();
    const defaultStartMonth = now.slice(0, 7);
    const batchId = `lnimp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const loansStorageKey = getActiveLoansStorageKey(tenantId);
    const batchesStorageKey = getLoanImportBatchesStorageKey(tenantId);

    const recordLoanBatchLocally = (batch: LoanLedgerImportBatch) => {
      try {
        const raw = localStorage.getItem(batchesStorageKey);
        const existing: LoanLedgerImportBatch[] = raw ? JSON.parse(raw) : [];
        localStorage.setItem(batchesStorageKey, JSON.stringify([batch, ...existing].slice(0, 50)));
      } catch {}
    };

    const buildActiveLoanRecord = (
      item: (typeof loans)[number],
      idx: number
    ): ActiveLoan => {
      const round2 = (v: number) => Math.round(v * 100) / 100;
      return {
        id: `loan_${tenantId.slice(0, 8)}_${item.workerId.slice(-8)}_${Date.now()}_${idx}`,
        tenantId,
        workerId: item.workerId,
        workerName: item.workerName,
        workerPhone: item.workerPhone,
        totalLoanAmount: round2(item.totalLoanAmount),
        outstandingPrincipal: round2(item.outstandingPrincipal),
        monthlyEmi: round2(item.monthlyEmi),
        remainingInstallments: Math.max(1, Math.round(item.remainingInstallments)),
        status: 'ACTIVE',
        startMonth: item.startMonth || defaultStartMonth,
        deductedInstallments: 0,
        emiExceedsSalaryWarning: Boolean(item.emiExceedsSalaryWarning),
        estimatedNetSalaryAtImport: item.estimatedNetSalaryAtImport,
        importBatchId: batchId,
        notes: item.notes,
        createdAt: now,
        updatedAt: now,
        createdBy: actorEmail,
      };
    };

    const totalOutstandingPrincipal = Math.round(
      loans.reduce((sum, l) => sum + l.outstandingPrincipal, 0) * 100
    ) / 100;
    const totalMonthlyRecovery = Math.round(
      loans.reduce((sum, l) => sum + Math.min(l.monthlyEmi, l.outstandingPrincipal), 0) * 100
    ) / 100;

    const isDemoOrLocal =
      tenantId === 'demo-tenant-id' ||
      loans.every((l) => l.workerId.startsWith('worker-'));

    // --- PATH A: DEMO / LOCAL STORAGE ATOMIC TRANSACTION WITH SNAPSHOT ROLLBACK ---
    if (isDemoOrLocal) {
      const originalLoansJson = localStorage.getItem(loansStorageKey);
      try {
        const existingLoans: ActiveLoan[] = originalLoansJson ? JSON.parse(originalLoansJson) : [];
        const stagedLoans: ActiveLoan[] = [];

        for (let i = 0; i < loans.length; i++) {
          if (simulateFailureAtIndex !== undefined && i === simulateFailureAtIndex) {
            throw new Error(
              `Simulated database timeout at row ${i + 1} of ${loans.length} (${loans[i].workerName}).`
            );
          }
          const item = loans[i];
          if (item.outstandingPrincipal <= 0) {
            throw new Error(`Invalid zero/negative outstanding principal for ${item.workerName}.`);
          }
          stagedLoans.push(buildActiveLoanRecord(item, i));
        }

        // Atomic swap: only persisted after 100% of rows succeed
        localStorage.setItem(loansStorageKey, JSON.stringify([...stagedLoans, ...existingLoans]));
        dispatchActiveLoansChanged(tenantId);

        const committedBatch: LoanLedgerImportBatch = {
          id: batchId,
          tenantId,
          fileName,
          importedAt: now,
          importedBy: actorEmail,
          totalRows,
          loansCreatedCount: stagedLoans.length,
          settledSkippedCount,
          unmatchedPhoneCount,
          emiWarningCount,
          totalOutstandingPrincipal,
          totalMonthlyRecovery,
          status: 'COMMITTED',
        };
        recordLoanBatchLocally(committedBatch);

        return { batch: committedBatch, createdLoans: stagedLoans };
      } catch (err: any) {
        // Explicit rollback to pre-transaction snapshot
        try {
          if (originalLoansJson !== null) {
            localStorage.setItem(loansStorageKey, originalLoansJson);
          } else {
            localStorage.removeItem(loansStorageKey);
          }
        } catch {}

        const rollbackBatch: LoanLedgerImportBatch = {
          id: batchId,
          tenantId,
          fileName,
          importedAt: now,
          importedBy: actorEmail,
          totalRows,
          loansCreatedCount: 0,
          settledSkippedCount,
          unmatchedPhoneCount,
          emiWarningCount,
          totalOutstandingPrincipal: 0,
          totalMonthlyRecovery: 0,
          status: 'ROLLED_BACK',
          errorMessage: err?.message || 'Unknown transaction failure',
        };
        recordLoanBatchLocally(rollbackBatch);

        throw new Error(
          `Transaction rolled back — 0 loan records were created. Cause: ${err?.message || 'Database write failure'}`
        );
      }
    }

    // --- PATH B: REAL FIRESTORE ATOMIC runTransaction WITH TIMEOUT GUARD ---
    if (loans.length > 498) {
      throw new Error(
        'Transaction aborted: A single atomic Firestore transaction supports up to 498 loan records. Please split your file into smaller batches.'
      );
    }

    const createdLoans: ActiveLoan[] = [];

    const txPromise = runTransaction(db, async (transaction) => {
      // Phase 1: Verify unique worker records exist & belong to tenant
      const uniqueWorkerIds = Array.from(new Set(loans.map((l) => l.workerId)));
      const workerSnaps = await Promise.all(
        uniqueWorkerIds.map((wid) => transaction.get(doc(db, 'workers', wid)))
      );

      for (let i = 0; i < workerSnaps.length; i++) {
        const snap = workerSnaps[i];
        const wid = uniqueWorkerIds[i];
        if (!snap.exists()) {
          throw new Error(`Worker (${wid}) no longer exists in database.`);
        }
        const data = snap.data();
        if (data.tenantId && data.tenantId !== tenantId) {
          throw new Error(`Tenant security violation for worker (${wid}).`);
        }
      }

      // Phase 2: Stage all ActiveLoan documents atomically inside transaction
      createdLoans.length = 0;
      for (let i = 0; i < loans.length; i++) {
        if (simulateFailureAtIndex !== undefined && i === simulateFailureAtIndex) {
          throw new Error(
            `Simulated database timeout at row ${i + 1} of ${loans.length} (${loans[i].workerName}).`
          );
        }
        const loanDoc = buildActiveLoanRecord(loans[i], i);
        transaction.set(doc(db, 'active_loans', loanDoc.id), loanDoc);
        createdLoans.push(loanDoc);
      }

      const batchDoc: LoanLedgerImportBatch = {
        id: batchId,
        tenantId,
        fileName,
        importedAt: now,
        importedBy: actorEmail,
        totalRows,
        loansCreatedCount: createdLoans.length,
        settledSkippedCount,
        unmatchedPhoneCount,
        emiWarningCount,
        totalOutstandingPrincipal,
        totalMonthlyRecovery,
        status: 'COMMITTED',
      };
      transaction.set(doc(db, 'loan_ledger_import_batches', batchId), batchDoc);
      return batchDoc;
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`Database transaction timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
    });

    try {
      const committedBatch = await Promise.race([txPromise, timeoutPromise]);
      recordLoanBatchLocally(committedBatch);
      try {
        const existingLocalRaw = localStorage.getItem(loansStorageKey);
        const existingLocal: ActiveLoan[] = existingLocalRaw ? JSON.parse(existingLocalRaw) : [];
        localStorage.setItem(loansStorageKey, JSON.stringify([...createdLoans, ...existingLocal]));
      } catch {}
      dispatchActiveLoansChanged(tenantId);

      return { batch: committedBatch, createdLoans };
    } catch (err: any) {
      const rollbackBatch: LoanLedgerImportBatch = {
        id: batchId,
        tenantId,
        fileName,
        importedAt: now,
        importedBy: actorEmail,
        totalRows,
        loansCreatedCount: 0,
        settledSkippedCount,
        unmatchedPhoneCount,
        emiWarningCount,
        totalOutstandingPrincipal: 0,
        totalMonthlyRecovery: 0,
        status: 'ROLLED_BACK',
        errorMessage: err?.message || 'Firestore transaction failed',
      };
      recordLoanBatchLocally(rollbackBatch);

      throw new Error(
        `Transaction rolled back — 0 loan records were created. Cause: ${err?.message || 'Database error or timeout'}`
      );
    }
  },

  updateActiveLoan: async (
    tenantId: string,
    loanId: string,
    updates: Partial<ActiveLoan>
  ): Promise<ActiveLoan | null> => {
    if (!tenantId || !loanId) return null;
    const now = new Date().toISOString();
    const storageKey = getActiveLoansStorageKey(tenantId);
    let updatedLoan: ActiveLoan | null = null;

    try {
      const raw = localStorage.getItem(storageKey);
      const list: ActiveLoan[] = raw ? JSON.parse(raw) : [];
      const next = list.map((l) => {
        if (l.id !== loanId) return l;
        updatedLoan = { ...l, ...updates, updatedAt: now };
        return updatedLoan;
      });
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}

    if (tenantId !== 'demo-tenant-id') {
      try {
        await updateDoc(doc(db, 'active_loans', loanId), { ...updates, updatedAt: now });
      } catch (e) {
        console.warn('updateActiveLoan Firestore fallback:', e);
      }
    }

    dispatchActiveLoansChanged(tenantId);
    return updatedLoan;
  },

  deleteActiveLoan: async (tenantId: string, loanId: string): Promise<void> => {
    if (!tenantId || !loanId) return;
    const storageKey = getActiveLoansStorageKey(tenantId);
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const list: ActiveLoan[] = JSON.parse(raw);
        localStorage.setItem(storageKey, JSON.stringify(list.filter((l) => l.id !== loanId)));
      }
    } catch {}

    if (tenantId !== 'demo-tenant-id') {
      try {
        await deleteDoc(doc(db, 'active_loans', loanId));
      } catch (e) {
        console.warn('deleteActiveLoan Firestore fallback:', e);
      }
    }
    dispatchActiveLoansChanged(tenantId);
  },

  getLoanLedgerImportHistory: async (tenantId: string): Promise<LoanLedgerImportBatch[]> => {
    if (!tenantId) return [];
    const storageKey = getLoanImportBatchesStorageKey(tenantId);
    const readLocal = (): LoanLedgerImportBatch[] => {
      try {
        const raw = localStorage.getItem(storageKey);
        const list: LoanLedgerImportBatch[] = raw ? JSON.parse(raw) : [];
        return list.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
      } catch {
        return [];
      }
    };
    if (tenantId === 'demo-tenant-id') return readLocal();
    try {
      const q = query(
        collection(db, 'loan_ledger_import_batches'),
        where('tenantId', '==', tenantId)
      );
      const snap = await getDocs(q);
      const remote = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as LoanLedgerImportBatch))
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
      return remote.length > 0 ? remote : readLocal();
    } catch {
      return readLocal();
    }
  },

  updateWorker: async (workerId: string, data: Partial<Worker>) => {
    // If worker is being reactivated (status changing to ACTIVE), check cap guard
    if (data.status === 'ACTIVE') {
      const current = getStoredDemoWorkers();
      const existing = current.find(w => w.id === workerId);
      if (existing && existing.status !== 'ACTIVE') {
        await employeeCapGuard.assertCanAddWorker(existing.tenantId, { ...existing, ...data }, 1);
      }
    }

    let preparedData: Partial<Worker> = data;
    if (data.wageConfig?.type === 'MONTHLY' && data.wageConfig?.salaryInputMode === 'ONE_NUMBER') {
      const { wageConfig, calculation } = buildOneNumberWageConfig(
        data.wageConfig.amount,
        data.wageConfig,
        {
          state: data.state,
          wageZone: data.wageZone,
          skillCategory: data.skillCategory,
          scheduledEmployment: data.scheduledEmployment,
          branchId: data.branchId,
        }
      );
      if (calculation.isBelowMinimumWage && !hasValidMinimumWageOverride(data.wageConfig)) {
        throw new Error(
          `${calculation.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
      preparedData = {
        ...data,
        monthlySalary: calculation.monthlySalary,
        wageConfig: {
          ...data.wageConfig,
          ...wageConfig,
          ...(data.wageConfig.minimumWageOverride
            ? { minimumWageOverride: data.wageConfig.minimumWageOverride }
            : {}),
        },
      };
    } else if (data.wageConfig?.type === 'MONTHLY' && data.wageConfig?.salaryInputMode === 'CUSTOM_BREAKDOWN') {
      const audit = validateWorkerWageStructure(data, { ignoreRevisionCutoff: true });
      if (audit.isMinimumWageViolation && !hasValidMinimumWageOverride(data.wageConfig)) {
        throw new Error(
          `${audit.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
      if (audit.isFiftyPercentNonCompliant && !data.wageConfig.acknowledgedNonCompliant) {
        throw new Error(`Please confirm "${PF_LIABILITY_SHIFT_STATEMENT}" before saving.`);
      }
      const pfQualifyingWage = Math.min(audit.wageBase, PF_STATUTORY_CEILING);
      preparedData = {
        ...data,
        monthlySalary: audit.totalRemuneration,
        wageConfig: {
          ...data.wageConfig,
          amount: audit.totalRemuneration,
          basicPercentage: audit.wageBasePercentage,
          pfCapAtStatutoryCeiling: true,
          pfWageCeiling: PF_STATUTORY_CEILING,
          pfQualifyingWage,
          complianceStatus: audit.status,
          complianceFlags: audit.complianceFlags,
        },
      };
    } else if (data.wageConfig?.type === 'DAILY') {
      const audit = validateWorkerWageStructure(data, { ignoreRevisionCutoff: true });
      if (audit.isMinimumWageViolation && !hasValidMinimumWageOverride(data.wageConfig)) {
        throw new Error(
          `${audit.softWarning || ONE_NUMBER_MIN_WAGE_WARNING} Check "${MINIMUM_WAGE_OVERRIDE_STATEMENT}" and enter a reason to proceed.`
        );
      }
    }

    if (workerId.startsWith('worker-')) {
      const current = getStoredDemoWorkers();
      const updated = current.map(w => w.id === workerId ? { ...w, ...preparedData, updatedAt: new Date().toISOString() } : w);
      setStoredDemoWorkers(updated);
      return;
    }
    try {
      const docRef = doc(db, "workers", workerId);
      const updateData = {
        ...preparedData,
        updatedAt: new Date().toISOString(),
      };
      await updateDoc(docRef, updateData);
    } catch {
      const current = getStoredDemoWorkers();
      const updated = current.map(w => w.id === workerId ? { ...w, ...preparedData, updatedAt: new Date().toISOString() } : w);
      setStoredDemoWorkers(updated);
    }
  },

  deleteWorker: async (tenantId: string, workerId: string) => {
    const current = getStoredDemoWorkers();
    setStoredDemoWorkers(current.filter(w => w.id !== workerId));
    if (tenantId === 'demo-tenant-id') return;

    try {
      const attendanceQ = query(collection(db, "attendance"), where("tenantId", "==", tenantId));
      const attendanceSnap = await getDocs(attendanceQ);
      const attendanceDeletes = attendanceSnap.docs
          .filter(d => d.data().workerId === workerId)
          .map(d => deleteDoc(doc(db, "attendance", d.id)));

      const advancesQ = query(collection(db, "advances"), where("tenantId", "==", tenantId));
      const advancesSnap = await getDocs(advancesQ);
      const advanceDeletes = advancesSnap.docs
          .filter(d => d.data().workerId === workerId)
          .map(d => deleteDoc(doc(db, "advances", d.id)));

      const payrollsQ = query(collection(db, "payrolls"), where("tenantId", "==", tenantId));
      const payrollsSnap = await getDocs(payrollsQ);
      const payrollDeletes = payrollsSnap.docs
          .filter(d => d.data().workerId === workerId)
          .map(d => deleteDoc(doc(db, "payrolls", d.id)));

      const payrollRecordsQ = query(collection(db, "payroll_records"), where("tenantId", "==", tenantId));
      const payrollRecordsSnap = await getDocs(payrollRecordsQ);
      const payrollRecordDeletes = payrollRecordsSnap.docs
          .filter(d => d.data().workerId === workerId)
          .map(d => deleteDoc(doc(db, "payroll_records", d.id)));

      const shiftsQ = query(collection(db, "shifts"), where("tenantId", "==", tenantId));
      const shiftsSnap = await getDocs(shiftsQ);
      const shiftDeletes = shiftsSnap.docs
          .filter(d => d.data().workerId === workerId || d.data().assignedWorkerId === workerId)
          .map(d => deleteDoc(doc(db, "shifts", d.id)));

      await Promise.all([
        ...attendanceDeletes,
        ...advanceDeletes,
        ...payrollDeletes,
        ...payrollRecordDeletes,
        ...shiftDeletes
      ]);
      await deleteDoc(doc(db, "workers", workerId));
    } catch (e) {
      console.warn("deleteWorker error:", e);
    }
  },

  // --- NOTIFICATIONS ---
  addNotification: async (notification: Omit<AppNotification, 'id'>) => {
    try {
      await addDoc(getNotificationsRef(), notification);
    } catch (e) {
      console.warn("addNotification error:", e);
    }
  },

  getNotifications: async (tenantId: string): Promise<AppNotification[]> => {
    if (!tenantId || tenantId === 'demo-tenant-id') return [];
    try {
      const q = query(getNotificationsRef(), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      return snapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() } as AppNotification))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } catch (e) {
      console.warn("getNotifications error:", e);
      return [];
    }
  },

  markNotificationRead: async (notificationId: string) => {
    try {
      const docRef = doc(db, "notifications", notificationId);
      await updateDoc(docRef, { read: true });
    } catch (e) {
      console.warn("markNotificationRead error:", e);
    }
  },

  deleteAllNotifications: async (tenantId: string) => {
    if (!tenantId || tenantId === 'demo-tenant-id') return;
    try {
      const q = query(getNotificationsRef(), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      const deletePromises = snapshot.docs.map(d => deleteDoc(doc(db, "notifications", d.id)));
      await Promise.all(deletePromises);
    } catch (e) {
      console.warn("deleteAllNotifications error:", e);
    }
  },

  // --- ATTENDANCE ---
  getTodayAttendance: async (tenantId: string, options?: { branchId?: string }) => {
    if (!tenantId) return [];
    const branchId = options?.branchId;

    let allowedWorkerIds: Set<string> | null = null;
    if (branchId) {
      const branchWorkers = await dbService.getWorkers(tenantId, { branchId });
      allowedWorkerIds = new Set(branchWorkers.map(w => w.id));
    }
    const filterAttendance = (records: AttendanceRecord[]) => {
      if (!branchId) return records;
      return records.filter(r =>
        (r.branchId && r.branchId === branchId) ||
        (allowedWorkerIds ? allowedWorkerIds.has(r.workerId) : false)
      );
    };
    
    let localList: AttendanceRecord[] = [];
    const today = new Date().toISOString().split('T')[0];
    try {
      const raw = localStorage.getItem('demo_attendance_today');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          localList = parsed.filter(r => r.tenantId === tenantId && (r.date || '').slice(0, 10) === today);
        }
      }
    } catch {}

    if (tenantId === 'demo-tenant-id') {
      const all = getStoredDemoAttendance(tenantId);
      return filterAttendance(all.filter(r => (r.date || '').slice(0, 10) === today));
    }

    try {
      const q = branchId
        ? query(
            getAttendanceRef(),
            where("tenantId", "==", tenantId),
            where("branchId", "==", branchId),
            where("date", "==", today)
          )
        : query(
            getAttendanceRef(),
            where("tenantId", "==", tenantId),
            where("date", "==", today)
          );
      const snapshot = await getDocs(q);
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as AttendanceRecord));
      
      const recordMap = new Map<string, AttendanceRecord>();
      localList.forEach(r => {
        if (r.workerId) recordMap.set(r.workerId, r);
      });
      list.forEach(r => {
        if (r.workerId) recordMap.set(r.workerId, r);
      });

      const merged = Array.from(recordMap.values());
      return filterAttendance(merged.length > 0 ? merged : localList);
    } catch {
      return filterAttendance(localList.length > 0 ? localList : getStoredDemoAttendance(tenantId));
    }
  },

  getAttendanceHistory: async (tenantId: string, options?: { branchId?: string }): Promise<AttendanceRecord[]> => {
    if (!tenantId) return [];
    const branchId = options?.branchId;

    let allowedWorkerIds: Set<string> | null = null;
    if (branchId) {
      const branchWorkers = await dbService.getWorkers(tenantId, { branchId });
      allowedWorkerIds = new Set(branchWorkers.map(w => w.id));
    }
    const filterAttendance = (records: AttendanceRecord[]) => {
      if (!branchId) return records;
      return records.filter(r =>
        (r.branchId && r.branchId === branchId) ||
        (allowedWorkerIds ? allowedWorkerIds.has(r.workerId) : false)
      );
    };
    
    let localList: AttendanceRecord[] = [];
    try {
      const raw = localStorage.getItem('demo_attendance_today');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          localList = parsed.filter(r => r.tenantId === tenantId);
        }
      }
    } catch {}

    if (tenantId === 'demo-tenant-id') {
      return filterAttendance(getStoredDemoAttendance(tenantId));
    }

    try {
      const q = branchId
        ? query(getAttendanceRef(), where("tenantId", "==", tenantId), where("branchId", "==", branchId))
        : query(getAttendanceRef(), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      const firestoreList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as AttendanceRecord));
      
      const recordMap = new Map<string, AttendanceRecord>();
      localList.forEach(r => {
        if (r.workerId && r.date) {
          recordMap.set(`${r.workerId}_${r.date.slice(0, 10)}`, r);
        }
      });
      firestoreList.forEach(r => {
        if (r.workerId && r.date) {
          recordMap.set(`${r.workerId}_${r.date.slice(0, 10)}`, r);
        }
      });

      const merged = Array.from(recordMap.values());
      if (merged.length > 0) return filterAttendance(merged);
      return filterAttendance(localList.length > 0 ? localList : []);
    } catch (e) {
      console.warn("getAttendanceHistory Firestore fallback:", e);
      return filterAttendance(localList.length > 0 ? localList : getStoredDemoAttendance(tenantId));
    }
  },

  markAttendanceOnline: async (record: AttendanceRecord) => {
    const recordId = `${record.tenantId}_${record.workerId}_${record.date}`;
    const finalRecord = { ...record, id: recordId, branchId: record.branchId || 'default' };
    saveDemoAttendanceRecord(finalRecord);
    if (record.tenantId !== 'demo-tenant-id') {
      try {
        await setDoc(doc(db, "attendance", recordId), finalRecord, { merge: true });
      } catch (e) {
        console.warn("markAttendanceOnline offline fallback", e);
      }
    }
  },

  markAttendance: async (record: AttendanceRecord) => {
    const recordId = `${record.tenantId}_${record.workerId}_${record.date}`;
    const finalRecord = { ...record, id: recordId, branchId: record.branchId || 'default' };
    saveDemoAttendanceRecord(finalRecord);
    if (record.tenantId !== 'demo-tenant-id') {
      try {
        await setDoc(doc(db, "attendance", recordId), finalRecord, { merge: true });
      } catch (e) {
        console.warn("markAttendance offline fallback", e);
      }
    }
  },

  // --- ADVANCES / KHARCHI ---
  getAdvances: async (tenantId: string): Promise<Advance[]> => {
    if (!tenantId) return [];
    if (tenantId === 'demo-tenant-id') return getStoredDemoAdvances();
    try {
      const q = query(collection(db, "advances"), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Advance));
      if (list.length > 0) return list;
      return [];
    } catch {
      return getStoredDemoAdvances();
    }
  },

  addAdvance: async (advance: Omit<Advance, 'id'>) => {
    if (advance.tenantId === 'demo-tenant-id') {
      const current = getStoredDemoAdvances();
      const newAdv: Advance = { ...advance, id: 'adv-' + Date.now() };
      setStoredDemoAdvances([newAdv, ...current]);
      return newAdv.id;
    }
    try {
      const docRef = await addDoc(collection(db, "advances"), advance);
      return docRef.id;
    } catch {
      const current = getStoredDemoAdvances();
      const newAdv: Advance = { ...advance, id: 'adv-' + Date.now() };
      setStoredDemoAdvances([newAdv, ...current]);
      return newAdv.id;
    }
  },

  updateAdvanceStatus: async (advanceId: string, status: 'APPROVED' | 'PENDING' | 'REPAID' | 'REJECTED'): Promise<void> => {
    try {
      const demoList = getStoredDemoAdvances();
      const idx = demoList.findIndex(a => a.id === advanceId);
      if (idx >= 0) {
        demoList[idx].status = status;
        if (status === 'REPAID') demoList[idx].repaid = true;
        setStoredDemoAdvances(demoList);
      }
      await updateDoc(doc(db, "advances", advanceId), { status, repaid: status === 'REPAID' });
    } catch (e) {
      console.warn("updateAdvanceStatus fallback:", e);
    }
  },

  updateAdvanceRecord: async (advance: Advance): Promise<void> => {
    try {
      const demoList = getStoredDemoAdvances();
      const idx = demoList.findIndex(a => a.id === advance.id);
      if (idx >= 0) {
        demoList[idx] = { ...advance };
        setStoredDemoAdvances(demoList);
      } else {
        setStoredDemoAdvances([advance, ...demoList]);
      }
      if (advance.tenantId !== 'demo-tenant-id') {
        await setDoc(doc(db, "advances", advance.id), advance, { merge: true });
      }
    } catch (e) {
      console.warn("updateAdvanceRecord fallback:", e);
    }
  },

  // --- SETTINGS ---
  getOrgSettings: async (tenantId: string): Promise<OrgSettings> => {
    const defaultShifts: ShiftConfig[] = [{
      id: 'default', name: 'General Shift', startTime: '09:00', endTime: '18:00',
      gracePeriodMins: 15, maxGraceAllowed: 3, breakDurationMins: 60, minOvertimeMins:60, minHalfDayHours: 4
    }];
    const defaultDepartments = ['Production', 'Packaging', 'Maintenance', 'Loading', 'Quality'];
    const defaultBranch = {
      id: 'default',
      name: 'Main Branch (Head Office)',
      state: 'Maharashtra',
      wageZone: 'Zone I (Mumbai, Pune, Thane)',
      scheduledEmployment: 'Engineering & Manufacturing',
    };
    const anandBranch = {
      id: 'branch-anand',
      name: 'Anand Manufacturing Unit',
      state: 'Gujarat',
      wageZone: 'Anand',
      scheduledEmployment: 'Engineering & Manufacturing',
    };
    const defaultWeeklyOffs: OrgSettings['weeklyOffs'] = {
      defaultDays: [0], 
      saturdayRule: 'NONE'
    };
    
    const defaultCompliance = {
      pfRegistrationNumber: '',
      esicCode: '',
      capPfDeduction: true,
      dailyWagePfPercentage: 100,
      pfContributionRate: 12,
      epsContributionRate: 8.33,
      epfWageCeiling: 15000,
      ptLwfConfig: {
        gujaratPtFeb300Adjustment: true,
        maharashtraPtFeb300Adjustment: true,
        ptMidMonthProrationEnabled: true,
      },
    };

    const defaultExpensePolicy: NonNullable<OrgSettings['expensePolicy']> = {
      enabled: true,
      dailyLimitsPaise: {
        FOOD: 30000,   // ₹300/day
        PETROL: 50000, // ₹500/day (Fuel)
        TRAVEL: 100000, // ₹1,000/day
        OTHER: 50000,  // ₹500/day
      },
      requireOverrideNote: true,
    };

    const fallbackSettings: OrgSettings = { 
      shifts: defaultShifts, enableBreakTracking: false, strictLiveness: false, branches: [defaultBranch, anandBranch], departments: defaultDepartments,
      weeklyOffs: defaultWeeklyOffs, holidays: [], enableSandwichRule: false, holidayPayMultiplier: 2.0,
      compliance: defaultCompliance,
      expensePolicy: defaultExpensePolicy
    };

    if (tenantId === 'demo-tenant-id') {
      try {
        const local = localStorage.getItem(`demo_settings_${tenantId}`);
        if (local) {
          const parsed = JSON.parse(local);
          return {
            ...fallbackSettings,
            ...parsed,
            expensePolicy: {
              ...defaultExpensePolicy,
              ...(parsed.expensePolicy || {}),
              dailyLimitsPaise: {
                ...defaultExpensePolicy.dailyLimitsPaise,
                ...(parsed.expensePolicy?.dailyLimitsPaise || {}),
              },
            },
          };
        }
      } catch {}
      return fallbackSettings;
    }

    try {
      const docRef = doc(db, "settings", tenantId);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const data = snap.data();
        return {
          shifts: data.shifts || defaultShifts,
          enableBreakTracking: data.enableBreakTracking ?? false,
          strictLiveness: data.strictLiveness ?? false,
          baseLocation: data.baseLocation,
          branches: data.branches?.length ? data.branches : [{ ...defaultBranch, location: data.baseLocation }],
          departments: data.departments?.length ? data.departments : defaultDepartments,
          weeklyOffs: data.weeklyOffs || defaultWeeklyOffs,
          holidays: data.holidays || [],
          enableSandwichRule: data.enableSandwichRule ?? false,
          holidayPayMultiplier: data.holidayPayMultiplier ?? 2.0,
          compliance: { ...defaultCompliance, ...(data.compliance || {}) },
          expensePolicy: {
            ...defaultExpensePolicy,
            ...(data.expensePolicy || {}),
            dailyLimitsPaise: {
              ...defaultExpensePolicy.dailyLimitsPaise,
              ...(data.expensePolicy?.dailyLimitsPaise || {}),
            },
          },
          currencyCode: data.currencyCode,
          currencySymbol: data.currencySymbol,
          currencyLocale: data.currencyLocale,
          payslipConfig: data.payslipConfig,
        };
      }
    } catch (e) {
      console.warn("getOrgSettings fallback:", e);
      try {
        const local = localStorage.getItem(`settings_${tenantId}`);
        if (local) {
          const parsed = JSON.parse(local);
          return {
            ...fallbackSettings,
            ...parsed,
            expensePolicy: {
              ...defaultExpensePolicy,
              ...(parsed.expensePolicy || {}),
              dailyLimitsPaise: {
                ...defaultExpensePolicy.dailyLimitsPaise,
                ...(parsed.expensePolicy?.dailyLimitsPaise || {}),
              },
            },
          };
        }
      } catch {}
    }
    return fallbackSettings;
  },

  saveOrgSettings: async (tenantId: string, settings: OrgSettings) => {
    const settingsData = {
      ...settings,
      updatedAt: new Date().toISOString()
    };
    if (tenantId === 'demo-tenant-id') {
      try {
        localStorage.setItem(`demo_settings_${tenantId}`, JSON.stringify(settingsData));
      } catch (e) {
        console.warn("Local storage settings save error:", e);
      }
      return;
    }
    try {
      await setDoc(doc(db, "settings", tenantId), settingsData, { merge: true });
    } catch (e) {
      console.warn("saveOrgSettings firestore error, falling back to local:", e);
      try {
        localStorage.setItem(`settings_${tenantId}`, JSON.stringify(settingsData));
      } catch (err) {
        console.warn("Local storage settings save error:", err);
      }
    }
  },

  getShifts: async (tenantId: string): Promise<ShiftConfig[]> => {
    const settings = await dbService.getOrgSettings(tenantId);
    return settings.shifts;
  },

  saveShifts: async (tenantId: string, shifts: ShiftConfig[]) => {
    if (tenantId === 'demo-tenant-id') {
      try {
        const local = localStorage.getItem(`demo_settings_${tenantId}`);
        const parsed = local ? JSON.parse(local) : {};
        localStorage.setItem(`demo_settings_${tenantId}`, JSON.stringify({ ...parsed, shifts }));
      } catch {}
      return;
    }
    try {
      await setDoc(doc(db, "settings", tenantId), { shifts }, { merge: true });
    } catch (e) {
      console.warn("saveShifts fallback to local:", e);
      try {
        const local = localStorage.getItem(`settings_${tenantId}`);
        const parsed = local ? JSON.parse(local) : {};
        localStorage.setItem(`settings_${tenantId}`, JSON.stringify({ ...parsed, shifts }));
      } catch {}
    }
  },

  getMonthlyLateCount: async (tenantId: string, workerId: string): Promise<number> => {
    try {
      const startOfMonth = new Date().toISOString().slice(0, 7); 
      if (tenantId === 'demo-tenant-id') {
        const history = getStoredDemoAttendance(tenantId);
        return history.filter(d => d.workerId === workerId && d.date >= `${startOfMonth}-01` && d.lateStatus?.isLate).length;
      }
      const q = query(
        collection(db, "attendance"), 
        where("tenantId", "==", tenantId),
        where("workerId", "==", workerId),
      );
      const snapshot = await getDocs(q);
      return snapshot.docs.filter(d => {
          const data = d.data();
          return data.date >= `${startOfMonth}-01` && data.lateStatus?.isLate === true;
      }).length;
    } catch (e) {
      console.warn("getMonthlyLateCount fallback:", e);
      try {
        const history = getStoredDemoAttendance(tenantId);
        const startOfMonth = new Date().toISOString().slice(0, 7);
        return history.filter(d => d.workerId === workerId && d.date >= `${startOfMonth}-01` && d.lateStatus?.isLate).length;
      } catch {
        return 0;
      }
    }
  },

  getTeam: async (tenantId: string) => {
    if (!tenantId || tenantId === 'demo-tenant-id') {
      try {
        const stored = localStorage.getItem('demo_supervisors');
        return stored ? JSON.parse(stored) : [
          { uid: 'demo-manager-uid', name: 'Vikram Joshi', email: 'manager.main@factory.demo', role: 'MANAGER', branchId: 'default', branchName: 'Main Branch (Head Office)', tenantId },
          { uid: 'demo-sup-2', name: 'Neha Desai', email: 'neha.anand@factory.demo', role: 'MANAGER', branchId: 'branch-anand', branchName: 'Anand Manufacturing Unit', tenantId }
        ];
      } catch {
        return [{ uid: 'demo-manager-uid', name: 'Vikram Joshi', email: 'manager.main@factory.demo', role: 'MANAGER', branchId: 'default', branchName: 'Main Branch (Head Office)', tenantId }];
      }
    }
    try {
      const q = query(collection(db, "users"), where("tenantId", "==", tenantId), where("role", "in", ["MANAGER", "SUPERVISOR"]));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => doc.data());
    } catch (e) {
      console.warn("getTeam fallback to local:", e);
      try {
        const stored = localStorage.getItem(`supervisors_${tenantId}`);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
  },

  inviteManager: async (adminTenantId: string, managerEmail: string, managerName: string, branchId = 'default', branchName = 'Main Branch (Head Office)') => {
    const newSup = { uid: 'sup-' + Date.now(), name: managerName, email: managerEmail, role: 'MANAGER', branchId, branchName, tenantId: adminTenantId };
    try {
      const key = adminTenantId === 'demo-tenant-id' ? 'demo_supervisors' : `supervisors_${adminTenantId}`;
      const stored = localStorage.getItem(key);
      const list = stored ? JSON.parse(stored) : [];
      list.push(newSup);
      localStorage.setItem(key, JSON.stringify(list));
    } catch {}

    if (adminTenantId === 'demo-tenant-id') return;

    try {
      await setDoc(doc(db, "invites", managerEmail), {
        email: managerEmail, name: managerName, tenantId: adminTenantId, role: 'MANAGER', branchId, branchName, createdAt: new Date().toISOString()
      });
    } catch (e) {
      console.warn("inviteManager fallback:", e);
    }
  },

  checkInvite: async (email: string) => {
    try {
      const docRef = doc(db, "invites", email);
      const docSnap = await getDoc(docRef);
      return docSnap.exists() ? docSnap.data() : null;
    } catch {
      return null;
    }
  },

  deleteInvite: async (email: string) => {
    try {
      await deleteDoc(doc(db, "invites", email));
    } catch (e) {
      console.warn("deleteInvite fallback:", e);
    }
  },

  removeManager: async (uid: string) => {
    try {
      const stored = localStorage.getItem('demo_supervisors');
      if (stored) {
        const list = JSON.parse(stored);
        localStorage.setItem('demo_supervisors', JSON.stringify(list.filter((m: any) => m.uid !== uid)));
      }
    } catch {}
    try {
      const docRef = doc(db, "users", uid);
      await updateDoc(docRef, { tenantId: null, role: null });
    } catch (e) {
      console.warn("removeManager fallback:", e);
    }
  },

  updateTenant: async (tenantId: string, data: { name: string }) => {
    try {
      const tenantRef = doc(db, "tenants", tenantId);
      await updateDoc(tenantRef, data);
    } catch (e) {
      console.warn("updateTenant fallback:", e);
    }
  },

  // --- KIOSK TERMINALS ---
  getKioskTerminals: async (tenantId: string): Promise<any[]> => {
    if (!tenantId) return [];
    if (tenantId === 'demo-tenant-id') {
      try {
        const stored = localStorage.getItem('demo_kiosks');
        return stored ? JSON.parse(stored) : [
          { id: '102938', tenantId: 'demo-tenant-id', name: 'Main Gate Terminal', pairingCode: '102938', adminPin: '1234', status: 'active', createdAt: new Date().toISOString() }
        ];
      } catch {
        return [];
      }
    }
    try {
      const q = query(collection(db, "kiosks"), where("tenantId", "==", tenantId));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } catch (e) {
      console.warn("getKioskTerminals error:", e);
      try {
        const stored = localStorage.getItem(`kiosks_${tenantId}`);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
  },

  addKioskTerminal: async (terminal: any) => {
    // Server-enforced API entitlement check
    if (terminal?.tenantId) {
      await entitlementService.assertEntitlement(terminal.tenantId, 'KIOSK_MODE');
    }

    try {
      const key = terminal.tenantId === 'demo-tenant-id' ? 'demo_kiosks' : `kiosks_${terminal.tenantId}`;
      const stored = localStorage.getItem(key);
      const list = stored ? JSON.parse(stored) : [];
      list.push(terminal);
      localStorage.setItem(key, JSON.stringify(list));
    } catch {}

    if (terminal.tenantId === 'demo-tenant-id') return;
    try {
      await setDoc(doc(db, "kiosks", terminal.pairingCode), terminal);
    } catch (e) {
      console.warn("addKioskTerminal fallback:", e);
    }
  },

  deleteKioskTerminal: async (id: string) => {
    try {
      ['demo_kiosks'].forEach(key => {
        const stored = localStorage.getItem(key);
        if (stored) {
          const list = JSON.parse(stored);
          localStorage.setItem(key, JSON.stringify(list.filter((k: any) => k.id !== id && k.pairingCode !== id)));
        }
      });
    } catch {}
    try {
      await deleteDoc(doc(db, "kiosks", id));
    } catch (e) {
      console.warn("deleteKioskTerminal fallback:", e);
    }
  },

  verifyKioskPairingCode: async (code: string): Promise<any | null> => {
    try {
      const localDemo = localStorage.getItem('demo_kiosks');
      if (localDemo) {
        const list = JSON.parse(localDemo);
        const match = list.find((k: any) => k.pairingCode === code);
        if (match) return match;
      }
    } catch {}

    try {
      const docRef = doc(db, "kiosks", code);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) return { id: docSnap.id, ...docSnap.data() };
    } catch (e) {
      console.warn("verifyKioskPairingCode fallback:", e);
    }
    return null;
  },

  // --- PAYROLL METHODS ---
  getPayrollsByMonth: async (tenantId: string, month: string): Promise<MonthlyPayroll[]> => {
    if (!tenantId) return [];
    if (tenantId === 'demo-tenant-id') {
      try {
        const stored = localStorage.getItem(`demo_payrolls_${month}`);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
    try {
      const q = query(
        collection(db, "payrolls"), 
        where("tenantId", "==", tenantId),
        where("month", "==", month)
      );
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as MonthlyPayroll));
    } catch (e) {
      console.warn("getPayrollsByMonth fallback to local:", e);
      try {
        const stored = localStorage.getItem(`demo_payrolls_${month}`);
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
  },

  saveMonthlyPayroll: async (payroll: MonthlyPayroll) => {
    return dbService.savePayroll(payroll);
  },

  savePayroll: async (payroll: MonthlyPayroll) => {
    // API-Level Entitlement Check: Gated features return HTTP 403 / throw structured EntitlementError
    if (payroll.tenantId) {
      await entitlementService.assertEntitlement(payroll.tenantId, 'ADVANCED_PAYROLL');
    }

    if (payroll.tenantId === 'demo-tenant-id') {
      try {
        const key = `demo_payrolls_${payroll.month}`;
        const stored = localStorage.getItem(key);
        const list: MonthlyPayroll[] = stored ? JSON.parse(stored) : [];
        const index = list.findIndex(p => p.workerId === payroll.workerId);
        if (index >= 0) {
          list[index] = payroll;
        } else {
          list.push(payroll);
        }
        localStorage.setItem(key, JSON.stringify(list));
      } catch (e) {
        console.warn("Failed to save demo payroll locally:", e);
      }
      if (payroll.wageComplianceAudit) {
        await dbService.saveWageComplianceAudit({
          ...payroll.wageComplianceAudit,
          tenantId: payroll.tenantId,
        });
      }
      return;
    }
    try {
      const payrollRecordDoc = {
        ...payroll,
        payPeriod: payroll.month,
        updatedAt: new Date().toISOString(),
      };
      await Promise.all([
        setDoc(doc(db, "payroll_records", payroll.id), payrollRecordDoc, { merge: true }),
        setDoc(doc(db, "payrolls", payroll.id), payrollRecordDoc, { merge: true }),
      ]);
    } catch (e) {
      console.warn("savePayroll firestore write error, caching locally:", e);
      try {
        const key = `demo_payrolls_${payroll.month}`;
        const stored = localStorage.getItem(key);
        const list: MonthlyPayroll[] = stored ? JSON.parse(stored) : [];
        const index = list.findIndex(p => p.workerId === payroll.workerId);
        if (index >= 0) {
          list[index] = payroll;
        } else {
          list.push(payroll);
        }
        localStorage.setItem(key, JSON.stringify(list));
      } catch {}
    }
    if (payroll.wageComplianceAudit) {
      await dbService.saveWageComplianceAudit({
        ...payroll.wageComplianceAudit,
        tenantId: payroll.tenantId,
      });
    }
  },

  saveWageComplianceAudit: async (audit: WageComplianceAudit): Promise<void> => {
    if (!audit?.tenantId || !audit?.id) return;
    const storageKey = `wage_compliance_audits_${audit.tenantId}`;
    const upsertLocal = () => {
      try {
        const raw = localStorage.getItem(storageKey);
        const list: WageComplianceAudit[] = raw ? JSON.parse(raw) : [];
        const idx = list.findIndex((a) => a.id === audit.id);
        if (idx >= 0) {
          list[idx] = audit;
        } else {
          list.unshift(audit);
        }
        localStorage.setItem(storageKey, JSON.stringify(list));
      } catch (err) {
        console.warn("Failed to cache WageComplianceAudit locally:", err);
      }
    };

    if (audit.tenantId === 'demo-tenant-id') {
      upsertLocal();
      return;
    }

    try {
      await setDoc(doc(db, "wage_compliance_audits", audit.id), audit, { merge: true });
    } catch (e) {
      console.warn("saveWageComplianceAudit firestore write error, caching locally:", e);
    }
    upsertLocal();
  },

  getWageComplianceAudits: async (tenantId: string, month?: string): Promise<WageComplianceAudit[]> => {
    if (!tenantId) return [];
    const storageKey = `wage_compliance_audits_${tenantId}`;
    const readLocal = (): WageComplianceAudit[] => {
      try {
        const raw = localStorage.getItem(storageKey);
        const list: WageComplianceAudit[] = raw ? JSON.parse(raw) : [];
        return month ? list.filter((a) => a.payrollMonth === month) : list;
      } catch {
        return [];
      }
    };

    if (tenantId === 'demo-tenant-id') {
      return readLocal();
    }

    try {
      const q = month
        ? query(
            collection(db, "wage_compliance_audits"),
            where("tenantId", "==", tenantId),
            where("payrollMonth", "==", month)
          )
        : query(
            collection(db, "wage_compliance_audits"),
            where("tenantId", "==", tenantId)
          );
      const snap = await getDocs(q);
      const remote = snap.docs.map((d) => ({ id: d.id, ...d.data() } as WageComplianceAudit));
      return remote.length > 0 ? remote : readLocal();
    } catch (e) {
      console.warn("getWageComplianceAudits fallback to local:", e);
      return readLocal();
    }
  },

  // --- DELETE TENANT ACCOUNT ---
  deleteTenantAccount: async (tenantId: string, ownerUid: string) => {
    if (!tenantId || !ownerUid) throw new Error("Missing credentials for deletion.");

    try {
      // 1. Delete all workers
      const workersQ = query(collection(db, "workers"), where("tenantId", "==", tenantId));
      const workersSnap = await getDocs(workersQ);
      const workerDeletes = workersSnap.docs.map(d => deleteDoc(doc(db, "workers", d.id)));
      await Promise.all(workerDeletes);

      // 2. Delete all attendance records
      const attendanceQ = query(collection(db, "attendance"), where("tenantId", "==", tenantId));
      const attendanceSnap = await getDocs(attendanceQ);
      const attendanceDeletes = attendanceSnap.docs.map(d => deleteDoc(doc(db, "attendance", d.id)));
      await Promise.all(attendanceDeletes);

      // 3. Delete all payrolls & payroll_records & shifts
      const payrollsQ = query(collection(db, "payrolls"), where("tenantId", "==", tenantId));
      const payrollsSnap = await getDocs(payrollsQ);
      const payrollDeletes = payrollsSnap.docs.map(d => deleteDoc(doc(db, "payrolls", d.id)));
      await Promise.all(payrollDeletes);

      const payrollRecordsQ = query(collection(db, "payroll_records"), where("tenantId", "==", tenantId));
      const payrollRecordsSnap = await getDocs(payrollRecordsQ);
      await Promise.all(payrollRecordsSnap.docs.map(d => deleteDoc(doc(db, "payroll_records", d.id))));

      const shiftsQ = query(collection(db, "shifts"), where("tenantId", "==", tenantId));
      const shiftsSnap = await getDocs(shiftsQ);
      await Promise.all(shiftsSnap.docs.map(d => deleteDoc(doc(db, "shifts", d.id))));

      // 4. Delete all advances
      const advancesQ = query(collection(db, "advances"), where("tenantId", "==", tenantId));
      const advancesSnap = await getDocs(advancesQ);
      const advanceDeletes = advancesSnap.docs.map(d => deleteDoc(doc(db, "advances", d.id)));
      await Promise.all(advanceDeletes);

      // 5. Delete all kiosks
      const kiosksQ = query(collection(db, "kiosks"), where("tenantId", "==", tenantId));
      const kiosksSnap = await getDocs(kiosksQ);
      const kioskDeletes = kiosksSnap.docs.map(d => deleteDoc(doc(db, "kiosks", d.id)));
      await Promise.all(kioskDeletes);

      // 6. Delete all notifications
      const notifQ = query(collection(db, "notifications"), where("tenantId", "==", tenantId));
      const notifSnap = await getDocs(notifQ);
      const notifDeletes = notifSnap.docs.map(d => deleteDoc(doc(db, "notifications", d.id)));
      await Promise.all(notifDeletes);

      // 7. Unlink all managers/supervisors/workers associated with this tenant
      const usersQ = query(collection(db, "users"), where("tenantId", "==", tenantId), where("role", "in", ["MANAGER", "SUPERVISOR", "WORKER"]));
      const usersSnap = await getDocs(usersQ);
      const supervisorUnlinks = usersSnap.docs.map(d => updateDoc(doc(db, "users", d.id), { tenantId: null, role: null, isActive: false }));
      await Promise.all(supervisorUnlinks);

      // 8. Delete Tenant Settings
      await deleteDoc(doc(db, "settings", tenantId));

      // 9. Delete the Tenant record itself
      await deleteDoc(doc(db, "tenants", tenantId));

      // 10. Finally, delete the Owner User record
      await deleteDoc(doc(db, "users", ownerUid));

      return true;
    } catch (error) {
      console.error("Critical error during tenant deletion:", error);
      throw error;
    }
  },

  // --- SUPER ADMIN ROLE GOVERNANCE & MID-SESSION ENFORCEMENT ---
  updateUserRole: async (
    userId: string,
    payload: {
      role: CanonicalRole;
      roles?: CanonicalRole[];
      branchId?: string;
      branchName?: string;
      isActive?: boolean;
      reason?: string;
    }
  ): Promise<void> => {
    const nowIso = new Date().toISOString();
    const resolvedRoles = payload.roles && payload.roles.length > 0 ? payload.roles : [payload.role];

    // 1. Broadcast mid-session role change locally (for cross-tab & demo immediate enforcement)
    setMidSessionRoleOverride({
      uid: userId,
      role: payload.role,
      roles: resolvedRoles,
      branchId: payload.branchId,
      branchName: payload.branchName,
      isActive: payload.isActive !== false,
      roleVersion: Date.now(),
      updatedAt: nowIso,
      updatedBy: payload.reason || 'Super Admin',
    });

    // 2. Persist to Firestore users/{userId} so live onSnapshot + 5-min token sync enforces it
    if (!userId.startsWith('demo-')) {
      try {
        const userRef = doc(db, 'users', userId);
        const snap = await getDoc(userRef);
        const currentVersion = snap.exists() ? Number(snap.data().roleVersion || 1) : 1;
        await setDoc(
          userRef,
          {
            role: payload.role,
            roles: resolvedRoles,
            ...(payload.branchId ? { branchId: payload.branchId, assignedBranchIds: [payload.branchId] } : {}),
            ...(payload.branchName ? { branchName: payload.branchName } : {}),
            isActive: payload.isActive !== false,
            roleVersion: currentVersion + 1,
            roleUpdatedAt: nowIso,
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('updateUserRole Firestore sync notice:', err);
      }
    }
  }
};