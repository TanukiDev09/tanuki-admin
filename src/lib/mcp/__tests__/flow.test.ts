/** @jest-environment node */
import '../test-helpers/env';
import { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';
import { hashSync } from 'bcryptjs';
import { grants, resetDb, users } from '../test-helpers/fakeDb';
import { sha256 } from '../crypto';
import { resetLoginGuardForTests } from '../loginGuard';
import { POST as registerPOST } from '@/app/api/oauth/register/route';
import { POST as tokenPOST } from '@/app/api/oauth/token/route';
import { POST as revokePOST } from '@/app/api/oauth/revoke/route';
import {
  GET as authorizeGET,
  POST as authorizePOST,
} from '@/app/oauth/authorize/route';
import { POST as mcpPOST, GET as mcpGET } from '@/app/api/mcp/route';
import { GET as summaryGET } from '@/app/api/finance/summary/route';

jest.mock('@/lib/mongodb', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/models/OAuthGrant', () => ({
  __esModule: true,
  default: jest.requireActual('../test-helpers/fakeDb').FakeOAuthGrant,
}));
jest.mock('@/models/User', () => ({
  __esModule: true,
  default: jest.requireActual('../test-helpers/fakeDb').FakeUser,
}));

jest.mock('@/app/api/finance/summary/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/finance/movements/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/invoices/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/debts/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/costcenters/stats/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/inventory/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/royalty-statements/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);
jest.mock('@/app/api/books/route', () =>
  jest.requireActual('../test-helpers/fakeDb').okRoute()
);

const ORIGIN = 'https://tanuki.test';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(50) + 'erificador-de-prueba';
const CHALLENGE = sha256(VERIFIER);
const PASSWORD = 'Clave-de-prueba-1';
const PASSWORD_HASH = hashSync(PASSWORD, 4);

let ipCounter = 0;
/** Cada petición sale de una IP distinta para no chocar con el límite de intentos. */
function nextIp(): string {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function req(
  path: string,
  init: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {}
): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: init.method ?? 'GET',
    body: init.body,
    headers: { 'x-forwarded-for': nextIp(), ...(init.headers ?? {}) },
  });
}

function form(values: Record<string, string>) {
  return {
    method: 'POST',
    body: new URLSearchParams(values).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  };
}

function addUser(id: string, role: string, isActive = true) {
  users.push({
    _id: id,
    email: `${id}@tanuki.test`,
    name: id,
    role,
    isActive,
    password: PASSWORD_HASH,
  });
}

async function register(redirect = CALLBACK): Promise<string> {
  const res = await registerPOST(
    req('/api/oauth/register', {
      method: 'POST',
      body: JSON.stringify({
        client_name: 'Claude',
        redirect_uris: [redirect],
      }),
    })
  );
  expect(res.status).toBe(201);
  return (await res.json()).client_id;
}

function authorizeFields(clientId: string, extra: Record<string, string> = {}) {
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

async function login(
  clientId: string,
  email: string,
  password = PASSWORD,
  extra: Record<string, string> = {}
) {
  return authorizePOST(
    req(
      '/oauth/authorize',
      form({
        ...authorizeFields(clientId, extra),
        email,
        password,
        decision: 'allow',
      })
    )
  );
}

async function getCode(clientId: string, email = 'lector@tanuki.test') {
  const res = await login(clientId, email);
  expect(res.status).toBe(303);
  const location = new URL(res.headers.get('location') as string);
  expect(location.origin + location.pathname).toBe(CALLBACK);
  expect(location.searchParams.get('state')).toBe('estado-123');
  expect(location.searchParams.get('iss')).toBe(ORIGIN);
  return location.searchParams.get('code') as string;
}

async function exchange(clientId: string, code: string, verifier = VERIFIER) {
  return tokenPOST(
    req(
      '/api/oauth/token',
      form({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_verifier: verifier,
      })
    )
  );
}

async function connect() {
  const clientId = await register();
  const code = await getCode(clientId);
  const res = await exchange(clientId, code);
  expect(res.status).toBe(200);
  return { clientId, code, tokens: await res.json() };
}

async function mcp(
  token: string | null,
  body: unknown,
  headers: Record<string, string> = {}
) {
  return mcpPOST(
    req('/api/mcp', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    })
  );
}

const listCall = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

beforeEach(() => {
  resetDb();
  resetLoginGuardForTests();
  jest.clearAllMocks();
  addUser('lector', 'viewer');
  addUser('jefe', 'admin');
  addUser('editor', 'user');
  addUser('inactivo', 'viewer', false);
});

