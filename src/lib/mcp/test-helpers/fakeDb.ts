/**
 * Base de datos en memoria para las pruebas del conector MCP. Imita lo que
 * usan grants.ts y authorize.ts de los modelos OAuthGrant y User, incluidos
 * los índices únicos de familyId y codeJti.
 */

type Doc = Record<string, unknown>;

export const grants: Doc[] = [];
export const users: Doc[] = [];

export function resetDb(): void {
  grants.length = 0;
  users.length = 0;
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (cond && typeof cond === 'object' && '$exists' in (cond as Doc)) {
      const exists = doc[key] !== undefined && doc[key] !== null;
      return exists === (cond as { $exists: boolean }).$exists;
    }
    return doc[key] === cond;
  });
}

function duplicateKey(): Error {
  return Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
}

export const FakeOAuthGrant = {
  async init() {},
  async create(doc: Doc) {
    if (grants.some((g) => g.familyId === doc.familyId)) throw duplicateKey();
    if (grants.some((g) => g.codeJti === doc.codeJti)) throw duplicateKey();
    const stored = { ...doc };
    grants.push(stored);
    return stored;
  },
  async findOne(filter: Doc) {
    const found = grants.find((g) => matches(g, filter));
    return found ? { ...found } : null;
  },
  async updateOne(filter: Doc, update: { $set: Doc }) {
    const found = grants.find((g) => matches(g, filter));
    if (found) Object.assign(found, update.$set);
    return { matchedCount: found ? 1 : 0 };
  },
  async findOneAndUpdate(filter: Doc, update: { $set: Doc }) {
    const found = grants.find((g) => matches(g, filter));
    if (!found) return null;
    Object.assign(found, update.$set);
    return { ...found };
  },
};

function query(result: Doc | null) {
  const copy = result
    ? { ...result, _id: { toString: () => result._id as string } }
    : null;
  const chain = {
    select: () => chain,
    lean: async () => copy,
    then: (resolve: (v: unknown) => void) => resolve(copy),
  };
  return chain;
}

export const FakeUser = {
  findById(id: string) {
    return query(users.find((u) => u._id === id) ?? null);
  },
  findOne(filter: { email: string }) {
    return query(users.find((u) => u.email === filter.email) ?? null);
  },
};

/** Ruta GET de mentira: responde { ok: true } y deja ver con qué petición la llamaron. */
export function okRoute() {
  return {
    __esModule: true,
    GET: jest.fn(async () => Response.json({ ok: true })),
  };
}
