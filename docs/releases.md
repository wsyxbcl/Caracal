# Caracal release checklist

Use `MAJOR.MINOR.PATCH` for stable builds and `MAJOR.MINOR.PATCH-rc.N` for test builds. Increment N for each new web candidate. Promote a tested candidate to a stable version with a new version commit. Never reuse an existing release number for changed assets.

1. Start from the intended source revision. Run `python3 scripts/version.py --set 1.2.0-rc.3` with the next version (Python 3.11+). This updates all three Cargo manifests and lockfiles plus the browser footer. Update [the changelog](../CHANGELOG.md).
2. Run `python3 scripts/version.py` to check consistency. Rebuild both WASM packages and the native binary following the [build instructions](../README.md#build). Run `node web/test/run.mjs` and record any skips, including private fixtures. Check the CLI version against the footer.
3. Commit the reviewed changes. Record the commit, version and SHA-256 manifest with the deployment. Publish only the browser assets embedded by `src/web_app.rs`. Keep the previous site intact for rollback. Check the public files against the manifest and run the synthetic quality and writeback tests on the deployed page.
4. A website deployment does not require a GitHub release. When publishing binaries, use an annotated tag such as `v1.2.0-rc.3` on the tested commit. Verify it first with `python3 scripts/version.py --tag v1.2.0-rc.3`. Pushing that tag triggers the release workflow. Candidate tags create prereleases. Never move a published tag.
