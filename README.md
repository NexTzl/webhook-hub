# webhook-hub

Hub de webhooks em TypeScript, sem dependências de execução. Recebe eventos assinados de uma origem, deduplica e entrega a vários destinos, com retentativas e reenvio manual.

Todos os dados dos exemplos e testes são fictícios.

## O que faz

- **Recebimento assinado:** `POST /hooks/:origem` valida uma assinatura HMAC-SHA256 sobre `timestamp.corpo`. Rejeita adulteração, segredo errado e timestamps fora de ±5 min (proteção contra replay).
- **Idempotência:** o cabeçalho opcional `x-event-id` evita processar o mesmo evento duas vezes.
- **Entrega com retentativas:** cada destino cadastrado para a origem recebe o evento assinado com o próprio segredo. Falhas (HTTP não 2xx, timeout, erro de rede) são reagendadas com backoff exponencial (1s, 2s, 4s… até um teto) e, esgotadas as tentativas, ficam como `failed`.
- **Reenvio manual:** `POST /events/:id/replay` recoloca as entregas do evento na fila.
- **API administrativa** protegida por token: cadastro de origens e destinos, consulta de eventos e entregas.
- **Persistência opcional** em arquivo JSON, com escrita atômica.

## Como rodar

Requer Node.js 24 ou mais novo (executa TypeScript diretamente).

```bash
npm install            # só para typecheck (typescript e @types/node)
npm test               # 16 testes com o runner nativo do Node
npm run demo           # demonstração: destino falha uma vez e depois recebe
ADMIN_TOKEN=troque-me npm start
```

No PowerShell: `$env:ADMIN_TOKEN="troque-me"; npm start`.

Variáveis: `ADMIN_TOKEN` (obrigatória), `PORT` (padrão 3000), `DATA_FILE` (padrão `./data.json`).

## API

| Método e rota | Auth | Descrição |
|---|---|---|
| `GET /health` | não | Verificação de saúde |
| `POST /hooks/:origem` | assinatura | Recebe um evento (202; 200 se duplicado) |
| `POST /sources` | admin | `{ id, secret }` cadastra uma origem |
| `POST /subscribers` | admin | `{ sourceId, url, secret }` cadastra um destino |
| `GET /events?limit=` | admin | Eventos mais recentes |
| `GET /events/:id/deliveries` | admin | Entregas de um evento |
| `POST /events/:id/replay` | admin | Reenvia o evento a todos os destinos |
| `GET /deliveries?status=` | admin | Filtra por `pending`, `delivered` ou `failed` |

A auth admin usa o cabeçalho `Authorization: Bearer <ADMIN_TOKEN>`.

### Assinando um envio

```
timestamp = segundos desde a época
assinatura = "sha256=" + HMAC_SHA256(segredo, timestamp + "." + corpo)
```

Cabeçalhos: `x-timestamp`, `x-signature` e, opcionalmente, `x-event-id`. As entregas aos destinos usam o mesmo esquema com os cabeçalhos `x-hub-timestamp` e `x-hub-signature`, além de `x-hub-event-id`.

## Estrutura

```
src/signature.ts    assinatura e verificação HMAC
src/store.ts        armazenamento em memória + JSON
src/dispatcher.ts   fila de entregas, backoff e replay
src/server.ts       rotas HTTP
src/index.ts        ponto de entrada
test/               testes (assinatura, entregas, API)
scripts/demo.ts     demonstração ponta a ponta
```

## Limites conhecidos

Projeto de estudo: a fila e o armazenamento ficam em um único processo, sem banco de dados. Para uso real, troque o `Store` por um banco e a fila por um worker dedicado.

## Licença

MIT
