/**
 * Global settings an administrator changes (ADR-0017): maintenance mode, an
 * announcement shown to every signed-in user, and whether new accounts may
 * register. Read through a short cache so a request costs no query.
 */
import { z } from 'zod';
import type { Database } from '../../db/client.js';
import { platformSettings } from '../../db/schema/index.js';

export const maintenanceSetting = z.object({
  enabled: z.boolean(),
  message: z.string().trim().max(300),
});
export const announcementSetting = z.object({
  message: z.string().trim().max(300),
  tone: z.enum(['info', 'warning']),
});
export const signupsSetting = z.object({ enabled: z.boolean() });

export const SETTING_SCHEMAS = {
  maintenance: maintenanceSetting,
  announcement: announcementSetting,
  signups: signupsSetting,
} as const;
export type SettingKey = keyof typeof SETTING_SCHEMAS;

export interface PlatformSettings {
  maintenance: z.infer<typeof maintenanceSetting>;
  announcement: z.infer<typeof announcementSetting>;
  signups: z.infer<typeof signupsSetting>;
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  maintenance: { enabled: false, message: '' },
  announcement: { message: '', tone: 'info' },
  signups: { enabled: true },
};

const CACHE_MS = 10_000;

export class SettingsCache {
  private value: PlatformSettings | null = null;
  private loadedAt = 0;
  private pending: Promise<PlatformSettings> | null = null;

  constructor(private readonly db: Database) {}

  async get(now = Date.now()): Promise<PlatformSettings> {
    if (this.value && now - this.loadedAt < CACHE_MS) return this.value;
    this.pending ??= this.load().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** After an administrator's change: the next read loads it. */
  invalidate(): void {
    this.value = null;
  }

  private async load(): Promise<PlatformSettings> {
    try {
      const rows = await this.db.select().from(platformSettings);
      const next: PlatformSettings = structuredClone(DEFAULT_SETTINGS);
      for (const row of rows) {
        if (row.key in SETTING_SCHEMAS) {
          const key = row.key as SettingKey;
          const parsed = SETTING_SCHEMAS[key].safeParse(row.value);
          if (parsed.success) (next as unknown as Record<string, unknown>)[key] = parsed.data;
        }
      }
      this.value = next;
      this.loadedAt = Date.now();
      return next;
    } catch {
      // Keep serving on the last known settings (or the defaults) if the read fails.
      return this.value ?? DEFAULT_SETTINGS;
    }
  }
}
