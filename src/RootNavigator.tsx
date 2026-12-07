// src/RootNavigator.tsx
import React, { useState, useEffect, useCallback } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { useToast } from './contexts/ToastContext';
import { Layout } from './components/Layout';
import { RoleProtectedRoute } from './components/RoleProtectedRoute';
import { LoginScreen } from './screens/LoginScreen';
import { RegisterScreen } from './screens/RegisterScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { WorkersScreen } from './screens/WorkersScreen';
import { AddWorkerScreen } from './screens/AddWorkerScreen';
import { AttendanceKioskScreen } from './screens/AttendanceKioskScreen';
import { AttendanceScreen } from './screens/AttendanceScreen';
import { FieldOperationsScreen } from './screens/FieldOperationsScreen';
import { DevToolsScreen } from './screens/DevToolsScreen';
import { PayrollScreen } from './screens/PayrollScreen';
import { DailyWageScreen } from './screens/DailyWageScreen';
import { TeamScreen } from './screens/TeamScreen';
import { ScreenName, Worker, KioskTerminal, OrgSettings } from './types/index';
import { dbService } from './services/db';
import {
  isFieldOperationsEnabled,
  isDevToolsAccessible,
  DEV_TOOLS_VISIBILITY_EVENT,
  ORG_SETTINGS_UPDATED_EVENT,
} from './utils/featureAccess';
import { SettingsScreen } from './screens/SettingsScreen';
import { WorkerHistoryScreen } from './screens/WorkerHistoryScreen';
import { WorkerSelfServiceScreen } from './screens/WorkerSelfServiceScreen';
import { SuperAdminDashboard } from './screens/SuperAdminDashboard';
import { ResellerDashboard } from './screens/ResellerDashboard';
import { ReportsScreen } from './screens/ReportsScreen';
import { BillingScreen } from './screens/BillingScreen';
import { IdCardsScreen } from './screens/IdCardsScreen';
import { InboxScreen } from './screens/inboxScreen';
import { FinanceDashboardScreen } from './screens/FinanceDashboardScreen';
import { RosterScreen } from './screens/RosterScreen';
import { CtcSimulatorScreen } from './screens/CtcSimulatorScreen';
import { GratuityScreen } from './screens/GratuityScreen';
import { AnnualBonusScreen } from './screens/AnnualBonusScreen';
import { PoshIccScreen } from './screens/PoshIccScreen';
import { useBackButton } from './hooks/useBackButton';

// LEGAL & SUPPORT SCREENS
import { TermsScreen } from './screens/TermsScreen';
import { PrivacyScreen } from './screens/PrivacyScreen';

// ENTITLEMENTS & GATING
import { useEntitlements } from './contexts/EntitlementContext';
import { GracePeriodBanner } from './components/GracePeriodBanner';
import { UpgradeRequiredView } from './components/UpgradeRequiredView';

// SCOPED MAGIC LINK PORTAL & GLOBAL ERROR BOUNDARY
import { WorkerMagicLinkPortalView } from './components/WorkerMagicLinkPortalView';
import { ErrorBoundary } from './components/ErrorBoundary';

// MIGRATION WIZARD
import { SetupWizardScreen } from './screens/SetupWizardScreen';
import { getMigrationProgress, isDemoTenant } from './services/migrationService';

// RBAC ROUTING HELPERS
import {
  getDefaultPathForRole,
  getDefaultScreenForRole,
  pathToScreen,
  screenToPath,
} from './services/rbacService';

/**
 * Extracts a worker magic link token and optional requested sub-route from any supported URL shape:
 * - Custom domain / SPA path: /w/:token or /w/:token/:section (e.g. /w/wft_xxx/payslip)
 * - Query param fallback:     ?w=:token&tab=:section or ?token=:token&route=:section
 * - Hash fallback:            #/w/:token or #/w/:token/:section
 */
