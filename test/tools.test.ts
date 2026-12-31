import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it } from "vitest";

import { BenchClient } from "../src/client/http.js";
import { operationCatalog } from "../src/operations.js";
import { createServer } from "../src/server.js";

/**
 * A stub bench-api. Each test declares the responses it wants; anything
 * unexpected fails loudly rather than returning a default, so a tool
 * calling the wrong endpoint shows up as a test failure.
 */
class StubApi {
  readonly calls: Array<{ method: string; url: string; body: string | null; auth: string | null }> = [];
  private routes = new Map<string, { status: number; body: unknown }>();

  on(method: string, path: string, body: unknown, status = 200): this {
    this.routes.set(`${method} ${path}`, { status, body });
    return this;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);

    this.calls.push({
      method,
      url: url.pathname + url.search,
      body: typeof init?.body === "string" ? init.body : null,
      auth: headers.get("Authorization"),
    });

    const route = this.routes.get(`${method} ${url.pathname}`);
    if (!route) {
      return new Response(JSON.stringify({ error: { code: "test_unrouted", message: `no stub for ${method} ${url.pathname}` } }), {
        status: 599,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify(route.body), {
      status: route.status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

async function connect(api: StubApi): Promise<Client> {
  const server = createServer({
    baseUrl: "https://api.test.invalid",
    apiKey: "bench_sk_testkey",
    fetchImpl: api.fetch,
    // The suite covers the full tool set; hiding is tested below.
    githubScanning: true,
  });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** Parses the JSON a tool returned in its text content. */
function resultJson(result: { content: Array<{ type: string; text?: string }> }): unknown {
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  return JSON.parse(text);
}

function resultText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.find((c) => c.type === "text")?.text ?? "";
}

let api: StubApi;

beforeEach(() => {
  api = new StubApi();
});

describe("tool surface", () => {
  // Pins the v1 scope decision: the core loop only. If a per-stage tool
  // gets added back without a deliberate scope change, this fails.
  //
  // Seventeen, not the sixteen originally scoped: adding
  // GET /api/evaluation-runs/{id} to bench-api earned bench_get_evaluation
  // its own tool, where the plan had folded single-run polling into
  // bench_list_evaluations.
  it("exposes the agreed tools including complete system benching", async () => {
    const client = await connect(api);
    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual([
      ...operationCatalog.operations.filter(op => op.mcp && !op.mcp_legacy).map(op => `bench_${op.id}`),
      "bench_activate_installation",
      "bench_cancel_evaluation",
      "bench_connect_github",
      "bench_connection_status",
      "bench_fetch_website_text",
      "bench_generate_business_context",
      "bench_generate_eval_benchmark",
      "bench_get_baseline",
      "bench_get_business_context",
      "bench_get_eval_benchmark",
      "bench_get_evaluation",
      "bench_get_optimization",
      "bench_get_recommendation",
      "bench_get_scan",
      "bench_list_branches",
      "bench_list_evaluations",
      "bench_list_repos",
      "bench_open_prompt_pr",
      "bench_rerun_evaluation",
      "bench_scan_repo",
      "bench_start_evaluation",
      "bench_runtime_eval_plan",
      "bench_runtime_eval_run",
      "bench_runtime_eval_results",
      "bench_runtime_eval_events",
      "bench_runtime_eval_control",
      "bench_runtime_eval_review_cases",
      "bench_runtime_eval_review",
      "bench_start_system_evaluation",
      "bench_submit_run_review",
      "bench_upload_prompts",
      "bench_whoami",
      "bench_list_systems",
      "bench_get_system",
      "bench_get_system_context",
      "bench_list_context_sources",
      "bench_save_system_context",
      "bench_list_test_library",
      "bench_save_test_case",
      "bench_save_criterion",
      "bench_list_datasets",
      "bench_import_dataset_cases",
      "bench_get_evaluation_artifacts",
      "bench_get_fix_brief",
      "bench_get_runtime_evaluations",
      "bench_evaluation_allowance",
      "bench_list_production_traces",
      "bench_get_production_trace",
      "bench_check_production_span",
      "bench_get_production_check",
      "bench_retry_production_check",
      "bench_get_production_security",
      "bench_update_production_security_finding",
      "bench_get_production_security_policy",
      "bench_set_production_security_policy",
    ].sort());
  });

  it("marks read-only tools so clients can auto-approve them", async () => {
    const client = await connect(api);
    const { tools } = await client.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);

    expect(readOnly).toContain("bench_get_baseline");
    expect(readOnly).toContain("bench_whoami");
    // Anything that spends an evaluation or writes to GitHub must not be
    // auto-approvable.
    expect(readOnly).not.toContain("bench_start_evaluation");
    expect(readOnly).not.toContain("bench_open_prompt_pr");
    expect(readOnly).not.toContain("bench_scan_repo");
  });

  it("tells the model about the review gate in the server instructions", async () => {
    const client = await connect(api);
    // A model that does not know about the pause will start a run and
    // wait forever, so this is load-bearing text, not documentation.
    expect(client.getInstructions()).toContain("awaiting_review");
    expect(client.getInstructions()).toContain("bench_submit_run_review");
  });
});

describe("setup and after-check guidance", () => {
  it("says what goes to Bench and what stays local", async () => {
    const instructions = (await connect(new StubApi())).getInstructions() ?? "";
    expect(instructions).toContain("What goes to Bench and what stays local");
    expect(instructions).toContain("secrets, .env files and credentials");
    expect(instructions).toContain("only when the GitHub App is connected");
  });

  it("asks the five setup questions in order, with the check last", async () => {
    const instructions = (await connect(new StubApi())).getInstructions() ?? "";
    const q1 = instructions.indexOf("Q1. Which system and calls");
    const q2 = instructions.indexOf("Q2. Are these the rules");
    const q3 = instructions.indexOf("Q3. Connect the app");
    const q4 = instructions.indexOf("Q4. Connect GitHub");
    const q5 = instructions.indexOf("Q5. Start the check");
    expect(q1).toBeGreaterThan(-1);
    expect(q2).toBeGreaterThan(q1);
    expect(q3).toBeGreaterThan(q2);
    expect(q4).toBeGreaterThan(q3);
    expect(q5).toBeGreaterThan(q4);
    expect(instructions).toContain("The user can skip Q3 and Q4");
    expect(instructions).toContain("Start only after the user agrees.");
  });

  it("keeps what a new setup must not miss inside the first 4,000 characters", async () => {
    // Claude Code cuts server instructions there, so later text may never be read.
    const seen = ((await connect(new StubApi())).getInstructions() ?? "").slice(0, 4000);
    for (const part of [
      "What goes to Bench and what stays local",
      "Q1.", "Q2.", "Q3. Connect the app", "Q4. Connect GitHub", "Q5. Start the check",
      "Start only after the user agrees.",
      "Draft PR #N is ready",
      "otherwise say nothing about production",
    ])
      expect(seen, part).toContain(part);
  });

  it("connects the app with consent, a production label and an explicit content choice", async () => {
    const client = await connect(new StubApi());
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("write it to the app only after a yes");
    // Bench only starts automatic fixes for events labeled production.
    expect(instructions).toContain('environment "production"');
    expect(instructions).toContain("content capture, off by default");
    const prompt = await client.getPrompt({ name: "bench-connect-app" });
    const text = JSON.stringify(prompt.messages);
    for (const part of ["BENCH_ENVIRONMENT", "evaluate_system", "monitor", "bench.component_id", "never print or commit"])
      expect(text, part).toContain(part);
    const resource = await client.readResource({ uri: "bench://playbooks/connect-app" });
    expect(JSON.stringify(resource.contents)).toContain("Label production");
    // The playbook may only name tools this server has.
    const tools = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const named of new Set(text.match(/bench_[a-z_]+/g) ?? []))
      if (named !== "bench_sdk") expect(tools.has(named), named).toBe(true);
  });

  it("exposes the tools the after-check guidance names", async () => {
    const tools = (await (await connect(new StubApi())).listTools()).tools;
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of [
      "bench_get_run_fixes",
      "bench_list_system_fixes",
      "bench_get_automation_level",
      "bench_get_inbox",
      "bench_get_notification_settings",
    ])
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    // Planning again, opening a PR or changing what Bench does are writes.
    for (const name of [
      "bench_replan_run_fixes",
      "bench_open_run_fix_pr",
      "bench_set_automation_level",
      "bench_set_notification_settings",
      "bench_test_notifications",
    ])
      expect(byName.get(name)?.annotations?.readOnlyHint, name).not.toBe(true);
    // Dismissing an inbox row is a web decision, not the agent's.
    expect(byName.has("bench_dismiss_inbox_item")).toBe(false);
    // Every tool the instructions name exists.
    const instructions = (await connect(new StubApi())).getInstructions() ?? "";
    for (const named of new Set(instructions.match(/bench_[a-z_]+/g) ?? []))
      // bench_fix is a field of a published report, not a tool; bench_sdk is
      // the Python package in the guard snippet.
      if (named !== "bench_scan_repo" && named !== "bench_fix" && named !== "bench_sdk") expect(byName.has(named), named).toBe(true);
  });

  it("reports the fixes after a check and applies one by number", async () => {
    const instructions = (await connect(new StubApi())).getInstructions() ?? "";
    expect(instructions).toContain("call bench_get_run_fixes");
    expect(instructions).toContain("Draft PR #N is ready");
    expect(instructions).toContain("apply Bench change N");
    expect(instructions).toContain("Never apply a fix marked left_out");
  });
});

describe("authentication", () => {
  it("sends the API key as a bearer token on every call", async () => {
    api.on("GET", "/api/auth/me", { email: "user@example.com" });
    const client = await connect(api);

    await client.callTool({ name: "bench_whoami", arguments: {} });

    expect(api.calls[0]?.auth).toBe("Bearer bench_sk_testkey");
  });
});

describe("request shapes", () => {
  it("scans a repo with the branch as a query parameter", async () => {
    api.on("POST", "/api/repos/trybench/bench-api/scan", { repo_full_name: "trybench/bench-api" });
    const client = await connect(api);

    await client.callTool({
      name: "bench_scan_repo",
      arguments: { owner: "trybench", repo: "bench-api", branch: "dev" },
    });

    expect(api.calls[0]).toMatchObject({
      method: "POST",
      url: "/api/repos/trybench/bench-api/scan?branch=dev",
    });
  });

  it("passes branch and call site to stage result reads", async () => {
    api.on("GET", "/api/repos/trybench/bench-api/baseline/latest", { result: {} });
    const client = await connect(api);

    await client.callTool({
      name: "bench_get_baseline",
      arguments: {
        owner: "trybench",
        repo: "bench-api",
        branch: "dev",
        call_site_id: "agents/support.py:120",
      },
    });

    expect(api.calls[0]?.url).toBe(
      "/api/repos/trybench/bench-api/baseline/latest?branch=dev&call_site_id=agents%2Fsupport.py%3A120&view=summary",
    );
  });

  it("defaults generate_context to true so one call covers the whole pipeline", async () => {
    api.on("POST", "/api/evaluation-runs", { runs: [{ id: 1 }] }, 202);
    const client = await connect(api);

    await client.callTool({
      name: "bench_start_evaluation",
      arguments: {
        repo_full_name: "trybench/bench-api",
        branch: "dev",
        prompts: [{ call_site_id: "agents/support.py:120" }],
      },
    });

    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toMatchObject({ generate_context: true });
  });

  it("reads a single run rather than listing every run", async () => {
    api.on("GET", "/api/evaluation-runs/42", { run: { id: 42, status: "awaiting_review" } });
    const client = await connect(api);

    const result = await client.callTool({ name: "bench_get_evaluation", arguments: { run_id: 42 } });

    expect(api.calls[0]?.url).toBe("/api/evaluation-runs/42");
    expect(resultJson(result as never)).toMatchObject({ run: { status: "awaiting_review" } });
  });

  it("submits reviewed test cases to release the gate", async () => {
    api.on("POST", "/api/evaluation-runs/42/review", { ok: true });
    const client = await connect(api);

    await client.callTool({
      name: "bench_submit_run_review",
      arguments: { run_id: 42, test_cases: [{ input: "hello" }] },
    });

    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toEqual({ test_cases: [{ input: "hello" }] });
  });
});

describe("uploads", () => {
  it("rejects unsupported file types before calling bench-api", async () => {
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_upload_prompts",
      arguments: { files: [{ path: "prompt.py", content: "SYSTEM = 'hi'" }] },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result as never)).toContain("only .md, .txt, .json, .yaml");
    expect(api.calls).toHaveLength(0);
  });

  it("requires some content", async () => {
    const client = await connect(api);

    const result = await client.callTool({ name: "bench_upload_prompts", arguments: {} });

    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it("uploads accepted files as multipart", async () => {
    api.on("POST", "/api/prompt-scans", { repo_full_name: "upload/abc123", branch: "prompts" });
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_upload_prompts",
      arguments: { files: [{ path: "system.md", content: "You are helpful." }], model: "gpt-4o" },
    });

    expect(api.calls[0]?.method).toBe("POST");
    expect(resultJson(result as never)).toMatchObject({ repo_full_name: "upload/abc123" });
  });
});

