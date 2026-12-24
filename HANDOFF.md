# Handoff: alexandria

For any model or person picking this repo up without the earlier chats. Written 2026-12-24. Code and docs in this repo win over this page when they differ.

The house's library and tabletop game server.

## Read first
- `README.md`, `TODO.md`.

## Where things stand
- Eleven pull requests are open (88, 91 to 93, 97 to 103). They come from another project of Wizard's, so ask there or read each PR before merging.
- `main` can make an account at first Authentik sign-in (off unless set).

## Next steps
- Go through the open PRs oldest first and check for overlap.

## Build and check
- See `README.md`.

## Don't
- Don't merge several of those PRs at once without testing them together.
- Don't put addresses, hostnames, logins, people's names or keys in this repo. Secrets live in environment files on the servers; docs name the variable only.
- Don't deploy, restart or change live settings without Wizard's OK. Tag the running image first so there is a way back.

## The rest of the notes
The full handoff (all systems, live paths, per-topic notes, project memory) is on the homelab NAS share: `HomeLab/handoff/START-HERE.md`. It isn't in this repo because it holds private details.
