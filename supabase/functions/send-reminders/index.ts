// Polume Family Fund — reminder emails (Supabase Edge Function, Deno)
// Emails every active member who has NOT sent any contribution yet for the
// current month, then sends admins a summary of the month against the fixed
// family target (settings.monthly_target, K7,000).
// Called by pg_cron at 9am PNG time on the 14th and 28th (see supabase/cron.sql).
//
// Secrets to set (Dashboard → Edge Functions → Secrets, or `supabase secrets set`):
//   RESEND_API_KEY   – from resend.com
//   REMINDER_FROM    – e.g.  Polume Family Fund <fund@yourdomain.com>  (verified domain in Resend)
//   CRON_SECRET      – any long random string; must match the Vault secret in cron.sql
//   SITE_URL         – your GitHub Pages URL: https://joshuaturia.github.io/family_fund/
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
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2933;max-width:560px">
    ${body}
    ${site ? `<p><a href="${site}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open the ${esc(fundName)} dashboard</a></p>` : ""}
    <p style="color:#6b7280;font-size:13px">This is an automatic reminder from the ${esc(fundName)}.</p>
  </div>`;
}

// The reminder members receive. Shows only the family total, never anyone's own amount.
function reminderHtml(firstName: string, monthLabel: string, collected: number, target: number) {
  const first = esc(firstName);
  const month = esc(monthLabel);
  return `<p>Hi ${first},</p>
    <p>This is a friendly reminder about our ongoing support for Uncle Cholai's dialysis costs.</p>
    <p>Our records show we haven't yet received your contribution for <b>${month}</b>. If other commitments have come first this month, that's completely okay. This is just a gentle nudge in case it slipped your mind.</p>
    <p>So far the family has contributed <b>${kina(collected)}</b> of the <b>${kina(target)}</b> needed this month.</p>
    <p>If you've already sent it, thank you! An admin will confirm it on the dashboard soon.</p>
    <p>Thank you for continuing to stand with Uncle Cholai. Every contribution makes a real difference.</p>
    <p>Warm regards,<br>The Polume Family</p>`;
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
    const target = Number(s.data.monthly_target);          // fixed family target, e.g. 7000
    const members = m.data as Member[];
    const paid = new Map<string, number>();
    for (const row of p.data) paid.set(row.member_id, (paid.get(row.member_id) ?? 0) + Number(row.amount));
    const collected = [...paid.values()].reduce((a, b) => a + b, 0);
    const remaining = Math.max(0, target - collected);

    // Only members with NO contribution recorded for this month get a reminder.
    const outstanding = members
      .filter((mem) => (paid.get(mem.id) ?? 0) <= 0)
      .sort((a, b) => a.full_name.localeCompare(b.full_name));

    const from = env("REMINDER_FROM");
    const subject = `A friendly reminder: Uncle Cholai's dialysis support for ${label}`;
    const memberEmails = outstanding.map((mem) => ({
      from,
      to: [mem.email],
      subject,
      html: wrap(fundName, reminderHtml(mem.full_name.split(" ")[0], label, collected, target)),
    }));

    const admins = members.filter((mem) => mem.role === "admin");
    const pct = target ? Math.round((collected / target) * 100) : 0;
    const list = outstanding.length
      ? `<p>Reminders went to:</p><ul>${outstanding.map((o) => `<li>${esc(o.full_name)}</li>`).join("")}</ul>`
      : "<p>Everyone has sent a contribution this month, so no reminders went out.</p>";
    const adminEmails = admins.map((a) => ({
      from,
      to: [a.email],
      subject: `${fundName}: ${label} reminder summary (${type === "end" ? "28th" : "14th"})`,
      html: wrap(fundName,
        `<p>Collected so far for ${esc(label)}: <b>${kina(collected)}</b> of the ${kina(target)} family target (${pct}%).
            ${remaining > 0 ? `<b>${kina(remaining)}</b> is still needed.` : "The target has been reached."}</p>
         <p>${members.length - outstanding.length} of ${members.length} active members have sent a contribution.</p>${list}`),
    }));

    const all = [...memberEmails, ...adminEmails];
    if (!dryRun && all.length) await sendBatch(all);

    return Response.json({
      ok: true, type, period, dryRun,
      collected, target,
      reminded: outstanding.length,
      remindedNames: dryRun ? outstanding.map((o) => o.full_name) : undefined,
      admins: admins.length,
    });
  } catch (err) {
    console.error(err);
    return Response.json({ ok: false, error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
});
