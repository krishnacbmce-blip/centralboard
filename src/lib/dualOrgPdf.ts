import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  CentreRecord,
  CertificateRecord,
  InspectionMediaAsset,
  InspectionSubmission,
  OrganizationConfig,
} from '../types/dualOrg';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [r, g, b];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [11, 31, 58];
}

async function fetchImageAsDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:image/')) return url;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 4000);
    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 120;
        canvas.height = img.naturalHeight || 120;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export async function generateDualOrgVerificationPdf(params: {
  org: OrganizationConfig;
  centre: CentreRecord | null;
  inspection: InspectionSubmission;
  media: InspectionMediaAsset[];
  copyMode: 'director_copy' | 'admin_copy';
}): Promise<{ blob: Blob; url: string; fileName: string }> {
  const { org, centre, inspection, media, copyMode } = params;
  const r = inspection.reportData;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;

  const primaryRgb = hexToRgb(org.config.pdfTheme.primaryHex || org.config.primaryColor);
  const accentRgb = hexToRgb(org.config.pdfTheme.accentHex || org.config.accentColor);
  const slateText: [number, number, number] = [30, 41, 59];
  const mutedText: [number, number, number] = [100, 116, 139];

  const logoDataUrl = await fetchImageAsDataUrl(org.logoUrl);

  let y = 12;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 18) {
      doc.addPage();
      y = 14;
    }
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(12);
    doc.setFillColor(primaryRgb[0], primaryRgb[1], primaryRgb[2]);
    doc.rect(margin, y, pageWidth - margin * 2, 7, 'F');
    doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
    doc.rect(margin, y, 2.5, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(255, 255, 255);
    doc.text(title.toUpperCase(), margin + 5, y + 4.8);
    y += 9;
  };

  // --- Top Official Org Header ---
  doc.setFillColor(primaryRgb[0], primaryRgb[1], primaryRgb[2]);
  doc.rect(0, 0, pageWidth, 34, 'F');
  doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
  doc.rect(0, 34, pageWidth, 1.4, 'F');

  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, 5, 22, 22, 2, 2, 'F');
    try {
      doc.addImage(logoDataUrl, 'PNG', margin + 1.5, 6.5, 19, 19);
    } catch {
      // Fallback initials
    }
  } else {
    doc.setDrawColor(accentRgb[0], accentRgb[1], accentRgb[2]);
    doc.roundedRect(margin, 5, 22, 22, 2, 2, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(255, 255, 255);
    doc.text(org.shortName, margin + 11, 17, { align: 'center' });
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(255, 255, 255);
  doc.text(org.fullName, margin + 26, 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(226, 232, 240);
  doc.text(org.config.pdfTheme.headerTitle, margin + 26, 17.5);
  doc.text(
    `Website: ${org.website}  |  Copy Mode: ${
      copyMode === 'director_copy' ? 'DIRECTOR SUBMISSION COPY' : 'ADMIN VERIFICATION COPY'
    }`,
    margin + 26,
    23
  );
  doc.text(
    `Inspection ID: ${inspection.inspectionId}  |  Centre Code: ${inspection.centreCode}  |  Overall Score: ${inspection.overallScore}%`,
    margin + 26,
    28.5
  );

  y = 41;

  // --- 1. Inspection Metadata & Workflow Summary ---
  drawSectionHeading('1. Inspection & Workflow Overview');
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.2, cellPadding: 2.2, textColor: slateText },
    body: [
      ['Organization', `${org.fullName} (${org.shortName})`, 'Inspection ID', inspection.inspectionId],
      ['Centre Name', inspection.centreName, 'Centre Code', inspection.centreCode],
      ['Workflow Status', inspection.status.toUpperCase(), 'Overall Score', `${inspection.overallScore}%`],
      ['Form Version', `v${inspection.formVersion}`, 'T&C Accepted', `${r.termsAcceptedVersion || 'Pending'} (${r.termsAcceptedAt ? new Date(r.termsAcceptedAt).toLocaleString() : '-'})`],
      ['Submitted At', inspection.submittedAt ? new Date(inspection.submittedAt).toLocaleString() : 'Draft / In Progress', 'Updated At', new Date(inspection.updatedAt).toLocaleString()],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 32 },
      1: { cellWidth: 61 },
      2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 32 },
      3: { cellWidth: 61 },
    },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  // --- 2. Centre Registration & GPS Geofence Summary ---
  drawSectionHeading('2. Centre Details & GPS Verification');
  const approvedGps = centre?.data.approvedGps;
  const gpsCheck = r.gpsLockCheck;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.2, cellPadding: 2.2, textColor: slateText },
    body: [
      [
        'Registration No',
        centre?.data.registrationNumber || 'N/A',
        'Temp Reg No',
        centre?.tempRegNumber || 'N/A',
      ],
      [
        'Affiliation Plan',
        centre?.data.affiliationPlan || 'N/A',
        'Centre Status',
        centre?.centreStatus || 'N/A',
      ],
      [
        'Address',
        centre?.data.registeredAddress || r.directorProfile.residentialAddress || 'N/A',
        'District / State',
        `${centre?.data.district || ''}, ${centre?.data.state || ''} - ${centre?.data.pinCode || ''}`,
      ],
      [
        'Approved GPS Origin',
        approvedGps ? `${approvedGps.lat}, ${approvedGps.lng} (Acc ${approvedGps.accuracy}m)` : 'Pending Admin GPS Approval',
        'Live Inspection GPS',
        gpsCheck
          ? `${gpsCheck.lat}, ${gpsCheck.lng} | Dist: ${gpsCheck.distanceMeters}m (${gpsCheck.withinRadius ? 'WITHIN RADIUS' : 'OUT OF LOCATION'})`
          : 'Not Captured',
      ],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 34 },
      1: { cellWidth: 59 },
      2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 34 },
      3: { cellWidth: 59 },
    },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  // --- 3. Director Profile (Masked Identity References Only - Strictly No Confidential Docs) ---
  drawSectionHeading('3. Centre Director Profile (Sensitive Identity Protected)');
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.2, cellPadding: 2.2, textColor: slateText },
    body: [
      ['Director Name', r.directorProfile.fullName, 'Email ID', r.directorProfile.email],
      ['Mobile / WhatsApp', `${r.directorProfile.mobile} / ${r.directorProfile.whatsapp}`, 'Qualification', r.directorProfile.qualification || 'N/A'],
      ['Experience', r.directorProfile.experience || 'N/A', 'Date of Birth', r.directorProfile.dateOfBirth || 'N/A'],
      ['Aadhaar (Masked)', r.directorProfile.aadhaarMasked || 'Confidential / Masked', 'Voter ID (Masked)', r.directorProfile.voterIdMasked || 'Confidential / Masked'],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 34 },
      1: { cellWidth: 59 },
      2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 34 },
      3: { cellWidth: 59 },
    },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 2;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(mutedText[0], mutedText[1], mutedText[2]);
  doc.text(
    'Privacy Notice: Raw identity card images and full Aadhaar/Voter ID numbers are stored separately in private encrypted verification records and intentionally excluded from this general PDF.',
    margin,
    y + 3,
    { maxWidth: pageWidth - margin * 2 }
  );
  y += 9;

  // --- 4. Centre Infrastructure & Equipment ---
  drawSectionHeading('4. Infrastructure & Equipment Inventory');
  const infra = r.infrastructureBaseline;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8.2, cellPadding: 2.1, textColor: slateText },
    body: [
      ['Total Computers', infra.numberOfMachines || '0', 'Working / Non-Working', `${infra.workingComputers || '0'} / ${infra.nonWorkingComputers || '0'}`],
      ['Total Rooms / Reception', `${infra.numberOfRooms || '0'} / ${infra.receptionRooms || '0'}`, 'Seating Capacity', infra.studentSeatingCapacity || '0'],
      ['CCTV / Power Backup', `${infra.cctvAvailable || '-'} / ${infra.powerBackupAvailable || '-'}`, 'Broadband / Projector / TV', `${infra.broadbandAvailable || '-'} / ${infra.projector || '-'} / ${infra.bigScreenTv || '-'}`],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 38 },
      1: { cellWidth: 55 },
      2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 38 },
      3: { cellWidth: 55 },
    },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;

  const eqRows = Object.values(r.equipmentResponses || {}).map((eq) => {
    const details = Object.entries(eq.subValues || {})
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    return [eq.label, eq.value || 'Not Set', details || '-', eq.remarks || '-'];
  });
  if (eqRows.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: primaryRgb, textColor: [255, 255, 255], fontSize: 8 },
      styles: { fontSize: 8, cellPadding: 2 },
      head: [['Equipment Item', 'Available', 'Specifications', 'Remarks / Reason']],
      body: eqRows,
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  // --- 5. Labs & Courses Verification ---
  drawSectionHeading('5. Vocational & Computer Labs Configuration');
  const labRows = Object.values(r.labResponses || {}).map((lab) => [
    lab.labName,
    lab.associatedCourse,
    lab.available ? 'YES' : 'NO',
    lab.available
      ? `Qty: ${lab.equipmentQuantity || '0'} (W: ${lab.workingEquipment || '0'}) | Seats: ${lab.seatingCapacity || '0'}`
      : lab.unavailableReason || 'Not Available',
    lab.available ? lab.labCondition || '-' : '-',
  ]);
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'striped',
    headStyles: { fillColor: primaryRgb, textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 7.8, cellPadding: 2 },
    head: [['Lab Name', 'Course', 'Available', 'Capacity / Reason', 'Condition']],
    body: labRows.length > 0 ? labRows : [['No labs configured', '-', '-', '-', '-']],
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  // --- 6. Faculty & Registration Payment Summary ---
  drawSectionHeading('6. Faculty Roster & Official Payment Reference');
  const facRows = (r.facultyList || []).map((f) => [
    String(f.serialNo),
    f.employeeName || '-',
    f.qualification || '-',
    f.emailId || '-',
    f.loginIdRequired ? 'Yes' : 'No',
  ]);
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'striped',
    headStyles: { fillColor: primaryRgb, textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8, cellPadding: 2 },
    head: [['S.No', 'Employee Name', 'Qualification', 'Email ID', 'Login ID Req']],
    body: facRows.length > 0 ? facRows : [['1', 'No faculty added', '-', '-', '-']],
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;

  const pay = centre?.data.paymentDetails;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2 },
    body: [
      ['Registered Plan', pay?.registeredPlan || '-', 'Plan Amount', pay?.planAmount ? `Rs. ${pay.planAmount}` : '-'],
      ['Payment Date / Method', `${pay?.paymentDate || '-'} (${pay?.paymentMethod || '-'})`, 'Transaction Ref', pay?.transactionRef || '-'],
      ['Academic Strength', `Reg: ${r.academicInfo.totalRegisteredStudents || '0'} | Act: ${r.academicInfo.totalActiveStudents || '0'}`, 'Financials (Monthly)', `Income Rs.${r.financialInfo.monthlyIncomeInr || '0'} | Exp Rs.${r.financialInfo.monthlyExpensesInr || '0'}`],
      ['Payment Correction Req', r.financialInfo.paymentCorrectionRequested ? `YES: ${r.financialInfo.paymentCorrectionNote}` : 'None', 'Pending Fees', `Rs. ${r.financialInfo.pendingFeesInr || '0'}`],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 36 },
      1: { cellWidth: 57 },
      2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 36 },
      3: { cellWidth: 57 },
    },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  // --- 7. Self Inspection Sections A-N ---
  drawSectionHeading('7. Self Inspection Sections (A - N) & Observations');
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'striped',
    headStyles: { fillColor: primaryRgb, textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8, cellPadding: 2 },
    head: [['Code', 'Inspection Area', 'Rating', 'Remarks']],
    body: r.sectionRatings.map((s) => [s.code, s.title, s.rating || 'Not Rated', s.remarks || '-']),
    columnStyles: { 0: { cellWidth: 14, fontStyle: 'bold' }, 1: { cellWidth: 56 }, 2: { cellWidth: 28 } },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;

  const dev = r.developmentPlan;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2.2 },
    body: [
      ['Positive Observations', dev.positiveObservations || '-'],
      ['Major Problems Identified', dev.majorProblems || '-'],
      ['Development Suggestions', dev.developmentSuggestions || '-'],
      ['Current Challenges & Support Needed', `${dev.currentChallenges || '-'} | Support: ${dev.supportRequired || '-'}`],
      ['Immediate Action', dev.immediateAction || '-'],
      ['30 / 60 / 90-Day Targets', `30D: ${dev.target30Days || '-'} | 60D: ${dev.target60Days || '-'} | 90D: ${dev.target90Days || '-'}`],
    ],
    columnStyles: { 0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 48 } },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  // --- 8. Custom Dynamic Form Fields ---
  const customFields = org.config.customFormFields.filter((f) => f.visible);
  if (customFields.length > 0) {
    drawSectionHeading('8. Additional Organization Assessment Fields');
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: primaryRgb, textColor: [255, 255, 255], fontSize: 8 },
      styles: { fontSize: 8, cellPadding: 2 },
      head: [['Section', 'Field Label', 'Submitted Value']],
      body: customFields.map((f) => [
        f.section,
        f.label,
        r.customFieldValues[f.key] || '-',
      ]),
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
  }

  // --- 9. Live Camera Photo Gallery (STRICTLY exclude kind === 'identity_doc' and isSensitive) ---
  const publicPhotos = media.filter((m) => m.kind === 'photo' && !m.isSensitive);
  if (publicPhotos.length > 0) {
    drawSectionHeading('9. Live Geo-Tagged Inspection Photo Evidence');
    const cardW = (pageWidth - margin * 2 - 6) / 2;
    const imgH = 44;
    for (let i = 0; i < publicPhotos.length; i += 2) {
      ensureSpace(imgH + 18);
      for (let j = 0; j < 2; j++) {
        const photo = publicPhotos[i + j];
        if (!photo) continue;
        const x = margin + j * (cardW + 6);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(x, y, cardW, imgH + 14, 1.5, 1.5, 'S');
        try {
          doc.addImage(photo.dataUrl, 'JPEG', x + 2, y + 2, cardW - 4, imgH - 2);
        } catch {
          // ignore corrupted image render
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(primaryRgb[0], primaryRgb[1], primaryRgb[2]);
        doc.text(photo.metadata.label.slice(0, 44), x + 2.5, y + imgH + 4.2);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(mutedText[0], mutedText[1], mutedText[2]);
        const gpsStr =
          photo.metadata.lat !== undefined
            ? `GPS: ${photo.metadata.lat}, ${photo.metadata.lng} (${photo.metadata.distanceMeters ?? 0}m)`
            : 'GPS logged';
        doc.text(
          `${new Date(photo.metadata.captureTimestamp).toLocaleString()} | ${gpsStr}`,
          x + 2.5,
          y + imgH + 9.2
        );
      }
      y += imgH + 18;
    }
  }

  // --- 10. Digital Signatures & Approval Chain ---
  drawSectionHeading('10. Director Digital Signatures & Two-Stage Official Verification');
  const sigAssets = media.filter((m) => m.kind === 'signature');
  const sigOrder = [
    { key: 'full_signature', label: 'Full Director Signature' },
    { key: 'short_signature_1', label: 'Short Signature 1' },
    { key: 'short_signature_2', label: 'Short Signature 2' },
    { key: 'final_declaration_signature', label: 'Final Declaration Signature' },
  ];
  ensureSpace(44);
  const sigW = (pageWidth - margin * 2 - 9) / 4;
  sigOrder.forEach((slot, idx) => {
    const asset = sigAssets.find((a) => a.categoryKey === slot.key);
    const x = margin + idx * (sigW + 3);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, sigW, 28, 1.5, 1.5, 'S');
    if (asset?.dataUrl) {
      try {
        doc.addImage(asset.dataUrl, 'PNG', x + 2, y + 2, sigW - 4, 17);
      } catch {
        // ignore
      }
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(slateText[0], slateText[1], slateText[2]);
    doc.text(slot.label, x + sigW / 2, y + 23.5, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    doc.setTextColor(mutedText[0], mutedText[1], mutedText[2]);
    doc.text(r.signatures.signedByName || 'Director', x + sigW / 2, y + 26.8, { align: 'center' });
  });
  y += 33;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    styles: { fontSize: 8, cellPadding: 2.2 },
    body: [
      [
        'Stage 1: Org Admin Review',
        `${r.adminReview.recommendation} | By: ${r.adminReview.reviewedBy || 'Pending'} | Remarks: ${r.adminReview.internalRemarks || r.adminReview.clarificationMessage || '-'}`,
      ],
      [
        'Stage 2: Super Admin Final Decision',
        `${r.superAdminDecision.decision} | By: ${r.superAdminDecision.decidedBy || 'Pending'} | Remarks: ${r.superAdminDecision.remarks || '-'}`,
      ],
    ],
    columnStyles: { 0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: 52 } },
  });

  // --- Footer & Page Numbers on Every Page ---
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 11, pageWidth - margin, pageHeight - 11);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(mutedText[0], mutedText[1], mutedText[2]);
    doc.text(org.config.pdfTheme.footerConfidentialNote, margin, pageHeight - 6.5);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 6.5, {
      align: 'right',
    });
  }

  const blob = doc.output('blob');
  const url = URL.createObjectURL(blob);
  const fileName = `${org.shortName}_${inspection.centreCode}_${inspection.inspectionId}_${
    copyMode === 'director_copy' ? 'DirectorCopy' : 'AdminCopy'
  }.pdf`;
  return { blob, url, fileName };
}

