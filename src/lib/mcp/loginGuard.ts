/**
 * Freno a los intentos fallidos de inicio de sesión en la pantalla
 * «Conectar», por correo. Cuenta solo los fallos: un usuario que se conecta
 * bien varias veces no queda bloqueado.
 *
 * Igual que lib/rate-limit.ts, vive en la memoria de cada instancia del
 * servidor; en Vercel es una protección básica, no global.
 */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_TRACKED = 1000;

const failures = new Map<string, number[]>();

function key(email: string | null): string {
  return (email || '').toLowerCase().trim();
}

function recent(email: string | null): number[] {
  const since = Date.now() - WINDOW_MS;
  return (failures.get(key(email)) || []).filter((t) => t > since);
}

export function isLoginBlocked(email: string | null): boolean {
  return recent(email).length >= MAX_FAILURES;
}

export function recordLoginFailure(email: string | null): void {
  const list = recent(email);
  list.push(Date.now());
  failures.set(key(email), list);
  if (failures.size > MAX_TRACKED) {
    const oldest = failures.keys().next().value;
    if (oldest !== undefined) failures.delete(oldest);
  }
}

export function clearLoginFailures(email: string | null): void {
  failures.delete(key(email));
}

/** Solo para pruebas. */
export function resetLoginGuardForTests(): void {
  failures.clear();
}
