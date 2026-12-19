import type { Request } from 'express';
import { ZodDefault, object as zObject, type ZodObject, type ZodOptional, type ZodRawShape, type ZodType, type ZodTypeAny, type z } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest('Validation failed', r.error.flatten());
  return r.data;
}

export const body = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.body);
export const query = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.query);

/**
 * Schema for a partial update (PATCH): every field optional and defaults removed, so a field that is
 * not sent stays as it is. (`.partial()` alone would fill in defaults: zod 4 applies them inside optional.)
 */
export function patchOf<S extends ZodRawShape>(schema: ZodObject<S>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([k, v]) => [k, (v instanceof ZodDefault ? (v.unwrap() as ZodType) : (v as ZodType)).optional()]),
  );
  return zObject(shape) as unknown as ZodObject<{ [K in keyof S]: ZodOptional<S[K] extends ZodDefault<infer I> ? I : S[K]> }>;
}
