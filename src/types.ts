export interface Source {
  id: string;
  /** Segredo compartilhado com quem envia os webhooks para o hub. */
  secret: string;
}

export interface Subscriber {
  id: string;
  sourceId: string;
  url: string;
  /** Segredo usado para assinar as entregas feitas a este destino. */
  secret: string;
}

export interface HubEvent {
  id: string;
  sourceId: string;
  /** Chave de idempotencia enviada pelo remetente (cabecalho x-event-id), se houver. */
  externalId: string | null;
  receivedAt: string;
  contentType: string;
  body: string;
}

export type DeliveryStatus = "pending" | "delivered" | "failed";

export interface Delivery {
  id: string;
  eventId: string;
  subscriberId: string;
  status: DeliveryStatus;
  attempts: number;
  /** Epoch ms da proxima tentativa; null quando entregue ou falha definitiva. */
  nextAttemptAt: number | null;
  lastStatusCode: number | null;
  lastError: string | null;
}

export interface StoreSnapshot {
  sources: Source[];
  subscribers: Subscriber[];
  events: HubEvent[];
  deliveries: Delivery[];
}
