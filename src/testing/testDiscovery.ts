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
    const value = JSON.parse(stdout) as Record<string, unknown>;
    if (value.schema !== "vitte.test-discovery" || value.schemaVersion !== 1 || typeof value.root !== "string"
      || typeof value.complete !== "boolean" || !Array.isArray(value.tests)) return undefined;
    const responseRoot = fileUriPath(value.root);
    if (!responseRoot || comparablePath(responseRoot) !== comparablePath(root)) return undefined;
    const tests = value.tests.filter((candidate): candidate is TestDescriptor => {
      if (!candidate || typeof candidate !== "object") return false;
      const item = candidate as Record<string, unknown>;
      const location = item.location as Record<string, unknown> | undefined;
      return typeof item.id === "string" && item.id.length > 0
        && typeof item.name === "string" && item.name.length > 0
        && typeof item.uri === "string"
        && (item.fileId === undefined || typeof item.fileId === "string")
        && (item.entry === undefined || typeof item.entry === "string")
        && Boolean(location) && typeof location?.uri === "string"
        && Number.isInteger(location?.line) && Number.isInteger(location?.character)
        && location?.uri === item.uri;
    });
    if (tests.length !== value.tests.length) return undefined;
    return { complete: value.complete, tests };
  } catch {
    return undefined;
  }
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
