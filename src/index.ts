import { Dispatcher } from "./dispatcher.ts";
import { createHubServer } from "./server.ts";
import { Store } from "./store.ts";

const port = Number(process.env.PORT ?? 3000);
const adminToken = process.env.ADMIN_TOKEN;
if (!adminToken) {
  console.error("Defina ADMIN_TOKEN (ex.: ADMIN_TOKEN=troque-me npm start).");
  process.exit(1);
}

const store = new Store(process.env.DATA_FILE ?? "./data.json");
const dispatcher = new Dispatcher(store);
dispatcher.start();

createHubServer(store, dispatcher, { adminToken }).listen(port, () => {
  console.log(`webhook-hub ouvindo em http://localhost:${port}`);
});
