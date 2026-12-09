# EP53 — The Chargeback Casefile — SPEC (frozen before any implementation; tie-breaks live HERE)

A single-file offline web tool. Drop in (1) the card processor's disputes export and (2) the
shop's orders export. Every dispute gets judged against the order behind it: what was lost by
never answering, what was paid out twice (a refund AND a lost chargeback on the same sale), what
is still open and winnable before its deadline.

## Inputs

### disputes.csv — columns (header, case-insensitive, trimmed): Dispute, Opened, Order, Amount, Reason, Status, Respond By, Responded On, Fee
- `Dispute`: non-empty id. A later row repeating an earlier KEPT row's id (trim + case-fold) is
  HELD — shown on its own shelf, never counted, never refused.
- `Opened`: date `YYYY-MM-DD`, must be a real calendar date. Unreadable → row refused.
- `Order`: free text id (trimmed). Blank is allowed → the dispute is judged NO ORDER ON FILE.
- `Amount`: money > 0 (integer cents). Unreadable or ≤ 0 → refused.
- `Reason`: free text.
- `Status`: trim + lowercase ∈ {open, won, lost, accepted}. Anything else → refused.
- `Respond By`: date, required, real calendar date. Unreadable or blank → refused.
- `Responded On`: blank = never responded. Non-blank must be a real date or the row is refused.
- `Fee`: money ≥ 0. Blank = 0. Unreadable → refused.

### orders.csv — columns: Order, Date, Customer, Item, Amount, Refunded On, Refund Amount
- `Order`: non-empty id; duplicate id (trim + case-fold) → FIRST row kept, later rows refused
  ("duplicate order id — the first row was kept").
- `Date`: real date or refused.
- `Amount`: money > 0 or refused.
- `Refunded On`: blank = no refund. Non-blank must be a real date or refused.
- `Refund Amount`: when `Refunded On` is present: required money > 0 or the row is refused
  ("a refund date with no readable refund amount"). When `Refunded On` is blank: must be blank
  or 0, otherwise refused ("a refund amount with no refund date").

## Money, dates & arithmetic (both implementations, exactly)
- Money in INTEGER CENTS. `money(s)`: /^\s*\$?\s*(\d[\d,]*)(?:\.(\d{1,2}))?\s*$/ (no negatives).
- `halfUpDiv(a,b) = floor((2a+b)/(2b))`, a ≥ 0, b > 0. Percent in tenths:
  `pct_tenths(part, base) = halfUpDiv(part*1000, base)`.
- Dates: `YYYY-MM-DD`, real calendar (leap years per Gregorian rule). Internally epoch days
  (days since 1970-01-01 UTC). Day differences are plain integer subtraction.
- `asOf` = the LATEST valid date among kept rows' order `Date`, `Refunded On`, dispute `Opened`
  and `Responded On`. `Respond By` NEVER moves asOf (a deadline may sit in the future).

## Ids
Order ids and dispute ids are compared trimmed and case-folded. No whitespace collapsing.

## The ladder — one verdict per kept dispute, tested in this exact order, first match wins
Let O = the kept order whose id matches the dispute's order id (folded); absent → rung 1.
Let refundCounts = O exists AND O.refundAmount > 0 AND
  (O.refundedOn ≤ dispute.opened  OR  O.refundedOn ≤ dispute.opened + windowDays).
1. **NO ORDER ON FILE** — no matching kept order (blank id included) → PARKED: listed loud with
   its amount; in the disputed total; never in the leak.
2. **PAID TWICE** — status ∈ {lost, accepted} AND refundCounts →
   leak += min(amount, O.refundAmount).
3. status ∈ {lost, accepted} AND `Responded On` blank →
   - lost → **LOST BY SILENCE**: leak += amount.
   - accepted → **CONCEDED** (a decision, not a failure): no leak.
4. **ANSWERED LATE** — status lost AND respondedOn > respondBy → leak += amount.
5. **CHARGED OVER THE SALE** — status lost AND amount > O.amount → leak += (amount − O.amount).
6. status lost → **LOST ON THE MERITS** (answered on time, amount clean): no leak.
7. status won → **WON**.
8. status accepted → **CONCEDED**.
9. status open → **OPEN**, sub-classed in this order:
   a. amount < smallFloor → **SMALL** (the "your hour costs more than this" list; out of the
      action list; still in the disputed total).
   b. respondBy < asOf AND `Responded On` blank → **OVERDUE** ("about to lose by silence").
   c. daysLeft = respondBy − asOf; daysLeft ≤ dueSoonDays → **DUE SOON**.
   d. otherwise plain OPEN.
   Independent note on any OPEN dispute (SMALL included): O exists AND O.refundAmount > 0 →
   **EVIDENCE READY** ("answer with your own refund receipt").

