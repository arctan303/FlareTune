# Contributing

[简体中文](CONTRIBUTING.md) · [English](CONTRIBUTING.en.md)

Thanks for helping improve FlareTune. Contributions are welcome across the 1.0.0 multi-source architecture, web and Android listening experience, lyrics workbench, third-party player compatibility, and five-language localization.

## Ways to help

- Test fresh empty-database setup, web small-batch uploads, external-source search/playback, and source-outage recovery on your own isolated instance. Report reproducible problems.
- Verify the player, lyrics workbench, cross-source playlists, and accessibility across browsers and devices.
- Research the basic [Subsonic/OpenSubsonic API](https://opensubsonic.netlify.app/docs/) and test interoperability with compatible clients. FlareTune provides this API; see the [third-party client guide](https://flaretune.arcinks.com/en/docs/subsonic/) for supported features.
- Review interface copy in all five languages and public documentation. Song language classification and interface localization are separate features.
- Improve server efficiency (Cloudflare Workers/D1/R2 free-tier usage), lyric matching, and user guides.

For code contributions, see [Local development](https://flaretune.arcinks.com/en/docs/local-development/) (use `npm.cmd` instead of `npm` in Windows PowerShell). Verify new features first with your own isolated instance and a small, replaceable sample collection.

For client integration and host backend development, see the [host HTTP API documentation](server/API.md). The Android client lives in [FlareTune-Client](https://github.com/arctan303/FlareTune-Client).

## Issues and changes

Make ordinary daily changes on `dev`. Do not develop or commit business changes directly on `main`; it only accepts validated merges. Merge temporary task branches back into `dev`, verify that no work remains, and remove completed branches and worktrees.

When reporting a problem, include the operating system, Node.js version, browser, steps, expected result, and actual result. Share only the redacted logs needed to reproduce it. Do not publish account passwords, session cookies, Cloudflare/R2 secrets, personal music files, or another person's data.

`main` holds accepted releases for users to deploy. `dev` collects daily work and changes under development-Worker verification. Create feature branches from `dev`, test them, and merge into `dev` via pull request. When preparing a release, merge accepted `dev` changes into `main` via pull request. Run tests and builds relevant to your changes before submitting.

A Git branch does not create or bind Cloudflare D1/R2 resources. A development Worker must use separate development resources and private Wrangler configuration. Do not commit personal resource IDs, setup secrets, or production bindings. See [Local development](https://flaretune.arcinks.com/en/docs/local-development/). Development plans and acceptance records live in the maintainer's internal workspace and are not public user documentation.

Maintainer work records live outside the source repository. Do not force-add it or remove its `.gitignore` exclusion. Public user documentation is maintained in [FlareTune-WebSite](https://github.com/arctan303/FlareTune-WebSite).

## Interface translations

The interface supports Simplified Chinese, English, Traditional Chinese, Japanese and Korean. The English fallback catalog is `client/src/i18n/en.js`; other catalogs are in `client/src/i18n/locales/`. Update every catalog when adding copy and preserve interpolation tokens such as `{p0}`. Languages with plural forms use `one` / `other`. Run `npm run verify:i18n` and check narrow screens, loading failures, retry and context. Native-speaker corrections are welcome.

## Versions and validation

Pull requests targeting `main` run read-only validation. Published versions are available in [Releases](https://github.com/arctan303/FlareTune/releases). Maintainer release operations are kept outside this contributor guide.
