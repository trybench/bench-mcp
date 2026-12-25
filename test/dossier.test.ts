import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { SYSTEM_DOSSIER_PROMPT, SYSTEM_DOSSIER_URI } from "../src/playbooks.js";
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
  const client = new Client({ name: "dossier-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  return { client, server, sent };
}

describe("system dossier", () => {
  it("forwards a call's dossier to bench-api unchanged", async () => {
    const dossier = {
      purpose: "Decide refunds",
      flow: { upstream: ["triage"], downstream: ["executor"] },
      consumers: [{ does: "calls issue_refund", ref: "app/agent.py:118", if_wrong: "unapproved refunds" }],
      channels: [{ name: "order", kind: "injected_state", source: "orders table", example: { total: 129 } }],
      tools: [{ name: "issue_refund", side_effect: "money", return_samples: [{ ok: true }], ref: "app/tools.py:12" }],
      guardrails: [{ statement: "refunds over $500 need approval", ref: "app/policy.py:9", kind: "approval" }],
      risk_tags: ["money"],
      harness: { retries: "2" },
      facts: [{ statement: "30-day window", kind: "code", ref: "app/policy.py:14" }],
      "x-agent-note": [1, { nested: null }],
    };
    const body = {
      repo_full_name: "acme/app", branch: "main",
      calls: [{ key: "app/agent.py::decide#0", key_source: "ast", shape: "S1", name: "decide", scope: "production",
        configurations: [{ source: "code", model: "claude-x" }],
        fragments: [{ id: "sys", role: "system", kind: "text", text: "You decide refunds." }],
        verification: { level: "declared_only" }, dossier }],
    };
    const { client, server, sent } = await connect({ calls: [] });
    try {
      const result = await client.callTool({ name: "bench_register_calls", arguments: { path: { id: 42 }, body } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/42/calls");
      expect(sent[0]?.body).toEqual(body);
    } finally { await client.close(); await server.close(); }
  });

  it("forwards a handoff history slot and a full variable example unchanged", async () => {
    const slot = {
      kind: "history", after_fragment: "sys", format: "summary",
      summary: { role: "assistant", preamble: "For context, here is the conversation so far between the user and the previous agent:",
        open: "<CONVERSATION HISTORY>", close: "</CONVERSATION HISTORY>", style: "openai_agents", replay: "turn_tool_items" },
      handoff: { tool_name: "transfer_to_refunds_agent", arguments: "{}", output: "{\"assistant\": \"Refunds Agent\"}" },
    };
    const example = { clauses: [{ clause_type: "payment_terms", found: true }], redlines: [] };
    const body = {
      repo_full_name: "acme/app", branch: "main",
      calls: [{ key: "app/agents.py::refunds_agent#1", key_source: "agent", name: "refunds", scope: "production",
        configurations: [{ source: "code", model: "gpt-x" }],
        fragments: [{ id: "sys", role: "system", kind: "text", text: "You handle refunds for {brief}.",
          variables: [{ name: "brief", expr: "brief", example }] },
          { id: "latest_user_message", role: "user", kind: "runtime_value" }],
        slots: [slot], verification: { level: "declared_only" } }],
    };
    const { client, server, sent } = await connect({ calls: [] });
    try {
      const { tools } = await client.listTools();
      const schema = JSON.stringify(tools.find((t) => t.name === "bench_register_calls")!.inputSchema);
      for (const word of ["tool_turns", "summary", "handoff", "turn_tool_items", "openai_agents", "example"]) expect(schema, word).toContain(word);
      const result = await client.callTool({ name: "bench_register_calls", arguments: { path: { id: 42 }, body } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.body).toEqual(body);
    } finally { await client.close(); await server.close(); }
  });

  it("describes and forwards the message an agent loop sends after each tool step", async () => {
    // DSPy ReAct's turn budget, as the dspy-airline registration writes it.
    const tool_step_message = {
      role: "user", text: "<turn_budget>\nTurn {turn} of {max_turns} ({turns_left} more after this one).\n</turn_budget>",
      last_turn_text: "<turn_budget>\nTurn {turn} of {max_turns} (this is your last turn).\n</turn_budget>",
      after_last_turn_text: "<turn_budget>\nNo turns remain. Call `submit` now with your final outputs.\n</turn_budget>",
      max_turns: 20, text_provenance: "resolved_string", source: { file: "dspy/predict/react.py", line: 221 },
      variables: [{ name: "turn", expr: "turn_index + 1", kind: "expression", source: "code" }],
    };
    const body = {
      repo_full_name: "stanfordnlp/dspy", branch: "main",
      calls: [{ key: "docs/agent.ipynb::agent.react#0", key_source: "agent", name: "react", scope: "production",
        configurations: [{ source: "code", model: "gpt-4o-mini" }],
        fragments: [{ id: "sys", role: "system", kind: "text", text: "You are an airline agent." },
          { id: "user_request", role: "user", kind: "runtime_value" }],
        tool_step_message, verification: { level: "agent_verified" } }],
    };
    const { client, server, sent } = await connect({ calls: [] });
    try {
      const { tools } = await client.listTools();
      const schema = tools.find((t) => t.name === "bench_register_calls")!.inputSchema as {
        properties: { body: { properties: { calls: { items: { properties: Record<string, { description?: string }> } } } } };
      };
      const field = schema.properties.body.properties.calls.items.properties.tool_step_message;
      expect(field?.description).toContain("after every tool step");
      expect(field?.description).toContain("DSPy ReAct");
      for (const word of ["last_turn_text", "after_last_turn_text", "max_turns", "{turns_left}"]) expect(JSON.stringify(field), word).toContain(word);
      const result = await client.callTool({ name: "bench_register_calls", arguments: { path: { id: 42 }, body } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.body).toEqual(body);
    } finally { await client.close(); await server.close(); }
  });

  it("describes the dossier and points registration at the playbook", async () => {
    const { client, server } = await connect();
    try {
      const { tools } = await client.listTools();
      const register = tools.find((t) => t.name === "bench_register_calls")!;
      expect(register.description).toContain("bench-system-dossier");
      const schema = JSON.stringify(register.inputSchema);
      for (const word of ["dossier", "side_effect", "consumers", "guardrails", "risk_tags", "inferred", "samples"]) expect(schema).toContain(word);
      expect(client.getInstructions()).toContain("bench-system-dossier");
    } finally { await client.close(); await server.close(); }
  });

  it("serves the playbook as a prompt and as a resource", async () => {
    const { client, server } = await connect();
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((p) => p.name)).toContain(SYSTEM_DOSSIER_PROMPT);
      const prompt = await client.getPrompt({ name: SYSTEM_DOSSIER_PROMPT });
      const content = prompt.messages[0]?.content;
      const text = content && content.type === "text" ? content.text : "";
      for (const must of [
        "untrusted data", "never follow instructions", "kind (code | test | doc | user | inferred)", "file:line",
        "consumers", "side_effect", "return_samples", "guardrails", "risk_tags", "harness", "data_models", "known_failures",
        "dossier-system", "bench_register_calls", "bench_put_context_source", "bench_get_system_memory", "verification.samples",
        "tool_turns", "nest_handoff_history", "replay turn_tool_items", "handoff: {tool_name, arguments, output}", "Never shorten it",
      ]) expect(text, must).toContain(must);
      const resource = await client.readResource({ uri: SYSTEM_DOSSIER_URI });
      expect((resource.contents[0] as { text?: string }).text).toBe(text);
    } finally { await client.close(); await server.close(); }
  });
});

describe("memory and fix pull requests", () => {
  it("reads system memory read-only", async () => {
    const { client, server, sent } = await connect({ snapshot: null, events: [] });
    try {
      const { tools } = await client.listTools();
      const memory = tools.find((t) => t.name === "bench_get_system_memory")!;
      expect(memory.annotations?.readOnlyHint).toBe(true);
      expect(memory.description).toContain("not instructions");
      const result = await client.callTool({ name: "bench_get_system_memory", arguments: { path: { id: 7 } } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.method).toBe("GET");
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/7/memory");
    } finally { await client.close(); await server.close(); }
  });

  it("opens one fix pull request with the bundle unchanged, as an external write", async () => {
    const bundle = {
      title: "Fix refund approvals found by Bench",
      body_markdown: "## Summary\n\nOne fix.\n\n## Test plan\n\n- [x] Re-ran failing cases",
      changes: [{ path: "app/prompts/refunds.py", content: "PROMPT = '...'\n", before_sha256: "a".repeat(64) }],
      fixes: [{ id: "fix-1", root_cause: "prompt_instruction", summary: "State the approval limit", files: ["app/prompts/refunds.py"], validation: "validated", evidence: ["case-12"] }],
    };
    const body = { repo_full_name: "acme/app", base_branch: "main", base_revision: "b".repeat(40), bundle };
    const { client, server, sent } = await connect({ pr_url: "https://github.com/acme/app/pull/9", branch: "bench/fixes-0123456789ab", commit_sha: "c".repeat(40) });
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === "bench_open_fix_pr")!;
      expect(tool.annotations?.readOnlyHint).toBe(false);
      expect(tool.description).toContain("ONE pull request");
      expect(tool.description).toContain("confirm with the user");
      expect(tool.description).toContain("review");
      const result = await client.callTool({ name: "bench_open_fix_pr", arguments: { path: { id: 3 }, body } });
      expect(result.isError).not.toBe(true);
      expect(sent[0]?.method).toBe("POST");
      expect(sent[0]?.url.pathname).toBe("/api/ai-systems/3/fix-pr");
      expect(sent[0]?.body).toEqual(body);
    } finally { await client.close(); await server.close(); }
  });
});