export async function generateOfficialCertificatePdf(params: {
  org: OrganizationConfig;
  certificate: CertificateRecord;
}): Promise<{ blob: Blob; url: string; fileName: string }> {
  const { org, certificate } = params;

  // If Super Admin uploaded a PDF file directly, return that directly
  if (certificate.uploadedFileDataUrl && certificate.uploadedFileDataUrl.startsWith('data:application/pdf')) {
    const res = await fetch(certificate.uploadedFileDataUrl);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    return {
      blob,
      url,
      fileName: certificate.uploadedFileName || `${org.shortName}_Certificate_${certificate.certificateNumber}.pdf`,
    };
  }

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();

  // If Super Admin uploaded a JPG/PNG certificate scan, render it cleanly inside A4 landscape
  if (certificate.uploadedFileDataUrl && certificate.uploadedFileDataUrl.startsWith('data:image/')) {
    try {
      doc.addImage(certificate.uploadedFileDataUrl, 'JPEG', 6, 6, pw - 12, ph - 12);
      const blob = doc.output('blob');
      return {
        blob,
        url: URL.createObjectURL(blob),
        fileName: `${org.shortName}_Certificate_${certificate.certificateNumber}.pdf`,
      };
    } catch {
      // Fallback to template rendering below
    }
  }

  const primary = hexToRgb(org.config.certificateTheme.borderColorHex || org.config.primaryColor);
  const accent = hexToRgb(org.config.accentColor);
  const logoDataUrl = await fetchImageAsDataUrl(org.logoUrl);

  // Outer institutional frame
  doc.setDrawColor(primary[0], primary[1], primary[2]);
  doc.setLineWidth(2.4);
  doc.rect(10, 10, pw - 20, ph - 20);
  doc.setDrawColor(accent[0], accent[1], accent[2]);
  doc.setLineWidth(0.8);
  doc.rect(13.5, 13.5, pw - 27, ph - 27);

  if (logoDataUrl) {
    try {
      doc.addImage(logoDataUrl, 'PNG', pw / 2 - 13, 19, 26, 26);
    } catch {
      // ignore
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(primary[0], primary[1], primary[2]);
  doc.text(org.fullName, pw / 2, 53, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text(org.config.certificateTheme.titleText, pw / 2, 67, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(71, 85, 105);
  doc.text(org.config.certificateTheme.subtitleText, pw / 2, 76, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.setTextColor(30, 41, 59);
  doc.text('This is to officially certify that', pw / 2, 92, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(primary[0], primary[1], primary[2]);
  doc.text(certificate.centreName.toUpperCase(), pw / 2, 105, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Centre Code: ${certificate.centreCode}   |   Registration No: ${certificate.registrationNumber || 'N/A'}   |   Inspection Ref: ${certificate.inspectionId}`,
    pw / 2,
    116,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `has successfully completed the GPS-verified Self Inspection and Two-Stage Board Verification conducted by ${org.shortName}, and is hereby granted official approval under active board standards.`,
    pw / 2,
    129,
    { align: 'center', maxWidth: pw - 70 }
  );

  // Bottom details row
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(primary[0], primary[1], primary[2]);
  doc.text(`Certificate No: ${certificate.certificateNumber}`, 28, 162);
  doc.text(`Issue Date: ${certificate.issueDate}`, 28, 169);
  doc.text(`Valid Until: ${certificate.validUntil}`, 28, 176);

  // Seal badge
  doc.setDrawColor(accent[0], accent[1], accent[2]);
  doc.setLineWidth(1);
  doc.circle(pw / 2, 166, 15, 'S');
  doc.setFontSize(7.5);
  doc.text(org.config.certificateTheme.sealText, pw / 2, 167, { align: 'center', maxWidth: 26 });

  // Signatory
  doc.setDrawColor(100, 116, 139);
  doc.line(pw - 95, 164, pw - 26, 164);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(
    certificate.authorizedSignatory || org.config.certificateTheme.authorizedSignatoryName,
    pw - 60,
    170,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(org.config.certificateTheme.authorizedSignatoryTitle, pw - 60, 176, { align: 'center' });

  doc.setFontSize(8);
  doc.text(`${org.website}  |  Issued via CBMCE & CBVSD Verification System`, pw / 2, ph - 16, {
    align: 'center',
  });

  const blob = doc.output('blob');
  return {
    blob,
    url: URL.createObjectURL(blob),
    fileName: `${org.shortName}_Certificate_${certificate.certificateNumber}.pdf`,
  };
}
