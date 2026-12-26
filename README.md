# Altair

Open-source remote desktop for Windows, macOS, Linux, Android and the browser: [altairremote.com](https://altairremote.com)

**Download:** see [Releases](https://github.com/adeilhamfajri/altair/releases/latest). Windows 10 or later (64-bit), macOS (Apple chip or Intel) and Linux (64-bit, .deb and .rpm). The Android app is still in closed testing.

Altair is based on [RustDesk](https://github.com/rustdesk/rustdesk) and uses its connection protocol. It is a separate product and is not made or endorsed by the RustDesk team.

## What is in this repository

This repository holds what Altair changes. The RustDesk source is fetched at build time, at the exact commit in `upstream.json`.

| Path | Contents |
| --- | --- |
| `brand.json` | name, server address, public key, links |
| `scripts/apply.py` | turns a RustDesk checkout into Altair; stops if anything does not match |
| `overlay/` | icons and logos |
| `scripts/gen_workflow.py` | derives the build workflow from RustDesk's own build steps |
| `web/` | the browser client |
| `.github/workflows/` | builds the apps and publishes a release |

The complete, already modified source of each version is attached to its release as `Altair-<version>-source.tar.gz`.

## Build

**Windows, macOS, Linux and Android:** fork this repository, then run **Actions → Build Altair**. To get the modified source on your own machine:

```sh
git clone --recursive https://github.com/rustdesk/rustdesk altair-src
git -C altair-src checkout c8fcee54fa301850cbe22190e0c2dc38ba4f67bf
git -C altair-src submodule update --init --recursive
python3 scripts/apply.py --src altair-src
```

Then follow the [RustDesk build guide](https://rustdesk.com/docs/en/dev/build/). To use your own server, change `rendezvous_server` and `public_key` in `brand.json` first.

**Browser client:**

```sh
cd web && npm ci && npm run build
```

## License

[AGPL-3.0](LICENSE). Copyright of the RustDesk parts stays with the RustDesk authors. Altair changes: Copyright 2026 PT Ruang Integrasi Teknologi Indonesia.
