import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Dispatcher } from "./dispatcher.ts";
import { verify } from "./signature.ts";
import type { Store } from "./store.ts";

const MAX_BODY_BYTES = 1_000_000;
/** Acima do limite o corpo e descartado sem guardar; acima deste teto a conexao e cortada. */
const MAX_DISCARD_BYTES = 10 * MAX_BODY_BYTES;

export interface ServerOptions {
  adminToken: string;
  now?: () => number;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const payload = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Responder 413 no meio do envio derruba a conexao do cliente (ECONNRESET) e
    // contamina a proxima requisicao numa conexao reutilizada. Por isso o excesso
    // e lido e descartado, ate um teto.
    if (size > MAX_DISCARD_BYTES) {
      req.destroy();
      throw new HttpError(413, "corpo grande demais");
    }
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "corpo grande demais");
  return Buffer.concat(chunks).toString("utf8");
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function createHubServer(store: Store, dispatcher: Dispatcher, options: ServerOptions): Server {
  const now = options.now ?? Date.now;

  const requireAdmin = (req: IncomingMessage): void => {
    const auth = header(req, "authorization");
    if (!safeEqual(auth, `Bearer ${options.adminToken}`)) throw new HttpError(401, "nao autorizado");
  };

  const parseJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    try {
      return JSON.parse(await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, "JSON invalido");
    }
  };

  const str = (value: unknown, field: string): string => {
    if (typeof value !== "string" || !value) throw new HttpError(400, `campo obrigatorio: ${field}`);
    return value;
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") return sendJson(res, 200, { ok: true });

    // Recebimento: POST /hooks/:sourceId (assinado pelo remetente)
    if (method === "POST" && parts[0] === "hooks" && parts.length === 2) {
      const source = store.getSource(parts[1]!);
      if (!source) throw new HttpError(404, "origem desconhecida");
      const body = await readBody(req);
      const ok = verify(source.secret, header(req, "x-timestamp"), body, header(req, "x-signature"), now());
      if (!ok) throw new HttpError(401, "assinatura invalida");

      const externalId = header(req, "x-event-id") || null;
      if (externalId) {
        const existing = store.findByExternalId(source.id, externalId);
        if (existing) return sendJson(res, 200, { id: existing.id, duplicate: true });
      }
      const event = store.addEvent({
        sourceId: source.id,
        externalId,
        contentType: header(req, "content-type") || "application/json",
        body,
      });
      const deliveries = dispatcher.enqueue(event);
      return sendJson(res, 202, { id: event.id, deliveries: deliveries.length });
    }

    // Daqui em diante: API administrativa
    requireAdmin(req);

    if (method === "POST" && url.pathname === "/sources") {
      const body = await parseJson(req);
      const source = store.upsertSource({ id: str(body.id, "id"), secret: str(body.secret, "secret") });
      return sendJson(res, 201, { id: source.id });
    }

    if (method === "POST" && url.pathname === "/subscribers") {
      const body = await parseJson(req);
      const sourceId = str(body.sourceId, "sourceId");
      if (!store.getSource(sourceId)) throw new HttpError(404, "origem desconhecida");
      const targetUrl = str(body.url, "url");
      try {
        new URL(targetUrl);
      } catch {
        throw new HttpError(400, "url invalida");
      }
      const sub = store.addSubscriber({ sourceId, url: targetUrl, secret: str(body.secret, "secret") });
      return sendJson(res, 201, { id: sub.id });
    }

    if (method === "GET" && url.pathname === "/events") {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 200);
      return sendJson(res, 200, store.listEvents(limit));
    }

    if (method === "GET" && parts[0] === "events" && parts[2] === "deliveries") {
      return sendJson(res, 200, store.listDeliveries({ eventId: parts[1]! }));
    }

    if (method === "POST" && parts[0] === "events" && parts[2] === "replay") {
      if (!store.getEvent(parts[1]!)) throw new HttpError(404, "evento inexistente");
      return sendJson(res, 202, { requeued: dispatcher.replay(parts[1]!).length });
    }

    if (method === "GET" && url.pathname === "/deliveries") {
      const status = url.searchParams.get("status");
      if (status && !["pending", "delivered", "failed"].includes(status)) {
        throw new HttpError(400, "status invalido");
      }
      return sendJson(res, 200, store.listDeliveries(status ? { status: status as "pending" | "delivered" | "failed" } : {}));
    }

    throw new HttpError(404, "rota inexistente");
  }

  return createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error(err);
      sendJson(res, 500, { error: "erro interno" });
    });
  });
}
