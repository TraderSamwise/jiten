/** The files of a phone by their address, each with what it holds. `rename()` is as strict as both platforms. */
export const files = new Map<string, string>();
export const disk = { free: Infinity };

export const Paths = {
  get availableDiskSpace() {
    return disk.free;
  },
};

export class File {
  constructor(public uri: string) {}
  get exists() {
    return files.has(this.uri);
  }
  delete() {
    if (!files.delete(this.uri)) throw new Error("path does not exist");
  }
  rename(newName: string) {
    const to = this.uri.replace(/[^/]*$/, newName);
    if (!this.exists || files.has(to)) throw new Error(`cannot be moved to ${newName}`);
    files.set(to, files.get(this.uri)!);
    files.delete(this.uri);
    this.uri = to;
  }
}
