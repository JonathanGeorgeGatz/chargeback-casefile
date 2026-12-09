// The Chargeback Casefile — final engine (Episode 53). All money in integer cents; dates as
// epoch days; every percent through halfUpDiv so two implementations cannot drift.
// window.CF.audit(disputesCsv, ordersCsv, settings) -> report object. Pure function, no DOM.
(function (root) {
  "use strict";
  const DEF = { windowDays: 7, dueSoonDays: 7, smallFloor: 0 };

  function splitCsv(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.length > 1 || (r[0] || "").trim() !== "");
  }

  const halfUpDiv = (a, b) => Math.floor((2 * a + b) / (2 * b));
  const pctTenths = (part, base) => halfUpDiv(part * 1000, base);

  function money(s) {
    const m = /^\s*\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$/.exec(s || "");
    if (!m) return null;
    const frac = m[2] ? (m[2].length === 1 ? +m[2] * 10 : +m[2]) : 0;
    return parseInt(m[1].replace(/,/g, ""), 10) * 100 + frac;
  }
  const DIM = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function epochDay(s) {
    const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(s || "");
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12) return null;
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const dim = mo === 2 && leap ? 29 : DIM[mo - 1];
    if (d < 1 || d > dim) return null;
    return Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
  }
  function dayStr(ed) {
    const dt = new Date(ed * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  const fmtMoney = c => (c < 0 ? "-$" : "$") + Math.abs(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPctT = t => Math.floor(t / 10) + "." + (t % 10) + "%";
  const fold = s => (s || "").trim().toLowerCase();

  function parse(disputesCsv, ordersCsv) {
    const refusedD = [], refusedO = [], held = [];
    const dR = splitCsv(disputesCsv), oR = splitCsv(ordersCsv);
    if (!dR.length || !oR.length) throw new Error("Load both files (or press “Try the sample business”).");
    const dh = dR[0].map(s => s.trim().toLowerCase());
    const oh = oR[0].map(s => s.trim().toLowerCase());
    for (const n of ["dispute", "opened", "order", "amount", "reason", "status", "respond by", "responded on", "fee"])
      if (dh.indexOf(n) === -1) throw new Error("The disputes file is missing a “" + n + "” column.");
    for (const n of ["order", "date", "customer", "item", "amount", "refunded on", "refund amount"])
      if (oh.indexOf(n) === -1) throw new Error("The orders file is missing a “" + n + "” column.");
    const di = n => dh.indexOf(n), oi = n => oh.indexOf(n);
    const g = (row, i) => (i < row.length ? row[i] : "").trim();

    const orders = new Map(); let orderRows = 0;
    for (let r = 1; r < oR.length; r++) {
      orderRows++;
      const row = oR[r], line = r + 1;
      const id = g(row, oi("order"));
      if (!id) { refusedO.push({ line, id: "(blank)", reason: "no order id" }); continue; }
      if (orders.has(fold(id))) { refusedO.push({ line, id, reason: "duplicate order id — the first row was kept" }); continue; }
      const day = epochDay(g(row, oi("date")));
      if (day === null) { refusedO.push({ line, id, reason: "date unreadable: “" + g(row, oi("date")) + "”" }); continue; }
      const amt = money(g(row, oi("amount")));
      if (amt === null || amt < 1) { refusedO.push({ line, id, reason: "amount unreadable: “" + g(row, oi("amount")) + "”" }); continue; }
      const refOnS = g(row, oi("refunded on")), refAmtS = g(row, oi("refund amount"));
      let refOn = null, refAmt = 0;
      if (refOnS) {
        refOn = epochDay(refOnS);
        if (refOn === null) { refusedO.push({ line, id, reason: "refund date unreadable: “" + refOnS + "”" }); continue; }
        refAmt = money(refAmtS);
        if (refAmt === null || refAmt < 1) { refusedO.push({ line, id, reason: "a refund date with no readable refund amount" }); continue; }
      } else if (refAmtS && money(refAmtS) !== 0) {
        refusedO.push({ line, id, reason: "a refund amount with no refund date" }); continue;
      }
      orders.set(fold(id), { id, day, customer: g(row, oi("customer")), item: g(row, oi("item")), amount: amt, refOn, refAmt });
    }

    const disputes = []; const seen = new Set(); let disputeRows = 0;
    for (let r = 1; r < dR.length; r++) {
      disputeRows++;
      const row = dR[r], line = r + 1;
      const id = g(row, di("dispute"));
      if (!id) { refusedD.push({ line, id: "(blank)", reason: "no dispute id" }); continue; }
      if (seen.has(fold(id))) { held.push({ line, id }); continue; }
      const opened = epochDay(g(row, di("opened")));
      if (opened === null) { refusedD.push({ line, id, reason: "opened date unreadable: “" + g(row, di("opened")) + "”" }); continue; }
      const amt = money(g(row, di("amount")));
      if (amt === null || amt < 1) { refusedD.push({ line, id, reason: "amount unreadable: “" + g(row, di("amount")) + "”" }); continue; }
      const status = fold(g(row, di("status")));
      if (["open", "won", "lost", "accepted"].indexOf(status) === -1) { refusedD.push({ line, id, reason: "status unreadable: “" + g(row, di("status")) + "”" }); continue; }
      const respondBy = epochDay(g(row, di("respond by")));
      if (respondBy === null) { refusedD.push({ line, id, reason: "respond-by date unreadable: “" + g(row, di("respond by")) + "”" }); continue; }
      const respondedS = g(row, di("responded on"));
      let responded = null;
      if (respondedS) {
        responded = epochDay(respondedS);
        if (responded === null) { refusedD.push({ line, id, reason: "responded-on date unreadable: “" + respondedS + "”" }); continue; }
      }
      const feeS = g(row, di("fee"));
      let fee = 0;
      if (feeS) {
        fee = money(feeS);
        if (fee === null) { refusedD.push({ line, id, reason: "fee unreadable: “" + feeS + "”" }); continue; }
      }
      seen.add(fold(id));
      disputes.push({ id, line, opened, order: g(row, di("order")), amount: amt, reason: g(row, di("reason")), status, respondBy, responded, fee });
    }
    return { orders, disputes, refusedD, refusedO, held, disputeRows, orderRows };
  }

  function audit(disputesCsv, ordersCsv, settings) {
    const S = Object.assign({}, DEF, settings || {});
    const P = parse(disputesCsv, ordersCsv);

    // asOf: latest valid date among kept order dates, refund dates, opened, responded-on
    let asOfDay = null;
    for (const o of P.orders.values()) {
      if (asOfDay === null || o.day > asOfDay) asOfDay = o.day;
      if (o.refOn !== null && o.refOn > asOfDay) asOfDay = o.refOn;
    }
    for (const d of P.disputes) {
      if (asOfDay === null || d.opened > asOfDay) asOfDay = d.opened;
      if (d.responded !== null && d.responded > asOfDay) asOfDay = d.responded;
    }

    const findings = [], actions = [], small = [];
    const quiet = { won: 0, wonTotal: 0, merits: 0, meritsTotal: 0, conceded: 0, concededTotal: 0 };
    const counts = { disputeRows: P.disputeRows, orderRows: P.orderRows, kept: P.disputes.length,
      held: P.held.length, refusedDisputes: P.refusedD.length, refusedOrders: P.refusedO.length,
      keptOrders: P.orders.size, paidTwice: 0, silence: 0, late: 0, over: 0, merits: 0, won: 0,
      conceded: 0, open: 0, parked: 0, overdue: 0, dueSoon: 0, small: 0, evidenceReady: 0 };
    const moneyT = { disputedTotal: 0, leak: 0, paidTwiceLeak: 0, silenceLeak: 0, lateLeak: 0,
      overLeak: 0, feesPaid: 0, wonBack: 0, openOnTable: 0, parkedTotal: 0 };
    let verdicts = 0;

    const GROUP = { "PAID TWICE": 0, "LOST BY SILENCE": 1, "ANSWERED LATE": 2, "CHARGED OVER THE SALE": 3, "NO ORDER ON FILE": 4 };

    for (const d of P.disputes) {
      moneyT.disputedTotal += d.amount;
      moneyT.feesPaid += d.fee;
      const O = d.order.trim() ? P.orders.get(fold(d.order)) : undefined;
      const refundCounts = O && O.refAmt > 0 && (O.refOn <= d.opened || O.refOn <= d.opened + S.windowDays);
      let placed = false;

      if (!O) {
        counts.parked++; verdicts++;
        moneyT.parkedTotal += d.amount;
        findings.push({ id: d.id, order: d.order.trim() || "—", opened: dayStr(d.opened), status: d.status,
          flag: "NO ORDER ON FILE", amount: d.amount, leakAmt: 0,
          why: "Order “" + (d.order.trim() || "—") + "” is on no kept order row." });
        placed = true;
      } else if ((d.status === "lost" || d.status === "accepted") && refundCounts) {
        const leakAmt = Math.min(d.amount, O.refAmt);
        counts.paidTwice++; verdicts++;
        moneyT.paidTwiceLeak += leakAmt; moneyT.leak += leakAmt;
        findings.push({ id: d.id, order: O.id, opened: dayStr(d.opened), status: d.status,
          flag: "PAID TWICE", amount: d.amount, leakAmt,
          why: "Refunded " + fmtMoney(O.refAmt) + " on " + dayStr(O.refOn) + ", then the dispute finished " + d.status + " — one sale went out the door twice." });
        placed = true;
      } else if ((d.status === "lost" || d.status === "accepted") && d.responded === null) {
        if (d.status === "lost") {
          counts.silence++; verdicts++;
          moneyT.silenceLeak += d.amount; moneyT.leak += d.amount;
          findings.push({ id: d.id, order: O.id, opened: dayStr(d.opened), status: d.status,
            flag: "LOST BY SILENCE", amount: d.amount, leakAmt: d.amount,
            why: "Lost with no response on file. The deadline was " + dayStr(d.respondBy) + "." });
        } else {
          counts.conceded++; verdicts++;
          quiet.conceded++; quiet.concededTotal += d.amount;
        }
        placed = true;
      } else if (d.status === "lost" && d.responded !== null && d.responded > d.respondBy) {
        const n = d.responded - d.respondBy;
        counts.late++; verdicts++;
        moneyT.lateLeak += d.amount; moneyT.leak += d.amount;
        findings.push({ id: d.id, order: O.id, opened: dayStr(d.opened), status: d.status,
          flag: "ANSWERED LATE", amount: d.amount, leakAmt: d.amount,
          why: "Answered " + dayStr(d.responded) + ", " + n + (n === 1 ? " day" : " days") + " past the " + dayStr(d.respondBy) + " deadline." });
        placed = true;
      } else if (d.status === "lost" && d.amount > O.amount) {
        const leakAmt = d.amount - O.amount;
        counts.over++; verdicts++;
        moneyT.overLeak += leakAmt; moneyT.leak += leakAmt;
        findings.push({ id: d.id, order: O.id, opened: dayStr(d.opened), status: d.status,
          flag: "CHARGED OVER THE SALE", amount: d.amount, leakAmt,
          why: "Disputed " + fmtMoney(d.amount) + " against a " + fmtMoney(O.amount) + " order — the excess is the finding." });
        placed = true;
      } else if (d.status === "lost") {
        counts.merits++; verdicts++;
        quiet.merits++; quiet.meritsTotal += d.amount;
        placed = true;
      } else if (d.status === "won") {
        counts.won++; verdicts++;
        quiet.won++; quiet.wonTotal += d.amount; moneyT.wonBack += d.amount;
        placed = true;
      } else if (d.status === "accepted") {
        counts.conceded++; verdicts++;
        quiet.conceded++; quiet.concededTotal += d.amount;
        placed = true;
      } else { // open
        counts.open++; verdicts++;
        moneyT.openOnTable += d.amount;
        const evidence = !!(O && O.refAmt > 0);
        if (evidence) counts.evidenceReady++;
        if (d.amount < S.smallFloor) {
          counts.small++;
          small.push({ id: d.id, order: O.id, amount: d.amount, respondBy: dayStr(d.respondBy), evidence });
        } else {
          let tag = "OPEN", daysLeft = d.respondBy - asOfDay;
          if (d.respondBy < asOfDay && d.responded === null) { tag = "OVERDUE"; counts.overdue++; }
          else if (daysLeft <= S.dueSoonDays) { tag = "DUE SOON"; counts.dueSoon++; }
          actions.push({ id: d.id, order: O.id, amount: d.amount, respondBy: dayStr(d.respondBy), daysLeft, tag, evidence });
        }
        placed = true;
      }
      if (!placed) throw new Error("unplaced dispute " + d.id);
    }

    findings.sort((a, b) => GROUP[a.flag] - GROUP[b.flag]
      || (a.flag === "NO ORDER ON FILE" ? b.amount - a.amount : b.leakAmt - a.leakAmt)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const ARANK = { OVERDUE: 0, "DUE SOON": 1, OPEN: 2 };
    actions.sort((a, b) => ARANK[a.tag] - ARANK[b.tag]
      || (a.respondBy < b.respondBy ? -1 : a.respondBy > b.respondBy ? 1 : 0)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    small.sort((a, b) => b.amount - a.amount || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    // self-audit
    const tieD = counts.kept + counts.held + counts.refusedDisputes === counts.disputeRows;
    const tieO = counts.keptOrders + counts.refusedOrders === counts.orderRows;
    const tieV = verdicts === counts.kept &&
      counts.paidTwice + counts.silence + counts.late + counts.over + counts.merits + counts.won + counts.conceded + counts.open + counts.parked === counts.kept;
    const leakReadd = findings.reduce((s, f) => s + f.leakAmt, 0);
    const tieL = moneyT.paidTwiceLeak + moneyT.silenceLeak + moneyT.lateLeak + moneyT.overLeak === moneyT.leak && leakReadd === moneyT.leak;
    const refShareD = counts.disputeRows ? pctTenths(counts.refusedDisputes, counts.disputeRows) : 0;
    const refShareO = counts.orderRows ? pctTenths(counts.refusedOrders, counts.orderRows) : 0;
    const refOk = refShareD <= 100 && refShareO <= 100;
    const trusted = tieD && tieO && tieV && tieL && refOk;

    const leakPct_tenths = moneyT.disputedTotal ? pctTenths(moneyT.leak, moneyT.disputedTotal) : 0;
    let banner;
    if (!trusted) {
      const reason = !refOk
        ? "too many rows refused (" + fmtPctT(refShareD > refShareO ? refShareD : refShareO) + " of a file). Fix the export and run it again."
        : !tieD || !tieO ? "the row buckets do not tie."
        : !tieV ? "a dispute was judged more than once."
        : "the leak does not re-add to the cent.";
      banner = { level: "bad", title: "DO NOT TRUST THIS AUDIT", text: reason + " Findings are withheld rather than guessed at." };
    } else if (leakPct_tenths > 200) {
      banner = { level: "bad", title: "STOP LOSING BY DEFAULT",
        text: fmtMoney(moneyT.leak) + " of " + fmtMoney(moneyT.disputedTotal) + " in disputes — " + fmtPctT(leakPct_tenths) + " — was preventable: answered too late, never answered, or refunded and then lost anyway." };
    } else {
      banner = { level: "good", title: "No silent losses big enough to shout about",
        text: fmtMoney(moneyT.leak) + " preventable of " + fmtMoney(moneyT.disputedTotal) + " disputed (" + fmtPctT(leakPct_tenths) + ")." };
    }

    const R = { settings: S, counts, money: moneyT, leakPct_tenths,
      asOfDay, asOf: asOfDay === null ? "" : dayStr(asOfDay),
      findings, actions, small, quiet,
      held: P.held, refusedDisputes: P.refusedD, refusedOrders: P.refusedO,
      recon: { tieD, tieO, tieV, tieL, refShareD, refShareO, trusted }, banner };

    if (!trusted && !refOk) { // withheld: refusals + banner only
      R.findings = []; R.actions = []; R.small = [];
      R.quiet = { won: 0, wonTotal: 0, merits: 0, meritsTotal: 0, conceded: 0, concededTotal: 0 };
      const keepC = { disputeRows: counts.disputeRows, orderRows: counts.orderRows,
        held: counts.held, refusedDisputes: counts.refusedDisputes, refusedOrders: counts.refusedOrders };
      for (const k in R.counts) R.counts[k] = 0;
      Object.assign(R.counts, keepC);
      for (const k in R.money) R.money[k] = 0;
      R.leakPct_tenths = 0;
      R.withheld = true;
    }
    return R;
  }

  root.CF = { audit, _money: money, _epochDay: epochDay, _halfUpDiv: halfUpDiv,
    _pctTenths: pctTenths, _fmtMoney: fmtMoney, _fmtPctT: fmtPctT };
})(typeof window !== "undefined" ? window : (typeof module !== "undefined" ? module.exports : this));
