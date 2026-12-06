import assert from "node:assert/strict";
import { test } from "node:test";
import { backoffDelay, Dispatcher } from "../src/dispatcher.ts";
import { verify } from "../src/signature.ts";
import { Store } from "../src/store.ts";

function setup(fetchImpl: typeof fetch, maxAttempts = 3) {
  let clock = 1_800_000_000_000;
  const store = new Store();
  store.upsertSource({ id: "pagamentos", secret: "s1" });
  const sub = store.addSubscriber({ sourceId: "pagamentos", url: "http://destino.test/hook", secret: "s2" });
  const dispatcher = new Dispatcher(store, {
    fetchImpl,
    maxAttempts,
    baseDelayMs: 1000,
    now: () => clock,
  });
  const event = store.addEvent({ sourceId: "pagamentos", externalId: null, contentType: "application/json", body: '{"ok":true}' });
  return { store, dispatcher, sub, event, advance: (ms: number) => (clock += ms), clock: () => clock };
}

test("backoff exponencial com teto", () => {
  assert.equal(backoffDelay(1, 1000, 60_000), 1000);
  assert.equal(backoffDelay(3, 1000, 60_000), 4000);
  assert.equal(backoffDelay(10, 1000, 60_000), 60_000);
});

test("entrega com sucesso e assina a requisicao", async () => {
  let seen: { headers: Headers; body: string } | null = null;
  const fake: typeof fetch = async (_url, init) => {
    seen = { headers: new Headers(init?.headers), body: String(init?.body) };
    return new Response("ok", { status: 200 });
  };
  const { store, dispatcher, event, clock } = setup(fake);
  dispatcher.enqueue(event);
  assert.equal(await dispatcher.tick(), 1);

  const [delivery] = store.listDeliveries({ eventId: event.id });
  assert.equal(delivery?.status, "delivered");
  assert.equal(delivery?.attempts, 1);
  assert.ok(seen);
  const { headers, body } = seen as { headers: Headers; body: string };
  assert.equal(
    verify("s2", headers.get("x-hub-timestamp")!, body, headers.get("x-hub-signature")!, clock()),
    true,
  );
});

test("falha, reagenda com backoff e depois entrega", async () => {
  let calls = 0;
  const fake: typeof fetch = async () => new Response("", { status: ++calls < 2 ? 503 : 200 });
  const { store, dispatcher, event, advance, clock } = setup(fake);
  dispatcher.enqueue(event);

  await dispatcher.tick();
  let [d] = store.listDeliveries({ eventId: event.id });
  assert.equal(d?.status, "pending");
  assert.equal(d?.lastStatusCode, 503);
  assert.equal(d?.nextAttemptAt, clock() + 1000);

  assert.equal(await dispatcher.tick(), 0); // ainda nao venceu
  advance(1000);
  assert.equal(await dispatcher.tick(), 1);
  [d] = store.listDeliveries({ eventId: event.id });
  assert.equal(d?.status, "delivered");
  assert.equal(d?.attempts, 2);
});

test("esgota tentativas e marca falha definitiva; replay recoloca na fila", async () => {
  const fake: typeof fetch = async () => {
    throw new Error("conexao recusada");
  };
  const { store, dispatcher, event, advance } = setup(fake, 2);
  dispatcher.enqueue(event);
  await dispatcher.tick();
  advance(1000);
  await dispatcher.tick();

  let [d] = store.listDeliveries({ eventId: event.id });
  assert.equal(d?.status, "failed");
  assert.equal(d?.lastError, "conexao recusada");
  assert.equal(d?.nextAttemptAt, null);

  dispatcher.replay(event.id);
  [d] = store.listDeliveries({ eventId: event.id });
  assert.equal(d?.status, "pending");
  assert.equal(d?.attempts, 0);
});