describe("error translation", () => {
  it("explains an exhausted plan and marks it as not worth retrying", async () => {
    api.on(
      "POST",
      "/api/evaluation-runs",
      { error: { code: "no_active_plan", message: "an active subscription is required" } },
      403,
    );
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_start_evaluation",
      arguments: {
        repo_full_name: "trybench/bench-api",
        branch: "dev",
        prompts: [{ call_site_id: "a.py:1" }],
      },
    });

    expect(result.isError).toBe(true);
    const text = resultText(result as never);
    expect(text).toContain("an active subscription is required");
    expect(text).toContain("will not succeed on retry");
  });

  it("points at the right recovery for a missing scan", async () => {
    api.on(
      "POST",
      "/api/evaluation-runs",
      { error: { code: "scan_not_found", message: "no stored scan for this repo/branch yet" } },
      404,
    );
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_start_evaluation",
      arguments: {
        repo_full_name: "trybench/bench-api",
        branch: "dev",
        prompts: [{ call_site_id: "a.py:1" }],
      },
    });

    expect(resultText(result as never)).toContain("bench_scan_repo");
  });

  it("surfaces a key scoped to other repositories", async () => {
    api.on(
      "POST",
      "/api/repos/trybench/bench-web/scan",
      { error: { code: "repo_not_allowed", message: "this API key is not scoped to trybench/bench-web" } },
      403,
    );
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_scan_repo",
      arguments: { owner: "trybench", repo: "bench-web", branch: "dev" },
    });

    const text = resultText(result as never);
    expect(text).toContain("not scoped to trybench/bench-web");
    expect(text).toContain("will not succeed on retry");
  });

  it("refuses a PR for an uploaded prompt set without calling bench-api", async () => {
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_open_prompt_pr",
      arguments: {
        owner: "upload",
        repo: "abc123",
        title: "Improve prompt",
        changes: [{ path: "p.md", content: "x" }],
      },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result as never)).toContain("not backed by a repository");
    expect(api.calls).toHaveLength(0);
  });

  it("reports an unreachable bench-api as a network error", async () => {
    const server = createServer({
      baseUrl: "https://api.test.invalid",
      apiKey: "bench_sk_testkey",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const result = await client.callTool({ name: "bench_whoami", arguments: {} });

    expect(result.isError).toBe(true);
    expect(resultText(result as never)).toContain("could not reach bench-api");
  });
});

