import { PassThrough } from 'stream';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import { ExaminationsController } from '@/modules/clinical/presentation/examinations.controller';
import { ExaminationsService } from '@/modules/clinical/application/examinations.service';
import { createUnicodePdfDocument } from '@/shared/pdf/pdf-fonts';
import { renderExaminationPdf } from './examination-pdf.builder';
import { renderExaminationPdf as renderLegacyExaminationPdf } from '@/examinations/examination-pdf.builder';
import { inspectPdfBuffer } from '../../../../test/helpers/pdf-inspector';

function buildVietnameseExamination(): Examination {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    examinedAt: new Date('2026-11-28T09:30:00+07:00'),
    temperatureCelsius: 38.6,
    weightKg: 4.2,
    heartRateBpm: 112,
    respiratoryRateBpm: 28,
    diagnosisText: 'Viêm da dị ứng kèm viêm tai ngoài nhẹ',
    diseaseGroups: ['Da liễu', 'Tai mũi họng'],
    notes: 'Tái khám sau 7 ngày, giữ tai khô ráo và tránh tắm nước lạnh.',
    doctor: {
      fullName: 'Trần Quốc Khánh',
    },
    appointment: {
      branch: {
        branchName: 'Phòng khám thú y Quận 1',
        address: '12 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
      },
      pet: {
        name: 'Bông Xù',
        breed: {
          breedName: 'Poodle nâu đỏ',
          species: {
            speciesName: 'Chó cảnh',
          },
        },
        owner: {
          fullName: 'Nguyễn Thị Hồng Nhung',
          phone: '0909123456',
        },
      },
    },
    medicalRecord: {
      diagnoses: [
        {
          diagnosisText: 'Viêm da dị ứng kèm viêm tai ngoài nhẹ',
          severity: 'MODERATE',
          isPrimary: true,
          notes: 'Đỏ nhẹ vành tai trái, không có mủ',
        },
      ],
      treatments: [
        {
          method: 'Vệ sinh tai & nhỏ thuốc',
          startDate: '2026-11-28',
          endDate: '2026-12-05',
          instruction: 'Lau sạch ráy tai và nhỏ 3 giọt mỗi bên sáng/tối',
        },
      ],
      prescriptions: [
        {
          items: [
            {
              dosage: '1/2',
              durationDays: 7,
              instructions: 'Đơn thuốc uống sáng/tối sau ăn',
              medication: {
                unit: 'viên',
                item: {
                  itemName: 'Kháng sinh Amoxicillin 250mg',
                },
              },
            },
          ],
        },
      ],
      labTestOrders: [
        {
          testName: 'Soi kính hiển vi dịch tai',
          status: 'COMPLETED',
          resultText: 'Phát hiện ít nấm men Malassezia, không thấy ký sinh trùng',
        },
      ],
    },
  } as unknown as Examination;
}

function collectPdfBuffer(
  doc: InstanceType<typeof PDFDocument>,
  render: () => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    render();
    doc.end();
  });
}

