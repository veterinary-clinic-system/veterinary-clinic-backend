import PDFDocument from 'pdfkit';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import {
  PDF_FONT_BOLD,
  PDF_FONT_REGULAR,
  normalizePdfInlineText,
  normalizePdfText,
  registerUnicodePdfFonts,
} from '@/shared/pdf/pdf-fonts';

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
    .text(normalizePdfInlineText(branch?.branchName, 'Veterinary Clinic'), { align: 'center' });
  doc
    .font(PDF_FONT_BOLD)
    .fontSize(10)
    .text('EXAMINATION RECORD & PRESCRIPTION', { align: 'center' });
  const branchAddress = normalizePdfInlineText(branch?.address);
  if (branchAddress) {
    doc.font(PDF_FONT_REGULAR).fontSize(9).fillColor('gray').text(branchAddress, {
      align: 'center',
    });
  }
  doc.fillColor('black');
  doc.moveDown(1.5);

  doc.font(PDF_FONT_REGULAR).fontSize(11);
  doc.text(`Pet: ${normalizePdfInlineText(pet?.name, '-')}`);
  doc.text(
    `Species: ${normalizePdfInlineText(pet?.breed?.species?.speciesName, '-')}    Breed: ${normalizePdfInlineText(pet?.breed?.breedName, '-')}`,
  );
  doc.text(
    `Owner: ${normalizePdfInlineText(owner?.fullName, '-')}    Phone: ${normalizePdfInlineText(owner?.phone, '-')}`,
  );
  doc.text(`Exam date: ${new Date(examination.examinedAt).toLocaleString('en-GB')}`);
  doc.moveDown();

  doc.font(PDF_FONT_BOLD).fontSize(13).text('Vital signs', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  doc.text(
    `Temperature: ${examination.temperatureCelsius ?? '-'} °C     Weight: ${examination.weightKg ?? '-'} kg`,
  );
  doc.text(
    `Heart rate: ${examination.heartRateBpm ?? '-'} bpm     Respiratory rate: ${examination.respiratoryRateBpm ?? '-'} bpm`,
  );
  doc.moveDown();

  const diagnoses = examination.medicalRecord?.diagnoses ?? [];
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Diagnosis', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (diagnoses.length > 0) {
    diagnoses.forEach((diagnosis, index) => {
      const primary = diagnosis.isPrimary ? ' [primary]' : '';
      let line = `${index + 1}. ${normalizePdfText(diagnosis.diagnosisText, '-')} - Severity: ${diagnosis.severity}${primary}`;
      const diagnosisNotes = normalizePdfText(diagnosis.notes);
      if (diagnosisNotes) {
        line += `, Notes: ${diagnosisNotes}`;
      }
      doc.text(line);
    });
  } else {
    doc.text(normalizePdfText(examination.diagnosisText, '-'));
    if (examination.diseaseGroups?.length) {
      doc.text(
        `Disease group(s): ${examination.diseaseGroups.map((group) => normalizePdfInlineText(group)).join(', ')}`,
      );
    }
  }
  doc.moveDown();

  const treatments = examination.medicalRecord?.treatments ?? [];
  if (treatments.length > 0) {
    doc.font(PDF_FONT_BOLD).fontSize(13).text('Treatments', { underline: true });
    doc.font(PDF_FONT_REGULAR).fontSize(11);
    treatments.forEach((treatment, index) => {
      const period = treatment.endDate
        ? `${treatment.startDate} → ${treatment.endDate}`
        : `${treatment.startDate} → ongoing`;
      let line = `${index + 1}. ${normalizePdfText(treatment.method, '-')} (${period})`;
      const instruction = normalizePdfText(treatment.instruction);
      if (instruction) {
        line += ` - Instructions: ${instruction}`;
      }
      doc.text(line);
    });
    doc.moveDown();
  }

  const doctorNotes = normalizePdfText(examination.notes);
  if (doctorNotes) {
    doc.font(PDF_FONT_BOLD).fontSize(13).text('Doctor notes', { underline: true });
    doc.font(PDF_FONT_REGULAR).fontSize(11).text(doctorNotes);
    doc.moveDown();
  }

  const prescriptionItems = (examination.medicalRecord?.prescriptions ?? []).flatMap(
    (p) => p.items ?? [],
  );
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Prescribed medications', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (prescriptionItems.length === 0) {
    doc.text('None');
  } else {
    prescriptionItems.forEach((item, index) => {
      const name = normalizePdfInlineText(item.medication?.item?.itemName, 'Medication');
      const unitValue = normalizePdfInlineText(item.medication?.unit);
      const unit = unitValue ? ` ${unitValue}` : '';
      const dosage = normalizePdfInlineText(item.dosage, '-');
      let line = `${index + 1}. ${name} - Dosage: ${dosage}${unit}, Duration: ${item.durationDays} day(s)`;
      const instructions = normalizePdfText(item.instructions);
      if (instructions) {
        line += `, Instructions: ${instructions}`;
      }
      doc.text(line);
    });
  }
  doc.moveDown();

  const labTestOrders = examination.medicalRecord?.labTestOrders ?? [];
  doc.font(PDF_FONT_BOLD).fontSize(13).text('Lab tests', { underline: true });
  doc.font(PDF_FONT_REGULAR).fontSize(11);
  if (labTestOrders.length === 0) {
    doc.text('None');
  } else {
    labTestOrders.forEach((test, index) => {
      let line = `${index + 1}. ${normalizePdfInlineText(test.testName, '-')} - Status: ${test.status}`;
      const resultText = normalizePdfText(test.resultText);
      if (resultText) {
        line += `, Result: ${resultText}`;
      }
      doc.text(line);
    });
  }

  doc.moveDown(3);
  doc.font(PDF_FONT_REGULAR).fontSize(11).text('_______________________________', {
    align: 'right',
  });
  doc.font(PDF_FONT_BOLD).text(`Dr. ${normalizePdfInlineText(doctor?.fullName, '-')}`, {
    align: 'right',
  });
}
