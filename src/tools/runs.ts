import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  repoBranchCallSite,
  rerunEvaluationInput,
  runIdInput,
  startEvaluationInput,
  submitReviewInput,
} from "../schemas.js";
import { startOrOffer } from "../creditOffer.js";
import { registerTool, type ToolContext } from "./register.js";

/** Background runs proceed directly; the review tool supports legacy paused runs. */
export function registerRunTools(server: McpServer, context: ToolContext): void {
  const rescan = context.githubScanning
    ? "re-scan with bench_scan_repo"
    : "register the changed calls again with bench_register_calls";
  registerTool(server, context, {
    name: "bench_start_system_evaluation",
    title: "Bench a complete AI system",
    description: "Evaluate all recognized prompts in one AI system in the background. Check bench_get_check_prices and bench_evaluation_allowance, show the system and the most it can cost to the user and confirm spending first. A check is priced by its size and charged for what it used; a failed or canceled check gives its credits back. If credits run out (evaluations_exhausted) or the monthly budget is reached (credit_budget_reached), do not retry: tell the user what the check can use, what they have, and the offers in the error. Does not execute the full agent runtime. Returns run IDs to poll with bench_get_evaluation. Each run's estimate.text says how long it will take, measured from recent checks; tell the user, and leave it out when absent. Never silently expand a request to evaluate only selected prompts.",
    inputSchema: { ai_system_id: z.number().int().positive() },
    handler: async (args, ctx) => startOrOffer(ctx.client, "/api/evaluation-runs/system", { ai_system_id: args.ai_system_id }, {
      systemId: args.ai_system_id as number,
    }),
  });
  registerTool(server, context, {
    name: "bench_start_evaluation",
    title: "Start an evaluation",
    description:
      "Evaluate selected extracted prompts in the background. Returns run IDs immediately. For the complete system, use bench_start_system_evaluation instead. No rubric review is required. Pass ai_system_id to pin its context and prompt-specific golden cases and criteria. Check bench_get_check_prices and bench_evaluation_allowance and confirm spending first. Each check holds the most it can cost and is charged for what it used; everything comes back if it fails or is canceled. Each run's estimate.text says how long it will take, measured from recent checks; tell the user, and leave it out when absent. Poll bench_get_evaluation, then read bench_get_evaluation_artifacts.",
    inputSchema: startEvaluationInput,
    handler: async (args, ctx) =>
      startOrOffer(ctx.client, "/api/evaluation-runs", {
        ai_system_id: args.ai_system_id,
        repo_full_name: args.repo_full_name,
        branch: args.branch,
        prompts: args.prompts,
        generate_context: args.generate_context ?? true,
        context_doc: args.context_doc ?? "",
      }, {
        systemId: args.ai_system_id as number | undefined,
        callSiteIds: (args.prompts as { call_site_id: string }[]).map((prompt) => prompt.call_site_id),
      }),
  });

  registerTool(server, context, {
    name: "bench_get_evaluation",
    title: "Get one evaluation run",
    description:
      "Return one run\'s status, stage and scores. Poll queued or running runs. While a run is working, estimate.text says how long it still takes (for example \"20 min left\"), its security tests and fixes included; it is absent when Bench has too few checks to tell. Pass it on in those words, not as a promise. Terminal statuses are \"completed\", \"failed\" and \"canceled\". Only legacy runs may report awaiting_review.",
    inputSchema: runIdInput,
    readOnly: true,
    handler: async (args, ctx) => ctx.client.request(`/api/evaluation-runs/${args.run_id as number}`),
  });

  registerTool(server, context, {
    name: "bench_list_evaluations",
    title: "List evaluation runs",
    description:
      "List recent evaluation runs with their status and headline scores. Use this to find a run whose id you do not have; use bench_get_evaluation to follow one you do.",
    inputSchema: { ai_system_id: z.number().int().positive().optional() },
    readOnly: true,
    handler: async (args, ctx) => ctx.client.request("/api/evaluation-runs", { query: { ai_system_id: args.ai_system_id as number | undefined } }),
  });

  registerTool(server, context, {
    name: "bench_get_eval_benchmark",
    title: "Get the rubric and test cases",
    description:
      "Return the latest scoring rubric and generated cases for a call site. For a particular historical run use bench_get_evaluation_artifacts. New runs do not require pre-scoring review.",
    inputSchema: repoBranchCallSite,
    readOnly: true,
    handler: async (args, ctx) =>
      ctx.client.request(
        `/api/repos/${encodeURIComponent(args.owner as string)}/${encodeURIComponent(args.repo as string)}/eval-benchmark/latest`,
        { query: { branch: args.branch as string, call_site_id: args.call_site_id as string } },
      ),
  });

  registerTool(server, context, {
    name: "bench_submit_run_review",
    title: "Approve the test cases and continue",
    description:
      "Release a run waiting at \"awaiting_review\" by submitting the test cases it should score against. Pass them back from bench_get_eval_benchmark ; unchanged to accept them, or edited and filtered to improve them. The run resumes into scoring as soon as this returns.",
    inputSchema: submitReviewInput,
    handler: async (args, ctx) =>
      ctx.client.request(`/api/evaluation-runs/${args.run_id as number}/review`, {
        method: "POST",
        body: { test_cases: args.test_cases },
      }),
  });

  registerTool(server, context, {
    name: "bench_rerun_evaluation",
    title: "Re-run an evaluation after changing a prompt",
    description:
      `Re-score a prompt against the latest scan of its repository ; the loop after you act on a recommendation. Push the change first: this reads the repository, not your working copy, so ${rescan} before re-running.\n\nChanged stages run again. A reused baseline consumes no additional evaluation, but starting any new run requires available allowance. New runs proceed without mandatory rubric review. Read bench_evaluation_allowance first and confirm any new spend.`,
    inputSchema: rerunEvaluationInput,
    handler: async (args, ctx) =>
      ctx.client.request(`/api/evaluation-runs/${args.run_id as number}/rerun`, {
        method: "POST",
        body: {
          single_prompt: args.single_prompt ?? true,
          generate_context: args.generate_context ?? false,
          context_doc: args.context_doc ?? "",
        },
      }),
  });

  registerTool(server, context, {
    name: "bench_cancel_evaluation",
    title: "Cancel an evaluation run",
    description:
      "Stop a run that is running or waiting for review. Also the way out of a review gate the user decides against, rather than leaving it to time out.",
    inputSchema: runIdInput,
    handler: async (args, ctx) =>
      ctx.client.request(`/api/evaluation-runs/${args.run_id as number}/cancel`, { method: "POST" }),
  });
}
