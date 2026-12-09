#!/usr/bin/env python3
"""Independent second implementation of the Chargeback Casefile's rules (shares no code with the
tool). Reads disputes.csv + orders.csv, prints a JSON report in the same shape as engine.js's
audit(). Integer cents, epoch days, half-up integer percent."""
import csv, io, json, re, sys
from datetime import date

DEF = {"windowDays": 7, "dueSoonDays": 7, "smallFloor": 0}
MONEY = re.compile(r"^\s*\$?\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$")
DATE = re.compile(r"^\s*(\d{4})-(\d{2})-(\d{2})\s*$")
EPOCH = date(1970, 1, 1).toordinal()
DIM = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def half_up_div(a, b):
    return (2 * a + b) // (2 * b)


def pct_tenths(part, base):
    return half_up_div(part * 1000, base)


def money(s):
    m = MONEY.match(s or "")
    if not m:
        return None
    frac = m.group(2) or ""
    f = int(frac) * 10 if len(frac) == 1 else (int(frac) if frac else 0)
    return int(m.group(1).replace(",", "")) * 100 + f


def epoch_day(s):
    m = DATE.match(s or "")
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if mo < 1 or mo > 12:
        return None
    leap = (y % 4 == 0 and y % 100 != 0) or y % 400 == 0
    dim = 29 if (mo == 2 and leap) else DIM[mo - 1]
    if d < 1 or d > dim:
        return None
    return date(y, mo, d).toordinal() - EPOCH


def day_str(ed):
    return date.fromordinal(ed + EPOCH).isoformat()


def fmt_money(c):
    sign = "-$" if c < 0 else "$"
    return sign + format(abs(c) / 100, ",.2f")


def fmt_pct_t(t):
    return f"{t // 10}.{t % 10}%"


def fold(s):
    return (s or "").strip().lower()


