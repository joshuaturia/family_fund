// Polume Family Fund dashboard — plain JavaScript, no build step.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, CURRENCY, FUND_NAME, LOGO_TEXT } from "./config.js";
import { buildSummaryPdf, buildMemberCsv } from "./reports.js";

const PDF_LIB_URL = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm";   // loaded only when a PDF is made

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);

// Branding from config.js
$("logo-mark").textContent = LOGO_TEXT;
$("fund-name").textContent = FUND_NAME;
document.title = FUND_NAME;

// A receipt link from the CSV report (…/?receipt=<path>). Remember it so it
// still opens after signing in, then tidy the address bar.
const PENDING_RECEIPT = "fund-pending-receipt";
{
  const r = new URLSearchParams(location.search).get("receipt");
  if (r) {
    try { localStorage.setItem(PENDING_RECEIPT, r); } catch { /* storage blocked: link won't survive sign-in */ }
    history.replaceState(null, "", location.pathname + location.hash);
  }
}
function takePendingReceipt() {
  try {
    const r = localStorage.getItem(PENDING_RECEIPT);
    localStorage.removeItem(PENDING_RECEIPT);
    return r;
  } catch { return null; }
}

const state = {
  me: null,            // { id, full_name, role }
  settings: null,      // { fund_name, monthly_target, start_month }
  period: pngToday().slice(0, 7) + "-01",
  summary: [],
  status: [],
  filter: "all",
  members: [],
};

// ---------- helpers ----------
function pngToday() {               // YYYY-MM-DD in Port Moresby (UTC+10)
  return new Date(Date.now() + 10 * 3600 * 1000).toISOString().slice(0, 10);
}
function money(n) {
  return CURRENCY + Number(n || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function monthLabel(p, short = false) {
  const [y, m] = p.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB",
    short ? { month: "short", timeZone: "UTC" } : { month: "long", year: "numeric", timeZone: "UTC" });
}
function shiftMonth(p, delta) {
  const [y, m] = p.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtDate(d) {
  return d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
}
function show(view) {
  for (const v of ["loading", "login", "dash"]) $("view-" + v).hidden = v !== view;
  $("month-nav").hidden = view !== "dash";
}
function msg(id, text, kind = "") {
  const el = $(id);
  el.textContent = text;
  el.className = "msg " + kind;
}
function fail(context, error) {
  console.error(context, error);
  alert(`${context}: ${error?.message ?? error}`);
}

// ---------- receipts (Supabase Storage, private bucket) ----------
const RECEIPTS = "receipts";
const MAX_RECEIPT = 5 * 1024 * 1024;

// Shrink big photos/screenshots to max 1600px JPEG so they stay small.
async function prepareReceipt(file) {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 800 * 1024) return file;
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
    return blob ? new File([blob], "receipt.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;   // e.g. HEIC on browsers that can't decode it — upload as-is
  }
}

async function uploadReceipt(memberId, paymentId, file) {
  const f = await prepareReceipt(file);
  if (f.size > MAX_RECEIPT) throw new Error("That file is over 5 MB. Try a screenshot instead of the original photo.");
  const ext = (f.name.split(".").pop() || "jpg").toLowerCase();
  const path = `${memberId}/${paymentId}.${ext}`;
  const { error } = await sb.storage.from(RECEIPTS).upload(path, f, { upsert: true, contentType: f.type || undefined });
  if (error) throw error;
  return path;
}

async function showReceipt(path, title) {
  const dlg = $("receipt-dialog");
  $("receipt-title").textContent = title || "Receipt";
  $("receipt-body").innerHTML = `<p class="muted">Loading…</p>`;
  $("receipt-open").hidden = true;
  dlg.showModal();
  const { data, error } = await sb.storage.from(RECEIPTS).createSignedUrl(path, 300);
  if (error) {
    $("receipt-body").innerHTML = `<p class="msg error">Could not open this receipt: ${esc(error.message)}</p>`;
    return;
  }
  const url = data.signedUrl;
  $("receipt-body").innerHTML = /\.pdf$/i.test(path)
    ? `<iframe src="${esc(url)}" title="Receipt PDF"></iframe>`
    : /\.(heic|heif)$/i.test(path)
      ? `<p class="muted">This photo format can't be shown here — use "Open full size".</p>`
      : `<img src="${esc(url)}" alt="${esc(title || "Receipt")}">`;
  $("receipt-open").href = url;
  $("receipt-open").hidden = false;
}
$("receipt-close").addEventListener("click", () => $("receipt-dialog").close());
$("receipt-dialog").addEventListener("click", (e) => { if (e.target.id === "receipt-dialog") e.target.close(); });

function receiptCell(path, title) {
  return path ? `<button type="button" class="link" data-receipt="${esc(path)}" data-title="${esc(title)}">View</button>` : "";
}
function wireReceiptButtons(root) {
  root.querySelectorAll("[data-receipt]").forEach((b) =>
    b.addEventListener("click", () => showReceipt(b.dataset.receipt, b.dataset.title)));
}

// ---------- auth ----------
let handledUser;   // avoid re-loading on token refreshes

sb.auth.onAuthStateChange((_event, session) => {
  // Defer so Supabase calls don't run inside the auth callback.
  setTimeout(() => handleSession(session), 0);
});

async function handleSession(session) {
  const uid = session?.user?.id ?? null;
  if (uid === handledUser) return;
  handledUser = uid;

  if (!session) {
    state.me = null;
    $("user-box").hidden = true;
    show("login");
    return;
  }

  show("loading");
  const { data, error } = await sb.rpc("whoami");
  if (error || !data?.length) {
    await sb.auth.signOut();
    show("login");
    msg("login-msg", "That email isn't on the family list (or has been deactivated). Please ask an admin to add you.", "error");
    return;
  }
  state.me = data[0];
  $("user-name").textContent = state.me.full_name;
  $("user-role").textContent = state.me.role;
  $("user-box").hidden = false;
  $("admin").hidden = state.me.role !== "admin";
  document.querySelectorAll(".admin-only").forEach((el) => { el.hidden = state.me.role !== "admin"; });

  const s = await sb.from("settings").select("*").single();
  if (s.error) return fail("Could not load settings", s.error);
  state.settings = s.data;

  show("dash");
  await refresh();

  const pending = takePendingReceipt();
  if (pending) showReceipt(pending, "Receipt");
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter;
  const email = $("login-email").value.trim().toLowerCase();
  btn.disabled = true;
  msg("login-msg", "Sending…");
  const { error } = await sb.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: location.origin + location.pathname },
  });
  btn.disabled = false;
  if (!error) {
    msg("login-msg", `Check ${email} for a sign-in link (look in Spam too). Open it on this device.`, "ok");
  } else if (/database error|not on the family/i.test(error.message)) {
    msg("login-msg", "That email isn't on the family list. Please ask an admin to add you.", "error");
  } else if (error.status === 429) {
    msg("login-msg", "Too many requests — please wait a minute and try again.", "error");
  } else {
    msg("login-msg", error.message, "error");
  }
});

