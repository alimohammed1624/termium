# Development

Building, testing and releasing termium. Back to the [README](../README.md#development).

```sh
bun install
bun src/main.ts       # run from source
bun run typecheck     # tsc --noEmit
bun test              # tests in tests/
bun run build         # dist/termium for this machine
```

End-to-end check against the real stack (real termium, real headless
Helium, a local test page) in a pseudo-terminal that answers like Ghostty;
it types, clicks, scrolls, splits, opens spaces and dialogs, and checks the
page state through DevTools. Needs Helium and Python 3 with `pyte` and
`Pillow`:

```sh
python3 tests/e2e.py /tmp/termium-e2e    # screenshots land there
python3 tests/palette.py                 # Ctrl+L's address box and command palette
python3 tests/chromeless.py              # no bars: the page fills the terminal
python3 tests/lifecycle.py               # second instances, kill -9 recovery, bad terminals
python3 tests/sessions.py                # detach, re-attach, takeover, ls/kill, dead servers
python3 tests/agent.py                   # termium ctl / start / devtools / --skill, another DevTools client
python3 tests/show.py                    # termium ctl show: HTML files and piped HTML in a pane
python3 tests/agent-indicator.py         # the mark on a tab and space an agent drives
python3 tests/favicons.py                # site icons in the tab bar and sidebar
python3 tests/audio.py                   # which tabs play sound, muting them (needs PipeWire, pactl, parec)
python3 tests/multiplexers.py /tmp/mux   # inside a private tmux server and herdr session
python3 tests/mouse.py                   # menus, close buttons, dialogs, tab bar: mouse only
python3 tests/split.py                   # split arrows, divider drags, equalize and reset
python3 tests/history.py                 # the ← / → history menu
python3 tests/scrollbar.py               # each pane's scrollbar: wheel, clicks, drags, dialogs
python3 tests/find.py                    # find in page and its marks on the scrollbar
python3 tests/hints.py                   # link hints: labels on their elements, clicks, ctl hints
python3 tests/pick.py                    # the element picker (Ctrl+B g, ctl pick / picked)
python3 tests/update.py                  # update check and self-update, with a fake GitHub
python3 tests/progress.py                # the loading bar and the stop button, slow and fast loads
python3 tests/toast.py                   # toasts: stacking, timers, hover, clicks
python3 tests/reopen.py                  # undo close: tabs and spaces come back, with their history
python3 tests/theme.py                   # chrome colors: the terminal's own, --theme, <select> menus
python3 tests/dirty.py                   # changed regions only: patches, and what covers them
python3 tests/hover.py                   # hover and click feedback on the chrome, pointer shape
```

`tests/multiplexers.py` needs tmux 3.3 or later (and runs the herdr part
if herdr is installed); it starts its own tmux server and herdr session
and removes them. `tests/ghostty-flicker.py` is a manual check in a real
Ghostty window (see its header): it captures the window over and over while
browsing and counts frames where a page shows no picture.

CI runs both against Google Chrome (runners have no Helium), alongside the
type check, unit tests and builds.

`scripts/screenshots.sh` regenerates `docs/screenshots/` from a real Ghostty
window (KDE's Spectacle captures it; keep that window focused);
`scripts/screenshots.sh tmux` takes the tmux ones.

CI runs on GitHub Actions (`.github/workflows/ci.yml`) on every push to
`main`, every pull request and by hand: `bun install --frozen-lockfile`,
typecheck and tests on Linux and macOS, a `bun build --compile` of every
release target (the Linux and macOS binaries must answer `--version`),
shellcheck and actionlint. A new push to a pull request cancels its older
runs. Both workflows pin the Bun version (`BUN_VERSION`), since the release
binaries embed the runtime.

## Optional local tooling

Nothing below is required; it is a local pre-flight and a fallback for when
GitHub Actions is unavailable.

```sh
scripts/ci.sh              # install, typecheck, tests, every target build, lints
scripts/setup-hooks.sh     # opt in to the git hooks below, check tools
```

- `scripts/ci.sh` runs the CI checks on the committed `HEAD` (`--sha REV`
  for another commit). `--quick` runs only install, typecheck and tests;
  `--mac` also runs them (plus a native `bun-darwin-arm64` build and
  `--version`) on a Mac over ssh, reported as skipped if the Mac is
  offline. The log and result go to `.git/termium-ci/<sha>.log` and
  `.status`.
- Git hooks, off until you run `scripts/setup-hooks.sh` (it sets
  `core.hooksPath=.githooks`; `git config --unset core.hooksPath` turns them
  off again):
  - `post-commit` runs `scripts/ci.sh --mac` in the background for every
    commit on `main` and shows a desktop notification when it is done
    (`notify-send` or D-Bus; if neither works, or on failure, the next hook
    prints the result). `TERMIUM_SKIP_CI=1` skips it; `TERMIUM_CI_ARGS`
    overrides the flags.
  - `pre-push` refuses to push `main` if its local CI failed. If CI is
    missing or still running, `TERMIUM_PREPUSH=wait` (default) waits for it
    or runs it, `warn` pushes anyway, `block` refuses. `git push
    --no-verify` bypasses it.
- `scripts/release.sh vX.Y.Z` is the fallback release path: from a clean,
  pushed `main` that has passed local CI, it cross-compiles every target
  here, runs this machine's binary (and the Apple silicon one on the Mac,
  if reachable) with `--version`, writes `dist/` with the same assets and
  `SHA256SUMS` as the workflow, then tags, pushes the tag and runs
  `gh release create`. `--dry-run` stops after `dist/`. The pushed tag also
  starts the release workflow, which leaves the existing release alone.

The local tools need Bun and `flock`; `ssh`, shellcheck, actionlint,
`notify-send` and `gh` are optional (`gh` publishes releases). The Mac is
the ssh host `TERMIUM_MAC_HOST` (default `mba`); it needs non-interactive
ssh (`BatchMode`) and Bun (`scripts/setup-hooks.sh --mac` installs it for
the user). It gets the exact commit via `git archive` over ssh and works in
`~/.cache/termium-ci/`.

## Releasing

Releases run on GitHub Actions (`.github/workflows/release.yml`). Bump
`version` in `package.json`, add a `## [X.Y.Z]` CHANGELOG section (it
becomes the release text), merge to `main`, then push a matching tag:

```sh
git tag -a v0.2.0 -m "termium v0.2.0" && git push origin v0.2.0
```

The workflow checks that the tag equals `v` + the `package.json` version
and is on `main`, runs the typecheck and tests, cross-compiles every target
on one Linux runner with `bun build --compile`, installs each platform's
archive with `install.sh` on a matching runner (Linux x86_64 and aarch64,
macOS, and Alpine for musl), and publishes the archives with `SHA256SUMS`.
A tag with a `-suffix` (`v0.2.0-rc.1`) makes a pre-release. Running it by
hand from the Actions tab is a dry run: everything except publishing, with
the archives kept as the `dist` artifact.

Asset names carry no version, so
`https://github.com/alimohammed1624/termium/releases/latest/download/<asset>`
always points at the newest release. `install.sh`, `scripts/release.sh`
(via `TERMIUM_TARGETS` in `scripts/lib.sh`) and `release.yml` share the
target list and archive layout; change them together.

`scripts/release.sh vX.Y.Z` is the fallback when Actions is unavailable; see
[Optional local tooling](#optional-local-tooling).
