import { authenticateBearer } from './db';
import type { Env } from './env';
import { callMcpTool, MCP_TOOLS } from './tools';

export const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

export function negotiateProtocolVersion(requested?: unknown): string {
  if (typeof requested === 'string' && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: string | number | null | undefined, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function rpcError(id: string | number | null | undefined, code: number, message: string, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleMcpRequest(request: Request, env: Env, origin: string): Promise<Response> {
  if (request.method === 'GET') {
    // Streamable HTTP: no SSE stream is offered on GET, so return 405 cleanly
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { Allow: 'POST, OPTIONS' },
    });
  }

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const authHeader = request.headers.get('Authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!bearerToken) {
    return new Response(JSON.stringify({ error: 'unauthorized', error_description: 'Bearer token required' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    });
  }

  const auth = await authenticateBearer(bearerToken, env);
  if (!auth) {
    return new Response(JSON.stringify({ error: 'invalid_token' }), {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    });
  }

  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return rpcError(null, -32700, 'Parse error', 400);
  }
  if (Array.isArray(parsed)) {
    return rpcError(null, -32600, 'Batch requests are not supported', 400);
  }
  if (!parsed || typeof parsed !== 'object') {
    return rpcError(null, -32600, 'Invalid Request', 400);
  }
  const msg = parsed as JsonRpcRequest;

  const method = msg.method ?? '';

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return new Response(null, { status: 202 });
  }

  if (method === 'initialize') {
    const protocolVersion = negotiateProtocolVersion(msg.params?.protocolVersion);
    return rpcResult(msg.id, {
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: 'CURIO',
        version: '0.1.0',
      },
    });
  }

  if (method === 'ping') {
    return rpcResult(msg.id, {});
  }

  if (method === 'tools/list') {
    return rpcResult(msg.id, { tools: MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
    const toolArgs =
      msg.params?.arguments && typeof msg.params.arguments === 'object'
        ? (msg.params.arguments as Record<string, unknown>)
        : {};
    const result = await callMcpTool(toolName, toolArgs, auth, bearerToken, env);
    return rpcResult(msg.id, result);
  }

  return rpcError(msg.id, -32601, `Method not found: ${method}`);
}
