// src/components/SendMagicLinkModal.tsx
import React, { useState, useEffect, useRef } from 'react';
import {
  X, Send, MessageSquare, Phone, Calendar, Check,
  Copy, ExternalLink, Printer, AlertTriangle, ShieldCheck,
  Clock, Sparkles, AlertCircle, Edit3, IndianRupee, Smartphone, Lock, RefreshCw
} from 'lucide-react';
import {
  Worker,
  MagicLinkScope,
  CanonicalMagicLinkScope,
  MagicLinkChannel,
} from '../types/index';
import {
  magicLinkService,
  validateWorkerPhone,
  normalizeMagicLinkScopes,
  PRIMARY_MAGIC_LINK_SCOPES,
  MAGIC_LINK_SCOPE_META,
  formatScopesList,
  formatMagicMessage,
} from '../services/magicLinkService';
import { useToast } from '../contexts/ToastContext';

interface Props {
  worker: Worker;
  initialScope?: MagicLinkScope;
  initialScopes?: MagicLinkScope[];
  tenantId: string;
  issuedByEmail: string;
  onClose: () => void;
  onEditWorker?: (worker: Worker) => void;
  onPreviewToken?: (token: string) => void;
}

const SCOPE_UI_OPTIONS: Array<{
  key: CanonicalMagicLinkScope;
  title: string;
  subtitle: string;
  isPrimary: boolean;
  accentClass: string;
  icon: React.ReactNode;
}> = [
  {
    key: 'PAYSLIP',
    title: 'Payslip',
    subtitle: 'Salary & Deductions',
    isPrimary: true,
    accentClass: 'border-blue-600 bg-blue-50/80 ring-2 ring-blue-500/20',
    icon: <IndianRupee size={15} className="text-blue-600" />,
  },
  {
    key: 'ATTENDANCE',
    title: 'Attendance',
    subtitle: 'Monthly Logs & Hours',
    isPrimary: true,
    accentClass: 'border-indigo-600 bg-indigo-50/80 ring-2 ring-indigo-500/20',
    icon: <Clock size={15} className="text-indigo-600" />,
  },
  {
    key: 'SCHEDULE',
    title: 'Schedule',
    subtitle: 'Shift & Weekly Offs',
    isPrimary: true,
    accentClass: 'border-violet-600 bg-violet-50/80 ring-2 ring-violet-500/20',
    icon: <Calendar size={15} className="text-violet-600" />,
  },
  {
    key: 'PUNCH',
    title: 'Punch',
    subtitle: '1-Tap Geofenced Punch',
    isPrimary: true,
    accentClass: 'border-emerald-600 bg-emerald-50/80 ring-2 ring-emerald-500/20',
    icon: <Smartphone size={15} className="text-emerald-600" />,
  },
  {
    key: 'POSH_COMPLAINT',
    title: 'POSH ICC',
    subtitle: 'Confidential Report',
    isPrimary: false,
    accentClass: 'border-slate-900 bg-slate-100 ring-2 ring-slate-900/15',
    icon: <Lock size={15} className="text-slate-800" />,
  },
];

