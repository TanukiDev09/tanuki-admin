import { NextRequest, NextResponse } from 'next/server';
import { extractTokenFromHeader } from '@/lib/jwt';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@/lib/mcp/config';
import { authenticateAccessToken } from '@/lib/mcp/grants';
import {
  BodyTooLargeError,
  getRequestOrigin,
  readLimitedText,
} from '@/lib/mcp/http';
import { resourceMetadataUrl } from '@/lib/mcp/metadata';
import { handleMessage, RPC_ERRORS, rpcError } from '@/lib/mcp/server';

/**
 * Servidor MCP de solo lectura para Claude (Streamable HTTP, sin estado).
 * Requiere un token de acceso emitido por /api/oauth/token.
 * Ver docs/api/mcp-connector.md.
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

function unauthorized(origin: string, hadToken: boolean): NextResponse {
  const error = hadToken ? ', error="invalid_token"' : '';
  return NextResponse.json(
    { error: 'unauthorized', error_description: 'Falta un token válido.' },
    {
      status: 401,
      headers: {
        ...NO_STORE,
        'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadataUrl(origin)}"${error}`,
      },
    }
  );
}

function plainError(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE });
}

/** Rechazos que no dependen del token. */
function precheck(request: NextRequest, origin: string): NextResponse | null {
  // La sesión del navegador de la app no sirve aquí: solo el token de Claude.
  if (request.cookies.get('token')) {
    return plainError(400, 'Esta dirección no acepta la sesión del navegador.');
  }
  const requestOrigin = request.headers.get('origin');
  if (requestOrigin && requestOrigin !== origin) {
    return plainError(403, 'Origen no permitido.');
  }
  const version = request.headers.get('mcp-protocol-version');
  if (
    version &&
    !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)
  ) {
    return plainError(400, 'Versión del protocolo MCP no soportada.');
  }
  return null;
}

async function readMessage(
  request: NextRequest
): Promise<{ message: unknown } | { response: NextResponse }> {
  try {
    const text = await readLimitedText(request);
    const message: unknown = JSON.parse(text);
    if (Array.isArray(message)) {
      return {
        response: NextResponse.json(
          rpcError(null, RPC_ERRORS.invalidRequest, 'No se admiten lotes.'),
          { status: 400, headers: NO_STORE }
        ),
      };
    }
    return { message };
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return { response: plainError(413, 'Petición demasiado grande.') };
    }
    return {
      response: NextResponse.json(
        rpcError(null, RPC_ERRORS.parse, 'JSON no válido.'),
        { status: 400, headers: NO_STORE }
      ),
    };
  }
}

export async function POST(request: NextRequest) {
  const origin = getRequestOrigin(request);
  const rejected = precheck(request, origin);
  if (rejected) return rejected;

  const token = extractTokenFromHeader(request.headers.get('authorization'));
  const principal = await authenticateAccessToken(origin, token);
  if (!principal) return unauthorized(origin, !!token);

  const read = await readMessage(request);
  if ('response' in read) return read.response;

  const response = await handleMessage(read.message, principal, origin);
  if (!response) return new NextResponse(null, { status: 202 });
  return NextResponse.json(response, { headers: NO_STORE });
}

function methodNotAllowed(): NextResponse {
  return new NextResponse(null, {
    status: 405,
    headers: { Allow: 'POST', ...NO_STORE },
  });
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
