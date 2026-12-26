# Architecture

How the packages fit together and where a Match's data flows. The code is the source of truth; every section names the file to read next. For the SDK contract in full (ordering, errors, wire frames) read `docs/sdk-design.md`; for the terms, `GLOSSARY.md`; for why, `docs/adr/`.

## 1. The shape

```mermaid
flowchart TB
  site["apps/site (@mgc/site)<br/>Astro, static: home page, privacy, imprint"]
  subgraph pwa["apps/pwa (@mgc/pwa)"]
    main["main.ts · composition<br/>profile → identity → transport → Session → lobby → Play → HUD"]
    profile["profile.ts · Device profile<br/>page.ts · the page's life"]
    lobby[lobby.ts · Layout, roles, seats, Start]
    play["play.ts · this Device's part in Matches"]
    hud["hud.ts · screen.ts<br/>what the phone shows: Host sheet, Peer strip, cards"]
    rec[recorder.ts · session log]
  end
  subgraph packages
    core["@mgc/core<br/>Transport port · recovery · ClockSync · Session"]
    layout["@mgc/layout<br/>templates · Surface"]
    sdk["@mgc/sdk<br/>defineGame · runMatch · Link · wire<br/>Match run (@mgc/sdk/platform)"]
    look["@mgc/look<br/>tokens.css · display face"]
  end
  games["games/*<br/>import @mgc/sdk only"]
  site -->|exports only| pwa
  site --> layout & look
  pwa --> core & layout & look & sdk
  sdk --> layout
  sdk -.->|tests only| core
  games --> sdk
```

Dependency rules. The arrows are the workspace dependencies the `package.json` files declare, and the only ones they allow (the dotted one is a `devDependency`); every Game's test additionally scans its own sources and fails on any specifier but `@mgc/sdk`:

