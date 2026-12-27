import { NextRequest } from 'next/server';
import { getRequestOrigin, noStoreJson } from '@/lib/mcp/http';
import { protectedResourceMetadata } from '@/lib/mcp/metadata';

/** Servida en /.well-known/oauth-protected-resource (ver rewrites en next.config.ts). */

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return noStoreJson(protectedResourceMetadata(getRequestOrigin(request)));
}
