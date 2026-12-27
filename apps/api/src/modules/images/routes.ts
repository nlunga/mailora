/**
 * The image library (slice 11b, ADR-0022). Uploads and imports are processed
 * outside any transaction (optimising takes a moment), then stored, then
 * recorded under the organisation's storage-limit lock. A file stored for a
 * row that is then not written is deleted again.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  IMAGE_BYTES_PER_MB,
  IMAGE_LIMITS,
  imageImportSchema,
  imageListQuerySchema,
  imageUpdateSchema,
  imageUploadQuerySchema,
  type ImagePage,
  type ImageSource,
  type ImageStorageUsage,
  type ImageStoredType,
  type ImageSummary,
  type ImageUsage,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { decodeCursor, encodeCursor, escapeLike, TIMESTAMPTZ_TEXT } from '../../lib/pagination.js';
import { WindowCounter } from '../../lib/window-counter.js';
import {
  CONTENT_TYPES,
  DiskImageStore,
  IMMUTABLE_CACHE,
  KEY_PATTERN,
  newStorageKey,
  type ImageStore,
} from '../../lib/storage/index.js';
import { limitOf, planLimitError } from '../billing/entitlements.js';
import { lockForLimit } from '../contacts/service.js';
import { fetchImage } from './fetch.js';
import { processImage, type ProcessedImage } from './process.js';
import { Slots } from './slots.js';

type Auth = Awaited<ReturnType<typeof requireAuth>>;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the image routes' onRequest gate, before the body is read. */
    imageGate?: { auth: Auth; signal: AbortSignal };
  }
}

const idParams = z.object({ id: z.uuid() });

type ImageRow = {
  id: string;
  name: string;
  alt: string;
  storage_key: string;
  content_type: ImageStoredType;
  width: number;
  height: number;
  bytes: string | number;
  source: ImageSource;
  created_at: Date | string;
  created_by_id: string | null;
  created_by_name: string | null;
  sort_key?: string;
};

const SELECT_IMAGE = sql`
  select i.id, i.name, i.alt, i.storage_key, i.content_type, i.width, i.height, i.bytes,
         i.source, i.created_at, u.id as created_by_id, u.name as created_by_name,
         i.created_at::text as sort_key
  from images i left join users u on u.id = i.created_by_user_id`;

export function toImageSummary(row: ImageRow, store: ImageStore): ImageSummary {
  return {
    id: row.id,
    name: row.name,
    alt: row.alt,
    url: store.publicUrl(row.storage_key),
    contentType: row.content_type,
    width: row.width,
    height: row.height,
    bytes: Number(row.bytes),
    source: row.source,
    createdAt: new Date(row.created_at).toISOString(),
    createdBy:
      row.created_by_id && row.created_by_name !== null
        ? { id: row.created_by_id, name: row.created_by_name }
        : null,
  };
}

async function storageUsage(tx: Transaction, organisationId: string): Promise<ImageStorageUsage> {
  const [row] = (
    await tx.execute<{ used: string }>(
      sql`select coalesce(sum(bytes), 0)::bigint as used from images where organisation_id = ${organisationId}`,
    )
  ).rows;
  const { limit } = await limitOf(tx, organisationId, 'imageStorageMb');
  return {
    usedBytes: Number(row?.used ?? 0),
    limitBytes: limit === null ? null : limit * IMAGE_BYTES_PER_MB,
  };
}

async function loadImage(tx: Transaction, organisationId: string, id: string) {
  const [row] = (
    await tx.execute<ImageRow>(
      sql`${SELECT_IMAGE} where i.organisation_id = ${organisationId} and i.id = ${id}`,
    )
  ).rows;
  return row ?? null;
}

