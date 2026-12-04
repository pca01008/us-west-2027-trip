# Project Review and Improvement Plan — 2026-12-04

> **Baseline reconciliation & resolution (2026-12-04):** The initial audit snapshot ran against stale local `main` (`2e82ee9`, October 27), 35 commits behind `origin/main` (`1493c22`). Before implementation, all 13 findings were re-checked on `origin/main` (`1493c22`): **F3**, runtime map URL parsing (**F4**), and the read-only photo viewer scroll/focus lock (**U3**) were already fixed upstream (`01a29af`, `05c3ff5`, `73ec54d`). Remaining items were implemented in stages on `project_review_deployment` (see status table at the end).

Scope: fresh static and architectural audit of the travel planner workspace (`src/`, styles, PWA, SQL, scripts, tests, and docs) following the October 27 validation follow-up. Per [AGENTS.md](../../AGENTS.md), all recommendations stay proportional to the two-traveler scope, preserve `schemaVersion 6` (KRW/USD) for the active trip, and avoid speculative framework or multi-tenant rewrites.

## Summary

Generated outputs (`index.html`, 419,553 bytes; `trip-config.js`, 13,432 bytes) match `src/` byte-for-byte, and active documentation links are intact. The architecture, revision-locked RPC, and draft recovery model are solid. However, **five concrete functional/accessibility defects, four UX/touch improvements, and four maintainability/operational cleanups** were identified across state transitions, modal stacking/focus, dead legacy controls, and trip-reuse checks.

| ID | Priority | Category | Summary |
|---|---|---|---|
| F1 | P1 | Defect | `applyState()` partially preserves unsubmitted ledger input (amounts survive while name/date/category reset; discard retains stale amounts) |
| F2 | P2 | Defect | `#authDialog` (`z-index: 1000`) stacks behind open settings/editor dialogs (`1100`–`1400`) on session expiry |
| F3 | P2 | Defect | Clicking inside a dialog card then pressing `Shift+Tab` escapes the focus trap; background lacks `inert` |
| F4 | P2 | Defect | Map URL check accepts bare/malformed `https://` strings; all-failed photo attach sets status to `사진 0개 저장 대기` |
| F5 | P2 | Defect | `sanitizeMarkup()` omits `.schedule-map-delete`; `readVersionMetadata()` omits the `id desc` tie-breaker used by SQL |
| U1 | P2 | UX | `Enter` key submission is missing in ledger add/edit, category, map, photo-metadata, and version-note inputs |
| U2 | P2 | UX | Version list renders separate `비교` and `복원` buttons wired to the same `compareVersion()` handler; conflict switch leaves version dialogs open |
| U3 | P3 | UI / Touch | `#photoViewerClose` is `38×38px` (<44px), backdrop click does not close the viewer, and read-only export viewer lacks scroll/focus lock |
| U4 | P3 | UI | Schedule `editing` mode exposes `#exchangeRate` as a bordered input box on the ledger tab even though it is permanently disabled |
| M1 | P2 | Hygiene | Unused `BASELINE_MAIN_HTML`, hidden inline PREP/category DOM builders, empty `bind*` exports, and obsolete `scripts/consolidate-styles.mjs` remain |
| M2 | P2 | Reuse / PWA | `sw.js` hardcodes US West accommodation assets without a `check-project.mjs` guard or `OPERATIONS.md#new-trip` step |
| M3 | P3 | Docs / Ops | `README.md` mixes 27 active and paused/historical rows; `docs/` root retains five completed/paused plans; `VALIDATION_TODO.md` device/Linux checks remain open |
| M4 | P3 | Optional perf | Full 2.06 MB `PretendardVariable` inflates cold load and Base64 HTML exports (~3.2 MB baseline); `mobile-web-app-capable` meta is missing |

Totals: **P1: 1 · P2: 8 · P3: 4** (no P0 data-loss or authorization bypass found).

---

## 1. Functionality and state integrity

### F1 — P1: Partial preservation and ghost retention of unsubmitted ledger input

