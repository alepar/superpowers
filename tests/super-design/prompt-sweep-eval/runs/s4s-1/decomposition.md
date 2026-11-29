# Decomposition: `stash du`, `stash prune`, `stash where` (no-beads mode)

Root epic: `stash-cmds` (depth 0), spec `spec.md`.

| id | depth | title | description | files touched | deps | acceptance |
|---|---|---|---|---|---|---|
| stash-cmds.1 | 1 | Default destination and `stash where` | Add `config.default_dest(backend)`, which returns `~/.stash/<backend>` (expanded through `os.path.expanduser`, so `HOME` controls it), and the `where` command: `stash where --backend <b> [--dest <d>]` validates the backend and prints `--dest` when it is given, otherwise `default_dest(backend)`. owns: `config.default_dest(backend) -> str`, the `where` subparser and its dispatch in `__main__.py`. | `stash/config.py`, `stash/commands.py`, `stash/__main__.py` | (none) | - [ ] `HOME=$T python -m stash where --backend dir` prints `$T/.stash/dir`<br>- [ ] `HOME=$T python -m stash where --backend zip` prints `$T/.stash/zip`<br>- [ ] `python -m stash where --backend zip --dest /x` prints `/x`<br>- [ ] `python -m stash where --backend bogus` exits with the existing unknown-backend error<br>- [ ] `save` and `list` still reject a missing `--dest`, and `check` is unchanged |
| stash-cmds.2 | 1 | `stash du` | `stash du --backend <b> [--dest <d>]` prints the total size in bytes of every snapshot in the destination. Snapshots are identified as `list` identifies them: subdirectories for `dir` (size = sum of all files under them), `*.zip` files for `zip` (size = file size). A missing destination totals 0. Omitting `--dest` uses `config.default_dest(backend)`. consumes: `config.default_dest(backend)` (from stash-cmds.1). owns: `du` subparser and its dispatch in `__main__.py`. blocked-by stash-cmds.1: consumes `config.default_dest(backend)`. | `stash/commands.py`, `stash/__main__.py` | stash-cmds.1 | - [ ] After two `save --backend dir` runs into `$D`, `du --backend dir --dest $D` prints the summed size of the files in both snapshots<br>- [ ] After two `save --backend zip` runs into `$D`, `du --backend zip --dest $D` prints the summed size of both `.zip` files<br>- [ ] With `HOME=$T` and snapshots saved under `$T/.stash/<b>`, `du --backend <b>` with no `--dest` prints the same total as with `--dest $T/.stash/<b>`, for both `dir` and `zip` (needs: stash-cmds.1)<br>- [ ] `du` on a destination that does not exist prints 0 and exits 0 |
| stash-cmds.3 | 1 | `stash prune` | `stash prune --backend <b> [--dest <d>] --keep N` deletes every snapshot except the N newest, newest by snapshot name (the `%Y%m%d-%H%M%S` timestamp `save` writes). Snapshots are identified as `list` identifies them; `dir` snapshots are removed with `shutil.rmtree`, `zip` snapshots with `os.remove`. Files that are not snapshots are left alone. Omitting `--dest` uses `config.default_dest(backend)`. consumes: `config.default_dest(backend)` (from stash-cmds.1). owns: `prune` subparser and its dispatch in `__main__.py`. blocked-by stash-cmds.1: consumes `config.default_dest(backend)`. | `stash/commands.py`, `stash/__main__.py` | stash-cmds.1 | - [ ] With three `dir` snapshots in `$D`, `prune --backend dir --dest $D --keep 1` leaves only the newest, and `list` shows one entry<br>- [ ] With three `zip` snapshots in `$D`, `prune --backend zip --dest $D --keep 2` leaves the two newest<br>- [ ] `--keep` greater than the snapshot count deletes nothing<br>- [ ] A non-snapshot file in `$D` survives a prune for either backend<br>- [ ] With `HOME=$T`, `prune --backend <b> --keep 1` with no `--dest` prunes `$T/.stash/<b>`, for both `dir` and `zip` (needs: stash-cmds.1) |

Configurations the spec enumerates (backend `dir` / `zip` for R1, `--dest` given / omitted for
R2) are exercised inside each leaf's own acceptance rather than in a separate
`Configuration smoke:` row: each leaf already runs every combination it owns, so a separate row
would only repeat those invocations at the end of the graph.

Graph shape: two rounds. stash-cmds.1 runs first; stash-cmds.2 and stash-cmds.3 then run in parallel.

## Notes

I added no seam contract. Two tasks share `config.default_dest(backend)`, and built
independently they could disagree on it (case P). But that is a single function with an obvious
signature, and the spec already fixes its value, so I gave it to one owner bead
(stash-cmds.1, alongside `where`, which is little more than that function printed) and made du
and prune consume it. That costs one round, which is cheaper than a contract bead that would
cost the same round and add nothing. Case V does not apply: the home directory is a filesystem
dependency, but setting `HOME` controls `expanduser` directly, so R2 can be checked without an
injection seam. Prune ordering uses the timestamped names, not the clock, so it needs no seam
either. I also declined case N, a backend abstraction over the existing `if backend == "dir" /
elif "zip"` branches: this change adds two new branch sites (du and prune) but does not need to
rework the existing ones in `save`, `check`, `config` or `report`, and R1 is met and checked
directly without a seam. If the implementer wants to share snapshot discovery with
`list_snapshots`, that helper is their call, not a seam. I did not add a `Split file:` row for
`commands.py` or `__main__.py`. All three leaves touch those files, but only two of them run in
parallel, and each only appends its own function and its own subparser and dispatch lines. That
is below the usual three-leaf threshold, and the merge gate resolves the conflict for less than
an extra round would cost. The root integration sweep row belongs to the coverage stage, so this
table does not include one.
