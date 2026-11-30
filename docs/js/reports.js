// Polume Family Fund — report builders (no DOM, so they can be tested on their own).
//   buildSummaryPdf()  → PDF of monthly totals against the family target (no names or amounts per person)
//   buildMemberCsv()   → admin-only CSV of every logged contribution, per member, with receipt links

// ---------- shared helpers ----------
export function moneyText(n, currency = "K") {
  return currency + Number(n || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function monthText(period) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}
const inRange = (period, from, to) => period >= from && period <= to;   // all "YYYY-MM-01" strings

// ---------- PDF: monthly aggregates ----------
// PDFLib: the pdf-lib module (passed in so the browser can load it from a CDN only when needed)
// rows:   monthly_summary() rows already limited to the chosen months
export async function buildSummaryPdf(PDFLib, {
  fundName, currency = "K", target, rows, currentPeriod, generatedOn, generatedBy,
}) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle(`${fundName} — contributions report`);
  doc.setAuthor(fundName);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const W = 595.28, H = 841.89, M = 48;                    // A4, points
  const ink = rgb(0.11, 0.15, 0.15), muted = rgb(0.37, 0.42, 0.43);
  const accent = rgb(0.059, 0.463, 0.431), soft = rgb(0.835, 0.929, 0.914);
  const line = rgb(0.875, 0.89, 0.882), short = rgb(0.725, 0.11, 0.11);
  const money = (n) => moneyText(n, currency);

  let page, y;
  const pages = [];
  const text = (s, x, yy, { size = 10, f = font, color = ink, align = "left", width = 0 } = {}) => {
    const w = f.widthOfTextAtSize(s, size);
    const xx = align === "right" ? x + width - w : align === "center" ? x + (width - w) / 2 : x;
    page.drawText(s, { x: xx, y: yy, size, font: f, color });
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M;
  };

  // --- figures ---
  const months = rows.length;
  const total = rows.reduce((a, r) => a + Number(r.total), 0);
  const targetAll = target * months;
  const met = rows.filter((r) => Number(r.total) >= target).length;
  const avg = months ? total / months : 0;
  const first = rows[0]?.period, last = rows[months - 1]?.period;
  const hasCurrent = rows.some((r) => r.period === currentPeriod);

  // --- header ---
  newPage();
  page.drawRectangle({ x: M, y: y - 26, width: 26, height: 26, color: accent });
  text(fundName.trim().charAt(0).toUpperCase() || "P", M, y - 19, { size: 15, f: bold, color: rgb(1, 1, 1), align: "center", width: 26 });
  text(fundName, M + 36, y - 12, { size: 18, f: bold });
  text("Monthly contributions report", M + 36, y - 27, { size: 11, color: muted });
  y -= 50;
  text(first ? `${monthText(first)} to ${monthText(last)}` : "No months selected", M, y, { size: 11, f: bold });
  y -= 15;
  text(`Generated ${generatedOn}${generatedBy ? ` by ${generatedBy}` : ""}`, M, y, { size: 9, color: muted });
  y -= 28;

  // --- summary tiles ---
  const tiles = [
    ["Total collected", money(total)],
    ["Monthly target", money(target)],
    ["Months target met", `${met} of ${months}`],
    ["Average per month", money(avg)],
  ];
  const gap = 10, tw = (W - 2 * M - gap * 3) / 4, th = 50;
  tiles.forEach(([label, value], i) => {
    const x = M + i * (tw + gap);
    page.drawRectangle({ x, y: y - th, width: tw, height: th, borderColor: line, borderWidth: 1, color: rgb(1, 1, 1) });
    text(label, x + 10, y - 17, { size: 8.5, color: muted });
    text(value, x + 10, y - 37, { size: 13, f: bold });
  });
  y -= th + 14;
  const pctAll = targetAll ? Math.round((total / targetAll) * 100) : 0;
  text(`Across these ${months} month${months === 1 ? "" : "s"} the family collected ${money(total)} of ${money(targetAll)} (${pctAll}% of target).`,
    M, y, { size: 10, color: muted });
  y -= 26;

  // --- table ---
  const cols = [
    { key: "month", label: "Month", w: 112 },
    { key: "collected", label: "Collected", w: 82, align: "right" },
    { key: "progress", label: "Progress to target", w: 150 },
    { key: "diff", label: "Over / short", w: 84, align: "right" },
    { key: "count", label: "Contributors", w: 70, align: "right" },
  ];
  const tableW = cols.reduce((a, c) => a + c.w, 0);
  const rowH = 22;
  const header = () => {
    let x = M;
    page.drawRectangle({ x: M, y: y - rowH + 6, width: tableW, height: rowH, color: soft });
    cols.forEach((c) => {
      text(c.label, x + 6, y - 9, { size: 8.5, f: bold, color: accent, align: c.align, width: c.w - 12 });
      x += c.w;
    });
    y -= rowH;
  };
  const drawRow = (cells, { strong = false, pct = null, shortBy = false } = {}) => {
    if (y < M + 50) { newPage(); header(); }
    let x = M;
    const f = strong ? bold : font;
    cols.forEach((c) => {
      if (c.key === "progress" && pct !== null) {
        const bw = c.w - 52, bx = x + 6, by = y - 9;
        page.drawRectangle({ x: bx, y: by, width: bw, height: 7, color: soft });
        page.drawRectangle({ x: bx, y: by, width: Math.max(0.5, bw * Math.min(1, pct / 100)), height: 7, color: accent });
        text(`${Math.round(pct)}%`, bx + bw + 4, y - 9, { size: 9, f, width: 36, align: "right" });
      } else {
        const color = c.key === "diff" && shortBy ? short : ink;
        text(cells[c.key] ?? "", x + 6, y - 9, { size: 9.5, f, color, align: c.align, width: c.w - 12 });
      }
      x += c.w;
    });
    page.drawLine({ start: { x: M, y: y - rowH + 6 }, end: { x: M + tableW, y: y - rowH + 6 }, thickness: 0.6, color: line });
    y -= rowH;
  };
  const diffText = (d) => (d >= 0 ? "+" : "-") + money(Math.abs(d));

  header();
  if (!months) drawRow({ month: "No months in this range" });
  for (const r of rows) {
    const t = Number(r.total), d = t - target;
    drawRow({
      month: monthText(r.period) + (r.period === currentPeriod ? " *" : ""),
      collected: money(t),
      diff: diffText(d),
      count: String(r.paid_count ?? 0),
    }, { pct: target ? (t / target) * 100 : 0, shortBy: d < 0 });
  }
  if (months) {
    drawRow({ month: "Total", collected: money(total), diff: diffText(total - targetAll), count: "" },
      { strong: true, pct: targetAll ? (total / targetAll) * 100 : 0, shortBy: total < targetAll });
  }
  y -= 8;
  if (hasCurrent) {
    text("* Month still in progress — more contributions may be logged.", M, y, { size: 8.5, color: muted });
    y -= 13;
  }
  text("Contributors = number of family members with at least one contribution logged for that month.", M, y, { size: 8.5, color: muted });

  // --- footer on every page ---
  pages.forEach((p, i) => {
    page = p;
    text("Individual contributions are kept private and are not shown in this report.", M, 28, { size: 8, color: muted });
    text(`Page ${i + 1} of ${pages.length}`, M, 28, { size: 8, color: muted, align: "right", width: W - 2 * M });
  });

  return doc.save();
}

