# Envelo

Envelope budgeting you can run on your own server, with an account per person.

Every euro gets a job: income lands in **Ready to assign**, you move it into
envelopes (Rent, Groceries, Emergency fund…), and spending draws each envelope
down. Unspent money rolls over automatically.

![The budget screen: summary cards for Ready to Assign, Assigned and Spent, the envelopes grouped with their targets and balances, and a details panel for the selected Groceries envelope](docs/screenshots/budget.png)

## Screenshots

The screenshots use a made-up household budget.

| | |
|---|---|
| ![The Add transaction drawer open over the budget, with amount, payee, envelope and account filled in](docs/screenshots/transaction.png) | ![The same budget with the dark theme: dark surfaces, the orange Ready to Assign card and the Groceries details panel](docs/screenshots/budget-dark.png) |
| **Add a transaction** from anywhere. The payee remembers its envelope. | **Dark mode** follows your system, or pick it in Settings. |
| ![Reports: average income and spending, income against spending by month, spending by group, net worth and top envelopes](docs/screenshots/reports.png) | ![The monthly recap for November: what you kept, what came in and went out, overspending and where the money went](docs/screenshots/recap.png) |
| **Reports** for income, spending, net worth and top envelopes. | **Monthly recap**: what you kept, what was overspent and where it went. |
| ![A savings goal with progress, milestones, a monthly pace and a forecast chart](docs/screenshots/goals.png) | ![A tracked car loan with the amount owed, payoff date, and an extra-payment what-if chart showing the interest saved](docs/screenshots/loans.png) |
| **Goals** across accounts or envelopes, with milestones and a forecast. | **Loans**: what you owe, the payoff date and what paying extra saves. |
| ![The Company page: money owed to you, bills to pay, IVA and profit](docs/screenshots/company.png) | ![The budget in the Classic style, with the bold poster look](docs/screenshots/classic.png) |
| **Company** (optional, with a CRM): what clients owe you, bills to pay, IVA and profit. | **Classic** is the original poster look. Studio is the default; switch in Settings. |

<p align="center">
  <img src="docs/screenshots/phone-budget.png" alt="The budget on a phone: summary cards and the envelope list, with an add button in the bottom tab bar" width="270">
  &nbsp;&nbsp;
  <img src="docs/screenshots/phone-transaction-dark.png" alt="Adding a transaction on a phone in dark mode" width="270">
</p>
<p align="center"><em>On your phone, where it installs as an app.</em></p>

## What's different from YNAB

- **Yours to host.** Runs on a small server in your home (a Proxmox container
  is a one-line install). No subscription, no third party holds your data.
- **Accounts, synced everywhere.** Sign in from any device and see the same
  budget.
- **No bank linking required.** Enter transactions by hand or import your
  bank's CSV export, so no aggregator ever holds your bank credentials.
- **Goals show what you still need.** An envelope with a target balance shows
  how much is missing and offers a one-click "Fund goal".
- **Transparent math.** Available = everything assigned + all activity, so you
  can check any number by hand. The core logic lives in `src/budget.js`.
- **Portable.** Export a JSON backup and import it anywhere.
- **Move from Actual Budget.** Import Actual's full export (Settings → Export
  data, a .zip): accounts, category groups, transactions (splits and transfers
  included) and budgeted amounts per month. A transactions .csv also works.

## Features

