import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getDatabase, isDatabaseMaintenanceActive } from '../db';
import { isDemoMode } from '../demo/runtime';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import {
  createMemberLinkCode,
  membershipConfig,
  membershipEnabled,
  MembershipError,
  verifyMemberRedeemCode,
} from '../services/membership';

export const membershipStaffRoutes = Router();

const limit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited' },
});

function ready(): boolean {
  return (
    Boolean(membershipConfig()) &&
    !isDatabaseMaintenanceActive() &&
    !isDemoMode() &&
    membershipEnabled(getDatabase())
  );
}

function action(res: Response, fn: () => unknown) {
  res.set('Cache-Control', 'no-store');
  try {
    if (!ready()) return res.status(503).json({ error: 'membership_disabled' });
    return res.json(fn());
  } catch (error) {
    if (error instanceof MembershipError)
      return res.status(error.status).json({ error: error.code });
    return res.status(500).json({ error: 'internal_error' });
  }
}

membershipStaffRoutes.get(
  '/status',
  requireAnyPermission('customers.edit', 'payments.take'),
  (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      return res.json({ enabled: ready() });
    } catch {
      return res.json({ enabled: false });
    }
  },
);

membershipStaffRoutes.post(
  '/link-codes',
  requirePermission('customers.edit'),
  limit,
  (req: Request, res: Response) =>
    action(res, () => createMemberLinkCode(getDatabase(), req.body?.customerId)),
);

membershipStaffRoutes.post(
  '/redeem-codes/verify',
  requirePermission('payments.take'),
  limit,
  (req: Request, res: Response) =>
    action(res, () => verifyMemberRedeemCode(getDatabase(), req.body?.code)),
);
