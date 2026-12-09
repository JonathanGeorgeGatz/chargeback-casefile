// The Chargeback Casefile — FIRST BUILD (prompt 1), kept verbatim for the episode.
// It answers the question it was asked — "what did chargebacks cost me this year?" — and only
// that question. Its sins, exactly as the naive build made them:
//   * reads ONLY the disputes file; the orders export is never opened, so a refund followed by a
//     lost dispute — the same sale paid out twice — is invisible to it;
//   * splits on commas and sums every Amount it can parse: the duplicated dispute row is counted
//     twice, and a row whose date is garbage still contributes its dollars;
//   * matches Status by EXACT lowercase string, so "Lost" with a capital L is not counted as a
//     loss anywhere — the win rate comes out flattering;
//   * never reads Respond By or Responded On, so "lost because nobody answered" does not exist.
(function (root) {
  "use strict";
  function rows(text) { return text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(",")); }
  function num(s) { const v = parseFloat(String(s || "").replace(/[$,]/g, "")); return isNaN(v) ? null : v; }

  function audit(disputesCsv) {
    const d = rows(disputesCsv);
    const h = d[0].map(s => s.trim().toLowerCase());
    const i = n => h.indexOf(n);
    let total = 0, nRows = 0, won = 0, lost = 0, wonAmt = 0, fees = 0;
    for (let r = 1; r < d.length; r++) {
      const row = d[r];
      const amt = num(row[i("amount")]);
      if (amt === null) continue;                 // silently skipped
      nRows++; total += amt;
      fees += num(row[i("fee")]) || 0;
      const st = (row[i("status")] || "").trim(); // EXACT match — "Lost" slips through
      if (st === "won") { won++; wonAmt += amt; }
      if (st === "lost") lost++;
    }
    const closed = won + lost;
    const winRate = closed ? won / closed * 100 : 0;
    return {
      disputes: nRows, total: +total.toFixed(2), fees: +fees.toFixed(2),
      won, lost, winRate: +winRate.toFixed(1), wonAmt: +wonAmt.toFixed(2),
      verdict: "You had " + nRows + " disputes worth $" + total.toFixed(2) +
        ". You won " + won + " of the " + closed + " that closed — a " + winRate.toFixed(1) +
        "% win rate, which is right around what merchants typically manage. Chargebacks are a cost of doing business; build them into your prices."
    };
  }
  root.CF_V1 = { audit };
})(typeof window !== "undefined" ? window : (typeof module !== "undefined" ? module.exports : this));
