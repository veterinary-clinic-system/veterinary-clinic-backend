import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BranchesService } from './branches.service';
import { CreateBranchDto } from '@/modules/organization/presentation/dto/create-branch.dto';
import { UpdateBranchDto } from '@/modules/organization/presentation/dto/update-branch.dto';

describe('BranchesService & Branch DTOs (FIX-02)', () => {
  it('chấp nhận imageUrl là URL HTTP(S), đường dẫn nội bộ /images/..., hoặc null/rỗng', async () => {
    const validInternal = plainToInstance(CreateBranchDto, {
      branchName: 'Phòng khám Quận 1',
      phone: '0901234567',
      address: '12 Nguyễn Huệ, Quận 1',
      imageUrl: '/images/branches/branch-q1.svg',
    });
    expect(await validate(validInternal)).toHaveLength(0);

    const validHttps = plainToInstance(CreateBranchDto, {
      branchName: 'Phòng khám Quận 7',
      phone: '0901234568',
      address: '456 Nguyễn Thị Thập, Quận 7',
      imageUrl: 'https://cdn.example.com/media/branch-images/q7.webp',
    });
    expect(await validate(validHttps)).toHaveLength(0);

    const clearImage = plainToInstance(UpdateBranchDto, { imageUrl: '' });
    expect(clearImage.imageUrl).toBeNull();
    expect(await validate(clearImage)).toHaveLength(0);
  });

  it('từ chối imageUrl không hợp lệ hoặc có path traversal', async () => {
    for (const invalid of [
      'javascript:alert(1)',
      '/etc/passwd',
      '/images/../secret.png',
      'not-a-url',
    ]) {
      const dto = plainToInstance(UpdateBranchDto, { imageUrl: invalid });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  it('lưu và cập nhật imageUrl trong BranchesService', async () => {
    const existing = {
      id: 'branch-1',
      branchName: 'Phòng khám Quận 1',
      phone: '0901234567',
      description: null,
      address: '12 Nguyễn Huệ',
      imageUrl: null as string | null,
      active: true,
    };
    const branchesRepository = {
      create: jest.fn((value) => ({ ...value })),
      save: jest.fn(async (value) => ({ id: 'branch-1', ...value })),
      findOne: jest.fn(async () => ({ ...existing })),
    };
    const service = new BranchesService(branchesRepository as never, {} as never, {} as never);

    const created = await service.create({
      branchName: 'Phòng khám Quận 1',
      phone: '0901234567',
      address: '12 Nguyễn Huệ',
      imageUrl: '/images/branches/branch-q1.svg',
    });
    expect(created.imageUrl).toBe('/images/branches/branch-q1.svg');

    branchesRepository.save.mockImplementationOnce(async (value) => {
      Object.assign(existing, value);
      return existing;
    });
    const updated = await service.update('branch-1', { imageUrl: null });
    expect(updated.imageUrl).toBeNull();
  });
});