- **Location:** [document.js](../../src/app/document.js) (`applyState`, lines 169–188; `applyStatePreservingInputs`, lines 189–200), [editing.js](../../src/app/editing.js) (`beginEditing`, line 108; `discardDraft`, line 30; `handleExternalSignOut`, line 20), [ledger.js](../../src/app/ledger.js) (`expenseInput`, lines 11–24).
- **Issue:** `applyState()` only snapshots `.add-expense input, .add-expense select` when `entryPending()` (`expenseAddPending`) is true, yet unconditionally calls `drawExpenseInput()` afterward. Because `restoreLedgerState()` does not reset `expenseInput`:
  1. Entering an unadded expense (`#expenseName`, `#expenseDate`, `#expenseCategory`, `#expenseKrw`), switching to itinerary, and clicking **Start editing** (`beginEditing()`), **Undo/Redo** (`moveHistory()`), or **Close preview** (`closePreview()`) wipes the description, date, and category while leaving the KRW/USD numbers populated. This breaks the navigation preservation behavior described in [USER_GUIDE.md](../USER_GUIDE.md).
  2. Conversely, clicking **Reset** / **Discard changes** (`discardDraft()`) clears `#expenseName` in the DOM while leaving stale numbers in `expenseInput` and re-rendering them into `#expenseKrw`/`#expenseUsd`.
- **Recommendation:** Use `applyStatePreservingInputs()` when `beginEditing()` refreshes the baseline from the server; either preserve all `.add-expense` fields consistently across non-destructive `applyState()` transitions or explicitly clear `expenseInput` (`emptyExpenseInput()`) on intentional discard/sign-out resets.

### F2 — P2: `#authDialog` stacks behind open dialogs when re-authentication is triggered

- **Location:** [timeline.css](../../src/styles/timeline.css) (line 14: `.auth-dialog { z-index: 1000 }`), [session.css](../../src/styles/session.css) (line 3: `.version-dialog` `1100`, `.notice-dialog` `1200`), [ledger.css](../../src/styles/ledger.css) (line 14: `#ledgerSettingsDialog` `1200`, `#categoryDialog,#expenseDialog,#mapDialog` `1300`, `#noticeDialog` `1400`).
- **Issue:** `#authDialog` has the lowest modal `z-index` (`1000`). If an editor opens `#ledgerSettingsDialog` (`1200`) or `#expenseDialog` (`1300`) and the underlying Supabase session token becomes invalid before the 30-minute local activity timestamp expires (for example, after device sleep or token revocation), actions routed through `requireEditor()` (`#ledgerSettingsClose`, `#settingsAddCategory`, `saveExpenseChanges`) open `#authDialog` behind the visible dialog while `openDialogStack` traps keyboard focus inside the occluded `#authDialog`.
- **Recommendation:** Raise `.auth-dialog` to `z-index: 1450` (at or above `#noticeDialog`) in [theme.css](../../src/styles/theme.css) or [refinement.css](../../src/styles/refinement.css).

### F3 — P2: Modal focus trap can be escaped from the dialog container, and background lacks `inert`

- **Location:** [dialogs.js](../../src/app/dialogs.js) (`initializeDialogAccessibility`, lines 35–41), [index.html](../../src/index.html) (lines 25–39).
- **Issue:** `keyHandler` wraps `Tab`/`Shift+Tab` only when `document.activeElement === first` or `document.activeElement === last`. Because every `[role="dialog"]` receives `tabIndex = -1`, clicking a dialog's heading or card padding moves `document.activeElement` to the `<section role="dialog">` element itself. Pressing `Shift+Tab` from that state bypasses `first`, moving focus out into background `.editor-bar` or `.bottom-nav` controls; subsequent `Tab` presses remain outside the modal. In addition, non-modal siblings (`header`, `.tabs`, `.bottom-nav`, `.editor-bar`, `main`, `#timetableView`) are not marked `inert` while a modal is open, allowing mobile screen-reader touch/swipe navigation to reach background elements.
- **Recommendation:** In `keyHandler`, when `!dialog.contains(document.activeElement) || document.activeElement === dialog`, call `event.preventDefault()` and focus `event.shiftKey ? last : first`. Toggle `inert` on background shell elements whenever `openDialogStack.length > 0`.

### F4 — P2: Weak map URL validation and misleading zero-photo attachment status

- **Location:** [photos.js](../../src/app/photos.js) (`attachPhotos`, lines 33–47; `saveMap`, line 52).
- **Issue:**
  1. `#mapDialog` uses a plain `<div>` rather than `<form>`, and `saveMap()` checks only `/^https:\/\//i.test(url)`. Inputs such as bare `https://`, `https:///`, or URLs containing spaces pass validation and render broken links.
  2. In `attachPhotos()`, if every selected file fails validation/decoding (`attached === 0`, `cancelled === false`), the `finally` block still sets `#status` to `'사진 0개 저장 대기'`, leaving a misleading pending-save status even on a clean document.
