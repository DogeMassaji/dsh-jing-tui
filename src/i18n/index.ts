import type { MessageKey } from './en.js'

export type { MessageKey } from './en.js'

export type Catalog = Readonly<Record<string, string>>

/**
 * Small message-catalog renderer. Components receive an I18n instance, never a
 * concrete locale, so tests can swap the catalog without touching components.
 */
export class I18n {
  private catalog: Catalog

  constructor(catalog: Catalog) {
    this.catalog = catalog
  }

  get localeCatalog(): Catalog {
    return this.catalog
  }

  setCatalog(catalog: Catalog): void {
    this.catalog = catalog
  }

  has(key: string): key is MessageKey {
    return Object.hasOwn(this.catalog, key)
  }

  t(key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
    const template = this.catalog[key] as string | undefined
    if (template === undefined) return key
    if (params === undefined) return template
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
      const value = params[name]
      return value === undefined ? match : String(value)
    })
  }
}
