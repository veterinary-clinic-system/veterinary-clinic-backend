import PDFDocument from 'pdfkit';
import { Examination } from '@/database/entities';
import {
  PDF_FONT_BOLD,
  PDF_FONT_REGULAR,
  normalizePdfInlineText,
  normalizePdfText,
  registerUnicodePdfFonts,
} from '@/shared/pdf/pdf-fonts';

const LAB_TEST_STATUS_LABELS: Record<string, string> = {
  ORDERED: 'Đã chỉ định',
  IN_PROGRESS: 'Đang thực hiện',
  COMPLETED: 'Hoàn tất',
};

const formatExamDateVN = (value: Date | string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '-';
  }
  const parts = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('day')}/${pick('month')}/${pick('year')} ${pick('hour')}:${pick('minute')}`;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatDosageWithUnit(dosage?: string | null, unit?: string | null): string {
  const normalizedDosage = normalizePdfInlineText(dosage);
  if (!normalizedDosage) {
    return '-';
  }
  const normalizedUnit = normalizePdfInlineText(unit);
  if (!normalizedUnit) {
    return normalizedDosage;
  }

  const escapedUnit = escapeRegExp(normalizedUnit);
  const startsWithLetter = /^\p{L}/u.test(normalizedUnit);
  const boundaryPattern = startsWithLetter
    ? new RegExp(`(?<!\\p{L})${escapedUnit}(?![\\p{L}\\p{N}])`, 'iu')
    : new RegExp(`(?<![\\p{L}\\p{N}])${escapedUnit}(?![\\p{L}\\p{N}])`, 'iu');

  if (boundaryPattern.test(normalizedDosage)) {
    return normalizedDosage;
  }

  return `${normalizedDosage} ${normalizedUnit}`;
}

function formatDoctorSignature(fullName?: string | null): string {
  const normalized = normalizePdfInlineText(fullName, '-');
  return /^bs\.?\s+/i.test(normalized) ? normalized : `BS. ${normalized}`;
}

/**
 * Legacy examination PDF builder kept in sync with
 * `src/modules/clinical/infrastructure/examination-pdf.builder.ts`.
 */
export function renderExaminationPdf(
  doc: InstanceType<typeof PDFDocument>,
  examination: Examination,
): void {
  registerUnicodePdfFonts(doc);

  const appointment = examination.appointment;
  const pet = appointment?.pet;
  const owner = pet?.owner;
  const branch = appointment?.branch;
  const doctor = examination.doctor ?? appointment?.doctor;

  doc
    .font(PDF_FONT_BOLD)
    .fontSize(18)
    .text(normalizePdfInlineText(branch?.branchName, 'Phòng khám thú y'), { align: 'center' });
  doc.font(PDF_FONT_BOLD).fontSize(10).text('PHIẾU KHÁM BỆNH & ĐƠN THUỐC', { align: 'center' });
  const branchAddress = normalizePdfInlineText(branch?.address);
  if (branchAddress) {
    doc.font(PDF_FONT_REGULAR).fontSize(9).fillColor('gray').text(branchAddress, {
      align: 'center',
    });
  }
  doc.fillColor('black');
  doc.moveDown(1.5);

  doc.font(PDF_FONT_REGULAR).fontSize(11);
  doc.text(`Thú cưng: ${normalizePdfInlineText(pet?.name, '-')}`);
  doc.text(
    `Loài: ${normalizePdfInlineText(pet?.breed?.species?.speciesName, '-')}    Giống: ${normalizePdfInlineText(pet?.breed?.breedName, '-')}`,
  );
  doc.text(
    `Chủ nuôi: ${normalizePdfInlineText(owner?.fullName, '-')}    SĐT: ${normalizePdfInlineText(owner?.phone, '-')}`,
  );
  doc.text(`Ngày khám: ${formatExamDateVN(examination.examinedAt)}`);
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(13).text('Sinh hiệu', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  doc.text(
    `Nhiệt độ: ${examination.temperatureCelsius ?? '-'} °C     Cân nặng: ${examination.weightKg ?? '-'} kg`,
  );
  doc.text(
    `Nhịp tim: ${examination.heartRateBpm ?? '-'} nhịp/phút     Nhịp thở: ${examination.respiratoryRateBpm ?? '-'} lần/phút`,
  );
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(13).text('Chẩn đoán', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11).text(normalizePdfText(examination.diagnosisText, '-'));
  if (examination.diseaseGroups?.length) {
    doc.text(
      `Nhóm bệnh: ${examination.diseaseGroups.map((group) => normalizePdfInlineText(group)).join(', ')}`,
    );
  }
  doc.moveDown();

  const doctorNotes = normalizePdfText(examination.notes);
  if (doctorNotes) {
    doc.font(PDF_FONT_BOLD).fontSize(13).text('Ghi chú của bác sĩ', { underline: true });
    doc.font(PDF_FONT_REGULAR).fontSize(11).text(doctorNotes);
    doc.moveDown();
  }

  const prescriptionItems = (examination.prescriptions ?? []).flatMap((p) => p.items ?? []);
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Đơn thuốc', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (prescriptionItems.length === 0) {
    doc.text('Không có');
  } else {
    prescriptionItems.forEach((item, index) => {
      const name = normalizePdfInlineText(item.medication?.item?.itemName, 'Thuốc');
      const dosage = formatDosageWithUnit(item.dosage, item.medication?.unit);
      let line = `${index + 1}. ${name} - Liều dùng: ${dosage}, Thời gian: ${item.durationDays} ngày`;
      const instructions = normalizePdfText(item.instructions);
      if (instructions) {
        line += `, Cách dùng: ${instructions}`;
      }
      doc.text(line);
    });
  }
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(13).text('Xét nghiệm', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (!examination.labTestOrders || examination.labTestOrders.length === 0) {
    doc.text('Không có');
  } else {
    examination.labTestOrders.forEach((test, index) => {
      const statusLabel = LAB_TEST_STATUS_LABELS[test.status] ?? test.status;
      let line = `${index + 1}. ${normalizePdfInlineText(test.testName, '-')} - Trạng thái: ${statusLabel}`;
      const rawResultText = normalizePdfText(test.resultText);
      const compactResultText = rawResultText.replace(/\s+/g, '');
      const meaningfulResultText =
        rawResultText && compactResultText !== '{}' && compactResultText !== '[]'
          ? rawResultText
          : '';
      if (meaningfulResultText) {
        line += `, Kết quả: ${meaningfulResultText}`;
      }
      doc.text(line);
    });
  }

  doc.moveDown(3);
  doc.font(PDF_FONT_REGULAR).fontSize(11).text('_______________________________', {
    align: 'right',
  });
  doc.font(PDF_FONT_BOLD).text(formatDoctorSignature(doctor?.fullName), {
    align: 'right',
  });
}
