/** Plan ID to the ID the commands assigned, filled in as seeding goes. */
export class IdMap {
  readonly #ids = new Map<string, string>();

  set(planId: string, actualId: string): void {
    this.#ids.set(planId, actualId);
  }

  /** The actual ID; throws if nothing has created the row yet. */
  get(planId: string): string {
    const id = this.#ids.get(planId);
    if (id === undefined) {
      throw Object.assign(
        new Error('a seed step refers to a row not yet seeded'),
        { planId },
      );
    }
    return id;
  }

  entries(): IterableIterator<[string, string]> {
    return this.#ids.entries();
  }
}
