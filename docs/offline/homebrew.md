# Vitte via Homebrew

Offline documentation cache version: `1.0_12.2026_3`.

The [Vitte Homebrew tap](https://github.com/vitte-lang/homebrew-vitte) builds
from a pinned source snapshot for native macOS ARM64/x86_64 and Linux
ARM64/x86_64 hosts. The current formula is version `1.0_12.2026`, revision 3;
the compiler reports `1.0_12.2026_3`. Native CI passed on all four hosts.
The formula depends on `qbe`, `python@3.14`, and `openssl@4`; native programs
also need a host C compiler, assembler, and linker.

```sh
brew tap vitte-lang/vitte
brew trust vitte-lang/vitte
brew install vitte
vitte --version
vittec --version
vitte doctor
```

`brew trust` applies to every current and future formula, cask, and external
command in the tap. Review the tap and Homebrew's
[tap trust guide](https://docs.brew.sh/Tap-Trust) before enabling it.

Update:

```sh
brew update
brew upgrade vitte
```

Uninstall:

```sh
brew uninstall vitte
brew untap vitte-lang/vitte
```

The formula does not bundle Core, IO, Math, JSON, or editor extensions. It
does not claim Windows, ARM32, or other CPU-family support. See the online
[Homebrew compatibility record](https://github.com/vitte-lang/homebrew-vitte/blob/main/docs/compatibility.md).
