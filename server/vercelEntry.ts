import "dotenv/config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApiApp } from "./app.ts";

const app = createApiApp();

export const config = {
  maxDuration: 60,
};

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url) {
    const parsed = new URL(req.url, "http://localhost");
    const rewrittenPath = parsed.searchParams.get("__vercel_path");
    if (rewrittenPath) {
      parsed.searchParams.delete("__vercel_path");
      const qs = parsed.searchParams.toString();
      req.url = qs ? `${rewrittenPath}?${qs}` : rewrittenPath;
    }
  }
  return app(req, res);
}
