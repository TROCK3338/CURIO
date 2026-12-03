import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanReadme, detectPlatform, extractReadmeQuickStart, extractUsername, parseGitHubRepo } from '../lib/extractor';

describe('github platform & README helpers', () => {
  it('detects github.com URLs as github platform', () => {
    expect(detectPlatform('https://github.com/vercel/next.js')).toBe('github');
    expect(detectPlatform('https://www.github.com/anthropics/skills/tree/main')).toBe('github');
    expect(detectPlatform('https://docs.github.com/en/get-started')).toBe('github');
  });

  it('extracts repo owner and skips reserved GitHub paths', () => {
    expect(extractUsername('https://github.com/anthropics/skills', 'github')).toBe('anthropics');
    expect(extractUsername('https://github.com/explore', 'github')).toBeNull();
    expect(extractUsername('https://github.com/settings/profile', 'github')).toBeNull();
  });

  it('parses owner, repo, and root status from GitHub URLs', () => {
    expect(parseGitHubRepo('https://github.com/vercel/ai.git')).toEqual({
      owner: 'vercel',
      repo: 'ai',
      isRoot: true,
    });
    expect(parseGitHubRepo('https://github.com/anthropics/skills/tree/main/skills')).toEqual({
      owner: 'anthropics',
      repo: 'skills',
      isRoot: true,
    });
    expect(parseGitHubRepo('https://github.com/vercel/next.js/issues/123')).toEqual({
      owner: 'vercel',
      repo: 'next.js',
      isRoot: false,
    });
    expect(parseGitHubRepo('https://github.com/explore/topics')).toBeNull();
  });

  it('cleans README markdown and preserves install / quick-start sections within limit', () => {
    const raw = [
      '<!-- hidden comment -->',
      '[![CI](https://img.shields.io/badge/ci-pass-green)](https://example.com)',
      '<p align="center"><img src="logo.png" /></p>',
      '# Cool Skill',
      '',
      'Adds a super helpful workflow.',
      'x'.repeat(2500),
      '## Quick Start',
      '1. Run `npx skills add owner/cool-skill`',
      '2. Use `/cool-skill` in your editor',
    ].join('\n');

    const cleaned = cleanReadme(raw, 3500);
    expect(cleaned).not.toContain('hidden comment');
    expect(cleaned).not.toContain('img.shields.io');
    expect(cleaned).not.toContain('<img');
    expect(cleaned).toContain('# Cool Skill');
    expect(cleaned).toContain('## Quick Start');
    expect(cleaned).toContain('npx skills add owner/cool-skill');
    expect(cleaned.length).toBeLessThanOrEqual(3500);
  });

  it('deterministically extracts installCmd, quickStart steps, and slash-command prompts from raw README', () => {
    const raw = [
      '# 100x Engineer Skill',
      '',
      '## Installation',
      '```bash',
      '# install via npx',
      '$ npx skills add DeadInternetStudios/100x-engineer-skill',
      '```',
      '',
      '## Quick Start',
      '```sh',
      'git clone https://github.com/DeadInternetStudios/100x-engineer-skill.git',
      'cd 100x-engineer-skill',
      'npm install',
      '```',
      '',
      '## Prompt',
      '```text',
      '/100x build a production API with tests',
      '```',
    ].join('\n');

    const extracted = extractReadmeQuickStart(raw);
    expect(extracted.installCmd).toBe('npx skills add DeadInternetStudios/100x-engineer-skill');
    expect(extracted.prompt).toBe('/100x build a production API with tests');
    expect(extracted.quickStart).toEqual([
      'npx skills add DeadInternetStudios/100x-engineer-skill',
      'git clone https://github.com/DeadInternetStudios/100x-engineer-skill.git',
      'cd 100x-engineer-skill',
      'npm install',
    ]);
  });

  it('deterministically includes all GitHub repos in Repos & Skills collection and backfills generic platform', async () => {
    process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(tmpdir(), 'curio-gh-')), 'test.db')}`;
    process.env.TURSO_AUTH_TOKEN = 'test';
    const db = await import('../lib/db');
    await db.initializeSchema();

    const now = new Date().toISOString();
    await db.upsertItem({
      id: 'gh-legacy',
      userId: 'user-gh',
      url: 'https://github.com/kunchenguid/firstmate',
      platform: 'generic',
      title: 'GitHub - kunchenguid/firstmate',
      userNote: null,
      summary: null,
      tags: [],
      entities: {},
      embedding: null,
      mediaUrl: null,
      thumbnailUrl: null,
      authorUsername: null,
      authorDisplayName: null,
      publishedAt: null,
      savedAt: now,
      updatedAt: now,
      enrichmentStatus: 'enriched',
      enrichmentError: null,
    });

    const facets = await db.getLibraryFacets('user-gh');
    expect(facets.entities.repo).toBe(1);

    const results = await db.searchItems('', { userId: 'user-gh', entity: 'repo', status: 'active' });
    expect(results.items.map(i => i.id)).toEqual(['gh-legacy']);
  });
});
