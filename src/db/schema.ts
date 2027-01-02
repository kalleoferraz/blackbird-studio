import type { ReviewInfo } from '../shared/review.js';
import type { CostParts } from '../shared/llm.js';
import type { Suggestion } from '../shared/suggestions.js';
/**
 * Blackbird Script Studio: Drizzle schema (MySQL).
 *
 * Mirrors the "Physical schema" section of docs/PROJECT_BIBLE.md. The key types, collations and
 * delete rules were checked on the host's database in the 2026-10-15 spike (see the Bible); the
 * migration itself has not been applied there yet.
 *
 * Conventions
 * - Ids are app-generated ULIDs: CHAR(26) ascii_bin, same type on every foreign key column.
 * - Text uses the database default collation. Where case-insensitive uniqueness matters
 *   (user.email, asset.path, reference.ref_key) the column states utf8mb4_unicode_ci itself.
 *   Create the database with DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci.
 * - Times are integer milliseconds; timestamps are DATETIME(3) in UTC, set by the app.
 * - Closed sets are ENUMs; adding a value is an additive migration.
 * - Rules the database cannot express (cue overlap on a lane, a cue's lane and scene sharing a segment,
 *   asset immutability, reply rules for notes) are enforced by the app.
 */
import {
  bigint,
  double,
  foreignKey,
  boolean,
  customType,
  datetime,
  decimal,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  text,
  tinyint,
  uniqueIndex,
  varchar,
  type AnyMySqlColumn,
  mediumtext,
} from 'drizzle-orm/mysql-core';

// ---- column helpers -------------------------------------------------------

/** ULID: CHAR(26), ASCII, binary collation (case-sensitive, compact, readable in the host's database view). */
const ulid = customType<{ data: string }>({
  dataType: () => 'char(26) character set ascii collate ascii_bin',
});

/** Fixed-length ASCII text, case-sensitive (hashes, commit SHAs, colours). */
const asciiChar = customType<{ data: string; config: { length: number } }>({
  dataType: (config) => `char(${config?.length ?? 1}) character set ascii collate ascii_bin`,
});

const asciiVarchar = customType<{ data: string; config: { length: number } }>({
  dataType: (config) => `varchar(${config?.length ?? 64}) character set ascii collate ascii_bin`,
});

/** Case-insensitive, accent-insensitive text (utf8mb4_unicode_ci), for columns that carry a uniqueness rule. */
const ciVarchar = customType<{ data: string; config: { length: number } }>({
  dataType: (config) =>
    `varchar(${config?.length ?? 255}) character set utf8mb4 collate utf8mb4_unicode_ci`,
});

const ts = (name: string) => datetime(name, { mode: 'date', fsp: 3 });
const createdAt = () => ts('created_at').notNull();
const updatedAt = () => ts('updated_at').notNull();

const mediumBlob = customType<{ data: Buffer }>({
  dataType: () => 'mediumblob',
});

const ms = (name: string) => int(name, { unsigned: true });
const position = () => smallint('position', { unsigned: true }).notNull();

// ---- accounts -------------------------------------------------------------

export const user = mysqlTable(
  'user',
  {
    id: ulid('id').primaryKey(),
    email: ciVarchar('email', { length: 254 }).notNull(), // stored lowercase
    passwordHash: varchar('password_hash', { length: 255 }).notNull(), // scrypt string with its parameters
    displayName: varchar('display_name', { length: 100 }).notNull(),
    disabledAt: ts('disabled_at'), // set: the user cannot log in and every session cookie stops working
    locale: varchar('locale', { length: 5 }), // the language of the app's interface (shared/app-locales.ts); null: not chosen yet
    pictureId: ulid('picture_id'), // the row of user_picture; null: the initials show
    mustChangePassword: boolean('must_change_password').notNull().default(false), // set after a temporary password
  developer: boolean('developer').notNull().default(false), // set by the admin: sees what is for developing the app, in the live app too
  lastLoginAt: ts('last_login_at'),
  lastEditAt: ts('last_edit_at'), // set by the touch helper for the acting user
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('user_email_uq').on(t.email)],
);

/** A person's profile picture, cropped to a small square in the browser. A new picture gets a new ID, so browsers may keep the old address. */
export const userPicture = mysqlTable(
  'user_picture',
  {
    id: ulid('id').primaryKey(),
    userId: ulid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    mediaType: asciiVarchar('media_type', { length: 32 }).notNull(),
    data: mediumBlob('data').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('user_picture_user_uq').on(t.userId)],
);

