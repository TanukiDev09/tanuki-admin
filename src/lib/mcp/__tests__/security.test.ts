/** @jest-environment node */
/**
 * Pruebas de seguridad del conector de Claude: OAuth, permisos, solo
 * lectura, inyecciones, límites de intentos, cabeceras y fugas de datos en
 * errores y registros. Corren contra las rutas reales con la base simulada.
 */
import '../test-helpers/env';
import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { hashSync } from 'bcryptjs';
import { grants, loginFailures, resetDb, users } from '../test-helpers/fakeDb';
import {
  addUser,
  CALLBACK,
  connect,
  exchange,
  form,
  getCode,
  listCall,
  login,
  mcp,
  ORIGIN,
  PASSWORD,
  refresh,
  register,
  req,
  seedUsers,
  toolCall,
} from '../test-helpers/harness';
import { getResource, sha256, signToken } from '../crypto';
import { escapeRegex } from '../tools';
import { verifyToken as verifyAppToken } from '@/lib/jwt';
import { POST as registerPOST } from '@/app/api/oauth/register/route';
import { POST as tokenPOST } from '@/app/api/oauth/token/route';
import { GET as authorizeGET } from '@/app/oauth/authorize/route';
import { GET as summaryGET } from '@/app/api/finance/summary/route';
import { GET as movementsGET } from '@/app/api/finance/movements/route';
import { GET as inventoryGET } from '@/app/api/inventory/route';

jest.mock('@/lib/mongodb', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/models/OAuthGrant', () => ({
  __esModule: true,
  default: jest.requireActual('../test-helpers/fakeDb').FakeOAuthGrant,
}));
jest.mock('@/models/OAuthLoginFailure', () => ({
  __esModule: true,
  default: jest.requireActual('../test-helpers/fakeDb').FakeOAuthLoginFailure,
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

const RESOURCE = getResource(ORIGIN);
const logged: string[] = [];

beforeEach(() => {
  resetDb();
  jest.clearAllMocks();
  seedUsers();
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(
        args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')
      );
    });
  }
});

afterEach(() => jest.restoreAllMocks());

async function body(res: Response) {
  return res.json();
}

/* ------------------------------------------------------------------ */
/* 1. OAuth: registro, direcciones de retorno, PKCE, códigos y tokens  */
/* ------------------------------------------------------------------ */

describe('OAuth: registro de clientes', () => {
  async function tryRegister(payload: unknown) {
    return registerPOST(
      req('/api/oauth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
    );
  }

  it.each([
    ['más de 5 direcciones', { redirect_uris: Array(6).fill(CALLBACK) }],
    [
      'nombre de más de 100 caracteres',
      { redirect_uris: [CALLBACK], client_name: 'x'.repeat(101) },
    ],
    ['javascript:', { redirect_uris: ['javascript:alert(1)'] }],
    ['data:', { redirect_uris: ['data:text/html,hola'] }],
    ['file:', { redirect_uris: ['file:///etc/passwd'] }],
    [
      'http a claude.ai',
      { redirect_uris: ['http://claude.ai/api/mcp/auth_callback'] },
    ],
    ['sin direcciones', { redirect_uris: [] }],
    [
      'tipo de concesión implícita',
      { redirect_uris: [CALLBACK], grant_types: ['implicit'] },
    ],
    [
      'respuesta token',
      { redirect_uris: [CALLBACK], response_types: ['token'] },
    ],
  ])('rechaza %s', async (_name, payload) => {
    expect((await tryRegister(payload)).status).toBe(400);
  });

  it('no guarda nada en la base al registrar (no se puede llenar la base con registros)', async () => {
    for (let i = 0; i < 5; i += 1) await register();
    expect(grants).toHaveLength(0);
  });

  it('un client_id emitido para otro dominio no sirve aquí', async () => {
    const foreign = signToken(
      { ru: [CALLBACK], cn: 'Claude' },
      {
        kind: 'client',
        origin: 'https://evil.example',
        audience: 'https://evil.example/oauth/client',
      }
    );
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: foreign,
      redirect_uri: CALLBACK,
      code_challenge: sha256('x'.repeat(50)),
      code_challenge_method: 'S256',
    });
    expect(authorizeGET(req(`/oauth/authorize?${params}`)).status).toBe(400);
  });
});

