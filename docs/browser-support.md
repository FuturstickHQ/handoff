# Browser support and limitations

FOSI Drop uses standard browser APIs: WebRTC DataChannels, IndexedDB,
`crypto.subtle`, `navigator.clipboard`, and optionally the File System Access
API, Wake Lock, and `getUserMedia` (for QR scanning). Capabilities are
feature-detected at runtime and the UI adapts instead of assuming a specific
browser.

## Minimum requirements

- A browser with **WebRTC DataChannel support** (`RTCPeerConnection`,
  `createDataChannel`, ordered reliable channels). All current major browsers
  qualify; the app cannot transfer files without it.
- **IndexedDB** is strongly recommended. Without it the receiver falls back to
  in-memory storage for the current page, so a reload loses received chunks
  and large files are limited by available memory.
- **JavaScript enabled**, and WebAssembly is used for SHA-256 hashing via
  `@noble/hashes` (bundled).
- A **secure context** (HTTPS or `localhost`) is required for camera-based QR
  scanning, Wake Lock, and clipboard convenience. WebRTC itself works on plain
  HTTP in many browsers, but self-hosted deployments should always use HTTPS.

## Feature matrix (typical current versions)

| Capability                             | Chromium desktop (Chrome, Edge, Brave, Opera) | Firefox desktop            | Safari (macOS)              | Mobile browsers                                             |
| -------------------------------------- | --------------------------------------------- | -------------------------- | --------------------------- | ----------------------------------------------------------- |
| Pairing (QR link, manual code)         | Yes                                           | Yes                        | Yes                         | Yes                                                         |
| QR scanning with camera                | Yes                                           | Yes                        | Yes                         | Yes (rear camera; must be HTTPS, permission required)       |
| Direct WebRTC transfer                 | Yes                                           | Yes                        | Yes                         | Yes                                                         |
| TURN relay when direct fails           | Yes                                           | Yes                        | Yes                         | Yes                                                         |
| SHA-256 verification                    | Yes                                           | Yes                        | Yes                         | Yes                                                         |
| Save to chosen file (streaming)         | Yes (`showSaveFilePicker`)                    | No                         | No                          | Varies; feature-detected (often unavailable → fallback)     |
| “Save all to folder…” (streaming)       | Yes (`showDirectoryPicker`)                   | No                         | No                          | Varies; feature-detected (usually unavailable → fallback)   |
| Blob download fallback                  | Yes                                           | Yes                        | Yes                         | Yes (saved to Downloads / Files)                            |
| Multi-file fallback download            | Staggered; may prompt for permission          | Staggered; may prompt      | May open tabs or prompt     | Often blocked or collects in Files; save files individually |
| IndexedDB resume (receiver reload)      | Yes                                           | Yes                        | Yes                         | Yes (subject to storage eviction)                           |
| Wake Lock during transfers              | Yes (secure context)                          | No (ignored gracefully)    | Yes (16.4+)                 | Yes where supported                                         |
| Screen/theme preferences, reduced motion| Yes                                           | Yes                        | Yes                         | Yes                                                         |

“Yes” means the app uses the feature when the browser exposes it; the code
checks for the function before showing a picker-based action, so a browser
that lacks it simply sees the download fallback.

On iOS and iPadOS every browser (including Chrome, Firefox, Edge) uses
WebKit, so their behavior matches Safari rather than desktop Chromium.

## Saving files

FOSI Drop never starts a download automatically; every save is a user action.

1. **File System Access API available** (most Chromium desktop browsers):
   - Per file: **Download** opens a save dialog and streams verified chunks
     from IndexedDB into the chosen file. The file is never assembled fully
     in memory.
   - **Save all to folder…** asks for a folder once and streams every file
     into it, deduplicating names (`report (1).pdf`).
2. **Fallback** (Firefox, Safari, many mobile browsers, or when the pickers
   are unavailable):
   - Per file: the verified file is reconstructed as a `Blob` and downloaded via
     an anchor click.
   - **Download all (N)** triggers downloads one at a time, staggered by 250 ms.
     Browsers may ask for permission to download multiple files, or (on Safari
     and some mobile browsers) open each file in a new tab or collect them in
     the Downloads list. If a burst is blocked, use the per-file **Download**
     button.

