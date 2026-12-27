import { MCP_SCOPE, SERVER_INFO } from './config';
import { getIssuer, getResource } from './crypto';

/** Metadatos del recurso protegido (RFC 9728). */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: getResource(origin),
    authorization_servers: [getIssuer(origin)],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: SERVER_INFO.title,
  };
}

/** Metadatos del servidor de autorización (RFC 8414). */
export function authorizationServerMetadata(origin: string) {
  const issuer = getIssuer(origin);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    scopes_supported: [MCP_SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  };
}

/** Dirección que va en el WWW-Authenticate de un 401. */
export function resourceMetadataUrl(origin: string): string {
  return `${getIssuer(origin)}/.well-known/oauth-protected-resource/api/mcp`;
}
