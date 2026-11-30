// Polume Family Fund — table view (admins only): every logged contribution,
// filterable by member and date, with CSV export of the current view or all data.
import { buildEntriesCsv } from "./reports.js";
import {
  sb, $, applyBranding, pngToday, money, monthLabel, esc, fmtDate, msg, fail,
  download, dashboardUrl, initReceiptDialog, receiptCell, wireReceiptButtons,
} from "./common.js";

applyBranding("Table view");
initReceiptDialog();

const state = { me: null, all: [], members: [] };

function show(view) {
  for (const v of ["loading", "blocked", "table"]) $("view-" + v).hidden = v !== view;
}
function blocked(title, text) {
  $("blocked-title").textContent = title;
  $("blocked-text").textContent = text;
  show("blocked");
}

// ---------- auth ----------
let handledUser;
sb.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));

async function handleSession(session) {
  const uid = session?.user?.id ?? null;
  if (uid === handledUser) return;
  handledUser = uid;
  if (!session) {
    $("user-box").hidden = true;
    return blocked("Sign in to see the table view", "Sign in on the dashboard first, then come back here.");
  }
  show("loading");
  const { data, error } = await sb.rpc("whoami");
  if (error || !data?.length) {
    await sb.auth.signOut();
    return blocked("This email isn't on the family list", "Ask an admin to add you, then sign in on the dashboard.");
  }
  state.me = data[0];
  $("user-name").textContent = state.me.full_name;
  $("user-role").textContent = state.me.role;
  $("user-box").hidden = false;
  if (state.me.role !== "admin") {
    return blocked("The table view is for admins", "Individual contributions are private. Your own contributions are on the dashboard.");
  }
  await load();
}
$("sign-out").addEventListener("click", () => sb.auth.signOut());

// ---------- data ----------
const SELECT = "id, member_id, period, paid_on, amount, method, reference, note, receipt_path, created_at, "
  + "member:members!payments_member_id_fkey(full_name, email), confirmer:members!payments_confirmed_by_fkey(full_name)";

async function fetchAllPayments() {
  const rows = [];
  for (let from = 0; ; from += 1000) {          // the API returns at most 1,000 rows per request
    const { data, error } = await sb.from("payments").select(SELECT)
      .order("paid_on", { ascending: false }).order("created_at", { ascending: false })
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function load() {
  try {
    const [pays, mem] = await Promise.all([
      fetchAllPayments(),
      sb.from("members").select("id, full_name, active").order("full_name"),
    ]);
    if (mem.error) throw mem.error;
    state.all = pays;
    state.members = mem.data;
  } catch (err) {
    return fail("Could not load contributions", err);
  }
  $("f-member").innerHTML = `<option value="">All members</option>` + state.members
    .map((m) => `<option value="${m.id}">${esc(m.full_name)}${m.active ? "" : " (inactive)"}</option>`).join("");
  show("table");
  render();
}

// ---------- filters ----------
function currentRows() {
  const member = $("f-member").value, from = $("f-from").value, to = $("f-to").value;
  return state.all.filter((p) =>
    (!member || p.member_id === member) && (!from || p.paid_on >= from) && (!to || p.paid_on <= to));
}
function isoMonthStart(y, m) { return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); }
function isoMonthEnd(y, m) { return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10); }
function quickRange(kind) {
  const [y, m] = pngToday().split("-").map(Number);
  const mi = m - 1;
  switch (kind) {
    case "this-month": return [isoMonthStart(y, mi), isoMonthEnd(y, mi)];
    case "last-month": return [isoMonthStart(y, mi - 1), isoMonthEnd(y, mi - 1)];
    case "last-3": return [isoMonthStart(y, mi - 2), isoMonthEnd(y, mi)];
    case "this-year": return [`${y}-01-01`, `${y}-12-31`];
    default: return ["", ""];
  }
}
function markQuick() {
  const from = $("f-from").value, to = $("f-to").value;
  $("f-quick").querySelectorAll(".chip").forEach((c) => {
    const [a, b] = quickRange(c.dataset.range);
    c.classList.toggle("active", a === from && b === to);
    c.setAttribute("aria-pressed", String(a === from && b === to));
  });
}
$("f-quick").querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
  const [a, b] = quickRange(c.dataset.range);
  $("f-from").value = a;
  $("f-to").value = b;
  render();
}));
for (const id of ["f-member", "f-from", "f-to"]) $(id).addEventListener("change", render);
$("f-clear").addEventListener("click", () => {
  $("f-member").value = ""; $("f-from").value = ""; $("f-to").value = "";
  render();
});

// ---------- render ----------
function describeRange() {
  const from = $("f-from").value, to = $("f-to").value;
  if (!from && !to) return "All time";
  if (from && to) return `${fmtDate(from)} to ${fmtDate(to)}`;
  return from ? `From ${fmtDate(from)}` : `Up to ${fmtDate(to)}`;
}
function render() {
  markQuick();
  const rows = currentRows();
  const total = rows.reduce((a, p) => a + Number(p.amount), 0);
  const people = new Set(rows.map((p) => p.member_id)).size;
  const memberSel = $("f-member");
  const memberName = memberSel.value ? memberSel.selectedOptions[0].textContent : "";

  $("s-people").textContent = String(people);
  $("s-people-sub").textContent = memberName ? `Showing ${memberName} only` : `of ${state.members.filter((m) => m.active).length} active members`;
  $("s-entries").textContent = String(rows.length);
  $("s-entries-sub").textContent = describeRange();
  $("s-total").textContent = money(total);
  $("s-total-sub").textContent = rows.length ? `Average ${money(total / rows.length)} per entry` : "No entries";

  $("entries").innerHTML = rows.length
    ? rows.map((p) => `<tr>
        <td>${esc(p.member?.full_name)}</td>
        <td>${esc(p.confirmer?.full_name ?? "—")}</td>
        <td>${fmtDate(p.paid_on)}<span class="sub">for ${monthLabel(p.period)}${p.method ? ` · ${esc(p.method)}` : ""}</span></td>
        <td class="num">${money(p.amount)}</td>
        <td>${receiptCell(p.receipt_path, `${p.member?.full_name ?? ""} — ${money(p.amount)}, ${fmtDate(p.paid_on)}`) || `<span class="muted small">None</span>`}</td>
      </tr>`).join("")
      + `<tr><td colspan="3"><b>Total</b></td><td class="num"><b>${money(total)}</b></td><td></td></tr>`
    : `<tr><td colspan="5" class="empty">No contributions match these filters. Try a wider date range or clear the filters.</td></tr>`;
  wireReceiptButtons($("entries"));
}

// ---------- export ----------
function exportCsv(rows, label) {
  if (!rows.length) return msg("export-msg", "There's nothing to export — no entries match these filters.", "error");
  const base = dashboardUrl();
  const csv = buildEntriesCsv(rows, (path) => `${base}?receipt=${encodeURIComponent(path)}`);
  download(`polume-family-fund-${label}-${pngToday()}.csv`, new Blob([csv], { type: "text/csv;charset=utf-8" }));
  msg("export-msg", `Exported ${rows.length} ${rows.length === 1 ? "entry" : "entries"}. Receipt links open the dashboard and need an admin sign-in.`, "ok");
}
$("export-view").addEventListener("click", () => exportCsv(currentRows(), "table-view"));
$("export-all").addEventListener("click", () => exportCsv(state.all, "all-contributions"));
