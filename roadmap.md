
## Inventory improvements 1-6 (approved plan)
- [ ] Migration: item_group/category, stock_counts, stock_count_lines, count adjustment type + safeguards
- [ ] Group/Category on inventory item forms + filters on Inventory Items and Stock
- [ ] Stock page terminology + Count Stock action
- [ ] iPad count workflow (scope -> enter -> review -> submit)
- [ ] Last counted / Count due (>7 days)
- [ ] Read-only Variance view

## Captiva safe fixes (approved)
- [x] Deterministic POS external sale IDs (no random fallback; ambiguous rows rejected + logged)
- [x] Multi-store XLS preview with per-store location mapping (existing / new / skip)
- [x] Owner-facing Captiva sync status on POS Integrations
- [ ] Nightly cron — intentionally NOT enabled until Captiva confirms request envelope / UserID

## POS dual-report merge (Products Sold + Daily Sales Summary)
- [x] Migration (approved + applied):: product/summary split columns, NULL-safe unknowns, restaurant/location pairing check, narrowed backfill, upsert_pos_daily_summary RPC
- [ ] Blank receipts/visitors must never overwrite existing values
- [ ] Daily Sales Summary report type in the Captiva importer (no product columns required)
- [ ] Gross reconciliation panel (both figures, EUR diff, % diff, Matched / Small variance / Needs review)
- [ ] Preview: report type, location, trading date, gross, orders, visitors + "existing data found" notice
- [ ] Single canonical daily figure per location/date across providers in readers:
      useDailyBreakdown, useDashboardOverview, useDailyFinancialSummary, ai-assistant, ai-daily-summary
- [ ] Test matrix: products only / summary only / both orders / re-upload / mismatch / blank counts

## Historical food costing (proposal awaiting approval)
- [ ] Blended item-level food cost (actual + 30% only on uncosted revenue)
- [x] Date-aware costing migration applied + verified (functions, seed, revisions, immutability)
- [x] ingredient_prices reused as dated history + frozen baseline seeded
- [ ] Single shared resolver (get_period_food_cost / get_daily_food_cost) for Reports, Dashboard, P&L, AI
- [ ] Reports UI: coverage %, actual vs estimated split, missing-cost item count -> Dishes filter

## Historical costing - backdated prices (approved)
- [x] Migration: revision column + deterministic ordering, unique (ingredient_id, effective_date, revision)
- [x] add_ingredient_price RPC for backdated entry (owner/manager)
- [x] Immutable history rows (corrections = new revision, audit logged)
- [ ] Ingredients UI: "Add historical price" with Effective from date (after DB verification)

## Tenant assignment hardening (done)
- [x] Backfilled NULL restaurant_id in ingredients, stock_levels, purchase_orders, purchase_order_items
- [x] Client creation paths always set restaurant_id (ingredients, stock levels, POs, PO items)
- [ ] Optional migration (needs approval): NOT NULL + default trigger on restaurant_id for these 4 tables

## Role Builder + User Assignments upgrade (approved)
- [ ] Migration: invite full_name + location_ids, user_restaurants.is_active, active-aware helpers, owner lockout guard
- [ ] Post-migration verification (memberships active, owner full access, manager/staff + locations unchanged, pending invites valid, RLS intact)
- [ ] Shared sidebar route map + page-level permissions (page overrides category, explicit false wins)
- [ ] Role Builder roles tab: collapsible sidebar-mirroring sections, per-category bulk controls, Owner locked
- [ ] Route guards for every page (URL access denied, not just hidden)
- [ ] User Assignments: invite (name/email/role/locations) via Supabase Auth, status Active/Invited/Inactive, change role/locations, resend, deactivate/reactivate

## Reservations iPad service console (approved)
- [x] Three-panel Bookings service view using existing reservations, tables, customers, statuses and actions
- [x] Booked Covers definition: future/current expected live covers exclude cancelled, declined and no-show
- [x] Read-only live floor selection synced with booking selection
- [x] Selected booking details with repeat-customer history and touch-friendly lifecycle actions
- [x] Calendar with booked-cover totals and day selection into Service view
- [x] Narrow/portrait sheets and iPad landscape verification (compiled; signed-in visual check unavailable for external auth)

## iPad usability hardening
- [x] Fix shared dialog/sheet viewport containment and touch scrolling
- [x] Fix Inventory Item form action reachability
- [x] Apply confirmed page-specific responsive overflow fixes only
- [x] Verify portrait and landscape viewport bounds (signed-in overlay preview unavailable with external auth)

## Reports Monthly view (approved)
- [x] Add Daily / Monthly presentation switch without changing Daily Reports
- [x] Add responsive 12-month overview using canonical Reports data
- [x] Add monthly recap, calendar-week totals, revenue trend, and reused Daily Performance rows
- [x] Verify September 2026 reconciliation and responsive iPad layouts (authenticated preview unavailable with external auth)

## Linked recipes + manual recipe-line costs
- [x] Migration applied (links, manual line cost with effective date, unit-safe helpers; stock reduction left unattached)
- [x] Recipe editor: setup choice, scaled preview, unlink, manual vs calculated, delete confirmation
- [ ] Signed-in Owner/Manager check on iPad (needs user; external sign-in)

