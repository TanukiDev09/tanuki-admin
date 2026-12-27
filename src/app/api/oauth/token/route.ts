import { NextRequest } from 'next/server';
import rateLimit from '@/lib/rate-limit';
import {
  exchangeAuthorizationCode,
  OAuthError,
  refreshAccessToken,
} from '@/lib/mcp/grants';
import {
  BodyTooLargeError,
  getClientIp,
  getRequestOrigin,
  noStoreJson,
  oauthError,
  readLimitedText,
} from '@/lib/mcp/http';

/** Endpoint de tokens OAuth: canje de código (con PKCE) y renovación. */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const limiter = rateLimit({ interval: 60 * 1000, uniqueTokenPerInterval: 500 });

async function readForm(request: NextRequest): Promise<URLSearchParams> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.startsWith('application/x-www-form-urlencoded')) {
    throw new OAuthError(
      'invalid_request',
      'El cuerpo debe ser application/x-www-form-urlencoded.'
    );
  }
  return new URLSearchParams(await readLimitedText(request));
}

async function handleGrant(form: URLSearchParams, origin: string) {
  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') {
    return exchangeAuthorizationCode({
      origin,
      code: form.get('code'),
      clientId: form.get('client_id'),
      redirectUri: form.get('redirect_uri'),
      codeVerifier: form.get('code_verifier'),
      resource: form.get('resource'),
    });
  }
  if (grantType === 'refresh_token') {
    return refreshAccessToken({
      origin,
      refreshToken: form.get('refresh_token'),
      clientId: form.get('client_id'),
      resource: form.get('resource'),
    });
  }
  throw new OAuthError(
    'unsupported_grant_type',
    'Tipo de concesión no soportado.'
  );
}

export async function POST(request: NextRequest) {
  try {
    await limiter.check(30, getClientIp(request));
  } catch {
    return oauthError('slow_down', 'Demasiadas peticiones.', 429);
  }

  try {
    const form = await readForm(request);
    const tokens = await handleGrant(form, getRequestOrigin(request));
    return noStoreJson(tokens);
  } catch (error) {
    if (error instanceof OAuthError) {
      return oauthError(error.code, error.description, error.status);
    }
    if (error instanceof BodyTooLargeError) {
      return oauthError('invalid_request', 'Petición demasiado grande.', 413);
    }
    console.error('[OAuth] Error en /token:', error);
    return oauthError('server_error', 'Error interno.', 500);
  }
}
