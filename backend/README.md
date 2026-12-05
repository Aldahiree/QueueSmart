# QueueSmart authentication and user profiles

This backend connects the Assignment 3 Express API to MySQL. User accounts and
profiles are stored in MySQL; passwords are stored as salted scrypt hashes.
Session tokens remain in server memory and are revoked at logout or server
restart.

## 1. Prerequisites

- Node.js 22 or newer
- Docker Desktop with Docker Compose

Run the following commands in PowerShell from the repository root.

## 2. Configure MySQL and the API

```powershell
if (-not (Test-Path backend\.env)) {
  Copy-Item backend\.env.example backend\.env
}
```

Edit `backend\.env`. Set unique values for `DB_PASSWORD`,
`MYSQL_ROOT_PASSWORD`, and `ADMIN_PASSWORD`. The configured administrator is
created on API startup. Public registration always assigns the `User` role;
clients cannot register as an administrator. If you already have a
`backend\.env`, keep it and add any missing database settings from
`backend\.env.example` rather than overwriting your existing configuration.

## 3. Start MySQL

```powershell
docker compose --env-file backend\.env up -d --wait
```

Compose starts MySQL 8.4, creates the `queuesmart` database and application
user, and loads [`sql/schema.sql`](./sql/schema.sql) to create the tables.
MySQL data is kept in the named `queuesmart_mysql_data` volume across container
restarts.

The schema has two tables:

- `UserCredentials`: primary key `id`, unique email, password salt/hash, and a
  constrained `User`/`Administrator` role.
- `UserProfile`: `user_id` is both its primary key and a foreign key to
  `UserCredentials.id`; deleting credentials cascades to the profile.

Registration inserts both rows in one transaction. Passwords never appear in
API responses. Email addresses are normalized to lowercase and the unique
constraint prevents duplicate accounts.

## 4. Start the API and frontend

In one PowerShell terminal:

```powershell
Set-Location backend
npm.cmd install
npm.cmd run dev
```

In a second terminal:

```powershell
Set-Location frontend
npm.cmd run dev
```

Open the Vite URL (normally `http://localhost:5173`). The frontend sends
requests to `http://localhost:3001`; configure `VITE_API_URL` if the API runs
elsewhere. The backend reads its database and administrator settings from
`backend\.env`.

## 5. Authentication and profile endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Check API availability |
| `POST` | `/api/auth/register` | Register a regular user and create a session |
| `POST` | `/api/auth/login` | Verify credentials and create a session |
| `GET` | `/api/auth/me` | Return the authenticated user's public details |
| `POST` | `/api/auth/logout` | Revoke the current session |
| `GET` | `/api/auth/profile` | Retrieve the signed-in user's profile |
| `PUT` | `/api/auth/profile` | Save the signed-in user's profile name |

Authenticated routes require `Authorization: Bearer <token>`. Registration
requires a 2–80 character name, valid email, and 8–128 character password.
Profile updates accept a 2–80 character `name`; email and role are read-only
and cannot be changed through this endpoint.

Example profile update:

```powershell
$token = "<token returned by login or registration>"
Invoke-RestMethod `
  -Method Put `
  -Uri http://localhost:3001/api/auth/profile `
  -Headers @{ Authorization = "Bearer $token" } `
  -ContentType "application/json" `
  -Body '{"name":"Alex Example"}'
```

## 6. Run tests

```powershell
Set-Location backend
npm.cmd test
```

The API tests cover registration, duplicate emails, role restrictions, login,
invalid registration/profile inputs, authentication, and profile retrieval and
saving. They use the in-memory repository for isolation and do not require a
running MySQL service; the running API uses the MySQL repository.

## 7. Stop the database

```powershell
docker compose --env-file backend\.env down
```

This stops the container but preserves database data. To intentionally reset
all local database data, remove the named volume separately with
`docker compose --env-file backend\.env down -v`.

The schema file is applied automatically only when the MySQL data volume is
first created. For subsequent schema changes, apply a migration to the existing
database instead of expecting the initialization script to run again.


## Services and queues (Person 2)

Services and queues are stored in MySQL in the `Service` and `Queue` tables
defined in [`sql/schema.sql`](./sql/schema.sql).

- `Service`: primary key `id`, unique `name`, `description`,
  `duration_minutes` (CHECK 1 to 480), and `priority` (`Low`/`Medium`/`High`).
- `Queue`: primary key `id`, foreign key `service_id` to `Service.id`,
  `status` (`open`/`closed`), `created_at`, and `closed_at`. A stored generated
  column with a unique key allows only one open queue per service.

Opening a service inserts a new open `Queue` row. Closing it marks that row
closed, so past queues are kept as history. `isOpen` in API responses comes
from whether the service has an open queue, and `queueId` is the id of that
open queue (Person 3 can use it for `QueueEntry.queue_id`).

If your MySQL volume was created before these tables existed, the schema file
will not run again on its own. Either reset the volume with
`docker compose --env-file backend\.env down -v` and start it again, or load
the new tables into the running container:

```powershell
Get-Content backend\sql\schema.sql | docker compose --env-file backend\.env exec -T mysql sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"'
```

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/services` | List services with open status |
| `GET` | `/api/services/:id` | Get one service |
| `POST` | `/api/services` | Admin creates a service and opens its queue |
| `PUT` | `/api/services/:id` | Admin edits a service |
| `PATCH` | `/api/services/:id/status` | Admin opens or closes the service queue |
| `GET` | `/api/services/:id/queues` | Admin views open and closed queues |
| `GET` | `/api/services/:id/wait-time` | User checks estimated wait |