| Package | May import | Never imports |
|---|---|---|
| `@mgc/core` | `trystero` | anything in the repo |
| `@mgc/layout` | – | `core` (ADR-0005: the Layout is pure millimetre math) |
| `@mgc/look` | – (it is `tokens.css`, the display face in `fonts/`, and `groundOf`, `tokensOf`, `contrast` over the tokens) | anything in the repo |
| `@mgc/sdk` | `@mgc/layout` (re-exports `Surface`, `Vec2`, `Rect`); `@mgc/core` in its tests only | `core` at runtime: the SDK never sees a `Transport` or a `PeerId`. The Match run takes a channel to the Host (`HostChannel`) that core's `Session` satisfies structurally (ADR-0006) |
| `games/*` | `@mgc/sdk` | `core`, `layout`, `look`, `apps/pwa` (each Game's "imports nothing but the SDK" test) |
| `apps/pwa` | `@mgc/core`, `@mgc/layout`, `@mgc/look`, `@mgc/sdk` (with `@mgc/sdk/platform`); `games/*` via discovery (`apps/pwa/src/games.ts` globs their sources; not a dependency) | `apps/site` |
| `apps/site` | `@mgc/layout` (`gridColumns` for its drawings), `@mgc/look` (tokens, display face, `groundOf`), `@mgc/pwa` (only what its `exports` name, below) | `@mgc/core`, `@mgc/sdk`, `games/*` directly |

The site (`apps/site`) imports from `@mgc/pwa` only the modules that `apps/pwa/package.json`'s `exports` name (`games`, `gamelist`, `install`, `join`, `sessioncode`, the files in `public/`). Each is pure when loaded: no DOM, no storage, no state, nothing that runs on import, so the site renders them at build time and in its own few scripts. The lobby, the Play, the HUD, the Device profile and `main.ts` hold state or read the browser and are never exported.

## 2. One phone, from page load to a running Game (`apps/pwa/src/main.ts`)

`main.ts` only puts the pieces together, in the order below, and hands them to the HUD; the session log (step 10) is opened before the transport, so that it can wrap it.

1. **Device profile and the page's life.** `browserPhone()` (`profile.ts`) is the port `Phone`: the only reader of `navigator`, `matchMedia`, `screen` and `visualViewport` for what the phone is and can do. It is made before the first `await`, because Chrome offers its install as an event early in the page's life; a test hands a module a whole fake phone instead (`apps/pwa/test/phones.ts`). `watchProfile(phone)` holds the Device profile (`readProfile`: the kind of phone, whether the app is installed, the viewport, `pxPerMm`, and what the browser `can`: keep the screen on, an audio session, an orientation lock) and reads it again on each resize; `settled` resolves once the viewport rests, because Safari applies a site's Page Zoom just after the scripts start, and `pxPerMm` is a heuristic per kind of phone times that zoom. `browserPage()` (`page.ts`) is the page's life as the Session reads it (`PageLife`): asleep while hidden, frozen or in the back/forward cache. On these two stand the install offer (`watchInstall(profile)`, `installer.ts`) and the screen wake lock (`keepAwake(phone, page)`, `wake.ts`: from the first touch on the page, and again each time the page is awake again).
2. **Identity.** `claimDeviceId()` (`identity.ts`) gives the tab a persisted `DeviceId` (a Web Lock per id keeps two tabs of one browser apart); `profile.info(deviceId)` turns the settled profile into the `DeviceInfo` the Session carries; `claimPlayerId(deviceId)` names the Player who sits at it.
3. **Room and flags.** No `?room=` in the URL → this tab is the **Host** with a 4-letter code (kept in `sessionStorage` across reloads). `?room=CODE` → a **Peer**. `?maker` turns on Maker mode (`maker.ts`). A build that carries TURN servers (`VITE_MGC_TURN_SERVERS`, read by `turn.ts`) adds them to the ICE servers as a fallback (ICE prefers the direct pair); `?noturn` leaves them out. `?lane` turns on the lane that does not retransmit, for Games that say `states: 'latest'`; it is off unless the address says so, until a phone run shows a gain. The QR carries `noturn` and `lane` to every Peer, so a Match never mixes paths or lanes.
4. **Transport.** `TrysteroTransport` (`packages/core/src/trystero-transport.ts`; options `appId`, `roomId`, `password`, `rtcConfig`, `turnConfig`, `withholdOwn` (the Host's only), `latestLane`): Trystero matches the phones over public Nostr relays, then opens WebRTC data channels. The port (`packages/core/src/transport.ts`) is mechanism only: `send(channel, data, to?, delivery?)` in a `Delivery` class (`'ordered'`, the default, or `'latest'` for a message a newer one makes worthless, which may be lost or overtaken; one larger than `LATEST_MAX_BYTES` rides the ordered way), what the adapter `can` do, `use(plan)` for what connections made from now on may use (the Relay only; without this Device's own addresses), `renew()` to forget every connection and look again, and `facts(id)` with `onLinkChange` for what carries a connection (a `direct` or `relay` path, the kind of network at each end, the round trip). With `latestLane` a `'latest'` message takes a second data channel per connection that neither orders nor retransmits (`latest-lane.ts`). When to renew, to use the Relay or to withhold addresses is never the transport's decision. The recorder wraps the transport to count what crosses it (`counting`).
5. **Session.** `hostSession()` / `joinSession()` (`packages/core/src/session.ts`), given the transport, the `DeviceInfo` and `{ page, device }` (the page's life and the Device profile's family), return the same `Session` interface for both roles: `roster()`, `send(channel, data, to?, delivery?)`, `onMessage`, `clock.now()`, `onDeviceLost/Back`, `health()`, `onEvent()`. Peers only ever talk to the Host; the Host stamps and relays. A Peer is `searching` → `syncing` → `ready`; the Host is always `ready`. The Session runs its own recovery (`packages/core/src/recovery.ts`: every threshold and the rung table, `ladder`):
   - The 1 Hz clock pings double as the heartbeat: a connection silent for `WEAK_MS` (2.5 s) is `weak` in the roster (`RosterEntry.link`), for `LOST_MS` (5 s) `lost` (the Host drops it, `onDeviceLost`). A Peer judges only its link to the Host; every other entry is the Host's word.
   - A Peer whose Host leaves turns `reconnecting` and waits for a greeting; one whose Host is silent for `LOST_MS`, or that is greeted but not `ready` within `SYNC_TIMEOUT_MS` (4 s), turns `reconnecting` and renews its transport. Either goes `syncing` → `ready` again when a Host greets it. The Host never renews. On a transport that cannot renew (`can.renew` false), a Peer that would renew is `ended` instead: its roster empty, nothing follows.
   - In a build with TURN servers, a Peer whose link to the Host ended without lasting `RELAY_AFTER` (3) times in a row makes its connections through the Relay only (`relay-escalation.ts`), and goes back to every path when the Relay has not answered for 20 s. A Host that saw one connection end without lasting (`WITHHOLD_AFTER`) stops signaling its own addresses to the connections that follow (`own-addresses.ts`). A Device whose connections keep ending without lasting (`DROPS_FOR_ADVICE`, counted by `Dropouts`) is named in the Host's `health().dropping`, which the Host's advice line reads.
   - Asleep is not lost (ADR-0007). A Device whose page falls asleep tells the Host while it still can; its `link` reads `asleep`, it stays present, its silence is not held against it, and it is `lost` only after `ASLEEP_LOST_MS` (2 minutes). Waking, it syncs again on the connection it kept and renews only if that connection died in its sleep; such a renew does not count toward the Relay. A Host whose own page sleeps marks itself `asleep`.
   - `onEvent()` reports all of it for the session log (`SessionEvent`: joins and leaves, the path of each connection, links, clock samples, renews, the Relay, withholding, `ended`).
6. **Clock.** `ClockSync` samples the Host NTP-style, keeps the min-RTT samples, and `SharedClock.now()` is the Host's time on every phone (`packages/core/src/clock.ts`).
7. **Lobby** (`apps/pwa/src/lobby.ts`, `openLobby(session, pxPerMm, playerId, { games, remembered, store })`). The Host's lobby decides, Peers mirror it over the `lobby` channel: which Devices are Tiles vs Controllers, the Tile order, the template (`row` / `column` / `grid` → `buildLayout()` in `@mgc/layout`), the picked Game (`picked`, its Manifest; `templates` and `takesControllers` follow from it), and who plays (seats: at the first and last Tile by default, or one Player per Controller when the Game's manifest says `seats: 'controllers'`; `lineup` is the Players list row by row). It answers with values: `refusal` and `againRefusal` say why Start or Play again would be refused now (a `Refusal`; the sentence players read is `refusalWords` in `words.ts`), and `start()` / `startAgain()` return the Match or undefined and never throw. The Host's **Start** deep-freezes a `MatchInfo` (ids, seed, `tickHz`, Players, Devices, Tiles, bounds, the Game's `states`) that every Device receives verbatim.
8. **Play** (`apps/pwa/src/play.ts`). `openPlay(...)` is this Device's part in Matches as the HUD reads it: `running`, `notice` (reconnecting, paused, or this phone's view stopped, in the words players read), `last` (how the last Match closed, its result), `log` (the Match's faults and log lines), `onChange`, `end()`. It runs on the SDK's Match run (`openMatchRun`, `@mgc/sdk/platform`, §3), which it hands the Session as its channel to the Host and, for each Match the lobby names, an `inProcessLink` to that Game. Each Device runs `runMatch()` (`packages/sdk/src/match.ts`) through it; the Host also runs the Game's `host()`; every Device, the Host included, runs the Game's `view()`. The Host pauses the Match while a Match Device is lost or asleep; the pause card's words follow that Device's roster `link` (`describePause`, `pause.ts`: asleep reads otherwise than lost). When the Match closes (ended, aborted, fault, link lost), the lobby reopens on every Device.
9. **HUD** (`apps/pwa/src/hud.ts`, `apps/pwa/src/screen.ts`). What the phone shows is one pure description: `describeScreen(moment)` takes everything the screen depends on at one moment (`Moment`: the Session, the lobby, the Play, the Device profile, the install offer, the sound setting, Maker mode, the UI-local state, among others) and returns the `Screen`: what the stage canvas draws, the Host's sheet or a Peer's strip, the result, help and pause cards, the Host's advice line, the in-app-browser banner, and when the screen changes by itself. Each slice is described in `screen/{canvas,cards,sheet,strip}.ts`; `remember(moment, did?)` is the one place UI-local state changes. `hud.ts` owns the refresh loop, its one timer and the effect of each `Act` (what the person did); the files under `hud/` only draw their slice and send `Act`s. The stage's canvas loop draws what `screen.canvas` says.
10. **Log.** `recorder.ts` keeps an NDJSON session log in IndexedDB: the `device` line (the Device profile), the roster, `counting(transport)` (frames and bytes per channel for the `tick` line, a `'latest'` send under `<channel>~latest`), `follow(session)` (one line per Session event: `ice`, `link`, `clock`, `renew`, `relay`, `withhold`, `ended`, …), `observe()` (the `tick`, `visibility` and `viewport` lines), Match events and faults; the HUD offers its export in Maker mode. `docs/liveLogs/` holds the logs of the live runs on phones (`docs/liveLogs/README.md`).

The same path on two phones, from the Session to a running Match:

```mermaid
flowchart LR
  subgraph host["Host phone"]
    HS[Session · clock · roster · recovery] --> L["Lobby: Layout, roles, seats"]
    L -->|Start freezes MatchInfo| HR[Play · Match run]
    HR --> M[Match runtime]
    M --> GH[game.host]
    M --> GV0[game.view]
  end
  subgraph peer["Peer phone"]
    PS[Session · clock offset · recovery] --> PL[Lobby, mirrored] --> PR[Play · Match run] --> PM[Match runtime] --> GV1[game.view]
  end
  HS <-->|WebRTC data channel| PS
  GH -->|publish state| M -->|frames| PM
  GV1 -->|input in world mm| PM -->|frames| M --> GH
```

The clock (step 6) gives every phone the Host's time to within a few milliseconds: an offset error of at most 2 ms between two browser tabs, rtt 5–8 ms between phones (`docs/PLAN.md` §6, M0).

## 3. Inside a Match: the SDK seam (`packages/sdk`)

```mermaid
sequenceDiagram
  participant V as view (any phone)
  participant R as Match runtime (sdk/match.ts)
  participant S as Match run + Session (sdk/match-run.ts, WebRTC)
  participant H as host game (Host phone)
  V->>R: pointer → Input{deviceId, world mm, t}
  R->>S: NetUp frame
  S->>R: deliver (Host)
  R->>H: onInput(i) / onMessage / tick(dt, now) / timer
  H->>R: ctx.publish(state, to?)
  R->>S: NetDown frame (broadcast or targeted)
  S->>R: deliver (each phone)
  R->>V: latest state → draw(frame) every animation frame
```

- **Two factories.** `defineGame({ manifest, host, view })` (`game.ts`). `host(ctx)` runs once on the Host: reacts to `onInput`, `onMessage`, `tick` (fixed step at `manifest.tickHz`, default 60; `0` = event-driven), timers; calls `ctx.publish(state)`, `ctx.setHolder`, `ctx.end(result)`. `view(ctx)` runs once per Device: `draw({ ctx, state, tile, … })` in world millimetres on a canvas the runtime owns, or `mount` for a DOM view; `ctx.send(msg)` back to the host.
- **The Match run** (`match-run.ts`, exported as `@mgc/sdk/platform`, ADR-0006). `openMatchRun(channel, options)` holds the rules of a Match on a Session: a Device begins each Match the Host names once, when its channel is `ready`, or sits it out; Match frames travel on `MATCH_CHANNEL`, a Peer's to the Host alone, and a Peer takes them only from the Host; a Peer riding out a reconnect keeps its Match for `REJOIN_GRACE_MS` (30 s) and says `hello` when it is back; the Host pauses while a Match Device is lost or asleep, its own page included, and resumes once each is present, awake and synced. It takes a `HostChannel`, the few members of a Session a Match needs; core's `Session` satisfies it structurally, so no `Transport` or `PeerId` reaches the SDK. The app (`play.ts`), the SDK's e2e harness and `createTestMatch` all run on it; Games never see it.
- **The Link** (`wire.ts`). Host game and view game each talk to the runtime through a `Link` of versioned JSON frames (`WIRE_VERSION`): down `init`, `tick`, `input`, `msg`, `timer`, `holders`, `clock`, `pause`, `resume`, `state`, `sound`, `reject`, `close`; up `ready`, `handlers`, `publish`, `set-holder`, `timer`, `end`, `input`, `send`, `hello`, `fault`, `log`, `bye`. Its whole contract is written on the type: a frame arrives as a structured clone, never before `post` returns, in post order per direction, at most once; nothing else about timing holds; `close()` is abrupt and idempotent. A game side answers `close` with a last frame, `bye`, once its `onEnd` and `dispose` ran; the runtime waits for it at most `BYE_TIMEOUT_MS` (`match.ts`). So a Game that works in-process (`inProcessLink`, M2) works unchanged behind any adapter that keeps the contract, a sandboxed iframe included (M3, ADR-0004).
- **State is a stream, not lockstep** (ADR-0003). One `publish` = one wire frame; views keep the latest state and extrapolate if they want. No determinism is required of a Game. Host upload is `(N − 1) × tickHz × bytes`; Snake's manifest comment shows the arithmetic.
- **Delivery class.** By default every state arrives, in order. A Game whose every state is the whole picture for its recipient says `states: 'latest'` in its manifest (Pong and Air Hockey do); the lobby freezes it into `MatchInfo.states`. Its states then travel `'latest'` and may be skipped where the transport has the lane that does not retransmit (`?lane`): each net `state` frame carries the Host's publish count `n`, a view never shows an older state after a newer one, and every `KEY_MS` (200 ms) the Host sends the newest state again the ordered way, so the last one published always arrives.
- **Pause.** A lost or asleep Match Device pauses the Match on every phone (the Match run's pause policy); timers are pause-aware; the resume frame re-anchors the clock and tells the Game how long it stood still (`onResume(now, pausedMs)`). A Peer runtime that starts or re-attaches mid-Match sends `hello`; the Host answers it alone with the Holders, the retained states and the pause, so it draws at once (connectivity-1 02).
- **Faults.** A throwing hook is a `fault` event; the runtime's ladder decides between carrying on, closing the view, and closing the Match (`match.ts`, `game-side.ts`).
- **Testing** (`testing.ts`, `headless.ts`, exported as `@mgc/sdk/test`). `createTestMatch()` runs host and every view in one process through the Match run, on an in-memory Session, over the in-process link, with a fake clock and a headless screen; tests script fingers and assert states, events and results. `stall(deviceId, ms)` holds up everything on a Device's link (the `'latest'` states sent to it meanwhile are lost) and `drop(deviceId, from, to?)` loses chosen `'latest'` states to it. The `Link` contract is a check of its own, `checkLink`, exported from `@mgc/sdk/test` with `taskLink` (one task per frame, as an iframe delivers); the SDK's e2e suites run on both adapters (`ADAPTERS` in `packages/sdk/test/harness.ts`). `docs/guide/testing.md`.

## 4. World millimetres (`packages/layout`, ADR-0005)

A `Layout` is a set of `Tile`s `{ x, y, w, h, rot, deviceId }` in millimetres; `buildLayout(template, devices)` places the present Tiles with a default bezel gap; `Surface` maps world mm ↔ one Device's CSS px, including rotation. `pxPerMm` per Device comes from the Device profile, a heuristic per kind of phone times the Page Zoom (`apps/pwa/src/profile.ts`), until calibration exists; it is the main source of visible misalignment between unlike phones.

## 5. Where a change goes

| You want to | Touch |
|---|---|
| a new Game | `pnpm new-game <slug> "<Name>"`, then `games/<slug>/src/index.ts`; nothing to register (`apps/pwa/src/games.ts` globs `games/*/src/index.ts`) |
| a new Game-facing capability | `packages/sdk/src/{types,game,wire,match,game-side}.ts` (and `match-run.ts` when it travels between Devices), the test harness (`packages/sdk/src/testing.ts`, `packages/sdk/test/harness.ts`), `docs/sdk-design.md`, `docs/guide/api.md` |
| a rule of a Match on a Session (begin, rejoin, routing, pause) | `packages/sdk/src/match-run.ts` (+ `packages/sdk/test/match-run.test.ts`), ADR-0006 |
| a lobby rule (who may start, seats, templates) | `apps/pwa/src/lobby.ts` (+ `apps/pwa/test/lobby.test.ts`); a new refusal also needs its sentence in `apps/pwa/src/words.ts`, quoted in `docs/guide/troubleshooting.md` |
| a sentence players read about a refusal or a phone | `apps/pwa/src/words.ts` (`refusalWords`, `seatWords`, `phoneName`, `linkWords`; + `apps/pwa/test/words.test.ts`); a refusal's sentence is quoted in `docs/guide/troubleshooting.md` §Starting |
| what a phone shows when | `apps/pwa/src/screen.ts` and its slices in `apps/pwa/src/screen/` (`describeScreen`, `remember`), tests `apps/pwa/test/screen*.test.ts` built with `apps/pwa/test/moment.ts` |
| the Host sheet or Peer strip | what they show: `apps/pwa/src/screen/sheet.ts`, `apps/pwa/src/screen/strip.ts` (the result, help and pause cards: `screen/cards.ts`); how they are drawn: `apps/pwa/src/hud/sheet.ts`, `apps/pwa/src/hud/strip.ts`, `hud/cards.ts`; `apps/pwa/index.html` |
| a per-phone rule (what a kind of phone or browser can do, its size) | the Device profile, `apps/pwa/src/profile.ts` (+ `apps/pwa/test/profile.test.ts`); whole phones as test fixtures in `apps/pwa/test/phones.ts` |
| the install offer and the in-app-browser banner | `apps/pwa/src/install.ts` (what to offer; `apps/pwa/test/install.test.ts`), `apps/pwa/src/installer.ts` (`watchInstall`: what the browser says, the prompt, the Device's count; `apps/pwa/test/installer.test.ts`), `apps/pwa/src/hud/install.ts` |
| the public name, pitch or address | `brand.json` at the workspace root, nothing else: the build fills in `apps/pwa/index.html` and writes the web manifest from it (`apps/pwa/brand.ts`), the sheet and the strip import it. The icons and the link-preview picture are SVG sources and PNGs in `apps/pwa/public/` |
| the look (colours, type, the display face) | `packages/look/tokens.css`, once for the app and the site: every colour and face in `apps/pwa/index.html` is one of its tokens, and the canvas and the QR code read them through `apps/pwa/src/look.ts`. The contrast of every pair the screens use is checked in `packages/look/test/look.test.ts`. The ground (`--bg`) is also the manifest's and the browser bar's colour, and the icons and the preview picture are drawn on it: a new ground means rasterising them again |
| the site's pages | the home page `apps/site/src/pages/index.astro`, the privacy page and the imprint beside it, all in the one layout every page shares (`src/layouts/Page.astro`: the look's tokens, the display face, the icon, the link preview, the sitemap link, the name back home, the footer; a test holds every page to it), its drawings in `src/components/`. What it says about the app is the app's own: the Games players see with their card lines (`homeGames`, `apps/site/src/games.ts`, from `gamelist.ts`), the install steps and the in-app-browser banner (`install.ts`), the hotspot advice (`join.ts`), the join field's code rule (`sessioncode.ts`, `apps/site/src/join.ts`); `@mgc/pwa`'s `exports` name the modules the site may import. Tests in `apps/site/test/` |
| the Session: roster, routing, clock, asleep | `packages/core/src/{session,clock,page}.ts` (+ `packages/core/test/{session,clock,asleep,liveness}.test.ts`) |
| a connectivity strategy or threshold | `packages/core/src/recovery.ts`: every threshold and the rung table (`ladder`), with the counters it drives in `relay-escalation.ts` and `own-addresses.ts`; tests `packages/core/test/recovery.test.ts` |
| a transport adapter | `packages/core/src/transport.ts`, the port it implements: `can` (whether it can renew, use the Relay, withhold its own addresses), `use(plan)` (what connections made from now on may use), `renew()` (forget every connection and look again), `facts(id)` (what carries a connection), `send` with its `Delivery`. It decides nothing about recovery. Adapters: `trystero-transport.ts` (with `latest-lane.ts`, `link-facts.ts`) and `memory-transport.ts` for tests (`hub.connect(id, { can, network, latest })`, `hub.lifetime`, `hub.latest`) |
| another template or the mm math | `packages/layout/src/{templates,surface}.ts` |
| the hosted build | `.github/workflows/pages.yml`, `scripts/stable.mjs` |

## 6. Milestone map

| Milestone | Layer it changes | State |
|---|---|---|
| M0 clock + join | `core` | done |
| M1 templates + Surface | `layout` | done |
| M2 SDK in-process, Pong | `sdk`, `apps/pwa` lobby/Match | done; seven Games |
| Connectivity round 1: heartbeat, `link`, `reconnecting`, a Peer's transport starting over, `hello` replay, `pausedMs`, rejoin through a reconnect, Host lobby persistence | `core` session/transport, `sdk` wire and the rejoin (in the Match run), `apps/pwa` lobby | done 2026-11-08 (`.scratch/connectivity-1`) |
| Architecture review: Device profile, page lifecycle (asleep is not lost), connection recovery in the Session, Match run in the SDK, `Link` contract with a second adapter, delivery class, screen description | `apps/pwa` profile/page/play/screen, `core` recovery/transport/page, `sdk` match-run/wire/`states` | done 2026-12-19 (ADR-0006, ADR-0007); not yet run on phones |
| M3 iframe bundles | `sdk` adds an iframe `LinkFactory`, written against `checkLink`; Games unchanged | next |
| M4 swipe alignment | `layout` solver, `apps/pwa` gesture | planned |
| M5 offline signaling, star-only transport | `core` QR-SDP adapter or own signaling; an adapter whose `can.renew` is false ends a Peer's Session (`ended`) where it would look for its Host again | planned; decided after the next phone run (connectivity-1 D6) |

`docs/platform-design.md` is the design that produced the `Session` interface and the lobby seam before M2; read it for the reasoning, this file for what exists.
