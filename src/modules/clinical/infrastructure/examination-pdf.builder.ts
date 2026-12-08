import PDFDocument from 'pdfkit';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import { PrescriptionStatus } from '@/shared/common/enums/prescription-status.enum';
import {
  PDF_FONT_BOLD,
  PDF_FONT_REGULAR,
  normalizePdfInlineText,
  normalizePdfText,
  registerUnicodePdfFonts,
} from '@/shared/pdf/pdf-fonts';

const DIAGNOSIS_SEVERITY_LABELS: Record<string, string> = {
  MILD: 'Nhẹ',
  MODERATE: 'Trung bình',
  SEVERE: 'Nặng',
  CRITICAL: 'Nguy kịch',
};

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

const formatDateOnlyVN = (value?: string | null): string => {
  const normalized = normalizePdfInlineText(value);
  if (!normalized) {
    return '-';
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalized);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : normalized;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "rối loạn tiêu hoá cấp" -> "Rối loạn tiêu hoá cấp" (chỉ viết hoa chữ cái đầu). */
export function capitalizeFirst(value: string): string {
  return value.replace(
    /^(\s*)(\p{Ll})/u,
    (_m, space: string, ch: string) => space + ch.toUpperCase(),
  );
}

/** Số lần dùng mỗi ngày: "2" -> "2 lần/ngày"; chữ tự do giữ nguyên; trống -> null. */
export function formatFrequency(frequency?: string | null): string | null {
  const value = normalizePdfInlineText(frequency);
  if (!value) return null;
  return /^\d+$/.test(value) ? `${value} lần/ngày` : `Số lần: ${value}`;
}

export function formatDosageWithUnit(dosage?: string | null, unit?: string | null): string {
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

export function formatDoctorSignature(fullName?: string | null): string {
  const normalized = normalizePdfInlineText(fullName, '-');
  return /^bs\.?\s+/i.test(normalized) ? normalized : `BS. ${normalized}`;
}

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
  // Địa chỉ thuộc về phòng khám: đặt ngay dưới tên phòng khám, rồi mới tới tiêu đề phiếu.
  const branchAddress = normalizePdfInlineText(branch?.address);
  if (branchAddress) {
    doc.font(PDF_FONT_REGULAR).fontSize(9).fillColor('gray').text(branchAddress, {
      align: 'center',
    });
  }
  doc.fillColor('black');
  doc.moveDown(0.6);
  doc.font(PDF_FONT_BOLD).fontSize(12).text('PHIẾU KHÁM BỆNH & ĐƠN THUỐC', { align: 'center' });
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

  const diagnoses = examination.medicalRecord?.diagnoses ?? [];
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Chẩn đoán', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (diagnoses.length > 0) {
    diagnoses.forEach((diagnosis, index) => {
      const primary = diagnosis.isPrimary ? ' [Chẩn đoán chính]' : '';
      const severityLabel = DIAGNOSIS_SEVERITY_LABELS[diagnosis.severity] ?? diagnosis.severity;
      let line = `${index + 1}. ${capitalizeFirst(normalizePdfText(diagnosis.diagnosisText, '-'))} - Mức độ: ${severityLabel}${primary}`;
      const diagnosisNotes = normalizePdfText(diagnosis.notes);
      if (diagnosisNotes) {
        line += `, Ghi chú: ${diagnosisNotes}`;
      }
      doc.text(line);
    });
  } else {
    doc.text(capitalizeFirst(normalizePdfText(examination.diagnosisText, '-')));
    if (examination.diseaseGroups?.length) {
      doc.text(
        `Nhóm bệnh: ${examination.diseaseGroups.map((group) => normalizePdfInlineText(group)).join(', ')}`,
      );
    }
  }
  doc.moveDown();

  const treatments = examination.medicalRecord?.treatments ?? [];
  if (treatments.length > 0) {
    doc.font(PDF_FONT_BOLD).fontSize(13).text('Phác đồ điều trị', { underline: true });
    doc.font(PDF_FONT_REGULAR).fontSize(11);
    treatments.forEach((treatment, index) => {
      const period = treatment.endDate
        ? `${formatDateOnlyVN(treatment.startDate)} → ${formatDateOnlyVN(treatment.endDate)}`
        : `${formatDateOnlyVN(treatment.startDate)} → đang điều trị`;
      let line = `${index + 1}. ${normalizePdfText(treatment.method, '-')} (${period})`;
      const instruction = normalizePdfText(treatment.instruction);
      if (instruction) {
        line += ` - Hướng dẫn: ${instruction}`;
      }
      doc.text(line);
    });
    doc.moveDown();
  }

  const doctorNotes = normalizePdfText(examination.notes);
  if (doctorNotes) {
    doc.font(PDF_FONT_BOLD).fontSize(13).text('Ghi chú của bác sĩ', { underline: true });
    doc.font(PDF_FONT_REGULAR).fontSize(11).text(doctorNotes);
    doc.moveDown();
  }

  const prescriptionItems = (examination.medicalRecord?.prescriptions ?? [])
    .filter((prescription) => prescription.status !== PrescriptionStatus.CANCELLED)
    .flatMap((prescription) => prescription.items ?? []);
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Đơn thuốc', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (prescriptionItems.length === 0) {
    doc.text('Không có');
  } else {
    prescriptionItems.forEach((item, index) => {
      const name = normalizePdfInlineText(item.medication?.item?.itemName, 'Thuốc');
      const dosage = formatDosageWithUnit(item.dosage, item.medication?.unit);
      const frequency = formatFrequency(item.frequency);
      const unit = normalizePdfInlineText(item.medication?.unit);
      const quantity =
        typeof item.quantity === 'number' && item.quantity > 0
          ? `SL: ${item.quantity}${unit ? ` ${unit}` : ''}, `
          : '';
      let line =
        `${index + 1}. ${name} - ${quantity}` +
        `Liều/lần: ${dosage}` +
        (frequency ? `, ${frequency}` : '') +
        `, Thời gian: ${item.durationDays} ngày`;
      const instructions = normalizePdfText(item.instructions);
      if (instructions) {
        line += `, Cách dùng: ${instructions}`;
      }
      doc.text(line);
    });
  }
  doc.moveDown();

  const labTestOrders = examination.medicalRecord?.labTestOrders ?? [];
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Xét nghiệm', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (labTestOrders.length === 0) {
    doc.text('Không có');
  } else {
    labTestOrders.forEach((test, index) => {
      const statusLabel = LAB_TEST_STATUS_LABELS[test.status] ?? test.status;
      let line = `${index + 1}. ${normalizePdfInlineText(test.testName, '-')} - Trạng thái: ${statusLabel}`;
      const structuredResults = (test.results ?? [])
        .map((result) => {
          const unit = normalizePdfInlineText(result.unit);
          return `${normalizePdfInlineText(result.parameter)}: ${result.value}${unit ? ` ${unit}` : ''}`;
        })
        .join('; ');
      const rawResultText = normalizePdfText(test.resultText);
      const compactResultText = rawResultText.replace(/\s+/g, '');
      const meaningfulResultText =
        rawResultText && compactResultText !== '{}' && compactResultText !== '[]'
          ? rawResultText
          : '';
      const combinedResult = [structuredResults, meaningfulResultText].filter(Boolean).join(' — ');
      if (combinedResult) {
        line += `, Kết quả: ${combinedResult}`;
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
