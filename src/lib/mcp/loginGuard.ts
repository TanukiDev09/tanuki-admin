import { createHmac } from 'crypto';
import dbConnect from '@/lib/mongodb';
import OAuthLoginFailure from '@/models/OAuthLoginFailure';
import { getOAuthKey } from './crypto';

/**
 * Freno a los intentos fallidos de inicio de sesión en la pantalla
 * «Conectar», por correo. Cuenta solo los fallos (un usuario que se conecta
 * bien varias veces no queda bloqueado) y los guarda en la base, así que el
 * límite vale para todas las instancias del servidor.
 */

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_LOGIN_FAILURES = 10;

function keyHash(email: string | null): string {
  const normalized = (email || '').toLowerCase().trim();
  return createHmac('sha256', getOAuthKey())
    .update(`login:${normalized}`)
    .digest('base64url');
}

export async function isLoginBlocked(email: string | null): Promise<boolean> {
  await dbConnect();
  const since = new Date(Date.now() - LOGIN_WINDOW_MS);
  const failures = await OAuthLoginFailure.countDocuments({
    keyHash: keyHash(email),
    createdAt: { $gt: since },
  });
  return failures >= MAX_LOGIN_FAILURES;
}

export async function recordLoginFailure(email: string | null): Promise<void> {
  await dbConnect();
  await OAuthLoginFailure.create({ keyHash: keyHash(email) });
}

export async function clearLoginFailures(email: string | null): Promise<void> {
  await dbConnect();
  await OAuthLoginFailure.deleteMany({ keyHash: keyHash(email) });
}

/** Correo enmascarado para los registros del servidor (p. ej. «ju***@tanuki.co»). */
export function maskEmail(email: string | null): string {
  const value = (email || '').trim();
  const at = value.indexOf('@');
  if (at < 1) return '(sin correo)';
  return `${value.slice(0, Math.min(2, at))}***${value.slice(at)}`.slice(0, 80);
}
