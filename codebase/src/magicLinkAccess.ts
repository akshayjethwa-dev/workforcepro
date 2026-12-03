import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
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

const JWT_ISSUER = "workforce-magic-link";
const JWT_AUDIENCE = "worker-portal";

/**
 * Server-side signing secret for HS256 Magic Link JWTs.
 * Reads MAGIC_LINK_JWT_SECRET from Cloud Functions environment/secrets,
 * with a cryptographically random ephemeral fallback in local/emulator runs.
 */
const MAGIC_LINK_JWT_SECRET =
  process.env.MAGIC_LINK_JWT_SECRET && process.env.MAGIC_LINK_JWT_SECRET.trim().length >= 16
    ? process.env.MAGIC_LINK_JWT_SECRET.trim()
    : randomBytes(32).toString("hex");

const ALLOWED_ORIGINS = new Set<string>([
  "https://workforcepro-saas.web.app",
  "https://app.workforcepro-saas.web.app",
  "https://workforcepro-saas.firebaseapp.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

export function isAllowedOrigin(origin?: string): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  // Allow Firebase Hosting preview channels for this project
  if (/^https:\/\/workforcepro-saas(--[a-z0-9-]+)?\.(web\.app|firebaseapp\.com)$/i.test(origin)) {
    return true;
  }
  // Allow AI Studio preview origins for dev/testing
  return /^https:\/\/[a-z0-9-]+\.(asia-east1|asia-southeast1)\.run\.app$/i.test(origin);
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLen), "base64");
}

function formatExpiryDateOnly(expiresAtIso: string): string {
  const expiry = new Date(expiresAtIso);
  if (Number.isNaN(expiry.getTime())) return expiresAtIso;
  const day = expiry.getDate();
  const month = expiry.toLocaleString("en-GB", { month: "short" });
  const year = expiry.getFullYear();
  return `${day} ${month} ${year}`;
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

function isJwtFormat(rawToken: string): boolean {
  const parts = rawToken.trim().split(".");
  return parts.length === 3 && parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p));
}

function resolveTokenHash(rawTokenOrHash: string): string {
  const trimmed = rawTokenOrHash.trim();
  if (trimmed.startsWith("wft_") || isJwtFormat(trimmed)) {
    return createHash("sha256").update(trimmed).digest("hex");
  }
  return trimmed;
}

export interface SignedJwtPayload {
  jti: string;
  sub: string;
  tid: string;
  scp: CanonicalScope[];
  iat: number;
  exp: number;
  iss: string;
  aud: string;
  v: number;
}

export function signServerMagicLinkJwt(params: {
  tenantId: string;
  workerId: string;
  scopes: CanonicalScope[];
  ttlHours: number;
}): {
  token: string;
  tokenHash: string;
  issuedAt: string;
  expiresAt: string;
  claims: SignedJwtPayload;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const clampedTtl = Math.max(1, Math.min(720, Math.round(params.ttlHours)));
  const expSec = nowSec + clampedTtl * 3600;

  const header = { alg: "HS256", typ: "JWT" };
  const claims: SignedJwtPayload = {
    jti: randomBytes(16).toString("hex"),
    sub: params.workerId,
    tid: params.tenantId,
    scp: params.scopes,
    iat: nowSec,
    exp: expSec,
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    v: 1,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac("sha256", MAGIC_LINK_JWT_SECRET)
    .update(signingInput, "utf8")
    .digest();
  const token = `${signingInput}.${base64UrlEncode(signature)}`;
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");

  return {
    token,
    tokenHash,
    issuedAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
    claims,
  };
}

export function verifyServerMagicLinkJwt(rawToken: string): {
  validSignature: boolean;
  tokenHash: string;
  claims?: SignedJwtPayload;
  errorCode?: string;
  message?: string;
} {
  const trimmed = rawToken.trim();
  const tokenHash = createHash("sha256").update(trimmed, "utf8").digest("hex");

  if (!isJwtFormat(trimmed)) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: "INVALID_SIGNATURE",
      message: "Invalid or forged magic link token.",
    };
  }

  const [encodedHeader, encodedPayload, encodedSig] = trimmed.split(".");
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader).toString("utf8"));
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8"));
  } catch {
    return {
      validSignature: false,
      tokenHash,
      errorCode: "INVALID_SIGNATURE",
      message: "Malformed magic link token.",
    };
  }

  if (header.alg !== "HS256" || header.typ !== "JWT") {
    return {
      validSignature: false,
      tokenHash,
      errorCode: "INVALID_SIGNATURE",
      message: "Unsupported magic link token algorithm.",
    };
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = createHmac("sha256", MAGIC_LINK_JWT_SECRET)
    .update(signingInput, "utf8")
    .digest();
  const providedSig = base64UrlDecode(encodedSig);

  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: "INVALID_SIGNATURE",
      message: "Invalid or forged magic link token.",
    };
  }

  if (
    payload.iss !== JWT_ISSUER ||
    payload.aud !== JWT_AUDIENCE ||
    typeof payload.sub !== "string" ||
    typeof payload.tid !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: "INVALID_SIGNATURE",
      message: "Magic link token claims are invalid.",
    };
  }

  return {
    validSignature: true,
    tokenHash,
    claims: payload as unknown as SignedJwtPayload,
  };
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

