import { NextRequest } from 'next/server';
import { getRequestOrigin, noStoreJson } from '@/lib/mcp/http';
import { authorizationServerMetadata } from '@/lib/mcp/metadata';

/** Servida en /.well-known/oauth-authorization-server (ver rewrites en next.config.ts). */

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return noStoreJson(authorizationServerMetadata(getRequestOrigin(request)));
}
