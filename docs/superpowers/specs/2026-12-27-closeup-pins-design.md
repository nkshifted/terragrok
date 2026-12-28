# Close-ups as pins on the globe and flat map (terragrok-rfl)

Approved by the user, 2026-12-27.

**Why:** close-ups are only a row of links; nothing on the map shows where they are. The user asked that the pins can be shown or hidden.

**What**
- One pin for each close-up in the row, on the globe and the flat map. Amber; the visitor's own have a white center. The red "you were here" dot is unchanged.
- Same size at any zoom; hidden behind the globe. Deleting a close-up removes its pin.
- Mouse: hover names it, a click opens it. Finger: the first tap names it, a tap on the name (or the pin again) opens it. Elsewhere a tap explores the land, as before.
- A Pins button beside Globe / Flat map (panel on a computer, bottom bar on a phone). Shown at first; the choice is remembered. The row of links stays either way.

**Approaches:** HTML pins over the map (chosen: one code for both views, names and taps are easy) or pins painted in the globe's shader like the red dot (no names, hard to tap, and the flat map needs its own).

**Builder's calls**
- Pins take no pointer events; the map finds the pin nearest the pointer. So a drag that starts on a pin still turns the globe, and a finger gets a wider reach than a mouse.
- The row of links stays the way in by keyboard and screen reader.
- No pins button when there are no close-ups. No clustering: there are few.
