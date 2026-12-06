// Demonstracao completa: sobe o hub e um destino que falha na 1a tentativa,
// envia um evento assinado (com dados ficticios) e mostra a entrega com retentativa.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Dispatcher } from "../src/dispatcher.ts";
import { createHubServer } from "../src/server.ts";
import { sign } from "../src/signature.ts";
import { Store } from "../src/store.ts";

const admin = { authorization: "Bearer demo", "content-type": "application/json" };

// Destino ficticio: devolve 500 na primeira chamada e 200 nas seguintes.
let hits = 0;
const receiver = createServer((req, res) => {
  hits++;
  req.resume();
  req.on("end", () => {
    console.log(`  destino recebeu chamada #${hits} -> ${hits === 1 ? 500 : 200}`);
    res.writeHead(hits === 1 ? 500 : 200).end();
  });
});
await new Promise<void>((r) => receiver.listen(0, r));
const receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/webhook`;

const store = new Store();
const dispatcher = new Dispatcher(store, { baseDelayMs: 300 });
const hub = createHubServer(store, dispatcher, { adminToken: "demo" });
await new Promise<void>((r) => hub.listen(0, r));
const hubUrl = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
dispatcher.start(100);

await fetch(`${hubUrl}/sources`, { method: "POST", headers: admin, body: JSON.stringify({ id: "loja-demo", secret: "segredo-demo" }) });
await fetch(`${hubUrl}/subscribers`, { method: "POST", headers: admin, body: JSON.stringify({ sourceId: "loja-demo", url: receiverUrl, secret: "segredo-destino" }) });

const body = JSON.stringify({ tipo: "pedido.criado", pedido: 1042, total: 189.9 });
const ts = String(Math.floor(Date.now() / 1000));
console.log("Enviando evento assinado ao hub...");
const res = await fetch(`${hubUrl}/hooks/loja-demo`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-timestamp": ts, "x-signature": sign("segredo-demo", ts, body), "x-event-id": "demo-1" },
  body,
});
const { id } = (await res.json()) as { id: string };
console.log(`Hub respondeu ${res.status}, evento ${id}`);

await new Promise((r) => setTimeout(r, 1500));
const deliveries = (await (await fetch(`${hubUrl}/events/${id}/deliveries`, { headers: admin })).json()) as Array<{ status: string; attempts: number }>;
console.log("Entregas:", deliveries.map((d) => `${d.status} apos ${d.attempts} tentativas`).join(", "));

dispatcher.stop();
hub.close();
receiver.close();
