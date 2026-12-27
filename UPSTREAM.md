# Reviewing upstream changes

This fork follows [zhaohappy/libmedia](https://github.com/zhaohappy/libmedia) on `master`. A maintainer starts each review. There is no timer, push trigger, pull request bot or automatic merge for upstream updates.

## Check for changes

Run `npm run check-upstream` from the fork. The command fetches only the upstream branch, updates the local tracking ref `refs/remotes/upstream/master` and compares its tree with the committed fork. It leaves the working files, index, checked-out branch and both GitHub repositories unchanged. Local uncommitted edits are outside the comparison.

- `npm run check-upstream -- --offline` uses the last manually fetched tracking ref without network access.
- `npm run check-upstream -- --json` prints every pending commit and changed path, including file deletions.
- In GitHub Actions, manually start **Upstream review** for the same comparison on a clean runner. It uses read-only repository permissions and retains a JSON report. It never checks out or executes the incoming code.

The report compares the last reviewed upstream tree with both current trees. It highlights paths that also changed in this fork, identical results, changed file modes and bundled or build-related files. A clean path can still depend on changes elsewhere. Review the complete range, including merge resolutions. Incomplete history or a changed upstream lineage stops the check.

## Integrate a reviewed range

1. Read `upstream-review.json` and the report. Record the full upstream tip so the range stays fixed. Review `git diff <reviewed> <tip>` and `git log --reverse --topo-order <reviewed>..<tip>`. Check merge resolutions with `git log --remerge-diff --merges <reviewed>..<tip>`.
2. Work on the fork’s existing `master`. For an isolated patch, inspect `git show <commit>` and check applicability with `git diff <parent> <commit> -- <paths> | git apply --check`. Apply selected changes and port overlapping logic in place. Preserve the dual subtitle slots, independent clocks and cancellation, bounded queues, custom I/O, codec families and source build. Rebuild codec packs from their pinned sources when decoder inputs change.
3. Commit reviewed changes in linear, English Conventional Commits. Record the upstream revisions in commit bodies or the review ledger. Keep rejected changes and their reasons in the ledger so a later review can reconsider them.
4. Set `previous` to the prior `reviewed` SHA and set `reviewed` to the exact tip inspected. Record each full commit ID once under `decisions` with a reason and an outcome of `applied`, `adapted`, `equivalent`, `deferred` or `merge`. Keep earlier ranges in Git history. Recheck the ledger with the offline command.
5. Check the fork’s **Subtitle engine** workflow and manually dispatch **Engine code checks**. In the client, verify the resolved engine SHA in **Browser engine validation** and **WebAssembly codec build**. A reviewed checkpoint records a source review only. Runtime and release acceptance require their own CI results.
