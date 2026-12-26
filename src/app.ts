// termium's core: spaces (windows) -> tabs -> split panes, each pane showing
// one headless browser page rendered with the kitty graphics protocol.

import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { randomInt } from "node:crypto";
import { basename, dirname, extname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import type { CDP } from "./cdp";
import type { InputEvent, KeyEvent, MouseEvent, Mods } from "./input";
import {
  computeLayout,
  enclosingSplit,
  equalize,
  inRect,
  leaf,
  leaves,
  neighbor,
  removeLeaf,
  replaceLeaf,
  rowOf,
  sideDir,
  splitLeaf,
  splitPreview,
  type Dir,
  type Node,
  type PaneGeom,
  type Rect,
  type SepGeom,
  type Side,
  type Split,
} from "./layout";
import {
  PLACEHOLDER_IDS,
  PLACEHOLDER_MAX,
  SYNC_END,
  SYNC_START,
  deleteImage,
  drawImage,
  drawImagePieces,
  out,
  placeholderCells,
  placeholderImageId,
  placeholderSpan,
  BELOW_CELLS,
  hideImage,
  placeImage,
  setClipboard,
  transmitVirtual,
} from "./terminal";
import { Hover, type Zone } from "./hover";
import { decodePng, encodeRegion, pngHeight, type Raster } from "./png";
import { changedTiles, opaque, pngSize, tileCells, tileCount } from "./dirty";
import { Favicons, IconLayer, siteColour } from "./favicon";
import { TabAudio, type AudioState } from "./audio";
import { Picker, pickedLine, pickedText, plain, type Picked } from "./pick";
import { SELECT_POPUP, selectPopupColors } from "./select-popup";
import { HIDE_PAGE_SCROLLBAR, barCells, markRow, offsetFor, scrollScript, thumb, topFor, type ScrollMetrics } from "./scrollbar";
import { CLEAR_FIND, findCount, findScript, type FindMode, type FindResult } from "./find";
import { HINT_CHARS, PageHints, hintFontPx, hintLabels } from "./hints";
import { CONTEXT_PROBE, ClickAreas, Menu, around, type MenuEntry, type MenuItem, type MenuStyle } from "./menu";
import { CATPPUCCIN_MOCHA, contrast, isLight, mix, resolvePalette, type Palette, type TermColors } from "./theme";
import { DEFAULT_LEADER, leaderLabel as labelOf } from "./leader";
import { LINE_MS, STILL_MS, bar, finished, holdsStop, parsed, started, underline, type Load } from "./progress";
import { actionItem, paletteRows, type PaletteAction, type PaletteItem } from "./palette";
import { CLOSED_MAX, countLeaves, baseOf, isBlank, keepAround, moveTo, posAt, withKept, type ClosedTab, type HistoryEntry, type KeptHistory, type NavHistory } from "./reopen";
import { AGAIN_MS, HOVER_MS, TOAST_MAX, dropToast, layoutToasts, pause, remaining, resume, sameBox, timerBar, type Toast, type ToastAction, type ToastBox } from "./toast";
import { DEFAULT_SEARCH, LineEdit, distinctTitles, fade, fadeFit, fit, splitPaths, toUrl, truncate, width } from "./text";
import type { SavedLayout, SavedNode } from "./session";
import { UPGRADE_CMD, displayVersion, isNewer, parseVersion, stepLabel, type Step } from "./update";

// ---------------------------------------------------------------- model

export interface Page {
  /** A short number for the page, unique in the session (what `termium ctl` calls a tab). */
  num: number;
  /** Bumped on every new document in the page (or its frames): see agentIds. */
  docGen?: number;
  /** Element ids `termium ctl snapshot` handed out for the document of generation `gen`. */
  agentIds?: { gen: number; nodes: Set<number> };
  /** The labels `termium ctl hints` handed out for the document of generation `gen`: their elements, and where they were clicked. */
  agentHints?: { gen: number; labels: Map<string, { node: number; x: number; y: number }> };
  /** The isolated world link hints run in (see PageHints). */
  hintWorld?: number | null;
  /** A size check waiting for the once-a-second limit (see trailingSizeCheck). */
  sizeRecheck?: ReturnType<typeof setTimeout>;
  /** Reopened: what it had behind and ahead of it, loaded only when gone to (see pageHistory). */
  kept?: KeptHistory;
  /** The kept entry it's being taken to, and what `kept` is once it's there. */
  keptNext?: { entry: HistoryEntry; kept: KeptHistory };
  /** Steps through `kept`, one at a time (see inTurn). */
  keptSteps?: Promise<unknown>;
  /** The fresh page now in its place, once it crashed or hung (see recover). */
  replacedBy?: Page;
  /** That fresh page while it's on its way (its `placement.url` is where it will go). */
  recovering?: { placement: { url?: string }; placed: Promise<Page | null> };
  /** An agent is closing it (see agentClose): "refused" once the page said it has unsaved changes. */
  agentClosing?: "yes" | "force" | "refused";
  /** Agents' commands acting on it now, and when its agent-driven mark ends after them: see agentDriving. */
  agentActs?: number;
  agentUntil?: number;
  /** Its browser context (another DevTools client's newContext() makes others). */
  contextId?: string;
  targetId: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  /** Its loading bar (see progress.ts): kept after the load ends while the bar fills and fades. */
  load?: Load;
  /** Its main frame is loading, as the browser says (`loading` is also set from asking for an address until that starts). */
  frameLoading?: boolean;
  /** The newest navigation asked for (its navSeq: see navigate). */
  navAsked?: number;
  /** Chromeless: this load's bar was put away (by a click, or it took too long: LINE_MS). */
  barAway?: boolean;
  crashed: boolean;
  /** A pending JavaScript dialog, and the session (page or iframe) to answer it on. */
  dialog: { type: string; message: string; defaultPrompt: string; sessionId: string; edit?: LineEdit } | null;
  /** Set while termium is closing the page (beforeunload may still keep it). */
  closing: boolean;
  /** A file input waiting for a path (shown when the page is focused). */
  fileChooser: { sessionId: string; backendNodeId: number; multiple: boolean } | null;

  /** Viewport the page should have, in CSS px (mouse mapping uses it). */
  css: { w: number; h: number; dsf: number } | null;
  /** Screencast size the page should have, in device px (null: hidden). */
  casting: { w: number; h: number } | null;
  /** The last (low-resolution) screencast frame, at HiDPI where frames only signal changes. */
  lastCast?: string;
  /** One more capture once changes stop (see captureSharp). */
  lastLook?: ReturnType<typeof setTimeout>;
  /** What the browser has actually been given and confirmed. */
  appliedCss: { w: number; h: number; dsf: number } | null;
  appliedCast: { w: number; h: number } | null;
  /** The viewport/screencast target already queued, to skip duplicates. */
  queuedKey: string | null;
  /** Viewport changes, screencast restarts and screenshots run one at a time. */
  ops: Promise<void>;
  lastFrame: string | null;
  frameSeq: number;
  navSeq: number;
  /** When a Page.navigate was sent that hasn't answered yet (0 if none). */
  navStarted: number;
  /** When title/URL were last fetched. */
  infoAt: number;
  /** Image ids of its picture on screen (several when a wide pane is tiled). */
  imageIds: number[];
  /** Placeholder ids (256-colour indexes) it holds, one per tile, with unicode placeholders (tmux). */
  phIds: number[];
  /** Where its image currently sits, so a stale placement can be redrawn. */
  placed: Rect | null;
  /**
   * What its pane shows (direct placement only): the frame's pixels, the
   * full frame's image id, and the patch over each changed tile (tile
   * index -> image id). Only valid while that full frame is imageIds[0].
   */
  shown?: { raster: Raster; base: number; patches: Map<number, number> };
  /** Its changes last cost about a full frame (a video playing, scrolling): frames painted since. */
  costly?: { frames: number };
  /** The height in pixels of the picture placed, and the part of it shown when that's not all of it (see paint). */
  placedHeight: number;
  placedPart?: { w: number; h: number };
  /** Restart the screencast even if its size is unchanged (a terminal attached). */
  restartCast?: boolean;
  /** When its viewport or screencast last changed: frames of another size just after are stale. */
  viewportAt?: number;
  /** Since its viewport or screencast last changed, no frame of the right shape has come yet (see onFrame). */
  awaitingShape?: boolean;
  /** Screencast starts that failed in a row (retried a while). */
  castRetries?: number;
  /** When termium last put its viewport back after another DevTools client changed it. */
  reassertedAt?: number;
  /** A navigation of its main frame has started and not yet committed (its old document still answers). */
  navigating?: boolean;
  /** A size check after a resize, pending (see sizeChanged). */
  sizeCheck?: ReturnType<typeof setTimeout>;
  /**
   * The page's size in CSS px while another DevTools client holds it at
   * one of its own (see holdsForeignSize): frames are drawn stretched to
   * the pane, and the mouse is mapped to match.
   */
  actual?: { w: number; h: number };
  /** Checks, while `actual` is set, whether that client has let go. */
  foreignTimer?: ReturnType<typeof setInterval>;
  /** termium's viewport failed to take this many times in a row (a page busy loading can miss it). */
  foreignTries?: number;
  loadingTries?: number;
  foreignPolls?: number;
  /** Sound is coming out of it (the browser's own measure; see audio.ts). */
  audible?: boolean;
  /** Muted (the browser's tab mute: it stays until unmuted). */
  muted?: boolean;
  /** Being muted or unmuted: shown, and toggled from, before the browser has answered. */
  muting?: { muted: boolean };
  /** How far it's scrolled, for its scrollbar (see trackScroll). */
  scroll?: ScrollMetrics;
  /** Document positions (CSS px from the top) marked in its scrollbar. */
  scrollMarks?: number[];
  /** The selected one of those (the current find match). */
  scrollCurrent?: number;
  /** A scroll query is running ("again": run another after it). */
  scrollQuery?: "busy" | "again";
  /** What its scrollbar shows now, to skip redrawing the same. */
  barDrawn?: string;
}

/** A page as `termium ctl tabs` lists it. */
export interface AgentTab {
  id: number;
  targetId: string;
  url: string;
  title: string;
  /** The page the attached terminal is focused on (input goes there). */
  active: boolean;
  /** Shown on screen now (in the current tab of the current space, with a terminal attached). */
  visible: boolean;
  space: number;
  spaceName: string;
  tab: number;
  pane: number;
  loading: boolean;
  dialog: { type: string; message: string } | null;
  /** Playing sound (muted or not). */
  audible: boolean;
  muted: boolean;
}

interface Tab {
  id: number;
  /** Its order in its space: tabs are in increasing `pos` (a closed tab keeps its own, to go back between the same ones). */
  pos: number;
  root: Node<Page>;
  focused: Page;
  zoomed: boolean;
}

interface Space {
  id: number;
  /** Its order among the spaces (as Tab.pos). */
  pos: number;
  name: string;
  tabs: Tab[];
  active: number;
  /** Tabs most recently shown first: closing the current tab returns to the previous one. */
  recent: Tab[];
}

/** A closed tab or space that can be reopened (see reopen). */
type Closed =
  | { kind: "tab"; title: string; space: Space; tab: ClosedTab; toast?: number }
  | { kind: "space"; title: string; space: Space; active: number; tabs: ClosedTab[]; toast?: number }
  /** Several tabs closed at once ("Close other tabs"). */
  | { kind: "tabs"; title: string; space: Space; tabs: ClosedTab[]; toast?: number };

type Placement =
  | { kind: "tab"; space: Space; index: number; editUrl: boolean; url?: string; background?: boolean; agent?: boolean; reopened?: boolean }
  | { kind: "split"; tab: Tab; next: Page; dir: Dir; before?: boolean; editUrl: boolean; url?: string; keepFocus?: boolean }
  | { kind: "replace"; old: Page; url?: string };

type Prompt =
  | UrlPrompt
  | { kind: "file"; edit: LineEdit; page: Page; sessionId: string; backendNodeId: number; multiple: boolean }
  | { kind: "rename"; edit: LineEdit; space: Space }
  | { kind: "dialog"; edit: LineEdit; page: Page }
  /**
   * Find in page: `query` is the text last searched for, `result` its latest
   * answer. One search runs at a time (`busy`); of those asked for meanwhile
   * only the last is run (`next`). `target` is the match asked for while its
   * answer is on its way, `steps` the Enters (+1) and Shift+Enters (-1)
   * pressed before a new search answered, `scrolledAt` when find last scrolled.
   */
  | {
      kind: "find"; edit: LineEdit; page: Page; query: string; result?: FindResult; target?: number; steps?: number;
      busy?: boolean; next?: { mode: FindMode; index: number }; scrolledAt?: number;
    }
  | { kind: "confirm"; tag: "quit" | "close" | "restart"; edit: LineEdit; message: string; onYes: () => void };

// The popup address bar and command palette (see paletteOverlay): `sel` is
// the highlighted row (-1: none) and `picked` its entry's id, chosen for the
// text in `selFor`; `first` the first row shown.
type UrlPrompt = { kind: "url"; edit: LineEdit; page: Page; sel: number; picked: string | null; selFor: string | null; first: number };

type Mode = "normal" | "prefix" | "resize" | "spaces" | "help" | "update" | "pick" | "hints";

/**
 * The update box: the offer (update now, later, skip), the update's
 * progress, then restart; or why it failed and how to update by hand.
 * "installed": a newer termium is on disk (updated from the shell) while
 * this session still runs the old one.
 */
interface UpdateBox {
  tag: string;
  state: "offer" | "working" | "done" | "failed" | "installed";
  step?: Step;
  error?: string;
  /** The binary an update replaced. */
  path?: string;
}

/** What the session server does for the update box. */
export interface UpdateHooks {
  /** Why `u` can't update this termium (run from source, folder not writable…), or null. */
  blocker(): string | null;
  /** Download, verify and install release `tag` (reported back through updateStep/updateDone). */
  start(tag: string): void;
  /** Never offer `tag` again: resolves to whether that was saved (for later sessions too). */
  skip(tag: string): Promise<boolean>;
  /** Restart the session into the termium on disk, reopening its spaces and tabs (`confirmed`: the person said yes to unsaved changes). */
  restart(confirmed: boolean): void;
}


export interface AppOptions {
  scale: number | null; // explicit device scale factor
  search: string;
  downloadDir: string;
  /** Where downloads land (under generated names) before being moved to downloadDir. */
  downloadStaging: string;
  /** Where termium's tab audio extension is written (no audio indicator or muting without it). */
  audioExtension?: string;
  quit: () => void;
  /** Detaches the terminal; the session keeps running. */
  detach: () => void;
  log: (msg: string) => void;
  /** The version this session runs. */
  version: string;
  update?: UpdateHooks;
  /** The session's name (for the `termium ctl -s NAME` a picked element's description gives). */
  session?: string;
}

// ---------------------------------------------------------------- style

/**
 * The chrome's colors (src/theme.ts): set from the attached terminal's
 * palette, or the theme it asked for, on every attach.
 */
let C: Palette = CATPPUCCIN_MOCHA;
const rgb = (hex: string) => `${parseInt(hex.slice(0, 2), 16)};${parseInt(hex.slice(2, 4), 16)};${parseInt(hex.slice(4, 6), 16)}`;
const fg = (hex: string) => `\x1b[38;2;${rgb(hex)}m`;
const bg = (hex: string) => `\x1b[48;2;${rgb(hex)}m`;
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";
/** The split arrows in a pane header, in order. */
const SIDES: [Side, string][] = [["left", "←"], ["up", "↑"], ["down", "↓"], ["right", "→"]];
/** Their width: " ← ↑ ↓ → ". */
const PAD_W = 1 + SIDES.length * 2;
/** Two presses this close together are a double-click (as on pages). */
const DOUBLE_CLICK_MS = 450;
type SepPress = { split: Split<any> | null; time: number; col: number; row: number; undo?: Map<Split<any>, number> };
const NO_SEP_PRESS: SepPress = { split: null, time: 0, col: 0, row: 0 };
/** How long a page stays marked as agent-driven after an agent's command on it ends. */
const AGENT_LINGER_MS = 3000;
/**
 * A page's flags before its title: "!" a dialog waits, "●" an agent drives
 * it, "◌" loading. `dot`: where the "●" is in them (-1: none).
 */
const pageFlags = (dialog: boolean, driven: boolean, loading: boolean): { flags: string; dot: number } => {
  const f = (dialog ? "!" : "") + (driven ? "●" : !dialog && loading ? "◌" : "");
  return { flags: f ? f + " " : "", dot: driven ? f.indexOf("●") : -1 };
};
/** `text` with the agent's "●" at `i` (if a cut left it there) in `dot`'s style, the rest after it in `ink` again. */
const withDot = (text: string, i: number, ink: string, dot: string) =>
  i >= 0 && text[i] === "●" ? text.slice(0, i) + dot + "●\x1b[22m" + ink + text.slice(i + 1) : text;
const at = (row: number, col: number) => `\x1b[${row};${col}H`;

/**
 * The sound of a tab's (or space's) pages: "playing" if sound comes out of
 * any of them, else "muted" if any is muted, else null. Its icon, and what
 * clicking it does: ♪ mutes, 🔇 unmutes.
 */
function audioOf(pages: Page[]): "playing" | "muted" | null {
  const muted = (p: Page) => (p.muting ? p.muting.muted : p.muted);
  return pages.some((p) => p.audible && !muted(p)) ? "playing" : pages.some(muted) ? "muted" : null;
}
function audioIcon(pages: Page[]): string {
  const a = audioOf(pages);
  return a === "playing" ? "♪" : a === "muted" ? "🔇" : "";
}

/** The attached terminal shows 24-bit color: cut-off titles and URLs fade out then, else they end in "…". */
let TRUECOLOR = false;
/** `s` (in `from` on `on`) cut to `n` columns, fading out or with an ellipsis; `pad` fills the rest with spaces. */
const clip = (s: string, n: number, from: string, on: string, pad = false) =>
  TRUECOLOR ? (pad ? fadeFit : fade)(s, n, from, on) : (pad ? fit : truncate)(s, n);
/** How a piece of text in a box is drawn. */
interface Ink {
  color: string;
  bold?: boolean;
}
const inked = (i: Ink) => fg(i.color) + (i.bold ? BOLD : "");

/** Shortcuts that open the address bar (also from the find bar, which stays up while you read). */
const ADDRESS_KEYS = new Set(["ctrl+l", "f6", "alt+d"]);
/** Shortcuts that still work while the address bar (or another text prompt) is open. */
const PROMPT_GLOBALS = new Set([
  "ctrl+t", "ctrl+shift+t", "ctrl+w", "ctrl+r", "f5", "shift+f5", "ctrl+shift+r", "alt+arrowleft", "alt+arrowright",
  "alt+=", "alt++", "alt+-", "alt+0",
]);
/**
 * Browser shortcuts a page never sees in Chrome (window/tab management).
 * Forwarded, the headless browser would act on them (Ctrl+Shift+W closes
 * every page), so they're dropped.
 */
const BROWSER_RESERVED = new Set([
  "ctrl+n", "ctrl+shift+n", "ctrl+shift+t", "ctrl+shift+w", "ctrl+tab", "ctrl+shift+tab", "alt+f4", "ctrl+shift+q",
]);
/**
 * Browser shortcuts pages may use themselves (Ctrl+S in an editor, Ctrl+K
 * palettes). They're delivered to the page as DOM events only, so the
 * page sees them but the browser's own action (save dialog, history,
 * devtools, zoom…) can't run behind termium's back.
 */
const BROWSER_SHORTCUTS = new Set([
  "ctrl+s", "ctrl+p", "ctrl+o", "ctrl+d", "ctrl+f", "ctrl+g", "ctrl+shift+g", "ctrl+h", "ctrl+j", "ctrl+u",
  "ctrl+k", "ctrl+e", "ctrl+=", "ctrl+-", "ctrl+0", "ctrl+shift+b", "ctrl+shift+o", "ctrl+shift+delete",
  "ctrl+shift+i", "ctrl+shift+j", "ctrl+shift+c", "ctrl+shift+m", "ctrl+pageup", "ctrl+pagedown",
  "ctrl+shift+pageup", "ctrl+shift+pagedown", "f3", "f7", "f12", "alt+home", "alt+f", "alt+e", "alt+shift+i",
  "alt+shift+p", "ctrl+1", "ctrl+2", "ctrl+3", "ctrl+4", "ctrl+5", "ctrl+6", "ctrl+7", "ctrl+8", "ctrl+9",
]);

/** The key behind a palette or menu action that wants one (only the leader's own action reads it, see leaderKey). */
const PALETTE_KEY: KeyEvent = {
  type: "key", key: "", code: "", vk: 0, text: "", event: "press", location: 0, legacy: false,
  mods: { shift: false, alt: false, ctrl: false, meta: false },
};
/** The key press the leader `combo` is ("ctrl+b", "ctrl+space"), to send it to a page. */
function leaderKey(combo: string): KeyEvent {
  const name = combo.replace(/^ctrl\+/, "");
  const letter = name.toUpperCase();
  const [key, code, vk] = name === "space" ? [" ", "Space", 32] : [name, `Key${letter}`, letter.charCodeAt(0)];
  return { ...PALETTE_KEY, key, code, vk, mods: { ...PALETTE_KEY.mods, ctrl: true } };
}
/** A plain letter key, for a click that does what that key does. */
const letterKey = (k: string): KeyEvent => ({ ...PALETTE_KEY, key: k, code: `Key${k.toUpperCase()}`, vk: k.toUpperCase().charCodeAt(0), text: k });

/** While a page is blocked on a JavaScript dialog, only these make sense. */
const DIALOG_GLOBALS = new Set(["ctrl+t", "alt+=", "alt++", "alt+-", "alt+0"]);

/** The viewport of a page opened while no terminal is attached (until one is), at --scale if given (see detachedViewport). */
const DETACHED_VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, screenWidth: 1920, screenHeight: 1080 };

/** How menus look, in the colors of now (see setPalette). */
const menuStyle = (): MenuStyle => ({
  panel: bg(C.surface) + fg(C.text),
  active: bg(C.accent) + fg(C.onAccent),
  key: fg(C.muted),
  disabled: fg(C.dim),
  separator: fg(C.dim),
  title: fg(C.accent) + BOLD,
});

/** A clickable answer to a prompt: its label, the key that gives it, and what that does. */
type Answer = [label: string, key: string, run: () => void];

const SIDEBAR_W = 22;
const TOP_ROWS = 2;
/** URL fragment that marks pages termium created; random so real URLs never match. */
const MARKER = `#termium-${crypto.randomUUID().slice(0, 8)}-`;

/** The key reference, for the leader shown as `leader` ("Ctrl+B", "Ctrl+Space"). */
const helpTable = (leader: string): [string, string][] => [
  ["Ctrl+L / F6 / Alt+D", "address & commands"],
  ["Ctrl+T", "new tab"],
  ["Ctrl+W", "close pane"],
  ["Alt+← / Alt+→", "back / forward"],
  ["Ctrl+R / F5", "reload"],
  ["Ctrl+Shift+T", "reopen closed tab or space"],
  ["Alt+= / Alt+- / Alt+0", "zoom in / out / reset"],
  ["Ctrl+C", "copy selection to clipboard"],
  ["Ctrl+F", "find in page (Enter / Shift+Enter, Esc)"],
  ["Ctrl+Q", "quit"],
  ["", ""],
  [`${leader} then…`, ""],
  ["c", "new tab"],
  ["n / p / 1-9", "next / previous / go to tab"],
  ["X", "close tab"],
  ["v / -", "split right / down"],
  ["h j k l", "focus pane left/down/up/right"],
  ["z", "zoom pane"],
  ["r", "resize mode (h j k l, Esc)"],
  ["x", "close pane"],
  ["w", "spaces (j/k, Enter, 1-9, Esc)"],
  ["N / W / D", "new / rename / close space"],
  ["u", "reopen closed tab or space"],
  ["b", "toggle sidebar"],
  ["o", "link hints (capital: new tab)"],
  ["m", "mute / unmute tab"],
  ["g", "pick an element for an agent (Esc cancels)"],
  ["f", "find in page"],
  ["F", "chromeless (hide tab & address bars)"],
  [leader, `send ${leader} to the page`],
  ["d", "detach (termium attach resumes)"],
  ["U", "update termium / restart into it"],
  ["q", "quit"],
  ["?", "this help"],
];

// ---------------------------------------------------------------- app

export class App {
  /** Screencast starts failed on purpose so far (TERMIUM_TEST_FAIL_CASTS, tests only). */
  static failedCasts = 0;
  spaces: Space[] = [];
  activeSpace = 0;
  pages = new Map<string, Page>(); // by sessionId
  private byTarget = new Map<string, Page>();

  cols = 80;
  rows = 24;
  cellW = 10;
  cellH = 20;
  pixelMouse = false;
  /** The attached terminal's working directory (relative paths typed there mean this). */
  cwd = process.cwd();
  /** Draw pages with unicode placeholders (inside tmux) rather than placing images at cells. */
  placeholders = false;
  /** The key that starts key commands, for the attached terminal (a combo, "ctrl+b"; see src/leader.ts). */
  leader = DEFAULT_LEADER;
  /** Whether a terminal is attached; detached, nothing is drawn and screencasts stop. */
  attached = false;
  private phInUse = new Set<number>();
  private phNext = 1;
  /** High byte of placeholder image ids, picked per terminal (see placeholderImageId). */
  private phHigh = 1;
  /** Placeholder colours are RGB (24-bit ids) rather than 256-colour indexes. */
  private phRgb = false;
  /** Random start of this terminal's RGB placeholder colours. */
  private phBase = 0;
  /** Placeholder indexes whose pictures still wait for their (deferred) delete. */
  private phReleasing: number[] = [];
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private repaintTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Pictures of pages that went off screen, deleted with the next
   * (synchronized) update rather than at once, so their panes never show
   * empty in between.
   */
  private staleImages: number[] = [];
  /** Inside fullRedraw: one synchronized update around everything it draws. */
  private redrawing = false;
  /** Site icons, and where they're placed in the tab bar and sidebar. */
  private favicons: Favicons;
  private icons = new IconLayer(() => {
    const id = this.nextImage++;
    if (this.nextImage > 0xfffffff0) this.nextImage = 1;
    return id;
  });

  private zoom = 1;
  sidebar = true;
  /** No tab bar, address bar or sidebar: the pages fill the terminal (Ctrl+B F). */
  chromeless = false;
  /** Chromeless: the address line shows over the top row for now (something to say, a question, a key prefix). */
  private strip = false;

  private mode: Mode = "normal";
  private prompt: Prompt | null = null;
  private spaceCursor = 0;
  /** Link hints on screen (mode "hints"): the page, its labels and what's been typed (see startHints). */
  private hintState: {
    page: Page;
    hints: PageHints;
    labels: string[];
    typed: string;
    /** Which of those letters were capitals (any: a link opens in a new tab). */
    capitals: boolean[];
    /** The labels are drawn; keys typed before then wait in `early`. */
    ready: boolean;
    early: KeyEvent[];
    /** The pane and pixel ratio they were drawn for. */
    shape: string;
  } | null = null;
  /** Toasts, oldest first (see src/toast.ts). */
  private toasts: Toast[] = [];
  private nextToast = 1;
  private toastTick: ReturnType<typeof setInterval> | null = null;
  /** Where toasts were last drawn (for clicks, and to clear them when they go). */
  private toastBoxes: ToastBox[] = [];
  private toastLast = "";
  /** The toast under the pointer: its timer waits. */
  private toastHover: Toast | null = null;
  /** The pointer's cell, to tell which toast is under it when they move, and when it last moved. */
  private pointer: { col: number; row: number; at: number } | null = null;
  /** Where and when a press last dismissed a toast. */
  private toastClicked: { col: number; row: number; at: number } | null = null;
  /** A press on a toast: the rest of that click (moves, release) is the toast's too. */
  private toastPressed = false;
  /** Toasts can't be seen (a dialog's message, an overlay, a menu or a split preview over the pages): their timers wait. */
  private toastsHeld = false;
  /**
   * What the chromeless line over the top says in place of the hidden bars.
   * `nav`: only that a page is loading or loaded, or a hint (anything else
   * outranks it). `tab`: that this page's tab shows. `hint`: how to get the
   * bars, since then.
   */
  private said: { text: string; until: number; nav?: boolean; tab?: Page; hint?: number } | null = null;
  private saidTimer: ReturnType<typeof setTimeout> | null = null;

  private geom = new Map<Page, PaneGeom<Page>>();
  private seps: SepGeom<Page>[] = [];
  private tabHits: { start: number; end: number; index: number }[] = [];
  private newTabHit: { start: number; end: number } | null = null;
  private navHits: { back: [number, number]; fwd: [number, number]; reload: [number, number]; url: [number, number] } | null = null;
  private spaceHits: { row: number; index: number }[] = [];
  private newSpaceRow = -1;
  /** Clickable chrome under the pointer lights up, and flashes when clicked. */
  readonly hover = new Hover(
    (s) => {
      if (!this.started || this.closingAll || !this.attached) return false;
      // (A pane's title or divider can run under a toast: that goes on top again. So do site icons.)
      const draw = "\x1b[?25l" + s + this.icons.again(s) + this.toastSeq() + this.cursorSeq();
      // (tmux redraws the whole pane at the end of a synchronized update.)
      out(this.placeholders ? draw : this.sync(draw));
      return true;
    },
    () => ({
      // The text brightens too: dim labels would hardly read on the hover color.
      hover: bg(C.hover) + fg(C.text),
      press: bg(C.accent) + fg(C.onAccent),
    }),
  );
  /** Clickable chrome registered as it's drawn (buttons, the × on tabs and panes...). */
  private clicks = new ClickAreas();
  /** An open context menu or dropdown: it has the mouse and keyboard until it closes. */
  private menu: Menu | null = null;
  /** The tab shown when the menu opened. */
  private menuTab: Tab | undefined;
  /** The prompt under the menu when it opened. */
  private menuPrompt: Prompt | null = null;
  /** The tab under the pointer (it shows its ×), or -1. */
  private tabHover = -1;
  /** First tab shown when the tab bar was scrolled by hand (wheel, ‹ ›); null: keep the active tab in view. */
  private tabScroll: number | null = null;
  private tabRange = { first: 0, last: -1 };
  /** A tab or space being dragged to a new place (pressed on it, button still down). */
  private reorder: { kind: "tab"; tab: Tab } | { kind: "space"; space: Space } | null = null;

  /** Closed tabs and spaces, most recent last, for reopening. */
  private closed: Closed[] = [];
  /** Tabs whose only page the person is closing, as they were (kept once they're gone: the page may ask to stay). */
  private closingTabs = new Map<Tab, Closed>();

  private nextImage = 100;
  private nextTabId = 1;
  private nextSpaceId = 1;
  private nextMarker = 1;
  private nextPageNum = 1;
  private placements = new Map<string, Placement>(); // by marker
  /** Keys whose keydown went to a page, and which page, so the keyup follows it. */
  private pageKeysDown = new Map<string, { page: Page; ev: KeyEvent }>();
  /** iframe (out-of-process) and worker sessions, mapped to the page they belong to. */
  private frameOwner = new Map<string, Page>();
  /**
   * Document session -> its script giving <select> popups the chrome's
   * colors, the palette in it, and the queue its updates run in (one at a
   * time, so a replaced script is always removed).
   */
  private themeScripts = new Map<string, { id: string | null; palette: Palette | null; queue: Promise<void> }>();
  private downloads = new Map<string, string>(); // guid -> suggested file name
  private lastMiddlePress = 0;
  private mouseCapture: Page | null = null;
  private mouseButtons = 0;
  private lastClick = { time: 0, x: 0, y: 0, button: -1, count: 0 };
  /**
   * A divider being dragged: where it was pressed, whether the pointer left
   * that cell, whether that was its `=`, and whether it's a double-click's second press.
   * `zone`: the pane title pressed with it.
   */
  private drag: { sep: SepGeom<Page>; moved: boolean; at: { col: number; row: number; time: number }; travelled: boolean; equal: boolean; double: boolean; zone?: Zone; undo?: SepPress["undo"] } | null = null;
  /** Where the `=` of the divider pointed at is, from the last draw. */
  private equalHit: Rect | null = null;
  /** Where the last press was. */
  private clickedAt = { col: 0, row: 0 };
  /** The last split arrow clicked: a double-click's second press there does nothing (the panes moved under it). */
  private arrowPress: { col: number; row: number; time: number } | null = null;
  /**
   * The last click (press and release in one cell) on a divider: a second one there soon after resets it to
   * 50/50. `undo`: the sizes before that click, on `=`, made the row equal (only the divider is reset).
   */
  private sepPress: SepPress = NO_SEP_PRESS;
  /** The divider under the pointer: it shows a grip and an equalize button. */
  private sepHover: Split<Page> | null = null;
  /** The pane whose header shows the four split arrows (the pointer went to its ⊞), and the arrow pointed at. */
  private splitPad: { page: Page; side: Side | null } | null = null;
  /** Where the panes and dividers were at the last relayout. */
  private layoutKey = "";
  /** Each header's title area (left of its buttons), from the last draw: where a divider's grip can go. */
  private headerFree = new Map<Page, { row: number; col: number; cols: number; on: string; mark: string; focused: boolean }>();
  /** Where the ⊞ buttons and split arrows are, from the last draw. */
  private padHits: { page: Page; side: Side | null; row: number; col: number; cols: number }[] = [];
  /** The split being pointed at (an arrow or a menu item): its new divider is drawn over the pane. */
  private preview: { page: Page; side: Side; menu: boolean } | null = null;
  /** Menu items that split a pane, for the preview while one is highlighted. */
  private menuSplits = new WeakMap<MenuItem, { page: Page; side: Side }>();
  /** A scrollbar thumb being dragged, held `grab` eighths of a cell below its (unrounded) top. */
  private barDrag: { page: Page; grab: number; sent?: number } | null = null;
  private hoverPage: Page | null = null;
  private chromeQueued = false;
  private started = false;
  private startedAt = Date.now();
  /** Per-page user agent override without "HeadlessChrome". */
  private ua: object | null = null;
  private initialTargets = new Set<string>();

  constructor(
    private cdp: CDP,
    private opts: AppOptions,
  ) {
    this.favicons = new Favicons(cdp, () => [this.cellW * 2, this.cellH], () => this.queueChrome());
    this.hover.dress = (s, z) => this.overBar(s, z);
  }

  // ---------------------------------------------------------- startup

  /** Starts the UI; how much of `restore` was reopened ("none" without one). */
  async start(initialUrl: string | null, restore?: SavedLayout | null, notice?: string): Promise<"all" | "some" | "none"> {
    const cdp = this.cdp;
    cdp.on("Target.attachedToTarget", (p, parent) => this.onAttached(p, parent).catch((e) => this.opts.log(String(e))));
    cdp.on("Target.detachedFromTarget", (p) => {
      // Commands still waiting on that session will never be answered.
      this.cdp.failSession(p.sessionId);
      this.frameOwner.delete(p.sessionId);
      this.themeScripts.delete(p.sessionId);
      this.onGone(this.pages.get(p.sessionId));
    });
    cdp.on("Target.targetDestroyed", (p) => this.onGone(this.byTarget.get(p.targetId)));
    cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
      const page = this.byTarget.get(targetInfo.targetId);
      if (!page) return;
      page.url = targetInfo.url;
      page.title = targetInfo.title;
      this.remember(page);
      this.queueChrome();
    });
    cdp.on("Page.screencastFrame", (p, sid) => this.onFrame(p, sid));
    // Whoever resized it: termium, or another DevTools client (see sizeChanged).
    cdp.on("Page.frameResized", (_p, sid) => {
      const page = sid ? this.pages.get(sid) : undefined;
      if (page) this.sizeChanged(page);
    });
    cdp.on("Page.frameStartedLoading", (p, sid) => this.setLoading(sid, p.frameId, true));
    cdp.on("Page.frameStoppedLoading", (p, sid) => this.setLoading(sid, p.frameId, false));
    cdp.on("Page.domContentEventFired", (_p, sid) => {
      const page = sid ? this.pages.get(sid) : undefined;
      // (Not the old document's, while another is on its way.)
      if (!page || page.navigating) return;
      page.load = parsed(page.load, Date.now());
      if (page.load) this.tickProgress(); // (it may have come to rest)
    });
    cdp.on("Page.frameStartedNavigating", (p, sid) => this.replaced(sid, p.frameId, p.navigationType));
    const navigating = (on: boolean) => (p: any, sid?: string) => {
      const page = sid ? this.pages.get(sid) : undefined;
      if (page && (p.frameId ?? p.frame?.id) === page.targetId) page.navigating = on;
    };
    cdp.on("Page.frameStartedNavigating", navigating(true));
    cdp.on("Page.frameNavigated", navigating(false));
    // A new document (in the page or one of its frames): element ids handed out before are void.
    cdp.on("Page.frameNavigated", (p, sid) => {
      const page = this.ownerOf(sid);
      if (page) page.docGen = (page.docGen ?? 0) + 1;
      if (!page || p.frame?.id !== page.targetId) return;
      if (page.kept) this.keptMoved(page);
      // Link hints are for the document they labelled, and so is their world.
      page.hintWorld = null;
      if (page === this.hintState?.page) this.endHints();
      // A new document in the page: what find found there is gone.
      if (this.prompt?.kind === "find" && this.prompt.page === page) {
        this.prompt = null;
        this.queueChrome();
      }
      // One come back to as it was left may still have its highlights.
      if (p.type === "BackForwardCacheRestore") this.evalApart(page, CLEAR_FIND).catch(() => {});
    });
    // A page from the back/forward cache missed any change of colors since.
    cdp.on("Page.frameNavigated", (p, sid) => {
      if (p.type === "BackForwardCacheRestore" && sid && this.themeScripts.has(sid)) void this.themeDocument(sid, true);
    });
    cdp.on("Page.frameStoppedLoading", navigating(false));
    cdp.on("Page.navigatedWithinDocument", (p, sid) => {
      const page = sid ? this.pages.get(sid) : undefined;
      if (page && p.frameId === page.targetId) void this.refreshInfo(page);
      if (page?.kept && p.frameId === page.targetId) this.keptMoved(page);
    });
    cdp.on("Page.javascriptDialogOpening", (p, sid) => this.onDialog(sid, p));
    cdp.on("Page.javascriptDialogClosed", (_p, sid) => {
      const page = this.ownerOf(sid);
      if (!page) return;
      page.dialog = null;
      if (this.prompt?.kind === "dialog" && this.prompt.page === page) this.prompt = null;
      this.queueChrome();
    });
    const crashed = (page: Page | undefined) => {
      if (!page || page.crashed) return;
      page.crashed = true;
      page.loading = page.frameLoading = false;
      page.load = undefined;
      this.showToast("Page crashed. Ctrl+R reloads it, or go to another address.");
    };
    cdp.on("Inspector.targetCrashed", (_p, sid) => crashed(sid ? this.pages.get(sid) : undefined));
    cdp.on("Target.targetCrashed", (p) => crashed(this.byTarget.get(p.targetId)));
    cdp.on("Page.fileChooserOpened", (p, sid) => {
      const page = this.ownerOf(sid);
      if (!page || !sid || p.backendNodeId === undefined) return;
      page.fileChooser = { sessionId: sid, backendNodeId: p.backendNodeId, multiple: p.mode === "selectMultiple" };
      if (page === this.focused) {
        if (this.prompt?.kind === "url" || this.prompt?.kind === "find" || this.prompt?.kind === "file") this.prompt = null;
        this.syncPrompt();
      } else {
        this.showToast("A page in another tab wants a file; it will ask when you switch to it", 4000);
      }
      this.queueChrome();
    });
    cdp.on("Browser.downloadWillBegin", (p) => {
      // A file `ctl show` opened that the browser won't show: not copied into the person's downloads.
      if (this.agentShows && filePath(p.url) === this.agentShows.path) {
        this.agentShows.declined();
        cdp.send("Browser.cancelDownload", { guid: p.guid }).catch(() => {});
        return;
      }
      this.downloads.set(p.guid, p.suggestedFilename || "download");
      this.showToast(`Downloading ${p.suggestedFilename}…`);
    });
    cdp.on("Browser.downloadProgress", (p) => {
      if (p.state !== "inProgress" && !this.downloads.has(p.guid)) rmSync(join(this.opts.downloadStaging, p.guid), { force: true });
      else if (p.state === "completed") this.finishDownload(p.guid);
      else if (p.state === "canceled") {
        this.downloads.delete(p.guid);
        rmSync(join(this.opts.downloadStaging, p.guid), { force: true });
        this.showToast("Download canceled");
      }
    });

    // Downloads land under generated names in a staging dir and are moved
    // into place with a name that never replaces an existing file.
    // Downloads interrupted by an earlier exit are partial: drop them.
    rmSync(this.opts.downloadStaging, { recursive: true, force: true });
    mkdirSync(this.opts.downloadStaging, { recursive: true });
    await cdp
      .send("Browser.setDownloadBehavior", {
        behavior: "allowAndName",
        downloadPath: this.opts.downloadStaging,
        eventsEnabled: true,
      })
      .catch((e) => this.opts.log(`downloads: ${e}`));
    // Notifications ask (and are refused, headless) rather than reporting a
    // flat "denied" up front, as in a regular browser.
    await cdp
      .send("Browser.setPermission", { permission: { name: "notifications" }, setting: "prompt" })
      .catch((e) => this.opts.log(`permissions: ${e}`));
    // Which tabs play sound, and muting them (in the background: startup doesn't wait for it).
    if (this.opts.audioExtension) {
      this.audio = new TabAudio(cdp, this.opts.audioExtension, this.opts.log, (states) => this.onAudio(states), () => this.pages.values().next().value?.sessionId);
      void this.audio.run();
    }

    // Present as regular Chrome: "HeadlessChrome" in the user agent and
    // client hints gets pages to serve bot checks (DuckDuckGo does).
    try {
      const v = await cdp.send("Browser.getVersion");
      const full = String(v.product).split("/")[1] ?? "";
      const major = full.split(".")[0] ?? "";
      const platform = process.platform === "darwin" ? "macOS" : "Linux";
      const brands = (ver: string, filler: string) => [
        { brand: "Chromium", version: ver },
        { brand: "Not_A Brand", version: filler },
      ];
      this.ua = {
        userAgent: String(v.userAgent).replace("HeadlessChrome", "Chrome"),
        platform: process.platform === "darwin" ? "MacIntel" : `Linux ${process.arch === "arm64" ? "aarch64" : "x86_64"}`,
        userAgentMetadata: {
          brands: brands(major, "24"),
          fullVersionList: brands(full, "24.0.0.0"),
          platform,
          platformVersion: "",
          architecture: process.arch === "arm64" ? "arm" : "x86",
          bitness: "64",
          model: "",
          mobile: false,
          wow64: false,
        },
      };
    } catch (e) {
      this.opts.log(`version: ${e}`);
    }

    // The first space and tab are created up front; the about:blank page
    // the browser started with is closed once ours exists.
    const space = this.newSpaceModel();
    this.spaces.push(space);
    const { targetInfos } = await cdp.send("Target.getTargets");
    for (const t of targetInfos) if (t.type === "page") this.initialTargets.add(t.targetId);
    this.started = true;
    await cdp.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] });
    await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      // Pages, plus workers that run on their own (they need the user agent too).
      filter: [{ type: "page" }, { type: "service_worker" }, { type: "shared_worker" }, { exclude: true }],
    });
    const url = initialUrl ? toUrl(initialUrl, this.opts.search) : null;
    // Script title changes (document.title = ...) don't produce
    // targetInfoChanged in this browser, so poll titles once a second.
    this.titlePoll = setInterval(() => void this.pollTitles(), 1000);
    const firstReady = new Promise<void>((r) => (this.onFirstPage = r));
    // Restarted (into an updated termium): the spaces, tabs and splits it had.
    const result = restore
      ? await this.restoreLayout(restore, space).catch((e): "none" => {
          this.opts.log(`restore: ${e instanceof Error ? e.stack : e}`);
          return "none";
        })
      : "none";
    const restored = result !== "none";
    if (!restored) {
      await this.createPage({ kind: "tab", space, index: 0, editUrl: !url, url: url ?? undefined });
      // Input is held back until the first page exists so early keystrokes land in it.
      await Promise.race([firstReady, Bun.sleep(10_000)]);
    } else if (url) {
      this.newTab(url);
    }
    this.onFirstPage = null;
    this.ready = true;
    this.fullRedraw();
    if (notice && restored) this.showToast(notice, 6000);
    return result;
  }

  /** Spaces, tabs and splits with their pages' addresses, for a restart. */
  /** The browser's default context (termium's own pages are in it). */
  private defaultContext: string | undefined;

  /**
   * Spaces, tabs and splits with their pages' addresses, for a restart.
   * Pages of other browser contexts (a DevTools client's isolated
   * newContext()) aren't kept: reopened, they'd lose that isolation.
   */
  layoutSnapshot(): SavedLayout {
    let notKept = 0;
    const keep = (p: Page) => !p.contextId || !this.defaultContext || p.contextId === this.defaultContext;
    const node = (n: Node<Page>): SavedNode | null => {
      if (n.kind === "leaf") {
        if (!keep(n.item)) {
          notKept++;
          return null;
        }
        return { url: n.item.url.includes(MARKER) || n.item.url === "about:blank" ? "" : n.item.url };
      }
      const a = node(n.a);
      const b = node(n.b);
      return a && b ? { dir: n.dir, ratio: n.ratio, a, b } : (a ?? b);
    };
    const spaces = this.spaces.map((s) => {
      const tabs: SavedLayout["spaces"][number]["tabs"] = [];
      let active = 0;
      s.tabs.forEach((t, i) => {
        const root = node(t.root);
        if (!root) return;
        if (i <= s.active) active = tabs.length;
        const kept = leaves(t.root).filter(keep);
        tabs.push({ root, focus: Math.max(0, kept.indexOf(t.focused)), zoomed: t.zoomed });
      });
      return { name: s.name, active, tabs };
    });
    return { spaces, activeSpace: this.activeSpace, sidebar: this.sidebar, chromeless: this.chromeless, zoom: this.zoom, notKept };
  }

  /** The person at the terminal is in the middle of something (address bar, a prompt, help, a key prefix...). */
  /** The person has something open that takes their keys (address bar, a prompt, a dialog, a menu, help, the update box, a key prefix). */
  humanEditing(): boolean {
    return this.attached && (this.mode !== "normal" || !!this.prompt || !!this.menu);
  }

  /**
   * For agents only (`termium ctl`): the person is editing something (see
   * humanEditing) or typed in the last moment. With `dialogOf`, that page's
   * own dialog on screen doesn't count (an agent answering it), the person typing does.
   */
  humanBusy(dialogOf?: Page): boolean {
    // (That page's own dialog doesn't count, unless the person has started typing an answer into it.)
    const own = !!dialogOf && this.prompt?.kind === "dialog" && this.prompt.page === dialogOf;
    const edited = own && !!dialogOf.dialog?.edit && !["", dialogOf.dialog.defaultPrompt].includes(dialogOf.dialog.edit.text);
    const prompt = this.prompt && (!own || edited);
    return this.attached && (this.mode !== "normal" || !!prompt || !!this.menu || Date.now() - this.lastKeyAt < 1500);
  }

  /** When the person last pressed a key (typing into a page counts: it's busy for a moment after). */
  private lastKeyAt = 0;
  /** The page that press or click went to; null if termium itself took it (address bar, a prompt, help). */
  private lastInputPage: Page | null = null;

  /** A page address is termium's own placeholder for a blank page (not a real #termium-... fragment). */
  isPlaceholder(url: string): boolean {
    return url.includes(MARKER);
  }

  /** Opens a saved layout (pages load from their addresses): "all" of its pages came up, "some", or "none". */
  private async restoreLayout(saved: SavedLayout, first: Space): Promise<"all" | "some" | "none"> {
    const valid = (n: any, depth = 0): n is SavedNode =>
      depth < 32 && !!n && typeof n === "object" &&
      (typeof n.url === "string" || ((n.dir === "h" || n.dir === "v") && valid(n.a, depth + 1) && valid(n.b, depth + 1)));
    // Pages in the snapshot (an unreadable tab counts as one), and pages that came up.
    let expected = 0;
    let opened = 0;
    const clampInt = (v: unknown, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number(v)) || 0));
    let any = false;
    const spaces = Array.isArray(saved.spaces) ? saved.spaces : [];
    if (spaces.length > 64) expected += spaces.length - 64;
    for (const [si, ss] of spaces.slice(0, 64).entries()) {
      const space = si === 0 ? first : this.newSpaceModel();
      if (si > 0) this.spaces.push(space);
      if (typeof ss?.name === "string" && ss.name.trim()) space.name = ss.name.slice(0, 64);
      const tabs = Array.isArray(ss?.tabs) ? ss.tabs : [];
      if (tabs.length > 200) expected += tabs.length - 200;
      for (const st of tabs.slice(0, 200)) {
        if (!valid(st?.root)) {
          expected++;
          continue;
        }
        expected += countLeaves(st.root);
        const r = await this.openSavedTab(space, space.tabs.length, st, true);
        if (!r) continue;
        any = true;
        opened += r.opened;
      }
      space.active = clampInt(ss?.active, 0, Math.max(0, space.tabs.length - 1));
    }
    // Spaces none of whose pages came back go (the first stays).
    this.spaces = this.spaces.filter((s, i) => i === 0 || s.tabs.length > 0);
    if (!any) return "none";
    this.activeSpace = clampInt(saved.activeSpace, 0, this.spaces.length - 1);
    if (!this.space?.tabs.length) this.activeSpace = Math.max(0, this.spaces.findIndex((s) => s.tabs.length > 0));
    this.sidebar = saved.sidebar !== false;
    this.chromeless = saved.chromeless === true;
    const z = Number(saved.zoom);
    if (Number.isFinite(z) && z !== 1) this.zoom = Math.max(0.3, Math.min(5, Math.round(z * 100) / 100));
    this.relayout();
    if (opened < expected) this.opts.log(`restore: ${opened} of ${expected} pages reopened`);
    return opened < expected ? "some" : "all";
  }

  /**
   * Opens a saved tab (its splits, their sizes, focus and zoom) at `index`
   * in `space`: the tab, and how many of its pages came up; null if its
   * first page didn't (or the tab went at once).
   */
  private async openSavedTab(
    space: Space, index: number, st: { root: SavedNode; focus: unknown; zoomed: unknown }, background: boolean,
  ): Promise<{ tab: Tab; opened: number } | null> {
    const leftmost = (n: SavedNode): string => ("url" in n ? n.url : leftmost(n.a));
    let opened = 0;
    const build = async (n: SavedNode, p: Page, tab: Tab): Promise<void> => {
      if ("url" in n) return;
      const url = leftmost(n.b);
      const q = await this.placePage({ kind: "split", tab, next: p, dir: n.dir, editUrl: false, url: url || undefined });
      if (q) opened++;
      await build(n.a, p, tab);
      if (q) await build(n.b, q, tab);
    };
    const ratios = (n: Node<Page>, s: SavedNode) => {
      if (n.kind !== "split" || "url" in s) return;
      const r = Number(s.ratio);
      if (Number.isFinite(r)) n.ratio = Math.max(0.1, Math.min(0.9, r));
      ratios(n.a, s.a);
      ratios(n.b, s.b);
    };
    const url = leftmost(st.root);
    const page = await this.placePage({ kind: "tab", space, index, editUrl: false, url: url || undefined, background, reopened: true });
    if (!page) return null;
    opened++;
    const tab = this.locate(page)?.tab;
    if (!tab) return null;
    await build(st.root, page, tab);
    ratios(tab.root, st.root);
    const ls = leaves(tab.root);
    tab.focused = ls[Math.max(0, Math.min(ls.length - 1, Math.floor(Number(st.focus)) || 0))] ?? tab.focused;
    tab.zoomed = !!st.zoomed && ls.length > 1;
    return { tab, opened };
  }

  private onFirstPage: (() => void) | null = null;
  private early: InputEvent[] = [];
  /** False until the first page exists; input is queued until then. */
  private ready = false;

  /** Replays input that arrived before the first page was ready. */
  flushEarlyInput(): void {
    const queued = this.early.splice(0);
    for (const e of queued) this.handle(e);
  }

  private newSpaceModel(): Space {
    const id = this.nextSpaceId++;
    return { id, pos: posAt(this.spaces, this.spaces.length, this.closed.map((c) => c.space)), name: `space ${id}`, tabs: [], active: 0, recent: [] };
  }

  private get space(): Space | undefined {
    return this.spaces[this.activeSpace];
  }

  private get tab(): Tab | undefined {
    const s = this.space;
    return s ? s.tabs[s.active] : undefined;
  }

  private get focused(): Page | undefined {
    return this.tab?.focused;
  }

  // ---------------------------------------------------------- pages

  /** Called once a page created for a placement is in the model (null: it never came). */
  private placedCallbacks = new Map<string, (page: Page | null) => void>();

  /** Creates a page and waits until it's in place: null if it doesn't come within 10 s. */
  private placePage(placement: Placement): Promise<Page | null> {
    return new Promise((resolve) => {
      let marker = "";
      const timer = setTimeout(() => {
        this.placedCallbacks.delete(marker);
        resolve(null);
      }, 10_000);
      marker = this.createPageMarked(placement, (page) => {
        clearTimeout(timer);
        resolve(page);
      });
    });
  }

  private async createPage(placement: Placement): Promise<void> {
    await new Promise<void>((resolve) => this.createPageMarked(placement, undefined, resolve));
  }

  private createPageMarked(placement: Placement, onPlaced?: (page: Page | null) => void, created?: () => void): string {
    const marker = `${MARKER}${this.nextMarker++}`;
    void this.createTarget(marker, placement, onPlaced).finally(() => created?.());
    return marker;
  }

  private async createTarget(marker: string, placement: Placement, onPlaced?: (page: Page | null) => void): Promise<void> {
    this.placements.set(marker, placement);
    if (onPlaced) this.placedCallbacks.set(marker, onPlaced);
    // The new page takes focus: hold input until it exists so keys typed
    // right after Ctrl+T don't land in the page being left.
    this.holdInput(marker);
    try {
      // Its own window: headless tabs sharing a window hide each other, and
      // panes of a split must all stay live.
      await this.cdp.send("Target.createTarget", { url: `about:blank${marker}`, newWindow: true });
    } catch (e) {
      this.placements.delete(marker);
      this.releaseInput(marker);
      this.showToast(`Could not open a page: ${e}`);
      const cb = this.placedCallbacks.get(marker);
      this.placedCallbacks.delete(marker);
      cb?.(null);
    }
  }

  /** Reasons input is currently queued (a page being created, a paste in progress). */
  private holds = new Map<string, ReturnType<typeof setTimeout>>();

  private holdInput(reason: string): void {
    const old = this.holds.get(reason);
    if (old) clearTimeout(old);
    this.holds.set(reason, setTimeout(() => this.releaseInput(reason), 5000));
  }

  private releaseInput(reason: string): void {
    const timer = this.holds.get(reason);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.holds.delete(reason);
    if (this.holds.size === 0) this.flushEarlyInput();
  }

  private ownerOf(sid: string | undefined): Page | undefined {
    return sid ? (this.pages.get(sid) ?? this.frameOwner.get(sid)) : undefined;
  }

  /** What every document session (page or out-of-process iframe) gets. */
  private documentSetup(sid: string): Promise<unknown> {
    return Promise.all([
      this.cdp.send("Page.enable", {}, sid),
      this.cdp.send("Inspector.enable", {}, sid),
      this.ua ? this.cdp.send("Emulation.setUserAgentOverride", this.ua, sid) : null,
      this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SELECT_POPUP, worldName: "termium", runImmediately: true }, sid),
      this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CONTEXT_PROBE, worldName: "termium", runImmediately: true }, sid),
      this.themeDocument(sid),
      // termium draws the page's scrollbar itself (TERMIUM_NATIVE_SCROLLBAR=1 keeps the browser's too).
      process.env.TERMIUM_NATIVE_SCROLLBAR === "1" ? null :
        this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HIDE_PAGE_SCROLLBAR, worldName: "termium", runImmediately: true }, sid),
      this.cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }, sid),
      // Cross-site iframes and dedicated workers are separate targets.
      this.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid),
    ]).catch((e) => this.opts.log(`setup ${sid}: ${e}`));
  }

  /**
   * Gives a document session's <select> popups the chrome's colors (in its
   * documents now and those it loads later), replacing what it had. `again`:
   * even if it has the current ones.
   */
  private themeDocument(sid: string, again = false): Promise<void> {
    let doc = this.themeScripts.get(sid);
    if (!doc) this.themeScripts.set(sid, (doc = { id: null, palette: null, queue: Promise.resolve() }));
    const d = doc;
    d.queue = d.queue
      .then(async () => {
        // Already in these colors, or the session is gone.
        if ((d.palette === C && !again) || this.themeScripts.get(sid) !== d) return;
        const palette = C;
        if (d.id) await this.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: d.id }, sid).catch(() => {});
        d.id = null;
        const { identifier } = await this.cdp.send(
          "Page.addScriptToEvaluateOnNewDocument",
          { source: selectPopupColors(palette), worldName: "termium", runImmediately: true },
          sid,
        );
        d.id = identifier;
        d.palette = palette;
      })
      .catch((e) => this.opts.log(`theme ${sid}: ${e}`));
    return d.queue;
  }

  private async onAttached(p: any, parent?: string): Promise<void> {
    const { sessionId, targetInfo, waitingForDebugger } = p;
    const run = () =>
      waitingForDebugger
        ? this.cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {})
        : Promise.resolve();
    if (targetInfo.type === "iframe") {
      const owner = this.ownerOf(parent);
      if (owner) this.frameOwner.set(sessionId, owner);
      const setup = this.documentSetup(sessionId);
      await run();
      await setup;
      return;
    }
    if (targetInfo.type !== "page") {
      // Workers: same user agent as their pages, then let them run.
      if (this.ua && /worker/.test(targetInfo.type)) {
        this.cdp.send("Network.setUserAgentOverride", this.ua, sessionId).catch(() => {});
      }
      await run();
      return;
    }
    if (this.byTarget.has(targetInfo.targetId)) {
      await run();
      return;
    }

    const page: Page = {
      num: 0, // numbered below, once it's known to stay
      // Document generations start somewhere random: an id from before a
      // restart (new server, new pages, same numbers) is never good again.
      docGen: 1_000_000 + randomInt(999_000_000),
      contextId: targetInfo.browserContextId,
      targetId: targetInfo.targetId,
      sessionId,
      url: targetInfo.url,
      title: targetInfo.title,
      infoAt: 0,
      loading: false,
      crashed: false,
      dialog: null,
      closing: false,
      fileChooser: null,
      css: null,
      casting: null,
      appliedCss: null,
      appliedCast: null,
      queuedKey: null,
      ops: Promise.resolve(),
      lastFrame: null,
      frameSeq: 0,
      navSeq: 0,
      navStarted: 0,
      imageIds: [],
      phIds: [],
      placed: null,
      placedHeight: 0,
    };

    const markerIdx = targetInfo.url.indexOf(MARKER);
    const marker = markerIdx >= 0 ? targetInfo.url.slice(markerIdx) : null;
    let placement = marker ? this.placements.get(marker) : undefined;
    if (marker) this.placements.delete(marker);
    // termium's own pages are in the browser's default context.
    if (placement && targetInfo.browserContextId) this.defaultContext ??= targetInfo.browserContextId;

    if (!placement) {
      // Not ours: the startup about:blank, or a popup / target=_blank link.
      if (this.initialTargets.has(targetInfo.targetId)) {
        // The browser's initial blank page: we make our own, so close it.
        await run();
        this.cdp.send("Target.closeTarget", { targetId: targetInfo.targetId }).catch(() => {});
        return;
      }
      const opener = targetInfo.openerId ? this.byTarget.get(targetInfo.openerId) : undefined;
      const loc = opener ? this.locate(opener) : null;
      const space = loc?.space ?? this.space ?? this.spaces[0]!;
      const index = loc ? space.tabs.indexOf(loc.tab) + 1 : space.tabs.length;
      // A middle-clicked link opens in the background, as in Chrome.
      const middle = Date.now() - this.lastMiddlePress < 1500;
      if (middle) this.lastMiddlePress = 0; // one middle click, one background tab
      // A popup from a page you aren't looking at doesn't take focus either.
      // A page another DevTools client opens waits in the background while the
      // person is busy (editing the address, a prompt or help, or typing a
      // moment ago): their draft and keys stay where they are. Popups and links
      // from the page they're on open in front if they just clicked or typed in
      // it (that's what opens those), or have nothing open to lose.
      const theirs = !!opener && opener === this.lastInputPage && Date.now() - this.lastKeyAt < 1500;
      const background = middle || (opener ? opener !== this.focused || (this.humanEditing() && !theirs) : this.humanBusy());
      placement = { kind: "tab", space, index, editUrl: false, background };
    }

    page.num = this.nextPageNum++;
    this.pages.set(sessionId, page);
    this.byTarget.set(page.targetId, page);

    const sid = sessionId;
    // Don't await these before resuming: a page opened by another page
    // (target=_blank, window.open) only answers once it runs.
    // Every page counts as focused (as the window you're looking at would);
    // input only ever goes to the one you've focused in termium.
    const setup = Promise.all([
      this.documentSetup(sid),
      this.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sid),
      // No terminal to size it to (a session an agent started): a desktop-sized
      // page rather than the small headless window. A terminal attaching resizes it.
      this.attached ? null : this.cdp.send("Emulation.setDeviceMetricsOverride", this.detachedViewport, sid),
    ]).catch((e) => this.opts.log(`setup ${sid}: ${e}`));

    // Put it into the model before applying metrics so it gets the right size.
    const replacing = placement.kind === "replace" ? this.locate(placement.old) : null;
    if (placement.kind === "replace" && replacing) {
      const old = placement.old;
      replacing.tab.root = replaceLeaf(replacing.tab.root, old, page);
      if (replacing.tab.focused === old) replacing.tab.focused = page;
      old.replacedBy = page;
      page.kept = old.kept;
      // (An agent's mark goes on, on the page now in its place.)
      page.agentActs = old.agentActs;
      page.agentUntil = old.agentUntil;
      this.pages.delete(old.sessionId);
      this.byTarget.delete(old.targetId);
      this.cdp.send("Target.closeTarget", { targetId: old.targetId }).catch(() => {});
    } else if (placement.kind === "replace") {
      const space = this.space!;
      space.tabs.splice(space.active + 1, 0, { id: this.nextTabId++, pos: posAt(space.tabs, space.active + 1, this.closedIn(space)), root: leaf(page), focused: page, zoomed: false });
      space.active++;
    } else if (placement.kind === "tab") {
      const space = this.spaces.includes(placement.space) ? placement.space : this.space!;
      const index = Math.min(placement.index, space.tabs.length);
      const tab: Tab = { id: this.nextTabId++, pos: posAt(space.tabs, index, this.closedIn(space)), root: leaf(page), focused: page, zoomed: false };
      space.tabs.splice(index, 0, tab);
      // An agent's tab opens in the background while the person is busy (checked as it arrives).
      if (placement.background || (placement.agent && this.humanBusy())) {
        if (space.active >= index && space.tabs.length > 1) space.active++;
        // (An agent's says so itself.)
        if (this.chromeless && this.ready && !placement.agent && !placement.reopened) this.say(`Opened tab ${index + 1} in the background`, 2000);
      } else {
        space.active = index;
        this.activeSpace = Math.max(0, this.spaces.indexOf(space));
        if (this.ready && space.tabs.length > 1) this.sayTab();
      }
    } else {
      const tab = placement.tab;
      if (this.locateTab(tab)) {
        tab.root = splitLeaf(tab.root, placement.next, page, placement.dir, placement.before);
        if (!placement.keepFocus) tab.focused = page;
        tab.zoomed = false;
      } else {
        const space = this.space!;
        space.tabs.push({ id: this.nextTabId++, pos: posAt(space.tabs, space.tabs.length, this.closedIn(space)), root: leaf(page), focused: page, zoomed: false });
        space.active = space.tabs.length - 1;
      }
    }

    this.relayout();
    const placed = marker ? this.placedCallbacks.get(marker) : undefined;
    if (marker) this.placedCallbacks.delete(marker);
    placed?.(page);
    await run();
    await setup;
    // A new page stays on about:blank#termium-N (shown as an empty address)
    // until something navigates it; navigating it away here would race the
    // user's first navigation. (One that came during the setup is newer: it stands.)
    if (placement.url && page.navSeq === 0) this.navigate(page, placement.url);
    if (placement.kind !== "replace" && placement.editUrl && this.focused === page) this.openUrlPrompt(page, "");
    this.fullRedraw();
    this.onFirstPage?.();
    if (marker) this.releaseInput(marker);
  }

  private onGone(page: Page | undefined): void {
    if (!page) return;
    this.clearForeign(page);
    this.phTiles.delete(page);
    if (this.hoverPage === page) this.hoverPage = null;
    this.pages.delete(page.sessionId);
    this.byTarget.delete(page.targetId);
    this.staleImages.push(...page.imageIds);
    page.imageIds = [];
    this.releasePlaceholder(page);
    if (this.prompt && "page" in this.prompt && this.prompt.page === page) this.prompt = null;
    if (this.mouseCapture === page) {
      this.mouseCapture = null;
      this.mouseButtons = 0;
    }

    const loc = this.locate(page);
    const shown = this.tab;
    if (loc) {
      const { space, tab } = loc;
      // An open menu may be about this page, its tab, or a space that goes with it (redrawn away below).
      if (tab === this.menuTab || (leaves(tab.root).length === 1 && space.tabs.length === 1)) this.menu = null;
      const root = removeLeaf(tab.root, page);
      if (root) {
        tab.root = root;
        if (tab.focused === page) tab.focused = leaves(root)[0]!;
        if (leaves(root).length === 1) tab.zoomed = false;
      } else {
        // Closing the active tab goes back to the tab shown before it (as
        // Chrome does for a tab you just opened), else to its neighbour.
        const i = space.tabs.indexOf(tab);
        const wasActive = space.active === i;
        space.tabs.splice(i, 1);
        // Closed by the person (not an agent, nor the page itself): it can be reopened.
        const closing = this.closingTabs.get(tab);
        this.closingTabs.delete(tab);
        if (closing && page.closing && !page.agentClosing) this.keepClosed({ ...closing, space });
        space.recent = space.recent.filter((t) => t !== tab && space.tabs.includes(t));
        const back = wasActive ? space.recent[0] : undefined;
        if (back) space.active = space.tabs.indexOf(back);
        else if (space.active > i) space.active--;
        space.active = Math.max(0, Math.min(space.active, space.tabs.length - 1));
        if (space.tabs.length === 0 && this.spaces.length > 1) {
          const si = this.spaces.indexOf(space);
          this.spaces.splice(si, 1);
          if (this.activeSpace > si) this.activeSpace--;
          this.activeSpace = Math.max(0, Math.min(this.activeSpace, this.spaces.length - 1));
        }
      }
    }
    if (this.pages.size === 0 && !this.closingAll) {
      // Never leave an empty browser: open a fresh tab.
      const space = this.spaces[0] ?? this.newSpaceModel();
      if (!this.spaces.includes(space)) {
        space.pos = posAt(this.spaces, this.spaces.length, this.closed.map((c) => c.space));
        this.spaces.push(space);
      }
      this.activeSpace = this.spaces.indexOf(space);
      void this.createPage({ kind: "tab", space, index: 0, editUrl: true });
    }
    if (this.tab !== shown) this.sayTab();
    this.relayout();
    this.fullRedraw();
  }

  closingAll = false;

  /** Remembers the shown tab, and makes the focused page the browser's active one. */
  private noteShown(): void {
    const space = this.space;
    const tab = this.tab;
    if (space && tab && space.recent[0] !== tab) space.recent = [tab, ...space.recent.filter((t) => t !== tab)].slice(0, 32);
    this.activateFocused();
  }

  private activeTarget: string | null = null;

  /**
   * Each page has its own browser window, so activating the focused one
   * hides nothing; it's what makes keyboard input, insertText and the
   * clipboard act on that page.
   */
  private activateFocused(): void {
    const page = this.focused;
    if (!page || this.activeTarget === page.targetId) return;
    this.activeTarget = page.targetId;
    this.cdp.send("Target.activateTarget", { targetId: page.targetId }).catch(() => {});
  }

  /** Keeps the address-line prompt consistent with the focused page. */
  private syncPrompt(): void {
    const page = this.focused;
    const p = this.prompt;
    if (p && p.kind !== "rename" && p.kind !== "confirm" && p.page !== page) this.prompt = null;
    if (p && p.kind === "rename" && p.space !== this.space) this.prompt = null;
    if (this.prompt?.kind === "dialog" && !this.prompt.page.dialog) this.prompt = null;
    if (page?.dialog && !this.prompt) {
      // (Its answer as typed so far lives with the dialog: it comes back as it was after help or the update box.)
      const d = page.dialog;
      this.prompt = { kind: "dialog", edit: (d.edit ??= new LineEdit(d.defaultPrompt, true)), page };
    }
    if (page?.fileChooser && !this.prompt) {
      const fc = page.fileChooser;
      this.prompt = {
        kind: "file",
        edit: new LineEdit(this.lastUploadDir, false),
        page,
        sessionId: fc.sessionId,
        backendNodeId: fc.backendNodeId,
        multiple: fc.multiple,
      };
    }
    // Link hints give way to anything that asks the person something, and to another page getting the focus.
    if (this.hintState && (this.prompt || this.hintState.page !== page)) this.endHints();
  }

  private locate(page: Page): { space: Space; tab: Tab } | null {
    for (const space of this.spaces) {
      for (const tab of space.tabs) if (leaves(tab.root).includes(page)) return { space, tab };
    }
    return null;
  }

  private locateTab(tab: Tab): Space | null {
    return this.spaces.find((s) => s.tabs.includes(tab)) ?? null;
  }

  /**
   * A navigation starts (once for each: not again for its redirects). While
   * another load is running, that one's bar says nothing about this one: it
   * starts from empty. (With none running, its own bar has started, or will.)
   */
  private replaced(sid: string | undefined, frameId: string, type: string): void {
    const page = sid ? this.pages.get(sid) : undefined;
    if (!page || frameId !== page.targetId || !page.frameLoading || /samedocument/i.test(type)) return;
    page.load = started(undefined, Date.now());
    page.barAway = false;
    this.queueChrome();
    this.tickProgress();
  }

  private setLoading(sid: string | undefined, frameId: string, loading: boolean): void {
    const page = sid ? this.pages.get(sid) : undefined;
    if (!page || frameId !== page.targetId) return;
    // (A load may say twice that it started: put away, its bar stays away.)
    if (loading && !page.frameLoading) page.barAway = false;
    page.loading = loading;
    page.frameLoading = loading;
    page.load = loading ? started(page.load, Date.now()) : finished(page.load, Date.now());
    if (loading) page.crashed = false;
    // Chromeless, a brief line over the top says the focused page is loading, then what it is.
    const say = this.chromeless && page === this.focused;
    if (loading && say && !page.barAway) this.sayNav("◌ Loading…", 2000);
    if (!loading) {
      void this.refreshInfo(page).then(() => say && this.chromeless && page === this.focused && this.sayTitle(page));
      void this.favicons.refresh(page);
    }
    this.queueChrome();
    this.tickProgress();
  }

  private progressTimer: ReturnType<typeof setInterval> | null = null;
  /** What the focused page's bar and stop button looked like when last drawn. */
  private progressDrawn = "";
  /** That bar: how many cells, and its colour. */
  private barDrawn = { cells: 0, hex: "" };
  /** The address line shows ✕ (a click there stops) rather than ⟳. */
  private stopShown = false;

  /** The focused page's bar, in whole cells of a line `w` wide, and its colour as it fades. */
  private progressLook(w: number): { cells: number; hex: string; stop: boolean; key: string } {
    const now = Date.now();
    const page = this.focused;
    const b = page ? bar(page.load, now) : null;
    // The fade is cut to a few steps: each one is a redraw of the line.
    const alpha = b ? Math.ceil(b.alpha * 6) / 6 : 0;
    const cells = b && alpha > 0 ? Math.round(b.fill * w) : 0;
    const hex = mix(C.background, C.accent, alpha);
    const stop = !!page && (page.loading || holdsStop(page.load, now));
    return { cells, hex, stop, key: `${cells} ${hex} ${stop}` };
  }

  /**
   * Redraws the address line while any page's bar is moving, but only when
   * what it shows has changed. Stops once every bar has faded.
   */
  private tickProgress(): void {
    if (this.progressTimer) return;
    this.progressTimer = setInterval(() => {
      const now = Date.now();
      let moving = false;
      for (const page of this.pages.values()) {
        const l = page.load;
        if (!l) continue;
        if (!bar(l, now)) {
          page.load = undefined;
          continue;
        }
        // (Chromeless, the line's own limit counts from the last address gone to, which can come late into a load.)
        const lineUp = now - l.start <= LINE_MS;
        if (!l.end && !lineUp) page.barAway = true;
        if (l.end || lineUp || now - l.since < STILL_MS) moving = true;
      }
      if (!moving || this.closingAll) {
        clearInterval(this.progressTimer!);
        this.progressTimer = null;
      }
      // (Chromeless, the line comes and goes with the bar.)
      if (this.chromeless && this.stripWanted() !== this.strip) this.queueChrome();
      else if (this.progressLook(this.cols - this.mainCol() + 1).key !== this.progressDrawn) this.drawProgress();
    }, 33);
  }

  /** A span of the address line lighting up (or going back) keeps its part of the bar. */
  private overBar(painted: string, z: Zone): string {
    const left = this.mainCol();
    if (z.row !== this.barRow() || z.col < left || (this.chromeless && !this.strip) || this.menu) return painted;
    return underline(painted, this.barDrawn.cells - (z.col - left), this.barDrawn.hex);
  }

  /** Just the address line (chromeless: the line over the top row), with its bar. */
  private drawProgress(): void {
    if (!this.started || this.closingAll || !this.attached) return;
    // (Chromeless, the help, the update box and a popup box that reaches the top are over that line.)
    if (this.chromeless && (!this.strip || (this.covered() && !((this.paletteHits?.box.row ?? 1) > 1)))) return;
    const row = this.barRow();
    const mainCol = this.mainCol();
    const mainW = this.cols - mainCol + 1;
    const cursor = this.promptCursor;
    this.clicks.clearRow(row, mainCol);
    const line = () => (this.chromeless ? this.stripLine(mainCol, mainW) : this.drawUrlBar(mainCol, mainW));
    // A menu, the help or the update box has the mouse to itself: nothing on the line lights up then.
    const over = !!this.menu || this.mode === "help" || this.mode === "update";
    if (!over) this.hover.forgetRow(row, mainCol);
    let s = over ? this.hover.aside(line) : line();
    // The text cursor is the popup address bar's, if it's up.
    if (this.paletteHits) this.promptCursor = cursor;
    // An open menu or a split preview over the line goes back on top.
    if (!this.covered() && this.holes().some((h) => row >= h.row && row < h.row + h.rows)) s += this.drawOverlays();
    // (What lights up can run under a toast, as a pane's title does: that goes on top again.)
    const draw = "\x1b[?25l" + s + RESET + (over ? "" : this.lit() + (this.covered() ? "" : this.toastSeq())) + this.cursorSeq();
    // (tmux redraws the whole pane at the end of a synchronized update.)
    out(this.placeholders ? draw : this.sync(draw));
  }

  private titlePoll: ReturnType<typeof setInterval> | null = null;
  private audio: TabAudio | null = null;
  /** Where the audio icons on the tab bar are, to click (index: the tab). */
  private audioHits: { start: number; end: number; index: number }[] = [];

  private onAudio(states: Map<string, AudioState>): void {
    let changed = false;
    for (const page of this.pages.values()) {
      const st = states.get(page.targetId);
      const audible = !!st?.audible;
      const muted = !!st?.muted;
      if (page.audible !== audible || page.muted !== muted) changed = true;
      page.audible = audible;
      page.muted = muted;
    }
    if (changed) this.queueChrome();
  }

  /** Mutes or unmutes a page (the browser's tab mute: it covers its frames, and stays across tab switches and navigation). */
  async setMuted(page: Page, muted: boolean, stillOk?: () => boolean): Promise<void> {
    if (!this.audio) throw new Error("muting isn't available in this session");
    // Shown at once; the browser confirms it (and anything else that changed) right after.
    const mine = (page.muting = { muted });
    this.queueChrome();
    try {
      if (!(await this.audio.setMuted(page.targetId, muted, stillOk))) throw new Error(`tab ${page.num} isn't a browser tab that can be muted`);
      page.muted = muted;
    } finally {
      if (page.muting === mine) page.muting = undefined;
      this.queueChrome();
    }
  }

  /** As its icon says: mutes every page of a tab if sound comes out of it (or there's no icon), else unmutes them. */
  private toggleMute(tab: Tab): void {
    const pages = leaves(tab.root);
    const mute = audioOf(pages) !== "muted";
    void Promise.all(pages.map((p) => this.setMuted(p, mute))).then(
      // (Chromeless, there's no tab bar whose icon would show it.)
      () => this.chromeless && this.showToast(mute ? "🔇 Tab muted" : "Tab unmuted", 1500),
      (e) => this.showToast(e instanceof Error ? e.message : String(e)),
    );
  }

  private async pollTitles(): Promise<void> {
    if (this.closingAll || this.cdp.closed) return;
    try {
      const { targetInfos } = await this.cdp.send("Target.getTargets", { filter: [{ type: "page" }] });
      let changed = false;
      for (const info of targetInfos) {
        const page = this.byTarget.get(info.targetId);
        if (!page || (page.title === info.title && page.url === info.url)) continue;
        // A script that changes the title may have changed the icon too (an unread count).
        if (page.title !== info.title && !page.loading) void this.favicons.recheck(page);
        page.title = info.title;
        page.url = info.url;
        this.remember(page);
        changed = true;
      }
      if (changed) this.queueChrome();
    } catch {}
  }

  /** Title and URL; targetInfoChanged alone can lag behind the page. */
  async refreshInfo(page: Page): Promise<void> {
    try {
      page.infoAt = Date.now();
      const { targetInfo } = await this.cdp.send("Target.getTargetInfo", { targetId: page.targetId });
      page.url = targetInfo.url;
      page.title = targetInfo.title;
      this.remember(page);
      this.queueChrome();
    } catch {}
  }

  private onDialog(sid: string | undefined, p: any): void {
    const page = this.ownerOf(sid);
    if (!page || !sid) return;
    // An agent's close never puts a "Leave this page?" in front of the person:
    // it's answered here ("leave" for --force; else "stay", and the agent is told).
    if (page.agentClosing && p.type === "beforeunload") {
      const leave = page.agentClosing === "force";
      if (!leave) page.agentClosing = "refused";
      this.cdp.send("Page.handleJavaScriptDialog", { accept: leave }, sid).catch(() => {});
      return;
    }
    page.dialog = { type: p.type, message: p.message, defaultPrompt: p.defaultPrompt ?? "", sessionId: sid };
    // A dialog ends a drag of its page's scrollbar, and drops the scroll it
    // had waiting (it would only run once the dialog is answered).
    if (this.barDrag?.page === page) {
      this.barDrag = null;
      this.pendingMoves.delete(page);
    }
    const loc = this.locate(page);
    // A page termium is closing asks "leave?": show it. Otherwise a dialog in
    // a page you're not looking at waits (marked "!") instead of grabbing focus.
    if (loc && (page === this.focused || page.closing)) {
      this.activeSpace = this.spaces.indexOf(loc.space);
      loc.space.active = loc.space.tabs.indexOf(loc.tab);
      loc.tab.focused = page;
      if (this.prompt?.kind !== "dialog") this.prompt = null;
      this.relayout();
      this.fullRedraw();
    } else if (loc) {
      const where = this.spaces.indexOf(loc.space) === this.activeSpace
        ? `tab ${loc.space.tabs.indexOf(loc.tab) + 1}`
        : `${loc.space.name}, tab ${loc.space.tabs.indexOf(loc.tab) + 1}`;
      this.showToast(`A page in ${where} is waiting for an answer`, 4000);
    }
  }

  navigate(page: Page, url: string, attempt = 0): void {
    page.keptNext = undefined;
    page.url = url;
    page.loading = true;
    page.load = started(page.load, Date.now());
    page.barAway = false;
    this.tickProgress();
    const seq = ++page.navSeq;
    page.navAsked = seq;
    page.navStarted = Date.now();
    // Refused, or done without a load (another place in the same page, "Stay"
    // on "Leave this page?"), it sends no load events: nothing else would end
    // its loading. (A load that was already running carries on.)
    const settle = () => {
      if (page.navAsked !== seq || page.frameLoading || !page.loading) return;
      page.loading = false;
      page.load = finished(page.load, Date.now());
      this.queueChrome();
    };
    this.cdp
      .send("Page.navigate", { url }, page.sessionId)
      .then((r) => {
        if (page.navSeq === seq) page.navStarted = 0;
        // Helium holds requests for a few seconds after launch while its
        // built-in content blocker starts; on a fresh profile the held
        // navigation can be aborted. Retry once nothing newer replaced it.
        const startup = Date.now() - this.startedAt < 20_000;
        const web = /^https?:/i.test(url);
        if (r?.errorText === "net::ERR_ABORTED" && web && !r.isDownload && startup && page.navSeq === seq && attempt < 2 && this.pages.has(page.sessionId)) {
          setTimeout(() => {
            if (page.navSeq === seq) this.navigate(page, url, attempt + 1);
            else settle();
          }, 250);
        } else if (r?.errorText || !r?.loaderId) settle();
      })
      .catch((e) => {
        settle();
        this.showToast(String(e));
      });
    this.queueChrome();
  }

  /** The file `ctl show` is opening, and what to do should the browser download it instead. */
  agentShows: { path: string; declined: () => void } | null = null;

  /** Moves a finished download into the download dir under a name that is free. */
  private finishDownload(guid: string): void {
    const suggested = this.downloads.get(guid) ?? "download";
    this.downloads.delete(guid);
    const from = join(this.opts.downloadStaging, guid);
    try {
      mkdirSync(this.opts.downloadDir, { recursive: true });
      const to = freeName(this.opts.downloadDir, safeFileName(suggested));
      try {
        // Replaces only the empty placeholder freeName just claimed.
        renameSync(from, to);
      } catch (e: any) {
        if (e?.code !== "EXDEV") {
          rmSync(to, { force: true });
          throw e;
        }
        copyFileSync(from, to);
        unlinkSync(from);
      }
      this.showToast(`Saved ${to}`);
    } catch (e) {
      this.showToast(`Download failed: ${e}`);
    }
  }

  private async history(page: Page, delta: number): Promise<void> {
    try {
      await this.inTurn(page, async () => {
        const h = await this.pageHistory(page);
        const entry = h.entries[h.currentIndex + delta];
        if (entry) await this.goHistory(page, entry.id);
      });
    } catch (e) {
      this.opts.log(`history: ${e}`);
    }
  }

  /** Crashed, or being replaced. (A hung renderer is found by `responsive`; a slow server is neither.) */
  private wedged(page: Page): boolean {
    return page.crashed || !!page.recovering;
  }

  /** Whether the page's renderer answers at all (a hung one never does). */
  private async responsive(page: Page, timeoutMs = 1500): Promise<boolean> {
    const probe = this.cdp
      .send("Runtime.evaluate", { expression: "1", returnByValue: true }, page.sessionId)
      .then(() => true, () => false);
    return Promise.race([probe, Bun.sleep(timeoutMs).then(() => false)]);
  }

  /** Navigates; a crashed page, or one whose renderer is hung, is replaced by a fresh one. */
  private go(page: Page, url: string): void {
    if (this.wedged(page)) return void this.recover(page, url);
    this.navigate(page, url);
    this.watchHang(page, page.navSeq, url);
  }

  private reload(page: Page, ignoreCache = false): void {
    if (this.wedged(page)) return void this.recover(page, page.url);
    // Blocked on a dialog, it would reload without asking about unsaved changes.
    if (page.dialog) return;
    page.keptNext = undefined;
    const seq = ++page.navSeq;
    page.navStarted = Date.now();
    // Refused while another reload is swapping the document ("Not attached to an active page"):
    // asked again, as that one may have read the file or page before it last changed.
    const send = (tries: number): void => {
      this.cdp
        .send("Page.reload", { ignoreCache }, page.sessionId)
        .then(() => {
          if (page.navSeq === seq) page.navStarted = 0;
        })
        .catch(async () => {
          await Bun.sleep(150);
          if (page.navSeq !== seq) return;
          if (tries > 1 && this.pages.has(page.sessionId) && !page.crashed && !page.dialog) send(tries - 1);
          else page.navStarted = 0;
        });
    };
    send(8);
    this.watchHang(page, seq, page.url);
  }

  /**
   * A navigation still loading after 8 s on a page whose renderer doesn't
   * answer means a hung page (a busy one answers eventually; a slow server
   * has a responsive renderer): replace it.
   */
  private watchHang(page: Page, seq: number, url: string): void {
    setTimeout(async () => {
      const stuck = () => page.navSeq === seq && (page.loading || page.navStarted !== 0);
      if (!stuck() || page.dialog || !this.pages.has(page.sessionId)) return;
      // Busy pages answer eventually: only two unanswered probes a few
      // seconds apart count as hung. Then it's replaced unless a newer
      // navigation came meanwhile, whether or not it still looks like it's
      // loading (a hung renderer's load can end without the page coming back).
      if (await this.responsive(page, 3000)) return;
      await Bun.sleep(2000);
      if (page.navSeq !== seq || page.dialog || !this.pages.has(page.sessionId)) return;
      if (await this.responsive(page, 3000)) return;
      if (page.navSeq === seq && !page.dialog && !page.recovering && this.pages.has(page.sessionId)) {
        this.showToast("The page stopped responding; opened it again");
        void this.recover(page, url);
      }
    }, 8000);
  }

  /**
   * A crashed page (especially one that crashed mid-navigation) may not
   * come back from a reload, so it's replaced in place by a fresh page
   * (null: it never came). Asked again meanwhile, that page goes to the
   * newer address.
   */
  private recover(page: Page, url: string): Promise<Page | null> {
    const target = this.isPlaceholder(url) ? undefined : url;
    if (page.recovering) {
      page.recovering.placement.url = target;
      return page.recovering.placed;
    }
    const placement: Placement = { kind: "replace", old: page, url: target };
    const placed = this.placePage(placement).then((p) => {
      if (!p) page.recovering = undefined;
      return p;
    });
    page.recovering = { placement, placed };
    return placed;
  }

  /** Closes a page the way a browser does: its beforeunload handler may ask first. */
  private closePage(page: Page): void {
    const loc = this.locate(page);
    if (loc && leaves(loc.tab.root).length === 1) this.closingTabs.set(loc.tab, { kind: "tab", title: pageTitle(page), space: loc.space, tab: this.closedTab(loc.tab) });
    page.closing = true;
    const force = () => this.cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => this.onGone(page));
    this.cdp.send("Page.close", {}, page.sessionId).catch(force);
    // A hung page never answers; close it anyway unless it's asking the user.
    setTimeout(() => {
      if (this.pages.has(page.sessionId) && page.closing && !page.dialog) void force();
    }, 4000);
  }

  private closeTab(tab: Tab): void {
    const pages = leaves(tab.root);
    // A single page asks for itself (its own "Leave this page?").
    if (pages.length === 1) this.closePage(pages[0]!);
    else {
      const closed: Closed = { kind: "tab", title: pageTitle(tab.focused), space: this.locateTab(tab) ?? this.space!, tab: this.closedTab(tab) };
      void this.closeGroup(pages, "tab", closed);
    }
  }

  /** A tab as it is now, to reopen once it's closed: its splits, and what its pages have behind and ahead of them (read now, while they're open). */
  private closedTab(tab: Tab): ClosedTab {
    const node = (n: Node<Page>): SavedNode =>
      n.kind === "leaf"
        ? { url: n.item.keptNext?.entry.url ?? (isBlankUrl(n.item.url) ? "" : n.item.url) }
        : { dir: n.dir, ratio: n.ratio, a: node(n.a), b: node(n.b) };
    const pages = leaves(tab.root);
    const history = pages.map((p) => {
      // On its way to a new address (what it's reopened on): the page it's still on is behind that.
      const going = !p.keptNext && p.navStarted !== 0 ? p.url : null;
      const around = (h: NavHistory) => {
        const at = h.entries[h.currentIndex];
        if (!going || !at || sameUrl(at.url, going)) return keepAround(h, isBlankUrl);
        return keepAround({ entries: [...h.entries.slice(0, h.currentIndex + 1), { id: 0, url: going, title: "" }], currentIndex: h.currentIndex + 1 }, isBlankUrl);
      };
      return Promise.race([this.pageHistory(p).then(around), Bun.sleep(2000).then(() => p.kept)]).catch(() => p.kept);
    });
    // (A tab of another DevTools client's own context would lose that isolation.)
    const foreign = pages.some((p) => !!p.contextId && !!this.defaultContext && p.contextId !== this.defaultContext);
    return { root: node(tab.root), focus: Math.max(0, pages.indexOf(tab.focused)), zoomed: tab.zoomed, history, pos: tab.pos, foreign };
  }

  /** A space's closed tabs: a new tab gets a place beside theirs, not one of theirs (see posAt). */
  private closedIn(space: Space): ClosedTab[] {
    return this.closed.filter((c) => c.space === space).flatMap((c) => (c.kind === "tab" ? [c.tab] : c.tabs));
  }

  /** Keeps what was closed for reopening, and offers to undo it (blank pages aren't worth it). */
  private keepClosed(c: Closed): void {
    if (c.kind !== "tab") {
      const active = c.kind === "space" ? c.tabs[c.active] : undefined;
      c.tabs = c.tabs.filter((t) => !t.foreign);
      if (c.kind === "space") c.active = Math.max(0, active ? c.tabs.indexOf(active) : 0);
    } else if (c.tab.foreign) return;
    const tabs = c.kind === "tab" ? [c.tab] : c.tabs;
    if (tabs.every((t) => isBlank(t.root))) return;
    this.closed.push(c);
    while (this.closed.length > CLOSED_MAX) this.closed.shift();
    const name = truncate(c.title, 40);
    const n = tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`;
    const text = c.kind === "tab" ? `Closed "${name}"` : c.kind === "tabs" ? `Closed ${n}` : `Closed space "${name}" (${n})`;
    c.toast = this.showToast(text, 6000, { label: "Undo", run: () => void this.reopen(c) });
  }

  /** Reopens a closed tab or space (the most recent with none given) where it was, with its pages' histories where they could be read. */
  private reopen(c = this.closed[this.closed.length - 1]): Promise<void> {
    if (!c) return Promise.resolve(void this.showToast("Nothing closed to reopen"));
    const i = this.closed.indexOf(c);
    if (i < 0) return Promise.resolve(); // reopened already
    this.closed.splice(i, 1);
    if (c.toast !== undefined) this.dismissToast(c.toast);
    // One at a time: each goes back to its place among those reopened before it.
    return (this.reopening = this.reopening.then(() => this.reopenNow(c)).catch((e) => this.opts.log(`reopen: ${e}`)));
  }

  private reopening = Promise.resolve();

  private async reopenNow(c: Closed): Promise<void> {
    // Its space comes back too if it's gone (as a closed tab's window does in Chrome).
    const space = c.space;
    if (!this.spaces.includes(space)) {
      space.tabs = [];
      space.active = 0;
      space.recent = [];
      const at = this.spaces.filter((s) => s.pos < space.pos).length;
      this.spaces.splice(at, 0, space);
      if (this.activeSpace >= at && this.spaces.length > 1) this.activeSpace++;
    }
    if (c.kind === "tab") {
      await this.reopenTab(space, c.tab, false);
      if (space.tabs.length === 0) this.dropSpace(space);
      return this.relayoutAndRedraw();
    }
    const tabs: (Tab | null)[] = [];
    for (const ct of c.tabs) tabs.push(await this.reopenTab(space, ct, true));
    const si = this.spaces.indexOf(space);
    if (si < 0) return;
    if (space.tabs.length === 0) this.dropSpace(space);
    else {
      const active = c.kind === "space" ? tabs[c.active] : null;
      if (active && space.tabs.includes(active)) space.active = space.tabs.indexOf(active);
      this.activeSpace = si;
      this.prompt = null;
    }
    this.relayoutAndRedraw();
  }

  /** A space put back for a reopen that brought none of its tabs back goes again (the last one stays). */
  private dropSpace(space: Space): void {
    const si = this.spaces.indexOf(space);
    if (si < 0 || this.spaces.length === 1) return;
    this.spaces.splice(si, 1);
    if (this.activeSpace > si) this.activeSpace--;
  }

  /** Opens a closed tab at its old place in `space`; its pages get back what they had behind and ahead of them. */
  private async reopenTab(space: Space, ct: ClosedTab, background: boolean): Promise<Tab | null> {
    const histories = await Promise.all(ct.history);
    const r = await this.openSavedTab(space, space.tabs.filter((t) => t.pos < ct.pos).length, ct, background);
    if (!r) return null;
    r.tab.pos = ct.pos;
    const pages = leaves(r.tab.root);
    if (pages.length === countLeaves(ct.root)) pages.forEach((p, i) => (p.kept = histories[i]));
    return r.tab;
  }

  /**
   * A page's back/forward list. A reopened page's own starts anew, so what it
   * had when it was closed is termium's to keep, either side of the first
   * address in it: loading all of that again would repeat whatever those
   * addresses do (log out, buy). Each loads only once the person goes to it.
   */
  private async pageHistory(page: Page): Promise<NavHistory> {
    if (!page.kept) return this.cdp.send("Page.getNavigationHistory", {}, page.sessionId);
    const h = await this.ownHistory(page);
    // (On its way to an entry: from there, so quick presses each count, as in the browser's own list.)
    const next = page.keptNext;
    return withKept(h, next?.kept ?? page.kept, isBlankUrl, next?.entry ?? { id: 0, url: page.url, title: page.title }, !!next);
  }

  /** The browser's own list for a page. (Asked just as the page turns into another document, it may refuse for a moment.) */
  private async ownHistory(page: Page): Promise<NavHistory> {
    for (let tries = 1; ; tries++) {
      try {
        return await this.cdp.send("Page.getNavigationHistory", {}, page.sessionId);
      } catch (e) {
        if (tries === 10 || !this.pages.has(page.sessionId)) throw e;
        await Bun.sleep(30);
      }
    }
  }

  /** Goes to an entry of pageHistory. */
  private async goHistory(page: Page, id: number): Promise<void> {
    const list = await this.pageHistory(page);
    if (!list.kept?.has(id)) {
      page.keptNext = undefined;
      await this.cdp.send("Page.navigateToHistoryEntry", { entryId: id }, page.sessionId);
      return;
    }
    const i = list.entries.findIndex((e) => e.id === id);
    const entry = list.entries[i]!;
    // A navigation like one from the address bar (the page it leaves has no part in it). In the
    // browser's list it comes after where the page is, and drops what was ahead: both are kept from now on.
    const next = { entry, kept: keepAround({ entries: list.entries, currentIndex: i }, isBlankUrl) };
    if (page.crashed) {
      page.kept = next.kept;
      return this.go(page, entry.url);
    }
    const from = await this.ownHistory(page);
    page.keptNext = next;
    void this.cdp
      .send("Page.navigate", { url: entry.url }, page.sessionId)
      .catch((e) => ({ errorText: String(e) }))
      .then((res: any) => this.inTurn(page, async () => {
        if (page.keptNext !== next) return; // (another step, or navigation, since)
        page.keptNext = undefined;
        const h = await this.ownHistory(page);
        const at = h.entries[h.currentIndex];
        // (Blocked, a download, an empty answer: the page stayed where it was. One that can't be reached shows its error there.)
        if (!at || (res?.errorText && at.id === from.entries[from.currentIndex]?.id)) return;
        page.kept = { ...next.kept, base: { id: at.id, index: h.currentIndex } };
      }))
      .catch((e) => this.opts.log(`history: ${e}`));
  }

  /** A reopened page's history steps and what they lead to, strictly in order: each goes by what the one before left. */
  private inTurn<T>(page: Page, step: () => Promise<T>): Promise<T> {
    if (!page.kept) return step();
    const turn = (page.keptSteps ?? Promise.resolve()).then(step);
    page.keptSteps = turn.catch(() => {});
    return turn;
  }

  /** A reopened page is on another address: if it went on from where its history is kept around, nothing kept is ahead of it any more. */
  private keptMoved(page: Page): void {
    void this.inTurn(page, async () => {
      if (page.keptNext || !page.kept) return; // (that step settles it: see goHistory)
      const h = await this.ownHistory(page);
      const { base: was, left } = page.kept;
      // Gone back before that entry (to the blank page a tab starts with), then on to another: it's a new list.
      if (was && left && !h.entries.some((e) => e.id === was.id)) return void (page.kept = undefined);
      const base = baseOf(h, page.kept, isBlankUrl);
      if (h.currentIndex < base) return void (page.kept.left = true);
      const at = h.entries[base];
      if (at) page.kept = { ...page.kept, left: false, base: { id: at.id, index: base }, forward: h.currentIndex > base ? [] : page.kept.forward };
    }).catch(() => {});
  }

  /**
   * Quits, asking first (as Chrome does) if a page may have unsaved changes.
   * Pressed again while that very question is showing, it quits; any other
   * prompt (or the question having gone away) means it asks again.
   */
  /**
   * Which terminal is attached: bumped on every attach and detach. Work a
   * key started asynchronously (an unsaved-changes probe, a skip being
   * saved, a restart being checked) belongs to the terminal that pressed
   * it: when it resolves for another terminal (or none), it does nothing and
   * shows nothing.
   */
  private terminalGen = 0;
  /** A ticket for async work started now; `ticket.valid()` is false once another terminal attached (or this one left). */
  ticket(opts: { sameUi?: boolean } = { sameUi: true }): { valid: () => boolean } {
    const gen = this.terminalGen;
    // With sameUi, it's also void once the person has opened anything since
    // (started editing the address, a prompt, help...): what they're doing
    // now isn't replaced by a question they asked earlier.
    const mode = this.mode;
    const prompt = this.prompt;
    return {
      valid: () => gen === this.terminalGen && this.attached && (!opts.sameUi || (mode === this.mode && prompt === this.prompt)),
    };
  }

  private async requestQuit(): Promise<void> {
    const p = this.prompt;
    if (p?.kind === "confirm" && p.tag === "quit") return this.opts.quit();
    const pages = [...this.pages.values()];
    const t = this.ticket();
    const asking = (await Promise.all(pages.map((page) => this.wouldAsk(page)))).filter(Boolean).length;
    if (!t.valid()) return;
    const downloading = this.downloads.size;
    if (asking === 0 && downloading === 0) return this.opts.quit();
    const reasons = [
      asking ? `${asking === 1 ? "a page" : `${asking} pages`} may have unsaved changes` : "",
      downloading ? `${downloading === 1 ? "a download is" : `${downloading} downloads are`} in progress` : "",
    ].filter(Boolean).join(" and ");
    this.prompt = {
      kind: "confirm",
      tag: "quit",
      message: `${reasons[0]!.toUpperCase()}${reasons.slice(1)}. Quit anyway?`,
      onYes: () => this.opts.quit(),
      edit: new LineEdit("", false),
    };
    this.queueChrome();
  }

  /**
   * Closes several pages (a tab's panes, a space) all-or-nothing: if any of
   * them would ask "Leave this page?", termium asks once for the group, and
   * either closes every page or keeps every page.
   */
  private async closeGroup(pages: Page[], what: string, closed: Closed): Promise<void> {
    const guarded: Page[] = [];
    const t = this.ticket();
    for (const page of pages) if (await this.wouldAsk(page)) guarded.push(page);
    if (!t.valid()) return;
    const closeAll = () => {
      // (Nothing asks from here on: they're as good as gone.)
      this.keepClosed(closed);
      for (const page of pages) {
        const tab = this.locate(page)?.tab;
        if (tab) this.closingTabs.delete(tab);
        page.closing = true;
        this.cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => this.onGone(page));
      }
    };
    if (guarded.length === 0) return closeAll();
    this.prompt = {
      kind: "confirm",
      tag: "close",
      message: `${guarded.length === 1 ? "A page" : `${guarded.length} pages`} in this ${what} may have unsaved changes. Close anyway?`,
      onYes: closeAll,
      edit: new LineEdit("", false),
    };
    this.queueChrome();
  }

  /**
   * Whether closing the page would make it ask first: a beforeunload
   * handler in it or any of its frames, on a page the user has interacted
   * with (pages without user activation don't get to ask).
   */
  private async wouldAsk(page: Page): Promise<boolean> {
    const sessions = [page.sessionId, ...[...this.frameOwner].filter(([, p]) => p === page).map(([sid]) => sid)];
    const probe = async (sid: string) => {
      const group = "termium-unload";
      // The page's own JavaScript context in every frame this session
      // renders (cross-origin ones included): enabling Runtime replays the
      // existing contexts.
      const contexts: number[] = [];
      const collect = (p: any, from?: string) => {
        if (from === sid && p.context?.auxData?.isDefault) contexts.push(p.context.id);
      };
      this.cdp.on("Runtime.executionContextCreated", collect);
      try {
        await this.cdp.send("Runtime.enable", {}, sid);
      } finally {
        this.cdp.off("Runtime.executionContextCreated", collect);
        this.cdp.send("Runtime.disable", {}, sid).catch(() => {});
      }
      let guarded = false;
      let activated = false;
      for (const contextId of contexts) {
        try {
          const { result } = await this.cdp.send("Runtime.evaluate", { expression: "window", contextId, objectGroup: group }, sid);
          const { listeners } = await this.cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId }, sid);
          const state = await this.cdp.send(
            "Runtime.evaluate",
            {
              expression: `[typeof window.onbeforeunload === "function",
                navigator.userActivation ? navigator.userActivation.hasBeenActive : true]`,
              contextId,
              returnByValue: true,
            },
            sid,
          );
          const [handler, active] = (state?.result?.value ?? [false, false]) as boolean[];
          if (listeners.some((l: any) => l.type === "beforeunload") || handler) guarded = true;
          if (active) activated = true;
        } catch {
          // A context that went away meanwhile.
        }
      }
      this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: group }, sid).catch(() => {});
      return guarded && activated;
    };
    // Tests stand in for a slow page (a busy renderer) with a delay here.
    if (Number(process.env.TERMIUM_TEST_SLOW_PROBE_MS) > 0) await Bun.sleep(Number(process.env.TERMIUM_TEST_SLOW_PROBE_MS));
    // A page that can't be checked (it's showing a dialog, or busy) might
    // have unsaved changes: count it as one that asks.
    if (page.dialog) return true;
    const one = (sid: string) => Promise.race([probe(sid).catch(() => true), Bun.sleep(1500).then(() => true)]);
    return (await Promise.all(sessions.map(one))).some(Boolean);
  }

  // ---------------------------------------------------------- geometry

  /**
   * A terminal attached: draw everything for it from scratch, at its size.
   * Image ids and positions from an earlier terminal mean nothing to it.
   */
  attach(t: { cols: number; rows: number; cellW: number; cellH: number; pixelMouse: boolean; placeholders: boolean; rgbIds?: boolean; cwd?: string; theme?: string; colors?: TermColors; truecolor?: boolean; leader?: string }): void {
    if (t.cwd) this.cwd = t.cwd;
    TRUECOLOR = !!t.truecolor;
    this.setPalette(resolvePalette(t.theme, t.colors));
    this.noteHint();
    this.leader = t.leader ?? DEFAULT_LEADER;
    // Nothing half-typed on the previous terminal carries over (a pending
    // leader key would turn this one's first key into a command), nor
    // anything it had open that takes keys (the update box, help, address
    // editing, a yes/no question): this terminal starts typing into the
    // page. (A page's own dialog or file chooser stays: the page waits on it.)
    this.resetInput();
    if (this.mode === "update" || this.mode === "help") this.mode = "normal";
    if (this.prompt && (this.prompt.kind === "url" || this.prompt.kind === "rename" || this.prompt.kind === "find" || this.prompt.kind === "confirm")) this.prompt = null;
    this.terminalGen++;
    this.attached = true;
    this.startToasts();
    this.newsSaid = "";
    this.pixelMouse = t.pixelMouse;
    this.placeholders = t.placeholders;
    const shown = new Set(this.tab ? leaves(this.tab.root) : []);
    for (const page of this.pages.values()) {
      page.imageIds = [];
      page.phIds = [];
      page.placed = null;
      // Restart the screencasts, so a frame comes even if the size didn't
      // change (and a frame the previous terminal never acknowledged doesn't
      // hold them up). What the pages about to be drawn have cached may be
      // stale (changed while detached) or of another size: they wait for a
      // fresh frame. Other tabs keep theirs, shown at once on a switch.
      if (shown.has(page)) {
        page.lastFrame = null;
        page.lastCast = undefined;
      }
      page.queuedKey = null;
      page.restartCast = true;
    }
    this.phInUse.clear();
    this.phReleasing = [];
    this.staleImages = [];
    this.icons.reset(); // (the previous terminal's)
    this.phRgb = !!t.rgbIds;
    this.phBase = Math.floor(Math.random() * 0xffff00);
    this.phNext = 1 + Math.floor(Math.random() * PLACEHOLDER_IDS);
    // Ids of our own, unlikely to meet another program's in the same
    // terminal (tmux panes share one): only these are ever deleted.
    this.phHigh = 1 + Math.floor(Math.random() * 255);
    this.nextImage = 1 + Math.floor(Math.random() * 0x7f000000);
    this.cols = t.cols;
    this.rows = t.rows;
    this.cellW = t.cellW;
    this.cellH = t.cellH;
    if (this.chromeless && this.ready && this.hintedFor !== this.leader) this.sayNav(this.chromelessHint(), 4000, true);
    if (this.started) {
      this.relayoutAndRedraw();
      this.repaintSoon();
    }
  }

  /**
   * tmux drops passthrough (our pictures) while it's redrawing a window,
   * which is just when a resize or attach makes us draw everything. With
   * placeholders, send the pictures once more after it has settled; a
   * page that isn't changing wouldn't send another on its own.
   */
  private repaintSoon(): void {
    if (!this.placeholders) return;
    if (this.repaintTimer) clearTimeout(this.repaintTimer);
    this.repaintTimer = setTimeout(() => {
      this.repaintTimer = null;
      this.repaintVisible();
    }, 400);
  }

  /** Sends every visible page's picture again (the client's terminal may have lost them). */
  repaintVisible(): void {
    if (!this.attached || this.closingAll || this.covered()) return;
    for (const page of this.geom.keys()) {
      if (!page.imageIds.length) continue;
      // Whole pictures: patches over what the terminal may have lost would show nothing new.
      page.shown = undefined;
      this.paint(page);
    }
  }

  /** Draws the chrome (and <select> popups) in `p` from now on. */
  private setPalette(p: Palette): void {
    if (JSON.stringify(p) === JSON.stringify(C)) return;
    C = p;
    for (const sid of this.themeScripts.keys()) void this.themeDocument(sid);
  }

  /** The terminal went away: stop drawing and stop the screencasts until one attaches again. */
  detach(): void {
    this.terminalGen++;
    this.attached = false;
    this.holdToasts();
    for (const page of this.pages.values()) page.shown = undefined;
    this.resetInput();
    if (this.prompt?.kind === "find") this.prompt = null;
    this.syncFind();
    if (this.started) this.relayout();
  }

  /**
   * Forgets input state that belongs to a terminal: pending prefix or mode,
   * and lets go of keys and mouse buttons still held on it, telling the
   * pages (their keyup/mouseup would otherwise never come).
   */
  private resetInput(): void {
    this.hover.reset();
    if (this.mode === "prefix" || this.mode === "resize" || this.mode === "spaces") this.mode = "normal";
    this.endHints();
    if (this.mode === "pick") this.cancelPick(false, "detached");
    this.pickRelease = null;
    // Where that terminal's pointer was means nothing in the next one.
    this.pointer = null;
    this.toastPressed = false;
    this.hoverToast(null);
    this.menu = null;
    this.reorder = null;
    this.tabHover = -1;
    this.splitPad = null;
    this.sepHover = null;
    this.preview = null;
    this.sepPress = NO_SEP_PRESS;
    for (const { page, ev } of this.pageKeysDown.values()) {
      if (this.pages.has(page.sessionId)) this.sendKey(page, { ...ev, event: "release" });
    }
    for (const { page, ev } of this.syntheticDown.values()) {
      if (this.pages.has(page.sessionId)) this.domKey(page, { ...ev, event: "release" }, "keyup");
    }
    this.releaseMouse();
    this.paletteHeld.clear();
    this.enterHeld = false;
    this.drag = null;
    this.barDrag = null;
    this.hoverPage = null;
    this.pageKeysDown.clear();
    this.syntheticDown.clear();
  }

  /**
   * Lets go of the mouse buttons held on a page (the terminal or the page's
   * tab went away: their release won't come), telling the page. With
   * `offPage` they're let go well off it, as outside a window: a drag ends,
   * but a button or link pressed isn't clicked (unless it captures the pointer).
   */
  private releaseMouse(offPage = false): void {
    const at = this.mousePressedAt;
    if (this.mouseButtons && at && this.pages.has(at.page.sessionId)) {
      this.pendingMoves.delete(at.page);
      let buttons = this.mouseButtons;
      for (const [bit, name] of [[1, "left"], [2, "right"], [4, "middle"], [8, "back"], [16, "forward"]] as const) {
        if (!(buttons & bit)) continue;
        buttons &= ~bit;
        this.cdp
          .send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: offPage ? -100_000 : at.y, button: name, buttons, clickCount: 1 }, at.page.sessionId)
          .catch(() => {});
      }
    }
    this.mousePressedAt = null;
    this.mouseCapture = null;
    this.mouseButtons = 0;
  }

  /** Drops input queued (before the app was ready) by a terminal that's gone. */
  dropQueuedInput(): void {
    this.early = [];
  }

  setGeometry(cols: number, rows: number, cellW: number, cellH: number): void {
    this.cols = cols;
    this.rows = rows;
    this.cellW = cellW;
    this.cellH = cellH;
    this.menu = null; // placed for the old size
    if (this.started) {
      this.relayout();
      this.fullRedraw();
      this.repaintSoon();
    }
  }

  /** Device pixels per CSS pixel: follows the cell size so web text matches terminal text. */
  get dsf(): number {
    const base = this.opts.scale ?? Math.max(1, Math.round((this.cellH / 19) * 4) / 4);
    return Math.round(base * this.zoom * 100) / 100;
  }

  private get detachedViewport() {
    return { ...DETACHED_VIEWPORT, deviceScaleFactor: this.opts.scale ?? DETACHED_VIEWPORT.deviceScaleFactor };
  }

  private mainCol(): number {
    return ((this.sidebar && !this.chromeless) || this.mode === "spaces") && this.cols >= SIDEBAR_W + 30 ? SIDEBAR_W + 1 : 1;
  }

  private paneArea(): Rect {
    const col = this.mainCol();
    const top = this.chromeless ? 0 : TOP_ROWS;
    return { col, row: top + 1, cols: Math.max(1, this.cols - col + 1), rows: Math.max(1, this.rows - top) };
  }

  /** The address line's row (chromeless: over the top row, while it shows). */
  private barRow(): number {
    return this.chromeless ? 1 : 2;
  }

  /**
   * Turns chromeless mode on or off (null: the other way round); says so
   * on the line over the top.
   */
  setChromeless(on: boolean | null = null): boolean {
    const next = on ?? !this.chromeless;
    if (next !== this.chromeless) {
      this.chromeless = next;
      // (The bars showed any update news so far.)
      this.newsSaid = this.newsKey();
      // (This first: one redraw shows it. Only a hint: anything else said, or a page loading, outranks it.)
      // (With no terminal attached, the next one gets it.)
      if (next) this.hintedFor = "";
      if (next) this.sayNav(this.chromelessHint(), 2500, true);
      else if (this.said?.hint) this.said = null;
      this.relayoutAndRedraw();
    }
    return this.chromeless;
  }

  /** Chromeless from the start for a terminal about to attach (termium --chromeless), which draws it and shows the hint. */
  startChromeless(): void {
    if (this.chromeless) return;
    this.chromeless = true;
    this.hintedFor = "";
  }

  private chromelessHint(): string {
    const full = `Chromeless: Ctrl+L for the address, ${this.leaderLabel()} F shows the bars`;
    return width(full) + 2 <= this.cols ? full : `Ctrl+L: address · ${this.leaderLabel(true)} F: bars`;
  }

  /** The hint counts as shown once it was up for a moment (a page starting to load can replace it before it's even drawn). */
  private noteHint(): void {
    if (this.said?.hint && Date.now() - this.said.hint > 800) this.hintedFor = this.leader;
  }

  /** The leader the hint last named (termium --chromeless: with the first page's title, or its first address box): another terminal's may be another key. */
  private hintedFor = "";

  /** Chromeless: a page finished loading (a blank one has nothing to say). */
  private sayTitle(page: Page): void {
    if (!displayUrl(page)) return;
    if (this.said?.tab === page && this.saidShows()) return this.sayTab();
    const title = pageTitle(page);
    this.noteHint();
    if (this.hintedFor === this.leader) return void this.sayNav(title, 1500);
    const hint = ` · ${this.leaderLabel()} F shows the bars`;
    this.sayNav(truncate(title, Math.max(8, this.cols - width(hint) - 2)) + hint, 3000, true);
  }

  /** Chromeless: something needs the address line for now (something to say, a loading bar, a question, a key prefix). */
  private stripWanted(): boolean {
    const p = this.prompt;
    // (Spaces mode shows the sidebar, unless the terminal is too narrow for it.)
    const spaces = this.mode === "spaces" && this.mainCol() === 1;
    // (A crashed page's picture looks alive: the line, with its ✖, stays.)
    return this.saidShows() || this.barShows() || (!!p && p.kind !== "url") || this.mode === "prefix" || this.mode === "resize" || this.mode === "pick" || spaces || !!this.focused?.crashed;
  }

  private saidShows(): boolean {
    return !!this.said && this.said.until > Date.now();
  }

  /** The chromeless line shows only for something said or a loading bar: it came by itself, so it has nothing to click (see chromeClick). */
  private stripIsSaid(): boolean {
    const p = this.prompt;
    return (!p || p.kind === "url") && this.mode !== "prefix" && this.mode !== "resize" && this.mode !== "spaces" && this.mode !== "pick" && !this.focused?.crashed;
  }

  /** Chromeless: the line over the top row, with the focused page's loading bar along its bottom edge. */
  private stripLine(col: number, w: number): string {
    return this.stripIsSaid() ? this.saidLine(col, w) : this.drawUrlBar(col, w, 1);
  }

  /** Chromeless: what's said (or that the page is loading), with the whole top row to itself. */
  private saidLine(col: number, w: number): string {
    const look = this.progressLook(w);
    this.progressDrawn = look.key;
    this.barDrawn = this.focused?.barAway ? { cells: 0, hex: "" } : look;
    const text = this.saidShows() ? this.said!.text : this.focused?.loading ? "◌ Loading…" : "";
    const line = at(1, col) + bg(C.background) + fg(C.orange) + fit(` ${text} `, w) + RESET;
    return this.focused?.barAway ? line : underline(line, look.cells, look.hex);
  }

  /** Chromeless: the focused page's loading bar shows (until a click puts the line away, or LINE_MS). */
  private barShows(): boolean {
    const page = this.focused;
    // (Link hints label what's in the top row too: the line isn't over them.)
    return !!page && this.mode !== "hints" && !page.barAway && !!bar(page.load, Date.now());
  }

  /** The update news (and what it was about) the chromeless line last showed. */
  private newsSaid = "";

  private newsKey(): string {
    return this.updateBox && this.updatesShown ? `${this.updateBox.state} ${this.updateBox.tag}` : "";
  }

  /** Chromeless, update news has no bar to stay in: the line over the top says it once (then it's in the Ctrl+B line). */
  private sayNews(): void {
    const key = this.newsKey();
    if (!this.chromeless || key === this.newsSaid || (key && (this.saidShows() || this.mode !== "normal" || this.prompt))) return;
    this.newsSaid = key;
    const text = this.notice(this.cols - this.mainCol() - 1).text.trim();
    if (text) this.say(text, 6000);
  }

  /** Recomputes pane geometry and fixes every page's viewport and screencast. */
  relayout(): void {
    // A menu is about what was shown when it opened (a tab, its panes): another tab now, it goes.
    if (this.menu && this.menuTab !== this.tab) this.menu = null;
    this.syncPrompt();
    this.noteShown();
    this.geom.clear();
    this.seps = [];
    const tab = this.tab;
    const visible = new Set<Page>();
    if (tab && this.attached) {
      // (A zoomed pane keeps its header, except chromeless: there it fills the terminal. No scrollbar then either.)
      const multi = leaves(tab.root).length > 1 && !(tab.zoomed && this.chromeless);
      const root = tab.zoomed ? leaf(tab.focused) : tab.root;
      const { panes, seps } = computeLayout(root, this.paneArea(), multi, !this.chromeless);
      for (const p of panes) {
        this.geom.set(p.item, p);
        if (p.content.cols > 0 && p.content.rows > 0) visible.add(p.item);
      }
      this.seps = tab.zoomed ? [] : seps;
    }
    // Panes or dividers moved: what the pointer was on (an arrow, a divider) may be elsewhere now; it shows again on the next move.
    const key = [...[...this.geom.values()].map((g) => g.rect), ...this.seps.map((x) => x.rect)]
      .map((r) => `${r.col},${r.row},${r.cols},${r.rows}`).join(";");
    if (key !== this.layoutKey) {
      this.layoutKey = key;
      const shown = !!this.preview && !this.preview.menu;
      if (this.splitPad || this.sepHover) this.queueChrome();
      this.splitPad = null;
      this.sepHover = null;
      if (shown) {
        this.preview = null;
        setTimeout(() => this.fullRedraw(), 0);
      }
    }
    // (Another tab may be laid out just the same: its panes and dividers aren't the ones pointed at.)
    if (this.preview && !this.geom.has(this.preview.page)) this.preview = null;
    if (this.splitPad && !this.geom.has(this.splitPad.page)) this.splitPad = null;
    if (this.sepHover && !this.seps.some((x) => x.split === this.sepHover)) this.sepHover = null;
    if (this.drag && !this.seps.some((x) => x.split === this.drag!.sep.split)) this.drag = null;
    // The page a button is held on isn't shown any more, so it wouldn't get the release either.
    if (this.mouseCapture && !visible.has(this.mouseCapture)) this.releaseMouse(true);
    for (const page of this.pages.values()) {
      if (visible.has(page)) this.showPage(page);
      else this.hidePage(page);
    }
    // Hints drawn for another pane size or pixel ratio (or a page no longer shown) are gone.
    if (this.hintState && this.hintShape(this.hintState.page) !== this.hintState.shape) this.endHints();
  }

  private showPage(page: Page): void {
    const g = this.geom.get(page)!;
    const devW = g.content.cols * this.cellW;
    const devH = g.content.rows * this.cellH;
    const dsf = this.dsf;
    // (Rounded up: its pictures are never smaller than the pane, and what's over is cut off. See paint.)
    const w = Math.max(1, Math.ceil(devW / dsf));
    const h = Math.max(1, Math.ceil(devH / dsf));
    page.css = { w, h, dsf };
    // The most a screencast frame may measure. Zoomed out, that's what sizes it (one factor for both sides, the
    // smaller of the two): a pixel more, or the other side could end a pixel short of the pane.
    const spare = dsf < 1 ? 1 : 0;
    page.casting = { w: devW + spare, h: devH + spare };
    const key = `${w}x${h}@${dsf}/${devW}x${devH}`;
    if (page.queuedKey === key) return;
    page.queuedKey = key;
    const seq = page.frameSeq;
    void this.serial(page, () => this.applyViewport(page)).then(() => {
      if (page.casting && !sameSize(page.appliedCast, page.casting) && page.queuedKey === key && this.geom.has(page)) {
        // The screencast didn't start (the page was between documents, just
        // after a crash or replacement: "not attached to an active page").
        // Without a retry it never would, and the pane would never update.
        if ((page.castRetries = (page.castRetries ?? 0) + 1) <= 20) {
          page.queuedKey = null;
          setTimeout(() => {
            if (this.geom.has(page) && this.pages.has(page.sessionId) && page.queuedKey === null) this.showPage(page);
          }, 300);
          return;
        }
      } else {
        page.castRetries = 0;
      }
      // Static pages may not produce a frame on their own; grab one.
      setTimeout(() => {
        if (page.frameSeq === seq && this.geom.has(page)) void this.snapshot(page);
      }, 250);
    });
  }

  /**
   * Runs a page's viewport changes, screencast restarts and screenshots one
   * at a time: a viewport change sent while a screenshot is being taken can
   * be undone when the screenshot finishes. Each step is bounded so a hung
   * page can't stall the queue for good.
   */
  private serial(page: Page, job: () => Promise<unknown>): Promise<void> {
    const run = () => Promise.race([job(), Bun.sleep(5000)]);
    const next = page.ops.then(run).then(
      () => {},
      (e) => this.opts.log(`page ${page.targetId}: ${e}`),
    );
    page.ops = next;
    return next;
  }

  /** Gives the browser the page's wanted viewport and screencast size, and checks it took. */
  private async applyViewport(page: Page): Promise<void> {
    const sid = page.sessionId;
    const want = page.css;
    // Applied before, but another DevTools client (an agent's Puppeteer or
    // Playwright) may have changed it meanwhile: checked again.
    if (want && sameSize(page.appliedCss, want) && !(await this.viewportIs(page, want))) page.appliedCss = null;
    if (want && !sameSize(page.appliedCss, want)) {
      page.viewportAt = Date.now();
      page.awaitingShape = true;
      let took = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        await this.cdp.send("Emulation.setDeviceMetricsOverride", {
          width: want.w,
          height: want.h,
          deviceScaleFactor: want.dsf,
          mobile: false,
          // A desktop-sized screen around the page.
          screenWidth: Math.max(want.w, 1920),
          screenHeight: Math.max(want.h + 120, 1080),
        }, sid);
        // A busy page can drop the change: confirm it and send it again if not.
        if ((took = await this.viewportIs(page, want))) break;
        await Bun.sleep(80 * (attempt + 1));
      }
      page.appliedCss = want;
      if (!took) await this.holdsForeignSize(page, want);
      else this.clearForeign(page);
      // (window.outerWidth/outerHeight stay at the headless window's size:
      // resizing that window shrinks the captured frames. See README.)
    }
    const cast = page.casting;
    if (cast && (!sameSize(page.appliedCast, cast) || page.restartCast)) {
      page.restartCast = false;
      page.viewportAt = Date.now();
      page.awaitingShape = true;
      if (page.appliedCast) await this.cdp.send("Page.stopScreencast", {}, sid).catch(() => {});
      page.appliedCast = null; // until it has started (a failed start is retried: see showPage)
      // Tests make the first few starts fail, as Chrome's do mid-replacement.
      if (Number(process.env.TERMIUM_TEST_FAIL_CASTS) > App.failedCasts++) throw new Error("Page.startScreencast: test failure");
      await this.cdp.send("Page.startScreencast", { format: "png", maxWidth: cast.w, maxHeight: cast.h, everyNthFrame: 1 }, sid);
      page.appliedCast = cast;
    }
  }

  /**
   * The page was resized. If it's shown and no longer termium's size,
   * another DevTools client changed it (Puppeteer's default 800x600,
   * setViewport, or its override going away as it disconnects): termium
   * puts its own back (see holdsForeignSize for when that client's
   * override holds). Hidden pages are checked when they're shown.
   */
  private sizeChanged(page: Page): void {
    if (page.sizeCheck) return;
    page.sizeCheck = setTimeout(async () => {
      page.sizeCheck = undefined;
      // Not shown (no terminal, or another tab): it keeps the size it had.
      if ((!this.attached || !this.geom.has(page)) && this.pages.has(page.sessionId)) return void this.keepDetachedSize(page);
      const css = page.css;
      if (!css || !this.geom.has(page) || !this.pages.has(page.sessionId)) return;
      if (page.actual) return void this.checkForeign(page);
      const size = await this.pageSize(page);
      if (!size || (Math.abs(size.w - css.w) <= 1 && Math.abs(size.h - css.h) <= 1) || page.css !== css) return;
      const since = Date.now() - (page.reassertedAt ?? 0);
      if (since < 1000) return void this.trailingSizeCheck(page, 1000 - since);
      page.reassertedAt = Date.now();
      this.opts.log(`page ${page.num}: resized to ${size.w}x${size.h} by another client; restoring ${css.w}x${css.h}`);
      this.reassertViewport(page);
    }, 150);
  }

  /**
   * A page not shown (no terminal attached, or a tab in the background)
   * keeps the size it had (its last pane's, or 1280x800 if it never had one). Another DevTools client letting go of its
   * own size leaves it at the headless window's: that size is put back.
   */
  private async keepDetachedSize(page: Page): Promise<void> {
    const css = page.css;
    // (A background tab never shown yet has no size of its own: it gets one when shown.)
    if (!css && this.attached) return;
    const want = css ? { width: css.w, height: css.h, deviceScaleFactor: css.dsf } : this.detachedViewport;
    const size = await this.pageSize(page);
    if (!size || (this.attached && this.geom.has(page)) || (Math.abs(size.w - want.width) <= 1 && Math.abs(size.h - want.height) <= 1)) return;
    // Put back at most once a second; a change meanwhile (a client letting go
    // just after setting its size) is checked again then, never dropped.
    const since = Date.now() - (page.reassertedAt ?? 0);
    if (since < 1000) return void this.trailingSizeCheck(page, 1000 - since);
    page.reassertedAt = Date.now();
    this.opts.log(`page ${page.num}: resized to ${size.w}x${size.h} while detached; restoring ${want.width}x${want.height}`);
    const put = () =>
      this.cdp.send("Emulation.setDeviceMetricsOverride", { ...DETACHED_VIEWPORT, ...want, mobile: false }, page.sessionId).catch(() => {});
    await put();
    if (!(await this.lostPixelRatio(page, size, want)) || page.css !== css || (this.attached && this.geom.has(page))) return;
    void this.cdp.send("Emulation.clearDeviceMetricsOverride", {}, page.sessionId).catch(() => {});
    await put();
  }

  /**
   * Put back after another client let go, an override the browser already
   * has gives the page its size but not its pixel ratio (until it's cleared
   * and set anew). Clearing would take a viewport from a client still
   * connected, so only a page nobody holds counts: one that was at its own
   * window's size (`was`), less the frame, and took the size it was given.
   */
  private async lostPixelRatio(
    page: Page,
    was: { w: number; h: number },
    want: { width: number; height: number; deviceScaleFactor: number },
  ): Promise<boolean> {
    // (The size can take most of a second to land on a tab behind another one, or on a busy page.)
    for (const end = Date.now() + 3000; Date.now() < end; await Bun.sleep(50)) {
      const probe = this.cdp
        .send("Runtime.evaluate", { expression: "[innerWidth, innerHeight, devicePixelRatio, outerWidth, outerHeight]", returnByValue: true }, page.sessionId)
        .then((r) => (r?.result?.value ?? []) as number[])
        .catch((): number[] => []);
      const [w = 0, h = 0, dpr = 0, outerW, outerH] = await Promise.race([probe, Bun.sleep(1000).then((): number[] => [])]);
      if (outerW === undefined || outerH === undefined) continue; // busy
      const frame = { w: outerW - was.w, h: outerH - was.h };
      if (frame.w < 0 || frame.w > 40 || frame.h < 0 || frame.h > 160) return false;
      if (Math.abs(w - want.width) <= 1 && Math.abs(h - want.height) <= 1) return Math.abs(dpr - want.deviceScaleFactor) >= 0.02;
      if (w !== was.w || h !== was.h) return false; // another client's size by now
    }
    return false;
  }

  /** Looks at a page's size again in `ms` (once, however many changes come meanwhile). */
  private trailingSizeCheck(page: Page, ms: number): void {
    if (page.sizeRecheck) return;
    page.sizeRecheck = setTimeout(() => {
      page.sizeRecheck = undefined;
      if (this.pages.has(page.sessionId)) this.sizeChanged(page);
    }, ms + 50);
  }

  /** Sends the page its viewport again (another DevTools client changed it). */
  private reassertViewport(page: Page): void {
    page.appliedCss = null;
    page.queuedKey = null;
    if (this.geom.has(page)) this.showPage(page);
  }

  /** The page's size as it reports it, in CSS px (null if it doesn't answer). */
  private async pageSize(page: Page): Promise<{ w: number; h: number } | null> {
    const probe = this.cdp
      .send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }, page.sessionId)
      .then((r) => {
        const [w, h] = (r?.result?.value ?? []) as number[];
        return typeof w === "number" && typeof h === "number" ? { w, h } : null;
      })
      .catch(() => null);
    return Promise.race([probe, Bun.sleep(1000).then(() => null)]);
  }

  /**
   * termium's viewport didn't take: another DevTools client holds the page
   * at its own size (its override outranks termium's while it stays
   * connected, and the screencast doesn't say so). The page is shown at
   * that size, stretched to the pane, with the mouse mapped to match,
   * until that client lets go; then termium's size is put back.
   */
  private async holdsForeignSize(page: Page, want: { w: number; h: number }): Promise<void> {
    const size = await this.pageSize(page);
    if (!size || (Math.abs(size.w - want.w) <= 1 && Math.abs(size.h - want.h) <= 1)) return this.clearForeign(page);
    // A page busy loading can miss it too (its old document answers, at the
    // old size): tried again a moment later, and while it's loading, again
    // until it has loaded (up to 15 s).
    if (!page.actual) {
      const loading = page.loading || page.navigating || page.navStarted !== 0;
      if (loading) page.loadingTries = (page.loadingTries ?? 0) + 1;
      else page.foreignTries = (page.foreignTries ?? 0) + 1;
      if (loading ? page.loadingTries! <= 30 : page.foreignTries! < 2) {
        setTimeout(() => {
          if (this.pages.has(page.sessionId) && !page.actual) this.reassertViewport(page);
        }, 500);
        return;
      }
    }
    page.foreignTries = page.loadingTries = 0;
    const known = page.actual;
    page.actual = size;
    if (known && known.w === size.w && known.h === size.h) return;
    this.opts.log(`page ${page.num}: another DevTools client holds it at ${size.w}x${size.h}`);
    if (page === this.focused) this.showToast(`Another DevTools client set this page to ${size.w}x${size.h}; termium's size comes back when it disconnects`, 5000);
    page.foreignTimer ??= setInterval(() => void this.checkForeign(page), 1500);
  }

  private async checkForeign(page: Page): Promise<void> {
    // Gone, or no longer shown (it's checked again when it is).
    if (!this.pages.has(page.sessionId) || !this.geom.has(page) || !page.css) return this.clearForeign(page);
    const size = await this.pageSize(page);
    const css = page.css;
    if (!size || !page.actual) return;
    if (Math.abs(size.w - css.w) <= 1 && Math.abs(size.h - css.h) <= 1) {
      this.opts.log(`page ${page.num}: back to termium's size`);
      this.clearForeign(page);
    } else if (size.w !== page.actual.w || size.h !== page.actual.h) {
      // That client let go (or changed it again): termium's size, if it takes.
      this.opts.log(`page ${page.num}: now ${size.w}x${size.h}; restoring ${css.w}x${css.h}`);
      page.actual = size;
      this.reassertViewport(page);
    } else if ((page.foreignPolls = (page.foreignPolls ?? 0) + 1) % 4 === 0) {
      // Unchanged: tried again now and then all the same, in case it was let go unseen.
      this.reassertViewport(page);
    }
  }

  private clearForeign(page: Page): void {
    if (page.foreignTimer) clearInterval(page.foreignTimer);
    page.foreignTimer = undefined;
    page.actual = undefined;
    page.foreignTries = page.loadingTries = page.foreignPolls = 0;
  }

  /** Whether the page reports the viewport it was given (unknown, e.g. a page in a dialog, counts as yes). */
  private async viewportIs(page: Page, want: { w: number; h: number; dsf: number }): Promise<boolean> {
    const probe = this.cdp
      .send("Runtime.evaluate", { expression: "[innerWidth, innerHeight, devicePixelRatio]", returnByValue: true }, page.sessionId)
      .then((r) => {
        const [w, h, dpr] = (r?.result?.value ?? []) as number[];
        return Math.abs((w ?? 0) - want.w) <= 1 && Math.abs((h ?? 0) - want.h) <= 1 && Math.abs((dpr ?? 0) - want.dsf) < 0.02;
      })
      .catch(() => true);
    return Promise.race([probe, Bun.sleep(1000).then(() => true)]);
  }

  private hidePage(page: Page): void {
    if (page.casting) {
      page.casting = null;
      page.queuedKey = null;
      void this.serial(page, async () => {
        if (page.casting) return; // shown again meanwhile
        page.appliedCast = null;
        await this.cdp.send("Page.stopScreencast", {}, page.sessionId).catch(() => {});
      });
    }
    if (page.imageIds.length) {
      this.staleImages.push(...page.imageIds);
      page.imageIds = [];
      page.placed = null;
    }
    page.shown = undefined;
    this.releasePlaceholder(page);
  }

  /** Deletes every picture of ours on screen (never another program's). */
  private deleteOwnImages(): string {
    for (const page of this.pages.values()) {
      this.staleImages.push(...page.imageIds);
      page.imageIds = [];
      page.placed = null;
      page.shown = undefined;
    }
    return this.takeStale();
  }

  /**
   * Deletes for pictures that went off screen; goes after what replaces
   * them, in the same update. With placeholders (tmux) a delete would
   * reach the terminal at once while tmux still shows the old cells, so
   * there they're sent a little later instead, and the old ids stay
   * reserved until then.
   */
  private takeStale(): string {
    if (this.placeholders) {
      this.scheduleStale();
      return "";
    }
    const ids = this.staleImages.splice(0);
    return ids.map(deleteImage).join("");
  }

  private scheduleStale(): void {
    if (this.staleTimer || (!this.staleImages.length && !this.phReleasing.length)) return;
    this.staleTimer = setTimeout(() => {
      this.staleTimer = null;
      const ids = this.staleImages.splice(0);
      for (const i of this.phReleasing.splice(0)) this.phInUse.delete(i);
      if (ids.length && this.attached) out(ids.map(deleteImage).join(""));
    }, 300);
  }

  /** The 24-bit colour standing for placeholder index i. */
  private phColour(i: number): number {
    return this.phRgb ? ((this.phBase + i) % 0xffffff) + 1 : i;
  }

  /** Wraps one update so the terminal shows it at once (unless a full redraw already does). */
  private sync(s: string): string {
    return this.redrawing ? s : SYNC_START + s + SYNC_END;
  }

  /**
   * A free placeholder image id (a 256-colour index). Handed out round
   * robin, so cells still showing a page that just went away don't pick up
   * the next page's picture before they're redrawn.
   */
  private placeholderIds(page: Page, n: number): number[] | null {
    while (page.phIds.length > n) this.phReleasing.push(page.phIds.pop()!);
    while (page.phIds.length < n) {
      let found = 0;
      for (let i = 0; i < PLACEHOLDER_IDS && !found; i++) {
        const id = ((this.phNext - 1 + i) % PLACEHOLDER_IDS) + 1;
        if (this.phInUse.has(id)) continue;
        this.phInUse.add(id);
        this.phNext = (id % PLACEHOLDER_IDS) + 1;
        found = id;
      }
      if (!found) return null;
      page.phIds.push(found);
    }
    return page.phIds;
  }

  private releasePlaceholder(page: Page): void {
    // Freed once their pictures are deleted (see takeStale).
    this.phReleasing.push(...page.phIds);
    page.phIds = [];
    this.scheduleStale();
  }

  private snapshot(page: Page): Promise<void> {
    return this.serial(page, async () => {
      const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
      if (page.frameSeq === 0 || !page.lastFrame) {
        page.lastFrame = data;
        this.paint(page);
      }
    });
  }

  private onFrame(p: any, sid: string | undefined): void {
    const page = sid ? this.pages.get(sid) : undefined;
    if (!page) return;
    // Any frame may mean it scrolled, even one that isn't painted (at HiDPI,
    // one with the same picture as the last).
    if (this.geom.get(page)?.bar) this.trackScroll(page);
    const m = p.metadata;
    // Just after a resize or a restarted screencast (until a frame of the new
    // shape comes, for 2 s at most), a frame of the viewport as it was can
    // come: its metadata says another size, or it already gives the new size
    // but the picture has the old shape. Such frames are dropped; the right
    // one follows. Outside that window, every frame is shown.
    // (While another DevTools client holds the page at its own size, frames
    // of that size are right too: termium trying its own size now and then
    // mustn't freeze the pane.)
    const recent = Date.now() - (page.viewportAt ?? 0) < 2000;
    const sizes = page.css ? [page.css, ...(page.actual ? [page.actual] : [])] : [];
    const fits = sizes.some((s) => frameFits(p.data, s));
    if (page.awaitingShape && (!recent || fits)) page.awaitingShape = false;
    const otherSize = !!(m && sizes.length && sizes.every((s) => Math.abs(m.deviceWidth - s.w) > 1 || Math.abs(m.deviceHeight - s.h) > 1));
    if (page.css && recent && (otherSize || (page.awaitingShape && !fits))) {
      this.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sid).catch(() => {});
      return;
    }
    if (page.css && page.css.dsf > 1.01) {
      // Taking a screenshot can itself produce a screencast frame with the
      // same picture; only a frame that differs from the last one is a change.
      if (p.data === page.lastCast) {
        this.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sid).catch(() => {});
        return;
      }
      page.lastCast = p.data;
      // Screencast frames come at CSS-pixel size whatever the scale factor,
      // which is blurry on HiDPI. There a frame only says "something
      // changed": take a full-resolution screenshot instead.
      this.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sid).catch(() => {});
      page.frameSeq++;
      this.captureSharp(page);
      return;
    }
    page.lastFrame = p.data;
    page.frameSeq++;
    // Ack once the terminal has taken the frame, so the browser only
    // produces frames as fast as the terminal can show them.
    const ack = () => this.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sid).catch(() => {});
    if (!this.paint(page, ack)) ack();
  }

  private capturing = new Set<Page>();
  private captureAgain = new Set<Page>();

  /**
   * One full-resolution capture at a time per page; changes during it
   * trigger one more. A capture can come back with the picture from just
   * before the change it's for, and no frame may follow to say so: once
   * changes stop, one last look (`again`) makes sure what's shown is the
   * latest. The same picture as before is sent no more.
   */
  private captureSharp(page: Page, again = false): void {
    clearTimeout(page.lastLook);
    if (this.capturing.has(page)) {
      this.captureAgain.add(page);
      return;
    }
    this.capturing.add(page);
    let changed = false; // (a capture that failed or hung isn't: a crashed page would be tried forever)
    void this.serial(page, async () => {
      const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, page.sessionId);
      if (again && data === page.lastFrame) return;
      changed = true;
      await new Promise<void>((resolve) => {
        page.lastFrame = data;
        if (!this.paint(page, resolve)) resolve();
      });
    }).finally(() => {
        this.capturing.delete(page);
        if (!this.pages.has(page.sessionId)) return void this.captureAgain.delete(page);
        if (this.captureAgain.delete(page)) this.captureSharp(page);
        else if (changed) {
          page.lastLook = setTimeout(() => {
            // (With a dialog open, a capture hangs until it's answered.)
            if (page.crashed || page.dialog) return;
            if (this.attached && this.geom.has(page) && this.pages.has(page.sessionId)) this.captureSharp(page, true);
          }, 150);
        }
      });
  }

  /** Draws the page's latest frame into its pane; false if there was nothing to draw. */
  private paint(page: Page, done?: () => void): boolean {
    const g = this.geom.get(page);
    if (!g || !page.lastFrame || this.covered() || this.closingAll || page === this.panelPage) return false;
    const r = g.content;
    if (r.cols < 1 || r.rows < 1) return false;
    if (this.placeholders) return this.paintPlaceholders(page, r, done);
    const frame = page.lastFrame;
    // Under the chromeless address line, the picture's top row is left out (the rest stays where it was).
    const skip = this.underStrip(r) ? 1 : 0;
    if (r.rows - skip < 1) {
      // A one-row pane: nothing of it shows meanwhile.
      page.shown = undefined;
      this.staleImages.push(...page.imageIds);
      page.imageIds = [];
      page.placed = null;
      out(this.sync(this.takeStale() + this.cursorSeq()));
      return false;
    }
    // An open menu or a split preview over the pane: the picture goes around it (it would hide the text).
    const whole: Rect = { ...r, row: r.row + skip, rows: r.rows - skip };
    let pieces = [whole];
    for (const hole of this.holes()) pieces = pieces.flatMap((p) => around(p, hole));
    const cut = pieces.length !== 1 || pieces[0] !== whole;
    // At a fractional scale factor a frame can be a pixel or two more than the pane (see showPage): it's
    // shown pixel for pixel without them, not squeezed.
    const size = pngSize(frame);
    const grid = { w: r.cols * this.cellW, h: r.rows * this.cellH };
    const over = size ? [size.w - grid.w, size.h - grid.h] : [];
    const covers = size !== null && over.every((n) => n >= 0 && n < this.dsf + 1);
    const part = covers && over.some((n) => n > 0) ? grid : undefined;
    const shownSize = part ?? size;
    const height = part?.h ?? pngHeight(frame);
    // Patches need such a frame, and a pane nothing lies over. It's decoded now only to compare with what
    // the pane shows; a frame that goes whole is decoded once the terminal has taken it (and the browser
    // has its ack), to compare the next with. While changes cost about a full frame (a video, scrolling),
    // only one frame in eight is kept for that (patches are tried again on the next): decoding every one
    // slows the frame rate.
    const fits = !cut && covers;
    const probe = !page.costly || page.costly.frames++ % 8 === 0;
    const raster = fits && this.patchable(page, r) ? decodePng(Buffer.from(frame, "base64")) : null;
    const patches = raster && this.paintChanges(page, r, raster, skip);
    if (patches !== null) {
      // Nothing changed (a screenshot's frame, say): nothing to send.
      if (!patches && !this.staleImages.length) done?.();
      else out(this.sync(patches + this.takeStale() + this.cursorSeq()), done);
      return true;
    }
    const id = this.newImageId();
    // New picture placed first, old one (and the patches over it) deleted after, in one synchronized update.
    const replaces = page.imageIds[0] ?? null;
    this.staleImages.push(...page.imageIds.slice(1));
    const draw = cut && shownSize
      ? drawImagePieces(frame, id, replaces, pieces.map((p) => {
          const x = Math.round(((p.col - r.col) * shownSize.w) / r.cols);
          const y = Math.round(((p.row - r.row) * shownSize.h) / r.rows);
          const w = Math.max(1, Math.round(((p.col - r.col + p.cols) * shownSize.w) / r.cols) - x);
          const h = Math.max(1, Math.round(((p.row - r.row + p.rows) * shownSize.h) / r.rows) - y);
          return { ...p, x, y, w, h };
        }))
      : drawImage(frame, id, replaces, whole.row, r.col, r.cols, whole.rows, skip ? Math.round(height / r.rows) : 0, undefined, part);
    page.shown = raster && probe ? { raster, base: id, patches: new Map() } : undefined;
    const keep = fits && probe && !raster;
    out(this.sync(draw + this.takeStale() + this.cursorSeq()), () => {
      done?.();
      if (!keep) return;
      // After the browser has been asked for the next frame (that goes on in promise callbacks).
      setImmediate(() => {
        // Still this picture on screen (not hidden, redrawn or replaced meanwhile)?
        if (page.shown || page.imageIds[0] !== id) return;
        const decoded = decodePng(Buffer.from(frame, "base64"));
        if (decoded) page.shown = { raster: decoded, base: id, patches: new Map() };
      });
    });
    page.imageIds = [id];
    page.placed = { ...r };
    page.placedHeight = height;
    page.placedPart = part;
    return true;
  }

  /** The pane still shows the picture patches would go over, at the same place. */
  private patchable(page: Page, r: Rect): boolean {
    const p = page.placed;
    return !!page.shown && page.shown.base === page.imageIds[0] &&
      !!p && p.row === r.row && p.col === r.col && p.cols === r.cols && p.rows === r.rows;
  }

  private newImageId(): number {
    const id = this.nextImage++;
    if (this.nextImage > 0xfffffff0) this.nextImage = 1;
    return id;
  }

  /**
   * Only what changed (issue #5): each tile of the frame that differs from
   * what the pane shows goes as a small picture over the full frame, one
   * per tile (replacing that tile's earlier one). Null when a full frame
   * should go instead: the two can't be compared, or so much changed
   * (scrolling, a new page) that it costs about as much and the patches
   * would pile up. The pane's top `skip` rows are left out (see underStrip).
   */
  private paintChanges(page: Page, r: Rect, raster: Raster, skip: number): string | null {
    const shown = page.shown!;
    const tiles = changedTiles(shown.raster, raster, r.cols, r.rows, this.cellW, this.cellH);
    if (!tiles) return null;
    const total = tileCount(r.cols, r.rows, this.cellW, this.cellH);
    const fresh = tiles.filter((t) => !shown.patches.has(t.index)).length;
    if (tiles.length > total / 2 || shown.patches.size + fresh > (total * 3) / 4) {
      page.costly = { frames: 1 }; // (scrolling, a big video: likely so for the next frames too)
      return null;
    }
    // A patch only covers what's under it: where the new picture isn't opaque, the old one would show through.
    if (!tiles.every((t) => opaque(raster, t))) return null;
    // (A tile all under the address line: there's nowhere to place it.)
    if (tiles.some((t) => t.row === 0 && t.rows <= skip)) return null;
    // (Small pictures: worth compressing harder than a whole frame.) Given
    // up as soon as they'd cost more than half of it.
    const data: string[] = [];
    let bytes = 0;
    for (const t of tiles) {
      data.push(encodeRegion(raster, t.x, t.y, t.w, t.h, 6).toString("base64"));
      bytes += data[data.length - 1]!.length;
      if (bytes > page.lastFrame!.length / 2) {
        page.costly = { frames: 1 };
        return null;
      }
    }
    page.costly = undefined;
    let s = "";
    tiles.forEach((t, i) => {
      const id = this.newImageId();
      const over = t.row === 0 ? skip : 0;
      s += drawImage(data[i]!, id, null, r.row + t.row + over, r.col + t.col, t.cols, t.rows - over, over * this.cellH, BELOW_CELLS);
      const old = shown.patches.get(t.index);
      if (old !== undefined) {
        this.staleImages.push(old);
        const k = page.imageIds.indexOf(old);
        if (k > 0) page.imageIds.splice(k, 1);
      }
      shown.patches.set(t.index, id);
      page.imageIds.push(id);
    });
    shown.raster = raster;
    return s;
  }

  /**
   * The chromeless address line came or went (see strip): the pictures under
   * it are placed again around it, from the copies the terminal has (sending
   * them anew at every Ctrl+B would be megabytes). Text for this update.
   */
  private replaceUnderStrip(): string {
    if (this.covered()) return "";
    const area = this.paneArea();
    let s = this.placeholders ? "" : `${RESET}${at(1, area.col)}${" ".repeat(area.cols)}`;
    for (const [page, { content: r }] of this.geom) {
      if (r.row !== 1 || page === this.panelPage) continue;
      const skip = this.strip ? 1 : 0;
      const id = page.imageIds[0];
      if (this.holes().length || !page.placed || page.placed.rows !== r.rows || page.placed.cols !== r.cols || id === undefined || r.rows - skip < 1) {
        this.paint(page);
      } else if (!this.placeholders) {
        const skipY = skip ? Math.round(page.placedHeight / r.rows) : 0;
        s += placeImage(id, r.row + skip, r.col, r.cols, r.rows - skip, skipY, undefined, page.placedPart);
        if (page.shown?.base === id) s += this.replacePatches(page.shown.patches, r, skip);
      } else if (!skip) {
        // (The line was written over the top row's cells: those again, each tile's as it was cut.)
        const nx = page.imageIds.length > 1 ? Math.ceil(r.cols / PLACEHOLDER_MAX) : 1;
        for (let x = 0; x < nx; x++) {
          const c0 = Math.floor((x * r.cols) / nx);
          const c1 = Math.floor(((x + 1) * r.cols) / nx);
          s += placeholderCells(this.phHigh, this.phColour(page.phIds[x]!), this.phRgb, 1, r.col + c0, c1 - c0, 1);
        }
      }
    }
    return s;
  }

  /** The patches on a pane's top row, placed again with its first `skip` rows left out. */
  private replacePatches(patches: Map<number, number>, r: Rect, skip: number): string {
    const t = tileCells(this.cellW, this.cellH);
    const rows = Math.min(t.rows, r.rows) - skip;
    let s = "";
    for (let x = 0; x * t.cols < r.cols; x++) {
      const id = patches.get(x);
      if (id === undefined) continue;
      const col = x * t.cols;
      s += rows < 1 ? hideImage(id) : placeImage(id, r.row + skip, r.col + col, Math.min(t.cols, r.cols - col), rows, skip * this.cellH, BELOW_CELLS);
    }
    return s;
  }

  /** The cell shows that pane's page (not the chromeless address line over its top row). */
  private onPage(g: PaneGeom<Page>, col: number, row: number): boolean {
    return inRect(g.content, col, row) && !(this.strip && row === 1);
  }

  /** The pane's top row is under the chromeless address line (shown for now). */
  private underStrip(r: Rect): boolean {
    return this.strip && r.row === 1;
  }

  /**
   * Unicode placeholders (tmux): one image id per page, replaced in place;
   * the cells only need writing when the pane moved or was cleared. A pane
   * more than PLACEHOLDER_MAX cells across or down (the marks only count so
   * far) is cut into tiles, each its own image.
   */
  private paintPlaceholders(page: Page, r: Rect, done?: () => void): boolean {
    const nx = Math.ceil(r.cols / PLACEHOLDER_MAX);
    const ny = Math.ceil(r.rows / PLACEHOLDER_MAX);
    let raster: Raster | null = null;
    if (nx * ny > 1) {
      raster = decodePng(Buffer.from(page.lastFrame!, "base64"));
      if (!raster) this.opts.log("can't tile this frame (unexpected PNG format)");
    }
    const tiles: (Rect & { x: number; y: number; w: number; h: number })[] = [];
    if (!raster) {
      // One image (clipped to what placeholders can address if the pane is bigger).
      tiles.push({ ...r, x: 0, y: 0, w: 0, h: 0 });
    } else {
      for (let ty = 0; ty < ny; ty++) {
        for (let tx = 0; tx < nx; tx++) {
          const c0 = Math.floor((tx * r.cols) / nx);
          const c1 = Math.floor(((tx + 1) * r.cols) / nx);
          const r0 = Math.floor((ty * r.rows) / ny);
          const r1 = Math.floor(((ty + 1) * r.rows) / ny);
          const x0 = Math.round((c0 * raster.width) / r.cols);
          const x1 = Math.round((c1 * raster.width) / r.cols);
          const y0 = Math.round((r0 * raster.height) / r.rows);
          const y1 = Math.round((r1 * raster.height) / r.rows);
          tiles.push({ row: r.row + r0, col: r.col + c0, cols: c1 - c0, rows: r1 - r0, x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        }
      }
    }
    const indexes = this.placeholderIds(page, tiles.length);
    if (!indexes) return false;
    const ids = indexes.map((i) => placeholderImageId(this.phHigh, this.phColour(i)));
    const p = page.placed;
    const moved =
      ids.length !== page.imageIds.length || ids.some((id, i) => id !== page.imageIds[i]) ||
      !p || p.row !== r.row || p.col !== r.col || p.cols !== r.cols || p.rows !== r.rows;
    for (const old of page.imageIds) if (!ids.includes(old)) this.staleImages.push(old);
    // Stale deletes first: their ids may be the ones handed out again here.
    let s = this.takeStale();
    tiles.forEach((t, i) => {
      const data = raster ? encodeRegion(raster, t.x, t.y, t.w, t.h).toString("base64") : page.lastFrame!;
      const cols = Math.min(t.cols, PLACEHOLDER_MAX);
      const rows = Math.min(t.rows, PLACEHOLDER_MAX);
      s += transmitVirtual(data, ids[i]!, cols, rows);
      // (Under the chromeless address line, a top tile's first row of cells is left to it.)
      const skip = t.row === r.row && this.underStrip(r) ? 1 : 0;
      if (moved) s += placeholderCells(this.phHigh, this.phColour(indexes[i]!), this.phRgb, t.row, t.col, cols, rows, skip);
    });
    // Placeholder cells written over toasts: draw those again.
    if (moved) s += this.toastSeq();
    this.phTiles.set(page, tiles.map((t, i) => ({ row: t.row, col: t.col, cols: t.cols, rows: t.rows, index: indexes[i]! })));
    // Cells written just now over an open menu or a preview: they go back on top.
    if (moved) s += this.drawOverlays();
    out(this.sync(s + this.cursorSeq()), done);
    page.imageIds = ids;
    page.placed = { ...r };
    return true;
  }

  // ---------------------------------------------------------- drawing

  queueChrome(): void {
    if (this.chromeQueued) return;
    this.chromeQueued = true;
    setTimeout(() => {
      this.chromeQueued = false;
      this.drawChrome();
    }, 16);
  }

  /** Clears everything and redraws chrome and every visible page. */
  fullRedraw(): void {
    if (!this.started || this.closingAll || !this.attached) return;
    // Everything below is one synchronized update: the terminal never shows
    // the cleared screen, only the finished redraw.
    // Pictures aren't deleted: each page's is replaced by its next one (and
    // a picture's old copy deleted after the new one is placed). Through
    // tmux, pictures pass straight to the outer terminal while tmux holds
    // back the text, so deleting them here would show as empty panes; and
    // the terminal may show other programs' pictures (other tmux panes),
    // so nothing is ever deleted wholesale.
    const s = SYNC_START + RESET + this.takeStale();
    for (const page of this.pages.values()) page.placed = null;
    this.staleImages.push(...this.icons.reset());
    this.toastBoxes = [];
    out(s + "\x1b[2J");
    this.redrawing = true;
    try {
      this.drawChrome();
      if (!this.covered()) for (const page of this.geom.keys()) this.paint(page);
    } finally {
      this.redrawing = false;
      out(SYNC_END);
    }
  }

  /** The pane area shows an overlay (help, the update box, the popup address bar), not the pages. */
  private covered(): boolean {
    return this.mode === "help" || this.mode === "update" || !!this.palette();
  }

  /** The popup address bar, if it's up (it steps aside while panes are resized, to show them). */
  private palette(): UrlPrompt | null {
    return this.prompt?.kind === "url" && this.mode !== "resize" ? this.prompt : null;
  }

  /** The popup address bar was drawn: once it's gone, the pages are drawn again. */
  private paletteShown = false;
  /** Mouse buttons pressed on the popup address bar (or just after it closed) and still down: their moves and releases go nowhere. */
  private paletteHeld = new Set<number>();
  /** The last click that ran a row of it, or of a menu, answered a prompt, or picked an element. */
  private rowClick = { time: 0, col: 0, row: 0 };

  private drawChrome(): void {
    if (!this.started || this.closingAll || !this.attached) return;
    // A dialog or file chooser hidden by another prompt comes back once that's done.
    this.syncPrompt();
    // Nor does pick mode keep the keys from a question.
    if (this.mode === "pick" && this.prompt) this.cancelPick(false, "question");
    // A question that comes up under a menu (a dialog, "Quit anyway?") is what to answer now: the menu goes.
    if (this.menu && this.prompt && this.prompt !== this.menuPrompt) {
      this.menu = null;
      if (!this.redrawing) return this.fullRedraw();
    }
    this.syncFind();
    let s = "\x1b[?25l";
    this.hover.begin();
    this.clicks.clear();
    this.padHits = [];
    const mainCol = this.mainCol();
    const mainW = this.cols - mainCol + 1;
    this.icons.begin();
    if (mainCol > 1) s += this.drawSidebar();
    this.sayNews();
    const strip = this.chromeless && this.stripWanted();
    if (strip !== this.strip) {
      this.strip = strip;
      // (Coming back from the popup, everything is drawn again below.)
      if (!this.redrawing && !(this.paletteShown && !this.palette())) s += this.replaceUnderStrip();
    }
    if (!this.chromeless) {
      s += this.drawTabBar(mainCol, mainW);
      s += this.drawUrlBar(mainCol, mainW);
    } else {
      // (Nothing of the bars to click, unless the address line shows.)
      this.tabHits = [];
      this.audioHits = [];
      this.newTabHit = null;
      this.badgeHit = null;
      this.navHits = null;
      this.noticeHit = null;
      this.promptCursor = null;
    }
    // (Drawn last, over pane headers and a dialog's panel on that row: what those have to click isn't there meanwhile.)
    const stripLine = () => {
      this.clicks.clearRow(1, mainCol);
      this.hover.forgetRow(1, mainCol);
      this.padHits = this.padHits.filter((h) => h.row !== 1);
      return this.stripLine(mainCol, mainW);
    };
    if (strip) s += stripLine();
    if (this.covered()) this.toastBoxes = []; // (drawn over; back in place once the pages are)
    const palette = this.palette();
    if (!palette) this.paletteHits = null;
    if (this.paletteShown && !palette) {
      this.paletteShown = false;
      if (!this.redrawing) return this.fullRedraw();
    }
    const icons = this.icons.end();
    s += RESET + icons.draw;
    this.staleImages.push(...icons.stale);
    if (this.mode === "help") {
      out(this.sync(s + RESET + this.helpOverlay() + this.hover.end(false) + this.cursorSeq()));
      return;
    }
    if (this.mode === "update") {
      this.hover.begin(); // (the bars around it aren't clickable meanwhile)
      out(this.sync(s + RESET + this.updateOverlay() + this.hover.end() + this.cursorSeq()));
      return;
    }
    if (palette) {
      this.paletteShown = true;
      const line = strip ? stripLine() : ""; // (first: the text cursor is the box's)
      const box = this.paletteOverlay(palette);
      // (Over the box's surroundings, not the box, should it reach the top.)
      const over = this.paletteHits && this.paletteHits.box.row > 1 && strip ? line : "";
      if (strip && !over) this.hover.forgetRow(1);
      out(this.sync(s + RESET + box + over + this.lit() + this.cursorSeq()));
      return;
    }
    // Where toasts were is cleared first: the panes' borders under them are drawn again after.
    const panel = this.dialogPanel();
    s += this.placeToasts() + this.drawPaneChrome() + panel;
    // A toast lights by itself; what it covers isn't there to click.
    for (const b of this.toastBoxes) {
      for (let r = 0; r < b.rows; r++) this.hover.add({ id: `toast:${b.toast.id}:${r}`, row: b.row + r, col: b.col, width: b.cols, text: "", style: "", own: true });
    }
    if (strip) s += stripLine();
    s += this.drawOverlays();
    const m = this.menu;
    if (m) {
      // It has the mouse to itself, and lights its rows by itself.
      this.hover.begin();
      for (let r = m.rect.row; r < m.rect.row + m.rect.rows; r++) {
        if (m.hit(m.rect.col, r) >= 0 || m.mark(m.rect.col, r)) this.hover.add({ id: `menu:${r}`, row: r, col: m.rect.col, width: m.rect.cols, text: "", style: "", own: true });
      }
    }
    out(this.sync(s + RESET + this.lit() + this.toastSeq() + this.takeStale() + this.cursorSeq()));
  }

  /** Ends a chrome redraw's zones (see Hover.end), with the site icons on what lights up. */
  private lit(): string {
    const s = this.hover.end();
    return s + this.icons.again(s);
  }

  /**
   * Records a clickable span just drawn, so it lights up under the pointer.
   * `hovered`: its text then, if a fade in it depends on the background.
   * A button on a longer span (a tab's ×) is recorded after it.
   */
  private zone(id: string, row: number, col: number, text: string, style: string, normalBg: string, o: { width?: number; hovered?: string; own?: boolean; over?: string } = {}): void {
    this.hover.add({ id, row, col, text, style, over: bg(this.hoverBg(normalBg)) + fg(C.text), ...o });
  }

  /** A tab, and the × on it if it shows one. */
  private tabZone(tab: Tab, col: number, text: string, style: string, on: string, hovered: string): void {
    this.zone(`tab:${tab.id}`, 1, col, text, style, on, { hovered });
    if (text.endsWith("× ")) this.zone(`closetab:${tab.id}`, 1, col + width(text) - 2, "×", style, on);
  }

  /** The background a span normally drawn on `on` gets under the pointer: the hover color, or past it where that would hardly show. */
  private hoverBg(on: string): string {
    return on === C.hover ? mix(C.hover, C.text, 0.25) : contrast(on, C.hover) < 1.15 ? mix(C.hover, C.text, 0.15) : C.hover;
  }

  private drawSidebar(): string {
    let s = "";
    const w = SIDEBAR_W;
    const line = (row: number, text: string, style: string) => {
      s += at(row, 1) + style + fit(text, w) + RESET;
    };
    const base = bg(C.panel) + fg(C.muted);
    line(1, " termium", bg(C.panel) + fg(C.accent) + BOLD);
    // Hides the sidebar (Ctrl+B b); in the spaces picker it shows because of the picker: leaves it.
    s += at(1, w - 2) + bg(C.panel) + fg(C.dim) + " « " + RESET;
    this.zone("sidebar", 1, w - 2, " « ", bg(C.panel) + fg(C.dim), C.panel);
    this.clicks.add(1, w - 2, 3, (b) => {
      if (b !== 0) return;
      // Shown only for the spaces picker: putting the picker away hides it again.
      if (this.mode === "spaces" && (!this.sidebar || this.chromeless)) this.setMode("normal");
      else this.chromeAction("b");
    });
    line(2, " SPACES", base + fg(C.dim));
    let row = 3;
    const fits = Math.max(1, this.rows - 4);
    const keep = this.mode === "spaces" ? this.spaceCursor : this.activeSpace;
    // (A space being dragged: the list stays put under the pointer.)
    const top = this.reorder?.kind === "space" ? this.spaceHits[0]?.index ?? 0 : keep - fits + 1;
    const firstSpace = Math.max(0, Math.min(top, this.spaces.length - fits));
    this.spaceHits = [];
    this.spaces.forEach((space, i) => {
      if (i < firstSpace || row > this.rows - 2) return;
      const active = i === this.activeSpace;
      const cursor = this.mode === "spaces" && i === this.spaceCursor;
      const marker = cursor ? "▸" : active ? "●" : " ";
      // An agent acting on one of its pages: a pulsing dot by its count.
      const driven = space.tabs.some((t) => leaves(t.root).some((p) => this.agentDriven(p)));
      const sound = audioIcon(space.tabs.flatMap((t) => leaves(t.root)));
      const count = `${driven ? "● " : ""}${sound ? `${sound} ` : ""}${space.tabs.length}`;
      const bold = cursor || active ? BOLD : "";
      const on = cursor ? C.hover : active ? C.surface : C.panel;
      const ink = cursor || active ? C.text : C.muted;
      // The site of the space's current tab, before its name (the loading mark while it loads).
      const page = space.tabs[space.active]?.focused;
      const head = `${marker} ${i + 1} `;
      const loading = !!page?.loading && hasSite(page);
      const site = page && hasSite(page) && !loading ? page : null;
      // " name count ": a blank before, between and after.
      const icon = site ? { page: site, at: 1 + head.length } : undefined;
      const text = (ink: string, on: string) => {
        const name = clip(`${head}${loading ? "◌ " : site ? "  " : ""}${space.name}`, w - width(count) - 3, ink, on);
        const line = ` ${name}${" ".repeat(Math.max(1, w - 2 - width(name) - width(count)))}${count} `;
        const marked = this.siteDot(line, icon, fg(ink) + bold, on);
        return driven ? withDot(marked, marked.lastIndexOf("●"), fg(ink) + bold, this.agentDot()) : marked;
      };
      // Exactly w columns already (fit would strip a fade's colors).
      const style = bg(on) + fg(ink) + bold;
      s += at(row, 1) + style + this.placeIcon(text(ink, on), row, 1, style, icon) + RESET;
      this.zone(`space:${space.id}`, row, 1, text(ink, on), style, on, { width: w, hovered: text(C.text, this.hoverBg(on)) });
      this.spaceHits.push({ row, index: i });
      row++;
    });
    this.newSpaceRow = row <= this.rows - 1 ? row : -1;
    if (this.newSpaceRow > 0) {
      line(row, " + new space", base + fg(C.dim));
      this.zone("newspace", row, 1, fit(" + new space", w), base + fg(C.dim), C.panel, { width: w });
      row++;
    }
    for (; row < this.rows; row++) line(row, "", base);
    const hint = this.mode === "spaces" ? " j/k Enter Esc" : ` ${this.leaderLabel(true)} ? for keys`;
    line(this.rows, hint, base + fg(C.dim));
    if (this.mode !== "spaces") {
      this.clicks.add(this.rows, 1, width(hint) + 1, (b) => b === 0 && this.chromeAction("?"));
      this.zone("help", this.rows, 1, hint + " ", base + fg(C.dim), C.panel);
    }
    return s;
  }

  private drawTabBar(col: number, full: number): string {
    // The update badge keeps its place at the right end (shortened, never hidden).
    const badge = this.badge(full);
    const bw = badge ? Math.min(width(badge.text), Math.max(0, full - 4)) : 0;
    const w = full - bw;
    this.badgeHit = badge && bw ? [col + w, col + full] : null;
    const space = this.space;
    const tabs = space?.tabs ?? [];
    // Where each tab's audio icon sits in its text (it's clicked to mute).
    const sounds: { at: number; icon: string }[] = [];
    const active = space?.active ?? 0;
    const agentDot = this.agentDot();
    // A tab's flags (see pageFlags), and its text with the agent's (or its site's) dot, if it has one, coloured.
    const flags = (i: number) => {
      const pages = leaves(tabs[i]!.root);
      return pageFlags(pages.some((p) => p.dialog), pages.some((p) => this.agentDriven(p)), pages.some((p) => p.loading));
    };
    // Where a tab's site icon goes: after its number, unless its flags take that place.
    const icon = (i: number) => (hasSite(tabs[i]!.focused) && !flags(i).flags ? { page: tabs[i]!.focused, at: ` ${i + 1} `.length } : undefined);
    const dotted = (i: number, text: string, ink: string, on: string) => {
      const { dot } = flags(i);
      const back = fg(ink) + (i === active ? BOLD : "");
      return dot < 0 ? this.siteDot(text, icon(i), back, on) : withDot(text, ` ${i + 1} `.length + dot, back, agentDot);
    };
    // Tabs with the same title get a bit of their URL to tell them apart.
    const titles = distinctTitles(tabs.map((tab) => ({ title: pageTitle(tab.focused), url: displayUrl(tab.focused) })), 22);
    // A tab's label, its title cut to `max` columns.
    const item = (i: number, max: number, ink = i === active ? C.text : C.dim, on = i === active ? C.background : C.backdrop) => {
      const tab = tabs[i]!;
      const pages = leaves(tab.root);
      const title = titles[i]!;
      const extra = pages.length > 1 ? ` ⊞${pages.length}` : "";
      // The active tab and the one under the pointer show a close button (its room is kept on every tab, so tabs don't shift).
      const close = i === active || i === this.tabHover ? "× " : "  ";
      const head = ` ${i + 1} ${flags(i).flags || (icon(i) ? "  " : "")}`;
      const sound = audioIcon(pages);
      sounds[i] = { at: width(head), icon: sound };
      return `${head}${sound ? `${sound} ` : ""}${clip(title, max, ink, on)}${extra} ${close}`;
    };
    const items = tabs.map((_, i) => item(i, 22));
    // Only where the icon is drawn (a tab cut short may end before it).
    const soundHit = (i: number, start: number, text: string, style: string, on: string) => {
      const { at: off, icon } = sounds[i]!;
      const w = width(icon);
      if (!w || Bun.stripANSI(Bun.sliceAnsi(text, off, off + w)) !== icon) return;
      this.audioHits.push({ start: start + off, end: start + off + w, index: i });
      // (A button on the tab, as its × is.)
      this.zone(`mute:${tabs[i]!.id}`, 1, start + off, icon, style, on);
    };
    const plus = " + ";
    // Scroll so the active tab is visible.
    let first = 0;
    const total = (from: number, to: number) => items.slice(from, to + 1).reduce((a, t) => a + width(t) + 1, 0);
    const markers = (from: number) => (from > 0 ? 1 : 0) + (active < items.length - 1 ? 1 : 0);
    while (first < active && total(first, active) + width(plus) + markers(first) > w) first++;
    // A tab being dragged: the bar stays put under the pointer.
    if (this.reorder?.kind === "tab") first = Math.max(0, Math.min(this.tabRange.first, items.length - 1));
    // Scrolled by hand (wheel, ‹ ›): that, whether or not the active tab is in view.
    else if (this.tabScroll !== null && this.tabScrollFor === this.tab) first = Math.max(0, Math.min(this.tabScroll, items.length - 1));
    else this.tabScroll = null;

    let s = at(1, col) + bg(C.backdrop);
    let used = 0;
    this.tabHits = [];
    this.audioHits = [];
    if (first > 0) {
      // Tabs scrolled off to the left.
      s += fg(C.orange) + "‹";
      this.clicks.add(1, col, 1, (b) => b === 0 && this.scrollTabs(-1));
      this.zone("tabs:left", 1, col, "‹", bg(C.backdrop) + fg(C.orange), C.backdrop);
      used += 1;
    }
    let last = first - 1;
    for (let i = first; i < items.length; i++) {
      const text = items[i]!;
      const tw = width(text);
      const more = i < items.length - 1 ? 1 : 0; // room for a "›" if tabs follow
      if (used + tw + 1 + width(plus) + more > w) break; // the tab, its "│", "+" and maybe "›"
      last = i;
      const [ink, on] = i === active ? [C.text, C.background] : [C.dim, C.backdrop];
      const style = bg(on) + fg(ink) + (i === active ? BOLD : "");
      const shown = dotted(i, text, ink, on);
      s += style + this.placeIcon(shown, 1, col + used, style, icon(i)) + RESET + bg(C.backdrop) + fg(C.line) + "│";
      this.tabHits.push({ start: col + used, end: col + used + tw, index: i });
      this.tabZone(tabs[i]!, col + used, shown, style, on, dotted(i, item(i, 22, C.text, this.hoverBg(on)), C.text, this.hoverBg(on)));
      soundHit(i, col + used, text, style, on);
      const x = col + used + tw - 2;
      if (text.endsWith("× ")) this.clicks.add(1, x, 1, (b) => (b === 2 ? this.tabMenu(i, x) : this.closeTabAt(i)));
      used += tw + 1;
    }
    if (last < first && items.length > 0) {
      // Not even the first tab shown (the active one, unless scrolled by hand) fits whole: cut it to the space there is.
      const room = Math.max(1, w - used - width(plus) - (first < items.length - 1 ? 1 : 0));
      // The title gives way first; the whole label is cut only if its number, pane count and × don't fit.
      const [ink, on] = first === active ? [C.text, C.background] : [C.dim, C.backdrop];
      const frame = width(item(first, 0));
      const label = (ink: string, on: string) =>
        dotted(first, room >= frame ? item(first, Math.min(22, room - frame), ink, on) : clip(item(first, Infinity), room, ink, on), ink, on);
      const text = label(ink, on);
      const style = bg(on) + fg(ink) + (first === active ? BOLD : "");
      s += style + this.placeIcon(text, 1, col + used, style, icon(first)) + RESET + bg(C.backdrop);
      this.tabHits.push({ start: col + used, end: col + used + width(text), index: first });
      this.tabZone(tabs[first]!, col + used, text, style, on, label(C.text, this.hoverBg(on)));
      soundHit(first, col + used, text, style, on);
      const [i, x] = [first, col + used + width(text) - 2];
      if (text.endsWith("× ")) this.clicks.add(1, x, 1, (b) => (b === 2 ? this.tabMenu(i, x) : this.closeTabAt(i)));
      used += width(text);
      last = first;
    }
    this.tabRange = { first, last };
    if (last < items.length - 1) {
      // Tabs that don't fit on the right.
      s += bg(C.backdrop) + fg(C.orange) + "›";
      this.clicks.add(1, col + used, 1, (b) => b === 0 && this.scrollTabs(1));
      this.zone("tabs:right", 1, col + used, "›", bg(C.backdrop) + fg(C.orange), C.backdrop);
      used += 1;
    }
    this.newTabHit = { start: col + used, end: col + used + width(plus) };
    s += bg(C.backdrop) + fg(C.muted) + plus;
    // (The "+" can run a column into the update badge, which is drawn over it.)
    const plusW = Math.max(0, Math.min(width(plus), w - used));
    this.zone("newtab", 1, col + used, plus.slice(0, plusW), bg(C.backdrop) + fg(C.muted), C.backdrop);
    used += width(plus);
    const label = this.space ? ` ${this.space.name} ` : "";
    const pad = w - used;
    if (pad > 0) {
      s += bg(C.backdrop) + fg(C.dim) + (pad > width(label) + 1 ? " ".repeat(pad - width(label)) + label : " ".repeat(pad));
    }
    if (badge && bw) {
      s += RESET + at(1, col + w) + badge.style + truncate(badge.text, bw);
      // Its color goes in the text, so it keeps it when hovered.
      this.zone("badge", 1, col + w, badge.style.replace(bg(C.backdrop), "") + truncate(badge.text, bw), bg(C.backdrop), C.backdrop);
    }
    return s + RESET;
  }

  /**
   * `text` with a dot in the colour of the page's site in the two blank
   * cells at `icon.at`, if there's no picture to go there: it has no icon,
   * or pictures can't go in the chrome (through tmux). `ink`: the style of
   * the text after it; `on`: the colour behind.
   */
  private siteDot(text: string, icon: { page: Page; at: number } | undefined, ink: string, on: string): string {
    // (Cut short there, it has other things in those cells.)
    if (!icon || text.slice(icon.at, icon.at + 2) !== "  " || width(text) < icon.at + 3 || this.siteIcon(icon.page)) return text;
    return text.slice(0, icon.at) + fg(siteColour(icon.page.url, isLight(on))) + "•" + ink + " " + text.slice(icon.at + 2);
  }

  /** `text`, drawn from (row, col) in `style`, with the page's icon over the two blank cells at `icon.at` (see siteDot). */
  private placeIcon(text: string, row: number, col: number, style: string, icon: { page: Page; at: number } | undefined): string {
    if (!icon || text.slice(icon.at, icon.at + 2) !== "  " || width(text) < icon.at + 3) return text;
    const png = this.siteIcon(icon.page);
    // (A picture would show through a menu or the key reference drawn over it.)
    if (!png || this.menu?.contains(col + icon.at, row) || this.menu?.contains(col + icon.at + 1, row)) return text;
    if (this.mode === "help" && row > 1 && col === 1 && this.helpArea().col === 1) return text;
    return text.slice(0, icon.at) + this.icons.cell(row, col + icon.at, 2, `${png.key} ${style}`, png.png) + text.slice(icon.at + 2);
  }

  private siteIcon(page: Page): { key: string; png: string } | null {
    return this.placeholders ? null : this.favicons.icon(page, page.url);
  }

  /**
   * The attached terminal's leader as shown: "Ctrl+B" / "Ctrl+Space", or
   * `short`, "^B" / "^Space". Text naming the leader uses this, never a
   * fixed "Ctrl+B": inside tmux or herdr it may be another key.
   */
  leaderLabel(short = false): string {
    return labelOf(this.leader, short);
  }

  /** The keys of a leader command as menus show them ("^B v"). */
  private leaderKeys(key: string): string {
    return `${this.leaderLabel(true)} ${key}`;
  }

  private modeLabel(): string {
    switch (this.mode) {
      case "prefix": return ` ${this.leaderLabel(true)} `;
      case "resize": return " RESIZE ";
      case "spaces": return " SPACES ";
      case "help": return " HELP ";
      case "update": return " UPDATE ";
      case "hints": return ` HINTS${this.hintState?.typed ? ` ${this.hintState.typed.toUpperCase()}` : ""} `;
      case "pick": return this.cols - this.mainCol() < 70 ? " PICK " : " PICK · Esc cancels ";
      default: return "";
    }
  }

  /** The address line, with the focused page's loading bar along its bottom edge. */
  private drawUrlBar(col: number, w: number, row = 2): string {
    const look = this.progressLook(w);
    this.progressDrawn = look.key;
    this.barDrawn = look;
    this.stopShown = look.stop;
    return underline(this.drawAddressLine(col, w, row, look.stop), look.cells, look.hex);
  }

  private drawAddressLine(col: number, w: number, row: number, stop: boolean): string {
    const page = this.focused;
    const barBg = bg(C.background);
    let s = at(row, col) + barBg;
    const mode = this.modeLabel();
    const zoom = this.zoom !== 1 ? ` ${Math.round(this.zoom * 100)}% ` : "";
    const modeW = width(mode);
    // Update news; the address keeps 20 columns.
    const notice = this.notice(Math.max(0, w - 30 - modeW - width(zoom)));
    const right = notice.text + zoom;
    const rightW = Math.min(width(right), Math.max(0, notice.text ? w - 30 - modeW : Math.min(Math.floor(w / 2), w - 18 - modeW)));

    const prompt = this.prompt;
    // Clickable answers, each with its key; in a narrow line (less than `need` left) without.
    const [yes, no] = [() => this.answerPrompt(true), () => this.answerPrompt(false)];
    const buttons = (list: Answer[], room: number, need: number, gap = C.yellow) => {
      const measure = (keys: boolean) => {
        const texts = list.map(([label, key]) => (keys ? ` ${label}  ${key} ` : ` ${label} `));
        return { texts, w: texts.reduce((a, t) => a + width(t) + 1, 0) };
      };
      const all = measure(true);
      const { texts, w: bw } = room - all.w >= need ? all : measure(false);
      let left = Math.max(0, room);
      return {
        w: Math.min(bw, left),
        draw: (x: number) => {
          let out = "";
          list.forEach(([label, , run], i) => {
            if (left < 2) return; // (a very narrow line: what fits of them)
            const text = truncate(texts[i]!, left - 1);
            out += bg(gap) + " " + bg(C.background) + fg(C.text) + BOLD + text + RESET;
            this.clicks.add(row, x + 1, width(text), (b) => b === 0 && run());
            this.zone(`answer:${label}`, row, x + 1, text, bg(C.background) + fg(C.text) + BOLD, C.background);
            x += width(text) + 1;
            left -= width(text) + 1;
          });
          return out;
        },
      };
    };
    if (prompt && prompt.kind === "confirm") {
      const msg = ` ⚠ ${prompt.message}`;
      const b = buttons([["Yes", "Enter", yes], ["No", "Esc", no]], w - modeW, width(msg));
      const room = Math.max(0, w - modeW - b.w);
      // The question itself ("Quit anyway?") stays whole: the reason before it is cut.
      const ask = /[^.]*\?$/.exec(msg)?.[0] ?? "";
      const cut = room - width(ask);
      const text = width(msg) <= room || cut < 6
        ? clip(msg, room, C.onYellow, C.yellow, true)
        : clip(msg.slice(0, -ask.length), cut, C.onYellow, C.yellow, true) + ask;
      this.promptCursor = null;
      this.navHits = null;
      return s + bg(C.yellow) + fg(C.onYellow) + BOLD + text + RESET + b.draw(col + width(text)) +
        bg(C.accent) + fg(C.onAccent) + BOLD + mode + RESET;
    }
    if (prompt && prompt.kind === "dialog") {
      const d = prompt.page.dialog;
      const label =
        d?.type === "prompt" ? `${d.message} ` :
        d?.type === "beforeunload" ? "Leave this page?" :
        `${d?.message ?? ""}`;
      const room = w - modeW;
      const labelW = width(` ⚠ ${label}`);
      if (d?.type === "prompt") {
        const b = buttons([["OK", "Enter", yes], ["Cancel", "Esc", no]], room, labelW + 12);
        // Too narrow for a question, an answer and buttons: Enter and Esc still answer.
        const bw = room - b.w >= 24 ? b.w : 0;
        const text = clip(` ⚠ ${label}`, Math.min(labelW, Math.max(Math.floor((room - bw) / 2), room - bw - 16)), C.onYellow, C.yellow, true);
        s += bg(C.yellow) + fg(C.onYellow) + BOLD + text + RESET;
        const rest = room - width(text) - bw;
        const v = prompt.edit.view(rest - 2);
        this.promptCursor = { row, col: col + width(text) + 1 + v.cursorCol };
        s += bg(C.surface) + fg(C.text) + " " + fit(v.text, rest - 1) + RESET;
        if (bw) s += b.draw(col + room - bw);
      } else {
        const b = buttons(
          d?.type === "beforeunload" ? [["Leave", "Enter", yes], ["Stay", "Esc", no]] :
          d?.type === "confirm" ? [["OK", "Enter", yes], ["Cancel", "Esc", no]] :
          [["OK", "Enter", yes]],
          room, labelW,
        );
        const text = clip(` ⚠ ${label}`, Math.max(0, room - b.w), C.onYellow, C.yellow, true);
        this.promptCursor = null;
        s += bg(C.yellow) + fg(C.onYellow) + BOLD + text + RESET + b.draw(col + width(text));
      }
      s += bg(C.accent) + fg(C.onAccent) + BOLD + mode + RESET;
      this.navHits = null;
      return s;
    }

    const back = " ← ";
    const fwd = " → ";
    const reload = stop ? " ✕ " : " ⟳ ";
    const btnStyle = barBg + fg(C.muted);
    s += btnStyle + back + fwd + reload + " ";
    const urlStart = col + width(back + fwd + reload) + 1;
    const menuW = 3; // the ≡ button at the end
    const fieldW = Math.max(4, w - (urlStart - col) - rightW - modeW - 1 - menuW);
    this.navHits = {
      back: [col, col + 3],
      fwd: [col + 3, col + 6],
      reload: [col + 6, col + 9],
      url: [urlStart, urlStart + fieldW],
    };
    if (page) {
      this.zone("nav:back", row, col, back, btnStyle, C.background);
      this.zone("nav:forward", row, col + 3, fwd, btnStyle, C.background);
      this.zone("nav:reload", row, col + 6, reload, btnStyle, C.background);
    }

    if (prompt && (prompt.kind === "url" || prompt.kind === "rename" || prompt.kind === "file" || prompt.kind === "find")) {
      const label =
        prompt.kind === "rename" ? "Rename space: " :
        prompt.kind === "find" ? "Find: " :
        prompt.kind === "file" ? (prompt.multiple ? "Upload files (space-separated): " : "Upload file: ") : "";
      // (The address has none: a click elsewhere leaves it, and going somewhere needs typing.)
      const list: Answer[] = prompt.kind === "find"
        ? [["↑", "Shift+Enter", () => this.stepFind(prompt, -1)], ["↓", "Enter", () => this.stepFind(prompt, 1)], ["×", "Esc", no]]
        : [["OK", "Enter", yes], ["Cancel", "Esc", no]];
      const b = buttons(list, fieldW, width(label) + 24, C.hover);
      const bw = prompt.kind !== "url" && fieldW - b.w >= width(label) + 12 ? b.w : 0;
      const textW = fieldW - bw;
      // The match count, at the field's right end (if that leaves room for the text).
      const found = prompt.kind === "find" && prompt.edit.text && prompt.result ? ` ${findCount(prompt.result)} ` : "";
      const count = textW - 2 - width(label) - width(found) >= 8 ? found : "";
      const v = prompt.edit.view(textW - 2 - width(label) - width(count));
      const text = prompt.edit.selectAll
        ? `\x1b[7m${v.text}\x1b[27m`
        : v.text;
      s += bg(C.hover) + fg(C.text) + " " + fg(C.muted) + label + fg(C.text) + text +
        " ".repeat(Math.max(0, textW - 1 - width(label) - width(v.text) - width(count))) +
        fg(prompt.kind === "find" && prompt.result?.total === 0 ? C.red : C.muted) + count + RESET;
      if (bw) s += b.draw(urlStart + textW);
      this.promptCursor = prompt.edit.selectAll ? null : { row, col: urlStart + 1 + width(label) + v.cursorCol };
    } else {
      this.promptCursor = null;
      const url = page ? displayUrl(page) : "";
      const secure = url.startsWith("https://");
      const shown = url.replace(/^https:\/\//, "");
      const icon = page?.crashed ? fg(C.red) + "✖ " : secure ? fg(C.green) + "🔒" : fg(C.dim) + "  ";
      const address = (on: string) => " " + icon + fg(C.text) + clip(shown, fieldW - 1 - 2, C.text, on, true);
      s += bg(C.surface) + address(C.surface) + RESET;
      if (page && !prompt) this.zone("url", row, urlStart, address(C.surface), bg(C.surface), C.surface, { width: fieldW, hovered: address(this.hoverBg(C.surface)) });
    }
    s += barBg + " ";
    const rightCol = urlStart + fieldW + 1;
    this.noticeHit = notice.text && rightW > 0 ? [rightCol, rightCol + Math.min(width(notice.text), rightW)] : null;
    // (A notice is worded to fit.)
    if (rightW > 0) s += barBg + (notice.text ? notice.style + fit(right, rightW) : fg(C.orange) + clip(right, rightW, C.orange, C.background, true));
    if (this.noticeHit) {
      const nw = this.noticeHit[1] - this.noticeHit[0];
      this.zone("notice", row, rightCol, notice.style + fit(notice.text, nw), barBg, C.background, { width: nw });
    }
    if (modeW) s += bg(C.accent) + fg(C.onAccent) + BOLD + mode;
    const used = (urlStart - col) + fieldW + 1 + rightW + modeW;
    if (used < w - menuW) s += RESET + barBg + " ".repeat(w - menuW - used);
    // Every action, with its keys.
    s += RESET + at(row, col + w - menuW) + barBg + fg(C.text) + BOLD + " ≡ ";
    this.clicks.add(row, col + w - menuW, menuW, (b) => b === 0 && this.openMainMenu(col + w - 1));
    this.zone("menu", row, col + w - menuW, " ≡ ", barBg + fg(C.text) + BOLD, C.background);
    return s + RESET;
  }

  private promptCursor: { row: number; col: number } | null = null;
  private lastUploadDir = `${homedir()}/`;

  private cursorSeq(): string {
    const c = this.promptCursor;
    if (!c || this.mode === "help" || this.mode === "update") return "\x1b[?25l";
    return `${at(c.row, c.col)}\x1b[6 q\x1b[?25h`;
  }

  private drawPaneChrome(): string {
    let s = "";
    this.headerFree.clear();
    this.equalHit = null;
    const tab = this.tab;
    for (const [page, g] of this.geom) {
      if (!g.header) continue;
      const focused = tab?.focused === page;
      const [ink, on] = focused ? [C.text, C.hover] : [C.dim, C.panel];
      const style = bg(on) + fg(ink) + (focused ? BOLD : "");
      const host = page.url.includes(MARKER) ? "" : hostOf(page.url);
      const title = pageTitle(page) === page.url.replace(/^https?:\/\//, "") ? "" : pageTitle(page);
      const f = pageFlags(!!page.dialog, this.agentDriven(page), page.loading);
      const text = ` ${f.flags}${title}${title && host ? " — " : ""}${host}`;
      const { row, col, cols } = g.header;
      const cut = (n: number, ink: string, on: string) =>
        withDot(clip(text, n, ink, on, true), f.dot < 0 ? -1 : 1 + f.dot, fg(ink) + (focused ? BOLD : ""), this.agentDot());
      if (cols < 8) {
        const label = (ink: string, on: string) => cut(cols, ink, on);
        s += at(row, col) + style + label(ink, on) + RESET;
        this.zone(`pane:${page.sessionId}`, row, col, label(ink, on), style, on, { width: cols, hovered: label(C.text, this.hoverBg(on)) });
        continue;
      }
      // A close button at the right end (right-click the header for more),
      // and ⊞ beside it: pointed at, it shows four arrows, one per side to split on.
      const splitBtn = cols >= 14;
      const pad = splitBtn && this.splitPad?.page === page && cols >= 7 + PAD_W;
      const textW = cols - 3 - (splitBtn ? 3 : 0) - (pad ? PAD_W : 0);
      // (The accent reads on a plain title; on the focused one's color, not in every theme.)
      const mark = focused ? C.text : C.accent;
      this.headerFree.set(page, { row, col, cols: textW, on, mark, focused });
      const label = (ink: string, on: string) => cut(textW, ink, on);
      s += at(row, col) + style + label(ink, on);
      this.zone(`pane:${page.sessionId}`, row, col, label(ink, on), style, on, { width: textW, hovered: label(C.text, this.hoverBg(on)) });
      if (pad) {
        const start = col + textW;
        s += " ";
        SIDES.forEach(([side, arrow], i) => {
          const lit = this.splitPad?.side === side;
          s += (lit ? bg(C.accent) + fg(C.onAccent) : style + fg(mark)) + arrow + style + " ";
          this.padHits.push({ page, side, row, col: start + i * 2, cols: 2 });
          // (It lights by itself, with the divider it would add.)
          this.zone(`split:${side}:${page.sessionId}`, row, start + i * 2, arrow + " ", style, on, { own: true });
          this.clicks.add(row, start + i * 2, 2, (b) => (b === 0 ? this.splitSide(page, side) : this.headerButton(start + i * 2, row, b)));
        });
      }
      if (splitBtn) {
        s += style + " ⊞ ";
        this.zone(`split:${page.sessionId}`, row, col + cols - 6, " ⊞ ", style, on);
        this.padHits.push({ page, side: null, row, col: col + cols - 6, cols: 3 });
        this.clicks.add(row, col + cols - 6, 3, (b) => (b === 0 ? this.splitMenu(page, col + cols - 4, row) : this.headerButton(col + cols - 6, row, b)));
      }
      s += style + " × " + RESET;
      this.zone(`closepane:${page.sessionId}`, row, col + cols - 3, " × ", style, on);
      this.clicks.add(row, col + cols - 3, 3, (b) => (b === 2 ? this.paneMenu(page, col + cols - 3, row) : this.closePage(page)));
    }
    for (const [page, g] of this.geom) if (g.bar) s += this.scrollbarSeq(page, g.bar);
    for (const sep of this.seps) {
      const hover = sep.split === this.sepHover;
      const { row, col, cols, rows } = sep.rect;
      if (sep.split.dir === "h") {
        // A thick line while pointed at, with an equalize button half way down.
        const mid = row + Math.floor(rows / 2);
        for (let r = 0; r < rows; r++) {
          const button = hover && rows >= 3 && row + r === mid;
          s += at(row + r, col) + (button ? bg(C.accent) + fg(C.onAccent) + BOLD + "=" + RESET : hover ? bg(C.backdrop) + fg(C.accent) + "┃" : bg(C.backdrop) + fg(C.line) + "│");
          if (button) {
            this.equalHit = { row: mid, col, cols: 1, rows: 1 };
            this.zone("equal", mid, col, "=", bg(C.accent) + fg(C.onAccent) + BOLD, C.accent);
          }
        }
      } else if (hover) {
        // Stacked panes: the lower pane's header is the divider; a grip in the
        // middle of its title (clear of the header's buttons and arrows).
        const mid = col + Math.floor(cols / 2);
        const frees = [...this.headerFree.values()].filter((f) => f.row === row && f.col >= col && f.col < col + cols);
        const free = frees.find((f) => mid >= f.col && mid < f.col + f.cols) ?? frees[0];
        if (!free) continue;
        const grip = free.cols >= 13 ? "━━━" : "";
        if (free.cols < 5) continue;
        const c = free.col + Math.floor((free.cols - 3 - grip.length * 2) / 2);
        const handle = (on: string) => fg(free.mark) + bg(on) + grip + bg(C.accent) + fg(C.onAccent) + BOLD + " = " + "\x1b[22m" + fg(free.mark) + bg(on) + grip;
        s += at(row, c) + handle(free.on) + RESET;
        // (The title's span keeps the handle on it, lit or not, and its own look after it.)
        const [ink, bold] = free.focused ? [C.text, BOLD] : [C.dim, ""];
        this.hover.overlay(row, c, handle(free.on) + bold + fg(ink), handle(this.hoverBg(free.on)) + bold + fg(C.text));
        this.zone("equal", row, c + grip.length, " = ", bg(C.accent) + fg(C.onAccent) + BOLD, C.accent);
        this.equalHit = { row, col: c + grip.length, cols: 3, rows: 1 };
      }
    }
    return s + RESET;
  }

  /** The new divider of the split being pointed at, drawn over the pane (the picture goes around it). */
  private previewRect(): Rect | null {
    const p = this.preview;
    // (A zoomed pane isn't where the split will put it: the split unzooms the tab.
    // A menu's preview goes with the menu, however it went away.)
    if (!p || this.tab?.zoomed || (p.menu && !this.menu) || p.page === this.panelPage) return null;
    const g = this.geom.get(p.page);
    return g ? splitPreview(g.rect, g.content, sideDir(p.side).dir) : null;
  }

  private drawPreview(): string {
    const r = this.previewRect();
    if (!r || !this.preview) return "";
    const style = bg(C.background) + fg(C.accent) + BOLD;
    let s = "";
    if (sideDir(this.preview.side).dir === "h") {
      // (Not over the chromeless address line.)
      for (let i = this.strip && r.row === 1 ? 1 : 0; i < r.rows; i++) s += at(r.row + i, r.col) + style + "┊";
    } else {
      s += at(r.row, r.col) + style + "┄".repeat(r.cols);
    }
    return s + RESET;
  }

  /**
   * Reads how far the page is scrolled and redraws its scrollbar if that
   * changed. Runs as frames are painted (scrolling repaints the page), at
   * most one query at a time per page.
   */
  private trackScroll(page: Page): void {
    if (page.scrollQuery) {
      page.scrollQuery = "again";
      return;
    }
    page.scrollQuery = "busy";
    const sid = page.sessionId;
    // A busy page answers late: its answer still counts, but the next query doesn't wait for it.
    const answer = this.cdp.send("Page.getLayoutMetrics", {}, sid)
      .then((m: any) => {
        const v = m?.cssLayoutViewport;
        const total = m?.cssContentSize?.height;
        if (!v || typeof total !== "number") return;
        const relaid = !!page.scroll && page.scroll.total !== total;
        page.scroll = { y: v.pageY, view: v.clientHeight, total };
        this.redrawScrollbar(page);
        // The document's height changed: the matches may have moved. (Just after a
        // step, that's often what the step brought into view being laid out.)
        const p = this.prompt;
        if (relaid && p?.kind === "find" && p.page === page && p.query) {
          this.runFind(p, Date.now() - (p.scrolledAt ?? 0) < 1000 ? "settle" : "keep", p.target ?? p.result?.index ?? 0);
        }
      })
      .catch(() => {});
    void Promise.race([answer, Bun.sleep(1000)])
      .finally(() => {
        const again = page.scrollQuery === "again";
        page.scrollQuery = undefined;
        if (again && this.pages.has(sid) && this.geom.get(page)?.bar) this.trackScroll(page);
      });
  }

  /** Draws the page's scrollbar now, unless it already shows the same. */
  private redrawScrollbar(page: Page): void {
    const bar = this.geom.get(page)?.bar;
    if (!bar || !this.started || !this.attached || this.closingAll || this.covered()) return;
    const s = this.scrollbarSeq(page, bar, false);
    // (A toast may lie over it.)
    if (s) out(this.sync(s + this.toastSeq() + this.cursorSeq()));
  }

  /** The page's scrollbar (an empty column when it doesn't scroll); "" if unchanged and not `always`. */
  private scrollbarSeq(page: Page, bar: Rect, always = true): string {
    const cells = barCells(page.scroll, bar.rows, page.scrollMarks, page.scrollCurrent);
    const dragged = this.barDrag?.page === page;
    const key = `${bar.row},${bar.col},${bar.rows}:${dragged}:${cells?.map((c) => c.ch + c.fg + c.bg).join() ?? ""}`;
    if (!always && key === page.barDrawn) return "";
    page.barDrawn = key;
    const colour = { thumb: dragged ? C.muted : C.dim, track: C.backdrop, mark: C.yellow, current: C.orange };
    let s = "";
    for (let r = 0; r < bar.rows; r++) {
      if (this.menu?.contains(bar.col, bar.row + r)) continue; // (an open menu covers it there)
      const c = cells?.[r];
      s += at(bar.row + r, bar.col) + (c ? bg(colour[c.bg]) + fg(colour[c.fg]) + c.ch : bg(C.backdrop) + " ");
    }
    return s + RESET;
  }

  /** Cells the pages' pictures leave uncovered: an open menu, a split preview. */
  private holes(): Rect[] {
    const holes: Rect[] = [];
    if (this.menu) holes.push(this.menu.rect);
    const p = this.previewRect();
    if (p) holes.push(p);
    return holes;
  }

  /** The page whose pane shows a long dialog message in full (its picture is hidden meanwhile). */
  private panelPage: Page | null = null;

  /**
   * A dialog message too long for the address line (or with line breaks)
   * is shown in full over its page's pane; the address line keeps the
   * buttons.
   */
  private dialogPanel(): string {
    const p = this.prompt;
    const d = p?.kind === "dialog" ? p.page.dialog : null;
    const g = p?.kind === "dialog" ? this.geom.get(p.page) : undefined;
    const message = d && d.type !== "beforeunload" ? d.message : "";
    const fits = message && !/\n/.test(message) && width(message) + 40 < this.cols - this.mainCol();
    const page = p?.kind === "dialog" && message && !fits && g ? p.page : null;
    if (this.panelPage && this.panelPage !== page) {
      // Message gone: clear it and put the page's picture back.
      this.panelPage = null;
      setTimeout(() => this.fullRedraw(), 0);
    }
    if (!page || !g) return "";
    this.panelPage = page;
    const r = g.content;
    let s = page.imageIds.map(deleteImage).join("");
    page.imageIds = [];
    page.shown = undefined;
    page.placed = null;
    const inner = Math.max(10, Math.min(r.cols - 4, 100));
    const lines: string[] = [];
    for (const para of message.replace(/\r/g, "").split("\n")) {
      let rest = para;
      do {
        lines.push(truncate(rest, inner + 1).replace(/…$/, ""));
        rest = rest.slice(lines[lines.length - 1]!.length);
      } while (rest.length > 0 && lines.length < r.rows - 3);
    }
    const shown = lines.slice(0, Math.max(1, r.rows - 3));
    const left = r.col + Math.max(0, Math.floor((r.cols - inner - 4) / 2));
    const top = r.row + 1;
    for (let i = 0; i < r.rows; i++) s += at(r.row + i, r.col) + bg(C.backdrop) + " ".repeat(r.cols);
    s += at(top, left) + bg(C.background) + fg(C.yellow) + BOLD + clip("  ⚠ The page says:", inner + 4, C.yellow, C.background, true) + RESET;
    shown.forEach((line, i) => {
      s += at(top + 1 + i, left) + bg(C.background) + fg(C.text) + fit(`  ${line}`, inner + 4) + RESET;
    });
    return s;
  }

  /** Where the key reference goes: the pane area, or the sidebar's columns as well if that's too narrow. */
  private helpArea(): Rect {
    const area = this.paneArea();
    const HELP = helpTable(this.leaderLabel());
    const keyW = Math.max(...HELP.map(([k]) => width(k)));
    const descW = Math.max(...HELP.map(([, d]) => width(d)));
    return area.cols < keyW + descW + 4 ? { ...area, col: 1, cols: this.cols } : area;
  }

  /**
   * The key reference, drawn over the (blanked) pane area; two columns if
   * it's short. Too narrow a pane area takes the sidebar's columns as well,
   * and descriptions that still don't fit wrap as far as there are rows.
   */
  private helpOverlay(): string {
    const area = this.helpArea();
    const HELP = helpTable(this.leaderLabel());
    const keyW = Math.max(...HELP.map(([k]) => width(k)));
    const descW = Math.max(...HELP.map(([, d]) => width(d)));
    const colW = keyW + descW + 6;
    // A newer termium: what it is and how to get it, across the top.
    const news: [ink: Ink, text: string][] = [];
    const cur = this.opts.version;
    if (!this.updatesShown) {
      // This terminal opted out of update news.
    } else if (this.updateInstalled) {
      news.push([{ color: C.yellow, bold: true }, `  restart to update  termium ${cur} → ${displayVersion(this.updateInstalled)}`]);
      news.push([{ color: C.text }, `  installed; this session runs the old one until it restarts: ${this.leaderLabel()} U`]);
    } else if (this.updateLatest) {
      news.push([{ color: C.green, bold: true }, `  update available  termium ${cur} → ${displayVersion(this.updateLatest)}`]);
      news.push([{ color: C.text }, `  ${this.leaderLabel()} U updates, or run:`]);
    }
    const cmd = news.length && !this.updateInstalled;
    const wantW = Math.max(colW, cmd ? width(UPGRADE_CMD) + 4 : 0, ...news.map(([, t]) => width(t) + 2));
    if (cmd) {
      for (const l of wrapWords(UPGRADE_CMD, Math.max(1, Math.min(area.cols, wantW) - 4))) news.push([{ color: C.link }, `  ${l}`]);
    }
    if (news.length) news.push([{ color: C.text }, ""]);
    const fitsOne = HELP.length + news.length + 4 <= area.rows;
    const columns = !fitsOne && area.cols >= colW * 2 + 2 ? 2 : 1;
    const boxW = Math.min(area.cols, Math.max(colW * columns + 2, wantW));
    const help = columns === 1 ? helpLines(HELP, boxW, area.rows - news.length - 4) : { keyW, lines: HELP };
    const perCol = Math.ceil(help.lines.length / columns);
    const boxH = Math.min(area.rows, perCol + news.length + 4);
    const shown = Math.max(0, Math.min(perCol, boxH - 4 - news.length)); // entry rows per column that fit
    const top = area.row + Math.max(0, Math.floor((area.rows - boxH) / 2));
    const left = area.col + Math.max(0, Math.floor((area.cols - boxW) / 2));
    // (With placeholders the overlay's text replaces the cells showing them.)
    let s = this.placeholders ? "" : this.deleteOwnImages();
    for (let r = 0; r < area.rows; r++) s += at(area.row + r, area.col) + bg(C.backdrop) + " ".repeat(area.cols);
    const panel = bg(C.background) + fg(C.text);
    const hidden = Math.max(0, help.lines.length - shown * columns);
    s += at(top, left) + panel + BOLD + fg(C.accent) + clip(" termium keys", boxW, C.accent, C.background, true) + RESET;
    s += at(top + 1, left) + panel + fit("", boxW);
    const newsRows = Math.min(news.length, Math.max(0, boxH - 4));
    for (let r = 0; r < newsRows; r++) {
      const [ink, text] = news[r]!;
      s += at(top + 2 + r, left) + panel + inked(ink) + clip(text, boxW, ink.color, C.background, true) + RESET;
    }
    for (let r = 0; r < shown; r++) {
      let line = "";
      for (let c = 0; c < columns; c++) {
        const entry = help.lines[c * perCol + r];
        const text = entry && (entry[0] || entry[1]) ? `  ${entry[0].padEnd(help.keyW)}  ${entry[1]}` : "";
        line += columns === 1 ? text : fit(text, c === 0 ? colW : boxW - colW);
      }
      const heading = columns === 1 && HELP.some(([k, d]) => d === "" && k !== "" && k === help.lines[r]?.[0]);
      s += at(top + 2 + newsRows + r, left) + panel + (heading ? fg(C.accent) : "") + clip(line, boxW, heading ? C.accent : C.text, C.background, true) + RESET;
    }
    s += at(top + boxH - 2, left) + panel + fit("", boxW);
    const footer = hidden > 0 ? `  ${hidden} more: make the terminal taller · any key closes` : "  any key closes";
    s += at(top + boxH - 1, left) + panel + fg(C.dim) + clip(footer, boxW, C.dim, C.background, true) + RESET;
    return s + RESET;
  }

  /** Where the popup address bar is, and which list entry each of its rows shows. */
  private paletteHits: { box: Rect; rows: { row: number; item: PaletteItem }[] } | null = null;

  /**
   * The popup address bar and command palette (Ctrl+L), centred over the
   * (blanked) pane area: the text being typed, and below it what Enter or a
   * click can do with it (see paletteList), each action with its shortcut.
   */
  private paletteOverlay(p: UrlPrompt): string {
    const area = this.paneArea();
    this.paletteHits = null;
    if (area.row > this.rows) return ""; // (no room: the address line has the text and the cursor)
    const list = this.paletteList(p);
    const boxW = Math.min(area.cols, Math.max(40, Math.min(90, area.cols - 8)));
    // Short of room, just the text and what fits of the list.
    const compact = area.rows < 7;
    const listRows = Math.max(0, Math.min(12, area.rows - (compact ? 1 : 4)));
    const boxH = Math.min(area.rows, listRows + (compact ? 1 : 4));
    const top = area.row + Math.max(0, Math.floor((area.rows - boxH) / 2));
    const left = area.col + Math.max(0, Math.floor((area.cols - boxW) / 2));
    if (p.sel >= 0 && p.sel < p.first) p.first = p.sel;
    if (p.sel >= p.first + listRows) p.first = p.sel - listRows + 1;
    p.first = Math.max(0, Math.min(p.first, list.length - listRows));
    // (With placeholders the overlay's text replaces the cells showing them.)
    let s = this.placeholders ? "" : this.deleteOwnImages();
    for (let r = 0; r < area.rows; r++) s += at(area.row + r, area.col) + bg(C.backdrop) + " ".repeat(area.cols);
    const panel = bg(C.background) + fg(C.text);
    const dim = fg(C.dim);
    let row = top;
    if (!compact) s += at(row++, left) + panel + BOLD + fg(C.accent) + fit(" Go to an address, search, or run a command", boxW) + RESET;
    const label = " › ";
    const v = p.edit.view(Math.max(1, boxW - width(label) - 1));
    const text = p.edit.selectAll ? `\x1b[7m${v.text}\x1b[27m` : v.text;
    s += at(row, left) + bg(C.surface) + fg(C.accent) + label + fg(C.text) + text +
      " ".repeat(Math.max(0, boxW - width(label) - width(v.text))) + RESET;
    this.promptCursor = p.edit.selectAll ? null : { row, col: left + width(label) + v.cursorCol };
    row++;
    if (!compact) s += at(row++, left) + panel + fit("", boxW);
    const hits: { row: number; item: PaletteItem }[] = [];
    const icons: Record<PaletteItem["kind"], string> = { go: "→", action: "▸", tab: "▣", history: "↺" };
    for (let i = 0; i < listRows && row < top + boxH; i++, row++) {
      const index = p.first + i;
      const item = list[index];
      if (!item) {
        s += at(row, left) + panel + fit("", boxW) + RESET;
        continue;
      }
      const style = index === p.sel ? bg(C.hover) + fg(C.text) + BOLD : panel;
      // (An address keeps its end, where pages of one site differ.)
      let keys = item.hint ?? "";
      // Short of room, "^Space v" rather than cutting what the action is.
      if (item.kind === "action" && width(item.text) + width(keys) + 6 > boxW) keys = keys.replaceAll(this.leaderLabel(), this.leaderLabel(true));
      const hint = (item.kind === "history" ? truncateStart : truncate)(keys, Math.floor(boxW / 2));
      const textW = Math.max(1, boxW - 4 - (hint ? width(hint) + 2 : 0));
      const text = (icon: string, dim: string) =>
        fg(icon) + ` ${icons[item.kind]} ` + fg(C.text) + fit(item.text, textW) + "\x1b[22m" + fg(dim) + (hint ? `  ${hint}` : "") + " ";
      const drawn = text(index === p.sel ? C.accent : C.dim, C.dim);
      s += at(row, left) + style + drawn + RESET;
      this.zone(`row:${item.id}`, row, left, drawn, style, index === p.sel ? C.hover : C.background,
        // (Lit less than the highlighted row, the one Enter runs.)
        { width: boxW, hovered: index === p.sel ? text(C.accent, C.muted) : drawn, ...(index === p.sel ? {} : { over: bg(C.surface) }) });
      hits.push({ row, item });
    }
    if (!compact && row < top + boxH) {
      const where = list.length ? `${p.sel >= 0 ? p.sel + 1 : "–"}/${list.length}` : "no matches";
      s += at(row, left) + panel + dim + fit(`  ${where} · ↑↓ choose · Enter · Esc closes · > commands only`, boxW) + RESET;
    }
    this.paletteHits = { box: { row: top, col: left, rows: boxH, cols: boxW }, rows: hits };
    return s + RESET;
  }

  /**
   * What the popup address bar offers for its text: go to it (or search
   * for it), then the actions, open tabs and pages seen before that match.
   * The text as it opened (the address, selected) lists everything;
   * ">" lists actions and tabs only. The highlight stays on its entry as
   * pages come and go (none, if it's gone), and goes back to the first row
   * whenever the text changes.
   */
  private paletteList(p: UrlPrompt): PaletteItem[] {
    const typed = p.edit.text.trim();
    const commands = !p.edit.selectAll && typed.startsWith(">");
    let query = p.edit.selectAll ? "" : commands ? typed.slice(1).trim() : typed;
    // ("^Space v", as a narrow box shows it, finds "Ctrl+Space v".)
    const short = this.leaderLabel(true).toLowerCase();
    query = query.split(/\s+/).map((k) => (k.toLowerCase() === short ? this.leaderLabel() : k)).join(" ");
    let go: PaletteItem | null = null;
    const url = commands ? null : toUrl(typed, this.opts.search);
    if (url) {
      const search = url === this.opts.search.replace("%s", encodeURIComponent(typed));
      go = {
        kind: "go", id: "go",
        text: search ? `Search for ${typed}` : `Go to ${url}`,
        hint: "Enter",
        run: () => {
          if (this.pages.has(p.page.sessionId)) this.go(p.page, url);
        },
      };
    }
    const items = [...this.commandActions().map(actionItem), ...this.tabItems()];
    if (!commands) items.push(...this.historyItems(p.page));
    const list = paletteRows(query, go, items);
    const key = `${p.edit.selectAll}:${p.edit.text}`;
    if (p.selFor !== key) {
      p.selFor = key;
      p.sel = list.length && (go || commands) ? 0 : -1;
      p.picked = list[p.sel]?.id ?? null;
      p.first = 0;
    }
    p.sel = list.findIndex((it) => it.id === p.picked);
    if (p.sel < 0) p.picked = null;
    return list;
  }

  /** Moves the popup address bar's highlight by `step` rows. */
  private paletteMove(p: UrlPrompt, step: number): void {
    const list = this.paletteList(p);
    if (list.length) p.sel = Math.max(0, Math.min(list.length - 1, p.sel + step));
    p.picked = list[p.sel]?.id ?? null;
    this.queueChrome();
  }

  /** Open pages other than this one, in every tab and space (choosing one shows it). */
  private tabItems(): PaletteItem[] {
    const items: PaletteItem[] = [];
    for (const space of this.spaces) {
      space.tabs.forEach((tab, i) => {
        for (const page of leaves(tab.root)) {
          if (page === this.focused) continue;
          let where = space === this.space ? (i < 9 ? `${this.leaderLabel()} ${i + 1}` : `tab ${i + 1}`) : `${space.name} · tab ${i + 1}`;
          // A pane its tab's shortcut wouldn't focus.
          if (tab === this.tab) where = "in this tab";
          else if (page !== tab.focused) where = `${space === this.space ? "" : `${space.name} · `}tab ${i + 1}, other pane`;
          items.push({ kind: "tab", id: `tab ${page.sessionId}`, text: pageTitle(page), hint: where, keywords: displayUrl(page), run: () => void this.agentSelect(page) });
        }
      });
    }
    return items;
  }

  /** Pages seen in this session and no longer open, latest first (choosing one opens it in `page`). */
  private historyItems(page: Page): PaletteItem[] {
    const open = new Set([...this.pages.values()].map((p) => pageKey(p.url)));
    const items: PaletteItem[] = [];
    for (const [key, { url, title }] of [...this.visited].reverse()) {
      if (open.has(key)) continue;
      items.push({
        kind: "history", id: `history ${key}`, text: title || url, hint: url.replace(/^https?:\/\//, ""), keywords: url,
        run: () => {
          if (this.pages.has(page.sessionId)) this.go(page, url);
        },
      });
    }
    return items;
  }

  /** Pages seen in this session, oldest first, by pageKey. */
  private visited = new Map<string, { url: string; title: string }>();

  private remember(page: Page): void {
    const url = displayUrl(page);
    if (!url || url.startsWith("chrome")) return;
    const key = pageKey(url);
    this.visited.delete(key);
    this.visited.set(key, { url, title: page.title && page.title !== url && !page.title.includes(MARKER) ? page.title : "" });
    if (this.visited.size > 200) this.visited.delete(this.visited.keys().next().value!);
  }

  /**
   * Everything termium can do from the keyboard, with its shortcut: the
   * command palette's actions (every one after the leader and the global ones).
   */
  commandActions(): PaletteAction[] {
    const g = (combo: string) => () => void this.globalShortcut(combo);
    const L = this.leaderLabel();
    const b = (combo: string, ev?: KeyEvent) => () => this.prefixAction(combo, ev ?? PALETTE_KEY);
    return [
      { label: "New tab", keys: "Ctrl+T", keywords: `${L} c open`, run: g("ctrl+t") },
      { label: "Close pane", keys: "Ctrl+W", keywords: `${L} x`, run: g("ctrl+w") },
      { label: "Close tab", keys: `${L} X`, run: b("shift+x") },
      ...(this.closed.length ? [{ label: "Reopen closed tab or space", keys: "Ctrl+Shift+T", keywords: `${L} u undo close restore`, run: g("ctrl+shift+t") }] : []),
      { label: "Back", keys: "Alt+←", keywords: "history previous page", run: g("alt+arrowleft") },
      { label: "Forward", keys: "Alt+→", keywords: "history next page", run: g("alt+arrowright") },
      { label: "Reload", keys: "Ctrl+R", keywords: "F5 refresh", run: g("ctrl+r") },
      { label: "Reload, bypassing the cache", keys: "Ctrl+Shift+R", keywords: "hard refresh", run: g("ctrl+shift+r") },
      { label: "Find in page", keys: `${L} f`, keywords: "search text", run: b("f") },
      { label: "Link hints", keys: `${L} o`, keywords: "open click links buttons labels keyboard vimium", run: b("o") },
      { label: "Pick an element for an agent", keys: `${L} g`, keywords: "element picker select inspect copy", run: b("g") },
      { label: "Copy selection", keys: "Ctrl+C", keywords: "clipboard", run: () => this.focused && void this.copySelection(this.focused) },
      {
        label: "Copy page address", keys: "", keywords: "url link clipboard",
        run: () => this.focused && !this.focused.url.includes(MARKER) && this.copyText(this.focused.url, "address"),
      },
      { label: "Zoom in", keys: "Alt+=", keywords: "bigger larger", run: g("alt+=") },
      { label: "Zoom out", keys: "Alt+-", keywords: "smaller", run: g("alt+-") },
      { label: "Reset zoom", keys: "Alt+0", keywords: "actual size", run: g("alt+0") },
      { label: "Next tab", keys: `${L} n`, run: b("n") },
      { label: "Previous tab", keys: `${L} p`, run: b("p") },
      { label: "Split right", keys: `${L} v`, keywords: "pane vertical", run: b("v") },
      { label: "Split down", keys: `${L} -`, keywords: "pane horizontal", run: b("-") },
      { label: "Split left", keys: "", keywords: "pane vertical", run: () => this.focused && this.splitSide(this.focused, "left") },
      { label: "Split up", keys: "", keywords: "pane horizontal", run: () => this.focused && this.splitSide(this.focused, "up") },
      { label: "Equalize panes", keys: "", keywords: "even same size reset", run: () => this.equalizeTab() },
      { label: "Focus pane left", keys: `${L} h`, run: b("h") },
      { label: "Focus pane down", keys: `${L} j`, run: b("j") },
      { label: "Focus pane up", keys: `${L} k`, run: b("k") },
      { label: "Focus pane right", keys: `${L} l`, run: b("l") },
      { label: "Zoom pane", keys: `${L} z`, keywords: "maximize fullscreen", run: b("z") },
      { label: "Resize panes", keys: `${L} r`, run: b("r") },
      { label: "Switch space", keys: `${L} w`, keywords: "spaces workspace", run: b("w") },
      { label: "New space", keys: `${L} N`, keywords: "workspace", run: b("shift+n") },
      { label: "Rename space", keys: `${L} W`, keywords: "workspace", run: b("shift+w") },
      { label: "Close space", keys: `${L} D`, keywords: "workspace", run: b("shift+d") },
      { label: "Toggle sidebar", keys: `${L} b`, keywords: "spaces hide show", run: b("b") },
      { label: "Toggle chromeless", keys: `${L} F`, keywords: "hide show bars tab address fullscreen full page", run: b("shift+f") },
      { label: "Mute / unmute tab", keys: `${L} m`, keywords: "sound audio silence volume", run: b("m") },
      { label: `Send ${L} to the page`, keys: `${L} ${L}`, run: b(this.leader, leaderKey(this.leader)) },
      { label: "Detach", keys: `${L} d`, keywords: "attach background", run: b("d") },
      { label: "Update termium", keys: `${L} U`, keywords: "upgrade restart", run: b("shift+u") },
      { label: "Keyboard shortcuts", keys: `${L} ?`, keywords: "help keys", run: b("?") },
      { label: "Quit", keys: "Ctrl+Q", keywords: `${L} q exit`, run: g("ctrl+q") },
    ];
  }

  // ---------------------------------------------------------- updates
  //
  // Update news never takes the keyboard on its own: a newer release, an
  // update's progress and the restart it needs show as a notice in the
  // address line (when nothing else is open there) and a badge in the tab
  // bar. Only Ctrl+B U, or a click on the notice or the badge, opens the
  // update box, whose keys answer it; any other key closes the box and goes
  // on as usual, and a paste always reaches the page.

  /** A newer release (the tab bar's badge). */
  private updateLatest: string | null = null;
  /** A newer termium installed on disk: this session runs the old one until it restarts. */
  private updateInstalled: string | null = null;
  /** The attached terminal wants update news (it didn't opt out): otherwise none is shown. */
  private updatesShown = false;
  /** What there is to answer or know (an offer, an update under way, its outcome, a restart due). */
  private updateBox: UpdateBox | null = null;
  /**
   * The newest release offered in this session's life: a release is offered
   * once, and after that only a newer one is (whether the first was
   * answered "later" or replaced in the notice by a newer one).
   */
  private lastOffered: string | null = null;
  /** Installed versions a restart was offered for. */
  private offered = new Set<string>();
  private badgeHit: [number, number] | null = null;
  private noticeHit: [number, number] | null = null;
  /** Why `u` can't update here, worked out when the box opens. */
  private updateBlocker: string | null = null;

  /** Set before a terminal attaches: whether it shows update news at all. */
  setUpdatesShown(on: boolean): void {
    if (this.updatesShown === on) return;
    this.updatesShown = on;
    if (!on && this.mode === "update") {
      this.mode = "normal";
      this.fullRedraw();
    }
    this.queueChrome();
  }

  /** A release the user skipped (never offered). */
  private skippedTag: string | null = null;

  /** Whether `tag` may be offered: not skipped, and newer than anything offered in this session. */
  private mayOffer(tag: string): boolean {
    return tag !== this.skippedTag && (!this.lastOffered || isNewer(tag, this.lastOffered));
  }

  /** A release the user skipped (maybe in another session): never offered, and an offer of it on screen is withdrawn. */
  updateSkipped(tag: string | null | undefined): void {
    if (!tag) return;
    this.skippedTag = tag;
    const box = this.updateBox;
    if (box?.state !== "offer" || box.tag !== tag) return;
    this.updateBox = null;
    if (this.mode === "update") this.closeUpdate(false);
    else this.queueChrome();
  }

  /**
   * The latest release is `tag` (the newest stable one a check found): a
   * badge or offer of a release newer than that (one pulled since, say), or
   * not newer than this termium, is withdrawn.
   */
  latestRelease(tag: string): void {
    if (!parseVersion(tag)) return;
    const stale = (t: string | null) => !!t && (isNewer(t, tag) || !isNewer(t, this.opts.version));
    if (stale(this.updateLatest)) {
      this.updateLatest = isNewer(tag, this.opts.version) ? tag : null;
      this.queueChrome();
    }
    const box = this.updateBox;
    if (box?.state === "offer" && stale(box.tag)) {
      this.updateBox = null;
      if (this.mode === "update") this.closeUpdate(false);
      else this.queueChrome();
    }
  }

  /** The update check found newer release `tag`; `offer` is false when the user skipped it. */
  updateAvailable(tag: string, offer: boolean): void {
    if (!offer) this.updateSkipped(tag);
    if (!isNewer(tag, this.opts.version)) return;
    if (this.updateInstalled && !isNewer(tag, this.updateInstalled)) return; // that one's installed already
    if (this.updateLatest !== tag) {
      this.updateLatest = tag;
      this.queueChrome();
    }
    const box = this.updateBox;
    if (box?.state === "offer") {
      if (box.tag === tag || !isNewer(tag, box.tag)) return;
      // A newer release makes the one offered out of date: it's offered
      // instead if it may be, else nothing is (it was skipped).
      if (this.mayOffer(tag)) {
        box.tag = tag;
        this.lastOffered = tag;
      } else {
        this.updateBox = null;
        if (this.mode === "update") this.closeUpdate(false);
      }
      this.queueChrome();
      return;
    }
    if (box) return; // an update under way (or done) isn't interrupted
    if (!this.mayOffer(tag)) return;
    this.lastOffered = tag;
    this.updateBox = { tag, state: "offer" };
    this.queueChrome();
  }

  /** The newer termium that was installed is gone (or another version now): no restart into it is offered. */
  clearInstalled(): void {
    this.updateInstalled = null;
    if (this.updateBox && (this.updateBox.state === "installed" || this.updateBox.state === "done")) {
      this.updateBox = null;
      if (this.mode === "update") this.closeUpdate(false);
    }
    this.queueChrome();
  }

  /** A terminal running a newer termium attached: that one is installed, and this session runs the old one. */
  newerInstalled(version: string): void {
    if (!isNewer(version, this.opts.version)) return;
    if (this.updateInstalled && !isNewer(version, this.updateInstalled)) return;
    this.updateInstalled = version;
    if (this.updateLatest && !isNewer(this.updateLatest, version)) this.updateLatest = null;
    this.queueChrome();
    const box = this.updateBox;
    if (box && box.state !== "offer") return;
    if (this.offered.has(`installed:${version}`)) return;
    this.offered.add(`installed:${version}`);
    this.updateBox = { tag: version, state: "installed" };
  }

  updateStep(step: Step): void {
    const box = this.updateBox;
    if (box?.state !== "working") return;
    box.step = step;
    this.queueChrome();
  }

  /** The self-update ended: `installed` is the version now on disk, or `error` why it failed. */
  /** When the last update's outcome came. */
  private updateResultAt = 0;

  updateDone(tag: string, installed: string | null, error: string | null, path?: string): void {
    this.updateResultAt = Date.now();
    if (installed) {
      this.updateInstalled = installed;
      this.updateLatest = null;
    }
    this.updateBox = { tag: installed ?? tag, state: error ? "failed" : "done", error: error ?? undefined, path };
    this.queueChrome();
  }

  /** Puts the box away; with `answered`, what it asked is settled (an update under way carries on). */
  private closeUpdate(answered: boolean): void {
    if (answered && this.updateBox?.state !== "working") this.updateBox = null;
    this.mode = "normal";
    this.fullRedraw();
  }

  /** Ctrl+B U, or a click on the notice or the badge: the box for what's known, else says there's nothing. */
  private openUpdate(): void {
    // A restart into a termium already installed isn't update news: it's offered whatever the opt-outs.
    if (!this.updatesShown && !(this.updateInstalled && (!this.updateBox || this.updateBox.state === "installed" || this.updateBox.state === "done"))) {
      this.showToast("Update news is off in this terminal (--no-update-check, TERMIUM_NO_UPDATE_CHECK or CI)", 5000);
      return;
    }
    if (!this.updateBox) {
      if (this.updateInstalled) this.updateBox = { tag: this.updateInstalled, state: "installed" };
      else if (this.updateLatest && this.updateLatest === this.skippedTag) {
        this.showToast(`termium ${displayVersion(this.updateLatest)} was skipped (termium update installs it)`, 5000);
        return;
      } else if (this.updateLatest) this.updateBox = { tag: this.updateLatest, state: "offer" };
      else {
        this.showToast(`termium ${this.opts.version}: no newer release known (termium check-update checks now)`, 5000);
        return;
      }
    }
    // Opened on purpose: its outcome is on screen, keys from now on are meant for it.
    this.updateResultAt = 0;
    this.updateBlocker = this.updateBox.state === "offer" ? (this.opts.update ? this.opts.update.blocker() : "updates aren't available here") : null;
    this.prompt = null;
    this.mode = "update";
    this.fullRedraw();
  }

  /**
   * Keys while the box is open (it was opened on purpose). Only its letters
   * act (u, l, s, r); Escape closes it; any other key (Enter and Space
   * included) closes it and goes on as usual.
   */
  private updateKey(ev: KeyEvent, combo: string): void {
    const box = this.updateBox;
    // A key that arrives just as an update ended was pressed before its outcome
    // was on screen: it never dismisses that outcome (the failure and its hint stay).
    const fresh = Date.now() - this.updateResultAt < 600;
    const pass = () => {
      this.closeUpdate(box?.state === "failed" && !fresh);
      this.onKey(ev);
    };
    if (!box) return pass();
    if (combo === "escape") return this.closeUpdate(box.state === "failed" && !fresh);
    if (fresh && (box.state === "done" || box.state === "failed")) return pass();
    const shown = displayVersion(box.tag);
    switch (box.state) {
      case "offer":
        if (combo === "u" && !this.updateBlocker && this.opts.update) {
          box.state = "working";
          box.step = "downloading";
          this.opts.update.start(box.tag);
          this.queueChrome();
        } else if (combo === "s") {
          this.skippedTag = box.tag;
          this.closeUpdate(true);
          const t = this.ticket({ sameUi: false });
          void this.opts.update?.skip(box.tag).then((saved) =>
            t.valid() && this.updatesShown && this.showToast(
              saved
                ? `termium ${shown} skipped: not offered again`
                : `termium ${shown} skipped in this session only: couldn't save it (the update cache is busy)`,
              saved ? 4000 : 8000,
            ),
          );
        } else if (combo === "l") {
          this.closeUpdate(true);
        } else pass();
        return;
      case "working":
        return pass();
      case "done":
      case "installed":
        if (combo === "r") {
          this.closeUpdate(false);
          void this.requestRestart();
        } else if (combo === "l") {
          this.closeUpdate(true);
          this.showToast(`This session runs termium ${this.opts.version} until it restarts (${this.leaderLabel()} U restarts it)`, 5000);
        } else pass();
        return;
      case "failed":
        return pass();
    }
  }

  /** Restarts into the installed termium; first asks if a page may have unsaved changes (as Ctrl+Q does). */
  private async requestRestart(): Promise<void> {
    const t = this.ticket();
    const asking = (await Promise.all([...this.pages.values()].map((page) => this.wouldAsk(page)))).filter(Boolean).length;
    // (A restart isn't update news: it goes ahead with update checks off too.)
    if (!t.valid()) return this.opts.log("restart: the terminal that asked left or opened something else meanwhile; dropped");
    if (asking === 0 && this.downloads.size === 0) return this.opts.update?.restart(false);
    this.askRestart(asking);
  }

  /** "Restart anyway?": yes restarts without asking again. */
  private askRestart(asking: number): void {
    const downloading = this.downloads.size;
    const reasons = [
      asking ? `${asking === 1 ? "a page" : `${asking} pages`} may have unsaved changes` : "",
      downloading ? `${downloading === 1 ? "a download is" : `${downloading} downloads are`} in progress` : "",
    ].filter(Boolean).join(" and ");
    this.prompt = {
      kind: "confirm",
      tag: "restart",
      message: `${reasons[0]!.toUpperCase()}${reasons.slice(1)}. Restart anyway?`,
      onYes: () => this.opts.update?.restart(true),
      edit: new LineEdit("", false),
    };
    this.queueChrome();
  }

  /**
   * Right before a restart (after the checks that take a while): still fine?
   * The person may have started typing into a page meanwhile: then they're
   * asked again, and it's false; false too if they left or opened something.
   */
  async restartStillSafe(t: { valid: () => boolean }): Promise<boolean> {
    const asking = (await Promise.all([...this.pages.values()].map((page) => this.wouldAsk(page)))).filter(Boolean).length;
    if (!t.valid()) {
      this.opts.log("restart: the terminal that asked left or opened something else meanwhile; dropped");
      return false;
    }
    if (asking === 0 && this.downloads.size === 0) return true;
    this.opts.log("restart: a page may have unsaved changes now; asking again");
    this.askRestart(asking);
    return false;
  }


  /** The notice in the address line: the longest wording that fits `room` columns ("" if none). */
  private notice(room: number): { text: string; style: string } {
    const box = this.updateBox;
    const quiet = this.mode === "normal" || (this.chromeless && this.mode === "prefix");
    if (!box || !this.updatesShown || !quiet || this.prompt) return { text: "", style: "" };
    const nv = displayVersion(box.tag);
    const cur = this.opts.version;
    const L = this.leaderLabel();
    const S = this.leaderLabel(true);
    const [style, options] =
      box.state === "offer" ? [fg(C.green) + BOLD, [
        `↑ termium ${nv} is available (you have ${cur}) · ${L} U`,
        `↑ termium ${nv} is available · ${L} U`,
        `↑ ${nv} · ${S} U`,
      ]] :
      box.state === "working" ? [fg(C.yellow), [`updating to termium ${nv}: ${stepLabel(box.step ?? "downloading")}`, `updating…`]] :
      box.state === "failed" ? [fg(C.red) + BOLD, [`✗ update to termium ${nv} failed · ${L} U`, `✗ update failed · ${S} U`, `✗ ${S} U`]] :
      [fg(C.yellow) + BOLD, [
        `↻ termium ${nv} is installed; this session runs ${cur} · ${L} U restarts`,
        `↻ termium ${nv} installed · ${L} U restarts`,
        `↻ ${nv} · ${S} U`,
      ]];
    const text = (options as string[]).map((t) => ` ${t} `).find((t) => width(t) <= room) ?? "";
    return { text, style: style as string };
  }

  /** The tab bar's badge: a newer release (↑), or a newer termium installed and waiting for a restart (↻). */
  private badge(full: number): { text: string; style: string } | null {
    const short = full < 50;
    if (!this.updatesShown) return null;
    if (this.updateInstalled) {
      return { text: short ? " ↻ " : ` ↻ v${displayVersion(this.updateInstalled)} `, style: bg(C.backdrop) + fg(C.yellow) + BOLD };
    }
    if (this.updateLatest) {
      return { text: short ? " ↑ " : ` ↑ v${displayVersion(this.updateLatest)} `, style: bg(C.backdrop) + fg(C.green) + BOLD };
    }
    return null;
  }

  /** The update box, over the (blanked) pane area. */
  private updateOverlay(): string {
    const box = this.updateBox;
    if (!box) return "";
    const area = this.paneArea();
    const cur = this.opts.version;
    const nv = displayVersion(box.tag);
    const boxW = Math.min(area.cols, 96);
    const inner = Math.max(1, boxW - 2);
    type Seg = [ink: Ink, text: string];
    const lines: Seg[][] = [];
    const txt = { color: C.text };
    const key = { color: C.accent, bold: true };
    const ok = { color: C.green, bold: true };
    const dim = { color: C.dim };
    const add = (...segs: Seg[]) => lines.push(segs);
    const blank = () => lines.push([]);
    const wrapped = (ink: Ink, text: string) => {
      for (const l of wrapWords(text, inner - 1)) add([ink, ` ${l}`]);
    };
    // Each choice's line is clickable: a click does what its key does.
    const choiceAt = new Map<number, string>();
    const choice = (k: string, what: string) => {
      choiceAt.set(lines.length, k);
      add([key, ` ${k.padEnd(5)}`], [txt, what]);
    };
    const headline = () => add([ok, ` termium ${nv}`], [txt, ` is available (you have ${cur})`]);
    const byHand = () => {
      add([dim, " update by hand:"]);
      wrapped({ color: C.link }, UPGRADE_CMD);
    };
    let title = "";
    let footer = "";
    switch (box.state) {
      case "offer":
        title = "update available";
        headline();
        blank();
        if (this.updateBlocker) {
          wrapped(txt, `This termium can't update itself: ${this.updateBlocker}.`);
          blank();
          byHand();
          blank();
          choice("l", "later: ask again when this session restarts");
          choice("s", "skip this version");
          footer = "l later · s skip";
        } else {
          choice("u", "update now: download, verify and replace the termium binary");
          choice("l", "later: ask again when this session restarts");
          choice("s", "skip this version");
          footer = "u update · l later · s skip · Esc close";
        }
        break;
      case "working":
        title = "updating";
        headline();
        blank();
        add([{ color: C.yellow }, ` updating to ${nv}: ${stepLabel(box.step ?? "downloading")}`]);
        footer = "Esc puts this away (the update carries on)";
        break;
      case "done":
      case "installed":
        title = box.state === "done" ? "updated" : "restart to update";
        if (box.state === "done") {
          add([ok, ` ✓ updated to termium ${nv}`]);
          if (box.path) wrapped(dim, box.path);
        }
        else add([ok, ` termium ${nv}`], [txt, " is installed"]);
        blank();
        wrapped(txt, `This session keeps running termium ${cur} until it restarts.`);
        blank();
        choice("r", "restart now: reopens your spaces, tabs and splits");
        add([txt, "       (pages reload; text typed into them is lost)"]);
        choice("l", `later: ${this.leaderLabel()} U restarts it any time`);
        footer = "r restart · l later · Esc close";
        break;
      case "failed":
        title = "update failed";
        add([{ color: C.red, bold: true }, ` ✗ update to ${nv} failed`]);
        wrapped(txt, box.error ?? "");
        blank();
        byHand();
        footer = "Esc close";
        break;
    }
    const boxH = Math.min(area.rows, lines.length + 4);
    const top = area.row + Math.max(0, Math.floor((area.rows - boxH) / 2));
    const left = area.col + Math.max(0, Math.floor((area.cols - boxW) / 2));
    const panel = bg(C.background) + fg(C.text);
    let s = this.placeholders ? "" : this.deleteOwnImages();
    for (let r = 0; r < area.rows; r++) s += at(area.row + r, area.col) + bg(C.backdrop) + " ".repeat(area.cols);
    s += at(top, left) + panel + BOLD + fg(C.accent) + clip(` ${title}`, boxW, C.accent, C.background, true) + RESET;
    s += at(top + 1, left) + panel + fit("", boxW);
    const shown = Math.max(0, boxH - 4);
    for (let i = 0; i < shown; i++) {
      const k = choiceAt.get(i);
      if (k) this.clicks.add(top + 2 + i, left, boxW, (b) => b === 0 && this.updateKey(letterKey(k), k));
      let line = "";
      let used = 0;
      for (const [ink, text] of lines[i] ?? []) {
        const t = clip(text, Math.max(0, boxW - used), ink.color, C.background);
        if (!t) break;
        line += panel + inked(ink) + t + RESET;
        used += width(t);
      }
      s += at(top + 2 + i, left) + line + panel + " ".repeat(Math.max(0, boxW - used)) + RESET;
      if (k) {
        const text = (on: string) => {
          let [t, w] = ["", 0];
          for (const [ink, seg] of lines[i] ?? []) {
            const c = clip(seg, Math.max(0, boxW - w), ink.color, on);
            t += "\x1b[22m" + inked(ink) + c;
            w += width(c);
          }
          return t + " ".repeat(Math.max(0, boxW - w));
        };
        this.zone(`update:${k}`, top + 2 + i, left, text(C.background), panel, C.background, { width: boxW, hovered: text(this.hoverBg(C.background)) });
      }
    }
    s += at(top + boxH - 2, left) + panel + fit("", boxW);
    s += at(top + boxH - 1, left) + panel + fg(C.dim) + clip(`  ${footer}`, boxW, C.dim, C.background, true) + RESET;
    // Its keys ("u update · l later") click too: in a short terminal the choice lines may be cut.
    let x = left + 2;
    for (const seg of footer.split(" · ")) {
      const k = /^([a-z]) /.exec(seg)?.[1];
      if (k && x + width(seg) <= left + boxW) {
        this.clicks.add(top + boxH - 1, x, width(seg), (b) => b === 0 && this.updateKey(letterKey(k), k));
        this.zone(`updatekey:${k}`, top + boxH - 1, x, seg, bg(C.background) + fg(C.dim), C.background);
      }
      x += width(seg) + 3;
    }
    return s + RESET;
  }

  /** Chromeless: says it on the line over the top, as the hidden bars would (see stripWanted). */
  private say(text: string, ms = 3000): void {
    this.noteHint();
    this.said = { text, until: Date.now() + ms };
    if (this.saidTimer) clearTimeout(this.saidTimer);
    this.saidTimer = setTimeout(() => this.queueChrome(), ms + 20);
    this.queueChrome();
  }

  /** Says that a page is loading or loaded (or a hint): never in place of anything else still showing. */
  private sayNav(text: string, ms: number, hint = false): void {
    const t = this.said;
    if (t && !t.nav && t.until > Date.now()) return;
    this.say(text, ms);
    this.said!.nav = true;
    if (hint && this.attached) this.said!.hint = Date.now();
  }

  /** Chromeless, there's no tab bar to say which tab shows: the line over the top does. (Call before the redraw: one redraw shows it.) */
  private sayTab(): void {
    const space = this.space;
    const tab = this.tab;
    if (!this.chromeless || !space || !tab) return;
    const where = this.spaces.length > 1 ? `${space.name}: ` : "";
    // (A tab just opened has no title yet: see sayTitle.)
    const title = displayUrl(tab.focused) ? `: ${pageTitle(tab.focused)}` : "";
    this.say(`${where}Tab ${space.active + 1} of ${space.tabs.length}${title}`, 1500);
    this.said!.tab = tab.focused;
  }

  /**
   * Shows a toast for `ms` (longer while hovered), stacked over the pages'
   * bottom-right corner. A click dismisses it; with an action, a click on
   * its label runs it first. Returns its id (for dismissToast).
   */
  showToast(text: string, ms = 3000, action?: ToastAction): number {
    const now = Date.now();
    // The same note again starts over rather than stacking a copy.
    const same = action ? -1 : this.toasts.findIndex((t) => t.text === text && !t.action);
    if (same >= 0) this.toasts.splice(same, 1);
    this.holdToasts();
    const toast: Toast = { id: this.nextToast++, text, ms, left: ms, since: this.toastsHeld ? null : now, action };
    // Under the others, or (they grow upwards) over the one the pointer is on: it stays where it is.
    const at = this.toastHover ? this.toasts.indexOf(this.toastHover) : -1;
    this.toasts.splice(at >= 0 ? at : this.toasts.length, 0, toast);
    while (this.toasts.length > TOAST_MAX) this.toasts.splice(this.toasts.indexOf(dropToast(this.toasts, this.toastHover)), 1);
    this.toastChanged();
    this.startToasts();
    return toast.id;
  }

  private startToasts(): void {
    if (this.toasts.length && !this.toastTick) this.toastTick = setInterval(() => this.tickToasts(), 40);
  }

  private stopToasts(): void {
    if (this.toastTick) clearInterval(this.toastTick);
    this.toastTick = null;
  }

  dismissToast(id: number): void {
    const before = this.toasts.length;
    this.toasts = this.toasts.filter((t) => t.id !== id);
    if (this.toasts.length !== before) this.toastChanged();
  }

  private toastChanged(): void {
    if (this.toastHover && !this.toasts.includes(this.toastHover)) this.toastHover = null;
    this.queueChrome();
  }

  /** Stops the toasts' timers while they can't be seen, and starts them again after. */
  private holdToasts(): void {
    // (With no terminal attached they run on: what happened then is old news in the next one.)
    const held = this.attached && (this.covered() || !!this.panelPage || !!this.menu || !!this.preview);
    if (held === this.toastsHeld) return;
    this.toastsHeld = held;
    const now = Date.now();
    for (const t of this.toasts) {
      if (held) pause(t, now);
      else if (t !== this.toastHover) resume(t, now);
    }
  }

  /** Shrinks the timer lines and lets expired toasts go. */
  private tickToasts(): void {
    if (!this.attached) return this.stopToasts(); // (attach starts it again)
    this.holdToasts();
    const now = Date.now();
    if (this.toastHover && this.pointer && now - this.pointer.at > HOVER_MS) {
      this.pointer = null;
      this.hoverToast(null);
    }
    const live = this.toasts.filter((t) => remaining(t, now) > 0);
    if (live.length !== this.toasts.length) {
      this.toasts = live;
      this.toastChanged();
    }
    if (!this.toasts.length && !this.toastBoxes.length) {
      return this.stopToasts();
    }
    if (!this.started || this.closingAll || !this.attached || this.covered()) return;
    const boxes = this.layToasts();
    if (boxes.length !== this.toastBoxes.length || boxes.some((b, i) => !sameBox(b, this.toastBoxes[i]!))) return this.queueChrome();
    this.toastBoxes = boxes;
    const last = this.toastLast;
    const s = this.toastSeq();
    if (s !== last) out(this.sync(s + this.cursorSeq()));
  }

  /** Where toasts go now: the bottom-right corner of the pages (over every pane: one may be too small). */
  private layToasts(): ToastBox[] {
    this.holdToasts();
    if (this.toastsHeld) return [];
    const now = Date.now();
    // Up to the scrollbar in the last column. (Chromeless there's none, but in placeholder
    // cells a row's cells count on from the one to their left: none may come after a toast.)
    return layoutToasts(this.toasts.filter((t) => remaining(t, now) > 0), this.paneArea(), this.chromeless && this.placeholders ? 0 : 1, this.toastHover);
  }

  /** Lays the toasts out anew and clears the cells they've left. */
  private placeToasts(): string {
    const boxes = this.layToasts();
    // Toasts shift as others come and go: the one under the pointer now waits.
    const p = this.pointer;
    this.hoverToast((p && boxes.find((b) => inRect(b, p.col, p.row))?.toast) ?? null);
    const gone = this.toastBoxes.filter((old) => !boxes.some((b) => sameBox(b, old)));
    let s = "";
    for (const r of gone) for (let y = 0; y < r.rows; y++) s += at(r.row + y, r.col) + RESET + " ".repeat(r.cols);
    if (gone.length && this.placeholders) {
      // Cleared cells were part of a picture: write its placeholders again.
      setTimeout(() => {
        for (const page of this.geom.keys()) page.placed = null;
        for (const page of this.geom.keys()) this.paint(page);
      }, 0);
    }
    this.toastBoxes = boxes;
    return s;
  }

  /** The toasts' cells, where they were last placed. */
  private toastSeq(): string {
    const now = Date.now();
    let s = "";
    for (const b of this.toastBoxes) {
      const t = b.toast;
      const boxBg = bg(t === this.toastHover ? C.hover : C.surface);
      const { action, close } = b;
      const textW = b.cols - 1 - width(action + close);
      b.lines.forEach((line, i) => {
        s += at(b.row + i, b.col) + boxBg + fg(C.text) + " " + fit(line, textW);
        s += i > 0 ? " ".repeat(width(action + close)) : fg(C.link) + BOLD + action + RESET + boxBg + fg(C.dim) + close;
      });
      s += at(b.row + b.lines.length, b.col) + boxBg + fg(C.orange) + timerBar(remaining(t, now) / t.ms, b.cols) + RESET;
    }
    this.toastLast = s;
    return s;
  }

  /** A press on a toast: its action (on the label), and it goes. */
  private toastClick(ev: MouseEvent, box: ToastBox, col: number, row: number): void {
    const t = box.toast;
    if (ev.button > 2 || !this.toasts.includes(t)) return; // (gone since it was drawn)
    this.dismissToast(t.id);
    const a = box.actionHit;
    if (t.action && ev.button === 0 && a && row === box.row && col >= a[0] && col < a[1]) {
      try {
        t.action.run();
      } catch (e) {
        this.opts.log(`toast action failed: ${e}`);
      }
    }
  }

  /** Pauses the timer of the toast under the pointer (only); true if that changed. */
  private hoverToast(t: Toast | null): boolean {
    if (t === this.toastHover) return false;
    const now = Date.now();
    if (this.toastHover && !this.toastsHeld) resume(this.toastHover, now);
    if (t) pause(t, now);
    this.toastHover = t;
    return true;
  }

  // ---------------------------------------------------------- input

  handle(ev: InputEvent): void {
    if (ev.type === "key" && ev.event !== "release" && comboOf(ev) === "ctrl+q" && this.started) {
      void this.requestQuit();
      return;
    }
    // The person's input (keys, pastes, clicks): for a moment after, agents and other clients wait (see humanBusy).
    if ((ev.type === "key" && ev.event !== "release") || ev.type === "paste" || (ev.type === "mouse" && ev.action === "press")) {
      this.lastKeyAt = Date.now();
      this.lastInputPage = null; // (until it reaches one)
    }
    if (!this.ready || this.holds.size > 0) {
      this.early.push(ev);
      return;
    }
    if (this.early.length) {
      const queued = this.early.splice(0);
      for (const e of queued) this.handle(e);
    }
    switch (ev.type) {
      case "key":
        return this.onKey(ev);
      case "mouse":
        return this.onMouse(ev);
      case "paste": {
        // The update box (or a menu) steps aside: a paste always reaches the page.
        if (this.mode === "update") this.closeUpdate(false);
        this.closeMenu();
        // Help, prefix, resize and space picking own the keyboard: a paste
        // then must not slip through to the page underneath.
        if (this.mode !== "normal") return;
        const p = this.prompt;
        if (p && p.kind !== "confirm" && (p.kind !== "dialog" || p.page.dialog?.type === "prompt")) {
          p.edit.paste(ev.text);
          if (p.kind === "find") this.runFind(p, "near");
          this.queueChrome();
        } else if (p) {
          // A yes/no prompt or a page blocked on alert/confirm: nowhere for text to go.
        } else if (this.focused) {
          void this.pastePage(this.focused, ev.text);
        }
        return;
      }
      case "focus":
        return;
    }
  }

  private onKey(ev: KeyEvent): void {
    const release = ev.event === "release";
    if (this.enterHeld && ev.key === "Enter") {
      const now = Date.now();
      if (ev.event === "repeat" || (ev.legacy && now < this.enterRepeats)) {
        this.enterRepeats = now + 150;
        return;
      }
      this.enterHeld = false;
    }
    if (release) {
      // Only release keys whose press reached the page.
      const k = ev.code || ev.key;
      const held = this.pageKeysDown.get(k);
      this.pageKeysDown.delete(k);
      if (held && this.pages.has(held.page.sessionId)) this.sendKey(held.page, ev);
      const synthetic = this.syntheticDown.get(k);
      this.syntheticDown.delete(k);
      if (synthetic && this.pages.has(synthetic.page.sessionId)) this.domKey(synthetic.page, ev, "keyup");
      return;
    }
    if (isModifier(ev)) {
      if (!this.prompt && this.mode === "normal" && this.focused) this.sendKey(this.focused, ev);
      return;
    }
    const combo = comboOf(ev);

    if (this.menu) return this.menuKey(ev, combo);
    if (this.mode === "update") return this.updateKey(ev, combo);
    if (this.mode === "help") {
      this.mode = "normal";
      this.fullRedraw();
      return;
    }
    // Something that asks the person (a page's dialog or file chooser) came up meanwhile: its keys go to it.
    if (this.mode === "hints" && this.prompt) this.endHints();
    if (this.mode === "hints" && this.hintKey(ev, combo)) return;
    if (this.mode === "prefix") {
      this.mode = "normal";
      this.prefixAction(combo, ev);
      this.queueChrome();
      return;
    }
    if (this.mode === "resize") return this.resizeKey(combo);
    if (this.mode === "spaces") return this.spacesKey(combo);
    if (this.mode === "pick") {
      // Only Esc (and Ctrl+Q, above): keys never reach the page while picking.
      if (combo === "escape") this.cancelPick(true);
      return;
    }
    if (combo === this.leader) {
      this.mode = "prefix";
      this.queueChrome();
      return;
    }
    if (this.prompt) {
      const allowed = this.prompt.kind === "dialog" ? DIALOG_GLOBALS : PROMPT_GLOBALS;
      if ((allowed.has(combo) || (this.prompt.kind === "find" && ADDRESS_KEYS.has(combo))) && this.globalShortcut(combo)) return;
      return this.promptKey(ev);
    }
    if (this.globalShortcut(combo)) return;
    const page = this.focused;
    if (!page) return;
    if (BROWSER_RESERVED.has(combo)) return;
    this.lastInputPage = page;
    if (BROWSER_SHORTCUTS.has(combo)) {
      // Ctrl+F opens termium's find bar, unless the page handles it itself (as in Chrome).
      const find = combo === "ctrl+f" ? (cancelled: boolean) => {
        if (!cancelled && this.focused === page && !this.prompt && this.mode === "normal") this.openFind(page);
      } : undefined;
      this.domKey(page, ev, "keydown", find);
      this.syntheticDown.set(ev.code || ev.key, { page, ev });
      return;
    }
    if (combo === "ctrl+c" || combo === "ctrl+x") {
      // Read the selection once earlier keys have landed (key events travel
      // through the browser process, evaluation goes straight to the page),
      // and before the key itself (a cut removes the text). Later input waits.
      const hold = `copy-${++this.pasteSeq}`;
      this.holdInput(hold);
      void (async () => {
        await this.settledInput();
        await this.copySelection(page);
        this.sendKey(page, ev);
        this.releaseInput(hold);
      })();
      return;
    }
    this.sendKey(page, ev);
  }

  private globalShortcut(combo: string): boolean {
    const page = this.focused;
    switch (combo) {
      case "ctrl+l":
      case "f6":
      case "alt+d":
        if (page) this.openUrlPrompt(page);
        return true;
      case "ctrl+t":
        this.newTab();
        return true;
      case "ctrl+w":
        if (page) this.closePage(page);
        return true;
      case "ctrl+q":
        void this.requestQuit();
        return true;
      case "alt+arrowleft":
        if (page) void this.history(page, -1);
        return true;
      case "alt+arrowright":
        if (page) void this.history(page, 1);
        return true;
      case "ctrl+r":
      case "f5":
        if (page) this.reload(page);
        return true;
      case "ctrl+shift+r":
      case "shift+f5":
        if (page) this.reload(page, true);
        return true;
      case "alt+=":
      case "alt++":
        this.setZoom(this.zoom * 1.1);
        return true;
      case "alt+-":
        this.setZoom(this.zoom / 1.1);
        return true;
      case "alt+0":
        this.setZoom(1);
        return true;
      case "ctrl+shift+t":
        void this.reopen();
        return true;
    }
    return false;
  }

  private prefixAction(combo: string, ev: KeyEvent): void {
    const tab = this.tab;
    const page = this.focused;
    const space = this.space;
    if (/^[1-9]$/.test(combo)) return this.selectTab(Number(combo) - 1);
    if (combo === this.leader) {
      // The leader twice: the page gets it.
      if (page) {
        this.sendKey(page, ev);
        this.pageKeysDown.delete(ev.code || ev.key); // its release is sent right here
        this.sendKey(page, { ...ev, event: "release" });
      }
      return;
    }
    switch (combo) {
      case "c": return this.newTab();
      case "g": return void this.startPick();
      case "n": return this.selectTab((space?.active ?? 0) + 1, true);
      case "p": return this.selectTab((space?.active ?? 0) - 1, true);
      case "shift+x": if (tab) this.closeTab(tab); return;
      case "x": if (page) this.closePage(page); return;
      case "v": return this.split("h");
      case "-": return this.split("v");
      case "h": case "j": case "k": case "l":
      case "arrowleft": case "arrowdown": case "arrowup": case "arrowright":
        return this.focusDir(combo);
      case "z":
        if (tab && leaves(tab.root).length > 1) {
          tab.zoomed = !tab.zoomed;
          this.relayout();
          this.fullRedraw();
        }
        return;
      case "r":
        if (tab && leaves(tab.root).length > 1) this.mode = "resize";
        return;
      case "w":
        this.spaceCursor = this.activeSpace;
        this.setMode("spaces");
        return;
      case "shift+n": return this.newSpace();
      case "shift+w":
        if (space) this.prompt = { kind: "rename", edit: new LineEdit(space.name, true), space };
        return;
      case "shift+d":
        if (space) {
          void this.closeGroup(space.tabs.flatMap((t) => leaves(t.root)), "space", {
            kind: "space", title: space.name, space, active: space.active, tabs: space.tabs.map((t) => this.closedTab(t)),
          });
        }
        return;
      case "u": void this.reopen(); return;
      case "b":
        this.sidebar = !this.sidebar;
        if (this.chromeless) return this.say(`The sidebar will be ${this.sidebar ? "shown" : "hidden"} with the bars (${this.leaderLabel()} F)`);
        return this.relayoutAndRedraw();
      case "o": void this.startHints(); return;
      case "m": if (tab) this.toggleMute(tab); return;
      case "f":
        if (page) this.openFind(page);
        return;
      case "shift+f":
        this.setChromeless();
        return;
      case "q": void this.requestQuit(); return;
      case "d": this.opts.detach(); return;
      case "shift+u": this.openUpdate(); return;
      case "?":
        this.mode = "help";
        this.fullRedraw();
        return;
    }
  }

  private relayoutAndRedraw(): void {
    this.relayout();
    this.fullRedraw();
  }

  private resizeKey(combo: string): void {
    const tab = this.tab;
    const page = this.focused;
    const dirs: Record<string, [Dir, number]> = {
      h: ["h", -0.05], arrowleft: ["h", -0.05], l: ["h", 0.05], arrowright: ["h", 0.05],
      k: ["v", -0.05], arrowup: ["v", -0.05], j: ["v", 0.05], arrowdown: ["v", 0.05],
      "shift+h": ["h", -0.15], "shift+l": ["h", 0.15], "shift+k": ["v", -0.15], "shift+j": ["v", 0.15],
    };
    const d = dirs[combo];
    if (d && tab && page) {
      const found = enclosingSplit(tab.root, page, d[0]);
      if (found) {
        found.split.ratio = Math.max(0.1, Math.min(0.9, found.split.ratio + d[1]));
        this.relayoutAndRedraw();
      }
      return;
    }
    this.mode = "normal";
    this.queueChrome();
  }

  private spacesKey(combo: string): void {
    const n = this.spaces.length;
    if (combo === "j" || combo === "arrowdown") this.spaceCursor = (this.spaceCursor + 1) % n;
    else if (combo === "k" || combo === "arrowup") this.spaceCursor = (this.spaceCursor - 1 + n) % n;
    else if (/^[1-9]$/.test(combo)) {
      const i = Number(combo) - 1;
      if (i < n) this.switchSpace(i);
      this.mode = "normal";
    } else if (combo === "enter") {
      this.mode = "normal";
      this.switchSpace(this.spaceCursor);
    } else if (combo === "shift+n") {
      this.mode = "normal";
      this.newSpace();
    } else {
      this.mode = "normal";
    }
    this.setMode(this.mode, true);
  }

  /** Changes mode, re-laying out when that shows or hides the sidebar. */
  private setMode(mode: Mode, wasSpaces = this.mode === "spaces"): void {
    if (mode !== "hints") this.endHints();
    this.mode = mode;
    const sidebarChanged = (!this.sidebar || this.chromeless) && wasSpaces !== (mode === "spaces");
    if (sidebarChanged) this.relayoutAndRedraw();
    else this.queueChrome();
  }

  // ---------------------------------------------------------- link hints

  /** A page's pane and pixel ratio, as hints drawn on it depend on them ("" if not shown). */
  private hintShape(page: Page): string {
    const g = this.geom.get(page)?.content;
    return g && page.css ? `${g.col},${g.row},${g.cols}x${g.rows}@${page.css.dsf}` : "";
  }

  /**
   * Labels the clickable elements in view on the focused page (Vimium's
   * link hints); typing a label clicks its element (see hintKey).
   */
  private async startHints(): Promise<void> {
    const page = this.focused;
    if (!page || page.dialog || page.crashed || !this.hintShape(page)) return;
    // The address bar, find or a rename steps aside, as for a click on the page; a question stays.
    const kind = this.prompt?.kind;
    if (kind === "url" || kind === "find" || kind === "rename") this.prompt = null;
    if (this.prompt) return;
    // (Chromeless: labels on the top row aren't to be under a page's title.)
    if (this.chromeless && this.said?.nav) this.said = null;
    const h: NonNullable<App["hintState"]> = {
      page,
      hints: new PageHints((m, p, s) => this.cdp.send(m, p, s), page),
      labels: [],
      typed: "",
      capitals: [],
      ready: false,
      early: [],
      shape: this.hintShape(page),
    };
    this.endHints();
    this.hintState = h;
    this.mode = "hints";
    this.queueChrome();
    try {
      const found = await h.hints.collect();
      if (this.hintState !== h) return void h.hints.clear();
      if (!found.length) {
        this.endHints();
        return void this.showToast("No links or buttons in view");
      }
      h.labels = hintLabels(found.length);
      const drawn = await h.hints.draw(h.labels, hintFontPx(this.cellH, page.css?.dsf ?? this.dsf), { bg: `#${C.yellow}`, text: `#${C.onYellow}` });
      if (this.hintState !== h) return void h.hints.clear();
      if (!drawn) throw new Error("no label shows on this page");
      h.ready = true;
      for (const ev of h.early.splice(0)) if (this.hintState === h) this.hintLetter(ev, comboOf(ev));
    } catch (e) {
      this.opts.log(`hints: ${e}`);
      if (this.hintState === h) {
        this.endHints();
        this.showToast("Couldn't label this page");
      }
    }
  }

  /** Takes link hints down (if up). */
  private endHints(): void {
    const h = this.hintState;
    if (!h) return;
    this.hintState = null;
    if (this.mode === "hints") this.mode = "normal";
    if (this.pages.has(h.page.sessionId)) void h.hints.clear();
    this.queueChrome();
  }

  /**
   * A key while hints are up: a label's letters narrow them down, and the
   * last one clicks (in a new tab if a letter was a capital); Backspace
   * takes one back; Esc, or any other key, ends them. Letters no label goes
   * on with are ignored. False: hints ended, and the key is still to do what
   * it does (the leader, or a shortcut: Ctrl+T, Alt+Left).
   */
  private hintKey(ev: KeyEvent, combo: string): boolean {
    if (combo === this.leader || ev.mods.ctrl || ev.mods.alt || ev.mods.meta) {
      this.endHints();
      this.mode = "normal";
      return false;
    }
    this.hintLetter(ev, combo);
    return true;
  }

  private hintLetter(ev: KeyEvent, combo: string): void {
    const h = this.hintState;
    if (!h) {
      this.mode = "normal";
      return void this.queueChrome();
    }
    if (combo === "escape") return this.endHints();
    if (!h.ready) return void h.early.push(ev);
    if (combo === "backspace") {
      h.typed = h.typed.slice(0, -1);
      h.capitals.pop();
      void h.hints.narrow(h.typed);
      return void this.queueChrome();
    }
    const ch = ev.key.length === 1 ? ev.key.toLowerCase() : "";
    if (!/^[a-z]$/.test(ch)) return this.endHints();
    if (ev.event === "repeat") return; // (a letter held isn't typed twice)
    const typed = h.typed + ch;
    const matches = h.labels.filter((l) => l.startsWith(typed));
    if (!HINT_CHARS.includes(ch) || !matches.length) return;
    h.typed = typed;
    h.capitals.push(ev.key !== ch || ev.mods.shift);
    if (matches.length === 1 && matches[0] === typed) return void this.followHint(h, h.labels.indexOf(typed));
    void h.hints.narrow(typed);
    this.queueChrome();
  }

  /** Clicks the element of label `i` (a link with a modifier: opens it in a background tab, as Ctrl+click does). */
  private async followHint(h: NonNullable<App["hintState"]>, i: number): Promise<void> {
    this.hintState = null;
    this.mode = "normal";
    this.queueChrome();
    const page = h.page;
    const doc = page.docGen;
    // Not while a screenshot of the page is being taken (see captureSharp): input sent
    // meanwhile is placed as if at a pixel ratio of 1 (at HiDPI, half way to the corner).
    // Where to click is found once it's the click's turn, in the same document.
    await this.serial(page, async () => {
      if (!this.pages.has(page.sessionId)) return;
      // (The labels come down either way.)
      const t = await h.hints.target(i);
      if (!t || page.docGen !== doc) return this.showToast("That element is gone or covered now");
      const newTab = h.capitals.includes(true) && t.link;
      const modifiers = newTab ? (process.platform === "darwin" ? 4 : 2) : 0;
      if (newTab) this.lastMiddlePress = Date.now();
      // As a click by mouse does (see pageMouse): what it opens is the person's, and the pointer is over this page now.
      this.lastInputPage = page;
      this.lastKeyAt = Date.now();
      this.hoverPage = page;
      const send = (p: object) =>
        this.cdp.send("Input.dispatchMouseEvent", { x: t.x, y: t.y, modifiers, ...p }, page.sessionId).catch(() => {});
      await send({ type: "mouseMoved", button: "none", buttons: 0 });
      await send({ type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
      await send({ type: "mouseReleased", button: "left", buttons: 0, clickCount: 1 });
    });
  }

  private promptKey(ev: KeyEvent): void {
    const prompt = this.prompt!;
    if (prompt.kind === "url" && this.paletteKey(prompt, ev)) return;
    if (prompt.kind === "confirm") {
      if (ev.key === "Enter") {
        this.prompt = null;
        prompt.onYes();
      } else if (ev.key === "Escape") {
        this.prompt = null;
      }
      // Whatever the page was asking before (a dialog, a file) comes back.
      this.syncPrompt();
      this.queueChrome();
      return;
    }
    if (prompt.kind === "dialog" && prompt.page.dialog?.type !== "prompt") {
      if (ev.key === "Enter" || ev.key === "Escape") {
        this.answerDialog(prompt.page, ev.key === "Enter", "");
      }
      return;
    }
    if (prompt.kind === "find" && ev.key === "Enter") return this.stepFind(prompt, ev.mods.shift ? -1 : 1);
    if (prompt.kind === "find" && comboOf(ev) === "ctrl+f") {
      prompt.edit.selectAll = true;
      return this.queueChrome();
    }
    const result = prompt.edit.key(ev);
    if (prompt.kind === "find" && !result && prompt.edit.text !== prompt.query) this.runFind(prompt, "near");
    if (result && prompt.kind === "file") prompt.page.fileChooser = null;
    if (result === "cancel" && prompt.kind === "file") this.cancelFileInput(prompt.sessionId, prompt.backendNodeId);
    if (result === "cancel") {
      if (prompt.kind === "dialog") this.answerDialog(prompt.page, false, "");
      this.prompt = null;
    } else if (result === "submit") {
      this.prompt = null;
      const text = prompt.edit.text;
      if (prompt.kind === "rename") {
        if (text.trim()) prompt.space.name = text.trim();
      } else if (prompt.kind === "file") {
        this.uploadFiles(prompt, text);
      } else {
        this.answerDialog(prompt.page, true, text);
      }
    }
    this.queueChrome();
  }

  /** Escape in the file prompt is a cancelled file picker: the input gets its `cancel` event. */
  private cancelFileInput(sessionId: string, backendNodeId: number): void {
    this.cdp
      .send("DOM.resolveNode", { backendNodeId }, sessionId)
      .then(({ object }) =>
        this.cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: "function () { this.dispatchEvent(new Event('cancel', { bubbles: true })); }",
        }, sessionId),
      )
      .catch(() => {});
  }

  private uploadFiles(prompt: Extract<Prompt, { kind: "file" }>, text: string): void {
    const home = homedir();
    // Relative paths are relative to the attached terminal's directory, not the session's.
    const expand = (f: string) => resolvePath(this.cwd, f === "~" || f.startsWith("~/") ? home + f.slice(1) : f);
    // A path that names a file as typed is that file, spaces and all; only
    // otherwise is the text split (quotes and backslashes keep spaces).
    const isFile = (f: string) => existsSync(f) && statSync(f).isFile();
    const whole = expand(text.trim());
    let files = splitPaths(text, (f) => isFile(expand(f))).map(expand);
    if (isFile(whole) || (!prompt.multiple && files.length !== 1)) files = [whole];
    const missing = files.find((f) => !isFile(f));
    if (!files.length || missing) {
      this.showToast(missing ? `No such file: ${missing}` : "No file given");
      this.prompt = { ...prompt, edit: new LineEdit(text, false) };
      return;
    }
    // Absolute paths only: the browser kills the renderer over a relative one.
    files = files.map((f) => resolvePath(this.cwd, f));
    this.lastUploadDir = `${dirname(files[0]!)}/`;
    this.cdp
      .send("DOM.setFileInputFiles", { files, backendNodeId: prompt.backendNodeId }, prompt.sessionId)
      .then(() => this.showToast(`Attached ${files.length === 1 ? files[0] : `${files.length} files`}`))
      .catch((e) => this.showToast(`Upload failed: ${e}`));
  }

  private answerDialog(page: Page, accept: boolean, promptText: string): void {
    if (page.dialog?.type === "beforeunload" && !accept) {
      page.navSeq++; // a cancelled navigation is not something to retry
      page.closing = false; // and a cancelled close stays open
      page.keptNext = undefined;
      const tab = this.locate(page)?.tab;
      if (tab) this.closingTabs.delete(tab);
    }
    page.navStarted = 0;
    this.cdp
      .send("Page.handleJavaScriptDialog", { accept, promptText }, page.dialog?.sessionId ?? page.sessionId, { secret: true })
      .catch((e) => this.opts.log(`dialog: ${e}`));
    page.dialog = null;
    this.prompt = null;
    this.queueChrome();
  }

  private openUrlPrompt(page: Page, text?: string): void {
    const current = text ?? (page.url === "about:blank" || page.url.includes(MARKER) ? "" : page.url);
    this.prompt = { kind: "url", edit: new LineEdit(current, true), page, sel: -1, picked: null, selFor: null, first: 0 };
    this.noteHint();
    if (this.chromeless && this.hintedFor !== this.leader) this.sayNav(this.chromelessHint(), 4000, true);
    this.queueChrome();
  }

  /** Keys the popup address bar's list takes (the rest edit its text): true if taken. */
  private paletteKey(p: UrlPrompt, ev: KeyEvent): boolean {
    if (ev.key === "Enter") {
      if (ev.event !== "repeat") this.runPaletteItem(p, true);
      return true;
    }
    const steps: Record<string, number> = { arrowdown: 1, "ctrl+n": 1, arrowup: -1, "ctrl+p": -1, pagedown: 10, pageup: -10 };
    const step = steps[comboOf(ev)];
    if (step === undefined) return false;
    this.paletteMove(p, step);
    return true;
  }

  /** The Enter that ran a row is still down: its repeats mustn't answer what that opened ("Leave this page?"), nor reach the page. */
  private enterHeld = false;
  /** Until when an Enter counts as a repeat in a terminal that doesn't tell them apart (tmux): the usual delay before a key repeats, then its pace. */
  private enterRepeats = 0;

  /** Closes the popup address bar and does what its highlighted row says (nothing highlighted: just closes). */
  private runPaletteItem(p: UrlPrompt, byEnter = false): void {
    const item = this.paletteList(p)[p.sel];
    this.prompt = null;
    if (byEnter) {
      this.enterHeld = true;
      // (Going to an address opens no question, and Enter on the new page may follow soon.)
      this.enterRepeats = item?.kind === "action" ? Date.now() + 700 : 0;
    }
    item?.run();
    this.queueChrome();
  }

  /** The mouse over the popup address bar: a click runs a row, the wheel moves through them, a click outside closes it. */
  private paletteMouse(p: UrlPrompt, ev: MouseEvent, col: number, row: number): void {
    const hits = this.paletteHits;
    if (!hits) return;
    const inside = inRect(hits.box, col, row);
    if (ev.action === "wheel" && inside && (ev.wheel === "up" || ev.wheel === "down")) {
      this.paletteMove(p, ev.wheel === "down" ? 1 : -1);
      return;
    }
    if (ev.action !== "press") return;
    this.paletteHeld.add(ev.button);
    if (!inside) {
      // A click on the address keeps the draft (as it always did).
      const n = this.navHits;
      if (row === this.barRow() && n && col >= n.url[0] && col < n.url[1]) {
        if (this.mode !== "normal") this.setMode("normal");
        return;
      }
      // Anywhere else closes it; a click on the bars (a tab, a space, a button) also does what it says there.
      this.prompt = null;
      this.queueChrome();
      const onStrip = this.strip && row === 1 && hits.box.row > 1;
      if (onStrip || !inRect(this.paneArea(), col, row)) {
        this.chromeClick(ev, col, row);
        this.reorder = null; // (the rest of this press goes nowhere: see paletteHeld)
      } else if (this.mode !== "normal") this.setMode("normal");
      return;
    }
    // The row as drawn (the list may have changed since, with keys not yet drawn).
    const hit = hits.rows.find((h) => h.row === row);
    if (hit && ev.button === 0) {
      this.rowClick = { time: Date.now(), col, row };
      this.prompt = null;
      if (this.mode !== "normal") this.setMode("normal");
      hit.item.run();
      this.queueChrome();
    }
  }

  /** The last text searched for: the find bar opens with it (selected, so typing replaces it). */
  private lastFind = "";
  /** The page find has highlighted and marked (cleared by syncFind once its find bar is gone). */
  private findShown: Page | null = null;

  private openFind(page: Page): void {
    if (page.dialog) return;
    const prompt: Extract<Prompt, { kind: "find" }> = { kind: "find", edit: new LineEdit(this.lastFind, true), page, query: "" };
    this.prompt = prompt;
    this.syncFind(); // (another page's, if its find bar was up until now)
    if (this.lastFind) this.runFind(prompt, "near");
    this.queueChrome();
  }

  /** Searches the find bar's text in its page; the answer updates the count and the scrollbar's marks. */
  private runFind(prompt: Extract<Prompt, { kind: "find" }>, mode: FindMode, index = 0): void {
    const { page } = prompt;
    const query = prompt.edit.text;
    const again = mode === "keep" || mode === "settle";
    // (A match asked for and still on its way stays asked for: the next step goes on from it.)
    if (!again) {
      prompt.target = mode === "goto" ? index : undefined;
      prompt.scrolledAt = Date.now();
    }
    if (query !== prompt.query) {
      prompt.result = undefined;
      prompt.steps = 0;
    }
    prompt.query = query;
    if (query) this.lastFind = query;
    this.findShown = page;
    if (prompt.busy) {
      // (A search waiting to go to a match measures the layout anew anyway.)
      if (!again || !prompt.next) prompt.next = { mode, index };
      return;
    }
    prompt.busy = true;
    void this.evalApart(page, findScript(query, mode, index))
      .then((r: any) => {
        const res = r?.result?.value as FindResult | undefined;
        // Only while its find bar is up, for the text now in it.
        if (!res || this.prompt !== prompt || query !== prompt.query) return;
        prompt.result = res;
        if (!prompt.next || prompt.next.mode === "keep" || prompt.next.mode === "settle") prompt.target = undefined;
        // Steps taken while it was on its way go on from its match.
        const steps = prompt.steps ?? 0;
        prompt.steps = 0;
        if (steps && res.total) this.runFind(prompt, "goto", (((res.index + steps) % res.total) + res.total) % res.total);
        page.scrollMarks = res.ys;
        page.scrollCurrent = res.index >= 0 ? res.ys[res.index] : undefined;
        this.redrawScrollbar(page);
        this.queueChrome();
      })
      .catch(() => {})
      .finally(() => {
        prompt.busy = false;
        const next = prompt.next;
        prompt.next = undefined;
        if (next && this.prompt === prompt) this.runFind(prompt, next.mode, next.index);
      });
  }

  /** Evaluates in termium's isolated world of the page: its DOM, without the page's own globals. */
  private async evalApart(page: Page, expression: string): Promise<any> {
    const { executionContextId: contextId } = await this.cdp.send("Page.createIsolatedWorld", { frameId: page.targetId, worldName: "termium" }, page.sessionId);
    return this.cdp.send("Runtime.evaluate", { expression, contextId, returnByValue: true }, page.sessionId);
  }

  /** Enter / Shift+Enter in the find bar: the next or previous match. */
  private stepFind(prompt: Extract<Prompt, { kind: "find" }>, dir: 1 | -1): void {
    prompt.edit.selectAll = false;
    const r = prompt.result;
    // A search still on its way (or not sent yet): the step waits for its answer.
    if (prompt.edit.text !== prompt.query || !r) {
      if (prompt.edit.text !== prompt.query) this.runFind(prompt, "near");
      prompt.steps = (prompt.steps ?? 0) + dir;
    }
    // From the match last asked for: quick presses each count.
    else if (r.total) this.runFind(prompt, "goto", (((prompt.target ?? r.index) + dir) % r.total + r.total) % r.total);
    this.queueChrome();
  }

  /** A click on a scrollbar mark off the thumb jumps to that match (the next one in the cell, if one there is current). */
  private clickMark(page: Page, rows: number, row: number): boolean {
    const p = this.prompt?.kind === "find" && this.prompt.page === page ? this.prompt : null;
    const r = p?.result;
    const cell = barCells(page.scroll, rows, page.scrollMarks, page.scrollCurrent)?.[row];
    if (!p || !r?.total || !page.scroll || !cell || cell.bg !== "track" || (cell.fg !== "mark" && cell.fg !== "current")) return false;
    const here = r.ys.flatMap((y, i) => (markRow(y, page.scroll!.total, rows) === row ? [i] : []));
    if (!here.length) return false;
    const at = here.indexOf(p.target ?? r.index);
    this.runFind(p, "goto", here[at < 0 ? 0 : (at + 1) % here.length]!);
    return true;
  }

  /** Once a page's find bar is gone, its highlights and scrollbar marks go too. */
  private syncFind(): void {
    const p = this.prompt;
    const page = p?.kind === "find" ? p.page : null;
    const shown = this.findShown;
    if (!shown || shown === page) return;
    this.findShown = null;
    shown.scrollMarks = undefined;
    shown.scrollCurrent = undefined;
    if (this.pages.has(shown.sessionId)) {
      this.evalApart(shown, CLEAR_FIND).catch(() => {});
    }
  }

  private syntheticDown = new Map<string, { page: Page; ev: KeyEvent }>();
  /** The page the mouse buttons now down were pressed on, and where the pointer last was on it (see releaseMouse). */
  private mousePressedAt: { page: Page; x: number; y: number } | null = null;

  /**
   * The session of the frame that has focus: the page's own, or a focused
   * cross-site iframe's (a separate session).
   */
  private async focusedSession(page: Page): Promise<string> {
    const crossFrame = `(() => { let a = document.activeElement;
      while (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
        let inner = null; try { inner = a.contentDocument; } catch {}
        if (!inner) return true;
        a = inner.activeElement;
      }
      return false; })()`;
    const ask = (sid: string, expression: string) =>
      Promise.race([
        this.cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sid).then((r) => r?.result?.value, () => null),
        Bun.sleep(1000).then(() => null),
      ]);
    if ((await ask(page.sessionId, crossFrame)) !== true) return page.sessionId;
    for (const [sid, owner] of this.frameOwner) {
      if (owner !== page) continue;
      if ((await ask(sid, `document.hasFocus() && !${crossFrame}`)) === true) return sid;
    }
    return page.sessionId;
  }

  /**
   * Delivers a key to the focused element as a DOM event only (see
   * BROWSER_SHORTCUTS). `then` learns whether the page cancelled it (later input waits for it).
   */
  private domKey(page: Page, ev: KeyEvent, type: "keydown" | "keyup", then?: (cancelled: boolean) => void): void {
    const init = {
      key: ev.key, code: ev.code, keyCode: ev.vk, which: ev.vk, location: ev.location, repeat: ev.event === "repeat",
      ctrlKey: ev.mods.ctrl, shiftKey: ev.mods.shift, altKey: ev.mods.alt, metaKey: ev.mods.meta,
      bubbles: true, cancelable: true, composed: true,
    };
    const expression = `(() => {
      let d = document, a = d.activeElement;
      for (;;) {
        if (a && a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
        if (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
          let inner = null; try { inner = a.contentDocument; } catch {}
          if (inner) { d = inner; a = d.activeElement; continue; }
        }
        break;
      }
      return !(a || d.body || d.documentElement).dispatchEvent(new KeyboardEvent(${JSON.stringify(type)}, ${JSON.stringify(init)}));
    })()`;
    const hold = `domkey-${++this.pasteSeq}`;
    this.holdInput(hold);
    this.inputTail = (async () => {
      const sid = await this.focusedSession(page);
      const r = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: !!then }, sid).catch(() => null);
      then?.(r?.result?.value === true);
    })().finally(() => this.releaseInput(hold));
  }

  private sendKey(page: Page, ev: KeyEvent): void {
    const modifiers = modBits(ev.mods);
    const base = {
      modifiers,
      key: ev.key,
      code: ev.code,
      windowsVirtualKeyCode: ev.vk,
      // No nativeVirtualKeyCode: it's read as the platform's own key code,
      // and on macOS a Windows code there makes Helium treat keys without
      // text (Shift, arrows, Tab…) as a shortcut that opens its settings.
      location: ev.location,
    };
    const sid = page.sessionId;
    const send = (params: object) => (this.inputTail = this.cdp.send("Input.dispatchKeyEvent", params, sid).catch(() => {}));
    if (ev.event === "release") {
      void send({ type: "keyUp", ...base });
      return;
    }
    const text = ev.text;
    if (text.length > 4 || !ev.key || ev.key === "Unidentified") {
      // A key event carries at most 4 UTF-16 units of text; longer text (an
      // IME commit, a long emoji sequence) is inserted instead.
      if (text) this.inputTail = this.cdp.send("Input.insertText", { text }, sid).catch(() => {});
      return;
    }
    void send({
      type: text ? "keyDown" : "rawKeyDown",
      ...base,
      text,
      unmodifiedText: text,
      autoRepeat: ev.event === "repeat",
      commands: editCommands(ev),
    });
    if (ev.legacy) void send({ type: "keyUp", ...base });
    else this.pageKeysDown.set(ev.code || ev.key, { page, ev });
  }

  /**
   * Pastes like a real paste: the text goes on the page's clipboard, then
   * Ctrl+V runs the paste command, so `paste` events fire. Input waits until
   * it's done so later keys can't overtake it.
   */
  private async pastePage(page: Page, text: string): Promise<void> {
    const hold = `paste-${++this.pasteSeq}`;
    this.holdInput(hold);
    const sid = page.sessionId;
    // (Pasted text is never traced.)
    const evaluate = (expression: string) =>
      this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, userGesture: true, returnByValue: true }, sid, { secret: true });
    let origin = "";
    const setClipboardAccess = (setting: "granted" | "prompt") =>
      Promise.all(
        ["clipboard-read", "clipboard-write"].map((name) =>
          this.cdp.send("Browser.setPermission", { permission: { name }, setting, origin }),
        ),
      );
    try {
      await this.settledInput();
      // Clipboard access is granted to the page receiving the paste, for the
      // paste only, and the clipboard is emptied afterwards: no other site
      // can read what was pasted.
      origin = (await evaluate("location.origin"))?.result?.value ?? "";
      if (!/^https?:\/\//.test(origin)) throw new Error("no origin to grant");
      await setClipboardAccess("granted");
      // The browser clipboard is emptied afterwards rather than restored:
      // restoring would mean reading it while this site has access, and it
      // may hold something copied on another site.
      const r = await evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)}).then(() => true, () => false)`);
      if (r?.result?.value !== true) throw new Error("clipboard write refused");
      const key = { key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2 };
      await this.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: ["paste"] }, sid);
      await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, sid);
      await evaluate(`navigator.clipboard.writeText("").then(() => true, () => false)`);
    } catch {
      // No clipboard route (about:, file:, data:, or refused): fire a paste
      // event the page can handle, and insert the text unless it did.
      const handled = await this.cdp
        .send("Runtime.evaluate", {
          expression: `(() => {
            let d = document, a = d.activeElement;
            for (;;) {
              if (a && a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
              if (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
                let inner = null; try { inner = a.contentDocument; } catch {}
                if (inner) { d = inner; a = d.activeElement; continue; }
              }
              break;
            }
            const data = new DataTransfer();
            data.setData("text/plain", ${JSON.stringify(text)});
            const ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
            (a || d.body || d.documentElement).dispatchEvent(ev);
            return ev.defaultPrevented; })()`,
          returnByValue: true,
        }, sid, { secret: true })
        .then((r) => r?.result?.value === true, () => false);
      if (!handled) await this.cdp.send("Input.insertText", { text }, sid).catch(() => {});
    } finally {
      if (origin) await setClipboardAccess("prompt").catch(() => {});
      this.releaseInput(hold);
    }
  }

  private pasteSeq = 0;
  /** The most recent input dispatch; resolves once the page has handled it. */
  private inputTail: Promise<unknown> = Promise.resolve();

  /** Earlier input has landed, or a second has passed (a hung page never answers). */
  private settledInput(): Promise<unknown> {
    return Promise.race([this.inputTail, Bun.sleep(1000)]);
  }

  private async copySelection(page: Page): Promise<void> {
    // Follows focus into same-origin iframes; a focused cross-site iframe is
    // a separate session, asked in turn below.
    const selection = (onlyIfFocused: boolean) => `(() => {
      if (${onlyIfFocused} && !document.hasFocus()) return null;
      let d = document, a = d.activeElement;
      while (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
        let inner = null;
        try { inner = a.contentDocument; } catch {}
        if (!inner) return { crossFrame: true };
        d = inner; a = d.activeElement;
      }
      // Like Chrome: nothing is copied out of a password field.
      if (a && a.tagName === "INPUT" && a.type === "password") return { text: "" };
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && typeof a.selectionStart === "number")
        return { text: a.value.slice(a.selectionStart, a.selectionEnd) };
      return { text: String(d.getSelection()) }; })()`;
    const ask = async (sid: string, onlyIfFocused: boolean) => {
      const { result } = await this.cdp.send("Runtime.evaluate", { expression: selection(onlyIfFocused), returnByValue: true }, sid);
      return (result?.value ?? null) as { text?: string; crossFrame?: boolean } | null;
    };
    try {
      let found = await ask(page.sessionId, false);
      if (found?.crossFrame) {
        found = null;
        for (const [sid, owner] of this.frameOwner) {
          if (owner !== page) continue;
          const r = await ask(sid, true).catch(() => null);
          if (r && !r.crossFrame) {
            found = r;
            break;
          }
        }
      }
      const text = typeof found?.text === "string" ? found.text : "";
      if (text) {
        out(setClipboard(text));
        this.showToast(`Copied ${text.length} characters`, 1500);
      }
    } catch {}
  }

  /** The terminal can't take what was just copied: says so, in place of "Copied". */
  copyFailed(why: string): void {
    this.showToast(`Not copied: ${why}`, 5000);
  }

  private setZoom(z: number): void {
    this.zoom = Math.max(0.3, Math.min(5, Math.round(z * 100) / 100));
    if (Math.abs(this.zoom - 1) < 0.04) this.zoom = 1;
    if (this.chromeless) this.say(`Zoom ${Math.round(this.zoom * 100)}%`, 1500);
    this.relayoutAndRedraw();
  }

  // ---------------------------------------------------------- actions

  /** Opens what the user typed (an address, a bare host, or a search) in a new tab. */
  openTab(text: string): void {
    this.newTab(toUrl(text, this.opts.search) ?? undefined);
  }

  newTab(url?: string): void {
    const space = this.space;
    if (!space) return;
    void this.createPage({ kind: "tab", space, index: space.active + 1, editUrl: !url, url });
  }

  private split(dir: Dir): void {
    const tab = this.tab;
    const page = this.focused;
    if (!tab || !page) return;
    void this.createPage({ kind: "split", tab, next: page, dir, editUrl: true });
  }

  private selectTab(i: number, wrap = false): void {
    const space = this.space;
    if (!space || space.tabs.length === 0) return;
    const n = space.tabs.length;
    if (wrap) i = ((i % n) + n) % n;
    if (i < 0 || i >= n || i === space.active) return;
    space.active = i;
    this.prompt = this.prompt?.kind === "rename" ? this.prompt : null;
    this.sayTab();
    this.relayoutAndRedraw();
  }

  private switchSpace(i: number): void {
    if (i < 0 || i >= this.spaces.length) return;
    this.activeSpace = i;
    this.prompt = null;
    this.sayTab();
    this.relayoutAndRedraw();
  }

  private newSpace(): void {
    const space = this.newSpaceModel();
    this.spaces.push(space);
    this.activeSpace = this.spaces.length - 1;
    void this.createPage({ kind: "tab", space, index: 0, editUrl: true });
    this.relayoutAndRedraw();
  }

  private focusDir(combo: string): void {
    const tab = this.tab;
    const page = this.focused;
    if (!tab || !page || tab.zoomed) return;
    const map: Record<string, "h" | "j" | "k" | "l"> = {
      h: "h", j: "j", k: "k", l: "l", arrowleft: "h", arrowdown: "j", arrowup: "k", arrowright: "l",
    };
    const next = neighbor([...this.geom.values()], page, map[combo]!);
    if (next) this.focusPage(next);
  }

  private focusPage(page: Page): void {
    const tab = this.tab;
    if (!tab || tab.focused === page || !leaves(tab.root).includes(page)) return;
    tab.focused = page;
    this.syncPrompt();
    this.activateFocused();
    this.queueChrome();
  }

  // ---------------------------------------------------------- mouse

  private onMouse(ev: MouseEvent): void {
    // Scrolling by hand: find doesn't bring its match back.
    if (this.prompt?.kind === "find" && (ev.action === "wheel" || ev.action === "press")) this.prompt.scrolledAt = 0;
    // Pixel position (0-based) of the pointer within the grid.
    const px = this.pixelMouse ? ev.x - 1 : (ev.x - 0.5) * this.cellW;
    const py = this.pixelMouse ? ev.y - 1 : (ev.y - 0.5) * this.cellH;
    const col = Math.floor(px / this.cellW) + 1;
    const row = Math.floor(py / this.cellH) + 1;
    if (ev.action === "press") this.clickedAt = { col, row };

    // A move with no button held: what was being dragged was let go elsewhere (outside the terminal, in another tmux pane).
    if (ev.action === "move" && ev.button === 3) {
      if (this.mouseCapture) this.releaseMouse(true);
      if (this.barDrag) this.endBarDrag();
    }

    // Chrome under the pointer lights up, except while a button drags something (a page, a divider, a scrollbar, a tab),
    // and in pick mode, where a click there only cancels.
    if (ev.action === "move") {
      if (this.mode === "pick" || this.drag || this.barDrag || this.mouseCapture || (ev.button !== 3 && (this.reorder || this.paletteHeld.size))) this.hover.leave();
      else this.hover.move(col, row);
    }

    // A button let go under an overlay still ends its drag, or the page's hold on the pointer.
    if (ev.action === "release" && (this.mode === "help" || this.mode === "update")) {
      if (this.drag) this.drag = null;
      else if (this.mouseCapture) this.pageMouse(this.mouseCapture, ev, px, py);
      this.hover.move(col, row);
    }

    // A thumb drag ends when the button is let go, wherever (a move without
    // it held means the release went elsewhere).
    if (this.barDrag) {
      const p = this.barDrag.page;
      const inert = this.covered() || !!p.dialog || p === this.panelPage;
      if (ev.action === "move" && ev.button === 0 && !inert) return this.dragBar(py);
      // Other buttons' presses and releases go where they always do.
      if (ev.action === "move" || (ev.action !== "wheel" && ev.button === 0)) this.endBarDrag();
      if (ev.action === "release" && ev.button === 0) {
        this.hover.move(col, row);
        return;
      }
    }

    // A gesture the popup address bar took ends there, whatever it opened
    // (help, the update box): its moves and releases reach nothing else.
    // (Unless a release got lost: a move with no button down, or a button pressed again.)
    const lost = ev.action === "move" ? ev.button === 3 : ev.action === "press" && this.paletteHeld.has(ev.button);
    if (lost) this.paletteHeld.clear();
    if (this.paletteHeld.size) {
      if (ev.action === "press") this.paletteHeld.add(ev.button);
      else if (ev.action === "release") {
        if (ev.button === 3) this.paletteHeld.clear(); // (a release that doesn't say which)
        // A button pressed on a page before the popup opened is still that page's.
        else if (!this.paletteHeld.delete(ev.button) && this.mouseCapture) this.pageMouse(this.mouseCapture, ev, px, py);
        if (!this.paletteHeld.size && !this.mouseCapture) this.hover.move(col, row);
      }
      return;
    }

    // The second click of a double-click on one of its rows (or a menu's) is the popup's too:
    // the row may have opened another box there, or shown the page.
    const rc = this.rowClick;
    if (ev.action === "press" && Date.now() - rc.time < 450 && Math.abs(col - rc.col) <= 1 && row === rc.row) {
      this.paletteHeld.add(ev.button);
      return;
    }

    // The same for a split arrow: the new pane's popup is up by then. (Presses
    // wait while the pane opens: more than a double-click's time may have passed.)
    const arrow = this.arrowPress;
    if (arrow && ev.action !== "release") {
      const same = arrow.col === col && arrow.row === row;
      if (ev.action === "press" || !same) this.arrowPress = null;
      if (ev.action === "press" && ev.button === 0 && same && Date.now() - arrow.time < 2000) {
        this.paletteHeld.add(ev.button);
        return;
      }
    }

    if (this.mode === "help") {
      if (ev.action === "press") {
        this.mode = "normal";
        this.fullRedraw();
      }
      return;
    }
    if (this.mode === "update") {
      // A click on a choice answers it; anywhere else puts the box away (unanswered; the notice stays).
      const inBox = inRect(this.paneArea(), col, row); // (the chrome around it isn't clickable meanwhile)
      if (ev.action === "press" && !(inBox && this.clicks.click(col, row, ev.button))) this.closeUpdate(this.updateBox?.state === "failed");
      return;
    }

    // The release of the click that picked an element (or cancelled picking): the page never saw its press.
    if (this.pickRelease === ev.button && (ev.action === "press" || ev.action === "release")) {
      this.pickRelease = null; // (pressed again: that release got lost)
      if (ev.action === "release") return;
    }
    // A click or scroll puts link hints away (and then does what it does).
    if (this.hintState && (ev.action === "press" || ev.action === "wheel")) this.endHints();
    if (this.menu) return this.menuMouse(ev, col, row);

    if (this.reorder) {
      // (Motion with no button down: the release went elsewhere, outside the window or tmux pane.)
      if (ev.action === "move" && ev.button !== 3) return this.reorderTo(col, row);
      this.reorder = null;
      this.queueChrome();
      if (ev.action === "release") return this.hover.move(col, row);
    }

    // (A button held since before pick mode, on a page or a divider: its release still goes there.)
    const heldRelease = ev.action === "release" && (this.drag || (this.mouseCapture && this.mouseButtons));
    // (Toasts keep their clicks: what's under one isn't what was pointed at. See below.)
    const toasts = this.mode === "pick" && ev.action !== "wheel" &&
      (this.toastBoxes.some((b) => inRect(b, col, row)) || (this.toastPressed && ev.action !== "press" && ev.button !== 3));
    if (this.mode === "pick" && !heldRelease && !toasts) {
      this.pointer = null;
      if (this.hoverToast(null)) this.queueChrome();
      return this.pickMouse(ev, col, row, px, py);
    }
    if (toasts && ev.action === "move") this.picker.hover(null);

    if (this.drag) {
      const d = this.drag;
      if (ev.action === "move" && ev.button === 3) {
        // No button down: the release went elsewhere (outside the window or tmux pane).
        this.drag = null;
        this.relayoutAndRedraw();
        this.hover.move(col, row);
        return this.chromeHover(col, row);
      }
      if (ev.action === "move") {
        if (col !== d.at.col || row !== d.at.row) d.travelled = true;
        if (d.travelled) this.dragTo(col, row);
        return;
      }
      // Another button pressed meanwhile: not a click any more.
      if (ev.action === "press") d.travelled = true;
      if (ev.action === "release") {
        this.drag = null;
        // A left click that stayed in its cell (released there too).
        const still = !d.travelled && ev.button === 0 && col === d.at.col && row === d.at.row;
        const quick = still && Date.now() - d.at.time < DOUBLE_CLICK_MS;
        if (quick && d.double) {
          d.undo?.forEach((ratio, split) => (split.ratio = ratio));
          d.sep.split.ratio = 0.5;
        } else {
          const undo = still && d.equal ? new Map(this.seps.map((x) => [x.split, x.split.ratio])) : undefined;
          if (undo) this.equalizeSplit(d.sep.split);
          // Only a quick click can be the first half of a double-click.
          if (quick) this.sepPress = { split: d.sep.split, ...d.at, undo };
        }
        this.relayoutAndRedraw();
        // The pointer may have left the divider while dragging.
        this.chromeHover(col, row);
        this.hover.move(col, row);
        if (still) this.hover.press(d.zone);
      }
      return;
    }

    if (ev.action === "move" && this.hoverPage && !this.mouseCapture &&
        ![...this.geom.values()].some((p) => p.item === this.hoverPage && this.onPage(p, col, row))) {
      this.leaveHover();
    }

    // Pointer captured by a page while a button is held.
    const captured = this.mouseCapture;
    this.pointer = captured ? null : { col, row, at: Date.now() };
    const toast = captured ? undefined : this.toastBoxes.find((b) => inRect(b, col, row));
    if (this.hoverToast(toast?.toast ?? null)) this.queueChrome();
    if (captured && (ev.action === "move" || ev.action === "release")) {
      this.pageMouse(captured, ev, px, py);
      if (!this.mouseCapture) this.hover.move(col, row);
      return;
    }
    // Nothing reaches a page until the pages are drawn again after the popup
    // (a button pressed meanwhile is the popup's too, see paletteHeld).
    const palette = this.palette();
    if (this.paletteShown && !palette) {
      if (ev.action === "press") this.paletteHeld.add(ev.button);
      return;
    }
    if (palette) return this.paletteMouse(palette, ev, col, row);
    // Toasts take clicks and motion over them; the wheel scrolls the page below.
    // A click begun on a toast stays its own after the toast goes: the page
    // under it gets neither the drag nor the release.
    // (A new press, or a move with no button held, means its release was missed.)
    if (ev.action === "press" || (ev.action === "move" && ev.button === 3)) this.toastPressed = false;
    if (this.toastPressed && (ev.action === "move" || ev.action === "release")) {
      if (ev.action === "release") this.toastPressed = false;
      return;
    }
    // The second press of a double-click on a toast that's gone since is no click on what's there now
    // (the page, or the toast that moved down there; the page gets none of a longer run of clicks).
    const c = this.toastClicked;
    if (ev.action === "press" && c && Math.abs(c.col - col) <= 1 && Math.abs(c.row - row) <= 1 && Date.now() - c.at < AGAIN_MS) {
      this.toastPressed = true;
      this.toastClicked = toast ? null : { ...c, at: Date.now() };
      return;
    }
    // (Back and Forward act on the pane there.)
    if (toast && ev.action !== "wheel" && ev.button < 7) {
      if (ev.action === "move" && this.hoverPage) this.leaveHover();
      if (ev.action === "press") {
        this.toastPressed = true;
        this.toastClicked = { col, row, at: Date.now() };
        this.toastClick(ev, toast, col, row);
      }
      return;
    }

    if (ev.action === "move") {
      const hover = row === 1 ? (this.tabHits.find((h) => col >= h.start && col < h.end)?.index ?? -1) : -1;
      if (hover !== this.tabHover) {
        // (The active tab shows its × anyway: nothing to redraw for it.)
        const shows = [hover, this.tabHover].some((i) => i >= 0 && i !== this.space?.active);
        this.tabHover = hover;
        if (shows) this.queueChrome();
      }
      if (ev.button === 3) this.chromeHover(col, row); // (not while a button is held)
    }
    if (ev.action === "wheel" && row === 1 && !this.chromeless && col >= this.mainCol()) {
      return this.scrollTabs(ev.wheel === "up" || ev.wheel === "left" ? -1 : 1);
    }
    if (ev.action === "press") {
      // Any other press in between: the next divider press isn't a double-click.
      const { split, undo, ...first } = this.sepPress;
      this.sepPress = NO_SEP_PRESS;
      const now = Date.now();
      if (ev.button === 0 && first.col === col && first.row === row && now - first.time < DOUBLE_CLICK_MS) {
        // A double-click (in the same cell, without moving) resets the divider to half way, on its
        // release; also when its first click, on `=`, moved the divider away from the pointer.
        const sep = this.seps.find((s) => s.split === split);
        if (sep) {
          this.drag = { sep, moved: false, at: { col, row, time: now }, travelled: false, equal: false, double: true, undo };
          return;
        }
      }
      if (this.chromeClick(ev, col, row)) return;
    }

    const barPane = [...this.geom.values()].find((p) => p.bar && inRect(p.bar, col, row));
    const g = barPane ?? [...this.geom.values()].find((p) => this.onPage(p, col, row));
    if (!g) return;
    if (ev.action === "press") {
      // (The find bar stays for a click on the scrollbar: its marks are the matches.)
      if (this.prompt?.kind === "url" || this.prompt?.kind === "rename" || (this.prompt?.kind === "find" && !barPane)) {
        this.prompt = null;
        this.queueChrome();
      }
      // (Leaving spaces mode can take the sidebar away and move the page: this click was aimed at it where it was.)
      const moves = this.mode === "spaces" && (!this.sidebar || this.chromeless);
      if (this.mode !== "normal") this.setMode("normal");
      this.focusPage(g.item);
      if (moves) return;
    }
    if (barPane) return this.barMouse(barPane, ev, py);
    this.pageMouse(g.item, ev, px, py);
  }

  /** The wheel or a press on a pane's scrollbar. */
  private barMouse(g: PaneGeom<Page>, ev: MouseEvent, py: number): void {
    const page = g.item;
    // Inert while a dialog is up (a scroll would wait for it, then jump).
    if (page.dialog || page === this.panelPage) return;
    // The wheel scrolls the document (whatever is under the page's right edge).
    if (ev.action === "wheel" && (ev.wheel === "up" || ev.wheel === "down")) {
      this.scrollPage(page, scrollScript("by", ev.wheel === "up" ? -60 : 60));
    } else if (ev.action === "press" && ev.button === 0) this.pressBar(page, g.bar!, py);
  }

  /** Handles clicks on the sidebar, tab bar, URL bar, pane headers and separators. They end a Ctrl+B still waiting for its key, and the address line's any mode that takes keys. */
  private chromeClick(ev: MouseEvent, col: number, row: number): boolean {
    // Looked up first: the click may redraw the chrome.
    const zone = ev.button === 0 ? this.hover.at(col, row) : undefined;
    const taken = this.barClick(ev, col, row);
    // (A pane title that is also a divider flashes once it's let go without a drag.)
    // The "+" buttons move over for what they open, and "›" with the tabs: the flash stays under the pointer.
    if (taken && !this.drag) this.hover.press(zone, /^(newtab|newspace|tabs:right)$/.test(zone?.id ?? "") ? { col, row } : undefined);
    const onLine = row === this.barRow() && col >= this.mainCol() && (this.mode === "resize" || this.mode === "spaces");
    if (taken && (this.mode === "prefix" || onLine)) this.setMode("normal");
    return taken;
  }

  private barClick(ev: MouseEvent, col: number, row: number): boolean {
    const asked = this.prompt;
    const pads = this.padHits;
    if (this.clicks.click(col, row, ev.button)) {
      // A button that answered a prompt: a double-click's second click isn't for the address line now there.
      if (asked && row === this.barRow() && this.prompt !== asked) this.rowClick = { time: Date.now(), col, row };
      if (ev.button === 0 && pads.some((h) => h.side && h.row === row && col >= h.col && col < h.col + h.cols)) this.arrowPress = { col, row, time: Date.now() };
      return true;
    }
    const mainCol = this.mainCol();
    if (col < mainCol) {
      const hit = this.spaceHits.find((h) => h.row === row);
      if (hit && ev.button === 2) this.spaceMenu(hit.index, col, row);
      if (ev.button !== 0) return true;
      if (hit) {
        if (this.mode === "spaces") this.mode = "normal";
        const space = this.spaces[hit.index];
        if (space) this.reorder = { kind: "space", space };
        this.switchSpace(hit.index);
      } else if (row === this.newSpaceRow) {
        if (this.mode === "spaces") this.mode = "normal";
        this.newSpace();
      }
      return true;
    }
    if (row === 1 && !this.chromeless) {
      if (this.badgeHit && col >= this.badgeHit[0] && col < this.badgeHit[1]) {
        if (ev.button === 0) this.openUpdate();
        return true;
      }
      const sound = this.audioHits.find((h) => col >= h.start && col < h.end);
      const soundTab = sound && this.space?.tabs[sound.index];
      if (soundTab && ev.button === 0) {
        this.toggleMute(soundTab);
        return true;
      }
      const hit = this.tabHits.find((h) => col >= h.start && col < h.end);
      if (hit) {
        const tab = this.space?.tabs[hit.index];
        if (ev.button === 1 && tab) this.closeTab(tab);
        else if (ev.button === 2) this.tabMenu(hit.index, col);
        else if (ev.button === 0) {
          if (tab) this.reorder = { kind: "tab", tab };
          this.selectTab(hit.index);
        }
      } else if (this.newTabHit && col >= this.newTabHit.start && col < this.newTabHit.end && ev.button === 0) {
        this.newTab();
      }
      return true;
    }
    if (row === 1 && this.strip && this.stripIsSaid()) {
      // It may have come up just under the pointer: a click only puts it away.
      this.noteHint();
      this.said = null;
      if (this.focused) this.focused.barAway = true;
      this.queueChrome();
      return true;
    }
    if (row === this.barRow() && (!this.chromeless || this.strip)) {
      const page = this.focused;
      const n = this.navHits;
      if (!page || !n) return true;
      if (ev.button === 2) {
        if (col >= n.back[0] && col < n.back[1]) void this.historyMenu(page, -1, n.back[0]);
        else if (col >= n.fwd[0] && col < n.fwd[1]) void this.historyMenu(page, 1, n.fwd[0]);
        return true;
      }
      if (ev.button !== 0) return true;
      if (col >= n.back[0] && col < n.back[1]) void this.history(page, -1);
      else if (col >= n.fwd[0] && col < n.fwd[1]) void this.history(page, 1);
      else if (col >= n.reload[0] && col < n.reload[1]) {
        // What the button shows decides (✕ is held a moment after a fast load: see MIN_STOP_MS).
        if (this.stopShown) this.cdp.send("Page.stopLoading", {}, page.sessionId).catch(() => {});
        else this.reload(page);
      } else if (col >= n.url[0] && col < n.url[1] && !this.prompt) this.openUrlPrompt(page);
      else if (this.noticeHit && col >= this.noticeHit[0] && col < this.noticeHit[1]) this.openUpdate();
      return true;
    }
    if (ev.button === 7 || ev.button === 8) {
      // The pane under the pointer (its header too), as for clicks and the wheel.
      const over = [...this.geom.values()].find((p) => inRect(p.rect, col, row));
      const page = over?.item ?? this.focused;
      if (page) void this.history(page, ev.button === 7 ? -1 : 1);
      return true;
    }
    const sep = this.seps.find((s) => inRect(s.rect, col, row));
    if (sep && ev.button === 0) {
      // Stacked panes share the lower pane's header as their divider.
      const pane = [...this.geom.values()].find((p) => p.header && inRect(p.header, col, row));
      if (pane) this.focusPage(pane.item);
      // (On its `=` too: a click there makes the panes equal, on release; a drag still drags.)
      const equal = !!this.equalHit && inRect(this.equalHit, col, row);
      this.drag = { sep, moved: false, at: { col, row, time: Date.now() }, travelled: false, equal, double: false, zone: this.hover.at(col, row) };
      return true;
    }
    return this.headerButton(col, row, ev.button);
  }

  /** A click on a pane header: middle closes the pane, right opens its menu, left focuses it. */
  private headerButton(col: number, row: number, button: number): boolean {
    const header = [...this.geom.values()].find((p) => p.header && inRect(p.header, col, row));
    if (!header) return false;
    if (button === 1) this.closePage(header.item);
    else if (button === 2) this.paneMenu(header.item, col, row);
    else this.focusPage(header.item);
    return true;
  }

  private dragTo(col: number, row: number): void {
    const d = this.drag!;
    const { split, parent } = d.sep;
    const ratio =
      split.dir === "h"
        ? (col - parent.col) / Math.max(1, parent.cols - 1)
        : (row - parent.row) / Math.max(1, parent.rows);
    const next = Math.max(0.1, Math.min(0.9, ratio));
    if (Math.abs(next - split.ratio) < 0.005) return;
    split.ratio = next;
    d.moved = true;
    this.relayoutAndRedraw();
    // Keep dragging the same split after the relayout rebuilt the handles.
    const same = this.seps.find((s) => s.split === split);
    if (same) d.sep = same;
  }

  /** The pointer over the pane chrome: split arrows on a header's ⊞, a divider's grip. */
  private chromeHover(col: number, row: number): void {
    const hit = this.padHits.find((h) => h.row === row && col >= h.col && col < h.col + h.cols);
    let pad = this.splitPad;
    if (hit) pad = { page: hit.page, side: hit.side };
    else if (pad) {
      // The arrows stay while the pointer is on that header.
      const header = this.geom.get(pad.page)?.header;
      pad = header && inRect(header, col, row) ? { page: pad.page, side: null } : null;
    }
    const sep = this.seps.find((s) => inRect(s.rect, col, row))?.split ?? null;
    if (pad?.page === this.splitPad?.page && pad?.side === this.splitPad?.side && sep === this.sepHover) return;
    this.splitPad = pad;
    this.sepHover = sep;
    this.queueChrome();
    this.updatePreview();
  }

  /** Shows the divider of the split pointed at (an arrow, or a highlighted menu item); a redraw when it changes. */
  private updatePreview(): void {
    const m = this.menu;
    const pad = this.splitPad;
    const entry = m ? m.entries[m.active] : undefined;
    const item = m && entry && entry !== "-" ? this.menuSplits.get(entry) : undefined;
    const next = item ? { ...item, menu: true } : !m && pad?.side ? { page: pad.page, side: pad.side, menu: false } : null;
    if (next?.page === this.preview?.page && next?.side === this.preview?.side && next?.menu === this.preview?.menu) return;
    this.preview = next;
    this.fullRedraw();
  }

  /** Splits `page` with a new pane on `side` (it gets focus and the address bar). */
  private splitSide(page: Page, side: Side): void {
    const tab = this.tab;
    if (!tab || !leaves(tab.root).includes(page)) return;
    if (this.mode !== "normal") this.setMode("normal");
    this.splitPad = null;
    this.updatePreview();
    this.focusPage(page);
    const { dir, before } = sideDir(side);
    void this.createPage({ kind: "split", tab, next: page, dir, before, editUrl: true });
  }

  /** Gives every pane in the row (or column) a divider is in the same size. */
  private equalizeSplit(split: Split<Page>): void {
    const row = this.tab && rowOf(this.tab.root, split);
    const parent = this.seps.find((s) => s.split === row)?.parent;
    if (row && parent) equalize(row, parent);
  }

  /** The split items of a menu for `page` (each previews its divider while highlighted). */
  private splitItems(page: Page, live: (run: () => void) => () => void): MenuEntry[] {
    const keys: Partial<Record<Side, string>> = { right: this.leaderKeys("v"), down: this.leaderKeys("-") };
    return SIDES.map(([side, arrow]) => {
      const item: MenuItem = {
        label: `${arrow} Split ${side}`,
        key: keys[side],
        run: live(() => this.splitSide(page, side)),
      };
      this.menuSplits.set(item, { page, side });
      return item;
    });
  }

  /** A click on a pane's ⊞: the four splits (and equalize) as a menu, for when there's no pointing at the arrows. */
  private splitMenu(page: Page, col: number, row: number): void {
    const tab = this.tab;
    if (!tab || !leaves(tab.root).includes(page)) return;
    this.focusPage(page);
    const live = (run: () => void) => () => {
      if (this.pages.has(page.sessionId) && this.tab && leaves(this.tab.root).includes(page)) run();
    };
    this.openMenu([
      ...this.splitItems(page, live),
      "-",
      { label: "Equalize panes", disabled: leaves(tab.root).length < 2, run: () => this.equalizeTab() },
    ], { col, row: row + 1 }, { title: "Split", under: row });
    this.rowClick = { time: Date.now(), col: this.clickedAt.col, row: this.clickedAt.row }; // (a double-click opens it, no more)
  }

  /** Every pane in the tab the same size along its row or column. */
  private equalizeTab(): void {
    const tab = this.tab;
    if (!tab) return;
    equalize(tab.root, this.paneArea(), true);
    this.relayoutAndRedraw();
  }

  /** Moves the tab or space being dragged to where the pointer is (it may have closed meanwhile). */
  private reorderTo(col: number, row: number): void {
    const r = this.reorder!;
    if (r.kind === "tab") {
      const space = this.space;
      const from = space ? space.tabs.indexOf(r.tab) : -1;
      const own = this.tabHits.find((h) => h.index === from);
      const hit = row === 1 ? this.tabHits.find((h) => col >= h.start && col < h.end) : undefined;
      if (!space || from < 0 || !own || !hit || hit.index === from) return;
      // Only once the pointer is over where the dragged tab would be after
      // the swap: a wider neighbour isn't swapped straight back.
      const w = own.end - own.start;
      if (hit.index > from ? col < hit.end - w : col >= hit.start + w) return;
      const active = space.tabs[space.active];
      moveTo(space.tabs, from, hit.index);
      // The active tab stays active wherever it is now (another may have been selected mid-drag).
      space.active = Math.max(0, space.tabs.indexOf(active!));
    } else {
      const from = this.spaces.indexOf(r.space);
      const hit = col < this.mainCol() ? this.spaceHits.find((h) => h.row === row) : undefined;
      if (from < 0 || !hit || hit.index === from) return;
      const active = this.spaces[this.activeSpace];
      moveTo(this.spaces, from, hit.index);
      this.activeSpace = Math.max(0, this.spaces.indexOf(active!));
    }
    this.queueChrome();
  }

  // ---------------------------------------------------------- menus
  //
  // Right-click menus (tabs, spaces, pane headers, pages) and the ≡ menu:
  // every action has a click, and each shows its keys.

  /** Where each page's placeholder images are (tmux): see drawOverlays. */
  private phTiles = new Map<Page, (Rect & { index: number })[]>();

  /**
   * Text over the pages' pictures: a split preview, then the open menu.
   * With placeholders, a placeholder cell carries on from the one to its
   * left, which the text replaced: the picture cells right of each piece of
   * text (up to the next piece) are written again, each from an explicit column.
   */
  private drawOverlays(): string {
    let s = this.drawPreview();
    if (this.menu) s += this.menu.draw(menuStyle());
    const holes = this.placeholders ? this.holes() : [];
    if (!holes.length) return s;
    for (const page of this.geom.keys()) {
      if (page === this.panelPage) continue; // (its pane shows a dialog message, not its picture)
      for (const t of this.phTiles.get(page) ?? []) {
        const colour = this.phColour(t.index);
        const tileEnd = t.col + t.cols;
        for (let row = t.row; row < t.row + t.rows; row++) {
          if (this.strip && row === 1) continue; // (the chromeless address line is there)
          const cuts = holes
            .filter((h) => row >= h.row && row < h.row + h.rows && h.col < tileEnd && h.col + h.cols > t.col)
            .map((h) => [Math.max(h.col, t.col), Math.min(h.col + h.cols, tileEnd)] as const)
            .sort((a, b) => a[0] - b[0]);
          let end = 0;
          cuts.forEach(([, cutEnd], k) => {
            end = Math.max(end, cutEnd);
            const next = k + 1 < cuts.length ? cuts[k + 1]![0] : tileEnd;
            if (next > end) s += placeholderSpan(this.phHigh, colour, this.phRgb, row, end, row - t.row, end - t.col, next - end);
          });
        }
      }
    }
    return s;
  }

  private openMenu(
    entries: MenuEntry[],
    point: { col: number; row: number },
    opts: { title?: string; align?: "left" | "right"; under?: number; bounds?: Rect } = {},
  ): void {
    if (!this.attached || this.covered()) return;
    if (this.mode !== "normal") this.setMode("normal");
    // A button still held on a page: the menu takes its release.
    this.releaseMouse(true);
    this.menu = new Menu(entries, point, opts.bounds ?? { col: 1, row: 1, cols: this.cols, rows: this.rows }, opts);
    this.menuTab = this.tab;
    this.splitPad = null;
    this.sepHover = null;
    this.preview = null;
    this.menuPrompt = this.prompt;
    // Pages under it are drawn around it from now on.
    this.fullRedraw();
  }

  private closeMenu(): void {
    if (!this.menu) return;
    this.menu = null;
    this.preview = null;
    this.fullRedraw();
  }

  private menuMouse(ev: MouseEvent, col: number, row: number): void {
    const m = this.menu!;
    if (ev.action === "move") {
      const i = m.hit(col, row);
      if (i !== m.active && m.contains(col, row)) {
        m.active = i;
        this.queueChrome();
        this.updatePreview();
      }
    } else if (ev.action === "wheel") {
      m.scroll(ev.wheel === "up" ? -1 : ev.wheel === "down" ? 1 : 0);
      this.queueChrome();
      this.updatePreview();
    } else if (ev.action === "press") {
      // A click outside only closes the menu; inside, only the left button chooses.
      if (m.contains(col, row) && ev.button !== 0) return;
      const item = m.item(m.hit(col, row));
      const page = m.mark(col, row);
      if (item) {
        // (A double-click's second click is the menu's too, not for what shows there now.)
        this.rowClick = { time: Date.now(), col, row };
        this.runMenuItem(item.run);
      }
      else if (page) {
        m.scroll(page * m.visible);
        this.queueChrome();
        this.updatePreview();
      } else if (!m.contains(col, row)) this.closeMenu();
    }
  }

  /** Arrows, Enter and Escape work the menu; any other key closes it and does what it does. */
  private menuKey(ev: KeyEvent, combo: string): void {
    const r = this.menu!.key(combo);
    if (r === "handled") {
      this.updatePreview();
      return this.queueChrome();
    }
    if (r && r !== "close") {
      // Held down, Enter mustn't answer what the item opens ("Quit anyway?").
      if (ev.key === "Enter") {
        this.enterHeld = true;
        this.enterRepeats = Date.now() + 700;
      }
      return this.runMenuItem(r.run.run);
    }
    this.closeMenu();
    if (r === null) this.onKey(ev);
  }

  private runMenuItem(run: () => void): void {
    this.closeMenu();
    run();
    this.queueChrome();
  }

  /** What the leader then `combo` does, from a button or menu. */
  private chromeAction(combo: string): void {
    if (this.mode !== "normal") this.setMode("normal");
    this.prefixAction(combo, PALETTE_KEY);
    this.queueChrome();
  }

  /** Runs an action of the command palette from a menu. */
  private runAction(run: () => void): void {
    if (this.mode !== "normal") this.setMode("normal");
    run();
    this.queueChrome();
  }

  /** The ≡ menu: the command palette's actions, grouped. */
  private openMainMenu(rightCol: number): void {
    const tab = this.tab;
    const page = this.focused;
    const left = new Map(this.commandActions().map((a) => [a.label, a]));
    const entries: MenuEntry[] = [{ label: "Edit address", key: "Ctrl+L", disabled: !page, run: () => page && this.openUrlPrompt(page) }];
    const group = (disabled: boolean, ...labels: string[]) => {
      for (const label of labels) {
        const a = left.get(label);
        if (!a) continue;
        left.delete(label);
        const blank = label === "Copy page address" && !!page?.url.includes(MARKER);
        entries.push({ label, key: a.keys.replaceAll(this.leaderLabel(), this.leaderLabel(true)), disabled: disabled || blank, run: () => this.runAction(a.run) });
      }
    };
    group(!page, "Back", "Forward", "Reload", "Reload, bypassing the cache", "Find in page", "Link hints", "Copy selection", "Copy page address");
    entries.push("-");
    group(false, "New tab", "Next tab", "Previous tab");
    group(!tab, "Close tab");
    group(false, "Reopen closed tab or space");
    entries.push("-");
    // (With arrows, and a preview of the new divider while one is highlighted.)
    if (page) entries.push(...this.splitItems(page, (run) => () => {
      if (this.pages.has(page.sessionId) && this.tab && leaves(this.tab.root).includes(page)) run();
    }));
    for (const [side] of SIDES) left.delete(`Split ${side}`);
    group(!tab || leaves(tab.root).length < 2, "Equalize panes", "Focus pane left", "Focus pane down", "Focus pane up", "Focus pane right", "Zoom pane", "Resize panes");
    group(!page, "Close pane");
    entries.push("-");
    group(false, "Zoom in", "Zoom out", "Reset zoom");
    entries.push("-");
    group(false, "Switch space", "New space", "Rename space", "Close space", "Toggle sidebar", "Toggle chromeless");
    entries.push("-");
    group(!page, `Send ${this.leaderLabel()} to the page`);
    group(false, ...left.keys()); // (the rest, any added later included)
    this.openMenu(entries, { col: rightCol, row: this.barRow() + 1 }, { align: "right", title: "termium" });
  }

  /** Right-click on a tab (it's selected first, as what its actions act on). */
  private tabMenu(i: number, col: number): void {
    const space = this.space;
    const tab = space?.tabs[i];
    if (!space || !tab) return;
    this.selectTab(i);
    // The tab may be gone by the time an item is chosen (closed by an agent, its page crashed...).
    const live = (run: () => void) => () => {
      if (this.locateTab(tab)) run();
    };
    const url = tab.focused.url.includes(MARKER) ? undefined : tab.focused.url;
    this.openMenu([
      { label: "Reload", key: "Ctrl+R", disabled: !!tab.focused.dialog, run: live(() => this.reload(tab.focused)) },
      { label: "Duplicate", run: live(() => this.newTab(url)) },
      { label: "New tab", key: "Ctrl+T", run: () => this.newTab() },
      { label: audioOf(leaves(tab.root)) === "muted" ? "Unmute" : "Mute", key: this.leaderKeys("m"), run: live(() => this.toggleMute(tab)) },
      "-",
      { label: "Split right", key: this.leaderKeys("v"), run: live(() => this.chromeAction("v")) },
      { label: "Split down", key: this.leaderKeys("-"), run: live(() => this.chromeAction("-")) },
      "-",
      ...this.spaces.filter((s) => s !== space).map((s): MenuEntry => ({ label: `Move to ${s.name}`, run: live(() => this.moveTab(tab, s)) })),
      { label: "Move to a new space", disabled: space.tabs.length < 2, run: live(() => this.moveTab(tab, null)) },
      "-",
      { label: "Close tab", key: this.leaderKeys("X"), run: live(() => this.closeTab(tab)) },
      {
        label: "Close other tabs",
        disabled: space.tabs.length < 2,
        run: live(() => {
          const others = space.tabs.filter((t) => t !== tab);
          void this.closeGroup(others.flatMap((t) => leaves(t.root)), "space", { kind: "tabs", title: "", space, tabs: others.map((t) => this.closedTab(t)) });
        }),
      },
    ], { col, row: 2 }, { title: truncate(pageTitle(tab.focused), 30) });
  }

  /** Right-click on a space in the sidebar (it's switched to first). */
  private spaceMenu(i: number, col: number, row: number): void {
    if (this.mode === "spaces") this.setMode("normal");
    this.switchSpace(i);
    this.openMenu([
      { label: "New tab", key: "Ctrl+T", run: () => this.newTab() },
      { label: "Rename space", key: this.leaderKeys("W"), run: () => this.chromeAction("shift+w") },
      { label: "Close space", key: this.leaderKeys("D"), run: () => this.chromeAction("shift+d") },
      "-",
      { label: "New space", key: this.leaderKeys("N"), run: () => this.chromeAction("shift+n") },
    ], { col, row: row + 1 }, { title: this.spaces[i]?.name });
  }

  /** Right-click on a pane's header. */
  private paneMenu(page: Page, col: number, row: number): void {
    this.focusPage(page);
    const tab = this.tab;
    // On its pane, whichever pane has focus by then (an agent may have moved it).
    const live = (run: () => void) => () => {
      if (!this.pages.has(page.sessionId) || !this.tab || !leaves(this.tab.root).includes(page)) return;
      this.focusPage(page);
      run();
    };
    this.openMenu([
      ...this.splitItems(page, live),
      { label: "Equalize panes", disabled: !tab || leaves(tab.root).length < 2, run: () => this.equalizeTab() },
      { label: tab?.zoomed ? "Unzoom pane" : "Zoom pane", key: this.leaderKeys("z"), run: live(() => this.chromeAction("z")) },
      "-",
      { label: "Close pane", key: "Ctrl+W", run: live(() => this.closePage(page)) },
    ], { col, row: row + 1 }, { title: truncate(pageTitle(page), 30), under: row });
  }

  private menuSeq = 0;

  /**
   * After a right-click reached a page: unless the page showed its own menu
   * (it cancelled `contextmenu`), termium shows one: back, forward, reload,
   * copy (the link, the selection, the address). Every frame is asked
   * (iframes, cross-site ones included); each answer is taken once.
   */
  private async pageMenu(page: Page, released: Promise<unknown>, col: number, row: number): Promise<void> {
    const seq = ++this.menuSeq;
    // (Linux fires contextmenu as the button goes down: from the press on.)
    const pressed = this.lastClick.time - 20;
    const t = this.ticket();
    const input = this.lastKeyAt;
    await released;
    // The probe notes the click once every listener has run (a timer after it).
    await Bun.sleep(40);
    type Info = { at: number; prevented: boolean; link: string; selection: boolean };
    const sessions = [page.sessionId, ...[...this.frameOwner].filter(([, p]) => p === page).map(([sid]) => sid)];
    const ask = async (sid: string): Promise<Info[]> => {
      const frames: string[] = [];
      const walk = (n: any) => {
        frames.push(n.frame.id);
        for (const c of n.childFrames ?? []) walk(c);
      };
      walk((await this.cdp.send("Page.getFrameTree", {}, sid)).frameTree);
      return Promise.all(frames.map(async (frameId) => {
        // The world the probe runs in (same name: the same world, not a new one).
        const { executionContextId } = await this.cdp.send("Page.createIsolatedWorld", { frameId, worldName: "termium" }, sid);
        const r = await this.cdp.send("Runtime.evaluate", {
          expression: "window.__termiumContext ? window.__termiumContext() : null",
          contextId: executionContextId,
          returnByValue: true,
        }, sid);
        return r?.result?.value as Info;
      }).map((p) => p.catch(() => null))).then((all) => all.filter((i): i is Info => !!i));
    };
    const found = (await Promise.all(sessions.map((sid) => ask(sid).catch(() => [])))).flat();
    // Older answers (a right-click termium didn't send, an agent's) aren't about this one.
    if (this.lastKeyAt !== input) return; // (a slow page: the person has gone on to something else)
    const info = found.filter((i) => i.at >= pressed).sort((a, b) => b.at - a.at)[0];
    if (!info || info.prevented || seq !== this.menuSeq || !t.valid() || this.menu || this.focused !== page || this.mouseButtons || this.drag || this.reorder || this.barDrag) return;
    const live = (run: () => void) => () => {
      if (this.pages.has(page.sessionId)) run();
    };
    // Only what the page itself could go to: not a web page's link to chrome:// or a local file.
    const link = typeof info.link === "string" ? info.link : "";
    const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(link)?.[0].toLowerCase() ?? "";
    const opens = scheme === "http:" || scheme === "https:" || (!!scheme && page.url.toLowerCase().startsWith(scheme));
    this.openMenu([
      { label: "Back", key: "Alt+←", run: live(() => void this.history(page, -1)) },
      { label: "Forward", key: "Alt+→", run: live(() => void this.history(page, 1)) },
      { label: "Reload", key: "Ctrl+R", run: live(() => this.reload(page)) },
      "-",
      ...(link
        ? [
            { label: "Open link in new tab", disabled: !opens, run: live(() => this.newTab(link)) },
            { label: "Copy link address", run: live(() => this.copyText(link, "link")) },
          ]
        : []),
      ...(info.selection ? [{ label: "Copy", key: "Ctrl+C", run: live(() => void this.copySelection(page)) }] : []),
      { label: "Copy page address", disabled: page.url.includes(MARKER), run: live(() => this.copyText(page.url, "address")) },
      // Chromeless there's no ≡: the way back to it.
      ...(this.chromeless ? ["-" as const, { label: "Show the bars", key: this.leaderKeys("F"), run: () => void this.setChromeless(false) }] : []),
    ], { col, row });
  }

  /** Right-click on ← or →: the tab's earlier (or later) pages, nearest first; a row goes straight there. */
  private async historyMenu(page: Page, dir: -1 | 1, col: number): Promise<void> {
    // (A Ctrl+B still waiting for its key ends with the click: first, or the change would call this off.)
    if (this.mode !== "normal") this.setMode("normal");
    const seq = ++this.menuSeq;
    const t = this.ticket();
    const input = this.lastKeyAt;
    let h: NavHistory;
    try {
      h = await this.pageHistory(page);
    } catch (e) {
      return this.opts.log(`history: ${e}`);
    }
    if (this.lastKeyAt !== input) return; // (the person has gone on to something else)
    if (seq !== this.menuSeq || !t.valid() || this.menu || this.focused !== page || !this.pages.has(page.sessionId)) return;
    // (A menu needs a title, a row and a bottom line: a shorter terminal has no room for one.)
    if (this.rows < 3) return;
    // The history may have changed since it was read (a pushState drops the forward entries): looked up again.
    // (An entry keeps its id through replaceState: its address must match too.)
    const go = (entryId: number, url: string) => async () => {
      if (!this.pages.has(page.sessionId)) return;
      try {
        const now = await this.pageHistory(page);
        const i = now.entries.findIndex((e: HistoryEntry) => e.id === entryId && e.url === url);
        if (i < 0) return this.showToast("That page is no longer in this tab's history");
        if (i !== now.currentIndex) await this.inTurn(page, () => this.goHistory(page, entryId));
      } catch (e) {
        this.opts.log(`history: ${e}`);
      }
    };
    const rows = historyRows(h.entries, h.currentIndex, dir);
    const top = this.barRow() + 1;
    this.openMenu(
      rows.length
        ? rows.map((r): MenuEntry => ({ label: truncate(r.title, 40), key: r.host ? truncate(r.host, 30) : undefined, run: go(r.id, r.url) }))
        : [{ label: dir < 0 ? "No earlier pages" : "No later pages", disabled: true, run: () => {} }],
      { col, row: top },
      // Under the address bar: a long history scrolls rather than covering the bars (and their buttons).
      // (A terminal too short for a menu there: the whole screen, as other menus.)
      {
        title: dir < 0 ? "Back" : "Forward",
        bounds: this.rows - top >= 2 ? { col: 1, row: top, cols: this.cols, rows: this.rows - top + 1 } : undefined,
      },
    );
  }

  private copyText(text: string, what: string): void {
    out(setClipboard(text));
    this.showToast(`Copied ${what}`, 1500);
  }

  /** Moves a tab to another space (null: a new one), and goes there. */
  private moveTab(tab: Tab, to: Space | null): void {
    const from = this.locateTab(tab);
    if (!from || from === to || (to && !this.spaces.includes(to))) return;
    if (!to) {
      to = this.newSpaceModel();
      this.spaces.push(to);
    }
    const i = from.tabs.indexOf(tab);
    from.tabs.splice(i, 1);
    from.recent = from.recent.filter((t) => t !== tab);
    if (from.active > i) from.active--;
    from.active = Math.max(0, Math.min(from.active, from.tabs.length - 1));
    tab.pos = posAt(to.tabs, to.tabs.length, this.closedIn(to));
    to.tabs.push(tab);
    to.active = to.tabs.length - 1;
    if (from.tabs.length === 0) this.spaces.splice(this.spaces.indexOf(from), 1);
    this.activeSpace = this.spaces.indexOf(to);
    this.prompt = null;
    this.relayoutAndRedraw();
  }

  /** Scrolls the tab bar by one tab (wheel, ‹ ›), leaving the active tab as it is. */
  private scrollTabs(delta: number): void {
    const n = this.space?.tabs.length ?? 0;
    const { first, last } = this.tabRange;
    if ((delta > 0 && last >= n - 1) || (delta < 0 && first <= 0)) return;
    this.tabScroll = Math.max(0, Math.min(n - 1, first + delta));
    this.tabScrollFor = this.tab ?? null;
    this.queueChrome();
  }

  private tabScrollFor: Tab | null = null;

  private closeTabAt(i: number): void {
    const tab = this.space?.tabs[i];
    if (tab) this.closeTab(tab);
  }

  /** A click on a prompt's button: what Enter (yes) or Escape does. */
  private answerPrompt(yes: boolean): void {
    if (this.prompt) this.promptKey({ ...PALETTE_KEY, key: yes ? "Enter" : "Escape" });
  }

  /** A click on a scrollbar: above or below the thumb scrolls a page, on it starts a drag. */
  private pressBar(page: Page, bar: Rect, py: number): void {
    const m = page.scroll;
    const t = thumb(m, bar.rows);
    if (!m || !t) return;
    const e = ((py - (bar.row - 1) * this.cellH) / this.cellH) * 8;
    if (this.clickMark(page, bar.rows, Math.floor(e / 8))) return;
    if (e < t.top) this.scrollPage(page, scrollScript("pages", -1));
    else if (e >= t.top + t.len) this.scrollPage(page, scrollScript("pages", 1));
    else {
      this.barDrag = { page, grab: e - topFor(m, bar.rows) };
      this.redrawScrollbar(page);
    }
  }

  private endBarDrag(): void {
    const page = this.barDrag!.page;
    this.barDrag = null;
    this.flushMove(page); // where it was let go, before other input replaces it
    this.redrawScrollbar(page);
    this.trackScroll(page);
  }

  private dragBar(py: number): void {
    const d = this.barDrag!;
    const { page, grab } = d;
    const bar = this.geom.get(page)?.bar;
    const m = page.scroll;
    if (!bar || !m) return;
    const y = offsetFor(m, bar.rows, ((py - (bar.row - 1) * this.cellH) / this.cellH) * 8 - grab);
    if (y === (d.sent ?? Math.round(m.y))) return;
    d.sent = y;
    // The thumb moves when the page has (see trackScroll): a page that
    // locked scrolling keeps it where it is.
    // Only the latest position matters: coalesced like pointer motion.
    const expression = scrollScript("to", y);
    this.queueMove(page, () => this.cdp.send("Runtime.evaluate", { expression }, page.sessionId).catch(() => {}));
  }

  /** Runs a relative scroll (scrollScript) in the page; each one counts, so none is coalesced. */
  private scrollPage(page: Page, expression: string): void {
    // A drag position still waiting goes first: it came first.
    this.flushMove(page);
    this.cdp.send("Runtime.evaluate", { expression }, page.sessionId).catch(() => {});
  }

  /** Sends the page's waiting motion (see queueMove) now. */
  private flushMove(page: Page): void {
    const waiting = this.pendingMoves.get(page);
    this.pendingMoves.delete(page);
    if (waiting && this.pages.has(page.sessionId)) void waiting();
  }

  /** A pointer position on the grid (pixels) in CSS px of the page's viewport; null if it isn't shown. */
  private pageXY(page: Page, px: number, py: number): { x: number; y: number } | null {
    const g = this.geom.get(page);
    if (!g || !page.css) return null;
    const devW = g.content.cols * this.cellW;
    const devH = g.content.rows * this.cellH;
    // The page's real size: another DevTools client may hold it at its own (see onFrame).
    const size = page.actual ?? page.css;
    const x = Math.max(0, Math.min(size.w - 1, ((px - (g.content.col - 1) * this.cellW) * size.w) / devW));
    const y = Math.max(0, Math.min(size.h - 1, ((py - (g.content.row - 1) * this.cellH) * size.h) / devH));
    return { x, y };
  }

  private pageMouse(page: Page, ev: MouseEvent, px: number, py: number): void {
    const pos = this.pageXY(page, px, py);
    if (!pos) return;
    const { x, y } = pos;
    const modifiers = modBits(ev.mods);
    const sid = page.sessionId;
    const send = (params: object) => this.cdp.send("Input.dispatchMouseEvent", params, sid).catch(() => {});
    // Back/forward buttons navigate through chromeClick; never forward them.
    const names = ["left", "middle", "right", "none", "", "", "", "", ""];
    const bits = [1, 4, 2, 0, 0, 0, 0, 8, 16];

    if (ev.action === "wheel") {
      const step = 60;
      let dx = ev.wheel === "left" ? -step : ev.wheel === "right" ? step : 0;
      let dy = ev.wheel === "up" ? -step : ev.wheel === "down" ? step : 0;
      if (ev.mods.shift && dx === 0) [dx, dy] = [dy, 0];
      void send({ type: "mouseWheel", x, y, deltaX: dx, deltaY: dy, modifiers });
      return;
    }
    if (ev.action === "move") {
      if (this.mousePressedAt?.page === page) Object.assign(this.mousePressedAt, { x, y });
      const button = this.mouseButtons & 1 ? "left" : this.mouseButtons & 2 ? "right" : this.mouseButtons & 4 ? "middle" : "none";
      this.queueMove(page, () => send({ type: "mouseMoved", x, y, button, buttons: this.mouseButtons, modifiers }));
      // Moving from one page onto another (or onto termium's own UI, below)
      // ends hover on the first, as a mouse leaving a window does.
      if (this.hoverPage && this.hoverPage !== page) this.leaveHover();
      this.hoverPage = page;
      return;
    }
    const name = names[ev.button] ?? "none";
    if (name === "none" || !name) return;
    // A button that isn't held on a page (let go of already, see releaseMouse) has nothing to release there.
    if (ev.action === "release" && !(this.mouseButtons & (bits[ev.button] ?? 0))) return;
    // A press or release supersedes motion still waiting to be sent (but not where its scrollbar was dragged).
    if (this.barDrag?.page === page) this.flushMove(page);
    else this.pendingMoves.delete(page);
    if (ev.action === "press") {
      const now = Date.now();
      if (ev.button === 1 || (ev.button === 0 && ev.mods.ctrl)) {
        // Only a middle (or Ctrl+) click on a link opens its tab in the background.
        const at = { x, y };
        this.cdp
          .send("Runtime.evaluate", {
            expression: `(() => { const e = document.elementFromPoint(${at.x}, ${at.y}); return !!(e && e.closest && e.closest("a[href], area[href]")); })()`,
            returnByValue: true,
          }, sid)
          .then((r) => {
            if (r?.result?.value === true) this.lastMiddlePress = now;
          })
          .catch(() => {});
      }
      const lc = this.lastClick;
      const near = Math.abs(lc.x - px) < this.cellW && Math.abs(lc.y - py) < this.cellH;
      lc.count = now - lc.time < 450 && near && lc.button === ev.button ? Math.min(3, lc.count + 1) : 1;
      Object.assign(lc, { time: now, x: px, y: py, button: ev.button });
      this.mouseButtons |= bits[ev.button] ?? 0;
      this.mouseCapture = page;
      this.lastInputPage = page;
      this.mousePressedAt = { page, x, y };
      void send({ type: "mousePressed", x, y, button: name, buttons: this.mouseButtons, clickCount: lc.count, modifiers });
    } else {
      this.mouseButtons &= ~(bits[ev.button] ?? 0);
      if (this.mouseButtons === 0) this.mouseCapture = null;
      if (page === this.lastInputPage) this.lastKeyAt = Date.now(); // a click acts as it's let go
      const sent = send({ type: "mouseReleased", x, y, button: name, buttons: this.mouseButtons, clickCount: this.lastClick.count, modifiers });
      // (Not in the middle of a scrollbar drag: the menu would take the rest of it.)
      if (ev.button === 2 && !this.barDrag) void this.pageMenu(page, sent, Math.floor(px / this.cellW) + 1, Math.floor(py / this.cellH) + 1);
    }
  }

  private leaveHover(): void {
    const page = this.hoverPage;
    this.hoverPage = null;
    if (!page || !this.pages.has(page.sessionId)) return;
    this.cdp
      .send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1, button: "none", buttons: 0 }, page.sessionId)
      .catch(() => {});
  }

  /**
   * Coalesces pointer motion per page: at most one move in flight, latest
   * wins. A move that never answers (page closed or hung) stops blocking
   * after a second.
   */
  private queueMove(page: Page, fn: () => Promise<unknown>): void {
    if (this.movesInFlight.has(page)) {
      this.pendingMoves.set(page, fn);
      return;
    }
    this.movesInFlight.add(page);
    Promise.race([fn(), Bun.sleep(1000)]).finally(() => {
      this.movesInFlight.delete(page);
      const next = this.pendingMoves.get(page);
      this.pendingMoves.delete(page);
      if (next && this.pages.has(page.sessionId)) this.queueMove(page, next);
    });
  }

  private movesInFlight = new Set<Page>();
  private pendingMoves = new Map<Page, () => Promise<unknown>>();

  // ---------------------------------------------------------- the element picker
  //
  // Ctrl+B g (or `termium ctl pick`): what's under the pointer is outlined,
  // and a click hands that element to an agent (see src/pick.ts), on the
  // clipboard and to `termium ctl picked`. Esc, or a click outside the
  // pages, cancels. Keys and clicks never reach the page meanwhile.

  private pickerOf?: Picker;
  private get picker(): Picker {
    return (this.pickerOf ??= new Picker(this.cdp));
  }
  /** The button of the click that picked (or cancelled): its release is swallowed, as its press was. */
  private pickRelease: number | null = null;
  /** Pick mode's own toast: how to pick, then what was picked. */
  private pickToast = 0;
  /** Outlines anew what's under the pointer, a moment after the wheel turned. */
  private pickScrolled: ReturnType<typeof setTimeout> | null = null;
  /** A pick being read from the page (further clicks wait for it). */
  private pickBusy = false;
  /** Bumped whenever pick mode starts or ends: a pick still being read from an earlier one is dropped. */
  pickRun = 0;
  /** The last few picks, by the pick mode (pickRun) they were made in. */
  picksByRun = new Map<number, Picked>();
  /** Pick mode was turned on by an agent (`termium ctl pick`): its timeout may turn it off. */
  pickByAgent = false;
  /** `termium ctl pick` commands waiting on pick mode now. */
  pickWaiters = 0;
  /** The element last picked, and how many picks there have been (an agent waits for this to change). */
  picked: Picked | null = null;
  pickSeq = 0;

  /** Whether pick mode is on. */
  picking(): boolean {
    return this.mode === "pick";
  }

  /** Turns pick mode on (a terminal must be attached): false if it can't be now. */
  startPick(byAgent = false): boolean {
    if (!this.attached || this.pages.size === 0) return false;
    if (this.mode === "pick") return true;
    const p = this.prompt;
    if (p?.kind === "url" || p?.kind === "rename" || p?.kind === "find") this.prompt = null;
    else if (p) {
      this.showToast(`Answer the question first, then pick (${this.leaderLabel()} g)`);
      return false;
    }
    if (this.mode !== "normal") this.setMode("normal");
    this.pickRun++;
    this.pickBusy = false;
    this.pickByAgent = byAgent;
    this.setMode("pick");
    // (One of its own at a time: they lie over the page picked from.)
    this.dismissToast(this.pickToast);
    this.pickToast = this.showToast(byAgent ? "An agent asks: click an element (Esc cancels)" : "Click an element (Esc cancels)", 4000);
    return true;
  }

  /** Why pick mode last ended without a pick (for the agent that asked). */
  pickEnded: "person" | "question" | "detached" | "nothing" | "changed" = "person";

  /** Turns pick mode off, unanswered. */
  cancelPick(say: boolean, why: App["pickEnded"] = "person"): void {
    if (this.mode !== "pick") return;
    this.pickEnded = why;
    this.pickRun++;
    this.pickBusy = false;
    this.picker.stop();
    this.dismissToast(this.pickToast);
    this.setMode("normal");
    if (say) this.showToast("Pick cancelled", 1500);
  }

  private pickMouse(ev: MouseEvent, col: number, row: number, px: number, py: number): void {
    const bar = [...this.geom.values()].find((p) => p.bar && inRect(p.bar, col, row));
    const g = [...this.geom.values()].find((p) => this.onPage(p, col, row));
    // Once it has scrolled, something else is under the pointer.
    if (ev.action === "wheel" && g) {
      if (this.pickScrolled) clearTimeout(this.pickScrolled);
      this.pickScrolled = setTimeout(() => this.mode === "pick" && this.pickMouse({ ...ev, action: "move", button: 3 }, col, row, px, py), 250);
    } else if (this.pickScrolled) {
      clearTimeout(this.pickScrolled);
      this.pickScrolled = null;
    }
    // The wheel and the scrollbar still scroll the page (to bring an element into view).
    if (bar && ev.action !== "move") return this.barMouse(bar, ev, py);
    if (ev.action === "wheel") {
      if (g) this.pageMouse(g.item, ev, px, py);
      return;
    }
    const pos = g && this.pageXY(g.item, px, py);
    if (ev.action === "move") {
      this.chromeHover(0, 0); // (split arrows and dividers don't answer meanwhile)
      if (g && pos && !g.item.dialog) this.picker.hover(g.item.sessionId, pos.x, pos.y);
      else this.picker.hover(null);
      return;
    }
    if (ev.action !== "press" || this.pickBusy) return;
    this.pickRelease = ev.button;
    // (A double-click's second click isn't for the page either.)
    this.rowClick = { time: Date.now(), col, row };
    if (!g || !pos || ev.button !== 0) return this.cancelPick(true);
    void this.pickAt(g.item, pos.x, pos.y);
  }

  private async pickAt(page: Page, x: number, y: number): Promise<void> {
    // (It can't be read meanwhile, in a pane whose question isn't the one showing.)
    if (page.dialog) return void this.showToast("That page is waiting for an answer: pick another, or Esc", 4000);
    if (page.crashed) return void this.showToast("That page crashed: pick another, or Esc", 4000);
    this.pickBusy = true;
    const run = this.pickRun;
    const gen = page.docGen ?? 0;
    const found = await Promise.race([
      this.picker.pick(page.sessionId, x, y).catch(() => null),
      Bun.sleep(8000).then((): "slow" => "slow"),
    ]);
    // Pick mode ended meanwhile (Esc, the terminal went), even if it's on again since.
    if (run !== this.pickRun || this.mode !== "pick") return;
    this.pickBusy = false;
    if (found === "slow") {
      this.showToast("The page isn't answering: click again, or Esc", 4000);
      return;
    }
    if (found === "cross-site") {
      this.showToast("That's in a cross-site frame: termium can't pick inside it. Pick something else, or Esc", 4000);
      return;
    }
    this.pickRun++;
    this.picker.stop();
    this.dismissToast(this.pickToast);
    this.setMode("normal");
    if (!found || !this.pages.has(page.sessionId) || (page.docGen ?? 0) !== gen) {
      this.pickEnded = found ? "changed" : "nothing";
      this.showToast(found ? `The page changed; pick again (${this.leaderLabel()} g)` : "Nothing to pick there", 3000);
      return;
    }
    // Its id works with `termium ctl click` / `type`, as a snapshot's would.
    if (page.agentIds?.gen === gen) page.agentIds.nodes.add(found.node);
    else page.agentIds = { gen, nodes: new Set([found.node]) };
    const { info } = found;
    const picked: Picked = {
      tab: page.num,
      ref: `${page.num}:${found.node}@${gen}`,
      url: page.url,
      title: plain(page.title),
      role: found.role,
      name: found.name,
      tag: String(info.tag ?? ""),
      selector: String(info.selector ?? ""),
      ...(info.frame ? { frame: String(info.frame) } : {}),
      ...(info.shadow ? { shadow: true } : {}),
      text: String(info.text ?? ""),
      html: String(info.html ?? ""),
      at: Date.now(),
    };
    this.picked = picked;
    this.pickSeq++;
    this.picksByRun.set(run, picked);
    for (const r of this.picksByRun.keys()) if (this.picksByRun.size > 8) this.picksByRun.delete(r);
    if (this.attached) out(setClipboard(pickedText(picked, this.opts.session)));
    this.pickToast = this.showToast(`Picked ${pickedLine(picked)}: copied for your agent`, 5000);
  }

  // ---------------------------------------------------------- agents
  //
  // What `termium ctl` uses (src/agent.ts): pages by number, and the same
  // actions the keyboard and mouse have, without a terminal of its own.

  /** The UI is up (the first page exists). */
  get isReady(): boolean {
    return this.ready;
  }

  /**
   * Marks a page an agent acts on (a pulsing "●" on its tab, its space and
   * its pane's header): `on` while a command acts on it, then for
   * AGENT_LINGER_MS after, so the person knows not to type into it.
   */
  agentDriving(page: Page, on: boolean): void {
    page = this.currentPage(page);
    page.agentActs = Math.max(0, (page.agentActs ?? 0) + (on ? 1 : -1));
    if (!on) page.agentUntil = Date.now() + AGENT_LINGER_MS;
    this.agentPulse ??= setInterval(() => {
      if ([...this.pages.values()].some((p) => this.agentDriven(p))) this.agentBeat = !this.agentBeat;
      else {
        clearInterval(this.agentPulse!);
        this.agentPulse = null;
      }
      this.queueChrome();
    }, 600);
    this.queueChrome();
  }

  /** Ticks while any page is marked as agent-driven (see agentDriving). */
  private agentPulse: ReturnType<typeof setInterval> | null = null;
  private agentBeat = false;

  private agentDriven(page: Page): boolean {
    return !!page.agentActs || (page.agentUntil ?? 0) > Date.now();
  }

  /** The agent dot's style this beat: the accent, bright then dim. */
  private agentDot(): string {
    return fg(C.accent) + (this.agentBeat ? "\x1b[22;2m" : BOLD);
  }

  /** Every page, in the order of spaces, tabs and panes. */
  agentTabs(): AgentTab[] {
    const out: AgentTab[] = [];
    const focused = this.focused;
    this.spaces.forEach((space, si) => {
      space.tabs.forEach((tab, ti) => {
        leaves(tab.root).forEach((page, pi) => {
          out.push({
            id: page.num,
            targetId: page.targetId,
            url: page.url.includes(MARKER) ? "about:blank" : page.url,
            title: page.title.includes(MARKER) ? "" : page.title,
            active: page === focused,
            visible: this.geom.has(page),
            space: si + 1,
            spaceName: space.name,
            tab: ti + 1,
            pane: pi + 1,
            loading: page.loading,
            dialog: page.dialog ? { type: page.dialog.type, message: page.dialog.message } : null,
            audible: !!page.audible,
            muted: !!page.muted,
          });
        });
      });
    });
    return out;
  }

  /** The tab `termium ctl hints` last listed: what a label without --tab is of. */
  agentHintsTab?: number;

  pageByNum(num: number): Page | undefined {
    for (const page of this.pages.values()) if (page.num === num) return page;
    return undefined;
  }

  /** The page input goes to: the focused pane of the current tab. */
  activePage(): Page | undefined {
    return this.focused;
  }

  /** What the address bar makes of `text`: an address, or a search with the session's engine. */
  resolveUrl(text: string): string | null {
    return toUrl(text, this.opts.search);
  }

  /** Opens `url` in a new tab of the current space (after the current tab), resolving to its page. */
  agentNewTab(url: string, background: boolean): Promise<Page | null> {
    const space = this.space ?? this.spaces[0];
    if (!space) return Promise.resolve(null);
    // A new tab must never take the person's address-bar draft or keystrokes:
    // while they're busy it opens in the background (the caller says so).
    return this.placePage({ kind: "tab", space, index: space.active + 1, editUrl: false, url, background, agent: true });
  }

  /**
   * Splits the tab on screen, opening `url` beside its focused pane (or
   * beside `near`, if that's in the same tab); the focus (and the person's
   * keys) stay where they are.
   */
  agentSplit(url: string, dir: Dir, near?: Page): Promise<Page | null> {
    const tab = this.tab;
    const next = near && tab && leaves(tab.root).includes(near) ? near : this.focused;
    if (!tab || !next) return Promise.resolve(null);
    return this.placePage({ kind: "split", tab, next, dir, editUrl: false, url, keepFocus: true });
  }

  /** The tab on screen, if one of its panes is zoomed. */
  agentZoomed(): Tab | null {
    return this.tab?.zoomed ? this.tab : null;
  }

  /** Zooms a tab's focused pane again (what unzoomed it came to nothing). */
  agentRezoom(tab: Tab): void {
    if (!this.locateTab(tab) || leaves(tab.root).length < 2) return;
    tab.zoomed = true;
    this.relayoutAndRedraw();
  }

  /** How many rows a page's pane has on screen (its header too); undefined if it isn't there. */
  agentPaneRows(page: Page): number | undefined {
    return this.geom.get(page)?.rect.rows;
  }

  /** Reloads a page as F5 does, resolving to the page that loads it (see agentNavigate). */
  agentReload(page: Page): Promise<Page | null> {
    if (this.wedged(page)) return this.recover(page, page.url);
    this.reload(page);
    return Promise.resolve(page);
  }

  /**
   * Navigates a page, resolving to the page that loads it: a crashed one is
   * replaced (null: that failed), as from the address bar. One found hung
   * only later is replaced then (see currentPage).
   */
  agentNavigate(page: Page, url: string): Promise<Page | null> {
    if (this.wedged(page)) return this.recover(page, url);
    this.go(page, url);
    return Promise.resolve(page);
  }

  /** The page itself, or the one now in its place if it was replaced (crashed or hung). */
  currentPage(page: Page): Page {
    while (page.replacedBy) page = page.replacedBy;
    return page;
  }

  /** Shows a page: its space, its tab, and focuses its pane. */
  agentSelect(page: Page): boolean {
    const loc = this.locate(page);
    if (!loc) return false;
    const shown = this.tab;
    this.activeSpace = this.spaces.indexOf(loc.space);
    loc.space.active = loc.space.tabs.indexOf(loc.tab);
    loc.tab.focused = page;
    if (loc.tab.zoomed && !leaves(loc.tab.root).includes(page)) loc.tab.zoomed = false;
    if (this.prompt?.kind === "url" || this.prompt?.kind === "rename") this.prompt = null;
    if (this.tab !== shown) this.sayTab();
    this.relayoutAndRedraw();
    return true;
  }

  /** Closes a page as Ctrl+W does (its "Leave this page?" may ask), or outright with `force`. */
  /**
   * Closes a page for an agent, never switching the person's tab nor asking
   * them anything: "unsaved" (not closed) if the page may have unsaved
   * changes or shows a dialog, unless `force`, which discards them.
   */
  async agentClose(page: Page, force: boolean, stillOk: () => boolean = () => true): Promise<"closing" | "unsaved" | "stopped"> {
    if (!force && (page.dialog || (await this.wouldAsk(page)))) return "unsaved";
    // The probe takes a moment: the agent's time and the person are checked again right before closing.
    if (!stillOk()) return "stopped";
    page.closing = true;
    page.agentClosing = force ? "force" : "yes";
    if (force && page.dialog) await this.cdp.send("Page.handleJavaScriptDialog", { accept: page.dialog.type === "beforeunload" }, page.dialog.sessionId).catch(() => {});
    this.cdp.send("Target.closeTarget", { targetId: page.targetId }).catch(() => this.onGone(page));
    return "closing";
  }

  isOpen(page: Page): boolean {
    return this.pages.get(page.sessionId) === page;
  }

  /** Answers a page's JavaScript dialog (alert, confirm, prompt, "Leave this page?"). */
  agentDialog(page: Page, accept: boolean, text: string): boolean {
    if (!page.dialog) return false;
    this.answerDialog(page, accept, text);
    return true;
  }

  /**
   * Runs `job` between the page's viewport changes and screenshots (see
   * serial): a screenshot taken while the viewport changes can undo the
   * change. The queue waits for it 15 s at most.
   */
  withPage<T>(page: Page, job: () => Promise<T>): Promise<T> {
    const run = page.ops.then(job);
    page.ops = Promise.race([run.then(() => {}, () => {}), Bun.sleep(15_000)]);
    return run;
  }
}

// ---------------------------------------------------------------- helpers

function isModifier(ev: KeyEvent): boolean {
  return ev.key === "Shift" || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta";
}

/** "ctrl+shift+r", "alt+arrowleft", "?" (shift dropped for symbols). */
export function comboOf(ev: KeyEvent): string {
  const k = ev.key.toLowerCase();
  const letterOrNamed = ev.key.length > 1 || /[a-z]/i.test(ev.key);
  const parts: string[] = [];
  if (ev.mods.ctrl) parts.push("ctrl");
  if (ev.mods.alt) parts.push("alt");
  if (ev.mods.meta) parts.push("super");
  if (ev.mods.shift && letterOrNamed) parts.push("shift");
  parts.push(k === " " ? "space" : k);
  return parts.join("+");
}

function modBits(m: Mods): number {
  return (m.alt ? 1 : 0) | (m.ctrl ? 2 : 0) | (m.meta ? 4 : 0) | (m.shift ? 8 : 0);
}

/** Editing commands headless Chromium doesn't map from keys on its own. */
function editCommands(ev: KeyEvent): string[] | undefined {
  if (!ev.mods.ctrl || ev.mods.alt || ev.mods.meta) return undefined;
  switch (ev.key.toLowerCase()) {
    case "a": return ev.mods.shift ? undefined : ["selectAll"];
    case "c": return ["copy"];
    case "x": return ["cut"];
    case "v": return ["paste"];
    case "z": return ev.mods.shift ? ["redo"] : ["undo"];
    case "y": return ["redo"];
  }
  return undefined;
}

/** A page of a site (not a new tab's blank page): its tab shows the site's icon. */
function hasSite(page: Page): boolean {
  return /^(https?|file):/i.test(page.url) && !page.url.includes(MARKER);
}

/** Cuts `s` to at most `max` display columns from the start ("…end"). */
function truncateStart(s: string, max: number): string {
  if (width(s) <= max) return truncate(s, max);
  let out = "";
  for (const ch of [...s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")].reverse()) {
    if (width(ch + out) > max - 1) break;
    out = ch + out;
  }
  return max > 0 ? `…${out}` : "";
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || (u.protocol === "about:" ? url : "");
  } catch {
    return "";
  }
}

/** A download's suggested name, made safe to use as a file name. */
export function safeFileName(name: string): string {
  const clean = basename(name.replace(/\\/g, "/"))
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/^\.+/, "")
    .trim();
  return clean || "download";
}

/** The longest file name the usual file systems take. */
const MAX_NAME_BYTES = 255;

/** The start of `s` that fits in `max` bytes of UTF-8, in whole characters. */
function cutBytes(s: string, max: number): string {
  const bytes = Buffer.from(s);
  if (bytes.length <= max) return s;
  while ((bytes[max]! & 0xc0) === 0x80) max--;
  return bytes.toString("utf8", 0, max);
}

/**
 * Claims `name` in `dir`, or "name (1).ext", "name (2).ext", … if taken, by
 * creating it exclusively (O_EXCL), so two downloads (even from two
 * termiums) can never pick the same file. The stem is shortened if the
 * result would be too long for a file name. Returns the claimed path.
 */
export function freeName(dir: string, name: string): string {
  // (An "extension" that would leave no room for a stem isn't one.)
  const ext = Buffer.byteLength(extname(name)) > MAX_NAME_BYTES / 2 ? "" : extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 0; ; i++) {
    const tail = (i === 0 ? "" : ` (${i})`) + ext;
    const candidate = join(dir, cutBytes(stem, MAX_NAME_BYTES - Buffer.byteLength(tail)) + tail);
    try {
      closeSync(openSync(candidate, "wx"));
      return candidate;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

/**
 * Whether a screencast frame (base64 PNG) has the shape of a viewport of
 * `css` size (frames are that viewport scaled to fit the screencast, each
 * side rounded). Not a PNG: no opinion.
 */
export function frameFits(base64Png: string, css: { w: number; h: number }): boolean {
  const head = Buffer.from(base64Png.slice(0, 44), "base64");
  if (head.length < 24 || head.readUInt32BE(12) !== 0x49484452) return true; // "IHDR"
  const w = head.readUInt32BE(16);
  const h = head.readUInt32BE(20);
  if (!w || !h || !css.w || !css.h) return true;
  // Each side is rounded once scaled, so the other, derived from it, can be
  // off by its ratio to that side, plus a couple of pixels.
  return Math.abs(h - (w * css.h) / css.w) <= 2 + css.h / css.w && Math.abs(w - (h * css.w) / css.h) <= 2 + css.w / css.h;
}

function sameSize<T extends { w: number; h: number; dsf?: number }>(a: T | null, b: T | null): boolean {
  return !!a && !!b && a.w === b.w && a.h === b.h && a.dsf === b.dsf;
}

/** The same address, however it's written. */
const sameUrl = (a: string, b: string) => a === b || (URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href);

/** termium's placeholder for a blank page, or a blank page. */
const isBlankUrl = (url: string) => !url || url.includes(MARKER) || url === "about:blank";

function pageTitle(page: Page): string {
  const blank = (s: string) => !s || s.includes(MARKER) || s === "about:blank";
  if (!blank(page.title)) return page.title;
  return blank(page.url) ? "New Tab" : page.url.replace(/^https?:\/\//, "");
}

/**
 * The ← / → history dropdown's rows: the entries before (dir -1) or after
 * (dir 1) the current one, nearest first, each with a title and host.
 */
export function historyRows(entries: HistoryEntry[], current: number, dir: -1 | 1): { id: number; url: string; title: string; host: string }[] {
  const blank = (s: string) => !s || s.includes(MARKER) || s === "about:blank";
  const rows: { id: number; url: string; title: string; host: string }[] = [];
  for (let i = current + dir; i >= 0 && i < entries.length; i += dir) {
    const e = entries[i]!;
    const title = !blank(e.title) ? e.title : blank(e.url) ? "New Tab" : e.url.replace(/^https?:\/\//, "");
    rows.push({ id: e.id, url: e.url, title, host: blank(e.url) ? "" : hostOf(e.url) });
  }
  return rows;
}

/** The path of a file:// address, else "". */
function filePath(url: string): string {
  try {
    return fileURLToPath(url);
  } catch {
    return "";
  }
}

/** One page whatever part of it is shown: its address without the #fragment (kept if it looks like a route: "#/inbox", "#inbox/1", "#!inbox"). */
function pageKey(url: string): string {
  return url.replace(/#(?!!)[^/]*$/, "");
}

function displayUrl(page: Page): string {
  if (page.url.includes(MARKER) || page.url === "about:blank") return "";
  return page.url;
}

export { DEFAULT_SEARCH };

/**
 * The rows of a key reference `w` columns wide: "  key  description". If a
 * description doesn't fit, keys and descriptions wrap, with the key column
 * as wide as leaves the fewest cut (then breaks no word, then takes the
 * fewest rows). `rows` is how many there are: with too few to wrap
 * everything, the descriptions left over stay on one row, cut where drawn,
 * so that no key is pushed out.
 */
export function helpLines(entries: [string, string][], w: number, rows: number): { keyW: number; lines: [string, string][] } {
  const widest = (texts: string[]) => Math.max(...texts.map(width));
  const words = (texts: string[]) => texts.flatMap((t) => t.split(" "));
  // (A heading, with no description, has the whole row.)
  const keys = entries.filter(([, d]) => d).map(([k]) => k);
  const descs = entries.map(([, d]) => d);
  const keyW = widest(entries.map(([k]) => k));
  let best = { keyW, lines: entries };
  if (keyW + widest(descs) + 4 <= w) return best;
  let fewest = [Infinity, 0, 0];
  for (let k = Math.min(keyW, w - 5); k >= widest(words(keys)); k--) {
    const wrapped = entries.map(([key, desc]): [string, string][] => {
      if (!desc) return [[key, ""]];
      const left = wrapWords(key, k);
      const right = wrapWords(desc, w - 4 - k);
      return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => [left[i] ?? "", right[i] ?? ""]);
    });
    // Spare rows go to the keys that wrap (a key is never cut), then to the descriptions that need the fewest.
    let spare = rows - entries.length;
    const whole = new Set<number>();
    const keyWraps = (i: number) => !!entries[i]![1] && width(entries[i]![0]) > k;
    const order = [...entries.keys()].sort((a, b) => Number(keyWraps(b)) - Number(keyWraps(a)) || wrapped[a]!.length - wrapped[b]!.length);
    for (const i of order) {
      const extra = wrapped[i]!.length - 1;
      if (extra && extra > spare) continue;
      spare -= extra;
      whole.add(i);
    }
    if (order.some((i) => keyWraps(i) && !whole.has(i))) continue;
    const lines = wrapped.flatMap((l, i) => (whole.has(i) ? l : [entries[i]!]));
    const score = [entries.length - whole.size, w - 4 - k < widest(words(descs)) ? 1 : 0, lines.length];
    const differs = score.findIndex((n, i) => n !== fewest[i]);
    if (differs >= 0 && score[differs]! < fewest[differs]!) {
      fewest = score;
      best = { keyW: k, lines };
    }
  }
  return best;
}

/** Words of `text` in lines of at most `w` columns (a longer word is cut). */
export function wrapWords(text: string, w: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (width(rest) > w) {
      if (line) {
        out.push(line);
        line = "";
      }
      out.push(rest.slice(0, w));
      rest = rest.slice(w);
    }
    if (!rest) continue;
    if (!line) line = rest;
    else if (width(line) + 1 + width(rest) <= w) line += " " + rest;
    else {
      out.push(line);
      line = rest;
    }
  }
  if (line) out.push(line);
  return out;
}
