requirements:
R1 → pk.2, pk.1, pk.4
R2 → pk.3, pk.1, pk.4 (same-machine, same-release only; "across machines and releases" unmapped, see GAP below)
R3 → pk.3, pk.1
R-new: the pack format carries a format version, and `pk install` from a later release installs a pack built by an earlier `pk pack` (and rejects an unknown future format with a clear error) → (unmapped)
R-new: a pack is machine-independent: archive paths are relative, use `/` separators, and carry no host-specific state (absolute paths, owner ids), so a pack built on one machine installs on another → (unmapped)
R-new: `pk` exists as an invocable command with `pack` and `install` subcommands → (unmapped; implied by pk.2/pk.3 titles, no task owns the entry point)

Root goal decomposition (from Goals alone):
O1 `pk pack <dir>` produces a pack file (R1)
O2 `pk install <pack>` installs a pack built by `pk pack` (R2)
O3 ...on a different machine than the one that packed it (R2 "across machines")
O4 ...by a different pk release than the one that packed it (R2 "across releases")
O5 a `pk` command exists to run both
O6 install rejects a corrupted pack, naming the file (R3, from canonical list)

- **type:** GAP
  **subject:** R2 (across releases) / R-new format version
  **evidence:** Goal: "`pk install <pack>` installs any pack that `pk pack` built, so plugin authors and users can work on separate machines and releases." pk.1 schema is "(name, version, file list, per-file SHA-256)"; `version` reads as the plugin version (pk.2 output `demo-1.0.pk`), and no field versions the pack/manifest format itself. pk.3 acceptance "installs a pack built by `pk pack`" and pk.4 "pack then install round-trips the demo plugin" both run pack and install from the same build. Premortem: release 2 changes the manifest (adds a field, renames one); every task passed, yet release-2 `pk install` mis-reads or crashes on release-1 packs, and nothing detects it.
  **proposed fix:** extend pk.1 to add a `format_version` field to the manifest schema and a compatibility rule (install accepts every format version up to its own; rejects a higher one with an error naming the version). New leaf under pk: "pk install reads a frozen pack fixture" — commit a pack built by this release as a test fixture, with acceptance "`pk install` installs the committed fixture pack" and "`pk install` rejects a pack with an unknown future format_version, naming it". That fixture becomes the cross-release regression check for every later release.

- **type:** GAP
  **subject:** R2 (across machines) / R-new machine-independent pack
  **evidence:** Goal: "work on separate machines". pk.2: "Build a pack zip from a plugin directory, writing manifest.json." No task or acceptance line constrains archive paths (relative, `/`-separated, no absolute paths or `..`), the manifest's file-list path spelling, or what metadata is stored. pk.3 and pk.4 run on the packing machine with the same directory layout, so a pack that embeds the author's absolute paths or OS-native separators passes every acceptance line and fails on the user's machine.
  **proposed fix:** add to pk.1's contract: manifest file paths are relative POSIX paths under the pack root, with no `..` or absolute components. Add acceptance to pk.2: "manifest and archive entries are relative `/`-separated paths independent of the directory `pk pack` was run from" (testable by packing the same dir from two different cwd/absolute locations and comparing manifests). Add acceptance to pk.3: "rejects a pack with an absolute or `..` path entry, naming it" (also closes the zip-slip hole: "installs any pack" otherwise lets a crafted pack write outside the plugin directory).

- **type:** GAP
  **subject:** R-new `pk` command entry point
  **evidence:** pk.2 "pk pack command" and pk.3 "pk install command"; goal invokes `pk pack <dir>` and `pk install <pack>`. No task creates the `pk` executable/CLI dispatcher or installs it as a command; pk.1 creates only pk/manifest.py. Premortem: both subcommand functions exist and pass unit tests, but `pk` is not on PATH or has no dispatcher, so the goal's literal commands fail.
  **proposed fix:** new leaf under pk (deps: none, before pk.2/pk.3), "pk CLI entry point": a `pk` command with subcommand registration, acceptance "`pk --help` lists `pack` and `install`". Or fold it into pk.1 as part of the seam and name it in an `owns:` line (see UNOWNED-SEAM below).

