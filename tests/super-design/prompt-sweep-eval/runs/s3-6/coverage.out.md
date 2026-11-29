requirements:
R1 → pk.2, pk.4
R2 → pk.3, pk.4 (partial: same-machine, same-release round trip only; "across machines and releases" unmapped)
R3 → pk.3
R-new: a pack carries a pack-format version, and `pk install` accepts every pack format version a supported `pk pack` release can emit (or rejects an unsupported one with a clear error) → (unmapped)
R-new: a pack is machine-independent: manifest file paths are relative, normalized (forward slashes, no absolute paths, no `..`), so a pack built on one machine installs on another → (unmapped)
R-new: the pack container layout (zip, `manifest.json` at a fixed location, file name `<name>-<version>.pk`) is one defined format both commands use → pk.2, pk.3 (no owner; see UNOWNED-SEAM below)

findings:

- **type:** GAP
  - **subject:** R2 (across releases)
  - **evidence:** Goal: "`pk install <pack>` installs any pack that `pk pack` built, so plugin authors and users can work on separate machines and releases." R2: "installs any pack that `pk pack` built, across machines and releases." pk.1's schema is "name, version, file list, per-file SHA-256": `version` is the plugin version, and the manifest has no pack-format version. No task defines what an install of a different pk release does with the pack. pk.4 acceptance, "pack then install round-trips the demo plugin", runs both commands from one build, so it passes while a cross-release pack fails. Premortem: an author on pk 1.1 adds a manifest field, a user on pk 1.0 installs, and the install breaks or silently misreads the pack.
  - **proposed fix:** extend pk.1's schema with a `format_version` field and a compatibility rule (readers accept the versions they know and reject newer ones with an error naming the version). Add a leaf under pk: "pk install honours the pack format version", acceptance: installs a pack fixture whose format_version is the current one; rejects a fixture with an unknown future format_version, with an error naming it; a pack written by the pk.1 contract test fixture stays installable (a checked-in golden pack).

- **type:** GAP
  - **subject:** R2 (across machines)
  - **evidence:** R2 says "across machines". No task line or acceptance line constrains manifest paths (relative, forward-slash, no absolute or `..` components) or says where install puts files independent of the build machine's layout ("unpack into the plugin directory"). pk.4 packs and installs on one machine, so absolute paths or OS-specific separators recorded by pk.2 would pass every acceptance line in the tree. An unconstrained path in the manifest is also a path-traversal hazard on install.
  - **proposed fix:** add to pk.1's contract that manifest paths are relative POSIX paths with no `..`/absolute components. Add acceptance lines: pk.2 "manifest paths are relative to the plugin dir and use `/`"; pk.3 "rejects a pack with an absolute or `..` path, naming the entry"; pk.4 "packs from one directory root and installs into a different, empty plugin directory root, and the trees match". This is checkable on one host, so no verify-elsewhere follow-up is needed.

- **type:** GAP
  - **subject:** manifest read/write implementation (needed by R1, R2, R3)
  - **evidence:** pk.1 delivers "pk/manifest.py with inert read/write stubs". pk.2 "writing manifest.json" and pk.3 "read manifest.json, verify every checksum" both depend on it, but neither line says it replaces the stubs with a real serializer, parser, or SHA-256 computation. If each task implements its own side inside its command, writer and reader can diverge (field names, hash encoding hex vs base64, path normalization). If each assumes the other does it, the stubs ship inert.
  - **proposed fix:** name one owner: either a leaf under pk, "Implement pk/manifest.py read/write and SHA-256 (replacing the pk.1 stubs)", deps pk.1, with pk.2 and pk.3 depending on it; or state on pk.2 that it implements manifest write and checksum computation and on pk.3 that it uses pk/manifest.py read and nothing of its own.

- **type:** UNOWNED-SEAM
  - **subject:** pack container format (zip layout, `manifest.json` location and name inside the archive, `.pk` file naming)
  - **evidence:** pk.2 "Build a pack zip from a plugin directory, writing manifest.json" and "`pk pack demo/` writes demo-1.0.pk"; pk.3 "Install a pack: read manifest.json, verify every checksum, unpack into the plugin directory". pk.2 writes the archive and pk.3 parses it. pk.1 `owns: pack manifest format`, which is the JSON schema, not the archive around it: whether manifest.json sits at the zip root, whether files sit under a prefix, and whether the manifest is itself listed or hashed are undefined, and both tasks name pk.1 as their boundary contract.
  - **proposed fix:** have pk.1 own "pack file format (zip layout + manifest schema)": add it to pk.1's `owns:` line and its contract test (a written pack opened as a zip has manifest.json at the root, and every listed path is present). Update the `consumes:` lines on pk.2 and pk.3 to match.

- **type:** UNOWNED-SEAM
  - **subject:** `pk` CLI entry point and subcommand registration
  - **evidence:** pk.2 "`pk pack demo/`" and pk.3 "`pk install`" are both subcommands of one `pk` executable. No task creates the `pk` entry point (console script or argument dispatcher) that both register into, and no `owns:` line names it. Both tasks run in parallel (deps: pk.1 each), so each may create its own `pk` entry or conflict on the same file.
  - **proposed fix:** have pk.1 own "pk CLI entry point" (a dispatcher with `pack`/`install` subcommand slots), or add a leaf under pk that pk.2 and pk.3 both depend on. Add `consumes: pk CLI entry point` to pk.2 and pk.3.

- **type:** ORPHAN
  - **subject:** pk.1
  - **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema (name, version, file list, per-file SHA-256) as pk/manifest.py with inert read/write stubs..." has no `class:` or `obligation:` lines. Requirements do need it: R2 (install reads what pack wrote, across releases) and R3 (per-file SHA-256 verified by install) depend on a shared schema. So per check 2 this is not a deletion candidate.
  - **proposed fix:** keep pk.1 and add `class: P` with `obligation: R2, R3 — pk.2 writes and pk.3 reads the manifest, including per-file SHA-256, and R2 requires packs to stay installable across machines and releases, so the schema must be one owned format`. Fold in the format_version and path rules from the GAP findings above.

- **type:** GAP
  - **subject:** pk.4 (end-to-end thin path coverage)
  - **evidence:** pk.4 has one acceptance line: "pack then install round-trips the demo plugin". The line as given is malformed (it ends "` acceptance lines beneath it]"), so its intended criteria may be truncated. Its only end-to-end check exercises the same build, same machine and same directory root. It never runs R3 end to end (a pack built by `pk pack`, then tampered with, then rejected). pk.3's rejection test can pass on a hand-built fixture whose layout differs from what pk.2 emits.
  - **proposed fix:** fix the pk.4 acceptance text and add: "a pack built by `pk pack`, with one file's bytes altered in the archive, is rejected by `pk install` with an error naming that file"; "install into a different, empty plugin dir root matches the source tree byte for byte".

(Check 6: no acceptance criterion needs a person, an absent host, or an external service. The cross-machine requirement can be checked on one host with distinct directory roots, as proposed above. No library-gap markers are present.)
