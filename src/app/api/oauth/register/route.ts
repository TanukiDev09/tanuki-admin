import { NextRequest } from 'next/server';
import rateLimit from '@/lib/rate-limit';
import { registerClient } from '@/lib/mcp/clients';
import {
  BodyTooLargeError,
  getClientIp,
  getRequestOrigin,
  noStoreJson,
  oauthError,
  readLimitedText,
} from '@/lib/mcp/http';

/** Registro dinámico de clientes OAuth (RFC 7591) para las apps de Claude. */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const limiter = rateLimit({ interval: 60 * 1000, uniqueTokenPerInterval: 500 });

export async function POST(request: NextRequest) {
  try {
    await limiter.check(20, getClientIp(request));
  } catch {
    return oauthError('slow_down', 'Demasiadas peticiones.', 429);
  }

  let input: unknown;
  try {
    input = JSON.parse(await readLimitedText(request));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return oauthError('invalid_request', 'Petición demasiado grande.', 413);
    }
    return oauthError('invalid_client_metadata', 'JSON no válido.');
  }

  const result = registerClient(input, getRequestOrigin(request));
  if (!result.ok) return oauthError(result.error, result.description);
  return noStoreJson(result.body, 201);
}
