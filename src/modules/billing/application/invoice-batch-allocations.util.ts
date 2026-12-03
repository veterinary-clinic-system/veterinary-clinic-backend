import { EntityManager } from 'typeorm';
import {
  InvoiceItem,
  InvoiceItemBatchAllocation,
} from '@/modules/billing/domain/entities/invoice-item.entity';
import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { InvoiceSource } from '@/shared/common/enums/invoice-source.enum';

export interface RawBatchAllocationRow {
  itemId: string;
  batchId: string;
  batchNo: string;
  expiryDate: string | null;
  quantity: number | string;
}

interface RemainingAllocation {
  batchId: string;
  batchNo: string;
  expiryDate: string | null;
  remaining: number;
}

export function assignBatchAllocationsToInvoiceItems(
  items: readonly InvoiceItem[],
  rows: readonly RawBatchAllocationRow[],
): void {
  const queuesByItemId = new Map<string, RemainingAllocation[]>();
  for (const row of rows) {
    const qty = Number(row.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      continue;
    }
    const queue = queuesByItemId.get(row.itemId) ?? [];
    queue.push({
      batchId: row.batchId,
      batchNo: row.batchNo,
      expiryDate: row.expiryDate ?? null,
      remaining: qty,
    });
    queuesByItemId.set(row.itemId, queue);
  }

  for (const item of items) {
    const queue = queuesByItemId.get(item.itemId);
    if (!queue || queue.length === 0 || item.quantity <= 0) {
      item.batchAllocations = [];
      continue;
    }

    let needed = item.quantity;
    const allocated: InvoiceItemBatchAllocation[] = [];

    while (needed > 0 && queue.length > 0) {
      const head = queue[0];
      const taken = Math.min(needed, head.remaining);
      const existing = allocated.find((entry) => entry.batchId === head.batchId);
      if (existing) {
        existing.quantity += taken;
      } else {
        allocated.push({
          batchId: head.batchId,
          batchNo: head.batchNo,
          expiryDate: head.expiryDate,
          quantity: taken,
        });
      }

      head.remaining -= taken;
      needed -= taken;
      if (head.remaining === 0) {
        queue.shift();
      }
    }

    item.batchAllocations = allocated;
  }
}

export async function hydrateInvoiceBatchAllocations(
  queryable: Pick<EntityManager, 'query'>,
  invoice: Invoice,
): Promise<Invoice> {
  if (!invoice.items || invoice.items.length === 0) {
    return invoice;
  }

  let rows: RawBatchAllocationRow[] = [];

  if (invoice.source === InvoiceSource.POS) {
    rows = await queryable.query(
      `
      SELECT inv."item_id"                              AS "itemId",
             trx."batch_id"                             AS "batchId",
             batch."batch_no"                           AS "batchNo",
             to_char(batch."expiry_date", 'YYYY-MM-DD') AS "expiryDate",
             ABS(trx."quantity_change")::int            AS "quantity"
        FROM "inventory_transactions" trx
        JOIN "inventory_items" inv ON inv."id" = trx."inventory_item_id"
        JOIN "inventory_batches" batch ON batch."id" = trx."batch_id"
       WHERE trx."reference_type" = 'INVOICE'
         AND trx."reference_id" = $1::uuid
         AND trx."quantity_change" < 0
         AND trx."batch_id" IS NOT NULL
       ORDER BY trx."created_at" ASC, trx."id" ASC
      `,
      [invoice.id],
    );
  } else if (invoice.source === InvoiceSource.CLINIC && invoice.appointmentId) {
    rows = await queryable.query(
      `
      SELECT inv."item_id"                              AS "itemId",
             trx."batch_id"                             AS "batchId",
             batch."batch_no"                           AS "batchNo",
             to_char(batch."expiry_date", 'YYYY-MM-DD') AS "expiryDate",
             ABS(trx."quantity_change")::int            AS "quantity"
        FROM "inventory_transactions" trx
        JOIN "prescriptions" p
          ON p."id" = trx."reference_id"
         AND p."deleted_at" IS NULL
         AND p."status" != 'CANCELLED'
        JOIN "medical_records" mr
          ON mr."id" = p."medical_record_id"
         AND mr."deleted_at" IS NULL
        JOIN "inventory_items" inv ON inv."id" = trx."inventory_item_id"
        JOIN "inventory_batches" batch ON batch."id" = trx."batch_id"
       WHERE trx."reference_type" = 'PRESCRIPTION'
         AND mr."appointment_id" = $1::uuid
         AND trx."quantity_change" < 0
         AND trx."batch_id" IS NOT NULL
       ORDER BY p."created_at" ASC, trx."created_at" ASC, trx."id" ASC
      `,
      [invoice.appointmentId],
    );
  }

  assignBatchAllocationsToInvoiceItems(invoice.items, rows);
  return invoice;
}
