/**
 * The keys an admin catalog may give, derived from a manifest the way
 * mallok@0.1.0-rc.12 derives them (PLUGIN_API.md §7.8, THEME_FORMAT.md
 * §10.1), for the tests that hold Nundar's catalogs to its manifests.
 *
 * Mallok answers only half of the question: `definePlugin` refuses a key
 * that names nothing, `defineTheme` refuses nothing, and neither notices a
 * word left out — a missing key quietly keeps the English. So both halves
 * are asked here, of every catalog.
 */

interface Field {
  readonly type?: string;
  readonly label?: string;
  readonly help?: string;
  readonly group?: string;
  readonly fields?: Readonly<Record<string, Field>>;
}

interface Column {
  readonly field: string;
  readonly type?: string;
}

interface PluginManifest {
  readonly settings?: Readonly<Record<string, Field>>;
  readonly secrets?: Readonly<Record<string, unknown>>;
  readonly clientScripts?: readonly { readonly src: string }[];
  readonly panels?: readonly {
    readonly id: string;
    readonly columns: readonly Column[];
    readonly filters?: readonly string[];
    readonly detail?: readonly string[];
    readonly search?: readonly string[];
    readonly fields?: Readonly<Record<string, Field>>;
    readonly actions?: readonly {
      readonly id: string;
      readonly params?: Readonly<Record<string, Field>>;
    }[];
    readonly related?: readonly {
      readonly id: string;
      readonly columns: readonly Column[];
    }[];
  }[];
}

interface ThemeManifest {
  readonly description?: string;
  readonly kinds: Readonly<
    Record<
      string,
      {
        readonly layout: string;
        readonly fields?: Readonly<Record<string, Field>>;
      }
    >
  >;
  readonly options: Readonly<Record<string, unknown>>;
  readonly clientScripts?: readonly (string | { readonly path: string })[];
}

export interface CatalogKeys {
  /** Every word the manifest declares, which a catalog has to give. */
  readonly keys: ReadonlySet<string>;
  /**
   * `panels.<panel>.values.<field>.`: a badge column's values are data, not
   * declarations, so any value under one of these may be named.
   */
  readonly badges: ReadonlySet<string>;
}

function addField(keys: Set<string>, prefix: string, field: Field): void {
  keys.add(`${prefix}.label`);
  if (field.help !== undefined) {
    keys.add(`${prefix}.help`);
  }
}

export function pluginCatalogKeys(manifest: PluginManifest): CatalogKeys {
  const keys = new Set(['name', 'description']);
  const badges = new Set<string>();
  for (const [name, setting] of Object.entries(manifest.settings ?? {})) {
    addField(keys, `settings.${name}`, setting);
    if (setting.group !== undefined) {
      keys.add(`groups.${setting.group}`);
    }
  }
  for (const name of Object.keys(manifest.secrets ?? {})) {
    keys.add(`secrets.${name}.label`);
  }
  for (const script of manifest.clientScripts ?? []) {
    keys.add(`scripts.${script.src}.purpose`);
  }
  for (const panel of manifest.panels ?? []) {
    const p = `panels.${panel.id}`;
    keys.add(`${p}.label`);
    keys.add(`${p}.empty`);
    for (const column of panel.columns) {
      keys.add(`${p}.columns.${column.field}`);
      if (column.type === 'badge') {
        badges.add(`${p}.values.${column.field}.`);
      }
    }
    for (const field of [
      ...panel.columns.map((column) => column.field),
      ...(panel.filters ?? []),
      ...(panel.detail ?? []),
      ...(panel.search ?? []),
    ]) {
      keys.add(`${p}.names.${field}`);
    }
    for (const [name, field] of Object.entries(panel.fields ?? {})) {
      addField(keys, `${p}.fields.${name}`, field);
      if (field.group !== undefined) {
        keys.add(`${p}.groups.${field.group}`);
      }
      if (field.type === 'rows') {
        for (const [inner, innerField] of Object.entries(field.fields ?? {})) {
          addField(keys, `${p}.fields.${name}.fields.${inner}`, innerField);
        }
      }
    }
    for (const action of panel.actions ?? []) {
      keys.add(`${p}.actions.${action.id}.label`);
      for (const [name, field] of Object.entries(action.params ?? {})) {
        addField(keys, `${p}.actions.${action.id}.params.${name}`, field);
      }
    }
    for (const related of panel.related ?? []) {
      keys.add(`${p}.related.${related.id}.label`);
      for (const column of related.columns) {
        keys.add(`${p}.related.${related.id}.columns.${column.field}`);
        if (column.type === 'badge') {
          badges.add(`${p}.values.${column.field}.`);
        }
      }
    }
  }
  return { keys, badges };
}

/**
 * A theme's `name` is left out: a theme's name is a proper name, which
 * Mallok's own themes do not translate either (THEME_FORMAT.md §10.1). A
 * catalog may still give it.
 */
export function themeCatalogKeys(manifest: ThemeManifest): CatalogKeys {
  const keys = new Set<string>();
  if (manifest.description !== undefined) {
    keys.add('description');
  }
  for (const [kind, declared] of Object.entries(manifest.kinds)) {
    keys.add(`kinds.${kind}.label`);
    for (const [name, field] of Object.entries(declared.fields ?? {})) {
      addField(keys, `kinds.${kind}.fields.${name}`, field);
      if (field.group !== undefined) {
        keys.add(`groups.${field.group}`);
      }
    }
  }
  for (const name of Object.keys(manifest.options)) {
    keys.add(`options.${name}.label`);
  }
  for (const script of manifest.clientScripts ?? []) {
    if (typeof script !== 'string') {
      keys.add(`scripts.${script.path}.purpose`);
    }
  }
  return { keys, badges: new Set() };
}

/** Keys the manifest declares and the catalog does not give, or gives empty. */
export function missingKeys(
  expected: CatalogKeys,
  catalog: Readonly<Record<string, unknown>>,
): string[] {
  return [...expected.keys].filter(
    (key) => typeof catalog[key] !== 'string' || catalog[key] === '',
  );
}

/** Keys the catalog gives that name nothing the manifest declares. */
export function strayKeys(
  expected: CatalogKeys,
  catalog: Readonly<Record<string, unknown>>,
  optional: readonly string[] = [],
): string[] {
  return Object.keys(catalog).filter(
    (key) =>
      !expected.keys.has(key) &&
      !optional.includes(key) &&
      ![...expected.badges].some(
        (prefix) => key.startsWith(prefix) && key.length > prefix.length,
      ),
  );
}
