import { SERVER_INFO, SUPPORTED_PROTOCOL_VERSIONS } from './config';
import type { McpPrincipal } from './grants';
import { callTool, listTools, UnknownToolError } from './tools';

/**
 * Servidor MCP sin estado (Streamable HTTP, respuestas JSON). Cada petición
 * trae un mensaje JSON-RPC; no hay sesiones ni notificaciones del servidor.
 */

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | {
      jsonrpc: '2.0';
      id: string | number | null;
      error: { code: number; message: string };
    };

export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export function rpcError(
  id: string | number | null,
  code: number,
  message: string
): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

const INSTRUCTIONS =
  'Datos de solo lectura de Tanuki Admin, la base contable y de inventario de la editorial Tanuki Libros. Los montos están en pesos colombianos. Usa «libros» o «centros_de_costo» para encontrar el código de un título antes de filtrar por él.';

export function negotiateVersion(requested: unknown): string {
  return typeof requested === 'string' &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[0];
}

function isRequest(message: unknown): message is JsonRpcRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    !Array.isArray(message) &&
    (message as { jsonrpc?: unknown }).jsonrpc === '2.0' &&
    typeof (message as { method?: unknown }).method === 'string'
  );
}

function hasId(message: JsonRpcRequest): boolean {
  return message.id !== undefined && message.id !== null;
}

function hasValidId(message: JsonRpcRequest): boolean {
  return (
    typeof message.id === 'string' ||
    (typeof message.id === 'number' && Number.isFinite(message.id))
  );
}

function hasValidParams(message: JsonRpcRequest): boolean {
  return (
    message.params === undefined ||
    (typeof message.params === 'object' &&
      message.params !== null &&
      !Array.isArray(message.params))
  );
}

async function handleToolsCall(
  id: string | number | null,
  params: Record<string, unknown>,
  principal: McpPrincipal,
  origin: string
): Promise<JsonRpcResponse> {
  const name = params.name;
  if (typeof name !== 'string') {
    return rpcError(
      id,
      RPC_ERRORS.invalidParams,
      'Falta el nombre de la herramienta.'
    );
  }
  try {
    const result = await callTool(name, params.arguments, principal, origin);
    return { jsonrpc: '2.0', id, result };
  } catch (error) {
    if (error instanceof UnknownToolError) {
      return rpcError(
        id,
        RPC_ERRORS.invalidParams,
        `Herramienta desconocida: ${name}`
      );
    }
    console.error('[MCP] Error en herramienta', name, error);
    return rpcError(
      id,
      RPC_ERRORS.internal,
      'Error interno al consultar los datos.'
    );
  }
}

/**
 * Procesa un mensaje. Devuelve null cuando el mensaje es una notificación o
 * una respuesta del cliente (el transporte responde 202 sin cuerpo).
 */
export async function handleMessage(
  message: unknown,
  principal: McpPrincipal,
  origin: string
): Promise<JsonRpcResponse | null> {
  if (!isRequest(message)) {
    const isClientResponse =
      typeof message === 'object' &&
      message !== null &&
      ('result' in message || 'error' in message);
    return isClientResponse
      ? null
      : rpcError(
          null,
          RPC_ERRORS.invalidRequest,
          'Mensaje JSON-RPC no válido.'
        );
  }
  if (!hasId(message)) return null;
  if (!hasValidId(message)) {
    return rpcError(
      null,
      RPC_ERRORS.invalidRequest,
      'Identificador no válido.'
    );
  }
  if (!hasValidParams(message)) {
    return rpcError(
      message.id as string | number,
      RPC_ERRORS.invalidParams,
      'Los parámetros deben ser un objeto.'
    );
  }

  const id = message.id as string | number;
  const params = message.params ?? {};

  switch (message.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiateVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: listTools() } };
    case 'tools/call':
      return handleToolsCall(id, params, principal, origin);
    default:
      return rpcError(
        id,
        RPC_ERRORS.methodNotFound,
        `Método no soportado: ${message.method}`
      );
  }
}
