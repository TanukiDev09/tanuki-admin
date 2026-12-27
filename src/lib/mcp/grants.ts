import dbConnect from '@/lib/mongodb';
import OAuthGrant, { IOAuthGrant } from '@/models/OAuthGrant';
import User from '@/models/User';
import { UserRole } from '@/types/user';
import { MCP_SCOPE, TTL } from './config';
import { parseClientId, RegisteredClient } from './clients';
import {
  getIssuer,
  getResource,
  randomToken,
  safeEqual,
  sha256,
  signToken,
  verifyPkce,
  verifyToken,
} from './crypto';

/**
 * Códigos, tokens y sesiones de OAuth del conector MCP.
 *
 * - El código de autorización es un token firmado de 5 minutos y un solo uso.
 * - El token de acceso es un token firmado de 1 hora, válido solo para el
 *   servidor MCP y solo mientras su sesión no esté revocada.
 * - El token de renovación rota en cada uso; si se presenta uno viejo, la
 *   sesión entera se revoca (señal de que alguien lo copió).
 */

export class OAuthError extends Error {
  constructor(
    public readonly code: string,
    public readonly description: string,
    public readonly status = 400
  ) {
    super(description);
  }
}

const invalidGrant = () =>
  new OAuthError('invalid_grant', 'El código o el token no es válido.');

interface ConnectableUser {
  _id: { toString(): string };
  email: string;
  name?: string;
  role: string;
  isActive: boolean;
}

/**
 * Solo un usuario activo con rol «viewer» (solo lectura) puede conectar a
 * Claude. Un admin se salta todos los permisos, así que se rechaza.
 */
export function isConnectableUser(
  user: ConnectableUser | null | undefined
): user is ConnectableUser {
  return !!user && user.isActive === true && user.role === UserRole.VIEWER;
}

export async function loadConnectableUser(
  userId: string
): Promise<ConnectableUser | null> {
  await dbConnect();
  const user = (await User.findById(userId)
    .select('email name role isActive')
    .lean()) as ConnectableUser | null;
  return isConnectableUser(user) ? user : null;
}

function codeAudience(origin: string): string {
  return `${getIssuer(origin)}/oauth/code`;
}

interface CodeInput {
  origin: string;
  client: RegisteredClient;
  redirectUri: string;
  codeChallenge: string;
  userId: string;
}

export function issueAuthorizationCode(input: CodeInput): string {
  return signToken(
    {
      sub: input.userId,
      cid: input.client.clientIdHash,
      ru: input.redirectUri,
      cc: input.codeChallenge,
      scope: MCP_SCOPE,
    },
    {
      kind: 'code',
      origin: input.origin,
      audience: codeAudience(input.origin),
      expiresInSeconds: TTL.authorizationCodeSeconds,
      jwtid: randomToken(16),
    }
  );
}

interface CodePayload {
  sub: string;
  cid: string;
  ru: string;
  cc: string;
  scope: string;
  jti?: string;
}

function requireClient(
  clientId: string | null,
  origin: string
): RegisteredClient {
  const client = parseClientId(clientId, origin);
  if (!client) {
    throw new OAuthError('invalid_client', 'Cliente desconocido.', 401);
  }
  return client;
}

function verifyCode(
  code: string | null,
  origin: string,
  client: RegisteredClient,
  redirectUri: string | null,
  codeVerifier: string | null
): CodePayload & { jti: string } {
  const payload = code
    ? verifyToken<CodePayload>(code, 'code', origin, codeAudience(origin))
    : null;
  if (!payload || !payload.jti) throw invalidGrant();
  if (payload.cid !== client.clientIdHash) throw invalidGrant();
  if (!redirectUri || payload.ru !== redirectUri) throw invalidGrant();
  if (!codeVerifier || !verifyPkce(codeVerifier, payload.cc)) {
    throw invalidGrant();
  }
  return payload as CodePayload & { jti: string };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}

