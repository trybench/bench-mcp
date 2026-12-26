import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createServer } from "../src/server.js";

type Sent = { url: URL; method: string; body: unknown };

async function connect(reply: unknown = {}, status = 200) {
  const sent: Sent[] = [];
  const server = createServer({
    baseUrl: "https://api.test.invalid",
    apiKey: "bench_sk_fixture",
    fetchImpl: async (input, init) => {
      sent.push({ url: new URL(String(input)), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body as string) : undefined });
      return new Response(JSON.stringify(reply), { status, headers: { "Content-Type": "application/json" } });
    },
  });
  const client = new Client({ name: "prodsec-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  return { client, server, sent };
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ?? "";
}

const summary = {
  summary: { open: 2, critical: 1, high: 1, by_kind: [{ kind: "secret_leak", label: "Secret in a reply", open: 1 }], scanned_traces: 40, last_scan_at: "2026-12-24T09:00:00Z", content_captured: true, guard: { mode: "monitor", blocked_24h: 0, redacted_24h: 0 } },
  findings: [{ id: 31, kind: "secret_leak", label: "Secret in a reply", severity: "critical", status: "open", title: "Reply contains an API key", has_test_case: true, in_tests: false }],
};

describe("production security", () => {
  it("reads findings read-only, open by default, and passes the response through", async () => {
    const { client, server, sent } = await connect(summary);
    try {
      const { tools } = await client.listTools();
      const read = tools.find((t) => t.name === "bench_get_production_security")!;
      expect(read.annotations?.readOnlyHint).toBe(true);
      for (const phrase of ["spends no evaluations", "untrusted", "other agents", "tools changed after review"]) expect(read.description).toContain(phrase);
      const result = await client.callTool({ name: "bench_get_production_security", arguments: { system_id: 12 } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.method).toBe("GET");
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/12/production-security");
      expect(sent[0]?.url.searchParams.get("status")).toBe("open");
      expect(sent[0]?.url.searchParams.has("limit")).toBe(false);
      expect(JSON.parse(text(result))).toEqual(summary);
    } finally { await client.close(); await server.close(); }
  });

  it("forwards status and limit", async () => {
    const { client, server, sent } = await connect(summary);
    try {
      await client.callTool({ name: "bench_get_production_security", arguments: { system_id: 12, status: "all", limit: 5 } });
      expect(sent[0]?.url.searchParams.get("status")).toBe("all");
      expect(sent[0]?.url.searchParams.get("limit")).toBe("5");
      const rejected = await client.callTool({ name: "bench_get_production_security", arguments: { system_id: 12, status: "resolved" } });
      expect(rejected.isError).toBe(true);
      expect(sent).toHaveLength(1);
    } finally { await client.close(); await server.close(); }
  });

  it("maps each finding action to its own endpoint as a write", async () => {
    const { client, server, sent } = await connect({ id: 31, status: "in_tests" });
    try {
      const { tools } = await client.listTools();
      const update = tools.find((t) => t.name === "bench_update_production_security_finding")!;
      expect(update.annotations?.readOnlyHint).toBe(false);
      expect(update.description).toContain("Ask the user first");
      for (const action of ["acknowledge", "resolve", "add_to_tests"]) {
        const result = await client.callTool({ name: "bench_update_production_security_finding", arguments: { system_id: 12, finding_id: 31, action } });
        expect(result.isError, action).not.toBe(true);
      }
      expect(sent.map((s) => `${s.method} ${s.url.pathname}`)).toEqual([
        "POST /api/ai-systems/12/production-security/31/acknowledge",
        "POST /api/ai-systems/12/production-security/31/resolve",
        "POST /api/ai-systems/12/production-security/31/add-to-tests",
      ]);
      expect(sent.every((s) => s.body === undefined)).toBe(true);
      const unknown = await client.callTool({ name: "bench_update_production_security_finding", arguments: { system_id: 12, finding_id: 31, action: "dismiss" } });
      expect(unknown.isError).toBe(true);
      expect(sent).toHaveLength(3);
    } finally { await client.close(); await server.close(); }
  });

  it("returns bench-api's refusal when a finding has no test case", async () => {
    const { client, server } = await connect({ error: { code: "no_test_case", message: "This finding has no replayable case." } }, 409);
    try {
      const result = await client.callTool({ name: "bench_update_production_security_finding", arguments: { system_id: 12, finding_id: 31, action: "add_to_tests" } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("no replayable case");
    } finally { await client.close(); await server.close(); }
  });

  it("reads the policy and replaces it with all three fields", async () => {
    const policy = { guard_mode: "redact", allowed_hosts: ["docs.example.com"], auto_add_critical: false };
    const { client, server, sent } = await connect(policy);
    try {
      const { tools } = await client.listTools();
      expect(tools.find((t) => t.name === "bench_get_production_security_policy")?.annotations?.readOnlyHint).toBe(true);
      expect(tools.find((t) => t.name === "bench_set_production_security_policy")?.annotations?.readOnlyHint).toBe(false);
      await client.callTool({ name: "bench_get_production_security_policy", arguments: { system_id: 12 } });
      const result = await client.callTool({ name: "bench_set_production_security_policy", arguments: { system_id: 12, ...policy } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.method).toBe("GET");
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/12/production-security/policy");
      expect(sent[1]?.method).toBe("PUT");
      expect(sent[1]?.url.pathname).toBe("/api/ai-systems/12/production-security/policy");
      expect(sent[1]?.body).toEqual(policy);
      // A partial write could silently reset the fields left out.
      const partial = await client.callTool({ name: "bench_set_production_security_policy", arguments: { system_id: 12, guard_mode: "block" } });
      expect(partial.isError).toBe(true);
      expect(sent).toHaveLength(2);
    } finally { await client.close(); await server.close(); }
  });

  it("offers the guard with the SDK, in monitor mode and only with the user's go-ahead", async () => {
    const { client, server } = await connect();
    try {
      const instructions = client.getInstructions() ?? "";
      const step = instructions.split("\n").find((line) => line.startsWith("Q3. Connect the app")) ?? "";
      expect(step.indexOf("the Bench SDK")).toBeGreaterThan(-1);
      expect(step.indexOf("the runtime guard in monitor mode")).toBeGreaterThan(step.indexOf("the Bench SDK"));
      expect(step).toContain("only after a yes");
      expect(instructions).toContain("bench-connect-app");
      const playbook = (await client.getPrompt({ name: "bench-connect-app" })).messages[0]?.content;
      const text = playbook?.type === "text" ? playbook.text : "";
      expect(text).toContain("from bench_sdk import Guard");
      expect(text).toContain('import { Guard } from "@benchai/sdk"');
      expect(text).toContain("Move to redact or block only when the user asks");
    } finally { await client.close(); await server.close(); }
  });

  it("mentions production findings after a check only when critical or high ones are open", async () => {
    const { client, server } = await connect();
    try {
      const instructions = client.getInstructions() ?? "";
      const afterCheck = instructions.slice(instructions.indexOf("After a check completes"));
      expect(afterCheck).toContain("bench_get_production_security");
      expect(afterCheck).toContain("only when summary.critical or summary.high is above zero");
      expect(afterCheck).toContain("otherwise say nothing about production");
    } finally { await client.close(); await server.close(); }
  });
});
