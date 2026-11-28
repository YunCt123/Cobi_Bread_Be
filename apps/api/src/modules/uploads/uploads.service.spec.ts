import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { v2 as cloudinary } from 'cloudinary';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadsService } from './uploads.service.js';

describe('UploadsService', () => {
  let service: UploadsService;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    service = new UploadsService();
    process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
    process.env.CLOUDINARY_API_KEY = 'demo-key';
    process.env.CLOUDINARY_API_SECRET = 'demo-secret';
    vi.spyOn(cloudinary, 'config').mockImplementation(() => ({}) as any);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('should throw BadRequestException when file is missing', async () => {
    await expect(service.uploadMedia(undefined)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw BadRequestException for unsupported mime types', async () => {
    const invalidFile = {
      mimetype: 'application/pdf',
      buffer: Buffer.from('fake-pdf'),
    } as Express.Multer.File;

    await expect(service.uploadMedia(invalidFile)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw InternalServerErrorException when Cloudinary env vars are missing', async () => {
    delete process.env.CLOUDINARY_API_SECRET;
    const validFile = {
      mimetype: 'image/png',
      buffer: Buffer.from('fake-png'),
    } as Express.Multer.File;

    await expect(service.uploadMedia(validFile)).rejects.toThrow(
      InternalServerErrorException,
    );
  });

  it('should upload valid image buffer to Cloudinary folder cobi-bread and return normalized metadata', async () => {
    const endMock = vi.fn();
    const uploadStreamSpy = vi
      .spyOn(cloudinary.uploader, 'upload_stream')
      .mockImplementation(((_options: any, callback: any) => {
        callback(undefined, {
          secure_url:
            'https://res.cloudinary.com/demo/image/upload/v1/bread.webp',
          public_id: 'cobi-bread/bread',
          resource_type: 'image',
          format: 'webp',
          bytes: 20480,
        });
        return { end: endMock } as any;
      }) as any);

    const imageFile = {
      mimetype: 'image/webp',
      buffer: Buffer.from('webp-bytes'),
    } as Express.Multer.File;

    const result = await service.uploadMedia(imageFile);

    expect(cloudinary.config).toHaveBeenCalledWith({
      cloud_name: 'demo-cloud',
      api_key: 'demo-key',
      api_secret: 'demo-secret',
      secure: true,
    });
    expect(uploadStreamSpy).toHaveBeenCalledWith(
      { folder: 'cobi-bread', resource_type: 'auto' },
      expect.any(Function),
    );
    expect(endMock).toHaveBeenCalledWith(imageFile.buffer);
    expect(result).toEqual({
      url: 'https://res.cloudinary.com/demo/image/upload/v1/bread.webp',
      publicId: 'cobi-bread/bread',
      resourceType: 'image',
      format: 'webp',
      bytes: 20480,
    });
  });

  it('should upload valid video buffer (video/mp4) to Cloudinary', async () => {
    const endMock = vi.fn();
    vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(
      ((_options: any, callback: any) => {
        callback(undefined, {
          secure_url:
            'https://res.cloudinary.com/demo/video/upload/v1/oven.mp4',
          public_id: 'cobi-bread/oven',
          resource_type: 'video',
          format: 'mp4',
          bytes: 1024000,
        });
        return { end: endMock } as any;
      }) as any,
    );

    const videoFile = {
      mimetype: 'video/mp4',
      buffer: Buffer.from('mp4-bytes'),
    } as Express.Multer.File;

    const result = await service.uploadMedia(videoFile);
    expect(result.resourceType).toBe('video');
    expect(result.format).toBe('mp4');
  });

  it('should wrap Cloudinary upload errors in InternalServerErrorException', async () => {
    vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(
      ((_options: any, callback: any) => {
        callback(new Error('Cloudinary network error'), undefined);
        return { end: vi.fn() } as any;
      }) as any,
    );

    const imageFile = {
      mimetype: 'image/jpeg',
      buffer: Buffer.from('jpg-bytes'),
    } as Express.Multer.File;

    await expect(service.uploadMedia(imageFile)).rejects.toThrow(
      InternalServerErrorException,
    );
  });
});
