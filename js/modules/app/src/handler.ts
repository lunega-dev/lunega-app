import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { getRequestListener } from '@hono/node-server';

export type Listener = (req: IncomingMessage, res: ServerResponse) => unknown;

/**
 * Takes a websocket (or other HTTP upgrade) request, Node-style: the socket is
 * the handler's, e.g. for `ws`'s `WebSocketServer({ noServer: true })
 * .handleUpgrade(req, socket, head, ...)`. Returning `false` declines it, and
 * the app answers 404.
 */
export type UpgradeHandler<E = Env> = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  env: E,
) => boolean | undefined | void | Promise<boolean | undefined | void>;

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/** The env of an app without bindings: its environment variables. */
export type Env = Record<string, string | undefined>;

/**
 * `Env` is the app's own, as on Workers: its variables, and its bindings by
 * the types of @lunega/db and @lunega/kv, like
 * `{ API_KEY?: string; DB: Database; CACHE: Namespace }`.
 */
export interface FetchHandler<E = Env> {
  /** Returning nothing falls through to the 404 page (like Pages' next()). */
  fetch(
    request: Request,
    env: E,
    ctx: ExecutionContext,
  ): Response | undefined | void | Promise<Response | undefined | void>;
  /** Websocket and other upgrade requests; without it they get a 404. */
  upgrade?: UpgradeHandler<E>;
}

export interface LoadedHandler {
  listener: Listener;
  upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => ReturnType<UpgradeHandler>;
}

// Enough of the Workers ctx for code ported from Cloudflare: there is no
// request lifetime to extend, so waitUntil only makes sure failures are logged.
const ctx: ExecutionContext = {
  waitUntil(promise) {
    promise.catch((e: unknown) => console.error('waitUntil:', e));
  },
  passThroughOnException() {},
};

// The default export is either Workers-style ({ fetch }, which a Hono app is
// too) or a plain (req, res) function, which an Express app is.
export async function loadHandler(
  root: string,
  file: string,
  env: Record<string, unknown>,
  notFound: () => Response,
): Promise<LoadedHandler> {
  const mod = (await import(pathToFileURL(join(root, file)).href)) as { default?: unknown };
  const handler = mod.default;
  if (handler && typeof (handler as FetchHandler).fetch === 'function') {
    const fetchHandler = handler as FetchHandler<Record<string, unknown>>;
    const { upgrade } = fetchHandler;
    if (upgrade !== undefined && typeof upgrade !== 'function') {
      throw new Error(`${file}: upgrade must be a function`);
    }
    return {
      listener: getRequestListener(async (request) => (await fetchHandler.fetch(request, env, ctx)) ?? notFound()),
      upgrade: upgrade && ((req, socket, head) => upgrade.call(fetchHandler, req, socket, head, env)),
    };
  }
  if (typeof handler === 'function') return { listener: handler as Listener };
  throw new Error(`${file}: default export must have a fetch() method or be a (req, res) function`);
}
