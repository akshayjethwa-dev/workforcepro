import React, { useEffect, useState, useCallback } from 'react';
import {
  Navigation,
  ShieldAlert,
  MapPin,
  Clock,
  Radio,
  Users,
  Save,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ArrowLeft,
  Sliders,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { dbService } from '../services/db';
import { breadcrumbService } from '../services/breadcrumbService';
import {
  safetyCheckInService,
  DEFAULT_SAFETY_CONFIG,
} from '../services/safetyCheckInService';
import {
  Worker,
  OrgSettings,
  SafetyCheckInConfig,
  PanicAlertRecord,
  ScreenName,
} from '../types/index';
import { ShiftRouteMapModal } from '../components/ShiftRouteMapModal';
import { SupervisorSafetyMonitorModal } from '../components/SupervisorSafetyMonitorModal';
import { broadcastOrgSettingsUpdated } from '../utils/featureAccess';

interface FieldOperationsScreenProps {
  onNavigate?: (screen: ScreenName) => void;
}

/**
 * Story E402-S2: Field Operations Tab (/field-ops)
 * Houses Live Location Map, Shift Breadcrumbs, and Lone Worker SOS Monitoring & Settings.
 * Gated strictly to Pro/Enterprise plans OR tenants with `enableFieldOperations` flag enabled.
 */
export const FieldOperationsScreen: React.FC<FieldOperationsScreenProps> = ({ onNavigate }) => {
  const { profile, activeRole, branchScope } = useAuth();
  const { toast } = useToast();

  const [workers, setWorkers] = useState<Worker[]>([]);
  const [settings, setSettings] = useState<OrgSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  const [activeShifts, setActiveShifts] = useState<
    Array<{
      workerId: string;
      workerName: string;
      siteName: string;
      session: any;
    }>
  >([]);
  const [activePanics, setActivePanics] = useState<PanicAlertRecord[]>([]);

  // Modals moved here from AttendanceScreen
  const [showShiftRouteModal, setShowShiftRouteModal] = useState(false);
  const [selectedWorkerForRoute, setSelectedWorkerForRoute] = useState<string | undefined>(
    undefined
  );
  const [showSafetyMonitorModal, setShowSafetyMonitorModal] = useState(false);

  // Editable Lone Worker SOS & Breadcrumb Settings
  const [breadcrumbsEnabled, setBreadcrumbsEnabled] = useState(false);
  const [movingIntervalMinutes, setMovingIntervalMinutes] = useState(8);
  const [safetyConfig, setSafetyConfig] = useState<SafetyCheckInConfig>(DEFAULT_SAFETY_CONFIG);

  const loadFieldData = useCallback(async () => {
    if (!profile?.tenantId) return;
    setLoading(true);
    try {
      const [allWorkers, orgSettings] = await Promise.all([
        dbService.getWorkers(profile.tenantId).catch(() => []),
        dbService.getOrgSettings(profile.tenantId).catch(() => null),
      ]);

      const scopedWorkers = branchScope.isBranchScoped
        ? allWorkers.filter(
            (w) => !w.branchId || branchScope.allowedBranchIds.includes(w.branchId)
          )
        : allWorkers;
      setWorkers(scopedWorkers);

      if (orgSettings) {
        setSettings(orgSettings);
        setBreadcrumbsEnabled(
          Boolean(orgSettings.breadcrumbsConfig?.enabled ?? orgSettings.breadcrumbsEnabled)
        );
        setMovingIntervalMinutes(orgSettings.breadcrumbsConfig?.movingIntervalMinutes || 8);
        setSafetyConfig({
          ...DEFAULT_SAFETY_CONFIG,
          ...(orgSettings.safetyCheckInConfig || {}),
        });
      }

      const shifts = breadcrumbService.getActiveShiftWorkers(profile.tenantId);
      setActiveShifts(shifts as any);

      const panics = safetyCheckInService.getActivePanicAlerts(profile.tenantId);
      setActivePanics(panics);
    } finally {
      setLoading(false);
    }
  }, [profile?.tenantId, branchScope.isBranchScoped, branchScope.allowedBranchIds]);

  useEffect(() => {
    loadFieldData();
  }, [loadFieldData]);

  const handleSaveFieldSettings = async () => {
    if (!profile?.tenantId) return;
    setSavingSettings(true);
    try {
      const base: OrgSettings = settings || {
        shifts: [],
        enableBreakTracking: false,
      };
      const updated: OrgSettings = {
        ...base,
        breadcrumbsEnabled,
        breadcrumbsConfig: {
          enabled: breadcrumbsEnabled,
          trackingMode: breadcrumbsEnabled ? 'BREADCRUMB' : 'PUNCH_ONLY',
          movingIntervalMinutes: Math.max(5, movingIntervalMinutes || 8),
          stationaryIntervalMinutes: base.breadcrumbsConfig?.stationaryIntervalMinutes || 30,
          hardCapIntervalMinutes: 5,
          privacyPauseDurationsMinutes: [15, 30, 60],
          retentionDays: 30,
        },
        safetyCheckInConfig: safetyConfig,
      };
      await dbService.saveOrgSettings(profile.tenantId, updated);
      setSettings(updated);
      broadcastOrgSettingsUpdated(profile.tenantId, updated);
      toast.success('Field Operations & Lone Worker SOS settings saved');
    } catch (err) {
      console.error('Failed to save field operations settings:', err);
      toast.error('Unable to save Field Operations settings');
    } finally {
      setSavingSettings(false);
    }
  };

  const canEditSettings = activeRole === 'TENANT_ADMIN' || activeRole === 'SUPER_ADMIN';

  return (
    <div className="space-y-6 pb-16">
      {/* Header & Attendance Sub-Tab Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-fluid-xl font-bold tracking-tight text-slate-900">
              Field Operations
            </h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-semibold">
              <Navigation size={12} /> Live Tracking &amp; Safety
            </span>
          </div>
          <p className="text-fluid-xs text-slate-500 mt-1">
            Live location map, shift breadcrumb routes, and lone worker SOS safety controls.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('ATTENDANCE')}
              className="min-h-[42px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <ArrowLeft size={14} />
              <span>Daily Attendance</span>
            </button>
          )}
          <button
            type="button"
            onClick={loadFieldData}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Active SOS Alert Banner (if any) */}
      {activePanics.length > 0 && (
        <div className="bg-rose-600 text-white rounded-2xl p-4 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <ShieldAlert size={22} />
            </div>
            <div>
              <h2 className="text-sm font-bold">
                {activePanics.length} Active Lone Worker SOS Alert
                {activePanics.length > 1 ? 's' : ''}
              </h2>
              <p className="text-xs text-rose-100">
                Immediate supervisor response required. Open the Safety Command monitor to view GPS location and dispatch assistance.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowSafetyMonitorModal(true)}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-white text-rose-700 hover:bg-rose-50 text-xs font-bold shrink-0 cursor-pointer"
          >
            Open SOS Monitor
          </button>
        </div>
      )}

      {/* Primary Operational Cards: Live Location Map / Breadcrumbs & Lone Worker SOS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Card 1: Live Location Map & Shift Breadcrumbs */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <MapPin size={22} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Live Location Map &amp; Breadcrumbs
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Inspect shift-scoped field routes, GPS breadcrumbs, and live worker positions.
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 text-xs font-mono font-bold shrink-0">
                <Radio size={12} className={activeShifts.length > 0 ? 'animate-pulse' : ''} />
                {activeShifts.length} Active
              </span>
            </div>

            {/* Active Shift Preview List */}
            <div className="bg-slate-50 rounded-xl border border-slate-100 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <span>Active Field Shifts</span>
                <span>{workers.length} Total Staff</span>
              </div>
              {activeShifts.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-500">
                  No workers currently on an active tracked field shift. Open the map to review historical route playback.
                </div>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {activeShifts.slice(0, 6).map((shift) => (
                    <div
                      key={shift.workerId}
                      className="flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200/80"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 truncate">
                          {shift.workerName}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {shift.siteName || 'Field Site'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedWorkerForRoute(shift.workerId);
                          setShowShiftRouteModal(true);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold shrink-0 cursor-pointer"
                      >
                        View Route
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectedWorkerForRoute(undefined);
              setShowShiftRouteModal(true);
            }}
            className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Navigation size={16} />
            <span>Open Live Map &amp; Route Playback</span>
          </button>
        </div>

        {/* Card 2: Lone Worker Safety & SOS Command */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div
                  className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                    activePanics.length > 0
                      ? 'bg-rose-600 text-white animate-pulse'
                      : 'bg-rose-50 text-rose-600'
                  }`}
                >
                  <ShieldAlert size={22} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Lone Worker Safety &amp; SOS
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Monitor timed check-ins, missed-check-in escalations, and emergency SOS panic alerts.
                  </p>
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-mono font-bold shrink-0 ${
                  activePanics.length > 0
                    ? 'bg-rose-100 text-rose-800'
                    : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                {activePanics.length > 0 ? (
                  <>
                    <AlertTriangle size={12} /> {activePanics.length} SOS
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={12} /> All Clear
                  </>
                )}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="bg-slate-50 rounded-xl border border-slate-100 p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <Clock size={13} /> Check-In Cadence
                </div>
                <div className="text-base font-bold text-slate-900 mt-1 font-mono">
                  {safetyConfig.enabled ? `${safetyConfig.intervalMinutes} min` : 'Disabled'}
                </div>
              </div>
              <div className="bg-slate-50 rounded-xl border border-slate-100 p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                  <Users size={13} /> Escalation Contacts
                </div>
                <div className="text-base font-bold text-slate-900 mt-1 font-mono">
                  {safetyConfig.emergencyContacts?.length || 0} configured
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowSafetyMonitorModal(true)}
            className={`w-full min-h-[48px] px-4 py-2.5 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              activePanics.length > 0
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-rose-600 hover:bg-rose-700'
            }`}
          >
            <ShieldAlert size={16} />
            <span>Open Lone Worker SOS Command</span>
          </button>
        </div>
      </div>

      {/* Field Tracking & Lone Worker SOS Settings */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
              <Sliders size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Field Route &amp; Lone Worker SOS Settings
              </h2>
              <p className="text-xs text-slate-500">
                Configure shift-scoped breadcrumb heartbeats and lone worker safety check-in timers.
              </p>
            </div>
          </div>
          {canEditSettings && (
            <button
              type="button"
              onClick={handleSaveFieldSettings}
              disabled={savingSettings}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Save size={14} />
              <span>{savingSettings ? 'Saving...' : 'Save Field Settings'}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Breadcrumb Settings */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-slate-900">Shift-Scoped Breadcrumbs</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Records GPS waypoints strictly between Punch IN and Punch OUT.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  disabled={!canEditSettings}
                  checked={breadcrumbsEnabled}
                  onChange={(e) => setBreadcrumbsEnabled(e.target.checked)}
                />
                <div className="w-11 h-6 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border after:border-slate-300 after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600" />
              </label>
            </div>

            {breadcrumbsEnabled && (
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Moving Heartbeat Interval (minutes, min 5)
                </label>
                <input
                  type="number"
                  min={5}
                  max={30}
                  disabled={!canEditSettings}
                  value={movingIntervalMinutes}
                  onChange={(e) =>
                    setMovingIntervalMinutes(Math.max(5, parseInt(e.target.value, 10) || 8))
                  }
                  className="w-32 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-900"
                />
              </div>
            )}
          </div>

          {/* Lone Worker SOS Settings */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-bold text-slate-900">Lone Worker Safety Check-Ins</h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Prompt isolated workers at regular intervals and escalate missed check-ins to SOS.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  disabled={!canEditSettings}
                  checked={safetyConfig.enabled}
                  onChange={(e) =>
                    setSafetyConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                  }
                />
                <div className="w-11 h-6 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border after:border-slate-300 after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600" />
              </label>
            </div>

            {safetyConfig.enabled && (
              <div className="flex items-center gap-4 flex-wrap">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Check-In Interval (min)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={240}
                    disabled={!canEditSettings}
                    value={safetyConfig.intervalMinutes}
                    onChange={(e) =>
                      setSafetyConfig((prev) => ({
                        ...prev,
                        intervalMinutes: Math.max(15, parseInt(e.target.value, 10) || 60),
                      }))
                    }
                    className="w-28 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Grace Period (min)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    disabled={!canEditSettings}
                    value={safetyConfig.gracePeriodMinutes}
                    onChange={(e) =>
                      setSafetyConfig((prev) => ({
                        ...prev,
                        gracePeriodMinutes: Math.max(2, parseInt(e.target.value, 10) || 5),
                      }))
                    }
                    className="w-28 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-900"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modals moved cleanly out of AttendanceScreen */}
      <ShiftRouteMapModal
        isOpen={showShiftRouteModal}
        onClose={() => {
          setShowShiftRouteModal(false);
          setSelectedWorkerForRoute(undefined);
        }}
        tenantId={profile?.tenantId || ''}
        workers={workers}
        initialWorkerId={selectedWorkerForRoute}
      />

      <SupervisorSafetyMonitorModal
        isOpen={showSafetyMonitorModal}
        onClose={() => setShowSafetyMonitorModal(false)}
        tenantId={profile?.tenantId || ''}
        branches={settings?.branches}
      />
    </div>
  );
};
