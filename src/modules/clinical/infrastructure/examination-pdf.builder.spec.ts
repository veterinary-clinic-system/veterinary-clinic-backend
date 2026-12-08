import { PassThrough } from 'stream';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import { ExaminationsController } from '@/modules/clinical/presentation/examinations.controller';
import { ExaminationsService } from '@/modules/clinical/application/examinations.service';
import { PrescriptionStatus } from '@/shared/common/enums/prescription-status.enum';
import { createUnicodePdfDocument } from '@/shared/pdf/pdf-fonts';
import {
  capitalizeFirst,
  formatDoctorSignature,
  formatDosageWithUnit,
  formatFrequency,
  renderExaminationPdf,
} from './examination-pdf.builder';
import { renderExaminationPdf as renderLegacyExaminationPdf } from '@/examinations/examination-pdf.builder';
import { inspectPdfBuffer } from '../../../../test/helpers/pdf-inspector';

function buildVietnameseExamination(): Examination {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    examinedAt: new Date('2026-11-28T02:30:00Z'), // 09:30 Asia/Ho_Chi_Minh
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
          status: PrescriptionStatus.PRESCRIBED,
          items: [
            {
              dosage: '1/2 viên',
              quantity: 7,
              frequency: '2',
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
        {
          status: PrescriptionStatus.CANCELLED,
          items: [
            {
              dosage: '2',
              durationDays: 5,
              instructions: 'Đơn đã hủy không được in',
              medication: {
                unit: 'viên',
                item: {
                  itemName: 'Thuốc đã hủy',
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
          results: [{ parameter: 'WBC', value: 11.4, unit: '10^9/L' }],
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

describe('formatDosageWithUnit (R2-08)', () => {
  it('không lặp đơn vị khi liều dùng đã chứa đơn vị tiếng Việt hoặc ASCII', () => {
    expect(formatDosageWithUnit('1/2 viên', 'viên')).toBe('1/2 viên');
    expect(formatDosageWithUnit('1/2 VIÊN/lần', 'viên')).toBe('1/2 VIÊN/lần');
    expect(formatDosageWithUnit('5ml', 'ml')).toBe('5ml');
    expect(formatDosageWithUnit('1/2', 'viên')).toBe('1/2 viên');
    expect(formatDosageWithUnit('2 lần', 'l')).toBe('2 lần l');
    expect(formatDosageWithUnit('', 'viên')).toBe('-');
  });
});

describe('formatDoctorSignature', () => {
  it('không lặp tiền tố BS. khi tên bác sĩ đã có sẵn tiền tố', () => {
    expect(formatDoctorSignature('BS. Lê Văn An')).toBe('BS. Lê Văn An');
    expect(formatDoctorSignature('BS Lê Văn An')).toBe('BS Lê Văn An');
    expect(formatDoctorSignature('bs. Lê Văn An')).toBe('bs. Lê Văn An');
    expect(formatDoctorSignature('  BS.   Lê Văn An  ')).toBe('BS. Lê Văn An');
  });

  it('ghép tiền tố BS. khi tên bác sĩ chưa có tiền tố hoặc bị rỗng', () => {
    expect(formatDoctorSignature('Nguyễn Văn B')).toBe('BS. Nguyễn Văn B');
    expect(formatDoctorSignature('')).toBe('BS. -');
    expect(formatDoctorSignature(null)).toBe('BS. -');
  });
});

describe('renderExaminationPdf (BUG-03 & R2-08 Vietnamese Unicode PDF)', () => {
  it('renders 100% Vietnamese labels, Vietnam timezone, arrow →, no duplicate unit, and embeds Unicode fonts', async () => {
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
      'PHIẾU KHÁM BỆNH & ĐƠN THUỐC',
      '12 Nguyễn Huệ, Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh',
      'Thú cưng: Bông Xù',
      'Loài: Chó cảnh',
      'Giống: Poodle nâu đỏ',
      'Chủ nuôi: Nguyễn Thị Hồng Nhung',
      'Ngày khám: 28/11/2026 09:30',
      'Sinh hiệu',
      '38.6 °C',
      'Nhịp tim: 112 nhịp/phút',
      'Nhịp thở: 28 lần/phút',
      'Chẩn đoán',
      'Viêm da dị ứng kèm viêm tai ngoài nhẹ - Mức độ: Trung bình [Chẩn đoán chính]',
      'Đỏ nhẹ vành tai trái, không có mủ',
      'Phác đồ điều trị',
      'Vệ sinh tai & nhỏ thuốc (28/11/2026 → 05/12/2026)',
      'Lau sạch ráy tai và nhỏ 3 giọt mỗi bên sáng/tối',
      'Ghi chú của bác sĩ',
      'Tái khám sau 7 ngày, giữ tai khô ráo và tránh tắm nước lạnh.',
      'Đơn thuốc',
      'Kháng sinh Amoxicillin 250mg - SL: 7 viên, Liều/lần: 1/2 viên, 2 lần/ngày, Thời gian: 7 ngày',
      'Đơn thuốc uống sáng/tối sau ăn',
      'Xét nghiệm',
      'Soi kính hiển vi dịch tai - Trạng thái: Hoàn tất',
      'WBC: 11.4 10^9/L',
      'Phát hiện ít nấm men Malassezia, không thấy ký sinh trùng',
      'BS. Trần Quốc Khánh',
    ];

    for (const phrase of expectedPhrases) {
      expect(extracted).toContain(phrase);
    }
    expect(extracted).not.toContain('1/2 viên viên');
    expect(extracted).not.toContain('Thuốc đã hủy');
    expect(extracted).not.toContain('EXAMINATION RECORD');
    expect(extracted).not.toContain('Dr. ');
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
    expect(extracted).toContain('Nhóm bệnh: Da liễu, Tai mũi họng');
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

  it('keeps legacy src/examinations/examination-pdf.builder Vietnamese and free of Helvetica mojibake', async () => {
    const legacyExam = {
      examinedAt: new Date('2026-11-28T02:30:00Z'),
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
              dosage: '1 viên',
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
    expect(extracted).toContain('PHIẾU KHÁM BỆNH & ĐƠN THUỐC');
    expect(extracted).toContain('Phòng khám thú y Quận 1');
    expect(extracted).toContain('12 Nguyễn Huệ');
    expect(extracted).toContain('Nhịp thở: 26 lần/phút');
    expect(extracted).toContain('Viêm da dị ứng kèm viêm tai ngoài nhẹ');
    expect(extracted).toContain('Liều dùng: 1 viên');
    expect(extracted).not.toContain('1 viên viên');
    expect(extracted).toContain('BS. Lê Minh Tuấn');
  });

  it('does not duplicate BS. prefix and ignores whitespace-padded empty JSON lab results in both builders', async () => {
    const prefixedExam = buildVietnameseExamination();
    prefixedExam.doctor = { fullName: 'BS. Lê Văn An' } as Examination['doctor'];
    prefixedExam.medicalRecord = {
      ...prefixedExam.medicalRecord,
      labTestOrders: [
        {
          testName: 'Công thức máu',
          status: 'ORDERED',
          results: [],
          resultText: '{ }',
        },
        {
          testName: 'Sinh hóa máu',
          status: 'ORDERED',
          results: [],
          resultText: '[ ]',
        },
      ],
    } as unknown as Examination['medicalRecord'];

    const primaryPrefixedDoc = createUnicodePdfDocument({ margin: 50 });
    const primaryPrefixedText = inspectPdfBuffer(
      await collectPdfBuffer(primaryPrefixedDoc, () => {
        renderExaminationPdf(primaryPrefixedDoc, prefixedExam);
      }),
    ).text.replace(/\s+/g, ' ');

    expect(primaryPrefixedText).toContain('BS. Lê Văn An');
    expect(primaryPrefixedText).not.toContain('BS. BS.');
    expect(primaryPrefixedText).not.toContain('Kết quả:');

    const plainNameExam = buildVietnameseExamination();
    plainNameExam.doctor = { fullName: 'Nguyễn Văn B' } as Examination['doctor'];

    const primaryPlainDoc = createUnicodePdfDocument({ margin: 50 });
    const primaryPlainText = inspectPdfBuffer(
      await collectPdfBuffer(primaryPlainDoc, () => {
        renderExaminationPdf(primaryPlainDoc, plainNameExam);
      }),
    ).text.replace(/\s+/g, ' ');

    expect(primaryPlainText).toContain('BS. Nguyễn Văn B');

    const legacyPrefixedExam = {
      examinedAt: new Date('2026-11-28T02:30:00Z'),
      diagnosisText: 'Khám tổng quát',
      doctor: { fullName: 'BS. Lê Văn An' },
      appointment: {
        branch: { branchName: 'Phòng khám thú y Quận 1' },
        pet: {
          name: 'Mèo Mướp',
          breed: { breedName: 'Mèo ta', species: { speciesName: 'Mèo' } },
          owner: { fullName: 'Phạm Thị Lan', phone: '0912345678' },
        },
      },
      prescriptions: [],
      labTestOrders: [
        { testName: 'Công thức máu', status: 'ORDERED', resultText: '{ }' },
        { testName: 'Sinh hóa máu', status: 'ORDERED', resultText: '[ ]' },
      ],
    } as unknown as Parameters<typeof renderLegacyExaminationPdf>[1];

    const legacyPrefixedDoc = createUnicodePdfDocument({ margin: 50 });
    const legacyPrefixedText = inspectPdfBuffer(
      await collectPdfBuffer(legacyPrefixedDoc, () => {
        renderLegacyExaminationPdf(legacyPrefixedDoc, legacyPrefixedExam);
      }),
    ).text.replace(/\s+/g, ' ');

    expect(legacyPrefixedText).toContain('BS. Lê Văn An');
    expect(legacyPrefixedText).not.toContain('BS. BS.');
    expect(legacyPrefixedText).not.toContain('Kết quả:');

    const legacyPlainExam = {
      ...legacyPrefixedExam,
      doctor: { fullName: 'Nguyễn Văn B' },
    } as unknown as Parameters<typeof renderLegacyExaminationPdf>[1];

    const legacyPlainDoc = createUnicodePdfDocument({ margin: 50 });
    const legacyPlainText = inspectPdfBuffer(
      await collectPdfBuffer(legacyPlainDoc, () => {
        renderLegacyExaminationPdf(legacyPlainDoc, legacyPlainExam);
      }),
    ).text.replace(/\s+/g, ' ');

    expect(legacyPlainText).toContain('BS. Nguyễn Văn B');
  });
});

describe('examination PDF text helpers', () => {
  it('viết hoa chữ cái đầu của chẩn đoán', () => {
    expect(capitalizeFirst('rối loạn tiêu hoá cấp')).toBe('Rối loạn tiêu hoá cấp');
    expect(capitalizeFirst('Viêm da')).toBe('Viêm da');
  });

  it('ghi rõ số lần dùng mỗi ngày', () => {
    expect(formatFrequency('3')).toBe('3 lần/ngày');
    expect(formatFrequency('sáng/tối')).toBe('Số lần: sáng/tối');
    expect(formatFrequency('')).toBeNull();
  });
});
