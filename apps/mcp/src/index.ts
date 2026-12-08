import { getDb } from './db';
import type { Env } from './env';
import { handleMcpRequest } from './mcp';
import {
  handleAuthorize,
  handleRegister,
  handleToken,
  jsonResponse,
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
} from './oauth';

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, Mcp-Session-Id');
  headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }));
    }

    const url = new URL(request.url);
    const origin = url.origin;
    const path = url.pathname;

    let response: Response;

    try {
      if (path === '/' && request.method === 'GET') {
        response = jsonResponse({ name: 'curio-mcp', status: 'ok', mcpEndpoint: `${origin}/mcp` });
      } else if (path === '/health' && request.method === 'GET') {
        try {
          await getDb(env).execute('SELECT 1');
          response = jsonResponse({ status: 'ok', db: 'connected' });
        } catch (dbErr) {
          response = jsonResponse(
            {
              status: 'error',
              db: 'disconnected',
              error: dbErr instanceof Error ? dbErr.message : 'Database connection failed',
            },
            503,
          );
        }
      } else if (path.startsWith('/.well-known/oauth-protected-resource')) {
        response = oauthProtectedResourceMetadata(origin);
      } else if (path.startsWith('/.well-known/oauth-authorization-server')) {
        response = oauthAuthorizationServerMetadata(origin);
      } else if (path === '/register' && request.method === 'POST') {
        response = await handleRegister(request, env);
      } else if (path === '/authorize' && request.method === 'GET') {
        response = await handleAuthorize(request, env);
      } else if (path === '/token' && request.method === 'POST') {
        response = await handleToken(request, env);
      } else if (path === '/mcp') {
        response = await handleMcpRequest(request, env, origin);
      } else {
        response = jsonResponse({ error: 'Not found' }, 404);
      }
    } catch (err) {
      response = jsonResponse(
        {
          error: 'server_error',
          error_description: err instanceof Error ? err.message : 'Internal server error',
        },
        500,
      );
    }

    return withCors(response);
  },
};
