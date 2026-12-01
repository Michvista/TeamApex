import type { Request } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('Validation failed', r.error.flatten());
  return r.data;
}

export const body = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.body);
export const query = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.query);
