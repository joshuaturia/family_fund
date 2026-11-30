// Polume Family Fund — shared by the dashboard (app.js) and the table view (table.js).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, CURRENCY, FUND_NAME, LOGO_TEXT } from "./config.js";

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const $ = (id) => document.getElementById(id);
export const RECEIPTS = "receipts";
export const PDF_LIB_URL = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm";   // loaded only when a PDF is made

// Branding from config.js
export function applyBranding(pageTitle) {
  $("logo-mark").textContent = LOGO_TEXT;
  $("fund-name").textContent = FUND_NAME;
  document.title = pageTitle ? `${pageTitle} · ${FUND_NAME}` : FUND_NAME;
}

// ---------- formatting ----------
export function pngToday() {               // YYYY-MM-DD in Port Moresby (UTC+10)
  return new Date(Date.now() + 10 * 3600 * 1000).toISOString().slice(0, 10);
}
export function money(n) {
  return CURRENCY + Number(n || 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function monthLabel(p, short = false) {
  const [y, m] = p.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-GB",
    short ? { month: "short", timeZone: "UTC" } : { month: "long", year: "numeric", timeZone: "UTC" });
}
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export function fmtDate(d) {
  return d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
}
export function msg(id, text, kind = "") {
  const el = $(id);
  el.textContent = text;
  el.className = "msg " + kind;
}
export function fail(context, error) {
  console.error(context, error);
  alert(`${context}: ${error?.message ?? error}`);
}

// ---------- files ----------
export function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
// The dashboard's address, used for receipt links in CSV files (…/?receipt=<path>).
export function dashboardUrl() {
  return location.origin + location.pathname.replace(/[^/]*$/, "");
}

// ---------- receipt viewer (needs the #receipt-dialog markup on the page) ----------
export async function showReceipt(path, title) {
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
export function initReceiptDialog() {
  $("receipt-close").addEventListener("click", () => $("receipt-dialog").close());
  $("receipt-dialog").addEventListener("click", (e) => { if (e.target.id === "receipt-dialog") e.target.close(); });
}
export function receiptCell(path, title) {
  return path ? `<button type="button" class="link" data-receipt="${esc(path)}" data-title="${esc(title)}">View</button>` : "";
}
export function wireReceiptButtons(root) {
  root.querySelectorAll("[data-receipt]").forEach((b) =>
    b.addEventListener("click", () => showReceipt(b.dataset.receipt, b.dataset.title)));
}