Saving uses sanitized **base names** with unique suffixes; the folder
structure of a dropped folder is shown in the UI but is not recreated on disk.
Received files are never opened or executed by FOSI Drop.

## Resume and reload behavior by environment

Resume depends on browser storage surviving a reload:

- **Receiver reload before accepting:** the offer is shown again and must be
  accepted explicitly. Nothing was stored before acceptance.
- **Receiver reload mid-transfer:** chunks and the accepted transfer record
  are in IndexedDB, so the receiver reconnects and resumes from the missing
  ranges after the host re-offers. Automatic resume relies on the sender page
  staying open.
- **Receiver reload after completion:** completed files are not re-displayed
  by the fresh page. Save files before reloading or closing the tab.
- **Sender reload:** not resumable in any browser. Web pages cannot persist
  reusable handles to local files (`File` objects do not survive a reload), so
  the sender must pick the files again. The reloaded sender resets the
  receiver's interrupted, unsaved transfer to avoid mixing stale data.
- **Signaling server restart:** connected peers keep transferring over their
  DataChannel, but signaling cannot resume a page reload until a new session
  is paired.

## Storage and quotas

- Received chunks live in IndexedDB database `fosi-drop`, which counts toward
  the origin's storage quota. Quota errors are surfaced as honest failures;
  the UI never claims completion for unwritten data.
- Private/incognito windows may cap or clear storage aggressively when the tab
  closes. Do not rely on resume across private-window sessions.
- Clearing site data for the FOSI Drop origin deletes partial and completed
  stored transfers.
- Partial transfers older than 72 hours are pruned when the app opens the
  store.
- In fallback download mode, browser memory must hold the whole `Blob` while
  it is created, so very large files (multi-GB) are best saved with a
  Chromium desktop browser using the streaming picker, or on a device with
  enough memory.

## Network limitations

- **Firewalls, symmetric NAT, and carrier-grade NAT** can prevent a direct
  WebRTC path. If the operator has not configured TURN, the transfer fails
  with an explicit error; nothing is silently uploaded elsewhere.
- **UDP-blocked networks** (some corporate/hotel Wi-Fi) need TURN, ideally
  `turns:` over TCP 443.
- **VPNs and proxies** may block or slow UDP; the connection badge reports
  **Relayed via TURN** only when a relay candidate pair is actually selected.
- **Mobile background limits:** switching apps, locking the screen, or heavy
  OS memory pressure may suspend the browser tab and pause the transfer.
  Wakelock is requested while a transfer is active where supported, but it
  cannot prevent OS-level suspension. Keep the FOSI Drop tab in the foreground
  for long transfers.
- **Battery saver / data saver** modes may throttle background networking in
  some browsers.

## Known limitations

- Transfers are 1:1 only; there is no group or folder-link mode.
- Very large or numerous files are bounded by the protocol limits (4 TiB per
  file, 8 TiB total, 500 files) and, in practice, by browser memory, storage
  quota, and disk space.
- Sending is not resumable after a full page reload (browser limitation).
- Directory structure is displayed but files are saved flat with deduplicated
  names.
- Download-all fallback behavior differs by browser and may require allowing
  multiple downloads.
- QR scanning requires camera permission and HTTPS; if the camera is
  unavailable, the link and 6-character code always work.
- The camera is used only locally for QR decoding. Frames are drawn to a
  canvas, decoded with `jsQR`, and never uploaded or stored.

## What is tested in this repository

- **Unit tests (Vitest + jsdom):** protocol schemas, signaling session logic
  (Node), transfer engine (simulated channel including drops/corruption/
  resume), stores, save helpers, file selection helpers, settings, session
  store logic. 84 tests across the workspace.
- **End-to-end tests (Playwright + headless Chromium):** two separate browser
  contexts with real WebRTC, real files, real IndexedDB, and real downloads
  where the File System Access API is disabled to exercise the fallback.
  Covered: manual-code pairing, multi-file transfer with SHA-256 verification
  of downloaded bytes, invalid code, host decline, QR/token link join with
  the host receiving, and receiver reload while an offer is pending.
- **Not covered by automated tests here:** Firefox, Safari/iOS, mobile
  devices, TURN relay paths, Docker images, and picker-based saves. These
  rely on feature detection and standard APIs; manual verification on your
  target browsers is recommended.
