/** @jest-environment node */
import '../test-helpers/env';
import {
  isAllowedRedirectUri,
  matchesRedirectUri,
  parseClientId,
  registerClient,
} from '../clients';

const ORIGIN = 'https://tanuki.test';

describe('direcciones de retorno permitidas', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback',
    'https://claude.com/api/mcp/auth_callback',
    'claude://claude.ai/mcp-auth-callback/sdk',
    'http://localhost:51234/callback',
    'http://127.0.0.1:8080/oauth/callback',
  ])('acepta %s', (uri) => expect(isAllowedRedirectUri(uri)).toBe(true));

  it.each([
    'https://evil.example/callback',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://claude.ai/api/mcp/auth_callback/../../evil',
    'https://claude.ai/otra-ruta',
    'http://claude.ai/api/mcp/auth_callback',
    'https://localhost:3000/callback',
    'http://user:pass@localhost:3000/callback',
    'http://localhost.evil.example/callback',
    'claude://evil/mcp-auth-callback/sdk',
    'javascript:alert(1)',
    '',
  ])('rechaza %s', (uri) => expect(isAllowedRedirectUri(uri)).toBe(false));
});

describe('registro de clientes', () => {
  it('registra un cliente de Claude y lo reconoce después', () => {
    const result = registerClient(
      {
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      },
      ORIGIN
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const client = parseClientId(result.body.client_id as string, ORIGIN);
    expect(client?.redirectUris).toEqual([
      'https://claude.ai/api/mcp/auth_callback',
    ]);
  });

  it('rechaza un cliente que pide devolver el código a otro sitio', () => {
    const result = registerClient(
      { redirect_uris: ['https://evil.example/cb'] },
      ORIGIN
    );
    expect(result).toMatchObject({ ok: false, error: 'invalid_redirect_uri' });
  });

  it('rechaza clientes con secreto o datos raros', () => {
    expect(
      registerClient(
        {
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'client_secret_post',
        },
        ORIGIN
      ).ok
    ).toBe(false);
    expect(registerClient('no es un objeto', ORIGIN).ok).toBe(false);
  });

  it('no acepta un client_id alterado ni uno de otro servidor', () => {
    const result = registerClient(
      { redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] },
      ORIGIN
    );
    if (!result.ok) throw new Error('registro falló');
    const id = result.body.client_id as string;
    expect(parseClientId(`${id}x`, ORIGIN)).toBeNull();
    expect(parseClientId(id, 'https://otro.test')).toBeNull();
  });

  it('para loopback acepta cualquier puerto pero no otra ruta', () => {
    const result = registerClient(
      { redirect_uris: ['http://localhost:4000/callback'] },
      ORIGIN
    );
    if (!result.ok) throw new Error('registro falló');
    const client = parseClientId(result.body.client_id as string, ORIGIN)!;
    expect(matchesRedirectUri(client, 'http://localhost:5555/callback')).toBe(
      true
    );
    expect(matchesRedirectUri(client, 'http://localhost:5555/otra')).toBe(
      false
    );
    expect(matchesRedirectUri(client, 'http://127.0.0.1:4000/callback')).toBe(
      false
    );
  });
});
