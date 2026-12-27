import { AuthorizeParams } from './authorize';

/**
 * Pantalla «Conectar» del conector MCP. Es HTML servido por una ruta, fuera
 * de la app de React, así que no usa los estilos SASS: solo colores del
 * sistema (Canvas, CanvasText...) para no fijar valores de color a mano.
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

const HIDDEN_FIELDS: Array<[string, keyof AuthorizeParams]> = [
  ['response_type', 'responseType'],
  ['client_id', 'clientId'],
  ['redirect_uri', 'redirectUri'],
  ['code_challenge', 'codeChallenge'],
  ['code_challenge_method', 'codeChallengeMethod'],
  ['state', 'state'],
  ['scope', 'scope'],
  ['resource', 'resource'],
];

function hiddenInputs(params: AuthorizeParams): string {
  return HIDDEN_FIELDS.map(([name, key]) => {
    const value = params[key];
    if (!value) return '';
    return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  }).join('');
}

const STYLES = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
         background: Canvas; color: CanvasText; }
  main { width: min(26rem, 92vw); padding: 2rem; border: 1px solid GrayText;
         border-radius: 0.75rem; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { line-height: 1.5; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input[type=email], input[type=password] { width: 100%; box-sizing: border-box;
         padding: 0.6rem; margin-top: 0.35rem; font: inherit; }
  .actions { display: flex; gap: 0.75rem; margin-top: 1.5rem; }
  button { flex: 1; padding: 0.65rem; font: inherit; cursor: pointer; }
  .error { padding: 0.75rem; border: 1px solid Mark; border-radius: 0.5rem; }
  .muted { color: GrayText; font-size: 0.9rem; }
`;

function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function renderErrorPage(message: string): string {
  return layout(
    'No se puede conectar',
    `<h1>No se puede conectar</h1>
     <p class="error">${escapeHtml(message)}</p>
     <p class="muted">Vuelve a Claude e inicia la conexión otra vez.</p>`
  );
}

interface LoginPageInput {
  params: AuthorizeParams;
  clientLabel: string;
  error?: string;
}

export function renderLoginPage(input: LoginPageInput): string {
  const error = input.error
    ? `<p class="error" role="alert">${escapeHtml(input.error)}</p>`
    : '';
  return layout(
    'Conectar Claude a Tanuki Admin',
    `<h1>Conectar Claude a Tanuki Admin</h1>
     <p><strong>${escapeHtml(input.clientLabel)}</strong> pide permiso para
       <strong>leer</strong> los datos de Tanuki Admin. No podrá crear,
       cambiar ni borrar nada.</p>
     <p class="muted">Entra con el usuario de solo lectura creado para Claude.
       Si no empezaste tú esta conexión desde Claude, cierra esta página.</p>
     ${error}
     <form method="post" autocomplete="on">
       ${hiddenInputs(input.params)}
       <label for="email">Correo</label>
       <input id="email" name="email" type="email" required autocomplete="username">
       <label for="password">Contraseña</label>
       <input id="password" name="password" type="password" required autocomplete="current-password">
       <div class="actions">
         <button type="submit" name="decision" value="cancel" formnovalidate>Cancelar</button>
         <button type="submit" name="decision" value="allow">Conectar</button>
       </div>
     </form>`
  );
}

/**
 * Cabeceras de la pantalla: sin scripts, sin incrustarse en otras páginas y
 * con envío del formulario solo a esta misma app (desde donde se redirige a
 * Claude).
 */
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "form-action 'self' https://claude.ai https://claude.com claude: http://localhost:* http://127.0.0.1:*",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