- Envelopes with seven target types (monthly, weekly, refill, balance, balance
  by a date, repeating bill, and a percent of each month's income). Shortfalls show in red; "Fund all targets" fills
  them from Ready to Assign.
- Accounts with starting balances, transfers between accounts, and
  reconciling against your bank balance.
- Future transactions: give one a later date and it waits under "Coming up"
  until its day, without touching balances. Recurring transactions (weekly,
  every 2 weeks, monthly, yearly) are created automatically when due.
- Reports: income vs spending, spending by group, net worth over time and top
  envelopes as charts; a month-end forecast at the current pace; when each
  savings target will be reached; and the full table per envelope and month.
- Account pages: every transaction in an account with a running balance,
  search and date filters.
- Sub-envelopes inside an envelope, and reorder groups and envelopes.
- Hide envelopes or whole groups, collapse groups, choose the row size, and
  print a month's budget.
- Targets show a coloured progress bar and a green, amber or orange outline
  around the assigned amount (funded, partly funded, not funded).
- Edit any transaction; rename, regroup or delete envelopes (moving their
  transactions to another envelope).
- Small celebrations: confetti when reconciling matches the bank, and euro
  notes flying into envelopes when you assign money (off with reduced motion).
- Goals across accounts, envelopes or net worth, with milestones, the
  amount needed per month and a forecast at your recent pace.
- Loans: track a mortgage or loan (rate, payment, original amount) to see
  what is owed, interest paid, the payoff date and what paying extra saves.
  A loan calculator handles fixed and variable rates and shows the
  amortization table.
- Live sync: changes appear on your other open devices within a second.
- Share chosen envelopes with another user, who can see them or also add
  spending to them. Only the owner assigns money. Sharing with someone who has
  no account yet gives you a one-time invite link to send them.
- Bank CSV import for any bank: the separator, date format, decimal comma and
  columns are worked out (Revolut and N26 recognised), remembered per account,
  duplicates skipped and envelopes filled from what each payee was used for.
- Payees page: rename or merge payees everywhere, and rules that tidy bank
  names and pick the envelope on every import.
- Split transactions, move money between envelopes, cover overspending in a
  click, payee memory, search across every transaction, undo (Ctrl+Z) and
  keyboard shortcuts (press ? to see them).
- Attach a receipt photo (stored as WebP) or a PDF to any transaction, kept encrypted.
- A monthly recap (including what was overspent and envelopes that keep
  running short), streaks, and a setup guide for new budgets.
- Two looks: **Studio** (the default: a sidebar, summary cards, a clean
  envelope table and a details panel for each envelope) and **Classic** (the
  poster look with thick borders, 16 group colours and a font choice). The
  choice is per device, in Settings → Look and feel → Style. Sounds are off
  by default, and there is a celebration when every euro has a job.
- A **Company** page for a business budget: connect your CRM to see what
  clients owe you, bills to pay, IVA per period with its deadlines, profit,
  runway and a 90-day forecast. A business starter template is in the setup
  guide, and bank CSV imports suggest which open invoice a payment belongs to.
- Installs as an app on your phone and keeps working offline (over HTTPS).
- Two-step sign-in with an authenticator app, recovery codes, password
  changes that sign out other devices, and account deletion.
- Works on phones, with light and dark themes.

## Run it

Needs Node.js 18 or newer. No other dependencies.

```sh
npm start                      # http://localhost:3000
PORT=8080 DATA_DIR=./mydata npm start
```

Environment variables:

| Variable         | Default        | Purpose                                              |
|------------------|----------------|------------------------------------------------------|
| `PORT`           | `3000`         | Port to listen on                                    |
| `HOST`           | `0.0.0.0`      | Interface to bind to                                 |
| `DATA_DIR`       | `./data`       | Where accounts and budgets are stored                |
| `SECURE_COOKIES` | unset          | Set to `1` to always add `Secure` to the session cookie |
| `TRUST_PROXY`    | unset (`1` in the installers) | Behind a reverse proxy: take client addresses and HTTPS from `X-Forwarded-For` / `X-Forwarded-Proto` (secure cookies and HSTS then follow automatically). `1` trusts these headers from any connection; a comma-separated list of the proxy's addresses (`TRUST_PROXY=10.0.0.5`: the address the proxy's connections come from, which for Nginx Proxy Manager in Docker is the Docker host's; see Security notes) trusts them only from those, which is safer, and also frees those addresses from the per-address connection limit (with `1`, only a proxy on the same machine is freed; see Security notes). Anything else (`yes`, a range like `10.0.0.0/8`) stops the server with an error. Leave unset when browsers reach Envelo directly. The Proxmox installer accepts it as an environment variable (`TRUST_PROXY=10.0.0.5 bash -c ...`); `update` keeps it, and you can change it later in `/etc/envelo/envelo.env` (then run `systemctl restart envelo`) |
| `PUBLIC_ORIGIN`  | unset          | The address people open Envelo at, like `https://budget.example.com` (no path), for when a proxy rewrites `Host` and older browsers (Safari) get "This request did not come from Envelo". The Proxmox installer accepts it as an environment variable (`PUBLIC_ORIGIN=https://budget.example.com bash -c ...`; a trailing `/` is dropped). In a container install you can also set it in `/etc/envelo/envelo.env` (then run `systemctl restart envelo`); `update` keeps it |
| `ALLOWED_HOSTS`  | unset          | The host names people open Envelo at, comma-separated (`ALLOWED_HOSTS=budget.example.com,envelo.example.net`; any case, any port). When it is set, Envelo refuses requests for any other name (a site on the internet could point its own name at your server: DNS rebinding). Always answered: `PUBLIC_ORIGIN`'s name, `localhost`, IP addresses, one-word names (`envelo`, a Docker service), names ending in `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.localdomain`; `/api/health` answers whatever the name. From a proxy listed in `TRUST_PROXY` (not with `1`), a request also passes when the last name in `X-Forwarded-Host` is itself listed (or is `PUBLIC_ORIGIN`'s); have the proxy set that header itself, as in Nginx `proxy_set_header X-Forwarded-Host $host;`. Wildcards (`*.example.com`) are not accepted: list each name. A value that is not a list of host names stops Envelo with a message saying so (`systemctl status envelo`). Unset, every name is answered, as before, and `envelo health` notes that. The installers never set it: add the line to `/etc/envelo/envelo.env` yourself (then `systemctl restart envelo`); `update` keeps it |
| `REGISTRATION`   | `invite`       | Who may create an account after the first one: `open`, `invite` or `closed` |
| `RECEIPT_QUOTA_MB` | `200`        | Space for photos and PDFs per person                 |
| `CRM_LOCAL_NETWORK` | unset       | Who may connect a CRM on the server's own network (a LAN address like `http://192.168.1.65:8080`, or a name that leads there). Unset: every account while sign-up is invite-only or closed; with open sign-up, the owner (the first account; nobody once it is deleted) and the accounts that had a CRM with 0.4.1 or earlier, also after a rollback to it (`envelo health` notes this). `owner`: only those, whatever sign-up is. `everyone`: every account. Any other value counts as `owner`, with a warning when Envelo starts and a note in `envelo health` that names it. Other addresses are open to everyone. Set it in `/etc/envelo/envelo.env`, then `systemctl restart envelo`; `update` keeps it |
| `KEY_FILE`       | `DATA_DIR/secret.key` | Encryption key for the data (the installers use `/etc/envelo/secret.key`) |

