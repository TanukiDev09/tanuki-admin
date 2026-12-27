import { NextRequest, NextResponse } from 'next/server';
import rateLimit from '@/lib/rate-limit';
import { revokeToken } from '@/lib/mcp/grants';
import {
  getClientIp,
  getRequestOrigin,
  oauthError,
  readLimitedText,
} from '@/lib/mcp/http';

/** Revocación de tokens (RFC 7009): cierra la sesión de Claude a la que pertenece el token. */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const limiter = rateLimit({ interval: 60 * 1000, uniqueTokenPerInterval: 500 });

export async function POST(request: NextRequest) {
  try {
    await limiter.check(30, getClientIp(request));
  } catch {
    return oauthError('slow_down', 'Demasiadas peticiones.', 429);
  }

  try {
    const form = new URLSearchParams(await readLimitedText(request));
    await revokeToken(getRequestOrigin(request), form.get('token'));
  } catch (error) {
    // RFC 7009: la respuesta no revela si el token existía.
    console.error('[OAuth] Error en /revoke:', error);
  }
  return new NextResponse(null, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
