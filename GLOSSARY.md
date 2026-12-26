# MobileGameConnect

A platform that joins a group of phones placed together into one shared play surface, and lets games plug into it.

## Language

### Connectivity

**Session**:
A group of Devices connected to one Host. Its lifetime is the connection; a Session outlives any single Match.
_Avoid_: Room, lobby (the lobby is a screen inside a Session, not the Session)

**Device**:
One phone taking part in a Session, with a stable identity across reconnects.
_Avoid_: Client, node, screen

**Host**:
The Device that runs the authoritative game logic and routes all messages.
_Avoid_: Server, master

**Peer**:
Any Device in a Session that is not the Host.
_Avoid_: Client, guest

**Relay**:
A server outside the table that carries a Device's connection when no direct path to the other Device works.
_Avoid_: Proxy, bridge; not the servers Devices find each other through (signaling), and not the Host passing Peers' messages on (routing)

**Asleep**:
A Device whose page is in the background or whose screen is locked: still part of the Session, but not answering until it returns.
_Avoid_: Lost (a lost Device's connection has ended), away, idle, hidden

**Device profile**:
What kind of phone a Device is and what its browser can do: its make, whether the app is installed there, how many pixels its screen has per millimetre, whether it can keep its own screen on.
_Avoid_: Platform, user agent, capabilities

### Surface

**Tile**:
A Device's rectangle on the shared play surface: position, size, and rotation in world millimetres. Also the role of a Device that is part of the Layout.
_Avoid_: Screen, cell, segment

**Layout**:
The set of Tiles that together make up one play surface.
_Avoid_: Arrangement, grid, template (a template is a preset that produces a Layout)

**Surface**:
The mapping between world millimetres and one Device's screen.
_Avoid_: Viewport, camera

**World**:
The shared physical coordinate space of a Layout, measured in millimetres.
_Avoid_: Game space, canvas space

### Play

**Game**:
A pluggable bundle (manifest, host logic, view) that can be played in a Match.
_Avoid_: App, plugin, module

**Match**:
One run of one Game inside a Session, with a frozen set of Devices, Players, and Layout.
_Avoid_: Round (a round is a Game-internal unit), game (ambiguous with Game)

**Player**:
A participant in a Match, with a stable identity issued by the platform. A Player may hold a Controller or no Device at all.
_Avoid_: User, account, seat

**Controller**:
The role of a Device that is held in hand during a Match, not part of the Layout, and shows a private view. A Controller may be passed between Players.
_Avoid_: Gamepad, remote, hand device

**Holder**:
The Player currently holding a given Controller. Changes when the Controller is passed; the Game decides when.
_Avoid_: Owner, assignee, current user

**Input**:
One touch or pointer event from a Device, expressed in world coordinates with a shared timestamp.
_Avoid_: Event, touch, gesture

### Words players read

**Table**:
What the app and the site call a Session when they speak to players: the phones playing together. Code and developer docs say Session.
_Avoid_: Room, lobby, party

**First phone**:
What the app and the site call the Host when they speak to players: the phone that opened the table.
_Avoid_: Host phone, main phone, server

**game**:
What the app and the site call a Match when they speak to players, in lower case ("Play again", "the first phone starts the next game"). Code and developer docs say Match; a Game is the bundle a Match runs.
_Avoid_: match, round

**Maker mode**:
The app as its makers see it: every Game, the clock figures, the session log and its export. Off for players.
_Avoid_: Debug mode, dev mode, developer console