To install on a Proxmox VE host in a new container, run this on the host as root:

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/danielsacosta4/Envelo/main/scripts/install-proxmox.sh)"
```

On any other Debian or Ubuntu machine (a VM, a mini PC, a VPS), as root:

```sh
bash -c "$(curl -fsSL https://raw.githubusercontent.com/danielsacosta4/Envelo/main/scripts/install.sh)"
```

Both install Node.js, SQLite and the Envelo service, and add two commands:
`update` and `envelo`.

`update` gets the latest version of the branch in `REF`. It copies the
database to `/var/lib/envelo/backups/` first and keeps the running version in
`/opt/envelo.prev`; if the new version does not answer `/api/health`, it puts
the previous version back and says the update was rolled back. That takes
two to three minutes, because the service is restarted and waited for
(30 seconds each) several times along the way. Running `update` again when
nothing has changed leaves `/opt/envelo.prev` and the saved data copies alone. Settings in `/etc/envelo/envelo.env` are kept: `update` only changes the
keys it manages and leaves every other line alone. The data folder is always
`/var/lib/envelo`. The service runs with extra systemd sandboxing; on a
container where Envelo only starts without it, it is left off.

**The first update from 0.3.x has no rollback.** That update is run by the
`update` command 0.3.x installed, which does not keep the previous version
(the rollback above comes with 0.4.0). Before it, take a snapshot of the
container on the Proxmox host (`pct snapshot <id> pre-040`), or copy
`/etc/envelo/secret.key` and `/var/lib/envelo` off the container. `envelo
backup` only exists from 0.4.0 on, so it cannot make this copy.

`envelo` runs admin commands on the server (as root):

| Command | What it does |
| --- | --- |
| `envelo users` | list accounts |
| `envelo invite <email>` | print a one-time link that lets someone create an account |
| `envelo registration [open\|invite\|closed]` | show or set who may sign up |
| `envelo reset-password <email>` | give someone a temporary password |
| `envelo reset-2fa <email>` | turn off two-step sign-in for someone who lost their phone |
| `envelo unlock <email>` | let someone sign in again after too many failed attempts |
| `envelo delete-user <email>` | delete an account and its data |
| `envelo backup [folder]` | save the database, receipts and encryption key to `envelo-backup-YYYYMMDD-HHMMSS.tar.gz` (default folder `/root`) |
| `envelo restore <file>` | put such a backup back, or a daily copy of the database from `/var/lib/envelo/backups/` (`db-YYYY-MM-DD.json`) |
| `envelo health` | show the version, last save, newest backup and free disk space; warns, and exits non-zero, if there is data but no backup, the last save is more than 24 hours newer than the newest backup (daily backups have stopped), or less than 1 GB is free (or Envelo does not answer). An idle Envelo makes no new backups, restarts included, and that is not a warning. It also prints setup notes (see `GET /api/health` below) without failing |

`envelo backup` holds the encryption key, so it can be read by anyone who has
it: copy it off the container to somewhere safe. A receipt that is still
being written is left out. `envelo restore` first checks
that the backup is complete and that its database decrypts with its key, and
changes nothing if not. It also checks every receipt: one that does not
decrypt (damaged, or cut short when a disk filled up) is listed and left out,
and its transaction shows no attachment. Then it stops Envelo, moves the current data folder to
`/var/lib/envelo.before-restore-<time>` (nothing is deleted), copies the backup
in with the right owner, installs the backup's key if it is a different one
(the old key is kept as `/etc/envelo/secret.key.before-restore-<time>`), and
starts Envelo again.

Given one of the server's daily copies instead
(`envelo restore /var/lib/envelo/backups/db-YYYY-MM-DD.json`, or a
`pre-update-*.json` from an update), `envelo restore` replaces only the
database: it checks that the copy decrypts with the key in use (and changes
nothing if not), stops Envelo, keeps the current database as
`/var/lib/envelo/db.json.before-restore-<time>`, puts the copy in its place
and starts Envelo again. The key and receipts stay as they are; changes made
after that copy are lost.

The installers never make a new encryption key when data already exists: if
`/etc/envelo/secret.key` is lost, restore it from a backup
(`envelo restore <file>`).

To try an unreleased branch in a separate test container, set `REF`:

```sh
REF=some-branch HOSTNAME_CT=envelo-test bash -c "$(curl -fsSL https://raw.githubusercontent.com/danielsacosta4/Envelo/main/scripts/install-proxmox.sh)"
```

## Accounts and data

- Each person creates an account with an email and a password (8+ characters).
- Passwords are hashed with scrypt and never stored in plain text.
- Sessions last 30 days and are sent as an HttpOnly cookie.
- Each account only ever reads and writes its own budget.
- Repeated failed sign-ins are limited per address, per account and address,
  and with a growing wait per account (see Security notes).
- Data at rest is encrypted with AES-256-GCM using a key kept outside the
  data folder (`/etc/envelo/secret.key` with the installers), so copies of the
  data folder and its backups are unreadable without it. Keep the key with
  your backups of the container: without it the data cannot be read.
- Receipts are stored encrypted in `DATA_DIR/receipts/`, per user.
- Two-step sign-in uses standard 6-digit codes (TOTP) and ten one-time
  recovery codes. Changing the password signs out every other device.
- All data is in one JSON file, `DATA_DIR/db.json`, written atomically and
  readable only by the server user.
- The server keeps a daily copy in `DATA_DIR/backups/`, for the last 14 days.
  Each day's copy is taken just before that day's first change, so it holds
  the data as it was before anything changed that day. To restore one, run
  `envelo restore DATA_DIR/backups/db-YYYY-MM-DD.json` (see above). For a full
  backup to keep elsewhere (database, receipts and key), use `envelo backup`.
  CRM business documents (`DATA_DIR/finance/`) are not backed up: they are
  pulled from the CRM again.
- If `db.json` is missing but `DATA_DIR/.encrypted` or backups exist, the
  server refuses to start instead of starting empty. Likewise, if the key file
  is missing while encrypted data exists, it refuses to start and does not
  make a new key. If the data cannot be
  read, the error says whether it is a permission problem, a file that was
  cut short (it names the `envelo restore` command for the daily copies) or
  a key that does not match (check `KEY_FILE`).
- Receipts are written whole or not at all: if the disk is full the upload
  is answered with 503 and nothing is left behind.
- `GET /api/health` (no sign-in, nothing personal) answers `{ ok, version }`.
  Only to the machine itself (a connection from `127.0.0.1` or `::1`, as
  `envelo health` makes) does it also report the last successful save
  (`lastWriteAt`), the newest backup (`lastBackupAt`, `backupAgeHours`) and
  free disk space (`freeDiskBytes`). That is decided by the connection's own
  address: `X-Forwarded-For` never counts, even with `TRUST_PROXY`, and a
  request a proxy on the same machine forwards for someone else gets no
  details either. The details also hold `notes`, advice about the setup that
  `envelo health` prints without failing: `ALLOWED_HOSTS` is not set (any
  host name is answered); `TRUST_PROXY=1` while Envelo listens on every
  address (any device that reaches the port can pretend to be someone else
  and get past the sign-in limits; set `TRUST_PROXY` to the proxy's address),
  which Envelo also logs as a warning when it starts; or, with open sign-up
  and `CRM_LOCAL_NETWORK` unset, who may use a CRM on the server's network
  (a `CRM_LOCAL_NETWORK` other than `owner` or `everyone` gets a note and a
  startup warning of its own).
  The daily copy
  of the data is taken at startup when today's is missing and the data
  changed after the newest copy (after `envelo restore`, for one); restarting
  an Envelo that saved nothing since takes no copy.
- Saves carry a revision number. If another device saved first, the save is
  refused and the app shows the latest version, so devices never silently
  overwrite each other. Open tabs keep an event stream (`/api/events`) and
  load new versions as soon as they are saved.
- Shared envelopes: a member only receives the shared envelopes, their
  assignments and transactions, and the names of the owner's on-budget
  accounts. Members can delete only spending they added.
- Invites are one-time links (`/?invite=<token>`): 32 random bytes, of which
  the server keeps only a hash. A link is bound to the email it was made for,
  works once and for 14 days, and ends when its share is stopped or its sender's
  account is deleted. A share made for an email without an account waits until
  that person registers, or signs in, through the link: registering the email
  without it never gives access to the share. If an account for that email
  appears without the link, the owner's share list says so. A new link for
  an email ends the sender's earlier one (the link dialog says so), and each
  sender keeps at most 50 links: their expired ones go first, then their
  oldest. With open sign-up, a link for another email is simply not used.

## CRM connection (business documents)

A company login can pull its business documents (Moloni invoices and credit
notes, Shopify payouts, fees and refunds) from the owner's CRM. The CRM must
offer `GET /api/finance/feed?limit=500[&since=<cursor>]` (no `since` on the
first call) and `GET /api/finance/health`, read with a token of scope
`finance:read`.

- `GET /api/crm`: `{ configured, url, lastSyncAt, lastError, skipped,
  lastWarning, documentCount, health, healthAt, healthError, running }`. The
  token is never sent back. `skipped` is how many documents syncs have left
  out because they were not valid and are still missing (0 when none), and
  `lastWarning` says so and names the first one, e.g. "Skipped 2 documents
  the CRM sent in a form Envelo can't read (first: moloni:FT 26/9: bad due
  date)" (null when none). A skipped document stays counted until the CRM
  sends it again in a valid form (it is recognised by its id), or the CRM
  address changes, or the CRM is disconnected; a sync that has nothing new
  does not clear it, and one sent bad again is counted once. One with no id
  is recognised only when sent again unchanged. Envelo follows up to 5,200
  skipped documents (and names the first 200); past that the warning says
  "Skipped more than 5,200 documents …" until the CRM address changes or the
  CRM is disconnected. A sync from the beginning of the feed (after the
  documents file was lost) counts again from scratch.
- `PUT /api/crm` with `{ url, token }`: the URL is `http(s)://host[:port]`
  (no path, no user name or password, e.g. `http://192.168.1.65:8080`); the
  token is 1 to 512 characters. A different URL is another CRM: the old
  one's documents, health, last sync time and warnings are dropped, and the
  new one is read from the beginning (also after a Disconnect that kept the
  documents). A new token for the same URL keeps them all. A sync still
  running for the old settings stops.
