import { ZodError } from 'zod';
import type { ApiErrorDto } from '@ricochet/shared';

export class ApiError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

export function formatError(cause: unknown): { status: number; body: ApiErrorDto } {
  if (cause instanceof ZodError) return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: 'Invalid request', details: cause.issues } } };
  if (cause instanceof ApiError) return { status: cause.statusCode, body: { error: { code: cause.code, message: cause.message, details: cause.details } } };
  if (cause instanceof Error && 'statusCode' in cause && typeof cause.statusCode === 'number' && cause.statusCode < 500) {
    return { status: cause.statusCode, body: { error: { code: String('code' in cause ? cause.code : 'BAD_REQUEST'), message: cause.message } } };
  }
  return { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } } };
}
export const missing = (resource: string) => new ApiError(404, 'NOT_FOUND', resource + ' not found');
export const forbidden = () => new ApiError(403, 'FORBIDDEN', 'This credential does not grant access');
export const unauthorized = () => new ApiError(401, 'UNAUTHORIZED', 'A valid credential is required');
export const conflict = (message: string) => new ApiError(409, 'CONFLICT', message);
