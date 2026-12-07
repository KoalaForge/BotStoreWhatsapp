# Button device test

Buttons were removed once because they showed on Android but not on iOS or WhatsApp Web. Before turning them on, check every client with `.btntest`.

## How

1. In a DM with the bot, as an admin, send `.btntest`.
2. The bot sends labelled messages (A1, A2, A3, B1, B2, C1, C2, C3, D1).
3. On each client, note for each label: **shown?** and **tappable?**. Tap each one; the bot replies with what it received (message type and id).
4. Fill in the table below and pick the format for lists (`BUTTON_FORMAT_LIST`) and buttons.

| Label | What it is |
|---|---|
| A1 | Classic list + `biz`/`list` node (leading candidate: matches the iOS look of competitor bots) |
| A2 | Classic list without the `biz` node (control) |
| A3 | Classic list with 25 rows in 3 sections (row limit) |
| B1 | nativeFlow `single_select` list, view-once + `biz`/`bot` |
| B2 | Same, without view-once |
| C1 | Quick-reply buttons, view-once + `biz`/`bot` |
| C2 | Same, without view-once |
| C3 | Quick-reply without `biz`/`bot` (control) |
| D1 | `cta_copy` button |

## Results

Fill with Y (shown and tappable), S (shown, not tappable), N (not shown).

| Label | Android | iOS | WA Web | Desktop |
|---|---|---|---|---|
| A1 | Y | | Y | |
| A2 | Y | | Y | |
| A3 | Y | | Y | |
| B1 | | | | |
| B2 | | | | |
| C1 | | | | |
| C2 | | | | |
| C3 | | | | |
| D1 | | | | |

Bot number type (WA Business or regular): both tested, Android sender to WA Business and regular bot number OK
Tested on (client versions): 

## Decision

- List format: 
- Button format: 
- Turn on: `.togglebuttons on`, then users run `.mode tombol` (or set `BUTTON_DEFAULT_MODE=tombol`).
- If no format shows on all clients: leave buttons off. Do not ship look-alike text buttons; users on problem clients stay on text with `.mode teks`.
