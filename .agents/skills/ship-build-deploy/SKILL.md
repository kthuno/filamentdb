---
name: ship-build-deploy
description: Ship a Filament DB version with a build, minor, or major bump and deploy it locally. Use for an explicit $ship-build-deploy request or the /ship-build-deploy alias.
---

# Ship and deploy a Filament DB build

An explicit invocation approves both the build workflow and the deployment below.

1. Follow the [ship-build workflow](../ship-build/SKILL.md) with the requested `build`, `minor`, or `major` level. For example, `$ship-build-deploy minor` selects a minor bump. The shared workflow defines the default and validates the level. Wait for the PR merge and local `main` fast-forward to succeed before deploying.
2. From the updated local `main`, run `python3 -m src.deploy --no-push --cleanup-images`. Use the version already merged into `main`.
3. Verify that the container is healthy and `/api/version` reports the shipped build. Report the PR and deployment results, including any verification that remains incomplete.
