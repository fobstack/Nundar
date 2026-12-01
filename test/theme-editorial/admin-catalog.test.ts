import { beforeAll, describe, expect, it } from 'vitest';
import { api, ensureSite } from '../shop/helpers.js';

/**
 * The editorial site's admin in Simplified Chinese: its own description, and
 * the kinds it shares with the commerce theme in the commerce theme's words.
 * `test/theme/admin-catalog.test.ts` holds the catalog whole; this holds that
 * the site built with the editorial theme serves it.
 */

describe('the editorial theme in the admin', () => {
  beforeAll(ensureSite);

  it('is in Simplified Chinese for an admin set to it', async () => {
    const response = await api('GET', '/_mallok/api/theme', undefined, {
      'accept-language': 'zh-CN',
    });
    expect(response.status).toBe(200);
    const listed = (await response.json()) as {
      id: string;
      description: string;
      kinds: Record<string, { label?: string }>;
    };
    expect(listed.id).toBe('nundar-editorial');
    expect(listed.description).toMatch(/^同一商城的第二套主题/);
    expect(listed.kinds.application?.label).toBe('应用行业');
  });
});