export interface ScopedVerificationOutcome {
  httpStatus: number;
  ok: boolean;
  errorCode?: string;
  message?: string;
  allowedScopes?: CanonicalScope[];
  requestedScope?: CanonicalScope | null;
  tokenMeta?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

export async function evaluateScopedMagicLinkAccess(
  rawToken: string,
  requestedRoute?: string | null,
): Promise<ScopedVerificationOutcome> {
  if (!rawToken || typeof rawToken !== "string" || rawToken.trim().length > 2048) {
    return {
      httpStatus: 400,
      ok: false,
      errorCode: "MISSING_TOKEN",
      message: "Invalid or missing magic link token.",
    };
  }

  // Verify server-side HS256 JWT signature before Firestore lookup
  const jwtCheck = verifyServerMagicLinkJwt(rawToken);
  if (!jwtCheck.validSignature) {
    return {
      httpStatus: 401,
      ok: false,
      errorCode: jwtCheck.errorCode || "INVALID_SIGNATURE",
      message: jwtCheck.message || "Invalid or forged magic link token.",
    };
  }

  const tokenHash = resolveTokenHash(rawToken);
  let docRef = firestore.collection("magicLinks").doc(tokenHash);
  let docSnap = await docRef.get();

  // Fallback query by tokenHash field if document ID differs
  if (!docSnap.exists) {
    const querySnap = await firestore
      .collection("magicLinks")
      .where("tokenHash", "==", tokenHash)
      .limit(1)
      .get();
    if (!querySnap.empty) {
      docSnap = querySnap.docs[0];
      docRef = docSnap.ref;
    }
  }

  if (!docSnap.exists) {
    return {
      httpStatus: 404,
      ok: false,
      errorCode: "NOT_FOUND",
      message: "Magic link not found or invalid.",
    };
  }

  const linkData = (docSnap.data() || {}) as Record<string, unknown>;

  // Validate revoked / revokedAt from Firestore (single source of truth)
  if (Boolean(linkData.revoked) || Boolean(linkData.revokedAt)) {
    return {
      httpStatus: 403,
      ok: false,
      errorCode: "REVOKED",
      message: "This link has been disabled.",
    };
  }

  // Validate expiresAt from Firestore (single source of truth)
  if (typeof linkData.expiresAt === "string") {
    const expiry = new Date(linkData.expiresAt);
    if (!Number.isNaN(expiry.getTime()) && Date.now() > expiry.getTime()) {
      return {
        httpStatus: 410,
        ok: false,
        errorCode: "EXPIRED",
        message: `This link expired on ${formatExpiryDateOnly(linkData.expiresAt)}. Ask your manager for a new one.`,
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

  // Update lastAccessedAt and atomically increment accessCount in Firestore
  const nowIso = new Date().toISOString();
  const prevCount = typeof linkData.accessCount === "number" ? linkData.accessCount : 0;
  try {
    await docRef.update({
      lastAccessedAt: nowIso,
      lastUsedAt: nowIso,
      accessCount: admin.firestore.FieldValue.increment(1),
      updatedAt: nowIso,
    });
  } catch {
    // Non-fatal if concurrent write fails; continue serving verified worker data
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
      lastAccessedAt: nowIso,
      accessCount: prevCount + 1,
    },
    data: scopedData,
  };
}

/**
 * Callable Cloud Function for server-side HS256 JWT magic link token issuance.
 * Requires authenticated manager session (`request.auth`).
 */
export const issueMagicLinkToken = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Manager authentication is required to issue magic links.");
  }

  const data = (request.data || {}) as {
    tenantId?: string;
    workerId?: string;
    scopes?: string[];
    scope?: string;
    ttlHours?: number;
  };

  const tenantId = typeof data.tenantId === "string" ? data.tenantId.trim() : "";
  const workerId = typeof data.workerId === "string" ? data.workerId.trim() : "";
  const ttlHours = typeof data.ttlHours === "number" && Number.isFinite(data.ttlHours) ? data.ttlHours : 72;

  if (!tenantId || !workerId) {
    throw new HttpsError("invalid-argument", "tenantId and workerId are required.");
  }

  const rawScopes = Array.isArray(data.scopes) ? data.scopes : data.scope ? [data.scope] : [];
  const normalizedScopes: CanonicalScope[] = [];
  for (const s of rawScopes) {
    const norm = normalizeServerScope(s);
    if (norm && !normalizedScopes.includes(norm)) {
      normalizedScopes.push(norm);
    }
  }
  if (normalizedScopes.length === 0) {
    throw new HttpsError("invalid-argument", "At least one valid scope is required.");
  }

  const signed = signServerMagicLinkJwt({
    tenantId,
    workerId,
    scopes: normalizedScopes,
    ttlHours,
  });

  return {
    ok: true,
    token: signed.token,
    tokenHash: signed.tokenHash,
    algorithm: "HS256",
    issuedAt: signed.issuedAt,
    expiresAt: signed.expiresAt,
    ttlHours: Math.max(1, Math.min(720, Math.round(ttlHours))),
    scopes: normalizedScopes,
  };
});

/**
 * Callable Cloud Function for session-independent JWT signature verification.
 */
export const verifyMagicLinkToken = onCall(async (request) => {
  const data = (request.data || {}) as { token?: string };
  const token = typeof data.token === "string" ? data.token.trim() : "";
  if (!token || token.length > 2048) {
    throw new HttpsError("invalid-argument", "Invalid or missing magic link token.");
  }

  const result = verifyServerMagicLinkJwt(token);
  if (!result.validSignature) {
    throw new HttpsError("permission-denied", result.message || "Invalid or forged magic link token.", {
      errorCode: result.errorCode || "INVALID_SIGNATURE",
    });
  }

  return {
    ok: true,
    validSignature: true,
    tokenHash: result.tokenHash,
    algorithm: "HS256",
    claims: result.claims,
  };
});

/**
 * HTTP endpoint enforcing server-signed JWT and scope-based access control for Worker Magic Links.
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
      message: "Unable to verify link. Please check your connection.",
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
    if (outcome.httpStatus === 401 || outcome.httpStatus === 403) {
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
