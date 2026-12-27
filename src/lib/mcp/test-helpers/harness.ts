/**
 * Utilidades compartidas por las pruebas del conector: peticiones contra las
 * rutas reales (con la base simulada de fakeDb) y el recorrido «Conectar».
 * Cada archivo de pruebas declara sus jest.mock antes de importar esto.
 */
import { NextRequest } from 'next/server';
import { hashSync } from 'bcryptjs';
import { sha256 } from '../crypto';
import { users } from './fakeDb';
import { POST as registerPOST } from '@/app/api/oauth/register/route';
import { POST as tokenPOST } from '@/app/api/oauth/token/route';
import { POST as authorizePOST } from '@/app/oauth/authorize/route';
import { POST as mcpPOST } from '@/app/api/mcp/route';

export const ORIGIN = 'https://tanuki.test';
export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
export const VERIFIER = 'v'.repeat(50) + 'erificador-de-prueba';
export const CHALLENGE = sha256(VERIFIER);
export const PASSWORD = 'Clave-de-prueba-1';
const PASSWORD_HASH = hashSync(PASSWORD, 4);

let ipCounter = 0;
/** Cada petición sale de una IP distinta salvo que se fije una. */
function nextIp(): string {
  ipCounter += 1;
  return `10.${Math.floor(ipCounter / 62500) % 250}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
}

interface ReqInit {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
}

export function req(path: string, init: ReqInit = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET',
    body: init.body,
    headers: { 'x-forwarded-for': nextIp(), ...(init.headers ?? {}) },
  });
}

export function form(values: Record<string, string>, ip?: string): ReqInit {
  return {
    method: 'POST',
    body: new URLSearchParams(values).toString(),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(ip ? { 'x-forwarded-for': ip } : {}),
    },
  };
}

export function addUser(
  id: string,
  role: string,
  isActive = true,
  passwordHash = PASSWORD_HASH
) {
  users.push({
    _id: id,
    email: `${id}@tanuki.test`,
    name: id,
    role,
    isActive,
    password: passwordHash,
  });
}

export function seedUsers() {
  addUser('lector', 'viewer');
  addUser('jefe', 'admin');
  addUser('editor', 'user');
  addUser('inactivo', 'viewer', false);
}

export async function register(redirect = CALLBACK): Promise<string> {
  const res = await registerPOST(
    req('/api/oauth/register', {
      method: 'POST',
      body: JSON.stringify({
        client_name: 'Claude',
        redirect_uris: [redirect],
      }),
    })
  );
  if (res.status !== 201) throw new Error(`registro falló: ${res.status}`);
  return (await res.json()).client_id;
}

export function authorizeFields(
  clientId: string,
  extra: Record<string, string> = {}
) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'estado-123',
    resource: `${ORIGIN}/api/mcp`,
    ...extra,
  };
}

export async function login(
  clientId: string,
  email: string,
  password = PASSWORD,
  extra: Record<string, string> = {},
  ip?: string
) {
  return authorizePOST(
    req(
      '/oauth/authorize',
      form(
        {
          ...authorizeFields(clientId, extra),
          email,
          password,
          decision: 'allow',
        },
        ip
      )
    )
  );
}

export async function getCode(
  clientId: string,
  email = 'lector@tanuki.test'
): Promise<string> {
  const res = await login(clientId, email);
  if (res.status !== 303) throw new Error(`login falló: ${res.status}`);
  const location = new URL(res.headers.get('location') as string);
  return location.searchParams.get('code') as string;
}

export async function exchange(
  clientId: string,
  code: string,
  verifier = VERIFIER,
  extra: Record<string, string> = {}
) {
  return tokenPOST(
    req(
      '/api/oauth/token',
      form({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
        ...extra,
      })
    )
  );
}

export async function refresh(
  clientId: string,
  refreshToken: string,
  extra: Record<string, string> = {}
) {
  return tokenPOST(
    req(
      '/api/oauth/token',
      form({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        ...extra,
      })
    )
  );
}

export async function connect(email = 'lector@tanuki.test') {
  const clientId = await register();
  const code = await getCode(clientId, email);
  const res = await exchange(clientId, code);
  if (res.status !== 200) throw new Error(`canje falló: ${res.status}`);
  return { clientId, code, tokens: await res.json() };
}

export async function mcp(
  token: string | null,
  body: unknown,
  headers: Record<string, string> = {},
  path = '/api/mcp'
) {
  return mcpPOST(
    req(path, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    })
  );
}

export function toolCall(name: string, args: unknown, id: number | string = 1) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  };
}

export const listCall = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
