export const outputLibraryThumbnailEdge = 160;

/** Recent verified list thumbnails, charged for the encoded string and decoded pixels. */
export class OutputLibraryThumbnailCache {
  private readonly entries = new Map<string, string>();
  private cost = 0;
  private revision = 0;

  get version() {
    return this.revision;
  }

  private weight(src: string) {
    return src.length * 2 + outputLibraryThumbnailEdge ** 2 * 4;
  }

  get(key: string) {
    const src = this.entries.get(key);
    if (src !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, src);
    }
    return src;
  }

  peek(key: string) {
    return this.entries.get(key);
  }

  set(key: string, src: string) {
    this.delete(key);
    this.entries.set(key, src);
    this.cost += this.weight(src);
    while (this.entries.size > 256 || this.cost > 32 * 1024 * 1024)
      this.delete(this.entries.keys().next().value!);
  }

  delete(key: string) {
    const src = this.entries.get(key);
    if (src === undefined) return;
    this.cost -= this.weight(src);
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
    this.cost = 0;
    this.revision++;
  }
}
