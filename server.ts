/// <reference path="./src/types/express.d.ts" />
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response, type NextFunction } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID ||
  process.env.VITE_FIREBASE_PROJECT_ID ||
  'workforcepro-saas';

/**
 * Server-side HMAC-SHA256 signing secret for Worker Magic Link JWTs.
 * Reads MAGIC_LINK_JWT_SECRET from environment variables in production.
 * In development, persists a cryptographically random 256-bit key in os.tmpdir()
 * (mode 0600) so dev server restarts do not invalidate active test magic links,
 * while ensuring no secret is ever hardcoded or stored in the repository.
 */
function resolveSigningSecret(): string {
  const envSecret = process.env.MAGIC_LINK_JWT_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!IS_PROD) {
    const devKeyFile = path.join(os.tmpdir(), 'wfpro-magic-link-dev-jwt.key');
    try {
      if (fs.existsSync(devKeyFile)) {
        const existing = fs.readFileSync(devKeyFile, 'utf8').trim();
        if (existing.length >= 32) return existing;
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(devKeyFile, generated, { encoding: 'utf8', mode: 0o600 });
      return generated;
    } catch {
      // Fall back to in-memory random secret if temp filesystem is unavailable
    }
  }
  return crypto.randomBytes(32).toString('hex');
}

const MAGIC_LINK_JWT_SECRET = resolveSigningSecret();

const JWT_ISSUER = 'workforce-magic-link';
const JWT_AUDIENCE = 'worker-portal';

type CanonicalMagicLinkScope =
  | 'PAYSLIP'
  | 'ATTENDANCE'
  | 'SCHEDULE'
  | 'PUNCH'
  | 'SALARY_RESTRUCTURE'
  | 'POSH_COMPLAINT';

const VALID_SCOPES = new Set<CanonicalMagicLinkScope>([
  'PAYSLIP',
  'ATTENDANCE',
  'SCHEDULE',
  'PUNCH',
  'SALARY_RESTRUCTURE',
  'POSH_COMPLAINT',
]);

function normalizeScope(raw: unknown): CanonicalMagicLinkScope | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '').toUpperCase();
  if (!cleaned) return null;
  switch (cleaned) {
    case 'PAYSLIP':
    case 'PAYSLIPS':
    case 'SALARY':
      return 'PAYSLIP';
    case 'ATTENDANCE':
    case 'ATTENDANCE_SUMMARY':
    case 'ATTENDANCE-LOGS':
    case 'LOGS':
      return 'ATTENDANCE';
    case 'SCHEDULE':
    case 'DUTY-SCHEDULE':
    case 'ROSTER':
    case 'SHIFT':
      return 'SCHEDULE';
    case 'PUNCH':
    case 'MOBILE-PUNCH':
    case 'CHECKIN':
      return 'PUNCH';
    case 'SALARY_RESTRUCTURE':
    case 'SALARY-RESTRUCTURE':
    case 'REVISION':
      return 'SALARY_RESTRUCTURE';
    case 'POSH_COMPLAINT':
    case 'POSH':
      return 'POSH_COMPLAINT';
    default:
      return null;
  }
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

interface MagicLinkJwtClaims {
  jti: string;
  sub: string;
  tid: string;
  scp: CanonicalMagicLinkScope[];
  iat: number;
  exp: number;
  iss: string;
  aud: string;
  v: number;
}