describe("connecting GitHub", () => {
  // A disconnected account used to be a dead end: the agent could report
  // "not connected" but had nothing to offer next.
  it("hands back the install link so a disconnected account has a next step", async () => {
    api.on("GET", "/api/github/install-url", {
      url: "https://github.com/apps/bench-staging/installations/new",
    });
    const client = await connect(api);

    const result = await client.callTool({ name: "bench_connect_github", arguments: {} });

    expect(api.calls[0]?.url).toBe("/api/github/install-url?headless=true");
    expect(resultJson(result as never)).toMatchObject({
      url: "https://github.com/apps/bench-staging/installations/new",
    });
  });
})

describe("switching GitHub account", () => {
  it("activates a different installation", async () => {
    api.on("POST", "/api/github/installations/987/activate", { status: "connected" });
    const client = await connect(api);

    const result = await client.callTool({
      name: "bench_activate_installation",
      arguments: { installation_id: 987 },
    });

    expect(api.calls[0]).toMatchObject({
      method: "POST",
      url: "/api/github/installations/987/activate",
    });
    expect(result.isError).toBeFalsy();
  });
})

describe("run status vocabulary", () => {
  // A run ends as "completed". An earlier version of these descriptions
  // said "succeeded", a status bench-api never emits — an agent following
  // that guidance polls until the 48-hour review timeout instead of
  // reading the results. Caught during the first real staging run.
  it("never tells the agent to wait for a status bench-api does not emit", async () => {
    const client = await connect(api);
    const { tools } = await client.listTools();

    const surface = [
      client.getInstructions() ?? "",
      ...tools.map((t) => `${t.description ?? ""} ${t.title ?? ""}`),
    ].join("\n");

    expect(surface).not.toMatch(/"succeeded"/);
    expect(surface).toContain('"completed"');
  });
})

