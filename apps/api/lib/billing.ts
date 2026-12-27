import { createHmac, timingSafeEqual } from 'node:crypto';
import { getDb } from './db.js';

export type PlanTier = 'free' | 'pro';
export type UsageMetric = 'saves' | 'enrichments';
export type ProFeature = 'hybrid_search' | 'chat_with_saves' | 'mcp_connector';
export type PaymentProvider = 'razorpay' | 'stripe';

export const FREE_MONTHLY_LIMITS = {
  saves: 100,
  enrichments: 10,
} as const;

export const PRO_PRICING = {
  inrMonthly: 299,
  usdMonthly: 7,
} as const;

export interface QuotaCheckResult {
  allowed: boolean;
  used: number;
  limit: number | null;
  remaining: number | null;
}

export interface MonthlyUsage {
  yearMonth: string;
  savesCount: number;
  enrichmentsCount: number;
}

export interface BillingSummary {
  plan: PlanTier;
  limits: {
    saves: number | null;
    enrichments: number | null;
  };
  usage: MonthlyUsage;
  pricing: typeof PRO_PRICING;
  features: {
    hybridSearch: boolean;
    chatWithSaves: boolean;
    mcpConnector: boolean;
  };
  providers: {
    razorpay: boolean;
    stripe: boolean;
  };
}

export function getCurrentYearMonth(date: Date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

export function getPlanLimits(plan: PlanTier): { saves: number | null; enrichments: number | null } {
  if (plan === 'pro') {
    return { saves: null, enrichments: null };
  }
  return {
    saves: FREE_MONTHLY_LIMITS.saves,
    enrichments: FREE_MONTHLY_LIMITS.enrichments,
  };
}

export function checkQuota(plan: PlanTier, used: number, metric: UsageMetric): QuotaCheckResult {
  const limits = getPlanLimits(plan);
  const limit = limits[metric];
  if (limit === null) {
    return { allowed: true, used, limit: null, remaining: null };
  }
  const remaining = Math.max(0, limit - used);
  return {
    allowed: used < limit,
    used,
    limit,
    remaining,
  };
}

export function hasProFeatureAccess(plan: PlanTier, _feature: ProFeature): boolean {
  return plan === 'pro';
}

export function getConfiguredPaymentProviders(
  env: Record<string, string | undefined> = process.env,
): { razorpay: boolean; stripe: boolean } {
  return {
    razorpay: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
    stripe: Boolean(env.STRIPE_SECRET_KEY),
  };
}

function safeHexCompare(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export function verifyRazorpayWebhookSignature(payload: string, signature: string, secret: string): boolean {
  if (!payload || !signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  return safeHexCompare(expected, signature.trim());
}

export function verifyStripeWebhookSignature(payload: string, header: string, secret: string): boolean {
  if (!payload || !header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(',').map(part => {
      const [k, v] = part.split('=');
      return [k?.trim(), v?.trim()];
    }),
  );
  const timestamp = parts.t;
  const v1 = parts.v1;
  if (!timestamp || !v1) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return safeHexCompare(expected, v1);
}

export async function getUserPlan(userId: string): Promise<PlanTier> {
  const db = getDb();
  const result = await db.execute({
    sql: `SELECT plan, status, current_period_end FROM user_subscriptions WHERE user_id = ? LIMIT 1`,
    args: [userId],
  });
  if (result.rows.length === 0) return 'free';
  const row = result.rows[0];
  const plan = String(row.plan) === 'pro' ? 'pro' : 'free';
  const status = String(row.status ?? 'active');
  if (plan === 'pro' && (status === 'active' || status === 'trialing')) {
    return 'pro';
  }
  return 'free';
}

export async function getMonthlyUsage(userId: string, yearMonth: string = getCurrentYearMonth()): Promise<MonthlyUsage> {
  const db = getDb();
  const result = await db.execute({
    sql: `SELECT saves_count, enrichments_count FROM usage_monthly WHERE user_id = ? AND year_month = ? LIMIT 1`,
    args: [userId, yearMonth],
  });
  if (result.rows.length === 0) {
    return { yearMonth, savesCount: 0, enrichmentsCount: 0 };
  }
  const row = result.rows[0];
  return {
    yearMonth,
    savesCount: Number(row.saves_count ?? 0),
    enrichmentsCount: Number(row.enrichments_count ?? 0),
  };
}

export async function incrementMonthlyUsage(
  userId: string,
  metric: UsageMetric,
  yearMonth: string = getCurrentYearMonth(),
): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  const savesDelta = metric === 'saves' ? 1 : 0;
  const enrichmentsDelta = metric === 'enrichments' ? 1 : 0;

  await db.execute({
    sql: `INSERT INTO usage_monthly (user_id, year_month, saves_count, enrichments_count, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id, year_month) DO UPDATE SET
            saves_count = saves_count + ?,
            enrichments_count = enrichments_count + ?,
            updated_at = ?`,
    args: [userId, yearMonth, savesDelta, enrichmentsDelta, now, savesDelta, enrichmentsDelta, now],
  });
}

export async function upsertUserSubscription(params: {
  userId: string;
  plan: PlanTier;
  provider?: PaymentProvider;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  status?: string;
  currentPeriodEnd?: string | null;
}): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO user_subscriptions (user_id, plan, provider, provider_customer_id, provider_subscription_id, status, current_period_end, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            plan = excluded.plan,
            provider = COALESCE(excluded.provider, user_subscriptions.provider),
            provider_customer_id = COALESCE(excluded.provider_customer_id, user_subscriptions.provider_customer_id),
            provider_subscription_id = COALESCE(excluded.provider_subscription_id, user_subscriptions.provider_subscription_id),
            status = excluded.status,
            current_period_end = COALESCE(excluded.current_period_end, user_subscriptions.current_period_end),
            updated_at = excluded.updated_at`,
    args: [
      params.userId,
      params.plan,
      params.provider ?? null,
      params.providerCustomerId ?? null,
      params.providerSubscriptionId ?? null,
      params.status ?? 'active',
      params.currentPeriodEnd ?? null,
      now,
    ],
  });
}

export async function getBillingSummary(userId: string): Promise<BillingSummary> {
  const [plan, usage] = await Promise.all([
    getUserPlan(userId),
    getMonthlyUsage(userId),
  ]);

  return {
    plan,
    limits: getPlanLimits(plan),
    usage,
    pricing: PRO_PRICING,
    features: {
      hybridSearch: hasProFeatureAccess(plan, 'hybrid_search'),
      chatWithSaves: hasProFeatureAccess(plan, 'chat_with_saves'),
      mcpConnector: hasProFeatureAccess(plan, 'mcp_connector'),
    },
    providers: getConfiguredPaymentProviders(),
  };
}
