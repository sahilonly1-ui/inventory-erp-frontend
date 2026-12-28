# iTechArena ERP — frontend

React + TypeScript + Vite. The same code is the website (Netlify) and the Android app.

## One look everywhere (owner's standing rule)

The whole ERP must look the same. Any new tab, and any screen that is changed, uses the shared
parts instead of its own styling:

- **Search and filters:** `src/components/Filters.tsx` — `SearchBox`, then a `FilterRow` of
  `FilterPill` / `TogglePill` / `SortPill` / `DatePill` / `ClearPill`. This is IMEI Tracker's
  design. Never put a plain `<select>` in a list's filter bar (selects stay fine inside forms).
- **Brand and Category filters are linked both ways:** picking one leaves only its related
  entries in the other (`src/lib/brandCategory.ts`).
- **Phone view:** `useIsPhone()` (900px) and the parts in `src/mobile/ui.tsx`.
- Stock Report's Reset goes back to Smartphone + Tabs with all brands, not to everything.
