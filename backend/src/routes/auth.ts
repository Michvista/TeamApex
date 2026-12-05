import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { signToken, type Principal } from '../lib/auth.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { limiter } from '../lib/rateLimit.js';
import { body } from '../lib/validate.js';
import { requestOtp, verifyOtp } from '../services/otp.js';

export const authRouter = Router();

const otpLimiter = limiter('otp', 10 * 60 * 1000, env.OTP_IP_LIMIT);

authRouter.post('/otp/request', otpLimiter, async (req, res) => {
  const { phone } = body(req, z.object({ phone: z.string().min(7) }));
  res.json(await requestOtp(phone));
});

/**
 * Verify an OTP and receive a JWT for the requested identity.
 *  as=buddy:    Buddy token, or a short-lived "phone" token to call POST /buddies if not registered yet
 *  as=reporter: field reporter token (web tracker)
 *  as=staff:    INEC / CSO / coordinator / admin dashboard token
 */
authRouter.post('/otp/verify', otpLimiter, async (req, res) => {
  const { phone, code, as } = body(
    req,
    z.object({ phone: z.string().min(7), code: z.string().regex(/^\d{6}$/), as: z.enum(['buddy', 'reporter', 'staff']).default('buddy') }),
  );
  const phoneHash = await verifyOtp(phone, code);

  let principal: Principal;
  let registered = true;
  if (as === 'buddy') {
    const b = await prisma.buddy.findUnique({ where: { phoneHash } });
    if (b && b.active) principal = { kind: 'buddy', id: b.id, phoneHash };
    else {
      principal = { kind: 'phone', phoneHash };
      registered = false;
    }
  } else if (as === 'reporter') {
    const r = await prisma.fieldReporter.findUnique({ where: { phoneHash } });
    if (!r) throw notFound('This number is not registered as a field reporter');
    if (r.lockedAt) throw forbidden('Reporter account is locked. Ask your coordinator to reset your PIN.');
    principal = { kind: 'reporter', id: r.id, unitId: r.unitId, phoneHash };
  } else {
    const s = await prisma.staffUser.findUnique({ where: { phoneHash } });
    if (!s || !s.active) throw forbidden('This number has no dashboard access');
    principal = { kind: 'staff', id: s.id, role: s.role, phoneHash };
  }
  const token = signToken(principal, principal.kind === 'phone' ? '30m' : undefined);
  res.json({ token, kind: principal.kind, registered });
});

authRouter.get('/me', async (req, res) => {
  const p = req.principal;
  if (!p) throw unauthorized();
  switch (p.kind) {
    case 'buddy': {
      const b = await prisma.buddy.findUnique({ where: { id: p.id }, include: { ward: true, unit: true } });
      return res.json({ kind: p.kind, buddy: b && publicBuddy(b) });
    }
    case 'reporter': {
      const r = await prisma.fieldReporter.findUnique({ where: { id: p.id }, include: { unit: { include: { ward: true } } } });
      return res.json({ kind: p.kind, reporter: r && { id: r.id, name: r.name, role: r.role, verified: r.verified, unit: r.unit } });
    }
    case 'staff': {
      const s = await prisma.staffUser.findUnique({ where: { id: p.id } });
      return res.json({ kind: p.kind, staff: s && { id: s.id, name: s.name, role: s.role, organisation: s.organisation } });
    }
    default:
      return res.json({ kind: p.kind, registered: false });
  }
});

export function publicBuddy(b: {
  id: string;
  name: string;
  languagePref: string;
  literacyLevel: string;
  availability: string;
  pvcConfirmed: boolean;
  registeredAt: Date;
  ward?: { inecWardCode: string; name: string; lga: string; state: string } | null;
  unit?: { inecPuCode: string; name: string } | null;
}) {
  return {
    id: b.id,
    name: b.name,
    languagePref: b.languagePref,
    literacyLevel: b.literacyLevel,
    availability: b.availability,
    pvcConfirmed: b.pvcConfirmed,
    registeredAt: b.registeredAt,
    ward: b.ward ? { code: b.ward.inecWardCode, name: b.ward.name, lga: b.ward.lga, state: b.ward.state } : null,
    unit: b.unit ? { code: b.unit.inecPuCode, name: b.unit.name } : null,
  };
}
