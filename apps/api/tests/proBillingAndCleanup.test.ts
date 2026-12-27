import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FREE_MONTHLY_LIMITS,
  PRO_PRICING,
  checkQuota,
  getConfiguredPaymentProviders,
  getPlanLimits,
  hasProFeatureAccess,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
} from '../lib/billing';
import { findDuplicateGroups, normalizeUrlForDedup } from '../lib/dedup';
import { formatItemsAsMarkdown } from '../export';
import type { SavedItem } from '../lib/types';

describe('billing quotas and payment scaffolds', () => {
  it('enforces Free monthly limits (100 saves, 10 AI enrichments) and unlimited Pro limits', () => {
    expect(FREE_MONTHLY_LIMITS).toEqual({ saves: 100, enrichments: 10 });
    expect(PRO_PRICING).toEqual({ inrMonthly: 299, usdMonthly: 7 });

    expect(getPlanLimits('free')).toEqual({ saves: 100, enrichments: 10 });
    expect(getPlanLimits('pro')).toEqual({ saves: null, enrichments: null });

    expect(checkQuota('free', 99, 'saves')).toEqual({
      allowed: true,
      used: 99,
      limit: 100,
      remaining: 1,
    });
    expect(checkQuota('free', 100, 'saves')).toEqual({
      allowed: false,
      used: 100,
      limit: 100,
      remaining: 0,
    });
    expect(checkQuota('free', 10, 'enrichments').allowed).toBe(false);
    expect(checkQuota('pro', 500, 'enrichments')).toEqual({
      allowed: true,
      used: 500,
      limit: null,
      remaining: null,
    });
  });

  it('gates Pro-only features cleanly', () => {
    expect(hasProFeatureAccess('free', 'hybrid_search')).toBe(false);
    expect(hasProFeatureAccess('free', 'chat_with_saves')).toBe(false);
    expect(hasProFeatureAccess('free', 'mcp_connector')).toBe(false);

    expect(hasProFeatureAccess('pro', 'hybrid_search')).toBe(true);
    expect(hasProFeatureAccess('pro', 'chat_with_saves')).toBe(true);
    expect(hasProFeatureAccess('pro', 'mcp_connector')).toBe(true);
  });

  it('detects configured payment providers safely when keys are unset', () => {
    expect(getConfiguredPaymentProviders({})).toEqual({
      razorpay: false,
      stripe: false,
    });
    expect(
      getConfiguredPaymentProviders({
        RAZORPAY_KEY_ID: 'rzp_test_123',
        RAZORPAY_KEY_SECRET: 'sec_123',
        STRIPE_SECRET_KEY: 'sk_test_123',
      }),
    ).toEqual({
      razorpay: true,
      stripe: true,
    });
  });

  it('verifies Razorpay and Stripe webhook HMAC signatures', () => {
    const payload = JSON.stringify({ event: 'payment.captured' });
    const rzpSecret = 'rzp_webhook_secret';
    const rzpSig = createHmac('sha256', rzpSecret).update(payload).digest('hex');
    expect(verifyRazorpayWebhookSignature(payload, rzpSig, rzpSecret)).toBe(true);
    expect(verifyRazorpayWebhookSignature(payload, 'deadbeef', rzpSecret)).toBe(false);

    const stripeSecret = 'whsec_test';
    const ts = '1700000000';
    const stripeSig = createHmac('sha256', stripeSecret).update(`${ts}.${payload}`).digest('hex');
    expect(verifyStripeWebhookSignature(payload, `t=${ts},v1=${stripeSig}`, stripeSecret)).toBe(true);
    expect(verifyStripeWebhookSignature(payload, `t=${ts},v1=0000`, stripeSecret)).toBe(false);
  });
});

describe('duplicate URL detection and cleanup', () => {
  it('normalizes tracking params, www, and trailing slashes', () => {
    expect(normalizeUrlForDedup('https://www.example.com/blog/post/?utm_source=x&fbclid=123#top')).toBe(
      'https://example.com/blog/post',
    );
    expect(normalizeUrlForDedup('https://example.com/blog/post')).toBe(
      'https://example.com/blog/post',
    );
    expect(normalizeUrlForDedup('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe(
      normalizeUrlForDedup('https://www.youtube.com/shorts/dQw4w9WgXcQ'),
    );
  });

  it('keeps the richest enriched item when grouping duplicates', () => {
    const scan = findDuplicateGroups([
      {
        id: 'dup-pending',
        url: 'https://example.com/guide/?utm_source=ig',
        savedAt: '2026-12-01T10:00:00.000Z',
        enrichmentStatus: 'pending',
        summary: null,
        userNote: null,
      },
      {
        id: 'best-enriched',
        url: 'https://www.example.com/guide',
        savedAt: '2026-12-02T10:00:00.000Z',
        enrichmentStatus: 'enriched',
        summary: 'Detailed AI summary',
        userNote: 'Must read',
      },
      {
        id: 'unique-1',
        url: 'https://example.com/other',
        savedAt: '2026-12-03T10:00:00.000Z',
        enrichmentStatus: 'enriched',
      },
    ]);

    expect(scan.totalDuplicates).toBe(1);
    expect(scan.groups.length).toBe(1);
    expect(scan.groups[0].keep.id).toBe('best-enriched');
    expect(scan.duplicateIds).toEqual(['dup-pending']);
  });
});

describe('Markdown export formatter', () => {
  it('formats saved items into clean Markdown with metadata and notes', () => {
    const items: Array<Omit<SavedItem, 'embedding'>> = [
      {
        id: 'item-1',
        userId: 'user-1',
        url: 'https://www.instagram.com/reel/abc123/',
        platform: 'instagram',
        title: 'Quick CSS Grid Trick',
        userNote: 'Use for dashboard cards',
        summary: 'Demonstrates auto-fit minmax grid layout.',
        tags: ['css', 'frontend'],
        entities: {},
        mediaUrl: null,
        thumbnailUrl: null,
        authorUsername: 'csspro',
        authorDisplayName: null,
        publishedAt: null,
        savedAt: '2026-12-20T12:00:00.000Z',
        updatedAt: '2026-12-20T12:00:00.000Z',
        enrichmentStatus: 'enriched',
        enrichmentError: null,
      },
    ];

    const md = formatItemsAsMarkdown(items, '2026-12-27');
    expect(md).toContain('# Curio Library Export');
    expect(md).toContain('**Total saves:** 1');
    expect(md).toContain('## Quick CSS Grid Trick');
    expect(md).toContain('- **Tags:** #css, #frontend');
    expect(md).toContain('- **Note:** Use for dashboard cards');
    expect(md).toContain('Demonstrates auto-fit minmax grid layout.');
  });
});