- `DELETE /api/crm`: disconnects (stopping a running sync) and keeps the
  documents (the skipped count and last error end); `?purge=1` also deletes
  them.
- `POST /api/crm/sync`: syncs now and returns the status above. A sync that
  takes longer than 45 seconds answers `202 { running: true, ... }` and goes
  on; poll `GET /api/crm` until `running` is false. If the settings change
  or the CRM is disconnected meanwhile, it answers `409` (press Sync now again).
- `GET /api/finance`: `{ documents }`, sorted by date.

The server also syncs every connected user every 15 minutes (the first a
minute after it starts), one sync per user at a time. Each request has 15
seconds and at most 10 MB (4 KB for the health check); redirects are not
followed. A run reads at most 50 pages and saves its progress every 10 pages;
the next run goes on from there. Documents are checked strictly (ids,
sources, kinds, statuses, real dates, whole non-negative cents within the
budget's limits, EUR only). An empty `due_date`, `paid_at`, `url`,
`party.nif` or `party.country` counts as missing. Times may be written
`2026-12-09T10:00:00Z` or `2026-12-09 10:00:00`; one without a zone is UTC,
and they are stored as `YYYY-MM-DDTHH:MM:SS` with `Z` or the offset. A
document that is still not valid is left out (counted in `skipped`, named in
`lastWarning`) and the sync goes on past it. If more than half of a page of
10 or more documents is not valid, the CRM is sending documents wrong: that
page is refused, what was
stored is kept, and `lastError` names the first bad document; the sync tries
that page again next time. Voided documents stay, with status `void`. Each user keeps at most 50,000 documents and 32 MB: past
that the oldest paid and void documents are dropped first, and if only open
ones are left the sync stops with an error.

Documents are a cache of the CRM: they are kept per user in their own
encrypted file, `DATA_DIR/finance/<sha256 of the email>.json`, never in the
budget or `db.json`, and are left out of backups. After a restore, or if the
file is missing or cannot be read, they are pulled from the CRM again. The
file carries an owner stamp kept with the connection, so a file left behind
by a deleted account is never shown to a new account with the same email. The
token is in `db.json`, sealed again with its own key context
(`envelo:crm:<email>`), so it stays encrypted even in a decrypted copy of the
data, and it never appears in answers or logs.

## Security notes

- Serve Envelo over **HTTPS** before using it outside your home network. The
  server speaks plain HTTP. Put a reverse proxy with a certificate in front and
  **set `TRUST_PROXY` to the proxy's address** (which one: see below;
  `TRUST_PROXY=10.0.0.5`, in
  `/etc/envelo/envelo.env`, then `systemctl restart envelo`). The installers set
  `TRUST_PROXY=1`, which works but is weaker: anyone who reaches Envelo's port
  directly can pretend to be someone else, and a proxy on another machine
  (such as an Nginx Proxy Manager container) counts as a single visitor, so a
  flood of strangers' sign-ins through it can fill the connections that all
  your own visitors share (see **Connections** below). Let the proxy pass request bodies of
  up to 50 MB, or large budgets can't be saved (nginx:
  `client_max_body_size 50m;`, which Nginx Proxy Manager takes under the
  host's Advanced tab).
