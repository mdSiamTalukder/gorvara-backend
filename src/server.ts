import { createApp } from "./app.js";
import { config } from "./config.js";

const app = createApp();

app.listen(config.port, () => {
  // Intentionally no secrets in logs
  console.log(`Gorvara Backend listening on port ${config.port}`);
});
