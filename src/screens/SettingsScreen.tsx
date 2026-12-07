import React, { useState, useEffect } from 'react';
import { 
  Save, Plus, Trash2, Clock, AlertCircle, CheckCircle, 
  Calendar, Coffee, Info, MapPin, Building, User, Lock,
  GitBranch, Layers, X, ScanFace, Loader2, CalendarDays, Umbrella, Shield, BookOpen, Sparkles, ChevronRight,
  CheckCircle2, Wand2, ArrowRight, ChevronDown, ChevronUp, Sun, Eye, ShieldCheck, ExternalLink, RefreshCw,
  IndianRupee, MessageSquare, Navigation, ShieldAlert, PhoneCall,
  CreditCard, Users, Sliders, ArrowLeft, Upload, Download, AlertTriangle, Receipt, Globe
} from 'lucide-react';
import { BillingScreen } from './BillingScreen';
import { TeamScreen } from './TeamScreen';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useTheme } from '../contexts/ThemeContext';
import { dbService } from '../services/db';
import { OrgSettings, ShiftConfig, Branch, KioskTerminal, ScreenName, WhatsAppBridgeConfig, SafetyCheckInConfig, DeviceIntegrityConfig, INDIAN_STATES, MinimumWageRevisionRule, PtLwfOrgConfig } from '../types/index';
import { whatsappService } from '../services/whatsappService';
import { safetyCheckInService, DEFAULT_SAFETY_CONFIG } from '../services/safetyCheckInService';
import { deviceAttestationService, DEFAULT_DEVICE_INTEGRITY_CONFIG } from '../services/deviceAttestationService';
import { WhatsAppChatSimulator } from '../components/WhatsAppChatSimulator';
import { SetupGuideModal } from '../components/SetupGuideModal';
import { A11yAuditModal } from '../components/A11yAuditModal';
import { FieldStatusBadge } from '../components/FieldStatusBadge';
import { FIELD_MODE_FALLBACK_MAPPINGS } from '../utils/wcagColor';
import { SalaryStructureAuditPanel } from '../components/SalaryStructureAuditPanel';
import { MinimumWageSchedulePanel } from '../components/MinimumWageSchedulePanel';
import { PtLwfConfigPanel } from '../components/PtLwfConfigPanel';
import { BulkLeaveBalanceImportModal } from '../components/BulkLeaveBalanceImportModal';
import { ShiftStatutoryImportModal } from '../components/ShiftStatutoryImportModal';
import { ExpensePolicySettingsPanel } from '../components/ExpensePolicySettingsPanel';
import { CustomDomainRoutingPanel } from '../components/CustomDomainRoutingPanel';
import { getEffectiveExpensePolicy } from '../services/expenseService';
import {
  downloadLeaveBalanceTemplate,
  LEAVE_BALANCE_TEMPLATE_FILENAME,
} from '../utils/workerExcelTemplate';
import { detectOverlappingShiftPairs } from '../utils/shiftStatutoryImportEngine';
import {
  DEFAULT_SCHEDULED_EMPLOYMENT,
  getDefaultZoneForState,
  getZonesForState,
  SCHEDULED_EMPLOYMENT_CATEGORIES,
} from '../services/minimumWageDatabase';
import { SUPPORTED_CURRENCIES, resolvePayslipCurrency } from '../utils/payslipFormatting';
import { broadcastOrgSettingsUpdated } from '../utils/featureAccess';

