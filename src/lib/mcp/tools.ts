import { NextRequest } from 'next/server';
import { z } from 'zod';
import { generateInternalToken } from '@/lib/jwt';
import { GET as getFinanceSummary } from '@/app/api/finance/summary/route';
import { GET as getMovements } from '@/app/api/finance/movements/route';
import { GET as getInvoices } from '@/app/api/invoices/route';
import { GET as getDebts } from '@/app/api/debts/route';
import { GET as getCostCenterStats } from '@/app/api/costcenters/stats/route';
import { GET as getInventory } from '@/app/api/inventory/route';
import { GET as getRoyaltyStatements } from '@/app/api/royalty-statements/route';
import { GET as getBooks } from '@/app/api/books/route';
import { MAX_TOOL_OUTPUT_CHARS, TTL } from './config';
import type { McpPrincipal } from './grants';

/**
 * Herramientas del conector. Cada una llama a una ruta GET que ya existe en
 * la app, como el usuario conectado y con sus permisos, con una lista cerrada
 * de filtros. Ninguna herramienta llama a una ruta que escriba.
 */

type ReadHandler = (request: NextRequest) => Promise<Response>;

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  schema: z.ZodObject;
  path: string;
  handler: ReadHandler;
  /** Filtros fijos que se añaden siempre (p. ej. tamaño de página). */
  fixed?: Record<string, string>;
  /**
   * Filtros que la ruta usa como expresión regular. Se escapan para que el
   * texto se busque tal cual y no se pueda inyectar un patrón (ReDoS).
   */
  literalRegex?: string[];
}

function isRealDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDate, 'Fecha inexistente')
  .describe('Fecha en formato AAAA-MM-DD');
const objectId = z
  .string()
  .regex(/^[a-f0-9]{24}$/)
  .describe('Identificador interno (24 caracteres hexadecimales)');
const text = z.string().min(1).max(100);
const page = z.number().int().min(1).max(1000).describe('Página, desde 1');
const amount = z.number().min(0).max(1e12);

