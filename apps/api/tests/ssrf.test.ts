import { describe, expect, it } from 'vitest';
import { isPrivateOrLoopback, parseGitHubRepo } from '../lib/extractor.js';

describe('isPrivateOrLoopback', () => {
  it('blocks internal hosts and addresses', () => {
    for (const h of [
      'localhost', 'api.localhost', 'printer.local', 'router.lan', '127.0.0.1', '10.1.2.3', '172.20.0.1',
      '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[fd00::1]', '[fe80::1]',
      '[::ffff:127.0.0.1]', new URL('http://2130706433/').hostname,
    ]) {
      expect(isPrivateOrLoopback(h), h).toBe(true);
    }
  });
  it('allows public hosts', () => {
    for (const h of ['github.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1111]']) {
      expect(isPrivateOrLoopback(h), h).toBe(false);
    }
  });
  it('tells repo roots from deep links', () => {
    expect(parseGitHubRepo('https://github.com/a/b')?.isRoot).toBe(true);
    expect(parseGitHubRepo('https://github.com/a/b/issues/12')?.isRoot).toBe(false);
  });
});
