/**
 * GET  /api/billing                    - Current plan, monthly usage, limits & providers
 * POST /api/billing?action=checkout    - Create Razorpay or Stripe Pro checkout (test-mode safe)
 * POST /api/billing?action=webhook     - Razorpay / Stripe webhook receiver
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { z } from 'zod';
import { requireAuth, setCorsHeaders } from './lib/auth.js';
import {
  PRO_PRICING,
  getBillingSummary,
  getConfiguredPaymentProviders,
  upsertUserSubscription,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
} from './lib/billing.js';
import { initializeSchema } from './lib/db.js';

const CheckoutSchema = z.object({
  provider: z.enum(['razorpay', 'stripe']),
  currency: z.enum(['INR', 'USD']).optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsHeaders(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(200).send('');

  const action = typeof req.query.action === 'string' ? req.query.action : '';

  if (req.method === 'POST' && action === 'webhook') {
    return handleWebhook(req, res);
  }

  const userId = await requireAuth(req, res);
  if (!userId) return;

  try {
    await initializeSchema();

    if (req.method === 'GET') {
      const summary = await getBillingSummary(userId);
      return res.status(200).json(summary);
    }

    if (req.method === 'POST' && action === 'checkout') {
      return handleCheckout(req, res, userId);
    }

    return res.status(405).json({ error: 'Method or action not allowed' });
  } catch (error) {
    console.error('[Billing] Error:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

async function handleCheckout(req: VercelRequest, res: VercelResponse, userId: string) {
  const parsed = CheckoutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid checkout request', details: parsed.error.flatten() });
  }

  const { provider, successUrl, cancelUrl } = parsed.data;
  const providers = getConfiguredPaymentProviders();

  if (!providers[provider]) {
    return res.status(503).json({
      configured: false,
      provider,
      error: `${provider === 'razorpay' ? 'Razorpay' : 'Stripe'} keys are not configured in this environment yet.`,
    });
  }

  if (provider === 'razorpay') {
    const keyId = process.env.RAZORPAY_KEY_ID!;
    const keySecret = process.env.RAZORPAY_KEY_SECRET!;
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: PRO_PRICING.inrMonthly * 100,
        currency: 'INR',
        receipt: `curio_${userId.slice(0, 16)}_${Date.now()}`,
        notes: { userId, plan: 'pro' },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return res.status(502).json({ error: `Razorpay order creation failed: ${text}` });
    }

    const order = (await response.json()) as { id: string; amount: number; currency: string };
    return res.status(200).json({
      configured: true,
      provider: 'razorpay',
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
    });
  }

  // Stripe Checkout Session
  const stripeKey = process.env.STRIPE_SECRET_KEY!;
  const priceId = process.env.STRIPE_PRO_PRICE_ID;
  const origin = req.headers.origin || 'https://curio.amansinghal.life';
  const params = new URLSearchParams({
    mode: priceId ? 'subscription' : 'payment',
    success_url: successUrl ?? `${origin}/settings?billing=success`,
    cancel_url: cancelUrl ?? `${origin}/settings?billing=cancelled`,
    'metadata[userId]': userId,
    'metadata[plan]': 'pro',
  });

  if (priceId) {
    params.append('line_items[0][price]', priceId);
    params.append('line_items[0][quantity]', '1');
  } else {
    params.append('line_items[0][price_data][currency]', 'usd');
    params.append('line_items[0][price_data][unit_amount]', String(PRO_PRICING.usdMonthly * 100));
    params.append('line_items[0][price_data][product_data][name]', 'Curio Pro Monthly');
    params.append('line_items[0][quantity]', '1');
  }

  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  if (!response.ok) {
    const text = await response.text();
    return res.status(502).json({ error: `Stripe checkout creation failed: ${text}` });
  }

  const session = (await response.json()) as { id: string; url: string | null };
  return res.status(200).json({
    configured: true,
    provider: 'stripe',
    sessionId: session.id,
    checkoutUrl: session.url,
  });
}

async function handleWebhook(req: VercelRequest, res: VercelResponse) {
  const provider = req.query.provider === 'stripe' ? 'stripe' : 'razorpay';
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});

  if (provider === 'razorpay') {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).json({ configured: false, error: 'RAZORPAY_WEBHOOK_SECRET not configured' });
    }
    const sig = String(req.headers['x-razorpay-signature'] ?? '');
    if (!verifyRazorpayWebhookSignature(rawBody, sig, secret)) {
      return res.status(401).json({ error: 'Invalid Razorpay signature' });
    }

    const event = (typeof req.body === 'object' && req.body ? req.body : JSON.parse(rawBody)) as {
      event?: string;
      payload?: {
        payment?: { entity?: { notes?: { userId?: string } } };
        subscription?: { entity?: { id?: string; customer_id?: string; notes?: { userId?: string } } };
      };
    };

    const userId =
      event.payload?.subscription?.entity?.notes?.userId ||
      event.payload?.payment?.entity?.notes?.userId;

    if (userId && (event.event === 'subscription.activated' || event.event === 'payment.captured')) {
      await initializeSchema();
      await upsertUserSubscription({
        userId,
        plan: 'pro',
        provider: 'razorpay',
        providerCustomerId: event.payload?.subscription?.entity?.customer_id ?? null,
        providerSubscriptionId: event.payload?.subscription?.entity?.id ?? null,
        status: 'active',
      });
    }

    return res.status(200).json({ received: true });
  }

  // Stripe webhook
  const stripeSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripeSecret) {
    return res.status(503).json({ configured: false, error: 'STRIPE_WEBHOOK_SECRET not configured' });
  }
  const stripeSig = String(req.headers['stripe-signature'] ?? '');
  if (!verifyStripeWebhookSignature(rawBody, stripeSig, stripeSecret)) {
    return res.status(401).json({ error: 'Invalid Stripe signature' });
  }

  const event = (typeof req.body === 'object' && req.body ? req.body : JSON.parse(rawBody)) as {
    type?: string;
    data?: {
      object?: {
        customer?: string;
        subscription?: string;
        metadata?: { userId?: string };
      };
    };
  };

  const obj = event.data?.object;
  const userId = obj?.metadata?.userId;
  if (userId && event.type === 'checkout.session.completed') {
    await initializeSchema();
    await upsertUserSubscription({
      userId,
      plan: 'pro',
      provider: 'stripe',
      providerCustomerId: obj?.customer ?? null,
      providerSubscriptionId: obj?.subscription ?? null,
      status: 'active',
    });
  } else if (userId && event.type === 'customer.subscription.deleted') {
    await initializeSchema();
    await upsertUserSubscription({
      userId,
      plan: 'free',
      provider: 'stripe',
      status: 'canceled',
    });
  }

  return res.status(200).json({ received: true });
}
