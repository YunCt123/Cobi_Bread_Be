import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';

const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

export interface UploadMediaResult {
  url: string;
  publicId: string;
  resourceType: string;
  format: string;
  bytes: number;
}

@Injectable()
export class UploadsService {
  async uploadMedia(
    file: Express.Multer.File | undefined,
  ): Promise<UploadMediaResult> {
    if (!file || !file.buffer) {
      throw new BadRequestException(
        'Vui lòng đính kèm file ảnh hoặc video (field: file)',
      );
    }

    if (!ALLOWED_MEDIA_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        `Định dạng file '${file.mimetype}' không được hỗ trợ. Chỉ chấp nhận ảnh (jpeg, png, webp) hoặc video (mp4, webm, quicktime).`,
      );
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
    const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();

    if (!cloudName || !apiKey || !apiSecret) {
      throw new InternalServerErrorException(
        'Thiếu cấu hình biến môi trường Cloudinary (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET)',
      );
    }

    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
      secure: true,
    });

    const result = await new Promise<UploadApiResponse>((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: 'cobi-bread',
          resource_type: 'auto',
        },
        (error, uploadResult) => {
          if (error || !uploadResult) {
            reject(
              new InternalServerErrorException(
                error?.message || 'Upload file lên Cloudinary thất bại',
              ),
            );
            return;
          }
          resolve(uploadResult);
        },
      );

      uploadStream.end(file.buffer);
    });

    return {
      url: result.secure_url,
      publicId: result.public_id,
      resourceType: result.resource_type,
      format: result.format,
      bytes: result.bytes,
    };
  }
}
