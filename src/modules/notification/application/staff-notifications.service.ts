import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { StaffNotification } from '@/modules/notification/domain/entities/staff-notification.entity';
import { User } from '@/modules/identity/domain/entities/user.entity';
import {
  STAFF_NOTIFICATION_RECIPIENTS,
  StaffNotificationType,
} from '@/shared/common/enums/staff-notification.enum';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';

export interface NotifyStaffParams {
  type: StaffNotificationType;
  title: string;
  body: string;
  link?: string | null;

  branchId?: string | null;

  dedupeKey: string;
}

export interface StaffNotificationQuery {
  page: number;
  limit: number;
  unreadOnly?: boolean;
}

@Injectable()
export class StaffNotificationsService {
  private static readonly NOTIFY_SAVEPOINT = 'staff_notify_sp';

  private readonly logger = new Logger(StaffNotificationsService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private get repository(): Repository<StaffNotification> {
    return this.dataSource.getRepository(StaffNotification);
  }

  async notify(manager: EntityManager, params: NotifyStaffParams): Promise<number> {
    const useSavepoint = Boolean(manager.queryRunner?.isTransactionActive);
    let savepointCreated = false;

    try {
      if (useSavepoint) {
        await manager.query(`SAVEPOINT ${StaffNotificationsService.NOTIFY_SAVEPOINT}`);
        savepointCreated = true;
      }

      const roles = STAFF_NOTIFICATION_RECIPIENTS[params.type];
      const recipients = await this.resolveRecipients(manager, roles, params.branchId ?? null);
      let inserted = 0;

      if (recipients.length > 0) {
        const result = await manager
          .createQueryBuilder()
          .insert()
          .into(StaffNotification)
          .values(
            recipients.map((userId) => ({
              recipientUserId: userId,
              type: params.type,
              title: params.title,
              body: params.body,
              link: params.link ?? null,
              branchId: params.branchId ?? null,
              dedupeKey: `${params.dedupeKey}:${userId}`,
            })),
          )
          .orIgnore()
          .execute();

        inserted = result.identifiers.filter(Boolean).length;
      }

      if (savepointCreated) {
        await manager.query(`RELEASE SAVEPOINT ${StaffNotificationsService.NOTIFY_SAVEPOINT}`);
        savepointCreated = false;
      }

      return inserted;
    } catch (error) {
      if (savepointCreated) {
        try {
          await manager.query(
            `ROLLBACK TO SAVEPOINT ${StaffNotificationsService.NOTIFY_SAVEPOINT}`,
          );
          await manager.query(`RELEASE SAVEPOINT ${StaffNotificationsService.NOTIFY_SAVEPOINT}`);
        } catch (rollbackError) {
          this.logger.error(
            `Không thể khôi phục savepoint cho thông báo ${params.type} (${params.dedupeKey}): ${(rollbackError as Error).message}`,
          );
        }
      }
      this.logger.error(
        `Không phát được thông báo ${params.type} (${params.dedupeKey}): ${(error as Error).message}`,
      );
      return 0;
    }
  }

  private async resolveRecipients(
    manager: EntityManager,
    roles: string[],
    branchId: string | null,
  ): Promise<string[]> {
    if (!roles || roles.length === 0) {
      return [];
    }

    const qb = manager
      .createQueryBuilder(User, 'user')
      .select('user.id', 'id')
      .where('user.role IN (:...roles)', { roles })
      .andWhere('user.active = true')
      .andWhere('user.deleted_at IS NULL');

    if (branchId) {
      qb.andWhere(
        '(CAST(user.branch_id AS text) = :branchId OR user.branch_id IS NULL OR EXISTS (SELECT 1 FROM doctors d WHERE d.user_id = user.id AND CAST(d.branch_id AS text) = :branchId AND d.active = true AND d.deleted_at IS NULL))',
        { branchId },
      );
    }

    const rows = await qb.getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  async findForUser(
    userId: string,
    query: StaffNotificationQuery,
  ): Promise<PaginatedResultDto<StaffNotification>> {
    const [data, total] = await this.repository.findAndCount({
      where: {
        recipientUserId: userId,
        ...(query.unreadOnly ? { readAt: IsNull() } : {}),
      },
      order: { createdAt: 'DESC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });

    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  countUnread(userId: string): Promise<number> {
    return this.repository.count({ where: { recipientUserId: userId, readAt: IsNull() } });
  }

  async markRead(userId: string, id: string): Promise<StaffNotification> {
    await this.repository.update(
      { id, recipientUserId: userId, readAt: IsNull() },
      { readAt: new Date() },
    );

    const notification = await this.repository.findOne({
      where: { id, recipientUserId: userId },
    });
    if (!notification) {
      throw new NotFoundException('Không tìm thấy thông báo');
    }
    return notification;
  }

  async markAllRead(userId: string): Promise<number> {
    const result = await this.repository.update(
      { recipientUserId: userId, readAt: IsNull() },
      { readAt: new Date() },
    );
    return result.affected ?? 0;
  }
}
