import { errors } from '@strapi/utils';
import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/strapi';
import { ConverterStudioError } from '../server/src/lib/errors';
import { normalizeSettings, type Settings } from '../server/src/lib/settings';
import type { UploadOutcome } from '../server/src/services/engine';
import uploadsService, {
  INLINE_MAX_BYTES,
  installUploadHook,
  requestOrigin,
  type IncomingFile,
  type UploadService,
} from '../server/src/services/uploads';

type Origin = 'admin' | 'content-api' | null;

function setup(options: { origin?: Origin; settings?: Settings; outcomes?: UploadOutcome[] } = {}) {
  const outcomes = [...(options.outcomes ?? [])];
  const calls = {
    convert: [] as { name: string; storageName: string; path: string }[],
    defer: [] as string[],
    link: [] as [UploadOutcome, unknown][],
    fail: [] as [number, string][],
    update: [] as [number, unknown][],
  };
  const services: Record<string, unknown> = {
    settings: { get: () => Promise.resolve(options.settings ?? normalizeSettings({})) },
    engine: {
      convertUpload: (file: { name: string; storageName: string; path: string }) => {
        calls.convert.push(file);
        return Promise.resolve(outcomes.shift());
      },
      deferUpload: (file: { name: string }) => {
        calls.defer.push(file.name);
        return Promise.resolve({ kind: 'later', jobId: 77, state: 'queued' });
      },
      linkUpload: (outcome: UploadOutcome, stored: unknown) => {
        calls.link.push([outcome, stored]);
        return Promise.resolve();
      },
    },
    jobs: {
      fail: (id: number, code: string) => Promise.resolve(void calls.fail.push([id, code])),
      update: (id: number, data: unknown) => Promise.resolve(void calls.update.push([id, data])),
    },
    library: { originalsFolder: () => Promise.resolve({ id: 9, path: '/9' }) },
  };
  const origin = options.origin === undefined ? 'admin' : options.origin;
  const strapi = {
    requestContext: {
      get: () => (origin ? { state: { route: { info: { type: origin } } } } : undefined),
    },
    plugin: () => ({ service: (name: string) => services[name] }),
    log: { warn: () => {}, error: () => {}, info: () => {} },
  } as unknown as Core.Strapi;
  let stored = 100;
  const service = {
    upload: vi.fn((args: { files: IncomingFile | IncomingFile[] }) =>
      Promise.resolve(
        (Array.isArray(args.files) ? args.files : [args.files]).map((file) => ({
          id: ++stored,
          hash: `h${stored}`,
          name: file.originalFilename,
        })),
      ),
    ),
    replace: vi.fn((id: number | string) => Promise.resolve({ id: Number(id), hash: 'replaced' })),
  };
  return {
    uploads: uploadsService({ strapi }),
    service: service as unknown as UploadService & typeof service,
    calls,
    strapi,
  };
}

const incoming = (name: string, mimetype: string): IncomingFile => ({
  filepath: `/tmp/upload_${name}`,
  originalFilename: name,
  mimetype,
  size: 1234,
});

const converted = (jobId: number, name: string): UploadOutcome => ({
  kind: 'converted',
  jobId,
  name,
  credits: 1,
  file: {
    filepath: `/tmp/result_${name}`,
    originalFilename: name,
    mimetype: 'image/jpeg',
    size: 999,
  },
});

describe('requestOrigin', () => {
  it('tells admin uploads from Content API uploads and from code', () => {
    const at = (ctx: unknown) =>
      requestOrigin({ requestContext: { get: () => ctx } } as unknown as Core.Strapi);
    expect(at({ state: { route: { info: { type: 'admin' } } } })).toBe('admin');
    expect(at({ state: { route: { info: { type: 'content-api' } } } })).toBe('contentApi');
    expect(at({ state: { auth: { strategy: { name: 'admin' } } } })).toBe('admin');
    expect(at({ state: {} })).toBeNull();
    expect(at(undefined)).toBeNull();
  });
});

