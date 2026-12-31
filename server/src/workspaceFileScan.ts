import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { CancellationToken } from "vscode-languageserver/node";

export interface WorkspaceFileWalkResult {
  paths: string[];
  complete: boolean;
}

export async function walkVitteFiles(
  root: string,
  limit: number,
  deadline: number,
  token?: CancellationToken,
  keepGoing: () => boolean = () => true,
  directoryLimit = 16384,
): Promise<WorkspaceFileWalkResult> {
  const out: string[] = [];
  const queue: string[] = [root];
  let queueIndex = 0;
  const visitedDirectories = new Set<string>();
  let realRoot: string;
  try { realRoot = await fs.realpath(root); } catch { return { paths: out, complete: false }; }
  let complete = true;
  const skip = new Set([".git", "node_modules", ".vscode", "out", "dist", "build", "target", ".next"]);

  while (queueIndex < queue.length && out.length <= limit && Date.now() < deadline && !token?.isCancellationRequested && keepGoing()) {
    const dir = queue[queueIndex++];
    if (!dir) break;
    let realDirectory: string;
    try { realDirectory = await fs.realpath(dir); } catch { complete = false; continue; }
    const relativeDirectory = path.relative(realRoot, realDirectory);
    if (relativeDirectory.startsWith(`..${path.sep}`) || relativeDirectory === ".." || path.isAbsolute(relativeDirectory)) continue;
    if (visitedDirectories.has(realDirectory)) continue;
    visitedDirectories.add(realDirectory);
    if (visitedDirectories.size > directoryLimit) return { paths: out, complete: false };
    let directoryHandle: Awaited<ReturnType<typeof fs.opendir>>;
    try {
      directoryHandle = await fs.opendir(dir);
    } catch {
      complete = false;
      continue;
    }
    try {
      for await (const entry of directoryHandle) {
        if (out.length > limit || Date.now() >= deadline || token?.isCancellationRequested || !keepGoing()) break;
        const entryPath = path.join(dir, entry.name);
        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            const target = await fs.stat(entryPath);
            isDirectory = target.isDirectory();
            isFile = target.isFile();
            const realTarget = await fs.realpath(entryPath);
            const relativeTarget = path.relative(realRoot, realTarget);
            if (relativeTarget.startsWith(`..${path.sep}`) || relativeTarget === ".." || path.isAbsolute(relativeTarget)) continue;
          } catch { continue; }
        }
        if (isDirectory) {
          if (skip.has(entry.name)) continue;
          if (queue.length - queueIndex >= directoryLimit) return { paths: out, complete: false };
          queue.push(entryPath);
          continue;
        }
        if (!isFile) continue;
        const extension = path.extname(entry.name).toLocaleLowerCase();
        if (extension === ".vit" || extension === ".vitl") out.push(entryPath);
      }
    } catch {
      return { paths: out, complete: false };
    }
  }
  if (token?.isCancellationRequested || !keepGoing() || Date.now() >= deadline || out.length > limit || queueIndex < queue.length) complete = false;
  return { paths: out.slice(0, limit), complete };
}
