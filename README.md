# Polume Family Fund Dashboard

A small, free-tier web app for tracking the family's contributions towards Uncle Cholai's medical costs. The family's target is a fixed **K7,000 per month in total** — it doesn't change with the number of members, and there is no set amount per person.

- **Members** sign in with an email link and see: the month's total against the K7,000 target, who has contributed / not yet (no amounts), the monthly totals chart, their own payment history, and an *Export summary* button for a PDF of monthly totals.
- **Admins** are the only people who log contributions. They also see amounts per person, manage the members list, and have a **Table view** page of every logged contribution, with filters and CSV export.
- **Reminders** go out automatically at 9am PNG time on the 14th (fortnight) and 28th (end of month) to every member who hasn't sent a contribution yet that month. Admins get a summary of the month against the K7,000 target.

| Part | Service (free tier) |
|---|---|
| Website | GitHub Pages (`docs/` folder) |
| Database + login | Supabase |
| Emails (login links + reminders) | Resend |
| Scheduling | Supabase `pg_cron` |

```
family_fund/
├─ docs/                      ← the website (GitHub Pages serves this folder)
│  ├─ index.html             ← the dashboard
│  ├─ table.html             ← table view (admins only)
│  ├─ css/styles.css
│  └─ js/app.js, js/table.js, js/common.js, js/reports.js, js/config.js ← put your Supabase URL + anon key in config.js
└─ supabase/
   ├─ schema.sql              ← tables, security rules, dashboard queries
   ├─ receipts.sql            ← receipt storage bucket + rules
   ├─ collective-target.sql   ← one-off update: fixed K7,000 family target (existing installs)
   ├─ cron.sql                ← reminder schedule (14th and 28th)
   ├─ config.toml             ← only used by the Supabase CLI
   └─ functions/send-reminders/index.ts
```

---

## Setup (about an hour, once)

### 1. Supabase project
1. Sign up at supabase.com → **New project**. Pick region **Sydney** (closest to PNG). Save the database password somewhere safe.
2. Open **SQL Editor → New query**, paste all of `supabase/schema.sql`.
   Check the last block (section 6) has your name/email as the first admin, then **Run**.
3. **Project Settings → API**: copy the **Project URL** and the **anon / publishable key** into `docs/js/config.js`.
   Never put the `service_role` / secret key in the website.

### 2. Email sending (Resend)
Supabase's built-in email only sends to your own team account (2/hour), so family members won't get login links until you connect your own sender.

1. Sign up at resend.com → **Domains → Add domain** and add the DNS records it shows at your domain registrar (use the family consulting domain or a subdomain like `mail.yourdomain.com`). Wait until it shows **Verified**.
2. **API Keys → Create** (full access). Copy it.
3. In Supabase: **Authentication → Emails → SMTP Settings → Enable custom SMTP**
   - Host `smtp.resend.com`, Port `465`, Username `resend`, Password = the Resend API key
   - Sender email e.g. `fund@yourdomain.com`, Sender name `Polume Family Fund`
4. **Authentication → Rate Limits**: raise "emails sent per hour" to about 30.
5. Optional: **Authentication → Emails → Templates** — edit the *Magic Link* and *Confirm signup* wording.

> No domain? Use Gmail for the login emails instead (host `smtp.gmail.com`, port `587`, your Gmail address, and a Google **App Password**). Reminders still need Resend (or another provider such as Brevo) because Resend only delivers to other people from a verified domain.

### 3. Login redirect addresses
**Authentication → URL Configuration**
- **Site URL**: `https://joshuaturia.github.io/family_fund/`
- **Redirect URLs**: add the same address, plus `http://127.0.0.1:5500/**` for testing in VS Code.

### 4. Try it locally in VS Code
1. Install the **Live Server** extension.
2. Right-click `docs/index.html` → **Open with Live Server** (it must be served, not double-clicked, because it uses JavaScript modules).
3. Sign in with the admin email. Add a couple of members from the Admin panel and record a test payment.

### 5. Put it online (GitHub Pages)
1. Create a new **public** repo on GitHub called `family_fund` (Pages is free for public repos; no names, emails or amounts are stored in the code — they live in Supabase).
2. In VS Code terminal:
   ```bash
   git init
   git add .
   git commit -m "Family fund dashboard"
   git branch -M main
   git remote add origin https://github.com/joshuaturia/family_fund.git
   git push -u origin main
   ```
3. GitHub repo → **Settings → Pages** → Source *Deploy from a branch* → Branch `main`, folder `/docs` → Save.
   After a minute the site is at `https://joshuaturia.github.io/family_fund/`.