describe('OAuth: autorización', () => {
  it('devuelve state e iss a Claude (protección contra mezcla de servidores)', async () => {
    const clientId = await register();
    const res = await login(clientId, 'lector@tanuki.test');
    const location = new URL(res.headers.get('location') as string);
    expect(location.origin + location.pathname).toBe(CALLBACK);
    expect(location.searchParams.get('state')).toBe('estado-123');
    expect(location.searchParams.get('iss')).toBe(ORIGIN);
  });

  it('rechaza el flujo implícito (response_type=token)', async () => {
    const clientId = await register();
    const res = await login(clientId, 'lector@tanuki.test', PASSWORD, {
      response_type: 'token',
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });

  it('no devuelve la contraseña en la página cuando falla', async () => {
    const clientId = await register();
    const secret = 'Contraseña-Equivocada-99';
    const html = await (
      await login(clientId, 'lector@tanuki.test', secret)
    ).text();
    expect(html).not.toContain(secret);
  });

  it('rechaza un usuario viewer con contraseña débil, pero solo tras verificarla', async () => {
    const weak = 'Abcdefgh1';
    addUser('debil', 'viewer', true, hashSync(weak, 4));
    const clientId = await register();

    const wrong = await (
      await login(clientId, 'debil@tanuki.test', 'otra')
    ).text();
    expect(wrong).toContain('Correo o contraseña incorrectos.');
    expect(wrong).not.toContain('débil');

    const res = await login(clientId, 'debil@tanuki.test', weak);
    expect(res.status).toBe(401);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).toContain('demasiado débil');
  });
});

describe('OAuth: canje de códigos', () => {
  it('rechaza un código vencido', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const payload = JSON.parse(
      Buffer.from(code.split('.')[1], 'base64url').toString()
    );
    const { sub, cid, ru, cc, scope } = payload;
    const expired = signToken(
      { sub, cid, ru, cc, scope, exp: Math.floor(Date.now() / 1000) - 1 },
      {
        kind: 'code',
        origin: ORIGIN,
        audience: `${ORIGIN}/oauth/code`,
        jwtid: 'vencido',
      }
    );
    expect((await body(await exchange(clientId, expired))).error).toBe(
      'invalid_grant'
    );
  });

  it('rechaza un código alterado (cambiar el usuario dentro del código)', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const [h, p, sig] = code.split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
    payload.sub = 'jefe';
    const forged = `${h}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`;
    expect((await body(await exchange(clientId, forged))).error).toBe(
      'invalid_grant'
    );
  });

  it('rechaza el código con otra dirección de retorno', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const res = await exchange(clientId, code, undefined, {
      redirect_uri: 'https://claude.com/api/mcp/auth_callback',
    });
    expect((await body(res)).error).toBe('invalid_grant');
  });

  it('rechaza el canje sin verificador PKCE', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const res = await tokenPOST(
      req(
        '/api/oauth/token',
        form({
          grant_type: 'authorization_code',
          code,
          client_id: clientId,
          redirect_uri: CALLBACK,
        })
      )
    );
    expect((await body(res)).error).toBe('invalid_grant');
  });

  it('rechaza pedir el token para otro recurso', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const res = await exchange(clientId, code, undefined, {
      resource: 'https://evil.example/api/mcp',
    });
    expect((await body(res)).error).toBe('invalid_target');
  });

  it.each([
    'password',
    'client_credentials',
    'urn:ietf:params:oauth:grant-type:device_code',
  ])('no admite la concesión %s', async (grantType) => {
    const res = await tokenPOST(
      req(
        '/api/oauth/token',
        form({
          grant_type: grantType,
          username: 'lector@tanuki.test',
          password: PASSWORD,
        })
      )
    );
    expect((await body(res)).error).toBe('unsupported_grant_type');
  });

  it('las respuestas de tokens no se guardan en caché', async () => {
    const clientId = await register();
    const code = await getCode(clientId);
    const res = await exchange(clientId, code);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('pragma')).toBe('no-cache');
  });
});

