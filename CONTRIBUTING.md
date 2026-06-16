# Contributing

Thanks for helping improve pi-fusion.

## Development setup

```bash
npm install
npm run typecheck
npm run smoke
npm run smoke:web
```

`npm run smoke` loads the extension with startup UI disabled. It should not require model credentials.

## Pull request expectations

- Keep defaults safe for public installs.
- Do not add local `.pi/` state, credentials, session artifacts, generated tarballs, or `.DS_Store` files.
- Update `README.md` and `CHANGELOG.md` for user-visible behavior changes.
- Prefer deterministic, narrowly scoped changes.
- If a change adds a new child runner or external CLI integration, document required authentication and failure modes.

## Release checklist

1. Run `npm run typecheck`.
2. Run `npm run pack:check` and confirm the tarball only includes public files.
3. Run `npm run smoke` and `npm run smoke:web`.
4. Tag a release, e.g. `v0.1.0`.
5. Install from GitHub in a fresh pi session:

   ```bash
   pi -e git:github.com/tjansn/pi-fusion@v0.1.0 --list-models
   ```
