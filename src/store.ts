import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Delivery, HubEvent, Source, StoreSnapshot, Subscriber } from "./types.ts";

/**
 * Armazenamento em memoria com persistencia opcional em arquivo JSON
 * (escrita atomica: grava em arquivo temporario e renomeia).
 */
export class Store {
  private sources = new Map<string, Source>();
  private subscribers = new Map<string, Subscriber>();
  private events = new Map<string, HubEvent>();
  private deliveries = new Map<string, Delivery>();
  private filePath: string | null;

  constructor(filePath: string | null = null) {
    this.filePath = filePath;
    if (filePath && existsSync(filePath)) {
      const snap = JSON.parse(readFileSync(filePath, "utf8")) as StoreSnapshot;
      snap.sources.forEach((s) => this.sources.set(s.id, s));
      snap.subscribers.forEach((s) => this.subscribers.set(s.id, s));
      snap.events.forEach((e) => this.events.set(e.id, e));
      snap.deliveries.forEach((d) => this.deliveries.set(d.id, d));
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    const snap: StoreSnapshot = {
      sources: [...this.sources.values()],
      subscribers: [...this.subscribers.values()],
      events: [...this.events.values()],
      deliveries: [...this.deliveries.values()],
    };
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(snap, null, 2));
    renameSync(tmp, this.filePath);
  }

  // --- origens e destinos -------------------------------------------------
  upsertSource(source: Source): Source {
    this.sources.set(source.id, source);
    this.persist();
    return source;
  }

  getSource(id: string): Source | undefined {
    return this.sources.get(id);
  }

  addSubscriber(input: Omit<Subscriber, "id">): Subscriber {
    const sub: Subscriber = { id: randomUUID(), ...input };
    this.subscribers.set(sub.id, sub);
    this.persist();
    return sub;
  }

  getSubscriber(id: string): Subscriber | undefined {
    return this.subscribers.get(id);
  }

  subscribersOf(sourceId: string): Subscriber[] {
    return [...this.subscribers.values()].filter((s) => s.sourceId === sourceId);
  }

  // --- eventos ------------------------------------------------------------
  findByExternalId(sourceId: string, externalId: string): HubEvent | undefined {
    return [...this.events.values()].find(
      (e) => e.sourceId === sourceId && e.externalId === externalId,
    );
  }

  addEvent(input: Omit<HubEvent, "id" | "receivedAt">): HubEvent {
    const event: HubEvent = { id: randomUUID(), receivedAt: new Date().toISOString(), ...input };
    this.events.set(event.id, event);
    this.persist();
    return event;
  }

  getEvent(id: string): HubEvent | undefined {
    return this.events.get(id);
  }

  listEvents(limit = 50): HubEvent[] {
    return [...this.events.values()].reverse().slice(0, limit);
  }

  // --- entregas -----------------------------------------------------------
  addDelivery(eventId: string, subscriberId: string, now: number): Delivery {
    const delivery: Delivery = {
      id: randomUUID(),
      eventId,
      subscriberId,
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      lastStatusCode: null,
      lastError: null,
    };
    this.deliveries.set(delivery.id, delivery);
    this.persist();
    return delivery;
  }

  getDelivery(id: string): Delivery | undefined {
    return this.deliveries.get(id);
  }

  updateDelivery(id: string, patch: Partial<Delivery>): Delivery {
    const current = this.deliveries.get(id);
    if (!current) throw new Error(`entrega inexistente: ${id}`);
    const next = { ...current, ...patch };
    this.deliveries.set(id, next);
    this.persist();
    return next;
  }

  listDeliveries(filter: { eventId?: string; status?: Delivery["status"] } = {}): Delivery[] {
    return [...this.deliveries.values()].filter(
      (d) =>
        (!filter.eventId || d.eventId === filter.eventId) &&
        (!filter.status || d.status === filter.status),
    );
  }
}
