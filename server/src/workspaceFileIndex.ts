import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface WorkspaceIndexedFile {
  path: string;
  uri: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export interface WorkspaceFileIndexSnapshot {
  files: WorkspaceIndexedFile[];
  complete: boolean;
  scanning: boolean;
  reason?: string;
}

const SKIP_DIRECTORIES = new Set([".git", "node_modules", ".vscode", "out", "dist", "build", "target", ".next"]);
const SOURCE_EXTENSIONS = new Set([".vit", ".vitl"]);

/**
 * One workspace inventory shared by references, rename and workspace symbols.
 * It stores file metadata, not source text; callers apply their own byte and
 * memory budgets when they need source contents. Scanning continues in small
 * batches so interactive requests can use the completed prefix without
 * restarting a recursive walk.
 */
export class WorkspaceFileIndex {
  private readonly files = new Map<string, WorkspaceIndexedFile>();
  private readonly dirtyPaths = new Set<string>();
  private roots: string[] = [];
  private realRoots: string[] = [];
  private rootsKey = "";
  private generation = 0;
  private scanning = false;
  private complete = true;
  private reason: string | undefined;
  private maxFiles = 100_000;
  private maxDirectories = 250_000;

  get indexedFileCount(): number {
    return this.files.size;
  }

  get isScanning(): boolean {
    return this.scanning;
  }

  configure(roots: string[], maxFiles = 100_000, maxDirectories = 250_000): void {
    const normalized = Array.from(new Set(roots.map((root) => path.resolve(root)))).sort();
    const key = normalized.map(normalizedForComparison).join("\0");
    const nextMaxFiles = Math.max(1, Math.floor(maxFiles));
    const nextMaxDirectories = Math.max(1, Math.floor(maxDirectories));
    if (key === this.rootsKey && nextMaxFiles === this.maxFiles && nextMaxDirectories === this.maxDirectories) return;
    this.roots = normalized;
    this.rootsKey = key;
    this.maxFiles = nextMaxFiles;
    this.maxDirectories = nextMaxDirectories;
    this.files.clear();
    this.dirtyPaths.clear();
    this.realRoots = [];
    this.reason = undefined;
    this.complete = normalized.length === 0;
    this.scanning = normalized.length > 0;
    const generation = ++this.generation;
    if (this.scanning) void this.scan(generation);
  }

  snapshot(roots: string[] = this.roots): WorkspaceFileIndexSnapshot {
    const normalizedRoots = roots.map((root) => path.resolve(root));
    const files = Array.from(this.files.values())
      .filter((entry) => isWithinRoots(entry.path, normalizedRoots));
    return {
      files,
      complete: this.complete,
      scanning: this.scanning,
      ...(this.reason ? { reason: this.reason } : {}),
    };
  }

  async apply(uri: string, change: "created" | "changed" | "deleted"): Promise<void> {
    let filePath: string;
    try { filePath = path.resolve(fileURLToPath(uri)); } catch { return; }
    const key = normalizedForComparison(filePath);
    if (!SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
      this.files.delete(key);
      return;
    }
    if (this.scanning) this.dirtyPaths.add(key);
    if (change === "deleted") {
      this.files.delete(key);
      return;
    }
    if (!isWithinRoots(filePath, this.roots)) return;
    try {
      const realPath = await fs.realpath(filePath);
      const realRoots = this.realRoots.length ? this.realRoots : await Promise.all(this.roots.map((root) => fs.realpath(root).catch(() => root)));
      if (!isWithinRoots(realPath, realRoots)) {
        this.files.delete(key);
        return;
      }
      const stats = await fs.stat(realPath);
      if (!stats.isFile()) {
        this.files.delete(key);
        return;
      }
      if (!this.files.has(key) && this.files.size >= this.maxFiles) {
        this.reason = `Workspace index stopped at ${this.maxFiles} source files.`;
        this.complete = false;
        return;
      }
      this.files.set(normalizedForComparison(filePath), {
        path: filePath,
        uri: pathToFileURL(filePath).toString(),
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        ctimeMs: stats.ctimeMs,
      });
    } catch {
      this.files.delete(key);
    }
  }

  async rename(oldUri: string, newUri: string): Promise<void> {
    try {
      if (!SOURCE_EXTENSIONS.has(path.extname(fileURLToPath(oldUri)).toLowerCase())
          && !SOURCE_EXTENSIONS.has(path.extname(fileURLToPath(newUri)).toLowerCase())) return;
    } catch { return; }
    await this.apply(oldUri, "deleted");
    await this.apply(newUri, "created");
  }

  private async scan(generation: number): Promise<void> {
    const queue: { path: string; root: string; logicalPath: string }[] = [];
    for (const root of this.roots) {
      try {
        const realRoot = await fs.realpath(root);
        this.realRoots.push(realRoot);
        queue.push({ path: realRoot, root: realRoot, logicalPath: root });
      } catch {
        this.reason = "Some workspace roots could not be read; search results may be incomplete.";
      }
    }
    let queueIndex = 0;
    const visited = new Set<string>();
    let pendingEntries = 0;

    while (queueIndex < queue.length && generation === this.generation) {
      const item = queue[queueIndex++];
      if (!item) break;
      let realDirectory: string;
      try { realDirectory = await fs.realpath(item.path); } catch {
        this.reason = "Some workspace directories could not be resolved; search results may be incomplete.";
        continue;
      }
      if (!isWithinRoots(realDirectory, [item.root])) continue;
      const directoryKey = normalizedForComparison(realDirectory);
      if (visited.has(directoryKey)) continue;
      visited.add(directoryKey);
      if (visited.size > this.maxDirectories) {
        this.finishPartial(generation, `Workspace index stopped at ${this.maxDirectories} directories.`);
        return;
      }

      let directory: Awaited<ReturnType<typeof fs.opendir>>;
      try { directory = await fs.opendir(realDirectory); } catch {
        this.reason = "Some workspace directories could not be read; search results may be incomplete.";
        continue;
      }
      try {
        for await (const entry of directory) {
          if (generation !== this.generation) return;
          const entryPath = path.join(realDirectory, entry.name);
          const logicalPath = path.join(item.logicalPath, entry.name);
          if (entry.isDirectory()) {
            if (!SKIP_DIRECTORIES.has(entry.name.toLowerCase())) queue.push({ path: entryPath, root: item.root, logicalPath });
          } else if (entry.isSymbolicLink()) {
            try {
              const targetPath = await fs.realpath(entryPath);
              if (!isWithinRoots(targetPath, [item.root])) continue;
              const stats = await fs.stat(targetPath);
              if (stats.isDirectory() && !SKIP_DIRECTORIES.has(entry.name.toLowerCase())) {
                queue.push({ path: targetPath, root: item.root, logicalPath });
              } else if (stats.isFile()) {
                if (!this.addFile(logicalPath, stats)) {
                  this.finishPartial(generation, `Workspace index stopped at ${this.maxFiles} source files.`);
                  return;
                }
              }
            } catch { /* dangling and inaccessible links are skipped */ }
          } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
            try {
              const stats = await fs.stat(entryPath);
              if (!this.addFile(logicalPath, stats)) {
                this.finishPartial(generation, `Workspace index stopped at ${this.maxFiles} source files.`);
                return;
              }
            } catch { /* a concurrently removed file is skipped */ }
          }
          pendingEntries += 1;
          if (pendingEntries >= 256) {
            pendingEntries = 0;
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (queue.length - queueIndex > this.maxDirectories) {
            this.finishPartial(generation, `Workspace index queue exceeded ${this.maxDirectories} directories.`);
            return;
          }
        }
      } catch {
        // A permission change or an unplugged filesystem leaves a visible
        // partial index; the rest of the roots continue to be indexed.
        this.reason = "Some workspace directories could not be read; search results may be incomplete.";
      }
    }

    if (generation !== this.generation) return;
    this.scanning = false;
    this.complete = !this.reason;
    this.dirtyPaths.clear();
  }

  private addFile(filePath: string, stats: Awaited<ReturnType<typeof fs.stat>>): boolean {
    if (!stats.isFile() || !SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return true;
    const key = normalizedForComparison(filePath);
    if (this.dirtyPaths.has(key)) return true;
    if (!this.files.has(key) && this.files.size >= this.maxFiles) return false;
    this.files.set(key, {
      path: filePath,
      uri: pathToFileURL(filePath).toString(),
      size: Number(stats.size),
      mtimeMs: Number(stats.mtimeMs),
      ctimeMs: Number(stats.ctimeMs),
    });
    return true;
  }

  private finishPartial(generation: number, reason: string): void {
    if (generation !== this.generation) return;
    this.reason = reason;
    this.complete = false;
    this.scanning = false;
    this.dirtyPaths.clear();
  }
}

function normalizedForComparison(value: string): string {
  const resolved = path.resolve(value);
  if (process.platform === "win32") return resolved.toLocaleLowerCase("en-US");
  // realpath gives the filesystem's canonical spelling on case-insensitive
  // macOS volumes, while preserving distinct names on case-sensitive ones.
  try { return path.resolve(fsSync.realpathSync.native(resolved)); } catch { return resolved; }
}

function isWithinRoots(candidate: string, roots: string[]): boolean {
  const normalized = normalizedForComparison(candidate);
  return roots.some((root) => {
    const relative = path.relative(normalizedForComparison(root), normalized);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  });
}