// ---------- CSV: every member's contributions ----------
// members:  all rows from the members table (id, full_name, email, active, created_at)
// payments: ALL payments (used for "total since joining"); rows shown are limited to from..to
// receiptLink(path) → URL for a receipt, or "" when there is none
export function buildMemberCsv({ members, payments, from, to, receiptLink }) {
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // stop spreadsheets treating text as a formula
    return `"${s.replace(/"/g, '""')}"`;
  };
  const num = (n) => Number(n || 0).toFixed(2);

  const header = ["Member", "Email", "Member status", "Added to fund", "Month", "Date received", "Amount (K)",
    "Method", "Reference", "Note", "Confirmed by", "Member total in this report (K)",
    "Member total since joining (K)", "Receipt link"];
  const lines = [header.map(cell).join(",")];

  const byMember = new Map(members.map((m) => [m.id, []]));
  for (const p of payments) byMember.get(p.member_id)?.push(p);

  const sorted = [...members].sort((a, b) => a.full_name.localeCompare(b.full_name));
  let grand = 0, grandAll = 0;
  for (const m of sorted) {
    const all = byMember.get(m.id) ?? [];
    const shown = all.filter((p) => inRange(p.period, from, to))
      .sort((a, b) => a.period.localeCompare(b.period) || String(a.paid_on).localeCompare(String(b.paid_on)));
    const sinceJoining = all.reduce((a, p) => a + Number(p.amount), 0);
    const inReport = shown.reduce((a, p) => a + Number(p.amount), 0);
    grand += inReport; grandAll += sinceJoining;
    const base = [m.full_name, m.email, m.active ? "Active" : "Inactive", String(m.created_at ?? "").slice(0, 10)];
    if (!shown.length) {
      lines.push([...base, "", "", "", "", "", "No contributions logged in this period", "", num(0), num(sinceJoining), ""].map(cell).join(","));
      continue;
    }
    for (const p of shown) {
      lines.push([...base, p.period.slice(0, 7), p.paid_on, num(p.amount), p.method, p.reference, p.note,
        p.confirmer?.full_name, num(inReport), num(sinceJoining), p.receipt_path ? receiptLink(p.receipt_path) : ""]
        .map(cell).join(","));
    }
  }
  lines.push(["ALL MEMBERS", "", "", "", `${from.slice(0, 7)} to ${to.slice(0, 7)}`, "", num(grand), "", "", "", "",
    num(grand), num(grandAll), ""].map(cell).join(","));
  return "﻿" + lines.join("\r\n");   // BOM so Excel reads it as UTF-8
}
