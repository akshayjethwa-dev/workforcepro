import * as admin from "firebase-admin";
import express, { type NextFunction, type Request, type Response } from "express";
import { onRequest } from "firebase-functions/v2/https";
import {
  CanonicalScope,
  evaluateScopedMagicLinkAccess,
  isAllowedOrigin,
  normalizeServerScope,
  signServerMagicLinkJwt,
  verifyServerMagicLinkJwt,
} from "./magicLinkAccess";

if (!admin.apps.length) {
  admin.initializeApp();
}

export const CLOUD_FUNCTION_REGION = "asia-south1";
export const CLOUD_FUNCTION_ID = "app";

/**
 * Strips leading `/api` prefix segments (including accidental `/api/api/...`)
 * so routes match identically whether reached via:
 *  - Firebase Hosting rewrite (`/api/magic-links/sign`)
 *  - Direct Cloud Function URL with `/api` (`/app/api/magic-links/sign`)
 *  - Direct Cloud Function URL without `/api` (`/app/magic-links/sign`)
 */
export function normalizeApiPrefixMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  while (
    req.url === "/api" ||
    req.url.startsWith("/api/") ||
    req.url.startsWith("/api?")
  ) {
    req.url = req.url.slice(4) || "/";
  }
  next();
}

const expressApp = express();
expressApp.disable("x-powered-by");

// ────────────────────────────────────────────────────────────
// CORS: strict origin allowlist + credentials-safe
// ────────────────────────────────────────────────────────────
expressApp.use((req: Request, res: Response, next: NextFunction) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  const allowed = isAllowedOrigin(origin);

  // Always vary on Origin so intermediary caches don't serve the wrong allow-origin
  res.setHeader("Vary", "Origin");

  if (allowed && origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    // Required whenever the browser sends `credentials: 'include'` (cookies / auth)
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }

  // Reflect the browser's requested headers on preflight (robust vs. hardcoding).
  // This prevents "Failed to fetch" when the client sends headers like
  // `Accept`, `X-Firebase-AppCheck`, `X-Requested-With`, etc.
  const requestedHeaders = req.headers["access-control-request-headers"];
  if (typeof requestedHeaders === "string" && requestedHeaders.length > 0) {
    res.setHeader("Access-Control-Allow-Headers", requestedHeaders);
  } else {
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Requested-With, Accept",
    );
  }

  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "86400"); // cache preflight for 24h
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  next();
});
// ────────────────────────────────────────────────────────────

expressApp.use(express.json({ limit: "64kb" }));

// Strip /api prefix passed through by Firebase Hosting rewrites before route matching
expressApp.use(normalizeApiPrefixMiddleware);

/**
 * GET /api/health (and /health)
 */
expressApp.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    ok: true,
    service: "workforce-magic-link-api",
    runtime: "cloud-functions-v2",
    functionId: CLOUD_FUNCTION_ID,
    region: CLOUD_FUNCTION_REGION,
    prefixNormalized: true,
    routes: [
      "/api/health",
      "/api/magic-links/sign",
      "/api/magic-links/verify",
      "/api/magic-links/scoped",
    ],
  });
});

/**
 * POST /api/magic-links/sign (and /magic-links/sign)
 */
expressApp.post("/magic-links/sign", async (req: Request, res: Response) => {
  const body =
    req.body && typeof req.body === "object"
      ? (req.body as Record<string, unknown>)
      : {};
  const tenantId = typeof body.tenantId === "string" ? body.tenantId.trim() : "";
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  const issuedBy = typeof body.issuedBy === "string" ? body.issuedBy.trim() : "";
  const ttlHoursRaw =
    typeof body.ttlHours === "number" ? body.ttlHours : Number(body.ttlHours || 72);
  const ttlHours = Number.isFinite(ttlHoursRaw)
    ? Math.max(1, Math.min(720, Math.round(ttlHoursRaw)))
    : 72;

  if (!tenantId || tenantId.length > 128) {
    res.status(400).json({
      ok: false,
      errorCode: "INVALID_TENANT",
      message: "Valid tenantId is required.",
    });
    return;
  }
  if (!workerId || workerId.length > 128) {
    res.status(400).json({
      ok: false,
      errorCode: "INVALID_WORKER",
      message: "Valid workerId is required.",
    });
    return;
  }

  const rawScopes = Array.isArray(body.scopes)
    ? body.scopes
    : typeof body.scope === "string"
      ? [body.scope]
      : [];
  const normalizedScopes: CanonicalScope[] = [];
  for (const s of rawScopes) {
    const norm = normalizeServerScope(s);
    if (norm && !normalizedScopes.includes(norm)) {
      normalizedScopes.push(norm);
    }
  }

  if (normalizedScopes.length === 0) {
    res.status(400).json({
      ok: false,
      errorCode: "EMPTY_SCOPE",
      message: "Select at least one valid scope (PAYSLIP, ATTENDANCE, SCHEDULE, or PUNCH).",
    });
    return;
  }

  const authHeader =
    typeof req.headers.authorization === "string" ? req.headers.authorization : "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const isDemoTenantRequest = tenantId === "demo-tenant-id";
  const hasClientHeader = req.headers["x-requested-with"] === "WorkForce-Client";

  if (bearerToken) {
    try {
      await admin.auth().verifyIdToken(bearerToken);
    } catch {
      res.status(401).json({
        ok: false,
        errorCode: "UNAUTHORIZED",
        message: "Invalid or expired Firebase authentication token.",
      });
      return;
    }
  } else if (
    !(isDemoTenantRequest && hasClientHeader && issuedBy.length > 0 && issuedBy.length <= 256)
  ) {
    res.status(401).json({
      ok: false,
      errorCode: "UNAUTHORIZED",
      message: "Manager authentication is required to issue signed magic links.",
    });
    return;
  }

  const signed = signServerMagicLinkJwt({
    tenantId,
    workerId,
    scopes: normalizedScopes,
    ttlHours,
  });

  res.status(200).json({
    ok: true,
    token: signed.token,
    tokenHash: signed.tokenHash,
    algorithm: "HS256",
    issuedAt: signed.issuedAt,
    expiresAt: signed.expiresAt,
    ttlHours,
    scopes: normalizedScopes,
    jti: signed.claims.jti,
  });
});

