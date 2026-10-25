// npm run inspector: run every scenario live and serve the inspector on 127.0.0.1 (default port 4317).
import { startInspector } from "./server.ts";

const port = Number(process.env.INSPECTOR_PORT ?? 4317);
const { url } = await startInspector(port);
console.log(`Bridge inspector: ${url} (fixture evidence; local only). Ctrl+C to stop.`);
