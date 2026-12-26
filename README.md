<h1 align="center">termium</h1>

<p align="center">A Chromium (<a href="https://helium.computer">Helium</a>) browser in your terminal, rendered with the kitty graphics protocol.</p>

<p align="center">
  <a href="https://github.com/alimohammed1624/termium/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/alimohammed1624/termium?style=flat-square"></a>
  <a href="https://github.com/alimohammed1624/termium/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/alimohammed1624/termium/ci.yml?branch=main&style=flat-square&label=CI"></a>
  <img alt="Platform: Linux | macOS" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-informational?style=flat-square">
  <img alt="TypeScript on Bun" src="https://img.shields.io/badge/TypeScript-Bun-3178c6?style=flat-square">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square"></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#usage">Usage</a> ·
  <a href="#keys">Keys</a> ·
  <a href="#agents">Agents</a> ·
  <a href="docs/updates.md">Updates</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="docs/screenshots/split.png" width="100%" alt="termium in Ghostty: Wikipedia and Hacker News side by side">
</p>

## What it is

termium drives a headless [Helium](https://helium.computer) (Chromium) over
the DevTools protocol and draws the page with the kitty graphics protocol.
Written in TypeScript for [Bun](https://bun.sh).

It is to [Carbonyl](https://github.com/fathyb/carbonyl) what
[Browsh](https://www.brow.sh) is to Firefox, minus the fork: no Chromium
build, just your installed Helium (so you get its patches, including the
built-in content blocker) running headless. Pages are drawn as real images,
not character art, so text is sharp and video, canvas and WebGL work.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/alimohammed1624/termium/main/install.sh | sh
```

The script picks the prebuilt binary for your machine — Linux x86_64 or
aarch64 (glibc, or musl on Alpine and similar), macOS Intel or Apple
silicon — from the latest
[GitHub release](https://github.com/alimohammed1624/termium/releases),
checks it against the release's `SHA256SUMS` and installs it to
`~/.local/bin` without sudo (it tells you the line to add if that is not on
your `PATH`). The binary bundles the Bun runtime, so Bun is not needed.

**What termium needs at run time:**

- [Helium](https://helium.computer) (or another Chromium-based browser)
  installed.
- A terminal that speaks the kitty graphics protocol.
  [Ghostty](https://ghostty.org) is recommended.

**Update:** `termium update`, or run the install command again (see
[Updates](#updates)).

**Uninstall:** delete the binary (`rm ~/.local/bin/termium`).

<details>
<summary><strong>Installer options and reading the script first</strong></summary>

<br>

| Variable | Effect |
| --- | --- |
| `TERMIUM_INSTALL_DIR=/some/dir` | install somewhere else |
| `TERMIUM_VERSION=v0.1.0` | install a specific release instead of the latest |
| `TERMIUM_TARGET=x86_64-apple-darwin` | pick the archive yourself (any target from the table below) |

```sh
curl -fsSL https://raw.githubusercontent.com/alimohammed1624/termium/main/install.sh | TERMIUM_INSTALL_DIR=~/bin sh
```

To read the script before running it:

```sh
curl -fsSL https://raw.githubusercontent.com/alimohammed1624/termium/main/install.sh -o install.sh
less install.sh
sh install.sh
```

</details>

<details>
<summary><strong>Release archives by hand</strong></summary>

<br>

Each release has these archives plus
`SHA256SUMS`; each `termium-<target>.tar.gz` contains a `termium-<target>/`
directory with the binary:

| Archive | Platform |
| --- | --- |
| `termium-x86_64-unknown-linux-gnu.tar.gz` | Linux x86_64 (glibc) |
| `termium-aarch64-unknown-linux-gnu.tar.gz` | Linux aarch64 (glibc) |
| `termium-x86_64-unknown-linux-musl.tar.gz` | Linux x86_64 (musl; needs `libstdc++`, `libgcc`) |
| `termium-aarch64-unknown-linux-musl.tar.gz` | Linux aarch64 (musl; needs `libstdc++`, `libgcc`) |
| `termium-x86_64-apple-darwin.tar.gz` | macOS Intel |
| `termium-aarch64-apple-darwin.tar.gz` | macOS Apple silicon |

```sh
base=https://github.com/alimohammed1624/termium/releases/latest/download
curl -fsSLO "$base/termium-aarch64-apple-darwin.tar.gz" -O "$base/SHA256SUMS"
grep ' termium-aarch64-apple-darwin.tar.gz$' SHA256SUMS | shasum -a 256 -c
tar xzf termium-aarch64-apple-darwin.tar.gz
install -m 755 termium-aarch64-apple-darwin/termium ~/.local/bin/
```

On Linux, use `sha256sum -c` and the `-unknown-linux-gnu` archive name.

</details>

<details>
<summary><strong>With Bun, or from source</strong></summary>

<br>

**With Bun:**

```sh
bun install -g github:alimohammed1624/termium
```

**From source:**

```sh
git clone https://github.com/alimohammed1624/termium && cd termium
bun install
bun src/main.ts                  # run it straight from source
bun run build                    # standalone binary: dist/termium
```

</details>

## Features

- **Detachable sessions**, like tmux: the browser runs in a background
  session; detach with `Ctrl+B d` (the [leader](#tmux-and-herdr), then
  `d`) and attach again from any terminal, at
  any size, with every page as you left it.
- **Works inside tmux and herdr** (see [tmux and herdr](#tmux-and-herdr)).
- **Agents can drive it while you watch** (see [Agents](#agents)):
  `termium ctl` gives scripts and coding agents (Claude Code, Codex...)
  snapshots, clicks, typing and screenshots without a terminal, and every
  session has a DevTools endpoint for Puppeteer, Playwright and
  chrome-devtools-mcp. `termium --skill` prints a skill that teaches them.
- **Spaces, tabs and split panes**, arranged like
  [herdr](https://herdr.dev): spaces (think browser windows) in a sidebar,
  tabs along the top, and any tab split into panes, each a live page.
- **Real input.** Pixel-precise mouse (click, double click, drag, hover,
  wheel), full keyboard via the kitty keyboard protocol (key up and down,
  modifiers, shortcuts inside web apps), bracketed paste.
- **Address bar** with search (DuckDuckGo by default), back, forward,
  reload; JavaScript `alert`, `confirm` and `prompt` dialogs; popups and
  `target=_blank` links open as tabs; downloads go to your download
  directory; file inputs ask for a path; `<select>` dropdowns open as an
  in-page menu (headless Chromium never paints native ones).
- **Looks like regular Chrome** to sites (no `HeadlessChrome` user agent or
  `navigator.webdriver`), so they don't serve bot checks.
- **Copy** the page selection to your clipboard with Ctrl+C (OSC 52).
- **Zoom** with Alt+= / Alt+- / Alt+0; the page scale follows your terminal
  font size by default.
- A persistent profile (logins survive restarts), or `--incognito`.

## Gallery

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/browse.png" width="100%" alt="Browsing Wikipedia">
      <p align="center"><sub>Browsing</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/spaces.png" width="100%" alt="A second space with two tabs">
      <p align="center"><sub>Spaces in the sidebar, tabs on top</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/tmux-split.png" width="100%" alt="termium in a tmux split">
      <p align="center"><sub>In a tmux split</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/tmux-reattach.png" width="100%" alt="Re-attached in another tmux window">
      <p align="center"><sub>Detached, then attached from another tmux window</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/help.png" width="100%" alt="Key reference">
      <p align="center"><sub><code>Ctrl+B ?</code> shows every key</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/split.png" width="100%" alt="Split view">
      <p align="center"><sub>Two panes in one tab</sub></p>
    </td>
  </tr>
</table>

## Usage

```sh
termium                         # opens with the address bar focused
termium news.ycombinator.com    # or start on a page
termium --incognito             # throwaway profile, deleted when the session ends
termium --ssh me@devbox         # drawn here, browsing from devbox: localhost:3000 is its dev server
termium --help
```

| Option | Meaning |
| --- | --- |
| `--browser <path>` | default: Helium on `PATH`, or `$TERMIUM_BROWSER` |
| `--profile <dir>` | default `~/.local/share/termium/profile`, or `.../profiles/NAME` for a session started with `-s NAME` |
| `--incognito` | throwaway profile, deleted when the session ends |
| `--scale <n>` | device pixels per CSS pixel |
| `--search <url-with-%s>` | search URL (or `$TERMIUM_SEARCH`) |
| `--ssh <[user@]host>` | send the browser's traffic through that host ([SSH mode](#ssh-mode)) |

They apply when a session starts. `--leader <key>` (or `$TERMIUM_LEADER`)
sets [the leader key](#tmux-and-herdr) for this terminal. `--no-update-check` turns off the
[update check](#updates). `--chromeless` turns on chromeless mode (see
below), in a new session or one that's running.

The chrome (sidebar, tabs, address bar, dialogs and `<select>` menus)
takes its colors from the terminal it's attached to, so it's light in a
light terminal theme. `--theme catppuccin` (Mocha) or `--theme
catppuccin-latte` (or `$TERMIUM_THEME`) picks a fixed look instead; each
terminal that attaches picks its own. A terminal that doesn't report its
colors gets Catppuccin Mocha.

### SSH mode

`termium --ssh [user@]host` draws pages locally but sends every request
the browser makes through `host`: the session runs `ssh -N -D` (a SOCKS
proxy on a free loopback port) and starts the browser with that proxy,
loopback addresses included. So `localhost:3000` opens the remote's dev
server, names resolve on the remote, and no frames go over SSH.

- The login must work without a prompt (a key, or ssh-agent) and the host
  key must be known: run a plain `ssh host` once first. Your
  `~/.ssh/config` applies (`Host` aliases, ports, jump hosts).
- The address bar shows `⇄ host`; `termium ls` shows `via ssh host`.
  Restarting the session (after an update) keeps it. In chromeless mode the
  Ctrl+L box shows the tag, and the address bar comes back while the tunnel
  is down.
- If the tunnel drops, pages fail at once with a proxy error rather
  than hang, the tag turns red, and termium says so and reconnects.
- Only the browser goes through the tunnel. Downloads are saved here,
  `file://` pages are this machine's, and termium's own
  [update check](#updates) asks GitHub from here.
- The session keeps its own profile: start it under its own name
  (`termium -s devbox --ssh devbox`) to keep remote logins apart.

### Sessions

termium runs the browser in a background session, so it survives the
terminal it was started from:

```sh
termium                  # attach to the session "default", starting it if needed
termium example.com      # ...and open a page (in a new tab if it's running)
termium -s work          # another session, with its own browser and profile
termium -s temp --incognito   # ...or with a throwaway profile
termium attach [name]    # attach to a running session
termium ls               # list sessions (attached or detached, pages, profile)
termium kill [name]      # end a session and its browser
```

<details>
<summary><strong>Detaching, takeover and session details</strong></summary>

<br>

- `Ctrl+B d` (the [leader](#tmux-and-herdr), then `d`) detaches: the terminal gets its shell back, the browser and
  every page keep running. Attaching again, from
  this terminal or another of any size, redraws everything at the new
  size.
- `Ctrl+Q` ends the session, as before (it asks first if a page may have
  unsaved changes).
- One terminal at a time: attaching from a second terminal takes the
  session over, and the first is told it was detached (like
  `tmux attach -d`).
- Closing the terminal (or `kill`ing the `termium` in it) only detaches.
  If the session itself dies, an attached terminal gets its screen back
  with a message.
- `--browser`, `--profile`, `--incognito`, `--scale`, `--search` and
  `--ssh` apply when a session starts; given to a running one they're an error
  (start another with `-s NAME`).
- Sessions listen on a Unix socket in `$XDG_RUNTIME_DIR/termium/` (else
  `termium-<uid>` in the temp dir), readable only by you. A socket left
  by a session that was killed outright is removed by `termium ls`,
  `termium kill` or the next start.

</details>

### tmux and herdr

**tmux** (3.3 or later) passes termium's pictures on only if you allow it,
in `~/.tmux.conf`:

```
set -g allow-passthrough on
```

termium says so if it's off.

**herdr** needs no setup: it draws termium's pictures itself. (The first
time herdr runs it shows an introduction that takes the keyboard until you
dismiss it: Enter, then Esc.)

**The leader key.** termium's key commands start with `Ctrl+B`. tmux and
herdr use `Ctrl+B` as their prefix too, so inside them (when their prefix
is `Ctrl+B`: tmux's `prefix`/`prefix2`, herdr's `keys.prefix`) termium
uses `Ctrl+Space` instead (`Ctrl+A` if that's taken too), and `Ctrl+B`
stays the multiplexer's. The sidebar's hint (`^Space ? for keys`) and the
key help show the leader in use. `--leader ctrl-a` (or
`TERMIUM_LEADER=ctrl-a`) picks one yourself and always wins; it's the
terminal's, so each terminal attached to a session has its own, and a
restart keeps it.

<details>
<summary><strong>More on tmux</strong></summary>

<br>

The terminal running tmux must support the
kitty graphics protocol (Ghostty, kitty, WezTerm). Inside tmux, pages are
drawn with unicode placeholders, so they stay in their pane through splits,
zoom and redraws, and pictures are handed to the terminal as temporary
files (in `/dev/shm`) when it runs on the same machine. `allow-passthrough
all` also keeps pictures current while the pane is in a hidden window;
with `on`, a page that changed while hidden shows its old picture until it
changes again. Ctrl+C copies to the terminal's clipboard through tmux too,
whatever tmux's `set-clipboard` says.

</details>

### Agents

An agent (Claude Code, Codex, a script) can drive a session while you
watch it in your terminal, a tmux or herdr pane say: everything it does
shows as it happens (and is named in the status line as `agent: ...`,
never with what it typed: a password stays unshown), and it never takes
over your terminal or keyboard. While you're busy (editing the address
bar, answering a prompt, reading help, or typing), an agent waits before
switching tabs or acting on the tab you're on, and a new tab it opens
stays in the background. Agents' acting commands run one at a time.

```sh
termium start -s agent [url]   # start a session without a terminal (returns once it's up)
termium attach agent           # watch it (in a pane of your own)
termium ctl -s agent open https://example.com --new-tab
termium ctl -s agent snapshot  # accessibility tree, elements with ids like [3:142@2]
termium ctl -s agent click 3:142@2
termium ctl -s agent type 3:57@2 "hello" --submit
termium ctl -s agent wait text "Thanks"
termium ctl -s agent text      # the page's text; also: shot, eval, key, scroll, tabs...
termium devtools agent         # http://127.0.0.1:PORT for Puppeteer, Playwright, MCP
termium --skill                # a SKILL.md that teaches an agent all this
```

> [!WARNING]
> The DevTools endpoint has no authentication: while a session runs, any program
> on this machine that can reach `127.0.0.1` (another user's included) can
> drive its browser and read its pages and cookies. Use a separate
> session (`-s NAME`, its own profile) or `--incognito` for anything an
> agent does if that matters to you.

<details>
<summary><strong><code>termium ctl</code>, <code>termium start</code>, the DevTools endpoint and <code>--skill</code></strong></summary>

<br>

- **`termium ctl`** speaks to the session over its socket (no terminal
  needed) and acts through the session's own DevTools connection:
  `tabs`, `open`, `select`, `close`, `snapshot`, `text`, `click`, `type`,
  `key`, `scroll`, `shot`, `eval`, `wait`, `dialog` (`termium ctl --help`).
  Tabs are numbered (one per pane); element ids are `TAB:NODE@DOC`, good
  while the element exists in that document (a new document makes them
  stale). `--json` for machine-readable output; exit status 0 done, 1
  failed, 2 usage, 3 no such session, 4 timed out, 5 partly done.
- **`termium start`** starts a session in the background with no
  terminal (pages opened then are 1280x800 CSS pixels, at `--scale` device
  pixels each, 1 by default; a terminal that attaches sizes them to its
  panes, and they keep that size when it detaches). On a
  running session it says so (opening its URL there) and exits 0; two at
  once start one session, with both URLs.
- **The DevTools endpoint.** Every session's browser listens for DevTools
  clients on `127.0.0.1` (a free port, new each start; `termium devtools
  [NAME] [--json]` prints it), besides termium's own private pipe:
  `npx chrome-devtools-mcp --browser-url=http://127.0.0.1:PORT`,
  Playwright's `chromium.connectOverCDP(url)`, Puppeteer's
  `puppeteer.connect({browserURL: url, defaultViewport: null})` (finish
  with `disconnect()`: `close()` quits the session's browser). Tabs they
  open show in termium's current space and tabs they close go away. A
  viewport they set (Puppeteer's default 800x600, `setViewport`) holds
  while they're connected (termium shows the page stretched to the pane,
  says so once, and maps the mouse to match) and termium's own comes back
  when they disconnect.
- `termium --skill` prints a `SKILL.md` (with `name` and `description`
  frontmatter) covering all of this for an agent: save it as
  `~/.claude/skills/termium/SKILL.md` for Claude Code, or point any agent
  at it.

</details>

### Keys

Browser keys work directly; layout keys follow the leader, `Ctrl+B`
(`Ctrl+Space` inside tmux or herdr; see [the leader key](#tmux-and-herdr)).

| Key | Action |
| --- | --- |
| Ctrl+L, F6, Alt+D | address bar and command palette (Enter goes, Esc cancels) |
| Ctrl+T / Ctrl+W | new tab / close pane |
| Alt+← / Alt+→, mouse back/forward | back / forward (the mouse: in the pane under the pointer) |
| Ctrl+R, F5 (Ctrl+Shift+R hard) | reload |
| Alt+= / Alt+- / Alt+0 | zoom in / out / reset |
| Ctrl+C | copy the selection to the clipboard |
| Ctrl+F (or `Ctrl+B f`) | find in page: Enter / Shift+Enter for the next / previous match, Esc closes; the scrollbar marks every match (click one to go there) |
| Ctrl+Q | quit (works everywhere, even mid-prompt) |

| The leader (Ctrl+B), then | Action |
| --- | --- |
| `c`, `n` / `p`, `1`-`9`, `X` | new / next / previous / go to / close tab |
| `v` / `-` | split right / down |
| `h` `j` `k` `l` (or arrows) | focus the pane in that direction |
| `z` | zoom the focused pane |
| `r` | resize mode: `h` `j` `k` `l` (Shift for bigger steps), Esc ends |
| `x` | close pane |
| `w` | pick a space: `j` / `k`, Enter, `1`-`9`, Esc |
| `N` / `W` / `D` | new / rename / close space |
| `b` | show or hide the sidebar |
| `f` | find in page (also Ctrl+F, unless the page takes it) |
| `F` | chromeless: hide the tab bar, address bar and sidebar |
| the leader again | send it to the page |
| `d` | detach (the session keeps running; `termium attach` resumes) |
| `U` | update termium, or restart the session into an installed update |
| `q` / `?` | quit / show keys |

Ctrl+L opens a box over the page with the address selected: type an
address or a search, or a few letters of an action (split, new space,
zoom, sidebar…), a tab or a page seen earlier in the session. Every action
shows its shortcut. ↑/↓ (or Ctrl+P/N, the wheel) pick a row, Enter or a
click runs it; the first row (go to or search for what's typed) is picked
until you move, so Enter always goes. Start with `>` to list only actions
and tabs.

Chromeless mode (`Ctrl+B F`, the palette's "Toggle chromeless",
`termium --chromeless` or `termium ctl chromeless on|off|toggle`) gives the
page every row and column of the terminal (no scrollbar either). Ctrl+L still opens the box above;
`Ctrl+B n` / `p` / `1`-`9` switch tabs. A line over the top shows briefly
for a toast, a tab switch, a page loading, a question or the `Ctrl+B`
prefix. The session keeps the setting across restarts and updates.

While the address bar is open, Ctrl+T, Ctrl+R, Alt+←/→, zoom and the
leader still work, and Ctrl+W closes the focused pane (the tab too
if that was its only pane); its own editing keys are Ctrl+A/E (start/end),
Ctrl+U/K (delete to start/end), Ctrl+Backspace (delete word) and
Ctrl+←/→ (move by word).

The mouse works on everything: click tabs (middle click or `×` closes),
spaces, the back, forward and reload buttons, the address, pane titles and
the answers of dialogs and the find bar, and drag the divider between panes. The `≡` button at
the end of the address line lists every action with its keys; right-click a
tab, a space, a pane title or the page for a menu (a page with its own menu
shows that instead). Right-click ← or → for the earlier or later pages of
the focused pane, and click one to jump straight there. Drag tabs and spaces
to reorder them; the wheel scrolls the tab bar.

Point at `⊞` in a pane title for arrows that split the pane on that side (a
click on `⊞` lists the same as a menu). Point at a divider for a `=` button
that makes its panes equal; double-click a divider to put it back half way.

Each pane's last column is a scrollbar: drag its thumb to scroll the page,
or click above or below the thumb to scroll by a page. It replaces the
browser's own scrollbar of the page (scroll boxes inside the page keep
theirs), the sideways one included: Shift+wheel and the arrow keys still
scroll a wide page. `TERMIUM_NATIVE_SCROLLBAR=1` keeps the browser's as well.

### Updates

```sh
termium check-update     # is there a newer release? (one line)
termium update           # update to it (a release binary only)
```

When a terminal attaches, the session checks GitHub for a newer release in
the background; a newer one shows as `↑ vX.Y.Z` at the right end of the
tab bar, and `Ctrl+B U` offers to update. `--no-update-check`, `TERMIUM_NO_UPDATE_CHECK=1` or a
set `CI` variable turn it off. The full behaviour (what is requested, the
cache, self-update, restarting a session into a new version, exit codes) is
in **[docs/updates.md](docs/updates.md)**.

### Good to know

<details>
<summary><strong>First page load, profiles, logs, downloads and known limits</strong></summary>

<br>

- Helium holds network requests for a few seconds after it starts while its
  built-in content blocker loads, so the very first page can take a moment,
  and Helium may reload a page that loaded before the blocker was ready
  (anything typed into it in those first seconds is lost).
- Only one session can use a profile at a time. Each named session
  (`termium -s NAME`) has its own, `~/.local/share/termium/profiles/NAME`
  (the default session keeps `~/.local/share/termium/profile`); `--profile`
  or `--incognito` choose another. Plain `termium` again just attaches to
  the session that's running. If a session was killed
  outright (`kill -9`), the next start stops the browser it left behind.
- Logs: `~/.local/state/termium/termium.log` (set `TERMIUM_DEBUG=1` to log
  DevTools traffic) and `browser.log` next to it.
- Downloads go to `$TERMIUM_DOWNLOAD_DIR`, else your XDG download directory
  (`xdg-user-dir DOWNLOAD`), else `~/Downloads`, and never replace an
  existing file (`name (1).ext`).
- Closing a pane lets the page ask "Leave this page?" first, as a browser
  would. Closing a tab of several panes, or a space, asks once if any page
  in it may have unsaved changes, and closes all or nothing.
- Browser shortcuts that would act on the hidden browser (Ctrl+Shift+W,
  Ctrl+N, …) are not passed on; ones pages use themselves (Ctrl+S, Ctrl+K,
  Ctrl+F, …) reach the page.
- Known limits of headless Chromium: background tabs still count as
  visible, WebGL runs on the SwiftShader software renderer,
  `window.outerWidth`/`outerHeight` report the headless window's size
  rather than the page's, and zoom applies to all pages rather than per
  site.
- Pasting gives clipboard access to the page you paste into, for that
  paste only, and empties the browser's clipboard afterwards, so no other
  site can read it.
- A page that crashed or hung (Helium blocks some `chrome://` pages that
  way) is replaced by a fresh one on the next reload or address; a page
  that is only busy is left alone.
- A dialog from a page you're not looking at waits (its tab shows `!`)
  instead of taking focus.
- Ctrl+Q asks first if a page may have unsaved changes or a download is
  running; press it again to quit anyway. (It goes by whether a page has
  an unsaved-changes handler, so some sites ask even with nothing unsaved.)
- Nothing is copied out of password fields.
- Not supported yet: HTTP authentication prompts, date and colour pickers,
  and copying from a page's own "copy" buttons to your clipboard (select
  the text and press Ctrl+C instead).
- The page is a bitmap, so termium needs a graphics-capable terminal. It
  checks on startup and says so if yours is not.

</details>

## How it works

<details>
<summary><strong>Client, session server and the DevTools protocol</strong></summary>

<br>

`termium` is a thin client: it sets up the terminal, works out what it
supports, parses its input and draws what it is sent. The session server
it attaches to (started on demand, in the background) owns everything
else; the two speak a small framed protocol over the session's Unix
socket, and the client acknowledges each frame once its terminal has
taken it, so the browser still produces frames only as fast as the
terminal shows them. While no terminal is attached nothing is drawn and
the screencasts stop.

The server starts Helium with `--headless=new` and speaks the DevTools
protocol over a private pipe (`--remote-debugging-pipe`), auto-attaching
to every page, cross-site iframe and worker; a page another DevTools
client opens on the session's loopback endpoint (`--remote-debugging-port=0`,
see [Agents](#agents)) is attached the same way and becomes a tab. Each visible pane gets a
viewport matching its size in device pixels (cell size × cells) and a PNG
screencast; frames are sent to the terminal as kitty graphics images,
placed and scaled to the pane's cells, and acknowledged only once the
terminal has taken them, so the frame rate adapts to the terminal. Input
arrives through the kitty keyboard protocol and SGR-pixel mouse reports and
goes back as `Input.dispatchKeyEvent` / `Input.dispatchMouseEvent`.

</details>

## Development

```sh
bun install
bun src/main.ts       # run from source
bun run typecheck     # tsc --noEmit
bun test              # tests in tests/
bun run build         # dist/termium for this machine
```

End-to-end tests, CI, screenshots, the optional local tooling and the
release process are in **[docs/development.md](docs/development.md)**.

---

Release history: [CHANGELOG.md](CHANGELOG.md). License: MIT, see
[LICENSE](LICENSE).
