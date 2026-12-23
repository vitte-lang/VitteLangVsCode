# Vitte via MacPorts

Offline documentation cache version: `1.0_12.2026_3`.

The project-maintained [MacPorts overlay](https://github.com/vitte-lang/macports-vitte)
is not part of the official MacPorts catalogue. It builds from a pinned source
snapshot and supports native macOS ARM64 and x86_64 hosts; it does not provide
Universal 2 binaries.

Requirements: MacPorts, Apple's Command Line Tools, Git, and Python 3 for
overlay maintenance. The port depends on QBE, Python 3.13, and OpenSSL.
Current CI passed on macOS 15 ARM64 and Intel runners.

Install MacPorts from https://www.macports.org/install.php, then:

```sh
sudo port selfupdate
git clone https://github.com/vitte-lang/macports-vitte.git
cd macports-vitte
portindex
./scripts/setup.sh
sudo ./scripts/setup.sh --apply
sudo port install vitte
vitte --version
vittec -v
vitte doctor
```

The setup script adds the local checkout as a `[nosync]` file source. Review
its preview before applying it.

Update the local overlay and port:

```sh
cd macports-vitte
./scripts/update.sh
sudo port upgrade vitte
```

Remove Vitte with `sudo port uninstall vitte`. The project and registry files
are not removed. MacPorts may retain dependencies that other ports still use.
If Python is not selected, use `sudo port select --set python3 python313`.