describe("re-running an evaluation", () => {
  // The actual loop: act on a recommendation, then re-bench. Without this
  // an agent could evaluate a prompt but never verify its own fix.
  it("re-runs a single prompt by default", async () => {
    api.on("POST", "/api/evaluation-runs/42/rerun", { runs: [{ id: 43 }] }, 202);
    const client = await connect(api);

    await client.callTool({ name: "bench_rerun_evaluation", arguments: { run_id: 42 } });

    expect(api.calls[0]?.url).toBe("/api/evaluation-runs/42/rerun");
    // Defaulting to the whole group would silently spend an evaluation
    // per prompt when the user asked about one.
    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toMatchObject({ single_prompt: true });
  });

  it("can re-run the whole benching session", async () => {
    api.on("POST", "/api/evaluation-runs/42/rerun", { runs: [] }, 202);
    const client = await connect(api);

    await client.callTool({
      name: "bench_rerun_evaluation",
      arguments: { run_id: 42, single_prompt: false },
    });

    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toMatchObject({ single_prompt: false });
  });

  it("can regenerate the business context, for a run cancelled before one was stored", async () => {
    api.on("POST", "/api/evaluation-runs/42/rerun", { runs: [] }, 202);
    const client = await connect(api);

    await client.callTool({
      name: "bench_rerun_evaluation",
      arguments: { run_id: 42, generate_context: true, context_doc: "We sell boots." },
    });

    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toMatchObject({
      generate_context: true,
      context_doc: "We sell boots.",
    });
  });
})


