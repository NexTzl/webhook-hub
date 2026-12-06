import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Dispatcher } from "../src/dispatcher.ts";
import { createHubServer } from "../src/server.ts";
import { sign } from "../src/signature.ts";
import { Store } from "../src/store.ts";

const ADMIN = { authorization: "Bearer admin-teste", "content-type": "application/json" };
let base = "";
let store: Store;
let close: () => void;

before(async () => {
  store = new Store();
  store.upsertSource({ id: "pedidos", secret: "segredo-pedidos" });
  store.addSubscriber({ sourceId: "pedidos", url: "http://destino.test/x", secret: "d" });
  const dispatcher = new Dispatcher(store, { fetchImpl: async () => new Response("ok") });
  const server = createHubServer(store, dispatcher, { adminToken: "admin-teste" });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

after(() => close());

function signedPost(body: string, extra: Record<string, string> = {}, secret = "segredo-pedidos") {
  const ts = String(Math.floor(Date.now() / 1000));
  return fetch(`${base}/hooks/pedidos`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-timestamp": ts, "x-signature": sign(secret, ts, body), ...extra },
    body,
  });
}

test("health responde ok", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
});

test("aceita evento assinado e cria entrega", async () => {
  const res = await signedPost('{"pedido":1}');
  assert.equal(res.status, 202);
  const json = (await res.json()) as { id: string; deliveries: number };
  assert.equal(json.deliveries, 1);
  assert.ok(store.getEvent(json.id));
});

test("rejeita assinatura invalida e origem desconhecida", async () => {
  assert.equal((await signedPost('{"a":1}', {}, "errado")).status, 401);
  const res = await fetch(`${base}/hooks/inexistente`, { method: "POST", body: "{}" });
  assert.equal(res.status, 404);
});

test("deduplica por x-event-id", async () => {
  const first = await signedPost('{"n":2}', { "x-event-id": "evt-dup" });
  const second = await signedPost('{"n":2}', { "x-event-id": "evt-dup" });
  assert.equal(first.status, 202);
  assert.equal(second.status, 200);
  const a = (await first.json()) as { id: string };
  const b = (await second.json()) as { id: string; duplicate: boolean };
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
});

test("API administrativa exige token", async () => {
  assert.equal((await fetch(`${base}/events`)).status, 401);
  const res = await fetch(`${base}/events`, { headers: ADMIN });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(await res.json()));
});

test("cadastra origem e destino, e valida entradas", async () => {
  const src = await fetch(`${base}/sources`, { method: "POST", headers: ADMIN, body: JSON.stringify({ id: "novo", secret: "s" }) });
  assert.equal(src.status, 201);
  const bad = await fetch(`${base}/subscribers`, { method: "POST", headers: ADMIN, body: JSON.stringify({ sourceId: "novo", url: "nao-e-url", secret: "s" }) });
  assert.equal(bad.status, 400);
  const ok = await fetch(`${base}/subscribers`, { method: "POST", headers: ADMIN, body: JSON.stringify({ sourceId: "novo", url: "http://a.test/h", secret: "s" }) });
  assert.equal(ok.status, 201);
});

test("corpo grande demais recebe 413 (e nao uma conexao derrubada)", async () => {
  const res = await fetch(`${base}/hooks/pedidos`, { method: "POST", body: "x".repeat(3_000_000) });
  assert.equal(res.status, 413);
  const admin = await fetch(`${base}/sources`, { method: "POST", headers: ADMIN, body: "x".repeat(3_000_000) });
  assert.equal(admin.status, 413);
});

test("replay de evento inexistente retorna 404", async () => {
  const res = await fetch(`${base}/events/nao-existe/replay`, { method: "POST", headers: ADMIN });
  assert.equal(res.status, 404);
});
