import { describe, expect, it } from 'vitest';
import {
  convertedName,
  extensionOf,
  extensionsOf,
  sourceFileName,
  sourceOf,
  storageFileName,
} from '../server/src/lib/formats';

describe('sourceOf', () => {
  it('finds the rule and format from the extension, in any case', () => {
    expect(sourceOf('IMG_1234.HEIC')).toEqual({ rule: 'image', format: 'heic', extension: 'heic' });
    expect(sourceOf('photo.heif')).toEqual({ rule: 'image', format: 'heic', extension: 'heif' });
    expect(sourceOf('raw.NEF')?.format).toBe('nef');
    expect(sourceOf('clip.mov')).toEqual({ rule: 'video', format: 'mov', extension: 'mov' });
    expect(sourceOf('report.docx')?.rule).toBe('document');
    expect(sourceOf('song.aif')).toEqual({ rule: 'audio', format: 'aiff', extension: 'aif' });
  });

  it('leaves formats that need nothing alone', () => {
    expect(sourceOf('photo.jpg')).toBeNull();
    expect(sourceOf('photo.png', 'image/heic')).toBeNull();
    expect(sourceOf('movie.mp4')).toBeNull();
    expect(sourceOf('file.pdf')).toBeNull();
  });

  it('uses the type only when the name has no extension', () => {
    expect(sourceOf('upload', 'image/heic')?.format).toBe('heic');
    expect(sourceOf('upload', 'video/quicktime; codecs=hvc1')?.format).toBe('mov');
    expect(sourceOf('upload', 'application/octet-stream')).toBeNull();
    expect(sourceOf('upload')).toBeNull();
  });

  it('reads extensions of up to 10 letters and digits only', () => {
    expect(extensionOf('a.tar.gz')).toBe('gz');
    expect(extensionOf('no extension')).toBe('');
    expect(extensionOf('weird.he ic')).toBe('');
  });
});

describe('names', () => {
  const heic = sourceOf('IMG_1.HEIC')!;

  it('swaps the extension of a file name', () => {
    expect(convertedName('IMG_1.HEIC', heic, 'jpg')).toBe('IMG_1.jpg');
    expect(convertedName('Holiday.heif', heic, 'webp')).toBe('Holiday.webp');
  });

  it('keeps a title an editor typed', () => {
    expect(convertedName('Holiday in Rome', heic, 'jpg')).toBe('Holiday in Rome');
    expect(convertedName('logo.png', heic, 'jpg')).toBe('logo.png');
  });

  it('always gives the stored file the target extension', () => {
    expect(storageFileName('IMG_1.HEIC', heic, 'jpg')).toBe('IMG_1.jpg');
    expect(storageFileName('Holiday in Rome', heic, 'jpg')).toBe('Holiday in Rome.jpg');
    expect(storageFileName('', heic, 'jpg')).toBe('file.jpg');
  });

  it('sends Converter Studio a name with the source extension', () => {
    expect(sourceFileName('IMG_1.heic', heic)).toBe('IMG_1.heic');
    expect(sourceFileName('Holiday', heic)).toBe('Holiday.heic');
    expect(sourceFileName('Holiday', sourceOf('x', 'image/heic')!)).toBe('Holiday.heic');
  });

  it('lists every extension of the chosen formats', () => {
    expect(extensionsOf('image', ['heic', 'tiff'])).toEqual(['heic', 'heif', 'tiff', 'tif']);
    expect(extensionsOf('video', ['unknown'])).toEqual([]);
  });
});
