---
name: ship-build
description: Ship a Filament DB version with a build, minor, or major bump through a verified pull request and merge into main. Use for an explicit $ship-build request or the /ship-build alias.
---

# Ship a Filament DB build

An explicit invocation approves the selected version bump and the resulting PR merge into `main`.

Accept an optional version level immediately after the skill name or alias. Valid levels are `build`, `minor`, and `major`. Default to `build` when no level is supplied. If the requested level is invalid or conflicting, clarify before changing `VERSION`.

Examples include `$ship-build minor`, `$ship-build major`, and `/ship-build minor`.

1. Inspect the worktree and remote `main`. Identify the changes in scope and put them on a PR branch. Preserve unrelated work.
2. Compute the next version with `src.deploy.next_version(current, level)` and write it to `VERSION` once in the PR branch. Run the applicable checks from `AGENTS.md` before committing and pushing.
3. Open a PR into `main` and record the bump level, resulting version, and verification results. Include a closing reference for any issue the user asked to close. Wait for required checks and merge the verified PR revision.
4. Switch to local `main` and fast-forward from `origin/main`. Verify that the local checkout includes the PR merge. Follow the branch cleanup rules in `AGENTS.md`. For a squash merge, verify the PR head and that its changes landed before deleting its branch.
5. Report the shipped version, PR, verification, and any remaining blockers. Deploy only when separately authorized.