$("sign-out").addEventListener("click", () => sb.auth.signOut());

// ---------- month navigation ----------
function setPeriod(p) {
  state.period = p;
  refresh();
}
$("prev-month").addEventListener("click", () => setPeriod(shiftMonth(state.period, -1)));
$("next-month").addEventListener("click", () => setPeriod(shiftMonth(state.period, 1)));
$("month-pick").addEventListener("change", (e) => { if (e.target.value) setPeriod(e.target.value + "-01"); });

// ---------- load + render ----------
async function refresh() {
  $("month-pick").value = state.period.slice(0, 7);
  $("month-title").textContent = monthLabel(state.period);

  const [sum, stat, mine] = await Promise.all([
    sb.rpc("monthly_summary"),
    sb.rpc("month_status", { p_period: state.period }),
    sb.from("payments").select("period, amount, paid_on, method, receipt_path")
      .eq("member_id", state.me.id).order("paid_on", { ascending: false }),
  ]);
  if (sum.error) return fail("Could not load monthly totals", sum.error);
  if (stat.error) return fail("Could not load payment status", stat.error);
  if (mine.error) return fail("Could not load your payments", mine.error);

  state.summary = sum.data;
  state.status = stat.data;
  renderKpis();
  renderChart();
  renderStatus();
  renderMine(mine.data);
  fillReportRange();
  if (state.me.role === "admin") await loadAdmin();
}

function renderKpis() {
  const target = Number(state.settings.monthly_target);
  const row = state.summary.find((r) => r.period === state.period);
  const collected = Number(row?.total ?? 0);
  const pct = target ? (collected / target) * 100 : 0;
  const remaining = target - collected;
  const contributed = state.status.filter((s) => s.status === "paid").length;
  const total = state.summary.reduce((a, r) => a + Number(r.total), 0);

  $("kpi-collected").textContent = money(collected);
  $("kpi-meter").style.width = Math.min(100, pct) + "%";
  $("kpi-target").textContent = remaining > 0
    ? `${Math.round(pct)}% of the ${money(target)} target · ${money(remaining)} still needed`
    : `Target of ${money(target)} reached (${Math.round(pct)}%)`;
  $("kpi-paid").textContent = `${contributed} / ${state.status.length}`;
  $("kpi-partial").textContent = "have contributed this month";
  $("kpi-total").textContent = money(total);
  $("kpi-since").textContent = `Since ${monthLabel(state.settings.start_month)}`;
}

