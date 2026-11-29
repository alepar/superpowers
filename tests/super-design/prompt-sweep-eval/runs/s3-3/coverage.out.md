requirements:
R1 → pk.2, pk.4 (format via pk.1)
R2 → pk.3, pk.4 (partial: same machine, same release only; "across machines and releases" unmapped)
R3 → pk.3
R-new: R4 a pack carries a pack-format version, and `pk install` from a later release installs a pack built by an earlier release (or rejects an unsupported format version with a clear error) → (unmapped)
R-new: R5 a pack is machine-independent: archive paths are relative to the plugin root, with no absolute or host-specific paths, so it installs into a different plugin directory on a different host than the one that built it → (unmapped)
R-new: R6 the manifest read/write is implemented for real (not the pk.1 inert stubs), and `pk pack` writes a per-file SHA-256 that `pk install` verifies → (unmapped)

- **type:** GAP
  - **subject:** R2 (the "across releases" part); R-new R4
  - **evidence:** Goal: "so plugin authors and users can work on separate machines and releases"; R2: "installs any pack that `pk pack` built, across machines and releases". The pk.1 schema is "name, version, file list, per-file SHA-256". `version` is the plugin's version. No field records the pack/manifest format version. No task or acceptance line covers installing a pack built by a different pk release. pk.3 accepts only "installs a pack built by `pk pack`" and pk.4 only "pack then install round-trips the demo plugin", both on the same build. Premortem: every task passes, then pk release N+1 changes the manifest and every pack users already hold fails to install, or installs wrongly.
  - **proposed fix:** amend pk.1 to add a `format_version` field to the manifest schema and state the compatibility rule (a reader accepts every format version up to its own and rejects a newer one with an error naming both versions). Add a new leaf under pk, "Pack format compatibility", deps pk.3, with these acceptance lines: a committed fixture pack built at the current format version still installs; a pack with format_version greater than the supported version is rejected with an error naming both versions.

- **type:** GAP
  - **subject:** R2 (the "across machines" part); R-new R5
  - **evidence:** R2 says "across machines". No acceptance line requires archive entries to be relative to the plugin root, or forbids the builder's absolute paths or host-specific separators in the manifest file list. The install-target directory in pk.3 ("unpack into the plugin directory") is never shown to differ from the source directory. pk.4 "round-trips the demo plugin" can pass with the pack installing back over its own source tree. Premortem: the manifest records `/home/author/demo/x.py` or backslash paths, the round-trip test passes locally, and install on a user's machine fails.
  - **proposed fix:** add acceptance lines to pk.2: "manifest file paths are relative, POSIX-separated, and contain no `..` or absolute path". Add to pk.4: "pack in one temp root, then install into a separate, empty plugin directory under a different temp root; the installed tree matches the source byte for byte, and no source path appears in the pack". This can be checked on one host, so it needs no verify-elsewhere follow-up.

- **type:** GAP
  - **subject:** R-new R6 (manifest read/write implementation; underpins R1, R2 and R3)
  - **evidence:** pk.1: "pk/manifest.py with inert read/write stubs and one contract test". pk.2 and pk.3 only "consume" the manifest format. No task's line says it implements manifest write (with SHA-256 computation) or manifest read and parse. pk.2's acceptance, "writes demo-1.0.pk with a manifest listing every file", does not require checksums in that manifest. If pk.2 writes no checksums or empty ones, pk.3's checksum verification has nothing real to check, and R3 can pass in a test without protecting real packs. Premortem: pk.2 and pk.3 each assume the other, or pk.1, fills in the stubs.
  - **proposed fix:** name pk.2 as the implementer of manifest write, including per-file SHA-256, and pk.3 as the implementer of manifest read, or add a leaf under pk, "Implement pk/manifest.py read/write", deps pk.1, that pk.2 and pk.3 depend on. Add a pk.2 acceptance line: "every manifest entry carries the SHA-256 of the file as packed". Add a pk.4 acceptance line: "a pack built by `pk pack`, with one byte of one file altered, is rejected by `pk install` naming that file". That gives R3 an end-to-end check.

- **type:** UNOWNED-SEAM
  - **subject:** the pack archive container (zip layout, location and name of manifest.json inside it, pack filename `<name>-<version>.pk`)
  - **evidence:** pk.2: "Build a pack zip from a plugin directory, writing manifest.json" and "writes demo-1.0.pk". pk.3: "Install a pack: read manifest.json, verify every checksum, unpack into the plugin directory". pk.2 writes the container and pk.3 parses it. pk.1 `owns: pack manifest format`, and its schema covers manifest fields only, not the archive: whether it is a zip, where manifest.json sits, how file entries map to manifest paths, and the pack file name. Nothing on either side pins these down.
  - **proposed fix:** widen pk.1's ownership to "pack file format (zip container layout + manifest)". Define the container in pk/manifest.py, or in a sibling pk/packfile.py: zip, manifest.json at the archive root, file entries at their manifest-relative paths. Add a contract-test assertion for that layout.

- **type:** UNOWNED-SEAM
  - **subject:** the `pk` CLI entry point and subcommand registration
  - **evidence:** pk.2 is "pk pack command" and pk.3 is "pk install command". Both add subcommands to one `pk` executable. No task creates the `pk` entry point or argument dispatcher, or owns how subcommands register with it. pk.2 and pk.3 can run in parallel, since both depend only on pk.1, so both may create the entry point and conflict, or each may assume the other does it.
  - **proposed fix:** have pk.1 own "pk CLI entry point and subcommand registration". It would add an inert `pk` dispatcher with `pack` and `install` stubs, which pk.2 and pk.3 fill in. Alternatively, give it to pk.2 and make pk.3 depend on pk.2.

- **type:** ORPHAN
  - **subject:** pk.1
  - **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema ... with inert read/write stubs and one contract test". The task has no `class:` or `obligation:` lines. Requirements do need it: R2 and R3 need a format that pk.2 writes and pk.3 verifies. So this is not a deletion case. Its description is also truncated ("a written manif"), so the contract test it promises cannot be checked.
  - **proposed fix:** keep pk.1 and add two lines: `class: P`, and `obligation: R2, R3 — pk.2 writes and pk.3 parses and verifies the same manifest (per-file SHA-256); without a shared schema, install cannot verify a pack that pack built`. Restore the full description of the contract test, presumably that a written manifest reads back equal.

- **type:** GAP
  - **subject:** pk.4 (malformed acceptance line)
  - **evidence:** pk.4's acceptance line reads "pack then install round-trips the demo plugin` acceptance lines beneath it]". That is template residue, not a checkable criterion, and pk.4 is the only task that checks the tree end to end.
  - **proposed fix:** rewrite it as: "`pk pack demo/` then `pk install demo-1.0.pk` into an empty plugin directory reproduces demo/ byte for byte". Add the cross-directory, tamper and format-version lines proposed above.

- **type:** GAP
  - **subject:** R2 ("installs any pack", install safety)
  - **evidence:** pk.3 "unpack[s] into the plugin directory" from a zip, and no acceptance line restricts extraction to that directory. Two holes follow. Extraction could follow `..` or absolute entry paths (zip-slip). Archive entries absent from the manifest could install without verification, because only "every checksum" in the manifest is checked. Either way the checksum guarantee behind R3 can be bypassed.
  - **proposed fix:** add acceptance lines to pk.3: "rejects an entry whose path escapes the plugin directory" and "rejects an archive entry not listed in the manifest, and a manifest file missing from the archive, naming the file".
