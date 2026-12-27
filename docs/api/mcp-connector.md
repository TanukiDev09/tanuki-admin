# Conector de Claude (MCP de solo lectura)

Tanuki Admin expone un servidor MCP para que Claude consulte la base contable
desde la versión web, las 24 horas, sin depender de un computador encendido.
El conector **solo lee**: cada herramienta llama a una ruta GET que ya existe,
con los permisos del usuario conectado.

## Piezas

| Pieza                                             | Dirección                                 | Archivo                                                             |
| ------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------- |
| Servidor MCP (Streamable HTTP, sin estado)        | `POST /api/mcp`                           | `src/app/api/mcp/route.ts`                                          |
| Metadatos del recurso (RFC 9728)                  | `/.well-known/oauth-protected-resource`   | `src/app/api/oauth/metadata/resource/route.ts`                      |
| Metadatos del servidor de autorización (RFC 8414) | `/.well-known/oauth-authorization-server` | `src/app/api/oauth/metadata/authorization-server/route.ts`          |
| Registro dinámico de clientes (RFC 7591)          | `POST /api/oauth/register`                | `src/app/api/oauth/register/route.ts`                               |
| Pantalla «Conectar»                               | `/oauth/authorize`                        | `src/app/oauth/authorize/route.ts`                                  |
| Tokens (código con PKCE y renovación)             | `POST /api/oauth/token`                   | `src/app/api/oauth/token/route.ts`                                  |
| Revocación (RFC 7009)                             | `POST /api/oauth/revoke`                  | `src/app/api/oauth/revoke/route.ts`                                 |
| Lógica                                            | —                                         | `src/lib/mcp/`                                                      |
| Sesiones de Claude                                | colección `oauth_grants`                  | `src/models/OAuthGrant.ts`                                          |
| Plugin de Claude                                  | —                                         | `claude-plugin/tanuki-finanzas/`, `.claude-plugin/marketplace.json` |

Los `/.well-known/...` se sirven con `rewrites` en `next.config.ts`.

## Herramientas

`resumen_financiero`, `movimientos`, `facturas`, `cuentas_por_cobrar_y_pagar`,
`centros_de_costo`, `inventario`, `liquidaciones_de_regalias` y `libros`
(`src/lib/mcp/tools.ts`). Cada una acepta una lista cerrada de filtros
(validada con zod en modo estricto) y llama a la ruta GET correspondiente con
un token interno de 60 segundos del usuario conectado. Para añadir una
herramienta, apúntala solo a una ruta GET que no escriba en la base.

## Seguridad

- **Solo usuarios de solo lectura.** La pantalla «Conectar» solo acepta un
  usuario activo con rol `viewer`. Un `admin` se rechaza porque se salta los
  permisos. El usuario necesita permiso de lectura en cada módulo que vaya a
  consultar (por defecto `viewer` no tiene finanzas: hay que dárselo en
  Permisos). Si el usuario se desactiva o cambia de rol, sus tokens dejan de
  servir en la siguiente consulta.
- **Direcciones de retorno cerradas.** El registro solo acepta las de las apps
  de Claude y las de loopback de Claude Code (`src/lib/mcp/config.ts`). Los
  errores de cliente o de dirección se muestran en pantalla y nunca redirigen.
- **PKCE S256 obligatorio**, código de 5 minutos y de un solo uso (índice único
  `codeJti`). Si un código se canjea dos veces, se revoca la sesión que abrió.
- **Tokens propios.** Se firman con una clave derivada de `JWT_SECRET` (HKDF),
  así que un token de sesión de la app no sirve en `/api/mcp` ni al revés.
  Algoritmo fijado (HS256), emisor, audiencia, tipo y caducidad comprobados.
  Acceso: 1 hora. Renovación: 30 días, rota en cada uso; si se reutiliza uno
  viejo (pasado un margen de 60 s), la sesión entera se revoca.
- `/api/mcp` rechaza la cookie de sesión del navegador, las peticiones con
  `Origin` de otro sitio, los lotes y los cuerpos de más de 64 KB.
- Intentos de inicio de sesión: límite por IP (10/min) y por correo (10 fallos
  en 15 min). Ambos viven en memoria de cada instancia, como
  `src/lib/rate-limit.ts`.
- La pantalla «Conectar» no ejecuta scripts, no se puede incrustar en otra
  página (`frame-ancestors 'none'`) y escapa todo lo que recibe.

**Riesgo que queda:** alguien podría mandarle a quien tenga la contraseña del
usuario de Claude un enlace de «Conectar» que empezó desde su propia cuenta de
Claude. Inicia sesión en esa pantalla solo cuando tú mismo pulsaste
«Conectar» en Claude.

## Puesta en marcha

1. Desplegar la rama. No hace falta ninguna variable de entorno nueva.
2. En Tanuki Admin, crear un usuario con rol `viewer` para Claude y darle
   permiso de lectura en Finanzas (y en los demás módulos que deba consultar).
3. Instalar el plugin `tanuki-finanzas` desde el marketplace de este
   repositorio, o agregar `https://<dominio>/api/mcp` como conector
   personalizado de Claude.
4. Pulsar «Conectar» y entrar con el usuario `viewer`.

Para cerrar la sesión de Claude: desconectar el conector en Claude, o
desactivar el usuario `viewer` en Tanuki Admin (corta todas sus sesiones).

## Pruebas

`npx jest src/lib/mcp` cubre el recorrido completo y los ataques:
direcciones de retorno ajenas, PKCE ausente o equivocado, código reutilizado,
renovación reutilizada, tokens alterados o de la app, cookie del navegador,
filtros fuera de lista, usuarios admin o inactivos, límite de intentos e
inyección de HTML.
