import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";

type Sent = { url: URL; method: string; body: unknown };

async function connect(reply: unknown = {}) {
  const sent: Sent[] = [];
  const server = createServer({
    baseUrl: "https://api.test.invalid",
    apiKey: "bench_sk_fixture",
    fetchImpl: async (input, init) => {
      sent.push({ url: new URL(String(input)), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body as string) : undefined });
      return new Response(JSON.stringify(reply), { headers: { "Content-Type": "application/json" } });
    },
  });
  const client = new Client({ name: "trends-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  return { client, server, sent };
}

describe("production trends", () => {
  it("reads trends read-only with windows forwarded as query parameters", async () => {
    const { client, server, sent } = await connect({ summary: { regressions: 1 }, criteria: [], alerts: [] });
    try {
      const { tools } = await client.listTools();
      const trends = tools.find((t) => t.name === "bench_get_production_trends")!;
      expect(trends.annotations?.readOnlyHint).toBe(true);
      for (const phrase of ["no evaluation", "regression", "new_failure_pattern", "recovered", "baseline"]) expect(trends.description).toContain(phrase);
      const result = await client.callTool({ name: "bench_get_production_trends", arguments: { path: { id: 12 }, query: { window: 50, previous_window: 100 } } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.method).toBe("GET");
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/12/production-trends");
      expect(sent[0]?.url.searchParams.get("window")).toBe("50");
      expect(sent[0]?.url.searchParams.get("previous_window")).toBe("100");
    } finally { await client.close(); await server.close(); }
  });

  it("lists alerts and acknowledges one as a write", async () => {
    const { client, server, sent } = await connect({ alert: { id: 4, status: "acknowledged" }, changed: true });
    try {
      const { tools } = await client.listTools();
      expect(tools.find((t) => t.name === "bench_list_production_alerts")?.annotations?.readOnlyHint).toBe(true);
      const ack = tools.find((t) => t.name === "bench_acknowledge_production_alert")!;
      expect(ack.annotations?.readOnlyHint).toBe(false);
      expect(ack.description).toContain("recover");
      await client.callTool({ name: "bench_list_production_alerts", arguments: { path: { id: 12 }, query: { status: "open" } } });
      const result = await client.callTool({ name: "bench_acknowledge_production_alert", arguments: { path: { id: 12, alertID: 4 } } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/12/production-alerts");
      expect(sent[0]?.url.searchParams.get("status")).toBe("open");
      expect(sent[1]?.method).toBe("POST");
      expect(sent[1]?.url.pathname).toBe("/api/ai-systems/12/production-alerts/4/acknowledge");
    } finally { await client.close(); await server.close(); }
  });

  it("mentions trends in the server instructions without implying spend", async () => {
    const { client, server } = await connect();
    try {
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("bench_get_production_trends");
      expect(instructions).toContain("spends no evaluations");
    } finally { await client.close(); await server.close(); }
  });
});
