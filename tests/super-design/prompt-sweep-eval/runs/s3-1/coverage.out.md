requirements:
R1 → pk.2, pk.4 (pk.1 supplies the manifest schema)
R2 → pk.3, pk.4 (partial: "across machines and releases" is delivered by no task; see GAP R2)
R3 → pk.3 (depends on pk.2 writing per-file SHA-256, which pk.2's acceptance does not check; see GAP R3)
R-new: the pack format carries a pack-format version, and `pk install` from a later pk release installs packs built by any earlier released `pk pack` (and rejects an unknown newer format with a clear error) → (unmapped)
R-new: pack contents are machine-independent (relative, `/`-separated paths in the file list and archive; no absolute or host-specific paths), so a pack built on one machine installs on another → (unmapped)
R-new: `pk pack` records a SHA-256 for every file in the manifest it writes, so `pk install` has something to verify → pk.2 (description only; no acceptance line checks it)
R-new: a `pk` CLI entry point dispatches the `pack` and `install` subcommands → pk.2, pk.3 (implied by "command" titles; no task or acceptance names the entry point)

findings:

- **type:** GAP
  **subject:** R2 (across releases)
  **evidence:** Goal: "`pk install <pack>` installs any pack that `pk pack` built, so plugin authors and users can work on separate machines and releases." R2: "installs any pack that `pk pack` built, across machines and releases". pk.1's schema is "name, version, file list, per-file SHA-256"; `version` is the plugin's version, and no field identifies the pack/manifest format version. No task defines a compatibility rule, and no acceptance line installs a pack built by a different pk release. Premortem: pk 1.1 changes the manifest, `pk install` 1.1 cannot read a 1.0 pack (or 1.0 silently misreads a 1.1 pack), and the goal fails for users on a different release than the author.
  **proposed fix:** Add a format-version field to the pk.1 manifest schema with a stated compatibility rule (install accepts every released format version and rejects an unknown newer one with an error naming the version). Add a leaf under pk: "pk install reads a checked-in fixture pack built by the current format version and rejects a fixture with an unknown format version", with those as acceptance lines.

- **type:** GAP
  **subject:** R2 (across machines)
  **evidence:** R2 says "across machines"; pk.4's only acceptance is "pack then install round-trips the demo plugin", which runs on one machine and one directory layout. Nothing requires the manifest file list or zip entries to be relative and `/`-separated, or keeps absolute source paths, host path separators or symlinks out of the pack. pk.3 "unpack[s] into the plugin directory" with no stated rule for paths that escape it. Premortem: the pack records `/home/author/demo/...` or `demo\\x.py` paths and installs to the wrong place, or fails, on the user's machine.
  **proposed fix:** Add to pk.1's schema that file-list paths are relative POSIX paths under the plugin root; add acceptance to pk.2 ("manifest and archive entries are relative `/` paths; packing the same directory from two different absolute locations yields identical manifests") and to pk.3 ("rejects an entry with an absolute path or `..`, naming it"). Extend pk.4 to install into a fresh, different target root from the one packed.

- **type:** GAP
  **subject:** R3 (writer side of checksums)
  **evidence:** R3 needs `pk install` to reject a bad checksum; pk.3 verifies "every checksum". The producer is pk.2, whose acceptance is only "`pk pack demo/` writes demo-1.0.pk with a manifest listing every file". A pk.2 that writes a file list without hashes, or hashes the wrong bytes, passes its acceptance, and pk.3's tests could pass on hand-built fixtures. pk.4's round-trip does not check that a tampered pk-built pack is rejected.
  **proposed fix:** Add to pk.2: "the manifest records a SHA-256 for every file that matches the file's bytes". Add to pk.4: "a pack built by `pk pack` with one file altered is rejected by `pk install`, naming that file".

- **type:** ORPHAN
  **subject:** pk.1
  **evidence:** "pk.1 · Seam contract: pack manifest format · Define the manifest schema (name, version, file list, per-file SHA-256) as pk/manifest.py with inert read/write stubs and one contract test ..." The line carries no `class: <P|V|N>` line and no `obligation:` line naming an accepted requirement, a worked failure without the seam, or the direct check tried first. Under check 2 that makes it an ORPHAN whatever its title. (The exchange it covers is real: pk.2 writes the manifest and pk.3 parses it, serving R2 and R3. Its omission is a paperwork gap, not a work gap.)
  **proposed fix:** Keep it and add `class:` and `obligation:` lines naming R2/R3, with the worked failure "pk.2 and pk.3 developed in parallel disagree on manifest field names or the hash encoding, and the round-trip fails only at pk.4". Otherwise delete it and have pk.2 own the manifest format, with pk.3 depending on pk.2.

- **type:** UNOWNED-SEAM
  **subject:** pack file container layout (zip archive, `manifest.json` entry location, file naming `<name>-<version>.pk`)
  **evidence:** pk.2 "Build a pack zip from a plugin directory, writing manifest.json" and "writes demo-1.0.pk"; pk.3 "Install a pack: read manifest.json, verify every checksum, unpack". pk.2 writes the archive and pk.3 opens and unpacks it. pk.1 `owns: pack manifest format`, which is the manifest schema only (pk/manifest.py). No `owns:` line covers the container: archive type, where manifest.json sits in it, how entries map to file-list paths, or compression.
  **proposed fix:** Widen pk.1's ownership to "pack file format (zip container layout and manifest schema)", with a contract test that writes and reads a pack archive, not just a manifest. Alternatively make pk.2 own the container and add pk.2 as a dependency of pk.3.

- **type:** GAP
  **subject:** pk.4 acceptance line (malformed)
  **evidence:** pk.4's acceptance reads "pack then install round-trips the demo plugin` acceptance lines beneath it]". The template residue suggests the line was not rendered as authored, and "round-trips" has no observable check (installed files equal the source? the plugin loads?). This is the only end-to-end task, so the thin path from R1 through R2 rests on it.
  **proposed fix:** Restate pk.4's acceptance as checkable lines: "`pk pack demo/` then `pk install demo-1.0.pk` into a fresh target produces a tree byte-identical to demo/", plus the tampered-pack rejection line from GAP R3.

- **type:** GAP
  **subject:** goal outcome: `pk` CLI entry point and install target
  **evidence:** The goal names the commands `pk pack <dir>` and `pk install <pack>`. pk.2 and pk.3 are titled "command", but no task or acceptance line names the `pk` executable/entry point that dispatches subcommands. pk.3 unpacks "into the plugin directory", and no task says where that directory is or how it is configured. Premortem: both modules exist and pass unit tests, but no `pk` binary exposes them, or install writes to a directory the plugin host never reads.
  **proposed fix:** Add a leaf under pk (or acceptance on pk.2/pk.3): "`pk` console entry point exposes `pack` and `install`; `pk --help` lists both", and state the plugin directory's location or configuration in pk.3's description and acceptance.

Checks 4 and 5: no previous round and no requirement baseline, so nothing to report. Check 6: no acceptance criterion needs a host, person or service this run lacks. A true second-machine check would be one, but no task currently asks for it.
