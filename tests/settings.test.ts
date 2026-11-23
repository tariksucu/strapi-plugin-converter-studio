import { describe, expect, it } from 'vitest';
import {
  conversionOptions,
  DEFAULT_SETTINGS,
  libraryFormats,
  normalizeSettings,
  planFor,
} from '../server/src/lib/settings';

describe('normalizeSettings', () => {
  it('gives the defaults for nothing', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
  });

  it('converts photos and videos on upload by default, documents and audio not', () => {
    const { rules, uploads, keepOriginals } = DEFAULT_SETTINGS;
    expect(rules.image.onUpload && rules.video.onUpload).toBe(true);
    expect(rules.document.onUpload || rules.audio.onUpload).toBe(false);
    expect(uploads).toEqual({ admin: true, contentApi: false });
    expect(keepOriginals).toEqual({ library: true, uploads: false });
    expect(rules.video.sources).not.toContain('webm');
  });

  it('keeps what is valid and drops the rest', () => {
    const settings = normalizeSettings({
      maxCredits: '5',
      uploadWaitSeconds: 99999,
      onFailure: 'explode',
      extra: true,
      rules: {
        image: { target: 'webp', sources: ['tiff', 'exe', 'heic'], longSide: '1920', quality: 'x' },
        video: { height: null, target: 'mkv' },
        audio: { bitrate: '320' },
      },
    });
    expect(settings.maxCredits).toBe(5);
    expect(settings.uploadWaitSeconds).toBe(600);
    expect(settings.onFailure).toBe('keep');
    expect('extra' in settings).toBe(false);
    expect(settings.rules.image).toMatchObject({
      target: 'webp',
      sources: ['heic', 'tiff'],
      longSide: '1920',
      quality: 'high',
    });
    expect(settings.rules.video.height).toBeNull();
    expect(settings.rules.video.target).toBe('mp4');
    expect(settings.rules.audio.bitrate).toBe('320');
  });

  it('changes only the fields given, on top of the current settings', () => {
    const current = normalizeSettings({ maxCredits: 3, rules: { document: { onUpload: true } } });
    const next = normalizeSettings({ uploads: { contentApi: true } }, current);
    expect(next.maxCredits).toBe(3);
    expect(next.rules.document.onUpload).toBe(true);
    expect(next.uploads).toEqual({ admin: true, contentApi: true });
  });

  it('rejects fractions and clamps negative credits', () => {
    expect(normalizeSettings({ maxCredits: 1.5 }).maxCredits).toBe(20);
    expect(normalizeSettings({ maxCredits: -4 }).maxCredits).toBe(0);
  });
});

describe('planFor', () => {
  it('plans uploads only for rules that convert uploads', () => {
    expect(planFor('IMG.HEIC', 'image/heic', DEFAULT_SETTINGS, 'upload')).toEqual({
      source: { rule: 'image', format: 'heic', extension: 'heic' },
      to: 'jpg',
      options: { quality: 'high' },
    });
    expect(planFor('report.docx', null, DEFAULT_SETTINGS, 'upload')).toBeNull();
    expect(planFor('report.docx', null, DEFAULT_SETTINGS, 'library')?.to).toBe('pdf');
  });

  it('leaves out formats that are not chosen', () => {
    expect(planFor('clip.webm', null, DEFAULT_SETTINGS, 'library')).toBeNull();
    const settings = normalizeSettings({ rules: { image: { sources: ['heic'] } } });
    expect(planFor('scan.tiff', null, settings, 'upload')).toBeNull();
    expect(planFor('photo.jpg', 'image/jpeg', settings, 'library')).toBeNull();
  });

  it('lists the formats of every rule that has some', () => {
    const settings = normalizeSettings({ rules: { audio: { sources: [] } } });
    expect(libraryFormats(settings).map((entry) => entry.rule)).toEqual([
      'image',
      'video',
      'document',
    ]);
  });
});

describe('conversionOptions', () => {
  it('removes camera details and location unless asked to keep them', () => {
    expect(conversionOptions('image', DEFAULT_SETTINGS)).toEqual({ quality: 'high' });
    const keep = normalizeSettings({ rules: { image: { keepMetadata: true, longSide: '1280' } } });
    expect(conversionOptions('image', keep)).toEqual({
      quality: 'high',
      longSide: '1280',
      keepMetadata: true,
      keepLocation: true,
    });
  });

  it('sends video, audio and document options', () => {
    expect(conversionOptions('video', DEFAULT_SETTINGS)).toEqual({
      quality: 'balanced',
      height: '1080',
    });
    expect(conversionOptions('audio', DEFAULT_SETTINGS)).toEqual({ bitrate: '192' });
    expect(conversionOptions('document', DEFAULT_SETTINGS)).toEqual({});
  });
});