describe("per-stage tools", () => {
  it("generates a business context for a repo branch", async () => {
    api.on("POST", "/api/repos/trybench/bench-api/business-context", { result: {}, reused: false });
    const client = await connect(api);

    await client.callTool({
      name: "bench_generate_business_context",
      arguments: { owner: "trybench", repo: "bench-api", branch: "dev", business_doc_text: "We sell boots." },
    });

    expect(api.calls[0]?.url).toBe("/api/repos/trybench/bench-api/business-context?branch=dev");
    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toEqual({ business_doc_text: "We sell boots." });
  });

  it("reads a stored business context", async () => {
    api.on("GET", "/api/repos/trybench/bench-api/business-context/latest", { reused: true });
    const client = await connect(api);

    await client.callTool({
      name: "bench_get_business_context",
      arguments: { owner: "trybench", repo: "bench-api", branch: "dev" },
    });

    expect(api.calls[0]?.url).toBe("/api/repos/trybench/bench-api/business-context/latest?branch=dev");
  });

  it("fetches page text to ground a context", async () => {
    api.on("POST", "/api/website-text", { text: "We sell boots." });
    const client = await connect(api);

    await client.callTool({
      name: "bench_fetch_website_text",
      arguments: { url: "https://example.com/about" },
    });

    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toEqual({ url: "https://example.com/about" });
  });
});

describe("harness findings", () => {
  // A score is only as trustworthy as the run behind it. We saw this
  // live: a real evaluation returned 0.633 with model_substituted set,
  // meaning it scored a default model rather than the one that call site
  // actually runs. These fields already come back in the raw output; the
  // descriptions are what make an agent look at them.
  it("tells the agent to check run health before trusting a score", async () => {
    const client = await connect(api);
    const { tools } = await client.listTools();
    const baseline = tools.find((t) => t.name === "bench_get_baseline");

    expect(baseline?.description).toContain("model_substituted");
    expect(baseline?.description).toContain("unscored_count");
  });

  it("tells the agent to check extraction confidence on a scan", async () => {
    const client = await connect(api);
    const { tools } = await client.listTools();
    const scan = tools.find((t) => t.name === "bench_get_scan");

    expect(scan?.description).toContain("config_consistency_flags");
    expect(scan?.description).toContain("confidence");
  });
})


/**
 * The remedy an expired credential suggests has to match how the user
 * connected. Someone on the hosted server signed in through the browser
 * and has no BENCH_API_KEY to regenerate, so telling them to go make one
 * sends them somewhere that cannot help.
 */
