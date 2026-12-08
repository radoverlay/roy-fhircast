# AGENTS.md

Rules for working in this repository.

## Public history

This repository is intended to become public, along with its full history.
Treat every commit, branch name, issue and pull request as public from the start.

- Never name a customer, a partner, or another vendor's product in a way that reveals who we work with. This covers hostnames, screenshots, email content, commit messages and test data.
- Never include Roy internals: hub source, backend addresses, prompts or telemetry names.
- All fixtures are synthetic. Never copy patient-like data or identifier formats from a real site.
- Say "implements a subset of FHIRcast" and "follows the IRA events where practical". Never claim conformance or certification, or imply endorsement by HL7 or IHE.
- Only a person changes the repository's visibility.

## Terms

- Use the FHIRcast terms: Roy runs the hub, and the application that connects to it is a subscriber.
- Do not call the subscriber a host, since Roy hosts the hub.

## General

- Always review [README.md](README.md) to orient yourself with the project.
- Keep code DRY, elegant, and simple.
- Do not create excessive error handling.
- Only comment when the information is not obvious from the code or when providing rationale is helpful.
- Delete rather than deprecate, and keep the project lean.
- Never introduce or install new dependencies without explicit approval.
- Check the project's dependency files before assuming package versions or available APIs; dependencies are often newer than your prior knowledge.
- Never reference local paths outside this repository, such as a sibling checkout, which might be private.
- Only reference issues and PRs from public repositories.
- Avoid em dashes, particularly in user-facing copy and content.
- Write Markdown with one sentence per line.

## Version Control

- Keep commits frequent and modular.
- Isolate large file or variable renames from functional changes when practical.
- When asked to draft a commit message, review recent commit messages and the current staged and unstaged diffs. Scope the message only to work that has not yet been committed.
- Use a short, usually lowercase subject line under 50 characters.
- In the body, emphasize rationale and important diagnostics rather than restating the diff. Wrap the body at 72 characters and use ASCII characters.
- Do not mention passing checks enforced by CI in a commit message. Note only relevant manual or custom validation.

## GitHub

- Never publish comments, reviews, issues, or pull requests to GitHub unless explicitly asked.
- Usually draft GitHub content in a local Markdown file so the user can review and copy it.
- Do not insert mid-paragraph newlines in draft GitHub comments because GitHub does not render them as soft breaks.
- Use bare, full URLs rather than shorthand references in drafts and code comments. Prefer immutable links with a commit SHA when citing code.

## Commands

- Do not run commands that install software or modify shared or remote state without explicit approval.
- Prefer the repository's documented commands and package manager.