- **The address for `TRUST_PROXY`** is the one the proxy's connections come
  from, as Envelo sees them. That is not always the proxy's own IP.
  - Nginx Proxy Manager in Docker, with Envelo on another machine, VM or
    Proxmox container (LXC): Docker sends NPM's connections from the Docker
    host's address. Put the Docker host's IP in `TRUST_PROXY`, not the NPM
    container's IP (such as `172.17.0.2`).
  - Envelo in a Docker container on NPM's own Docker network: the connections
    come straight from the NPM container. Put the NPM container's IP in
    `TRUST_PROXY`.
  - To check it, sign in to Envelo through the proxy and keep the tab open:
    `ss` lists only open connections, and the open tab keeps one open. Then,
    on the Envelo machine, run `ss -tn state established '( sport = :80 )'`
    (use Envelo's port: 80 in the Proxmox install, 3000 by default). The Peer
    Address column shows the proxy's address. Envelo does not log visitors'
    addresses: `journalctl -u envelo` shows only start-up and errors.
  - A wrong address means the proxy is not trusted. Envelo then ignores its
    `X-Forwarded-Proto`, takes every request for plain HTTP and stops marking
    the session cookie `Secure` (unless `SECURE_COOKIES=1`), with no HSTS.
    It also ignores `X-Forwarded-For`, so all your visitors count as one
    address for the sign-in and connection limits.
- **Sign-up is invite-only** after the first account. Invite people in
  Settings, by sharing envelopes with them, or with `envelo invite <email>`:
  each gives a one-time link for that email, shown once, which you send them
  yourself (Envelo sends no email). `envelo invite` puts `PUBLIC_ORIGIN` in
  front of the link when it is set. `envelo registration open|invite|closed`
  changes the mode. Invites made before 0.4.1 were just an email on a list; they
  now show as expired, with "New link" to replace them.
- **Sign-in limits** apply to sign-in, two-step codes and password checks
  inside the app: 30 failures per client address and 6 per account from one
  address in 15 minutes. After 10 failures at an account from anywhere, each
  further try from an address that has itself failed there 3 or more times
  waits 1, 2, 4 ... seconds, up to 15 minutes. That wait never applies to an
  address with fewer failures of its own, so a stranger cannot lock out or
  stall the owner: the right password (and code) from elsewhere still gets
  in. IPv6 clients count by their /64. `envelo unlock <email>` clears an account's counts.
  An attempt counts from the moment it starts, so requests sent all at once
  are limited exactly like ones sent one by one ("Too many attempts at once"
  while earlier ones are still being checked).
- **Busy**: every password hash goes through one queue: sign-ins, sign-ups,
  password changes, the password checks inside the app and admin resets.
  At most two hashes run at a time and 16 more wait their turn (a
  second or two at most). A burst of them slows only these, never the rest of
  the app. Any more are turned away at once with "Envelo is busy checking
  other sign-ins. Try again in a moment." (503, with `Retry-After`). A
  sign-up or a password change gets this message too: it counts toward the
  same limit. It is not a failed attempt.
- **Connections**: one client address (IPv6: one /64) may hold 200
  connections at once, far more than a household's browsers use, and all
  addresses together 2,000, so no single device can keep the others out. A
  connection that sends nothing for 10 seconds is closed. A reverse proxy
  listed in `TRUST_PROXY` is held to neither limit, since every visitor
  comes through it. With `TRUST_PROXY=1` only a proxy on the same machine
  (127.0.0.1 or ::1) is free of them; **a proxy on another machine shares one
  address's 200 among all your visitors, so list its address in
  `TRUST_PROXY`** (see HTTPS above).
- **Request sizes**: a whole budget may be up to 50 MB, receipts 3 MB (PDFs
  10 MB) and an Actual import 50 MB; every other request (sign-in, sign-up,
  settings) at most 64 KB, refused before it is read when it says it is
  larger. A malformed address (`//`, a bad `%` escape) gets a 400.
- **Two-step sign-in** changes need the password and sign out other devices.
  Settings has "Sign out everywhere else".
- **Requests from other sites** are refused: writes must be `application/json`
  and come from Envelo's own pages (`Origin` check; set `PUBLIC_ORIGIN` if a
  proxy rewrites `Host`). With `ALLOWED_HOSTS` set, requests for other host
  names are refused as well (DNS rebinding; see the table above for the names
  always answered).
