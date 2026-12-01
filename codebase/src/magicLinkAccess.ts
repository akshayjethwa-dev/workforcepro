import { createHash } from "crypto";
import * as admin from "firebase-admin";
import { HttpsError, onCall, onRequest } from "firebase-functions/v2/https";

if (!admin.apps.length) {
  admin.initializeApp();
}

const firestore = admin.firestore();

export type CanonicalScope =
  | "PAYSLIP"
  | "ATTENDANCE"
  | "SCHEDULE"
  | "PUNCH"
  | "SALARY_RESTRUCTURE"
  | "POSH_COMPLAINT";

const ALLOWED_ORIGINS = new Set<string>([
  "https://workforcepro-saas.web.app",
  "https://app.workforcepro-saas.web.app",
  "https://workforcepro-saas.firebaseapp.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

function isAllowedOrigin(origin?: string): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  // Allow AI Studio preview origins for dev/testing
  return /^https:\/\/[a-z0-9-]+\.asia-east1\.run\.app$/i.test(origin);
}

/**
 * Normalizes a single scope or URL route segment to a canonical MagicLink scope.
 */
export function normalizeServerScope(raw?: unknown): CanonicalScope | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, "").toUpperCase();
  if (!cleaned) return null;

  switch (cleaned) {
    case "PAYSLIP":
    case "PAYSLIPS":
    case "SALARY":
      return "PAYSLIP";
    case "ATTENDANCE":
    case "ATTENDANCE_SUMMARY":
    case "LOGS":
      return "ATTENDANCE";
    case "SCHEDULE":
    case "ROSTER":
    case "SHIFT":
      return "SCHEDULE";
    case "PUNCH":
    case "MOBILE-PUNCH":
    case "CHECKIN":
      return "PUNCH";
    case "SALARY_RESTRUCTURE":
    case "REVISION":
      return "SALARY_RESTRUCTURE";
    case "POSH_COMPLAINT":
    case "POSH":
      return "POSH_COMPLAINT";
    default:
      return null;
  }
}

/**
 * Extracts authoritative scope array from a Firestore MagicLink document.
 * Preserves an explicit empty `scopes: []` array without falling back to legacy `scope`.
 */
export function extractDocumentScopes(data: Record<string, unknown>): CanonicalScope[] {
  if (Array.isArray(data.scopes)) {
    const out: CanonicalScope[] = [];
    for (const item of data.scopes) {
      const norm = normalizeServerScope(item);
      if (norm && !out.includes(norm)) {
        out.push(norm);
      }
    }
    return out;
  }

  if (Array.isArray(data.scope)) {
    const out: CanonicalScope[] = [];
    for (const item of data.scope) {
      const norm = normalizeServerScope(item);
      if (norm && !out.includes(norm)) {
        out.push(norm);
      }
    }
    return out;
  }

  const single = normalizeServerScope(data.scope);
  return single ? [single] : [];
}

function resolveTokenHash(rawTokenOrHash: string): string {
  const trimmed = rawTokenOrHash.trim();
  if (trimmed.startsWith("wft_")) {
    return createHash("sha256").update(trimmed).digest("hex");
  }
  return trimmed;
}