- **Recommendation:** Parse map URLs with `new URL(url)` and require `parsed.protocol === 'https:' && Boolean(parsed.hostname)` (and mirror this in `check-project.mjs` / `src/app/config.js`). In `attachPhotos()`, when `attached === 0 && !cancelled`, restore the current dirty/mode status via `updateDirtyState()` instead of reporting zero staged photos.

### F5 — P2: Transient selector drift in `sanitizeMarkup()` and missing `id desc` tie-breaker in version reads

- **Location:** [document.js](../../src/app/document.js) (`sanitizeMarkup`, line 40; `captureState`, line 158), [exports.js](../../src/app/exports.js) (`stripTransient`, line 2), [trip-repository.js](../../src/app/trip-repository.js) (`readVersionMetadata`, lines 25–28), [supabase_setup.sql](../../supabase_setup.sql) (lines 118, 216).
- **Issue:**
  1. Transient editor selectors are duplicated across three files. `captureState()` and `stripTransient()` remove `.schedule-map-delete`, whereas `sanitizeMarkup()` omits it; non-imported snapshots normalized through `sanitizeMarkup(markup, false)` would retain `.schedule-map-delete` if present.
  2. Server indexing and 50-version retention order by `(created_at desc, id desc)`, but `readVersionMetadata()` orders only by `created_at desc`, leaving equal-timestamp versions without a deterministic tie-breaker.
- **Recommendation:** Share one transient-control selector constant across `document.js` and `exports.js`, and append `.order('id', { ascending: false })` in `readVersionMetadata()`.

---

## 2. UI, UX, and accessibility

### U1 — P2: Missing `Enter` key submission across primary inputs and dialogs

- **Location:** [dialogs.html](../../src/html/dialogs.html), [ledger-template.html](../../src/html/ledger-template.html), [ledger.js](../../src/app/ledger.js), [photos.js](../../src/app/photos.js), [dialogs.js](../../src/app/dialogs.js).
- **Issue:** `#authForm`, `#scheduleTimeDialog`, and `#settingsExchangeRate` handle `Enter`, but `#noticeInput` (save version note), `.add-expense input` (`#expenseName`, `#expenseKrw`, `#expenseUsd`), `#expenseDialog`, `#categoryDialog`, `#mapDialog`, and `#photoEditDialog` ignore `Enter`. Desktop pre-trip planning and batch expense entry ([PRODUCT.md](../../PRODUCT.md)) require pointer clicks or extra `Tab` presses for every item.
- **Recommendation:** Handle non-composing `Enter` (`!event.isComposing && event.key === 'Enter'`) on single-line text/URL/date inputs in those forms to trigger their primary action (`#addExpense`, `#expenseEditSave`, `#categorySave`, `#mapSave`, `#photoEditSave`, and the primary button in `#noticeDialog` when `#noticeField` is visible).

### U2 — P2: Duplicate `비교` / `복원` buttons in version list and unclosed dialogs after conflict switch

- **Location:** [versions.js](../../src/app/versions.js) (`restoreSelectedVersion`, lines 57–65; `openVersions`, line 73), [editing.js](../../src/app/editing.js) (`resolveSaveConflict`, lines 48–51).
- **Issue:**
  1. Each version row renders three buttons (`비교`, `미리보기`, `복원`), yet both `buttons[0]` (`비교`) and `buttons[2]` (`복원`) call `compareVersion(version)`. Presenting two differently styled buttons that perform the exact same action adds visual noise and contradicts the concise-UI rule in [AGENTS.md](../../AGENTS.md).
  2. If `restoreSelectedVersion()` encounters a revision conflict and the user selects `최신본으로 전환` (`remote`), `persistState()` returns `false` after applying the remote state, leaving `#versionCompareDialog`, `#versionDialog`, and stale `selectedVersion` open over the updated document.
- **Recommendation:** Either combine the row actions into `미리보기` and `비교·복원` (updating [check-versions-browser.mjs](../../scripts/check-versions-browser.mjs) if changed) or have `복원` open a direct confirmation when differences were already reviewed; close version dialogs when conflict resolution switches to `remote`.

### U3 — P3: Photo viewer close target (<44px), backdrop dismissal, and read-only viewer polish

