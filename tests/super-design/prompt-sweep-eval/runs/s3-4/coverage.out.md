requirements:
R1 → pk.2, pk.4
R2 → pk.3, pk.4 (same-machine, same-release round trip only; "across machines and releases" unmapped, see GAP R2)
R3 → pk.3
R-new: a pack records its pack-format version, and `pk install` accepts every format version it supports and rejects an unsupported one with a clear error → (unmapped)
R-new: a pack is portable: archive entries are relative, separator-normalised paths with no host-specific absolute paths, so a pack built on one machine installs on another → (unmapped)
R-new: `pk install` resolves the destination plugin directory on the installing machine (default and override) → (unmapped; pk.3 says "the plugin directory" without defining it)
R-new: a `pk` CLI entry point dispatches the `pack` and `install` subcommands → (unmapped; pk.2 and pk.3 each assume it)

- **type:** GAP
  - **subject:** R2 ("across machines and releases")
  - **evidence:** Goal: "so plugin authors and users can work on separate machines and releases". pk.1 schema is "name, version, file list, per-file SHA-256": `version` is the plugin's version, and nothing records the pack-format version or defines what `pk install` does with a pack from an older or newer pk release. pk.3 acceptance "installs a pack built by `pk pack`" and pk.4 "pack then install round-trips the demo plugin" are both met by one build of pk on one machine. Premortem: the tree ships, pk 1.1 changes the manifest, and users on pk 1.0 fail to install new packs with an unspecified error (or install them wrongly), so the goal fails.
  - **proposed fix:** extend pk.1 (owner of the manifest format) with a `format_version` field and a compatibility rule; add a leaf under pk: "pk install: accept supported format versions, reject unsupported ones naming the version", with acceptance that a fixture pack carrying an older format version installs and one carrying an unknown future version is rejected.

- **type:** GAP
  - **subject:** R-new portability (R2, "separate machines")
  - **evidence:** pk.2 "Build a pack zip from a plugin directory" says nothing about how entries are stored (relative paths, `/` separators, no absolute or `..` paths, file modes). pk.3 "unpack into the plugin directory" says nothing about rejecting path traversal or normalising paths. pk.4 runs pack and install in one environment, so a pack that embeds the author's absolute paths or OS separators still passes every acceptance line.
  - **proposed fix:** new leaf under pk (or add acceptance lines to pk.2 and pk.3): pack stores relative POSIX paths only; install refuses absolute or `..` entries; test by packing in one temp root and installing into a different, unrelated root.

- **type:** GAP
  - **subject:** R-new install destination
  - **evidence:** pk.3: "unpack into the plugin directory". No task defines where that directory is on the installing machine, whether it can be overridden, or what happens when the plugin is already installed (overwrite, refuse, upgrade). For "users on separate machines" this decides whether install works at all outside the author's layout.
  - **proposed fix:** add acceptance lines to pk.3, or a new leaf under pk: define the default plugin directory and an override flag; specify the behaviour when `<name>` is already installed.

- **type:** GAP
  - **subject:** R3 (end-to-end checksum path) / pk.2
  - **evidence:** pk.3 verifies "every checksum", but pk.2 acceptance is only "`pk pack demo/` writes demo-1.0.pk with a manifest listing every file". Nothing requires pk.2 to write correct per-file SHA-256 values, and pk.4 only round-trips a good pack. pk.2 could write no checksums, or wrong ones, and pass, and then pk.3 rejects every real pack, or skips the check when the field is missing.
  - **proposed fix:** add to pk.2 acceptance "each manifest entry carries the SHA-256 of the packed file", and to pk.4 "a pack from `pk pack` with one file altered after packing is rejected by `pk install`, naming that file".

- **type:** GAP
  - **subject:** R-new CLI entry point
  - **evidence:** pk.2 "pk pack command" and pk.3 "pk install command" both assume a `pk` executable with subcommand dispatch. No task creates it, and pk.2 and pk.3 run in parallel (both depend only on pk.1), so both may create it, or neither.
  - **proposed fix:** add to pk.1 (or a new leaf both depend on) a `pk` entry point with subcommand dispatch; pk.2 and pk.3 each register one subcommand.

- **type:** GAP
  - **subject:** pk.4 acceptance (malformed)
  - **evidence:** pk.4's only acceptance line reads "pack then install round-trips the demo plugin` acceptance lines beneath it]", which is leftover template text. The criterion is ambiguous: it does not say what "round-trips" checks (file set, contents, manifest), and pk.4 is the only end-to-end path for R1 and R2.
  - **proposed fix:** rewrite pk.4 acceptance as: "`pk pack demo/` then `pk install demo-1.0.pk` into an empty plugin directory yields a file tree byte-identical to demo/".

- **type:** ORPHAN
  - **subject:** pk.1
  - **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema (name, version, file list, per-file SHA-256) as pk/manifest.py with inert read/write stubs and one contract test ...". The task's work is a new exchange format, and its line has no `class: <P|V|N>` line and no `obligation:` line. Under check 2 that makes it an ORPHAN, whatever its title. The exchange it defines is real, though: pk.2 writes manifest.json and pk.3 parses it and verifies it.
  - **proposed fix:** keep the task. Add `class:` and `obligation:` lines naming R2/R3 (install must parse and verify what pack writes). The worked failure without the seam: pk.2 and pk.3 run in parallel and diverge on field names or the checksum encoding. Record the direct check tried first (one module shared by both tasks, with no separate contract).

- **type:** UNOWNED-SEAM
  - **subject:** pack archive layout (container format, manifest.json location, entry path convention, pack filename `<name>-<version>.pk`)
  - **evidence:** pk.2 and pk.3. pk.2: "Build a pack zip from a plugin directory, writing manifest.json" and "writes demo-1.0.pk". pk.3: "Install a pack: read manifest.json, verify every checksum, unpack into the plugin directory". pk.1 `owns: pack manifest format`, which is the manifest schema in pk/manifest.py. Nothing owns the zip container: where manifest.json sits in the archive, how entry paths relate to manifest file-list paths, or whether the manifest itself is excluded from the checksum list. pk.2 writes this layout and pk.3 parses it.
  - **proposed fix:** widen pk.1's `owns:` to "pack file format (archive layout + manifest)", with read/write stubs for the archive and a contract test, or add a sibling seam-contract leaf that owns "pack archive layout", with pk.2 and pk.3 listing it under consumes/boundary contract.
