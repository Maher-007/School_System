/**
 * A stand-in for the network: answers by "METHOD /path" and records what it
 * was asked, including the Authorization and Idempotency-Key headers.
 */

import { vi } from 'vitest';

type Handler = (request: Request) => Response | Promise<Response>;

export interface Sent {
  method: string;
  path: string;
  authorization: string | null;
  idempotencyKey: string | null;
  body: unknown;
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const problem = status >= 400 && typeof body === 'object' && body !== null && 'code' in body;
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': problem ? 'application/problem+json' : 'application/json', ...headers },
  });
}

export function problem(status: number, code: string, detail: string, extra: Record<string, unknown> = {}): Response {
  return json(status, { status, code, title: code, detail, ...extra });
}

export function fakeApi(routes: Record<string, Handler | Handler[]>): Sent[] {
  const sent: Sent[] = [];
  const queues = Object.fromEntries(
    Object.entries(routes).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]),
  );

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const url = new URL(request.url);
      const key = `${request.method} ${url.pathname}`;
      const text = request.body ? await request.clone().text() : '';
      sent.push({
        method: request.method,
        path: url.pathname,
        authorization: request.headers.get('Authorization'),
        idempotencyKey: request.headers.get('Idempotency-Key'),
        body: text ? JSON.parse(text) : undefined,
      });

      const route = queues[key];
      if (!route) throw new Error(`fakeApi: no route for ${key}`);
      // A list answers in order, then repeats its last answer.
      const handler = Array.isArray(route) ? (route.length > 1 ? route.shift()! : route[0]!) : route;
      return handler(request);
    }),
  );
  return sent;
}
