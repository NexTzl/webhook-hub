import { sign } from "./signature.ts";
import type { Store } from "./store.ts";
import type { Delivery, HubEvent } from "./types.ts";

export interface DispatcherOptions {
  /** Total de tentativas antes de marcar a entrega como falha definitiva. */
  maxAttempts?: number;
  /** Atraso base do backoff exponencial (ms). */
  baseDelayMs?: number;
  /** Teto do atraso entre tentativas (ms). */
  maxDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Atraso antes da proxima tentativa: base * 2^(tentativa-1), limitado ao teto. */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), maxMs);
}

export class Dispatcher {
  private store: Store;
  private maxAttempts: number;
  private baseDelayMs: number;
  private maxDelayMs: number;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(store: Store, options: DispatcherOptions = {}) {
    this.store = store;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseDelayMs = options.baseDelayMs ?? 1_000;
    this.maxDelayMs = options.maxDelayMs ?? 5 * 60_000;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** Cria uma entrega pendente para cada destino da origem do evento. */
  enqueue(event: HubEvent): Delivery[] {
    return this.store
      .subscribersOf(event.sourceId)
      .map((sub) => this.store.addDelivery(event.id, sub.id, this.now()));
  }

  /** Recoloca as entregas de um evento na fila (reenvio manual). */
  replay(eventId: string): Delivery[] {
    return this.store.listDeliveries({ eventId }).map((d) =>
      this.store.updateDelivery(d.id, {
        status: "pending",
        attempts: 0,
        nextAttemptAt: this.now(),
        lastError: null,
        lastStatusCode: null,
      }),
    );
  }

  /** Processa todas as entregas vencidas. Devolve quantas foram tentadas. */
  async tick(): Promise<number> {
    const now = this.now();
    const due = this.store
      .listDeliveries({ status: "pending" })
      .filter((d) => d.nextAttemptAt !== null && d.nextAttemptAt <= now);
    await Promise.all(due.map((d) => this.attempt(d.id)));
    return due.length;
  }

  async attempt(deliveryId: string): Promise<Delivery> {
    const delivery = this.store.getDelivery(deliveryId);
    if (!delivery) throw new Error(`entrega inexistente: ${deliveryId}`);
    const event = this.store.getEvent(delivery.eventId);
    const sub = this.store.getSubscriber(delivery.subscriberId);
    if (!event || !sub) {
      return this.store.updateDelivery(deliveryId, {
        status: "failed",
        nextAttemptAt: null,
        lastError: "evento ou destino removido",
      });
    }

    const attempts = delivery.attempts + 1;
    const timestamp = String(Math.floor(this.now() / 1000));
    let statusCode: number | null = null;
    let error: string | null = null;

    try {
      const res = await this.fetchImpl(sub.url, {
        method: "POST",
        headers: {
          "content-type": event.contentType,
          "x-hub-event-id": event.id,
          "x-hub-timestamp": timestamp,
          "x-hub-signature": sign(sub.secret, timestamp, event.body),
        },
        body: event.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      statusCode = res.status;
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    if (error === null) {
      return this.store.updateDelivery(deliveryId, {
        status: "delivered",
        attempts,
        nextAttemptAt: null,
        lastStatusCode: statusCode,
        lastError: null,
      });
    }

    const exhausted = attempts >= this.maxAttempts;
    return this.store.updateDelivery(deliveryId, {
      status: exhausted ? "failed" : "pending",
      attempts,
      nextAttemptAt: exhausted
        ? null
        : this.now() + backoffDelay(attempts, this.baseDelayMs, this.maxDelayMs),
      lastStatusCode: statusCode,
      lastError: error,
    });
  }

  start(intervalMs = 1_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