## Manageable Dish Categories
- [x] Migration: dish_categories table seeded exactly from existing dishes.category (no dish changes); verify
- [x] Manage Categories dialog: add, rename, merge (with counts confirmation), reorder up/down, archive/restore
- [x] Add/Edit Dish + Dish Overview use active list; Captiva new departments auto-added at end
- [x] Test with temporary data (DB-level; signed-in UI check pending)

## Supplier products + atomic Stock List import
- [x] Apply supplier_products / supplier_product_prices migration (all corrections integrated)
- [x] Rollback, isolation, permission, price-history, re-import and €12/5 kg tests
- [x] Importer: preview statuses, exact => link_existing, one atomic apply call
- [ ] First real import (waits on user review)
- [x] Inventory inline editing + cost precision + server-side Inventory Edit guard

- [x] Stock List Importer: supplier price comparison (unchanged/up/down/pack differs/backdated), explicit record-or-keep and optional master-cost update (approved plan 2026-10-12)

## Profitability reporting (combined four-phase plan, approved 2026-10-14)
- [x] Phase 1: immutable stock ledger, dated deliveries/waste/counts, late-entry rebase, reversals, negative-stock policy
- [x] Phase 2: supplier invoices (photo/PDF reading, line verification, supplier-product matching, duplicate prevention), receipts linking, payments
- [x] Phase 3: actual vs theoretical food & beverage cost, stock valuation, waste, unexplained variance, Complete/Estimate reasons
- [x] Phase 4: monthly/weekly Reports block, supplier cash flow and payables, statement & credit-note reconciliation
- [ ] Supervised first test with real invoices and stock counts (needs user)

## Expense Import + Actual Payroll (brief 2026-10-29)
- [x] Database: import history, overhead provenance, actual expenses, confirmed monthly payroll (append-only corrections), guarded RPCs
- [x] Import Expenses on Overheads: XLSX/CSV (all worksheets) + PDF/photo reading, worksheet→location confirmation, editable review, duplicates, nothing saved before Apply
- [x] Payroll rows routed to confirmed monthly payroll with month + scope confirmation; corrections audited
- [x] Monthly Reports: confirmed payroll replaces estimate (never added), labour % of sales, overheads/expenses, operating profit & margin; weekly stays estimate
- [x] Tests: multi-worksheet, monthly/quarterly/annual, duplicates, payroll replace/correct, profit recalculation, isolation/permissions
- [x] Duplicate rule: invoice number / source reference is the only hard duplicate; same supplier+amount+month without a reference is flagged and needs explicit confirmation (never silently rejected or merged)
- [x] Prove in rolled-back tests: a replaced estimate is counted once (actual only) and confirmed payroll replaces estimated labour (never added)
- [ ] First supervised import of the real accountant workbook (needs you; signed-in check not possible here)

## Finishing work — Phase 1 reliability (read-only fixes, no DB changes)
- [x] Failed financial lookups show an error (Dashboard, Daily Financial Summary, location cards, P&L, Cash Flow) instead of €0
- [x] Reports product detail and Cash Flow count overlapping Captiva API/XLS rows once
- [x] P&L / Cash Flow load every sale (no 1000-row cut-off); P&L flags Estimate with reasons; revenue labelled gross
- [x] Reports salary-day list no longer shifts a day by time zone
- [x] `bun test` script + tests for dedupe isolation, estimate reasons, query errors
- [x] Phase 2: Reports "All locations" totals include per-location ledger corrections (editing unchanged)
- [x] Phase 2: one revenue source (canonical POS gross + net/VAT) for Dashboard / summary / location cards
- [ ] Phase 2: remaining unknown→0 (ledger covers/hours/expenses, Reports profit without labour, Cash Flow missing rates)
- [x] Phase 2: Financial Summary prices manual hours with user rate, margins on net when known, labelled theoretical/indicative
- [x] Phase 3: daily summary includes real bills (prorated, wage bills under labour, replaced estimates removed); Reports profit labelled "before overheads"
- [x] Phase 3: All locations day cards show combined corrections (editing unchanged); POS import coverage paged, errors no longer read as 'not imported'
- [x] Test runner: browser storage stand-in so all test files load

## POS Integration page tidy
- [x] Status by location summary (method, what's live, last API fetch, next step), clearer tab names, connection details folded away, remove asks for confirmation

## Sales / Reports received products preview
- [x] Inspect live totals, current journal snapshots, RLS and channel evidence without writes
- [x] Share scoped searchable quantity rankings; separate provisional observations from posted data
- [x] Make Reports KPI grid adapt to content width and label missing posted data honestly
- [x] Run full tests and preview checks; isolated actual panel/grid verified at 1180px with sidebar space and 390px; signed-in routes blocked by external auth
- [ ] Preserve explicit connector channels: blocked by absent Oracle source code and absent persisted channel fields; no schema or connector changes authorized

## Report email export
- [x] Export → Email report on every Reports tab (preview + explicit send)
- [x] Resend connected; restricted test sender remains until a verified domain + REPORT_EMAIL_FROM are configured
- [x] Void email: inline two-location case blocks, location snapshots and multi-year monthly context; 216 tests + desktop/mobile fixtures passed, function deployed without sending; signed-in live preview remains blocked by external auth
