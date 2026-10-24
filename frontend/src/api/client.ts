/**
 * The typed API client.
 *
 * `api` is generated-type-checked: every path, parameter and response shape
 * comes from schema.d.ts, which `npm run gen:api` builds from the API's own
 * OpenAPI document. A renamed field becomes a compile error here rather than a
 * blank on a screen.
 *
 * Every call goes through `call`, which turns failures into ApiError and
 * renews an expired session once before giving up.
 */

import createClient from 'openapi-fetch';
import { API_ORIGIN } from '../config';
import { ApiError } from './errors';
import type { components, paths } from './schema';
import { getAccessToken, refreshSession } from './session';

export type Schemas = components['schemas'];

export const api = createClient<paths>({
  baseUrl: API_ORIGIN,
  credentials: 'include',
  // Looked up on each call rather than captured once, so tests can stand in
  // for the network. In a browser it is the same fetch either way.
  fetch: (request) => globalThis.fetch(request),
});

api.use({
  onRequest({ request }) {
    const token = getAccessToken();
    if (token) request.headers.set('Authorization', `Bearer ${token}`);
    return request;
  },
});

interface Result<D> {
  data?: D;
  error?: unknown;
  response: Response;
}

/**
 * Runs a request and returns its data, or throws ApiError.
 *
 * `run` is a function rather than a promise so that, if the access token has
 * expired, the request can be rebuilt and sent again with the renewed one.
 */
export async function call<D>(run: () => Promise<Result<D>>): Promise<D> {
  let result = await send(run);

  if (result.response.status === 401 && getAccessToken() !== null) {
    if (await refreshSession()) result = await send(run);
  }

  if (!result.response.ok) throw ApiError.fromResponse(result.response, result.error);
  return result.data as D;
}

async function send<D>(run: () => Promise<Result<D>>): Promise<Result<D>> {
  try {
    return await run();
  } catch {
    throw ApiError.network();
  }
}
