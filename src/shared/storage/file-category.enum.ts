import { BadRequestException } from '@nestjs/common';

export enum FileCategory {
  PET_AVATAR = 'pet-avatars',
  DOCTOR_AVATAR = 'doctor-avatars',
  USER_AVATAR = 'user-avatars',
  EMPLOYEE_AVATAR = 'employee-avatars',
  CATALOG_IMAGE = 'catalog-images',
  BRANCH_IMAGE = 'branch-images',
  SYMPTOM_PHOTO = 'symptom-photos',
  SYMPTOM_VIDEO = 'symptom-videos',
  EXAM_ATTACHMENT = 'exam-attachments',
  LAB_RESULT = 'lab-results',
  CHAT_IMAGE = 'chat-images',
}

export const IMAGE_CATEGORIES: FileCategory[] = [
  FileCategory.PET_AVATAR,
  FileCategory.DOCTOR_AVATAR,
  FileCategory.USER_AVATAR,
  FileCategory.EMPLOYEE_AVATAR,
  FileCategory.CATALOG_IMAGE,
  FileCategory.BRANCH_IMAGE,
  FileCategory.SYMPTOM_PHOTO,
  FileCategory.CHAT_IMAGE,
];

export const DOCUMENT_CATEGORIES: readonly FileCategory[] = [
  FileCategory.EXAM_ATTACHMENT,
  FileCategory.LAB_RESULT,
];

export const PUBLIC_UPLOAD_CATEGORIES: readonly FileCategory[] = [
  FileCategory.SYMPTOM_PHOTO,
  FileCategory.SYMPTOM_VIDEO,
];

export function parseFileCategory(value: unknown): FileCategory {
  const normalized = typeof value === 'string' ? value.trim() : '';
  const categories = Object.values(FileCategory);

  if (!normalized || !categories.includes(normalized as FileCategory)) {
    throw new BadRequestException(
      `Danh mục tệp không hợp lệ. Các danh mục được hỗ trợ: ${categories.join(', ')}`,
    );
  }

  return normalized as FileCategory;
}
