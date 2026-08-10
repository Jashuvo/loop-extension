# Privacy Policy — Mouse Clicker & Tab Reloader

_Last updated: 10 August 2026_

## The short version

The extension collects nothing and sends nothing. Everything it stores stays on
your computer.

## What is stored, and where

Settings — intervals, click targets, keywords, alert preferences and URL rules —
are written to `chrome.storage.local` on your own machine. A list of currently
running jobs is held in `chrome.storage.session` and is discarded when Chrome
closes. None of it leaves the device, and there is no account, server or sync.

## What is not done

No analytics. No telemetry. No tracking. No advertising. No remotely loaded
code — every script that runs ships inside the package. Page contents are read
only to answer the question you asked (does this text appear?) and are never
stored or transmitted.

## The one outbound connection

If — and only if — you enter a webhook URL, a match sends a single POST to that
address containing the matched keyword, the page's host and URL, and a
timestamp. It never includes page contents. Leave the field empty and the
extension makes no network requests of its own.

## Permissions

`debugger` dispatches real mouse input and is attached only while a
click-enabled job runs on the tab you chose. `scripting` and broad host access
let the extension scan and click on the site you point it at. `tabs` reloads and
focuses that tab. `notifications`, `offscreen` and `alarms` cover desktop
alerts, alert sounds, and keeping jobs alive when Chrome suspends the extension.
`storage` holds your settings.

## Contact

jubayedsr@gmail.com
