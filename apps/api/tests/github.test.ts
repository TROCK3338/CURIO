import { describe, expect, it } from 'vitest';
import { cleanReadme, detectPlatform, extractUsername, parseGitHubRepo } from '../lib/extractor';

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
});