export const team = mysqlTable(
  'team',
  {
    id: ulid('id').primaryKey(),
    name: varchar('name', { length: 100 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('team_name_uq').on(t.name)],
);

export const teamMember = mysqlTable(
  'team_member',
  {
    teamId: ulid('team_id')
      .notNull()
      .references(() => team.id, { onDelete: 'cascade' }),
    userId: ulid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index('team_member_user_idx').on(t.userId)],
);

// ---- project ----------------------------------------------------------------

export const project = mysqlTable('project', {
  id: ulid('id').primaryKey(),
  type: mysqlEnum('type', ['audiobook', 'textbook', 'film', 'series', 'podcast']).notNull().default('audiobook'),
  title: varchar('title', { length: 200 }).notNull(),
  subtitle: varchar('subtitle', { length: 200 }),
  language: varchar('language', { length: 10 }).notNull(), // BCP 47, such as pt-BR
  // What the recorded speech takes taught the speech-length estimate: speaking units and the milliseconds they took (see src/shared/estimate.ts).
  speechUnits: double('speech_units').notNull().default(0),
  speechMs: bigint('speech_ms', { mode: 'number', unsigned: true }).notNull().default(0),
  // Cyclic with asset: the constraint is emitted as a separate ALTER TABLE by drizzle-kit.
  coverAssetId: ulid('cover_asset_id').references((): AnyMySqlColumn => asset.id, {
    onDelete: 'set null',
  }),
  // The part of the cover shown in the Projects list. It counts only while assetId is still the cover.
  coverCrop: json('cover_crop').$type<{ assetId: string; x: number; y: number; w: number; h: number }>(),
  // Increased by the touch helper on every write; a push clears dirtySince only if the revision is unchanged.
  revision: bigint('revision', { mode: 'number', unsigned: true }).notNull().default(0),
  dirtySince: ts('dirty_since'),
  lastEditedAt: ts('last_edited_at'), // set by the touch helper on every write that ends up in a snapshot
  activeSession: ulid('active_session'),
  // Folder name in the snapshot repo: suggested from the title at creation, unique ignoring case, not changed by title edits.
  documentsReady: boolean('documents_ready').notNull().default(false), // the default document groups were made
  repoFolder: ciVarchar('repo_folder', { length: 80 }),
  // ElevenLabs choices of this media project (Bible, decision log 2026-11-20); null uses the app's defaults.
  voiceModel: asciiVarchar('voice_model', { length: 64 }),
  voiceOutputFormat: asciiVarchar('voice_output_format', { length: 40 }),
  trashHours: smallint('trash_hours', { unsigned: true }).notNull().default(24), // how long deleted files stay in the Trash
  // The author whose accounts the project uses (Bible, decision log 2026-12-25). Read it with projectOwner (src/server/owner.ts): it may be empty.
  ownerUserId: ulid('owner_user_id').references((): AnyMySqlColumn => user.id, { onDelete: 'set null' }),
  aiPrompt: text('ai_prompt'), // what every AI assistant is told about this project
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('project_repo_folder_uq').on(t.repoFolder)]);

/**
 * An edition: one version of the media project's script (the original, a translation or another version), in a
 * language and locale (one BCP 47 tag, such as pt-BR), with its own title, subtitle and nickname (Bible, section 5,
 * Editions). The source never changes and is kept as an ID even after its edition is removed, so it has no foreign key.
 */
export const edition = mysqlTable(
  'edition',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    language: varchar('language', { length: 16 }).notNull(), // BCP 47 with the region, such as pt-BR
    title: varchar('title', { length: 200 }).notNull(),
    subtitle: varchar('subtitle', { length: 200 }),
    nickname: varchar('nickname', { length: 200 }), // free text, such as "2nd Edition in English"
    sourceEditionId: ulid('source_edition_id'), // null for an original; no foreign key on purpose
    isOriginal: boolean('is_original').notNull().default(false),
    // The edition's library folder under Editions/ ("{lang} - {title}", sanitized); null for the original, whose files sit at the root.
    folder: varchar('folder', { length: 120 }),
    coverAssetId: ulid('cover_asset_id').references((): AnyMySqlColumn => asset.id, { onDelete: 'set null' }),
    aiPrompt: text('ai_prompt'), // what every AI assistant is told about this edition, after the project's
    // What the recorded speech takes of this edition taught the speech-length estimate (it depends on the language).
    speechUnits: double('speech_units').notNull().default(0),
    speechMs: bigint('speech_ms', { mode: 'number', unsigned: true }).notNull().default(0),
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('edition_project_idx').on(t.projectId)],
);

export const membership = mysqlTable(
  'membership',
  {
    userId: ulid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // One role per membership for now; several roles later means a user_roles table.
    role: mysqlEnum('role', ['author', 'narrator', 'translator', 'reader']).notNull(),
    // The edition this member last chose in the script (null: the default); remembered per user and project.
    lastEditionId: ulid('last_edition_id'),
    // Whether the member sees prices here (src/shared/costs.ts); without meaning for the project's owner.
    costs: mysqlEnum('costs', ['hide', 'wanted', 'show']).notNull().default('wanted'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    index('membership_project_idx').on(t.projectId),
  ],
);

/**
 * A member's role in one edition (Bible, section 5, Editions: every role except author is given per edition).
 * The project-level membership still says who belongs to the media project and who is an author; an author's
 * role covers every edition and needs no row here. A non-author with no edition left loses the membership.
 */
export const editionMember = mysqlTable(
  'edition_member',
  {
    userId: ulid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    editionId: ulid('edition_id')
      .notNull()
      .references(() => edition.id, { onDelete: 'cascade' }),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    role: mysqlEnum('role', ['editor', 'voice_actor', 'translator', 'reviewer', 'reader']).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.editionId] }),
    index('edition_member_edition_idx').on(t.editionId),
    index('edition_member_project_user_idx').on(t.projectId, t.userId),
  ],
);

/**
 * The characters of a voice actor in one edition (plan: docs/ROLES_PLAN.md). A voice actor has at least one; each
 * is assigned individually. A character cannot be removed while a voice actor is assigned to it.
 */
export const editionMemberCharacter = mysqlTable(
  'edition_member_character',
  {
    userId: ulid('user_id').notNull(),
    editionId: ulid('edition_id').notNull(),
    characterId: ulid('character_id')
      .notNull()
      .references(() => character.id, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.editionId, t.characterId] }),
    index('edition_member_character_character_idx').on(t.characterId),
    foreignKey({ columns: [t.userId, t.editionId], foreignColumns: [editionMember.userId, editionMember.editionId], name: 'emc_member_fk' }).onDelete('cascade'),
  ],
);

// ---- library ----------------------------------------------------------------