## Queue entries, priority, and system integration (Person 3)

People waiting in a queue are stored in the `QueueEntry` table defined in
[`sql/schema.sql`](./sql/schema.sql). Each row links a `Queue` and a user and
has a `status` (`waiting`, `served`, `left`) and a `priority`.

**Priority.** `QueueEntry.priority` is `1` (Low), `2` (Medium), or `3` (High).
The waiting list is always ordered by priority, highest first, and then by who
joined earliest, so "Serve Next User" takes the highest priority person who has
waited longest.

- When a user joins they can send `{ "priority": "Low" | "Medium" | "High" }`.
  If they send nothing, the entry takes the priority level of the service.
  Any other value is rejected with `400`.
- An administrator can change the priority of someone who is waiting, or remove
  them from the queue. Both actions save a notification for that user, and a
  removal also saves a "Left queue" history row.
- Closing a service (from the Admin Dashboard or by editing the service) removes
  everyone who was waiting, and each of them gets a history row and a
  notification saying the queue was closed.

**Service duration.** The expected duration must be a whole number from 1 to
480, sent as a number or a string of digits. Values such as `true`, `"abc"`,
`12.5`, or an empty value are rejected with `400`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/queues/me/active` | The signed-in user's current queue, with `serviceName` and position |
| `POST` | `/api/queues/:serviceId/join` | Join a queue (optional `priority` in the body) |
| `POST` | `/api/queues/:serviceId/leave` | Leave a queue |
| `GET` | `/api/queues/:serviceId/status` | The signed-in user's position and status |
| `GET` | `/api/queues/:serviceId` | Admin: the waiting list in serving order |
| `POST` | `/api/queues/:serviceId/next` | Admin: serve the next user |
| `PATCH` | `/api/queues/:serviceId/entries/:userId/priority` | Admin: set a waiting user's priority (`{ "priority": "High" }`) |
| `DELETE` | `/api/queues/:serviceId/entries/:userId` | Admin: remove a waiting user |

The frontend has no mock data: the User Dashboard, Join Queue, Queue Status,
History, Notifications, and the admin pages all read from these endpoints and
refresh every few seconds, so a service created by an administrator shows up for
users without a restart.

If your MySQL volume was created before the Final Project changes, no new tables
or columns are needed. People who were already waiting have the old priority
value `0`; set them to Medium once so they sort with new entries:

```powershell
"UPDATE QueueEntry SET priority = 2 WHERE priority = 0 AND status = 'waiting';" | docker compose --env-file backend\.env exec -T mysql sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"'
```


## Notifications and history (Person 4)

Notifications and queue participation history are stored in MySQL in the
`Notification` table defined in [`sql/schema.sql`](./sql/schema.sql). One table
holds both kinds of row, as the assignment describes a single Notification/History
table with a user ID, message, timestamp, and status:

- `Notification`: primary key `id`, foreign key `user_id` to `UserCredentials.id`
  (deleting a user removes their rows), `kind` (`notification`/`history`),
  `message`, `status`, an optional foreign key `service_id` to `Service.id`, and
  `created_at`.
- For `kind = 'notification'`, `status` is `sent` or `viewed`.
- For `kind = 'history'`, `status` is `joined`, `left`, or `served`, and
  `service_id` links the row to the service so the History page can show its name.

Rows are written automatically by the queue wrapper in `src/queueActivity.js`:
joining saves a history row and a notification, being within two places of the
front saves a "close to being served" notification, and leaving or being served
saves the matching history row and notification. The API only ever returns the
signed-in user's rows.

If your MySQL volume was created before this table existed, load it the same way
as the Person 2 tables (reset the volume, or pipe `sql/schema.sql` into the
running container).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/notifications` | List the signed-in user's notifications and unread count |
| `PATCH` | `/api/notifications/:id/read` | Mark one notification as read |
| `POST` | `/api/notifications/read-all` | Mark every notification as read |
| `DELETE` | `/api/notifications` | Clear the signed-in user's notifications |
| `GET` | `/api/history` | List the signed-in user's queue history |
| `GET` | `/api/dashboard` | Admin: services with status and live queue length |
| `GET` | `/api/reports` | Admin: customer participation and queue performance report |

The administrator Reports page is available at `/admin/reports`. It supports
`fromDate`, `toDate`, and `serviceId` query filters, and exports the filtered
report as CSV. Report activity is read from durable `QueueEntry` rows and
joined with current customer profiles and service details. Served entries
include their measured wait time; totals include served users and average wait.

### Integration tests and coverage

`npm.cmd test` runs every unit and integration test with the in-memory
repositories, so it does not need MySQL. `test/integration.test.js` also contains
a MySQL persistence test that only runs when the database settings are available:

```powershell
Set-Location backend
node --env-file=.env --test test/integration.test.js
```

Run the combined code coverage report with:

```powershell
npm.cmd run coverage
```
