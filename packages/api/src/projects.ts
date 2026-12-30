import { DatabaseSync } from "node:sqlite";
import type {
  PluginRef,
  ProjectPlugins,
  ProjectRecord,
  ProviderKind,
} from "@slopkit/roast-providers";
import { decryptSecret, encryptSecret, generateProjectId, generateReviewSecret } from "./crypto.ts";
import { verifySiteToken as verifySiteTokenValue } from "./site-tokens.ts";

export interface ProjectInput {
  provider: ProviderKind;
  remoteUrl: string;
  remoteProjectId: string;
  projectPath: string;
  accessToken?: string;
  allowedOrigins?: string[];
  routeMap?: Record<string, string>;
  automationWebhookUrl?: string | null;
  cursorBotUsername?: string;
  plugins?: ProjectPlugins;
  pluginSecrets?: Record<string, Record<string, unknown>>;
}

interface ProjectRow {
  id: string;
  owner_id: string | null;
  provider: ProviderKind;
  remote_url: string;
  remote_project_id: string;
  project_path: string;
  access_token_enc: string;
  allowed_origins_json: string;
  route_map_json: string;
  review_secret: string;
  automation_webhook_url: string | null;
  cursor_bot_username: string;
  plugin_config_json: string;
  plugin_secrets_enc: string;
  kind: string;
  site_config_json: string;
  site_token_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface SiteRuntime {
  host: string;
  url: string;
  token?: string;
}

export interface SiteConfig {
  name: string;
  frontPageAgent?: string;
  repoUrl?: string;
  pushUrl?: string;
  runtimes?: SiteRuntime[];
  pushToken?: string;
}

export interface SiteConfigRedacted {
  name: string;
  frontPageAgent: string | null;
  repoUrl: string | null;
  pushUrl: string | null;
  runtimes: Array<{ host: string; url: string; token: "set" | null }>;
  pushToken: "set" | null;
}

export interface SiteCreateInput {
  id: string;
  allowedOrigins: string[];
  siteTokenHash: string;
  config: SiteConfig;
}

export interface SitePatchInput {
  name?: string;
  allowedOrigins?: string[];
  config?: Partial<SiteConfig>;
}

function mergeSecrets(
  ref: PluginRef | undefined,
  secrets: Record<string, Record<string, unknown>>,
): PluginRef | undefined {
  if (!ref) {
    return undefined;
  }
  const pluginSecrets = secrets[ref.plugin];
  if (!pluginSecrets) {
    return ref;
  }
  return { ...ref, settings: { ...ref.settings, ...pluginSecrets } };
}

/** The plugin that serves a project unless its plugins say otherwise. */
function hostPlugin(provider: ProviderKind): string {
  return provider === "pile" ? "pile" : "gitlab";
}

export class ProjectStore {
  private readonly db: DatabaseSync;

  private readonly encryptionKey: string;

  constructor(databasePath: string, encryptionKey: string) {
    this.encryptionKey = encryptionKey;
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.init();
  }

  close() {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {}
    this.db.close();
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        remote_url TEXT NOT NULL,
        remote_project_id TEXT NOT NULL,
        project_path TEXT NOT NULL,
        access_token_enc TEXT NOT NULL,
        allowed_origins_json TEXT NOT NULL DEFAULT '[]',
        route_map_json TEXT NOT NULL DEFAULT '{}',
        review_secret TEXT NOT NULL,
        automation_webhook_url TEXT,
        cursor_bot_username TEXT NOT NULL DEFAULT 'agentpol-bot',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    this.ensureOwnerColumn();
    this.ensurePluginColumns();
    this.ensureSiteColumns();
  }

