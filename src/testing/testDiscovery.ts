import * as path from "node:path";
import { fileURLToPath } from "node:url";

export interface TestLocationDescriptor {
  uri: string;
  line: number;
  character: number;
}

export interface TestDescriptor {
  id: string;
  fileId?: string;
  name: string;
  entry?: string;
  uri: string;
  location: TestLocationDescriptor;
}

export interface TestDiscovery {
  complete: boolean;
  tests: TestDescriptor[];
}

export function parseTestDiscovery(stdout: string, root: string): TestDiscovery | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!isRecord(parsed)) return undefined;
    const value = parsed;
    if (value.schema !== "vitte.test-discovery" || value.schemaVersion !== 1 || typeof value.root !== "string"
      || typeof value.complete !== "boolean" || !Array.isArray(value.tests) || value.tests.length > 10_000) return undefined;
    const responseRoot = fileUriPath(value.root);
    if (!responseRoot || comparablePath(responseRoot) !== comparablePath(root)) return undefined;
    const tests = value.tests.filter((candidate): candidate is TestDescriptor => {
      if (!isRecord(candidate)) return false;
      const item = candidate;
      const location = isRecord(item.location) ? item.location : undefined;
      return typeof item.id === "string" && item.id.length > 0 && item.id.length <= 4096
        && typeof item.name === "string" && item.name.length > 0 && item.name.length <= 4096
        && typeof item.uri === "string"
        && (item.fileId === undefined || typeof item.fileId === "string")
        && (item.entry === undefined || typeof item.entry === "string")
        && Boolean(location) && typeof location?.uri === "string"
        && Number.isSafeInteger(location?.line) && (location?.line as number) >= 0
        && Number.isSafeInteger(location?.character) && (location?.character as number) >= 0
        && (location?.line as number) <= 1_000_000 && (location?.character as number) <= 1_000_000
        && location?.uri === item.uri;
    });
    if (tests.length !== value.tests.length) return undefined;
    return { complete: value.complete, tests };
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function testDescriptorSourcePath(root: string, descriptor: TestDescriptor): string | undefined {
  const sourcePath = fileUriPath(descriptor.uri);
  if (!sourcePath) return undefined;
  const resolvedRoot = path.resolve(root);
  const resolvedSource = path.resolve(sourcePath);
  const sourceRelative = path.relative(resolvedRoot, resolvedSource);
  const fileId = descriptor.fileId ?? descriptor.id;
  if (!fileId || path.isAbsolute(fileId)) return undefined;
  const describedSource = path.resolve(resolvedRoot, fileId);
  const describedRelative = path.relative(resolvedRoot, describedSource);
  if (sourceRelative === ".." || sourceRelative.startsWith(`..${path.sep}`) || path.isAbsolute(sourceRelative)
    || describedRelative === ".." || describedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(describedRelative)
    || comparablePath(describedSource) !== comparablePath(resolvedSource)) return undefined;
  return resolvedSource;
}

function fileUriPath(value: string): string | undefined {
  try {
    const uri = new URL(value);
    if (uri.protocol !== "file:") return undefined;
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

function comparablePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}
