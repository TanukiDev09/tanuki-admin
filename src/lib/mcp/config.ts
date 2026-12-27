/**
 * Configuración del conector MCP de solo lectura para Claude.
 *
 * Todo lo que el conector expone pasa por aquí: versiones del protocolo,
 * direcciones de retorno permitidas para OAuth y tiempos de vida de los
 * tokens. Ver docs/api/mcp-connector.md.
 */

/** Versiones del protocolo MCP que el servidor acepta (la primera es la preferida). */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
] as const;

/** Único permiso que se concede: leer. */
export const MCP_SCOPE = 'tanuki:read';

/** Ruta del servidor MCP dentro de la app. */
export const MCP_PATH = '/api/mcp';

export const SERVER_INFO = {
  name: 'tanuki-admin',
  title: 'Tanuki Admin (solo lectura)',
  version: '1.0.0',
} as const;

/**
 * Direcciones de retorno exactas que acepta el registro de clientes.
 * Son las de las apps de Claude (web, escritorio). Cualquier otra se rechaza,
 * para que nadie pueda registrar un cliente que reciba el código en su propio
 * sitio.
 */
export const ALLOWED_REDIRECT_URIS = new Set<string>([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'claude://claude.ai/mcp-auth-callback/sdk',
]);

/** Claude Code usa una dirección en el propio computador (loopback), en cualquier puerto. */
export const LOOPBACK_HOSTS = new Set<string>(['localhost', '127.0.0.1']);

export const TTL = {
  /** Código de autorización: 5 minutos, un solo uso. */
  authorizationCodeSeconds: 5 * 60,
  /** Token de acceso: 1 hora. */
  accessTokenSeconds: 60 * 60,
  /** Token de renovación: 30 días, rota en cada uso. */
  refreshTokenSeconds: 30 * 24 * 60 * 60,
  /** Margen para una renovación repetida por la red sin revocar la sesión. */
  refreshGraceSeconds: 60,
  /** Token interno con el que el conector llama a las rutas de lectura. */
  internalTokenSeconds: 60,
} as const;

/** Tamaño máximo del cuerpo de una petición al servidor MCP o a OAuth. */
export const MAX_BODY_BYTES = 64 * 1024;

/** Tamaño máximo del texto que devuelve una herramienta. */
export const MAX_TOOL_OUTPUT_CHARS = 150_000;