function renderChart() {
  const rows = state.summary.slice(-12);
  const el = $("chart");
  if (!rows.length) { el.innerHTML = `<p class="empty">No months yet.</p>`; return; }
  const max = Math.max(...rows.map((r) => Math.max(Number(r.total), Number(r.target_total))), 1);
  el.innerHTML = rows.map((r) => {
    const h = (Number(r.total) / max) * 100;
    const t = (Number(r.target_total) / max) * 100;
    return `<button type="button" class="bar-col ${r.period === state.period ? "selected" : ""}" data-period="${r.period}"
              title="${esc(monthLabel(r.period))}: ${money(r.total)} of ${money(r.target_total)} · ${r.paid_count} contributed">
        <span class="bar-track">
          <span class="bar-target" style="bottom:${t}%"></span>
          <span class="bar" style="height:${h}%"></span>
          <span class="bar-val" style="bottom:${h}%">${Number(r.total) ? money(r.total).replace(/\.00$/, "") : ""}</span>
        </span>
        <span class="bar-label">${monthLabel(r.period, true)}</span>
      </button>`;
  }).join("");
  el.querySelectorAll(".bar-col").forEach((b) => b.addEventListener("click", () => setPeriod(b.dataset.period)));
}

// "paid" = at least one contribution logged for the month (any amount).
const STATUS_TEXT = { paid: "Contributed", unpaid: "Not yet" };

function renderStatus() {
  const counts = { all: state.status.length, paid: 0, unpaid: 0 };
  state.status.forEach((s) => { if (s.status in counts) counts[s.status]++; });
  $("status-filter").innerHTML = ["all", "paid", "unpaid"].map((f) =>
    `<button type="button" class="chip ${state.filter === f ? "active" : ""}" data-f="${f}">
       ${f === "all" ? "All" : STATUS_TEXT[f]} (${counts[f]})</button>`).join("");
  $("status-filter").querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => { state.filter = c.dataset.f; renderStatus(); }));

  const list = state.status.filter((s) => state.filter === "all" || s.status === state.filter);
  $("status-list").innerHTML = list.length
    ? list.map((s) => `<li class="${s.is_me ? "me" : ""}">
        <span>${esc(s.full_name)}${s.is_me ? " (you)" : ""}</span>
        <span class="pill ${s.status}">${STATUS_TEXT[s.status]}</span></li>`).join("")
    : `<li class="empty">Nobody here.</li>`;
}

function renderMine(rows) {
  const total = rows.reduce((a, r) => a + Number(r.amount), 0);
  $("my-payments").innerHTML = rows.length
    ? rows.map((r) => `<tr><td>${monthLabel(r.period)}</td><td>${fmtDate(r.paid_on)}</td>
        <td>${esc(r.method)}</td><td class="num">${money(r.amount)}</td>
        <td>${receiptCell(r.receipt_path, "My receipt — " + monthLabel(r.period))}</td></tr>`).join("")
      + `<tr><td colspan="3"><b>Total contributed</b></td><td class="num"><b>${money(total)}</b></td><td></td></tr>`
    : `<tr><td colspan="5" class="empty">No confirmed payments yet.</td></tr>`;
  wireReceiptButtons($("my-payments"));
}

