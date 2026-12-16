# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Release notes for every published build are also on https://apidly.com/changelog.

## [Unreleased]

- Neutral hosting tiers: `hosting` is now `enhanced` or `standard`. The previous values are still accepted as aliases, so existing scripts and templates keep working. Synced with the current Apidly API.
- Bundled SDK rebuilt with `getSpendStatus()`.
- Bundled SDK types updated with the `api_key.limit_reached` webhook event.
- New read-only tool `get_spend_status`: the key's scope and limits, the member's limit, the organization's monthly budget, the wallet balance and the session's `--max-hourly-usd`, in one call. A part the key may not read is reported as unknown, never as unlimited.
- Limit refusals explain which limit was reached.
- Wording: host instead of machine.
- Bundled SDK rebuilt (`quickstart` JSDoc).
- A launch that waits for review now carries a `review` message (up to one business day, nothing charged until it runs) and a docs link. Bundled SDK rebuilt: a missing budget field is reported as unknown, never as unlimited.

## [0.1.50] - 2026-12-04

### Changed

- Interruptible servers are described as interrupted (stopped) when the capacity is needed, not paused, in the price estimate note.

## [0.1.49] - 2026-12-04

- Server reports its name as apidly; README install links.

## [0.1.48] - 2026-12-04

- Clearer description of virtual-machine servers.

## [0.1.47] - 2026-12-04

- Product name in package descriptions and docs is now plain "Apidly"
- Documentation: contributing guide (bug reports, proposing changes, coding style, test policy), status note and CodeQL / OpenSSF Scorecard badges in the README.

## [0.1.46]

- Clearer wording in tool descriptions.

## [0.1.44]

- wording fixes in tool descriptions, README lists only available tools.

## [0.1.43]

- serves the stateless 2026-07-28 protocol revision (`server/discover`, per-request version, cache hints), redacts before truncating, input line cap, request cancellation, refuses `tools/list` cursors, monthly spending cap wording, bundled SDK copy updated.

## [0.1.41]

- Initial public release of the source in this repository (Apidly MCP server), licensed under the Apache License 2.0.
- Continuous integration, issue and pull request templates, and weekly dependency updates.