## Dials (each must visibly move the output — C9)
1. `windowDays` — a refund issued up to N days AFTER the dispute opened still counts as the same
   money going out twice: 0 / 7 / 30, default 7. (A refund dated on or before the open date
   always counts, at every setting.)
2. `dueSoonDays` — the action-list horizon: 3 / 7 / 14, default 7.
3. `smallFloor` — the small-claims floor on OPEN disputes: $0 / $25 / $100, default $0 (cents:
   0 / 2500 / 10000).

## Report (fields both implementations must agree on, exactly)
- counts: disputeRows, orderRows, kept, held, refusedDisputes, refusedOrders, keptOrders,
  paidTwice, silence, late, over, merits, won, conceded, open, parked, overdue, dueSoon, small,
  evidenceReady
- money: disputedTotal (all kept disputes), leak, paidTwiceLeak, silenceLeak, lateLeak, overLeak,
  feesPaid (Σ fee over kept), wonBack (Σ amount over WON), openOnTable (Σ amount over OPEN incl.
  SMALL), parkedTotal
- leakPct_tenths = pct_tenths(leak, disputedTotal) (0 when disputedTotal is 0)
- asOfDay (epoch day) and asOf (the date string)
- findings[]: the leak + parked table, groups in this order: PAID TWICE, LOST BY SILENCE,
  ANSWERED LATE, CHARGED OVER THE SALE, NO ORDER ON FILE; inside a group by leak amount desc,
  then dispute id asc (plain string compare of the kept id); PARKED rows by amount desc then id.
  Each: {id, order, opened, status, flag, amount, leakAmt, why}. `why` is informative prose; the
  cross-impl compare includes it, so its exact wording is pinned by the reference strings below.
- actions[]: OPEN disputes except SMALL: OVERDUE first (respondBy asc, id asc), then DUE SOON
  (respondBy asc, id asc), then the rest (respondBy asc, id asc). Each: {id, order, amount,
  respondBy, daysLeft, tag, evidence} (tag ∈ OVERDUE/DUE SOON/OPEN; evidence boolean).
- small[]: SMALL opens by amount desc then id.
- quiet: {won, merits, conceded} counts + dollar totals (no row lists).
- held[] {line, id}, refusedDisputes[] {line, id, reason}, refusedOrders[] {line, id, reason} —
  file order.
- recon/self-audit (all computed on every run; failure trips the trust banner):
  1. rows tie, disputes: kept + held + refusedDisputes = disputeRows
  2. rows tie, orders: keptOrders + refusedOrders = orderRows
  3. verdict tie: every kept dispute carries exactly one verdict; the nine verdict counts re-add
     to kept
  4. leak re-add: paidTwiceLeak + silenceLeak + lateLeak + overLeak = leak, re-summed from the
     findings rows to the cent
  5. order-shuffle: the whole pipeline re-run with both files' data rows reversed must produce
     the identical report (checked in the suites, not at runtime)
  6. refusal share ≤ 10% per file: pct_tenths(refusedDisputes, disputeRows) ≤ 100 and same for
     orders — otherwise **DO NOT TRUST THIS AUDIT**, and the findings are WITHHELD (the report
     carries the refusals and the banner only; findings/actions/small are emptied, counts and
     money zeroed except the refusal counts).
- trusted = checks 1–4 AND 6 (5 is a suite property).

## Banner
- Not trusted → red: "DO NOT TRUST THIS AUDIT — <reason>", findings withheld.
- leakPct_tenths > 200 (20.0% of disputed dollars preventable) → red: "STOP LOSING BY DEFAULT",
  text: "<leak> of <disputedTotal> in disputes — <pct>% — was preventable: answered too late,
  never answered, or refunded and then lost anyway."
- otherwise → good: "No silent losses big enough to shout about", text carries leak + pct.

## Reference `why` strings (pinned so two implementations cannot drift)
- PAID TWICE: "Refunded <money> on <refundedOn>, then the dispute finished <status> — one sale
  went out the door twice."
- LOST BY SILENCE: "Lost with no response on file. The deadline was <respondBy>."
- ANSWERED LATE: "Answered <respondedOn>, <n> day(s) past the <respondBy> deadline."
- CHARGED OVER THE SALE: "Disputed <amount> against a <orderAmount> order — the excess is the
  finding."
- NO ORDER ON FILE: "Order “<order>” is on no kept order row." (blank order id prints “—”.)
Money in why-strings: "$1,234.56". <n day(s)>: "1 day" / "N days".

## The engine is exposed as window.CF.audit(disputesCsv, ordersCsv, settings) -> report.
settings = {windowDays: 7, dueSoonDays: 7, smallFloor: 0} (cents for smallFloor).
