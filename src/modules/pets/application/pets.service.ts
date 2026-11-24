import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Not, Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import { User } from '@/modules/identity/domain/entities/user.entity';
import { assertCustomerCanOwnPets } from '@/modules/identity/domain/entities/customer-status';
import { Breed } from '@/modules/pets/domain/entities/breed.entity';
import { Pet } from '@/modules/pets/domain/entities/pet.entity';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { Role } from '@/shared/common/enums/role.enum';
import { MedicalRecordStatus } from '@/shared/common/enums/medical-record-status.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { DEFAULT_PET_IMAGE } from '@/shared/storage/web-assets';
import { CreatePetDto } from '@/modules/pets/presentation/dto/create-pet.dto';
import { UpdatePetDto } from '@/modules/pets/presentation/dto/update-pet.dto';
import { QueryPetsDto } from '@/modules/pets/presentation/dto/query-pets.dto';

const PET_DETAIL_RELATIONS = ['owner', 'breed', 'breed.species'];
const PET_SORTABLE_COLUMNS = new Set(['name', 'createdAt', 'updatedAt', 'weight']);

@Injectable()
export class PetsService {
  constructor(
    @InjectRepository(Pet) private readonly petsRepository: Repository<Pet>,
    @InjectRepository(User) private readonly usersRepository: Repository<User>,
    @InjectRepository(Breed) private readonly breedsRepository: Repository<Breed>,
    @InjectRepository(Appointment) private readonly appointmentsRepository: Repository<Appointment>,
  ) {}

  async create(dto: CreatePetDto): Promise<Pet> {
    await assertOwnerIsActive(this.usersRepository, dto.ownerId);
    await this.assertBreedBelongsToSpecies(dto.breedId, dto.speciesId);

    const microchipId = normalizeMicrochipId(dto.microchipId);
    if (microchipId) {
      await this.assertMicrochipIsFree(microchipId, null);
    }

    const pet = this.petsRepository.create({
      name: dto.name,
      breedId: dto.breedId,
      gender: dto.gender,
      weight: dto.weight ?? null,
      birthDate: dto.birthDate ?? null,
      microchipId,
      color: dto.color ?? null,
      avatarUrl: dto.avatarUrl ?? DEFAULT_PET_IMAGE,
      notes: dto.notes ?? null,
      allergies: dto.allergies ?? [],
      chronicConditions: dto.chronicConditions ?? [],
      ownerId: dto.ownerId,
    });
    const saved = await mapMicrochipConflict(() => this.petsRepository.save(pet));
    return this.loadPetOrThrow(saved.id);
  }

