import dbConnect from '@/lib/mongodb';
import User from '@/models/User';
import {
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
} from '@/lib/auth';
import { MCP_SCOPE } from './config';
import { matchesRedirectUri, parseClientId, RegisteredClient } from './clients';
import { getResource, isValidCodeChallenge } from './crypto';
import { isConnectableUser } from './grants';

/**
 * Validación de la petición de autorización (pantalla «Conectar») y del
 * usuario que inicia sesión en ella.
 */

export interface AuthorizeParams {
  responseType: string | null;
  clientId: string | null;
  redirectUri: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  state: string | null;
  scope: string | null;
  resource: string | null;
}

export function readAuthorizeParams(source: {
  get(name: string): string | null | File;
}): AuthorizeParams {
  const read = (name: string): string | null => {
    const value = source.get(name);
    return typeof value === 'string' ? value : null;
  };
  return {
    responseType: read('response_type'),
    clientId: read('client_id'),
    redirectUri: read('redirect_uri'),
    codeChallenge: read('code_challenge'),
    codeChallengeMethod: read('code_challenge_method'),
    state: read('state'),
    scope: read('scope'),
    resource: read('resource'),
  };
}

export type AuthorizeValidation =
  | { ok: true; client: RegisteredClient; redirectUri: string }
  | { ok: false; message: string };

function scopeIsAllowed(scope: string | null): boolean {
  if (!scope) return true;
  return scope
    .split(' ')
    .filter(Boolean)
    .every((s) => s === MCP_SCOPE);
}

function validateRequestShape(
  params: AuthorizeParams,
  origin: string
): string | null {
  if (params.responseType !== 'code') return 'Tipo de respuesta no válido.';
  if (params.codeChallengeMethod !== 'S256') {
    return 'Falta la protección PKCE (S256).';
  }
  if (!params.codeChallenge || !isValidCodeChallenge(params.codeChallenge)) {
    return 'Falta la protección PKCE (S256).';
  }
  if (params.resource && params.resource !== getResource(origin)) {
    return 'El recurso pedido no es este servidor.';
  }
  if (!scopeIsAllowed(params.scope)) return 'Permiso pedido no válido.';
  if (params.state && params.state.length > 1024) return 'Estado no válido.';
  return null;
}

/**
 * Los errores de cliente o de dirección de retorno se muestran en pantalla y
 * nunca redirigen, para no convertir esta página en un redireccionador abierto.
 */
export function validateAuthorizeParams(
  params: AuthorizeParams,
  origin: string
): AuthorizeValidation {
  const client = parseClientId(params.clientId, origin);
  if (!client) return { ok: false, message: 'Cliente desconocido.' };
  if (!matchesRedirectUri(client, params.redirectUri)) {
    return { ok: false, message: 'Dirección de retorno no permitida.' };
  }
  const shapeError = validateRequestShape(params, origin);
  if (shapeError) return { ok: false, message: shapeError };
  return { ok: true, client, redirectUri: params.redirectUri as string };
}

export type LoginResult =
  | { ok: true; userId: string }
  | { ok: false; message: string };

const BAD_CREDENTIALS = 'Correo o contraseña incorrectos.';

/**
 * El usuario de Claude abre la lectura de todas las cifras, así que se le
 * exige una contraseña más larga que al resto. Solo se comprueba después de
 * verificar la contraseña, para no dar pistas a quien la esté adivinando.
 */
export const MIN_CONNECT_PASSWORD_LENGTH = 12;

function isStrongEnough(password: string): boolean {
  return (
    password.length >= MIN_CONNECT_PASSWORD_LENGTH &&
    validatePasswordStrength(password).length === 0
  );
}

let dummyHashPromise: Promise<string> | null = null;

/** Compara contra un hash de relleno para que no se note por el tiempo si el correo existe. */
async function burnPasswordCheck(password: string): Promise<void> {
  dummyHashPromise ??= hashPassword('tanuki-admin-relleno');
  await verifyPassword(password, await dummyHashPromise);
}

export async function checkConnectLogin(
  email: string | null,
  password: string | null
): Promise<LoginResult> {
  if (!email || !password || email.length > 254 || password.length > 256) {
    return { ok: false, message: BAD_CREDENTIALS };
  }
  await dbConnect();
  const user = await User.findOne({ email: email.toLowerCase().trim() });
  if (!user) {
    await burnPasswordCheck(password);
    return { ok: false, message: BAD_CREDENTIALS };
  }

  const valid = await verifyPassword(password, user.password);
  if (!valid) return { ok: false, message: BAD_CREDENTIALS };

  if (!isStrongEnough(password)) {
    return {
      ok: false,
      message: `La contraseña de este usuario es demasiado débil para conectar a Claude. Cámbiala en Tanuki Admin por una de al menos ${MIN_CONNECT_PASSWORD_LENGTH} caracteres con mayúsculas, minúsculas y números.`,
    };
  }

  if (!isConnectableUser(user)) {
    return {
      ok: false,
      message:
        'Este usuario no puede conectarse a Claude. Usa un usuario activo con rol «viewer» (solo lectura).',
    };
  }
  return { ok: true, userId: user._id.toString() };
}

/** Arma la dirección de vuelta a Claude con el código o el error. */
export function buildRedirect(
  redirectUri: string,
  values: Record<string, string | null | undefined>
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
  }
  return url.toString();
}

/** Nombre a mostrar: sale de la dirección de retorno (permitida), no del nombre que trae el registro. */
export function describeClient(redirectUri: string): string {
  if (redirectUri.startsWith('claude://')) return 'Claude (app de escritorio)';
  try {
    const host = new URL(redirectUri).hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'Claude Code (en este computador)';
    }
    return `Claude (${host})`;
  } catch {
    return 'Claude';
  }
}