describe('uploads', () => {
  it('leaves uploads made by code alone', async () => {
    const { uploads, service, calls } = setup({ origin: null });
    const args = { data: {}, files: [incoming('a.heic', 'image/heic')] };
    await uploads.upload(service, args);
    expect(service.upload).toHaveBeenCalledWith(args, undefined);
    expect(calls.convert).toHaveLength(0);
  });

  it('leaves Content API uploads alone unless turned on', async () => {
    const { uploads, service, calls } = setup({ origin: 'content-api' });
    await uploads.upload(service, { data: {}, files: [incoming('a.heic', 'image/heic')] });
    expect(calls.convert).toHaveLength(0);
    const on = setup({
      origin: 'content-api',
      settings: normalizeSettings({ uploads: { contentApi: true } }),
      outcomes: [converted(1, 'a.jpg')],
    });
    await on.uploads.upload(on.service, { data: {}, files: [incoming('a.heic', 'image/heic')] });
    expect(on.calls.convert).toHaveLength(1);
  });

  it('stores the converted file in place of the original, with the new name', async () => {
    const { uploads, service, calls } = setup({ outcomes: [converted(7, 'IMG_1.jpg')] });
    const heic = incoming('IMG_1.HEIC', 'image/heic');
    const png = incoming('logo.png', 'image/png');
    const before = { ...heic };
    const stored = await uploads.upload(
      service,
      {
        data: { fileInfo: [{ name: 'IMG_1.HEIC', caption: 'Beach' }, { name: 'logo.png' }] },
        files: [heic, png],
      },
      { user: { id: 1 } },
    );
    expect(calls.convert).toEqual([
      expect.objectContaining({
        name: 'IMG_1.HEIC',
        storageName: 'IMG_1.HEIC',
        path: heic.filepath,
      }),
    ]);
    const [args, opts] = service.upload.mock.calls[0] as unknown as [
      { data: { fileInfo: unknown[] }; files: IncomingFile[] },
      unknown,
    ];
    expect(opts).toEqual({ user: { id: 1 } });
    expect(args.files[0]).toEqual({
      filepath: '/tmp/result_IMG_1.jpg',
      originalFilename: 'IMG_1.jpg',
      mimetype: 'image/jpeg',
      detectedMimeType: 'image/jpeg',
      size: 999,
    });
    expect(args.files[1]).toBe(png);
    expect(args.data.fileInfo).toEqual([
      { name: 'IMG_1.jpg', caption: 'Beach' },
      { name: 'logo.png' },
    ]);
    // The request's own file object is untouched, so Strapi deletes its temporary file.
    expect(heic).toEqual(before);
    expect(calls.link).toEqual([[expect.objectContaining({ jobId: 7 }), stored[0]]]);
  });

  it('keeps a single file a single file', async () => {
    const { uploads, service } = setup({ outcomes: [converted(1, 'a.jpg')] });
    await uploads.upload(service, {
      data: { fileInfo: { name: 'a.heic' } },
      files: incoming('a.heic', 'image/heic'),
    });
    const [args] = service.upload.mock.calls[0] as unknown as [
      { data: { fileInfo: unknown }; files: unknown },
    ];
    expect(Array.isArray(args.files)).toBe(false);
    expect(args.data.fileInfo).toEqual({ name: 'a.jpg' });
  });

  it('stores the original when the conversion fails (by default)', async () => {
    const failure: UploadOutcome = {
      kind: 'failed',
      jobId: 3,
      error: new ConverterStudioError('notEnoughCredits', 'No credits.'),
    };
    const { uploads, service, calls } = setup({ outcomes: [failure] });
    const heic = incoming('a.heic', 'image/heic');
    await uploads.upload(service, { data: {}, files: [heic] });
    const [args] = service.upload.mock.calls[0] as unknown as [{ files: IncomingFile[] }];
    expect(args.files[0]).toBe(heic);
    expect(calls.link[0][0]).toBe(failure);
  });

  it('refuses the upload with the reason when the settings say so', async () => {
    const { uploads, service } = setup({
      settings: normalizeSettings({ onFailure: 'refuse' }),
      outcomes: [
        { kind: 'failed', jobId: 3, error: new ConverterStudioError('dailyLimit', 'Limit.') },
      ],
    });
    const refused = await uploads
      .upload(service, { data: {}, files: [incoming('a.heic', 'image/heic')] })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(errors.ApplicationError);
    expect((refused as Error).message).toBe(
      "a.heic could not be converted by Converter Studio: The Converter Studio account's daily credits are used up. The file was not uploaded.",
    );
    expect(service.upload).not.toHaveBeenCalled();
  });

  it('stores the original now when the conversion takes longer', async () => {
    const later: UploadOutcome = { kind: 'later', jobId: 4, state: 'waiting' };
    const { uploads, service, calls } = setup({
      settings: normalizeSettings({ onFailure: 'refuse' }),
      outcomes: [later],
    });
    const heic = incoming('a.heic', 'image/heic');
    await uploads.upload(service, { data: {}, files: [heic] });
    expect(
      (service.upload.mock.calls[0] as unknown as [{ files: IncomingFile[] }])[0].files[0],
    ).toBe(heic);
    expect(calls.link[0][0]).toBe(later);
  });

  it('stores a very large file now and converts it in the background', async () => {
    const { uploads, service, calls } = setup();
    const video = { ...incoming('film.mov', 'video/quicktime'), size: INLINE_MAX_BYTES + 1 };
    await uploads.upload(service, { data: {}, files: [video] });
    expect(calls.convert).toHaveLength(0);
    expect(calls.defer).toEqual(['film.mov']);
    expect(
      (service.upload.mock.calls[0] as unknown as [{ files: IncomingFile[] }])[0].files[0],
    ).toBe(video);
    expect(calls.link[0][0]).toEqual({ kind: 'later', jobId: 77, state: 'queued' });
  });

  it('marks the conversions when Strapi cannot store the files', async () => {
    const { uploads, service, calls } = setup({ outcomes: [converted(5, 'a.jpg')] });
    service.upload.mockRejectedValueOnce(new Error('disk full'));
    await expect(
      uploads.upload(service, { data: {}, files: [incoming('a.heic', 'image/heic')] }),
    ).rejects.toThrow('disk full');
    expect(calls.fail).toEqual([[5, 'storageFailed']]);
  });

  it('keeps the original of a converted upload when asked', async () => {
    const { uploads, service, calls } = setup({
      settings: normalizeSettings({ keepOriginals: { uploads: true } }),
      outcomes: [converted(6, 'a.jpg')],
    });
    const heic = incoming('a.heic', 'image/heic');
    await uploads.upload(service, { data: { fileInfo: [{ name: 'a.heic' }] }, files: [heic] });
    expect(service.upload).toHaveBeenCalledTimes(2);
    const [original] = service.upload.mock.calls[1] as unknown as [
      { data: { fileInfo: { name: string; folder: number } }; files: IncomingFile },
    ];
    expect(original.data.fileInfo).toEqual({ name: 'a.heic', folder: 9 });
    expect(original.files).toMatchObject({ filepath: heic.filepath, originalFilename: 'a.heic' });
    expect(calls.update).toEqual([[6, { originalFileId: 102 }]]);
  });

  it('converts a file that replaces another', async () => {
    const { uploads, service } = setup({ outcomes: [converted(8, 'new.jpg')] });
    await uploads.replace(service, 42, {
      data: { fileInfo: { name: 'new.heic' } },
      file: incoming('new.heic', 'image/heic'),
    });
    const [id, args] = service.replace.mock.calls[0] as unknown as [
      number,
      { data: { fileInfo: unknown }; file: IncomingFile },
    ];
    expect(id).toBe(42);
    expect(args.data.fileInfo).toEqual({ name: 'new.jpg' });
    expect(args.file.originalFilename).toBe('new.jpg');
  });
});

describe('installUploadHook', () => {
  it("wraps upload and replace of Strapi's upload service, and keeps the rest", () => {
    let extended: Record<string, unknown> | null = null;
    const original = { upload: vi.fn(), replace: vi.fn(), findOne: vi.fn() };
    const strapi = {
      plugin: () => ({}),
      get: () => ({
        extend: (uid: string, extend: (service: unknown) => Record<string, unknown>) => {
          expect(uid).toBe('plugin::upload.upload');
          extended = extend(original);
        },
      }),
    } as unknown as Core.Strapi;
    installUploadHook(strapi);
    expect(extended).not.toBeNull();
    const service = extended as unknown as Record<string, unknown>;
    expect(service.findOne).toBe(original.findOne);
    expect(service.upload).not.toBe(original.upload);
    expect(service.replace).not.toBe(original.replace);
  });

  it('does nothing (and does not stop Strapi) without the upload plugin', () => {
    const warnings: unknown[] = [];
    const strapi = {
      plugin: () => undefined,
      get: () => {
        throw new Error('should not be called');
      },
      log: { warn: (message: unknown) => warnings.push(message) },
    } as unknown as Core.Strapi;
    installUploadHook(strapi);
    expect(warnings).toHaveLength(1);
  });
});