async function revokeGrant(
  filter: Record<string, unknown>,
  reason: string
): Promise<void> {
  const result = await OAuthGrant.updateOne(
    { ...filter, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date(), revokedReason: reason } }
  );
  if (result.matchedCount > 0 && reason !== 'revoked_by_client') {
    // Señal de seguridad para los registros del servidor (sin tokens ni datos).
    console.warn(`[OAuth] Sesión de Claude revocada: ${reason}`);
  }
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

function buildTokenResponse(
  origin: string,
  grant: Pick<IOAuthGrant, 'familyId' | 'userId' | 'clientIdHash' | 'scope'>,
  refreshSecret: string
): TokenResponse {
  const accessToken = signToken(
    {
      sub: grant.userId,
      fam: grant.familyId,
      cid: grant.clientIdHash,
      scope: grant.scope,
    },
    {
      kind: 'access',
      origin,
      audience: getResource(origin),
      expiresInSeconds: TTL.accessTokenSeconds,
      jwtid: randomToken(12),
    }
  );
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: TTL.accessTokenSeconds,
    refresh_token: `${grant.familyId}.${refreshSecret}`,
    scope: grant.scope,
  };
}

interface ExchangeInput {
  origin: string;
  code: string | null;
  clientId: string | null;
  redirectUri: string | null;
  codeVerifier: string | null;
  resource?: string | null;
}

function assertResource(origin: string, resource?: string | null): void {
  if (resource && resource !== getResource(origin)) {
    throw new OAuthError('invalid_target', 'Recurso no válido.');
  }
}