export const SendMagicLinkModal: React.FC<Props> = ({
  worker,
  initialScope = 'PAYSLIP',
  initialScopes,
  tenantId,
  issuedByEmail,
  onClose,
  onEditWorker,
  onPreviewToken,
}) => {
  const { toast } = useToast();

  const [selectedScopes, setSelectedScopes] = useState<CanonicalMagicLinkScope[]>(() => {
    const normalized = normalizeMagicLinkScopes(initialScopes, initialScope);
    return normalized.length > 0 ? normalized : ['PAYSLIP'];
  });
  const [ttlHours, setTtlHours] = useState<number>(72);
  const [targetMonth, setTargetMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [generatedLink, setGeneratedLink] = useState<{
    token: string;
    tokenHash: string;
    scopes: CanonicalMagicLinkScope[];
    universalUrl: string;
    localUrl: string;
    whatsappUrl: string;
    smsUrl: string;
    messageText: string;
    persistedToFirestore?: boolean;
    queuedOffline?: boolean;
  } | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const hasGeneratedInitialRef = useRef<boolean>(false);

  // Validate phone number
  const phoneValidation = validateWorkerPhone(worker.phone);

  const scopesMatchGenerated =
    generatedLink !== null &&
    generatedLink.scopes.length === selectedScopes.length &&
    generatedLink.scopes.every((s) => selectedScopes.includes(s));

  const toggleScope = (scopeKey: CanonicalMagicLinkScope) => {
    setScopeError(null);
    setSelectedScopes((prev) =>
      prev.includes(scopeKey)
        ? prev.filter((s) => s !== scopeKey)
        : [...prev, scopeKey]
    );
  };

  // Generate a fresh scoped link in Firestore
  const handleGenerate = async (
    channel: MagicLinkChannel = 'WHATSAPP',
    scopesOverride?: CanonicalMagicLinkScope[]
  ) => {
    const scopesToUse = scopesOverride ?? selectedScopes;
    if (scopesToUse.length === 0) {
      setScopeError('Select at least one scope (Payslip, Attendance, Schedule, or Punch) to generate a link.');
      return null;
    }

    setScopeError(null);
    setIsGenerating(true);
    try {
      const result = await magicLinkService.createWorkerMagicLink({
        tenantId,
        worker,
        scopes: scopesToUse,
        channel,
        issuedBy: issuedByEmail,
        ttlHours,
        targetMonth,
      });
      setGeneratedLink({
        token: result.token,
        tokenHash: result.tokenRecord.tokenHash,
        scopes: result.tokenRecord.scopes,
        universalUrl: result.universalUrl,
        localUrl: result.localUrl,
        whatsappUrl: result.whatsappUrl,
        smsUrl: result.smsUrl,
        messageText: result.messageText,
        persistedToFirestore: result.persistedToFirestore,
        queuedOffline: result.queuedOffline,
      });
      return result;
    } catch (err: any) {
      console.error('Failed to generate magic link:', err);
      toast.error('Failed to generate magic link: ' + (err.message || 'Unknown error'));
      return null;
    } finally {
      setIsGenerating(false);
    }
  };

  // Update the existing link's scopes in Firestore without minting a duplicate link
  const handleSyncScopesToCurrentLink = async () => {
    if (selectedScopes.length === 0) {
      setScopeError('Select at least one scope before updating or sending the link.');
      return null;
    }
    if (!generatedLink) {
      return handleGenerate('WHATSAPP');
    }

    setIsGenerating(true);
    setScopeError(null);
    try {
      const res = await magicLinkService.updateMagicLinkScopes(
        generatedLink.tokenHash || generatedLink.token,
        selectedScopes,
        issuedByEmail
      );
      if (res.updated && res.tokenRecord) {
        const updatedScopes = res.tokenRecord.scopes;
        const messageText = formatMagicMessage(
          worker,
          updatedScopes,
          generatedLink.universalUrl,
          ttlHours,
          targetMonth
        );
        const cleanDigits = phoneValidation.cleanPhone.replace(/\D/g, '');
        const encodedMessage = encodeURIComponent(messageText);
        const updatedLink = {
          ...generatedLink,
          scopes: updatedScopes,
          messageText,
          whatsappUrl: cleanDigits
            ? `https://wa.me/${cleanDigits}?text=${encodedMessage}`
            : `https://wa.me/?text=${encodedMessage}`,
          smsUrl: cleanDigits
            ? `sms:+${cleanDigits}?body=${encodedMessage}`
            : `sms:?body=${encodedMessage}`,
          persistedToFirestore: res.persistedToFirestore,
        };
        setGeneratedLink(updatedLink);
        toast.success(`Link permissions updated: ${formatScopesList(updatedScopes)}`);
        return updatedLink;
      }
      return generatedLink;
    } catch (err: any) {
      toast.error('Failed to update scopes: ' + (err.message || 'Unknown error'));
      return null;
    } finally {
      setIsGenerating(false);
    }
  };

  // Generate once on initial open; regenerate when TTL or targetMonth changes
  useEffect(() => {
    if (!hasGeneratedInitialRef.current) {
      hasGeneratedInitialRef.current = true;
      void handleGenerate('WHATSAPP');
      return;
    }
    if (selectedScopes.length > 0) {
      void handleGenerate('WHATSAPP');
    }
  }, [ttlHours, targetMonth]);

  // Ensure the generated link matches currently selected scopes before sharing/previewing
  const ensureSyncedLink = async (channel: MagicLinkChannel = 'WHATSAPP') => {
    if (selectedScopes.length === 0) {
      setScopeError('Select at least one scope (Payslip, Attendance, Schedule, or Punch).');
      toast.error('Select at least one scope before sharing this link.');
      return null;
    }
    if (!generatedLink) {
      const created = await handleGenerate(channel);
      return created
        ? {
            token: created.token,
            universalUrl: created.universalUrl,
            localUrl: created.localUrl,
            whatsappUrl: created.whatsappUrl,
            smsUrl: created.smsUrl,
            scopes: created.tokenRecord.scopes,
          }
        : null;
    }
    if (!scopesMatchGenerated) {
      const synced = await handleSyncScopesToCurrentLink();
      return synced;
    }
    return generatedLink;
  };

  const handleCopy = async () => {
    const link = await ensureSyncedLink('COPY_LINK');
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.universalUrl);
      setCopied(true);
      toast.success(`Scoped magic link copied (${formatScopesList(selectedScopes)})!`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.info('Copy link: ' + link.universalUrl);
    }
  };

  const handleSendWhatsApp = async () => {
    if (!phoneValidation.isValid) {
      toast.error('Cannot send WhatsApp: No valid phone number on file.');
      return;
    }
    const link = await ensureSyncedLink('WHATSAPP');
    if (link) {
      window.open(link.whatsappUrl, '_blank', 'noopener,noreferrer');
      toast.success(`WhatsApp opened with ${formatScopesList(selectedScopes)} link for ${worker.name}`);
    }
  };

  const handleSendSms = async () => {
    if (!phoneValidation.isValid) {
      toast.error('Cannot send SMS: No valid phone number on file.');
      return;
    }
    const link = await ensureSyncedLink('SMS');
    if (link) {
      window.location.href = link.smsUrl;
      toast.success(`SMS composer opened for ${worker.name}`);
    }
  };

  const handleOpenPreview = async () => {
    const link = await ensureSyncedLink('COPY_LINK');
    if (!link) return;
    if (onPreviewToken) {
      onPreviewToken(link.token);
    } else {
      window.open(link.localUrl, '_blank');
    }
  };

  const handlePrintHandover = async () => {
    const link = await ensureSyncedLink('COPY_LINK');
    if (link) {
      const separator = link.localUrl.includes('?') ? '&' : '?';
      window.open(`${link.localUrl}${separator}print=true`, '_blank');
      toast.info('Opening print-friendly portal for physical handover.');
    }
  };

  const actionsDisabled = selectedScopes.length === 0 || isGenerating;

  return (
    <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in">
      <div className="bg-white rounded-3xl w-full max-w-lg shadow-2xl border border-slate-100 overflow-hidden my-auto flex flex-col max-h-[92vh]">
        {/* Modal Header */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 backdrop-blur-md flex items-center justify-center border border-white/20">
              <Sparkles size={20} className="text-amber-300" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold tracking-tight">Send Scope-Enforced Magic Link</h2>
              <p className="text-xs text-blue-100 flex items-center gap-1.5 mt-0.5">
                <span>Least-privilege worker portal for</span>
                <span className="font-semibold underline decoration-white/30">{worker.name}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 sm:space-y-5 text-slate-800 text-xs sm:text-sm">
          {/* Worker Info & Phone Status Alert */}
          <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Recipient Worker</span>
                <h4 className="font-bold text-slate-900 text-sm flex items-center gap-2">
                  <span>{worker.name}</span>
                  <span className="text-[11px] font-normal text-slate-500">
                    ({worker.designation || 'Worker'} • {worker.department || 'General'})
                  </span>
                </h4>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[11px] font-mono font-semibold">
                ID: {worker.id.replace('worker-', '#')}
              </span>
            </div>

            {!phoneValidation.isValid ? (
              <div className="mt-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2.5">
                <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="font-bold text-xs text-amber-800">
                    No phone number on file — update in profile.
                  </p>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    WhatsApp and SMS require a valid phone number. You can update their profile or copy the link manually.
                  </p>
                  {onEditWorker && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onEditWorker(worker);
                      }}
                      className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-[11px] transition-colors shadow-xs"
                    >
                      <Edit3 size={12} />
                      <span>Update Worker Phone</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs pt-1 text-slate-600 border-t border-slate-200/60 mt-1">
                <span className="flex items-center gap-1.5 text-slate-500">
                  <Phone size={13} className="text-emerald-600" />
                  <span>WhatsApp Verified:</span>
                </span>
                <span className="font-mono font-bold text-slate-900">{phoneValidation.formattedDisplay}</span>
              </div>
            )}
          </div>

          {/* Multi-Select Explicit Scope Picker (Story E451-S1) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="text-xs font-bold text-slate-800">
                Select Allowed Scopes (Multi-Select):
              </label>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                  {selectedScopes.length} selected
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setScopeError(null);
                    setSelectedScopes([...PRIMARY_MAGIC_LINK_SCOPES]);
                  }}
                  className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition-colors cursor-pointer"
                >
                  All Core
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedScopes([])}
                  className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 font-semibold transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>

            <p className="text-[11px] text-slate-500">
              Only checked sections will be rendered for the worker. Unselected routes (e.g. Payslip) are hidden from the UI and blocked with HTTP 403 Forbidden.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {SCOPE_UI_OPTIONS.map((opt) => {
                const isChecked = selectedScopes.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="checkbox"
                    aria-checked={isChecked}
                    onClick={() => toggleScope(opt.key)}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                      isChecked
                        ? `${opt.accentClass} shadow-xs`
                        : 'border-slate-200 hover:bg-slate-50 bg-white opacity-80'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="w-7 h-7 rounded-lg bg-white border border-slate-200/80 flex items-center justify-center shadow-2xs">
                        {opt.icon}
                      </span>
                      <span
                        className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                          isChecked
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-slate-300 text-transparent'
                        }`}
                      >
                        <Check size={11} strokeWidth={3} />
                      </span>
                    </div>
                    <div className="font-bold text-xs text-slate-900 flex items-center gap-1">
                      <span>{opt.title}</span>
                      <span className="text-[9px] font-mono text-slate-400 uppercase">{opt.key === 'POSH_COMPLAINT' ? 'POSH' : opt.key}</span>
                    </div>
                    <p className="text-[10px] text-slate-500 mt-0.5">{opt.subtitle}</p>
                  </button>
                );
              })}
            </div>

            {/* Validation Error when 0 scopes selected */}
            {(scopeError || selectedScopes.length === 0) && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex items-center gap-2 font-medium">
                <AlertCircle size={14} className="text-rose-600 shrink-0" />
                <span>
                  {scopeError || 'Select at least one scope (Payslip, Attendance, Schedule, or Punch) to generate a magic link.'}
                </span>
              </div>
            )}

            {/* Live Scope Sync Bar when checkboxes changed after generation */}
            {generatedLink && selectedScopes.length > 0 && !scopesMatchGenerated && (
              <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium">
                  Scopes changed — sync to Firestore before sharing.
                </span>
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={handleSyncScopesToCurrentLink}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw size={11} className={isGenerating ? 'animate-spin' : ''} />
                  <span>Apply Scopes</span>
                </button>
              </div>
            )}
          </div>

          {/* Configurable Token TTL & Target Month */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1">
                <Clock size={12} className="text-slate-400" />
                <span>Link Expiration (TTL):</span>
              </label>
              <select
                value={ttlHours}
                onChange={(e) => setTtlHours(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white font-medium text-xs text-slate-800 outline-none focus:border-blue-600"
              >
                <option value={24}>24 Hours (1 Day)</option>
                <option value={48}>48 Hours (2 Days)</option>
                <option value={72}>72 Hours (3 Days - Default)</option>
                <option value={168}>7 Days (1 Week)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1">
                <Calendar size={12} className="text-slate-400" />
                <span>Target Month:</span>
              </label>
              <input
                type="month"
                value={targetMonth}
                onChange={(e) => setTargetMonth(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white font-medium text-xs text-slate-800 outline-none focus:border-blue-600 font-mono"
              />
            </div>
          </div>

          {/* Universal Link Card & Preview Copy */}
          {generatedLink && selectedScopes.length > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold text-slate-600 flex items-center gap-1">
                  <ShieldCheck size={14} className="text-emerald-600" />
                  <span>Scoped Universal Link (App &amp; PWA)</span>
                </span>
                <span className="text-[10px] text-slate-400 font-mono">
                  TTL: {ttlHours}h
                </span>
              </div>

              {/* Active Scope Badges stored in Firestore */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Active Scopes:</span>
                {selectedScopes.map((sc) => (
                  <span
                    key={sc}
                    className="px-2 py-0.5 rounded-md bg-blue-100 text-blue-800 font-mono font-bold text-[10px] border border-blue-200"
                  >
                    {MAGIC_LINK_SCOPE_META[sc]?.shortLabel || sc}
                  </span>
                ))}
              </div>

              <div className="flex items-center gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200 font-mono text-xs text-slate-800">
                <span className="truncate flex-1 text-blue-700 font-semibold">{generatedLink.universalUrl}</span>
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={actionsDisabled}
                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-sans font-semibold flex items-center gap-1 shrink-0 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {copied ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>

              {/* Offline Queue Notice */}
              {generatedLink.queuedOffline && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[11px] text-amber-900 flex items-start gap-2">
                  <AlertCircle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Created offline — queued in the offline sync queue and will automatically save to Firestore once you reconnect so it can be verified from any device.
                  </span>
                </div>
              )}

              {/* Message Preview Box */}
              <div className="bg-emerald-50/60 border border-emerald-200/80 rounded-xl p-2.5 text-[11px] text-emerald-950 font-sans leading-relaxed whitespace-pre-wrap">
                <div className="font-bold text-[10px] uppercase tracking-wider text-emerald-800 mb-1 flex items-center gap-1">
                  <MessageSquare size={12} />
                  <span>Outgoing WhatsApp / SMS Message:</span>
                </div>
                {generatedLink.messageText}
              </div>
            </div>
          )}

          {/* Security & Multi-Device Protection Notice */}
          <div className="text-[11px] text-slate-500 bg-slate-50 p-2.5 rounded-xl border border-slate-200 flex items-start gap-2">
            <ShieldCheck size={15} className="text-blue-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-slate-700">Server-Signed JWT &amp; Session-Independent Verification</p>
              <p className="text-[10px] text-slate-500 mt-0.5">
                Tokens are signed server-side (HS256) and stored by SHA-256 hash in Firestore as the single source of truth. Links remain valid even after you close your browser or log out, track every visit, and can be disabled instantly at any time.
              </p>
            </div>
          </div>
        </div>

        {/* Modal Actions Footer */}
        <div className="p-4 sm:p-5 border-t border-slate-100 bg-slate-50 flex flex-col gap-2.5">
          {/* Primary Action: WhatsApp First */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleSendWhatsApp}
              disabled={!phoneValidation.isValid || actionsDisabled}
              className={`w-full py-3 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all active:scale-98 ${
                phoneValidation.isValid && !actionsDisabled
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer'
                  : 'bg-emerald-100 text-emerald-400 cursor-not-allowed'
              }`}
            >
              <MessageSquare size={16} />
              <span>Send via WhatsApp</span>
            </button>

            {/* Fallback Action: SMS */}
            <button
              type="button"
              onClick={handleSendSms}
              disabled={!phoneValidation.isValid || actionsDisabled}
              className={`w-full py-3 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 border transition-all active:scale-98 ${
                phoneValidation.isValid && !actionsDisabled
                  ? 'bg-white hover:bg-slate-50 border-slate-300 text-slate-800 cursor-pointer'
                  : 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              <Send size={15} />
              <span>Send via SMS Fallback</span>
            </button>
          </div>

          {/* Secondary Actions: Preview & Print Handover */}
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handlePrintHandover}
              disabled={actionsDisabled}
              className="px-3 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Print-friendly PDF if delivery fails or worker has no smartphone"
            >
              <Printer size={13} className="text-slate-500" />
              <span>Print Handover PDF</span>
            </button>

            <button
              type="button"
              onClick={handleOpenPreview}
              disabled={actionsDisabled}
              className="px-3 py-2 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Preview the scoped worker portal"
            >
              <ExternalLink size={13} />
              <span>
                {selectedScopes.length === 1 && selectedScopes[0] === 'PUNCH'
                  ? 'Launch Field Punch View'
                  : 'Preview Scoped Portal'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

