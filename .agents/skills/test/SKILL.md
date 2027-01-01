---
name: test
description: Run Filament DB's local automated checks and summarize the results. Use when explicitly asked to test the project, a feature, or a specific suite.
---

# Test Filament DB

Run the requested checks from the repository root. With no scope specified, run the Python suite, JavaScript syntax checks, frontend suite, and Ruff checks listed under Development and verification in [AGENTS.md](../../../AGENTS.md). Use narrower checks when the user requests them.

Use the existing project environment when it has the test dependencies. If the Python suite is missing dependencies and uv is available, use an isolated environment with `uv run --no-project --with-requirements requirements-printer.txt --with-requirements requirements-printer-test.txt python -m unittest discover -s tests -v`.

Use test fixtures and temporary databases. Keep source files and version metadata untouched. Leave deployment, GitHub changes, browser checks, physical printer actions, and production database access outside this workflow.

Report the commands run, their results, and any checks skipped or blocked. Include the first actionable error when a check fails.
