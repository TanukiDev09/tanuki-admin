/** @jest-environment node */
import '../test-helpers/env';
import jwt from 'jsonwebtoken';
import {
  getResource,
  sha256,
  signToken,
  verifyPkce,
  verifyToken,
} from '../crypto';
import { generateInternalToken } from '@/lib/jwt';

const ORIGIN = 'https://tanuki.test';
const AUD = getResource(ORIGIN);

describe('tokens del conector', () => {
  it('acepta un token propio del tipo y la audiencia esperados', () => {
    const token = signToken(
      { sub: 'u1' },
      { kind: 'access', origin: ORIGIN, audience: AUD, expiresInSeconds: 60 }
    );
    expect(
      verifyToken<{ sub: string }>(token, 'access', ORIGIN, AUD)?.sub
    ).toBe('u1');
  });

  it('rechaza un token de otro tipo aunque la firma sea válida', () => {
    const token = signToken(
      { sub: 'u1' },
      { kind: 'code', origin: ORIGIN, audience: AUD, expiresInSeconds: 60 }
    );
    expect(verifyToken(token, 'access', ORIGIN, AUD)).toBeNull();
  });

  it('rechaza otra audiencia y otro emisor', () => {
    const token = signToken(
      { sub: 'u1' },
      { kind: 'access', origin: ORIGIN, audience: AUD, expiresInSeconds: 60 }
    );
    expect(verifyToken(token, 'access', ORIGIN, `${AUD}x`)).toBeNull();
    expect(
      verifyToken(
        token,
        'access',
        'https://otro.test',
        getResource('https://otro.test')
      )
    ).toBeNull();
  });

  it('rechaza un token vencido', () => {
    const token = signToken(
      { sub: 'u1', exp: Math.floor(Date.now() / 1000) - 10 },
      { kind: 'access', origin: ORIGIN, audience: AUD }
    );
    expect(verifyToken(token, 'access', ORIGIN, AUD)).toBeNull();
  });

  it('rechaza un token sin firma (alg none)', () => {
    const unsigned = jwt.sign(
      { sub: 'u1', tk: 'access', iss: ORIGIN, aud: AUD },
      '',
      { algorithm: 'none' }
    );
    expect(verifyToken(unsigned, 'access', ORIGIN, AUD)).toBeNull();
  });

  it('rechaza un token de sesión de la app usado como token del conector', () => {
    const appToken = generateInternalToken(
      { userId: 'u1', email: 'a@b.co', role: 'admin' },
      60
    );
    expect(verifyToken(appToken, 'access', ORIGIN, AUD)).toBeNull();
  });

  it('rechaza un token firmado con JWT_SECRET aunque traiga los campos del conector', () => {
    const forged = jwt.sign(
      { sub: 'u1', tk: 'access', fam: 'f', scope: 'tanuki:read' },
      process.env.JWT_SECRET as string,
      { issuer: ORIGIN, audience: AUD, expiresIn: 60 }
    );
    expect(verifyToken(forged, 'access', ORIGIN, AUD)).toBeNull();
  });
});

describe('PKCE', () => {
  const verifier = 'a'.repeat(64);
  it('acepta el verificador correcto', () => {
    expect(verifyPkce(verifier, sha256(verifier))).toBe(true);
  });
  it('rechaza un verificador distinto o demasiado corto', () => {
    expect(verifyPkce('b'.repeat(64), sha256(verifier))).toBe(false);
    expect(verifyPkce('short', sha256('short'))).toBe(false);
  });
});