/** A name from a file name or address: its last part without the extension. */
export function nameFrom(raw: string | undefined, fallback: string): string {
  const base = (raw ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[\p{Cc}]/gu, '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .slice(0, IMAGE_LIMITS.nameLength);
  return base || fallback;
}

export async function imageRoutes(app: FastifyInstance): Promise<void> {
  const store = app.imageStore;
  // Uploads and imports together, per organisation per hour (one API process, ADR-0001).
  const hourly = new WindowCounter(IMAGE_LIMITS.perHour, 60 * 60 * 1000);
  const slots = new Slots(app.imageConcurrency);

  // Image bodies are read whole (at most maxInputBytes), only on this plugin's routes.
  app.addContentTypeParser(
    /^(image\/[a-z0-9.+-]+|application\/octet-stream)$/i,
    { parseAs: 'buffer', bodyLimit: IMAGE_LIMITS.maxInputBytes },
    (_request, body, done) => done(null, body),
  );

  /**
   * Permission, room for at least one more byte, and the hourly allowance
   * (counted per attempt, before the body is looked at).
   */
  async function admit(auth: Auth) {
    const organisationId = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        const usage = await storageUsage(tx, organisationId);
        if (usage.limitBytes !== null && usage.usedBytes >= usage.limitBytes) {
          const { plan } = await limitOf(tx, organisationId, 'imageStorageMb');
          throw planLimitError('imageStorageMb', usage.limitBytes / IMAGE_BYTES_PER_MB, plan);
        }
        return organisationId;
      },
    );
    if (!hourly.hit(organisationId)) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Your organisation has added ${IMAGE_LIMITS.perHour} images in the last hour. Try again later.`,
      );
    }
    return organisationId;
  }

  /**
   * Runs before the body is read (AUD-421): the session, a free place
   * (IMAGE_LIMITS.concurrentPerProcess, else 503), then the permission, the
   * storage limit and the hourly allowance. A body not received within
   * receiveSeconds closes the connection; work for a request whose client has
   * gone is abandoned.
   */
  async function gate(request: FastifyRequest, reply: FastifyReply) {
    const auth = await requireAuth(request);
    const release = slots.tryTake();
    if (!release) {
      reply.header('retry-after', '10');
      throw new AppError(
        503,
        'BUSY',
        'Mailora is processing other images. Try again in a few seconds.',
      );
    }
    const controller = new AbortController();
    const receiving = setTimeout(() => request.raw.destroy(), IMAGE_LIMITS.receiveSeconds * 1000);
    receiving.unref();
    reply.raw.once('close', () => {
      clearTimeout(receiving);
      release();
      if (!reply.raw.writableFinished) controller.abort();
    });
    try {
      await admit(auth);
    } catch (err) {
      clearTimeout(receiving);
      release();
      throw err;
    }
    request.imageGate = { auth, signal: controller.signal };
    // The body is in once validation starts.
    request.raw.once('end', () => clearTimeout(receiving));
  }

  /** The gate's result; the routes cannot run without it. */
  function gated(request: FastifyRequest) {
    if (!request.imageGate) throw new AppError(500, 'INTERNAL_ERROR', 'Image gate missing.');
    return request.imageGate;
  }

  /**
   * Store and record a processed image, or return the library's copy of the
   * same image. The storage limit is checked again under its lock.
   */
  async function save(
    request: FastifyRequest,
    auth: Awaited<ReturnType<typeof requireAuth>>,
    image: ProcessedImage,
    details: { name: string; source: ImageSource; sourceUrl: string | null },
  ): Promise<{ image: ImageSummary; duplicate: boolean }> {
    const existing = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        const [row] = (
          await tx.execute<ImageRow>(
            sql`${SELECT_IMAGE} where i.organisation_id = ${organisationId} and i.sha256 = ${image.sha256}`,
          )
        ).rows;
        return row ?? null;
      },
    );
    if (existing) return { image: toImageSummary(existing, store), duplicate: true };

    const key = newStorageKey(image.contentType);
    await store.put(key, image.data, image.contentType);
    try {
      const saved = await inActiveOrganisation(
        app.db,
        auth,
        'templates:write',
        async ({ tx, organisationId }) => {
          await lockForLimit(tx, organisationId, 'plan:imageStorageMb');
          const [twin] = (
            await tx.execute<ImageRow>(
              sql`${SELECT_IMAGE} where i.organisation_id = ${organisationId} and i.sha256 = ${image.sha256}`,
            )
          ).rows;
          if (twin) return { row: twin, duplicate: true };
          const usage = await storageUsage(tx, organisationId);
          if (usage.limitBytes !== null && usage.usedBytes + image.data.length > usage.limitBytes) {
            const { plan } = await limitOf(tx, organisationId, 'imageStorageMb');
            throw planLimitError('imageStorageMb', usage.limitBytes / IMAGE_BYTES_PER_MB, plan);
          }
          const [inserted] = (
            await tx.execute<{ id: string }>(sql`
              insert into images (organisation_id, storage_key, name, content_type, width, height,
                                  bytes, sha256, source, source_url, created_by_user_id)
              values (${organisationId}, ${key}, ${details.name}, ${image.contentType},
                      ${image.width}, ${image.height}, ${image.data.length}, ${image.sha256},
                      ${details.source}, ${details.sourceUrl}, ${auth.user.id})
              returning id`)
          ).rows;
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: details.source === 'import' ? 'image.imported' : 'image.uploaded',
            targetType: 'image',
            targetId: inserted!.id,
            metadata: { name: details.name, bytes: image.data.length, type: image.contentType },
            ipAddress: clientMeta(request).ipAddress,
          });
          return { row: (await loadImage(tx, organisationId, inserted!.id))!, duplicate: false };
        },
      );
      if (saved.duplicate) await store.delete(key);
      return { image: toImageSummary(saved.row, store), duplicate: saved.duplicate };
    } catch (err) {
      await store.delete(key).catch((cleanup: unknown) => {
        request.log.warn({ err: cleanup }, 'stored image not removed after a failed save');
      });
      throw err;
    }
  }

  app.get('/api/images', async (request): Promise<ImagePage> => {
    const auth = await requireAuth(request);
    const query = parseInput(imageListQuerySchema, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, TIMESTAMPTZ_TEXT) : null;
    return inActiveOrganisation(app.db, auth, 'templates:read', async ({ tx, organisationId }) => {
      const search = query.search ? `%${escapeLike(query.search)}%` : null;
      const rows = (
        await tx.execute<ImageRow>(sql`${SELECT_IMAGE}
          where i.organisation_id = ${organisationId}
            ${search ? sql`and i.name ilike ${search}` : sql``}
            ${cursor ? sql`and (i.created_at, i.id) < (${cursor.key}::timestamptz, ${cursor.id}::uuid)` : sql``}
          order by i.created_at desc, i.id desc
          limit ${IMAGE_LIMITS.pageSize + 1}`)
      ).rows;
      const page = rows.slice(0, IMAGE_LIMITS.pageSize);
      const last = page[page.length - 1];
      return {
        items: page.map((r) => toImageSummary(r, store)),
        nextCursor:
          rows.length > IMAGE_LIMITS.pageSize && last
            ? encodeCursor(last.sort_key!, last.id)
            : null,
        storage: await storageUsage(tx, organisationId),
      };
    });
  });

  app.post(
    '/api/images',
    {
      bodyLimit: IMAGE_LIMITS.maxInputBytes,
      config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
      // The session and permission come before the body is read (AUD-371, AUD-421).
      onRequest: gate,
    },
    async (request, reply) => {
      const { auth, signal } = gated(request);
      const type = request.headers['content-type'] ?? '';
      if (!/^(image\/|application\/octet-stream)/i.test(type) || !Buffer.isBuffer(request.body)) {
        throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload a JPEG, PNG, GIF or WebP image.');
      }
      const { name } = parseInput(imageUploadQuerySchema, request.query);
      const image = await processImage(request.body, signal);
      const result = await save(request, auth, image, {
        name: nameFrom(name, 'Image'),
        source: 'upload',
        sourceUrl: null,
      });
      return reply.code(result.duplicate ? 200 : 201).send(result);
    },
  );

  app.post(
    '/api/images/import',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
      onRequest: gate,
    },
    async (request, reply) => {
      const { auth, signal } = gated(request);
      const input = parseInput(imageImportSchema, request.body);
      const fetched = await fetchImage(
        input.url,
        app.imageLookup ? { lookup: app.imageLookup } : {},
      );
      if (!fetched.ok) {
        throw new AppError(
          fetched.status === 502 ? 422 : fetched.status,
          'IMPORT_FAILED',
          fetched.detail,
          {
            url: [fetched.detail],
          },
        );
      }
      const image = await processImage(fetched.body, signal);
      const result = await save(request, auth, image, {
        name: input.name ?? nameFrom(new URL(input.url).pathname, 'Imported image'),
        source: 'import',
        sourceUrl: input.url,
      });
      return reply.code(result.duplicate ? 200 : 201).send(result);
    },
  );

  app.patch('/api/images/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(imageUpdateSchema, request.body);
    const image = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        const updated = await tx.execute(sql`
          update images
          set name = coalesce(${input.name ?? null}, name),
              alt = coalesce(${input.alt ?? null}, alt),
              updated_at = now()
          where organisation_id = ${organisationId} and id = ${id}`);
        if (!updated.rowCount) throw notFound('Image not found.');
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'image.updated',
          targetType: 'image',
          targetId: id,
          metadata: { fields: Object.keys(input) },
          ipAddress: clientMeta(request).ipAddress,
        });
        return (await loadImage(tx, organisationId, id))!;
      },
    );
    return { image: toImageSummary(image, store) };
  });

  /**
   * Deleting removes the file (queued for the worker by a trigger). Emails
   * already sent that show it will show a broken image: the app asks first,
   * listing where the image is used.
   */
  app.delete('/api/images/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const deleted = await tx.execute<{ name: string }>(sql`
        delete from images where organisation_id = ${organisationId} and id = ${id}
        returning name`);
      if (!deleted.rowCount) throw notFound('Image not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'image.deleted',
        targetType: 'image',
        targetId: id,
        metadata: { name: deleted.rows[0]!.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    return reply.code(204).send();
  });

  /** Where an image is used: emails and templates, brand kits and forms that refer to its file. */
  app.get('/api/images/:id/usage', async (request): Promise<ImageUsage> => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'templates:read', async ({ tx, organisationId }) => {
      const image = await loadImage(tx, organisationId, id);
      if (!image) throw notFound('Image not found.');
      const key = image.storage_key;
      const designs = await tx.execute<{ id: string; name: string; kind: string }>(sql`
        select id, name, kind from email_designs
        where organisation_id = ${organisationId} and strpos(document::text, ${key}) > 0
        order by updated_at desc limit 50`);
      const kits = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from brand_kits
        where organisation_id = ${organisationId} and strpos(kit::text, ${key}) > 0
        order by name limit 50`);
      const forms = await tx.execute<{ id: string; name: string }>(sql`
        select id, name from forms
        where organisation_id = ${organisationId} and strpos(content::text, ${key}) > 0
        order by name limit 50`);
      return { designs: designs.rows, brandKits: kits.rows, forms: forms.rows };
    });
  });

  // Files on disk are served here in development and tests; in production
  // Nginx serves /i/ straight from the volume (deploy/nginx). A bucket serves
  // its own files.
  if (store instanceof DiskImageStore) {
    app.get('/i/:shard/:file', async (request, reply) => {
      const { shard, file } = request.params as { shard: string; file: string };
      const key = `${shard}/${file}`;
      if (!KEY_PATTERN.test(key)) throw notFound();
      const found = await store.open(key);
      if (!found) throw notFound();
      const ext = key.slice(key.lastIndexOf('.') + 1) as keyof typeof CONTENT_TYPES;
      return reply
        .header('content-type', CONTENT_TYPES[ext])
        .header('content-length', found.size)
        .header('cache-control', IMMUTABLE_CACHE)
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'cross-origin')
        .send(found.stream);
    });
  }
}
