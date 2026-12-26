---
status: accepted
---

# A sleeping page is asleep, not lost; a sleeping Host pauses the Match

A phone whose screen locks or whose page goes to the background stops answering exactly as a phone whose network failed, and the Session treated both as lost: the Host dropped the Device, the returning Peer reset its transport, and that reset counted toward the Relay escalation and the Host's hotspot advice. The Session now takes the page's life as an input (`PageLife`). A Device says it is falling asleep while it still can; its roster `link` reads `asleep` (still present, not judged by its silence); on waking it syncs again on the same connection and resets only if that connection died, uncounted. A Host whose own page sleeps marks itself asleep, which pauses the running Match on every Device. ADR-0002 is unchanged: a Host that is lost still ends the Session.

## Consequences

- The asleep word is best effort: a page frozen before it is sent is judged by silence, as before. Whether iOS Safari gets it out in time has not been seen on a phone.
- `onDeviceBack` can fire with no `onDeviceLost` before it: an asleep Device that returns on a new connection.
- An asleep Device that has not returned after `ASLEEP_LOST_MS` (2 minutes) is lost.
- Host and Peers have to run the same build: an older Peer rejects a roster that carries `asleep`.
