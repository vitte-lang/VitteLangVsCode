# Installation & Package Managers

Offline documentation cache version: `1.0_12.2026_3`.
These guides are bundled with Vitte Language Support and work without a network
connection.

## Choose a method

- macOS Apple Silicon or Intel: use [Homebrew](homebrew.md), or install the
  [MacPorts overlay](macports.md).
- Linux ARM64 or x86_64: Homebrew has native CI coverage. The APT package build
  and clean-container tests pass, but the public APT repository is not
  published; see [APT status](apt.md).
- Windows and other CPU architectures: these package-manager repositories do
  not claim support. Check the [official platform compatibility page](https://vitte-lang.org/compatibility/).

## Package-manager comparison

| Manager | Host targets declared | Current package version | Availability |
| --- | --- | --- | --- |
| MacPorts | macOS ARM64 and x86_64 | `1.0_12.2026_3` | Current native CI passed |
| APT | amd64 and arm64 | No public package | Not published; CI only |
| Homebrew | macOS ARM64/x86_64 and Linux ARM64/x86_64 | `1.0_12.2026` revision 3 | Current four-host CI passed |

Online guides: [overview](https://vitte-lang.org/installation/),
[MacPorts](https://vitte-lang.org/installation/macports/),
[APT](https://vitte-lang.org/installation/apt/), and
[Homebrew](https://vitte-lang.org/installation/homebrew/).
