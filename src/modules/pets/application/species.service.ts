import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Breed } from '@/modules/pets/domain/entities/breed.entity';
import { Species } from '@/modules/pets/domain/entities/species.entity';
import { CreateBreedDto } from '@/modules/pets/presentation/dto/create-breed.dto';
import { CreateSpeciesDto } from '@/modules/pets/presentation/dto/create-species.dto';

@Injectable()
export class SpeciesService {
  constructor(
    @InjectRepository(Species) private readonly speciesRepository: Repository<Species>,
    @InjectRepository(Breed) private readonly breedsRepository: Repository<Breed>,
  ) {}

  async findAll(): Promise<Species[]> {
    return this.speciesRepository.find({
      relations: ['breeds'],
      order: { speciesName: 'ASC' },
    });
  }

  async create(dto: CreateSpeciesDto): Promise<Species> {
    const existing = await this.speciesRepository.findOne({
      where: { speciesName: dto.speciesName },
    });
    if (existing) {
      throw new ConflictException('Loài thú cưng này đã tồn tại');
    }
    return this.speciesRepository.save(
      this.speciesRepository.create({ speciesName: dto.speciesName }),
    );
  }

  async findBreeds(speciesId: string): Promise<Breed[]> {
    await this.findSpeciesOrThrow(speciesId);
    return this.breedsRepository.find({ where: { speciesId }, order: { breedName: 'ASC' } });
  }

  async createBreed(speciesId: string, dto: CreateBreedDto): Promise<Breed> {
    await this.findSpeciesOrThrow(speciesId);

    const existing = await this.breedsRepository.findOne({
      where: { speciesId, breedName: dto.breedName },
    });
    if (existing) {
      throw new ConflictException('Giống này đã tồn tại cho loài đã chọn');
    }

    return this.breedsRepository.save(
      this.breedsRepository.create({ speciesId, breedName: dto.breedName }),
    );
  }

  private async findSpeciesOrThrow(id: string): Promise<Species> {
    const species = await this.speciesRepository.findOne({ where: { id } });
    if (!species) {
      throw new NotFoundException('Không tìm thấy loài thú cưng');
    }
    return species;
  }
}
