# 08: A native connection under the Host, only if the web path proves to be the limit

**What to build:** Nothing yet. This ticket holds the gate and the place, so the question "can the iPhone connect over Bluetooth, or natively" has one answer to point at. ADR-0001 (the web PWA is the only runtime) stands until the boxes under "What would reopen ADR-0001" are ticked.

**Blocked by:** 05, 07 (their phone runs), and the three no-code experiments of `docs/research/README.md`

**Status:** needs-info

## What is known (architecture review of 2026-12-19, research of 2026-11-11 re-checked that month)

- A web page on an iPhone cannot use Bluetooth at all: iOS Safari has no Web Bluetooth and no plan for it. On Android a page can only be a Bluetooth central, so two pages cannot connect to each other (`docs/research/web-platform-local-connectivity.md` §3).
- Bluetooth cannot carry the game in a native app either: the Host needs about 800 kbit/s for five Peers, Apple's best single Bluetooth LE link is 670 kbit/s (`docs/research/native-nearby-connectivity.md` §4). Its use would be discovery or hand-over at most.
- Wi-Fi Aware between an iPhone and an Android phone still fails its data path in public reports.
- The one native path with a possible gain is a Host-only shell whose WebRTC is not WebKit's: it might offer the hotspot-side address that Safari never offers (`docs/research/infrastructure-independence-and-pocket-device.md` §2.2: read from source, not tried). Peers would keep scanning a QR code and install nothing.

## Where it would go

- The Transport port is mechanism only since the review (`packages/core/src/transport.ts`: `can`, `use`, `renew`, `facts`); every recovery decision is the Session's (`packages/core/src/recovery.ts`). A native-backed connection is therefore one more thing an adapter does, not a new policy.
- In the Trystero adapter the seam is the connection class handed to Trystero's `rtcPolyfill` (`packages/core/src/trystero-transport.ts`: `recording(...)` and `withholdingOwn(...)` wrap a base `RTCPeerConnection`). A native class would be that base, given through one new option; what it cannot do it says in `can`, and what it cannot tell `facts` reports as `unknown`.
- One adapter exists for that seam today (the browser's `RTCPeerConnection`): it stays a hypothetical seam until a second is built. Nothing was added for it.

## What would reopen ADR-0001

- [ ] Ticket 07's phone run: on an iPhone Personal Hotspot with the hotspot phone as Host, withholding does not make a Peer's second or third attempt live
- [ ] "Everyone off the hotspot, on their own mobile data" and "an Android phone's hotspot" (research README, experiments 1 and 2) do not give a table that plays
- [ ] The research's two-day throwaway test shows a native WebRTC stack gathers the hotspot-side address on an iPhone that is the hotspot

If any of the first two gives a table that plays, the answer for players is the guide's advice, and this ticket closes as `wontfix`.

## Comments
