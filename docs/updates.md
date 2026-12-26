# Updates

How termium checks for, installs and restarts into new releases. Back to the [README](../README.md#updates).

```sh
termium check-update     # is there a newer release? (one line)
termium update           # update to it (a release binary only)
```

- **The check.** When a terminal attaches, the session asks GitHub for
  termium's latest release in the background, after the UI is up:
  `GET https://github.com/alimohammed1624/termium/releases/latest` (the tag
  is read from the redirect, which is not followed), falling back to
  `https://api.github.com/repos/alimohammed1624/termium/releases/latest`.
  The request carries only a `termium/<version>` User-Agent. It never
  delays anything: failures are silent (offline means no badge) and it
  gives up after 3 s in all (both sources together), or as soon as the
  terminal detaches (nothing is recorded then). The answer is cached (best
  effort: if another termium holds the cache's lock, it isn't written) in
  `~/.local/state/termium/update-check.json` (`$XDG_STATE_HOME`); a cached
  newer release shows at once, then the check refreshes it (a failed check
  keeps what was cached). Pre-releases are never offered.
- **Once per session.** The session server owns the check, its cache and
  the update box, so attaching, detaching and taking over don't repeat
  them: it checks on the first attach and then at most once a day while a
  terminal stays attached, never while detached, and offers each release
  once in a session's life.
- **What you see.** A newer release shows `↑ vX.Y.Z` at the right end of
  the tab bar (just `↑` in a narrow terminal), and `Ctrl+B ?` (the
  [leader](../README.md#tmux-and-herdr), then `?`) shows the
  upgrade command. It's offered once, as a notice at the right of the
  address line, "termium X is available (you have Y) · Ctrl+B U", shown
  while nothing else is open there (no dialog, address editing, help).
  The notice never takes the keyboard: everything you type or paste goes
  to the page as usual. To answer it, press `Ctrl+B U` or click the notice
  or the badge: a box opens with `u` update now, `l` later (not offered
  again in this session unless a newer release comes out; asked again when
  the session restarts) and `s` skip this version (never offered again;
  the badge stays; if another termium keeps the update cache locked for
  10 s, it holds for this session only, and termium says so). Only those letters act: `Esc` closes the box, and
  any other key (Enter and Space included) closes it and goes on to the
  page. A terminal that attaches or takes over always starts typing into
  the page: an open box, help or address editing is closed. Any other key closes the box and goes on as usual, and
  a paste closes it and reaches the page.
- **Updating.** `u` (or `termium update` from a shell) downloads this
  platform's archive and `SHA256SUMS` from the release, checks the
  archive's SHA-256, checks that it holds a native executable for this
  machine (ELF or Mach-O, right CPU, about the right size; nothing else is
  ever run), runs the new binary's `--version` and renames it over
  the running binary (symlinks resolved; written beside it first, so the
  old one is never half-replaced). On any failure nothing changes and
  termium shows the `install.sh` command to update by hand. termium
  refuses to update itself when it runs from source (`bun src/main.ts`, or
  a `bun install -g` install: use `git pull` or `bun install -g` again),
  when there is no prebuilt binary for the platform, or when it can't
  write to the binary's folder.
- **Restarting.** A running session keeps running the old version until
  it restarts. After `u`, the box offers `r`: restart now. The session
  closes its browser and starts again from the binary the update replaced
  (the session's own, whichever termium the attached terminal runs) in the
  same terminal, with its spaces, tabs, splits and zoom: pages reload from
  their addresses, logins survive in the profile (not with
  `--incognito`), anything typed into a page and not saved is lost, so if
  a page may have unsaved changes (or a download is running) termium asks
  first, as `Ctrl+Q` does. `l` leaves it for later (`Ctrl+B U` offers it
  again; the badge shows `↻ vX.Y.Z`). After `termium update` from a shell, the next attach
  (from the new binary) offers the same restart, as a notice, and the
  restart runs that newer binary whichever terminal presses `r` (once it's
  checked to still be there and report that version; if not, there's no
  restart and termium says so). If a
  restart fails to start the session, its spaces and tabs are kept: the
  next `termium` (or `termium -s NAME`) within 10 minutes starts it with
  the profile and options it had and reopens them; started with any other
  launch option (another `--profile`, `--scale`, …), the snapshot is kept
  and termium says so. It's removed only once every page in it reopened;
  otherwise it's kept and termium says so. Two updates at once
  (two sessions, or a shell) take turns, and never replace a newer
  termium with an older one.
- **Older copies.** A terminal whose termium is older than the session's
  (another copy was updated) is told so when it detaches.
- **Sessions of older termiums.** A session started by termium 0.2.0 (before
  an update) can't restart itself or keep its pages across a restart: when
  a newer termium attaches to it, it says so in the shell and asks, once
  per session, whether to restart it now (its pages close; logins stay in
  the profile), and reminds you how when you detach (not with the
  opt-outs below). A session started by
  a termium whose session protocol differs can't be attached; termium says
  so and how to end it (`termium kill NAME`).
- **Turning it off.** `--no-update-check`, `TERMIUM_NO_UPDATE_CHECK=1`,
  or a set `CI` variable (empty, `0` and `false` don't count) turn off the
  check and all update news (badge, notice, box, the question about older
  sessions) for that terminal, even
  when it takes over a session another terminal had them in. termium has no config
  file, so there's no config option. `termium ls`, `kill`, `--version`
  and `--help` never go online. `termium check-update` checks on demand
  (ignoring the opt-outs and refreshing the cache) and exits 0 when up to
  date, 100 when a newer release is available and 1 when it could not
  check; `termium update` exits 0 when updated or already up to date and
  1 on failure (always with the `install.sh` command to update by hand);
  both exit 2 on bad usage.
