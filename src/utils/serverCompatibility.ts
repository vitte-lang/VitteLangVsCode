export const SUPPORTED_BUNDLED_SERVER_VERSION = "2.3.0";

export interface ServerVersionInfo {
  name?: string;
  version?: string;
}

/**
 * The packaged TypeScript server has its own semver API line. The official
 * native executable instead reports the compiler release embedded at build
 * time, so only an explicitly selected external `vitte-lsp` uses that form.
 */
export function isCompatibleServerInfo(
  info: ServerVersionInfo | undefined,
  source: "bundled" | "custom-module" | "external-executable",
): boolean {
  const version = info?.version;
  if (!version) return false;
  if (source === "external-executable" && info.name === "vitte-lsp") {
    return /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(version);
  }
  const actual = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(version);
  const expected = /^(\d+)\.(\d+)\.(\d+)$/.exec(SUPPORTED_BUNDLED_SERVER_VERSION);
  return Boolean(actual && expected && actual[1] === expected[1] && actual[2] === expected[2]);
}