// ---------- admin ----------
async function loadAdmin() {
  const [mem, pays] = await Promise.all([
    sb.from("members").select("*").order("full_name"),
    sb.from("payments")
      .select("id, member_id, amount, paid_on, method, reference, note, receipt_path, member:members!payments_member_id_fkey(full_name), confirmer:members!payments_confirmed_by_fkey(full_name)")
      .eq("period", state.period).order("paid_on"),
  ]);
  if (mem.error) return fail("Could not load members", mem.error);
  if (pays.error) return fail("Could not load payments", pays.error);
  state.members = mem.data;

  // payment form defaults
  const sel = $("pay-member");
  const keep = sel.value;
  sel.innerHTML = `<option value="">Choose…</option>` + state.members.filter((m) => m.active)
    .map((m) => `<option value="${m.id}">${esc(m.full_name)}</option>`).join("");
  sel.value = keep;
  $("pay-period").value = state.period.slice(0, 7);
  if (!$("pay-date").value) $("pay-date").value = pngToday();

  // payments this month
  $("admin-month").textContent = monthLabel(state.period);
  const total = pays.data.reduce((a, p) => a + Number(p.amount), 0);
  $("month-payments").innerHTML = pays.data.length
    ? pays.data.map((p) => `<tr>
        <td>${esc(p.member?.full_name)}</td>
        <td>${fmtDate(p.paid_on)}<div class="muted small">by ${esc(p.confirmer?.full_name ?? "—")}</div></td>
        <td>${esc(p.method)}${p.reference ? `<div class="muted small">${esc(p.reference)}</div>` : ""}${p.note ? `<div class="muted small">${esc(p.note)}</div>` : ""}</td>
        <td class="num">${money(p.amount)}</td>
        <td>${p.receipt_path
          ? receiptCell(p.receipt_path, `${p.member?.full_name ?? ""} — ${money(p.amount)}, ${fmtDate(p.paid_on)}`)
          : `<label class="link">Attach<input type="file" hidden accept="image/*,application/pdf" data-attach="${p.id}" data-member="${p.member_id}"></label>`}</td>
        <td><button type="button" class="btn danger" data-del="${p.id}" data-path="${esc(p.receipt_path ?? "")}" data-desc="${esc(money(p.amount) + " from " + (p.member?.full_name ?? ""))}">Delete</button></td>
      </tr>`).join("") + `<tr><td colspan="3"><b>Total</b></td><td class="num"><b>${money(total)}</b></td><td colspan="2"></td></tr>`
    : `<tr><td colspan="6" class="empty">No payments recorded for this month.</td></tr>`;
  wireReceiptButtons($("month-payments"));
  $("month-payments").querySelectorAll("[data-attach]").forEach((inp) => inp.addEventListener("change", async () => {
    const file = inp.files[0];
    if (!file) return;
    try {
      const path = await uploadReceipt(inp.dataset.member, inp.dataset.attach, file);
      const { error } = await sb.from("payments").update({ receipt_path: path }).eq("id", inp.dataset.attach);
      if (error) throw error;
      refresh();
    } catch (err) {
      fail("Receipt upload failed", err);
    }
  }));
  $("month-payments").querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Delete payment of ${b.dataset.desc}?`)) return;
    const { error } = await sb.from("payments").delete().eq("id", b.dataset.del);
    if (error) return fail("Delete failed", error);
    if (b.dataset.path) await sb.storage.from(RECEIPTS).remove([b.dataset.path]);
    refresh();
  }));

  // members table
  $("members-table").innerHTML = state.members.map((m) => `<tr>
      <td>${esc(m.full_name)}</td>
      <td>${esc(m.email)}</td>
      <td><select data-role="${m.id}" ${m.id === state.me.id ? "disabled title=\"You can't change your own role\"" : ""}>
            <option value="member" ${m.role === "member" ? "selected" : ""}>Member</option>
            <option value="admin" ${m.role === "admin" ? "selected" : ""}>Admin</option></select></td>
      <td><input type="checkbox" data-active="${m.id}" ${m.active ? "checked" : ""} ${m.id === state.me.id ? "disabled" : ""} aria-label="Active"></td>
    </tr>`).join("");
  $("members-table").querySelectorAll("[data-role]").forEach((el) => el.addEventListener("change", () =>
    updateMember(el.dataset.role, { role: el.value })));
  $("members-table").querySelectorAll("[data-active]").forEach((el) => el.addEventListener("change", () =>
    updateMember(el.dataset.active, { active: el.checked })));
}

async function updateMember(id, patch) {
  const { error } = await sb.from("members").update(patch).eq("id", id);
  if (error) return fail("Update failed", error);
  refresh();
}

$("pay-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter;
  const row = {
    member_id: $("pay-member").value,
    period: $("pay-period").value + "-01",
    amount: Number($("pay-amount").value),
    paid_on: $("pay-date").value,
    method: $("pay-method").value,
    reference: $("pay-ref").value.trim() || null,
    note: $("pay-note").value.trim() || null,
    confirmed_by: state.me.id,
  };
  if (!row.member_id) return msg("pay-msg", "Choose a family member.", "error");
  const file = $("pay-file").files[0];
  row.id = crypto.randomUUID();
  btn.disabled = true;
  try {
    if (file) {
      msg("pay-msg", "Uploading receipt…");
      row.receipt_path = await uploadReceipt(row.member_id, row.id, file);
    }
    const { error } = await sb.from("payments").insert(row);
    if (error) {
      if (row.receipt_path) await sb.storage.from(RECEIPTS).remove([row.receipt_path]);
      throw error;
    }
  } catch (err) {
    btn.disabled = false;
    return msg("pay-msg", err.message ?? String(err), "error");
  }
  btn.disabled = false;
  const name = state.members.find((m) => m.id === row.member_id)?.full_name;
  msg("pay-msg", `Saved ${money(row.amount)} from ${name} for ${monthLabel(row.period)}${file ? " with receipt" : ""}.`, "ok");
  $("pay-member").value = "";
  $("pay-ref").value = "";
  $("pay-note").value = "";
  $("pay-file").value = "";
  if (row.period !== state.period) state.period = row.period;
  refresh();
});

$("member-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const row = {
    full_name: $("mem-name").value.trim(),
    email: $("mem-email").value.trim().toLowerCase(),
    role: $("mem-role").value,
  };
  const { error } = await sb.from("members").insert(row);
  if (error) {
    return msg("mem-msg", /duplicate|unique/i.test(error.message) ? "That email is already on the list." : error.message, "error");
  }
  msg("mem-msg", `Added ${row.full_name}. They can now sign in with ${row.email}.`, "ok");
  e.target.reset();
  refresh();
});


// ---------- reports ----------
// PDF of monthly totals: any signed-in member (it has no individual amounts).
// CSV of every member's contributions: admins only (the database refuses anyone else).
function reportRange() {
  const from = $("report-from").value, to = $("report-to").value;
  if (!from || !to) throw new Error("Choose the first and last month for the report.");
  if (from > to) throw new Error("The first month is after the last month.");
  return { from: from + "-01", to: to + "-01" };
}
function fillReportRange() {
  if ($("report-from").value && $("report-to").value) return;   // keep the user's choice
  const first = state.summary[0]?.period ?? state.settings.start_month;
  $("report-from").value = first.slice(0, 7);
  $("report-to").value = pngToday().slice(0, 7);
}
function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function runReport(btn, work) {
  btn.disabled = true;
  msg("report-msg", "Preparing…");
  try {
    msg("report-msg", await work(), "ok");
  } catch (err) {
    console.error(err);
    msg("report-msg", err.message ?? String(err), "error");
  } finally {
    btn.disabled = false;
  }
}
const fileStamp = ({ from, to }) => `${from.slice(0, 7)}_to_${to.slice(0, 7)}`;

$("report-pdf").addEventListener("click", (e) => runReport(e.currentTarget, async () => {
  const range = reportRange();
  const { data, error } = await sb.rpc("monthly_summary");
  if (error) throw error;
  const rows = data.filter((r) => r.period >= range.from && r.period <= range.to);
  const PDFLib = await import(PDF_LIB_URL);
  const bytes = await buildSummaryPdf(PDFLib, {
    fundName: FUND_NAME,
    currency: CURRENCY,
    target: Number(state.settings.monthly_target),
    rows,
    currentPeriod: pngToday().slice(0, 7) + "-01",
    generatedOn: fmtDate(pngToday()),
    generatedBy: state.me.full_name,
  });
  download(`polume-family-fund-report-${fileStamp(range)}.pdf`, new Blob([bytes], { type: "application/pdf" }));
  return `PDF downloaded (${rows.length} month${rows.length === 1 ? "" : "s"}).`;
}));

$("report-csv").addEventListener("click", (e) => runReport(e.currentTarget, async () => {
  const range = reportRange();
  const [mem, pays] = await Promise.all([
    sb.from("members").select("id, full_name, email, active, created_at"),
    sb.from("payments")
      .select("member_id, period, paid_on, amount, method, reference, note, receipt_path, confirmer:members!payments_confirmed_by_fkey(full_name)"),
  ]);
  if (mem.error) throw mem.error;
  if (pays.error) throw pays.error;
  const site = location.origin + location.pathname;
  const csv = buildMemberCsv({
    members: mem.data,
    payments: pays.data,
    ...range,
    receiptLink: (path) => `${site}?receipt=${encodeURIComponent(path)}`,
  });
  download(`polume-family-fund-contributions-${fileStamp(range)}.csv`, new Blob([csv], { type: "text/csv;charset=utf-8" }));
  return "CSV downloaded. Its receipt links open the dashboard and need an admin sign-in.";
}));