describe('renderExaminationPdf (BUG-03 Vietnamese Unicode PDF)', () => {
  it('embeds TrueType CIDFont Regular + Bold without Helvetica and preserves Vietnamese text accurately', async () => {
    const examination = buildVietnameseExamination();
    const doc = createUnicodePdfDocument({ margin: 50 });

    const pdfBuffer = await collectPdfBuffer(doc, () => {
      renderExaminationPdf(doc, examination);
    });

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.pageCount).toBeGreaterThanOrEqual(1);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.standardType1Fonts).toHaveLength(0);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans$/i.test(f.baseFont))).toBe(
      true,
    );
    expect(inspection.embeddedTrueTypeFonts.some((f) => /DejaVuSans-Bold$/i.test(f.baseFont))).toBe(
      true,
    );

    const extracted = inspection.text.replace(/\s+/g, ' ');
    const expectedPhrases = [
      'Phòng khám thú y Quận 1',
      '12 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
      'Bông Xù',
      'Chó cảnh',
      'Poodle nâu đỏ',
      'Nguyễn Thị Hồng Nhung',
      '38.6 °C',
      'Viêm da dị ứng kèm viêm tai ngoài nhẹ',
      'Đỏ nhẹ vành tai trái, không có mủ',
      'Vệ sinh tai & nhỏ thuốc',
      '2026-11-28 → 2026-12-05',
      'Lau sạch ráy tai và nhỏ 3 giọt mỗi bên sáng/tối',
      'Tái khám sau 7 ngày, giữ tai khô ráo và tránh tắm nước lạnh.',
      'Kháng sinh Amoxicillin 250mg',
      '1/2 viên',
      'Đơn thuốc uống sáng/tối sau ăn',
      'Soi kính hiển vi dịch tai',
      'Phát hiện ít nấm men Malassezia, không thấy ký sinh trùng',
      'Dr. Trần Quốc Khánh',
    ];

    for (const phrase of expectedPhrases) {
      expect(extracted).toContain(phrase);
    }
  });

  it('never falls back to Helvetica even when caller passes a raw PDFDocument instance and NFD text', async () => {
    const examination = buildVietnameseExamination();
    examination.medicalRecord = undefined as unknown as Examination['medicalRecord'];
    examination.diagnosisText = 'Viêm da dị ứng kèm viêm tai ngoài nhẹ'.normalize('NFD');
    examination.appointment.branch.branchName = 'Phòng khám thú y Quận 1'.normalize('NFD');

    const rawDoc = new PDFDocument({ margin: 50 });
    const pdfBuffer = await collectPdfBuffer(rawDoc, () => {
      renderExaminationPdf(rawDoc, examination);
    });

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.standardType1Fonts).toHaveLength(0);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);

    const extracted = inspection.text.replace(/\s+/g, ' ');
    expect(extracted).toContain('Phòng khám thú y Quận 1');
    expect(extracted).toContain('Viêm da dị ứng kèm viêm tai ngoài nhẹ');
    expect(extracted).toContain('Disease group(s): Da liễu, Tai mũi họng');
  });

  it('streams a valid Unicode PDF through ExaminationsController.exportPdf', async () => {
    const examination = buildVietnameseExamination();
    const service = {
      findOne: jest.fn().mockResolvedValue(examination),
    } as unknown as ExaminationsService;
    const controller = new ExaminationsController(service);

    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    const headers: Record<string, string> = {};
    const finished = new Promise<Buffer>((resolve, reject) => {
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });

    const res = Object.assign(stream, {
      setHeader: (name: string, value: string) => {
        headers[name.toLowerCase()] = value;
      },
    }) as unknown as Response;

    await controller.exportPdf(examination.id, res);
    const pdfBuffer = await finished;

    expect(headers['content-type']).toBe('application/pdf');
    expect(headers['content-disposition']).toBe(`inline; filename="exam-${examination.id}.pdf"`);

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    expect(inspection.text.replace(/\s+/g, ' ')).toContain('Phòng khám thú y Quận 1');
    expect(inspection.text.replace(/\s+/g, ' ')).toContain('Đơn thuốc uống sáng/tối sau ăn');
  });

  it('keeps legacy src/examinations/examination-pdf.builder free of Helvetica mojibake', async () => {
    const legacyExam = {
      examinedAt: new Date('2026-11-28T09:30:00+07:00'),
      temperatureCelsius: 38.5,
      weightKg: 3.9,
      heartRateBpm: 110,
      respiratoryRateBpm: 26,
      diagnosisText: 'Viêm da dị ứng kèm viêm tai ngoài nhẹ',
      diseaseGroups: ['Da liễu'],
      notes: 'Vệ sinh tai & nhỏ thuốc mỗi tối',
      doctor: { fullName: 'Lê Minh Tuấn' },
      appointment: {
        branch: { branchName: 'Phòng khám thú y Quận 1', address: '12 Nguyễn Huệ' },
        pet: {
          name: 'Mèo Mướp',
          breed: { breedName: 'Mèo ta', species: { speciesName: 'Mèo' } },
          owner: { fullName: 'Phạm Thị Lan', phone: '0912345678' },
        },
      },
      prescriptions: [
        {
          items: [
            {
              dosage: '1',
              durationDays: 5,
              instructions: 'Đơn thuốc uống sáng/tối',
              medication: { unit: 'viên', item: { itemName: 'Thuốc kháng viêm' } },
            },
          ],
        },
      ],
      labTestOrders: [
        {
          testName: 'Xét nghiệm công thức máu',
          status: 'COMPLETED',
          resultText: 'Bình thường',
        },
      ],
    } as unknown as Parameters<typeof renderLegacyExaminationPdf>[1];

    const doc = createUnicodePdfDocument({ margin: 50 });
    const pdfBuffer = await collectPdfBuffer(doc, () => {
      renderLegacyExaminationPdf(doc, legacyExam);
    });

    const inspection = inspectPdfBuffer(pdfBuffer);
    expect(inspection.hasHelvetica).toBe(false);
    expect(inspection.embeddedTrueTypeFonts.length).toBeGreaterThanOrEqual(2);
    const extracted = inspection.text.replace(/\s+/g, ' ');
    expect(extracted).toContain('Phòng khám thú y Quận 1');
    expect(extracted).toContain('12 Nguyễn Huệ');
    expect(extracted).toContain('Viêm da dị ứng kèm viêm tai ngoài nhẹ');
    expect(extracted).toContain('Vệ sinh tai & nhỏ thuốc mỗi tối');
    expect(extracted).toContain('Đơn thuốc uống sáng/tối');
  });
});