async function logScopeDenial(params: {
  tenantId: string;
  workerId: string;
  tokenHash: string;
  requestedScope: string;
  allowedScopes: CanonicalScope[];
}): Promise<void> {
  try {
    await firestore.collection("audit_logs").add({
      id: `audit-scope-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tenantId: params.tenantId || "unknown",
      userId: params.workerId || "worker-magic-link",
      userEmail: `worker-${params.workerId || "unknown"}@magiclink.wfpro`,
      userRole: "WORKER",
      action: "MAGIC_LINK_SCOPE_FORBIDDEN",
      resource: `magicLinks/${params.tokenHash}/${params.requestedScope}`,
      status: "DENIED",
      details: {
        requestedScope: params.requestedScope,
        allowedScopes: params.allowedScopes,
        httpStatus: 403,
      },
      timestamp: new Date().toISOString(),
    });
  } catch {
    // Do not block 403 enforcement response if audit log write fails
  }
}

interface ScopedVerificationOutcome {
  httpStatus: number;
  ok: boolean;
  errorCode?: string;
  message?: string;
  allowedScopes?: CanonicalScope[];
  requestedScope?: CanonicalScope | null;
  tokenMeta?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

async function evaluateScopedMagicLinkAccess(
  rawToken: string,
  requestedRoute?: string | null,
): Promise<ScopedVerificationOutcome> {
  if (!rawToken || typeof rawToken !== "string" || rawToken.trim().length > 256) {
    return {
      httpStatus: 400,
      ok: false,
      errorCode: "MISSING_TOKEN",
      message: "Invalid or missing magic link token.",
    };
  }

  const tokenHash = resolveTokenHash(rawToken);
  const docSnap = await firestore.collection("magicLinks").doc(tokenHash).get();

  if (!docSnap.exists) {
    return {
      httpStatus: 404,
      ok: false,
      errorCode: "NOT_FOUND",
      message: "Magic link not found or invalid.",
    };
  }

  const linkData = (docSnap.data() || {}) as Record<string, unknown>;

  if (Boolean(linkData.revoked)) {
    return {
      httpStatus: 403,
      ok: false,
      errorCode: "REVOKED",
      message: `This link has been revoked (${String(linkData.revocationReason || "access revoked by manager")}).`,
    };
  }

  if (typeof linkData.expiresAt === "string") {
    const expiry = new Date(linkData.expiresAt);
    if (!Number.isNaN(expiry.getTime()) && Date.now() > expiry.getTime()) {
      return {
        httpStatus: 410,
        ok: false,
        errorCode: "EXPIRED",
        message: "This magic link has expired. Please ask your manager for a new one.",
      };
    }
  }

  const allowedScopes = extractDocumentScopes(linkData);

  // Edge Case: Empty scope array -> 403 Forbidden
  if (allowedScopes.length === 0) {
    await logScopeDenial({
      tenantId: String(linkData.tenantId || ""),
      workerId: String(linkData.workerId || ""),
      tokenHash,
      requestedScope: String(requestedRoute || "ROOT"),
      allowedScopes,
    });
    return {
      httpStatus: 403,
      ok: false,
      errorCode: "EMPTY_SCOPE",
      allowedScopes: [],
      message: "This link has no permissions. Please contact your manager.",
    };
  }

  // Route-level enforcement: return 403 Forbidden if requested route is not in allowedScopes
  let normalizedRoute: CanonicalScope | null = null;
  if (requestedRoute && requestedRoute.trim()) {
    normalizedRoute = normalizeServerScope(requestedRoute);
    if (!normalizedRoute || !allowedScopes.includes(normalizedRoute)) {
      await logScopeDenial({
        tenantId: String(linkData.tenantId || ""),
        workerId: String(linkData.workerId || ""),
        tokenHash,
        requestedScope: normalizedRoute || requestedRoute.trim().toUpperCase(),
        allowedScopes,
      });
      return {
        httpStatus: 403,
        ok: false,
        errorCode: "FORBIDDEN_SCOPE",
        allowedScopes,
        requestedScope: normalizedRoute,
        message: `403 Forbidden: This magic link does not permit access to ${normalizedRoute || requestedRoute}.`,
      };
    }
  }

  const tenantId = String(linkData.tenantId || "");
  const workerId = String(linkData.workerId || "");
  const now = new Date();
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const todayIso = `${currentMonth}-${String(now.getUTCDate()).padStart(2, "0")}`;
  const targetMonth =
    typeof linkData.targetMonth === "string" && linkData.targetMonth
      ? linkData.targetMonth
      : currentMonth;

  const scopedData: Record<string, unknown> = {};

  // Strictly only fetch data for authorized scopes (prevents over-fetching sensitive salary data)
  const effectiveScopesToLoad = normalizedRoute ? [normalizedRoute] : allowedScopes;

  if (effectiveScopesToLoad.includes("PAYSLIP") && tenantId && workerId) {
    const payrollRecordsSnap = await firestore
      .collection("payroll_records")
      .where("tenantId", "==", tenantId)
      .where("workerId", "==", workerId)
      .get();

    const extractPeriodKey = (docData: Record<string, unknown>): string => {
      const period = String(docData.payPeriod || docData.month || docData.periodEnd || "");
      const updatedAt = String(docData.updatedAt || docData.paidAt || "");
      return `${period}|${updatedAt}`;
    };

    const records = payrollRecordsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
      .sort((a, b) => extractPeriodKey(b).localeCompare(extractPeriodKey(a)));

    scopedData.payroll = records.length > 0 ? records[0] : null;
  }

  if (effectiveScopesToLoad.includes("ATTENDANCE") && tenantId && workerId) {
    const attSnap = await firestore
      .collection("attendance")
      .where("tenantId", "==", tenantId)
      .where("workerId", "==", workerId)
      .get();
    scopedData.attendance = attSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((rec: Record<string, unknown>) =>
        typeof rec.date === "string" && rec.date.startsWith(currentMonth)
      );
  }

  if (effectiveScopesToLoad.includes("SCHEDULE") && tenantId && workerId) {
    const shiftsSnap = await firestore
      .collection("shifts")
      .where("tenantId", "==", tenantId)
      .where("workerId", "==", workerId)
      .get();
    scopedData.shifts = shiftsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((rec: Record<string, unknown>) =>
        typeof rec.date === "string" && rec.date >= todayIso
      )
      .sort((a: Record<string, unknown>, b: Record<string, unknown>) =>
        String(a.date || "").localeCompare(String(b.date || ""))
      );
  }

  return {
    httpStatus: 200,
    ok: true,
    allowedScopes,
    requestedScope: normalizedRoute,
    tokenMeta: {
      tokenHash,
      tenantId,
      workerId,
      workerName: linkData.workerName || "Worker",
      scopes: allowedScopes,
      targetMonth,
      shiftId: linkData.shiftId,
      expiresAt: linkData.expiresAt,
      ttlHours: linkData.ttlHours,
    },
    data: scopedData,
  };
}

/**
 * HTTP endpoint enforcing scope-based access control for Worker Magic Links.
 * Supports GET/POST with query params `token` & `route` (or path `/:token/:route`).
 * Returns HTTP 403 Forbidden whenever the requested section is not in the Firestore `scopes` array.
 */
export const magicLinkScopedApi = onRequest(async (req, res) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (isAllowedOrigin(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  const pathParts = (req.path || "").split("/").filter(Boolean);
  const tokenFromQuery = typeof req.query.token === "string" ? req.query.token : "";
  const routeFromQuery =
    typeof req.query.route === "string"
      ? req.query.route
      : typeof req.query.scope === "string"
      ? req.query.scope
      : "";
  const bodyObj =
    req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

  const token =
    tokenFromQuery ||
    (typeof bodyObj.token === "string" ? bodyObj.token : "") ||
    pathParts[0] ||
    "";
  const requestedRoute =
    routeFromQuery ||
    (typeof bodyObj.route === "string" ? bodyObj.route : "") ||
    (typeof bodyObj.scope === "string" ? bodyObj.scope : "") ||
    pathParts[1] ||
    null;

  try {
    const outcome = await evaluateScopedMagicLinkAccess(token, requestedRoute);
    res.status(outcome.httpStatus).json(outcome);
  } catch (err) {
    console.error("[magicLinkScopedApi] Unhandled error:", err);
    res.status(500).json({
      httpStatus: 500,
      ok: false,
      errorCode: "INTERNAL_ERROR",
      message: "Unable to verify magic link permissions.",
    });
  }
});

/**
 * Callable Cloud Function for scope-enforced magic link access verification.
 * Throws HttpsError('permission-denied') (HTTP 403) if the requested route is forbidden.
 */
export const verifyMagicLinkScopeAccess = onCall(async (request) => {
  const data = (request.data || {}) as { token?: string; requestedScope?: string };
  const outcome = await evaluateScopedMagicLinkAccess(
    typeof data.token === "string" ? data.token : "",
    typeof data.requestedScope === "string" ? data.requestedScope : null,
  );

  if (!outcome.ok) {
    if (outcome.httpStatus === 403) {
      throw new HttpsError("permission-denied", outcome.message || "403 Forbidden", outcome);
    }
    if (outcome.httpStatus === 404) {
      throw new HttpsError("not-found", outcome.message || "Magic link not found.", outcome);
    }
    if (outcome.httpStatus === 410) {
      throw new HttpsError("failed-precondition", outcome.message || "Magic link expired.", outcome);
    }
    throw new HttpsError("invalid-argument", outcome.message || "Invalid request.", outcome);
  }

  return outcome;
});
