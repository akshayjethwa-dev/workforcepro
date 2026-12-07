import React, { useState } from 'react';
import {
  ShieldCheck,
  Smartphone,
  Droplets,
  Terminal,
  Zap,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Sliders,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { A11yAuditModal } from '../components/A11yAuditModal';
import { FrontlineErgonomicsModal } from '../components/FrontlineErgonomicsModal';
import { FrontlineWipeOverlay } from '../components/FrontlineWipeOverlay';
import { deviceAttestationService } from '../services/deviceAttestationService';
import {
  isDevelopmentEnvironment,
  getSuperAdminDevToolsFlag,
  setSuperAdminDevToolsFlag,
} from '../utils/featureAccess';

/**
 * Hidden Developer Settings & QA Audit Route (/dev-tools)
 * Houses A11yAuditModal, FrontlineErgonomicsModal, FrontlineWipeOverlay, and
 * Attestation Outage simulation controls so production SMB UI remains clean.
 * Accessible ONLY when NODE_ENV === 'development' OR via the secret Super Admin toggle.
 */
export const DevToolsScreen: React.FC = () => {
  const { activeRole } = useAuth();
  const { toast } = useToast();

  const [isA11yModalOpen, setIsA11yModalOpen] = useState(false);
  const [isErgonomicsModalOpen, setIsErgonomicsModalOpen] = useState(false);
  const [isAuditOverlayActive, setIsAuditOverlayActive] = useState(false);
  const [isThumbReachMode, setIsThumbReachMode] = useState(false);
  const [isScreenLockedForWipe, setIsScreenLockedForWipe] = useState(false);
  const [showWipeCornerTrigger, setShowWipeCornerTrigger] = useState(true);
  const [outageSimulated, setOutageSimulated] = useState(() =>
    deviceAttestationService.isOutageSimulated()
  );
  const [superAdminToggle, setSuperAdminToggle] = useState(() => getSuperAdminDevToolsFlag());

  const isDevMode = isDevelopmentEnvironment();

  const handleToggleOutageSimulation = () => {
    const next = !outageSimulated;
    deviceAttestationService.setOutageSimulated(next);
    deviceAttestationService.setSimulationMode(next ? 'OUTAGE_503' : 'REAL');
    setOutageSimulated(next);
    if (next) {
      toast.info(
        'Simulating Play Integrity / App Attest outage (silent fail-open with ATTESTATION_OUTAGE flag)'
      );
    } else {
      toast.success('Restored normal Play Integrity / App Attest connectivity');
    }
  };

  const handleToggleSuperAdminFlag = () => {
    const next = !superAdminToggle;
    setSuperAdminDevToolsFlag(next);
    setSuperAdminToggle(next);
    toast.info(
      next
        ? 'Super Admin Developer Tools toggle enabled'
        : 'Super Admin Developer Tools toggle disabled'
    );
  };

  return (
    <div className="space-y-6 pb-16 relative">
      {/* Frontline Rain / Moisture Wipe Mode Overlay (Moved here from AttendanceScreen) */}
      <FrontlineWipeOverlay
        onLockChange={setIsScreenLockedForWipe}
        corner="top-right"
        showCornerTrigger={showWipeCornerTrigger}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Terminal size={20} />
            </div>
            <div>
              <h1 className="text-fluid-xl font-bold tracking-tight text-slate-900">
                Developer Settings &amp; QA Audits
              </h1>
              <p className="text-fluid-xs text-slate-500 mt-0.5">
                Internal diagnostic suite hidden from production SMB screens.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border ${
              isDevMode
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {isDevMode ? <CheckCircle2 size={14} /> : <Lock size={14} />}
            {isDevMode ? 'NODE_ENV: development' : 'Super Admin Override Active'}
          </span>
        </div>
      </div>

      {/* Audit Tool Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* 1. Accessibility Audit Modal */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <ShieldCheck size={20} />
            </div>
            <h2 className="text-sm font-bold text-slate-900">Accessibility Audit (axe-core)</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Launch the automated WCAG contrast and keyboard accessibility report modal.
            </p>
          </div>
          <button
            type="button"
            disabled={isScreenLockedForWipe}
            onClick={() => setIsA11yModalOpen(true)}
            className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            Open A11y Audit Modal
          </button>
        </div>

        {/* 2. Frontline Ergonomics & Touch Target Audit Modal */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Smartphone size={20} />
            </div>
            <h2 className="text-sm font-bold text-slate-900">Frontline Ergonomics &amp; Touch Audit</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Inspect glove-safe 56px/72px touch target sizes and thumb-reach alignment across viewports.
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-100">
              <span>Overlay: {isAuditOverlayActive ? 'ON' : 'OFF'}</span>
              <span>Thumb Mode: {isThumbReachMode ? 'ON' : 'OFF'}</span>
            </div>
            <button
              type="button"
              disabled={isScreenLockedForWipe}
              onClick={() => setIsErgonomicsModalOpen(true)}
              className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              Open Touch Ergonomics Modal
            </button>
          </div>
        </div>

        {/* 3. Frontline Rain / Moisture Wipe Overlay */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-cyan-50 text-cyan-600 flex items-center justify-center">
              <Droplets size={20} />
            </div>
            <h2 className="text-sm font-bold text-slate-900">Frontline Wipe Overlay</h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Test the rain/moisture touch-lock overlay without cluttering the production Attendance register.
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 bg-slate-50 px-3 py-1.5 rounded-lg border border-slate-100">
              <span>Screen Lock: {isScreenLockedForWipe ? 'LOCKED' : 'UNLOCKED'}</span>
              <span>Trigger: {showWipeCornerTrigger ? 'VISIBLE' : 'HIDDEN'}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowWipeCornerTrigger((prev) => !prev)}
              className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              {showWipeCornerTrigger ? 'Hide Corner Wipe Trigger' : 'Show Corner Wipe Trigger'}
            </button>
          </div>
        </div>
      </div>

      {/* Attestation Outage Simulator & Super Admin Toggle */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                <Zap size={18} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Play Integrity / App Attest Outage Simulator
                </h3>
                <p className="text-xs text-slate-500">
                  Simulate a third-party API timeout/HTTP 503 to verify silent fail-open &amp; manager inbox review card.
                </p>
              </div>
            </div>
          </div>

          {outageSimulated && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-600" />
              <span>
                Outage simulation active: Worker punches will silently succeed and save with{' '}
                <code className="font-mono font-bold">ATTESTATION_OUTAGE</code> while creating a review card in the Manager Action Inbox.
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={handleToggleOutageSimulation}
            className={`w-full min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              outageSimulated
                ? 'bg-rose-600 hover:bg-rose-700 text-white'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white'
            }`}
          >
            {outageSimulated
              ? 'Stop Attestation Outage Simulation'
              : 'Simulate Play Integrity / App Attest Outage'}
          </button>
        </div>

        {activeRole === 'SUPER_ADMIN' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
                <Sliders size={18} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Super Admin Secret Access Toggle</h3>
                <p className="text-xs text-slate-500">
                  Keep this hidden route visible in production builds for Super Admin diagnostics.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleSuperAdminFlag}
              className={`w-full min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                superAdminToggle
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {superAdminToggle
                ? 'Super Admin Dev Tools: ENABLED'
                : 'Super Admin Dev Tools: DISABLED'}
            </button>
          </div>
        )}
      </div>

      {/* Modals */}
      <A11yAuditModal isOpen={isA11yModalOpen} onClose={() => setIsA11yModalOpen(false)} />
      <FrontlineErgonomicsModal
        isOpen={isErgonomicsModalOpen}
        onClose={() => setIsErgonomicsModalOpen(false)}
        activeScreenName="Developer Settings"
        isAuditOverlayActive={isAuditOverlayActive}
        onToggleAuditOverlay={() => setIsAuditOverlayActive((prev) => !prev)}
        isThumbReachMode={isThumbReachMode}
        onToggleThumbReachMode={() => setIsThumbReachMode((prev) => !prev)}
      />
    </div>
  );
};
