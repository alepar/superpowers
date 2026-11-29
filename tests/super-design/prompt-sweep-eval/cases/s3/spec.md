# Plugin packs — design

Bead: pk

## Goal

`pk pack <dir>` builds a plugin pack file, and `pk install <pack>` installs any pack that
`pk pack` built, so plugin authors and users can work on separate machines and releases.

## 3 Manifest

A pack is a zip with `manifest.json` at its root: name, version, file list and a SHA-256 per file.
`pk pack` writes it; `pk install` reads it and verifies every checksum.
