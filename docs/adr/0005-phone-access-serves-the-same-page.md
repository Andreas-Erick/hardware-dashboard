# ADR-0005: Phone access serves the same page over HTTP

Status: Accepted · Date: 2026-12-07

## Context

People want the dashboard on their phone. Everything the app knows comes
from Windows tools on the PC, so a phone app can't read it by itself.
Phones also let apps, and web pages even less, see very little about
their own hardware.

## Options considered

- **A native or Capacitor app per platform.** Store accounts, a Mac for
  iOS builds, a second UI to keep in step, and it would still need the PC
  to send the data.
- **A separate mobile web UI.** One more set of pages that drifts from the
  desktop ones.
- **Serve `renderer/` itself over HTTP and build `window.hw` from HTTP on
  the phone.**

## Decision

`src/phone-access.js` is a small `http` server in the main process. It
serves only the page's files, and exposes the same methods as the window
(ADR-0001) as `POST /api/<name>`, answering in the same envelope. Push
events go to one Server-Sent Events stream. `renderer/hw-remote.js` loads
first on the page. In Electron `window.hw` already exists and it does
nothing. In a phone browser it builds `window.hw` as a Proxy, so no method
name is written there either. A phone layout in `styles.css`
(`max-width: 760px`) turns the sidebar into a bottom tab bar.

The server is off until the user turns it on. Every API request needs a
128-bit pairing key from the QR code, and 20 wrong keys from one address
block it for a minute. The phone may not call `pickFolder`,
`relaunchAdmin` or the phone settings: those would wait on a dialog or
prompt at the PC. Disk scan events carry their root, so a scan started on
either side shows on both.

## Consequences

- One UI. A new feature appears on the phone with no extra work.
- Plain HTTP on the home network: a self-signed certificate would show
  frightening warnings on every phone. As a result there is no service
  worker, and the phone keeps the key in the URL fragment (which is never
  sent to the server), so "Add to Home Screen" keeps working.
- Anyone on the network who gets the key can do what the window can.
  The user turns this on knowingly, and the trash guard and confirmations
  still apply.
- `qrcode` is a new dependency, used only in the main process.