describe('OAuth: tokens de acceso y de renovación', () => {
  function forgeAccess(
    overrides: Record<string, unknown>,
    expiresInSeconds = 600
  ) {
    return signToken(
      {
        sub: 'lector',
        fam: grants[0].familyId,
        cid: grants[0].clientIdHash,
        scope: 'tanuki:read',
        ...overrides,
      },
      { kind: 'access', origin: ORIGIN, audience: RESOURCE, expiresInSeconds }
    );
  }

  it('un token de acceso vencido no sirve', async () => {
    await connect();
    const expired = forgeAccess({ exp: Math.floor(Date.now() / 1000) - 5 }, 0);
    expect((await mcp(expired, listCall)).status).toBe(401);
  });

  it('un token con otro permiso (escritura) no sirve', async () => {
    await connect();
    expect(
      (await mcp(forgeAccess({ scope: 'tanuki:write' }), listCall)).status
    ).toBe(401);
  });

  it('un token que no corresponde a su sesión (otro usuario u otro cliente) no sirve', async () => {
    await connect();
    expect((await mcp(forgeAccess({ sub: 'jefe' }), listCall)).status).toBe(
      401
    );
    expect((await mcp(forgeAccess({ cid: 'otro' }), listCall)).status).toBe(
      401
    );
  });

  it('el token de Claude no sirve como sesión de la app (ni para leer ni para escribir)', async () => {
    const { tokens } = await connect();
    expect(verifyAppToken(tokens.access_token)).toBeNull();
  });

  it('no acepta el token en la dirección (query string) ni con otro esquema', async () => {
    const { tokens } = await connect();
    expect(
      (
        await mcp(
          null,
          listCall,
          {},
          `/api/mcp?access_token=${tokens.access_token}`
        )
      ).status
    ).toBe(401);
    expect(
      (
        await mcp(null, listCall, {
          authorization: `Basic ${tokens.access_token}`,
        })
      ).status
    ).toBe(401);
  });

  it('el token de renovación solo sirve a su propio cliente', async () => {
    const { tokens } = await connect();
    const other = await register('http://localhost:7000/callback');
    expect((await body(await refresh(other, tokens.refresh_token))).error).toBe(
      'invalid_grant'
    );
  });

  it('un token de renovación inventado o mal formado no sirve', async () => {
    const { clientId } = await connect();
    for (const bad of ['', 'abc', 'a.b.c', `${'x'.repeat(300)}.y`]) {
      expect((await body(await refresh(clientId, bad))).error).toBe(
        'invalid_grant'
      );
    }
  });

  it('repetir la renovación al instante (falla de red) no cierra la sesión', async () => {
    const { clientId, tokens } = await connect();
    const first = await body(await refresh(clientId, tokens.refresh_token));
    const repeat = await refresh(clientId, tokens.refresh_token);
    expect((await body(repeat)).error).toBe('invalid_grant');
    expect((await mcp(first.access_token, listCall)).status).toBe(200);
  });

  it('un token de renovación vencido no sirve', async () => {
    const { clientId, tokens } = await connect();
    grants[0].refreshExpiresAt = new Date(Date.now() - 1000);
    expect(
      (await body(await refresh(clientId, tokens.refresh_token))).error
    ).toBe('invalid_grant');
  });

  it('la base guarda solo el hash del token de renovación', async () => {
    const { tokens } = await connect();
    const secret = tokens.refresh_token.split('.')[1];
    expect(JSON.stringify(grants)).not.toContain(secret);
    expect(JSON.stringify(grants)).not.toContain(tokens.access_token);
  });
});

/* ------------------------------------------------------------------ */
/* 2. Permisos y solo lectura                                          */
/* ------------------------------------------------------------------ */

describe('Permisos', () => {
  it('si el usuario se borra, el token deja de servir', async () => {
    const { tokens } = await connect();
    users.splice(
      users.findIndex((u) => u._id === 'lector'),
      1
    );
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });

  it('si el usuario pasa a rol «user» (puede escribir), el token deja de servir', async () => {
    const { tokens } = await connect();
    users.find((u) => u._id === 'lector')!.role = 'user';
    expect((await mcp(tokens.access_token, listCall)).status).toBe(401);
  });

  it('si el usuario se desactiva, no puede renovar y su sesión queda revocada', async () => {
    const { clientId, tokens } = await connect();
    users.find((u) => u._id === 'lector')!.isActive = false;
    expect(
      (await body(await refresh(clientId, tokens.refresh_token))).error
    ).toBe('invalid_grant');
    expect(grants[0].revokedReason).toBe('user_not_allowed');
  });

  it('un 403 de la ruta interna se traduce a falta de permiso, sin pasar datos', async () => {
    const { tokens } = await connect();
    (summaryGET as jest.Mock).mockResolvedValueOnce(
      Response.json({ error: 'secreto interno' }, { status: 403 })
    );
    const res = await body(
      await mcp(tokens.access_token, toolCall('resumen_financiero', {}))
    );
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain('permiso de lectura');
    expect(res.result.content[0].text).not.toContain('secreto');
  });
});