export const asset = mysqlTable(
  'asset',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    path: ciVarchar('path', { length: 255 }).notNull(),
    hash: asciiChar('hash', { length: 64 }).notNull(), // SHA-256 of the audio samples (bytes for other files), lowercase hex
    mediaKind: mysqlEnum('media_kind', ['audio', 'image', 'video', 'document', 'other']).notNull(),
    size: bigint('size', { mode: 'number', unsigned: true }).notNull(),
    sizeLightweight: bigint('size_lightweight', { mode: 'number', unsigned: true }), // null: no lightweight copy
    lightweightPath: ciVarchar('lightweight_path', { length: 255 }), // the derived copy (MP3 of a WAV, reduced image)
    mediaInfo: json('media_info'), // duration, sample rate, channels, bit depth, ...
    // Audio only, measured when the file is processed or first needed (Bible, decision log 2026-11-20, lane levels):
    // integrated loudness (null: silence or too short to measure) and the loudest sample. A null peak means not measured yet.
    loudnessLufs: decimal('loudness_lufs', { precision: 5, scale: 2 }),
    peakDb: decimal('peak_db', { precision: 5, scale: 2 }),
    // The state of the encoding and peaks work, claimed by a worker with a conditional UPDATE.
    status: mysqlEnum('status', ['pending', 'processing', 'ready', 'failed'])
      .notNull()
      .default('pending'),
    // The reconciler's result: drives the red (missing) and amber (changed) icons.
    fileState: mysqlEnum('file_state', ['ok', 'missing', 'changed']).notNull().default('ok'),
    claimedBy: varchar('claimed_by', { length: 64 }),
    claimedAt: ts('claimed_at'),
    attempts: tinyint('attempts', { unsigned: true }).notNull().default(0),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('asset_project_hash_uq').on(t.projectId, t.hash),
    uniqueIndex('asset_project_path_uq').on(t.projectId, t.path),
    uniqueIndex('asset_project_lightweight_path_uq').on(t.projectId, t.lightweightPath), // several NULLs allowed
    index('asset_status_claimed_idx').on(t.status, t.claimedAt),
  ],
);

/** Files in a project's Trash (src/library/trash.ts): where each was, and its library row, for Restore. */
export const trashedFile = mysqlTable(
  'trashed_file',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    assetId: ulid('asset_id').notNull(), // the library row it had; no foreign key, that row is gone
    originalPath: varchar('original_path', { length: 255 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    lightweightPath: varchar('lightweight_path', { length: 255 }),
    size: bigint('size', { mode: 'number', unsigned: true }).notNull(),
    row: json('row').$type<Record<string, unknown>>().notNull(),
    deletedByUserId: ulid('deleted_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    deletedAt: ts('deleted_at').notNull(),
  },
  (t) => [index('trashed_file_project_idx').on(t.projectId, t.deletedAt), index('trashed_file_asset_idx').on(t.assetId)],
);

/**
 * Waveform peaks of an audio asset: one byte per `step_ms` (100), the loudest sample of the window on a decibel
 * scale (0 = -60 dB or silence, 255 = full scale). Written once when the asset is ready, so the library listing
 * never carries it. See src/audio/peaks.ts.
 */
export const assetPeaks = mysqlTable('asset_peaks', {
  assetId: ulid('asset_id')
    .primaryKey()
    .references(() => asset.id, { onDelete: 'cascade' }),
  stepMs: smallint('step_ms', { unsigned: true }).notNull().default(100),
  data: mediumBlob('data').notNull(),
  createdAt: createdAt(),
});

export const character = mysqlTable(
  'character',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    isNarrator: boolean('is_narrator').notNull().default(false), // the Narrator of the media project; cannot be removed
    // Removed in the original edition; the row stays while another edition still uses the character.
    removedInOriginal: boolean('removed_in_original').notNull().default(false),
    defaultColour: asciiChar('default_colour', { length: 7 }).notNull(), // #rrggbb
    pictureAssetId: ulid('picture_asset_id').references(() => asset.id, { onDelete: 'restrict' }),
    description: text('description'),
    folder: varchar('folder', { length: 30 }).notNull(), // sanitized folder name under Characters/, a number added on collision
    // The character's ElevenLabs voice (Bible, decision log 2026-11-20); all null until one is chosen.
    voiceId: asciiVarchar('voice_id', { length: 64 }),
    voiceName: varchar('voice_name', { length: 100 }), // the name shown in the app, as it was when chosen
    voiceSource: mysqlEnum('voice_source', ['account', 'public', 'clone', 'designed']), // designed: made by Voice Design (2026-11-21)
    voiceDirection: text('voice_direction'), // "Voice Settings": directions added to every generation as audio tags
    voiceSettings: json('voice_settings'), // { stability, similarity, style, speed, speakerBoost }, each optional
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('character_project_folder_uq').on(t.projectId, t.folder)],
);

/**
 * A character's translatable fields in an edition other than the original (Bible, section 5, Editions): characters
 * are shared, their name and description are per edition. The original edition uses the character row itself.
 * Library folders keep the original's name.
 */
export const characterEdition = mysqlTable(
  'character_edition',
  {
    characterId: ulid('character_id')
      .notNull()
      .references(() => character.id, { onDelete: 'cascade' }),
    editionId: ulid('edition_id')
      .notNull()
      .references(() => edition.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    description: text('description'),
    // What waits to be reviewed on the character in this edition (src/shared/review.ts); translation until translated.
    review: mysqlEnum('review', ['removed', 'translation', 'audio', 'consistency']).default('translation'),
    reviewInfo: json('review_info').$type<ReviewInfo>(),
    // Removed in this edition (it stays for the editions that still use it).
    removed: boolean('removed').notNull().default(false),
    // The voice this edition uses for the character, one of its voice list (null: none chosen). The original's is on the character row.
    voiceId: asciiVarchar('voice_id', { length: 64 }),
    voiceName: varchar('voice_name', { length: 100 }),
    voiceSource: mysqlEnum('voice_source', ['account', 'public', 'clone', 'designed']),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.characterId, t.editionId] }), index('character_edition_edition_idx').on(t.editionId)],
);

/** Every voice a character has had (generated, cloned or chosen), so each edition can pick one from a drop-down. */
export const characterVoice = mysqlTable(
  'character_voice',
  {
    characterId: ulid('character_id')
      .notNull()
      .references(() => character.id, { onDelete: 'cascade' }),
    voiceId: asciiVarchar('voice_id', { length: 64 }).notNull(),
    voiceName: varchar('voice_name', { length: 100 }).notNull(),
    voiceSource: mysqlEnum('voice_source', ['account', 'public', 'clone', 'designed']),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.characterId, t.voiceId] })],
);

