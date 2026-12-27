---
name: consultas-financieras
description: Cómo responder preguntas sobre las finanzas, la caja, las facturas, las cuentas por cobrar y pagar, los centros de costo, el inventario o las regalías de Tanuki Libros con el conector de solo lectura tanuki-admin. Úsala siempre que la respuesta dependa de cifras de la base contable de Tanuki Admin.
---

# Consultas financieras de Tanuki Libros

El conector `tanuki-admin` lee la base contable de Tanuki Admin en la versión
web. Solo lee: no puede crear, cambiar ni borrar nada. Los montos están en
pesos colombianos.

## Qué herramienta usar

| Pregunta                                                   | Herramienta                  | Filtros útiles                                                            |
| ---------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------- |
| Cómo va el mes o el año, caja por cuenta, salud financiera | `resumen_financiero`         | `year`, `month`, `costCenter`, `account`                                  |
| Qué entró o salió, un pago concreto                        | `movimientos`                | `startDate`, `endDate`, `type` (INCOME o EXPENSE), `search`, `costCenter` |
| Facturas de un período o de un cliente                     | `facturas`                   | `startDate`, `endDate`, `status`, `search`                                |
| Quién le debe a Tanuki y a quién le debe Tanuki            | `cuentas_por_cobrar_y_pagar` | `type`, `status`, `grouped: true`                                         |
| Resultado por libro o proyecto                             | `centros_de_costo`           | —                                                                         |
| Existencias                                                | `inventario`                 | `search` (título o ISBN), `warehouseId`                                   |
| Regalías a autores, traductores e ilustradores             | `liquidaciones_de_regalias`  | `status`                                                                  |
| Código, centro de costo o identificador de un libro        | `libros`                     | `search`                                                                  |

Para filtrar por un libro, primero busca su código con `libros` o
`centros_de_costo` y luego úsalo como `costCenter` o `bookId`.

## Reglas

1. Toda cifra que entregues sale de una consulta hecha en esta conversación.
   Si un dato no está en la base, dilo y pídelo; no lo infieras.
2. Di de dónde sale cada cifra («base de Tanuki Admin, consultada hoy») y el
   período exacto que cubre.
3. Las fechas van en formato AAAA-MM-DD y en hora de Bogotá.
4. Si una consulta responde que falta permiso, el usuario de Claude necesita
   permiso de lectura en ese módulo: se da en Tanuki Admin > Permisos.
5. Si la sesión deja de ser válida, hay que volver a pulsar «Conectar» en el
   conector.
