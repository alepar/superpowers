requirements:
R1 → pk.2, pk.4
R2 → pk.3, pk.4 (partial: same-machine, same-release only; "across machines and releases" unmapped)
R3 → pk.3
R-new: R4 the pack format carries a format version, and `pk install` from one pk release accepts packs built by another release (or rejects them with a clear version error) → (unmapped)
R-new: R5 a pack is portable across machines: member paths in the zip and manifest are relative, use one separator, and do not depend on the packing host's directory layout → (unmapped)
R-new: R6 one `pk` CLI entrypoint exposes both `pack` and `install` subcommands → (unmapped; implied by pk.2 and pk.3, owned by neither)

- **type:** GAP
  **subject:** R2 (across releases) / R-new R4
  **evidence:** Goal: "installs any pack that `pk pack` built, so plugin authors and users can work on separate machines and releases." pk.1 schema is "name, version, file list, per-file SHA-256": `version` is the plugin's version; no manifest/pack format version field. pk.3 acceptance "installs a pack built by `pk pack`" and pk.4 "pack then install round-trips" are both satisfied by the same build of pk. Premortem: pk 1.1 changes the manifest, users on pk 1.0 install a 1.1 pack and it fails or misinstalls silently; every task still passes.
  **proposed fix:** amend pk.1 to add a `format_version` field to the manifest schema with a stated compatibility rule; add a leaf under pk: "pk install handles packs from other pk releases" with acceptance: installs a pack fixture written by the current format, and rejects a pack with an unknown newer format_version with an error naming the version.

- **type:** GAP
  **subject:** R2 (across machines) / R-new R5
  **evidence:** Goal names "separate machines". No task or acceptance line constrains path form in the manifest file list or zip members (relative vs absolute, separator, symlinks, path traversal like `../`). pk.4 packs and installs on the same host and directory layout, so a manifest recording absolute or host-specific paths passes every acceptance line. pk.3 "unpack into the plugin directory" also has no guard against members escaping that directory.
  **proposed fix:** amend pk.1 schema to require relative POSIX paths in the file list; add acceptance to pk.2 ("manifest paths are relative to the plugin root") and pk.3 ("rejects a pack whose member path is absolute or escapes the plugin directory"); add to pk.4 an install into a different target directory/HOME than the pack source.

- **type:** GAP
  **subject:** pk.4 end-to-end coverage of R3
  **evidence:** pk.4 acceptance line is malformed template residue: "pack then install round-trips the demo plugin` acceptance lines beneath it]". It is not a checkable criterion as written, and it covers only the happy path. R3 is checked only inside pk.3 (likely on a hand-built fixture), never on a pack actually produced by `pk pack` then tampered.
  **proposed fix:** rewrite pk.4 acceptance: "[ ] `pk pack demo/` then `pk install demo-1.0.pk` yields an installed tree byte-identical to demo/"; "[ ] altering one file inside a `pk pack` output makes `pk install` fail naming that file".

- **type:** GAP
  **subject:** R-new R6 (the `pk` command itself)
  **evidence:** R1 and R2 are phrased as `pk pack <dir>` and `pk install <pack>`. pk.2 and pk.3 each deliver a command; no task creates the `pk` executable/entrypoint and subcommand dispatch. Premortem: both subcommands exist as functions but `pk` is not on PATH or the two tasks each create a conflicting entrypoint.
  **proposed fix:** new leaf under pk (or fold into pk.1 as an owned seam): "pk CLI entrypoint with pack/install subcommands", acceptance "`pk --help` lists pack and install"; pk.2 and pk.3 depend on it.

- **type:** ORPHAN
  **subject:** pk.1
  **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema (name, version, file list, per-file SHA-256) as pk/manifest.py with inert read/write stubs and one contract test ..." The description carries no `class: <P|V|N>` line and no `obligation:` line naming an accepted requirement, a worked failure without the seam, and the direct check tried first. By rule 2 it is an ORPHAN as written. (Substantively the exchange is real: pk.2 writes and pk.3 reads the manifest, serving R2/R3.)
  **proposed fix:** add `class:` and `obligation:` lines to pk.1 naming R2/R3 (failure without it: pk.2 and pk.3 built in parallel disagree on manifest field names or checksum encoding, and install rejects every pack); otherwise delete pk.1 and fold the schema into pk.2 with pk.3 depending on pk.2.

- **type:** UNOWNED-SEAM
  **subject:** pack container layout (zip structure, manifest.json member path, file member naming, pack file naming `<name>-<version>.pk`)
  **evidence:** pk.2 "Build a pack zip from a plugin directory, writing manifest.json" and acceptance "writes demo-1.0.pk"; pk.3 "read manifest.json, verify every checksum, unpack into the plugin directory". pk.2 writes and pk.3 parses the zip container. pk.1 `owns: pack manifest format` covers the manifest schema only, not the archive layout (where manifest.json sits, how member names map to manifest entries, compression).
  **proposed fix:** widen pk.1's owns line to "pack file format (zip layout + manifest schema)" and add a contract test that a stub-written pack zip is read back by the stub reader.

- **type:** UNOWNED-SEAM
  **subject:** checksum encoding and canonical file bytes
  **evidence:** pk.1 "per-file SHA-256"; pk.2 computes it, pk.3 "verify every checksum". Encoding (hex vs base64, lowercase) and what is hashed (raw file bytes vs normalized line endings, which matters across machines) are not stated. pk.1 owns the manifest format, so this is arguably inside its boundary but its acceptance ("compiles and the contract test passes") does not pin it.
  **proposed fix:** pk.1 owns it explicitly: state "lowercase hex SHA-256 of raw file bytes" in the schema and contract test.

- **type:** GAP
  **subject:** pk.3 install target ("the plugin directory")
  **evidence:** pk.3 "unpack into the plugin directory". No task defines where that directory is, how it is configured, or what happens when the plugin is already installed (overwrite, upgrade to a new release, refuse). Upgrading across releases is part of the goal's "separate ... releases".
  **proposed fix:** add acceptance to pk.3: install location is defined (default + override), and installing a newer version of an installed plugin replaces it cleanly.