function signMagicLinkJwt(params: {
  tenantId: string;
  workerId: string;
  scopes: CanonicalMagicLinkScope[];
  ttlHours: number;
}): {
  token: string;
  tokenHash: string;
  claims: MagicLinkJwtClaims;
  issuedAt: string;
  expiresAt: string;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const clampedTtlHours = Math.max(1, Math.min(720, Math.round(params.ttlHours)));
  const expSec = nowSec + clampedTtlHours * 3600;

  const header = { alg: 'HS256', typ: 'JWT' };
  const claims: MagicLinkJwtClaims = {
    jti: crypto.randomBytes(16).toString('hex'),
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
  const signature = crypto
    .createHmac('sha256', MAGIC_LINK_JWT_SECRET)
    .update(signingInput, 'utf8')
    .digest();
  const encodedSignature = base64UrlEncode(signature);

  const token = `${signingInput}.${encodedSignature}`;
  const tokenHash = sha256Hex(token);

  return {
    token,
    tokenHash,
    claims,
    issuedAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

interface JwtVerificationResult {
  validSignature: boolean;
  tokenHash: string;
  claims?: MagicLinkJwtClaims;
  isExpired?: boolean;
  expiresAt?: string;
  errorCode?: 'INVALID_FORMAT' | 'INVALID_SIGNATURE' | 'INVALID_CLAIMS' | 'LEGACY_UNSIGNED_TOKEN';
  message?: string;
}

function verifyMagicLinkJwt(rawToken: string): JwtVerificationResult {
  const trimmed = rawToken.trim();
  const tokenHash = sha256Hex(trimmed);

  if (trimmed.startsWith('wft_')) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'LEGACY_UNSIGNED_TOKEN',
      message: 'This link uses an unsigned legacy token format. Ask your manager for a new one.',
    };
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_FORMAT',
      message: 'Invalid magic link token format.',
    };
  }

  const [encodedHeader, encodedPayload, encodedSig] = parts;

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8'));
  } catch {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_FORMAT',
      message: 'Malformed magic link token.',
    };
  }

  // Strictly enforce HS256 to prevent algorithm confusion / "none" attacks
  if (header.alg !== 'HS256' || header.typ !== 'JWT') {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Unsupported magic link token algorithm.',
    };
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', MAGIC_LINK_JWT_SECRET)
    .update(signingInput, 'utf8')
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = base64UrlDecode(encodedSig);
  } catch {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Invalid magic link token signature.',
    };
  }

  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Invalid or forged magic link token.',
    };
  }

  if (
    payload.iss !== JWT_ISSUER ||
    payload.aud !== JWT_AUDIENCE ||
    typeof payload.sub !== 'string' ||
    !payload.sub.trim() ||
    typeof payload.tid !== 'string' ||
    !payload.tid.trim() ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    return {
      validSignature: false,
      tokenHash,
      errorCode: 'INVALID_CLAIMS',
      message: 'Magic link token claims are invalid.',
    };
  }

  const rawScopes = Array.isArray(payload.scp) ? payload.scp : [];
  const normalizedScopes: CanonicalMagicLinkScope[] = [];
  for (const s of rawScopes) {
    const norm = normalizeScope(s);
    if (norm && VALID_SCOPES.has(norm) && !normalizedScopes.includes(norm)) {
      normalizedScopes.push(norm);
    }
  }

  const claims: MagicLinkJwtClaims = {
    jti: typeof payload.jti === 'string' ? payload.jti : '',
    sub: payload.sub,
    tid: payload.tid,
    scp: normalizedScopes,
    iat: payload.iat,
    exp: payload.exp,
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    v: typeof payload.v === 'number' ? payload.v : 1,
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const isExpired = nowSec > claims.exp;
  const expiresAt = new Date(claims.exp * 1000).toISOString();

  return {
    validSignature: true,
    tokenHash,
    claims,
    isExpired,
    expiresAt,
  };
}

