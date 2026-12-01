import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePetInlineDto } from './create-pet-inline.dto';

describe('CreatePetInlineDto validation tên thú cưng (FIX-05)', () => {
  const base = {
    breedId: '6f1c1b8e-6b1a-4a57-9a64-0e5a3b7d3c13',
    gender: 'MALE',
  };

  it('chấp nhận tên tiếng Việt hợp lệ và cắt khoảng trắng hai đầu', async () => {
    const dto = plainToInstance(CreatePetInlineDto, { ...base, name: '  Bé Mướp (Nhỏ)  ' });
    expect(dto.name).toBe('Bé Mướp (Nhỏ)');
    expect(await validate(dto)).toHaveLength(0);
  });

  it.each(['   ', '🐶🐱🐰🐾', "Milo' OR '1'='1", '<script>alert(1)</script>', 'A'.repeat(61)])(
    'chặn tên thú cưng không hợp lệ: %p',
    async (name) => {
      const dto = plainToInstance(CreatePetInlineDto, { ...base, name });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
    },
  );
});