def audit(disputes_csv, orders_csv, settings=None):
    S = dict(DEF)
    S.update(settings or {})
    refused_d, refused_o, held = [], [], []
    dr = [r for r in csv.reader(io.StringIO(disputes_csv)) if len(r) > 1 or (r and r[0].strip())]
    orr = [r for r in csv.reader(io.StringIO(orders_csv)) if len(r) > 1 or (r and r[0].strip())]
    dh = [c.strip().lower() for c in dr[0]]
    oh = [c.strip().lower() for c in orr[0]]
    di = {n: dh.index(n) for n in dh}
    oi = {n: oh.index(n) for n in oh}

    orders = {}
    order_rows = 0
    for ln, row in enumerate(orr[1:], start=2):
        order_rows += 1
        g = lambda n: (row[oi[n]] if oi[n] < len(row) else "").strip()
        oid = g("order")
        if not oid:
            refused_o.append({"line": ln, "id": "(blank)", "reason": "no order id"}); continue
        if fold(oid) in orders:
            refused_o.append({"line": ln, "id": oid, "reason": "duplicate order id — the first row was kept"}); continue
        day = epoch_day(g("date"))
        if day is None:
            refused_o.append({"line": ln, "id": oid, "reason": "date unreadable: “" + g("date") + "”"}); continue
        amt = money(g("amount"))
        if amt is None or amt < 1:
            refused_o.append({"line": ln, "id": oid, "reason": "amount unreadable: “" + g("amount") + "”"}); continue
        ref_on_s, ref_amt_s = g("refunded on"), g("refund amount")
        ref_on, ref_amt = None, 0
        if ref_on_s:
            ref_on = epoch_day(ref_on_s)
            if ref_on is None:
                refused_o.append({"line": ln, "id": oid, "reason": "refund date unreadable: “" + ref_on_s + "”"}); continue
            ref_amt = money(ref_amt_s)
            if ref_amt is None or ref_amt < 1:
                refused_o.append({"line": ln, "id": oid, "reason": "a refund date with no readable refund amount"}); continue
        elif ref_amt_s and money(ref_amt_s) != 0:
            refused_o.append({"line": ln, "id": oid, "reason": "a refund amount with no refund date"}); continue
        orders[fold(oid)] = {"id": oid, "day": day, "amount": amt, "refOn": ref_on, "refAmt": ref_amt}

    disputes = []
    seen = set()
    dispute_rows = 0
    for ln, row in enumerate(dr[1:], start=2):
        dispute_rows += 1
        g = lambda n: (row[di[n]] if di[n] < len(row) else "").strip()
        did = g("dispute")
        if not did:
            refused_d.append({"line": ln, "id": "(blank)", "reason": "no dispute id"}); continue
        if fold(did) in seen:
            held.append({"line": ln, "id": did}); continue
        opened = epoch_day(g("opened"))
        if opened is None:
            refused_d.append({"line": ln, "id": did, "reason": "opened date unreadable: “" + g("opened") + "”"}); continue
        amt = money(g("amount"))
        if amt is None or amt < 1:
            refused_d.append({"line": ln, "id": did, "reason": "amount unreadable: “" + g("amount") + "”"}); continue
        status = fold(g("status"))
        if status not in ("open", "won", "lost", "accepted"):
            refused_d.append({"line": ln, "id": did, "reason": "status unreadable: “" + g("status") + "”"}); continue
        respond_by = epoch_day(g("respond by"))
        if respond_by is None:
            refused_d.append({"line": ln, "id": did, "reason": "respond-by date unreadable: “" + g("respond by") + "”"}); continue
        responded_s = g("responded on")
        responded = None
        if responded_s:
            responded = epoch_day(responded_s)
            if responded is None:
                refused_d.append({"line": ln, "id": did, "reason": "responded-on date unreadable: “" + responded_s + "”"}); continue
        fee_s = g("fee")
        fee = 0
        if fee_s:
            fee = money(fee_s)
            if fee is None:
                refused_d.append({"line": ln, "id": did, "reason": "fee unreadable: “" + fee_s + "”"}); continue
        seen.add(fold(did))
        disputes.append({"id": did, "opened": opened, "order": g("order"), "amount": amt,
                         "status": status, "respondBy": respond_by, "responded": responded, "fee": fee})

    as_of = None
    for o in orders.values():
        if as_of is None or o["day"] > as_of:
            as_of = o["day"]
        if o["refOn"] is not None and o["refOn"] > as_of:
            as_of = o["refOn"]
    for d in disputes:
        if as_of is None or d["opened"] > as_of:
            as_of = d["opened"]
        if d["responded"] is not None and d["responded"] > as_of:
            as_of = d["responded"]

    findings, actions, small = [], [], []
    quiet = {"won": 0, "wonTotal": 0, "merits": 0, "meritsTotal": 0, "conceded": 0, "concededTotal": 0}
    counts = {"disputeRows": dispute_rows, "orderRows": order_rows, "kept": len(disputes),
              "held": len(held), "refusedDisputes": len(refused_d), "refusedOrders": len(refused_o),
              "keptOrders": len(orders), "paidTwice": 0, "silence": 0, "late": 0, "over": 0,
              "merits": 0, "won": 0, "conceded": 0, "open": 0, "parked": 0, "overdue": 0,
              "dueSoon": 0, "small": 0, "evidenceReady": 0}
    mon = {"disputedTotal": 0, "leak": 0, "paidTwiceLeak": 0, "silenceLeak": 0, "lateLeak": 0,
           "overLeak": 0, "feesPaid": 0, "wonBack": 0, "openOnTable": 0, "parkedTotal": 0}
    verdicts = 0
    GROUP = {"PAID TWICE": 0, "LOST BY SILENCE": 1, "ANSWERED LATE": 2, "CHARGED OVER THE SALE": 3, "NO ORDER ON FILE": 4}

    for d in disputes:
        mon["disputedTotal"] += d["amount"]
        mon["feesPaid"] += d["fee"]
        O = orders.get(fold(d["order"])) if d["order"].strip() else None
        refund_counts = bool(O and O["refAmt"] > 0 and (O["refOn"] <= d["opened"] or O["refOn"] <= d["opened"] + S["windowDays"]))
        if O is None:
            counts["parked"] += 1; verdicts += 1
            mon["parkedTotal"] += d["amount"]
            findings.append({"id": d["id"], "order": d["order"].strip() or "—", "opened": day_str(d["opened"]),
                             "status": d["status"], "flag": "NO ORDER ON FILE", "amount": d["amount"], "leakAmt": 0,
                             "why": "Order “" + (d["order"].strip() or "—") + "” is on no kept order row."})
        elif d["status"] in ("lost", "accepted") and refund_counts:
            leak_amt = min(d["amount"], O["refAmt"])
            counts["paidTwice"] += 1; verdicts += 1
            mon["paidTwiceLeak"] += leak_amt; mon["leak"] += leak_amt
            findings.append({"id": d["id"], "order": O["id"], "opened": day_str(d["opened"]),
                             "status": d["status"], "flag": "PAID TWICE", "amount": d["amount"], "leakAmt": leak_amt,
                             "why": "Refunded " + fmt_money(O["refAmt"]) + " on " + day_str(O["refOn"]) + ", then the dispute finished " + d["status"] + " — one sale went out the door twice."})
        elif d["status"] in ("lost", "accepted") and d["responded"] is None:
            if d["status"] == "lost":
                counts["silence"] += 1; verdicts += 1
                mon["silenceLeak"] += d["amount"]; mon["leak"] += d["amount"]
                findings.append({"id": d["id"], "order": O["id"], "opened": day_str(d["opened"]),
                                 "status": d["status"], "flag": "LOST BY SILENCE", "amount": d["amount"], "leakAmt": d["amount"],
                                 "why": "Lost with no response on file. The deadline was " + day_str(d["respondBy"]) + "."})
            else:
                counts["conceded"] += 1; verdicts += 1
                quiet["conceded"] += 1; quiet["concededTotal"] += d["amount"]
        elif d["status"] == "lost" and d["responded"] is not None and d["responded"] > d["respondBy"]:
            n = d["responded"] - d["respondBy"]
            counts["late"] += 1; verdicts += 1
            mon["lateLeak"] += d["amount"]; mon["leak"] += d["amount"]
            findings.append({"id": d["id"], "order": O["id"], "opened": day_str(d["opened"]),
                             "status": d["status"], "flag": "ANSWERED LATE", "amount": d["amount"], "leakAmt": d["amount"],
                             "why": "Answered " + day_str(d["responded"]) + ", " + str(n) + (" day" if n == 1 else " days") + " past the " + day_str(d["respondBy"]) + " deadline."})
        elif d["status"] == "lost" and d["amount"] > O["amount"]:
            leak_amt = d["amount"] - O["amount"]
            counts["over"] += 1; verdicts += 1
            mon["overLeak"] += leak_amt; mon["leak"] += leak_amt
            findings.append({"id": d["id"], "order": O["id"], "opened": day_str(d["opened"]),
                             "status": d["status"], "flag": "CHARGED OVER THE SALE", "amount": d["amount"], "leakAmt": leak_amt,
                             "why": "Disputed " + fmt_money(d["amount"]) + " against a " + fmt_money(O["amount"]) + " order — the excess is the finding."})
        elif d["status"] == "lost":
            counts["merits"] += 1; verdicts += 1
            quiet["merits"] += 1; quiet["meritsTotal"] += d["amount"]
        elif d["status"] == "won":
            counts["won"] += 1; verdicts += 1
            quiet["won"] += 1; quiet["wonTotal"] += d["amount"]; mon["wonBack"] += d["amount"]
        elif d["status"] == "accepted":
            counts["conceded"] += 1; verdicts += 1
            quiet["conceded"] += 1; quiet["concededTotal"] += d["amount"]
        else:  # open
            counts["open"] += 1; verdicts += 1
            mon["openOnTable"] += d["amount"]
            evidence = bool(O and O["refAmt"] > 0)
            if evidence:
                counts["evidenceReady"] += 1
            if d["amount"] < S["smallFloor"]:
                counts["small"] += 1
                small.append({"id": d["id"], "order": O["id"], "amount": d["amount"],
                              "respondBy": day_str(d["respondBy"]), "evidence": evidence})
            else:
                tag, days_left = "OPEN", d["respondBy"] - as_of
                if d["respondBy"] < as_of and d["responded"] is None:
                    tag = "OVERDUE"; counts["overdue"] += 1
                elif days_left <= S["dueSoonDays"]:
                    tag = "DUE SOON"; counts["dueSoon"] += 1
                actions.append({"id": d["id"], "order": O["id"], "amount": d["amount"],
                                "respondBy": day_str(d["respondBy"]), "daysLeft": days_left, "tag": tag, "evidence": evidence})

    findings.sort(key=lambda f: (GROUP[f["flag"]],
                                 -(f["amount"] if f["flag"] == "NO ORDER ON FILE" else f["leakAmt"]),
                                 f["id"]))
    ARANK = {"OVERDUE": 0, "DUE SOON": 1, "OPEN": 2}
    actions.sort(key=lambda a: (ARANK[a["tag"]], a["respondBy"], a["id"]))
    small.sort(key=lambda s2: (-s2["amount"], s2["id"]))

    tie_d = counts["kept"] + counts["held"] + counts["refusedDisputes"] == counts["disputeRows"]
    tie_o = counts["keptOrders"] + counts["refusedOrders"] == counts["orderRows"]
    tie_v = verdicts == counts["kept"] and (counts["paidTwice"] + counts["silence"] + counts["late"] + counts["over"]
            + counts["merits"] + counts["won"] + counts["conceded"] + counts["open"] + counts["parked"] == counts["kept"])
    leak_readd = sum(f["leakAmt"] for f in findings)
    tie_l = (mon["paidTwiceLeak"] + mon["silenceLeak"] + mon["lateLeak"] + mon["overLeak"] == mon["leak"]) and leak_readd == mon["leak"]
    ref_share_d = pct_tenths(counts["refusedDisputes"], counts["disputeRows"]) if counts["disputeRows"] else 0
    ref_share_o = pct_tenths(counts["refusedOrders"], counts["orderRows"]) if counts["orderRows"] else 0
    ref_ok = ref_share_d <= 100 and ref_share_o <= 100
    trusted = tie_d and tie_o and tie_v and tie_l and ref_ok

    leak_pct = pct_tenths(mon["leak"], mon["disputedTotal"]) if mon["disputedTotal"] else 0
    if not trusted:
        if not ref_ok:
            reason = "too many rows refused (" + fmt_pct_t(max(ref_share_d, ref_share_o)) + " of a file). Fix the export and run it again."
        elif not tie_d or not tie_o:
            reason = "the row buckets do not tie."
        elif not tie_v:
            reason = "a dispute was judged more than once."
        else:
            reason = "the leak does not re-add to the cent."
        banner = {"level": "bad", "title": "DO NOT TRUST THIS AUDIT",
                  "text": reason + " Findings are withheld rather than guessed at."}
    elif leak_pct > 200:
        banner = {"level": "bad", "title": "STOP LOSING BY DEFAULT",
                  "text": fmt_money(mon["leak"]) + " of " + fmt_money(mon["disputedTotal"]) + " in disputes — " + fmt_pct_t(leak_pct) + " — was preventable: answered too late, never answered, or refunded and then lost anyway."}
    else:
        banner = {"level": "good", "title": "No silent losses big enough to shout about",
                  "text": fmt_money(mon["leak"]) + " preventable of " + fmt_money(mon["disputedTotal"]) + " disputed (" + fmt_pct_t(leak_pct) + ")."}

    R = {"settings": S, "counts": counts, "money": mon, "leakPct_tenths": leak_pct,
         "asOfDay": as_of, "asOf": "" if as_of is None else day_str(as_of),
         "findings": findings, "actions": actions, "small": small, "quiet": quiet,
         "held": held, "refusedDisputes": refused_d, "refusedOrders": refused_o,
         "recon": {"tieD": tie_d, "tieO": tie_o, "tieV": tie_v, "tieL": tie_l,
                   "refShareD": ref_share_d, "refShareO": ref_share_o, "trusted": trusted},
         "banner": banner}
    if not trusted and not ref_ok:
        R["findings"] = []; R["actions"] = []; R["small"] = []
        R["quiet"] = {"won": 0, "wonTotal": 0, "merits": 0, "meritsTotal": 0, "conceded": 0, "concededTotal": 0}
        keep_c = {k: counts[k] for k in ("disputeRows", "orderRows", "held", "refusedDisputes", "refusedOrders")}
        for k in R["counts"]:
            R["counts"][k] = 0
        R["counts"].update(keep_c)
        for k in R["money"]:
            R["money"][k] = 0
        R["leakPct_tenths"] = 0
        R["withheld"] = True
    return R


if __name__ == "__main__":
    dcsv = open(sys.argv[1]).read()
    ocsv = open(sys.argv[2]).read()
    st = json.loads(sys.argv[3]) if len(sys.argv) > 3 else None
    print(json.dumps(audit(dcsv, ocsv, st), indent=1))
