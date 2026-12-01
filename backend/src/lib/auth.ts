import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { forbidden, unauthorized } from './errors.js';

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

export function signToken(p: Principal, ttl: string = env.JWT_TTL): string {
  return jwt.sign(p, env.JWT_SECRET, { expiresIn: ttl as jwt.SignOptions['expiresIn'] });
}

export function verifyToken(token: string): Principal {
  const decoded = jwt.verify(token, env.JWT_SECRET) as Principal & { iat?: number; exp?: number };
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

export function requireStaff(...roles: StaffRoleName[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const p = req.principal;
    if (!p) return next(unauthorized());
    if (p.kind !== 'staff') return next(forbidden());
    if (roles.length && !roles.includes(p.role) && p.role !== 'admin') return next(forbidden());
    next();
  };
}

export function principalOf<K extends Kind>(req: Request, kind: K): Extract<Principal, { kind: K }> {
  const p = req.principal;
  if (!p || p.kind !== kind) throw forbidden();
  return p as Extract<Principal, { kind: K }>;
}