// Cached Google Firebase Auth X.509 public certs for verifying manager Firebase ID tokens
let cachedFirebaseCerts: Record<string, string> | null = null;
let certsExpiresAtMs = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedFirebaseCerts && now < certsExpiresAtMs) {
    return cachedFirebaseCerts;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (!resp.ok) {
      throw new Error(`Failed to fetch Firebase public certificates (HTTP ${resp.status})`);
    }
    const certs = (await resp.json()) as Record<string, string>;
    const cacheControl = resp.headers.get('cache-control') || '';
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 3600;
    cachedFirebaseCerts = certs;
    certsExpiresAtMs = now + Math.max(60, maxAgeSec) * 1000;
    return certs;
  } catch (err) {
    clearTimeout(timeout);
    if (cachedFirebaseCerts) {
      return cachedFirebaseCerts;
    }
    throw err;
  }
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ valid: boolean; uid?: string; email?: string; reason?: string }> {
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'Malformed Firebase ID token' };
  }

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  } catch {
    return { valid: false, reason: 'Unreadable Firebase ID token' };
  }

  const kid = typeof header.kid === 'string' ? header.kid : '';
  if (header.alg !== 'RS256' || !kid) {
    return { valid: false, reason: 'Invalid Firebase token header' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
    typeof payload.sub !== 'string' ||
    !payload.sub.trim() ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    return { valid: false, reason: 'Firebase ID token expired or invalid audience' };
  }

  try {
    const certs = await getFirebasePublicCerts();
    const cert = certs[kid];
    if (!cert) {
      return { valid: false, reason: 'Unknown Firebase signing key' };
    }
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = base64UrlDecode(parts[2]);
    const isVerified = crypto.verify('RSA-SHA256', signingInput, cert, signature);
    if (!isVerified) {
      return { valid: false, reason: 'Invalid Firebase ID token signature' };
    }
    return {
      valid: true,
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
    };
  } catch {
    return { valid: false, reason: 'Unable to verify Firebase signing key' };
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  const apiRouter = express.Router();

  /**
   * Prefix-normalization middleware:
   * Collapses any redundant leading `/api` segment (e.g. `/api/api/magic-links/sign`)
   * so Express matches `/magic-links/sign` reliably regardless of proxy/rewrite prefixing.
   */
  apiRouter.use((req: Request, _res: Response, next: NextFunction) => {
    while (req.url === '/api' || req.url.startsWith('/api/') || req.url.startsWith('/api?')) {
      req.url = req.url.slice(4) || '/';
    }
    next();
  });

  // Health & route diagnostics endpoint
  apiRouter.get('/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      service: 'workforce-magic-link-server',
      runtime: IS_PROD ? 'express-production' : 'express-dev',
      prefixNormalized: true,
      routes: ['/api/health', '/api/magic-links/sign', '/api/magic-links/verify'],
    });
  });

  /**
   * POST /api/magic-links/sign
   * Server-side HS256 JWT minting for worker magic links.
   * Clients must never generate or sign tokens locally.
   */
  apiRouter.post('/magic-links/sign', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';
    const workerId = typeof body.workerId === 'string' ? body.workerId.trim() : '';
    const issuedBy = typeof body.issuedBy === 'string' ? body.issuedBy.trim() : '';
    const ttlHoursRaw = typeof body.ttlHours === 'number' ? body.ttlHours : Number(body.ttlHours || 72);
    const ttlHours = Number.isFinite(ttlHoursRaw) ? Math.max(1, Math.min(720, Math.round(ttlHoursRaw))) : 72;

    if (!tenantId || tenantId.length > 128) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_TENANT', message: 'Valid tenantId is required.' });
      return;
    }
    if (!workerId || workerId.length > 128) {
      res.status(400).json({ ok: false, errorCode: 'INVALID_WORKER', message: 'Valid workerId is required.' });
      return;
    }

    const rawScopes = Array.isArray(body.scopes)
      ? body.scopes
      : typeof body.scope === 'string'
      ? [body.scope]
      : [];
    const normalizedScopes: CanonicalMagicLinkScope[] = [];
    for (const s of rawScopes) {
      const norm = normalizeScope(s);
      if (norm && !normalizedScopes.includes(norm)) {
        normalizedScopes.push(norm);
      }
    }

    if (normalizedScopes.length === 0) {
      res.status(400).json({
        ok: false,
        errorCode: 'EMPTY_SCOPE',
        message: 'Select at least one valid scope (PAYSLIP, ATTENDANCE, SCHEDULE, or PUNCH).',
      });
      return;
    }

    // Authenticate caller: require verified Firebase ID token for non-demo tenants.
    // Built-in demo workspace (demo-tenant-id) requires same-origin custom client header + actor identity.
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const isDemoTenantRequest = tenantId === 'demo-tenant-id';
    const hasClientHeader = req.headers['x-requested-with'] === 'WorkForce-Client';

    if (bearerToken) {
      const verifiedUser = await verifyFirebaseIdToken(bearerToken);
      if (!verifiedUser.valid) {
        res.status(401).json({
          ok: false,
          errorCode: 'UNAUTHORIZED',
          message: verifiedUser.reason || 'Invalid authentication token.',
        });
        return;
      }
    } else if (!(isDemoTenantRequest && hasClientHeader && issuedBy.length > 0 && issuedBy.length <= 256)) {
      res.status(401).json({
        ok: false,
        errorCode: 'UNAUTHORIZED',
        message: 'Manager authentication is required to issue signed magic links.',
      });
      return;
    }

    const signed = signMagicLinkJwt({
      tenantId,
      workerId,
      scopes: normalizedScopes,
      ttlHours,
    });

    res.status(200).json({
      ok: true,
      token: signed.token,
      tokenHash: signed.tokenHash,
      algorithm: 'HS256',
      issuedAt: signed.issuedAt,
      expiresAt: signed.expiresAt,
      ttlHours,
      scopes: normalizedScopes,
      jti: signed.claims.jti,
    });
  });

  /**
   * POST /api/magic-links/verify
   * Session-independent server-side JWT signature verification.
   * Rejects forged or tampered tokens before Firestore lookup / portal rendering.
   */
  apiRouter.post('/magic-links/verify', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const token = typeof body.token === 'string' ? body.token.trim() : '';

    if (!token || token.length > 2048) {
      res.status(400).json({
        ok: false,
        validSignature: false,
        errorCode: 'MISSING_TOKEN',
        message: 'Invalid or missing magic link token.',
      });
      return;
    }

    const result = verifyMagicLinkJwt(token);
    if (!result.validSignature) {
      res.status(401).json({
        ok: false,
        validSignature: false,
        tokenHash: result.tokenHash,
        errorCode: result.errorCode || 'INVALID_SIGNATURE',
        message: result.message || 'Invalid or forged magic link token.',
      });
      return;
    }

    res.status(200).json({
      ok: true,
      validSignature: true,
      tokenHash: result.tokenHash,
      algorithm: 'HS256',
      claims: result.claims,
      isExpired: Boolean(result.isExpired),
      expiresAt: result.expiresAt,
    });
  });

  // Explicit JSON 404 for unmatched /api/* routes (prevents SPA HTML catch-all from masking API 404s)
  apiRouter.use((req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({
      ok: false,
      errorCode: 'NOT_FOUND',
      message: `API route not found: ${req.method} /api${req.path}`,
    });
  });

  app.use('/api', apiRouter);

  // Handle malformed JSON payloads cleanly with HTTP 400 JSON instead of HTML stack traces
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    const status =
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    if (req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(status === 400 ? 400 : 500).json({
        ok: false,
        errorCode: status === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR',
        message: status === 400 ? 'Malformed JSON request payload.' : 'Internal server error.',
      });
      return;
    }
    next(err);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ ok: false, errorCode: 'NOT_FOUND', message: 'API route not found.' });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (fs.existsSync(indexHtmlPath)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.sendFile(indexHtmlPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[WorkForce Server] Listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'dev'})`);
  });
}

startServer().catch((err) => {
  console.error('[WorkForce Server] Failed to start:', err);
  process.exit(1);
});