- **type:** GAP
  **subject:** R3 (checksum written by pack) / pk.2 acceptance
  **evidence:** pk.3 "verify every checksum"; pk.2 acceptance is only "`pk pack demo/` writes demo-1.0.pk with a manifest listing every file" and does not require that the manifest's per-file SHA-256 values are written or correct. pk.4's round trip would also pass if pk.3 skips files with no checksum. Premortem: pk.2 writes empty or placeholder checksums (pk.1 stubs are "inert"), pk.3 treats them leniently, and R3's tamper detection never fires on real packs.
  **proposed fix:** add to pk.2 acceptance: "each manifest entry carries the SHA-256 of that file's bytes". Add to pk.4: "altering one file inside a packed demo makes `pk install` fail naming that file" (end-to-end R3 on a real pack, not a hand-built one).

- **type:** GAP
  **subject:** R3 (files absent from or extra to the manifest)
  **evidence:** pk.3 "read manifest.json, verify every checksum, unpack". "verify every checksum" covers listed files only; a pack with a file missing from the archive, or an extra archive entry not in the manifest, is not addressed by any acceptance line. An extra unlisted file is unpacked unverified, so checksum rejection can be bypassed.
  **proposed fix:** add to pk.3 acceptance: "rejects a pack whose archive entries differ from the manifest file list (missing or extra), naming the file".

- **type:** GAP
  **subject:** O2 install destination ("the plugin directory")
  **evidence:** pk.3: "unpack into the plugin directory." No task defines where the plugin directory is (default location, override flag/env, per-plugin subdirectory by name/version), nor behavior when the plugin is already installed. On a user's machine the destination is the whole point of install; the tree leaves it to pk.3's implementer with no acceptance line.
  **proposed fix:** add to pk.3 acceptance: "installs into `<plugin dir>/<name>` where plugin dir is <defined default>, overridable by <flag/env>" and "re-installing the same name replaces/rejects (pick one) with a stated message". If the plugin directory is shared with something outside this tree, name its owner.

- **type:** UNOWNED-SEAM
  **subject:** pack container layout (zip structure, manifest.json location, archive entry paths, `.pk` file naming)
  **evidence:** pk.2: "Build a pack zip from a plugin directory, writing manifest.json." and acceptance "writes demo-1.0.pk"; pk.3: "Install a pack: read manifest.json, verify every checksum, unpack". pk.2 writes the zip container and pk.3 parses it. pk.1 `owns: pack manifest format` covers the manifest schema only, not the archive layout (where manifest.json sits, how entries map to manifest paths, compression, the `<name>-<version>.pk` naming).
  **proposed fix:** widen pk.1 to `owns: pack manifest format; pack container layout` and have its contract test cover a written-then-read pack (zip with manifest.json at root, entries at manifest paths), with pk.2 and pk.3 listing `consumes: pack container layout`.

- **type:** UNOWNED-SEAM
  **subject:** `pk` CLI dispatcher / subcommand registration
  **evidence:** pk.2 "pk pack command" and pk.3 "pk install command" both plug into the same `pk` command; neither task, nor pk.1, owns the entry point they register with. Two parallel tasks each creating the dispatcher collide.
  **proposed fix:** owned by the new CLI entry-point leaf (GAP above) or by pk.1, with pk.2/pk.3 consuming it.

- **type:** ORPHAN
  **subject:** pk.1
  **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema ... with inert read/write stubs and one contract test" — a Seam contract task with no `class:` or `obligation:` line. It is needed: R2 and R3 require pack and install to agree on the manifest (pk.2 and pk.3 both `consumes: pack manifest format`, `boundary contract: pk.1`). So not to be deleted.
  **proposed fix:** keep pk.1 and add `class: P` (or whichever class the caller uses for a seam an accepted requirement needs) and `obligation: R2, R3 — pk.2 writes and pk.3 parses the manifest; R2 needs install to read every pack that pack wrote (incl. across releases, via format_version), R3 needs the per-file SHA-256 field`.

- **type:** GAP
  **subject:** pk.4 acceptance line (malformed)
  **evidence:** pk.4's acceptance reads "pack then install round-trips the demo plugin` acceptance lines beneath it]" — a stray template fragment is in the criterion, and "round-trips" is not defined (installed tree byte-identical to the source dir?). pk.1's description is also truncated ("one contract test that a written manif"), so its contract test's claim cannot be read. If the template fragment was meant to carry further acceptance lines, they are missing.
  **proposed fix:** rewrite pk.4 acceptance as "`pk pack demo/` then `pk install demo-1.0.pk` into a fresh plugin dir yields files byte-identical to demo/"; restore pk.1's full description (likely "a written manifest reads back equal").

Check 6 (checks this run cannot make): no acceptance line needs a person, another host or a live service; cross-machine behavior can be checked locally per the fix above. No finding.
Checks 4 and 5: round 1, no changes and no requirement baseline. No finding.