import { doc, updateDoc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../lib/firebase';

interface SettingsScreenProps {
  mode?: 'PRIMARY' | 'ADVANCED';
  onNavigate?: (screen: ScreenName) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({ mode = 'PRIMARY', onNavigate }) => {
  const { profile, tenantPlan, limits } = useAuth();
  const { toast } = useToast();
  const { isFieldMode, toggleFieldMode, setFieldMode } = useTheme();
  
  const [primaryTab, setPrimaryTab] = useState<'COMPANY_PROFILE' | 'EXPENSE_LIMITS' | 'DOMAIN_ROUTING' | 'BILLING' | 'MANAGERS'>('COMPANY_PROFILE');
  const [activeTab, setActiveTab] = useState<'GENERAL' | 'SHIFTS' | 'BRANCHES' | 'DEPARTMENTS' | 'TERMINALS' | 'CALENDAR' | 'LEAVES' | 'COMPLIANCE' | 'ACCESSIBILITY' | 'EWA' | 'EXPENSE_LIMITS' | 'WHATSAPP'>('SHIFTS');
  const [isA11yModalOpen, setA11yModalOpen] = useState(false);
  const [isWhatsAppSimulatorOpen, setWhatsAppSimulatorOpen] = useState(false);
  const [waConfig, setWaConfig] = useState<WhatsAppBridgeConfig>(() => 
    whatsappService.getWhatsAppConfig(profile?.tenantId || 'demo-tenant-id')
  );
  const [showGuide, setShowGuide] = useState(false);
  const [showSetupAssistant, setShowSetupAssistant] = useState(false);
  const [showBulkLeaveImport, setShowBulkLeaveImport] = useState(false);
  const [showShiftStatutoryWizard, setShowShiftStatutoryWizard] = useState(false);
  const [shiftWizardInitialStep, setShiftWizardInitialStep] = useState<'SHIFTS' | 'STATUTORY'>('SHIFTS');
  
  const [settings, setSettings] = useState<OrgSettings | null>(null);
  const [initialSettings, setInitialSettings] = useState<OrgSettings | null>(null);

  const [orgProfile, setOrgProfile] = useState({ companyName: '', ownerName: '' });
  const [initialOrgProfile, setInitialOrgProfile] = useState({ companyName: '', ownerName: '' });
  
  const [newDept, setNewDept] = useState('');
  
  // --- KIOSK TERMINALS STATE ---
  const [terminals, setTerminals] = useState<KioskTerminal[]>([]);
  const [newTerminalName, setNewTerminalName] = useState('');
  const [newTerminalPin, setNewTerminalPin] = useState('');

  // --- HOLIDAYS STATE ---
  const [newHolidayName, setNewHolidayName] = useState('');
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newHolidayPaid, setNewHolidayPaid] = useState(true);
  
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{type: 'success' | 'error', text: string} | null>(null);

  const DAYS_OF_WEEK = [
    { id: 1, label: 'Mon' },
    { id: 2, label: 'Tue' },
    { id: 3, label: 'Wed' },
    { id: 4, label: 'Thu' },
    { id: 5, label: 'Fri' },
    { id: 6, label: 'Sat' },
    { id: 0, label: 'Sun' }
  ];

  useEffect(() => {
    if (profile) {
      const currentOrg = { 
        companyName: profile.companyName || '', 
        ownerName: (profile as any).name || profile.email || '' 
      };
      setOrgProfile(currentOrg);
      setInitialOrgProfile(currentOrg);

      if (profile.tenantId) {
        dbService.getOrgSettings(profile.tenantId).then((data) => {
           setSettings(data);
           setInitialSettings(data);
        }).finally(() => setLoading(false));

        setWaConfig(whatsappService.getWhatsAppConfig(profile.tenantId));

        dbService.getKioskTerminals(profile.tenantId)
          .then(setTerminals)
          .catch((err) => console.warn("Could not fetch terminals:", err));
      } else {
        setLoading(false);
      }
    }
  }, [profile]);

  const hasChanges = 
    JSON.stringify(settings) !== JSON.stringify(initialSettings) ||
    JSON.stringify(orgProfile) !== JSON.stringify(initialOrgProfile);

  // --- TERMINAL MANAGEMENT ---
  const handleGenerateTerminal = async () => {
    if (!profile?.tenantId || !newTerminalName || newTerminalPin.length !== 4) {
       toast.error("Provide a terminal name and a 4-digit PIN."); 
       return;
    }
    
    setSaving(true);
    try {
      const pairingCode = Math.floor(100000 + Math.random() * 900000).toString();
      const newKioskLocal: KioskTerminal = {
         id: pairingCode, 
         tenantId: profile.tenantId,
         branchId: 'default',
         name: newTerminalName,
         pairingCode,
         adminPin: newTerminalPin,
         status: 'active',
         createdAt: new Date().toISOString()
      };

      if (profile.tenantId === 'demo-tenant-id') {
        const currentStored = (() => {
          try {
            return JSON.parse(localStorage.getItem('demo_kiosks') || '[]');
          } catch { return []; }
        })();
        localStorage.setItem('demo_kiosks', JSON.stringify([...currentStored, newKioskLocal]));
        setTerminals(prev => [...prev, newKioskLocal]);
        setNewTerminalName('');
        setNewTerminalPin('');
        toast.success(`Terminal paired! Code: ${pairingCode}`);
        return;
      }
      
      const kioskDocRef = doc(db, 'kiosks', pairingCode);
      await setDoc(kioskDocRef, {
         tenantId: profile.tenantId, 
         createdBy: profile.uid || 'unknown',
         branchId: 'default',
         name: newTerminalName,
         pairingCode,
         adminPin: newTerminalPin,
         status: 'pending',
         createdAt: serverTimestamp()
      });

      setTerminals([...terminals, newKioskLocal]);
      setNewTerminalName('');
      setNewTerminalPin('');
      toast.success(`Terminal paired! Code: ${pairingCode}`);
    } catch (e: any) {
      console.warn("Firebase Error: ", e);
      const pairingCode = Math.floor(100000 + Math.random() * 900000).toString();
      const newKioskLocal: KioskTerminal = {
         id: pairingCode, 
         tenantId: profile.tenantId,
         branchId: 'default',
         name: newTerminalName,
         pairingCode,
         adminPin: newTerminalPin,
         status: 'active',
         createdAt: new Date().toISOString()
      };
      setTerminals(prev => [...prev, newKioskLocal]);
      setNewTerminalName('');
      setNewTerminalPin('');
      toast.success(`Terminal paired locally! Code: ${pairingCode}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTerminal = async (id: string) => {
    setSaving(true);
    try {
      if (profile?.tenantId === 'demo-tenant-id') {
        const currentStored = (() => {
          try {
            return JSON.parse(localStorage.getItem('demo_kiosks') || '[]');
          } catch { return []; }
        })();
        const updated = currentStored.filter((t: any) => t.id !== id);
        localStorage.setItem('demo_kiosks', JSON.stringify(updated));
        setTerminals(prev => prev.filter(t => t.id !== id));
        toast.success("Terminal access revoked.");
        return;
      }

      await deleteDoc(doc(db, 'kiosks', id));
      setTerminals(prev => prev.filter(t => t.id !== id));
      toast.success("Terminal access revoked.");
    } catch (e: any) {
      console.warn("Delete Error: ", e);
      setTerminals(prev => prev.filter(t => t.id !== id));
      toast.success("Terminal access revoked.");
    } finally {
      setSaving(false);
    }
  };

  // --- SHIFTS MANAGEMENT ---
  const addShift = () => {
    if (!settings) return;
    if (limits && settings.shifts.length >= limits.maxShifts) {
        toast.info(`Your current plan allows ${limits.maxShifts} shift(s). Please upgrade to add more.`);
        return;
    }
    const newShift: ShiftConfig = {
      id: `shift_${Date.now()}`, name: 'New Shift', startTime: '09:00', endTime: '18:00',
      gracePeriodMins: 15, maxGraceAllowed: 3, breakDurationMins: 60, minOvertimeMins: 60, minHalfDayHours: 4
    };
    setSettings({ ...settings, shifts: [...settings.shifts, newShift] });
    toast.success("Shift added. Click Save to apply.");
  };

  const updateShift = (id: string, updates: Partial<ShiftConfig>) => {
    if (!settings) return;
    setSettings({
      ...settings,
      shifts: settings.shifts.map(s => s.id === id ? { ...s, ...updates } : s)
    });
  };

  const removeShift = (id: string) => {
    if (!settings || id === 'default') return;
    setSettings({ ...settings, shifts: settings.shifts.filter(s => s.id !== id) });
    toast.info("Shift removed. Click Save to apply.");
  };

  // --- BRANCH MANAGEMENT ---
  const addBranch = () => {
    if (!settings) return;
    if (!limits?.multiBranchEnabled && (settings.branches?.length || 0) >= 1) {
        toast.info("Multiple branches requires Enterprise plan. Please upgrade in Billing.");
        return;
    }
    const defaultState = 'Maharashtra';
    const newBranch: Branch = {
      id: `branch_${Date.now()}`,
      name: 'New Branch',
      state: defaultState,
      wageZone: getDefaultZoneForState(defaultState),
      scheduledEmployment: DEFAULT_SCHEDULED_EMPLOYMENT,
    };
    setSettings({ ...settings, branches: [...(settings.branches || []), newBranch] });
    toast.success("Branch added. Click Save to apply.");
  };

  const updateBranch = (id: string, name: string) => {
    if (!settings) return;
    setSettings({ ...settings, branches: settings.branches?.map(b => b.id === id ? { ...b, name } : b) });
  };

  const updateBranchDetails = (id: string, updates: Partial<Branch>) => {
    if (!settings) return;
    setSettings({
      ...settings,
      branches: settings.branches?.map(b => b.id === id ? { ...b, ...updates } : b)
    });
  };

  const removeBranch = (id: string) => {
    if (!settings || id === 'default') return;
    setSettings({ ...settings, branches: settings.branches?.filter(b => b.id !== id) });
    toast.info("Branch removed. Click Save to apply.");
  };

  const handleSetLocation = (branchId: string) => {
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported by your browser.");
      return;
    }
    setSaving(true); 
    navigator.geolocation.getCurrentPosition(async (position) => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      let addressName = "Location captured (Address not found)";

      try {
         const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`);
         const data = await res.json();
         if (data && data.display_name) addressName = data.display_name;
      } catch (err) {
         console.warn("Reverse geocoding failed", err);
      }

      setSettings(s => s ? {
        ...s,
        branches: s.branches?.map(b => b.id === branchId ? { ...b, location: { lat, lng, radius: 200, address: addressName } } : b)
      } : null);
      
      setSaving(false);
      toast.success('Location acquired! Click Save to apply.');
    }, (err) => {
        setSaving(false);
        toast.error(`Failed to get location: ${err.message}`);
    });
  };

  // --- DEPARTMENTS MANAGEMENT ---
  const addDepartment = () => {
    if (!settings || !newDept.trim()) return;
    const currentDepts = settings.departments || [];
    if (!currentDepts.includes(newDept.trim())) {
      setSettings({ ...settings, departments: [...currentDepts, newDept.trim()] });
    }
    setNewDept('');
  };

  const removeDepartment = (dept: string) => {
    if (!settings) return;
    setSettings({ ...settings, departments: settings.departments?.filter(d => d !== dept) });
  };

  // --- HOLIDAY CALENDAR MANAGEMENT ---
  const toggleWeeklyOff = (dayId: number) => {
    if (!settings) return;
    const currentDays = settings.weeklyOffs?.defaultDays || [0];
    let newDays;
    if (currentDays.includes(dayId)) newDays = currentDays.filter(d => d !== dayId);
    else newDays = [...currentDays, dayId].sort((a,b) => a - b);

    setSettings({
        ...settings,
        weeklyOffs: {
            ...(settings.weeklyOffs || { saturdayRule: 'NONE' }),
            defaultDays: newDays
        }
    });
  };

  const updateSaturdayRule = (rule: any) => {
    if (!settings) return;
    setSettings({
        ...settings,
        weeklyOffs: {
            ...(settings.weeklyOffs || { defaultDays: [0] }),
            saturdayRule: rule
        }
    });
  };

  const handleAddHoliday = (e: React.MouseEvent) => {
    e.preventDefault(); 
    if (!newHolidayName.trim() || !newHolidayDate) return;
    const newHoliday = {
        id: `hol_${Date.now()}`, name: newHolidayName.trim(), date: newHolidayDate, isPaid: newHolidayPaid
    };
    setSettings(prevSettings => {
        if (!prevSettings) return prevSettings;
        const existingHolidays = prevSettings.holidays || [];
        return {
            ...prevSettings,
            holidays: [...existingHolidays, newHoliday].sort((a, b) => (a.date || '').localeCompare(b.date || ''))
        };
    });
    setNewHolidayName(''); setNewHolidayDate(''); setNewHolidayPaid(true);
  };

  const removeHoliday = (id: string) => {
    setSettings(prevSettings => {
        if (!prevSettings) return prevSettings;
        return { ...prevSettings, holidays: (prevSettings.holidays || []).filter(h => h.id !== id) };
    });
  };

  const handleAddNationalHolidays = () => {
    const currentYear = new Date().getFullYear();
    const nationalHolidays = [
      { id: `hol_rep_${currentYear}`, name: 'Republic Day', date: `${currentYear}-01-26`, isPaid: true },
      { id: `hol_may_${currentYear}`, name: 'May Day / Labour Day', date: `${currentYear}-05-01`, isPaid: true },
      { id: `hol_ind_${currentYear}`, name: 'Independence Day', date: `${currentYear}-08-15`, isPaid: true },
      { id: `hol_gan_${currentYear}`, name: 'Gandhi Jayanti', date: `${currentYear}-10-02`, isPaid: true },
      { id: `hol_diw_${currentYear}`, name: 'Diwali', date: `${currentYear}-11-08`, isPaid: true }
    ];

    setSettings(prev => {
      if (!prev) return prev;
      const existing = prev.holidays || [];
      const existingDates = new Set(existing.map(h => h.date));
      const newItems = nationalHolidays.filter(h => !existingDates.has(h.date));
      return {
        ...prev,
        holidays: [...existing, ...newItems].sort((a, b) => (a.date || '').localeCompare(b.date || ''))
      };
    });
    toast.success("Added 5 gazetted national holidays!");
  };

  const applyRecommendedDefaults = () => {
    if (!settings) return;
    const currentYear = new Date().getFullYear();
    const standardShifts: ShiftConfig[] = [
      {
        id: 'shift_general',
        name: 'General Day Shift',
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMins: 15,
        maxGraceAllowed: 3,
        breakDurationMins: 60,
        minOvertimeMins: 60,
        minHalfDayHours: 4
      }
    ];

    const standardHolidays = [
      { id: `hol_rep_${currentYear}`, name: 'Republic Day', date: `${currentYear}-01-26`, isPaid: true },
      { id: `hol_may_${currentYear}`, name: 'May Day / Labour Day', date: `${currentYear}-05-01`, isPaid: true },
      { id: `hol_ind_${currentYear}`, name: 'Independence Day', date: `${currentYear}-08-15`, isPaid: true },
      { id: `hol_gan_${currentYear}`, name: 'Gandhi Jayanti', date: `${currentYear}-10-02`, isPaid: true },
      { id: `hol_diw_${currentYear}`, name: 'Diwali', date: `${currentYear}-11-08`, isPaid: true }
    ];

    const updatedSettings: OrgSettings = {
      ...settings,
      shifts: settings.shifts?.length ? settings.shifts : standardShifts,
      enableBreakTracking: true,
      strictLiveness: false,
      departments: Array.from(new Set([...(settings.departments || []), 'Production', 'Packaging', 'Quality Control', 'Maintenance', 'Loading & Dispatch'])),
      weeklyOffs: {
        defaultDays: [0],
        saturdayRule: 'NONE'
      },
      holidays: (settings.holidays && settings.holidays.length > 0) ? settings.holidays : standardHolidays,
      enableSandwichRule: true,
      holidayPayMultiplier: 2.0,
      compliance: {
        pfRegistrationNumber: settings.compliance?.pfRegistrationNumber || 'MH/BAN/0012345/000',
        esicCode: settings.compliance?.esicCode || '31000123450000101',
        capPfDeduction: true,
        dailyWagePfPercentage: 100,
        pfContributionRate: 12,
        epsContributionRate: 8.33,
        epfWageCeiling: 15000
      }
    };

    setSettings(updatedSettings);

    if (!orgProfile.companyName && profile?.companyName) {
      setOrgProfile(prev => ({ ...prev, companyName: profile.companyName || '' }));
    }

    toast.success("Standard factory setup applied! Check each tab and click Save Changes.");
  };

  const setupSteps = [
    { 
      id: 'profile', 
      label: 'Site Profile', 
      done: Boolean(orgProfile.companyName?.trim()), 
      tab: 'GENERAL' as const,
      hint: 'Company & factory name'
    },
    { 
      id: 'shifts', 
      label: 'Shift & Grace', 
      done: Boolean(settings?.shifts && settings.shifts.length > 0), 
      tab: 'SHIFTS' as const,
      hint: '9h shift, 15m grace'
    },
    { 
      id: 'geofence', 
      label: 'GPS Geofence', 
      done: Boolean(settings?.branches?.some(b => b.location?.lat)), 
      tab: 'BRANCHES' as const,
      hint: 'Lock GPS coordinates'
    },
    { 
      id: 'calendar', 
      label: 'Rest Days & PH', 
      done: Boolean(settings?.weeklyOffs?.defaultDays?.length), 
      tab: 'CALENDAR' as const,
      hint: 'Sunday off + holidays'
    },
    { 
      id: 'compliance', 
      label: 'EPFO & ESIC', 
      done: Boolean(settings?.compliance?.pfContributionRate), 
      tab: 'COMPLIANCE' as const,
      hint: '12% PF & 0.75% ESI'
    },
    { 
      id: 'terminals', 
      label: 'Gate Terminal', 
      done: terminals.length > 0, 
      tab: 'TERMINALS' as const,
      hint: 'Pair tablet with PIN'
    }
  ];

  const completedStepsCount = setupSteps.filter(s => s.done).length;

  // --- GLOBAL SAVE ---
  const handleSave = async () => {
    if (!profile) return;
    setSaving(true);
    try {
      if (profile.tenantId && settings) {
        await dbService.saveOrgSettings(profile.tenantId, settings);
        setInitialSettings(settings);
        broadcastOrgSettingsUpdated(profile.tenantId, settings);
      }
      if (profile.tenantId && waConfig) {
        await whatsappService.saveWhatsAppConfig(profile.tenantId, waConfig);
      }
      if (JSON.stringify(orgProfile) !== JSON.stringify(initialOrgProfile)) {
        const userId = profile.uid; 
        if (userId && profile.tenantId !== 'demo-tenant-id' && !userId.startsWith('demo-')) {
          try {
            await updateDoc(doc(db, "users", userId), { companyName: orgProfile.companyName, name: orgProfile.ownerName });
          } catch (err) {
            console.warn("Could not update users collection in Firestore:", err);
          }
        }
        setInitialOrgProfile(orgProfile);
      }
      setMessage({ type: 'success', text: 'Changes saved successfully!' });
    } catch (e) {
      console.error(e);
      setMessage({ type: 'error', text: 'Failed to save changes.' });
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 3000);
    }
  };

  const discardChanges = () => {
      setSettings(initialSettings);
      setOrgProfile(initialOrgProfile);
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-dvh bg-gray-50">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
    </div>
  );

  const isPrimaryMode = mode === 'PRIMARY';

  // =========================================================================
  // SIMPLIFIED PRIMARY SETTINGS VIEW (SMB Owners: Company Profile, Billing, Manager Management)
  // =========================================================================
  if (isPrimaryMode) {
    return (
      <div className="space-y-6 pb-24">
        {/* Clean Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">Settings</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage your company profile, subscription billing, and branch managers.
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate && onNavigate('ADVANCED_HR_SETTINGS')}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
          >
            <Sliders size={14} className="text-slate-500" />
            <span>Advanced HR Settings</span>
            <ChevronRight size={14} className="text-slate-400" />
          </button>
        </div>

        {message && (
          <div className={`p-4 rounded-2xl flex items-center animate-in fade-in ${message.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'}`}>
            {message.type === 'success' ? <CheckCircle size={18} className="mr-2.5 text-emerald-600 shrink-0"/> : <AlertCircle size={18} className="mr-2.5 text-rose-600 shrink-0"/>}
            <span className="text-xs font-semibold">{message.text}</span>
          </div>
        )}

        {/* Primary Segmented Control: Company Profile, Expense Limits, Billing, Manager Management */}
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200/80">
          {[
            { id: 'COMPANY_PROFILE', label: 'Company Profile', icon: Building },
            { id: 'EXPENSE_LIMITS', label: 'Expense Limits', icon: Receipt },
            { id: 'DOMAIN_ROUTING', label: 'Domain & Links', icon: Globe },
            { id: 'BILLING', label: 'Billing', icon: CreditCard },
            { id: 'MANAGERS', label: 'Manager Management', icon: Users },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPrimaryTab(tab.id as any)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors shrink-0 cursor-pointer ${
                primaryTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <tab.icon size={14} className={primaryTab === tab.id ? 'text-blue-600' : 'text-slate-500'} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* TAB 1: COMPANY PROFILE */}
        {primaryTab === 'COMPANY_PROFILE' && (
          <div className="space-y-6 animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl border border-slate-200 p-6">
              <div className="mb-5">
                <h2 className="text-sm font-bold text-slate-900">Company Profile</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Basic business identity displayed on payslips, reports, and worker portals.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className="text-xs font-semibold text-slate-600 mb-1.5 block">
                    Company / Business Name
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Building className="h-4 w-4 text-slate-400" />
                    </div>
                    <input
                      type="text"
                      className="w-full pl-10 p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-blue-600 focus:bg-white outline-none text-slate-900 min-h-11 transition-colors"
                      value={orgProfile.companyName}
                      onChange={(e) => setOrgProfile({ ...orgProfile, companyName: e.target.value })}
                      placeholder="Enter your business name"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600 mb-1.5 block">
                    Owner / Primary Admin Name
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <User className="h-4 w-4 text-slate-400" />
                    </div>
                    <input
                      type="text"
                      className="w-full pl-10 p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-blue-600 focus:bg-white outline-none text-slate-900 min-h-11 transition-colors"
                      value={orgProfile.ownerName}
                      onChange={(e) => setOrgProfile({ ...orgProfile, ownerName: e.target.value })}
                      placeholder="Your full name"
                    />
                  </div>
                </div>

                {settings && (() => {
                  const activeCurrency = resolvePayslipCurrency({ orgSettings: settings });
                  return (
                    <>
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1.5 block">
                          Payslip &amp; Payroll Currency
                        </label>
                        <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                            <Globe className="h-4 w-4 text-slate-400" />
                          </div>
                          <select
                            className="w-full pl-10 p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-blue-600 focus:bg-white outline-none text-slate-900 min-h-11 transition-colors cursor-pointer"
                            value={activeCurrency.code}
                            onChange={(e) => {
                              const picked =
                                SUPPORTED_CURRENCIES.find((c) => c.code === e.target.value) ||
                                SUPPORTED_CURRENCIES[0];
                              setSettings((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      currencyCode: picked.code,
                                      currencySymbol: picked.symbol,
                                      currencyLocale: picked.locale,
                                      payslipConfig: {
                                        ...(prev.payslipConfig || {}),
                                        currencyCode: picked.code,
                                        currencySymbol: picked.symbol,
                                        currencyLocale: picked.locale,
                                      },
                                    }
                                  : null
                              );
                            }}
                          >
                            {SUPPORTED_CURRENCIES.map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.code} — {c.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">
                          Applied identically to both Manager Payroll payslips and Worker Magic Link portals.
                        </p>
                      </div>

                      <div className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                        <input
                          id="restrict-worker-pdf-toggle"
                          type="checkbox"
                          className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          checked={Boolean(settings.payslipConfig?.restrictWorkerPdfDownload)}
                          onChange={(e) =>
                            setSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    payslipConfig: {
                                      ...(prev.payslipConfig || {}),
                                      restrictWorkerPdfDownload: e.target.checked,
                                    },
                                  }
                                : null
                            )
                          }
                        />
                        <label htmlFor="restrict-worker-pdf-toggle" className="cursor-pointer">
                          <span className="text-xs font-semibold text-slate-900 block">
                            Restrict PDF Download &amp; Print on Worker Payslips
                          </span>
                          <span className="text-[11px] text-slate-500 block mt-0.5 leading-relaxed">
                            Workers can inspect their full payslip read-only via Magic Link, but Download PDF, Share, and Print actions are hidden.
                          </span>
                        </label>
                      </div>

                      {/* Field Operations Feature Flag (Story E402-S2) */}
                      <div className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                        <input
                          id="enable-field-operations-toggle"
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          checked={
                            tenantPlan === 'PRO' ||
                            tenantPlan === 'ENTERPRISE' ||
                            Boolean(settings.enableFieldOperations)
                          }
                          disabled={tenantPlan === 'PRO' || tenantPlan === 'ENTERPRISE'}
                          onChange={(e) =>
                            setSettings((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    enableFieldOperations: e.target.checked,
                                  }
                                : null
                            )
                          }
                        />
                        <label htmlFor="enable-field-operations-toggle" className="cursor-pointer">
                          <span className="text-xs font-semibold text-slate-900 flex items-center gap-2 flex-wrap">
                            <span>Enable Field Operations Tab</span>
                            {(tenantPlan === 'PRO' || tenantPlan === 'ENTERPRISE') && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Included in {tenantPlan}
                              </span>
                            )}
                          </span>
                          <span className="text-[11px] text-slate-500 block mt-0.5 leading-relaxed">
                            Shows the dedicated Field Operations tab for Live Location Map, shift breadcrumb routes, and Lone Worker SOS monitoring without cluttering Daily Attendance.
                          </span>
                        </label>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-500 flex items-center flex-wrap gap-x-2 gap-y-1 font-mono tabular-nums">
                  <span>{settings?.branches?.length || 1} active branch{(settings?.branches?.length || 1) === 1 ? '' : 'es'}</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>{settings?.shifts?.length || 1} configured shift{(settings?.shifts?.length || 1) === 1 ? '' : 's'}</span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>OT multiplier: {settings?.overtimeMultiplier || 2}x</span>
                </div>

                <div className="flex items-center gap-2">
                  {hasChanges && (
                    <button
                      type="button"
                      onClick={discardChanges}
                      disabled={saving}
                      className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-xl border border-slate-200 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      Discard
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving || !hasChanges}
                    className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-semibold rounded-xl transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    <span>{saving ? 'Saving...' : 'Save Profile'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Quiet Secondary Entry Point to Advanced HR Settings */}
            <div className="bg-slate-50 rounded-2xl border border-slate-200/80 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-white border border-slate-200 text-slate-600 flex items-center justify-center shrink-0 mt-0.5">
                  <Sliders size={16} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Need to configure HR rules?</h3>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed max-w-2xl">
                    50% wage rule calculations, overtime multipliers, shift schedules, holiday calendars, leave policies, PF/ESI statutory codes, GPS geofencing, and kiosk terminals are kept tucked away in Advanced HR Settings.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate && onNavigate('ADVANCED_HR_SETTINGS')}
                className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-800 border border-slate-200 rounded-xl text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
              >
                <span>Open Advanced HR Settings</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        )}

        {/* TAB 2: EXPENSE DAILY LIMITS (AUTOMATED POLICY GUARDRAILS) */}
        {primaryTab === 'EXPENSE_LIMITS' && settings && (
          <ExpensePolicySettingsPanel
            policy={getEffectiveExpensePolicy(settings)}
            onChange={(nextPolicy) =>
              setSettings((prev) =>
                prev
                  ? {
                      ...prev,
                      expensePolicy: {
                        ...nextPolicy,
                        updatedAt: new Date().toISOString(),
                        updatedBy: profile?.name || profile?.email || 'Admin',
                      },
                    }
                  : null
              )
            }
            onSave={handleSave}
            onDiscard={discardChanges}
            hasChanges={hasChanges}
            saving={saving}
            showInlineSaveFooter
          />
        )}

        {/* TAB 3: CUSTOM DOMAIN & MAGIC LINK ROUTING */}
        {primaryTab === 'DOMAIN_ROUTING' && (
          <CustomDomainRoutingPanel tenantId={profile?.tenantId} />
        )}

        {/* TAB 4: BILLING */}
        {primaryTab === 'BILLING' && (
          <div className="animate-in fade-in duration-200">
            <BillingScreen />
          </div>
        )}

        {/* TAB 3: MANAGER MANAGEMENT */}
        {primaryTab === 'MANAGERS' && (
          <div className="animate-in fade-in duration-200">
            <TeamScreen />
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // ADVANCED HR SETTINGS VIEW (/settings/advanced-hr)
  // Houses 50% rule, overtime multipliers, shifts, leaves, statutory, geofence, etc.
  // =========================================================================
  return (
    // Mobile Optimization: 100dvh and massive pb-40 so floating action bar doesn't cover lowest inputs when keyboard opens
    <div className="space-y-6 pb-28">
      {/* TOOLBAR */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate && onNavigate('SETTINGS')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-1.5 transition-colors cursor-pointer"
          >
            <ArrowLeft size={14} />
            <span>Back to Simplified Settings</span>
          </button>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">Advanced HR Settings</h1>
          <div className="text-xs text-slate-500 flex items-center flex-wrap gap-2 mt-0.5">
            <span>50% wage rule, overtime multipliers, shifts, leave policies, statutory PF/ESI, geofencing &amp; terminals</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono tabular-nums text-slate-600">{settings?.shifts?.length || 0} shifts active</span>
          </div>
        </div>

        <button 
          type="button"
          onClick={() => setShowGuide(true)}
          className="inline-flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition-colors self-start sm:self-auto whitespace-nowrap shrink-0 cursor-pointer"
        >
          <BookOpen size={15} className="text-slate-500" />
          <span>HR Setup Guide</span>
        </button>
      </div>

      {message && (
        <div className={`p-4 rounded-2xl flex items-center shadow-xs animate-in fade-in slide-in-from-top-2 ${message.type === 'success' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'}`}>
          {message.type === 'success' ? <CheckCircle size={18} className="mr-2.5 text-emerald-600 shrink-0"/> : <AlertCircle size={18} className="mr-2.5 text-rose-600 shrink-0"/>}
          <span className="text-xs font-semibold">{message.text}</span>
        </div>
      )}

      {/* ======================= COLLAPSIBLE HR SETUP ASSISTANT ======================= */}
      <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 border border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-300 font-mono tabular-nums">
              <span>HR Setup Checklist</span>
              <span aria-hidden="true">·</span>
              <span>{completedStepsCount} of {setupSteps.length} configured</span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Optional guided checklist for shifts, geofencing, holidays, statutory codes, and kiosk terminals.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={applyRecommendedDefaults}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              title="Auto-fill recommended Indian factory configuration"
            >
              <Wand2 size={13} />
              <span>Auto-Fill Defaults</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSetupAssistant(!showSetupAssistant)}
              className="px-2.5 py-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl transition-colors text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <span>{showSetupAssistant ? 'Hide' : 'Show'}</span>
              {showSetupAssistant ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
          </div>
        </div>

        {showSetupAssistant && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mt-4 pt-4 border-t border-white/10">
            {setupSteps.map(step => (
              <button
                key={step.id}
                type="button"
                onClick={() => setActiveTab(step.tab === 'GENERAL' ? 'SHIFTS' : step.tab)}
                className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between cursor-pointer ${
                  step.done 
                    ? 'bg-white/10 border-emerald-500/30 hover:bg-white/15' 
                    : 'bg-white/5 border-white/10 hover:bg-white/10'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-mono text-slate-300">
                    {step.tab}
                  </span>
                  {step.done && <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />}
                </div>
                <div className="mt-2">
                  <div className="text-xs font-semibold text-white line-clamp-1">{step.label}</div>
                  <div className="text-[10px] text-slate-400 line-clamp-1 mt-0.5">{step.hint}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* --- ADVANCED HR SEGMENTED TABS CONTROLS --- */}
      <div className="flex items-center gap-1.5 p-1.5 bg-slate-200/70 rounded-2xl overflow-x-auto scrollbar-none">
        {[
          { id: 'SHIFTS', label: 'Shifts & Overtime', icon: Clock },
          { id: 'COMPLIANCE', label: '50% Rule & Statutory (PF/ESI)', icon: Shield },
          { id: 'CALENDAR', label: 'Holidays & Calendar', icon: CalendarDays },
          { id: 'LEAVES', label: 'Leave Policy', icon: Umbrella },
          { id: 'BRANCHES', label: 'Locations & Geofence', icon: GitBranch },
          { id: 'DEPARTMENTS', label: 'Departments', icon: Layers },
          { id: 'TERMINALS', label: 'Kiosk Terminals', icon: ScanFace },
          { id: 'EWA', label: 'Earned Wage Access', icon: IndianRupee },
          { id: 'EXPENSE_LIMITS', label: 'Expense Policy Limits', icon: Receipt },
          { id: 'WHATSAPP', label: 'WhatsApp Bridge', icon: MessageSquare },
          { id: 'ACCESSIBILITY', label: 'Field Mode & Accessibility', icon: Sun },
          { id: 'GENERAL', label: 'Break & Liveness Rules', icon: Coffee },
        ].map(tab => (
          <button 
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as any)}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors shrink-0 cursor-pointer ${
              activeTab === tab.id 
                ? 'bg-white text-slate-900 shadow-xs' 
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <tab.icon size={15} className={activeTab === tab.id ? 'text-blue-600' : 'text-slate-500'} />
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* ======================= GENERAL TAB ======================= */}
      {activeTab === 'GENERAL' && (
        <div className="animate-in fade-in duration-300">
          <div className="px-1 mb-3">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Organization Profile</h3>
          </div>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 mb-8">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                      <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Company / Site Name</label>
                      <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                              <Building className="h-4 w-4 text-slate-400" />
                          </div>
                          <input 
                              type="text" 
                              className="w-full pl-10 p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none text-slate-800 min-h-12 transition-all" 
                              value={orgProfile.companyName} 
                              onChange={(e) => setOrgProfile({...orgProfile, companyName: e.target.value})} 
                              placeholder="Enter your factory name"
                          />
                      </div>
                  </div>
                  <div>
                      <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Admin / Owner Name</label>
                      <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                              <User className="h-4 w-4 text-slate-400" />
                          </div>
                          <input 
                              type="text" 
                              className="w-full pl-10 p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none text-slate-800 min-h-12 transition-all" 
                              value={orgProfile.ownerName} 
                              onChange={(e) => setOrgProfile({...orgProfile, ownerName: e.target.value})} 
                              placeholder="Your full name"
                          />
                      </div>
                  </div>
              </div>
          </div>

          <div className="px-1 mb-3">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Automated Rules</h3>
          </div>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 mb-8">
            <label className="flex items-center justify-between mb-4 min-h-11 cursor-pointer">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-orange-50 rounded-xl">
                    <Coffee className="text-orange-500" size={20} />
                </div>
                <div>
                    <span className="text-sm font-black text-slate-800 uppercase tracking-tight block">Break Tracking</span>
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Auto-Deduction Logic</span>
                </div>
              </div>
              <div className="relative inline-flex items-center ml-4">
                <input 
                    type="checkbox" 
                    className="sr-only peer" 
                    checked={settings?.enableBreakTracking || false} 
                    onChange={(e) => setSettings(s => s ? {...s, enableBreakTracking: e.target.checked} : null)}
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
              </div>
            </label>

            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 mb-6">
                <div className="flex items-center text-slate-600 mb-2">
                    <Info size={14} className="mr-2 text-indigo-500" />
                    <span className="text-xs font-bold">What does this do?</span>
                </div>
                <ul className="space-y-2">
                    <li className="text-[11px] text-slate-500 font-medium flex items-start leading-normal">
                        <div className="w-1.5 h-1.5 bg-indigo-400 rounded-full mt-1 mr-2 shrink-0" />
                        Automatically deducts 1 hour (60 mins) from total working hours to account for lunch/rest periods.
                    </li>
                </ul>
            </div>

            {limits?.livenessDetectionEnabled ? (
                <label className="flex items-center justify-between mb-4 pt-6 border-t border-slate-100 min-h-11 cursor-pointer">
                  <div className="flex items-center space-x-3">
                    <div className="p-2 bg-purple-50 rounded-xl">
                        <ScanFace className="text-purple-500" size={20} />
                    </div>
                    <div>
                        <span className="text-sm font-black text-slate-800 uppercase tracking-tight block">Strict Liveness Detection</span>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Anti-Spoofing & Proxy Prevention</span>
                    </div>
                  </div>
                  <div className="relative inline-flex items-center ml-4">
                    <input 
                        type="checkbox" 
                        className="sr-only peer" 
                        checked={settings?.strictLiveness || false} 
                        onChange={(e) => setSettings(s => s ? {...s, strictLiveness: e.target.checked} : null)}
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-600"></div>
                  </div>
                </label>
            ) : (
                <div className="flex items-center justify-between mb-4 pt-6 border-t border-slate-100 min-h-11">
                  <div className="flex items-center space-x-3">
                    <div className="p-2 bg-purple-50 rounded-xl"><ScanFace className="text-purple-500" size={20} /></div>
                    <div>
                        <span className="text-sm font-black text-slate-800 uppercase tracking-tight block text-opacity-50">Strict Liveness Detection</span>
                        <span className="text-[10px] text-slate-400 font-bold uppercase block">Anti-Spoofing & Proxy Prevention</span>
                    </div>
                  </div>
                  <span className="bg-purple-100 text-purple-800 text-[10px] px-2 py-1 rounded font-black tracking-wide uppercase shrink-0">Pro Feature</span>
                </div>
            )}

            {limits?.livenessDetectionEnabled ? (
                <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                    <div className="flex items-center text-slate-600 mb-2">
                        <Info size={14} className="mr-2 text-purple-500" />
                        <span className="text-xs font-bold">What does this do?</span>
                    </div>
                    <ul className="space-y-2">
                        <li className="text-[11px] text-slate-500 font-medium flex items-start leading-normal">
                            <div className="w-1.5 h-1.5 bg-purple-400 rounded-full mt-1 mr-2 shrink-0" />
                            Requires workers to physically blink when facing the Kiosk.
                        </li>
                        <li className="text-[11px] text-slate-500 font-medium flex items-start leading-normal">
                            <div className="w-1.5 h-1.5 bg-purple-400 rounded-full mt-1 mr-2 shrink-0" />
                            Prevents "Proxy Punching" via printed photos or phone screens. Logs 3 failed attempts to Admin Notifications.
                        </li>
                    </ul>
                </div>
            ) : (
                <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 opacity-70">
                    <p className="text-xs text-slate-500">Requires workers to physically blink when facing the Kiosk. Upgrade to Pro to unlock anti-spoofing.</p>
                </div>
            )}
          </div>

          <div className="px-1 mb-3">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Government Statutory Standards (EPFO & ESIC)</h3>
          </div>
          
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 mb-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0 mt-0.5">
                  <Shield size={20} />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                    <span>Indian Statutory Return Settings</span>
                    <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Standard Compliant
                    </span>
                  </h4>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed max-w-xl">
                    Configure your <strong>EPFO Establishment ID</strong>, <strong>ESIC Employer Code</strong>, contribution percentages (12% EPF / 8.33% EPS / 0.75% ESIC), and wage ceilings for Form T, ECR 2.0 text file, and ESIC returns.
                  </p>
                  <div className="flex flex-wrap items-center gap-4 mt-3 text-xs text-slate-600 font-mono">
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
                      EPFO: {settings?.compliance?.pfRegistrationNumber || 'Not configured'}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-teal-500" />
                      ESIC: {settings?.compliance?.esicCode || 'Not configured'}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      EPF Cap: ₹15,000 | ESIC Cap: ₹21,000
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveTab('COMPLIANCE')}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold shadow-xs transition-all active:scale-95 shrink-0 self-start sm:self-center"
              >
                <span>Configure Statutory</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ======================= ACCESSIBILITY & FIELD MODE TAB ======================= */}
      {activeTab === 'ACCESSIBILITY' && (
        <div className="animate-in fade-in duration-300 space-y-6 mb-8">
          
          {/* Main Master Toggle Banner */}
          <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-black text-white rounded-3xl p-6 shadow-md border-2 border-slate-700 relative overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 relative z-10">
              <div className="max-w-2xl">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-400 text-black">
                    Sunlight &amp; Low-Vision Mode
                  </span>
                  <span className="text-xs text-slate-300 font-mono">
                    WCAG 2.1 AAA Compliant (Contrast ≥ 7.0:1)
                  </span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-1.5 flex items-center gap-2.5">
                  <Sun className="text-amber-400 shrink-0" size={26} />
                  <span>High-Contrast &quot;Field Mode&quot;</span>
                </h2>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  Engineered for frontline workers operating outdoors in intense sunlight, open factory gates, and loading docks without shade. Enforces high-reflectance pure white backgrounds (#ffffff), dense near-black text (#000000), large body fonts (≥ 16px), and enlarged critical timestamps and wage metrics (≥ 18px).
                </p>
              </div>

              {/* Master Switch */}
              <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    toggleFieldMode();
                    if (!isFieldMode) {
                      toast.success("Field Mode Activated: Sunlight-optimized high contrast (≥ 7:1) enabled.");
                    } else {
                      toast.info("Standard theme restored.");
                    }
                  }}
                  className={`px-5 py-3 rounded-2xl font-black text-sm flex items-center gap-3 transition-all active:scale-95 shadow-lg border-2 cursor-pointer ${
                    isFieldMode
                      ? 'bg-amber-400 hover:bg-amber-300 text-black border-amber-300 ring-4 ring-amber-400/30'
                      : 'bg-white hover:bg-slate-100 text-slate-900 border-slate-200'
                  }`}
                  aria-pressed={isFieldMode}
                >
                  <Sun size={20} className={isFieldMode ? 'text-black' : 'text-amber-500'} />
                  <span>{isFieldMode ? 'Field Mode: ACTIVE (ON)' : 'Activate Field Mode'}</span>
                </button>
                <span className="text-[11px] text-slate-400 font-medium">
                  {isFieldMode ? 'Persists across sessions & devices' : 'Click to instantly boost legibility'}
                </span>
              </div>
            </div>
          </div>

          {/* Core Accessibility Pillars (Grid of 4) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-2xl border-2 border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Contrast Standard</span>
                <div className="text-2xl font-black text-slate-900 font-mono mt-1">≥ 7.0:1</div>
                <p className="text-xs text-slate-600 mt-1">
                  Exceeds standard WCAG AA (4.5:1) to satisfy enhanced AAA sunlight specifications. Pure black on pure white delivers 21.0:1.
                </p>
              </div>
              <span className="mt-3 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded self-start">
                WCAG 2.1 AAA
              </span>
            </div>

            <div className="bg-white p-5 rounded-2xl border-2 border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Typography Scale</span>
                <div className="text-2xl font-black text-slate-900 font-mono mt-1">≥ 16px / ≥ 18px</div>
                <p className="text-xs text-slate-600 mt-1">
                  Body type is scaled to minimum 16px. Critical data (punch timestamps, counts, wage amounts) render at ≥ 18px to 20px.
                </p>
              </div>
              <span className="mt-3 text-[11px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded self-start">
                Zero Squinting
              </span>
            </div>

            <div className="bg-white p-5 rounded-2xl border-2 border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Information Delivery</span>
                <div className="text-2xl font-black text-slate-900 font-mono mt-1">Text + Icon</div>
                <p className="text-xs text-slate-600 mt-1">
                  Critical statuses (present, absent, late, leave) always pair a clear text label with a distinct icon. Never colour alone.
                </p>
              </div>
              <span className="mt-3 text-[11px] font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded self-start">
                Colour-Blind Safe
              </span>
            </div>

            <div className="bg-white p-5 rounded-2xl border-2 border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Low-Vision Gating</span>
                <div className="text-2xl font-black text-slate-900 font-mono mt-1">All Roles</div>
                <p className="text-xs text-slate-600 mt-1">
                  Available as a universal accessibility option for office staff, factory owners, supervisors, and workers with low vision.
                </p>
              </div>
              <span className="mt-3 text-[11px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded self-start">
                Universal Access
              </span>
            </div>
          </div>

          {/* Interactive Simulation & Live Demonstration */}
          <div className="bg-white rounded-3xl p-6 border-2 border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="font-extrabold text-base text-slate-900">
                  Live Attendance Status &amp; Punch Card Preview
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Preview how factory personnel statuses render in the active theme ({isFieldMode ? 'Field Mode' : 'Standard Theme'}).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setA11yModalOpen(true)}
                  className="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-xl border border-indigo-200 flex items-center gap-1.5 transition-colors shadow-2xs"
                >
                  <ShieldCheck size={16} className="text-indigo-600" />
                  <span>Run axe-core Audit</span>
                </button>
              </div>
            </div>

            {/* Status Badges Showcase (Demonstrating text + icon, never color alone) */}
            <div className="space-y-2">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                Standardised Status Badges (Always Text Label + Accessible Icon):
              </span>
              <div className="flex items-center gap-2.5 flex-wrap">
                <FieldStatusBadge status="PRESENT" isCriticalMetric={true} />
                <FieldStatusBadge status="HALF_DAY" isCriticalMetric={true} />
                <FieldStatusBadge status="LATE" isLate={true} lateMinutes={35} isCriticalMetric={true} />
                <FieldStatusBadge status="ABSENT" isCriticalMetric={true} />
                <FieldStatusBadge status="ON_LEAVE" isCriticalMetric={true} />
                <FieldStatusBadge status="PENDING" isCriticalMetric={true} />
              </div>
            </div>

            {/* Mock Worker Card Rendering under Active Mode */}
            <div className="mt-4 p-5 rounded-2xl border-2 border-slate-300 bg-slate-50/50 space-y-3">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-slate-800 text-white font-bold flex items-center justify-center text-base">
                    R
                  </div>
                  <div>
                    <h4 className="font-extrabold text-slate-900 text-base">Ramesh Sharma</h4>
                    <p className="text-xs text-slate-500">CNC Operator · Shift 1 (08:00 AM – 04:30 PM)</p>
                  </div>
                </div>
                <FieldStatusBadge status="PRESENT" isCriticalMetric={true} />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block text-[11px]">Clock-In:</span>
                  <strong className="text-slate-900 font-mono text-base tabular-nums">07:54 AM</strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Working Hours:</span>
                  <strong className="text-slate-900 font-mono text-base tabular-nums">8.2 hrs</strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Daily Wage:</span>
                  <strong className="text-slate-900 font-mono text-base tabular-nums">₹ 650</strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Punches Today:</span>
                  <strong className="text-slate-900 font-mono text-base tabular-nums">2 Punches</strong>
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  className="px-4 py-2 bg-black text-white font-bold text-xs rounded-xl border border-black shadow-xs hover:bg-slate-800 transition-colors"
                >
                  Primary Action (21.0:1)
                </button>
                <button
                  type="button"
                  className="px-4 py-2 bg-white text-slate-900 font-bold text-xs rounded-xl border-2 border-slate-400 hover:border-black transition-colors"
                >
                  Secondary Action
                </button>
              </div>
            </div>
          </div>

          {/* Brand Color Fallback Mapping Table */}
          <div className="bg-white rounded-3xl p-6 border-2 border-slate-200 shadow-sm space-y-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-mono text-[10px] font-bold">
                  DOCUMENTED SPECIFICATION
                </span>
                <h3 className="font-extrabold text-base text-slate-900">
                  Brand Color Fallback Mapping (Sunlight Override Table)
                </h3>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                When tenant brand colors conflict with sunlight readability or fail the 7.0:1 contrast ratio against the white background, the deterministic high-contrast mappings below take precedence.
              </p>
            </div>

            <div className="overflow-x-auto border-2 border-slate-200 rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-700 uppercase font-bold text-[11px] border-b-2 border-slate-200">
                  <tr>
                    <th className="p-3">Interface Element / Role</th>
                    <th className="p-3">Standard Brand Value</th>
                    <th className="p-3">Field Mode Override</th>
                    <th className="p-3">Contrast Ratio</th>
                    <th className="p-3">WCAG Level</th>
                    <th className="p-3">Technical Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-800">
                  {FIELD_MODE_FALLBACK_MAPPINGS.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-3 font-bold text-slate-900">{row.role}</td>
                      <td className="p-3 font-mono text-[11px] text-slate-600">{row.defaultBrandToken}</td>
                      <td className="p-3">
                        <span className="font-mono text-[11px] font-bold bg-black text-white px-1.5 py-0.5 rounded">
                          {row.fieldModeOverride}
                        </span>
                      </td>
                      <td className="p-3 font-mono font-black text-emerald-800">
                        {row.contrastRatio.toFixed(1)}:1
                      </td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-bold font-mono text-[10px]">
                          {row.wcagLevel}
                        </span>
                      </td>
                      <td className="p-3 text-slate-600 text-[11px]">{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Quick Links & Information */}
          <div className="p-4 bg-blue-50 border border-blue-200 rounded-2xl flex items-start gap-3 text-xs text-blue-950">
            <Info size={18} className="text-blue-700 shrink-0 mt-0.5" />
            <div>
              <strong className="font-bold">Quick Access Reminder:</strong> You do not need to visit Settings every time. Field workers and supervisors can quickly toggle Field Mode from the top navigation bar or the quick-access button on the <strong>Attendance</strong> screen at any moment.
            </div>
          </div>

        </div>
      )}

      {/* ======================= LEAVES POLICY TAB ======================= */}
      {activeTab === 'LEAVES' && (
        <div className="animate-in fade-in duration-300 space-y-6 mb-8">
          {/* Leaves Guidance Banner */}
          <div className="bg-gradient-to-r from-emerald-50 via-teal-50/50 to-emerald-50 p-5 rounded-3xl border border-emerald-100 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
              <Umbrella size={19} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-slate-900 text-sm">Annual Leave Entitlements &amp; Policy</h4>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                  Labor Laws Standard
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Configure annual leave quotas granted to your workforce. Approved leaves are recorded under standard muster codes (CL/SL/PL) and count as paid days in monthly payroll without wage deduction.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3 text-xs">
                <div className="bg-white/80 p-3 rounded-xl border border-emerald-100/70">
                  <div className="font-bold text-slate-800 text-xs">Casual Leave (CL)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">For urgent personal matters. Typically 7–12 days per calendar year.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-emerald-100/70">
                  <div className="font-bold text-slate-800 text-xs">Sick Leave (SL)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">For medical recovery. Typically 7–10 days per calendar year.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-emerald-100/70">
                  <div className="font-bold text-slate-800 text-xs">Privilege Leave (PL)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Earned annual leave under Factories Act (1 day earned for every 20 days worked).</div>
                </div>
              </div>
            </div>
          </div>

          <div className="px-1 mb-3">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Annual Leave Balances</h3>
          </div>
            
            {limits?.advancedLeavesEnabled ? (
                <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-6">
                    <p className="text-sm text-slate-500 font-medium">Define the default number of leaves granted to workers annually.</p>
                    
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <div>
                            <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Casual Leaves (CL)</label>
                            <input type="number" className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" 
                                value={settings?.leavePolicy?.cl || 0} onChange={(e) => setSettings(s => s ? {...s, leavePolicy: {...(s.leavePolicy || {cl:0, sl:0, pl:0, allowNegativeBalance: false}), cl: Number(e.target.value)}} : null)} 
                            />
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Sick Leaves (SL)</label>
                            <input type="number" className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" 
                                value={settings?.leavePolicy?.sl || 0} onChange={(e) => setSettings(s => s ? {...s, leavePolicy: {...(s.leavePolicy || {cl:0, sl:0, pl:0, allowNegativeBalance: false}), sl: Number(e.target.value)}} : null)} 
                            />
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Privilege Leaves (PL)</label>
                            <input type="number" className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" 
                                value={settings?.leavePolicy?.pl || 0} onChange={(e) => setSettings(s => s ? {...s, leavePolicy: {...(s.leavePolicy || {cl:0, sl:0, pl:0, allowNegativeBalance: false}), pl: Number(e.target.value)}} : null)} 
                            />
                        </div>
                    </div>

                    <label className="pt-6 border-t border-slate-100 flex items-center justify-between cursor-pointer min-h-11">
                        <div>
                            <span className="text-sm font-bold text-slate-800 block">Allow Negative Balances</span>
                            <span className="text-[11px] text-slate-500 mt-1 max-w-sm block">If toggled off, any leave applied when balance is 0 will automatically convert to Unpaid Leave (LWP).</span>
                        </div>
                        <div className="relative inline-flex items-center ml-4 shrink-0">
                            <input type="checkbox" className="sr-only peer" 
                                checked={settings?.leavePolicy?.allowNegativeBalance ?? false} 
                                onChange={(e) => setSettings(s => s ? {...s, leavePolicy: {...(s.leavePolicy || {cl:0, sl:0, pl:0}), allowNegativeBalance: e.target.checked}} : null)}
                            />
                            <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                        </div>
                    </label>
                </div>
            ) : (
                <div className="bg-gray-100 rounded-3xl shadow-inner border border-gray-200 p-6 opacity-70">
                    <div className="flex items-center mb-2">
                        <Lock className="text-gray-500 mr-2" size={18} />
                        <h3 className="font-bold text-gray-800">Advanced Leaves Locked</h3>
                    </div>
                    <p className="text-xs text-gray-600">
                        Tracking structured paid leaves (CL/SL/PL) and negative balances requires the Pro Plan.
                    </p>
                </div>
            )}

            {/* BULK LEAVE BALANCE MIGRATION CARD */}
            <div className="mt-6 bg-white rounded-3xl shadow-sm border border-indigo-100 p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-bold text-slate-900">
                      Bulk Leave Balance Import (Opening Balance Migration)
                    </h4>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200">
                      Transactional
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
                    Switching from another payroll or HR system mid-year? Upload an Excel sheet with workers&apos; current Earned (EL), Sick (SL), and Casual (CL) balances to set absolute opening balances from your migration date forward.
                  </p>
                </div>

                <div className="flex items-center flex-wrap gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const liveWorkers = profile?.tenantId
                          ? await dbService.getWorkers(profile.tenantId)
                          : [];
                        const fileName = downloadLeaveBalanceTemplate({
                          existingWorkers: liveWorkers,
                          prefillExistingWorkers: true,
                        });
                        toast.success(`Downloaded ${fileName}`);
                      } catch {
                        toast.error(`Failed to download ${LEAVE_BALANCE_TEMPLATE_FILENAME}`);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-bold cursor-pointer"
                  >
                    <Download size={14} />
                    <span>Download Template</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBulkLeaveImport(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                  >
                    <Upload size={14} />
                    <span>Import Leave Balances</span>
                  </button>
                </div>
              </div>
            </div>
        </div>
      )}

      {/* ======================= HOLIDAY CALENDAR TAB ======================= */}
      {activeTab === 'CALENDAR' && (
        <div className="animate-in fade-in duration-300 space-y-8 mb-8">
          {/* Calendar Guidance Banner */}
          <div className="bg-gradient-to-r from-indigo-50 via-blue-50/50 to-indigo-50 p-5 rounded-3xl border border-indigo-100 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
              <CalendarDays size={19} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-slate-900 text-sm">Weekly Rest Days &amp; Factory Public Holidays</h4>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 border border-indigo-200">
                  Muster Roll Form T
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Weekly off days (e.g. Sunday) and registered paid holidays (PH) reflect on the daily muster roll columns. Under standard Indian factory wage practices, permanent and regular staff receive paid weekly offs.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3 text-xs">
                <div className="bg-white/80 p-3 rounded-xl border border-indigo-100/70">
                  <div className="font-bold text-slate-800 text-xs">Sandwich Rule</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">When enabled, if a worker is absent on both the day before AND after a holiday/weekly off, that rest day becomes unpaid.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-indigo-100/70">
                  <div className="font-bold text-slate-800 text-xs">Holiday Worked Multiplier</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Employees who work on a declared holiday earn premium pay (default 2.0x standard rate).</div>
                </div>
              </div>
            </div>
          </div>
            
            {/* WEEKLY OFFS */}
            <section>
                <div className="px-1 mb-3">
                    <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Weekly Offs</h3>
                </div>
                <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6">
                    <p className="text-sm font-bold text-slate-800 mb-4">Select default weekly off days</p>
                    <div className="flex flex-wrap gap-3 mb-6">
                        {DAYS_OF_WEEK.map((day) => {
                            const isSelected = settings?.weeklyOffs?.defaultDays?.includes(day.id) ?? (day.id === 0);
                            return (
                                <button
                                    key={day.id}
                                    onClick={() => toggleWeeklyOff(day.id)}
                                    className={`px-4 min-h-11 rounded-2xl text-sm font-bold transition-all border ${
                                        isSelected 
                                        ? 'bg-indigo-600 border-indigo-600 text-white shadow-md' 
                                        : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                                    }`}
                                >
                                    {day.label}
                                </button>
                            );
                        })}
                    </div>

                    {(settings?.weeklyOffs?.defaultDays?.includes(6) || false) && (
                        <div className="bg-indigo-50 border border-indigo-100 p-4 rounded-2xl animate-in fade-in slide-in-from-top-2">
                            <label className="text-[10px] font-black text-indigo-800 uppercase mb-2 block tracking-tighter ml-1">Saturday Working Rule</label>
                            <select 
                                className="w-full md:w-1/2 p-3.5 bg-white border border-indigo-200 rounded-xl text-sm font-bold text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 min-h-12"
                                value={settings?.weeklyOffs?.saturdayRule || 'ALL'}
                                onChange={(e) => updateSaturdayRule(e.target.value)}
                            >
                                <option value="ALL">All Saturdays are Off</option>
                                <option value="ALTERNATE">Alternate Saturdays (2nd & 4th Off)</option>
                                <option value="FIRST_THIRD">1st & 3rd Saturdays Off</option>
                            </select>
                        </div>
                    )}
                </div>
            </section>

            {/* SANDWICH RULE & HOLIDAY PAY */}
            <section>
                <div className="px-1 mb-3">
                    <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Payroll Rules</h3>
                </div>
                <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-6">
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-sm font-bold text-slate-800">Enable Sandwich Rule</p>
                            <p className="text-[11px] text-slate-500 mt-1 max-w-sm">If a worker is absent on the day before AND the day after a holiday/weekly off, the holiday becomes unpaid.</p>
                        </div>
                        {limits?.advancedLeavesEnabled ? (
                        <label className="relative inline-flex items-center cursor-pointer ml-4 min-h-11">
                            <input 
                                type="checkbox" 
                                className="sr-only peer" 
                                checked={settings?.enableSandwichRule ?? false} 
                                onChange={(e) => setSettings(s => s ? {...s, enableSandwichRule: e.target.checked} : null)}
                            />
                            <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
                        </label>
                        ) : (
                          <span className="bg-gray-100 text-gray-500 text-[10px] px-2 py-1 rounded font-black tracking-wide uppercase shadow-sm ml-4 whitespace-nowrap"><Lock size={10} className="inline mr-1 mb-0.5"/> Pro Plan</span>
                        )}
                    </div>

                    <div className="border-t border-slate-100 pt-6">
                        <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Holiday Pay Multiplier</label>
                        <div className="flex items-center space-x-3">
                            <div className="relative">
                                <input 
                                    type="number" 
                                    step="0.5" min="1" max="5"
                                    className="w-24 pl-3 pr-8 py-3.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none text-slate-800 min-h-12" 
                                    value={settings?.holidayPayMultiplier || 2.0} 
                                    onChange={(e) => setSettings(s => s ? {...s, holidayPayMultiplier: Number(e.target.value)} : null)} 
                                />
                                <span className="absolute right-3 top-4 text-xs font-bold text-slate-400">x</span>
                            </div>
                            <p className="text-[11px] text-slate-500 leading-tight max-w-50">
                                Rate applied when a worker physically checks in on a declared holiday or weekly off.
                            </p>
                        </div>
                    </div>

                </div>
            </section>

            {/* PUBLIC HOLIDAYS */}
            <section>
                <div className="px-1 mb-3 flex justify-between items-end">
                    <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Public Holidays</h3>
                </div>
                
                {limits?.publicHolidaysEnabled ? (
                  <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
                      <div className="p-6 bg-slate-50 border-b border-slate-100">
                          <h4 className="text-sm font-black text-slate-800 mb-4 tracking-tight">Register New Holiday</h4>
                          
                          <div className="flex flex-col md:flex-row flex-wrap gap-4">
                              <div className="flex-1 min-w-50">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Holiday Name</label>
                                  <input 
                                      type="text" 
                                      placeholder="e.g. Diwali, Holi" 
                                      className="w-full min-h-12 px-4 bg-white border border-slate-200 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 shadow-sm"
                                      value={newHolidayName}
                                      onChange={(e) => setNewHolidayName(e.target.value)}
                                  />
                              </div>

                              <div className="w-full md:w-40">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Date</label>
                                  <input 
                                      type="date" 
                                      className="w-full min-h-12 px-4 bg-white border border-slate-200 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 shadow-sm"
                                      value={newHolidayDate}
                                      onChange={(e) => setNewHolidayDate(e.target.value)}
                                  />
                              </div>
                              
                              <div className="w-full md:w-40">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase mb-1.5 block ml-1">Pay Type</label>
                                  <select 
                                      className="w-full min-h-12 px-4 bg-white border border-slate-200 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-700 shadow-sm appearance-none"
                                      value={newHolidayPaid ? 'PAID' : 'UNPAID'}
                                      onChange={(e) => setNewHolidayPaid(e.target.value === 'PAID')}
                                  >
                                      <option value="PAID">Paid (Full Wage)</option>
                                      <option value="UNPAID">Unpaid</option>
                                  </select>
                              </div>

                              <div className="w-full md:w-28 flex items-end">
                                  <button 
                                      type="button"
                                      onClick={handleAddHoliday}
                                      disabled={!newHolidayName.trim() || !newHolidayDate}
                                      className="w-full min-h-12 bg-indigo-600 text-white rounded-xl font-bold hover:bg-indigo-700 transition-colors disabled:opacity-50 flex items-center justify-center shadow-md shadow-indigo-100"
                                  >
                                      <Plus size={18} className="mr-1"/> Add
                                  </button>
                              </div>
                          </div>
                      </div>
                      
                      <div className="p-2">
                          {(settings?.holidays || []).length > 0 ? (
                              <div className="divide-y divide-slate-50">
                                  {settings?.holidays?.map((holiday) => (
                                      <div key={holiday.id} className="flex items-center justify-between p-4 rounded-2xl hover:bg-slate-50 transition-colors">
                                          <div className="flex items-center space-x-4">
                                              <div className="bg-white border border-slate-200 shadow-sm rounded-xl overflow-hidden text-center min-w-16 flex flex-col">
                                                  <div className={`text-[10px] font-black uppercase py-1 tracking-widest ${holiday.isPaid ? 'bg-indigo-500 text-white' : 'bg-slate-400 text-white'}`}>
                                                      {new Date(holiday.date).toLocaleDateString('en-US', { month: 'short' })}
                                                  </div>
                                                  <div className="text-xl font-black text-slate-800 py-1.5">
                                                      {new Date(holiday.date).getDate()}
                                                  </div>
                                              </div>
                                              
                                              <div>
                                                  <h4 className="font-bold text-slate-800 text-base leading-tight">{holiday.name}</h4>
                                                  <span className={`text-[9px] font-black tracking-widest uppercase px-2 py-0.5 rounded flex items-center w-max mt-1.5 ${holiday.isPaid ? 'bg-green-100 text-green-700' : 'bg-slate-200 text-slate-600'}`}>
                                                      {holiday.isPaid ? 'Paid Holiday' : 'Unpaid Holiday'}
                                                  </span>
                                              </div>
                                          </div>
                                          {/* Mobile Optimization: w-11 h-11 wrapper ensures > 44px touch area */}
                                          <div className="w-11 h-11 flex items-center justify-center">
                                            <button 
                                                type="button"
                                                onClick={() => removeHoliday(holiday.id)}
                                                className="text-slate-400 hover:text-red-500 bg-white hover:bg-red-50 p-2.5 rounded-xl border border-slate-100 hover:border-red-100 transition-all shadow-sm"
                                            >
                                                <Trash2 size={18}/>
                                            </button>
                                          </div>
                                      </div>
                                  ))}
                              </div>
                          ) : (
                              <div className="p-10 text-center text-slate-400">
                                  <CalendarDays size={48} className="mx-auto text-slate-200 mb-3" />
                                  <p className="text-sm font-medium">No public holidays registered.</p>
                              </div>
                          )}
                      </div>
                  </div>
                ) : (
                  <div className="bg-gray-100 rounded-3xl shadow-inner border border-gray-200 p-6 opacity-70">
                      <div className="flex items-center mb-2">
                          <Lock className="text-gray-500 mr-2" size={18} />
                          <h3 className="font-bold text-gray-800">Public Holidays Locked</h3>
                      </div>
                      <p className="text-xs text-gray-600">
                          Managing public holidays and specific holiday multi-pay is available on the Starter plan and above.
                      </p>
                  </div>
                )}
            </section>
        </div>
      )}

      {/* ======================= SHIFTS TAB ======================= */}
      {activeTab === 'SHIFTS' && (
        <div className="space-y-6 mb-8 animate-in fade-in duration-300">
          {/* Shift Guidance Info Banner */}
          <div className="bg-gradient-to-r from-blue-50 via-indigo-50/50 to-blue-50 p-5 rounded-3xl border border-blue-100 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
              <Clock size={19} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-slate-900 text-sm">Shift Schedules &amp; Overtime Rules</h4>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 border border-blue-200">
                  Factories Act Compliant
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Define operational shifts for your factory workforce. Attendance punches at gate terminals are automatically validated against these shift parameters.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3 text-xs">
                <div className="bg-white/80 p-3 rounded-xl border border-blue-100/70">
                  <div className="font-bold text-slate-800 text-xs">Grace Period</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Late arrival grace (e.g. 15 mins). After maximum monthly grace strikes, record flags for review.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-blue-100/70">
                  <div className="font-bold text-slate-800 text-xs">Overtime (2x Pay)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Under the Indian Factories Act, working past the OT trigger minutes earns overtime at double rate.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-blue-100/70">
                  <div className="font-bold text-slate-800 text-xs">Lunch / Rest Interval</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Auto-deduction subtracts 1 hour (60 min) for meal times when enabled in General settings.</div>
                </div>
              </div>
            </div>
          </div>

          {/* Direct Link to Roster & Pre-Publish Validation */}
          {onNavigate && (
            <div 
              onClick={() => onNavigate('ROSTER')}
              className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white p-4 rounded-2xl flex items-center justify-between cursor-pointer hover:border-blue-400 border border-blue-800 shadow-sm transition-all group"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 text-white flex items-center justify-center shrink-0">
                  <Calendar size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-xs text-white">Weekly Shift Roster &amp; Pre-Publish Validation</span>
                    <span className="text-[10px] bg-blue-500/40 text-blue-200 px-2 py-0.5 rounded font-mono">Pre-Publish Engine</span>
                  </div>
                  <p className="text-[11px] text-blue-200 mt-0.5">
                    Assign workers to shifts and run real-time conflict validation for double-booking, 11h rest periods, and 48h weekly overtime limits.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-bold text-blue-200 group-hover:text-white shrink-0 ml-4">
                <span>Open Roster</span>
                <ChevronRight size={16} className="group-hover:translate-x-1 transition-transform" />
              </div>
            </div>
          )}

          {/* Overtime Multiplier Control (Nested in Advanced HR Settings) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Overtime Pay Multiplier</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Multiplier applied to hourly wages when workers exceed standard shift hours. Factories Act standard is 2.0x.
                </p>
              </div>
              <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl shrink-0">
                {[1.0, 1.5, 2.0].map((mult) => (
                  <button
                    key={mult}
                    type="button"
                    onClick={() => setSettings(s => s ? { ...s, overtimeMultiplier: mult } : null)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors cursor-pointer ${
                      (settings?.overtimeMultiplier ?? 2.0) === mult
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {mult.toFixed(1)}x
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap justify-between items-center gap-3 px-1">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Active Shift Profiles</h3>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setShiftWizardInitialStep('SHIFTS');
                    setShowShiftStatutoryWizard(true);
                  }}
                  className="text-white text-xs sm:text-sm font-bold flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 px-3.5 min-h-11 rounded-xl transition-colors cursor-pointer"
                >
                  <Upload size={15} /> Import Shifts &amp; Statutory
                </button>
                <button onClick={addShift} className="text-indigo-600 text-sm font-bold flex items-center bg-indigo-50 px-4 min-h-11 rounded-xl hover:bg-indigo-100 transition-colors cursor-pointer">
                    <Plus size={16} className="mr-1"/> Add New
                </button>
              </div>
          </div>

          {(() => {
            const overlapPairs = detectOverlappingShiftPairs(settings?.shifts || []);
            if (overlapPairs.length === 0) return null;
            return (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-bold text-amber-900">
                    Overlapping Shifts Detected ({overlapPairs.length}) — Allowed with Assignment Caution
                  </p>
                  <p className="text-xs text-amber-800 leading-relaxed">
                    Overlapping factory shifts are permitted, but avoid assigning the same worker to two overlapping shifts on the same day.
                  </p>
                  <ul className="space-y-1 pt-1">
                    {overlapPairs.map((pair, idx) => (
                      <li key={idx} className="text-[11px] font-medium text-amber-900">
                        • {pair.message}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })()}

          {settings?.shifts.map((shift) => (
            <div key={shift.id} className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden transition-all">
              <div className="p-5 border-b border-slate-50 flex justify-between items-center bg-slate-50/30 gap-2">
                  <div className="flex items-center space-x-3 w-full min-w-0">
                      <div className="p-2 bg-white rounded-xl shadow-sm border border-slate-100 shrink-0">
                          <Clock className="text-indigo-500" size={18} />
                      </div>
                      <input className="font-black text-slate-800 bg-transparent border-b-2 border-transparent focus:border-indigo-500 outline-none px-1 w-full min-h-11" value={shift.name} onChange={(e) => updateShift(shift.id, { name: e.target.value })} disabled={shift.id === 'default'}/>
                  </div>
                  {typeof shift.minHalfDayHours === 'number' && shift.minHalfDayHours > 0 && (
                    <span className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-100 whitespace-nowrap">
                      Half-Day: {shift.minHalfDayHours}h
                    </span>
                  )}
                  {shift.id !== 'default' && (
                    <div className="w-11 h-11 flex items-center justify-center shrink-0">
                      <button onClick={() => removeShift(shift.id)} className="text-slate-300 hover:text-red-500 transition-colors p-2"><Trash2 size={18} /></button>
                    </div>
                  )}
              </div>
              
              <div className="p-6 grid grid-cols-2 gap-x-4 gap-y-6">
                  <div className="col-span-1">
                    <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Shift Start</label>
                    <input type="time" className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" value={shift.startTime} onChange={(e) => updateShift(shift.id, { startTime: e.target.value })} />
                  </div>
                  <div className="col-span-1">
                    <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Shift End</label>
                    <input type="time" className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" value={shift.endTime} onChange={(e) => updateShift(shift.id, { endTime: e.target.value })} />
                  </div>
                  <div className="col-span-1">
                    <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Late Grace (Mins)</label>
                    <div className="relative">
                      <input type="number" className="w-full p-3.5 pr-8 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none min-h-12" value={shift.gracePeriodMins} onChange={(e) => updateShift(shift.id, { gracePeriodMins: parseInt(e.target.value) })} />
                      <span className="absolute right-3 top-4 text-[10px] font-bold text-slate-400">min</span>
                    </div>
                  </div>
                  <div className="col-span-1">
                    <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Allowed Late / Month</label>
                    <div className="relative">
                      <input type="number" className="w-full p-3.5 pr-8 bg-slate-50 border rounded-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none border-indigo-100 min-h-12" value={shift.maxGraceAllowed} onChange={(e) => updateShift(shift.id, { maxGraceAllowed: parseInt(e.target.value) })} />
                      <Calendar className="absolute right-3 top-4 text-indigo-300" size={14} />
                    </div>
                  </div>

                  <div className="col-span-2 bg-blue-50/50 p-4 rounded-xl border border-blue-100">
                    <label className="text-[10px] font-black text-blue-800 uppercase mb-1.5 block tracking-tighter ml-1">Min. Extra Mins to Trigger OT</label>
                    <div className="relative">
                      <input 
                         type="number" 
                         className="w-full p-3.5 pr-14 bg-white border border-blue-200 rounded-xl text-sm font-bold focus:ring-2 focus:ring-blue-500 outline-none text-blue-900 min-h-12" 
                         value={shift.minOvertimeMins || 0} 
                         onChange={(e) => updateShift(shift.id, { minOvertimeMins: parseInt(e.target.value) || 0 })} 
                      />
                      <span className="absolute right-3 top-4 text-[10px] font-bold text-blue-400">minutes</span>
                    </div>
                    <p className="text-[9px] text-blue-600 mt-2 font-medium leading-relaxed">
                      Workers must stay this many minutes past Shift End for OT to count. (Prevents 5-minute punch-out delays from costing you).
                    </p>
                  </div>
                  
                  <div className="col-span-2">
                     <div className="bg-amber-50 rounded-2xl p-3 flex items-start">
                        <AlertCircle className="text-amber-500 mt-0.5 mr-2 shrink-0" size={14} />
                        <p className="text-[10px] leading-relaxed text-amber-700 font-medium">
                          If a worker exceeds <b>{shift.maxGraceAllowed} late arrivals</b> in a month, the system will flag the record for salary deduction or warning.
                        </p>
                     </div>
                  </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ======================= BRANCHES TAB ======================= */}
      {activeTab === 'BRANCHES' && (
        <div className="space-y-6 mb-8 animate-in fade-in duration-300">
          {/* Branches & Geofence Banner */}
          <div className="bg-gradient-to-r from-emerald-50 via-green-50/50 to-emerald-50 p-5 rounded-3xl border border-emerald-100 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
              <MapPin size={19} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-slate-900 text-sm">Factory Premises &amp; GPS Geofencing</h4>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                  Perimeter Security
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Pinpoint your physical factory GPS coordinates. When supervisors or workers punch on mobile devices, the system validates that they are within the boundary radius (e.g. 150m) to prevent remote off-site punching.
              </p>
            </div>
          </div>

          {/* SHIFT-SCOPED BREADCRUMBS CONFIGURATION (KEY AC 1, 4) */}
          <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
                  <Navigation size={19} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-slate-900 text-sm">Shift-Scoped Breadcrumbs (Route Tracking)</h4>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                      Opt-In &bull; E16-S3
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Shift-scoped location tracking during active work shifts for route verification and worker safety. Starts strictly at Punch IN and ends on Punch OUT.
                  </p>
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input 
                  type="checkbox" 
                  className="sr-only peer"
                  checked={settings?.breadcrumbsConfig?.enabled ?? false}
                  disabled={tenantPlan === 'FREE'}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setSettings(prev => {
                      if (!prev) return prev;
                      return {
                        ...prev,
                        breadcrumbsEnabled: enabled,
                        breadcrumbsConfig: {
                          enabled,
                          trackingMode: enabled ? 'BREADCRUMB' : 'PUNCH_ONLY',
                          movingIntervalMinutes: prev.breadcrumbsConfig?.movingIntervalMinutes || 8,
                          stationaryIntervalMinutes: prev.breadcrumbsConfig?.stationaryIntervalMinutes || 30,
                          hardCapIntervalMinutes: 5,
                          privacyPauseDurationsMinutes: [15, 30, 60],
                          retentionDays: 30
                        }
                      };
                    });
                  }}
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
              </label>
            </div>

            {tenantPlan === 'FREE' ? (
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                <Lock size={15} className="text-slate-400 shrink-0" />
                <span>Shift-scoped breadcrumbs are disabled entirely on Free plan. Upgrade to Pro or Enterprise to enable route tracking.</span>
              </div>
            ) : settings?.breadcrumbsConfig?.enabled && (
              <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                    Moving Heartbeat Cadence
                  </label>
                  <div className="flex items-center gap-2">
                    <input 
                      type="number" 
                      min={5} 
                      max={20} 
                      className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white outline-none"
                      value={settings?.breadcrumbsConfig?.movingIntervalMinutes || 8}
                      onChange={(e) => {
                        const val = Math.max(5, parseInt(e.target.value) || 8); // Hard cap min 5 min
                        setSettings(prev => {
                          if (!prev) return prev;
                          return {
                            ...prev,
                            breadcrumbsConfig: {
                              enabled: prev.breadcrumbsConfig?.enabled ?? true,
                              trackingMode: prev.breadcrumbsConfig?.trackingMode ?? 'BREADCRUMB',
                              stationaryIntervalMinutes: prev.breadcrumbsConfig?.stationaryIntervalMinutes ?? 30,
                              hardCapIntervalMinutes: 5,
                              privacyPauseDurationsMinutes: [15, 30, 60],
                              retentionDays: 30,
                              ...prev.breadcrumbsConfig,
                              movingIntervalMinutes: val
                            }
                          };
                        });
                      }}
                    />
                    <span className="font-mono text-slate-500 text-xs">mins</span>
                  </div>
                  <span className="text-[9px] text-slate-400 mt-1 block">Default: 8 min (Hard cap: min 5m battery protection)</span>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                    Stationary Cadence
                  </label>
                  <div className="flex items-center gap-2">
                    <input 
                      type="number" 
                      min={15} 
                      max={60} 
                      className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white outline-none"
                      value={settings?.breadcrumbsConfig?.stationaryIntervalMinutes || 30}
                      onChange={(e) => {
                        const val = Math.max(15, parseInt(e.target.value) || 30);
                        setSettings(prev => {
                          if (!prev) return prev;
                          return {
                            ...prev,
                            breadcrumbsConfig: {
                              enabled: prev.breadcrumbsConfig?.enabled ?? true,
                              trackingMode: prev.breadcrumbsConfig?.trackingMode ?? 'BREADCRUMB',
                              movingIntervalMinutes: prev.breadcrumbsConfig?.movingIntervalMinutes ?? 8,
                              hardCapIntervalMinutes: 5,
                              privacyPauseDurationsMinutes: [15, 30, 60],
                              retentionDays: 30,
                              ...prev.breadcrumbsConfig,
                              stationaryIntervalMinutes: val
                            }
                          };
                        });
                      }}
                    />
                    <span className="font-mono text-slate-500 text-xs">mins</span>
                  </div>
                  <span className="text-[9px] text-slate-400 mt-1 block">Near-zero GPS usage when stationary</span>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                    Statutory Data Retention
                  </label>
                  <div className="p-2 bg-slate-100 rounded-lg text-xs font-bold text-slate-700 flex items-center justify-between">
                    <span>30-Day Window</span>
                    <span className="text-[10px] text-emerald-600 font-normal">Auto-purged</span>
                  </div>
                  <span className="text-[9px] text-slate-400 mt-1 block">DPDP compliant auto-purge unless legal hold</span>
                </div>
              </div>
            )}
          </div>

          {/* LONE WORKER SAFETY CHECK-IN & PANIC SOS CONFIGURATION (KEY AC 1-6) */}
          <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
                  <ShieldAlert size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-slate-900 text-sm">Lone Worker Safety Check-In &amp; Panic SOS</h4>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                      Off by Default &bull; Opt-In per Site
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Automated scheduled safety check-ins with multi-tier escalation ladder (T+5 worker, T+15 supervisor, T+30 branch manager + fallback). 3-second hold Panic SOS and single-tap "I'm OK" responses.
                  </p>
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input 
                  type="checkbox" 
                  className="sr-only peer"
                  checked={settings?.safetyCheckInConfig?.enabled ?? false}
                  disabled={tenantPlan === 'FREE'}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setSettings(prev => {
                      if (!prev) return prev;
                      const currentCfg = prev.safetyCheckInConfig || DEFAULT_SAFETY_CONFIG;
                      const updated: SafetyCheckInConfig = {
                        ...currentCfg,
                        enabled
                      };
                      if (profile?.tenantId) {
                        safetyCheckInService.saveSafetyConfig(profile.tenantId, updated);
                      }
                      return {
                        ...prev,
                        safetyCheckInConfig: updated
                      };
                    });
                  }}
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600"></div>
              </label>
            </div>

            {tenantPlan === 'FREE' ? (
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                <Lock size={15} className="text-slate-400 shrink-0" />
                <span>Lone worker safety monitoring is disabled entirely on Free plan. Upgrade to Pro or Enterprise to enable safety check-ins.</span>
              </div>
            ) : settings?.safetyCheckInConfig?.enabled && (
              <div className="pt-3 border-t border-slate-100 space-y-4 text-xs">
                {/* Cadence & Escalation Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                      Check-In Frequency (Remote Sites)
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        className="w-full p-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:bg-white outline-none"
                        value={settings?.safetyCheckInConfig?.intervalMinutes || 60}
                        onChange={(e) => {
                          const val = parseInt(e.target.value) || 60;
                          setSettings(prev => {
                            if (!prev) return prev;
                            const updated: SafetyCheckInConfig = {
                              ...(prev.safetyCheckInConfig || DEFAULT_SAFETY_CONFIG),
                              intervalMinutes: val
                            };
                            if (profile?.tenantId) safetyCheckInService.saveSafetyConfig(profile.tenantId, updated);
                            return { ...prev, safetyCheckInConfig: updated };
                          });
                        }}
                      >
                        <option value="30">Every 30 minutes (Subterranean / High Risk)</option>
                        <option value="60">Every 60 minutes (Default Remote Site)</option>
                        <option value="90">Every 90 minutes (Standard Field)</option>
                        <option value="120">Every 120 minutes (Low Risk Campus)</option>
                      </select>
                    </div>
                    <span className="text-[9px] text-slate-400 mt-1 block">Countdown visible on worker's punch view</span>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                      Multi-Tier Escalation Ladder
                    </label>
                    <div className="p-2 bg-slate-50 rounded-lg text-xs space-y-1 font-mono text-slate-700 border border-slate-200">
                      <div className="flex justify-between"><span>Worker Re-notify:</span><span className="font-bold text-slate-900">T+5 min</span></div>
                      <div className="flex justify-between"><span>Supervisor Alert:</span><span className="font-bold text-amber-700">T+15 min</span></div>
                      <div className="flex justify-between"><span>Manager + Fallback:</span><span className="font-bold text-rose-700">T+30 min (URGENT)</span></div>
                    </div>
                    <span className="text-[9px] text-slate-400 mt-1 block">Clock-authoritative (triggers even if phone offline)</span>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                      Delivery Channels
                    </label>
                    <div className="p-2 bg-slate-50 rounded-lg text-xs space-y-1.5 border border-slate-200">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">In-App Prompt</span>
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.2 rounded">Active</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">WhatsApp (E11)</span>
                        <span className="text-[10px] font-bold text-indigo-700 bg-indigo-100 px-1.5 py-0.2 rounded">Enabled</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">SMS Fallback</span>
                        <span className="text-[10px] font-bold text-slate-700 bg-slate-200 px-1.5 py-0.2 rounded">Carrier Q</span>
                      </div>
                    </div>
                    <span className="text-[9px] text-slate-400 mt-1 block">Channel-agnostic single-tap responses</span>
                  </div>
                </div>

                {/* Multi-Tier Emergency Contacts List with SPOF Validation */}
                <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                      Designated Emergency Escalation Contacts (No Single Point of Failure)
                    </span>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full">
                      Fallback Protected
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(settings.safetyCheckInConfig?.emergencyContacts || DEFAULT_SAFETY_CONFIG.emergencyContacts).map((contact, ci) => (
                      <div key={ci} className="p-2.5 bg-white rounded-xl border border-slate-200 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-xs text-slate-800">{contact.name}</span>
                            {contact.isFallback && (
                              <span className="text-[9px] font-mono font-bold bg-amber-100 text-amber-800 px-1.5 py-0.2 rounded">
                                Fallback
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-500 font-mono block mt-0.5">{contact.phone}</span>
                        </div>
                        <span className="text-[9px] font-semibold text-slate-400 uppercase mt-2">
                          Role: {contact.role}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Worker Insubordination Immunity Compliance Notice */}
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl text-[11px] text-blue-900 flex items-start gap-2.5 leading-relaxed">
                  <Info size={16} className="text-blue-600 shrink-0 mt-0.5" />
                  <div>
                    <strong className="block font-bold">Worker Non-Insubordination Safeguard (Key AC 6):</strong>
                    <span>
                      Workers can decline safety check-ins at shift start without losing their punch ability. Declines are recorded for supervisor roster awareness and must <u>never</u> be treated as insubordination by the system or management.
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* DEVICE INTEGRITY ATTESTATION (GOOGLE PLAY INTEGRITY & APPLE APP ATTEST) */}
          <div className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl">
                  <ShieldCheck size={24} />
                </div>
                <div>
                  <h4 className="font-black text-slate-800 text-sm">Device Integrity Attestation (Play Integrity / App Attest)</h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cryptographic hardware verification to block emulators, rooted devices, and GPS mock spoofing before accepting punches.
                  </p>
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input 
                  type="checkbox" 
                  className="sr-only peer"
                  checked={settings?.deviceIntegrityConfig?.enabled ?? true}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setSettings(prev => {
                      if (!prev) return prev;
                      const currentCfg = prev.deviceIntegrityConfig || DEFAULT_DEVICE_INTEGRITY_CONFIG;
                      const updated: DeviceIntegrityConfig = {
                        ...currentCfg,
                        enabled
                      };
                      if (profile?.tenantId) {
                        deviceAttestationService.updateSettings(profile.tenantId, updated);
                      }
                      return {
                        ...prev,
                        deviceIntegrityConfig: updated
                      };
                    });
                  }}
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
              </label>
            </div>

            {(settings?.deviceIntegrityConfig?.enabled ?? true) && (
              <div className="pt-3 border-t border-slate-100 space-y-4 text-xs">
                {/* Rule Flags Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Emulator Blocking */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                        <ShieldAlert size={15} className="text-rose-600 shrink-0" />
                        <span>Block Emulators at API Layer</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Requires <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[10px]">MEETS_STRONG_INTEGRITY</code>. Rejects QEMU, Android Studio, and virtual instances with HTTP 403.
                      </p>
                    </div>
                    <input 
                      type="checkbox"
                      className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4 mt-0.5"
                      checked={settings?.deviceIntegrityConfig?.enforceStrongIntegrity ?? true}
                      onChange={(e) => {
                        const val = e.target.checked;
                        setSettings(prev => {
                          if (!prev) return prev;
                          const updated = {
                            ...(prev.deviceIntegrityConfig || DEFAULT_DEVICE_INTEGRITY_CONFIG),
                            enforceStrongIntegrity: val
                          };
                          if (profile?.tenantId) deviceAttestationService.updateSettings(profile.tenantId, updated);
                          return { ...prev, deviceIntegrityConfig: updated };
                        });
                      }}
                    />
                  </div>

                  {/* Device Integrity / Root Block */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                        <Lock size={15} className="text-amber-600 shrink-0" />
                        <span>Block Rooted &amp; Tampered OS</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Requires <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[10px]">MEETS_DEVICE_INTEGRITY</code>. Blocks devices with unlocked bootloaders, Magisk, or tampered system binaries.
                      </p>
                    </div>
                    <input 
                      type="checkbox"
                      className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4 mt-0.5"
                      checked={settings?.deviceIntegrityConfig?.enforceDeviceIntegrity ?? true}
                      onChange={(e) => {
                        const val = e.target.checked;
                        setSettings(prev => {
                          if (!prev) return prev;
                          const updated = {
                            ...(prev.deviceIntegrityConfig || DEFAULT_DEVICE_INTEGRITY_CONFIG),
                            enforceDeviceIntegrity: val
                          };
                          if (profile?.tenantId) deviceAttestationService.updateSettings(profile.tenantId, updated);
                          return { ...prev, deviceIntegrityConfig: updated };
                        });
                      }}
                    />
                  </div>

                  {/* Custom ROM Supervisor Override */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                        <User size={15} className="text-indigo-600 shrink-0" />
                        <span>Custom ROM Supervisor Override</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Allows legitimate workers on LineageOS or vendor ROMs to punch after in-person field supervisor verification or E3 Inbox approval.
                      </p>
                    </div>
                    <input 
                      type="checkbox"
                      className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4 mt-0.5"
                      checked={settings?.deviceIntegrityConfig?.allowCustomRomSupervisorOverride ?? true}
                      onChange={(e) => {
                        const val = e.target.checked;
                        setSettings(prev => {
                          if (!prev) return prev;
                          const updated = {
                            ...(prev.deviceIntegrityConfig || DEFAULT_DEVICE_INTEGRITY_CONFIG),
                            allowCustomRomSupervisorOverride: val
                          };
                          if (profile?.tenantId) deviceAttestationService.updateSettings(profile.tenantId, updated);
                          return { ...prev, deviceIntegrityConfig: updated };
                        });
                      }}
                    />
                  </div>

                  {/* Legacy Android Degradation */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                        <Clock size={15} className="text-slate-600 shrink-0" />
                        <span>Legacy Android Graceful Degradation</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Gracefully degrades to hardware fingerprinting (<code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[10px]">LOW_INTEGRITY</code>) for devices older than Android 6.0 (API &lt; 23).
                      </p>
                    </div>
                    <input 
                      type="checkbox"
                      className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4 mt-0.5"
                      checked={settings?.deviceIntegrityConfig?.allowOlderDeviceFingerprintDegradation ?? true}
                      onChange={(e) => {
                        const val = e.target.checked;
                        setSettings(prev => {
                          if (!prev) return prev;
                          const updated = {
                            ...(prev.deviceIntegrityConfig || DEFAULT_DEVICE_INTEGRITY_CONFIG),
                            allowOlderDeviceFingerprintDegradation: val
                          };
                          if (profile?.tenantId) deviceAttestationService.updateSettings(profile.tenantId, updated);
                          return { ...prev, deviceIntegrityConfig: updated };
                        });
                      }}
                    />
                  </div>
                </div>

                {/* Service Outage Silent Fail-Open Policy (Story E402-S3) */}
                <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs text-indigo-950 flex items-center gap-1.5">
                      <Shield size={16} className="text-indigo-600" />
                      Attestation Service Outage Fail-Safe (Silent Fallback)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 bg-white rounded-xl border border-indigo-100 flex items-start gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 mt-1.5"></span>
                      <div>
                        <strong className="text-slate-800 block text-[11px]">Attendance Punches</strong>
                        <p className="text-[10px] text-slate-500">
                          <strong>Silent Fail-Open:</strong> During Google/Apple attestation timeouts or outages, punches succeed normally with flag <code className="text-slate-700">ATTESTATION_OUTAGE</code> and route a review card to the Manager Action Inbox.
                        </p>
                      </div>
                    </div>
                    <div className="p-2.5 bg-white rounded-xl border border-indigo-100 flex items-start gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 mt-1.5"></span>
                      <div>
                        <strong className="text-slate-800 block text-[11px]">Viewing Payslips &amp; Profiles</strong>
                        <p className="text-[10px] text-slate-500">
                          <strong>Fail-Open:</strong> Allowed uninterrupted with audit flag <code className="text-slate-700">ATTESTATION_OUTAGE</code> so workers always have access to pay records.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Statutory Security Alert Audit Notice */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl text-[11px] text-slate-600 flex items-start gap-2.5 leading-relaxed">
                  <Info size={16} className="text-slate-500 shrink-0 mt-0.5" />
                  <div>
                    <strong className="block font-bold text-slate-800">Security Audit Trail (Key AC 5):</strong>
                    <span>
                      All failed attestation attempts generate a high-severity <code className="bg-slate-200 px-1 py-0.5 rounded font-mono text-[10px]">SecurityEvent</code>, logged into Super Admin audit logs and routed to managers via the E3 Action Inbox.
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-between items-end px-1">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">Factory Locations</h3>
              <button onClick={addBranch} className="text-indigo-600 text-sm font-bold flex items-center bg-indigo-50 px-4 min-h-11 rounded-xl hover:bg-indigo-100 transition-colors">
                  <Plus size={16} className="mr-1"/> Add Branch
              </button>
          </div>

          {!limits?.multiBranchEnabled && (
            <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl flex items-start mb-4">
               <Lock className="text-amber-500 mt-0.5 mr-3 shrink-0" size={20} />
               <p className="text-xs font-medium text-amber-800">You are on the Starter/Pro plan. Multiple branches are supported on Enterprise plans only. You can still manage your primary location below.</p>
            </div>
          )}

          {settings?.branches?.map(branch => (
            <div key={branch.id} className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden mb-6">
                <div className="p-5 border-b border-slate-50 flex justify-between items-center bg-slate-50/30">
                    <div className="flex items-center space-x-3 w-full">
                        <div className="p-2 bg-white rounded-xl shadow-sm border border-slate-100 shrink-0">
                            <Building className="text-indigo-500" size={18} />
                        </div>
                        <input className="font-black text-slate-800 bg-transparent border-b-2 border-transparent focus:border-indigo-500 outline-none px-1 w-full max-w-sm min-h-11" 
                            value={branch.name} onChange={(e) => updateBranch(branch.id, e.target.value)} disabled={branch.id === 'default'} placeholder="Branch Name"/>
                    </div>
                    {branch.id !== 'default' && (
                      <div className="w-11 h-11 flex items-center justify-center shrink-0 ml-2">
                        <button onClick={() => removeBranch(branch.id)} className="text-slate-300 hover:text-red-500 transition-colors p-2"><Trash2 size={18} /></button>
                      </div>
                    )}
                </div>

                <div className="p-6">
                  <div className="mb-6 bg-slate-50 rounded-2xl border border-slate-100 p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                          Work Location &amp; Statutory Wage Jurisdiction
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Used to enforce multi-state minimum wages for workers assigned to this facility (overrides head office).
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-slate-600 bg-white px-2.5 py-1 rounded-lg border border-slate-200 shrink-0">
                        {branch.state || 'Maharashtra'} · {branch.wageZone || getDefaultZoneForState(branch.state || 'Maharashtra')}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                          State Jurisdiction
                        </label>
                        <select
                          value={branch.state || 'Maharashtra'}
                          onChange={(e) => {
                            const nextState = e.target.value;
                            updateBranchDetails(branch.id, {
                              state: nextState,
                              wageZone: getDefaultZoneForState(nextState),
                            });
                          }}
                          className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {INDIAN_STATES.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                          Minimum Wage Zone
                        </label>
                        <select
                          value={branch.wageZone || getDefaultZoneForState(branch.state || 'Maharashtra')}
                          onChange={(e) =>
                            updateBranchDetails(branch.id, { wageZone: e.target.value })
                          }
                          className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {getZonesForState(branch.state || 'Maharashtra').map((z) => (
                            <option key={z} value={z}>
                              {z}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                          Scheduled Employment
                        </label>
                        <select
                          value={branch.scheduledEmployment || DEFAULT_SCHEDULED_EMPLOYMENT}
                          onChange={(e) =>
                            updateBranchDetails(branch.id, { scheduledEmployment: e.target.value })
                          }
                          className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {SCHEDULED_EMPLOYMENT_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">Location Geofencing</h4>
                  
                  {limits?.geofencingEnabled !== false ? (
                      <div className="bg-slate-50 rounded-2xl border border-slate-100 p-4">
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-4 space-y-4 sm:space-y-0">
                              <div className="flex items-center space-x-3">
                                  <div className="p-2 bg-green-50 rounded-xl shrink-0">
                                      <MapPin className="text-green-500" size={16} />
                                  </div>
                                  <div>
                                      <p className="text-sm font-black text-slate-800 uppercase tracking-tight">Factory GPS Base</p>
                                      <p className="text-[10px] text-slate-400 font-bold uppercase">Used for mobile punch validation</p>
                                  </div>
                              </div>
                              <button 
                                  onClick={() => handleSetLocation(branch.id)}
                                  className="text-xs font-bold bg-green-100 text-green-700 px-4 min-h-11 w-full sm:w-auto rounded-xl hover:bg-green-200 transition-colors flex items-center justify-center"
                              >
                                  {branch.location ? "Update Location" : "Set Location"}
                              </button>
                          </div>
                          
                          {branch.location ? (
                              <div className="bg-white p-4 rounded-xl border border-slate-100 flex flex-col space-y-3">
                                  <div className="flex items-start text-sm text-slate-700">
                                     <MapPin size={16} className="text-green-500 mr-2 mt-0.5 shrink-0"/>
                                     <span className="font-medium leading-tight">{branch.location.address || "Address not found"}</span>
                                  </div>
                                  <div className="text-[10px] text-slate-500 font-mono ml-6">
                                      Lat: {branch.location.lat.toFixed(6)}, Lng: {branch.location.lng.toFixed(6)}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 ml-6">
                                    <span className="text-xs font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-lg">
                                        Base Radius: {branch.location.radius} meters
                                    </span>
                                    <span className={`text-xs font-bold px-2.5 py-1 rounded-lg ${branch.autoPunchEnabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-600'}`}>
                                        Auto-Punch: {branch.autoPunchEnabled ? 'Enabled' : 'Disabled'}
                                    </span>
                                  </div>

                                  {/* Geofence Auto-Punch Configuration (E16-S3 & Key AC 1) */}
                                  <div className="mt-3 pt-3 border-t border-slate-100 bg-slate-50/70 p-3 rounded-xl space-y-3">
                                    <div className="flex items-center justify-between">
                                      <div>
                                        <h5 className="text-xs font-bold text-slate-800">Geofence Auto-Punch (Arrival &amp; Exit)</h5>
                                        <p className="text-[10px] text-slate-500">Automatically clocks workers in upon arrival after continuous dwell time.</p>
                                      </div>
                                      <label className="relative inline-flex items-center cursor-pointer">
                                        <input 
                                          type="checkbox" 
                                          className="sr-only peer"
                                          checked={branch.autoPunchEnabled || false}
                                          onChange={(e) => updateBranchDetails(branch.id, { autoPunchEnabled: e.target.checked })}
                                        />
                                        <div className="w-10 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                                      </label>
                                    </div>

                                    {branch.autoPunchEnabled && (
                                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 text-xs">
                                        <div>
                                          <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                                            Dwell Time (Minutes)
                                          </label>
                                          <input 
                                            type="number" 
                                            min={1} 
                                            max={15} 
                                            className="w-full p-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:ring-2 focus:ring-indigo-500 outline-none"
                                            value={branch.dwellTimeMinutes ?? 2}
                                            onChange={(e) => updateBranchDetails(branch.id, { dwellTimeMinutes: Math.max(1, parseInt(e.target.value) || 2) })}
                                          />
                                          <span className="text-[9px] text-slate-400 mt-0.5 block">Default: 2 min inside site</span>
                                        </div>

                                        <div>
                                          <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                                            Enter Radius (Meters)
                                          </label>
                                          <input 
                                            type="number" 
                                            min={20} 
                                            max={1000} 
                                            className="w-full p-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:ring-2 focus:ring-indigo-500 outline-none"
                                            value={branch.enterRadius ?? (branch.location.radius || 100)}
                                            onChange={(e) => updateBranchDetails(branch.id, { enterRadius: Math.max(20, parseInt(e.target.value) || 100) })}
                                          />
                                          <span className="text-[9px] text-slate-400 mt-0.5 block">Boundary to clock IN</span>
                                        </div>

                                        <div>
                                          <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
                                            Exit Radius (Hysteresis)
                                          </label>
                                          <input 
                                            type="number" 
                                            min={30} 
                                            max={1200} 
                                            className="w-full p-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 focus:ring-2 focus:ring-indigo-500 outline-none"
                                            value={branch.exitRadius ?? Math.round((branch.enterRadius || branch.location.radius || 100) * 1.15)}
                                            onChange={(e) => updateBranchDetails(branch.id, { exitRadius: Math.max(30, parseInt(e.target.value) || 115) })}
                                          />
                                          <span className="text-[9px] text-emerald-600 font-semibold mt-0.5 block">Enter ≠ Exit prevents jitter</span>
                                        </div>
                                      </div>
                                    )}
                                  </div>

                                  {/* Site Shift Tracking Mode (Opt-in per site) (Key AC 1) */}
                                  <div className="mt-3 pt-3 border-t border-slate-100 bg-slate-50/70 p-3 rounded-xl flex items-center justify-between text-xs">
                                    <div>
                                      <h5 className="text-xs font-bold text-slate-800">Site Route Tracking Mode</h5>
                                      <p className="text-[10px] text-slate-500">Configure PUNCH_ONLY vs BREADCRUMB for workers visiting this facility.</p>
                                    </div>
                                    <select
                                      value={branch.trackingMode || 'BREADCRUMB'}
                                      onChange={(e) => updateBranchDetails(branch.id, { trackingMode: e.target.value as any })}
                                      className="text-xs font-bold p-2 rounded-lg border border-slate-200 bg-white text-slate-800 outline-none"
                                    >
                                      <option value="BREADCRUMB">BREADCRUMB (Shift Route)</option>
                                      <option value="PUNCH_ONLY">PUNCH_ONLY (Punch Only)</option>
                                    </select>
                                  </div>

                                  {/* Site Lone Worker Safety (Key AC 1: Configurable per site) */}
                                  <div className="mt-3 pt-3 border-t border-slate-100 bg-slate-50/70 p-3 rounded-xl flex items-center justify-between text-xs">
                                    <div>
                                      <h5 className="text-xs font-bold text-slate-800">Site Lone Worker Safety</h5>
                                      <p className="text-[10px] text-slate-500">Configure safety check-in interval for lone workers at this site.</p>
                                    </div>
                                    <select
                                      value={branch.safetyCheckInConfig?.intervalMinutes ?? 'DEFAULT'}
                                      onChange={(e) => {
                                        const val = e.target.value === 'DEFAULT' ? undefined : parseInt(e.target.value);
                                        updateBranchDetails(branch.id, {
                                          safetyCheckInConfig: val ? {
                                            ...DEFAULT_SAFETY_CONFIG,
                                            ...branch.safetyCheckInConfig,
                                            enabled: true,
                                            intervalMinutes: val
                                          } : undefined
                                        });
                                      }}
                                      className="text-xs font-bold p-2 rounded-lg border border-slate-200 bg-white text-slate-800 outline-none"
                                    >
                                      <option value="DEFAULT">Tenant Default ({settings?.safetyCheckInConfig?.intervalMinutes || 60}m)</option>
                                      <option value="30">30 minutes (Subterranean / High Risk)</option>
                                      <option value="60">60 minutes (Standard Remote Site)</option>
                                      <option value="120">120 minutes (Low Risk Campus)</option>
                                    </select>
                                  </div>
                              </div>
                          ) : (
                              <p className="text-xs text-amber-600 bg-amber-50 p-3 rounded-xl border border-amber-100 flex items-center">
                                  <AlertCircle size={14} className="mr-2 shrink-0" />
                                  No location set. All mobile punches will be marked valid for this branch.
                              </p>
                          )}
                      </div>
                  ) : (
                      <div className="bg-gray-100 rounded-2xl shadow-inner border border-gray-200 p-6 opacity-70 relative overflow-hidden">
                         <div className="flex justify-between items-start mb-2 relative z-10">
                            <div className="flex items-center space-x-3">
                               <div className="p-2 bg-gray-200 rounded-xl"><Lock className="text-gray-500" size={20} /></div>
                               <h3 className="font-bold text-gray-800">Location Geofencing</h3>
                            </div>
                            <span className="bg-yellow-100 text-yellow-800 text-[10px] px-2 py-1 rounded font-black tracking-wide uppercase shadow-sm">Pro Feature</span>
                         </div>
                         <p className="text-xs text-gray-600 mt-2 relative z-10">
                            Ensure workers can only punch in when they are physically at the factory location. Upgrade to Pro to unlock GPS boundaries.
                         </p>
                      </div>
                  )}
                </div>
            </div>
          ))}
        </div>
      )}

      {/* ======================= DEPARTMENTS TAB ======================= */}
      {activeTab === 'DEPARTMENTS' && (
        <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 mb-8 animate-in fade-in duration-300">
           <div className="mb-4">
               <h3 className="text-sm font-black text-slate-800 uppercase tracking-tight">Worker Departments</h3>
               <p className="text-[10px] text-slate-400 font-bold uppercase">Categorize your workforce into operational areas</p>
           </div>
           
           <div className="flex mb-6 relative">
               <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                   <Layers className="h-4 w-4 text-slate-400" />
               </div>
               <input 
                  type="text" 
                  value={newDept} 
                  onChange={e => setNewDept(e.target.value)} 
                  placeholder="E.g. Logistics, Quality Control" 
                  className="flex-1 pl-10 p-3 bg-slate-50 border border-slate-100 rounded-l-2xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none text-slate-800 min-h-12 transition-all"
               />
               <button 
                  onClick={addDepartment} 
                  className="bg-indigo-600 hover:bg-indigo-700 text-white px-6 min-h-12 rounded-r-2xl font-bold transition-colors"
               >
                  <Plus size={18}/>
               </button>
           </div>
           
           <div className="flex flex-wrap gap-2">
               {settings?.departments?.map(dept => (
                   <div key={dept} className="bg-slate-50 border border-slate-100 px-3 min-h-11 rounded-xl flex items-center text-sm font-bold text-slate-700 shadow-sm">
                       {dept}
                       <button onClick={() => removeDepartment(dept)} className="ml-3 text-slate-300 hover:text-red-500 transition-colors p-1 -mr-1">
                           <X size={16}/>
                       </button>
                   </div>
               ))}
               {(!settings?.departments || settings.departments.length === 0) && (
                   <p className="text-xs text-slate-400 font-medium italic w-full p-4 text-center bg-slate-50 rounded-xl border border-dashed border-slate-200">
                      No departments added yet. Add your first department above.
                   </p>
               )}
           </div>
        </div>
      )}

      {/* ======================= TERMINALS TAB ======================= */}
      {activeTab === 'TERMINALS' && (
        <div className="animate-in fade-in duration-300 mb-8 space-y-6">
          {/* Terminals Guidance Banner */}
          <div className="bg-gradient-to-r from-purple-50 via-indigo-50/50 to-purple-50 p-5 rounded-3xl border border-purple-100 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-xs mt-0.5">
              <ScanFace size={19} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-slate-900 text-sm">Gate Attendance Kiosks &amp; Tablets</h4>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-purple-100 text-purple-800 border border-purple-200">
                  AI Biometrics
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Mount any budget Android tablet, iPad, or mobile phone at your factory gate or department entry.
                Workers stand in front of the camera for instant facial recognition check-in, or scan their QR badge card.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3 text-xs">
                <div className="bg-white/80 p-3 rounded-xl border border-purple-100/70">
                  <div className="font-bold text-slate-800 text-xs">6-Digit Pairing Code</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Enter this code on the tablet when opening Kiosk Mode to pair it to your factory.</div>
                </div>
                <div className="bg-white/80 p-3 rounded-xl border border-purple-100/70">
                  <div className="font-bold text-slate-800 text-xs">4-Digit Supervisor PIN</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Required whenever a manager needs to unlock, calibrate, or exit the kiosk app.</div>
                </div>
              </div>
            </div>
          </div>

          {limits?.kioskEnabled ? (
            <>
               <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 mb-8">
                   <div className="mb-6">
                       <h3 className="text-sm font-black text-slate-800 uppercase tracking-tight">Register New Kiosk</h3>
                       <p className="text-[10px] text-slate-400 font-bold uppercase mt-1">Generate a 6-digit pairing code to link a factory tablet</p>
                   </div>
                   
                   <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                      <div>
                          <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Terminal Name</label>
                          <input 
                            type="text" 
                            placeholder="e.g., Main Gate, Packaging Dept" 
                            className="w-full p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-sm font-bold focus:ring-2 focus:ring-purple-500 outline-none min-h-12 transition-all" 
                            value={newTerminalName} 
                            onChange={e => setNewTerminalName(e.target.value)} 
                          />
                      </div>
                      
                      <div>
                          <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">Admin Exit PIN</label>
                          <div className="relative">
                              <input 
                                type="text" 
                                maxLength={4} 
                                placeholder="4-digit PIN" 
                                className="w-full p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-sm font-bold tracking-widest focus:ring-2 focus:ring-purple-500 outline-none min-h-12 transition-all" 
                                value={newTerminalPin} 
                                onChange={e => setNewTerminalPin(e.target.value.replace(/\D/g, ''))} 
                              />
                              <Lock className="absolute right-4 top-4 text-slate-400" size={16} />
                          </div>
                          <p className="text-[9px] text-slate-500 mt-1.5 font-medium leading-relaxed">
                            Secret PIN required to unlock or exit the Kiosk Mode on the tablet.
                          </p>
                      </div>
                   </div>

                   <div className="flex justify-end pt-4 border-t border-slate-50">
                      <button 
                        onClick={handleGenerateTerminal} 
                        disabled={saving || !newTerminalName || newTerminalPin.length !== 4}
                        className="bg-purple-600 text-white px-8 min-h-13 font-bold rounded-xl hover:bg-purple-700 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center shadow-lg shadow-purple-200 w-full md:w-auto"
                      >
                        {saving ? <Loader2 className="animate-spin mr-2" size={18} /> : <ScanFace className="mr-2" size={18} />}
                        {saving ? 'Generating...' : 'Generate Pairing Code'}
                      </button>
                   </div>
               </div>

               <div className="space-y-4">
                  <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-3 px-1">Active Terminals</h3>
                  {terminals.map(terminal => (
                     <div key={terminal.id} className="bg-white rounded-2xl shadow-sm border border-slate-100 p-5 flex justify-between items-center">
                        <div>
                           <h4 className="font-bold text-slate-800">{terminal.name}</h4>
                           <p className="text-xs text-slate-500 font-mono mt-1">
                              Pairing Code: <span className="font-bold text-purple-600 tracking-widest text-sm">{terminal.pairingCode}</span>
                           </p>
                        </div>
                        <div className="w-11 h-11 flex items-center justify-center shrink-0">
                          <button 
                            onClick={() => handleDeleteTerminal(terminal.id)} 
                            disabled={saving}
                            className="text-slate-300 hover:text-red-500 hover:bg-red-50 p-2 rounded-lg transition disabled:opacity-50"
                          >
                            <Trash2 size={20}/>
                          </button>
                        </div>
                     </div>
                  ))}
                  {terminals.length === 0 && (
                    <p className="text-center text-slate-400 text-xs py-8 bg-white rounded-3xl border border-dashed border-slate-200">
                      No active terminals. Generate a code above to get started.
                    </p>
                  )}
               </div>
            </>
          ) : (
            <div className="bg-gray-100 rounded-3xl shadow-inner border border-gray-200 p-6 opacity-70">
                <div className="flex items-center mb-2">
                    <Lock className="text-gray-500 mr-2" size={24} />
                    <h3 className="font-bold text-gray-800 text-lg">Kiosk Terminals Locked</h3>
                </div>
                <p className="text-sm text-gray-600 mb-4">
                    Generating codes to pair factory tablets as dedicated AI Attendance Kiosks is a premium feature. Please upgrade your plan to unlock facial recognition terminals.
                </p>
            </div>
          )}
        </div>
      )}

      {/* ======================= COMPLIANCE TAB (EPFO & ESIC) ======================= */}
      {activeTab === 'COMPLIANCE' && (
        <div className="animate-in fade-in duration-300 space-y-6">
          {/* Header banner */}
          <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-5 sm:p-6 rounded-3xl shadow-sm border border-indigo-900/40 flex items-start gap-4">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-indigo-950/50 mt-0.5">
              <Shield size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-base text-white tracking-tight">Government Statutory Returns (EPFO & ESIC)</h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
                  Indian Standards
                </span>
              </div>
              <p className="text-xs text-indigo-200 mt-1 leading-relaxed">
                Configure your establishment identification codes and contribution parameters. These values directly drive your monthly EPFO ECR 2.0 text file, ESIC portal upload sheets, and Form T Monthly Muster Roll.
              </p>
            </div>
          </div>

          {/* Primary State Statutory Mapping & Lock Status Card */}
          <div className={`rounded-2xl border p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
            settings?.compliance?.statutoryMapping?.locked
              ? 'bg-emerald-50/60 border-emerald-200'
              : 'bg-white border-slate-200'
          }`}>
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {settings?.compliance?.statutoryMapping?.locked ? (
                  <Lock size={15} className="text-emerald-700 shrink-0" />
                ) : (
                  <MapPin size={15} className="text-indigo-600 shrink-0" />
                )}
                <h3 className="text-sm font-bold text-slate-900">
                  {settings?.compliance?.statutoryMapping?.locked
                    ? `Statutory Rules Locked: ${settings.compliance.statutoryMapping.primaryState}`
                    : 'Primary State Statutory Mapping (Strict Dropdown Only)'}
                </h3>
                {settings?.compliance?.statutoryMapping?.locked && (
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200">
                    Locked &amp; Active
                  </span>
                )}
              </div>
              {settings?.compliance?.statutoryMapping?.locked ? (
                <div className="text-xs text-slate-700 space-y-1 leading-relaxed">
                  <p>
                    <strong>PT Slabs:</strong> {settings.compliance.statutoryMapping.ptSummary}
                  </p>
                  <p>
                    <strong>LWF Schedule:</strong> {settings.compliance.statutoryMapping.lwfScheduleLabel} ·{' '}
                    <strong>Central PF/ESI:</strong> EPF 12% (₹15,000 cap) &amp; ESIC 0.75%/3.25% (₹21,000 cap)
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
                  Select your factory&apos;s Primary State from the verified dropdown to auto-apply State PT slabs, LWF deduction dates, and Central PF/ESI rules from day one. Excel upload of statutory slabs is blocked to prevent compliance errors.
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShiftWizardInitialStep('STATUTORY');
                  setShowShiftStatutoryWizard(true);
                }}
                className="px-4 py-2.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck size={15} />
                {settings?.compliance?.statutoryMapping?.locked
                  ? 'Review / Update State Mapping'
                  : 'Select & Lock Primary State'}
              </button>
            </div>
          </div>

          {/* 50% Wage Rule Calculation Engine Control (Nested in Advanced HR Settings) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900">50% Basic Wage Rule Calculation (Code on Wages)</h3>
              <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
                Automatically checks that Basic + DA is at least 50% of total remuneration during salary calculation and flags excess allowances for statutory PF &amp; gratuity compliance.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('CTC_SIMULATOR')}
                  className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                >
                  Open CTC Simulator
                </button>
              )}
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={settings?.enforceFiftyPercentWageRule ?? true}
                  onChange={(e) => setSettings(s => s ? { ...s, enforceFiftyPercentWageRule: e.target.checked } : null)}
                />
                <div className="w-11 h-6 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
              </label>
            </div>
          </div>

          {/* Section 1: EPFO Configuration */}
          <div className="px-1 mb-1">
            <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">1. EPFO (Employees' Provident Fund Organisation)</h3>
          </div>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                  PF Establishment Code / Registration No.
                </label>
                <input
                  type="text"
                  className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold font-mono focus:ring-2 focus:ring-indigo-500 outline-none text-slate-800 transition-all uppercase placeholder:normal-case placeholder:font-sans"
                  value={settings?.compliance?.pfRegistrationNumber || ''}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    compliance: { ...(s.compliance || {}), pfRegistrationNumber: e.target.value.toUpperCase() }
                  } : null)}
                  placeholder="e.g. GJ/AHM/0034821/000"
                />
                <p className="text-[11px] text-slate-400 mt-1.5 ml-1">
                  Your official EPFO Establishment ID printed on monthly TRRN challans and Form T Muster Roll.
                </p>
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                  EPF Statutory Wage Ceiling
                </label>
                <div className="flex items-center p-3.5 bg-slate-100 border border-slate-200/60 rounded-2xl text-sm font-bold font-mono text-slate-700">
                  <span>₹ 15,000 / month</span>
                  <span className="ml-auto text-[10px] font-sans font-semibold text-slate-500 bg-white px-2 py-0.5 rounded-md border border-slate-200">
                    Statutory Limit
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1.5 ml-1">
                  Prescribed wage ceiling under the Employees' Provident Funds Scheme, 1952.
                </p>
              </div>
            </div>

            {/* Ceiling Cap Switch */}
            <div className="pt-4 border-t border-slate-100">
              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <span className="text-sm font-bold text-slate-800 block">Cap EPF Deductions at Statutory Ceiling (₹15,000)</span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Limits employee share to ₹1,800 (12%) and employer EPS pension to ₹1,250 (8.33%). Recommended for standard factory operations.
                  </span>
                </div>
                <div className="relative inline-flex items-center ml-4 shrink-0">
                  <input 
                    type="checkbox" 
                    className="sr-only peer" 
                    checked={settings?.compliance?.capPfDeduction !== false} 
                    onChange={(e) => setSettings(s => s ? {
                      ...s,
                      compliance: { ...(s.compliance || {}), capPfDeduction: e.target.checked }
                    } : null)}
                  />
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                </div>
              </label>
            </div>

            {/* Daily Wage PF Base Percentage */}
            <div className="pt-4 border-t border-slate-100">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <span className="text-xs font-bold text-slate-800 block">Daily Wage Laborer EPF Consideration Base</span>
                  <span className="text-[11px] text-slate-500">
                    Percentage of daily wage considered as Basic Wage for PF deduction (default 100%).
                  </span>
                </div>
                <span className="font-mono font-bold text-sm text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-xl">
                  {settings?.compliance?.dailyWagePfPercentage || 100}%
                </span>
              </div>
              <input
                type="range"
                min="50"
                max="100"
                step="5"
                value={settings?.compliance?.dailyWagePfPercentage || 100}
                onChange={(e) => setSettings(s => s ? {
                  ...s,
                  compliance: { ...(s.compliance || {}), dailyWagePfPercentage: parseInt(e.target.value, 10) }
                } : null)}
                className="w-full accent-indigo-600 cursor-pointer"
              />
            </div>

            {/* EPFO Statutory Rates Reference */}
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs font-mono">
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">EE Share (A/c 1)</span>
                <span className="font-bold text-slate-900 text-sm">12.00%</span>
              </div>
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">ER EPS (A/c 10)</span>
                <span className="font-bold text-slate-900 text-sm">8.33%</span>
              </div>
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">ER EPF (Diff)</span>
                <span className="font-bold text-slate-900 text-sm">3.67%</span>
              </div>
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">Admin (A/c 2)</span>
                <span className="font-bold text-slate-900 text-sm">0.50%</span>
              </div>
            </div>
          </div>

          {/* Section 2: ESIC Configuration */}
          <div className="px-1 mb-1">
            <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">2. ESIC (Employees' State Insurance Corporation)</h3>
          </div>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                  ESIC Employer Code (17 digits)
                </label>
                <input
                  type="text"
                  maxLength={17}
                  className="w-full p-3.5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold font-mono focus:ring-2 focus:ring-teal-500 outline-none text-slate-800 transition-all placeholder:font-sans"
                  value={settings?.compliance?.esicCode || ''}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    compliance: { ...(s.compliance || {}), esicCode: e.target.value.replace(/[^0-9]/g, '') }
                  } : null)}
                  placeholder="e.g. 31000492810000101"
                />
                <p className="text-[11px] text-slate-400 mt-1.5 ml-1">
                  Your 17-digit employer registration number assigned by the ESIC portal.
                </p>
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                  ESIC Coverage Wage Ceiling
                </label>
                <div className="flex items-center p-3.5 bg-slate-100 border border-slate-200/60 rounded-2xl text-sm font-bold font-mono text-slate-700">
                  <span>₹ 21,000 / month</span>
                  <span className="ml-auto text-[10px] font-sans font-semibold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200">
                    Statutory Limit
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1.5 ml-1">
                  Workers with gross monthly wage exceeding ₹21,000 are automatically excluded from ESIC returns.
                </p>
              </div>
            </div>

            {/* ESIC Contribution Rates Reference */}
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 grid grid-cols-3 gap-3 text-center text-xs font-mono">
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">EE Share</span>
                <span className="font-bold text-teal-700 text-sm">0.75%</span>
                <span className="text-[9px] text-slate-400 font-sans block mt-0.5">Waived if daily wage ≤ ₹176</span>
              </div>
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">ER Share</span>
                <span className="font-bold text-teal-700 text-sm">3.25%</span>
                <span className="text-[9px] text-slate-400 font-sans block mt-0.5">Employer contribution</span>
              </div>
              <div className="bg-white p-2.5 rounded-xl border border-slate-200/60">
                <span className="text-[10px] text-slate-400 block font-sans font-semibold uppercase">Total ESIC</span>
                <span className="font-bold text-slate-900 text-sm">4.00%</span>
                <span className="text-[9px] text-slate-400 font-sans block mt-0.5">Total statutory due</span>
              </div>
            </div>
          </div>

          {/* Section 3: Salary Structure Audit (50% Basic Wage Rule & Minimum Wage) */}
          {profile?.tenantId && (
            <SalaryStructureAuditPanel
              tenantId={profile.tenantId}
              orgSettings={settings}
              onOpenCtcSimulator={onNavigate ? () => onNavigate('CTC_SIMULATOR') : undefined}
            />
          )}

          {/* Section 4: Unionized Workforce & Collective Bargaining Agreement (CBA) Governance */}
          <div className="px-1 mb-1">
            <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">
              4. Unionized Workforce &amp; Collective Bargaining Agreement (CBA)
            </h3>
          </div>
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  Active Collective Bargaining Agreement (CBA)
                </h4>
                <p className="text-xs text-slate-500 mt-0.5 max-w-xl">
                  When enabled, the CTC Restructuring Simulator flags affected facilities and blocks unilateral salary component restructuring until a Union settlement reference is logged.
                </p>
              </div>
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none shrink-0">
                <input
                  type="checkbox"
                  checked={Boolean(settings?.compliance?.unionizedCba?.hasActiveCba)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSettings((s) =>
                      s
                        ? {
                            ...s,
                            compliance: {
                              ...(s.compliance || {}),
                              unionizedCba: {
                                ...(s.compliance?.unionizedCba || {}),
                                hasActiveCba: checked,
                                prohibitsUnilateralRestructure:
                                  s.compliance?.unionizedCba?.prohibitsUnilateralRestructure ?? true,
                              },
                            },
                          }
                        : null
                    );
                  }}
                  className="w-4 h-4 rounded accent-slate-900"
                />
                <span className="text-xs font-bold text-slate-800">
                  Tenant Has Active Union CBA
                </span>
              </label>
            </div>

            {settings?.compliance?.unionizedCba?.hasActiveCba && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-100">
                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                    Recognized Union Name
                  </label>
                  <input
                    type="text"
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                    value={settings.compliance.unionizedCba.unionName || ''}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? {
                              ...s,
                              compliance: {
                                ...(s.compliance || {}),
                                unionizedCba: {
                                  ...(s.compliance?.unionizedCba || { hasActiveCba: true, prohibitsUnilateralRestructure: true }),
                                  unionName: e.target.value,
                                },
                              },
                            }
                          : null
                      )
                    }
                    placeholder="e.g. Maharashtra Kamgar Union (INTUC)"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase mb-1.5 block tracking-tighter ml-1">
                    CBA Agreement Reference No.
                  </label>
                  <input
                    type="text"
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold font-mono text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"
                    value={settings.compliance.unionizedCba.agreementRef || ''}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? {
                              ...s,
                              compliance: {
                                ...(s.compliance || {}),
                                unionizedCba: {
                                  ...(s.compliance?.unionizedCba || { hasActiveCba: true, prohibitsUnilateralRestructure: true }),
                                  agreementRef: e.target.value,
                                },
                              },
                            }
                          : null
                      )
                    }
                    placeholder="e.g. CBA-2025-MH-04"
                  />
                </div>
                <label className="md:col-span-2 flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.compliance.unionizedCba.prohibitsUnilateralRestructure !== false}
                    onChange={(e) =>
                      setSettings((s) =>
                        s
                          ? {
                              ...s,
                              compliance: {
                                ...(s.compliance || {}),
                                unionizedCba: {
                                  ...(s.compliance?.unionizedCba || { hasActiveCba: true, prohibitsUnilateralRestructure: true }),
                                  prohibitsUnilateralRestructure: e.target.checked,
                                },
                              },
                            }
                          : null
                      )
                    }
                    className="w-4 h-4 rounded accent-amber-600"
                  />
                  <span>
                    Prohibit unilateral salary component restructuring without documented Union settlement
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Section 5: State Minimum Wage Schedule & Mid-Month Revision Rules */}
          {settings && (
            <>
              <div className="px-1 mb-1">
                <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">
                  5. State Minimum Wage Database &amp; Mid-Month Revisions
                </h3>
              </div>
              <MinimumWageSchedulePanel
                orgSettings={settings}
                saving={saving}
                onUpdateRevisions={async (revisions: MinimumWageRevisionRule[]) => {
                  const updatedSettings: OrgSettings = {
                    ...settings,
                    compliance: {
                      ...(settings.compliance || {}),
                      minimumWageRevisions: revisions,
                    },
                  };
                  setSettings(updatedSettings);
                  if (profile?.tenantId) {
                    setSaving(true);
                    try {
                      await dbService.saveOrgSettings(profile.tenantId, updatedSettings);
                      setInitialSettings((prev) =>
                        prev
                          ? {
                              ...prev,
                              compliance: {
                                ...(prev.compliance || {}),
                                minimumWageRevisions: revisions,
                              },
                            }
                          : updatedSettings
                      );
                      toast.success('State minimum wage revision rules saved.');
                    } catch {
                      toast.error('Failed to persist minimum wage revision rules.');
                    } finally {
                      setSaving(false);
                    }
                  }
                }}
              />

              <div className="px-1 mb-1">
                <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">
                  6. State Professional Tax (PT) &amp; Labour Welfare Fund (LWF) Engine
                </h3>
              </div>
              <PtLwfConfigPanel
                orgSettings={settings}
                saving={saving}
                onSavePtLwfConfig={async (ptLwfConfig: PtLwfOrgConfig) => {
                  const updatedSettings: OrgSettings = {
                    ...settings,
                    compliance: {
                      ...(settings.compliance || {}),
                      ptLwfConfig,
                    },
                  };
                  setSettings(updatedSettings);
                  if (profile?.tenantId) {
                    setSaving(true);
                    try {
                      await dbService.saveOrgSettings(profile.tenantId, updatedSettings);
                      setInitialSettings((prev) =>
                        prev
                          ? {
                              ...prev,
                              compliance: {
                                ...(prev.compliance || {}),
                                ptLwfConfig,
                              },
                            }
                          : updatedSettings
                      );
                      toast.success('PT & State LWF configuration saved.');
                    } catch {
                      toast.error('Failed to persist PT & LWF configuration.');
                    } finally {
                      setSaving(false);
                    }
                  }
                }}
              />
            </>
          )}
        </div>
      )}

      {/* ======================= EWA TAB ======================= */}
      {activeTab === 'EWA' && (
        <div className="animate-in fade-in duration-300 space-y-6">
          <div className="px-1 mb-1">
            <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest">
              Earned Wage Access (EWA) Program Settings
            </h3>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              Configure real-time accrued salary withdrawal parameters, tenant limits, payroll lock guards & NBFC integration.
            </p>
          </div>

          {/* Master Enablement & Cap Percentage Card */}
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold">
                  <IndianRupee size={22} />
                </div>
                <div>
                  <h4 className="text-sm font-black text-slate-900">Enable Earned Wage Access (EWA)</h4>
                  <p className="text-xs text-slate-500">
                    Allow workers to withdraw accrued wages in real-time before monthly payroll disbursement
                  </p>
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={settings?.ewaConfig?.enabled ?? true}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { maxWithdrawalPercentage: 50 }),
                      enabled: e.target.checked
                    }
                  } : null)}
                />
                <div className="w-12 h-6 bg-slate-200 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Max Withdrawal Percentage */}
              <div>
                <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider block mb-2">
                  Max Allowable Withdrawal Limit: <span className="font-mono text-emerald-700 text-sm font-black">{settings?.ewaConfig?.maxWithdrawalPercentage ?? 50}%</span> of Accrued Wages
                </label>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={settings?.ewaConfig?.maxWithdrawalPercentage ?? 50}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true }),
                      maxWithdrawalPercentage: parseInt(e.target.value)
                    }
                  } : null)}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-400 font-mono mt-1">
                  <span>10% (Strict)</span>
                  <span>50% (Recommended)</span>
                  <span>100% (Full Accrual)</span>
                </div>
              </div>

              {/* Payroll Lock Window */}
              <div>
                <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider block mb-1.5">
                  Payroll Processing Lock Window (Days before month-end)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={settings?.ewaConfig?.payrollLockWindowDays ?? 3}
                    onChange={(e) => setSettings(s => s ? {
                      ...s,
                      ewaConfig: {
                        ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                        payrollLockWindowDays: parseInt(e.target.value) || 0
                      }
                    } : null)}
                    className="w-full p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-bold text-slate-800 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    Days before cycle end
                  </span>
                </div>
                <span className="text-[10px] text-slate-400 block mt-1">
                  Prevents withdrawal requests while accountants lock and verify monthly payroll.
                </span>
              </div>
            </div>

            {/* Manual Payroll Lock Override */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-slate-900">Manual Payroll Lock Override</div>
                <div className="text-[11px] text-slate-500">
                  Force-freeze all EWA withdrawals immediately during salary disbursement runs
                </div>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={settings?.ewaConfig?.isPayrollLocked ?? false}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                      isPayrollLocked: e.target.checked
                    }
                  } : null)}
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600"></div>
              </label>
            </div>
          </div>

          {/* Regulatory Lender & Disbursal Partner Integration */}
          <div className="bg-white rounded-3xl shadow-sm border border-slate-100 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
                <Building size={18} className="text-blue-600" />
                <span>Regulatory NBFC & Disbursal Partner Configuration</span>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-blue-100 text-blue-800">
                RBI DLG Compliant
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">EWA Provider Name</label>
                <input
                  type="text"
                  value={settings?.ewaConfig?.provider?.providerName ?? 'KarmaLife Financial Services'}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                      provider: {
                        ...(s.ewaConfig?.provider || { isExternal: true, feeType: 'FLAT', feeValue: 19, lenderPartnerName: 'Northern Arc Capital Ltd. (RBI Registered NBFC)' }),
                        providerName: e.target.value
                      }
                    }
                  } : null)}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">Registered NBFC Lending Partner</label>
                <input
                  type="text"
                  value={settings?.ewaConfig?.provider?.lenderPartnerName ?? 'Northern Arc Capital Ltd. (RBI Registered NBFC)'}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                      provider: {
                        ...(s.ewaConfig?.provider || { isExternal: true, feeType: 'FLAT', feeValue: 19, providerName: 'KarmaLife Financial Services' }),
                        lenderPartnerName: e.target.value
                      }
                    }
                  } : null)}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">Fee Model</label>
                <select
                  value={settings?.ewaConfig?.provider?.feeType ?? 'FLAT'}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                      provider: {
                        ...(s.ewaConfig?.provider || { isExternal: true, feeValue: 19, providerName: 'KarmaLife Financial Services', lenderPartnerName: 'Northern Arc Capital Ltd. (RBI Registered NBFC)' }),
                        feeType: e.target.value as 'FLAT' | 'PERCENTAGE'
                      }
                    }
                  } : null)}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                >
                  <option value="FLAT">Flat Facilitation Fee (₹ per withdrawal)</option>
                  <option value="PERCENTAGE">Percentage Fee (% of withdrawal)</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 uppercase block mb-1">
                  Fee Value ({settings?.ewaConfig?.provider?.feeType === 'PERCENTAGE' ? '%' : '₹'})
                </label>
                <input
                  type="number"
                  min={0}
                  value={settings?.ewaConfig?.provider?.feeValue ?? 19}
                  onChange={(e) => setSettings(s => s ? {
                    ...s,
                    ewaConfig: {
                      ...(s.ewaConfig || { enabled: true, maxWithdrawalPercentage: 50 }),
                      provider: {
                        ...(s.ewaConfig?.provider || { isExternal: true, feeType: 'FLAT', providerName: 'KarmaLife Financial Services', lenderPartnerName: 'Northern Arc Capital Ltd. (RBI Registered NBFC)' }),
                        feeValue: parseFloat(e.target.value) || 0
                      }
                    }
                  } : null)}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 font-mono"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ======================= EXPENSE POLICY LIMITS TAB ======================= */}
      {activeTab === 'EXPENSE_LIMITS' && settings && (
        <ExpensePolicySettingsPanel
          policy={getEffectiveExpensePolicy(settings)}
          onChange={(nextPolicy) =>
            setSettings((prev) =>
              prev
                ? {
                    ...prev,
                    expensePolicy: {
                      ...nextPolicy,
                      updatedAt: new Date().toISOString(),
                      updatedBy: profile?.name || profile?.email || 'Admin',
                    },
                  }
                : null
            )
          }
        />
      )}

      {/* ======================= WHATSAPP BRIDGE TAB (E11) ======================= */}
      {activeTab === 'WHATSAPP' && (
        <div className="animate-in fade-in duration-300 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-1">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-black text-slate-400 uppercase tracking-widest">Conversational Attendance</span>
                <span className="px-2 py-0.5 text-[10px] font-black bg-emerald-100 text-emerald-800 rounded-full border border-emerald-300 uppercase">
                  Story E11-S1 Live
                </span>
              </div>
              <h2 className="text-lg font-black text-slate-800 mt-0.5">WhatsApp Business API & Bot Bridge</h2>
              <p className="text-xs text-slate-500">
                Clock in/out, view payslips (72h short links), shifts, and send proactive notifications directly via WhatsApp.
              </p>
            </div>
            
            <button
              type="button"
              onClick={() => setWhatsAppSimulatorOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-600/20 transition-all active:scale-95 cursor-pointer shrink-0"
            >
              <MessageSquare size={16} />
              <span>Launch WhatsApp Chat Simulator</span>
            </button>
          </div>

          {/* Master Channel Toggle Card */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-800">WhatsApp Business API Bridge Status</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  When enabled, registered workers can send "IN", "OUT", "payslip", "schedule", "attendance", "balance" in English, Hindi, or Gujarati.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={waConfig.enabled}
                  onChange={e => setWaConfig({ ...waConfig, enabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
              </label>
            </div>

            {waConfig.enabled && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6 pt-6 border-t border-slate-100">
                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase mb-1 block">Display Phone Number (WABA)</label>
                  <input
                    type="text"
                    value={waConfig.displayPhoneNumber || '+91 98200 12345'}
                    onChange={e => setWaConfig({ ...waConfig, displayPhoneNumber: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 text-xs font-mono"
                  />
                  <span className="text-[10px] text-slate-400 mt-1 block">Number shared with frontline workers</span>
                </div>

                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase mb-1 block">WABA Phone Number ID</label>
                  <input
                    type="text"
                    value={waConfig.wabaPhoneNumberId || 'waba_prod_919820012345'}
                    onChange={e => setWaConfig({ ...waConfig, wabaPhoneNumberId: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 text-xs font-mono"
                  />
                  <span className="text-[10px] text-slate-400 mt-1 block">Meta Business Manager ID</span>
                </div>

                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase mb-1 block">Webhook Verify Token</label>
                  <input
                    type="text"
                    value={waConfig.webhookVerifyToken || 'wfpro_waba_verify_sec_99'}
                    onChange={e => setWaConfig({ ...waConfig, webhookVerifyToken: e.target.value })}
                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 text-xs font-mono"
                  />
                  <span className="text-[10px] text-slate-400 mt-1 block">Secret token for inbound webhook verification</span>
                </div>
              </div>
            )}
          </div>

          {/* Languages & Rate Limiting Card */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs">
            <h3 className="text-sm font-bold text-slate-800 mb-1">Language & Anti-Abuse Rate Limiting</h3>
            <p className="text-xs text-slate-500 mb-4">
              Local language support for WhatsApp templates and worker-initiated queries.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1 block">Default Outbound Bot Language</label>
                <select
                  value={waConfig.defaultLanguage || 'hi'}
                  onChange={e => setWaConfig({ ...waConfig, defaultLanguage: e.target.value as any })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 text-xs"
                >
                  <option value="hi">हिंदी (Hindi) — Standard Factory Default</option>
                  <option value="en">English (Bilingual)</option>
                  <option value="gu">ગુજરાતી (Gujarati) — Western Industrial Corridor</option>
                </select>
                <span className="text-[10px] text-slate-400 mt-1 block">
                  Workers can always text in English, Hindi, or Gujarati; the bot recognises all three automatically.
                </span>
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase mb-1 block">Worker Command Rate Limit (per hour)</label>
                <input
                  type="number"
                  min={3}
                  max={60}
                  value={waConfig.rateLimitPerHour || 10}
                  onChange={e => setWaConfig({ ...waConfig, rateLimitPerHour: parseInt(e.target.value) || 10 })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 text-xs font-mono"
                />
                <span className="text-[10px] text-slate-400 mt-1 block">
                  Standard rule: 10 commands/worker/hour. Prevents spam and bot looping.
                </span>
              </div>
            </div>
          </div>

          {/* Proactive Notification Templates (HSM) Card */}
          <div className="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-xs">
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-sm font-bold text-slate-800">Proactive Automated Notifications (HSM Templates)</h3>
                <p className="text-xs text-slate-500">
                  Workers can opt-out by texting STOP without losing the ability to punch.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70 flex items-start justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-800 block">Shift Reminders</span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Sends shift start reminder 30 mins before shift with prompt to reply "IN".
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={waConfig.enableShiftReminders}
                  onChange={e => setWaConfig({ ...waConfig, enableShiftReminders: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 shrink-0 mt-1"
                />
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70 flex items-start justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-800 block">Approval Outcomes</span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Notifies workers when advance (kharchi) or leave requests are approved/rejected.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={waConfig.enableAdvanceApprovals}
                  onChange={e => setWaConfig({ ...waConfig, enableAdvanceApprovals: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 shrink-0 mt-1"
                />
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70 flex items-start justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-800 block">Payroll-Ready Payslips</span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Sends 72-hour scoped short token link once monthly payroll is finalized.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={waConfig.enablePayslipReady}
                  onChange={e => setWaConfig({ ...waConfig, enablePayslipReady: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 shrink-0 mt-1"
                />
              </div>

              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70 flex items-start justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-800 block">Missing Punch-Out Warning</span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Prompts worker to clock out if shift concluded without an exit punch.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={waConfig.enableMissingPunchOut}
                  onChange={e => setWaConfig({ ...waConfig, enableMissingPunchOut: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 shrink-0 mt-1"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp Attendance & Notification Bot Simulator (E11) */}
      <WhatsAppChatSimulator
        isOpen={isWhatsAppSimulatorOpen}
        onClose={() => setWhatsAppSimulatorOpen(false)}
        tenantId={profile?.tenantId || 'demo-tenant-id'}
      />

      {/* Interactive Factory Setup & Flow Guide Modal */}
      <SetupGuideModal
        isOpen={showGuide}
        onClose={() => setShowGuide(false)}
        onNavigate={onNavigate || (() => {})}
      />

      {/* Automated Accessibility (axe-core) Audit Modal */}
      <A11yAuditModal
        isOpen={isA11yModalOpen}
        onClose={() => setA11yModalOpen(false)}
      />

      {/* Bulk Leave Balance Migration Modal */}
      <BulkLeaveBalanceImportModal
        isOpen={showBulkLeaveImport}
        onClose={() => setShowBulkLeaveImport(false)}
        tenantId={profile?.tenantId || 'demo-tenant-id'}
        orgSettings={settings}
        actorEmail={profile?.email || 'admin@factory.in'}
        onSuccess={() => {
          toast.success('Worker opening leave balances have been migrated.');
        }}
        onOrgSettingsUpdated={(updated) => {
          setSettings(updated);
          setInitialSettings(updated);
        }}
      />

      {/* Shift Rule & Primary State Statutory Mapping Wizard */}
      {settings && (
        <ShiftStatutoryImportModal
          isOpen={showShiftStatutoryWizard}
          onClose={() => setShowShiftStatutoryWizard(false)}
          tenantId={profile?.tenantId || 'demo-tenant-id'}
          orgSettings={settings}
          actorEmail={profile?.email || 'admin@factory.in'}
          initialStep={shiftWizardInitialStep}
          onApplied={(updated) => {
            setSettings(updated);
            setInitialSettings(updated);
          }}
        />
      )}

      {/* --- FLOATING SAVE ACTION BAR --- */}
      {hasChanges && (
          <div className="fixed bottom-6 left-4 right-4 sm:left-auto sm:right-8 sm:w-auto bg-slate-900/95 backdrop-blur-md rounded-2xl p-3 sm:px-5 shadow-xl border border-slate-800 flex items-center justify-between gap-4 z-50 animate-in slide-in-from-bottom-5 fade-in duration-200">
              <div className="flex items-center text-white gap-2.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  <span className="text-xs font-semibold text-slate-200">Unsaved configuration changes</span>
              </div>
              <div className="flex items-center gap-2">
                  <button 
                      onClick={discardChanges}
                      disabled={saving}
                      className="px-3 py-1.5 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
                  >
                      Discard
                  </button>
                  <button 
                      onClick={handleSave}
                      disabled={saving}
                      className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-semibold transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-xs"
                  >
                      {saving ? (
                        <>
                          <Loader2 size={13} className="animate-spin" />
                          <span>Saving...</span>
                        </>
                      ) : (
                        <>
                          <Save size={13} />
                          <span>Save Settings</span>
                        </>
                      )}
                  </button>
              </div>
          </div>
      )}
    </div>
  );
};