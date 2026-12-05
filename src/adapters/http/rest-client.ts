import type { RestClient, RestInit, RestResponse } from "../../ports/builtin.js";

function withQuery(url: string, query?: RestInit["query"]): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
}

async function parseBody(res: Response): Promise<unknown> {
  const raw = await res.text();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

const rawBody = (b: unknown): string | Uint8Array =>
  b instanceof Uint8Array ? b : String(b);

/** A RestClient bound to one bearer token; parses JSON and never throws on non-2xx. */
export function bearerRestClient(token: string, fetchImpl: typeof fetch = fetch): RestClient {
  return headerRestClient("Authorization", `Bearer ${token}`, fetchImpl);
}

/** A RestClient that sends `name: value` on every request (e.g. X-Portico-JWT for Grafana). */
export function headerRestClient(name: string, value: string, fetchImpl: typeof fetch = fetch): RestClient {
  const call = async (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown, init?: RestInit,
  ): Promise<RestResponse> => {
    const res = await fetchImpl(withQuery(url, init?.query), {
      method,
      headers: {
        [name]: value,
        Accept: "application/json",
        ...(body !== undefined && !init?.raw ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      ...(body !== undefined ? { body: init?.raw ? rawBody(body) : JSON.stringify(body) } : {}),
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    const parsed = init?.binary && res.ok
      ? Buffer.from(await res.arrayBuffer()).toString("base64")
      : await parseBody(res);
    return { status: res.status, ok: res.ok, body: parsed, headers };
  };
  return {
    get: (url, init) => call("GET", url, undefined, init),
    post: (url, body, init) => call("POST", url, body, init),
    put: (url, body, init) => call("PUT", url, body, init),
    patch: (url, body, init) => call("PATCH", url, body, init),
    delete: (url, init) => call("DELETE", url, undefined, init),
  };
}
