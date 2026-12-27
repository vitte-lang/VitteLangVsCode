const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveExecutable(candidate) {
  if (!candidate?.trim()) return undefined;
  const value = candidate.trim();
  const windows = process.platform === 'win32';
  const extensions = windows && !path.extname(value)
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  const hasDirectory = path.isAbsolute(value) || value.includes('/') || value.includes('\\');
  const directories = hasDirectory ? [''] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);

  for (const directory of directories) {
    for (const extension of extensions) {
      const executable = directory ? path.join(directory, value + extension) : value + extension;
      try {
        fs.accessSync(executable, windows ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(executable).isFile()) return executable;
      } catch {
        // Continue through the platform's command search path.
      }
    }
  }
  return undefined;
}

function findRunnableExecutable(candidates, args = ['--version']) {
  for (const candidate of candidates) {
    const executable = resolveExecutable(candidate);
    if (!executable) continue;
    const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 5000, shell: false });
    if (result.status === 0) return executable;
  }
  return undefined;
}

module.exports = { findRunnableExecutable };
