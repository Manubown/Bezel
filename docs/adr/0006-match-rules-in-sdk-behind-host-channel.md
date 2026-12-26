---
status: accepted
---

# The rules of a Match on a Session live in the SDK, behind a structural channel

Starting a Match on a Device, riding out a reconnect, routing frames to the Host alone and pausing while a Match Device is lost or asleep are platform rules: not a Game's, and not app wording. They used to exist three times: untested in the app's composition root, copied by hand in the SDK's e2e harness, and again in `createTestMatch`. They now exist once, in `@mgc/sdk/platform` (`openMatchRun`), which takes a `HostChannel`: the few members of a Session a Match needs (roster, shared clock, `send`, `onMessage`, status). `@mgc/core`'s `Session` satisfies it structurally, so the SDK still imports nothing from core and still never sees a `Transport` or a `PeerId` (ADR-0004 stands). The app keeps the Lobby and the words players read (`apps/pwa/src/play.ts`).

## Considered options

- One module in the app, the SDK harness keeping its own wiring: the smallest change, but the SDK's e2e tests and every Game's test would go on exercising a copy of what phones run.
- A package of its own between core and the SDK: one more package for one module, and a dependency cycle for the SDK's tests.

## Consequences

- The `match` channel name, the rejoin grace and the pause policy are the SDK's; the app cannot vary them without an option added there.
- `HostChannel` has to follow `Session`: a new status or roster `link` value fails the typecheck at the call that passes the Session, which is the moment to decide what a Match does about it.
- "The SDK never sees a transport" now reads: it never sees a `Transport`; it sees a channel to the Host.