describe("expired-credential guidance", () => {
  it("keeps a validated support reference in tool errors", async () => {
    const client = new BenchClient({
      baseUrl: "https://api.test.invalid", apiKey: "credential",
      fetchImpl: async () => new Response(JSON.stringify({error:{code:"pipeline_error",message:"Bench could not complete this request.",reference:"BENCH-ABC123"}}), {status:503}),
    });
    await expect(client.request("/api/auth/me")).rejects.toThrow("Error code: BENCH-ABC123.");
  });

  const unauthorized = () =>
    new Response(
      JSON.stringify({ error: { code: "unauthorized", message: "invalid or expired session token" } }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );

  async function messageFor(authMode: "api_key" | "oauth"): Promise<string> {
    const client = new BenchClient({
      baseUrl: "https://api.test.invalid",
      apiKey: "credential",
      authMode,
      fetchImpl: async () => unauthorized(),
    });
    try {
      await client.request("/api/auth/me");
      throw new Error("expected the request to fail");
    } catch (error) {
      return (error as Error).message;
    }
  }

  it("points an API-key user at their key", async () => {
    expect(await messageFor("api_key")).toContain("BENCH_API_KEY");
  });

  it("points a connected user at reconnecting, not at a key they never had", async () => {
    const message = await messageFor("oauth");

    expect(message).toContain("Reconnect");
    expect(message).not.toContain("BENCH_API_KEY");
  });
});

describe("system context tools", () => {
  it("reads runtime reports and opts into full trace evidence explicitly", async () => {
    api.on("GET", "/api/ai-systems/9/runtime-evaluations", {evaluations:[],has_more:false});
    api.on("POST", "/api/traces/1/spans/2/evaluate", {job:{id:3,status:"queued"}});
    const client = await connect(api);
    const result = await client.callTool({name:"bench_get_runtime_evaluations",arguments:{ai_system_id:9,offset:5}});
    expect(result.isError).toBeFalsy();
    expect(api.calls[0]?.url).toContain("offset=5");
    expect(api.calls[0]?.url).toContain("view=summary");
    await client.callTool({name:"bench_check_production_span",arguments:{trace_id:1,span_id:2,component_id:9,evidence_scope:"trace"}});
    expect(JSON.parse(api.calls[1]?.body ?? "{}")).toEqual({component_id:9,evidence_scope:"trace",provider:"rubric",share_with_typesafe:false});
    await client.callTool({name:"bench_get_runtime_evaluations",arguments:{ai_system_id:9,report_id:4,case_id:"TC-G0001"}});
    expect(api.calls[2]?.url).toBe("/api/ai-systems/9/runtime-evaluations?report_id=4&case_id=TC-G0001");
    const half = await client.callTool({name:"bench_get_runtime_evaluations",arguments:{ai_system_id:9,report_id:4}});
    expect(half.isError).toBe(true);
    expect(api.calls).toHaveLength(3);
  });
  it("starts an explicitly approved whole system without expanding a prompt selection", async () => {
    api.on("POST", "/api/evaluation-runs/system", { runs: [{id: 81}] }, 202);
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_start_system_evaluation", arguments: { ai_system_id: 7 } });
    expect(result.isError).not.toBe(true);
    expect(api.calls[0]?.url).toBe("/api/evaluation-runs/system");
    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toEqual({ ai_system_id: 7 });
  });
  it("queues production checks without inventing sharing consent", async () => {
    api.on("POST", "/api/traces/3/spans/4/evaluate", { job: { id: 5, status: "queued" } }, 202);
    api.on("GET", "/api/traces/checks/5", { job: { id: 5, status: "completed" } });
    api.on("POST", "/api/traces/checks/5/retry", { job: { id: 5, status: "queued" } }, 202);
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_check_production_span", arguments: { trace_id: 3, span_id: 4, component_id: 9 } });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(api.calls[0]?.body ?? "{}")).toEqual({ component_id: 9, evidence_scope: "span", provider: "rubric", share_with_typesafe: false });
    await client.callTool({ name: "bench_get_production_check", arguments: { job_id: 5 } });
    await client.callTool({ name: "bench_retry_production_check", arguments: { job_id: 5 } });
    expect(api.calls[1]?.url).toBe("/api/traces/checks/5");
    expect(api.calls[2]?.method).toBe("POST");
    expect(api.calls[2]?.url).toBe("/api/traces/checks/5/retry");
  });
  it("preserves structured expected outputs and optimistic revisions", async () => {
    api.on("PUT", "/api/ai-systems/7/context/sources", { context: { version: 3 } });
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_save_test_case", arguments: {
      system_id: 7, component_id: 19, expected_version: 2, source_id: "manual-library-refund",
      title: "Refund exception", input: "Refund order", expected: { allowed: false, amount: 0 },
      history: [{ role: "user", content: "Already refunded" }], variables: { order: 42 },
    } });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(api.calls[0]?.body ?? "{}");
    expect(body.expected_version).toBe(2);
    expect(JSON.parse(body.source.text)).toMatchObject({ expected: { allowed: false, amount: 0 }, component_id: 19, enabled: true });
  });
  it("pins the system and filters its evaluation history", async () => {
    api.on("POST", "/api/evaluation-runs", { runs: [] });
    api.on("GET", "/api/evaluation-runs", { runs: [] });
    const client = await connect(api);
    await client.callTool({ name: "bench_start_evaluation", arguments: { ai_system_id: 7, repo_full_name: "org/repo", branch: "main", prompts: [{call_site_id:"a:1"}] } });
    expect(JSON.parse(api.calls[0]?.body ?? "{}").ai_system_id).toBe(7);
    await client.callTool({ name: "bench_list_evaluations", arguments: { ai_system_id: 7 } });
    expect(api.calls[1]?.url).toBe("/api/evaluation-runs?ai_system_id=7");
  });
  it.each(["evaluations_exhausted", "test_case_limit_exceeded", "key_evaluations_exhausted"])("does not retry %s or charge the user", async (code) => {
    api.on("POST", "/api/evaluation-runs", { error: { code, message: "Limit reached." } }, 403);
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_start_evaluation", arguments: { repo_full_name: "org/repo", branch: "main", prompts: [{call_site_id:"a:1"}] } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({error:{code,retryable:false}});
    expect(resultText(result as never)).toContain(code === "key_evaluations_exhausted" ? "key owner" : "bench_evaluation_allowance");
    expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
  describe("a check the credits do not cover", () => {
    const packs = [
      { credits: 50, amount: 27000, currency: "eur", available: true },
      { credits: 10, amount: 6000, currency: "eur", available: true },
    ];
    const short = async (options: { need?: number; onGrowth?: number; have?: number; trialDays?: number; plan?: string; canBuy?: boolean } = {}) => {
      const { need = 15, onGrowth = 40, have = 8, trialDays = 30, plan = "Free", canBuy = true } = options;
      api.on("POST", "/api/evaluation-runs/system", { error: { code: "evaluations_exhausted", message: `This check can use up to ${need} credits and you have ${have} left.` } }, 403);
      api.on("GET", "/api/billing/plans", { plans: [{ slug: "builder", monthly_price_id: "price_builder", trial_days: trialDays, ...(trialDays ? { trial_evaluations: 25 } : {}) }] });
      api.on("GET", "/api/billing/credits", { plan: { name: plan }, total: have, packs, can_buy: canBuy });
      api.on("GET", "/api/evaluation-runs/prices", { max_credits: need, calls: [
        { repo_full_name: "org/repo", branch: "main", call_site_id: "a:1", max_credits: need - 2, growth_max_credits: onGrowth - 2 },
        { repo_full_name: "org/repo", branch: "main", call_site_id: "a:2", max_credits: 2, growth_max_credits: 2 },
      ] });
      const client = await connect(api);
      const result = await client.callTool({ name: "bench_start_system_evaluation", arguments: { ai_system_id: 7 } });
      expect(result.isError).toBe(true);
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(1);
      return resultText(result as never);
    };
    it("offers Builder's free month with its terms, and a smaller call", async () => {
      const text = await short();
      expect(text).toContain("can use up to 15 credits and you have 8 left");
      expect(text).toContain("Builder has 25 credits, and the first month is free. A card is required; after 30 days it costs €99 a month");
      expect(text).toContain("price_id price_builder");
      expect(text).toContain("a:2 (org/repo, main) can use up to 2 credits");
      expect(text).not.toContain("credit pack");
    });
    it("says how many calls the free month covers when it does not cover all", async () => {
      const text = await short({ need: 34 });
      expect(text).toContain("the first month is free. That covers 1 of 2 calls.");
    });
    it("offers the small pack when the free month was used and it is enough", async () => {
      const text = await short({ trialDays: 0 });
      expect(text).toContain("10 credits for €60");
      expect(text).not.toContain("first month is free");
    });
    it("offers Builder before a dearer pack", async () => {
      const text = await short({ trialDays: 0, need: 20 });
      expect(text).toContain("25 credits a month for €99 a month");
      expect(text).not.toContain("credit pack");
    });
    it("offers Growth on Builder with what the check takes there", async () => {
      const text = await short({ trialDays: 0, plan: "Builder", need: 34 });
      expect(text).toContain("50 credits for €270");
      expect(text).toContain("up to 40 credits there");
    });
    it("does not offer Growth when its credits do not pay for the check", async () => {
      expect(await short({ trialDays: 0, plan: "Builder", need: 102, onGrowth: 191 })).not.toContain("Growth");
    });
    it("offers no purchase to a member", async () => {
      const member = await short({ canBuy: false });
      expect(member).toContain("Only an admin");
      expect(member).not.toContain("bench_create_checkout with");
    });
  });
  it("does not retry a Free whole-system start rejected for having more than one call", async () => {
    api.on("POST", "/api/evaluation-runs/system", { error: { code: "free_plan_one_call", message: "Free benches one call at a time." } }, 403);
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_start_system_evaluation", arguments: { ai_system_id: 7 } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({error:{code:"free_plan_one_call",retryable:false}});
    expect(api.calls).toHaveLength(1);
  });
  it.each(["check_already_running", "too_many_checks"])("does not retry a start refused with %s", async (code) => {
    api.on("POST", "/api/evaluation-runs/system", { error: { code, message: "This check is already running." } }, 409);
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_start_system_evaluation", arguments: { ai_system_id: 7 } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({error:{code,retryable:false}});
    expect(api.calls).toHaveLength(1);
  });
  it("tells agents a system check is priced by its size", async () => {
    const client = await connect(api);
    const {tools} = await client.listTools();
    const description = tools.find(t => t.name === "bench_start_system_evaluation")?.description ?? "";
    expect(description).toContain("bench_get_check_prices");
    expect(tools.map(t => t.name)).toContain("bench_get_check_prices");
    expect(description).toContain("credit_budget_reached");
    expect(description).not.toContain("free_plan_one_call");
  });
  it("offers the credit tools: read credits, buy a pack, set a budget", async () => {
    const client = await connect(api);
    const {tools} = await client.listTools();
    const names = tools.map(t => t.name);
    for (const name of ["bench_get_credits", "bench_create_credits_checkout", "bench_set_credit_budget"]) expect(names).toContain(name);
    expect(tools.find(t => t.name === "bench_get_credits")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === "bench_create_credits_checkout")?.annotations?.readOnlyHint).not.toBe(true);
  });
  it("marks payment and destructive tools as writes requiring user authorization", async () => {
    const client = await connect(api);
    const {tools} = await client.listTools();
    expect(tools.find(t => t.name === "bench_create_checkout")?.annotations?.readOnlyHint).toBe(false);
    expect(tools.find(t => t.name === "bench_delete_context_source")?.annotations?.destructiveHint).toBe(true);
    expect(tools.find(t => t.name === "bench_save_criterion")?.annotations?.readOnlyHint).toBe(false);
    expect(tools.find(t => t.name === "bench_get_evaluation_artifacts")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === "bench_get_fix_brief")?.annotations?.readOnlyHint).toBe(true);
    expect(client.getInstructions()).not.toContain("WILL pause");
  });
  it("reads pinned repair evidence without executing or publishing", async () => {
    api.on("GET", "/api/evaluation-runs/42/fix-brief", { run_id: 42, status: "proposal_required", source_revision_required: true });
    const client = await connect(api);
    const result = await client.callTool({ name: "bench_get_fix_brief", arguments: { run_id: 42 } });
    expect(result.isError).not.toBe(true);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.url).toBe("/api/evaluation-runs/42/fix-brief?view=summary");
  });
  it("reads a run's evidence as a summary by default and a section page on request", async () => {
    api.on("GET", "/api/evaluation-runs/42/artifacts", { view: "summary" });
    const client = await connect(api);
    await client.callTool({ name: "bench_get_evaluation_artifacts", arguments: { run_id: 42 } });
    await client.callTool({ name: "bench_get_evaluation_artifacts", arguments: { run_id: 42, section: "optimize", path: "combos_tested", offset: 10, limit: 5 } });
    expect(api.calls.map(call => call.url)).toEqual([
      "/api/evaluation-runs/42/artifacts?view=summary",
      "/api/evaluation-runs/42/artifacts?section=optimize&path=combos_tested&offset=10&limit=5",
    ]);
    const bad = await client.callTool({ name: "bench_get_evaluation_artifacts", arguments: { run_id: 42, path: "combos_tested" } });
    expect(bad.isError).toBe(true);
    expect(api.calls).toHaveLength(2);
  });
});