### 5b. Receipt uploads
Run `supabase/receipts.sql` once in **SQL Editor**. It creates a private storage bucket called `receipts` (free tier includes 1 GB — thousands of resized screenshots) and the rules for it:
- admins can upload, view, replace and delete receipts;
- members can view only the receipts for their own payments;
- files can't be opened without signing in, and view links expire after 5 minutes.

Admins attach a screenshot/PDF when confirming a payment, or later with **Attach** in the month's payment list. **View** opens it on screen for auditing. The CSV export lists each payment's receipt file name.

### 6. Reminder emails
**a. Deploy the function** — either way works:

- *Dashboard (no install):* **Edge Functions → Deploy a new function → Via editor**. Name it `send-reminders`, paste `supabase/functions/send-reminders/index.ts`, deploy. Then open its **Details** and turn **off** "Verify JWT" (the function checks its own secret).
- *CLI:* 
  ```bash
  npx supabase login
  npx supabase link --project-ref YOUR-PROJECT-REF
  npx supabase functions deploy send-reminders --no-verify-jwt
  ```

**b. Set its secrets** — **Edge Functions → Secrets** (or `npx supabase secrets set NAME=value`):

| Name | Value |
|---|---|
| `RESEND_API_KEY` | your Resend key |
| `REMINDER_FROM` | `Polume Family Fund <fund@yourdomain.com>` |
| `CRON_SECRET` | a long random string (make one up, 30+ characters) |
| `SITE_URL` | your GitHub Pages address |

**c. Test without sending anything** (from the VS Code terminal):
```bash
curl -X POST https://YOUR-PROJECT-REF.supabase.co/functions/v1/send-reminders \
  -H "Content-Type: application/json" -H "x-reminder-secret: YOUR-CRON-SECRET" \
  -d '{"type":"mid","dryRun":true}'
```
It replies with how many members would be reminded. Remove `"dryRun":true` to send for real.

**d. Schedule it** — **Database → Extensions**: enable `pg_cron` and `pg_net`. Then edit the two values in step 2 of `supabase/cron.sql` and run it in the SQL Editor. It is safe to re-run and replaces any earlier reminder schedule.
To change the days, edit the cron lines (times are UTC; 23:00 UTC = 9am PNG next day).

---

## Using it

- **Adding cousins**: Admin panel → *Family members* → name + email → *Add member*. They can sign in straight away. Untick *Active* for anyone who stops contributing (their history is kept).
- **Confirming a payment**: Admin panel → choose member, the month it counts towards, amount, date received, method and receipt number → *Save payment*.
  Members can give any amount. Anyone with at least one contribution logged for the month shows as **Contributed**; everyone else shows **Not yet**. All contributions add up towards the family's K7,000 for that month.
- **Changing the target or start month**: Table Editor → `settings` (single row). `monthly_target` is the family total for the month.
- **Export summary** (title bar, any member): downloads a PDF of monthly totals from the start of the fund to this month, against the K7,000 target, with the months the target was met and how many members contributed. No individual amounts.
- **Table view** (title bar, admins only): every logged contribution, newest first, showing user, logged by, date, amount and receipt.
  - Filter by member, by date (From / To), or with the quick ranges: this month, last month, last 3 months, this year, all time. The cards above the table show how many people contributed, how many entries there are and the total for the current filters.
  - *Export current view (CSV)* saves just what the filters show; *Export all data (CSV)* saves everything. Receipt links in the CSV open the dashboard and only work for a signed-in admin. The CSV contains everyone's amounts, so keep it private.

## Updating an existing install
If your database was set up before the fixed K7,000 family target, run `supabase/collective-target.sql` once in **SQL Editor**. Then redeploy the `send-reminders` function with the new `index.ts`, and re-run `supabase/cron.sql` (after filling in step 2) so the reminders go out on the 14th and 28th.

## Supported devices
The dashboard needs a reasonably up-to-date browser: Chrome, Edge, Firefox or Samsung Internet from the last few years, or Safari on iOS 15.4 or later. On older phones the sign-in button may do nothing. If someone can't sign in, ask them to update their browser or phone, or use another device.

## How the security works
- Only emails on the `members` list can create a login (database trigger on sign-up).
- Row Level Security: members can only read their own payments and their own member record. Everyone's contributed / not yet status comes from `month_status()`, which never returns amounts. Only admins can insert, change or delete payments and members.
- The anon key in `config.js` is designed to be public; the rules above are what protect the data.

## Free-tier notes
- Supabase pauses free projects after about a week with no activity. Regular use keeps it awake; if it pauses, restore it from the Supabase dashboard (data is kept).
- Resend free: 100 emails/day, 3,000/month — plenty for ~30 members × 2 reminders a month plus login links.
- Use *Table view → Export all data (CSV)* each month as a simple backup. Receipt files live in **Storage → receipts** (one folder per member) and can be downloaded from there.