describe('recorrido completo', () => {
  it('conecta, lista herramientas de solo lectura y consulta con los permisos del usuario', async () => {
    const { tokens } = await connect();
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.scope).toBe('tanuki:read');

    const init = await mcp(tokens.access_token, {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    });
    expect((await init.json()).result.protocolVersion).toBe('2025-06-18');

    const list = await (await mcp(tokens.access_token, listCall)).json();
    expect(list.result.tools).toHaveLength(8);
    for (const tool of list.result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
      expect(tool.inputSchema.type).toBe('object');
    }

    const call = await mcp(tokens.access_token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'resumen_financiero',
        arguments: { year: 2026, month: 12 },
      },
    });
    const callBody = await call.json();
    expect(callBody.result.isError).toBeUndefined();

    const inner = (summaryGET as jest.Mock).mock.calls[0][0] as NextRequest;
    expect(inner.method).toBe('GET');
    expect(inner.nextUrl.searchParams.get('year')).toBe('2026');
    expect(inner.nextUrl.searchParams.get('month')).toBe('12');
    const innerToken = (inner.headers.get('authorization') as string).slice(7);
    const payload = jwt.verify(
      innerToken,
      process.env.JWT_SECRET as string
    ) as {
      userId: string;
      role: string;
      exp: number;
    };
    expect(payload.userId).toBe('lector');
    expect(payload.role).toBe('viewer');
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(60);
  });

  it('responde 202 a una notificación', async () => {
    const { tokens } = await connect();
    const res = await mcp(tokens.access_token, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(res.status).toBe(202);
  });
});

