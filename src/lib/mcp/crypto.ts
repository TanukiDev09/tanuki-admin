import { createHash, hkdfSync, randomBytes, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { MCP_PATH } from './config';

/**
 * Utilidades criptográficas del conector MCP.
 *
 * Los tokens de OAuth se firman con una clave propia, derivada de JWT_SECRET
 * con HKDF. Así no hace falta una variable de entorno nueva y, a la vez, un
 * token de sesión de la app no sirve como token del conector ni al revés.
 */

export type TokenKind = 'client' | 'code' | 'access';

let cachedKey: Buffer | null = null;

export function getOAuthKey(): Buffer {
  if (cachedKey) return cachedKey;
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET must be defined in the environment');
  }
  cachedKey = Buffer.from(
    hkdfSync('sha256', secret, 'tanuki-admin', 'mcp-oauth-v1', 32)
  );
  return cachedKey;
}

/** Solo para pruebas: olvida la clave derivada. */
export function resetOAuthKeyForTests(): void {
  cachedKey = null;
}

export function base64url(buf: Buffer): string {
  return buf.toString('base64url');
}

export function randomToken(bytes = 32): string {
  return base64url(randomBytes(bytes));
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Origen público de la app (emisor de OAuth). */
export function getIssuer(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/** Dirección del recurso protegido (el servidor MCP). */
export function getResource(origin: string): string {
  return `${getIssuer(origin)}${MCP_PATH}`;
}

interface SignOptions {
  kind: TokenKind;
  origin: string;
  audience: string;
  expiresInSeconds?: number;
  jwtid?: string;
}

export function signToken(
  payload: Record<string, unknown>,
  options: SignOptions
): string {
  return jwt.sign({ ...payload, tk: options.kind }, getOAuthKey(), {
    algorithm: 'HS256',
    issuer: getIssuer(options.origin),
    audience: options.audience,
    ...(options.expiresInSeconds
      ? { expiresIn: options.expiresInSeconds }
      : {}),
    ...(options.jwtid ? { jwtid: options.jwtid } : {}),
  });
}

/**
 * Verifica firma, algoritmo, emisor, audiencia, caducidad y tipo de token.
 * Devuelve null si cualquier comprobación falla.
 */
export function verifyToken<T extends object>(
  token: string,
  kind: TokenKind,
  origin: string,
  audience: string
): (T & { tk: TokenKind; jti?: string; exp?: number }) | null {
  if (!token || token.length > 4096) return null;
  try {
    const decoded = jwt.verify(token, getOAuthKey(), {
      algorithms: ['HS256'],
      issuer: getIssuer(origin),
      audience,
    });
    if (typeof decoded !== 'object' || decoded === null) return null;
    if ((decoded as { tk?: unknown }).tk !== kind) return null;
    return decoded as T & { tk: TokenKind; jti?: string; exp?: number };
  } catch {
    return null;
  }
}

/** PKCE (RFC 7636), solo S256. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(sha256(verifier), challenge);
}

export function isValidCodeChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9\-_]{43}$/.test(challenge);
}
