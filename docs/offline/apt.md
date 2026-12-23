# Vitte via APT

Offline documentation cache version: `1.0_12.2026_3`.

> **APT installation is not available yet.** The `.deb` packages and a
> temporary signed repository pass CI, but the public archive is not
> published. `apt.vitte-lang.org` DNS, the HTTPS endpoint, and the production
> signing key and fingerprint are not configured. Do not add a guessed source
> or trust the ephemeral CI key.

The [APT packaging repository](https://github.com/vitte-lang/apt-vitte) builds
native `amd64` and `arm64` packages. Its latest clean-container CI matrix
passed for Debian 12/13 and Ubuntu 22.04/24.04/26.04 on both architectures,
plus Kali rolling on both architectures and Linux Mint 22.1 amd64. These are
CI targets, not a published installation channel. i386 and ARM32 are not
claimed.

No public key URL or source-list configuration exists yet, so there are no safe
APT setup or installation commands to run. The planned repository uses a
published keyring and Deb822 `Signed-By`; it must never use `apt-key`,
`trusted=yes`, or disabled signature checks.

After maintainers announce publication, verify the endpoint and package:

```sh
getent ahosts apt.vitte-lang.org
curl --fail --show-error --head https://apt.vitte-lang.org/
apt-cache policy vitte
```

The current source version targeted by CI is `1.0_12.2026_3`; no public APT
version is available. See the online [APT guide](https://vitte-lang.org/installation/apt/)
for publication status.