describe('ataques al servidor MCP', () => {
  it('sin token responde 401 con la dirección de descubrimiento', async () => {
    const res = await mcp(null, listCall);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`
    );
  });

  it('rechaza un token de sesión de la app (incluso de admin)', async () => {
    const appToken = jwt.sign(
      { userId: 'jefe', email: 'jefe@tanuki.test', role: 'admin' },
      process.env.JWT_SECRET as string,
      { expiresIn: '7d' }
    );
    const res = await mcp(appToken, listCall);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('rechaza un token alterado', async () => {
    const { tokens } = await connect();
    const res = await mcp(`${tokens.access_token}x`, listCall);
    expect(res.status).toBe(401);
  });

  it('no acepta la cookie de sesión del navegador', async () => {
    const { tokens } = await connect();
    const res = await mcp(tokens.access_token, listCall, {
      cookie: 'token=abc',
    });
    expect(res.status).toBe(400);
  });

  it('rechaza peticiones desde otro sitio web (Origin)', async () => {
    const { tokens } = await connect();
    const res = await mcp(tokens.access_token, listCall, {
      origin: 'https://evil.example',
    });
    expect(res.status).toBe(403);
  });

  it('rechaza versiones de protocolo desconocidas, lotes y JSON roto', async () => {
    const { tokens } = await connect();
    expect(
      (
        await mcp(tokens.access_token, listCall, {
          'mcp-protocol-version': '1999-01-01',
        })
      ).status
    ).toBe(400);
    expect((await mcp(tokens.access_token, [listCall])).status).toBe(400);
    const broken = await mcpPOST(
      req('/api/mcp', {
        method: 'POST',
        body: '{no es json',
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })
    );
    expect(broken.status).toBe(400);
  });

  it('rechaza peticiones demasiado grandes', async () => {
    const { tokens } = await connect();
    const res = await mcp(tokens.access_token, {
      ...listCall,
      params: { relleno: 'x'.repeat(70 * 1024) },
    });
    expect(res.status).toBe(413);
  });

  it('no deja pasar filtros fuera de la lista ni herramientas inventadas', async () => {
    const { tokens } = await connect();
    const extra = await (
      await mcp(tokens.access_token, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'facturas',
          arguments: { sortField: 'password', $where: 'sleep(1000)' },
        },
      })
    ).json();
    expect(extra.result.isError).toBe(true);

    const injected = await (
      await mcp(tokens.access_token, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'movimientos', arguments: { category: { $ne: null } } },
      })
    ).json();
    expect(injected.result.isError).toBe(true);

    const unknown = await (
      await mcp(tokens.access_token, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'borrar_movimiento', arguments: {} },
      })
    ).json();
    expect(unknown.error.code).toBe(-32602);
  });

  it('solo acepta POST', async () => {
    expect(mcpGET().status).toBe(405);
  });

  it('deja de aceptar el token cuando el usuario se desactiva', async () => {
    const { tokens } = await connect();
    users.find((u) => u._id === 'lector')!.isActive = false;
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });

  it('deja de aceptar el token cuando el usuario pasa a admin', async () => {
    const { tokens } = await connect();
    users.find((u) => u._id === 'lector')!.role = 'admin';
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });
});

describe('ataques a la pantalla «Conectar»', () => {
  it('no muestra la pantalla ni redirige si la dirección de retorno no es de Claude', async () => {
    const clientId = await register();
    const params = new URLSearchParams(
      authorizeFields(clientId, { redirect_uri: 'https://evil.example/cb' })
    );
    const res = authorizeGET(req(`/oauth/authorize?${params}`));
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('exige PKCE con S256', async () => {
    const clientId = await register();
    const cases: Array<Record<string, string>> = [
      { code_challenge_method: 'plain' },
      { code_challenge: '' },
    ];
    for (const extra of cases) {
      const params = new URLSearchParams(authorizeFields(clientId, extra));
      expect(authorizeGET(req(`/oauth/authorize?${params}`)).status).toBe(400);
    }
  });

  it('rechaza pedir otro recurso u otro permiso', async () => {
    const clientId = await register();
    const cases: Array<Record<string, string>> = [
      { resource: 'https://evil.example/api/mcp' },
      { scope: 'tanuki:write' },
    ];
    for (const extra of cases) {
      const params = new URLSearchParams(authorizeFields(clientId, extra));
      expect(authorizeGET(req(`/oauth/authorize?${params}`)).status).toBe(400);
    }
  });

  it('escapa lo que llega en la dirección (sin inyección de HTML)', async () => {
    const clientId = await register();
    const params = new URLSearchParams(
      authorizeFields(clientId, { state: '"><script>alert(1)</script>' })
    );
    const res = authorizeGET(req(`/oauth/authorize?${params}`));
    const body = await res.text();
    expect(body).not.toContain('<script>');
    expect(body).toContain('&quot;&gt;&lt;script&gt;');
    expect(res.headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'"
    );
  });

  it('rechaza contraseña incorrecta y correo inexistente con el mismo mensaje', async () => {
    const clientId = await register();
    const wrong = await (
      await login(clientId, 'lector@tanuki.test', 'mala')
    ).text();
    const missing = await (await login(clientId, 'nadie@tanuki.test')).text();
    expect(wrong).toContain('Correo o contraseña incorrectos.');
    expect(missing).toContain('Correo o contraseña incorrectos.');
  });

  it.each(['jefe', 'editor', 'inactivo'])(
    'no deja conectar al usuario %s (solo «viewer» activo)',
    async (id) => {
      const clientId = await register();
      const res = await login(clientId, `${id}@tanuki.test`);
      expect(res.status).toBe(401);
      expect(res.headers.get('location')).toBeNull();
    }
  );

  it('bloquea intentos repetidos contra el mismo correo', async () => {
    const clientId = await register();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push(
        (await login(clientId, 'lector@tanuki.test', 'mala')).status
      );
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it('al cancelar devuelve access_denied sin código', async () => {
    const clientId = await register();
    const res = await authorizePOST(
      req(
        '/oauth/authorize',
        form({ ...authorizeFields(clientId), decision: 'cancel' })
      )
    );
    const location = new URL(res.headers.get('location') as string);
    expect(location.searchParams.get('error')).toBe('access_denied');
    expect(location.searchParams.get('code')).toBeNull();
  });
});

describe('ataques al canje de tokens', () => {
  it('rechaza un verificador PKCE equivocado', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const res = await exchange(clientId, code, 'x'.repeat(60));
    expect((await res.json()).error).toBe('invalid_grant');
  });

  it('rechaza el código si lo presenta otro cliente', async () => {
    const clientId = await register();
    const other = await register('http://localhost:9999/callback');
    const code = await getCode(clientId);
    const res = await exchange(other, code);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('un código usado dos veces se rechaza y revoca la sesión que abrió', async () => {
    const { clientId, code, tokens } = await connect();
    const again = await exchange(clientId, code);
    expect((await again.json()).error).toBe('invalid_grant');
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });

  it('el token de renovación rota y un token viejo reutilizado revoca la sesión', async () => {
    const { clientId, tokens } = await connect();
    const refresh = (token: string) =>
      tokenPOST(
        req(
          '/api/oauth/token',
          form({
            grant_type: 'refresh_token',
            refresh_token: token,
            client_id: clientId,
          })
        )
      );

    const first = await (await refresh(tokens.refresh_token)).json();
    expect(first.refresh_token).not.toBe(tokens.refresh_token);
    expect((await mcp(first.access_token, listCall)).status).toBe(200);

    // Pasado el margen de gracia, el token viejo vale como robo.
    grants[0].rotatedAt = new Date(Date.now() - 5 * 60 * 1000);
    const reused = await refresh(tokens.refresh_token);
    expect((await reused.json()).error).toBe('invalid_grant');
    expect((await mcp(first.access_token, listCall)).status).toBe(401);
    expect((await (await refresh(first.refresh_token)).json()).error).toBe(
      'invalid_grant'
    );
  });

  it('solo acepta el cuerpo como formulario', async () => {
    const res = await tokenPOST(
      req('/api/oauth/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code' }),
        headers: { 'content-type': 'application/json' },
      })
    );
    expect((await res.json()).error).toBe('invalid_request');
  });

  it('la revocación cierra la sesión', async () => {
    const { tokens } = await connect();
    const res = await revokePOST(
      req('/api/oauth/revoke', form({ token: tokens.refresh_token }))
    );
    expect(res.status).toBe(200);
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });
});
