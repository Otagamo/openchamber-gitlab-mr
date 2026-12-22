<p align="center">
  <img src="docs/images/panel-overview.png" width="360" alt="GitLab MRs panel in OpenChamber showing open merge requests grouped by project">
</p>

<h1 align="center">GitLab MRs for OpenChamber</h1>

<p align="center">
  <strong>Your GitLab merge requests, right inside OpenChamber.</strong><br>
  See what is open, jump to the right session, and ask your agent for a review — without hopping between browser tabs.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/OpenChamber-%3E%3D%202.11.1-2f81f7?style=flat-square" alt="Requires OpenChamber 2.11.1 or later">
  <img src="https://img.shields.io/badge/GitLab-API%20v4-fc6d26?style=flat-square" alt="Uses the GitLab v4 API">
  <img src="https://img.shields.io/badge/token-read__api-1f883d?style=flat-square" alt="Minimum-permission read_api token">
</p>

---

## What is this extension?

**GitLab MRs** is an [OpenChamber](https://docs.openchamber.dev/sdk/) extension that shows all **open merge requests** from the projects you are working on in a side panel — and also adds a compact summary to OpenChamber's native **Work Status** section.

It is built for everyday development:

- open OpenChamber and immediately see which merge requests are waiting for you;
- each MR is grouped by project, with `!iid`, branches, time since last update, and author;
- one click opens the project's **session**, opens the **MR on GitLab**, sends a **review prompt to the agent**, or **attaches the MR to your chat**;
- when a new MR appears while you work, the extension can notify you.

Everything is read-only on GitLab: the extension reads open merge requests, but **never merges, comments, edits labels, pushes, or changes anything**.

---

## What is it good for?

| Situation | What the extension does for you |
| --- | --- |
| You want to know what is open across your projects | Lists open MRs grouped by project with counts and a configurable scope |
| You need to review an MR without losing session context | **Ask agent** puts a complete review prompt into the OpenChamber chat |
| You just want to open the MR on GitLab | **Browse** opens the MR in your browser and keeps the extension panel active |
| The MR belongs to another project with a running session | **Session** switches to that project's active/latest session |
| You want to use the MR as chat context | **Attach** adds an MR chip to the chat composer |
| A new MR was just opened and you want to know | The background monitor sends a notification for new MRs |

---

## First step: create a GitLab token with minimum permissions

> **Important:** the extension only needs to **read** merge requests. Create a new token just for it, with the least privilege possible.

### Step by step in GitLab

1. Sign in to your GitLab (for example, `https://gitlab.wefor.com.br`).
2. Click your avatar in the top-right corner → **Preferences** (or **User settings**) → **Access Tokens**.
3. Click **Add new token** (or **New token**).
4. Give it a recognizable name, for example `openchamber-gitlab-mr`.
5. Choose a **short expiration** — **30 days** is recommended.
6. Under **Scopes**, select **only `read_api`**:

   | Scope | Select? | Why |
   | --- | --- | --- |
   | `read_api` | Yes — the only one needed | Allows reading merge requests from projects your user can access |
   | `api` | No | Would grant write access (comments, merge, changes) |
   | `read_repository` / `write_repository` | No | The extension does not clone or modify code |
   | `read_user` | No | The extension does not need to read your profile |

7. Click **Generate token** and **copy it right away** — GitLab shows the value only once.
8. Open the **GitLab MRs** panel in OpenChamber → gear icon **Settings** → paste it into **Access token (read_api)**. The field behaves like a password and saves automatically.
9. Fill in **GitLab host** with your GitLab address, for example `gitlab.wefor.com.br` (`https://` is optional).

### “Do I need one token per project?”

**No.** To see MRs from **any project** your user can access, use a **personal access token (PAT)** with `read_api`, as above. It works across all projects visible to your user, not just one project.

- If you intentionally want to limit access to one project or group, there are **project access tokens** and **group access tokens** — but they only work for that project/group.
- If your account is not an administrator and the GitLab UI does not let you create a PAT with `read_api`, create it directly in **Preferences → Access Tokens**; the extension does not require administrator access.
- You can create the token manually in the GitLab UI or, if you use `glab`, from the command line:

  ```sh
  glab token create openchamber-gitlab-mr \
    --user root \
    --scope read_api \
    --duration 30d \
    --description "OpenChamber GitLab MRs (read_api)"
  ```

  > The command prints the token once in your terminal. Never paste the value into chats, logs, or shared files.

### Taking care of the token

- Since the token has a short lifetime, **rotate it periodically**: create a new `read_api` token, update it under **Settings → Access token**, and revoke the old one in **GitLab → Preferences → Access Tokens**.
- **Never** use a token with `api`, `write_repository`, or administrator permissions just for this extension.
- OpenChamber 2.11.1 stores secret settings in your profile's `guest-auth.json` **without encryption at rest**. The extension **never exposes the token** in the panel, logs, or service responses, and only sends it to your configured GitLab — but anyone with access to your OS user or a backup/sync of that folder can read the file. So: use the minimum scope, a short expiration, avoid syncing/backing up `.config/openchamber`, and rotate the token if in doubt.
- For the full technical security audit, see [`docs/auditoria-seguranca.md`](docs/auditoria-seguranca.md).

---

## Installation

**Requirements**

- **OpenChamber 2.11.1 or later**
- A GitLab reachable over **HTTPS** (`gitlab.com` or self-hosted, e.g. `gitlab.wefor.com.br`)
- Access to one or more Git projects whose remote points to that GitLab
- Git installed (the extension reads the project's remote to find the GitLab project)

**Steps**

1. In OpenChamber, open **Settings → Extensions**.
2. Under **Add extension (Folder, ZIP, or Git URL)**, add this project folder **or** the Git URL:

   ```text
   https://gitlab.com/otagamo/openchamber-gitlab-mr.git
   ```

3. Approve the permissions requested in the dialog:
   - **Run a local service** — needed to talk to GitLab and save settings from the panel;
   - **Send notifications** — for new-MR alerts;
   - **Session metadata** (`sessions`) — lets **Session** and **Browse** know which session to open;
   - **OpenCode read-only metadata** (`opencode`) — discovers projects with active/recent sessions. Metadata only (directory and timestamps), never conversations.
4. Go to **Settings → Extensions → GitLab MRs**:
   - **GitLab host**: e.g. `gitlab.wefor.com.br`
   - **Access token (read_api)**: paste the minimum-permission token you created
   - **Projects shown**: `Current project only`, `Projects with running sessions`, `Projects with recent sessions` (default), or `All registered projects`
   - **Recent session window**: `Last hour`, `Last 24 hours` (default), `Last 3 days`, or `Last 7 days`
5. To receive notifications, also enable the extension under **Settings → Notifications → GitLab MRs**.
6. Click the **GitLab MRs** icon on OpenChamber's right sidebar. Done!

> The extension interface (buttons, panel, Work Status, and settings) is in **English**, matching OpenChamber's convention. Labels appear as `Session`, `Browse`, `Ask agent`, `Attach`, `Copy link`, `Settings`, and `Refresh`.

---

## Screenshots

<p align="center">
  <img src="docs/images/panel-overview.png" width="330" alt="GitLab MRs panel with cards grouped by project and Session, Browse, Ask agent, Attach, and Copy link buttons">
  <img src="docs/images/settings-overview.png" width="330" alt="Settings screen inside the extension panel with GitLab host, Access token, display scope, and notification fields">
</p>

<p align="center">
  <em>Left: GitLab MRs panel with open MRs grouped by project. Right: Settings screen inside the panel itself.</em>
</p>

### Ask agent prompt

<p align="center">
  <img src="docs/images/ask-agent-prompt.png" width="620" alt="Ask agent prompt in OpenChamber chat composer with project, author, MR URL, branches, and review instruction">
</p>

<p align="center">
  <em>Clicking a card or <strong>Ask agent</strong> fills the chat composer with the MR context and a review instruction.</em>
</p>

### What appears where

- **Header:** `!` icon, **GitLab MRs** title, total open-MR count in a blue pill, and the **Settings** (gear) and **Refresh** buttons.
- **Scope line:** how many projects were checked and which filter is active, e.g. `6 projects · recent sessions`.
- **Project group:** full project path, MR count, and individual cards.
- **MR card:** `!iid`, `source → target` branches, relative update time, title, and author.
- **Card actions:**
  - **Session** — switches to the project's active (or latest) session;
  - **Browse** — opens the MR on GitLab and keeps the extension panel active;
  - **Ask agent** — adds a review prompt to the chat with project, author, URL, branches, and an analysis instruction;
  - **Attach** — attaches the MR as a chip in the composer;
  - **Copy link** — copies the MR URL to the clipboard;
  - Clicking the **card** (outside its buttons) also triggers **Ask agent**.

---

## Everything the extension does

- **Dedicated side panel** — OpenChamber rail icon, project-grouped cards, automatic refresh every 10 seconds, and a manual **Refresh** button.
- **Work Status** — a native OpenChamber section (up to 15 rows) listing open MRs as `!iid · short-project`, with a `N open · M projects` summary and links to open each MR.
- **Configurable display scope** — show just the current project, projects with running sessions, projects with recent sessions (default: last 24 h), or all registered projects. Projects are deduplicated per GitLab project.
- **OpenChamber actions** — **Session**, **Browse**, **Ask agent**, **Attach**, and **Copy link** right on each card, with no manual copy/paste of branches or prompt text.
- **New MR notifications** — a background monitor checks selected projects periodically and alerts you when a new MR appears. Configure **Projects to watch** (`All registered projects`, `Projects with running sessions`, or `Off`) and **Check interval** (1, 2, 5, or 10 minutes; default 2 min).
  - The first read of each project is a silent baseline: only MRs created **after** that trigger a notification.
  - Notifications require enabling **GitLab MRs** under **Settings → Notifications** in OpenChamber.
- **Settings inside the panel** — the gear icon opens an inline settings screen (with a **Back** button), without opening another window or browser. Changes save automatically.
- **Friendly errors** — short messages tell you what to do when the token is missing, the host is invalid, the project is not a Git project, the token expired, or GitLab is unreachable. Error/config banners include a **Copy Text** button to copy the message.
- **English UI** — labels and messages follow OpenChamber's default language.

---

## Settings explained

| Field | What it does | Tip |
| --- | --- | --- |
| **GitLab host** | Your GitLab address (e.g. `gitlab.wefor.com.br`) | Must be HTTPS; no port, path, or credentials |
| **Access token (read_api)** | Token the extension uses to read MRs | Always `read_api`; blank keeps the current token; `Token saved` appears after saving |
| **Projects shown** | Which projects appear in the panel and Work Status | `Projects with recent sessions` is a balanced default; `All registered projects` scans every registered project |
| **Recent session window** | How far back a session counts as “recent” | Default `Last 24 hours`; used by `Projects with recent sessions` |
| **Projects to watch** | Which projects the notification monitor watches | `Off` turns alerts off; `All registered projects` watches everything |
| **Check interval** | How often background checks run | 2 minutes is the default; longer intervals use fewer resources |

---

## Security and privacy (in plain language)

- **Minimum-permission token:** only `read_api`; never use `api` or `write_repository` for this extension.
- **Read-only on GitLab:** the extension only sends `GET` requests for open merge requests; it never merges, comments, labels, pushes, or modifies anything.
- **The token never appears in the panel:** only the extension's local service reads it and sends it to the configured GitLab in the `PRIVATE-TOKEN` header; it never appears in logs, panel responses, Work Status, or `watch-state.json`.
- **Local communication:** the service listens on `127.0.0.1` only and requires the access token issued by OpenChamber; external calls require HTTPS and do not follow redirects with credentials.
- **What the extension reads from OpenCode:** project/session metadata only (directory and timestamps); never message content.
- **Host file caveat:** OpenChamber 2.11.1 stores secret settings in `guest-auth.json` in **plaintext**. The extension does not control that file; protect your OS profile, avoid syncing/backing up `.config/openchamber`, and use a short-lived token.
- **Full report:** [`docs/auditoria-seguranca.md`](docs/auditoria-seguranca.md).

---

## FAQ

**Does the extension change my merge requests?**
No. It only reads open MRs via `GET` on the GitLab v4 API. Actions happen locally in OpenChamber: opening a link in the browser, switching sessions, building a prompt, attaching a chip, and copying a link.

**Will this be expensive?**
There is no per-request cost beyond your GitLab itself. The panel is cached and polls every 10 s; the notification monitor checks according to **Check interval**.

**Why don't MRs from another GitLab show up?**
Currently the extension uses **one GitLab host at a time** (one `host` and one `token`). The project's Git remote must match the configured host; in multi-project scopes, projects from other hosts are ignored. If you work with two GitLabs, switch host and token in Settings as needed.

**How many MRs are shown?**
The panel lists up to 15 open MRs per project, grouped by project; Work Status shows up to 15 rows (native 16-row limit). Multi-project scopes check at most 50 projects and the 500 most recent sessions.

**Do I need `glab`?**
No. The extension calls GitLab's HTTPS API directly with the token you configured. `glab` is just an option for creating the token from the command line.

**My token expired or I see a permission error. What now?**
Create a new PAT with **only `read_api`**, update it under **Settings → Access token**, and revoke the old one in GitLab. Messages like `401`, `403`, or `Configuration needed` mean a missing/invalid token, insufficient scope, or a host mismatch.

**Why is the interface in English?**
The extension follows OpenChamber's convention and uses English labels (`Session`, `Browse`, `Ask agent`, `Attach`, `Copy link`, `Settings`, `Refresh`) for consistency with the rest of the app.

**Where are my settings stored?**
Under OpenChamber's **Settings → Extensions → GitLab MRs**, persisted by the OpenChamber host. The notification state (`lastIid` per project) lives in `guest-data/gitlab-mr/watch-state.json`, with no tokens or MR content.

**Why does the service use memory while the panel is closed?**
Because it keeps the notification monitor running (`keepRunning`). To save memory, set **Projects to watch** to `Off` or disable the extension when not in use; see [`docs/uso-de-memoria.md`](docs/uso-de-memoria.md).

---

## Current limitations (in full transparency)

- **One GitLab host at a time** (no per-host token selection).
- **Open MRs only** (`state=opened`); closed/merged MRs and branch filters are not shown.
- The Work Status section uses the native **16-row limit**; the side panel shows all groups, with up to 15 MRs per project.
- Multi-project reads are capped at **50 projects** per cycle and the **500 most recent sessions**; partial failures show as warnings, and without OpenCode available the extension falls back to the current project/previously seen directories.
- One `token` covers one host; to switch GitLab, update **GitLab host** and **Access token** in settings.
- OpenChamber 2.11.1 stores the secret setting in plaintext in `guest-auth.json`; the extension cannot encrypt the host's storage (see the audit).

---

## For developers

Want to understand or contribute to the code? Technical documentation is in [`docs/proposta-extensao.md`](docs/proposta-extensao.md).

**Structure**

```text
service/            local service (Node HTTP on 127.0.0.1)
  git-remote.ts     resolves the directory's Git remote
  gitlab.ts         GitLab v4 API client (GET only)
  opencode.ts       read-only OpenCode metadata client
  notifications.ts  notification state and message builder
  status-view.ts    Work Status rows
  app.ts            /health, /status, /mrs, /settings, /check routes
  main.ts           service entry point
  main.js           generated bundle
panel/              rail panel (extension iframe)
  main.ts           panel UI and inline settings
  settings-schema.ts mirror schema of manifest settings
  session-target.ts picks the session for an MR's project
  index.html        styles using --oc-* tokens
  main.js           generated bundle
docs/               proposal, security audit, memory usage, images
```

**Commands**

```sh
npm install
npm run check     # typecheck + build + tests (56 tests)
npm run test      # unit and HTTP tests with a real loopback server
npm run build     # generates service/main.js and panel/main.js
```

After changing `service/` or `panel/`, run `npm run build`. Manifest changes (`package.json`) require disabling/enabling the extension under **Settings → Extensions**, or reloading the panel for UI-only changes. The service is a long-running process: after changing `service/`, disable/enable the extension or restart OpenChamber.
