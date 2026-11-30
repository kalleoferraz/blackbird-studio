# Roles and permissions: implementation plan

Drafted 2026-11-30 from the code on `main` (`df42295`). Status: **draft, not yet approved**. The agreed roles and permission matrix are in the Project Bible, section 5, Membership rules; this file says how to build them. The open points were decided on 2026-11-30 and are worked in below.

## Approach

- A fixed role-to-permission map in `src/shared/permissions.ts`, used by server and web: `can(role, permission)`. Voice actor permissions marked *own* also need the cue's character to be assigned to the member.
- `accessTo(q, userId, projectId, { need })` replaces `{ edit: true }`; new `accessToCue` and `accessToCharacter` also check *own*. Removing `edit` lets the type checker find every call site.
- The server enforces everything. Hiding controls in the web app is convenience only.
- No new role may be assigned before step 3 is deployed. Preview and Published share the database; older code treats every non-author as a viewer, which is safe.

## Steps

Each step ends with tests passing and can be committed on its own.

### 1. Database (migration `0017`)

- Append `editor`, `voice_actor`, `reviewer` to the `membership.role` enum. `narrator` stays unused for now (additive-only rule; no route writes it) and is removed in a later publish.
- New table `membership_character` (`user_id`, `project_id`, `character_id`): primary key over all three; FK to `membership` `CASCADE`, to `character` `RESTRICT`; index on `character_id`.
- `ROLES` in `src/auth/accounts.ts`.
- Deleting a project: remove these rows before the characters.
- Removing a character assigned to a voice actor: refused, naming the member.

### 2. Permission map

- Permission names and the role map; a test that spells out the whole matrix.
- `Access` returns the role, its permissions and the assigned character IDs.

### 3. Server routes

| Permission | Routes (under `/api`) |
| --- | --- |
| `project.view` | story, segments, characters, notes, references, snapshots, integrations, project voice settings (read), clip info, peaks, light file variant |
| `project.edit` | `PATCH projects/:id`, cover (including listing and selecting older covers), character placeholder, repo folder |
| `project.delete` | `DELETE projects/:id` |
| `project.export` | `export`, `export/check` |
| `project.restore` | `library/restore`, `restore-check`; "add files to the existing project" on import |
| `members.view` / `members.manage` | member list / user search, member `PUT` and `DELETE` |
| `snapshot.save` | `POST projects/:id/snapshot` |
| `script.edit` | chapters, segments, scenes, cues (add, edit, place, shift, move, delete), lanes |
| `characters.edit` | characters; removing a picture |
| `characters.picture` (*own*) | `PUT characters/:id/picture`, listing and selecting older pictures |
| `voices.manage` | all other `voices/*`, character voice routes, voice previews, sample text, speech cues, project voice settings (write) |
| `take.add` (*own*) | recording and upload on a cue, `POST cues/:id/clips`, the audio picker list (`projects/:id/audio`) |
| `take.edit` (*own*) | `PATCH` (trim, gain and audio settings) and `DELETE clips/:id`, `choose-clip`, `PATCH cues/:id` when it only mutes, `assets/:id/retry` |
| `ai.generate` | `cues/:id/generate*`, sound-effect generation, keeping pending takes |
| `library.manage` | library listing, folders, files, verify, asset move, rename, replace, delete; original file variant |
| `notes.comment`, `notes.task`, `notes.check` (*own* for voice actors) | note routes, by type |
| `notes.reference` | reference notes, `POST projects/:id/references` |
| `notes.deleteOthers` | `DELETE notes/:id` of another user |
| `documents.view` / `documents.edit` | reading documents / groups, documents, document files, `PATCH` and `DELETE references/:id` |

Details to handle:

- **File route** (`assets/:id/file`): without `library.manage`, a WAV gets only its MP3 and a large image only its reduced copy, whatever the query says. While the MP3 is still being made, there is nothing to serve. Assets with no lightweight copy (uploaded MP3, small image) are served as they are. With `documents.view`, a file that is neither audio nor image and is embedded in a document is served as it is. Cover and character pictures follow the same rule everywhere, Project View and character profiles included.
- **Voice actor on cue-less targets:** *own* covers notes on their cues and on their assigned characters.
- **Retry** on a failed encode: *own* means the file is a take on one of the voice actor's cues; authors and editors may retry any.
- **Lane levels** are not part of a take: `script.edit`.
- **References:** without `notes.deleteOthers` and `documents.edit` (reviewers), an existing source cannot be changed; they create new sources and use existing ones.
- **Viewers and documents:** references and notes that point at a document are listed, with the document's key and heading in the note data. No other document content is sent, and the web app shows the key without a link.
- **Clone voices** span projects (`voices/clones/*`): keep the check on the project in the URL, now `voices.manage`.
- **Pending takes and sound-effect variations** stay bound to the user who made them, plus `ai.generate`.
- **Last-author rules** (member routes, admin disabling a user) keep counting authors only.

### 4. Members

- `PUT members/:userId` takes `{ role, characterIds }`. A voice actor needs at least one character of this project; other roles clear the list.
- Members table: six roles and a character multi-select; shown to authors and editors, editable by authors. Adding a member uses the same controls.
- Accounts screen (admin): show the real role names.

### 5. Web app

- `GET projects/:id` returns the role, permissions and character IDs.
- Replace the single `readOnly` flag (`ScriptView` and the panels below it) with permission checks: script and index, writing panel, timeline (desktop and phone), characters and voices, library tab and character files, notes, documents, Project View (including Manage Project), snapshot button, project cards.
- Voice actors: record button and audio menu only on their cues; picture upload and older versions only on their characters, no picture removal; no Generate, no lane levels, no timing edits.
- Viewers: document keys in the cue popup and the Notes tab are plain text.

### 6. Upload on a cue (new feature)

Today a file reaches a cue only through the library upload followed by "Choose audio…". Add **Upload audio…** to the cue's audio menu, for everyone with `take.add`: the file is stored under `Storyline` with the naming pattern and added as the chosen take with origin `uploaded`, without teaching the speech rate. The recording route can carry it with a source parameter.

### 7. Picture and cover versions (new feature)

Today a new picture permanently deletes the earlier `Profile` file. Instead, keep it, with the rules of the cover versions (`src/library/covers.ts`):

- The picture being replaced or removed is renamed `Profile_{YYYYMMDD-HHmm}.<ext>` (UTC) in the character's picture folder, with its reduced copy. If that name is taken (second change within the same minute), it is deleted instead, only if nothing else uses it. A picture that is not the character's own `Profile` file (an image reused from elsewhere) keeps its name.
- Uploading content identical to an earlier version of this character offers to make that version current again.
- **Select older version** button in the character profile, shown only if an earlier version exists: lists them and makes the chosen one current. New routes: list and use (`characters.picture`).
- Upload and Select older version: authors, editors and the character's voice actor. Remove: authors and editors. Deleting old versions stays a library action.
- **Cover:** the same button in Project View, shown only if an earlier cover exists, for `project.edit`. It uses the existing `cover/use` route; a list route is new.
- No migration. Useful without the roles; can be built at any point.

### 8. Verification

- API tests: one user per role against each permission, including *own* and not-own cues and characters, file variants and the last-author rule; picture and cover versions (replace, same minute, remove, select).
- `typecheck`, `web:typecheck`, `test`, `web:build`.
- Manual pass on Preview with a voice actor and a viewer account, desktop and phone.