describe("GitHub scanning hidden (the default)", () => {
  async function connectHidden(api: StubApi, extra: { githubScanning?: boolean } = {}) {
    const server = createServer({
      baseUrl: "https://api.test.invalid",
      apiKey: "bench_sk_testkey",
      fetchImpl: api.fetch,
      ...extra,
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  it("hides only the tools that start or refresh a scan", async () => {
    const client = await connectHidden(new StubApi());
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const hidden of [
      "bench_scan_repo",
      "bench_get_repository_refresh",
      "bench_set_repository_refresh",
    ])
      expect(names).not.toContain(hidden);
    // The GitHub connection, PRs, stored-scan reads and upload stay.
    for (const kept of [
      "bench_connect_github",
      "bench_finish_github_connection",
      "bench_list_repos",
      "bench_open_prompt_pr",
      "bench_get_scan",
      "bench_set_prompt_models",
      "bench_upload_prompts",
      "bench_register_calls",
    ])
      expect(names).toContain(kept);
  });

  it("tells the agent to register calls itself and not to scan", async () => {
    const client = await connectHidden(new StubApi());
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("bench_register_calls");
    expect(instructions).toContain("GitHub repository scanning is not available right now");
    expect(instructions).not.toContain("1. bench_scan_repo");
  });

  it("does not point the agent at the hidden scan tool", async () => {
    const hidden = await connectHidden(new StubApi());
    const rerun = (await hidden.listTools()).tools.find((t) => t.name === "bench_rerun_evaluation");
    expect(rerun?.description).not.toContain("bench_scan_repo");
    expect(rerun?.description).toContain("bench_register_calls");
    const on = await connectHidden(new StubApi(), { githubScanning: true });
    const rerunOn = (await on.listTools()).tools.find((t) => t.name === "bench_rerun_evaluation");
    expect(rerunOn?.description).toContain("re-scan with bench_scan_repo");
  });

  it("brings the scan tools and wording back when enabled", async () => {
    const client = await connectHidden(new StubApi(), { githubScanning: true });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("bench_scan_repo");
    expect(names).toContain("bench_get_repository_refresh");
    expect(client.getInstructions()).toContain("1. bench_scan_repo");
  });
});

describe("tool result text", () => {
  it("keeps a large result compact so indentation does not stretch it past one tool call", async () => {
    const { resultText, PRETTY_LIMIT } = await import("../src/tools/register.js");
    const small = { a: [1, 2] };
    expect(resultText(small)).toBe(JSON.stringify(small, null, 2));
    const rows = Array.from({ length: 400 }, (_, i) => ({ id: `TC-${i}`, nested: { passed: i % 2 === 0, score: 0.5 } }));
    const big = { rows };
    expect(JSON.stringify(big, null, 2).length).toBeGreaterThan(PRETTY_LIMIT);
    expect(resultText(big)).toBe(JSON.stringify(big));
    expect(resultText(undefined)).toBe("null");
  });
});
