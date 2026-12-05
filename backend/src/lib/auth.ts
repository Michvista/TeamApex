import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { forbidden, unauthorized } from './errors.js';
import { prisma } from './prisma.js';
import { redis } from './redis.js';

export type StaffRoleName = 'admin' | 'inec' | 'cso' | 'coordinator';

export type Principal =
  /** Verified phone with no account yet: may only register */
  | { kind: 'phone'; phoneHash: string }
  | { kind: 'buddy'; id: string; phoneHash: string }
  | { kind: 'reporter'; id: string; unitId: string; phoneHash: string }
  | { kind: 'staff'; id: string; role: StaffRoleName; phoneHash: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}

export function signToken(p: Principal, ttl?: string): string {
  const expiresIn = (ttl ?? (p.kind === 'staff' ? env.STAFF_JWT_TTL : env.JWT_TTL)) as jwt.SignOptions['expiresIn'];
  return jwt.sign(p, env.JWT_SECRET, { algorithm: 'HS256', expiresIn });
}

export function verifyToken(token: string): Principal {
  const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as Principal & { iat?: number; exp?: number };
  const { iat: _i, exp: _e, ...p } = decoded;
  return p as Principal;
}

/** Populates req.principal when a valid bearer token is present. Never throws. */
export function attachPrincipal(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) {
    try {
      req.principal = verifyToken(h.slice(7));
    } catch {
      /* invalid token => anonymous */
    }
  }
  next();
}

type Kind = Principal['kind'];

export function requireKind(...kinds: Kind[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.principal) return next(unauthorized());
    if (!kinds.includes(req.principal.kind)) return next(forbidden());
    next();
  };
}

const STAFF_CACHE_SECONDS = 60;
const staffKey = (id: string) => `staff:${id}`;

/**
 * The CURRENT role of an active staff user (null if deactivated or deleted).
 * Cached for 60s, so deactivation or a role change takes effect within a minute
 * even though the JWT is still valid.
 */
export async function currentStaffRole(id: string): Promise<StaffRoleName | null> {
  const cached = await redis.get(staffKey(id));
  if (cached) return cached === '-' ? null : (cached as StaffRoleName);
  const s = await prisma.staffUser.findUnique({ where: { id }, select: { active: true, role: true } });
  const role = s?.active ? s.role : null;
  await redis.set(staffKey(id), role ?? '-', 'EX', STAFF_CACHE_SECONDS);
  return role;
}

export const forgetStaff = (id: string) => redis.del(staffKey(id));

export function requireStaff(...roles: StaffRoleName[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const p = req.principal;
    if (!p) return next(unauthorized());
    if (p.kind !== 'staff') return next(forbidden());
    try {
      const role = await currentStaffRole(p.id);
      if (!role) return next(unauthorized('Access revoked'));
      p.role = role; // the database, not the token, decides the role
      if (roles.length && !roles.includes(role) && role !== 'admin') return next(forbidden());
      next();
    } catch (e) {
      next(e);
    }
  };
}

export function principalOf<K extends Kind>(req: Request, kind: K): Extract<Principal, { kind: K }> {
  const p = req.principal;
  if (!p || p.kind !== kind) throw forbidden();
  return p as Extract<Principal, { kind: K }>;
}
