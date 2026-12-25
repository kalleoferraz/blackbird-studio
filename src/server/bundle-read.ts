import { COLOUR_PATTERN } from '../shared/palette.js';
import { cleanPath } from '../storage/blob-store.js';
import { badRequest } from './http.js';

/** Checks for what an imported project file holds: each gives the value back, or a 400 that says where it is wrong. */

export type Json = Record<string, unknown>;

export function fail(where: string, what: string): never {
  throw badRequest('invalid_project_file', `${where}: ${what}`);
}
export const obj = (v: unknown, where: string): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : fail(where, 'expected an object'));
export const arr = (v: unknown, where: string, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : fail(where, `expected a list of at most ${max}`));
export function str(v: unknown, where: string, max: number, min = 1): string {
  return typeof v === 'string' && v.length >= min && v.length <= max ? v : fail(where, `expected text of ${min}-${max} characters`);
}
export const optStr = (v: unknown, where: string, max: number): string | null => (v === null || v === undefined || v === '' ? null : str(v, where, max));
export const bool = (v: unknown, where: string): boolean => (typeof v === 'boolean' ? v : fail(where, 'expected true or false'));
export function int(v: unknown, where: string, min: number, max: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fail(where, `expected a whole number ${min}-${max}`);
}
export const optInt = (v: unknown, where: string, min: number, max: number): number | null => (v === null || v === undefined ? null : int(v, where, min, max));
export function oneOf<T extends string>(v: unknown, where: string, allowed: readonly T[]): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fail(where, `expected one of ${allowed.join(', ')}`);
}
export function colour(v: unknown, where: string): string {
  const s = str(v, where, 7, 7);
  return COLOUR_PATTERN.test(s) ? s : fail(where, 'expected #rrggbb');
}
export function date(v: unknown, where: string): Date {
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : fail(where, 'expected a date');
}
export const optDate = (v: unknown, where: string): Date | null => (v === null || v === undefined ? null : date(v, where));
export function libPath(v: unknown, where: string): string {
  const s = str(v, where, 255);
  const c = cleanPath(s);
  return c && c === s ? c : fail(where, 'not a valid library path');
}
