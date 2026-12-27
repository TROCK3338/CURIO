import { describe, expect, it } from 'vitest';
import {
  DEMO_LIBRARY_ITEMS,
  DEMO_THREE_DAY_THRESHOLD_DAYS,
  countThreeDayTriageItems,
  filterDemoItems,
  isThreeDayClearCandidate,
} from '../../web/src/data/demoLibrary';

describe('public landing demo library', () => {
  it('provides sample items across multiple platforms and ages', () => {
    expect(DEMO_LIBRARY_ITEMS.length).toBeGreaterThanOrEqual(6);
    const platforms = new Set(DEMO_LIBRARY_ITEMS.map(item => item.platform));
    expect(platforms.has('instagram')).toBe(true);
    expect(platforms.has('youtube')).toBe(true);
    expect(platforms.has('github')).toBe(true);
  });

  it('filters demo items by live keyword search across title, summary, and tags', () => {
    const dockerHits = filterDemoItems(DEMO_LIBRARY_ITEMS, 'docker');
    expect(dockerHits.length).toBe(1);
    expect(dockerHits[0].id).toBe('demo-1');

    const multiWordHits = filterDemoItems(DEMO_LIBRARY_ITEMS, 'rag typescript');
    expect(multiWordHits.length).toBe(1);
    expect(multiWordHits[0].id).toBe('demo-5');
  });

  it('filters demo items by platform', () => {
    const ytItems = filterDemoItems(DEMO_LIBRARY_ITEMS, '', { platform: 'youtube' });
    expect(ytItems.length).toBeGreaterThan(0);
    expect(ytItems.every(item => item.platform === 'youtube')).toBe(true);
  });

  it('identifies and filters 3-day clear queue candidates', () => {
    const expectedCount = DEMO_LIBRARY_ITEMS.filter(
      item => item.daysAgo >= DEMO_THREE_DAY_THRESHOLD_DAYS,
    ).length;

    expect(countThreeDayTriageItems(DEMO_LIBRARY_ITEMS)).toBe(expectedCount);
    expect(expectedCount).toBeGreaterThan(0);

    const triageOnly = filterDemoItems(DEMO_LIBRARY_ITEMS, '', { threeDayClearOnly: true });
    expect(triageOnly.length).toBe(expectedCount);
    expect(triageOnly.every(isThreeDayClearCandidate)).toBe(true);
  });
});