/**
 * POST /api/magic-links/verify (and /magic-links/verify)
 */
expressApp.post("/magic-links/verify", (req: Request, res: Response) => {
  const body =
    req.body && typeof req.body === "object"
      ? (req.body as Record<string, unknown>)
      : {};
  const token = typeof body.token === "string" ? body.token.trim() : "";

  if (!token || token.length > 2048) {
    res.status(400).json({
      ok: false,
      validSignature: false,
      errorCode: "MISSING_TOKEN",
      message: "Invalid or missing magic link token.",
    });
    return;
  }

  const result = verifyServerMagicLinkJwt(token);
  if (!result.validSignature || !result.claims) {
    res.status(401).json({
      ok: false,
      validSignature: false,
      tokenHash: result.tokenHash,
      errorCode: result.errorCode || "INVALID_SIGNATURE",
      message: result.message || "Invalid or forged magic link token.",
    });
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const isExpired = nowSec > result.claims.exp;
  const expiresAt = new Date(result.claims.exp * 1000).toISOString();

  res.status(200).json({
    ok: true,
    validSignature: true,
    tokenHash: result.tokenHash,
    algorithm: "HS256",
    claims: result.claims,
    isExpired,
    expiresAt,
  });
});

/**
 * GET/POST /api/magic-links/scoped (and /magic-links/scoped/:token/:scope?)
 */
async function handleScopedRequest(req: Request, res: Response): Promise<void> {
  const bodyObj =
    req.body && typeof req.body === "object"
      ? (req.body as Record<string, unknown>)
      : {};
  const token =
    (typeof req.params.token === "string" ? req.params.token : "") ||
    (typeof req.query.token === "string" ? req.query.token : "") ||
    (typeof bodyObj.token === "string" ? bodyObj.token : "");
  const requestedRoute =
    (typeof req.params.scope === "string" ? req.params.scope : "") ||
    (typeof req.query.route === "string" ? req.query.route : "") ||
    (typeof req.query.scope === "string" ? req.query.scope : "") ||
    (typeof bodyObj.route === "string" ? bodyObj.route : "") ||
    (typeof bodyObj.scope === "string" ? bodyObj.scope : "") ||
    null;

  try {
    const outcome = await evaluateScopedMagicLinkAccess(token, requestedRoute);
    res.status(outcome.httpStatus).json(outcome);
  } catch (err) {
    console.error("[apiApp:/magic-links/scoped] Unhandled error:", err);
    res.status(500).json({
      httpStatus: 500,
      ok: false,
      errorCode: "INTERNAL_ERROR",
      message: "Unable to verify link. Please check your connection.",
    });
  }
}

expressApp.all("/magic-links/scoped", handleScopedRequest);
expressApp.all("/magic-links/scoped/:token", handleScopedRequest);
expressApp.all("/magic-links/scoped/:token/:scope", handleScopedRequest);

// Structured JSON 404 handler for unmatched API routes
expressApp.use((req: Request, res: Response) => {
  res.status(404).json({
    ok: false,
    errorCode: "NOT_FOUND",
    message: `API route not found: ${req.method} ${req.path}`,
  });
});

// Malformed JSON / Express error handler
expressApp.use(
  (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status === 400) {
      res.status(400).json({
        ok: false,
        errorCode: "INVALID_JSON",
        message: "Malformed JSON request payload.",
      });
      return;
    }
    console.error("[apiApp] Unhandled Express error:", err);
    res.status(500).json({
      ok: false,
      errorCode: "INTERNAL_ERROR",
      message: "Internal server error.",
    });
  },
);

/**
 * Firebase Functions v2 HTTP entrypoint matching firebase.json rewrite:
 *   { "source": "/api/**", "function": { "functionId": "app", "region": "asia-south1" } }
 */
export const app = onRequest(
  {
    region: CLOUD_FUNCTION_REGION,
    maxInstances: 10,
    // IMPORTANT: `onRequest` v2 is public by default in fresh projects, but some
    // org policies force it private. If you keep seeing ERR_FAILED after
    // deploying this file, run the IAM command in step 5 below.
  },
  expressApp,
);

export { expressApp };