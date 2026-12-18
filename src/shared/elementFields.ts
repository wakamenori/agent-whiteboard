import { z } from 'zod';

// Starting with an alphanumeric keeps `__proto__` out of `elements`.
export const ElementIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid element id');

export const coordinate = z.number();
export const dimension = z.number().positive();
export const sectionId = ElementIdSchema.nullable().optional();
export const zIndex = z.number().int();
export const label = z.string().optional();