// ---- the tree: chapter > segment > scene / lane > cue > clip -------------------

export const chapter = mysqlTable(
  'chapter',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    // The edition the chapter belongs to (set at startup for chapters made before editions; always set by the app).
    editionId: ulid('edition_id').references(() => edition.id, { onDelete: 'cascade' }),
    // The linked chapter in the source edition (Bible, section 5, Editions); null when not linked. It may point to a removed chapter.
    sourceId: ulid('source_id'),
    // 1..n across all chapters of the edition, the appendixes among them.
    position: position(),
    title: varchar('title', { length: 200 }).notNull(),
    // An appendix does not count: it has a letter instead of a number, wherever it stands (2026-12-29). The column keeps its first name.
    appendix: boolean('introductory').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('chapter_project_idx').on(t.projectId),
    uniqueIndex('chapter_edition_position_uq').on(t.editionId, t.position),
    index('chapter_source_idx').on(t.sourceId),
  ],
);

export const segment = mysqlTable(
  'segment',
  {
    id: ulid('id').primaryKey(),
    chapterId: ulid('chapter_id')
      .notNull()
      .references(() => chapter.id, { onDelete: 'cascade' }),
    sourceId: ulid('source_id'), // the linked segment in the source edition
    position: position(),
    title: varchar('title', { length: 200 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('segment_chapter_position_uq').on(t.chapterId, t.position), index('segment_source_idx').on(t.sourceId)],
);

export const scene = mysqlTable(
  'scene',
  {
    id: ulid('id').primaryKey(),
    segmentId: ulid('segment_id')
      .notNull()
      .references(() => segment.id, { onDelete: 'cascade' }),
    sourceId: ulid('source_id'), // the linked scene in the source edition
    position: position(),
    label: varchar('label', { length: 100 }),
    hidden: boolean('hidden').notNull().default(false), // folded in the script and skipped by the player
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('scene_segment_position_uq').on(t.segmentId, t.position), index('scene_source_idx').on(t.sourceId)],
);

export const lane = mysqlTable(
  'lane',
  {
    id: ulid('id').primaryKey(),
    segmentId: ulid('segment_id')
      .notNull()
      .references(() => segment.id, { onDelete: 'cascade' }),
    characterId: ulid('character_id').references(() => character.id, { onDelete: 'restrict' }),
    position: position(),
    title: varchar('title', { length: 100 }).notNull(),
    colour: asciiChar('colour', { length: 7 }).notNull(), // #rrggbb, copied from the character when linked
    auto: boolean('auto').notNull().default(true), // created by the app from cues; deleted when empty; a renamed or recoloured lane stops being automatic (proposed)
    // Mute and solo: a muted lane is not heard; while any lane of the segment is soloed, only the soloed lanes are (mute wins). Playback and the scene's audio export follow them.
    muted: boolean('muted').notNull().default(false),
    solo: boolean('solo').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('lane_segment_position_uq').on(t.segmentId, t.position)],
);

export const cue = mysqlTable(
  'cue',
  {
    id: ulid('id').primaryKey(),
    sceneId: ulid('scene_id')
      .notNull()
      .references(() => scene.id, { onDelete: 'cascade' }),
    laneId: ulid('lane_id')
      .notNull()
      .references(() => lane.id, { onDelete: 'cascade' }),
    type: mysqlEnum('type', ['speech', 'sfx', 'music']).notNull().default('speech'),
    // A music cue that holds the words of a song instead of a description of the music. It has no audio for now (2026-12-29).
    lyrics: boolean('lyrics').notNull().default(false),
    // The speaker: null means none or, for a speech cue with a Narrator character, see the Bible. Lanes follow from it.
    characterId: ulid('character_id').references(() => character.id, { onDelete: 'restrict' }),
    // The chosen clip. Cyclic with clip; the constraint becomes a separate ALTER TABLE.
    clipId: ulid('clip_id').references((): AnyMySqlColumn => clip.id, { onDelete: 'set null' }),
    startMs: ms('start_ms').notNull(), // relative to the scene
    lengthMs: ms('length_ms').notNull(), // authoritative: a clip plays inside it
    // True until the length is set by hand or a clip becomes chosen. Speech: follows the text estimate; sfx and music: follows the chosen clip's audio length.
    lengthAuto: boolean('length_auto').notNull().default(true),
    // A muted cue keeps its audio but does not play it with the script.
    muted: boolean('muted').notNull().default(false),
    textMd: text('text_md').notNull(), // speech: Markdown spoken text; sfx and music: a one-line description; lyrics: the words, line by line
    // Editions: the linked cue in the source edition (it may point to a removed cue).
    sourceId: ulid('source_id'),
    // What waits to be reviewed on the cue, the strongest only (src/shared/review.ts), with details for that nature.
    review: mysqlEnum('review', ['removed', 'translation', 'audio', 'consistency']),
    reviewInfo: json('review_info').$type<ReviewInfo>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('cue_scene_start_idx').on(t.sceneId, t.startMs),
    index('cue_lane_scene_start_idx').on(t.laneId, t.sceneId, t.startMs),
    index('cue_clip_idx').on(t.clipId),
    index('cue_source_idx').on(t.sourceId),
  ],
);

export const clip = mysqlTable(
  'clip',
  {
    id: ulid('id').primaryKey(),
    cueId: ulid('cue_id')
      .notNull()
      .references((): AnyMySqlColumn => cue.id, { onDelete: 'cascade' }),
    assetId: ulid('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'restrict' }),
    number: smallint('number', { unsigned: true }).notNull(), // the take number, the "(n)" in file names
    offsetMs: ms('offset_ms').notNull(),
    lengthMs: ms('length_ms').notNull(),
    gainDb: decimal('gain_db', { precision: 5, scale: 2 }).notNull().default('0.00'),
    fadeInMs: ms('fade_in_ms').notNull().default(100), // 100 ms: enough to avoid clicks; editable later
    fadeOutMs: ms('fade_out_ms').notNull().default(100),
    // `loop` is a reserved word in MySQL. 0 plays once, N plays N + 1 times, -1 repeats until the cue ends.
    loops: smallint('loops').notNull().default(0),
    // Audio settings of the take. length_ms is the time the piece plays for on the timeline; the piece of the file it takes is length_ms * speed.
    speed: decimal('speed', { precision: 4, scale: 2 }).notNull().default('1.00'), // 0.5 to 2: faster or slower, the pitch kept
    pitchCents: smallint('pitch_cents').notNull().default(0), // -1200 to 1200: higher or lower, the speed kept
    speedPoints: json('speed_points'), // the same for the speed: factors, relative to the Speed setting
    pitchPoints: json('pitch_points'), // and for the pitch: cents added to the Pitch setting
    volumePoints: json('volume_points'), // null, or [[ms from the start of the piece, dB], ...] sorted by time: the volume envelope, linear between points
    origin: mysqlEnum('origin', ['human-recorded', 'generated', 'voice-converted', 'uploaded']).notNull(), // uploaded: audio chosen from the library
    // The level was set automatically when the take was added (auto) and had to stop short of the wanted loudness (limited);
    // null once the level is changed by hand, or when nothing was set automatically.
    levelAuto: mysqlEnum('level_auto', ['auto', 'limited']),
    // Who added the take: recorded, uploaded, chosen from the library or generated it (null: before 2026-12-03 and not known, or the account is gone).
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    // A pointer take (Bible, section 5, Editions): the take of an earlier edition it was picked from; its file stays where
    // that edition keeps it. Null for a take of its own. No foreign key: the earlier take may be removed.
    sourceClipId: ulid('source_clip_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('clip_cue_number_uq').on(t.cueId, t.number),
    index('clip_asset_idx').on(t.assetId),
  ],
);

// ---- documents: groups of Markdown documents ------------------------------------

export const documentGroup = mysqlTable(
  'document_group',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    name: ciVarchar('name', { length: 80 }).notNull(), // also names the group's folder in the library
    position: int('position').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('document_group_name_uq').on(t.projectId, t.name)],
);

export const document = mysqlTable(
  'document',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    groupId: ulid('group_id')
      .notNull()
      .references(() => documentGroup.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    position: int('position').notNull(),
    textMd: mediumtext('text_md').notNull(), // links: file:<asset id>, doc:<document id>
    revision: int('revision').notNull(), // goes up with every saved text
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('document_group_idx').on(t.groupId), index('document_project_idx').on(t.projectId)],
);

// ---- references: one row per source; each use of it is a note of type reference -----

export const reference = mysqlTable(
  'reference',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    refKey: ciVarchar('ref_key', { length: 24 }).notNull(), // unique per project, also the sort key
    link: varchar('link', { length: 2048 }), // an http or https URL, checked by the app
    documentId: ulid('document_id').references(() => document.id, { onDelete: 'set null' }), // a source that is a document of the project
    textMd: text('text_md').notNull(), // the description, shared by every use
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('reference_project_ref_key_uq').on(t.projectId, t.refKey)],
);

// ---- notes: comment | reference | task, on any level, flat threads ---------------

export const note = mysqlTable(
  'note',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    authorUserId: ulid('author_user_id').references(() => user.id, { onDelete: 'set null' }), // null: the account is gone (kind user), or the note is by the system or the LLM
    authorKind: mysqlEnum('author_kind', ['user', 'system', 'llm']).notNull().default('user'),
    type: mysqlEnum('type', ['comment', 'reference', 'task']).notNull(),
    textMd: text('text_md').notNull(),
    referenceId: ulid('reference_id').references(() => reference.id, { onDelete: 'restrict' }), // reference notes: the source this note uses
    heading: varchar('heading', { length: 200 }), // a reference to a document: the heading this use points at
    // Unused since references became rows of their own (2026-11-29); dropped in a later publish.
    refKey: ciVarchar('ref_key', { length: 24 }),
    link: varchar('link', { length: 2048 }),
    doneAt: ts('done_at'), // tasks only
    doneByUserId: ulid('done_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    // A root note has no other target (the project itself) or exactly one of these (checked by the app).
    chapterId: ulid('chapter_id').references(() => chapter.id, { onDelete: 'cascade' }),
    segmentId: ulid('segment_id').references(() => segment.id, { onDelete: 'cascade' }),
    sceneId: ulid('scene_id').references(() => scene.id, { onDelete: 'cascade' }),
    cueId: ulid('cue_id').references(() => cue.id, { onDelete: 'cascade' }),
    assetId: ulid('asset_id').references(() => asset.id, { onDelete: 'cascade' }),
    characterId: ulid('character_id').references(() => character.id, { onDelete: 'cascade' }),
    documentId: ulid('document_id').references(() => document.id, { onDelete: 'cascade' }),
    // A reply is always a comment. It points at its root note (one cascade level) and may name the note it answers.
    rootNoteId: ulid('root_note_id').references((): AnyMySqlColumn => note.id, {
      onDelete: 'cascade',
    }),
    replyToNoteId: ulid('reply_to_note_id').references((): AnyMySqlColumn => note.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    editedAt: ts('edited_at'),
    deletedAt: ts('deleted_at'), // tombstone: a note with replies keeps its row, text and ref key cleared
  },
  (t) => [
    index('note_project_type_idx').on(t.projectId, t.type),
    uniqueIndex('note_project_ref_key_uq').on(t.projectId, t.refKey), // several NULLs are allowed
    index('note_chapter_idx').on(t.chapterId),
    index('note_segment_idx').on(t.segmentId),
    index('note_scene_idx').on(t.sceneId),
    index('note_cue_idx').on(t.cueId),
    index('note_asset_idx').on(t.assetId),
    index('note_character_idx').on(t.characterId),
    index('note_reference_idx').on(t.referenceId),
    index('note_document_idx').on(t.documentId),
    index('note_root_created_idx').on(t.rootNoteId, t.createdAt),
    index('note_reply_to_idx').on(t.replyToNoteId),
  ],
);

// ---- versions ----------------------------------------------------------------

export const snapshot = mysqlTable(
  'snapshot',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    commitSha: asciiVarchar('commit_sha', { length: 64 }).notNull(),
    revision: bigint('revision', { mode: 'number', unsigned: true }).notNull(), // the project revision this snapshot captured
    label: varchar('label', { length: 200 }),
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('snapshot_project_created_idx').on(t.projectId, t.createdAt)],
);

// ---- settings -------------------------------------------------------------

/** Server settings the administrator edits in the app (the snapshot repository and its token). A secret value is stored encrypted. */
export const appSetting = mysqlTable('app_setting', {
  key: asciiVarchar('key', { length: 64 }).primaryKey(),
  value: text('value').notNull(),
  updatedAt: updatedAt(),
});

/** Each person's own integrations: snapshot repository and ElevenLabs account (Bible, decision log 2026-12-24). Secrets are stored encrypted. */
export const userSetting = mysqlTable(
  'user_setting',
  {
    userId: ulid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    key: asciiVarchar('key', { length: 64 }).notNull(),
    value: text('value').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

// ---- AI models and prices (Bible, decision log 2026-12-25) --------------------------------

/** Every AI model the app knows, with its prices in `llm_price`. `enabled`: project owners can use it. `model`: the provider's own name for it. */
export const llmModel = mysqlTable(
  'llm_model',
  {
    id: ulid('id').primaryKey(),
    provider: asciiVarchar('provider', { length: 16 }).notNull(),
    model: asciiVarchar('model', { length: 128 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    contextTokens: int('context_tokens', { unsigned: true }), // null: not known
    maxOutput: int('max_output', { unsigned: true }),
    enabled: boolean('enabled').notNull().default(false),
    pricedAt: ts('priced_at'), // when its price, name or sizes last changed
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('llm_model_uq').on(t.provider, t.model)],
);

const rate = (name: string) => decimal(name, { precision: 14, scale: 6, mode: 'number' });
/** What a model costs from a day on, per million tokens in the currency its provider charges. Rows of the past are never changed. */
export const llmPrice = mysqlTable(
  'llm_price',
  {
    id: ulid('id').primaryKey(),
    modelId: ulid('model_id').notNull().references(() => llmModel.id, { onDelete: 'cascade' }),
    validFrom: ts('valid_from').notNull(),
    currency: asciiVarchar('currency', { length: 3 }).notNull(),
    input: rate('input').notNull(),
    cached: rate('cached'), // null: like input
    cacheWrite: rate('cache_write'),
    output: rate('output').notNull(),
    // Prompts of more input tokens than long_from pay the long_ rates for all their tokens.
    longFrom: int('long_from', { unsigned: true }),
    longInput: rate('long_input'),
    longCached: rate('long_cached'),
    longCacheWrite: rate('long_cache_write'),
    longOutput: rate('long_output'),
    webSearch: rate('web_search'), // per 1,000 searches
  },
  (t) => [index('llm_price_model_idx').on(t.modelId, t.validFrom)],
);

/** What an assistant always reads: the whole script (of the edition it is asked in) or parts of one, and documents. IDs that are gone are passed over. */
export interface AssistantContext { script: boolean; parts: { kind: 'chapter' | 'segment' | 'scene'; id: string }[]; documents: string[]; /** The comments and tasks on what is read. */ notes?: boolean; /** false: without the characters' profiles. */ characters?: false; /** false: without the titles of the parts not read. */ index?: false; /** Hidden scenes read all the same, as the talk was started on the scene itself. */ hidden?: string[] }

/** An AI assistant of a media project, set up by its owner. A removed one stays for what it wrote in shared threads. */
export const assistant = mysqlTable(
  'assistant',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id').notNull().references(() => project.id, { onDelete: 'cascade' }),
    nickname: varchar('nickname', { length: 60 }).notNull(),
    colour: asciiChar('colour', { length: 7 }).notNull(), // #rrggbb
    modelId: ulid('model_id').references(() => llmModel.id, { onDelete: 'set null' }), // null: the admin removed it; another is to be chosen
    prompt: text('prompt').notNull(),
    context: json('context').$type<AssistantContext>().notNull(), // no longer read (2026-12-26): a talk says what is read, see ai_thread.context
    removedAt: ts('removed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('assistant_project_idx').on(t.projectId)],
);

/**
 * A talk with assistants. Private: one person with one assistant, for that person alone, across the project's editions.
 */
export const aiThread = mysqlTable(
  'ai_thread',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id').notNull().references(() => project.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', ['private', 'shared']).notNull(),
    userId: ulid('user_id').references(() => user.id, { onDelete: 'cascade' }), // private: whose it is
    assistantId: ulid('assistant_id').references(() => assistant.id, { onDelete: 'cascade' }), // private: with whom
    // Shared: one edition, read by everyone who may use the assistants.
    editionId: ulid('edition_id').references(() => edition.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }), // null: shown by its first message
    prompt: text('prompt'), // for this thread, to all its assistants
    context: json('context').$type<AssistantContext>(), // what its assistants read; null: not chosen yet (only the titles)
    leadId: ulid('lead_id').references(() => assistant.id, { onDelete: 'set null' }), // null: the people lead
    startedBy: ulid('started_by').references(() => user.id, { onDelete: 'set null' }),
    origin: mysqlEnum('origin', ['brainstorm', 'cues', 'private', 'thread', 'note']),
    fromThreadId: ulid('from_thread_id').references((): AnyMySqlColumn => aiThread.id, { onDelete: 'set null' }), // where its first messages were taken from
    noteId: ulid('note_id').references(() => note.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ai_thread_private_uq').on(t.userId, t.assistantId), index('ai_thread_project_idx').on(t.projectId, t.kind), index('ai_thread_edition_idx').on(t.editionId, t.updatedAt)],
);
/** The assistants chosen for a shared thread, the lead included. */
export const aiThreadAssistant = mysqlTable('ai_thread_assistant', {
  threadId: ulid('thread_id').notNull().references(() => aiThread.id, { onDelete: 'cascade' }),
  assistantId: ulid('assistant_id').notNull().references(() => assistant.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.threadId, t.assistantId] })]);
/** The cues a shared thread is about: always read in full, and marked in the script. */
export const aiThreadCue = mysqlTable('ai_thread_cue', {
  threadId: ulid('thread_id').notNull().references(() => aiThread.id, { onDelete: 'cascade' }),
  cueId: ulid('cue_id').notNull().references(() => cue.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.threadId, t.cueId] }), index('ai_thread_cue_cue_idx').on(t.cueId)]);
/** Until when a person has read a shared thread. */
export const aiThreadRead = mysqlTable('ai_thread_read', {
  threadId: ulid('thread_id').notNull().references(() => aiThread.id, { onDelete: 'cascade' }),
  userId: ulid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  readAt: ts('read_at').notNull(),
}, (t) => [primaryKey({ columns: [t.threadId, t.userId] })]);

/** `topic`: a line after which the assistant no longer reads what came before. */
export const aiMessage = mysqlTable(
  'ai_message',
  {
    id: ulid('id').primaryKey(),
    threadId: ulid('thread_id').notNull().references(() => aiThread.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', ['user', 'assistant', 'topic']).notNull(),
    userId: ulid('user_id').references(() => user.id, { onDelete: 'set null' }),
    assistantId: ulid('assistant_id').references(() => assistant.id, { onDelete: 'set null' }),
    promptId: ulid('prompt_id'), // an answer: the message it answers
    asLead: boolean('as_lead').notNull().default(false), // answered last, having read the others
    movedAt: ts('moved_at'), // taken from another talk: when it was; its cost is counted there
    removedAt: ts('removed_at'), // the text is gone, a trace stays
    removedBy: ulid('removed_by').references(() => user.id, { onDelete: 'set null' }),
    text: mediumtext('text').notNull(),
    suggestions: json('suggestions').$type<Suggestion[]>(), // an answer: the changes it suggests, each with what was decided
    focusCueId: ulid('focus_cue_id'), // the cue in view when a person wrote; it may be gone
    state: mysqlEnum('state', ['waiting', 'running', 'done', 'failed', 'stopped', 'interrupted']).notNull().default('done'),
    ending: asciiVarchar('ending', { length: 16 }), // a finished answer that is not a plain one: length, refused
    error: varchar('error', { length: 1000 }),
    wellDone: boolean('well_done').notNull().default(false), // an answer: people liked it
    wellDoneAt: ts('well_done_at'), // when that was last changed; `updatedAt` stays, so that a heart makes nothing unread
    wellDoneBy: ulid('well_done_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ai_message_thread_idx').on(t.threadId, t.createdAt)],
);

/**
 * One prompt to one model: the queue and the record of what it used and cost. It stays when the talk, the assistant or
 * the project is gone, because whoever paid wants to know. A run cut off by a restart is never repeated by itself.
 */
export const aiRun = mysqlTable(
  'ai_run',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id').references(() => project.id, { onDelete: 'set null' }),
    messageId: ulid('message_id').references(() => aiMessage.id, { onDelete: 'set null' }),
    assistantId: ulid('assistant_id').references(() => assistant.id, { onDelete: 'set null' }),
    userId: ulid('user_id').references(() => user.id, { onDelete: 'set null' }), // who asked
    payerId: ulid('payer_id').references(() => user.id, { onDelete: 'set null' }), // whose key: the project's owner then
    editionId: ulid('edition_id'),
    modelId: ulid('model_id').references(() => llmModel.id, { onDelete: 'set null' }),
    provider: asciiVarchar('provider', { length: 16 }).notNull(),
    model: asciiVarchar('model', { length: 128 }).notNull(),
    context: json('context').$type<AssistantContext>().notNull(),
    after: ulid('after_prompt_id'), // the lead: waits until every other answer to this message has ended
    follows: ulid('follows_run_id'), // asked together with this one, on the same model: waits until its answer begins, then reads what it left in the cache
    begunAt: ts('begun_at'), // the provider began to answer
    state: mysqlEnum('state', ['waiting', 'running', 'done', 'failed', 'stopped', 'interrupted']).notNull().default('waiting'),
    traced: boolean('traced').notNull().default(false), // the owner is a developer: what goes and comes is kept for a while (ai_trace)
    roughInput: int('rough_input', { unsigned: true }), // our own estimate, to correct the next ones by
    input: int('input', { unsigned: true }),
    cached: int('cached', { unsigned: true }),
    cacheWrite: int('cache_write', { unsigned: true }),
    output: int('output', { unsigned: true }),
    reasoning: int('reasoning', { unsigned: true }),
    webSearches: int('web_searches', { unsigned: true }),
    currency: asciiVarchar('currency', { length: 3 }),
    cost: decimal('cost', { precision: 16, scale: 8, mode: 'number' }),
    costParts: json('cost_parts').$type<CostParts>(), // what the cost is made of; null: not known (before 2026-12-26)
    guessed: boolean('guessed').notNull().default(false), // the answer was cut off, so its use and cost are our estimate
    claimedBy: varchar('claimed_by', { length: 80 }),
    claimedAt: ts('claimed_at'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('ai_run_state_idx').on(t.state, t.createdAt), index('ai_run_payer_idx').on(t.payerId, t.createdAt), index('ai_run_message_idx').on(t.messageId), index('ai_run_model_idx').on(t.modelId, t.createdAt)],
);

/** For whoever develops the prompts: what was sent for a run and what came back, as JSON. Only in developers' projects; kept for two weeks. */
export const aiTrace = mysqlTable('ai_trace', {
  runId: ulid('run_id').primaryKey().references(() => aiRun.id, { onDelete: 'cascade' }),
  request: mediumtext('request'),
  response: mediumtext('response'),
  parts: json('parts').$type<{ title: string; kept: boolean; mark: boolean }[]>(), // the pieces of the request's text, in their order
  createdAt: createdAt(),
}, (t) => [index('ai_trace_created_idx').on(t.createdAt)]);

// ---- generated takes: how each one was made (Bible, decision log 2026-11-20) -------------

export const generation = mysqlTable(
  'generation',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    clipId: ulid('clip_id')
      .notNull()
      .references(() => clip.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', ['speech', 'sfx', 'music', 'voice_change']).notNull(),
    model: asciiVarchar('model', { length: 64 }).notNull(),
    voiceId: asciiVarchar('voice_id', { length: 64 }), // speech and voice change
    textSent: text('text_sent'), // what was sent: the text with its audio tags, or the prompt
    direction: text('direction'), // the custom directions typed for this take, if any
    settings: json('settings'), // the voice settings or the length asked for
    sourceClipId: ulid('source_clip_id').references((): AnyMySqlColumn => clip.id, { onDelete: 'set null' }), // voice change: the take converted
    // Voice change: the file of the take converted. It outlives that take, as long as the file is in the library.
    sourceAssetId: ulid('source_asset_id').references((): AnyMySqlColumn => asset.id, { onDelete: 'set null' }),
    outputFormat: asciiVarchar('output_format', { length: 40 }).notNull(),
    context: boolean('context').notNull().default(false), // the neighbouring cues' text was sent
    requestId: asciiVarchar('request_id', { length: 64 }),
    characterCost: int('character_cost'),
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('generation_project_idx').on(t.projectId), index('generation_clip_idx').on(t.clipId)],
);

// ---- a sound-effect cue's generation settings, kept for regenerating (Bible, decision log 2026-11-20) -------

export const cueSfx = mysqlTable('cue_sfx', {
  cueId: ulid('cue_id')
    .primaryKey()
    .references(() => cue.id, { onDelete: 'cascade' }),
  prompt: text('prompt').notNull(), // by default a copy of the cue's text; often written in English
  durationMs: int('duration_ms'), // null: the model chooses the length
  looped: boolean('looped').notNull().default(false), // `loop` is a reserved word in MySQL
  promptInfluence: decimal('prompt_influence', { precision: 3, scale: 2 }).notNull().default('0.30'), // 0 to 1
  model: asciiVarchar('model', { length: 64 }).notNull().default('eleven_text_to_sound_v3'),
  updatedAt: updatedAt(),
});

// ---- voices excluded from a project's voice searches (Bible, decision log 2026-11-21) -------------------------

export const voiceExclusion = mysqlTable(
  'voice_exclusion',
  {
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    voiceId: asciiVarchar('voice_id', { length: 64 }).notNull(),
    source: mysqlEnum('source', ['account', 'public']).notNull(),
    name: varchar('name', { length: 100 }).notNull(), // as shown when it was excluded
    info: varchar('info', { length: 300 }), // the line under the name (traits, category)
    publicOwnerId: asciiVarchar('public_owner_id', { length: 100 }), // a library voice: to add it later
    previewUrl: varchar('preview_url', { length: 2048 }),
    createdByUserId: ulid('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.voiceId] })],
);

// ---- offline edits ----------------------------------------------------------

/**
 * Edits made offline and sent later (web/src/offline): each carries an id made in the browser, recorded here in the
 * edit's own transaction, so an edit sent twice (the answer lost on the way back) is applied once.
 */
export const appliedOp = mysqlTable(
  'applied_op',
  {
    id: ulid('id').primaryKey(),
    userId: ulid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [index('applied_op_created_idx').on(t.createdAt)],
);

/**
 * The wordings a cue had and has (src/server/cue-versions.ts): one row for each different text, with who wrote it. The one
 * the cue has now is the one with its text. No foreign key to the cue: undo can bring a removed cue back.
 */
export const cueVersion = mysqlTable(
  'cue_version',
  {
    id: ulid('id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    cueId: ulid('cue_id').notNull(),
    textMd: text('text_md').notNull(),
    userId: ulid('user_id').references(() => user.id, { onDelete: 'set null' }), // null: not known (before versions were kept), or the account is gone
    assistantId: ulid('assistant_id').references(() => assistant.id, { onDelete: 'set null' }), // it suggested this wording, the user accepted it
    createdAt: createdAt(),
  },
  (t) => [index('cue_version_cue_idx').on(t.cueId, t.createdAt)],
);

/** A cue removed from the script. `kept`: it can be put back, with its takes and notes; otherwise its versions go once no undo can bring it back. */
export const removedCue = mysqlTable(
  'removed_cue',
  {
    cueId: ulid('cue_id').primaryKey(),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    kept: boolean('kept').notNull(),
    segmentId: ulid('segment_id'), // where it stood; no foreign keys, these may go too
    sceneId: ulid('scene_id'),
    afterCueId: ulid('after_cue_id'),
    data: mediumBlob('data'), // its rows, gzipped JSON
    removedByUserId: ulid('removed_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    removedAt: ts('removed_at').notNull(),
  },
  (t) => [index('removed_cue_segment_idx').on(t.segmentId, t.removedAt), index('removed_cue_project_idx').on(t.projectId, t.removedAt)],
);

/**
 * One step of the script's history, for undo and redo (src/server/undo.ts): the rows a write changed, before and after
 * (gzipped JSON), with the audio files it brought or removed. Only its author undoes it; old steps are erased.
 */
export const undoStep = mysqlTable(
  'undo_step',
  {
    id: ulid('id').primaryKey(),
    userId: ulid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    projectId: ulid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    editionId: ulid('edition_id'), // null: a note on the media project
    need: asciiVarchar('need', { length: 40 }).notNull(), // the permission the write needed
    data: mediumBlob('data').notNull(),
    undone: boolean('undone').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('undo_step_project_idx').on(t.projectId, t.createdAt)],
);
