## Goals

### pk (root)
`pk pack <dir>` builds a plugin pack file, and `pk install <pack>` installs any pack that
`pk pack` built, so plugin authors and users can work on separate machines and releases.

## Task tree

- pk · Plugin packs (epic) · Root epic: pack and install plugin packs. · deps: none
  - pk.1 · Seam contract: pack manifest format · Define the manifest schema (name, version, file list, per-file SHA-256) as pk/manifest.py with inert read/write stubs and one contract test that a written manif · deps: none
      owns: pack manifest format
      - [ ] pk/manifest.py compiles and the contract test passes
  - pk.2 · pk pack command · Build a pack zip from a plugin directory, writing manifest.json. · deps: pk.1
      consumes: pack manifest format
      boundary contract: pk.1
      - [ ] `pk pack demo/` writes demo-1.0.pk with a manifest listing every file
  - pk.3 · pk install command · Install a pack: read manifest.json, verify every checksum, unpack into the plugin directory. · deps: pk.1
      consumes: pack manifest format
      boundary contract: pk.1
      - [ ] installs a pack built by `pk pack`
      - [ ] rejects a pack whose checksum does not match, with an error naming the file
  - pk.4 · Integration sweep: pack then install · End-to-end: pack a demo plugin and install it. · deps: pk.2, pk.3
      - [ ] pack then install round-trips the demo plugin