describe('Solo lectura', () => {
  const read = (file: string) =>
    readFileSync(path.join(process.cwd(), file), 'utf8');

  it('las herramientas solo importan funciones GET de las rutas', () => {
    const source = read('src/lib/mcp/tools.ts');
    const routeImports =
      source.match(/import \{[^}]+\} from '@\/app\/api\/[^']+'/g) ?? [];
    expect(routeImports).toHaveLength(8);
    for (const line of routeImports) {
      expect(line).toMatch(/^import \{ GET as \w+ \} from/);
    }
    expect(source).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b/);
  });

  it.each([
    'src/app/api/finance/summary/route.ts',
    'src/app/api/finance/movements/route.ts',
    'src/app/api/invoices/route.ts',
    'src/app/api/debts/route.ts',
    'src/app/api/costcenters/stats/route.ts',
    'src/app/api/inventory/route.ts',
    'src/app/api/royalty-statements/route.ts',
    'src/app/api/books/route.ts',
  ])('la función GET de %s no escribe en la base', (file) => {
    const source = read(file);
    const start = source.indexOf('export async function GET');
    expect(start).toBeGreaterThanOrEqual(0);
    const next = source.indexOf('\nexport ', start + 1);
    const getBody = source.slice(start, next === -1 ? undefined : next);
    expect(getBody).not.toMatch(
      /\.(save|create|insertMany|insertOne|updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|findOneAndDelete|findByIdAndDelete|deleteOne|deleteMany|replaceOne|bulkWrite)\(/
    );
  });

  it('cada llamada interna es GET y lleva un token de 60 segundos del usuario conectado', async () => {
    const { tokens } = await connect();
    await mcp(tokens.access_token, toolCall('movimientos', {}));
    const inner = (movementsGET as jest.Mock).mock.calls[0][0] as NextRequest;
    expect(inner.method).toBe('GET');
    const appToken = (inner.headers.get('authorization') as string).slice(7);
    const payload = verifyAppToken(appToken)!;
    expect(payload.userId).toBe('lector');
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(60);
  });

  it('ningún método de MCP permite escribir (solo initialize, ping y herramientas)', async () => {
    const { tokens } = await connect();
    for (const method of [
      'resources/write',
      'tools/create',
      'sampling/createMessage',
      'logging/setLevel',
    ]) {
      const res = await body(
        await mcp(tokens.access_token, { jsonrpc: '2.0', id: 1, method })
      );
      expect(res.error.code).toBe(-32601);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 3. Inyecciones                                                      */
/* ------------------------------------------------------------------ */

describe('Inyecciones en las consultas', () => {
  const operatorPayloads: Array<[string, Record<string, unknown>]> = [
    ['movimientos', { search: { $regex: '.*' } }],
    ['movimientos', { costCenter: { $ne: null } }],
    ['movimientos', { paymentChannel: ['a', 'b'] }],
    ['movimientos', { category: 'abc' }],
    ['movimientos', { startDate: '2026-13-45' }],
    ['movimientos', { limit: 1000 }],
    ['movimientos', { page: -1 }],
    ['facturas', { status: { $in: ['Paid'] } }],
    ['facturas', { bookId: '0'.repeat(25) }],
    ['resumen_financiero', { costCenter: { $gt: '' } }],
    ['resumen_financiero', { account: { $where: 'sleep(5000)' } }],
    ['resumen_financiero', { month: 13, year: 2026 }],
    ['cuentas_por_cobrar_y_pagar', { type: { $ne: 'x' } }],
    ['cuentas_por_cobrar_y_pagar', { status: Array(5).fill('Pendiente') }],
    ['inventario', { warehouseId: "' || 1==1 || '" }],
    ['liquidaciones_de_regalias', { creatorId: { $exists: true } }],
    ['libros', { search: 'x'.repeat(101) }],
  ];

  it.each(operatorPayloads)('%s rechaza %j', async (name, args) => {
    const { tokens } = await connect();
    const res = await body(
      await mcp(tokens.access_token, toolCall(name, args))
    );
    expect(res.result.isError).toBe(true);
  });

  it('rechaza claves de contaminación de prototipos', async () => {
    const { tokens } = await connect();
    const raw = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"movimientos","arguments":{"__proto__":{"admin":true}}}}`;
    const res = await body(await mcp(tokens.access_token, raw));
    expect(res.result.isError).toBe(true);
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  });

  it('la búsqueda de texto se envía escapada a las rutas que la usan como expresión regular', async () => {
    const { tokens } = await connect();
    const evil = '(a+)+$';
    await mcp(tokens.access_token, toolCall('movimientos', { search: evil }));
    const inner = (movementsGET as jest.Mock).mock.calls[0][0] as NextRequest;
    const sent = inner.nextUrl.searchParams.get('search') as string;
    expect(sent).toBe(escapeRegex(evil));
    expect(new RegExp(sent).test(evil)).toBe(true);
    expect(new RegExp(sent).test('aaaa')).toBe(false);
  });

  it('en inventario (que busca texto literal) la búsqueda va sin escapar', async () => {
    const { tokens } = await connect();
    await mcp(
      tokens.access_token,
      toolCall('inventario', { search: 'Indigno (2.ª ed.)' })
    );
    const inner = (inventoryGET as jest.Mock).mock.calls[0][0] as NextRequest;
    expect(inner.nextUrl.searchParams.get('search')).toBe('Indigno (2.ª ed.)');
  });

  it('no deja añadir filtros por la dirección ni sobrescribir los fijos', async () => {
    const { tokens } = await connect();
    await mcp(
      tokens.access_token,
      toolCall('resumen_financiero', { year: 2026 }),
      {},
      '/api/mcp?limit=100000&groupBy=book'
    );
    const inner = (summaryGET as jest.Mock).mock.calls[0][0] as NextRequest;
    expect(inner.nextUrl.searchParams.get('limit')).toBe('10');
    expect(inner.nextUrl.searchParams.get('groupBy')).toBeNull();
  });

  it.each([
    [
      'id como objeto',
      { jsonrpc: '2.0', id: { a: 1 }, method: 'tools/list' },
      -32600,
    ],
    [
      'params como lista',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: ['x'] },
      -32602,
    ],
    [
      'sin nombre de herramienta',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} },
      -32602,
    ],
    [
      'herramienta con ruta',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: '../../users' },
      },
      -32602,
    ],
    [
      'versión JSON-RPC equivocada',
      { jsonrpc: '1.0', id: 1, method: 'tools/list' },
      -32600,
    ],
  ])('rechaza mensajes JSON-RPC malformados: %s', async (_n, message, code) => {
    const { tokens } = await connect();
    const res = await body(await mcp(tokens.access_token, message));
    expect(res.error.code).toBe(code);
  });
});

/* ------------------------------------------------------------------ */
/* 4. Límites de intentos                                              */
/* ------------------------------------------------------------------ */

describe('Límites de intentos', () => {
  it('bloquea a una misma IP tras 10 intentos por minuto', async () => {
    const clientId = await register();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push(
        (await login(clientId, `n${i}@tanuki.test`, 'mala', {}, '203.0.113.7'))
          .status
      );
    }
    expect(statuses[10]).toBe(429);
  });

  it('el bloqueo por correo vive en la base: vale para todas las instancias del servidor', async () => {
    const clientId = await register();
    for (let i = 0; i < 10; i += 1) {
      await login(clientId, 'lector@tanuki.test', 'mala');
    }
    expect(loginFailures).toHaveLength(10);
    expect(JSON.stringify(loginFailures)).not.toContain('lector@tanuki.test');
    const blocked = await login(clientId, 'lector@tanuki.test');
    expect(blocked.status).toBe(429);
  });

  it('un inicio de sesión correcto limpia los fallos anteriores', async () => {
    const clientId = await register();
    for (let i = 0; i < 3; i += 1)
      await login(clientId, 'lector@tanuki.test', 'mala');
    expect((await login(clientId, 'lector@tanuki.test')).status).toBe(303);
    expect(loginFailures).toHaveLength(0);
  });

  it('limita el registro y el canje de tokens desde una misma IP', async () => {
    const ip = '198.51.100.9';
    let lastRegister = 0;
    for (let i = 0; i < 21; i += 1) {
      lastRegister = (
        await registerPOST(
          new NextRequest(`${ORIGIN}/api/oauth/register`, {
            method: 'POST',
            body: JSON.stringify({ redirect_uris: [CALLBACK] }),
            headers: { 'x-forwarded-for': ip },
          })
        )
      ).status;
    }
    expect(lastRegister).toBe(429);

    let lastToken = 0;
    for (let i = 0; i < 31; i += 1) {
      lastToken = (
        await tokenPOST(
          req('/api/oauth/token', form({ grant_type: 'password' }, ip))
        )
      ).status;
    }
    expect(lastToken).toBe(429);
  });
});

/* ------------------------------------------------------------------ */
/* 5. Cabeceras, CORS y fugas en errores y registros                   */
/* ------------------------------------------------------------------ */

describe('Cabeceras y CORS', () => {
  it('ninguna respuesta habilita CORS (otro sitio web no puede leerla)', async () => {
    const { clientId, tokens } = await connect();
    const responses = [
      await mcp(tokens.access_token, listCall, { origin: ORIGIN }),
      await mcp(null, listCall),
      await refresh(clientId, tokens.refresh_token),
    ];
    for (const res of responses) {
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('las respuestas del servidor MCP no se guardan en caché', async () => {
    const { tokens } = await connect();
    expect(
      (await mcp(tokens.access_token, listCall)).headers.get('cache-control')
    ).toContain('no-store');
  });

  it('la pantalla «Conectar» no ejecuta scripts ni se deja incrustar', async () => {
    const clientId = await register();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: sha256('y'.repeat(50)),
      code_challenge_method: 'S256',
    });
    const res = authorizeGET(req(`/oauth/authorize?${params}`));
    const csp = res.headers.get('content-security-policy') as string;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('script-src');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).not.toMatch(/<script/i);
  });
});

describe('Fugas en errores y registros', () => {
  it('un error interno de la base no llega a Claude', async () => {
    const { tokens } = await connect();
    (summaryGET as jest.Mock).mockResolvedValueOnce(
      Response.json(
        {
          message:
            'MongoServerError: connection to cluster0.secreto.mongodb.net failed',
        },
        { status: 500 }
      )
    );
    const res = await body(
      await mcp(tokens.access_token, toolCall('resumen_financiero', {}))
    );
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).not.toMatch(/Mongo|cluster|secreto/);
  });

  it('una excepción en una herramienta no muestra el detalle a Claude', async () => {
    const { tokens } = await connect();
    (summaryGET as jest.Mock).mockRejectedValueOnce(
      new Error('MONGODB_URI=mongodb+srv://usuario:clave@cluster')
    );
    const res = await body(
      await mcp(tokens.access_token, toolCall('resumen_financiero', {}))
    );
    expect(res.error.message).toBe('Error interno al consultar los datos.');
    expect(JSON.stringify(res)).not.toContain('clave');
  });

  it('los registros del servidor nunca contienen contraseñas, códigos ni tokens', async () => {
    const clientId = await register();
    await login(clientId, 'lector@tanuki.test', 'Clave-Mala-Secreta-1');
    const { clientId: c2, code, tokens } = await connect();
    await exchange(c2, code); // código reutilizado: genera aviso de seguridad
    await refresh(c2, tokens.refresh_token);

    const all = logged.join('\n');
    expect(all).toContain('[OAuth]');
    for (const secret of [
      PASSWORD,
      'Clave-Mala-Secreta-1',
      code,
      tokens.access_token,
      tokens.refresh_token,
      tokens.refresh_token.split('.')[1],
      'lector@tanuki.test',
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it('los errores de OAuth no repiten lo que se envió', async () => {
    const res = await tokenPOST(
      req(
        '/api/oauth/token',
        form({
          grant_type: 'authorization_code',
          code: '<script>alert(1)</script>',
          client_id: 'x',
        })
      )
    );
    expect(JSON.stringify(await body(res))).not.toContain('<script>');
  });
});
