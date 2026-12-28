# Contributing to Galcon Garden

Start with the [setup and recovery guide](docs/INSTALL.md). For a suspected vulnerability, unintended control, unexpected schedule changes or exposed data, follow [private reporting](SECURITY.md#report-a-concern-privately) before opening any issue or pull request.

## Report a problem

**Treat issues, comments, pull requests, their attachments and CI logs as public.** Choose **Setup help** for routine questions. Use a generic title and a short description in your own words.

1. Give the plugin revision and relevant software versions. Mark unknowns as unknown.
2. Name the setup step, expected result and actual outcome. Say whether you used the offline demo, a new test bridge, an existing status-only link or manual control.
3. For Bluetooth access, share only the host check’s short `result` category. For editor problems, describe what appeared.
4. Separate what Home displayed, what the timer reported and what happened to actual flow. Use only observations you already have. Never repeat a watering command to collect evidence.

Leave out raw logs, configuration, setup or status JSON, identifiers, pairing and account information, screenshots of real systems, precise times, schedules, remembered plans, receipts, journals, locations, drafts, forecasts, backups and captures. A few individually harmless details can reveal a household routine when combined.

## Submit a change

1. Use synthetic data and the [offline checks](DEVELOPMENT.md). Add a regression test. Keep host-specific files, personal data and credentials outside the checkout.
2. Separate discovery, status and control. Preserve explicit consent, a finite timer-owned duration and an independent way to stop watering. Never replay an uncertain Start.
3. Preserve accessory identity. Rehearse upgrades and rollback in isolation for saved-state changes. Avoid new lifecycle scripts and network permissions.
4. Rebuild affected generated pages with `python3 -ISB demo/build.py`. Check the generated files alongside the source and refresh affected instructions and screenshots with fictional data.
5. Run `python3 -ISB test/test_distribution_privacy.py` before sharing. Review new files, images, metadata and all commits manually. The automated checks cannot read text in pixels or recognize every personal detail.
6. Run `node test/packed.cjs` with the test Homebridge installation to check the actual standard package. Review changes to the [file list](package.json), CI workflow and dependencies.
7. Request independent review of the complete change. Address findings and retest. Summarize tested versions, results and remaining gaps without pasting output.

See the [release checklist](docs/RELEASE.md) for separate distribution decisions.