- **Every budget** the server receives, and every backup or shared budget the
  app opens, is checked for unsafe data before it is used.
- **Data at rest** is encrypted with AES-256-GCM; each file is bound to what it
  is, so encrypted files cannot be swapped between people. Back up
  `/etc/envelo/secret.key` separately: without it the data cannot be read.
- **CRM token**: it is encrypted with the server key, so anyone with a backup
  that includes `secret.key` (as `envelo backup` does) can open it. When you
  disconnect the CRM, also revoke the token in the CRM.
- **CRM address**: with open sign-up, only the owner (the first account;
  nobody once it is deleted) and the accounts that had a CRM with 0.4.1 or
  earlier can point the CRM at an
  address on the server's own network (loopback, LAN, link-local), checked on
  every connect and sync, also when a name leads there. With invite-only or
  closed sign-up every account can, as before; `CRM_LOCAL_NETWORK` changes
  this (see the table above). Any account can still make the server call a
  public address (only `GET` to the two finance paths), so keep sign-up closed
  or invite-only (`REGISTRATION`), as it is by default.
- `update` installs the newest code of the branch in `REF`, so only trust a
  repository you control. Settings are read as plain values (never run), and a
  GitHub token for a private repository is only visible to root.

## Test

```sh
npm test
```

Runs the budget-logic tests and the server tests (accounts, isolation, input
validation, rate limiting, static file access) with Node's built-in test runner.

