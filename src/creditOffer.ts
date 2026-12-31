import { BenchApiError, type BenchClient } from "./client/http.js";

/** What Builder costs after its free month. bench-api returns Stripe price ids, not amounts. */
const BUILDER_MONTHLY = "€99 a month";
const BUILDER_MONTHLY_CENTS = 9_900;
const BUILDER_CREDITS = 25;
const GROWTH_CREDITS = 120;

/** The system of the check, and the selected calls when it is not the whole system. */
type Scope = { systemId?: number | undefined; callSiteIds?: string[] };
type Call = { repo_full_name: string; branch: string; call_site_id: string; max_credits: number; growth_max_credits?: number };
type Pack = { credits: number; amount: number; currency: string; available: boolean };
type Plan = { slug: string; monthly_price_id?: string; trial_days?: number; trial_evaluations?: number };

const count = (credits: number) => `${credits} ${credits === 1 ? "credit" : "credits"}`;
const money = (pack: Pack) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: pack.currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(pack.amount / 100);

/**
 * Starts checks. When the credits do not cover them, the refusal also says
 * what the account can do about it, in the app's order: Builder's free month
 * when it can still get it and it covers the check or some of its calls; then
 * Builder at its price when that is cheaper than the pack needed; then packs,
 * and Growth when its credits pay for the check there. And a smaller call that
 * still fits. It only reads, and without those reads the plain refusal stays.
 */
export async function startOrOffer(
  client: BenchClient,
  path: string,
  body: Record<string, unknown>,
  scope: Scope,
): Promise<unknown> {
  try {
    return await client.request(path, { method: "POST", body });
  } catch (error) {
    if (!(error instanceof BenchApiError) || error.code !== "evaluations_exhausted") throw error;
    const offer = await creditOffer(client, error.message, scope).catch(() => "");
    if (offer) error.message = `${error.message}\n${offer}`;
    throw error;
  }
}

async function creditOffer(
  client: BenchClient,
  refusal: string,
  { systemId, callSiteIds }: Scope,
): Promise<string> {
  const read = <T>(path: string) => client.request<T>(path).catch(() => undefined);
  const [plans, credits, prices] = await Promise.all([
    read<{ plans?: Plan[] }>("/api/billing/plans"),
    read<{ plan?: { name?: string }; total?: number; bought?: { remaining?: number }; packs?: Pack[]; can_buy?: boolean }>("/api/billing/credits"),
    systemId ? read<{ calls?: Call[]; max_credits?: number; growth_max_credits?: number }>(`/api/evaluation-runs/prices?ai_system_id=${systemId}`) : undefined,
  ]);
  const refused = refusal.match(/(\d+) credits? and you have (\d+)/i);
  const need = refused ? Number(refused[1]) : callSiteIds ? undefined : prices?.max_credits;
  const have = refused ? Number(refused[2]) : credits?.total;
  const lines: string[] = [];

  const plan = credits?.plan?.name;
  if (credits?.can_buy === false) {
    lines.push("Only an admin of this workspace can add credits or change the plan.");
  } else {
    const checked = (prices?.calls ?? []).filter((call) => !callSiteIds || callSiteIds.includes(call.call_site_id));
    const bought = credits?.bought?.remaining ?? 0; // stays when the plan changes
    const free = plan === undefined || plan === "Free";
    const builder = free ? plans?.plans?.find((item) => item.slug === "builder") : undefined;
    const fits = need === undefined || need <= BUILDER_CREDITS + bought;
    const some = fits ? 0 : covered(checked.map((call) => call.max_credits), BUILDER_CREDITS + bought);
    const missing = need !== undefined && have !== undefined ? need - have : 0;
    const packs = (credits?.packs ?? []).filter((pack) => pack.available).sort((a, b) => a.credits - b.credits);
    const enough = packs.find((item) => item.credits >= missing);
    const checkout = builder?.monthly_price_id
      ? `If the user agrees, call bench_create_checkout with price_id ${builder.monthly_price_id} and give them the link.`
      : "";
    if (checkout && (builder?.trial_days ?? 0) > 0 && (fits || some > 0)) {
      lines.push(
        `Offer this first: Builder has ${builder?.trial_evaluations ?? BUILDER_CREDITS} credits, and the first month is free.${fits ? "" : ` That covers ${some} of ${checked.length} calls.`} A card is required; after ${builder?.trial_days} days it costs ${BUILDER_MONTHLY}, and it can be canceled anytime. ${checkout}`,
      );
    } else if (checkout && fits && missing > 0 && (!enough || enough.amount > BUILDER_MONTHLY_CENTS)) {
      lines.push(`Offer this first: Builder has ${BUILDER_CREDITS} credits a month for ${BUILDER_MONTHLY}, and it can be canceled anytime. ${checkout}`);
    } else {
      const pack = enough ?? packs.at(-1);
      if (pack) lines.push(`Offer a credit pack: ${count(pack.credits)} for ${money(pack)}. If the user agrees, call bench_create_credits_checkout with credits ${pack.credits}.`);
      const each = checked.map((call) => call.growth_max_credits);
      const onGrowth = checked.length && each.every((price) => price !== undefined) ? each.reduce<number>((sum, price) => sum + (price ?? 0), 0) : undefined;
      if ((plan === "Builder" || (free && !fits)) && onGrowth !== undefined && onGrowth <= GROWTH_CREDITS + bought)
        lines.push(`The other option is the Growth plan, with ${GROWTH_CREDITS} credits a month. It tests with more cases, so this check can use up to ${count(onGrowth)} there.`);
    }
  }

  const smaller = (prices?.calls ?? [])
    .filter((call) => call.max_credits > 0 && have !== undefined && call.max_credits <= have && (need === undefined || call.max_credits < need))
    .sort((a, b) => a.max_credits - b.max_credits)[0];
  if (smaller)
    lines.push(`Or offer to check a smaller call first: ${smaller.call_site_id} (${smaller.repo_full_name}, ${smaller.branch}) can use up to ${count(smaller.max_credits)}. Start it with bench_start_evaluation after the user agrees.`);
  return lines.join("\n");
}

/** How many of these prices the credits pay for, cheapest first. */
function covered(prices: number[], credits: number): number {
  let left = credits;
  return [...prices].sort((a, b) => a - b).filter((price) => (left -= price) >= 0).length;
}
