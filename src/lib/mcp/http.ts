import { NextRequest, NextResponse } from 'next/server';
import { MAX_BODY_BYTES } from './config';

/** Origen público con el que se emiten y comprueban los tokens. */
export function getRequestOrigin(request: NextRequest): string {
  return request.nextUrl.origin;
}

export function getClientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || 'unknown';
}

export class BodyTooLargeError extends Error {}

/** Lee el cuerpo como texto con un tope de tamaño. */
export async function readLimitedText(request: NextRequest): Promise<string> {
  const declared = Number(request.headers.get('content-length') || '0');
  if (declared > MAX_BODY_BYTES) throw new BodyTooLargeError();
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new BodyTooLargeError();
  return text;
}

export function oauthError(
  error: string,
  description: string,
  status = 400
): NextResponse {
  return NextResponse.json(
    { error, error_description: description },
    { status, headers: { 'Cache-Control': 'no-store' } }
  );
}

export function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
  });
}