- **Location:** [features.css](../../src/styles/features.css) (line 12: `.photo-viewer button { width: 38px; height: 38px }`), [photos.js](../../src/app/photos.js) (line 63), [exports.js](../../src/app/exports.js) (`appendReadonlyRuntime`, lines 74–91).
- **Issue:** `#photoViewerClose` remains `38×38px` on mobile (below the project's `44×44px` touch target standard), and tapping the dark backdrop outside `#photoViewerImage` does not close the viewer. In exported read-only HTML (`readonlyRuntime`), opening `#photoViewer` neither locks background scroll (`modal-open`) nor traps `Tab` on `#photoViewerClose`.
- **Recommendation:** Enlarge `#photoViewerClose` to at least `44×44px`, close `#photoViewer` when clicking the backdrop (`event.target === viewer`), and toggle `modal-open` + `Tab` retention in `readonlyRuntime`.

### U4 — P3: Disabled `#exchangeRate` looks editable on the ledger tab during schedule editing

- **Location:** [ledger-template.html](../../src/html/ledger-template.html) (line 17), [editing.js](../../src/app/editing.js) (line 125), [features.css](../../src/styles/features.css) (line 16), [theme.css](../../src/styles/theme.css) (line 67).
- **Issue:** `setEditable()` permanently sets `$('#exchangeRate').disabled = true` because rate editing moved to `#ledgerSettingsDialog`. However, CSS hides the input chrome only under `.viewing .exchange-rate input`. Entering schedule `editing` mode and switching to the ledger tab removes `.viewing`, giving `#exchangeRate` an input border and paper background even though it cannot be edited.
- **Recommendation:** Apply the borderless/transparent presentation unconditionally to `.exchange-rate input` (while keeping the element ID if needed for import/test compatibility).

---

## 3. Code hygiene, trip reuse, and documentation

### M1 — P2: Remove dead legacy DOM builders, unused runtime constants, and obsolete script

- **Location:**
  - [runtime.js](../../src/app/runtime.js) (lines 65–66): `BASELINE_MAIN_HTML` (serializes and retains full initial `<main>` HTML at startup) and `PUBLISHED_MIGRATION_SELECTORS` have zero runtime readers.
  - [checklist.js](../../src/app/checklist.js) (lines 195–207, 219–221, 229–232), [index.html](../../src/index.html) (line 33: `#addCheckBtn`), [navigation.js](../../src/app/navigation.js) (line 29), [theme.css](../../src/styles/theme.css) (line 117): PREP editing moved to `#checklistDialog`, and `#addCheckBtn`, `.check-actions`, and `.check-delete` are permanently hidden, yet `decorateChecklist()` still builds three buttons + two SVGs per checklist item on every render and strips them on every capture.
  - [ledger-template.html](../../src/html/ledger-template.html) (lines 25–28) & [ledger.js](../../src/app/ledger.js) (lines 63, 153): `.moneyday .category-manager` is permanently `display: none` (`ledger.css` line 14), yet `renderLedger()` still populates `#categoryManagerList` on every render, and `ledger.js` retains an unreachable `change` listener for `#exchangeRate`.
  - [timetable.js](../../src/app/timetable.js) (line 150: `bindTimetableControls`) & [trip-clock.js](../../src/app/trip-clock.js) (line 63: `bindClocksControls`): empty exported functions destructured in `startup.js` and never called.
  - [consolidate-styles.mjs](../../scripts/consolidate-styles.mjs): one-time 7-layer script explicitly marked "do not run" in [OPERATIONS.md](../OPERATIONS.md) (running it against current 10-layer `index.html` is either a no-op or destructive).
- **Recommendation:** Delete `BASELINE_MAIN_HTML`, `PUBLISHED_MIGRATION_SELECTORS`, empty `bind*` exports, unreachable `#exchangeRate` change handling, hidden inline PREP/category DOM generation, and `scripts/consolidate-styles.mjs` while keeping `IMPORT_ALLOWED_MONEY_IDS` and updating structural regex assertions in `tests/project.test.mjs` if affected.

### M2 — P2: Guard `sw.js` precache paths for new-trip reuse

- **Location:** [sw.js](../../sw.js) (lines 8–14: `SHELL_PATHS`), [check-project.mjs](../../scripts/check-project.mjs) (lines 80–86), [OPERATIONS.md](../OPERATIONS.md#new-trip) (lines 58–68).
- **Issue:** `sw.js` hardcodes four US West accommodation WebP paths (`./assets/airbnb.webp`, `./assets/map-*.webp`). When reusing the repository for another trip via `trip-config.template.js`, removing or replacing those files without editing `sw.js` causes `cache.addAll()` to fail on 404 and aborts service-worker installation, yet neither `OPERATIONS.md#new-trip` nor `check-project.mjs` checks `sw.js` asset alignment.
- **Recommendation:** Extend `scripts/check-project.mjs` to assert that every local path in `sw.js` `SHELL_PATHS` exists on disk and every local `assets/*` photo referenced in `trip-config.js` is listed in `SHELL_PATHS`; add `sw.js` `SHELL_PATHS` + `VERSION` to the [new-trip checklist](../OPERATIONS.md#new-trip).

### M3 — P3: Streamline documentation index and finish remaining pre-trip validation items

- **Location:** [README.md](../../README.md) (lines 9–36), `docs/*_PLAN.md`, [VALIDATION_TODO.md](../VALIDATION_TODO.md).
- **Issue:**
  1. `README.md` lists 27 documentation rows on the landing page, interleaving the four active guides with paused Daylight artifacts, unselected palette comparisons, and completed October plans. Likewise, `docs/` root holds five completed or paused plan files (`MODULARIZATION_PLAN.md`, `MODULARIZATION_REVIEW_PLAN.md`, `LEDGER_DUAL_CURRENCY_PLAN.md`, `LEGACY_UI_REFINEMENT_PLAN.md`, `DAYLIGHT_IMPLEMENTATION_PLAN.md`, ~87 KB total) alongside active manuals, increasing maintenance and context overhead.
  2. Open items in `VALIDATION_TODO.md` remain relevant before departure: clean Ubuntu 24.04 local verification (`bash scripts/check-linux.sh`), GitHub branch protection verification on `main`, and **physical-phone testing on the two travelers' actual iOS/Android devices** (Korean IME, numeric keypad, photo picker, installed PWA offline launch, and Samsung Internet dark-mode behavior).
- **Recommendation:** Keep active guides and current TODOs in the primary `README.md` table, group historical/Daylight records into a compact secondary or collapsible section (moving completed `*PLAN.md` files to `docs/archive/` only when updating all links/tests together), and execute the physical-phone smoke check before January 2027 departure.

### M4 — P3 (Optional, evidence-led): Font payload in exports and standard PWA meta tag

- **Location:** `assets/PretendardVariable-1.3.9.woff2` (2,057,688 bytes), [exports.js](../../src/app/exports.js) (`embedArtifactFont`, lines 37–54), [src/index.html](../../src/index.html) (line 15).
- **Issue:** Embedding the full 2.06 MB variable font as Base64 makes every offline or print/share HTML export ~3.2 MB before any photos are added. Separately, `src/index.html` includes `<meta name="apple-mobile-web-app-capable" content="yes">` without `<meta name="mobile-web-app-capable" content="yes">`, which triggers a Chromium deprecation warning.
- **Recommendation:** Add `<meta name="mobile-web-app-capable" content="yes">` alongside the Apple tag (rebuilding `index.html`). Keep the single-file font architecture as-is unless cold-load or file-sharing size becomes an issue on the travelers' phones; if needed, swap in a static Korean+Latin subset variable `.woff2` (~350–500 KB) without adding build tooling.

---

## Suggested execution order

1. **Data & modal safety (P1–P2):** Fix **F1** (ledger input preservation/reset), **F2** (`#authDialog` `z-index`), **F3** (dialog focus trap + `inert`), **F4** (map URL & zero-photo status), and **F5** (`sanitizeMarkup` selector + version `id desc` order) with focused unit/browser regression tests.
2. **Everyday usability (P2):** Implement **U1** (`Enter` key actions) and **U2** (version row action clarity + conflict dialog close).
3. **Cleanup & reuse guard (P2–P3):** Apply **M2** (`sw.js` check in `check-project.mjs` + `OPERATIONS.md#new-trip`), **M1** (dead code/DOM removal), **U3/U4**, and **M3/M4**, then complete the physical-phone checklist in [VALIDATION_TODO.md](../VALIDATION_TODO.md) before travel.

---

## Resolution status (2026-12-04, rebased on `origin/main` `1493c22`)

| ID | Status | Commit / Notes |
|---|---|---|
| F1 | Fixed | `b7027a9` — `applyState()` clears the unsubmitted ledger buffer unless `entryPending()` is true; `moveHistory()` uses `applyStatePreservingInputs()`; historical preview stashes and restores unsubmitted entry across preview round-trips. |
| F2 | Fixed | `b7027a9` — Raised `.auth-dialog` to `z-index: 1450` in `src/styles/theme.css` (above `#noticeDialog` and `.photo-viewer`). |
| F3 | Already fixed upstream | `05c3ff5`, `73ec54d` — `src/app/dialogs.js` already implements `!focusable.includes(active)` wrapping, `focusin` guard, and sibling `inert` isolation (restored in `clonePageForExport()`). |
| F4 | Fixed (remainder) | Runtime `isValidHttpsUrl()` already added in `01a29af`. `b7027a9` rejects whitespace, mirrors `isValidHttpsUrl()` in `src/app/config.js` and `scripts/check-project.mjs`, and avoids setting `'사진 0개 저장 대기'` when all photo attachments fail. |
| F5 | Fixed | `b7027a9` — Shared `TRANSIENT_MARKUP_SELECTOR` (including `.schedule-map-delete`) across `sanitizeMarkup()`, `captureState()`, and `stripTransient()`, and added `.order('id', { ascending: false })` to `readVersionMetadata()`. |
| U1 | Fixed | `72c37fa` — Added non-composing `Enter` submission for `.add-expense input`, `#expenseDialog`, `#categoryDialog`, `#mapDialog`, `#photoEditDialog`, and `#noticeInput`. |
| U2 | Fixed | `72c37fa` — Consolidated version row actions to `미리보기` and `비교·복원` (`grid-template-columns: minmax(0,1fr) auto auto`), and closed version dialogs / cleared version selection when save conflict resolution switches to `remote`. |
| U3 | Fixed (remainder) | Read-only export viewer `modal-open`/`inert`/`Tab` lock already existed (`01a29af`). `72c37fa` enlarged `#photoViewerClose` to `44×44px` and added backdrop click dismissal to both live and read-only viewers. |
| U4 | Fixed | `72c37fa` — Applied transparent background/border and `pointer-events: none` unconditionally to `.exchange-rate input` in both viewing and editing modes. |
| M1 | Fixed | `f1059b0` — Removed `BASELINE_MAIN_HTML`, `PUBLISHED_MIGRATION_SELECTORS`, empty `bindTimetableControls`/`bindClocksControls`, hidden inline `#addCheckBtn`/`.check-actions`/`.check-delete` generation, `#categoryManagerList` rendering (retaining empty hidden shell for `IMPORT_ALLOWED_MONEY_IDS`), unreachable `#exchangeRate` change branch, and `scripts/consolidate-styles.mjs`. |
| M2 | Fixed | `f1059b0` — Extended `scripts/check-project.mjs` to validate `sw.js` `SHELL_PATHS` file existence and local `trip-config.js` `assets/*` coverage; documented `sw.js` updates in `docs/OPERATIONS.md#new-trip`. |
| M3 | Partially applied (scoped) | `f1059b0` — Streamlined `README.md` with primary active table + collapsible archive/Daylight section. Moving completed `docs/*_PLAN.md` files deferred by user choice; manual physical-phone/Linux/branch-protection items remain open in [VALIDATION_TODO.md](../VALIDATION_TODO.md). |
| M4 | Partially applied (scoped) | `f1059b0` — Added `<meta name="mobile-web-app-capable" content="yes">` in `src/index.html`. Font subsetting deferred by user choice. |

### Local verification evidence (`f1059b0`, Windows 11, Node 24.22.1 / npm 11.19.1)

- `npm run build` / `npm run build:check`: passed (`index.html` and `trip-config.js` current; schema 6 KRW/USD preserved).
- `npm test`: passed — 215/215 unit tests (`0` failed, `0` skipped, `25.5s`) and `scripts/check-project.mjs` (`11` days, `36` events, `12` checklist items, including `isValidHttpsUrl` and `sw.js` `SHELL_PATHS` checks).
- `npm run test:browser`: passed — all 16 Chromium suites (`diagnostics` 2.8s, `drafts` 186.2s, `storage` 51.3s, `inputs` 78.0s, `imports` 32.7s, `versions` 45.7s, `ledger` 48.9s, `currency` 7.6s, `ledger-compat` 1.6s, `prep` 42.9s, `auth` 15.4s, `photos` 1.1s, `theme` 7.5s, `palette` 20.3s, `navigation` 19.5s, `pwa` 18.4s).
- `git diff --check`: clean.
- Note: Linux parity (Ubuntu 24.04 + PostgreSQL 17 SQL suite + Firefox/WebKit functional suites) is verified via GitHub Actions `Validate`. Physical iOS/Android checks remain tracked in [VALIDATION_TODO.md](../VALIDATION_TODO.md).
