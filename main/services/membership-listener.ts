import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { app as electronApp } from 'electron';
import type Database from 'better-sqlite3';
import { getDatabase, isDatabaseMaintenanceActive } from '../db';
import { isDemoMode } from '../demo/runtime';
import { getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import {
  claimMemberReceipt,
  createMemberRedeemCode,
  enrollMember,
  membershipConfig,
  membershipEnabled,
  MembershipError,
  readMember,
  verifyLineIdToken,
  type MembershipConfig,
} from './membership';

type Dependencies = {
  database: () => Database.Database;
  offline: () => boolean;
  maintenance: () => boolean;
  verify: typeof verifyLineIdToken;
};
const defaults: Dependencies = {
  database: getDatabase,
  offline: isOfflineMode,
  maintenance: isDatabaseMaintenanceActive,
  verify: verifyLineIdToken,
};

export function createMembershipApp(
  config: MembershipConfig,
  staticDir: string,
  deps: Dependencies = defaults,
): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' https://static.line-scdn.net; style-src 'self'; connect-src 'self' https://*.line.me https://*.line-scdn.net; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'",
    });
    next();
  });

  // Only the isolated proxy reaches this listener; do not trust client-supplied IP headers.
  const verifyLimit = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  });
  app.use('/v1/membership', verifyLimit, express.json({ limit: '9kb', strict: true }));
  let verifications = 0;
  function handle(
    action: (
      db: ReturnType<Dependencies['database']>,
      identity: Awaited<ReturnType<typeof verifyLineIdToken>>,
      req: Request,
    ) => unknown,
  ) {
    return async (req: Request, res: Response) => {
      try {
        if (deps.offline() || deps.maintenance()) return res.status(503).json({ error: 'offline' });
        if (
          req.method === 'POST' &&
          req.get('origin') &&
          req.get('origin') !== config.publicOrigin
        ) {
          return res.status(403).json({ error: 'invalid_input' });
        }
        if (
          req.method === 'POST' &&
          (!req.is('application/json') ||
            !req.body ||
            typeof req.body !== 'object' ||
            Array.isArray(req.body))
        ) {
          return res.status(400).json({ error: 'invalid_input' });
        }
        const auth = /^Bearer ([\w.-]+)$/.exec(req.get('authorization') ?? '');
        if (!auth) return res.status(401).json({ error: 'invalid_line_token' });
        if (verifications >= 12) return res.status(429).json({ error: 'rate_limited' });
        verifications++;
        let identity: Awaited<ReturnType<typeof verifyLineIdToken>>;
        try {
          const signal = AbortSignal.any([
            AbortSignal.timeout(5000),
            ...(deps === defaults ? [getOfflineModeAbortSignal()] : []),
          ]);
          identity = await deps.verify(auth[1], config, signal);
        } finally {
          verifications--;
        }
        // Reget the handle after awaiting LINE; a restore may have replaced it.
        if (deps.offline() || deps.maintenance()) return res.status(503).json({ error: 'offline' });
        const db = deps.database();
        if (!membershipEnabled(db)) return res.status(503).json({ error: 'membership_disabled' });
        return res.json(action(db, identity, req));
      } catch (error) {
        if (error instanceof MembershipError)
          return res.status(error.status).json({ error: error.code });
        return res.status(500).json({ error: 'internal_error' });
      }
    };
  }

  app.get(
    '/v1/membership/me',
    handle((db, identity) => readMember(db, identity)),
  );
  app.post(
    '/v1/membership/enroll',
    handle((db, identity, req) => enrollMember(db, identity, req.body)),
  );
  app.post(
    '/v1/membership/claims',
    handle((db, identity, req) => claimMemberReceipt(db, identity, req.body.token)),
  );
  app.post(
    '/v1/membership/redeem-codes',
    handle((db, identity, req) => createMemberRedeemCode(db, identity, req.body.points)),
  );
  app.use('/v1', (_req, res) => res.status(404).json({ error: 'not_found' }));
  const publicFiles = new Set([
    '/',
    '/index.html',
    '/config.js',
    '/app.mjs',
    '/contract.mjs',
    '/styles.css',
  ]);
  const assets = express.static(staticDir, {
    etag: false,
    lastModified: false,
    cacheControl: false,
    index: 'index.html',
    dotfiles: 'deny',
    redirect: false,
  });
  app.use((req, res, next) => (publicFiles.has(req.path) ? assets(req, res, next) : next()));
  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((error: { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
    return res.status(status).json({ error: status === 500 ? 'internal_error' : 'invalid_input' });
  });
  return app;
}

let listener: Server | null = null;

export function startMembershipListener(): void {
  if (listener || isDemoMode()) return;
  const config = membershipConfig();
  if (!config) return;
  const port = Number(process.env.FLO_MEMBERSHIP_LOCAL_PORT || '3021');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [3001, 3002, 3003].includes(port)) {
    console.warn('[Membership] Invalid local listener port; membership API disabled');
    return;
  }
  const staticDir = path.resolve(
    process.env.FLO_MEMBERSHIP_WEB_DIR ||
      path.join(electronApp?.isPackaged ? process.resourcesPath : process.cwd(), 'membership-web'),
  );
  const server = createServer(
    {
      requestTimeout: 10_000,
      headersTimeout: 6_000,
      keepAliveTimeout: 5_000,
      maxHeaderSize: 8192,
    },
    createMembershipApp(config, staticDir),
  );
  listener = server;
  server.on('error', () => {
    if (listener === server) listener = null;
    console.warn('[Membership] Listener unavailable; POS still running');
  });
  server.listen(port, '127.0.0.1');
}

export function stopMembershipListener(): Promise<void> {
  const server = listener;
  listener = null;
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
