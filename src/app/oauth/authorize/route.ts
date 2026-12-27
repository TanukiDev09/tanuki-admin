import { NextRequest, NextResponse } from 'next/server';
import rateLimit from '@/lib/rate-limit';
import {
  AuthorizeParams,
  buildRedirect,
  checkConnectLogin,
  describeClient,
  readAuthorizeParams,
  validateAuthorizeParams,
} from '@/lib/mcp/authorize';
import {
  PAGE_HEADERS,
  renderErrorPage,
  renderLoginPage,
} from '@/lib/mcp/authorizePage';
import { getIssuer } from '@/lib/mcp/crypto';
import { issueAuthorizationCode } from '@/lib/mcp/grants';
import {
  clearLoginFailures,
  isLoginBlocked,
  maskEmail,
  recordLoginFailure,
} from '@/lib/mcp/loginGuard';
import {
  BodyTooLargeError,
  getClientIp,
  getRequestOrigin,
  readLimitedText,
} from '@/lib/mcp/http';

/**
 * Pantalla «Conectar» del conector MCP (punto de autorización de OAuth).
 * GET muestra el inicio de sesión; POST lo comprueba y devuelve a Claude con
 * un código de un solo uso.
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ipLimiter = rateLimit({
  interval: 60 * 1000,
  uniqueTokenPerInterval: 500,
});

function html(body: string, status = 200): NextResponse {
  return new NextResponse(body, { status, headers: PAGE_HEADERS });
}

function redirectTo(location: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

export function GET(request: NextRequest) {
  const origin = getRequestOrigin(request);
  const params = readAuthorizeParams(request.nextUrl.searchParams);
  const validation = validateAuthorizeParams(params, origin);
  if (!validation.ok) return html(renderErrorPage(validation.message), 400);
  return html(
    renderLoginPage({
      params,
      clientLabel: describeClient(validation.redirectUri),
    })
  );
}

async function passesRateLimit(
  request: NextRequest,
  email: string | null
): Promise<boolean> {
  try {
    await ipLimiter.check(10, getClientIp(request));
  } catch {
    return false;
  }
  return !(await isLoginBlocked(email));
}

function retry(
  params: AuthorizeParams,
  redirectUri: string,
  error: string,
  status: number
): NextResponse {
  return html(
    renderLoginPage({
      params,
      clientLabel: describeClient(redirectUri),
      error,
    }),
    status
  );
}

export async function POST(request: NextRequest) {
  const origin = getRequestOrigin(request);

  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await readLimitedText(request));
  } catch (error) {
    const message =
      error instanceof BodyTooLargeError
        ? 'Petición demasiado grande.'
        : 'Petición no válida.';
    return html(renderErrorPage(message), 400);
  }

  const params = readAuthorizeParams(form);
  const validation = validateAuthorizeParams(params, origin);
  if (!validation.ok) return html(renderErrorPage(validation.message), 400);
  const { client, redirectUri } = validation;

  if (form.get('decision') !== 'allow') {
    return redirectTo(
      buildRedirect(redirectUri, {
        error: 'access_denied',
        state: params.state,
        iss: getIssuer(origin),
      })
    );
  }

  const email = form.get('email');
  if (!(await passesRateLimit(request, email))) {
    console.warn(
      `[OAuth] Intentos bloqueados en «Conectar»: ${maskEmail(email)} desde ${getClientIp(request)}`
    );
    return retry(
      params,
      redirectUri,
      'Demasiados intentos. Espera unos minutos.',
      429
    );
  }

  const login = await checkConnectLogin(email, form.get('password'));
  if (!login.ok) {
    await recordLoginFailure(email);
    console.warn(
      `[OAuth] Inicio de sesión fallido en «Conectar»: ${maskEmail(email)} desde ${getClientIp(request)}`
    );
    return retry(params, redirectUri, login.message, 401);
  }
  await clearLoginFailures(email);

  const code = issueAuthorizationCode({
    origin,
    client,
    redirectUri,
    codeChallenge: params.codeChallenge as string,
    userId: login.userId,
  });

  return redirectTo(
    buildRedirect(redirectUri, {
      code,
      state: params.state,
      iss: getIssuer(origin),
    })
  );
}
