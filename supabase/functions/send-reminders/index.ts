// Family Fund — reminder emails (Supabase Edge Function, Deno)
// Emails every active member who hasn't reached the monthly target yet,
// then sends admins a summary.  Called by pg_cron (see supabase/cron.sql).
//
// Secrets to set (Dashboard → Edge Functions → Secrets, or `supabase secrets set`):
//   RESEND_API_KEY   – from resend.com
//   REMINDER_FROM    – e.g.  Family Fund <fund@yourdomain.com>  (verified domain in Resend)
//   CRON_SECRET      – any long random string; must match the Vault secret in cron.sql
//   SITE_URL         – your GitHub Pages URL, e.g. https://you.github.io/family-fund/
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.

import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) ?? "";
const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

type Member = { id: string; full_name: string; email: string; role: string };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const kina = (n: number) => "K" + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// Current month in Port Moresby time (UTC+10, no daylight saving).
function pngMonth() {
  const d = new Date(Date.now() + 10 * 3600 * 1000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  return {
    period: `${y}-${String(m + 1).padStart(2, "0")}-01`,
    label: new Date(Date.UTC(y, m, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

function wrap(fundName: string, body: string) {
  const site = env("SITE_URL");
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2933;max-width:560px">
    ${body}
    ${site ? `<p><a href="${site}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open the ${esc(fundName)} dashboard</a></p>` : ""}
    <p style="color:#6b7280;font-size:13px">This is an automatic reminder from the ${esc(fundName)}. If you have already paid, an admin will confirm it soon — thank you.</p>
  </div>`;
}

async function sendBatch(emails: Record<string, unknown>[]) {
  // Resend batch endpoint accepts up to 100 emails per request.
  for (let i = 0; i < emails.length; i += 100) {
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify(emails.slice(i, i + 100)),
    });
    if (!res.ok) throw new Error(`Resend error ${res.status}: ${await res.text()}`);
  }
}

Deno.serve(async (req) => {
  if (!env("CRON_SECRET") || req.headers.get("x-reminder-secret") !== env("CRON_SECRET")) {
    return new Response("Unauthorised", { status: 401 });
  }

  try {
    const { type = "mid", dryRun = false } = await req.json().catch(() => ({}));
    const { period, label } = pngMonth();

    const [s, m, p] = await Promise.all([
      supabase.from("settings").select("fund_name, monthly_target").eq("id", 1).single(),
      supabase.from("members").select("id, full_name, email, role").eq("active", true),
      supabase.from("payments").select("member_id, amount").eq("period", period),
    ]);
    if (s.error || m.error || p.error) throw s.error ?? m.error ?? p.error;

    const fundName: string = s.data.fund_name;
    const target = Number(s.data.monthly_target);
    const members = m.data as Member[];
    const paid = new Map<string, number>();
    for (const row of p.data) paid.set(row.member_id, (paid.get(row.member_id) ?? 0) + Number(row.amount));

    const outstanding = members
      .map((mem) => ({ ...mem, paid: paid.get(mem.id) ?? 0 }))
      .filter((mem) => mem.paid < target)
      .sort((a, b) => a.full_name.localeCompare(b.full_name));

    const from = env("REMINDER_FROM");
    const isEnd = type === "end";
    const subject = isEnd
      ? `${fundName}: ${label} contribution closes soon`
      : `${fundName}: fortnight reminder for ${label}`;

    const memberEmails = outstanding.map((mem) => {
      const due = target - mem.paid;
      const first = esc(mem.full_name.split(" ")[0]);
      const lead = isEnd
        ? `<p>Hi ${first},</p><p>${esc(label)} is nearly over. Our records show <b>${kina(mem.paid)}</b> of the ${kina(target)} monthly contribution received from you so far, so <b>${kina(due)}</b> is still to come.</p>`
        : `<p>Hi ${first},</p><p>A friendly fortnight reminder for ${esc(label)}: the family contribution is ${kina(target / 2)} per fortnight (${kina(target)} per month). We have received <b>${kina(mem.paid)}</b> from you so far this month.</p>`;
      return { from, to: [mem.email], subject, html: wrap(fundName, lead) };
    });

    const admins = members.filter((mem) => mem.role === "admin");
    const collected = [...paid.values()].reduce((a, b) => a + b, 0);
    const list = outstanding.length
      ? `<ul>${outstanding.map((o) => `<li>${esc(o.full_name)} — ${kina(o.paid)} received</li>`).join("")}</ul>`
      : "<p>Everyone has paid in full.</p>";
    const adminEmails = admins.map((a) => ({
      from,
      to: [a.email],
      subject: `${fundName}: ${label} ${isEnd ? "end-of-month" : "mid-month"} summary`,
      html: wrap(fundName,
        `<p>Collected so far for ${esc(label)}: <b>${kina(collected)}</b> of ${kina(target * members.length)}.</p>
         <p>${members.length - outstanding.length} of ${members.length} members paid in full. Reminders went to:</p>${list}`),
    }));

    const all = [...memberEmails, ...adminEmails];
    if (!dryRun && all.length) await sendBatch(all);

    return Response.json({ ok: true, type, period, reminded: outstanding.length, admins: admins.length, dryRun });
  } catch (err) {
    console.error(err);
    return Response.json({ ok: false, error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
});