export async function exchangeAuthorizationCode(
  input: ExchangeInput
): Promise<TokenResponse> {
  const client = requireClient(input.clientId, input.origin);
  assertResource(input.origin, input.resource);
  const payload = verifyCode(
    input.code,
    input.origin,
    client,
    input.redirectUri,
    input.codeVerifier
  );

  await dbConnect();
  const user = await loadConnectableUser(payload.sub);
  if (!user) throw invalidGrant();

  // Espera a que existan los índices (el único de codeJti es el que impide
  // canjear dos veces el mismo código) antes de escribir.
  await OAuthGrant.init();
  if (await OAuthGrant.findOne({ codeJti: payload.jti })) {
    await revokeGrant({ codeJti: payload.jti }, 'code_reuse');
    throw invalidGrant();
  }

  const familyId = randomToken(16);
  const refreshSecret = randomToken(32);
  try {
    await OAuthGrant.create({
      familyId,
      userId: payload.sub,
      clientIdHash: client.clientIdHash,
      clientName: client.clientName,
      scope: payload.scope,
      resource: getResource(input.origin),
      codeJti: payload.jti,
      refreshHash: sha256(refreshSecret),
      refreshExpiresAt: new Date(Date.now() + TTL.refreshTokenSeconds * 1000),
      lastUsedAt: new Date(),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      // El código ya se había canjeado: se revoca lo que se emitió con él.
      await revokeGrant({ codeJti: payload.jti }, 'code_reuse');
      throw invalidGrant();
    }
    throw error;
  }

  return buildTokenResponse(
    input.origin,
    {
      familyId,
      userId: payload.sub,
      clientIdHash: client.clientIdHash,
      scope: payload.scope,
    },
    refreshSecret
  );
}

function splitRefreshToken(
  token: string | null
): { familyId: string; secret: string } | null {
  if (!token || token.length > 256) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { familyId: parts[0], secret: parts[1] };
}

function isActiveGrant(grant: IOAuthGrant | null): grant is IOAuthGrant {
  return (
    !!grant && !grant.revokedAt && grant.refreshExpiresAt.getTime() > Date.now()
  );
}

function isWithinGrace(grant: IOAuthGrant, hash: string): boolean {
  return (
    !!grant.previousRefreshHash &&
    !!grant.rotatedAt &&
    safeEqual(grant.previousRefreshHash, hash) &&
    Date.now() - grant.rotatedAt.getTime() < TTL.refreshGraceSeconds * 1000
  );
}

interface RefreshInput {
  origin: string;
  refreshToken: string | null;
  clientId: string | null;
  resource?: string | null;
}

async function rotate(
  grant: IOAuthGrant,
  hash: string
): Promise<{ grant: IOAuthGrant; secret: string }> {
  const secret = randomToken(32);
  const updated = await OAuthGrant.findOneAndUpdate(
    {
      familyId: grant.familyId,
      refreshHash: hash,
      revokedAt: { $exists: false },
    },
    {
      $set: {
        refreshHash: sha256(secret),
        previousRefreshHash: hash,
        rotatedAt: new Date(),
        lastUsedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );
  if (!updated) throw invalidGrant();
  return { grant: updated, secret };
}

export async function refreshAccessToken(
  input: RefreshInput
): Promise<TokenResponse> {
  const client = requireClient(input.clientId, input.origin);
  assertResource(input.origin, input.resource);
  const parts = splitRefreshToken(input.refreshToken);
  if (!parts) throw invalidGrant();

  await dbConnect();
  const grant = await OAuthGrant.findOne({ familyId: parts.familyId });
  if (!isActiveGrant(grant)) throw invalidGrant();
  if (grant.clientIdHash !== client.clientIdHash) throw invalidGrant();

  const hash = sha256(parts.secret);
  if (!safeEqual(grant.refreshHash, hash)) {
    if (!isWithinGrace(grant, hash)) {
      await revokeGrant({ familyId: grant.familyId }, 'refresh_reuse');
    }
    throw invalidGrant();
  }

  const user = await loadConnectableUser(grant.userId);
  if (!user) {
    await revokeGrant({ familyId: grant.familyId }, 'user_not_allowed');
    throw invalidGrant();
  }

  const rotated = await rotate(grant, hash);
  return buildTokenResponse(input.origin, rotated.grant, rotated.secret);
}

interface AccessPayload {
  sub: string;
  fam: string;
  cid: string;
  scope: string;
}

/** Revoca la sesión a la que pertenece un token (RFC 7009). Nunca falla hacia afuera. */
export async function revokeToken(
  origin: string,
  token: string | null
): Promise<void> {
  if (!token) return;
  await dbConnect();

  const parts = splitRefreshToken(token);
  if (parts) {
    const grant = await OAuthGrant.findOne({ familyId: parts.familyId });
    const hash = sha256(parts.secret);
    if (
      grant &&
      (safeEqual(grant.refreshHash, hash) ||
        (!!grant.previousRefreshHash &&
          safeEqual(grant.previousRefreshHash, hash)))
    ) {
      await revokeGrant({ familyId: grant.familyId }, 'revoked_by_client');
    }
    return;
  }

  const access = verifyToken<AccessPayload>(
    token,
    'access',
    origin,
    getResource(origin)
  );
  if (access?.fam) {
    await revokeGrant({ familyId: access.fam }, 'revoked_by_client');
  }
}

export interface McpPrincipal {
  userId: string;
  email: string;
  role: string;
  familyId: string;
}

/**
 * Valida el token de acceso de una petición al servidor MCP: firma, audiencia,
 * caducidad, permiso de lectura, sesión vigente y usuario de solo lectura.
 */
export async function authenticateAccessToken(
  origin: string,
  token: string | null
): Promise<McpPrincipal | null> {
  if (!token) return null;
  const payload = verifyToken<AccessPayload>(
    token,
    'access',
    origin,
    getResource(origin)
  );
  if (!payload?.sub || !payload.fam || payload.scope !== MCP_SCOPE) {
    return null;
  }

  await dbConnect();
  const grant = await OAuthGrant.findOne({ familyId: payload.fam });
  if (!isActiveGrant(grant) || grant.userId !== payload.sub) return null;
  if (grant.clientIdHash !== payload.cid) return null;

  const user = await loadConnectableUser(payload.sub);
  if (!user) return null;

  return {
    userId: payload.sub,
    email: user.email,
    role: user.role,
    familyId: payload.fam,
  };
}
