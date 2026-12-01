import { beforeAll, describe, expect, it } from 'vitest';
import { nundarTheme } from '../../src/theme/index.js';
import commerceManifest from '../../src/theme/theme.json';
import { editorialTheme } from '../../src/theme-editorial/index.js';
import editorialManifest from '../../src/theme-editorial/theme.json';
import {
  missingKeys,
  strayKeys,
  themeCatalogKeys,
} from '../admin-catalog-keys.js';
import { api, ensureSite } from '../shop/helpers.js';

/**
 * Both themes' admin words in Simplified Chinese (`admin/zh-CN.json`).
 *
 * `defineTheme` checks no catalog, and `mallok prepare` checks only the one
 * at `src/theme` (M46), so both directions are asked here of both themes: a
 * word theme.json declares that the catalog leaves out is shown in English,
 * and a key that names nothing is a typo that leaves one in English too.
 * The editorial theme takes the commerce theme's words for the kinds and
 * options the two share; this holds that what it ends up with is whole.
 */

const THEMES = [
  ['commerce', commerceManifest, nundarTheme],
  ['editorial', editorialManifest, editorialTheme],
] as const;

function catalogOf(theme: { files: Readonly<Record<string, string>> }) {
  const file = theme.files['admin/zh-CN.json'];
  if (file === undefined) {
    throw new Error('The theme lists no admin/zh-CN.json.');
  }
  return JSON.parse(file) as Record<string, unknown>;
}

describe.each(THEMES)(
  'the zh-CN admin catalog of the %s theme',
  (_, manifest, theme) => {
    const expected = themeCatalogKeys(manifest);
    const catalog = catalogOf(theme);

    it('gives every word theme.json declares', () => {
      expect(missingKeys(expected, catalog)).toEqual([]);
    });

    it('names nothing theme.json does not declare', () => {
      expect(strayKeys(expected, catalog, ['name'])).toEqual([]);
    });
  },
);

describe('the theme in the admin', () => {
  beforeAll(ensureSite);

  interface Listed {
    kinds: Record<string, { label?: string }>;
    declared: { kinds: Record<string, { label?: string }> };
  }

  async function listedTheme(language: string): Promise<Listed> {
    const response = await api('GET', '/_mallok/api/theme', undefined, {
      'accept-language': language,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Listed;
  }

  it('is in Simplified Chinese for an admin set to it', async () => {
    const listed = await listedTheme('zh-CN');
    expect(listed.kinds.product?.label).toBe('产品');
    // The preview renders from what the theme declares, as the site does.
    expect(listed.declared.kinds.product?.label).toBe('Product');
  });

  it('stays as theme.json declares it in English', async () => {
    const listed = await listedTheme('en');
    expect(listed.kinds.product?.label).toBe('Product');
  });
});
