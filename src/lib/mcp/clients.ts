import { z } from 'zod';
import { ALLOWED_REDIRECT_URIS, LOOPBACK_HOSTS } from './config';
import { getIssuer, sha256, signToken, verifyToken } from './crypto';

/**
 * Registro dinámico de clientes (RFC 7591), sin base de datos.
 *
 * El client_id es un token firmado que lleva dentro las direcciones de retorno
 * del cliente. Solo se aceptan las de las apps de Claude y las de loopback de
 * Claude Code (ver config.ts), así que un registro no puede apuntar a un sitio
 * de terceros.
 */

export interface RegisteredClient {
  clientId: string;
  clientIdHash: string;
  redirectUris: string[];
  clientName: string;
}

export function isAllowedRedirectUri(uri: string): boolean {
  if (typeof uri !== 'string' || uri.length > 512) return false;
  if (ALLOWED_REDIRECT_URIS.has(uri)) return true;

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }

  // Claude Code: http://localhost:<puerto>/<ruta> o http://127.0.0.1:<puerto>/<ruta>
  return (
    parsed.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(parsed.hostname) &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.hash === ''
  );
}

const registrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(5),
  client_name: z.string().max(100).optional(),
  token_endpoint_auth_method: z.literal('none').optional(),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .optional(),
  response_types: z.array(z.literal('code')).optional(),
  scope: z.string().max(200).optional(),
});

export type RegistrationResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string; description: string };

function clientAudience(origin: string): string {
  return `${getIssuer(origin)}/oauth/client`;
}

export function registerClient(
  input: unknown,
  origin: string
): RegistrationResult {
  const parsed = registrationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: 'Datos del cliente no válidos.',
    };
  }

  const redirectUris = parsed.data.redirect_uris;
  if (!redirectUris.every(isAllowedRedirectUri)) {
    return {
      ok: false,
      error: 'invalid_redirect_uri',
      description:
        'Solo se aceptan las direcciones de retorno de las apps de Claude.',
    };
  }

  const clientName = (parsed.data.client_name || 'Claude').trim() || 'Claude';
  const clientId = signToken(
    { ru: redirectUris, cn: clientName },
    { kind: 'client', origin, audience: clientAudience(origin) }
  );

  return {
    ok: true,
    body: {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  };
}

export function parseClientId(
  clientId: string | null | undefined,
  origin: string
): RegisteredClient | null {
  if (!clientId) return null;
  const payload = verifyToken<{ ru?: unknown; cn?: unknown }>(
    clientId,
    'client',
    origin,
    clientAudience(origin)
  );
  if (!payload || !Array.isArray(payload.ru)) return null;

  const redirectUris = payload.ru.filter(
    (u): u is string => typeof u === 'string' && isAllowedRedirectUri(u)
  );
  if (redirectUris.length === 0) return null;

  return {
    clientId,
    clientIdHash: sha256(clientId),
    redirectUris,
    clientName: typeof payload.cn === 'string' ? payload.cn : 'Claude',
  };
}

/**
 * Comparación exacta de la dirección de retorno. Para loopback se ignora el
 * puerto, como pide RFC 8252 para apps nativas.
 */
export function matchesRedirectUri(
  client: RegisteredClient,
  redirectUri: string | null | undefined
): boolean {
  if (!redirectUri || !isAllowedRedirectUri(redirectUri)) return false;
  return client.redirectUris.some((registered) =>
    sameRedirect(registered, redirectUri)
  );
}

function sameRedirect(registered: string, candidate: string): boolean {
  if (registered === candidate) return true;
  try {
    const a = new URL(registered);
    const b = new URL(candidate);
    return (
      a.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(a.hostname) &&
      a.hostname === b.hostname &&
      a.protocol === b.protocol &&
      a.pathname === b.pathname &&
      a.search === b.search
    );
  } catch {
    return false;
  }
}