  private ensureOwnerColumn() {
    const columns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "owner_id")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN owner_id TEXT");
    }
  }

  private ensurePluginColumns() {
    const columns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "plugin_config_json")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN plugin_config_json TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some((column) => column.name === "plugin_secrets_enc")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN plugin_secrets_enc TEXT NOT NULL DEFAULT ''");
    }
    this.backfillPluginConfig();
  }

  private ensureSiteColumns() {
    const columns = this.db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "kind")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'review'");
    }
    if (!columns.some((column) => column.name === "site_config_json")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN site_config_json TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some((column) => column.name === "site_token_hash")) {
      this.db.exec("ALTER TABLE projects ADD COLUMN site_token_hash TEXT");
    }
  }

  private legacyPluginConfig(row: ProjectRow): ProjectPlugins {
    const base: PluginRef = {
      plugin: "gitlab",
      settings: {
        remoteUrl: row.remote_url,
        remoteProjectId: row.remote_project_id,
        projectPath: row.project_path,
        cursorBotUsername: row.cursor_bot_username,
        automationWebhookUrl: row.automation_webhook_url ?? "",
      },
    };
    return {
      host: base,
      status: { plugin: "gitlab", settings: {} },
      preview: { plugin: "gitlab", settings: {} },
      files: { plugin: "gitlab", settings: {} },
      stateSync: { plugin: "gitlab", settings: {} },
      tokenIssuer: { plugin: "gitlab", settings: {} },
      sinks: [{ plugin: "gitlab", settings: {} }],
    };
  }

  private legacyPluginsFromInput(input: ProjectInput): ProjectPlugins {
    const plugin = hostPlugin(input.provider);
    const base: PluginRef = {
      plugin,
      settings: {
        remoteUrl: input.remoteUrl.replace(/\/$/, ""),
        remoteProjectId: input.remoteProjectId,
        projectPath: input.projectPath,
        ...(plugin === "gitlab"
          ? {
              cursorBotUsername: input.cursorBotUsername || "agentpol-bot",
              automationWebhookUrl: input.automationWebhookUrl ?? "",
            }
          : {}),
      },
    };
    return {
      host: base,
      status: { plugin, settings: {} },
      preview: { plugin, settings: {} },
      files: { plugin, settings: {} },
      stateSync: { plugin, settings: {} },
      tokenIssuer: { plugin, settings: {} },
      sinks: [{ plugin, settings: {} }],
    };
  }

  private backfillPluginConfig() {
    const rows = this.db
      .prepare("SELECT * FROM projects WHERE plugin_config_json = ''")
      .all() as unknown as ProjectRow[];
    if (rows.length === 0) {
      return;
    }
    const update = this.db.prepare(
      "UPDATE projects SET plugin_config_json = ?, plugin_secrets_enc = ? WHERE id = ?",
    );
    for (const row of rows) {
      const config = JSON.stringify(this.legacyPluginConfig(row));
      let secrets = "";
      if (row.access_token_enc) {
        try {
          secrets = encryptSecret(
            JSON.stringify({
              gitlab: { accessToken: decryptSecret(row.access_token_enc, this.encryptionKey) },
            }),
            this.encryptionKey,
          );
        } catch {
          console.warn(
            `Failed to decrypt access token for project ${row.id}; writing empty plugin secrets`,
          );
          secrets = "";
        }
      }
      update.run(config, secrets, row.id);
    }
  }

  private pluginConfigFromRow(row: ProjectRow): ProjectPlugins {
    return row.plugin_config_json
      ? (JSON.parse(row.plugin_config_json) as ProjectPlugins)
      : this.legacyPluginConfig(row);
  }

  private pluginSecretsFromRow(row: ProjectRow): Record<string, Record<string, unknown>> {
    return row.plugin_secrets_enc
      ? (JSON.parse(decryptSecret(row.plugin_secrets_enc, this.encryptionKey)) as Record<
          string,
          Record<string, unknown>
        >)
      : {};
  }

  private rowToRecord(row: ProjectRow, includeSecrets = true): ProjectRecord {
    const rawConfig = this.pluginConfigFromRow(row);
    let plugins: ProjectPlugins = rawConfig;
    if (includeSecrets && row.plugin_secrets_enc) {
      const secrets = this.pluginSecretsFromRow(row);
      plugins = {
        ...rawConfig,
        host: mergeSecrets(rawConfig.host, secrets),
        status: mergeSecrets(rawConfig.status, secrets),
        preview: mergeSecrets(rawConfig.preview, secrets),
        files: mergeSecrets(rawConfig.files, secrets),
        stateSync: mergeSecrets(rawConfig.stateSync, secrets),
        tokenIssuer: mergeSecrets(rawConfig.tokenIssuer, secrets),
        sinks: rawConfig.sinks.map((ref) => mergeSecrets(ref, secrets) ?? ref),
      };
    }
    return {
      id: row.id,
      ownerId: row.owner_id,
      provider: row.provider,
      remoteUrl: row.remote_url,
      remoteProjectId: row.remote_project_id,
      projectPath: row.project_path,
      accessToken:
        includeSecrets && row.access_token_enc
          ? decryptSecret(row.access_token_enc, this.encryptionKey)
          : "",
      allowedOrigins: JSON.parse(row.allowed_origins_json) as string[],
      routeMap: JSON.parse(row.route_map_json) as Record<string, string>,
      reviewSecret: row.review_secret,
      automationWebhookUrl: row.automation_webhook_url,
      cursorBotUsername: row.cursor_bot_username,
      plugins,
      kind: row.kind as "review" | "site",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  list(ownerId?: string): ProjectRecord[] {
    const rows =
      ownerId !== undefined
        ? (this.db
            .prepare("SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at DESC")
            .all(ownerId) as unknown as ProjectRow[])
        : (this.db
            .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
            .all() as unknown as ProjectRow[]);
    return rows.map((row) => this.rowToRecord(row, false));
  }

  get(id: string, ownerId?: string): ProjectRecord | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as
      | ProjectRow
      | undefined;
    if (!row) {
      return null;
    }
    if (ownerId !== undefined && row.owner_id !== ownerId) {
      return null;
    }
    return this.rowToRecord(row);
  }

  getByRemoteProjectId(remoteProjectId: string): ProjectRecord | null {
    const row = this.db
      .prepare("SELECT * FROM projects WHERE remote_project_id = ?")
      .get(remoteProjectId) as unknown as ProjectRow | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  deleteByRemoteProjectId(remoteProjectId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM projects WHERE remote_project_id = ?")
      .run(remoteProjectId);
    return result.changes > 0;
  }

  setOwner(id: string, ownerId: string): boolean {
    const result = this.db
      .prepare("UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?")
      .run(ownerId, new Date().toISOString(), id);
    return result.changes > 0;
  }

  create(input: ProjectInput, ownerId?: string): ProjectRecord {
    if (!input.accessToken) {
      throw new Error("accessToken is required when creating a project");
    }
    const now = new Date().toISOString();
    const id = generateProjectId();
    const reviewSecret = generateReviewSecret();
    const plugins = input.plugins ?? this.legacyPluginsFromInput(input);
    const pluginSecrets = encryptSecret(
      JSON.stringify(
        input.pluginSecrets ?? { [hostPlugin(input.provider)]: { accessToken: input.accessToken } },
      ),
      this.encryptionKey,
    );
    const record: ProjectRow = {
      id,
      owner_id: ownerId || null,
      provider: input.provider,
      remote_url: input.remoteUrl.replace(/\/$/, ""),
      remote_project_id: input.remoteProjectId,
      project_path: input.projectPath,
      access_token_enc: encryptSecret(input.accessToken, this.encryptionKey),
      allowed_origins_json: JSON.stringify(input.allowedOrigins || []),
      route_map_json: JSON.stringify(input.routeMap || {}),
      review_secret: reviewSecret,
      automation_webhook_url: input.automationWebhookUrl ?? null,
      cursor_bot_username: input.cursorBotUsername || "agentpol-bot",
      plugin_config_json: JSON.stringify(plugins),
      plugin_secrets_enc: pluginSecrets,
      kind: "review",
      site_config_json: "",
      site_token_hash: null,
      created_at: now,
      updated_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO projects (
          id, owner_id, provider, remote_url, remote_project_id, project_path,
          access_token_enc, allowed_origins_json, route_map_json,
          review_secret, automation_webhook_url, cursor_bot_username,
          plugin_config_json, plugin_secrets_enc,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?
        )`,
      )
      .run(
        record.id,
        record.owner_id,
        record.provider,
        record.remote_url,
        record.remote_project_id,
        record.project_path,
        record.access_token_enc,
        record.allowed_origins_json,
        record.route_map_json,
        record.review_secret,
        record.automation_webhook_url,
        record.cursor_bot_username,
        record.plugin_config_json,
        record.plugin_secrets_enc,
        record.created_at,
        record.updated_at,
      );

    return this.rowToRecord(record);
  }

  update(id: string, input: Partial<ProjectInput>, ownerId?: string): ProjectRecord | null {
    const existing = this.get(id, ownerId);
    if (!existing) {
      return null;
    }

    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as unknown as
      | ProjectRow
      | undefined;
    if (!row) {
      return null;
    }

    const now = new Date().toISOString();
    const accessTokenEnc = input.accessToken
      ? encryptSecret(input.accessToken, this.encryptionKey)
      : encryptSecret(existing.accessToken, this.encryptionKey);

    const nextRemoteUrl = (input.remoteUrl ?? existing.remoteUrl).replace(/\/$/, "");
    const nextRemoteProjectId = input.remoteProjectId ?? existing.remoteProjectId;
    const nextProjectPath = input.projectPath ?? existing.projectPath;
    const nextAutomationWebhookUrl =
      input.automationWebhookUrl !== undefined
        ? input.automationWebhookUrl
        : existing.automationWebhookUrl;
    const nextCursorBotUsername = input.cursorBotUsername ?? existing.cursorBotUsername;

    let plugins = input.plugins ?? this.pluginConfigFromRow(row);
    const host = plugins.host;
    const plugin = hostPlugin(existing.provider);
    if (!input.plugins && host?.plugin === plugin) {
      const settings = { ...host.settings };
      if (input.remoteUrl !== undefined) {
        settings.remoteUrl = nextRemoteUrl;
      }
      if (input.remoteProjectId !== undefined) {
        settings.remoteProjectId = nextRemoteProjectId;
      }
      if (input.projectPath !== undefined) {
        settings.projectPath = nextProjectPath;
      }
      if (input.cursorBotUsername !== undefined) {
        settings.cursorBotUsername = nextCursorBotUsername;
      }
      if (input.automationWebhookUrl !== undefined) {
        settings.automationWebhookUrl = nextAutomationWebhookUrl ?? "";
      }
      plugins = { ...plugins, host: { ...host, settings } };
    }

    const secrets = this.pluginSecretsFromRow(row);
    if (input.pluginSecrets) {
      for (const [plugin, values] of Object.entries(input.pluginSecrets)) {
        secrets[plugin] = { ...secrets[plugin], ...values };
      }
    }
    if (input.accessToken) {
      secrets[plugin] = { ...secrets[plugin], accessToken: input.accessToken };
    }
    const pluginSecretsEnc = encryptSecret(JSON.stringify(secrets), this.encryptionKey);

    this.db
      .prepare(
        `UPDATE projects SET
          provider = ?,
          remote_url = ?,
          remote_project_id = ?,
          project_path = ?,
          access_token_enc = ?,
          allowed_origins_json = ?,
          route_map_json = ?,
          automation_webhook_url = ?,
          cursor_bot_username = ?,
          plugin_config_json = ?,
          plugin_secrets_enc = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        input.provider ?? existing.provider,
        nextRemoteUrl,
        nextRemoteProjectId,
        nextProjectPath,
        accessTokenEnc,
        JSON.stringify(input.allowedOrigins ?? existing.allowedOrigins),
        JSON.stringify(input.routeMap ?? existing.routeMap),
        nextAutomationWebhookUrl,
        nextCursorBotUsername,
        JSON.stringify(plugins),
        pluginSecretsEnc,
        now,
        id,
      );

    return this.get(id);
  }

  delete(id: string, ownerId?: string): boolean {
    if (ownerId !== undefined) {
      const existing = this.get(id, ownerId);
      if (!existing) {
        return false;
      }
    }
    const result = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return result.changes > 0;
  }

  rotateSecret(id: string, ownerId?: string): string | null {
    const existing = this.get(id, ownerId);
    if (!existing) {
      return null;
    }
    const reviewSecret = generateReviewSecret();
    this.db
      .prepare("UPDATE projects SET review_secret = ?, updated_at = ? WHERE id = ?")
      .run(reviewSecret, new Date().toISOString(), id);
    return reviewSecret;
  }

  getConnectorToken(id: string): string | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row || !row.plugin_secrets_enc) return null;
    const secrets = this.pluginSecretsFromRow(row);
    const token = secrets.connector?.token;
    return typeof token === "string" ? token : null;
  }

  setConnectorToken(id: string, token: string): boolean {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row) return false;
    const secrets = this.pluginSecretsFromRow(row);
    secrets.connector = { ...secrets.connector, token };
    this.db
      .prepare("UPDATE projects SET plugin_secrets_enc = ?, updated_at = ? WHERE id = ?")
      .run(encryptSecret(JSON.stringify(secrets), this.encryptionKey), new Date().toISOString(), id);
    return true;
  }

  private encryptSiteConfig(config: SiteConfig): string {
    return JSON.stringify({
      name: config.name,
      ...(config.frontPageAgent ? { frontPageAgent: config.frontPageAgent } : {}),
      ...(config.repoUrl ? { repoUrl: config.repoUrl } : {}),
      ...(config.pushUrl ? { pushUrl: config.pushUrl } : {}),
      runtimes: (config.runtimes ?? []).map((runtime) => ({
        host: runtime.host,
        url: runtime.url,
        ...(runtime.token ? { token: encryptSecret(runtime.token, this.encryptionKey) } : {}),
      })),
      ...(config.pushToken
        ? { pushToken: encryptSecret(config.pushToken, this.encryptionKey) }
        : {}),
    });
  }

  private decryptSiteConfig(json: string): SiteConfig {
    const stored = JSON.parse(json) as {
      name: string;
      frontPageAgent?: string;
      repoUrl?: string;
      pushUrl?: string;
      runtimes?: Array<{ host: string; url: string; token?: string }>;
      pushToken?: string;
    };
    return {
      name: stored.name,
      ...(stored.frontPageAgent ? { frontPageAgent: stored.frontPageAgent } : {}),
      ...(stored.repoUrl ? { repoUrl: stored.repoUrl } : {}),
      ...(stored.pushUrl ? { pushUrl: stored.pushUrl } : {}),
      ...(stored.runtimes
        ? {
            runtimes: stored.runtimes.map((runtime) => ({
              host: runtime.host,
              url: runtime.url,
              ...(runtime.token
                ? { token: decryptSecret(runtime.token, this.encryptionKey) }
                : {}),
            })),
          }
        : {}),
      ...(stored.pushToken
        ? { pushToken: decryptSecret(stored.pushToken, this.encryptionKey) }
        : {}),
    };
  }

  private siteConfigFromRow(row: ProjectRow): SiteConfig {
    return row.site_config_json
      ? this.decryptSiteConfig(row.site_config_json)
      : { name: row.project_path };
  }

  createSite(input: SiteCreateInput, ownerId?: string): ProjectRecord {
    if (this.get(input.id)) {
      throw new Error(`A project with id "${input.id}" already exists`);
    }
    const now = new Date().toISOString();
    const record: ProjectRow = {
      id: input.id,
      owner_id: ownerId ?? null,
      provider: "gitlab",
      remote_url: "",
      remote_project_id: input.id,
      project_path: input.config.name,
      access_token_enc: "",
      allowed_origins_json: JSON.stringify(input.allowedOrigins ?? []),
      route_map_json: "{}",
      review_secret: generateReviewSecret(),
      automation_webhook_url: null,
      cursor_bot_username: "agentpol-bot",
      plugin_config_json: JSON.stringify({ sinks: [] }),
      plugin_secrets_enc: encryptSecret("{}", this.encryptionKey),
      kind: "site",
      site_config_json: this.encryptSiteConfig(input.config),
      site_token_hash: input.siteTokenHash,
      created_at: now,
      updated_at: now,
    };
    this.db
      .prepare(
        `INSERT INTO projects (
          id, owner_id, provider, remote_url, remote_project_id, project_path,
          access_token_enc, allowed_origins_json, route_map_json,
          review_secret, automation_webhook_url, cursor_bot_username,
          plugin_config_json, plugin_secrets_enc,
          kind, site_config_json, site_token_hash,
          created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?
        )`,
      )
      .run(
        record.id,
        record.owner_id,
        record.provider,
        record.remote_url,
        record.remote_project_id,
        record.project_path,
        record.access_token_enc,
        record.allowed_origins_json,
        record.route_map_json,
        record.review_secret,
        record.automation_webhook_url,
        record.cursor_bot_username,
        record.plugin_config_json,
        record.plugin_secrets_enc,
        record.kind,
        record.site_config_json,
        record.site_token_hash,
        record.created_at,
        record.updated_at,
      );
    return this.rowToRecord(record);
  }

  updateSite(id: string, input: SitePatchInput, ownerId?: string): ProjectRecord | null {
    const existing = this.get(id, ownerId);
    if (!existing || existing.kind !== "site") {
      return null;
    }
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row) {
      return null;
    }

    const current = this.siteConfigFromRow(row);
    const next: SiteConfig = {
      name: input.config?.name ?? input.name ?? current.name,
      frontPageAgent:
        input.config?.frontPageAgent !== undefined
          ? input.config.frontPageAgent
          : current.frontPageAgent,
      repoUrl: input.config?.repoUrl !== undefined ? input.config.repoUrl : current.repoUrl,
      pushUrl: input.config?.pushUrl !== undefined ? input.config.pushUrl : current.pushUrl,
      runtimes:
        input.config?.runtimes !== undefined
          ? this.mergeSiteRuntimes(current.runtimes, input.config.runtimes)
          : current.runtimes,
      pushToken:
        input.config?.pushToken !== undefined ? input.config.pushToken || undefined : current.pushToken,
    };
    const allowedOrigins =
      input.allowedOrigins !== undefined
        ? input.allowedOrigins
        : (JSON.parse(row.allowed_origins_json) as string[]);

    this.db
      .prepare(
        `UPDATE projects SET
          project_path = ?,
          allowed_origins_json = ?,
          site_config_json = ?,
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        next.name,
        JSON.stringify(allowedOrigins),
        this.encryptSiteConfig(next),
        new Date().toISOString(),
        id,
      );
    return this.get(id);
  }

  private mergeSiteRuntimes(
    current: SiteRuntime[] | undefined,
    incoming: SiteRuntime[] | undefined,
  ): SiteRuntime[] | undefined {
    if (!incoming) {
      return current;
    }
    const previous = new Map((current ?? []).map((runtime) => [runtime.host, runtime]));
    return incoming.map((runtime) => {
      const prior = previous.get(runtime.host);
      return {
        host: runtime.host,
        url: runtime.url ?? prior?.url ?? "",
        token:
          runtime.token !== undefined ? runtime.token || undefined : prior?.token,
      };
    });
  }

  getSiteConfig(id: string): SiteConfig | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row || row.kind !== "site") {
      return null;
    }
    return this.siteConfigFromRow(row);
  }

  /** Verify a bearer token against the site's stored token hash. */
  verifySiteToken(id: string, token: string): boolean {
    const row = this.db
      .prepare("SELECT site_token_hash FROM projects WHERE id = ?")
      .get(id) as { site_token_hash: string | null } | undefined;
    if (!row || !row.site_token_hash) {
      return false;
    }
    return verifySiteTokenValue(token, row.site_token_hash);
  }

  getSiteConfigRedacted(id: string): SiteConfigRedacted | null {
    const config = this.getSiteConfig(id);
    if (!config) {
      return null;
    }
    return {
      name: config.name,
      frontPageAgent: config.frontPageAgent ?? null,
      repoUrl: config.repoUrl ?? null,
      pushUrl: config.pushUrl ?? null,
      runtimes: (config.runtimes ?? []).map((runtime) => ({
        host: runtime.host,
        url: runtime.url,
        token: runtime.token ? "set" : null,
      })),
      pushToken: config.pushToken ? "set" : null,
    };
  }
}
