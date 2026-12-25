import path from "node:path";

/** Expansions come last, so the original's own files count where nothing asks for others. */
const isExpansion = (file: string) => /[\\/]mods[\\/]mp\d[\\/]/i.test(file);
const folders = (file: string) => path.dirname(file).toLowerCase().split(path.sep);

/**
 * Finds files by name alone, as the original does. The same name can stand for different files in the original and its
 * expansions, so the one closest to whoever asks counts.
 */
export class Library {
  private readonly files = new Map<string, string[]>();

  constructor(files: readonly string[]) {
    for (const file of [...files.filter((f) => !isExpansion(f)), ...files.filter(isExpansion)]) {
      const name = path.basename(file).toLowerCase();
      this.files.set(name, [...(this.files.get(name) ?? []), file]);
    }
  }

  /** Every name, in lower case. */
  get names(): string[] {
    return [...this.files.keys()];
  }

  /** Where the file is, or undefined. `near` is the file that names it. */
  find(name: string, near?: string): string | undefined {
    const found = this.files.get(name.toLowerCase()) ?? [];
    if (!near) return found[0];
    const home = folders(near);
    const shared = (file: string) => {
      const own = folders(file);
      const apart = home.findIndex((f, i) => own[i] !== f);
      return apart < 0 ? home.length : apart;
    };
    return found.reduce<string | undefined>((best, file) => (best === undefined || shared(file) > shared(best) ? file : best), undefined);
  }
}