### Developing the CRM connection

The CRM feed can be faked locally, with demo data for a made-up Portuguese
motorcycle-parts company (fictional names and NIFs only):

```sh
node scripts/fake-crm.js --port 8099 --token devtoken --page 15
```

Then start Envelo (`npm start`), open Settings, "Connect the CRM", and enter
`http://127.0.0.1:8099` with the token `devtoken`. The small page size makes
pagination easy to see. In tests, `startFakeCrm({ port, token, docs, pageSize })`
from `scripts/fake-crm.js` returns `{ url, close, setDocs, failNext(status) }`.

## Layout

- `index.html`: the page (sign-in screen and the app)
- `server/server.js`: accounts, sessions, budget storage and static files
- `src/budget.js`: pure budgeting logic, integer cents, no DOM
- `src/loans.js`: loan maths (payments, amortization, loan status)
- `src/charts.js`: dependency-free SVG charts
- `src/bank-csv.js`: bank CSV layout detection and parsing
- `src/sounds.js`: sounds made with the Web Audio API
- `src/sw.js`, `src/manifest.webmanifest`: installable app and offline use
- `src/fonts/`, `src/brand/`, `src/vendor/qrcode.js`: fonts (SIL OFL), logo and icons, QR codes (MIT)
- `server/secure-store.js`, `server/totp.js`, `server/cli.js`: encryption at rest, sign-in codes, admin commands
- `src/app.js`: UI, saving to the server, backup and import
- `src/styles.css`: styles
- `scripts/install-proxmox.sh`: one-line Proxmox LXC installer
- `scripts/install.sh`: installer for any Debian or Ubuntu machine
- `scripts/fake-crm.js`, `scripts/demo-finance.js`: fake CRM feed and fictional demo documents
- `test/`: logic and server tests
- `design/`: design mockups (not served)

## Notes

- Money is stored as integer cents to avoid floating-point drift.
- Changes are saved to the server about a third of a second after you make
  them. If the server is unreachable, the app keeps your changes on screen and
  retries.
- Overspending works like YNAB and Actual: an envelope overspent at the end
  of a month starts the next month at zero, and the overspent amount comes out
  of the next month's Ready to Assign. Tick "Carry overspending" on an
  envelope to keep its negative balance instead; the tick applies from the
  month on screen onwards, and earlier months stay as they were.