  async update(id: string, dto: UpdatePetDto): Promise<Pet> {
    const pet = await this.petsRepository.findOne({ where: { id } });
    if (!pet) {
      throw new NotFoundException('Không tìm thấy thú cưng');
    }

    if (dto.ownerId !== undefined && dto.ownerId !== pet.ownerId) {
      await assertOwnerIsActive(this.usersRepository, dto.ownerId);
    }

    if (dto.breedId !== undefined || dto.speciesId !== undefined) {
      await this.assertBreedBelongsToSpecies(dto.breedId ?? pet.breedId, dto.speciesId);
    }

    const microchipId =
      dto.microchipId !== undefined ? normalizeMicrochipId(dto.microchipId) : undefined;
    if (microchipId) {
      await this.assertMicrochipIsFree(microchipId, id);
    }

    await mapMicrochipConflict(() =>
      this.petsRepository.update(id, {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.breedId !== undefined ? { breedId: dto.breedId } : {}),
        ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
        ...(dto.weight !== undefined ? { weight: dto.weight } : {}),
        ...(dto.birthDate !== undefined ? { birthDate: dto.birthDate } : {}),
        ...(microchipId !== undefined ? { microchipId } : {}),
        ...(dto.color !== undefined ? { color: dto.color } : {}),
        ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.allergies !== undefined ? { allergies: dto.allergies } : {}),
        ...(dto.chronicConditions !== undefined
          ? { chronicConditions: dto.chronicConditions }
          : {}),
        ...(dto.ownerId !== undefined ? { ownerId: dto.ownerId } : {}),
      }),
    );

    return this.loadPetOrThrow(id);
  }

  async findOne(id: string): Promise<Pet> {
    return this.loadPetOrThrow(id);
  }

  async findOneForActor(id: string, actor: AuthenticatedUser): Promise<Pet> {
    const pet = await this.loadPetOrThrow(id);
    if (actor.role === Role.PET_OWNER && pet.ownerId !== actor.userId) {
      throw new ForbiddenException('Bạn chỉ có thể xem hồ sơ thú cưng của mình');
    }
    return pet;
  }

  /**
   * Chủ nuôi xoá hồ sơ tạo nhầm (xoá mềm). Bé đã có bất kỳ lịch sử nào ở phòng khám thì
   * không xoá: các bảng đó tham chiếu tới bé và màn hình nhân viên sẽ mất dữ liệu.
   */
  async removeMine(id: string, actor: AuthenticatedUser): Promise<void> {
    const pet = await this.findOneForActor(id, actor);
    const [row] = await this.petsRepository.query(
      `
      SELECT EXISTS (SELECT 1 FROM "appointments" WHERE "pet_id" = $1)
          OR EXISTS (SELECT 1 FROM "queue_entries" WHERE "pet_id" = $1)
          OR EXISTS (SELECT 1 FROM "medical_records" WHERE "pet_id" = $1)
          OR EXISTS (SELECT 1 FROM "vaccinations" WHERE "pet_id" = $1) AS "hasHistory"
      `,
      [id],
    );
    if (row?.hasHistory) {
      throw new ConflictException(
        `${pet.name || 'Bé'} đã có lịch hẹn hoặc hồ sơ khám tại phòng khám nên không thể xoá. ` +
          'Bạn vui lòng liên hệ phòng khám nếu muốn lưu trữ hồ sơ này.',
      );
    }
    await this.petsRepository.softDelete(id);
  }

  async findMine(actor: AuthenticatedUser): Promise<Pet[]> {
    return this.petsRepository.find({
      where: { ownerId: actor.userId },
      relations: ['breed', 'breed.species'],
      order: { createdAt: 'DESC' },
    });
  }

  async findAll(query: QueryPetsDto): Promise<PaginatedResultDto<Pet>> {
    const qb = this.petsRepository
      .createQueryBuilder('pet')
      .leftJoinAndSelect('pet.owner', 'owner')
      .leftJoinAndSelect('pet.breed', 'breed')
      .leftJoinAndSelect('breed.species', 'species');

    if (query.ownerId) {
      qb.andWhere('pet.ownerId = :ownerId', { ownerId: query.ownerId });
    }

    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('pet.name ILIKE :search', { search: `%${search}%` })
            .orWhere('owner.phone ILIKE :search', {
              search: `%${search}%`,
            })

            .orWhere('pet.petCode ILIKE :search', { search: `%${search}%` })
            .orWhere('pet.microchipId ILIKE :search', { search: `%${search}%` });

          if (isUUID(search)) {
            sub.orWhere('pet.id = :exactId', { exactId: search });
          }
        }),
      );
    }

    const sortBy =
      query.sortBy && PET_SORTABLE_COLUMNS.has(query.sortBy) ? query.sortBy : 'createdAt';
    qb.orderBy(`pet.${sortBy}`, query.sortOrder ?? 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);

    const [data, total] = await qb.getManyAndCount();
    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  async getTimeline(id: string, actor: AuthenticatedUser): Promise<Appointment[]> {
    await this.findOneForActor(id, actor);

    return this.appointmentsRepository
      .createQueryBuilder('appointment')
      .leftJoinAndSelect('appointment.doctor', 'doctor')
      .leftJoinAndSelect(
        'appointment.medicalRecord',
        'medicalRecord',
        'medicalRecord.status = :completedStatus',
        { completedStatus: MedicalRecordStatus.COMPLETED },
      )
      .leftJoinAndSelect('appointment.examination', 'examination', 'medicalRecord.id IS NOT NULL')
      .leftJoinAndSelect('medicalRecord.diagnoses', 'diagnoses')
      .leftJoinAndSelect('medicalRecord.treatments', 'treatments')
      .where('appointment.petId = :petId', { petId: id })
      .orderBy('appointment.startAt', 'DESC')
      .getMany();
  }

  private async loadPetOrThrow(id: string): Promise<Pet> {
    const pet = await this.petsRepository.findOne({
      where: { id },
      relations: PET_DETAIL_RELATIONS,
    });
    if (!pet) {
      throw new NotFoundException('Không tìm thấy thú cưng');
    }
    return pet;
  }

  private async assertBreedBelongsToSpecies(breedId: string, speciesId?: string): Promise<Breed> {
    const breed = await this.breedsRepository.findOne({ where: { id: breedId } });
    if (!breed) {
      throw new BadRequestException('Không tìm thấy giống thú cưng đã chọn');
    }
    if (speciesId && breed.speciesId !== speciesId) {
      throw new BadRequestException('Giống đã chọn không thuộc loài đã chọn');
    }
    return breed;
  }

  private async assertMicrochipIsFree(
    microchipId: string,
    excludePetId: string | null,
  ): Promise<void> {
    const existing = await this.petsRepository.findOne({
      where: excludePetId ? { microchipId, id: Not(excludePetId) } : { microchipId },
    });
    if (existing) {
      throw new ConflictException(
        `Số microchip "${microchipId}" đã được gắn cho thú cưng "${existing.name}" (${existing.petCode}).`,
      );
    }
  }
}

const PG_UNIQUE_VIOLATION = '23505';

function normalizeMicrochipId(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

async function mapMicrochipConflict<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const candidate = error as { code?: string; constraint?: string } | null;
    if (
      candidate?.code === PG_UNIQUE_VIOLATION &&
      candidate?.constraint === 'uq_pets_microchip_id'
    ) {
      throw new ConflictException('Số microchip này vừa được gắn cho một thú cưng khác');
    }
    throw error;
  }
}

async function assertOwnerIsActive(
  usersRepository: Repository<User>,
  ownerId: string,
): Promise<User> {
  const owner = await usersRepository.findOne({ where: { id: ownerId } });
  return assertCustomerCanOwnPets(owner);
}