function extractMagicLinkRoute(
  pathname: string,
  search: string,
  hash: string
): { isMagicRoute: boolean; token: string | null; requestedRoute: string | null } {
  const params = new URLSearchParams(search);
  const rawQueryRoute = (params.get('tab') || params.get('route') || params.get('scope') || '').trim();
  const queryRoute = rawQueryRoute || null;

  const qToken = params.get('w') || params.get('token');
  if (qToken && qToken.trim()) {
    return { isMagicRoute: true, token: qToken.trim(), requestedRoute: queryRoute };
  }

  const pathMatch = pathname.match(/^\/w\/([^/?#]+)(?:\/([^?#]+?))?\/?$/i);
  if (pathMatch && pathMatch[1]) {
    let decodedToken = pathMatch[1];
    try {
      decodedToken = decodeURIComponent(pathMatch[1]);
    } catch {}
    let decodedSubRoute: string | null = null;
    if (pathMatch[2]) {
      const firstSegment = pathMatch[2].split('/')[0]?.trim() || '';
      if (firstSegment) {
        try {
          decodedSubRoute = decodeURIComponent(firstSegment);
        } catch {
          decodedSubRoute = firstSegment;
        }
      }
    }
    return {
      isMagicRoute: true,
      token: decodedToken,
      requestedRoute: decodedSubRoute || queryRoute,
    };
  }

  // Handle truncated/empty /w or /w/ paths gracefully instead of falling through to Login
  if (/^\/w\/?$/i.test(pathname)) {
    return { isMagicRoute: true, token: '', requestedRoute: queryRoute };
  }

  const hashClean = hash.split('?')[0] || '';
  const hashQueryString = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '';
  const hashParams = new URLSearchParams(hashQueryString);
  const hashQueryRoute =
    (hashParams.get('tab') || hashParams.get('route') || hashParams.get('scope') || '').trim() || null;

  const hashMatch = hashClean.match(/#\/?w\/([^/?#]+)(?:\/([^?#]+?))?\/?$/i);
  if (hashMatch && hashMatch[1]) {
    let decodedToken = hashMatch[1];
    try {
      decodedToken = decodeURIComponent(hashMatch[1]);
    } catch {}
    let decodedSubRoute: string | null = null;
    if (hashMatch[2]) {
      const firstSegment = hashMatch[2].split('/')[0]?.trim() || '';
      if (firstSegment) {
        try {
          decodedSubRoute = decodeURIComponent(firstSegment);
        } catch {
          decodedSubRoute = firstSegment;
        }
      }
    }
    return {
      isMagicRoute: true,
      token: decodedToken,
      requestedRoute: decodedSubRoute || hashQueryRoute || queryRoute,
    };
  }

  return { isMagicRoute: false, token: null, requestedRoute: null };
}

const RootNavigatorInner: React.FC = () => {
  const { user, activeRole, tenantPlan, loading, logout, roleChangeEvent, clearRoleChangeEvent, profile } = useAuth();
  const { isEntitled } = useEntitlements();
  const { toast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [isRegistering, setIsRegistering] = useState(false);
  const [workerToEdit, setWorkerToEdit] = useState<Worker | undefined>(undefined);
  const [kioskBranchId, setKioskBranchId] = useState<string>('default');
  const [orgSettings, setOrgSettings] = useState<OrgSettings | null>(null);
  const [devToolsTick, setDevToolsTick] = useState(0);

  useEffect(() => {
    let active = true;
    const loadSettings = () => {
      if (!profile?.tenantId) {
        if (active) setOrgSettings(null);
        return;
      }
      dbService
        .getOrgSettings(profile.tenantId)
        .then((s) => {
          if (active && s) setOrgSettings(s);
        })
        .catch(() => {});
    };
    loadSettings();

    const onSettingsUpdated = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.settings) {
        setOrgSettings(detail.settings);
      } else {
        loadSettings();
      }
    };
    const onDevToolsChanged = () => setDevToolsTick((t) => t + 1);

    window.addEventListener(ORG_SETTINGS_UPDATED_EVENT, onSettingsUpdated);
    window.addEventListener(DEV_TOOLS_VISIBILITY_EVENT, onDevToolsChanged);
    return () => {
      active = false;
      window.removeEventListener(ORG_SETTINGS_UPDATED_EVENT, onSettingsUpdated);
      window.removeEventListener(DEV_TOOLS_VISIBILITY_EVENT, onDevToolsChanged);
    };
  }, [profile?.tenantId]);

  const fieldOpsAllowed = isFieldOperationsEnabled({ tenantPlan, orgSettings });
  const devToolsAllowed = React.useMemo(
    () => isDevToolsAccessible(activeRole),
    [activeRole, devToolsTick]
  );

  // Track which tenant we have already evaluated for migration-redirect,
  // so we only force the wizard on the first visit per tenant.
  const [migrationCheckedForTenant, setMigrationCheckedForTenant] = useState<string | null>(null);

  // Reactive Magic Link Route Detection: works on initial custom-domain load AND client-side navigation
  const magicRoute = React.useMemo(
    () => extractMagicLinkRoute(location.pathname, location.search, location.hash),
    [location.pathname, location.search, location.hash]
  );
  const magicToken = magicRoute.isMagicRoute ? magicRoute.token : null;
  const isMagicLinkRoute = magicRoute.isMagicRoute;

  const [kioskConfig, setKioskConfig] = useState<KioskTerminal | null>(() => {
    const saved = localStorage.getItem('kiosk_config');
    return saved ? JSON.parse(saved) : null;
  });

  const currentScreen: ScreenName = pathToScreen(location.pathname);

  const handleNavigate = useCallback(
    (screen: ScreenName) => {
      const targetPath = screenToPath(screen);
      if (location.pathname !== targetPath) {
        navigate(targetPath);
      }
    },
    [location.pathname, navigate]
  );

  // Surface mid-session role change / forced logout toast notifications
  useEffect(() => {
    if (!roleChangeEvent) return;
    if (roleChangeEvent.type === 'REVOKED') {
      toast.error(
        roleChangeEvent.reason || 'Your session has ended because your access was revoked.',
        'Session Terminated'
      );
    } else if (roleChangeEvent.type === 'DEMOTED') {
      toast.warning(
        roleChangeEvent.reason ||
          `Role updated to ${roleChangeEvent.toRole}. Permissions refreshed.`,
        'Permissions Updated'
      );
    } else {
      toast.info(
        roleChangeEvent.reason || 'Your workspace permissions have been refreshed.',
        'Role Updated'
      );
    }
    clearRoleChangeEvent();
  }, [roleChangeEvent, clearRoleChangeEvent, toast]);

  // Redirect payment callback (?order_id=...) to /billing when authenticated
  useEffect(() => {
    if (user && new URLSearchParams(location.search).has('order_id') && location.pathname !== '/billing') {
      navigate('/billing' + location.search, { replace: true });
    }
  }, [user, location.search, location.pathname, navigate]);

  // Redirect root '/' or '/login' to the user's canonical role home route once authenticated
  useEffect(() => {
    if (!user || loading) return;
    const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
    if (normalizedPath === '/' || normalizedPath === '/login' || normalizedPath === '/register') {
      navigate(getDefaultPathForRole(activeRole), { replace: true });
    }
  }, [user, loading, activeRole, location.pathname, navigate]);

  // ---------------------------------------------------------------
  // FIRST-LOGIN MIGRATION WIZARD REDIRECT
  // Only runs once per tenant session. If the tenant has never
  // opened the wizard (no migration doc exists), redirect them to
  // /setup-wizard. Subsequent visits are NOT forced — the persistent
  // banner in the Layout reminds them, and they can bypass freely.
  // ---------------------------------------------------------------
  useEffect(() => {
    if (magicToken || kioskConfig) return;
    if (!user || loading) return;
    if (activeRole !== 'TENANT_ADMIN') return;

    const tenantId = profile?.tenantId;

    // Demo / unauthenticated tenant sentinel → never redirect.
    if (isDemoTenant(tenantId)) {
      if (tenantId) setMigrationCheckedForTenant(tenantId);
      return;
    }

    if (!tenantId) return;
    if (migrationCheckedForTenant === tenantId) return;

    let cancelled = false;

    (async () => {
      try {
        const progress = await getMigrationProgress(tenantId);
        if (cancelled) return;

        const isWizardPath = location.pathname === '/setup-wizard';

        // Redirect only if the tenant has NEVER started the wizard.
        // (Existing/legacy tenants who already have data will have a doc,
        // or — if not — will simply see the dashboard once and the banner.)
        if (!progress && !isWizardPath) {
          navigate('/setup-wizard', { replace: true });
        }
      } catch (err) {
        console.error('Migration redirect check failed:', err);
      } finally {
        if (!cancelled) {
          setMigrationCheckedForTenant(tenantId);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    magicToken,
    kioskConfig,
    user,
    loading,
    activeRole,
    profile?.tenantId,
    location.pathname,
    navigate,
    migrationCheckedForTenant,
  ]);

  useBackButton(() => {
    if (kioskConfig) return true;
    if (!user) {
      if (isRegistering) {
        setIsRegistering(false);
        return true;
      }
      return false;
    }

    const defaultScreen = getDefaultScreenForRole(activeRole);
    if (currentScreen !== defaultScreen) {
      handleNavigate(defaultScreen);
      return true;
    }
    return false;
  });

  // Dedicated Scoped Worker Magic Link Portal (Custom Domain /w/:token, Universal Link, PWA)
  if (isMagicLinkRoute) {
    const handleExitMagicLink = () => {
      if (typeof window !== 'undefined' && window.location.hash) {
        window.history.replaceState({}, '', '/login');
      }
      navigate(user ? getDefaultPathForRole(activeRole) : '/login', { replace: true });
    };

    return (
      <ErrorBoundary
        resetKey={`${magicToken ?? 'empty-magic-token'}::${magicRoute.requestedRoute ?? ''}`}
        title="Link Inactive or Expired"
        description="Something went wrong while opening this magic link. Please tap Retry or contact your manager for a new link."
        onExitToLogin={handleExitMagicLink}
      >
        <WorkerMagicLinkPortalView
          token={magicToken || ''}
          requestedRoute={magicRoute.requestedRoute}
          onExitToLogin={handleExitMagicLink}
        />
      </ErrorBoundary>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-blue-600">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (kioskConfig) {
    return (
      <AttendanceKioskScreen
        branchId={kioskConfig.branchId}
        isDedicatedMode={true}
        tenantId={kioskConfig.tenantId}
        adminPin={kioskConfig.adminPin}
        onExit={() => {
          localStorage.removeItem('kiosk_config');
          setKioskConfig(null);
        }}
      />
    );
  }

  if (!user) {
    if (isRegistering || location.pathname === '/register') {
      return (
        <RegisterScreen
          onNavigateToLogin={() => {
            setIsRegistering(false);
            navigate('/login', { replace: true });
          }}
        />
      );
    }
    return (
      <LoginScreen
        onNavigateToRegister={() => {
          setIsRegistering(true);
          navigate('/register');
        }}
        onKioskLogin={(config) => {
          localStorage.setItem('kiosk_config', JSON.stringify(config));
          setKioskConfig(config);
        }}
      />
    );
  }

  const handleOpenKiosk = (branchId: string) => {
    setKioskBranchId(branchId);
    handleNavigate('ATTENDANCE_KIOSK');
  };

  const withShell = (node: React.ReactNode) => (
    <Layout currentScreen={currentScreen} onNavigate={handleNavigate} onLogout={logout}>
      <GracePeriodBanner onNavigateToBilling={() => handleNavigate('BILLING')} />
      {node}
    </Layout>
  );

  const defaultHomePath = getDefaultPathForRole(activeRole);

  return (
    <Routes>
      {/* Root / Auth redirect */}
      <Route path="/" element={<Navigate to={defaultHomePath} replace />} />
      <Route path="/login" element={<Navigate to={defaultHomePath} replace />} />
      <Route path="/register" element={<Navigate to={defaultHomePath} replace />} />

      {/* ================================================================
          MIGRATION WIZARD (Full-page, NOT wrapped in shell)
         ================================================================ */}
      <Route
        path="/setup-wizard"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            <SetupWizardScreen />
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          SUPER_ADMIN ROUTES: Tenants, Resellers, Revenue, System Settings
         ================================================================ */}
      <Route
        path="/admin"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN']}>
            <Navigate to="/admin/tenants" replace />
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/admin/tenants"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN']}>
            {withShell(<SuperAdminDashboard initialTab="ORGS" />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/admin/resellers"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN']}>
            {withShell(<SuperAdminDashboard initialTab="PARTNERS" />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/admin/revenue"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN']}>
            {withShell(<SuperAdminDashboard initialTab="PLANS" />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/admin/settings"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN']}>
            {withShell(<SuperAdminDashboard initialTab="SECURITY" />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          RESELLER ROUTES: Partner Dashboard, Client List, Commission Ledger
         ================================================================ */}
      <Route
        path="/reseller"
        element={
          <RoleProtectedRoute allowedRoles={['RESELLER']}>
            <Navigate to="/reseller/dashboard" replace />
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/reseller/dashboard"
        element={
          <RoleProtectedRoute allowedRoles={['RESELLER']}>
            {withShell(<ResellerDashboard initialTab="OVERVIEW" />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/reseller/clients"
        element={
          <RoleProtectedRoute allowedRoles={['RESELLER']}>
            {withShell(<ResellerDashboard initialTab="CLIENTS" />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/reseller/commissions"
        element={
          <RoleProtectedRoute allowedRoles={['RESELLER']}>
            {withShell(<ResellerDashboard initialTab="BILLING" />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          SHARED TENANT_ADMIN + MANAGER ROUTES (Managers are Branch-Scoped)
         ================================================================ */}
      <Route
        path="/dashboard"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'MANAGER']}>
            {withShell(<DashboardScreen onOpenKiosk={handleOpenKiosk} onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/attendance"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'MANAGER']}>
            {withShell(<AttendanceScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/field-ops"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'MANAGER']}>
            {fieldOpsAllowed ? (
              withShell(<FieldOperationsScreen onNavigate={handleNavigate} />)
            ) : (
              <Navigate to="/attendance" replace />
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/dev-tools"
        element={
          devToolsAllowed ? (
            withShell(<DevToolsScreen />)
          ) : (
            <Navigate to={defaultHomePath} replace />
          )
        }
      />
      <Route
        path="/reports"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'FINANCE', 'MANAGER']}>
            {withShell(<ReportsScreen />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          FINANCE VERIFICATION & LOCK ROUTE (TENANT_ADMIN + FINANCE)
         ================================================================ */}
      <Route
        path="/finance"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'FINANCE']}>
            {withShell(<FinanceDashboardScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          STRICT TENANT_ADMIN ONLY ROUTES (MANAGER / WORKER / RESELLER BLOCKED)
         ================================================================ */}
      <Route
        path="/inbox"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'MANAGER']}>
            {withShell(<InboxScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/workers"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(
              <WorkersScreen
                onAddWorker={() => {
                  setWorkerToEdit(undefined);
                  handleNavigate('ADD_WORKER');
                }}
                onEditWorker={(worker) => {
                  setWorkerToEdit(worker);
                  handleNavigate('ADD_WORKER');
                }}
                onNavigateToBilling={() => handleNavigate('BILLING')}
                onOpenFnfGratuity={(workerId) => {
                  if (typeof sessionStorage !== 'undefined') {
                    sessionStorage.setItem('gratuity_fnf_worker_id', workerId);
                  }
                  handleNavigate('GRATUITY');
                }}
              />
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/workers/add"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            <AddWorkerScreen
              initialData={workerToEdit}
              onBack={() => {
                setWorkerToEdit(undefined);
                handleNavigate('WORKERS');
              }}
              onSuccess={() => {
                setWorkerToEdit(undefined);
                handleNavigate('WORKERS');
              }}
              onNavigateToBilling={() => handleNavigate('BILLING')}
            />
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/kiosk"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {!isEntitled('KIOSK_MODE') ? (
              withShell(<UpgradeRequiredView featureKey="KIOSK_MODE" onNavigate={handleNavigate} />)
            ) : (
              <AttendanceKioskScreen
                isDedicatedMode={false}
                onExit={() => handleNavigate('DASHBOARD')}
                branchId={kioskBranchId}
              />
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/payroll"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'FINANCE']}>
            {withShell(
              isEntitled('ADVANCED_PAYROLL') ? (
                <PayrollScreen onNavigate={handleNavigate} />
              ) : (
                <UpgradeRequiredView featureKey="ADVANCED_PAYROLL" onNavigate={handleNavigate} />
              )
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/roster"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(
              isEntitled('REGULATE_PUNCH') ? (
                <RosterScreen />
              ) : (
                <UpgradeRequiredView featureKey="REGULATE_PUNCH" onNavigate={handleNavigate} />
              )
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/id-cards"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(
              isEntitled('DIGITAL_ID_CARDS') ? (
                <IdCardsScreen />
              ) : (
                <UpgradeRequiredView featureKey="DIGITAL_ID_CARDS" onNavigate={handleNavigate} />
              )
            )}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/ctc-simulator"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<CtcSimulatorScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/gratuity"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'FINANCE']}>
            {withShell(<GratuityScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/annual-bonus"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<AnnualBonusScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/posh-icc"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<PoshIccScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/daily-logs"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<DailyWageScreen />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/team"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<TeamScreen />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<SettingsScreen mode="PRIMARY" onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/settings/advanced-hr"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN']}>
            {withShell(<SettingsScreen mode="ADVANCED" onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/billing"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'SUPER_ADMIN']}>
            {withShell(<BillingScreen />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          WORKER SELF-SERVICE ROUTES
         ================================================================ */}
      <Route
        path="/worker-portal"
        element={
          <RoleProtectedRoute allowedRoles={['WORKER']}>
            {withShell(<WorkerSelfServiceScreen onNavigate={handleNavigate} />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/worker-history"
        element={
          <RoleProtectedRoute allowedRoles={['TENANT_ADMIN', 'MANAGER', 'WORKER']}>
            {withShell(<WorkerHistoryScreen />)}
          </RoleProtectedRoute>
        }
      />

      {/* ================================================================
          LEGAL ROUTES (Accessible to all signed-in roles)
         ================================================================ */}
      <Route
        path="/terms"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN', 'RESELLER', 'TENANT_ADMIN', 'FINANCE', 'MANAGER', 'WORKER']}>
            {withShell(<TermsScreen />)}
          </RoleProtectedRoute>
        }
      />
      <Route
        path="/privacy"
        element={
          <RoleProtectedRoute allowedRoles={['SUPER_ADMIN', 'RESELLER', 'TENANT_ADMIN', 'FINANCE', 'MANAGER', 'WORKER']}>
            {withShell(<PrivacyScreen />)}
          </RoleProtectedRoute>
        }
      />

      {/* Fallback for any unknown URL */}
      <Route path="*" element={<Navigate to={defaultHomePath} replace />} />
    </Routes>
  );
};

export const RootNavigator: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <ErrorBoundary
      resetKey={`${location.pathname}${location.search}`}
      title="Something Went Wrong"
      description="An unexpected error interrupted this screen. Tap Retry to reload the view."
      onExitToLogin={() => navigate('/login', { replace: true })}
    >
      <RootNavigatorInner />
    </ErrorBoundary>
  );
};