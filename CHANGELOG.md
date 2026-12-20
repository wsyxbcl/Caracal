# Caracal releases

## 1.2.0-rc.3 · 2026-12-20

- Filter media by observation attributes, search notes and export manual keywords in the CSV. New keywords appear in suggestions as you move between files.
- Copy annotations across files, choose which fields to paste and undo a batch in one step.
- Navigate nearby files in a bottom or left filmstrip, or hide it. Continuous edits keep the viewer responsive by deferring filter counts until it closes.

Keep the annotated CSV. Waxbill writes species, individuals and ratings only. Serval 0.8.3-rc.2 capture outputs omit notes, keywords and observation attributes.

## 1.2.0-rc.2 · 2026-12-17

- Add file notes and per-row counts, sexes, life stages and behaviors to the media viewer. Export them to CSV. Waxbill receives only the supported XMP changes.
- Replace or remove a species across a selection. Check conflicts before removal and undo the batch in one step.
- Start videos on opening where allowed and remember playback speed for the current table.
- Keep Escape inside the active editor, preserve drafts on cancelled navigation and warn if browser storage fails.
- Show the release version in the footer. The CLI, both browser packages and the footer share one release number.

Export edited CSVs before switching back to an older build. Older builds cannot replay the new note and observation edits.

## 1.2.0-rc.1

The final web build under this number was `97f729e` (2026-12-13). It included Waxbill batch writeback, local thumbnail prioritization, RAI grid scales and updated chart controls and map themes.