const TOOLS: ToolDefinition[] = [
  {
    name: 'resumen_financiero',
    title: 'Resumen financiero',
    description:
      'Ingresos, egresos, saldo, caja por cuenta, desglose por categoría y por centro de costo, datos mensuales (y diarios si se pide un mes) y salud financiera. Es lo mismo que muestra el tablero de Tanuki Admin. Montos en pesos colombianos.',
    schema: z.object({
      year: z.number().int().min(2018).max(2100).optional(),
      month: z
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe('Mes 1-12; requiere year'),
      costCenter: text
        .optional()
        .describe('Código o nombre del centro de costo'),
      account: text.optional().describe('Cuenta bancaria o de pago'),
    }),
    path: '/api/finance/summary',
    handler: getFinanceSummary,
    fixed: { limit: '10' },
  },
  {
    name: 'movimientos',
    title: 'Movimientos financieros',
    description:
      'Lista de ingresos y egresos registrados, con filtros por fechas, tipo, categoría, centro de costo, canal de pago, monto y texto. Ordenada del más reciente al más antiguo salvo que se pida lo contrario.',
    schema: z.object({
      startDate: date.optional(),
      endDate: date.optional(),
      type: z.enum(['INCOME', 'EXPENSE']).optional(),
      search: text.optional(),
      category: objectId.optional().describe('Identificador de la categoría'),
      costCenter: text.optional().describe('Código del centro de costo'),
      paymentChannel: text.optional(),
      minAmount: amount.optional(),
      maxAmount: amount.optional(),
      sort: z.enum(['newest', 'oldest']).optional(),
      page: page.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    path: '/api/finance/movements',
    handler: getMovements,
    literalRegex: ['search'],
  },
  {
    name: 'facturas',
    title: 'Facturas',
    description:
      'Facturas emitidas y recibidas, con filtros por fechas, estado, libro, monto y texto.',
    schema: z.object({
      startDate: date.optional(),
      endDate: date.optional(),
      status: z
        .enum(['Draft', 'Sent', 'Paid', 'Partial', 'Cancelled', 'Unchecked'])
        .optional(),
      search: text.optional(),
      bookId: objectId.optional(),
      minAmount: amount.optional(),
      maxAmount: amount.optional(),
      sortOrder: z.enum(['asc', 'desc']).optional(),
      page: page.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    path: '/api/invoices',
    handler: getInvoices,
    literalRegex: ['search'],
  },
  {
    name: 'cuentas_por_cobrar_y_pagar',
    title: 'Cuentas por cobrar y por pagar',
    description:
      'Deudas a favor y en contra de Tanuki (librerías, creadores y otras entidades), con saldo pendiente y estado. Con grouped=true agrupa por entidad.',
    schema: z.object({
      type: z.enum(['Cuenta por Cobrar', 'Cuenta por Pagar']).optional(),
      status: z
        .array(z.enum(['Pendiente', 'Pagado Parcial', 'Pagado', 'Vencido']))
        .max(4)
        .optional(),
      grouped: z.boolean().optional(),
    }),
    path: '/api/debts',
    handler: getDebts,
  },
  {
    name: 'centros_de_costo',
    title: 'Centros de costo',
    description:
      'Centros de costo activos (un libro o proyecto por centro) con sus ingresos, egresos y resultado.',
    schema: z.object({}),
    path: '/api/costcenters/stats',
    handler: getCostCenterStats,
  },
  {
    name: 'inventario',
    title: 'Inventario',
    description:
      'Existencias por bodega y por libro. Se puede filtrar por bodega, libro, cantidad mínima o texto (título o ISBN).',
    schema: z.object({
      warehouseId: objectId.optional(),
      bookId: objectId.optional(),
      minQuantity: z.number().int().min(0).max(1e6).optional(),
      search: text.optional(),
    }),
    path: '/api/inventory',
    handler: getInventory,
  },
  {
    name: 'liquidaciones_de_regalias',
    title: 'Liquidaciones de regalías',
    description:
      'Liquidaciones de regalías a autores, traductores e ilustradores, con su estado (draft, approved, paid).',
    schema: z.object({
      creatorId: objectId.optional(),
      status: z.enum(['draft', 'approved', 'paid']).optional(),
    }),
    path: '/api/royalty-statements',
    handler: getRoyaltyStatements,
  },
  {
    name: 'libros',
    title: 'Catálogo de libros',
    description:
      'Libros del catálogo con su centro de costo, precio e ISBN. Sirve para encontrar el identificador o el centro de costo de un título.',
    schema: z.object({
      search: text.optional(),
      includeInventory: z.boolean().optional(),
      page: page.optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    path: '/api/books',
    handler: getBooks,
    literalRegex: ['search'],
  },
];

const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

function toInputSchema(schema: z.ZodObject): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json;
}

export function listTools() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toInputSchema(tool.schema),
    annotations: { title: tool.title, ...READ_ONLY_ANNOTATIONS },
  }));
}

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function textResult(value: string, isError = false): ToolResult {
  return {
    content: [{ type: 'text', text: value }],
    ...(isError ? { isError } : {}),
  };
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

function toSearchParams(
  args: Record<string, unknown>,
  fixed: Record<string, string> = {},
  literalRegex: string[] = []
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value) ? value : [value];
    values.forEach((v) => {
      const text = String(v);
      params.append(key, literalRegex.includes(key) ? escapeRegex(text) : text);
    });
  }
  for (const [key, value] of Object.entries(fixed)) params.set(key, value);
  return params;
}

/**
 * Mensaje de error para Claude. Nunca incluye el cuerpo de la respuesta
 * interna, que puede traer detalles de la base o del servidor.
 */
function describeHttpError(status: number): string {
  if (status === 401)
    return 'La sesión de Claude no es válida. Vuelve a conectar.';
  if (status === 403) {
    return 'El usuario de Claude no tiene permiso de lectura en este módulo. Dáselo en Tanuki Admin > Permisos.';
  }
  if (status >= 400 && status < 500) {
    return `La consulta no es válida (estado ${status}). Revisa los filtros.`;
  }
  return `La consulta falló en el servidor (estado ${status}). Inténtalo de nuevo más tarde.`;
}

function truncate(value: string): string {
  if (value.length <= MAX_TOOL_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n\n[Respuesta recortada: usa filtros o páginas para ver el resto.]`;
}

export class UnknownToolError extends Error {}

export async function callTool(
  name: string,
  rawArgs: unknown,
  principal: McpPrincipal,
  origin: string
): Promise<ToolResult> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) throw new UnknownToolError(name);

  const parsed = tool.schema.strict().safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return textResult(
      `Parámetros no válidos: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`).join('; ')}`,
      true
    );
  }
  const args = parsed.data as Record<string, unknown>;
  if (args.month !== undefined && args.year === undefined) {
    return textResult(
      'Para pedir un mes hay que indicar también el año.',
      true
    );
  }

  const url = new URL(tool.path, origin);
  url.search = toSearchParams(args, tool.fixed, tool.literalRegex).toString();
  const token = generateInternalToken(
    { userId: principal.userId, email: principal.email, role: principal.role },
    TTL.internalTokenSeconds
  );
  const request = new NextRequest(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });

  const response = await tool.handler(request);
  const body = await response.text();
  if (!response.ok) return textResult(describeHttpError(response.status), true);
  return textResult(truncate(body));
}
