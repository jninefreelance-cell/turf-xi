# TURF XI 🏏

Private turf-cricket management Progressive Web App for a group of ~10–15 players.
React + TypeScript + Vite, installable on Android and iPhone, built to run on Supabase
(Postgres + Auth + Realtime + Row Level Security) with no paid services.

## What it does

| Role | Can do |
| --- | --- |
| **Admin** | Manage players and invitations, open/close the availability poll, assign two captains, monitor and repair teams, confirm (freeze) teams, create the match and pick the scorer |
| **Captain** | See who is available and manually select players into their own team, until teams are confirmed |
| **Player** | Vote IN / OUT / MAYBE, see the teams and the match, change availability until Friday freeze |
| **Scorer** | Open the assigned match, record both innings and save the result |

### Weekly workflow (enforced in the UI *and* in the database)

1. **Monday** — admin opens the poll for the current week (`weeks.status = poll_open`).
2. **Tuesday** — admin assigns exactly two captains; team names are derived from the captain names.
3. **Team selection** unlocks as soon as **10 players are IN**. Captains pick players themselves.
4. **Wednesday / Thursday** — poll stays open; new IN players appear in the captains' selection list.
5. **Friday** — admin closes the poll and confirms teams (`frozen`): availability and teams lock.
6. **Saturday** — match dashboard, scorer enters the result (`completed`), history is updated.
7. A player who is **already selected** and then votes OUT is **flagged for review** (badge on the
   availability screen, the home dashboard and admin settings).

Other rules: no player can be in both teams, both teams must field the same number of players
(minimum 5) before confirming, extra IN players become substitutes, captains can edit until freeze.

## Screens

`/login` · `/join` · `/` (home) · `/availability` · `/captains` · `/teams` · `/final-teams` ·
`/match` · `/history` · `/admin`

## Local development

```bash
npm install
npm run dev        # http://localhost:5173
npm run typecheck
npm test           # domain rule tests (vitest)
npm run build      # production bundle in dist/
npm start          # serves dist/ on $PORT (default 3000)
```

## Data modes

* **Supabase mode** — active when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are present at
  build time. Real email/password auth, shared database, realtime subscriptions. The app shows the
  connected project host in the header.
* **On-device mode** — with no credentials the app runs against a clearly labelled local
  implementation (browser storage) so the workflow can be explored. It is *not* shared between
  devices and is not a substitute for the Supabase backend.

## Connecting Supabase (free tier)

1. Create a project at [supabase.com](https://supabase.com) (free plan).
2. Open **SQL Editor** and run [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql).
   It creates the tables, indexes, triggers, Row Level Security policies, the workflow functions
   (`create_group`, `create_invitation`, `join_group`, `add_guest_player`, `assign_captains`,
   `clear_captains`, `freeze_week`) and adds the tables to the realtime publication.
3. **Authentication → Providers → Email**: enable email/password. For a private group you can turn
   *Confirm email* off so players can sign in immediately, or leave it on and ask players to confirm.
4. **Project Settings → API**: copy the project URL and the `anon` public key.
5. Add them as environment variables (AppJet: Settings → Environment variables, or Settings →
   Connect Supabase) and rebuild:

   ```
   VITE_SUPABASE_URL=https://<project>.supabase.co
   VITE_SUPABASE_ANON_KEY=<anon public key>
   ```

   Only the public anon key is used in the browser — never the `service_role` key.

### Security model

* RLS is enabled on every table. Reads are limited to members of the caller's group; invitation
  codes are readable **only** by admins.
* Players may edit their own name, but a guard trigger blocks role/active/membership changes unless
  the caller is an admin.
* Teams and selections are only writable by the two captains of that week (or an admin) while the
  week is still open; a trigger rejects selections of players who are not IN and selections that
  duplicate a player across both teams.
* The scorer can only change result fields on the match (`guard_match_update`).
* Group creation, joining by code, captain assignment and freeze are `security definer` functions
  that re-check the caller, so they cannot be abused from the browser.

## Project structure

```
public/            manifest, service worker, icons
server.js          static server for the built app (0.0.0.0:$PORT)
src/lib/           types, workflow rules (domain.ts), labels, formatting
src/lib/db/        local adapter + Supabase adapter behind one interface
src/lib/store.tsx  app state, auth session, realtime refresh, actions
src/screens/       one file per screen
src/components/    shared UI primitives
supabase/          SQL migration (schema + RLS + functions)
```

## Notes and limits

* No paid APIs or services are used. Supabase's free tier is sufficient for one group.
* The app is mobile-first; the layout also works on desktop.
* Service worker caches the app shell only; it never caches API/auth responses.
