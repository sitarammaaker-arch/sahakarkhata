import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { RowInput } from 'jspdf-autotable';
import QRCode from 'qrcode';
import { rpParticulars } from '@/lib/ledger/rpLabel';
import type { SocietySettings, AccountBalance, CashBookEntry, BankBookEntry, LedgerAccount, Member, MemberLedgerEntry, ReceiptsPaymentsData, Loan, Asset, AuditObjection, Employee, SalaryRecord, Voucher, HousingFlat, MaintenanceBill, LateFeeRule, StockVerification } from '@/types';
import { ACCOUNT_IDS } from '@/lib/storage';
import { getVoucherLines } from '@/lib/voucherUtils';
import { fmtDate, todayStr } from '@/lib/dateUtils';
import type { BillPaymentState } from '@/lib/billUtils';
import { INDIAN_STATES } from '@/lib/constants';
import { getStateAuditFormat } from '@/lib/stateAuditFormats';
import { statutoryLimits, scheduleLimitsLine } from '@/lib/rules/statutoryLimits';
import { trackEvent } from '@/lib/analytics';
import { loanOutstanding } from '@/lib/memberSnapshot';
import { installDevanagariCells } from '@/lib/pdfDevanagari';
import { standardFileStem, scopeFor } from '@/lib/exportNaming';
import { makeReportId } from '@/lib/reportId';
import { getReportBranding } from '@/lib/reportBranding';
import { getReportSignatureRoles, selectSignatures } from '@/lib/reportSignatures';
import { describeLateFeeRule, isActiveRule } from '@/lib/lateFee';
import { getPdfLang } from '@/lib/pdfLang';
import { auditorCertificateHi, interimNoticeHi } from '@/lib/pdfHindiLabels';
import { emitReportGenerated } from '@/lib/reportAudit';
import { fitLine } from '@/lib/pdfFit';
import { reportStatus, STATUS_REPORT_CODES } from '@/lib/reports/reportStatus';
import { reclassifyIncomeExpenditure, splitNegativeLines } from '@/lib/reports/negativeLines';
import { groupWithSubtotals, type GroupableLine } from '@/lib/reports/groupSubtotals';
import { buildBalanceSheetLayout, visibleRows, pyResult, type BsSide } from '@/lib/reports/balanceSheetLayout';
import type { GroupSchedule } from '@/lib/reports/groupSchedule';
import { memberStatusLabel } from '@/lib/memberLifecycle';
import { reasonLabel, type ShortageRegister } from '@/lib/godownShortage';
import { countTotals } from '@/lib/stockVerification';
import type { ChequeRow } from '@/lib/chequeRegister';
import { appealLastDate, applicationReceivedOn, isHaryana } from '@/lib/members/admission';
import type { BlankPdfSpec } from '@/content/downloads';
import { invoiceView, stateLabel, type SubscriptionInvoice } from '@/lib/billing/invoiceView';

// Hindi DATA (names, narrations) in any PDF table is drawn by the browser — labels stay English.
installDevanagariCells();


// G1 FIX: Use Rs. prefix — Helvetica font lacks the ₹ glyph, causing garbled output
const fmt = (amount: number): string =>
  'Rs. ' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number.isFinite(amount) ? amount : 0);   // D-04: never print "Rs. NaN"

const preparedOn = (): string => {
  const d = new Date();
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

/** PDF labels are English (helvetica). Hindi DATA in tables is drawn via lib/pdfDevanagari. */
function setupFont(_doc: jsPDF): string {
  return 'helvetica';
}

// R2: a report's ID is a fingerprint of its own drawn content, computed when the footer is stamped
// (addPageNumbers) — see lib/reportId.ts. addHeader only records which report this document is.
const docIdentity = new WeakMap<object, { code: string; title: string; society: SocietySettings }>();

/**
 * For documents that keep their OWN heading (a statutory form such as Form 1) but still need a
 * verifiable Report ID in the footer: record the identity, then call addPageNumbers as usual.
 */
export function registerReportIdentity(doc: jsPDF, code: string, society: SocietySettings, title: string = code): void {
  docIdentity.set(doc, { code, title, society });
}

// G12: Look up full state name from code
function getStateName(code: string): string {
  const state = INDIAN_STATES.find(s => s.value === code);
  return state ? state.label : code;
}

// G10: Standardized PDF file naming
// R13: the SAME scheme as every Excel/CSV (lib/exportNaming.ts) — <Type>_<Society>_<Scope>_<yyyymmdd-hhmm>.pdf
export function pdfFileName(reportType: string, society: SocietySettings, fromDate?: string, toDate?: string, scope?: string): string {
  return standardFileStem({
    base: reportType,
    society,
    now: new Date(),
    scope: scope ?? scopeFor({ fromDate, toDate, financialYear: society.financialYear }),
  }) + '.pdf';
}

// G9: Empty data message
export function addNoDataMessage(doc: jsPDF, font: string, y: number): void {
  const pageW = doc.internal.pageSize.width;
  doc.setFontSize(11);
  doc.setFont(font, 'italic');
  doc.setTextColor(150);
  doc.text('No Data Available', pageW / 2, y + 20, { align: 'center' });
  doc.setFontSize(8);
  doc.text('This report has no transactions for the selected period.', pageW / 2, y + 28, { align: 'center' });
  doc.setTextColor(0);
  doc.setFont(font, 'normal');
}

/**
 * Right-align amount columns in head, body AND foot.
 * jspdf-autotable's columnStyles only applies to body by default.
 * This callback forces halign:'right' on specified column indices across all sections.
 */
export function rightAlignAmountColumns(...colIndices: number[]) {
  return (data: any) => {
    if (colIndices.includes(data.column.index)) {
      data.cell.styles.halign = 'right';
    }
  };
}

/** G7 FIX: Add page numbers + confidentiality footer to every page. Call AFTER all content is added. */
export function addPageNumbers(doc: jsPDF, font: string, societyName?: string): void {
  const total = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.width;
  const pageH = doc.internal.pageSize.height;
  // R2: fingerprint the content drawn so far (before any footer is stamped) → a verifiable Report ID.
  const identity = docIdentity.get(doc);
  const reportId = identity
    ? makeReportId({
        code: identity.code,
        society: identity.society,
        date: new Date(),
        content: ((doc as unknown as { internal: { pages: unknown[] } }).internal.pages || []).map(pg => (Array.isArray(pg) ? pg.join('|') : '')).join('#'),
      })
    : '';
  if (reportId && identity) emitReportGenerated({ reportId, code: identity.code, title: identity.title, pages: total });
  const { showBrandFooter } = getReportBranding();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    // Thin separator line above footer
    doc.setDrawColor(200);
    doc.setLineWidth(0.2);
    doc.line(15, pageH - 14, pageW - 15, pageH - 14);
    // Footer line 1: Confidentiality (centered)
    if (societyName) {
      doc.setFontSize(6);
      doc.setFont(font, 'normal');
      doc.setTextColor(160);
      doc.text(`Confidential \u2014 For authorized use of ${societyName} only`, pageW / 2, pageH - 10, { align: 'center' });
    }
    // Footer line 2: brand (left, trial/legacy plans only — R9) | Report ID (centre) | Page X of Y (right)
    doc.setFontSize(7);
    doc.setTextColor(120);
    if (showBrandFooter) {
      // Soft viral footer: brand + value prop, as a clickable link on exported reports of trial/legacy societies.
      doc.textWithLink('Generated free with SahakarLekha · sahakarlekha.com', 15, pageH - 6, { url: 'https://sahakarlekha.com' });
    }
    if (reportId) doc.text(`Report ID: ${reportId}`, pageW / 2 + (showBrandFooter ? 22 : 0), pageH - 6, { align: 'center' });
    doc.text(`Page ${i} of ${total}`, pageW - 15, pageH - 6, { align: 'right' });
    doc.setTextColor(0);
  }
}

/**
 * Get signatory names from society settings. Falls back to empty strings if not configured.
 */
export function getSignatoryNames(society: SocietySettings): { accountant: string; secretary: string; president: string } {
  const sig = society.signatories || {};
  return {
    accountant: sig.accountant?.name || '',
    secretary: sig.secretary?.name || '',
    president: sig.president?.name || '',
  };
}

/**
 * Add a 3-column signature block with optional signatory names above designation labels.
 * labels: e.g. ['Accountant', 'Secretary', 'President']
 * names: optional array of actual person names to print above the designation
 * Returns the Y position used.
 */
export function addSignatureBlock(doc: jsPDF, font: string, labels: string[], startY: number, note?: string, names?: string[]): number {
  const chosen = selectSignatures(labels, names, getReportSignatureRoles());
  // No lines: the "Certified that…" note goes too (nobody is certifying), and no page is added for an empty block.
  if (chosen.labels.length === 0) return startY;
  return addDocumentSignatureBlock(doc, font, chosen.labels, startY, note, chosen.names);
}

/**
 * The same block for a document that is signed to be valid (notice, bill, receipt, letter, certificate, blank
 * form): always printed in full, whatever the society chose for its reports.
 */
export function addDocumentSignatureBlock(doc: jsPDF, font: string, labels: string[], startY: number, note?: string, names?: string[]): number {
  const pageW = doc.internal.pageSize.width;
  const pageH = doc.internal.pageSize.height;
  // If not enough space on current page, add new page
  if (startY + 35 > pageH - 20) {
    doc.addPage();
    startY = 20;
    // A page that holds only the signatures must say what it belongs to (it used to be an anonymous sheet).
    const ident = docIdentity.get(doc);
    if (ident) {
      doc.setFontSize(8);
      doc.setFont(font, 'bold');
      doc.setTextColor(90);
      doc.text(`${ident.title} \u2014 certificate & signatures (continued)`, 15, 16);
      doc.setTextColor(0);
      startY = 24;
    }
  }
  // Inset signatures with proper margins (40px from each edge)
  const marginIn = 40;
  const positions = labels.map((_, i) => marginIn + (i * (pageW - marginIn * 2) / (labels.length - 1 || 1)));
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  if (note) {
    doc.setFontSize(7.5);
    doc.setTextColor(80);
    doc.text(note, pageW / 2, startY, { align: 'center' });
    doc.setTextColor(0);
    startY += 6;
  }
  labels.forEach((lbl, i) => {
    const x = labels.length === 1 ? pageW / 2 : positions[i];
    const lblLines = lbl.split('\n').length;  // count lines in label (e.g., "Secretary\n(Seal)" = 2)
    const extraGap = (lblLines - 1) * 4;     // 4px per extra line
    doc.setDrawColor(80);
    doc.setLineWidth(0.3);
    doc.line(x - 25, startY + 8, x + 25, startY + 8);
    // Print actual name above designation (if configured)
    const name = names?.[i];
    if (name) {
      doc.setFontSize(8);
      doc.setFont(font, 'bold');
      doc.text(name, x, startY + 13, { align: 'center' });
      doc.setFont(font, 'normal');
      doc.setFontSize(7.5);
      doc.text(lbl, x, startY + 18, { align: 'center' });
      doc.setFontSize(7);
      doc.setTextColor(100);
      doc.text('Date: __________', x, startY + 24 + extraGap, { align: 'center' });
    } else {
      doc.setFontSize(7.5);
      doc.text(lbl, x, startY + 13, { align: 'center' });
      doc.setFontSize(7);
      doc.setTextColor(100);
      doc.text('Date: __________', x, startY + 19 + extraGap, { align: 'center' });
    }
    doc.setTextColor(0);
  });
  return startY + 26;
}

/**
 * Auditor's Certificate block — per Cooperative Societies Act requirements.
 * Printed at bottom of Balance Sheet / I&E Account.
 */
function addAuditorCertificate(doc: jsPDF, font: string, society: SocietySettings, reportName: string, startY: number): void {
  const pageW = doc.internal.pageSize.width;
  const pageH = doc.internal.pageSize.height;
  // Interim statement: NO auditor's certificate (it asserts a year-end "true and fair view"). A plain
  // unaudited notice is printed instead; the certificate appears only once the FY is audit-locked.
  const certStatus = reportStatus(society);
  if (!certStatus.final) {
    if (startY + 30 > pageH - 15) { doc.addPage(); startY = 15; }
    doc.setDrawColor(190, 90, 0);
    doc.setLineWidth(0.3);
    doc.line(15, startY, pageW - 15, startY);
    startY += 5;
    doc.setFontSize(8);
    doc.setFont(font, 'bold');
    doc.setTextColor(190, 90, 0);
    doc.text('UNAUDITED - INTERIM STATEMENT', pageW / 2, startY, { align: 'center' });
    startY += 5;
    doc.setFont(font, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(60);
    const fyEndDmy = certStatus.fyEnd ? certStatus.fyEnd.split('-').reverse().join('/') : '';
    const noticeEn = `This ${reportName} is drawn from the books as on the date of preparation for the Financial Year ${society.financialYear}` +
      (certStatus.fyEnd ? ` (ending ${certStatus.fyEnd.split('-').reverse().join('/')})` : '') +
      ". It has not been audited. The Auditor's Certificate will be issued only after the year-end audit.";
    const noticeLang = getPdfLang();
    if (noticeLang !== 'en') {
      // Hindi paragraph passed WHOLE with maxWidth: the browser canvas wraps it (jsPDF cannot measure Devanagari).
      const noticeHi = interimNoticeHi({ reportName, financialYear: society.financialYear, fyEndDdMmYyyy: fyEndDmy });
      doc.text(noticeHi, 15, startY, { maxWidth: pageW - 30 });
      startY += Math.ceil((noticeHi.length * 1.5) / (pageW - 30)) * 4 + 4;
    }
    if (noticeLang !== 'hi') {
      const noticeLines = doc.splitTextToSize(noticeEn, pageW - 30);
      doc.text(noticeLines, 15, startY);
      startY += noticeLines.length * 4 + 4;
    }
    doc.setTextColor(0);
    const noticeSig = getSignatoryNames(society);
    addSignatureBlock(doc, font, ['Secretary\n(Seal)', 'President\n(Seal)'], startY, undefined, [noticeSig.secretary, noticeSig.president]);
    return;
  }
  if (startY + 50 > pageH - 15) {
    doc.addPage();
    startY = 15;
  }
  doc.setDrawColor(41, 82, 163);
  doc.setLineWidth(0.3);
  doc.line(15, startY, pageW - 15, startY);
  startY += 5;

  doc.setFontSize(8);
  doc.setFont(font, 'bold');
  doc.text("AUDITOR'S CERTIFICATE", pageW / 2, startY, { align: 'center' });
  startY += 5;

  doc.setFont(font, 'normal');
  doc.setFontSize(7.5);
  // G13 FIX: Use state-specific act name instead of hardcoded Haryana
  const stateFormat = getStateAuditFormat(society.state || 'hr');
  const certText =
    `We have examined the ${reportName} of ${society.name} (Reg. No. ${society.registrationNo}) ` +
    `for the Financial Year ${society.financialYear} and certify that the same is drawn up in accordance ` +
    `with the provisions of the ${stateFormat.actName} and the rules made thereunder ` +
    `and presents a true and fair view of the state of affairs of the Society as at ${certStatus.fyEnd ? certStatus.fyEnd.split('-').reverse().join('/') : '31st March'}.`;
  const certLang = getPdfLang();
  if (certLang === 'en') {
    const lines = doc.splitTextToSize(certText, pageW - 30);
    doc.text(lines, 15, startY);
    startY += lines.length * 4 + 4;
  } else {
    // Hindi paragraph, passed WHOLE with maxWidth so the browser canvas wraps it (jsPDF cannot measure Devanagari).
    // EXTERNAL VALIDATION NEEDED: the wording is a presentation translation, not statutory text.
    const certHi = auditorCertificateHi({ societyName: society.name, registrationNo: society.registrationNo, reportName, financialYear: society.financialYear, actName: stateFormat.actName, asAtDdMmYyyy: certStatus.fyEnd ? certStatus.fyEnd.split('-').reverse().join('/') : undefined });
    const hiLines = Math.ceil((certHi.length * 1.5) / (pageW - 30));
    doc.text(certHi, 15, startY, { maxWidth: pageW - 30 });
    startY += hiLines * 4 + 4;
    if (certLang === 'bi') {
      const lines = doc.splitTextToSize(certText, pageW - 30);
      doc.setTextColor(90);
      doc.text(lines, 15, startY);
      doc.setTextColor(0);
      startY += lines.length * 4 + 4;
    }
  }

  const certSig = getSignatoryNames(society);
  addSignatureBlock(doc, font,
    ['Statutory Auditor\n(Name & Membership No.)', 'Secretary\n(Seal)', 'President\n(Seal)'],
    startY, undefined,
    ['', certSig.secretary, certSig.president]  // Auditor name left blank (filled manually)
  );
}

/** Enhanced addHeader — society info, GSTIN, Report ID, Generated By, state full name. */
export function addHeader(
  doc: jsPDF, title: string, society: SocietySettings, subtitle?: string,
  options?: { reportCode?: string; generatedBy?: string }
): { startY: number; font: string } {
  // GOS-20: every report PDF passes through addHeader — the one central place
  // to count downloads (report name only, never society data).
  trackEvent('pdf_download', { report: options?.reportCode || title });
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const cx = pageW / 2;
  const marginR = pageW - 15;

  // Society name
  doc.setFontSize(14);
  doc.setFont(font, 'bold');
  // R12: in Hindi / bilingual PDFs the society is named in Hindi when it has a Hindi name (drawn by the browser;
  // fitWidth makes the canvas shrink a long Hindi name to one line instead of overflowing the page).
  const pdfLang = getPdfLang();
  const nameHi = (society as { nameHi?: string }).nameHi?.trim();
  const headerName = pdfLang !== 'en' && nameHi ? (pdfLang === 'bi' ? `${nameHi} / ${society.name}` : nameHi) : society.name;
  doc.text(
    /[\u0900-\u097F]/.test(headerName) ? headerName : fitLine(doc, headerName, pageW - 30, 14, 9),
    cx, 15, { align: 'center', fitWidth: pageW - 30 } as Record<string, unknown>,
  );

  // Reg No + FY (center)
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  const regLine = `Reg. No: ${society.registrationNo} | FY: ${society.financialYear}`;
  doc.text(regLine, cx, 21, { align: 'center' });
  doc.setTextColor(0);

  // Address line — G12: use full state name
  const stateName = society.state ? getStateName(society.state) : '';
  const addrParts = [society.address, society.district, stateName].filter(Boolean);
  if (society.pinCode) addrParts.push(`PIN: ${society.pinCode}`);
  if (addrParts.length > 0) {
    doc.setFontSize(7.5);
    doc.setTextColor(60);
    doc.text(fitLine(doc, addrParts.join(', '), pageW - 30, 7.5, 6), cx, 26, { align: 'center' });
    doc.setTextColor(0);
  }

  // G2: GSTIN / PAN line
  const taxIds: string[] = [];
  if ((society as any).gstin) taxIds.push(`GSTIN: ${(society as any).gstin}`);
  if (society.entityPan) taxIds.push(`PAN: ${society.entityPan}`);
  if (society.tan) taxIds.push(`TAN: ${society.tan}`);
  if (taxIds.length > 0) {
    doc.setFontSize(7);
    doc.setTextColor(80);
    doc.text(taxIds.join('  |  '), cx, 30, { align: 'center' });
    doc.setTextColor(0);
  }
  const taxIdOffset = taxIds.length > 0 ? 4 : 0;

  // Report title
  doc.setFontSize(13);
  doc.setFont(font, 'bold');
  doc.text(title, cx, 33 + taxIdOffset, { align: 'center' });

  if (subtitle) {
    doc.setFontSize(8.5);
    doc.setFont(font, 'normal');
    doc.text(subtitle, cx, 39 + taxIdOffset, { align: 'center' });
  }

  // Prepared on (right) — same line, just above separator. The Report ID is stamped in the footer of EVERY page.
  const metaY = 39 + taxIdOffset;
  doc.setFontSize(6.5);
  doc.setTextColor(130);
  if (options?.reportCode) docIdentity.set(doc, { code: options.reportCode, title, society });
  doc.text(`Prepared on: ${preparedOn()}`, marginR, metaY, { align: 'right' });
  doc.setTextColor(0);
  // Interim vs final: a mid-year statement must never read like the audited year-end accounts.
  if (options?.reportCode && STATUS_REPORT_CODES.has(options.reportCode)) {
    const st = reportStatus(society);
    doc.setFontSize(7);
    doc.setFont(font, 'bold');
    if (st.final) doc.setTextColor(25, 120, 70); else doc.setTextColor(190, 90, 0);
    const stLang = getPdfLang();
    const stText = stLang === 'en' ? st.en : stLang === 'hi' ? st.hi : `${st.hi}  /  ${st.en}`;
    doc.text(stText, 15, metaY, stLang === 'en' ? undefined : ({ fitWidth: pageW - 90 } as Record<string, unknown>));
    doc.setFont(font, 'normal');
    doc.setTextColor(0);
  }

  doc.setDrawColor(41, 82, 163);
  doc.setLineWidth(0.5);
  const lineY = 42 + taxIdOffset;
  doc.line(15, lineY, marginR, lineY);
  return { startY: lineY + 4, font };
}

export function generateCashBookPDF(
  entries: CashBookEntry[],
  society: SocietySettings,
  openingBalance: number,
  language: 'hi' | 'en'
) {
  const doc = new jsPDF();
  const { startY, font } = addHeader(doc, 'Cash Book', society, `Financial Year: ${society.financialYear}`, { reportCode: 'CB' });

  // G9: Empty data guard
  if (entries.length === 0) {
    addNoDataMessage(doc, font, startY);
    addPageNumbers(doc, font, society?.name);
    doc.save(pdfFileName('CashBook', society));
    return;
  }

  const totalReceipts = entries.filter(e => e.type === 'receipt').reduce((s, e) => s + e.amount, 0);
  const totalPayments = entries.filter(e => e.type === 'payment').reduce((s, e) => s + e.amount, 0);
  const closingBalance = entries.length > 0 ? entries[entries.length - 1].runningBalance : openingBalance;

  const body = [
    ['', 'OB', 'Opening Balance', fmt(openingBalance), '', fmt(openingBalance)],
    ...entries.map(e => [
      fmtDate(e.date),
      e.voucherNo,
      e.particulars,
      e.type === 'receipt' ? fmt(e.amount) : '',
      e.type === 'payment' ? fmt(e.amount) : '',
      fmt(e.runningBalance),
    ]),
  ];

  autoTable(doc, {
    startY,
    head: [['Date', 'Voucher No.', 'Particulars', 'Receipt (Dr)', 'Payment (Cr)', 'Balance']],
    body,
    foot: [['', '', 'Total', fmt(totalReceipts), fmt(totalPayments), fmt(closingBalance)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 3: { halign: 'right', cellWidth: 28 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 28 } },
    didParseCell: rightAlignAmountColumns(3, 4, 5),
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('CashBook', society));
}

export function generateBankBookPDF(
  entries: BankBookEntry[],
  society: SocietySettings,
  openingBalance: number,
  language: 'hi' | 'en',
  bankName?: string,
  warning?: string,
) {
  const doc = new jsPDF();
  // The book is per bank account: the account must be named on the printout, or "0.00" looks like "no bank money".
  const { startY: headerY, font } = addHeader(doc, 'Bank Book', society, bankName ? `Account: ${bankName} | Financial Year: ${society.financialYear}` : `Financial Year: ${society.financialYear}`, { reportCode: 'BB' });
  let startY = headerY;
  if (warning) {
    doc.setFontSize(7.5);
    doc.setFont(font, 'bold');
    doc.setTextColor(190, 90, 0);
    const wl = doc.splitTextToSize(warning, doc.internal.pageSize.width - 30);
    doc.text(wl, 15, startY + 2);
    doc.setFont(font, 'normal');
    doc.setTextColor(0);
    startY += wl.length * 4 + 4;
  }

  const totalDeposits = entries.filter(e => e.type === 'deposit').reduce((s, e) => s + e.amount, 0);
  const totalWithdrawals = entries.filter(e => e.type === 'withdrawal').reduce((s, e) => s + e.amount, 0);
  const closingBalance = entries.length > 0 ? entries[entries.length - 1].runningBalance : openingBalance;

  const body = [
    ['', 'OB', 'Opening Balance', fmt(openingBalance), '', fmt(openingBalance)],
    ...entries.map(e => [
      fmtDate(e.date),
      e.voucherNo,
      e.particulars,
      e.type === 'deposit' ? fmt(e.amount) : '',
      e.type === 'withdrawal' ? fmt(e.amount) : '',
      fmt(e.runningBalance),
    ]),
  ];

  autoTable(doc, {
    startY,
    head: [['Date', 'Voucher No.', 'Particulars', 'Deposit', 'Withdrawal', 'Balance']],
    body,
    foot: [['', '', 'Total', fmt(totalDeposits), fmt(totalWithdrawals), fmt(closingBalance)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 3: { halign: 'right', cellWidth: 28 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 28 } },
    didParseCell: rightAlignAmountColumns(3, 4, 5),
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('BankBook', society));
}

export function generateTrialBalancePDF(balances: AccountBalance[], society: SocietySettings, asOnDate: string, language: 'hi' | 'en', allAccounts?: LedgerAccount[]) {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'Trial Balance', society, `As on: ${fmtDate(asOnDate)} | FY: ${society.financialYear}`, { reportCode: 'TB' });

  // G9: Empty data guard
  if (balances.length === 0) {
    addNoDataMessage(doc, font, startY);
    addPageNumbers(doc, font, society?.name);
    doc.save(pdfFileName('TrialBalance', society));
    return;
  }

  // ── NCDC Annexure-I two-section format ───────────────────────────────────
  // Section I = Liabilities & Income (credit-nature); Section II = Assets &
  // Expenditure (debit-nature). Columns: Opening | Debit (period) | Credit
  // (period) | Closing. Balanced when total Closing Dr = total Closing Cr.
  const isLiabInc = (b: AccountBalance) => !(b.account.type === 'asset' || b.account.type === 'expense');
  const closingDr = (b: AccountBalance) => Math.max(b.netBalance, 0);
  const closingCr = (b: AccountBalance) => Math.max(-b.netBalance, 0);

  const liabInc = balances.filter(isLiabInc);
  const assetExp = balances.filter(b => !isLiabInc(b));

  const grandClosingDr = balances.reduce((s, b) => s + closingDr(b), 0);
  const grandClosingCr = balances.reduce((s, b) => s + closingCr(b), 0);

  // HORIZONTAL (T-format, landscape): Liabilities & Income on the LEFT, Assets & Expenditure on the
  // RIGHT, zipped row-by-row into ONE table so the two halves paginate together (header repeats on every
  // page, totals print once). Amounts drop the "Rs." prefix (heading says Rs.) to fit four figures a side.
  const num = (n: number) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const openL = (b: AccountBalance) => b.openingDebit > 0 ? `${num(b.openingDebit)} Dr` : b.openingCredit > 0 ? `${num(b.openingCredit)} Cr` : '';
  const closeL = (b: AccountBalance) => b.netBalance > 0 ? `${num(b.netBalance)} Dr` : b.netBalance < 0 ? `${num(-b.netBalance)} Cr` : ((b.transactionDebit || 0) > 0 || (b.transactionCredit || 0) > 0 ? 'Nil (Dr = Cr)' : '');
  // Head / Sub-head subtotal rows (bold) over the flat list: opening / debit / credit / closing of every ledger beneath.
  // Presentation only — each ledger row is unchanged and the side Totals still sum the ledgers.
  const side = (net: number) => (net > 0.004 ? `${num(net)} Dr` : net < -0.004 ? `${num(-net)} Cr` : '');
  const chartRoots = (allAccounts ?? []).filter(a => !a.parentId).map(a => a.id);
  const sideGroups: { left: number[]; right: number[] } = { left: [], right: [] };
  const sideRows = (rows: AccountBalance[], groupIdx: number[]): string[][] => {
    const byId = new Map(rows.map(b => [b.account.id, b]));
    const lines = rows.map(b => ({
      name: b.account.name, amount: b.netBalance, parentId: b.account.parentId,
      vals: [b.openingDebit - b.openingCredit, b.transactionDebit || 0, b.transactionCredit || 0],
      id: b.account.id,
    }));
    const out: string[][] = [];
    for (const r of groupWithSubtotals(lines, allAccounts, chartRoots)) {
      if (r.kind === 'group') {
        groupIdx.push(out.length);
        const v = r.vals ?? [0, 0, 0];
        out.push([`${'  '.repeat(r.depth)}${r.name}`, side(v[0]), v[1] > 0 ? num(v[1]) : '', v[2] > 0 ? num(v[2]) : '', side(r.amount)]);
      } else {
        const b = byId.get((r.line as { id: string }).id)!;
        out.push([`${'  '.repeat(r.depth)}${b.account.name}`, openL(b), (b.transactionDebit || 0) > 0 ? num(b.transactionDebit) : '', (b.transactionCredit || 0) > 0 ? num(b.transactionCredit) : '', closeL(b)]);
      }
    }
    return out;
  };
  const sideTotal = (rows: AccountBalance[], title: string): string[] => {
    const movDr = rows.reduce((s, b) => s + (b.transactionDebit || 0), 0);
    const movCr = rows.reduce((s, b) => s + (b.transactionCredit || 0), 0);
    const clDr = rows.reduce((s, b) => s + closingDr(b), 0);
    const clCr = rows.reduce((s, b) => s + closingCr(b), 0);
    return [title, '', num(movDr), num(movCr), clDr >= clCr ? `${num(clDr - clCr)} Dr` : `${num(clCr - clDr)} Cr`];
  };
  const L = sideRows(liabInc, sideGroups.left);
  const R = sideRows(assetExp, sideGroups.right);
  const blank = ['', '', '', '', ''];
  const zipped: string[][] = [];
  for (let i = 0; i < Math.max(L.length, R.length); i++) zipped.push([...(L[i] ?? blank), ...(R[i] ?? blank)]);

  const sideHead = (label: string) => [label, 'Opening', 'Debit', 'Credit', 'Closing'];
  const tbW = doc.internal.pageSize.width - 30;     // 15 mm margins, aligned with the header/footer text
  const tbSide = tbW / 2;
  const tbAmt = 24;
  const tbCols: Record<number, { cellWidth: number; halign?: 'right' }> = {};
  for (let sd = 0; sd < 2; sd++) {
    tbCols[sd * 5] = { cellWidth: tbSide - tbAmt * 4 };
    for (let k = 1; k < 5; k++) tbCols[sd * 5 + k] = { cellWidth: tbAmt, halign: 'right' };
  }

  autoTable(doc, {
    startY,
    margin: { left: 15, right: 15 },
    tableWidth: tbW,
    head: [[...sideHead('Liabilities & Income (Rs.)'), ...sideHead('Assets & Expenditure (Rs.)')]],
    body: zipped,
    foot: [[...sideTotal(liabInc, 'Total'), ...sideTotal(assetExp, 'Total')]],
    showFoot: 'lastPage',
    columnStyles: tbCols,
    styles: { fontSize: 6.8, cellPadding: 1.4, font, overflow: 'linebreak' },
    headStyles: { textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    didParseCell: (data) => {
      if (data.section === 'head') {
        data.cell.styles.fillColor = data.column.index < 5 ? [41, 82, 163] : [25, 135, 84];
        if (data.column.index % 5 !== 0) data.cell.styles.halign = 'right';   // heads line up with their figures
      }
      if (data.section === 'body' && (data.column.index < 5 ? sideGroups.left : sideGroups.right).includes(data.row.index)) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = data.column.index < 5 ? [232, 240, 254] : [232, 245, 233];
      }
    },
    // Vertical rule between the two sides, drawn per cell so it survives page breaks.
    didDrawCell: (data) => {
      if (data.column.index === 5) {
        doc.setDrawColor(120);
        doc.setLineWidth(0.3);
        doc.line(data.cell.x, data.cell.y, data.cell.x, data.cell.y + data.cell.height);
      }
    },
  });

  const tbFinalY = (doc as any).lastAutoTable.finalY + 10;
  const tbBalanced = Math.abs(grandClosingDr - grandClosingCr) < 1;
  const totalDebit = grandClosingDr;
  const totalCredit = grandClosingCr;
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(tbBalanced ? 22 : 220, tbBalanced ? 163 : 38, tbBalanced ? 74 : 38);
  doc.text(
    tbBalanced ? 'Trial Balance is Balanced - Debit total equals Credit total.' : `Trial Balance is NOT balanced. Difference: ${fmt(Math.abs(totalDebit - totalCredit))}`,
    15, tbFinalY
  );
  doc.setTextColor(0);
  const tbSig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], tbFinalY + 6,
    'Certified that the above Trial Balance has been prepared from the Books of Account of the Society.',
    [tbSig.accountant, tbSig.secretary, tbSig.president]
  );
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('TrialBalance', society));
}

/**
 * Body rows for one side of a two-column-of-figures statement, rolled up into Head / Sub-head subtotals the way the
 * Balance Sheet prints them: a group row carries its subtotal in the last ("Grand") column, the lines beneath it show
 * their own amount in the "Amount" column, a nested sub-group's subtotal sits in "Amount" and rolls into its parent.
 * Top-level lines (no group) print in "Total". Presentation only — every line is printed once with its own amount.
 */
function groupedSideBody(
  lines: readonly GroupableLine[],
  chart: readonly LedgerAccount[] | undefined,
  rootIds: readonly string[],
  extraTotalRows: string[][] = [],
): { body: string[][]; groupRows: number[] } {
  const rows = groupWithSubtotals(lines, chart, rootIds);
  const body: string[][] = [];
  const groupRows: number[] = [];
  for (const r of rows) {
    const label = `${'  '.repeat(r.depth)}${r.name}`;
    if (r.kind === 'group') groupRows.push(body.length);
    body.push(r.depth === 0 ? [label, '', fmt(r.amount)] : [label, fmt(r.amount), '']);
  }
  extraTotalRows.forEach(r => body.push(r));
  return { body, groupRows };
}

export function generateIncomeExpenditurePDF(
  incomeItems: { name: string; nameHi: string; amount: number; parentId?: string }[],
  expenseItems: { name: string; nameHi: string; amount: number; parentId?: string }[],
  society: SocietySettings,
  language: 'hi' | 'en',
  reserveFund: number = 0,
  allAccounts?: LedgerAccount[],
  /** 'Profit & Loss A/c' for a trading society (statements.profitLossStatement); default I&E. */
  title: string = 'Income & Expenditure Account',
) {
  const doc = new jsPDF('landscape');
  const { startY, font } = addHeader(doc, title, society, `Financial Year: ${society.financialYear}`, { reportCode: 'IE' });

  const totalIncome = incomeItems.reduce((s, i) => s + i.amount, 0);
  const totalExpenses = expenseItems.reduce((s, i) => s + i.amount, 0);
  const netProfit = totalIncome - totalExpenses;
  const isSurplus = netProfit >= 0;
  // NCDC: the FULL surplus is carried to the Balance Sheet; fund appropriation is
  // shown separately (not deducted in the I&E T-account), matching the on-screen I&E.
  void reserveFund;
  const surplusToBS = isSurplus ? netProfit : 0;

  // Both sides of T-account must show the same grand total
  // A line that is negative on its own side (an income ledger in debit, an expense ledger in credit) is printed
  // positive on the opposite side. The surplus/deficit above is the net and does not change; both sides grow equally.
  const ieSides = reclassifyIncomeExpenditure(incomeItems, expenseItems);
  const printIncome = ieSides.income;
  const printExpense = ieSides.expense;
  const printIncomeTotal = printIncome.reduce((s, i) => s + i.amount, 0);
  const printExpenseTotal = printExpense.reduce((s, i) => s + i.amount, 0);
  const grandTotal = isSurplus ? printIncomeTotal : printExpenseTotal;

  // Head / Sub-head subtotals (presentation only). A surplus balances the EXPENDITURE side; a deficit balances the
  // INCOME side — never both.
  const expSide = groupedSideBody(printExpense as GroupableLine[], allAccounts, ['5000'],
    isSurplus ? [['Surplus carried to Balance Sheet', '', fmt(surplusToBS)]] : []);
  const incSide = groupedSideBody(printIncome as GroupableLine[], allAccounts, ['4000'],
    !isSurplus ? [['Deficit carried from Expenditure', '', fmt(Math.abs(netProfit))]] : []);
  const expBody = expSide.body;
  const incBody = incSide.body;
  const groupStyle = (groupRows: number[]) => (data: { section: string; row: { index: number }; cell: { styles: { fontStyle?: string; fillColor?: unknown } } }) => {
    if (data.section === 'body' && groupRows.includes(data.row.index)) { data.cell.styles.fontStyle = 'bold'; data.cell.styles.fillColor = [232, 240, 254]; }
  };

  // Expenditure side (left half)
  autoTable(doc, {
    startY,
    margin: { left: 15, right: 158 },
    head: [['Expenditure (Dr)', 'Amount', 'Grand']],
    body: expBody,
    foot: [['Total', '', fmt(grandTotal)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [220, 53, 69], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 28 }, 2: { halign: 'right', cellWidth: 28 } },
    didParseCell: (data) => { rightAlignAmountColumns(1, 2)(data); groupStyle(expSide.groupRows)(data); },
  });
  const expFinalY = (doc as any).lastAutoTable.finalY;

  // Income side (right half)
  autoTable(doc, {
    startY,
    margin: { left: 154, right: 15 },
    head: [['Income (Cr)', 'Amount', 'Grand']],
    body: incBody,
    foot: [['Total', '', fmt(grandTotal)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [25, 135, 84], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 28 }, 2: { halign: 'right', cellWidth: 28 } },
    didParseCell: (data) => { rightAlignAmountColumns(1, 2)(data); groupStyle(incSide.groupRows)(data); },
  });

  const ieFinalY = Math.max(expFinalY, (doc as any).lastAutoTable.finalY) + 10;
  // M-2: Auditor's Certificate
  addAuditorCertificate(doc, font, society, 'Income & Expenditure Account', ieFinalY);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('IncomeExpenditure', society));
}

export function generateReceiptsPaymentsPDF(data: ReceiptsPaymentsData, society: SocietySettings, allAccounts?: LedgerAccount[]) {
  const doc = new jsPDF('landscape');
  const { startY, font } = addHeader(doc, 'Receipts & Payments Account', society, `Financial Year: ${society.financialYear}`, { reportCode: 'RP' });

  const { openingCash, openingBank, receipts, payments, closingCash, closingBank } = data;
  const totalReceipts = receipts.reduce((s, r) => s + r.amount, 0);
  const totalPayments = payments.reduce((s, p) => s + p.amount, 0);
  const drTotal = openingCash + openingBank + totalReceipts;
  const crTotal = totalPayments + closingCash + closingBank;

  // Audit C-12: group lines Capital → Revenue under subheader bands.
  // Each side has TWO figure columns: lines print their own amount in "Amount"; a Head / Sub-head row carries its
  // subtotal in "Total" (same convention as the Balance Sheet). Presentation only — every line keeps its amount.
  const chartParent = new Map((allAccounts ?? []).map(a => [a.id, a.parentId]));
  const chartRoots = (allAccounts ?? []).filter(a => !a.parentId).map(a => a.id);
  const natureBand = (label: string): RowInput =>
    [{ content: label, colSpan: 3, styles: { fontStyle: 'bold' as const, fillColor: [225, 232, 245] as [number, number, number] } }];
  // Rows are tracked per side so group rows can be highlighted after the two sides are zipped.
  interface SideRows { rows: RowInput[]; groupIdx: number[] }
  const groupedLines = (items: typeof receipts, prefix: 'To' | 'By', out: SideRows): void => {
    const emitBand = (label: string, band: typeof receipts) => {
      if (!band.length) return;
      out.rows.push(natureBand(label));
      const lines = band.map(i => ({ name: `${prefix} ${rpParticulars(i, prefix, false)}`, amount: i.amount, parentId: chartParent.get(i.accountId) }));
      for (const r of groupWithSubtotals(lines, allAccounts, chartRoots)) {
        const label2 = `${'  '.repeat(r.depth)}${r.name}`;
        if (r.kind === 'group') out.groupIdx.push(out.rows.length);
        out.rows.push(r.depth === 0 ? [label2, '', fmt(r.amount)] : [label2, fmt(r.amount), '']);
      }
    };
    emitBand('Capital', items.filter(i => i.nature === 'capital'));
    emitBand('Revenue', items.filter(i => i.nature === 'revenue'));
  };

  // Dr side: Opening Balance + Receipts (grouped Capital/Revenue)
  const dr: SideRows = { rows: [
    ['To Balance b/d (Opening)', '', fmt(openingCash + openingBank)],
    ['  Cash in Hand', fmt(openingCash), ''],
    ['  Cash at Bank', fmt(openingBank), ''],
  ], groupIdx: [0] };
  groupedLines(receipts, 'To', dr);

  // Cr side: Payments (grouped Capital/Revenue) + Closing Balance
  const cr: SideRows = { rows: [], groupIdx: [] };
  groupedLines(payments, 'By', cr);
  cr.groupIdx.push(cr.rows.length);
  cr.rows.push(['By Balance c/d (Closing)', '', fmt(closingCash + closingBank)], ['  Cash in Hand', fmt(closingCash), ''], ['  Cash at Bank', fmt(closingBank), '']);
  const drBody = dr.rows;
  const crBody = cr.rows;

  // ONE zipped table: Dr — Receipts on the LEFT, Cr — Payments on the RIGHT, row by row. Two separate
  // half-width tables (the old layout) paginated independently — each repeated its own Total on every
  // page (a partial Total at the foot of page 1), the Payments table started on a later page with a blank
  // left half, and the narrow amount column wrapped "Rs." onto its own line. A single table keeps both
  // sides on the same page, repeats the header on every page and prints the two Totals once, side by side.
  // A side row is [band] (ONE cell, colSpan 2 — it covers both of that side's columns) or [label, amount].
  const L = drBody as unknown as unknown[][];
  const R = crBody as unknown as unknown[][];
  const blankSide: unknown[] = ['', '', ''];
  const zipped: RowInput[] = [];
  for (let i = 0; i < Math.max(L.length, R.length); i++) zipped.push([...(L[i] ?? blankSide), ...(R[i] ?? blankSide)] as RowInput);

  const rpW = doc.internal.pageSize.width - 30;          // 15 mm margins, aligned with header/footer text
  const rpAmt = 33;                                       // wide enough for "Rs. 8,20,09,232.17" bold without wrapping
  const rpLabel = rpW / 2 - rpAmt * 2;

  autoTable(doc, {
    startY,
    margin: { left: 15, right: 15 },
    tableWidth: rpW,
    head: [['Dr — Receipts', 'Amount', 'Grand', 'Cr — Payments', 'Amount', 'Grand']],
    body: zipped,
    foot: [['Total', '', fmt(drTotal), 'Total', '', fmt(crTotal)]],
    showFoot: 'lastPage',
    columnStyles: {
      0: { cellWidth: rpLabel }, 1: { cellWidth: rpAmt, halign: 'right' }, 2: { cellWidth: rpAmt, halign: 'right' },
      3: { cellWidth: rpLabel }, 4: { cellWidth: rpAmt, halign: 'right' }, 5: { cellWidth: rpAmt, halign: 'right' },
    },
    styles: { fontSize: 7.5, cellPadding: 1.8, font, overflow: 'linebreak' },
    headStyles: { textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    didParseCell: (data) => {
      if (data.section === 'head') {
        data.cell.styles.fillColor = data.column.index < 3 ? [25, 135, 84] : [220, 53, 69];
        if (data.column.index % 3 !== 0) data.cell.styles.halign = 'right';
      }
      if (data.section === 'foot' && data.column.index % 3 !== 0) data.cell.styles.halign = 'right';
      if (data.section === 'body') {
        const grp = data.column.index < 3 ? dr.groupIdx : cr.groupIdx;
        if (grp.includes(data.row.index)) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = data.column.index < 3 ? [232, 245, 233] : [253, 232, 234];
        }
      }
    },
    // Vertical rule between Receipts and Payments, drawn per cell so it survives page breaks.
    didDrawCell: (data) => {
      if (data.column.index === 3) {
        doc.setDrawColor(120);
        doc.setLineWidth(0.3);
        doc.line(data.cell.x, data.cell.y, data.cell.x, data.cell.y + data.cell.height);
      }
    },
  });

  const rpFinalY = (doc as any).lastAutoTable.finalY + 10;
  const rpSig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], rpFinalY,
    'Certified that the above Receipts & Payments Account is correct as per the Books of Account of the Society.',
    [rpSig.accountant, rpSig.secretary, rpSig.president]
  );
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('ReceiptsPayments', society));
}

export function generateBalanceSheetPDF(
  assetBalances: AccountBalance[],
  liabilityBalances: AccountBalance[],
  netProfit: number,
  society: SocietySettings,
  language: 'hi' | 'en',
  reserveFund: number = 0,
  allAccounts?: LedgerAccount[],
  stockItemsData?: { name: string; currentStock: number; purchaseRate: number; isActive: boolean; stockGroup?: string }[],
  detailed: boolean = true,   // false = Summary (groups/sub-groups + totals only)
  unpostedClosingStock: number = 0,  // closing stock auto-valued from inventory (no journal)
  /** The prior-year column the SCREEN shows (computed from data at the prior FY end); falls back to the saved snapshot. */
  priorYear?: { balances: Record<string, number>; label: string; netProfit: number },
  /** Σ opening Dr − Σ opening Cr — printed as "Difference in opening balances" (Tally), like the screen. */
  openingDifference: number = 0,
  /** ACC-03: result of earlier years not yet closed (getProfitLoss().priorUnclosed) — its own line, like the screen. */
  priorUnclosed: number = 0,
) {
  const doc = new jsPDF('landscape');
  const bsFinal = reportStatus(society).final;
  const bsYearEnd = `31st March 20${society.financialYear.split('-')[1]}`;
  const { startY, font } = addHeader(doc, 'Balance Sheet', society, bsFinal ? `As at ${bsYearEnd}` : `Provisional position - as on ${preparedOn()} (FY ends ${bsYearEnd})`, { reportCode: 'BS' });

  void reserveFund; void stockItemsData;   // kept for call compatibility; closing stock comes only from unpostedClosingStock / the 3400 ledgers
  // RULE 2: the SAME rows as the on-screen sheet and its Excel export (lib/reports/balanceSheetLayout) —
  // net fixed assets, one P&L line, the head total on the head's last line, sub-group ledgers as details.
  const pyBalances = priorYear?.balances ?? society.previousYearBalances ?? {};
  const pyYear = priorYear?.label ?? society.previousFinancialYear ?? '';
  const hasPY = !!(pyYear && Object.keys(pyBalances).length > 0);
  const layout = buildBalanceSheetLayout({
    accounts: allAccounts ?? [], assetLeaves: assetBalances, capLiabLeaves: liabilityBalances,
    unpostedStock: unpostedClosingStock, netProfit, priorUnclosed, py: hasPY ? pyBalances : undefined,
    pyNetProfit: hasPY ? (priorYear?.netProfit ?? pyResult(pyBalances, allAccounts ?? [])) : undefined,
    openingDifference,
  });
  const totalLiabilities = layout.liabilities.total;
  const totalAssets = layout.assets.total;
  const money = (v: number) => (v < 0 ? `(${fmt(Math.abs(v))})` : fmt(v));
  // One side → body rows of [label, (PY), (Detail), Amount, Grand]; a head's total sits on its last row.
  const sideBody = (side: BsSide): { body: string[][]; groupRows: number[]; pyTotal: number } => {
    const body: string[][] = [];
    const groupRows: number[] = [];
    for (const sec of side.sections) {
      groupRows.push(body.length);
      body.push([sec.id === 'reversed' ? 'REVERSED BALANCE - CHECK' : sec.title.toUpperCase(), ...(hasPY ? [sec.pyTotal ? fmt(sec.pyTotal) : ''] : []), ...(detailed ? [''] : []), '', '']);
      const rows = visibleRows(sec, detailed);
      rows.forEach((r, i) => {
        const pad = '  '.repeat(r.kind === 'detail' ? r.depth + 1 : 1);
        const label = r.tone === 'subhead' ? `${pad}${r.label} (total ${money(r.amount)})` : `${pad}${r.label}`;
        const detail = r.kind === 'detail' && r.tone !== 'subhead' ? money(r.amount) : '';
        const amount = r.kind === 'line' ? money(r.amount) : '';
        const grand = i === rows.length - 1 ? money(sec.total) : '';
        body.push([label, ...(hasPY ? [r.py ? money(r.py) : ''] : []), ...(detailed ? [detail] : []), amount, grand]);
      });
    }
    return { body, groupRows, pyTotal: side.pyTotal };
  };
  const liab = sideBody(layout.liabilities);
  const asset = sideBody(layout.assets);

  // HORIZONTAL (T-format) — Capital & Liabilities on the LEFT, Assets on the RIGHT, one table.
  // Both sides are zipped row-by-row into ONE autoTable so they paginate together: the header repeats on
  // every page and the single GRAND TOTAL row prints once (showFoot:'lastPage'). (The earlier two
  // separate half-width tables broke on long sheets — double totals, assets offset into the right half.)
  const nSide = 3 + (hasPY ? 1 : 0) + (detailed ? 1 : 0);   // label [, prev-year] [, detail], amount, grand
  const blankSide = Array.from({ length: nSide }, () => '');
  const rowsN = Math.max(liab.body.length, asset.body.length);
  const zipped: string[][] = [];
  for (let i = 0; i < rowsN; i++) {
    const L = liab.body[i] ?? blankSide;
    const R = asset.body[i] ?? blankSide;
    // Pad a short row (no "Grand" cell) so both halves always have exactly nSide cells.
    const padSide = (r: string[]) => (r.length >= nSide ? r.slice(0, nSide) : [...r, ...Array.from({ length: nSide - r.length }, () => '')]);
    zipped.push([...padSide(L), ...padSide(R)]);
  }
  const sideHead = (label: string) => [label, ...(hasPY ? [pyYear] : []), ...(detailed ? ['Detail'] : []), 'Amount', 'Total'];
  const pyTies = Math.abs(liab.pyTotal - asset.pyTotal) < 1;   // the comparative column only totals when both sides agree
  const totalFoot = (total: number, py: number) => hasPY ? ['GRAND TOTAL', pyTies ? fmt(py) : '\u2014', fmt(total), fmt(total)] : ['GRAND TOTAL', fmt(total), fmt(total)];

  const pageW = doc.internal.pageSize.width;
  const tblW = pageW - 30;                          // 15 mm margins both sides, aligned with the header/footer text
  const sideW = tblW / 2;
  const amtW = nSide >= 5 ? 22 : nSide === 4 ? 26 : 32;
  const labW = sideW - amtW * (nSide - 1);
  const columnStyles: Record<number, { cellWidth: number; halign?: 'right' }> = {};
  for (let side = 0; side < 2; side++) {
    columnStyles[side * nSide] = { cellWidth: labW };
    for (let k = 1; k < nSide; k++) columnStyles[side * nSide + k] = { cellWidth: amtW, halign: 'right' };
  }
  const isLeft = (col: number) => col < nSide;

  autoTable(doc, {
    startY,
    margin: { left: 15, right: 15 },
    tableWidth: tblW,
    head: [[...sideHead('Capital & Liabilities'), ...sideHead('Assets')]],
    body: zipped,
    foot: [[...totalFoot(totalLiabilities, liab.pyTotal), ...totalFoot(totalAssets, asset.pyTotal)]],
    showFoot: 'lastPage',
    columnStyles,
    styles: { fontSize: 7, cellPadding: 1.4, font, overflow: 'linebreak' },
    headStyles: { textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    didParseCell: (data) => {
      const left = isLeft(data.column.index);
      if (data.section === 'head') {
        data.cell.styles.fillColor = left ? [41, 82, 163] : [25, 135, 84];
        if (data.column.index % nSide !== 0) data.cell.styles.halign = 'right';   // heads line up with their figures
      }
      if (data.section === 'body') {
        const grp = left ? liab.groupRows : asset.groupRows;
        if (grp.includes(data.row.index)) {          // group heading row on THIS side only
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = left ? [232, 240, 254] : [232, 245, 233];
        }
      }
    },
    // Vertical rule between the two sides (the T), drawn per cell so it survives page breaks.
    didDrawCell: (data) => {
      if (data.column.index === nSide) {
        doc.setDrawColor(120);
        doc.setLineWidth(0.3);
        doc.line(data.cell.x, data.cell.y, data.cell.x, data.cell.y + data.cell.height);
      }
    },
  });
  const assetFinalY = (doc as any).lastAutoTable.finalY;

  let bsFinalY = assetFinalY + 10;
  if (hasPY && !pyTies) {
    doc.setFontSize(7);
    doc.setTextColor(120);
    doc.text(`${pyYear} column is indicative: the previous-year balances do not form a balanced statement, so no comparative total is shown.`, 15, bsFinalY - 3);
    doc.setTextColor(0);
    bsFinalY += 4;
  }
  addAuditorCertificate(doc, font, society, 'Balance Sheet', bsFinalY);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('BalanceSheet', society));
}

export function generateLedgerPDF(
  entries: { date: string; voucherNo: string; particulars: string; debit: number; credit: number; balance: number; balanceType: 'Dr' | 'Cr' }[],
  account: LedgerAccount,
  society: SocietySettings,
  language: 'hi' | 'en',
  fromDate?: string,
  toDate?: string,
  /** Cash / bank bills of this party (lib/directBills) — printed as a memo below the statement. */
  directBills: { date: string; no: string; kind: 'sale' | 'purchase'; mode: 'cash' | 'bank'; amount: number }[] = [],
) {
  const doc = new jsPDF();
  const subtitle = fromDate && toDate
    ? `Account: ${account.name} | ${fmtDate(fromDate)} to ${fmtDate(toDate)}`
    : `Account: ${account.name} | FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Ledger Account Statement', society, subtitle, { reportCode: 'LDG' });

  const totalDebit = entries.reduce((s, e) => s + e.debit, 0);
  const totalCredit = entries.reduce((s, e) => s + e.credit, 0);
  const closing = entries[entries.length - 1];

  const body = entries.map(e => [
    fmtDate(e.date),
    e.voucherNo,
    e.particulars,
    e.debit > 0 ? fmt(e.debit) : '',
    e.credit > 0 ? fmt(e.credit) : '',
    `${fmt(e.balance)} ${e.balanceType}`,
  ]);

  autoTable(doc, {
    startY,
    head: [['Date', 'Voucher No.', 'Particulars', 'Debit (Dr)', 'Credit (Cr)', 'Balance']],
    body,
    foot: [['', '', 'Total', fmt(totalDebit), fmt(totalCredit), closing ? `${fmt(closing.balance)} ${closing.balanceType}` : '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 3: { halign: 'right', cellWidth: 28 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 28 } },
    didParseCell: rightAlignAmountColumns(3, 4, 5),
  });

  if (directBills.length > 0) {
    const y = (doc as any).lastAutoTable.finalY + 8;
    doc.setFontSize(9);
    doc.setFont(font, 'bold');
    doc.text('Cash / bank bills (settled at once - not posted to this account; balance unaffected)', 14, y);
    autoTable(doc, {
      startY: y + 3,
      head: [['Date', 'Bill No.', 'Type', 'Amount']],
      body: directBills.map(b => [fmtDate(b.date), b.no, `${b.kind === 'sale' ? 'Sale' : 'Purchase'} - ${b.mode === 'cash' ? 'Cash' : 'Bank'}`, fmt(b.amount)]),
      foot: [['', '', 'Total', fmt(directBills.reduce((s, b) => s + b.amount, 0))]],
      styles: { fontSize: 8, cellPadding: 2, font },
      headStyles: { fillColor: [120, 120, 120], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [235, 235, 235], textColor: 20, fontStyle: 'bold' },
      columnStyles: { 3: { halign: 'right', cellWidth: 32 } },
      didParseCell: rightAlignAmountColumns(3),
    });
  }

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(`Ledger_${account.name.replace(/\s+/g, '_')}`, society));
}

export function generateMemberPassbookPDF(
  member: Member,
  entries: MemberLedgerEntry[],
  society: SocietySettings,
  photoDataUrl?: string | null,
) {
  const doc = new jsPDF();
  const { startY, font } = addHeader(doc, 'Member Share Ledger', society, `Member: ${member.name} | ID: ${member.memberId}`, { reportCode: 'MSL' });

  // Member info box
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.text(`Father/Husband: ${member.fatherName || '-'}`, 15, startY + 2);
  doc.text(`Phone: ${member.phone}`, 15, startY + 7);
  doc.text(`Address: ${member.address || '-'}`, 15, startY + 12);
  doc.text(`Join Date: ${fmtDate(member.joinDate)}`, 120, startY + 2);
  doc.text(`Status: ${member.status.toUpperCase()}`, 120, startY + 7);
  // The member's photograph (s.40), top right of the info block, when one is stored.
  const pageW = doc.internal.pageSize.width;
  if (photoDataUrl) {
    try {
      doc.setDrawColor(150);
      doc.rect(pageW - 34, startY - 2, 19, 23);
      doc.addImage(photoDataUrl, 'JPEG', pageW - 33.5, startY - 1.5, 18, 22);
    } catch { /* a bad image never breaks the passbook */ }
  }

  const totalCredit = entries.reduce((s, e) => s + e.credit, 0);
  const totalDebit = entries.reduce((s, e) => s + e.debit, 0);
  const closing = entries[entries.length - 1];

  const body = entries.map(e => [
    fmtDate(e.date),
    e.voucherNo,
    e.particulars,
    e.credit > 0 ? fmt(e.credit) : '',
    e.debit > 0 ? fmt(e.debit) : '',
    fmt(e.balance),
  ]);

  autoTable(doc, {
    startY: startY + (photoDataUrl ? 24 : 18),
    head: [['Date', 'Voucher No.', 'Particulars', 'Credit (Cr)', 'Debit (Dr)', 'Balance']],
    body,
    foot: [['', '', 'Total', fmt(totalCredit), fmt(totalDebit), closing ? fmt(closing.balance) : '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 3: { halign: 'right', cellWidth: 28 }, 4: { halign: 'right', cellWidth: 28 }, 5: { halign: 'right', cellWidth: 28 } },
    didParseCell: rightAlignAmountColumns(3, 4, 5),
  });

  // Signature line
  const finalY = (doc as any).lastAutoTable.finalY + 15;
  doc.setFontSize(9);
  doc.text('Member Signature: ___________________', 15, finalY);
  doc.text('Secretary: ___________________', 120, finalY);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(`MemberPassbook_${member.memberId}`, society));
}

// ─── Share Register PDF ─────────────────────────────────────────────────────
export function generateShareRegisterPDF(members: Member[], society: SocietySettings): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'SHARE REGISTER', society, `Financial Year: ${society.financialYear}`, { reportCode: 'SR' });

  const rows = members.map((m, i) => [
    String(i + 1),
    m.memberId,
    m.name,
    m.fatherName || '',
    fmtDate(m.joinDate),
    m.shareCertNo || '',
    m.shareCount != null ? String(m.shareCount) : '',
    m.shareFaceValue != null ? fmt(m.shareFaceValue) : '',
    fmt(m.shareCapital),
    m.nomineeName || '',
    m.nomineeRelation || '',
    memberStatusLabel(m.status),
  ]);

  autoTable(doc, {
    startY: startY + 2,
    head: [['S.No', 'Member ID', 'Name', 'Father/Husband', 'Join Date', 'Cert. No.', 'Shares', 'Face Val.', 'Total Capital', 'Nominee', 'Relation', 'Status']],
    body: rows,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 7: { halign: 'right' }, 8: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(7, 8),
  });

  const srSummaryY = (doc as any).lastAutoTable.finalY + 8;
  const totalCap = members.reduce((s, m) => s + m.shareCapital, 0);
  doc.setFontSize(9);
  doc.setFont(font, 'bold');
  doc.text(`Total Members: ${members.length}   |   Total Share Capital: ${fmt(totalCap)}`, 15, srSummaryY);

  // M-5: Secretary certification
  const srCertY = srSummaryY + 8;
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(60);
  const certLine = 'Certified that the above is a true and correct Register of Members and Share Capital of the Society as maintained in the books.';
  doc.text(certLine, 15, srCertY);
  doc.setTextColor(0);
  addSignatureBlock(doc, font, ['Secretary / Manager\n(with Seal)', 'President\n(with Seal)'], srCertY + 8);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('ShareRegister', society));
}

// ─── Housing Maintenance Demand Notice ───────────────────────────────────────
export interface DemandNoticeInput {
  memberName: string;
  memberId: string;
  flats: string;
  asOnDate: string;
  ratePct: number;
  bills: { billNo: string; period: string; billDate: string; outstanding: number }[];
  currentDue: number;       // principal + already-charged interest − receipts
  pendingInterest: number;  // interest up to asOnDate not yet charged
  totalDue: number;
}
export function generateDemandNoticePDF(input: DemandNoticeInput, society: SocietySettings): void {
  const doc = new jsPDF();
  const { startY, font } = addHeader(doc, 'MAINTENANCE DEMAND NOTICE', society, `As on ${fmtDate(input.asOnDate)}`, { reportCode: 'DN' });
  let y = startY + 4;
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  doc.text(`To: ${input.memberName} (${input.memberId})`, 15, y); y += 5;
  if (input.flats) { doc.text(`Flat(s): ${input.flats}`, 15, y); y += 5; }
  doc.setFontSize(8.5);
  doc.setTextColor(60);
  doc.text('Please find below the outstanding maintenance dues against your account. You are requested to clear the amount at the earliest to avoid further interest.', 15, y, { maxWidth: 180 });
  y += 11;
  doc.setTextColor(0);

  autoTable(doc, {
    startY: y,
    head: [['Bill No', 'Period', 'Bill Date', 'Outstanding (Rs.)']],
    body: input.bills.map(b => [b.billNo, b.period, fmtDate(b.billDate), fmt(b.outstanding)]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 3: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(3),
  });

  let sy = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(9);
  const line = (label: string, val: number, bold: boolean) => {
    doc.setFont(font, bold ? 'bold' : 'normal');
    doc.text(label, 110, sy);
    doc.text(fmt(val), 195, sy, { align: 'right' });
    sy += 6;
  };
  line('Principal + charged interest due', input.currentDue, false);
  line(`Interest up to ${fmtDate(input.asOnDate)} @ ${input.ratePct}% p.a.`, input.pendingInterest, false);
  line('TOTAL AMOUNT DUE', input.totalDue, true);

  sy += 6;
  doc.setFontSize(7.5);
  doc.setTextColor(90);
  doc.setFont(font, 'normal');
  doc.text('This is a computer-generated demand notice. Interest is indicative and computed on outstanding principal.', 15, sy, { maxWidth: 180 });
  doc.setTextColor(0);
  addDocumentSignatureBlock(doc, font, ['Secretary / Manager', 'Chairman / President'], sy + 8);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(`DemandNotice-${input.memberId}`, society));
}

// ─── Housing Share & Nomination Register ─────────────────────────────────────
export function generateHousingShareNominationPDF(flats: HousingFlat[], members: Member[], society: SocietySettings): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'SHARE & NOMINATION REGISTER', society, `As on ${fmtDate(new Date().toISOString().split('T')[0])}`, { reportCode: 'SN' });
  const owner = (id?: string) => { const m = members.find(x => x.id === id); return m ? `${m.name} (${m.memberId})` : ''; };
  const active = flats.filter(f => !f.isDeleted);
  const rows = active.map((f, i) => [
    String(i + 1),
    `${f.flatNo}${f.blockNo ? ` / ${f.blockNo}` : ''}`,
    owner(f.memberId),
    f.shareCertNo || '',
    f.shareCount != null ? String(f.shareCount) : '',
    f.shareFaceValue != null ? fmt(f.shareFaceValue) : '',
    fmt((f.shareCount || 0) * (f.shareFaceValue || 0)),
    f.nomineeName || '',
    f.nomineeRelation || '',
    f.nomineePhone || '',
  ]);
  autoTable(doc, {
    startY: startY + 2,
    head: [['S.No', 'Flat / Unit', 'Owner', 'Cert No.', 'Shares', 'Face Val.', 'Total', 'Nominee', 'Relation', 'Phone']],
    body: rows,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(5, 6),
  });
  const sy = (doc as any).lastAutoTable.finalY + 8;
  const totalShares = active.reduce((s, f) => s + (f.shareCount || 0), 0);
  const totalCap = active.reduce((s, f) => s + (f.shareCount || 0) * (f.shareFaceValue || 0), 0);
  doc.setFontSize(9);
  doc.setFont(font, 'bold');
  doc.text(`Total Flats: ${active.length}   |   Total Shares: ${totalShares}   |   Total Share Capital: ${fmt(totalCap)}`, 15, sy);
  doc.setFont(font, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(60);
  doc.text('Certified that the above is a true record of share certificates and nominations per flat as maintained by the Society.', 15, sy + 7);
  doc.setTextColor(0);
  addDocumentSignatureBlock(doc, font, ['Secretary / Manager', 'Chairman / President'], sy + 14);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('ShareNominationRegister', society));
}

// ─── Housing maintenance bill (invoice) ──────────────────────────────────────
/** `output: 'file'` returns the PDF as a File (for the WhatsApp share sheet) instead of downloading it. */
export function generateMaintenanceBillPDF(bill: MaintenanceBill, flat: HousingFlat | undefined, member: Member | undefined, society: SocietySettings, opts: { output?: 'save' | 'file' } = {}): File | void {
  const doc = new jsPDF();
  const { startY, font } = addHeader(doc, 'MAINTENANCE BILL', society, `Period: ${bill.period}`, { reportCode: 'MB' });
  let y = startY + 4;
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  doc.text(`Bill No: ${bill.billNo}    Date: ${fmtDate(bill.date)}`, 15, y); y += 5;
  doc.text(`Flat: ${bill.flatNo || flat?.flatNo || ''}${flat?.blockNo ? ` / ${flat.blockNo}` : ''}`, 15, y); y += 5;
  if (member) { doc.text(`Owner: ${member.name} (${member.memberId})`, 15, y); y += 5; }
  y += 2;

  const lines = (bill.lines && bill.lines.length > 0) ? bill.lines : [{ name: 'Maintenance', amount: bill.amount }];
  autoTable(doc, {
    startY: y,
    head: [['#', 'Charge Head', 'Amount (Rs.)']],
    body: lines.map((l, i) => [String(i + 1), l.name, fmt(l.amount)]),
    styles: { fontSize: 9 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 2: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(2),
  });
  let sy = (doc as any).lastAutoTable.finalY + 8;
  const line = (label: string, val: number, bold: boolean) => {
    doc.setFont(font, bold ? 'bold' : 'normal');
    doc.text(label, 120, sy); doc.text(fmt(val), 195, sy, { align: 'right' }); sy += 6;
  };
  line('Total', bill.amount, true);
  if ((bill.paidAmount || 0) > 0) {
    line('Paid', bill.paidAmount, false);
    line('Outstanding', +(bill.amount - (bill.paidAmount || 0)).toFixed(2), true);
  }
  sy += 6;
  doc.setFontSize(7.5); doc.setTextColor(90); doc.setFont(font, 'normal');
  doc.text('Please pay by the due date to avoid interest. This is a computer-generated bill.', 15, sy, { maxWidth: 180 });
  doc.setTextColor(0);
  addDocumentSignatureBlock(doc, font, ['Secretary / Manager', 'Treasurer'], sy + 8);
  addPageNumbers(doc, font, society?.name);
  // The shared file is named by the bill (what the member recognises); the download keeps the standard stem.
  if (opts.output === 'file') {
    return new File([doc.output('blob')], `MaintenanceBill_${bill.billNo.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')}.pdf`, { type: 'application/pdf' });
  }
  doc.save(pdfFileName(`MaintenanceBill-${bill.billNo}`.replace(/[\\/]/g, '-'), society));
}

// ─── Housing maintenance payment receipt ─────────────────────────────────────
export interface MaintenanceReceiptInput {
  receiptNo: string; billNo: string; flatNo: string; memberName: string;
  amount: number; date: string; mode: string; reference?: string;
}
export function generateMaintenanceReceiptPDF(input: MaintenanceReceiptInput, society: SocietySettings): void {
  const doc = new jsPDF();
  const { startY, font } = addHeader(doc, 'MAINTENANCE RECEIPT', society, undefined, { reportCode: 'MR' });
  let y = startY + 6;
  doc.setFontSize(10);
  doc.setFont(font, 'normal');
  doc.text(`Receipt No: ${input.receiptNo}`, 15, y);
  doc.text(`Date: ${fmtDate(input.date)}`, 195, y, { align: 'right' }); y += 10;
  const bodyText = `Received with thanks from ${input.memberName || 'the member'} (Flat ${input.flatNo}) a sum of ${fmt(input.amount)} towards maintenance bill ${input.billNo}, paid by ${input.mode}${input.reference ? ` (Ref: ${input.reference})` : ''}.`;
  doc.text(bodyText, 15, y, { maxWidth: 180 }); y += 18;
  doc.setFont(font, 'bold');
  doc.setFontSize(13);
  doc.text(fmt(input.amount), 15, y); y += 6;
  doc.setFont(font, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(90);
  doc.text('Subject to realisation of cheque/instrument. Computer-generated receipt.', 15, y + 6, { maxWidth: 180 });
  doc.setTextColor(0);
  addDocumentSignatureBlock(doc, font, ['Authorised Signatory'], y + 16);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(`Receipt-${input.receiptNo}`.replace(/[\\/]/g, '-'), society));
}

// ─── Loan Register PDF ────────────────────────────────────────────────────────
export function generateLoanRegisterPDF(loans: Loan[], members: Member[], society: SocietySettings): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'LOAN REGISTER', society, `Financial Year: ${society.financialYear}`, { reportCode: 'LR' });

  const getMemberName = (id: string) => members.find(m => m.id === id)?.name || id;
  const loanTypeLabel = (t: string) => t === 'short-term' ? 'S/T' : t === 'medium-term' ? 'M/T' : 'L/T';

  const rows = loans.map(l => [
    l.loanNo,
    getMemberName(l.memberId),
    loanTypeLabel(l.loanType),
    l.purpose || '',
    fmt(l.amount),
    `${l.interestRate}%`,
    fmtDate(l.disbursementDate),
    fmtDate(l.dueDate),
    fmt(l.repaidAmount),
    fmt(loanOutstanding(l)),
    l.status.toUpperCase(),
  ]);

  autoTable(doc, {
    startY: startY + 2,
    head: [['Loan No.', 'Member', 'Type', 'Purpose', 'Amount', 'Rate', 'Disbursed', 'Due Date', 'Repaid', 'Outstanding', 'Status']],
    body: rows,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 4: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(4, 8, 9),
  });

  const finalY = (doc as any).lastAutoTable.finalY + 10;
  const totalDisbursed = loans.reduce((s, l) => s + l.amount, 0);
  const totalOutstanding = loans.filter(l => l.status !== 'cleared').reduce((s, l) => s + loanOutstanding(l), 0);
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text(`Total Loans: ${loans.length}   |   Total Disbursed: ${fmt(totalDisbursed)}   |   Outstanding: ${fmt(totalOutstanding)}`, 15, finalY);

  const sigY = finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('LoanRegister', society));
}

// ─── Asset Register PDF ────────────────────────────────────────────────────────
export function generateAssetRegisterPDF(assets: Asset[], society: SocietySettings): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'ASSET REGISTER', society, `As on: ${new Date().toLocaleDateString('en-IN')} | Depreciation Method: SLM`, { reportCode: 'AR' });

  const calcBookValue = (a: Asset): number => {
    if (!a.purchaseDate || !a.depreciationRate) return a.cost;
    const now = new Date();
    const yearEnd = now.getMonth() >= 3 ? new Date(now.getFullYear(), 2, 31) : new Date(now.getFullYear() - 1, 2, 31);
    const yearsElapsed = Math.max(0, (yearEnd.getTime() - new Date(a.purchaseDate).getTime()) / (365.25 * 24 * 3600 * 1000));
    return Math.max(0, a.cost - a.cost * (a.depreciationRate / 100) * yearsElapsed);
  };

  const rows = assets.map((a, i) => {
    const bookVal = calcBookValue(a);
    return [
      String(i + 1),
      a.assetNo,
      a.name,
      a.category,
      a.location || '',
      fmtDate(a.purchaseDate),
      fmt(a.cost),
      `${a.depreciationRate}%`,
      fmt(a.cost - bookVal),
      fmt(bookVal),
      a.status === 'active' ? 'Active' : 'Disposed',
    ];
  });

  autoTable(doc, {
    startY: startY + 2,
    head: [['S.No', 'Asset No.', 'Asset Name', 'Category', 'Location', 'Purchase Date', 'Cost', 'Dep%', 'Acc. Dep.', 'Book Value', 'Status']],
    body: rows,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [25, 135, 84], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 6: { halign: 'right' }, 7: { halign: 'center' }, 8: { halign: 'right' }, 9: { halign: 'right' } },
    foot: [[
      '', '', '', '', '', 'Total',
      fmt(assets.reduce((s, a) => s + a.cost, 0)),
      '',
      fmt(assets.reduce((s, a) => s + (a.cost - calcBookValue(a)), 0)),
      fmt(assets.reduce((s, a) => s + calcBookValue(a), 0)),
      '',
    ]],
    footStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    didParseCell: rightAlignAmountColumns(6, 8, 9),
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('AssetRegister', society));
}

// ─── Audit Rectification Register PDF ─────────────────────────────────────────
export function generateAuditRegisterPDF(objections: AuditObjection[], society: SocietySettings): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'AUDIT RECTIFICATION REGISTER', society, `Prepared on: ${new Date().toLocaleDateString('en-IN')}`, { reportCode: 'AUR' });

  const statusLabel = (s: string) => s === 'rectified' ? 'Rectified' : s === 'partial' ? 'Partial' : 'Pending';

  const rows = objections.map(o => [
    o.objectionNo,
    o.auditYear,
    o.paraNo,
    o.category.toUpperCase(),
    o.objection.length > 60 ? o.objection.substring(0, 60) + '...' : o.objection,
    o.amountInvolved > 0 ? fmt(o.amountInvolved) : '—',
    o.dueDate ? fmtDate(o.dueDate) : '—',
    o.actionTaken ? (o.actionTaken.length > 40 ? o.actionTaken.substring(0, 40) + '...' : o.actionTaken) : '—',
    o.rectifiedDate ? fmtDate(o.rectifiedDate) : '—',
    statusLabel(o.status),
  ]);

  autoTable(doc, {
    startY: startY + 2,
    head: [['Objn. No.', 'Audit Year', 'Para', 'Category', 'Objection', 'Amount', 'Due Date', 'Action Taken', 'Rect. Date', 'Status']],
    body: rows,
    styles: { fontSize: 7.5 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      4: { cellWidth: 55 },
      7: { cellWidth: 45 },
      5: { halign: 'right' },
    },
    didDrawCell: (data) => {
      // Color status column
      if (data.section === 'body' && data.column.index === 9) {
        const val = data.cell.raw as string;
        if (val === 'Rectified') { doc.setTextColor(22, 163, 74); }
        else if (val === 'Partial') { doc.setTextColor(217, 119, 6); }
        else { doc.setTextColor(220, 38, 38); }
      }
    },
  });

  const finalY = (doc as any).lastAutoTable.finalY + 10;
  const pending = objections.filter(o => o.status === 'pending').length;
  const rectified = objections.filter(o => o.status === 'rectified').length;
  const totalAmt = objections.reduce((s, o) => s + o.amountInvolved, 0);
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  doc.text(`Total: ${objections.length} | Pending: ${pending} | Rectified: ${rectified} | Total Amount Involved: ${fmt(totalAmt)}`, 15, finalY);

  // G8 FIX: Use standardized signature block
  addSignatureBlock(doc, font, ['Secretary', 'Auditor', 'President'], finalY + 10);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('AuditRegister', society));
}

export function generateDayBookPDF(
  entries: Voucher[],
  accounts: LedgerAccount[],
  society: SocietySettings,
  fromDate: string,
  toDate: string,
  language: 'hi' | 'en',
  /** Page-computed opening cash (account OB + vouchers before the window, branch-scoped). */
  openingCash?: number,
) {
  const doc = new jsPDF({ orientation: 'landscape' });
  const getAccName = (id: string) => accounts.find(a => a.id === id)?.name || id;
  const typeLabel = (t: string) => t === 'receipt' ? 'Receipt' : t === 'payment' ? 'Payment' : 'Journal';

  const subtitle = `${fmtDate(fromDate)} to ${fmtDate(toDate)} | FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Day Book', society, subtitle, { reportCode: 'DB' });

  // Group by date
  const groups: { date: string; items: typeof entries }[] = [];
  entries.forEach(v => {
    const last = groups[groups.length - 1];
    if (last && last.date === v.date) last.items.push(v);
    else groups.push({ date: v.date, items: [v] });
  });

  // Running cash only (Day Book = cash based)
  const cashAccOB = accounts.find(a => a.id === ACCOUNT_IDS.CASH)?.openingBalance || 0;
  // C-2 FIX: Use getVoucherLines() to correctly calculate pre-period cash balance
  // including multi-line Expert Mode vouchers.
  const firstDate = entries.length > 0 ? entries[0].date : null;
  let runCash = openingCash ?? cashAccOB;
  if (firstDate && openingCash === undefined) {   // legacy fallback; `entries` never holds pre-period rows
    entries.forEach(v => {
      if (v.date >= firstDate) return;
      getVoucherLines(v).forEach(l => {
        if (l.accountId === ACCOUNT_IDS.CASH)
          runCash += l.type === 'Dr' ? l.amount : -l.amount;
      });
    });
  }

  // Columns: Date/Voucher | Particulars | Debit (Rs.) | Credit (Rs.)
  // Each voucher = 2 rows: Dr row + Cr row
  const body: (string[])[] = [];
  const dayHeaderRows: number[] = [];
  const openingBalRows: number[] = [];
  const dayTotalRows: number[] = [];
  const closingBalRows: number[] = [];
  const drRows: number[] = [];
  const crRows: number[] = [];

  groups.forEach(group => {
    const dayDate = fmtDate(group.date);
    const dayTotal = group.items.reduce((s, v) => s + v.amount, 0);
    const dayReceipts = group.items.filter(v => v.type === 'receipt').reduce((s, v) => s + v.amount, 0);
    const dayPayments = group.items.filter(v => v.type === 'payment').reduce((s, v) => s + v.amount, 0);

    // Day header row (spans all 4 cols)
    dayHeaderRows.push(body.length);
    body.push([
      `${dayDate}`,
      `${group.items.length} transaction(s)   Rcpt: ${fmt(dayReceipts)}   Pmnt: ${fmt(dayPayments)}`,
      '',
      `Total: ${fmt(dayTotal)}`,
    ]);

    // Opening balance row
    openingBalRows.push(body.length);
    body.push(['Opening Balance', `Cash in Hand (Opening): ${fmt(runCash)}`, fmt(runCash), '']);

    // C-2 FIX: Use getVoucherLines() for correct Dr/Cr display in multi-line vouchers.
    group.items.forEach((v, i) => {
      const vLines = getVoucherLines(v);
      const narration = v.narration ? `  (${v.narration})` : '';
      const voucherMeta = `${fmtDate(v.date)}\n${typeLabel(v.type)}\n#${i + 1} ${v.voucherNo}`;

      vLines.forEach((l, li) => {
        const label = l.type === 'Dr'
          ? `${getAccName(l.accountId)}  Dr.`
          : `    To ${getAccName(l.accountId)}  Cr.${li === vLines.length - 1 ? narration : ''}`;
        if (l.type === 'Dr') {
          drRows.push(body.length);
          body.push([li === 0 ? voucherMeta : '', label, fmt(l.amount), '']);
        } else {
          crRows.push(body.length);
          body.push(['', label, '', fmt(l.amount)]);
        }
      });
    });

    // Day total row
    dayTotalRows.push(body.length);
    body.push(['Day Total', `${dayDate}`, fmt(dayTotal), fmt(dayTotal)]);

    // C-2 FIX: Update running cash using getVoucherLines() for multi-line voucher support.
    group.items.forEach(v => {
      getVoucherLines(v).forEach(l => {
        if (l.accountId === ACCOUNT_IDS.CASH)
          runCash += l.type === 'Dr' ? l.amount : -l.amount;
      });
    });

    // Closing balance row
    closingBalRows.push(body.length);
    body.push(['Closing Balance', `Cash in Hand (Closing): ${fmt(runCash)}`, fmt(runCash), '']);
  });

  const grandTotal = entries.reduce((s, v) => s + v.amount, 0);

  autoTable(doc, {
    startY,
    head: [['Date / Voucher', 'Particulars', 'Debit (Rs.)', 'Credit (Rs.)']],
    body,
    foot: [['', 'GRAND TOTAL', fmt(grandTotal), fmt(grandTotal)]],
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold', fontSize: 9 },
    footStyles: { fillColor: [220, 230, 255], fontStyle: 'bold', textColor: 20, fontSize: 9 },
    columnStyles: {
      0: { cellWidth: 42 },
      1: { cellWidth: 145 },
      2: { cellWidth: 40, halign: 'right' },
      3: { cellWidth: 40, halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const rowIdx = data.row.index;
      if (dayHeaderRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [41, 82, 163];
        data.cell.styles.textColor = [255, 255, 255];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fontSize = 8.5;
      } else if (openingBalRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [255, 248, 220];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [120, 80, 0];
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      } else if (drRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [240, 245, 255];
        data.cell.styles.textColor = [30, 50, 150];
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      } else if (crRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [245, 255, 245];
        data.cell.styles.textColor = [20, 100, 40];
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      } else if (dayTotalRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [230, 236, 255];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [30, 30, 150];
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      } else if (closingBalRows.includes(rowIdx)) {
        data.cell.styles.fillColor = [225, 245, 225];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [20, 100, 20];
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      }
    },
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('DayBook', society));
}

export function generateTradingAccountPDF(
  data: {
    salesItems:        { name: string; amount: number }[];
    closingStockItems: { name: string; amount: number }[];
    openingStockItems: { name: string; amount: number }[];
    purchaseItems:     { name: string; amount: number }[];
    directExpItems:    { name: string; amount: number }[];
    totalSales: number; totalClosingStock: number;
    totalOpeningStock: number; totalPurchases: number; totalDirectExp: number;
    grossProfit: number;
  },
  society: SocietySettings
) {
  const doc = new jsPDF('landscape');
  const { startY, font } = addHeader(doc, 'Trading Account', society, `Financial Year: ${society.financialYear}`, { reportCode: 'TA' });

  const isProfit  = data.grossProfit >= 0;
  // A direct-expense ledger in credit (recovery / reversal) is shown as a positive credit-side line instead of a
  // negative debit line. Gross profit is the net and does not change; both sides grow by the same amount.
  const directSplit = splitNegativeLines(data.directExpItems, '(credit balance in expense A/c)');
  const directExpPrinted = data.totalDirectExp + directSplit.movedTotal;
  const grandTotal = Math.abs(data.grossProfit) +
    (isProfit
      ? data.totalOpeningStock + data.totalPurchases + directExpPrinted
      : data.totalSales + data.totalClosingStock + directSplit.movedTotal);

  // ── Dr side (left) ────────────────────────────────────────────────────────
  const drBody: (string | { content: string; styles: object })[][] = [];

  if (data.openingStockItems.length > 0) {
    drBody.push([{ content: 'Opening Stock', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    data.openingStockItems.forEach(i => drBody.push([`  ${i.name}`, fmt(i.amount)]));
    drBody.push([{ content: 'Total Opening Stock', styles: { fontStyle: 'bold' } }, fmt(data.totalOpeningStock)]);
  }

  if (data.purchaseItems.length > 0) {
    drBody.push([{ content: 'Purchases', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    data.purchaseItems.forEach(i => drBody.push([`  ${i.name}`, fmt(i.amount)]));
    drBody.push([{ content: 'Total Purchases', styles: { fontStyle: 'bold' } }, fmt(data.totalPurchases)]);
  }

  if (directSplit.kept.length > 0) {
    drBody.push([{ content: 'Direct Expenses', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    directSplit.kept.forEach(i => drBody.push([`  ${i.name}`, fmt(i.amount)]));
    drBody.push([{ content: 'Total Direct Expenses', styles: { fontStyle: 'bold' } }, fmt(directSplit.kept.reduce((t, i) => t + i.amount, 0))]);
  }

  if (isProfit && data.grossProfit > 0) {
    drBody.push([{ content: 'Gross Profit (to I&E Account)', styles: { fontStyle: 'bold', textColor: [25, 135, 84] } }, fmt(data.grossProfit)]);
  }

  // ── Cr side (right) ───────────────────────────────────────────────────────
  const crBody: (string | { content: string; styles: object })[][] = [];

  if (data.salesItems.length > 0) {
    // A sales ledger in debit (sales returns) is shown as "Less: Sales Returns" under Gross Sales, giving Net Sales
    // (NABARD CAS Annexure II: Sales, less Sales Returns, Net Sales). Net Sales equals the old single total.
    const salesSplit = splitNegativeLines(data.salesItems, '');
    crBody.push([{ content: 'Sales (Trading Income)', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    salesSplit.kept.forEach(i => crBody.push([`  ${i.name}`, fmt(i.amount)]));
    if (salesSplit.moved.length > 0) {
      crBody.push([{ content: 'Gross Sales', styles: { fontStyle: 'bold' } }, fmt(data.totalSales + salesSplit.movedTotal)]);
      crBody.push([{ content: 'Less: Sales Returns / debit balances in sales accounts', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
      salesSplit.moved.forEach(i => crBody.push([`  ${i.name}`, `(${fmt(i.amount)})`]));
      crBody.push([{ content: 'Net Sales', styles: { fontStyle: 'bold' } }, fmt(data.totalSales)]);
    } else {
      crBody.push([{ content: 'Total Sales', styles: { fontStyle: 'bold' } }, fmt(data.totalSales)]);
    }
  }

  if (data.closingStockItems.length > 0) {
    crBody.push([{ content: 'Closing Stock', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    data.closingStockItems.forEach(i => crBody.push([`  ${i.name}`, fmt(i.amount)]));
    crBody.push([{ content: 'Total Closing Stock', styles: { fontStyle: 'bold' } }, fmt(data.totalClosingStock)]);
  }

  if (directSplit.moved.length > 0) {
    crBody.push([{ content: 'Recoveries / credit balances in expense accounts', styles: { fontStyle: 'bold', fillColor: [245, 245, 245] } }, '']);
    directSplit.moved.forEach(i => crBody.push([`  ${i.name}`, fmt(i.amount)]));
    crBody.push([{ content: 'Total Recoveries', styles: { fontStyle: 'bold' } }, fmt(directSplit.movedTotal)]);
  }

  if (!isProfit) {
    crBody.push([{ content: 'Gross Loss (to I&E Account)', styles: { fontStyle: 'bold', textColor: [220, 53, 69] } }, fmt(Math.abs(data.grossProfit))]);
  }

  // Render Dr table (left half)
  autoTable(doc, {
    startY,
    margin: { left: 15, right: 155 },
    head: [['Debit (Dr)', 'Amount']],
    body: drBody.length > 0 ? drBody : [['No entries', '']],
    foot: [['Grand Total', fmt(grandTotal)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [220, 53, 69], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 30 } },
    didParseCell: rightAlignAmountColumns(1),
  });
  const taDrFinalY = (doc as any).lastAutoTable.finalY;

  // Render Cr table (right half)
  autoTable(doc, {
    startY,
    margin: { left: 151, right: 15 },
    head: [['Credit (Cr)', 'Amount']],
    body: crBody.length > 0 ? crBody : [['No entries', '']],
    foot: [['Grand Total', fmt(grandTotal)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [25, 135, 84], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right', cellWidth: 30 } },
    didParseCell: rightAlignAmountColumns(1),
  });

  // G8 FIX: Use standardized signature block — use max of both tables to avoid overlap
  const finalY = Math.max(taDrFinalY, (doc as any).lastAutoTable.finalY) + 10;
  const taSig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary', 'Chairman'], finalY,
    'Certified that the above Trading Account has been prepared from the Books of Account of the Society.',
    [taSig.accountant, taSig.secretary, taSig.president]
  );

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('TradingAccount', society));
}

export function generateSalarySlipPDF(
  record: SalaryRecord,
  employee: Employee,
  society: SocietySettings
): void {
  const doc = new jsPDF({ orientation: 'portrait', format: 'a5' });
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const cx = pageW / 2;

  // ── Header ──────────────────────────────────────────────────────────────
  doc.setFontSize(13);
  doc.setFont(font, 'bold');
  doc.text(society.name, cx, 14, { align: 'center' });
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.text(`Reg. No: ${society.registrationNo}  |  ${society.address}`, cx, 20, { align: 'center' });
  doc.setFontSize(11);
  doc.setFont(font, 'bold');
  doc.text('SALARY SLIP', cx, 28, { align: 'center' });
  doc.setDrawColor(41, 82, 163);
  doc.setLineWidth(0.5);
  doc.line(10, 31, pageW - 10, 31);

  // ── Slip meta ────────────────────────────────────────────────────────────
  const [yr, mo] = record.month.split('-');
  const monthName = new Date(Number(yr), Number(mo) - 1, 1)
    .toLocaleString('en-IN', { month: 'long', year: 'numeric' });

  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.text(`Slip No: ${record.slipNo}`, 12, 37);
  doc.text(`Month: ${monthName}`, cx, 37, { align: 'center' });
  doc.text(`Date: ${record.isPaid && record.paidDate ? fmtDate(record.paidDate) : fmtDate(record.createdAt)}`, pageW - 12, 37, { align: 'right' });

  // ── Employee details box ─────────────────────────────────────────────────
  doc.setDrawColor(200, 200, 200);
  doc.setLineWidth(0.3);
  doc.rect(10, 40, pageW - 20, 27);

  doc.setFont(font, 'bold');
  doc.setFontSize(8);
  doc.text('Employee Details', 13, 46);
  doc.setFont(font, 'normal');
  doc.text(`Emp No : ${employee.empNo}`, 13, 52);
  doc.text(`Name   : ${employee.name}`, 13, 57);
  doc.text(`PAN    : ${employee.pan || '-'}`, 13, 62);
  doc.text(`Designation: ${employee.designation}`, cx + 5, 52);
  doc.text(`Join Date  : ${fmtDate(employee.joinDate)}`, cx + 5, 57);
  doc.text(`UAN: ${employee.uan || '-'}   ESI No: ${employee.esiNo || '-'}`, cx + 5, 62);

  // ── Earnings & Deductions table ──────────────────────────────────────────
  // Every figure is the SAVED slip (the same numbers its accrual voucher books). When the statutory breakdown is
  // present each deduction gets its own line; an older slip with only a lump `deductions` shows that one line.
  const gross = (record.basicSalary || 0) + (record.allowances || 0);
  const pfE = record.pfEmployee || 0, esiE = record.esiEmployee || 0, pt = record.pt || 0, tds = record.tds || 0;
  const itemised = pfE + esiE + pt + tds;
  const otherDed = Math.max(0, Math.round(((record.deductions || 0) - itemised) * 100) / 100);
  const dedLines: [string, number][] = itemised > 0
    ? ([['Provident Fund (PF)', pfE], ['ESI', esiE], ['Professional Tax', pt], ['Income Tax (TDS)', tds], ['Other', otherDed]] as [string, number][]).filter(([, v]) => v > 0)
    : [['Deductions', record.deductions || 0]];
  const earnLines: [string, number][] = [['Basic Salary', record.basicSalary || 0], ['Allowances', record.allowances || 0]];
  const rows = Math.max(earnLines.length, dedLines.length);
  const body: string[][] = [];
  for (let i = 0; i < rows; i++) {
    const e = earnLines[i], d = dedLines[i];
    body.push([e ? e[0] : '', e ? fmt(e[1]) : '', d ? d[0] : '', d ? fmt(d[1]) : '']);
  }
  body.push(['Gross Salary', fmt(gross), 'Total Deductions', fmt(record.deductions || 0)]);
  autoTable(doc, {
    startY: 71,
    head: [['Earnings', 'Amount (Rs.)', 'Deductions', 'Amount (Rs.)']],
    body,
    foot: [['Net Salary Payable', '', '', fmt(record.netSalary)]],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold', fontSize: 8 },
    footStyles: { fillColor: [240, 248, 240], textColor: [0, 100, 0], fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right' }, 3: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(1, 3),
  });

  // ── Payment info ─────────────────────────────────────────────────────────
  const afterTableY = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  const payMode = { cash: 'Cash', bank: 'Bank Transfer', credit: 'Credit' }[record.paymentMode] ?? record.paymentMode;
  doc.text(`Payment Mode: ${payMode}`, 12, afterTableY);
  const statusText = record.isPaid
    ? `Status: PAID${record.paidDate ? '  on ' + fmtDate(record.paidDate) : ''}`
    : 'Status: PENDING';
  doc.setFont(font, 'bold');
  doc.text(statusText, pageW - 12, afterTableY, { align: 'right' });
  doc.setFont(font, 'normal');
  let infoY = afterTableY + 5;
  const words = doc.splitTextToSize(`In words: ${_numToWordsIN(record.netSalary || 0)}`, pageW - 24) as string[];
  doc.text(words, 12, infoY);
  infoY += words.length * 4;
  const erPf = record.pfEmployer || 0, erEsi = record.esiEmployer || 0;
  if (erPf + erEsi > 0) {
    // Employer contributions are not deducted from the employee — shown for information (they are in the books).
    doc.setTextColor(90);
    doc.text(`Employer contribution (not deducted): PF ${fmt(erPf)}${erEsi > 0 ? `  ·  ESI ${fmt(erEsi)}` : ''}`, 12, infoY);
    doc.setTextColor(0);
    infoY += 4;
  }
  if (employee.bankAccount) {
    doc.text(`Bank A/c: ${employee.bankAccount}`, 12, infoY);
    infoY += 4;
  }

  // ── Signature block ──────────────────────────────────────────────────────
  const sigY = infoY + 16;
  doc.setDrawColor(150, 150, 150);
  doc.setLineWidth(0.3);
  doc.line(15, sigY, 55, sigY);
  doc.line(pageW - 55, sigY, pageW - 15, sigY);
  doc.setFont(font, 'normal');
  doc.setFontSize(7);
  doc.text('Employee Signature', 35, sigY + 4, { align: 'center' });
  doc.text('Authorized Signatory', pageW - 35, sigY + 4, { align: 'center' });

  doc.save(`SalarySlip_${employee.empNo}_${record.month}.pdf`);
}

// ── GST Summary PDF ───────────────────────────────────────────────────────────

interface GstSlabRow {
  rate: number;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  count: number;
}

interface GstTotals {
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  grand: number;
}

interface GstSummaryPDFParams {
  society: SocietySettings;
  fromDate: string;
  toDate: string;
  outputByRate: GstSlabRow[];
  outputTotals: GstTotals;
  itcByRate: GstSlabRow[];
  itcTotals: GstTotals;
  netCgst: number;
  netSgst: number;
  netIgst: number;
  netGst: number;
  language: string;
}

export function generateGstSummaryPDF(params: GstSummaryPDFParams): void {
  const { society, fromDate, toDate, outputByRate, outputTotals, itcByRate, itcTotals, netCgst, netSgst, netIgst, netGst } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const font = setupFont(doc);
  const { startY } = addHeader(doc, 'GST Summary Report', society, `Period: ${fmtDate(fromDate)} to ${fmtDate(toDate)}`, { reportCode: 'GSR' });

  let y = startY + 4;

  // ── Output Tax section ───────────────────────────────────────────────────
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text('Part A — Output Tax (Sales)', 15, y);
  y += 2;

  const outRows = outputByRate.map(r => [
    `${r.rate.toFixed(1)}%`,
    String(r.count),
    fmt(r.taxableAmount),
    fmt(r.cgst),
    fmt(r.sgst),
    fmt(r.igst),
    fmt(r.total),
  ]);
  outRows.push([
    'Grand Total', String(outputByRate.reduce((s, r) => s + r.count, 0)),
    fmt(outputTotals.taxable), fmt(outputTotals.cgst), fmt(outputTotals.sgst), fmt(outputTotals.igst), fmt(outputTotals.tax),
  ]);

  autoTable(doc, {
    startY: y,
    head: [['GST Rate', 'Bills', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total GST']],
    body: outRows,
    styles: { fontSize: 8, font },
    headStyles: { fillColor: [34, 197, 94], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [240, 240, 240], fontStyle: 'bold' },
    columnStyles: {
      2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' },
      5: { halign: 'right' }, 6: { halign: 'right' },
    },
    didParseCell(data) {
      if (data.row.index === outRows.length - 1) {
        data.cell.styles.fillColor = [220, 252, 231];
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  y = (doc as any).lastAutoTable.finalY + 8;

  // ── ITC section ──────────────────────────────────────────────────────────
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text('Part B — Input Tax Credit (Purchases)', 15, y);
  y += 2;

  const itcRows = itcByRate.map(r => [
    `${r.rate.toFixed(1)}%`,
    String(r.count),
    fmt(r.taxableAmount),
    fmt(r.cgst),
    fmt(r.sgst),
    fmt(r.igst),
    fmt(r.total),
  ]);
  itcRows.push([
    'Grand Total', String(itcByRate.reduce((s, r) => s + r.count, 0)),
    fmt(itcTotals.taxable), fmt(itcTotals.cgst), fmt(itcTotals.sgst), fmt(itcTotals.igst), fmt(itcTotals.tax),
  ]);

  autoTable(doc, {
    startY: y,
    head: [['GST Rate', 'Bills', 'Taxable Value', 'CGST (ITC)', 'SGST (ITC)', 'IGST (ITC)', 'Total ITC']],
    body: itcRows,
    styles: { fontSize: 8, font },
    headStyles: { fillColor: [59, 130, 246], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' },
      5: { halign: 'right' }, 6: { halign: 'right' },
    },
    didParseCell(data) {
      if (data.row.index === itcRows.length - 1) {
        data.cell.styles.fillColor = [219, 234, 254];
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  y = (doc as any).lastAutoTable.finalY + 8;

  // ── Net GST Statement ────────────────────────────────────────────────────
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text('Part C — Net GST Liability Statement', 15, y);
  y += 2;

  const isPayable = netGst >= 0;
  const netLabel = isPayable ? 'Net GST Payable' : 'Net GST Refundable';

  autoTable(doc, {
    startY: y,
    head: [['Particulars', 'CGST (Rs.)', 'SGST (Rs.)', 'IGST (Rs.)', 'Total GST (Rs.)']],
    body: [
      ['Output Tax (GST on Sales)', fmt(outputTotals.cgst), fmt(outputTotals.sgst), fmt(outputTotals.igst), fmt(outputTotals.tax)],
      ['Less: Input Tax Credit', `(${fmt(itcTotals.cgst)})`, `(${fmt(itcTotals.sgst)})`, `(${fmt(itcTotals.igst)})`, `(${fmt(itcTotals.tax)})`],
      [netLabel, fmt(Math.abs(netCgst)), fmt(Math.abs(netSgst)), fmt(Math.abs(netIgst)), fmt(Math.abs(netGst))],
    ],
    styles: { fontSize: 8, font },
    headStyles: { fillColor: [100, 116, 139], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' },
    },
    didParseCell(data) {
      if (data.row.index === 2) {
        data.cell.styles.fillColor = isPayable ? [254, 226, 226] : [237, 233, 254];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = isPayable ? [185, 28, 28] : [109, 40, 217];
      }
    },
  });

  y = (doc as any).lastAutoTable.finalY + 6;

  // Footer note
  doc.setFont(font, 'italic');
  doc.setFontSize(7);
  doc.setTextColor(120, 120, 120);
  doc.text('Note: This report is for internal accounting purposes only. Verify with GSTN portal before filing returns.', 15, y);

  const sigY = y + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary', 'Authorized Signatory'], sigY, undefined,
    [sig.accountant, sig.secretary, sig.president]);

  addPageNumbers(doc, font, society?.name);
  const dateStr = new Date().toISOString().split('T')[0];
  doc.save(pdfFileName('GSTSummary', society, fromDate, toDate));
}


// ── Budget vs Actual PDF ─────────────────────────────────────────────────────

interface BudgetRow { name: string; budget: number; actual: number; varPct: number; status: string }

export function generateBudgetPDF(params: {
  incomeRows: BudgetRow[];
  expenseRows: BudgetRow[];
  totalBudgetIncome: number; totalActualIncome: number;
  totalBudgetExpense: number; totalActualExpense: number;
  society: SocietySettings; fy: string;
}): void {
  const { incomeRows, expenseRows, totalBudgetIncome, totalActualIncome, totalBudgetExpense, totalActualExpense, society, fy } = params;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const { startY, font } = addHeader(doc, 'Budget vs Actual', society, `Financial Year: ${fy}`, { reportCode: 'BVA' });

  const fmtN = (n: number) => fmt(n);
  const buildBody = (rows: BudgetRow[]) =>
    rows.map(r => [r.name, fmtN(r.budget), fmtN(r.actual), `${r.varPct.toFixed(1)}%`, r.status]);

  const tableOpts = (headColor: [number, number, number], bodyData: BudgetRow[], totalBudget: number, totalActual: number, y: number) => ({
    startY: y,
    head: [['Account', 'Budget (Rs.)', 'Actual (Rs.)', 'Var %', 'Status']],
    body: buildBody(bodyData),
    foot: [['Total', fmtN(totalBudget), fmtN(totalActual), '', '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: headColor, textColor: 255, fontStyle: 'bold' as const },
    footStyles: { fillColor: [41, 82, 163] as [number, number, number], textColor: 255, fontStyle: 'bold' as const },
    alternateRowStyles: { fillColor: [248, 250, 253] as [number, number, number] },
    columnStyles: { 1: { halign: 'right' as const }, 2: { halign: 'right' as const }, 3: { halign: 'right' as const } },
    didParseCell: rightAlignAmountColumns(1, 2, 3),
  });

  // Income section
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text('Income', 15, startY);
  autoTable(doc, tableOpts([39, 174, 96], incomeRows, totalBudgetIncome, totalActualIncome, startY + 3));

  // Expense section
  const y2 = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  doc.text('Expenses', 15, y2);
  autoTable(doc, tableOpts([192, 57, 43], expenseRows, totalBudgetExpense, totalActualExpense, y2 + 3));

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary', 'Chairman'], sigY,
    'Certified that the above Budget vs Actual statement has been prepared from the Books of Account of the Society.',
    [sig.accountant, sig.secretary, sig.president]
  );

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('BudgetVsActual', society));
}


// ── Sale Register PDF ────────────────────────────────────────────────────────

export function generateSaleRegisterPDF(
  sales: { saleNo: string; date: string; customerName: string; netAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; taxAmount: number; grandTotal: number; paymentMode: string }[],
  totals: { netAmount: number; cgst: number; sgst: number; igst: number; taxAmount: number; grandTotal: number },
  society: SocietySettings, _language: string, fromDate?: string, toDate?: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const subtitle = fromDate && toDate ? `${fmtDate(fromDate)} to ${fmtDate(toDate)}` : `FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Sale Register', society, subtitle, { reportCode: 'SR' });

  autoTable(doc, {
    startY: startY + 2,
    head: [['#', 'Invoice No', 'Date', 'Customer', 'Taxable (Rs.)', 'CGST', 'SGST', 'IGST', 'Tax Total', 'Grand Total', 'Payment']],
    body: sales.map((s, i) => [
      String(i + 1), s.saleNo, fmtDate(s.date), s.customerName,
      fmt(s.netAmount), s.cgstAmount > 0 ? fmt(s.cgstAmount) : '—', s.sgstAmount > 0 ? fmt(s.sgstAmount) : '—',
      s.igstAmount > 0 ? fmt(s.igstAmount) : '—', fmt(s.taxAmount), fmt(s.grandTotal), s.paymentMode,
    ]),
    foot: [['', '', '', 'Total', fmt(totals.netAmount), fmt(totals.cgst), fmt(totals.sgst), fmt(totals.igst), fmt(totals.taxAmount), fmt(totals.grandTotal), '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(4, 5, 6, 7, 8, 9),
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined, [sig.accountant, sig.secretary, sig.president]);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('SaleRegister', society, fromDate, toDate));
}


// ── Purchase Register PDF ────────────────────────────────────────────────────

export function generatePurchaseRegisterPDF(
  purchases: { purchaseNo: string; date: string; supplierName: string; netAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; taxAmount: number; tdsAmount: number; grandTotal: number; paymentMode: string }[],
  totals: { netAmount: number; cgst: number; sgst: number; igst: number; taxAmount: number; tds: number; grandTotal: number },
  society: SocietySettings, _language: string, fromDate?: string, toDate?: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const subtitle = fromDate && toDate ? `${fmtDate(fromDate)} to ${fmtDate(toDate)}` : `FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Purchase Register', society, subtitle, { reportCode: 'PR' });

  autoTable(doc, {
    startY: startY + 2,
    head: [['#', 'Bill No', 'Date', 'Supplier', 'Taxable (Rs.)', 'CGST', 'SGST', 'IGST', 'Tax Total', 'TDS', 'Grand Total', 'Payment']],
    body: purchases.map((p, i) => [
      String(i + 1), p.purchaseNo, fmtDate(p.date), p.supplierName,
      fmt(p.netAmount), p.cgstAmount > 0 ? fmt(p.cgstAmount) : '—', p.sgstAmount > 0 ? fmt(p.sgstAmount) : '—',
      p.igstAmount > 0 ? fmt(p.igstAmount) : '—', fmt(p.taxAmount),
      (p.tdsAmount || 0) > 0 ? fmt(p.tdsAmount) : '—', fmt(p.grandTotal), p.paymentMode,
    ]),
    foot: [['', '', '', 'Total', fmt(totals.netAmount), fmt(totals.cgst), fmt(totals.sgst), fmt(totals.igst), fmt(totals.taxAmount), fmt(totals.tds), fmt(totals.grandTotal), '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [194, 65, 12], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right' }, 10: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(4, 5, 6, 7, 8, 9, 10),
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY, undefined, [sig.accountant, sig.secretary, sig.president]);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('PurchaseRegister', society, fromDate, toDate));
}


// ── Member / Non-member Turnover PDF ─────────────────────────────────────────
// Same figures as the /member-turnover page (lib/memberTurnover). Two tables: purchases (bought from) and sales
// (sold to); the nominal / associate column only when it is used. English only, like the other register PDFs.

type TurnoverPdfSide = {
  rows: { accountId: string; accountName: string; member: number; nominal: number; nonMember: number; total: number }[];
  totals: { member: number; nominal: number; nonMember: number; total: number };
  bills: { member: number; nominal: number; nonMember: number };
};

export function generateMemberTurnoverPDF(
  data: { purchases: TurnoverPdfSide; sales: TurnoverPdfSide; unmatchedMemberBills: number },
  society: SocietySettings, fromDate?: string, toDate?: string,
): void {
  const doc = new jsPDF({ orientation: 'portrait' });
  const subtitle = fromDate && toDate ? `${fmtDate(fromDate)} to ${fmtDate(toDate)}` : `FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Member / Non-member Turnover', society, subtitle, { reportCode: 'MNT' });
  const showNominal = data.sales.totals.nominal !== 0 || data.purchases.totals.nominal !== 0;
  const dash = (n: number) => (n ? fmt(n) : '—');
  const share = (t: TurnoverPdfSide['totals']) => (t.total > 0 ? `${Math.round((t.member / t.total) * 1000) / 10}%` : '0%');

  const table = (title: string, s: TurnoverPdfSide, y: number): number => {
    doc.setFont(font, 'bold'); doc.setFontSize(10);
    doc.text(title, 14, y);
    doc.setFont(font, 'normal'); doc.setFontSize(8);
    const billLine = `Members' share: ${share(s.totals)} · bills — members ${s.bills.member}, non-members ${s.bills.nonMember}` +
      (s.bills.nominal ? `, nominal/associate ${s.bills.nominal}` : '');
    doc.text(billLine, doc.internal.pageSize.getWidth() - 14, y, { align: 'right' });
    const head = ['Account', 'Members', ...(showNominal ? ['Nominal / associate'] : []), 'Non-members', 'Total'];
    const amountCols = head.map((_, i) => i).filter(i => i > 0);
    autoTable(doc, {
      startY: y + 3,
      head: [head],
      body: s.rows.length
        ? s.rows.map(r => [`${r.accountId} · ${r.accountName}`, dash(r.member), ...(showNominal ? [dash(r.nominal)] : []), dash(r.nonMember), fmt(r.total)])
        : [['Nothing recorded in this period', '', ...(showNominal ? [''] : []), '', '']],
      foot: [['Total', dash(s.totals.member), ...(showNominal ? [dash(s.totals.nominal)] : []), dash(s.totals.nonMember), fmt(s.totals.total)]],
      styles: { fontSize: 8, cellPadding: 2, font },
      headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 253] },
      columnStyles: Object.fromEntries(amountCols.map(i => [i, { halign: 'right' as const }])),
      didParseCell: rightAlignAmountColumns(...amountCols),
    });
    return (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  };

  let y = table('Purchases — bought from', data.purchases, startY + 4);
  y = table('Sales — sold to', data.sales, y);

  doc.setFont(font, 'normal'); doc.setFontSize(7.5);
  const notes = [
    'Taxable value (after discount, before GST), account-wise. Returns are subtracted in the class of their original bill; deleted bills are left out.',
    'Nominal and associate members are a separate column — whether they count for the income-tax deduction (Income-tax Act 2025 s.149) is for the auditor to decide. This report does not compute the deduction.',
    ...(data.unmatchedMemberBills ? [`${data.unmatchedMemberBills} bill(s) name a member no longer in the member list; they are counted as members.`] : []),
    'MSP / government procurement lots are not in this report.',
  ];
  const width = doc.internal.pageSize.getWidth() - 28;
  for (const n of notes) {
    const lines = doc.splitTextToSize(n, width);
    if (y + lines.length * 4 > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 20; }
    doc.text(lines, 14, y);
    y += lines.length * 4 + 1;
  }

  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], y + 6, undefined, [sig.accountant, sig.secretary, sig.president]);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('MemberTurnover', society, fromDate, toDate));
}


// ── Godown Shortage / Excess Register PDF ────────────────────────────────────
// Same figures as the /godown-shortage page (lib/godownShortage): the adjustments with their reason, then the dues
// of each person a shortage was booked to. English only, like the other register PDFs — build `data` with hi=false.

export function generateGodownShortagePDF(
  data: ShortageRegister, society: SocietySettings, fromDate?: string, toDate?: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const subtitle = fromDate && toDate ? `${fmtDate(fromDate)} to ${fmtDate(toDate)}` : `FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, 'Godown Shortage / Excess Register', society, subtitle, { reportCode: 'GSR' });
  const dash = (n: number) => (n ? fmt(n) : '—');
  const t = data.totals;
  doc.setFont(font, 'normal'); doc.setFontSize(8.5);
  doc.text(`Decrease ${dash(t.decreaseValue)} · Excess ${dash(t.increaseValue)} · Recoverable shortage ${dash(t.recoverableValue)} · Outstanding from persons ${dash(t.outstanding)}`, 14, startY + 2);

  autoTable(doc, {
    startY: startY + 6,
    head: [['Date', 'Item', 'Godown', 'Qty', 'Value', 'Reason', 'Responsible person', 'Voucher']],
    body: data.rows.length
      ? data.rows.map(r => [fmtDate(r.date), r.itemName, r.godownName || '—', `${r.qty > 0 ? '+' : ''}${r.qty} ${r.unit}`.trim(), fmt(r.value),
          reasonLabel(r.reason, false) + (r.reversed ? ' (cancelled)' : ''), r.person || '—', r.voucherNo || '—'])
      : [['No manual adjustment in this period', '', '', '', '', '', '', '']],
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(3, 4),
  });
  let y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;

  if (data.persons.length) {
    if (y > doc.internal.pageSize.getHeight() - 50) { doc.addPage(); y = 20; }
    doc.setFont(font, 'bold'); doc.setFontSize(10);
    doc.text('Dues from persons (Shortage Recoverable)', 14, y);
    autoTable(doc, {
      startY: y + 3,
      head: [['Person', 'Booked', 'Recovered / written off', 'Outstanding']],
      body: data.persons.map(p => [p.name, dash(p.booked), dash(p.cleared), fmt(p.outstanding)]),
      foot: [['Total', '', '', fmt(t.outstanding)]],
      styles: { fontSize: 8, cellPadding: 2, font },
      headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
      didParseCell: rightAlignAmountColumns(1, 2, 3),
    });
    y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  }

  doc.setFont(font, 'normal'); doc.setFontSize(7.5);
  const notes = [
    'A recoverable shortage posts: the person\'s ledger Dr / Sales by Shortage Cr, at weighted-average cost. Closing stock falls by the same value, so gross profit does not change (HAFED Accounts Manual, para 10.20).',
    'Normal loss, damage and excess post no voucher — they stay inside closing stock. Dues are as at the end date.',
  ];
  const width = doc.internal.pageSize.getWidth() - 28;
  for (const n of notes) {
    const lines = doc.splitTextToSize(n, width);
    if (y + lines.length * 4 > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 20; }
    doc.text(lines, 14, y);
    y += lines.length * 4 + 1;
  }

  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], y + 6, undefined, [sig.accountant, sig.secretary, sig.president]);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('GodownShortage', society, fromDate, toDate));
}


// ── Cheque Issue / Collection Register PDF ───────────────────────────────────
// HAFED Proformas IV/1 and IV/2. The two "Initials" columns stay blank, to be signed on the printed copy.
// English only — build `rows` with hi=false.

export function generateChequeRegisterPDF(
  kind: 'issued' | 'received', rows: ChequeRow[], society: SocietySettings, fromDate?: string, toDate?: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const title = kind === 'issued' ? 'Cheque Issue Register' : 'Cheque Collection Register';
  const subtitle = fromDate && toDate ? `${fmtDate(fromDate)} to ${fmtDate(toDate)}` : `FY: ${society.financialYear}`;
  const { startY, font } = addHeader(doc, title, society, subtitle, { reportCode: kind === 'issued' ? 'CQI' : 'CQR' });
  const head = kind === 'issued'
    ? ['Sr.', 'Date', 'Cheque No.', 'Drawn in favour of', 'Bank', 'Amount', 'Presented on', 'Cashier', 'Officer']
    : ['Sr.', 'Date', 'Cheque / DD No. & date', 'Received from', 'Deposited in', 'Amount', 'Cashier', 'Officer', 'Realised on'];
  const body = rows.length
    ? rows.map(r => {
        const cleared = r.cleared ? (r.clearedDate ? fmtDate(r.clearedDate) : 'Cleared') : `Pending (${r.daysPending ?? 0} d)`;
        const no = r.chequeDate && kind === 'received' ? `${r.chequeNo} / ${fmtDate(r.chequeDate)}` : r.chequeNo;
        return kind === 'issued'
          ? [String(r.serial), fmtDate(r.date), no, r.party, r.bankName, fmt(r.amount), cleared, '', '']
          : [String(r.serial), fmtDate(r.date), no, r.party, r.bankName, fmt(r.amount), '', '', cleared];
      })
    : [[kind === 'issued' ? 'No cheque issued in this period' : 'No cheque received in this period', '', '', '', '', '', '', '', '']];
  const total = rows.reduce((s, r) => s + r.amount, 0);
  autoTable(doc, {
    startY: startY + 4,
    head: [head],
    body,
    foot: [['', '', '', 'Total', '', fmt(total), '', '', '']],
    styles: { fontSize: 8, cellPadding: 2, font, minCellHeight: 7 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 5: { halign: 'right' }, 7: { cellWidth: 22 }, 8: { cellWidth: kind === 'issued' ? 22 : 26 } },
    didParseCell: rightAlignAmountColumns(5),
  });
  const y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  doc.setFont(font, 'normal'); doc.setFontSize(7.5);
  doc.text(kind === 'issued'
    ? 'HAFED Accounts Manual, para 4.6 / Proforma IV/1. "Presented on" is the date the cheque cleared in the bank reconciliation.'
    : 'HAFED Accounts Manual, para 4.7 / Proforma IV/2. "Realised on" is the date the cheque cleared in the bank reconciliation.', 14, y);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(kind === 'issued' ? 'ChequeIssueRegister' : 'ChequeCollectionRegister', society, fromDate, toDate));
}


// ── Physical Stock Verification certificate PDF ──────────────────────────────
// One count (HAFED Accounts Manual 10.20, Annexure XV/1): book vs counted quantity per item, the differences with
// their reason, and the verifier's certificate. A certificate is signed to be valid, so it uses the document
// signature block (never hidden by the society's report-signature setting). English only — pass hi=false lines.

export function generateStockVerificationPDF(
  v: StockVerification, society: SocietySettings, placeName: string, certificate: string,
): void {
  const doc = new jsPDF({ orientation: 'portrait' });
  const { startY, font } = addHeader(doc, 'Physical Stock Verification', society, `${v.verificationNo} · ${fmtDate(v.date)} · ${placeName}`, { reportCode: 'PSV' });
  const t = countTotals(v.lines);
  doc.setFont(font, 'normal'); doc.setFontSize(8.5);
  doc.text(`Items counted ${t.counted} · differing ${t.differing} · short ${t.shortValue ? fmt(t.shortValue) : '—'} · excess ${t.excessValue ? fmt(t.excessValue) : '—'}`, 14, startY + 2);
  const q = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  autoTable(doc, {
    startY: startY + 6,
    head: [['Item', 'Unit', 'Book qty', 'Counted', 'Difference', 'Value', 'Reason / person']],
    body: v.lines.map(l => [l.itemName, l.unit, q(l.bookQty), q(l.physicalQty), l.diff ? `${l.diff > 0 ? '+' : ''}${q(l.diff)}` : '—', l.diff ? fmt(l.value) : '—',
      l.diff ? `${reasonLabel(l.reason, false)}${l.person ? ` — ${l.person}` : ''}${l.posted === false ? ' (not posted)' : ''}` : '']),
    styles: { fontSize: 8, cellPadding: 2, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(2, 3, 4, 5),
  });
  let y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  doc.setFont(font, 'normal'); doc.setFontSize(9);
  const width = doc.internal.pageSize.getWidth() - 28;
  for (const para of [certificate, ...(v.remarks ? [`Remarks: ${v.remarks}`] : [])]) {
    const lines = doc.splitTextToSize(para, width);
    if (y + lines.length * 4.5 > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); y = 20; }
    doc.text(lines, 14, y);
    y += lines.length * 4.5 + 3;
  }
  const sig = getSignatoryNames(society);
  addDocumentSignatureBlock(doc, font, ['Verified by', 'Secretary / Manager'], y + 6, undefined, [v.designation ? `${v.verifiedBy} (${v.designation})` : v.verifiedBy, sig.secretary]);
  addPageNumbers(doc, font, society?.name);
  // The count's number goes in the scope part of the name (the type part keeps letters only): …_PV-3_2026-11-24_…
  doc.save(pdfFileName('StockVerification', society, undefined, undefined, `${v.verificationNo.replace(/\//g, '-')}_${v.date}`));
}


// ── Closing Stock Report PDF — Category-wise grouped ────────────────────────

export interface ClosingStockItemRow {
  name: string; unit: string; stockGroup: string;
  openingQty: number; openingValue: number;
  purchaseQty: number; purchaseValue: number;
  salesReturnQty: number; salesReturnValue: number;
  saleQty: number; saleValue: number;
  purchaseReturnQty: number; purchaseReturnValue: number;
  closingQty: number; closingValue: number;
}

export interface ClosingStockGroupTotals {
  openingValue: number; purchaseValue: number; salesReturnValue: number;
  saleValue: number; purchaseReturnValue: number; closingValue: number;
}

export function generateClosingStockPDF(
  groups: { group: string; items: ClosingStockItemRow[]; openingValue: number; purchaseValue: number; salesReturnValue: number; saleValue: number; purchaseReturnValue: number; closingValue: number }[],
  grandTotals: ClosingStockGroupTotals,
  society: SocietySettings, _language: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'Closing Stock Report', society,
    `Financial Year: ${society.financialYear} | As at 31st March`,
    { reportCode: 'CSR' });

  const fQ = (n: number) => n > 0 ? n.toFixed(2) : '';
  const fV = (n: number) => n > 0 ? fmt(n) : '';

  // Build body rows: group headers (bold) + item rows (indented).
  // Six flows: Opening | Purchase | Sales Return | Sale | Purchase Return | Closing (Qty, Value each).
  const body: string[][] = [];
  const groupRowIndices: number[] = [];

  groups.forEach(g => {
    groupRowIndices.push(body.length);
    // Group header row — show only values, not qty
    body.push([g.group, '', '', fV(g.openingValue), '', fV(g.purchaseValue), '', fV(g.salesReturnValue), '', fV(g.saleValue), '', fV(g.purchaseReturnValue), '', fV(g.closingValue)]);

    g.items.forEach(r => {
      body.push([
        `  ${r.name}`, r.unit,
        fQ(r.openingQty), fV(r.openingValue),
        fQ(r.purchaseQty), fV(r.purchaseValue),
        fQ(r.salesReturnQty), fV(r.salesReturnValue),
        fQ(r.saleQty), fV(r.saleValue),
        fQ(r.purchaseReturnQty), fV(r.purchaseReturnValue),
        fQ(r.closingQty), fV(r.closingValue),
      ]);
    });
  });

  autoTable(doc, {
    startY: startY + 2,
    head: [[
      'Particulars', 'Unit',
      'Open Qty', 'Open Val',
      'Purch Qty', 'Purch Val',
      'Sale Ret Qty', 'Sale Ret Val',
      'Sale Qty', 'Sale Val',
      'Purch Ret Qty', 'Purch Ret Val',
      'Close Qty', 'Close Val',
    ]],
    body,
    foot: [['Grand Total', '', '', fV(grandTotals.openingValue), '', fV(grandTotals.purchaseValue), '', fV(grandTotals.salesReturnValue), '', fV(grandTotals.saleValue), '', fV(grandTotals.purchaseReturnValue), '', fV(grandTotals.closingValue)]],
    styles: { fontSize: 6.5, cellPadding: 1.2, font },
    headStyles: { fillColor: [5, 150, 105], textColor: 255, fontStyle: 'bold', fontSize: 6.5 },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    didParseCell: (data) => {
      // Right-align every numeric column across head/body/foot
      if (data.column.index >= 2) data.cell.styles.halign = 'right';
      // Bold group header rows
      if (data.section === 'body' && groupRowIndices.includes(data.row.index)) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [232, 245, 233];
      }
    },
  });

  const sigY = (doc as any).lastAutoTable.finalY + 10;
  const sig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary / Manager', 'President'], sigY,
    'Certified that the above Closing Stock statement is correct as per the physical verification and Books of Account.',
    [sig.accountant, sig.secretary, sig.president]);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('ClosingStockReport', society));
}


// ── Depreciation Schedule PDF ────────────────────────────────────────────────

interface DepCategoryRow {
  category: string;
  label: string;
  assetCount: number;
  totalCost: number;
  openingWDV: number;
  additions: number;
  depRate: string;
  method: string;
  depAmount: number;
  closingWDV: number;
}

interface DepTotals {
  totalCost: number;
  openingWDV: number;
  additions: number;
  deductions: number;
  depAmount: number;
  closingWDV: number;
}

export function generateDepreciationSchedulePDF(
  data: DepCategoryRow[],
  totals: DepTotals,
  society: SocietySettings,
  _language: string,
): void {
  const doc = new jsPDF({ orientation: 'landscape' });
  const { startY, font } = addHeader(doc, 'DEPRECIATION SCHEDULE', society,
    `Financial Year: ${society.financialYear} | As per Income Tax Act / Cooperative Societies Act`,
    { reportCode: 'DEP' }
  );

  const body = data.map(r => [
    r.label,
    String(r.assetCount),
    fmt(r.openingWDV),
    r.additions > 0 ? fmt(r.additions) : '—',
    r.depRate,
    r.method,
    fmt(r.depAmount),
    fmt(r.closingWDV),
  ]);

  autoTable(doc, {
    startY: startY + 2,
    head: [['Category', 'Assets', 'Opening WDV', 'Additions', 'Dep Rate', 'Method', `Dep. (${society.financialYear})`, 'Closing WDV']],
    body,
    foot: [['Total', String(data.reduce((s, r) => s + r.assetCount, 0)),
      fmt(totals.openingWDV), fmt(totals.additions), '', '',
      fmt(totals.depAmount), fmt(totals.closingWDV),
    ]],
    styles: { fontSize: 8, cellPadding: 2.5, font },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 253] },
    columnStyles: {
      1: { halign: 'center' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'center' },
      5: { halign: 'center' },
      6: { halign: 'right' },
      7: { halign: 'right' },
    },
    didParseCell: rightAlignAmountColumns(2, 3, 6, 7),
  });

  const depFinalY = (doc as any).lastAutoTable.finalY + 10;
  const depSig = getSignatoryNames(society);
  addSignatureBlock(doc, font, ['Accountant', 'Secretary', 'Chairman'], depFinalY,
    'Certified that the above Depreciation Schedule has been prepared as per the Books of Account of the Society.',
    [depSig.accountant, depSig.secretary, depSig.president]
  );

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('DepreciationSchedule', society));
}


// ── B-2: Audit Schedules PDF ───────────────────────────────────────────────

import type { ResolvedSchedule, StateAuditFormat } from '@/lib/stateAuditFormats';

export function generateAuditSchedulesPDF(
  schedules: ResolvedSchedule[],
  society: SocietySettings,
  format: StateAuditFormat,
  _language: string,
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.getWidth();
  let y = 16;

  const hasPY = !!(society.previousFinancialYear && society.previousYearBalances && Object.keys(society.previousYearBalances).length > 0);
  const pyYear = society.previousFinancialYear || '';

  const fmtAmt = (n: number): string => {
    if (Math.abs(n) < 0.01) return '—';
    const abs = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(n));
    return n < 0 ? `(${abs})` : abs;
  };

  // Page setup: 14 mm margins, tables use the full width; a schedule starts on the current page if its
  // title + header + two rows fit (autoTable continues it, header repeated, onto the next page).
  const MARGIN = 14;
  const pageH = doc.internal.pageSize.getHeight();
  const BOTTOM = pageH - 18;                  // clear of the footer / page number
  const ensureSpace = (needed: number) => {
    if (y + needed > BOTTOM) { doc.addPage(); y = 16; }
  };

  // Cover page
  doc.setFont(font, 'bold');
  doc.setFontSize(16);
  doc.text('AUDIT SCHEDULES', pageW / 2, y, { align: 'center' }); y += 7;
  doc.setFontSize(10);
  doc.text(`[${format.actName}]`, pageW / 2, y, { align: 'center' }); y += 6;
  if (format.auditFormNumber) {
    doc.text(`Form: ${format.auditFormNumber}`, pageW / 2, y, { align: 'center' }); y += 6;
  }
  doc.setFont(font, 'normal');
  doc.setFontSize(9);
  doc.text(society.name, pageW / 2, y, { align: 'center' }); y += 5;
  doc.text(`Registration No: ${society.registrationNo || 'N/A'}`, pageW / 2, y, { align: 'center' }); y += 5;
  doc.text(`Financial Year: ${society.financialYear}`, pageW / 2, y, { align: 'center' }); y += 5;
  // Same line as the screen (RULE 2): the State's text-checked limits where they exist.
  doc.text(scheduleLimitsLine(society, statutoryLimits(society.state, new Date().toISOString().slice(0, 10)), format, false, ' | '), pageW / 2, y, { align: 'center' }); y += 5;
  doc.text(`Generated: ${preparedOn()}`, pageW / 2, y, { align: 'center' });
  y += 12;

  // Each schedule
  schedules.forEach(sch => {
    const lines = sch.items.filter(i => !i.isTotal);
    const total = sch.items.find(i => i.isTotal);
    // A schedule with nothing in it is one line — "Nil" — not an empty table.
    if (lines.length === 0 && (!total || (Math.abs(total.currentYear) < 0.01 && Math.abs(total.previousYear) < 0.01))) {
      ensureSpace(9);
      doc.setFont(font, 'bold');
      doc.setFontSize(11);
      doc.text(sch.name, MARGIN, y);
      doc.setFont(font, 'normal');
      doc.setFontSize(9);
      doc.text('Nil', pageW - MARGIN, y, { align: 'right' });
      y += 9;
      return;
    }
    // A short schedule (≤ 12 rows) is kept whole on one page; a long one starts if its title, header
    // and two rows fit, and continues with the header repeated.
    const ROW = 6.8;
    ensureSpace(6 + 8 + (sch.items.length <= 12 ? sch.items.length : 2) * ROW);

    doc.setFont(font, 'bold');
    doc.setFontSize(11);
    doc.text(sch.name, MARGIN, y);
    y += 3;

    const head = [
      ['#', 'Particulars', ...(hasPY ? [`${pyYear} (Rs.)`] : []), `${society.financialYear} (Rs.)`],
    ];

    const body = sch.items.map((item, idx) => {
      const label = item.isTotal ? item.label : `  ${item.indent ? '    '.repeat(item.indent) : ''}${item.label}`;
      const note = item.note ? ` (${item.note})` : '';
      return [
        item.isTotal ? '' : String(idx + 1),
        `${label}${note}`,
        ...(hasPY ? [fmtAmt(item.previousYear)] : []),
        fmtAmt(item.currentYear),
      ];
    });

    autoTable(doc, {
      startY: y,
      head,
      body,
      margin: { left: MARGIN, right: MARGIN, bottom: 18 },
      tableWidth: pageW - MARGIN * 2,
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      styles: { fontSize: 8, font, cellPadding: 1.8 },
      headStyles: { fillColor: [79, 70, 229], textColor: 255 },
      // Full width: '#' and the amount column(s) fixed, Particulars takes the rest.
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 'auto' },
        ...(hasPY
          ? { 2: { halign: 'right', cellWidth: 36 }, 3: { halign: 'right', cellWidth: 36 } }
          : { 2: { halign: 'right', cellWidth: 40 } }),
      },
      didParseCell: (data) => {
        const rowIdx = data.row.index;
        const item = sch.items[rowIdx];
        if (data.section === 'body' && item) {
          if (item.isTotal) {
            data.cell.styles.fillColor = [238, 242, 255];
            data.cell.styles.fontStyle = 'bold';
          } else if (item.bold) {
            data.cell.styles.fontStyle = 'bold';
          }
        }
      },
    });

    y = (doc as any).lastAutoTable.finalY + 8;
  });

  // Signature block — needs only its own height (lines + labels), kept with the last schedule.
  const sigLabels = selectSignatures(['Accountant', 'Secretary', 'Chairman'], undefined, getReportSignatureRoles()).labels;
  if (sigLabels.length > 0) {
    y += 10;
    ensureSpace(12);
    doc.setFont(font, 'normal');
    doc.setFontSize(9);
    const sigPositions = sigLabels.length === 1
      ? [pageW / 2 - 25]
      : sigLabels.length === 2
        ? [MARGIN, pageW - MARGIN - 51]
        : [MARGIN, pageW / 2 - 25, pageW - MARGIN - 51];
    sigLabels.forEach((label, i) => {
      doc.text('_______________________', sigPositions[i], y);
      doc.text(label, sigPositions[i], y + 6);
    });
  }

  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('AuditSchedules', society));
}

export function generateMemberApplicationPDF(member: Member, society: SocietySettings, photoDataUrl?: string): void {
  const doc = new jsPDF('p', 'mm', 'a4');
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const cx = pageW / 2;
  const mL = 20;
  const mR = pageW - 20;
  const textW = mR - mL;

  // Title
  doc.setFontSize(14);
  doc.setFont(font, 'bold');
  doc.text('Membership Application Form', cx, 18, { align: 'center' });

  // Photograph box, top right (Haryana Act s.40 proviso): the photo when one was given, else a box to affix one.
  const phW = 26, phH = 30, phX = mR - phW, phY = 36;
  doc.setDrawColor(120);
  doc.setLineWidth(0.3);
  doc.rect(phX, phY, phW, phH);
  if (photoDataUrl) {
    try { doc.addImage(photoDataUrl, 'JPEG', phX + 0.5, phY + 0.5, phW - 1, phH - 1); } catch { /* a bad image never breaks the form */ }
  } else {
    doc.setFontSize(7);
    doc.setFont(font, 'normal');
    doc.setTextColor(140);
    doc.text('Affix', phX + phW / 2, phY + phH / 2 - 1.5, { align: 'center' });
    doc.text('Photograph', phX + phW / 2, phY + phH / 2 + 2.5, { align: 'center' });
    doc.setTextColor(0);
  }

  // Society name
  doc.setFontSize(11);
  doc.text(society.name, cx, 26, { align: 'center' });

  // Society address
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  const addrParts = [society.address, society.district, society.state ? getStateName(society.state) : ''].filter(Boolean);
  if (addrParts.length > 0) {
    doc.text(addrParts.join(', '), cx, 32, { align: 'center' });
  }

  let y = 42;

  // To / Address block
  doc.setFontSize(10);
  doc.setFont(font, 'normal');
  doc.text('To,', mL, y); y += 5;
  doc.text('The President,', mL, y); y += 5;
  doc.text(`${society.name},`, mL, y); y += 5;
  const socAddr = [society.address, society.district].filter(Boolean).join(', ');
  if (socAddr) { doc.text(socAddr, mL, y); y += 5; }

  y += 3;
  doc.setFont(font, 'bold');
  doc.text('Subject: Application for Membership.', mL, y); y += 8;

  doc.setFont(font, 'normal');
  doc.text('Respected Sir,', mL, y); y += 7;

  // Body paragraph
  const shareCount = member.shareCount || Math.ceil(member.shareCapital / (member.shareFaceValue || 100));
  const total = member.shareCapital + (member.admissionFee || 0);
  const payMode = member.paymentMode === 'cheque' ? 'cheque' : member.paymentMode === 'online' ? 'online transfer' : 'cash';

  const bodyText =
    `I hereby submit that I, ${member.name}, ` +
    `${member.fatherName ? `son/daughter of ${member.fatherName}, ` : ''}` +
    `${member.age ? `aged ${member.age} years, ` : ''}` +
    `${member.occupation ? `occupation ${member.occupation}, ` : ''}` +
    `${member.caste ? `caste ${member.caste}, ` : ''}` +
    `resident of ${member.address || '________'}` +
    `${member.postOffice ? `, Post Office ${member.postOffice}` : ''}` +
    `${member.tehsil ? `, Tehsil ${member.tehsil}` : ''}` +
    `${member.district ? `, District ${member.district}` : ''}` +
    `${member.state ? `, ${getStateName(member.state)}` : ''}` +
    `${member.pinCode ? ` - ${member.pinCode}` : ''}` +
    `, wish to become a member of ${society.name}.`;

  const bodyLines = doc.splitTextToSize(bodyText, textW);
  doc.text(bodyLines, mL, y); y += bodyLines.length * 4.5 + 4;

  const para2 =
    `I request to purchase ${shareCount} shares of the Society. I am submitting a total amount of ` +
    `${fmt(member.shareCapital)} towards share capital and ${fmt(member.admissionFee || 0)} as admission fee ` +
    `(total ${fmt(total)}) through ${payMode} along with this application.`;
  const para2Lines = doc.splitTextToSize(para2, textW);
  doc.text(para2Lines, mL, y); y += para2Lines.length * 4.5 + 4;

  const para3 =
    'I hereby declare that I will abide by all the rules, rights, duties, and responsibilities as prescribed ' +
    'under the Cooperative Societies Act and its relevant rules. I further declare that I am not an insolvent and have ' +
    'not applied to be adjudged one, that I have not been sentenced for an offence involving moral turpitude in the last ' +
    'five years, and that I am not a member of any other primary credit society.';   // M6: Haryana Rules r.14 / r.15
  const para3Lines = doc.splitTextToSize(para3, textW);
  doc.text(para3Lines, mL, y); y += para3Lines.length * 4.5 + 8;

  // Nominee Details
  doc.setFont(font, 'bold');
  doc.setFontSize(10);
  doc.text('Nominee Details:', mL, y); y += 2;

  autoTable(doc, {
    startY: y,
    margin: { left: mL, right: 20 },
    head: [['Name & Father\'s Name', 'Address (Tehsil)', 'Age / Occupation', 'Relation', 'No. of Shares']],
    body: [[
      [member.nomineeName || '', member.nomineeFatherName || ''].filter(Boolean).join(' s/o ') || '________',
      member.nomineeAddress || '________',
      [member.nomineeAge ? `${member.nomineeAge} yrs` : '', member.nomineeOccupation || ''].filter(Boolean).join(' / ') || '________',
      member.nomineeRelation || '________',
      String(member.nomineeShares || shareCount),
    ]],
    styles: { font, fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold', fontSize: 8 },
    theme: 'grid',
  });

  y = (doc as any).lastAutoTable.finalY + 10;

  // Date fields
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  // Member-audit follow-up (2026-10-17): print what the record already holds; a blank line only where nothing is known.
  const blank = (v: string | undefined, w = '_______________') => v || w;
  const received = applicationReceivedOn(member);
  const appDate = received ? fmtDate(received) : '___________________';
  const admitted = member.approvalStatus === 'approved' ? (member.admissionDate || (member.applicationDate ? member.joinDate : undefined)) : undefined;
  doc.text(`Date of Application: ${appDate}`, mL, y);
  doc.text(`Date of Admission: ${admitted ? fmtDate(admitted) : '___________________'}`, mR - 80, y);
  y += 15;

  // Signature
  doc.text('Signature / Thumb Impression of Applicant:', mL, y);
  doc.line(mL + 75, y, mL + 150, y);
  y += 15;

  // Member ID
  doc.setFontSize(8);
  doc.setTextColor(100);
  doc.text(`Member ID: ${member.memberId}  |  Phone: ${member.phone || ''}`, mL, y);
  doc.setTextColor(0);

  // Footer line
  y += 8;
  doc.setDrawColor(41, 82, 163);
  doc.setLineWidth(0.3);
  doc.line(mL, y, mR, y);
  y += 5;

  // For Office Use
  doc.setFontSize(9);
  doc.setFont(font, 'bold');
  doc.text('For Office Use Only', cx, y, { align: 'center' }); y += 6;
  doc.setFont(font, 'normal');
  doc.setFontSize(8);
  const decision = member.approvalStatus === 'approved' ? `Approved${member.decidedAt ? ` on ${fmtDate(member.decidedAt)}` : ''}`
    : member.approvalStatus === 'rejected' ? `Rejected${member.decidedAt ? ` on ${fmtDate(member.decidedAt)}` : ''}` : undefined;
  doc.text(`Application Received on: ${blank(received ? fmtDate(received) : undefined)}    Approved / Rejected: ${blank(decision)}`, mL, y); y += 5;
  doc.text(`Resolution No.: ${blank(member.admissionResolutionNo)}    Date: ${blank(member.admissionResolutionDate ? fmtDate(member.admissionResolutionDate) : undefined)}`, mL, y); y += 5;
  doc.text(`Share Certificate No.: ${blank(member.shareCertNo)}    Shares Allotted: ${blank(member.approvalStatus === 'approved' && member.shareCount ? String(member.shareCount) : undefined)}`, mL, y); y += 12;

  // Signature block for office
  const sigNames = getSignatoryNames(society);
  addDocumentSignatureBlock(doc, font,
    ['Accountant', 'Secretary\n(Seal)', 'President\n(Seal)'],
    y, undefined,
    [sigNames.accountant, sigNames.secretary, sigNames.president]
  );

  addPageNumbers(doc, font, society.name);
  doc.save(pdfFileName('MemberApplication', society, member.memberId));
}

// ── Sale Invoice PDF (Tax Invoice / Bill of Supply) ──────────────────────────
//
// Renders a Tally-style GST-compliant invoice for a single sale.
// - If the seller (society) has a GSTIN AND a positive taxAmount on the sale,
//   it's a TAX INVOICE. CGST+SGST shown for intra-state, IGST for inter-state.
// - Otherwise (no GSTIN or no tax), it's a BILL OF SUPPLY.
// - Customer fields fall back to legacy (name/phone/gstNo/address) when the new
//   Tally-style fields are not set, so old simple customers still render fine.

// Convert a positive number to Indian numbering words (e.g., 12345 → "Twelve Thousand Three Hundred Forty-Five")
function _numToWordsIN(num: number): string {
  if (!isFinite(num) || num < 0) return '';
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const inWords = (n: number): string => {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? '-' + a[n % 10] : '');
    if (n < 1000) return a[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + inWords(n % 100) : '');
    if (n < 100000) return inWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + inWords(n % 1000) : '');
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + inWords(n % 100000) : '');
    return inWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + inWords(n % 10000000) : '');
  };
  const whole = Math.floor(num);
  const paise = Math.round((num - whole) * 100);
  let str = inWords(whole) + ' Rupees';
  if (paise > 0) str += ' and ' + inWords(paise) + ' Paise';
  return str + ' Only';
}

/** "Payment Mode: CASH", or for a credit bill its TERMS — whether it has been paid is the payment-status block. */
const paymentTermPair = (mode: string): [string, string] =>
  mode === 'credit' ? ['Payment Terms', 'Credit'] : ['Payment Mode', mode.toUpperCase()];

const MAX_PAYMENT_REFS = 5;

/**
 * Payment status of a credit bill as of the print date, with the receipts / payments behind it. Returns the next y.
 * Dated, because the same bill printed later can say something else.
 */
function drawPaymentStatus(doc: jsPDF, font: string, state: BillPaymentState, side: 'sale' | 'purchase', left: number, right: number, y: number): number {
  const word = side === 'sale' ? 'Receipt' : 'Payment';
  const headline = state.kind === 'paid-advance' ? 'Paid in full from advance'
    : state.kind === 'paid' ? (state.payments.length ? 'Paid in full' : 'Settled')
    : state.kind === 'partial' ? `Part paid - balance ${fmt(state.balance)}`
    : `Unpaid - balance ${fmt(state.balance)}`;
  const lines = state.payments.slice(0, MAX_PAYMENT_REFS)
    .map(p => `${p.isAdvance ? 'Advance ' + word.toLowerCase() : word} ${p.voucherNo}  |  ${fmtDate(p.date)}  |  ${fmt(p.amount)}`);
  const more = state.payments.length - MAX_PAYMENT_REFS;
  if (more > 0) lines.push(`and ${more} more`);
  if (state.returned > 0.01) lines.push(`Returns adjusted  |  ${fmt(state.returned)}`);

  const boxH = 7 + lines.length * 4 + (lines.length ? 1.5 : 0);
  if (y + boxH > doc.internal.pageSize.height - 45) { doc.addPage(); y = 16; }
  const color: [number, number, number] = state.balance <= 0.01 ? [22, 101, 52] : [154, 52, 18];
  doc.setDrawColor(...color);
  doc.setLineWidth(0.3);
  doc.rect(left, y, right - left, boxH, 'S');
  doc.setFontSize(8.5);
  doc.setFont(font, 'bold');
  doc.setTextColor(...color);
  doc.text(`Payment status (as on ${fmtDate(todayStr())}): ${headline}`, left + 3, y + 4.8);
  doc.setFont(font, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(60);
  lines.forEach((l, i) => doc.text(l, left + 3, y + 9.5 + i * 4));
  doc.setTextColor(0);
  return y + boxH + 5;
}

export interface SaleInvoiceInput {
  saleNo: string;
  date: string;
  creditDays?: number | null;
  dueDate?: string | null;
  lateFeeRule?: LateFeeRule | null;
  customer: {
    legalName?: string;
    name?: string;
    tradeName?: string;
    mailingName?: string;
    customerType?: string;
    addressLine1?: string;
    addressLine2?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    country?: string;
    mobile?: string;
    phone?: string;
    email?: string;
    gstin?: string;
    gstNo?: string;
    pan?: string;
    placeOfSupply?: string;
    contactPerson?: string;
  };
  items: { itemName: string; unit: string; qty: number; rate: number; amount: number; hsn?: string }[];
  totalAmount: number;
  discount: number;
  netAmount: number;
  cgstPct: number;
  sgstPct: number;
  igstPct: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  grandTotal: number;
  /** 115 · round off to the rupee (already inside grandTotal) */
  roundOff?: number;
  paymentMode: string;
  /** Credit bills only. Absent = not known here (member store credit) and nothing is printed. */
  paymentStatus?: BillPaymentState;
  narration?: string;
}

/** `output: 'file'` returns the PDF as a File (for the WhatsApp share sheet) instead of downloading it. */
export function generateSaleInvoicePDF(input: SaleInvoiceInput, society: SocietySettings, opts: { output?: 'save' | 'file' } = {}): File | void {
  const doc = new jsPDF();
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const left = 12;
  const right = pageW - 12;

  const sellerGstin = (society as { gstin?: string }).gstin;
  const isTaxInvoice = !!sellerGstin && input.taxAmount > 0;

  // Decide intra vs inter-state for label clarity (used only if Tax Invoice)
  const sellerState = (society.state || '').toLowerCase();
  const buyerState = (input.customer.placeOfSupply || input.customer.state || '').toLowerCase();
  const intraState = sellerState && buyerState && sellerState === buyerState;

  // ── Top banner ──────────────────────────────────────────────────────────────
  doc.setFillColor(41, 82, 163);
  doc.rect(left, 10, right - left, 9, 'F');
  doc.setTextColor(255);
  doc.setFont(font, 'bold');
  doc.setFontSize(13);
  doc.text(isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY', pageW / 2, 16.5, { align: 'center' });

  // Original/Duplicate marker (top-right of banner)
  doc.setFontSize(7);
  doc.text('Original for Recipient', right - 2, 14.5, { align: 'right' });
  doc.setTextColor(0);

  // ── Seller block (Bill From) — FULL WIDTH centered, society name wraps ────
  const innerW = right - left;
  let y = 24;
  doc.setFontSize(12);
  doc.setFont(font, 'bold');
  const societyLines: string[] = doc.splitTextToSize(society.name, innerW - 4);
  doc.text(societyLines, pageW / 2, y, { align: 'center' });
  y += societyLines.length * 5;

  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(70);
  const sellerAddr = [society.address, society.district, society.state, society.pinCode ? `PIN: ${society.pinCode}` : null]
    .filter(Boolean).join(', ');
  if (sellerAddr) {
    const addrLines: string[] = doc.splitTextToSize(sellerAddr, innerW - 4);
    doc.text(addrLines, pageW / 2, y, { align: 'center' });
    y += addrLines.length * 4;
  }
  const contactLine: string[] = [];
  if (society.phone) contactLine.push(`Phone: ${society.phone}`);
  if (society.email) contactLine.push(`Email: ${society.email}`);
  if (contactLine.length > 0) {
    doc.text(contactLine.join('  |  '), pageW / 2, y, { align: 'center' });
    y += 4;
  }
  const sellerTaxIds: string[] = [];
  if (sellerGstin) sellerTaxIds.push(`GSTIN: ${sellerGstin}`);
  if (society.entityPan) sellerTaxIds.push(`PAN: ${society.entityPan}`);
  if (society.tan) sellerTaxIds.push(`TAN: ${society.tan}`);
  if (sellerTaxIds.length > 0) {
    doc.setTextColor(0);
    doc.setFont(font, 'bold');
    doc.text(sellerTaxIds.join('   '), pageW / 2, y, { align: 'center' });
    doc.setFont(font, 'normal');
    y += 5;
  }
  doc.setTextColor(0);

  // Divider
  y += 1;
  doc.setDrawColor(180);
  doc.setLineWidth(0.3);
  doc.line(left, y, right, y);
  y += 5;

  // ── Bill To (left col) + Invoice Meta (right col) — proper 2-column row ───
  const midX = pageW / 2;
  const leftColMax = midX - left - 5;
  const rightColStart = midX + 2;
  let leftY = y;
  let rightY = y;

  // LEFT — Bill To
  doc.setFontSize(9);
  doc.setFont(font, 'bold');
  doc.setTextColor(41, 82, 163);
  doc.text('Bill To:', left, leftY);
  doc.setTextColor(0);
  leftY += 5;

  doc.setFontSize(11);
  const custName = input.customer.legalName || input.customer.name || 'Customer';
  const custNameLines: string[] = doc.splitTextToSize(custName, leftColMax);
  doc.text(custNameLines, left, leftY);
  leftY += custNameLines.length * 5;

  if (input.customer.tradeName) {
    doc.setFontSize(8);
    doc.setFont(font, 'italic');
    doc.setTextColor(80);
    const tradeLines: string[] = doc.splitTextToSize(input.customer.tradeName, leftColMax);
    doc.text(tradeLines, left, leftY);
    leftY += tradeLines.length * 4;
    doc.setTextColor(0);
    doc.setFont(font, 'normal');
  }

  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  const buyerAddrParts = [
    input.customer.addressLine1 || input.customer.address,
    input.customer.addressLine2,
    input.customer.city,
    input.customer.state,
    input.customer.pincode ? `PIN: ${input.customer.pincode}` : null,
  ].filter(Boolean).join(', ');
  if (buyerAddrParts) {
    const buyerAddrLines: string[] = doc.splitTextToSize(buyerAddrParts, leftColMax);
    doc.text(buyerAddrLines, left, leftY);
    leftY += buyerAddrLines.length * 4;
  }

  const buyerContact: string[] = [];
  if (input.customer.mobile || input.customer.phone) buyerContact.push(`Mobile: ${input.customer.mobile || input.customer.phone}`);
  if (input.customer.email) buyerContact.push(`Email: ${input.customer.email}`);
  if (buyerContact.length > 0) {
    const contactLines: string[] = doc.splitTextToSize(buyerContact.join('   '), leftColMax);
    doc.text(contactLines, left, leftY);
    leftY += contactLines.length * 4;
  }

  const buyerTaxIds: string[] = [];
  const buyerGstin = input.customer.gstin || input.customer.gstNo;
  if (buyerGstin) buyerTaxIds.push(`GSTIN: ${buyerGstin}`);
  if (input.customer.pan) buyerTaxIds.push(`PAN: ${input.customer.pan}`);
  if (buyerTaxIds.length > 0) {
    doc.setFont(font, 'bold');
    const idLines: string[] = doc.splitTextToSize(buyerTaxIds.join('   '), leftColMax);
    doc.text(idLines, left, leftY);
    doc.setFont(font, 'normal');
    leftY += idLines.length * 4;
  }

  // RIGHT — Invoice meta (label left-aligned, value right-aligned)
  doc.setFontSize(8.5);
  const metaPairs: [string, string][] = [
    ['Invoice No.', input.saleNo],
    ['Invoice Date', fmtDate(input.date)],
    ['Place of Supply', input.customer.placeOfSupply || input.customer.state || '—'],
    paymentTermPair(input.paymentMode),
  ];
  for (const [k, v] of metaPairs) {
    doc.setFont(font, 'normal');
    doc.setTextColor(80);
    doc.text(k + ':', rightColStart, rightY);
    doc.setFont(font, 'bold');
    doc.setTextColor(0);
    const valueLines: string[] = doc.splitTextToSize(v, right - rightColStart - 35);
    doc.text(valueLines, right, rightY, { align: 'right' });
    rightY += Math.max(5, valueLines.length * 4 + 1);
  }

  const by = Math.max(leftY, rightY) + 3;

  // ── Items table ────────────────────────────────────────────────────────────
  const tableHead: string[] = isTaxInvoice
    ? (intraState
        ? ['#', 'Item', 'HSN', 'Qty', 'Unit', 'Rate', 'Amount']
        : ['#', 'Item', 'HSN', 'Qty', 'Unit', 'Rate', 'Amount'])
    : ['#', 'Item', 'HSN', 'Qty', 'Unit', 'Rate', 'Amount'];
  const tableBody = input.items.map((it, i) => [
    String(i + 1),
    it.itemName,
    it.hsn || '—',
    it.qty.toString(),
    it.unit,
    fmt(it.rate),
    fmt(it.amount),
  ]);

  autoTable(doc, {
    startY: by,
    // Explicit margins so the items table aligns exactly with the page margins
    // used everywhere else (header, totals block, signature). Default autoTable
    // margin is 40pt (~14mm) which doesn't match our 12mm margins.
    margin: { left, right: 12 },
    head: [tableHead],
    body: tableBody,
    styles: { fontSize: 8, cellPadding: 2, font, lineColor: [200, 200, 200], lineWidth: 0.1 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },
      1: { cellWidth: 'auto' },
      2: { halign: 'center', cellWidth: 18 },
      3: { halign: 'right', cellWidth: 14 },
      4: { halign: 'center', cellWidth: 14 },
      5: { halign: 'right', cellWidth: 22 },
      6: { halign: 'right', cellWidth: 26 },
    },
    didParseCell: rightAlignAmountColumns(5, 6),
  });

  // ── Totals block — right edge aligned with items table right edge (`right`) ─
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastY = (doc as any).lastAutoTable.finalY;
  let ty = lastY + 4;

  // Totals box spans 80mm and ends flush with the page right margin so it
  // sits directly under the items table's right edge — no overhang, no float.
  const totalsRight = right;
  const totalsWidth = 80;
  const totalsLeft = totalsRight - totalsWidth;
  const labelX = totalsLeft + 3;     // 3mm inner padding
  const valueX = totalsRight - 3;
  doc.setFontSize(8.5);

  const addTotalsRow = (label: string, value: string, opts?: { bold?: boolean; fill?: [number, number, number] }) => {
    if (opts?.fill) {
      doc.setFillColor(...opts.fill);
      doc.rect(totalsLeft, ty - 4, totalsWidth, 6.5, 'F');
    }
    doc.setFont(font, opts?.bold ? 'bold' : 'normal');
    doc.setTextColor(opts?.fill ? 255 : 0);
    doc.text(label, labelX, ty);
    doc.text(value, valueX, ty, { align: 'right' });
    doc.setTextColor(0);
    ty += 5.5;
  };

  addTotalsRow('Subtotal', fmt(input.totalAmount));
  if (input.discount > 0) addTotalsRow('Trade Discount', '- ' + fmt(input.discount));
  addTotalsRow('Taxable Amount', fmt(input.netAmount), { bold: true });

  if (isTaxInvoice) {
    if (intraState) {
      if (input.cgstAmount > 0) addTotalsRow(`CGST @ ${input.cgstPct}%`, fmt(input.cgstAmount));
      if (input.sgstAmount > 0) addTotalsRow(`SGST @ ${input.sgstPct}%`, fmt(input.sgstAmount));
    } else {
      if (input.igstAmount > 0) addTotalsRow(`IGST @ ${input.igstPct}%`, fmt(input.igstAmount));
      // Also show CGST/SGST if user did intra-state amounts despite inter-state customer
      if (input.cgstAmount > 0) addTotalsRow(`CGST @ ${input.cgstPct}%`, fmt(input.cgstAmount));
      if (input.sgstAmount > 0) addTotalsRow(`SGST @ ${input.sgstPct}%`, fmt(input.sgstAmount));
    }
    addTotalsRow('Total Tax', fmt(input.taxAmount));
  }

  if (input.roundOff) addTotalsRow('Round Off', (input.roundOff > 0 ? '+ ' : '- ') + fmt(Math.abs(input.roundOff)));
  addTotalsRow('Grand Total', fmt(input.grandTotal), { bold: true, fill: [41, 82, 163] });
  ty += 2;

  // ── Amount in words ────────────────────────────────────────────────────────
  doc.setFontSize(8);
  doc.setFont(font, 'bold');
  doc.text('Amount in Words:', left, ty);
  doc.setFont(font, 'normal');
  const words = _numToWordsIN(input.grandTotal);
  doc.text(words, left + 32, ty, { maxWidth: pageW - left - 32 - 12 });
  ty += 7;

  if (input.paymentStatus) ty = drawPaymentStatus(doc, font, input.paymentStatus, 'sale', left, right, ty);

  // ── Bank / UPI details (if seller has them in society settings) ─────────────
  // Printed in a bordered panel so the customer can read the account and pay
  // directly, with a Scan-to-Pay UPI QR beside it when a UPI ID is set. Shown
  // only when a bank account or UPI ID exists; each sub-field is added only if
  // set. Kept prominent (not footer-small) as it's the pay-to info.
  if (society.bankAccountNo || society.upiId) {
    // Build the label/value rows, skipping any unset sub-field.
    const bankRows: [string, string][] = [];
    if (society.bankName) bankRows.push(['Bank', society.bankName]);
    if (society.bankAccountNo) bankRows.push(['A/c No.', society.bankAccountNo]);
    if (society.bankIfsc) bankRows.push(['IFSC', society.bankIfsc]);
    if (society.bankBranch) bankRows.push(['Branch', society.bankBranch]);
    if (society.upiId) bankRows.push(['UPI', society.upiId]);

    const panelW = 108;                 // left-half panel, leaves room on the right
    const headH = 6;
    const rowH = 5.2;
    const panelH = headH + bankRows.length * rowH + 2.5;

    // Panel border + tinted header strip
    doc.setDrawColor(41, 82, 163);
    doc.setLineWidth(0.3);
    doc.roundedRect(left, ty, panelW, panelH, 1.2, 1.2, 'S');
    doc.setFillColor(41, 82, 163);
    doc.rect(left, ty, panelW, headH, 'F');
    doc.setTextColor(255);
    doc.setFont(font, 'bold');
    doc.setFontSize(8.5);
    doc.text('Bank Details for Payment', left + 3, ty + 4.2);
    doc.setTextColor(0);

    let bry = ty + headH + 4.2;
    const labelX = left + 3;
    const valueX = left + 26;
    for (const [k, v] of bankRows) {
      const emphasise = k === 'A/c No.' || k === 'IFSC';   // the numbers customers copy
      doc.setFont(font, 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(90);
      doc.text(k, labelX, bry);
      doc.setTextColor(0);
      doc.setFont(font, emphasise ? 'bold' : 'normal');
      doc.setFontSize(emphasise ? 10 : 9);
      doc.text(doc.splitTextToSize(v, panelW - 26)[0] || v, valueX, bry);
      bry += rowH;
    }
    doc.setFont(font, 'normal');
    doc.setTextColor(0);

    // ── Scan-to-Pay UPI QR (vector, drawn to the right of the panel) ──────────
    // UPI deep link with the invoice amount pre-filled. Vector modules (no async
    // image) keep the function synchronous and the QR crisp at any zoom. Wrapped
    // so a QR failure can never break the invoice.
    let qrBottom = ty;
    // Asks only for what is still owed: a paid bill carries no QR, a part-paid one asks for the balance.
    const amountDue = input.paymentStatus ? input.paymentStatus.balance : input.grandTotal;
    if (society.upiId && amountDue > 0.01) {
      try {
        const upiUri =
          `upi://pay?pa=${encodeURIComponent(society.upiId)}` +
          `&pn=${encodeURIComponent(society.name || 'Society')}` +
          `&am=${amountDue.toFixed(2)}&cu=INR` +
          `&tn=${encodeURIComponent(`Invoice ${input.saleNo}`)}`;
        const qr = QRCode.create(upiUri, { errorCorrectionLevel: 'M' });
        const size = qr.modules.size;
        const qrRender = 26;             // QR matrix side in mm
        const pad = 2;                   // white quiet-zone
        const boxSize = qrRender + pad * 2;
        const qrX = left + panelW + 8;
        const qrY = ty;
        const cell = qrRender / size;

        // White backing + border so the QR scans on any paper
        doc.setDrawColor(180);
        doc.setLineWidth(0.3);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(qrX, qrY, boxSize, boxSize, 1, 1, 'FD');

        doc.setFillColor(0, 0, 0);
        for (let r = 0; r < size; r++) {
          for (let c = 0; c < size; c++) {
            if (qr.modules.data[r * size + c]) {
              // tiny overlap avoids hairline white seams between modules
              doc.rect(qrX + pad + c * cell, qrY + pad + r * cell, cell + 0.05, cell + 0.05, 'F');
            }
          }
        }

        // Caption under the QR
        doc.setTextColor(41, 82, 163);
        doc.setFont(font, 'bold');
        doc.setFontSize(8);
        doc.text('Scan to Pay (UPI)', qrX + boxSize / 2, qrY + boxSize + 4, { align: 'center' });
        doc.setTextColor(90);
        doc.setFont(font, 'normal');
        doc.setFontSize(7);
        doc.text(doc.splitTextToSize(society.upiId, boxSize + 8)[0] || society.upiId, qrX + boxSize / 2, qrY + boxSize + 8, { align: 'center' });
        doc.setTextColor(0);
        qrBottom = qrY + boxSize + 10;
      } catch { /* QR generation failed — bank text panel still prints */ }
    }

    ty = Math.max(ty + panelH, qrBottom) + 4;
  }

  // ── Notes ──────────────────────────────────────────────────────────────────
  // Credit terms: on the paper from day one, so the party sees them.
  if (input.dueDate) {
    doc.setFontSize(7.5);
    doc.setFont(font, 'bold');
    doc.text(`Credit: ${input.creditDays} days  |  Due date: ${fmtDate(input.dueDate)}`, left, ty);
    doc.setFont(font, 'normal');
    ty += 4;
    if (isActiveRule(input.lateFeeRule)) {
      doc.text(`After the due date: ${describeLateFeeRule(input.lateFeeRule, false)}.`, left, ty);
      ty += 4;
    }
    ty += 2;
  }

  if (input.narration) {
    doc.setFontSize(7.5);
    doc.setTextColor(80);
    doc.text(`Notes: ${input.narration}`, left, ty, { maxWidth: pageW - left - 12 });
    doc.setTextColor(0);
    ty += 6;
  }

  // ── Tax declaration (for Tax Invoice) ──────────────────────────────────────
  if (isTaxInvoice) {
    doc.setFontSize(7);
    doc.setTextColor(60);
    doc.text('Declaration: We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.', left, ty, { maxWidth: pageW - left - 12 });
    doc.setTextColor(0);
    ty += 8;
  } else {
    // Bill of Supply note (no tax collected)
    doc.setFontSize(7);
    doc.setTextColor(60);
    doc.text('This is a Bill of Supply — no tax is chargeable on this transaction.', left, ty, { maxWidth: pageW - left - 12 });
    doc.setTextColor(0);
    ty += 8;
  }

  // ── Signature block — right-aligned, name BELOW line (wraps for long names) ─
  const pageH = doc.internal.pageSize.height;
  // Wider signature column (75mm) so long society names fit
  const sigLineLeft = right - 80;
  const sigLineRight = right - 5;
  const sigCenter = (sigLineLeft + sigLineRight) / 2;
  // Pre-compute how many lines the "For [name]" text will take so we can
  // back off enough from the page bottom to avoid overflow.
  doc.setFontSize(7.5);
  doc.setFont(font, 'bold');
  const forText = `For ${society.name}`;
  const forLines: string[] = doc.splitTextToSize(forText, sigLineRight - sigLineLeft);
  const sigBlockHeight = 6 + forLines.length * 3.5 + 5; // line + wrapped name + designation
  const sigY = Math.min(ty + 12, pageH - 18 - sigBlockHeight);
  doc.setDrawColor(80);
  doc.setLineWidth(0.3);
  doc.line(sigLineLeft, sigY, sigLineRight, sigY);
  // Name below the line (wrapped)
  doc.text(forLines, sigCenter, sigY + 4, { align: 'center' });
  doc.setFont(font, 'normal');
  doc.setFontSize(7);
  doc.setTextColor(80);
  doc.text('Authorised Signatory', sigCenter, sigY + 4 + forLines.length * 3.5 + 1, { align: 'center' });
  doc.setTextColor(0);

  // ── Footer ────────────────────────────────────────────────────────────────
  doc.setFontSize(6.5);
  doc.setTextColor(140);
  doc.text(`Generated by SahakarLekha.com  |  ${preparedOn()}`, left, pageH - 8);
  doc.text(`Invoice ${input.saleNo}`, right, pageH - 8, { align: 'right' });
  doc.setTextColor(0);

  // Save with descriptive filename
  const safeSaleNo = input.saleNo.replace(/[^a-zA-Z0-9]/g, '_');
  // A Hindi-only name has no Latin letters left — drop it rather than ship "Invoice_S_45__________.pdf".
  const safeCustomer = (input.customer.legalName || input.customer.name || 'Customer').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').substring(0, 30);
  const fileName = safeCustomer ? `Invoice_${safeSaleNo}_${safeCustomer}.pdf` : `Invoice_${safeSaleNo}.pdf`;
  if (opts.output === 'file') return new File([doc.output('blob')], fileName, { type: 'application/pdf' });
  doc.save(fileName);
}

// ── Universal Voucher PDF (A5, Tally-style narrative) ────────────────────────
//
// Renders a printable PDF for any voucher type (Receipt, Payment, Journal,
// Contra). User choice:
// - A5 portrait (compact receipt-book style)
// - Tally narrative ("Received with thanks from..." / "Paid to...")
// - Single Original copy
// - Signatures: Cashier | Accountant | Manager

/**
 * SahakarLekha's OWN tax invoice to a society for its subscription (migration 130). Drawn from the
 * frozen invoice row only — seller, buyer, rate and every paisa come from what the server issued.
 */
export function generateSubscriptionInvoicePDF(inv: SubscriptionInvoice, opts: { save?: boolean } = {}): jsPDF {
  const v = invoiceView(inv);
  const doc = new jsPDF();
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const left = 12;
  const right = pageW - 12;
  const midX = pageW / 2;

  doc.setFillColor(41, 82, 163);
  doc.rect(left, 10, right - left, 9, 'F');
  doc.setTextColor(255);
  doc.setFont(font, 'bold');
  doc.setFontSize(13);
  doc.text('TAX INVOICE', midX, 16.5, { align: 'center' });
  doc.setFontSize(7);
  doc.text('Original for Recipient', right - 2, 14.5, { align: 'right' });
  doc.setTextColor(0);

  // Seller
  let y = 25;
  doc.setFontSize(12);
  const sellerLines: string[] = doc.splitTextToSize(inv.seller_name, right - left - 4);
  doc.text(sellerLines, midX, y, { align: 'center' });
  y += sellerLines.length * 5;
  doc.setFont(font, 'normal');
  doc.setFontSize(8);
  doc.setTextColor(70);
  const sellerAddr: string[] = doc.splitTextToSize(`${inv.seller_address}  (State: ${stateLabel(inv.seller_state_code)})`, right - left - 4);
  doc.text(sellerAddr, midX, y, { align: 'center' });
  y += sellerAddr.length * 4;
  doc.setTextColor(0);
  doc.setFont(font, 'bold');
  doc.text(`GSTIN: ${inv.seller_gstin}`, midX, y, { align: 'center' });
  y += 4;
  doc.setDrawColor(180);
  doc.setLineWidth(0.3);
  doc.line(left, y, right, y);
  y += 6;

  // Bill To (left) + invoice meta (right)
  let leftY = y;
  const leftMax = midX - left - 5;
  doc.setFontSize(9);
  doc.setTextColor(41, 82, 163);
  doc.text('Bill To:', left, leftY);
  doc.setTextColor(0);
  leftY += 5;
  doc.setFontSize(11);
  const buyerLines: string[] = doc.splitTextToSize(inv.buyer_name, leftMax);
  doc.text(buyerLines, left, leftY);
  leftY += buyerLines.length * 5;
  doc.setFont(font, 'normal');
  doc.setFontSize(8);
  if (inv.buyer_address) {
    const addr: string[] = doc.splitTextToSize(inv.buyer_address, leftMax);
    doc.text(addr, left, leftY);
    leftY += addr.length * 4;
  }
  doc.text(`State: ${stateLabel(inv.buyer_state_code)}`, left, leftY);
  leftY += 4;
  if (inv.buyer_gstin) {
    doc.setFont(font, 'bold');
    doc.text(`GSTIN: ${inv.buyer_gstin}`, left, leftY);
    doc.setFont(font, 'normal');
    leftY += 4;
  }

  let rightY = y;
  const rightStart = midX + 2;
  doc.setFontSize(8.5);
  const meta: [string, string][] = [
    ['Invoice No.', inv.invoice_no],
    ['Invoice Date', fmtDate(inv.invoice_date)],
    ['Place of Supply', v.posLabel],
    ['Payment', 'Online (Razorpay)'],
  ];
  if (inv.payment_id) meta.push(['Payment ID', inv.payment_id]);
  for (const [k, val] of meta) {
    doc.setFont(font, 'normal');
    doc.setTextColor(80);
    doc.text(k + ':', rightStart, rightY);
    doc.setFont(font, 'bold');
    doc.setTextColor(0);
    doc.text(val, right, rightY, { align: 'right' });
    rightY += 5;
  }

  autoTable(doc, {
    startY: Math.max(leftY, rightY) + 3,
    margin: { left, right: 12 },
    head: [['#', 'Description', 'SAC', 'Taxable Value']],
    body: [['1', v.description, inv.sac, fmt(v.taxable)]],
    styles: { fontSize: 8.5, cellPadding: 2, font, lineColor: [200, 200, 200], lineWidth: 0.1 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },
      1: { cellWidth: 'auto' },
      2: { halign: 'center', cellWidth: 22 },
      3: { halign: 'right', cellWidth: 32 },
    },
    didParseCell: rightAlignAmountColumns(3),
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ty = (doc as any).lastAutoTable.finalY + 5;
  const totalsLeft = right - 80;
  const row = (label: string, value: string, fill = false) => {
    if (fill) {
      doc.setFillColor(41, 82, 163);
      doc.rect(totalsLeft, ty - 4, 80, 6.5, 'F');
      doc.setTextColor(255);
    }
    doc.setFont(font, fill ? 'bold' : 'normal');
    doc.text(label, totalsLeft + 3, ty);
    doc.text(value, right - 3, ty, { align: 'right' });
    doc.setTextColor(0);
    ty += 5.5;
  };
  doc.setFontSize(8.5);
  row('Taxable Value', fmt(v.taxable));
  if (v.intra) {
    row(`CGST @ ${v.halfRate}%`, fmt(v.cgst));
    row(`SGST @ ${v.halfRate}%`, fmt(v.sgst));
  } else {
    row(`IGST @ ${v.rate}%`, fmt(v.igst));
  }
  row('Total Tax', fmt(v.tax));
  row('Invoice Total', fmt(v.total), true);
  ty += 2;

  doc.setFontSize(8);
  doc.setFont(font, 'bold');
  doc.text('Amount in Words:', left, ty);
  doc.setFont(font, 'normal');
  doc.text(_numToWordsIN(v.total), left + 32, ty, { maxWidth: right - left - 32 });
  ty += 10;

  doc.setFontSize(7.5);
  doc.setTextColor(90);
  doc.text('Invoice total includes GST as shown above. This is a computer-generated invoice.', left, ty);
  doc.setTextColor(0);
  if (opts.save !== false) doc.save(v.fileName);
  return doc;
}

export interface VoucherPDFInput {
  voucher: {
    id: string;
    voucherNo: string;
    type: string;             // 'receipt' | 'payment' | 'journal' | 'contra' | 'sale' | 'purchase'
    date: string;
    debitAccountId: string;
    creditAccountId: string;
    amount: number;
    narration: string;
    memberId?: string;
    createdBy: string;
    lines?: { id: string; accountId: string; type: 'Dr' | 'Cr'; amount: number; narration?: string }[];
  };
  accounts: { id: string; name: string; nameHi?: string; type?: string }[];
  members?: { id: string; name: string; memberId?: string }[];
  // Optional: linked party name (e.g., customer/supplier from the sale/purchase)
  partyName?: string;
  partyAddress?: string;
}

const VOUCHER_TYPE_LABEL: Record<string, string> = {
  receipt: 'RECEIPT VOUCHER',
  payment: 'PAYMENT VOUCHER',
  journal: 'JOURNAL VOUCHER',
  contra: 'CONTRA VOUCHER',
  sale: 'SALE VOUCHER',
  purchase: 'PURCHASE VOUCHER',
};

/** `output: 'file'` returns the PDF as a File (for the WhatsApp share sheet) instead of downloading it. */
export function generateVoucherPDF(input: VoucherPDFInput, society: SocietySettings, opts: { output?: 'save' | 'file' } = {}): File | void {
  const { voucher, accounts, members, partyName, partyAddress } = input;
  // A5 portrait: 148mm × 210mm
  const doc = new jsPDF({ orientation: 'portrait', format: 'a5' });
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;   // ~148mm
  const pageH = doc.internal.pageSize.height;  // ~210mm
  const left = 8;
  const right = pageW - 8;

  // Account name helper
  const acctName = (id: string): string => {
    const a = accounts.find(x => x.id === id);
    return a ? a.name : id;
  };
  // Member name helper
  const memberName = voucher.memberId
    ? (members?.find(m => m.id === voucher.memberId)?.name || '')
    : '';

  const vType = (voucher.type || '').toLowerCase();
  const isReceipt = vType === 'receipt';
  const isPayment = vType === 'payment';
  const isContra = vType === 'contra';
  const title = VOUCHER_TYPE_LABEL[vType] || 'VOUCHER';

  // ── Society header (centered, compact for A5) ──────────────────────────────
  let y = 10;
  doc.setFontSize(10);
  doc.setFont(font, 'bold');
  const societyLines: string[] = doc.splitTextToSize(society.name, pageW - 16);
  doc.text(societyLines, pageW / 2, y, { align: 'center' });
  y += societyLines.length * 4;

  doc.setFontSize(7);
  doc.setFont(font, 'normal');
  doc.setTextColor(60);
  const addr = [society.address, society.district, society.state, society.pinCode ? `PIN: ${society.pinCode}` : null]
    .filter(Boolean).join(', ');
  if (addr) {
    const addrLines: string[] = doc.splitTextToSize(addr, pageW - 16);
    doc.text(addrLines, pageW / 2, y, { align: 'center' });
    y += addrLines.length * 3;
  }
  if (society.registrationNo) {
    doc.text(`Reg. No: ${society.registrationNo}  |  FY: ${society.financialYear}`, pageW / 2, y, { align: 'center' });
    y += 3;
  }
  doc.setTextColor(0);
  y += 1;
  // Divider
  doc.setDrawColor(120);
  doc.setLineWidth(0.4);
  doc.line(left, y, right, y);
  y += 5;

  // ── Voucher title banner ───────────────────────────────────────────────────
  doc.setFillColor(41, 82, 163);
  doc.rect(left, y - 4, right - left, 6.5, 'F');
  doc.setTextColor(255);
  doc.setFont(font, 'bold');
  doc.setFontSize(10);
  doc.text(title, pageW / 2, y, { align: 'center' });
  doc.setTextColor(0);
  y += 7;

  // ── Voucher No. + Date row ─────────────────────────────────────────────────
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.text(`Voucher No.: `, left, y);
  doc.setFont(font, 'bold');
  doc.text(voucher.voucherNo, left + 22, y);
  doc.setFont(font, 'normal');
  doc.text(`Date: `, pageW - 50, y);
  doc.setFont(font, 'bold');
  doc.text(fmtDate(voucher.date), pageW - 38, y);
  y += 6;

  // ── Narrative line (Tally-style) for Receipt / Payment / Contra ────────────
  // Receipt: "Received with thanks from [Party] a sum of Rs. ___"
  // Payment: "Paid to [Party] a sum of Rs. ___"
  // Contra:  "Transferred Rs. ___ from [From A/c] to [To A/c]"
  // Journal: no narrative line — direct table.
  if (isReceipt || isPayment) {
    const debitNm = acctName(voucher.debitAccountId);
    const creditNm = acctName(voucher.creditAccountId);
    // For Receipt: party is who paid us (= Cr-side account or partyName if linked)
    // For Payment: party is who we paid (= Dr-side account or partyName if linked)
    const linkedParty = partyName || memberName;
    const narrSubject = isReceipt
      ? (linkedParty || creditNm)
      : (linkedParty || debitNm);
    doc.setFontSize(8.5);
    doc.setFont(font, 'normal');
    const narrative = isReceipt
      ? `Received with thanks from `
      : `Paid to `;
    doc.text(narrative, left, y);
    doc.setFont(font, 'bold');
    const subjLines: string[] = doc.splitTextToSize(narrSubject, right - left - 35);
    doc.text(subjLines, left + (isReceipt ? 36 : 14), y);
    y += subjLines.length * 4;
    if (partyAddress) {
      doc.setFontSize(7.5);
      doc.setFont(font, 'normal');
      doc.setTextColor(80);
      const partyAddrLines: string[] = doc.splitTextToSize(partyAddress, right - left - 4);
      doc.text(partyAddrLines, left + 4, y);
      y += partyAddrLines.length * 3.5;
      doc.setTextColor(0);
    }
    y += 1;
    doc.setFont(font, 'normal');
    doc.setFontSize(8.5);
    doc.text(`a sum of `, left, y);
    doc.setFont(font, 'bold');
    doc.text(fmt(voucher.amount), left + 16, y);
    y += 5;
  } else if (isContra) {
    const debitNm = acctName(voucher.debitAccountId);
    const creditNm = acctName(voucher.creditAccountId);
    doc.setFontSize(8.5);
    doc.setFont(font, 'normal');
    doc.text(`Transferred `, left, y);
    doc.setFont(font, 'bold');
    doc.text(fmt(voucher.amount), left + 19, y);
    y += 4.5;
    doc.setFont(font, 'normal');
    doc.text(`From: `, left, y);
    doc.setFont(font, 'bold');
    doc.text(creditNm, left + 12, y);
    y += 4;
    doc.setFont(font, 'normal');
    doc.text(`To: `, left, y);
    doc.setFont(font, 'bold');
    doc.text(debitNm, left + 8, y);
    y += 5;
  }

  // ── Particulars table (Dr/Cr) ──────────────────────────────────────────────
  const lines = voucher.lines && voucher.lines.length > 0
    ? voucher.lines
    : [
        { accountId: voucher.debitAccountId, type: 'Dr' as const, amount: voucher.amount },
        { accountId: voucher.creditAccountId, type: 'Cr' as const, amount: voucher.amount },
      ];

  const bodyRows: string[][] = lines.map(l => [
    acctName(l.accountId),
    l.type === 'Dr' ? fmt(l.amount) : '',
    l.type === 'Cr' ? fmt(l.amount) : '',
  ]);
  const drTotal = lines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0);
  const crTotal = lines.filter(l => l.type === 'Cr').reduce((s, l) => s + l.amount, 0);

  autoTable(doc, {
    startY: y,
    margin: { left, right: 8 },
    head: [['Particulars', 'Dr (Rs.)', 'Cr (Rs.)']],
    body: bodyRows,
    foot: [['Total', fmt(drTotal), fmt(crTotal)]],
    styles: { fontSize: 8, cellPadding: 1.5, font, lineColor: [200, 200, 200], lineWidth: 0.1 },
    headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [230, 235, 245], textColor: 0, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 'auto' },
      1: { halign: 'right', cellWidth: 30 },
      2: { halign: 'right', cellWidth: 30 },
    },
    didParseCell: rightAlignAmountColumns(1, 2),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 4;

  // ── Amount in words ────────────────────────────────────────────────────────
  doc.setFontSize(8);
  doc.setFont(font, 'bold');
  doc.text('In Words:', left, y);
  doc.setFont(font, 'normal');
  const inWords = _numToWordsIN(voucher.amount);
  const wordsLines: string[] = doc.splitTextToSize(inWords, right - left - 16);
  doc.text(wordsLines, left + 16, y);
  y += wordsLines.length * 3.5 + 2;

  // ── Narration ──────────────────────────────────────────────────────────────
  if (voucher.narration) {
    doc.setFontSize(7.5);
    doc.setFont(font, 'bold');
    doc.text('Narration:', left, y);
    doc.setFont(font, 'normal');
    const narrLines: string[] = doc.splitTextToSize(voucher.narration, right - left - 18);
    doc.text(narrLines, left + 18, y);
    y += narrLines.length * 3.5 + 2;
  }

  // ── Signature block (3-column: Cashier | Accountant | Manager) ─────────────
  // Reserve enough space at the bottom
  const sigY = pageH - 26;
  // 3 columns
  const colW = (right - left) / 3;
  const labels = ['Cashier', 'Accountant', 'Manager'];
  doc.setFontSize(7);
  doc.setDrawColor(80);
  doc.setLineWidth(0.3);
  for (let i = 0; i < 3; i++) {
    const cx = left + colW * i + colW / 2;
    doc.line(cx - 18, sigY, cx + 18, sigY);
    doc.setFont(font, 'bold');
    doc.text(labels[i], cx, sigY + 4, { align: 'center' });
    doc.setFont(font, 'normal');
    doc.setTextColor(110);
    doc.text('Date: ________', cx, sigY + 8, { align: 'center' });
    doc.setTextColor(0);
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  doc.setFontSize(6);
  doc.setTextColor(140);
  doc.text(`Generated by SahakarLekha.com  |  ${preparedOn()}`, left, pageH - 4);
  doc.text(`${voucher.voucherNo}`, right, pageH - 4, { align: 'right' });
  doc.setTextColor(0);

  const safeName = voucher.voucherNo.replace(/[^a-zA-Z0-9]/g, '_');
  const fileName = `Voucher_${safeName}.pdf`;
  if (opts.output === 'file') return new File([doc.output('blob')], fileName, { type: 'application/pdf' });
  doc.save(fileName);
}

// ── Purchase Record PDF (Internal record — mirror of Sale Invoice) ───────────
//
// Renders an internal accounting record for a purchase from a supplier. Layout
// mirrors the Sale Invoice — but Bill From = Supplier (their GSTIN, address,
// bank details), Bill To = Society (us). An "INTERNAL RECORD" watermark makes
// clear this is for our books, not a re-issued invoice to the supplier.

export interface PurchaseRecordInput {
  /** Reverse charge: the GST shown is self-assessed and owed to the government — it is not in the bill total. */
  rcmApplicable?: boolean;
  purchaseNo: string;
  date: string;
  creditDays?: number | null;
  dueDate?: string | null;
  lateFeeRule?: LateFeeRule | null;
  supplierBillNo?: string;
  supplierBillDate?: string;
  supplier: {
    legalName?: string;
    name?: string;
    tradeName?: string;
    supplierType?: string;
    addressLine1?: string;
    addressLine2?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    country?: string;
    mobile?: string;
    phone?: string;
    email?: string;
    gstin?: string;
    gstNo?: string;
    pan?: string;
    placeOfSupply?: string;
    contactPerson?: string;
    bankName?: string;
    accountNo?: string;
    ifsc?: string;
    branch?: string;
    upiId?: string;
    tdsSection?: string;
  };
  items: { itemName: string; unit: string; qty: number; rate: number; amount: number; hsn?: string }[];
  totalAmount: number;
  discount: number;
  netAmount: number;
  cgstPct: number;
  sgstPct: number;
  igstPct: number;
  tdsPct: number;
  tcsPct?: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  tdsAmount: number;
  tcsAmount?: number;
  taxAmount: number;
  /** net + tax + TCS − TDS − cash discount + round off. Already the payable — do NOT net TDS off it again. */
  grandTotal: number;
  /** 115 · cash discount after GST, and round off (both already inside grandTotal) */
  cashDiscount?: number;
  roundOff?: number;
  paymentMode: string;
  /** Credit bills only. Absent = not known here (member store credit) and nothing is printed. */
  paymentStatus?: BillPaymentState;
  narration?: string;
}

export function generatePurchaseRecordPDF(input: PurchaseRecordInput, society: SocietySettings): void {
  const doc = new jsPDF();
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const left = 12;
  const right = pageW - 12;

  const supplierGstin = input.supplier.gstin || input.supplier.gstNo;
  const buyerGstin = (society as { gstin?: string }).gstin;

  // Intra vs inter-state: society state vs supplier place of supply
  const societyState = (society.state || '').toLowerCase();
  const supplierState = (input.supplier.placeOfSupply || input.supplier.state || '').toLowerCase();
  const intraState = societyState && supplierState && societyState === supplierState;

  const isTaxRecord = !!supplierGstin && input.taxAmount > 0;

  // ── Top banner ──────────────────────────────────────────────────────────────
  doc.setFillColor(194, 65, 12);
  doc.rect(left, 10, right - left, 9, 'F');
  doc.setTextColor(255);
  doc.setFont(font, 'bold');
  doc.setFontSize(13);
  doc.text(isTaxRecord ? 'PURCHASE RECORD (TAX)' : 'PURCHASE RECORD', pageW / 2, 16.5, { align: 'center' });

  doc.setFontSize(7);
  doc.text('INTERNAL RECORD — Society Books', right - 2, 14.5, { align: 'right' });
  doc.setTextColor(0);

  // ── Diagonal watermark "INTERNAL RECORD" ───────────────────────────────────
  // Light gray, large, behind content so it's visible but doesn't overpower.
  doc.saveGraphicsState();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).setGState((doc as any).GState({ opacity: 0.08 }));
  doc.setFontSize(60);
  doc.setFont(font, 'bold');
  doc.setTextColor(180, 60, 20);
  doc.text('INTERNAL RECORD', pageW / 2, 160, { align: 'center', angle: -30 });
  doc.restoreGraphicsState();
  doc.setTextColor(0);

  // ── Supplier (Bill From) — FULL WIDTH centered, name wraps ────────────────
  const innerW = right - left;
  let y = 24;
  doc.setFontSize(11);
  doc.setFont(font, 'bold');
  doc.setTextColor(41, 82, 163);
  doc.text('From (Supplier):', left, y);
  doc.setTextColor(0);
  y += 5;

  doc.setFontSize(12);
  doc.setFont(font, 'bold');
  const supName = input.supplier.legalName || input.supplier.name || 'Supplier';
  const supLines: string[] = doc.splitTextToSize(supName, innerW - 4);
  doc.text(supLines, left, y);
  y += supLines.length * 5;

  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(70);
  const supAddr = [
    input.supplier.addressLine1 || input.supplier.address,
    input.supplier.addressLine2,
    input.supplier.city,
    input.supplier.state,
    input.supplier.pincode ? `PIN: ${input.supplier.pincode}` : null,
  ].filter(Boolean).join(', ');
  if (supAddr) {
    const supAddrLines: string[] = doc.splitTextToSize(supAddr, innerW - 4);
    doc.text(supAddrLines, left, y);
    y += supAddrLines.length * 4;
  }
  const supContact: string[] = [];
  if (input.supplier.mobile || input.supplier.phone) supContact.push(`Mobile: ${input.supplier.mobile || input.supplier.phone}`);
  if (input.supplier.email) supContact.push(`Email: ${input.supplier.email}`);
  if (supContact.length > 0) {
    doc.text(supContact.join('   '), left, y);
    y += 4;
  }
  const supTaxIds: string[] = [];
  if (supplierGstin) supTaxIds.push(`GSTIN: ${supplierGstin}`);
  if (input.supplier.pan) supTaxIds.push(`PAN: ${input.supplier.pan}`);
  if (supTaxIds.length > 0) {
    doc.setTextColor(0);
    doc.setFont(font, 'bold');
    doc.text(supTaxIds.join('   '), left, y);
    doc.setFont(font, 'normal');
    y += 5;
  }
  doc.setTextColor(0);

  // Divider
  y += 1;
  doc.setDrawColor(180);
  doc.setLineWidth(0.3);
  doc.line(left, y, right, y);
  y += 5;

  // ── Bill To (left) — Society — and Meta (right) ────────────────────────────
  const midX = pageW / 2;
  const leftColMax = midX - left - 5;
  const rightColStart = midX + 2;
  let leftY = y;
  let rightY = y;

  doc.setFontSize(9);
  doc.setFont(font, 'bold');
  doc.setTextColor(41, 82, 163);
  doc.text('Bill To (Us):', left, leftY);
  doc.setTextColor(0);
  leftY += 5;

  doc.setFontSize(10.5);
  const sLines: string[] = doc.splitTextToSize(society.name, leftColMax);
  doc.text(sLines, left, leftY);
  leftY += sLines.length * 4.5;

  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  const ourAddr = [society.address, society.district, society.state, society.pinCode ? `PIN: ${society.pinCode}` : null]
    .filter(Boolean).join(', ');
  if (ourAddr) {
    const oaLines: string[] = doc.splitTextToSize(ourAddr, leftColMax);
    doc.text(oaLines, left, leftY);
    leftY += oaLines.length * 4;
  }
  const ourTaxIds: string[] = [];
  if (buyerGstin) ourTaxIds.push(`GSTIN: ${buyerGstin}`);
  if (society.entityPan) ourTaxIds.push(`PAN: ${society.entityPan}`);
  if (ourTaxIds.length > 0) {
    doc.setFont(font, 'bold');
    doc.text(ourTaxIds.join('   '), left, leftY);
    doc.setFont(font, 'normal');
    leftY += 5;
  }

  // RIGHT — Meta
  doc.setFontSize(8.5);
  const metaPairs: [string, string][] = [
    ['Purchase No.', input.purchaseNo],
    ...(input.supplierBillNo ? [['Bill No.', input.supplierBillNo] as [string, string]] : []),
    ...(input.supplierBillDate ? [['Bill Date', fmtDate(input.supplierBillDate)] as [string, string]] : []),
    ['Date', fmtDate(input.date)],
    ['Place of Supply', input.supplier.placeOfSupply || input.supplier.state || '—'],
    paymentTermPair(input.paymentMode),
  ];
  for (const [k, v] of metaPairs) {
    doc.setFont(font, 'normal');
    doc.setTextColor(80);
    doc.text(k + ':', rightColStart, rightY);
    doc.setFont(font, 'bold');
    doc.setTextColor(0);
    const valLines: string[] = doc.splitTextToSize(v, right - rightColStart - 35);
    doc.text(valLines, right, rightY, { align: 'right' });
    rightY += Math.max(5, valLines.length * 4 + 1);
  }

  const by = Math.max(leftY, rightY) + 3;

  // ── Items table ────────────────────────────────────────────────────────────
  const tableHead = ['#', 'Item', 'HSN', 'Qty', 'Unit', 'Rate', 'Amount'];
  const tableBody = input.items.map((it, i) => [
    String(i + 1),
    it.itemName,
    it.hsn || '—',
    it.qty.toString(),
    it.unit,
    fmt(it.rate),
    fmt(it.amount),
  ]);

  autoTable(doc, {
    startY: by,
    margin: { left, right: 12 },
    head: [tableHead],
    body: tableBody,
    styles: { fontSize: 8, cellPadding: 2, font, lineColor: [200, 200, 200], lineWidth: 0.1 },
    headStyles: { fillColor: [194, 65, 12], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },
      1: { cellWidth: 'auto' },
      2: { halign: 'center', cellWidth: 18 },
      3: { halign: 'right', cellWidth: 14 },
      4: { halign: 'center', cellWidth: 14 },
      5: { halign: 'right', cellWidth: 22 },
      6: { halign: 'right', cellWidth: 26 },
    },
    didParseCell: rightAlignAmountColumns(5, 6),
  });

  // ── Totals block — right edge aligned ──────────────────────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastY = (doc as any).lastAutoTable.finalY;
  let ty = lastY + 4;
  const totalsRight = right;
  const totalsWidth = 80;
  const totalsLeft = totalsRight - totalsWidth;
  const labelX = totalsLeft + 3;
  const valueX = totalsRight - 3;
  doc.setFontSize(8.5);

  const addTotalsRow = (label: string, value: string, opts?: { bold?: boolean; fill?: [number, number, number] }) => {
    if (opts?.fill) {
      doc.setFillColor(...opts.fill);
      doc.rect(totalsLeft, ty - 4, totalsWidth, 6.5, 'F');
    }
    doc.setFont(font, opts?.bold ? 'bold' : 'normal');
    doc.setTextColor(opts?.fill ? 255 : 0);
    doc.text(label, labelX, ty);
    doc.text(value, valueX, ty, { align: 'right' });
    doc.setTextColor(0);
    ty += 5.5;
  };

  addTotalsRow('Subtotal', fmt(input.totalAmount));
  if (input.discount > 0) addTotalsRow('Trade Discount', '- ' + fmt(input.discount));
  addTotalsRow('Taxable Amount', fmt(input.netAmount), { bold: true });
  if (isTaxRecord) {
    if (intraState) {
      if (input.cgstAmount > 0) addTotalsRow(`CGST @ ${input.cgstPct}% (ITC)`, fmt(input.cgstAmount));
      if (input.sgstAmount > 0) addTotalsRow(`SGST @ ${input.sgstPct}% (ITC)`, fmt(input.sgstAmount));
    } else {
      if (input.igstAmount > 0) addTotalsRow(`IGST @ ${input.igstPct}% (ITC)`, fmt(input.igstAmount));
      if (input.cgstAmount > 0) addTotalsRow(`CGST @ ${input.cgstPct}% (ITC)`, fmt(input.cgstAmount));
      if (input.sgstAmount > 0) addTotalsRow(`SGST @ ${input.sgstPct}% (ITC)`, fmt(input.sgstAmount));
    }
    addTotalsRow(input.rcmApplicable ? 'RCM GST (not in total)' : 'Total ITC', fmt(input.taxAmount));
  }
  if (input.tdsAmount > 0) {
    addTotalsRow(`TDS @ ${input.tdsPct}% (deducted)`, '- ' + fmt(input.tdsAmount));
  }
  if ((input.tcsAmount || 0) > 0) {
    addTotalsRow(`TCS @ ${input.tcsPct || 0}% (collected by seller)`, '+ ' + fmt(input.tcsAmount!));
  }
  // grandTotal IS the payable — computeInvoiceTotals already took TDS out of it. Subtracting it
  // here again printed a bill one TDS short, in the figure AND in the words below.
  if (input.cashDiscount) addTotalsRow('Cash Discount (after GST)', '- ' + fmt(input.cashDiscount));
  if (input.roundOff) addTotalsRow('Round Off', (input.roundOff > 0 ? '+ ' : '- ') + fmt(Math.abs(input.roundOff)));
  addTotalsRow('Grand Total Payable', fmt(input.grandTotal), { bold: true, fill: [194, 65, 12] });
  ty += 2;

  // ── Amount in words ────────────────────────────────────────────────────────
  doc.setFontSize(8);
  doc.setFont(font, 'bold');
  doc.text('Amount in Words:', left, ty);
  doc.setFont(font, 'normal');
  const netPayable = input.grandTotal;
  const words = _numToWordsIN(netPayable);
  doc.text(words, left + 32, ty, { maxWidth: pageW - left - 32 - 12 });
  ty += 7;

  if (input.paymentStatus) ty = drawPaymentStatus(doc, font, input.paymentStatus, 'purchase', left, right, ty) + 2;

  // ── Supplier bank details (for our payment) ────────────────────────────────
  if (input.supplier.bankName || input.supplier.accountNo) {
    doc.setFillColor(245, 245, 245);
    doc.rect(left, ty - 3, right - left, 14, 'F');
    doc.setFontSize(7.5);
    doc.setFont(font, 'bold');
    doc.text("Supplier Bank Details (for our payment):", left + 2, ty);
    ty += 3.5;
    doc.setFont(font, 'normal');
    const bank: string[] = [];
    if (input.supplier.bankName) bank.push(`Bank: ${input.supplier.bankName}`);
    if (input.supplier.accountNo) bank.push(`A/c: ${input.supplier.accountNo}`);
    if (input.supplier.ifsc) bank.push(`IFSC: ${input.supplier.ifsc}`);
    if (input.supplier.branch) bank.push(`Branch: ${input.supplier.branch}`);
    if (input.supplier.upiId) bank.push(`UPI: ${input.supplier.upiId}`);
    doc.text(bank.join('   '), left + 2, ty, { maxWidth: right - left - 4 });
    ty += 8;
  }

  // ── Notes / TDS note ───────────────────────────────────────────────────────
  // Credit terms: on the paper from day one, so the party sees them.
  if (input.dueDate) {
    doc.setFontSize(7.5);
    doc.setFont(font, 'bold');
    doc.text(`Credit: ${input.creditDays} days  |  Due date: ${fmtDate(input.dueDate)}`, left, ty);
    doc.setFont(font, 'normal');
    ty += 4;
    if (isActiveRule(input.lateFeeRule)) {
      doc.text(`After the due date: ${describeLateFeeRule(input.lateFeeRule, false)}.`, left, ty);
      ty += 4;
    }
    ty += 2;
  }

  if (input.narration) {
    doc.setFontSize(7.5);
    doc.setTextColor(80);
    doc.text(`Notes: ${input.narration}`, left, ty, { maxWidth: pageW - left - 12 });
    doc.setTextColor(0);
    ty += 5;
  }
  if (input.tdsAmount > 0 && input.supplier.tdsSection) {
    doc.setFontSize(7.5);
    doc.setTextColor(80);
    doc.text(`TDS deducted under section ${input.supplier.tdsSection} of Income Tax Act.`, left, ty, { maxWidth: pageW - left - 12 });
    doc.setTextColor(0);
    ty += 5;
  }
  ty += 3;

  // ── Signature block (3-column: Cashier | Accountant | Manager) ────────────
  const pageH = doc.internal.pageSize.height;
  const sigY = Math.min(ty + 12, pageH - 30);
  const colW = (right - left) / 3;
  const labels = ['Cashier', 'Accountant', 'Manager'];
  doc.setFontSize(8);
  doc.setDrawColor(80);
  doc.setLineWidth(0.3);
  for (let i = 0; i < 3; i++) {
    const cx = left + colW * i + colW / 2;
    doc.line(cx - 22, sigY, cx + 22, sigY);
    doc.setFont(font, 'bold');
    doc.text(labels[i], cx, sigY + 5, { align: 'center' });
    doc.setFont(font, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(110);
    doc.text('Date: __________', cx, sigY + 10, { align: 'center' });
    doc.setTextColor(0);
    doc.setFontSize(8);
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  doc.setFontSize(6.5);
  doc.setTextColor(140);
  doc.text(`Generated by SahakarLekha.com  |  ${preparedOn()}  |  INTERNAL RECORD — not for issue to supplier`, left, pageH - 8);
  doc.text(`${input.purchaseNo}`, right, pageH - 8, { align: 'right' });
  doc.setTextColor(0);

  const safePurchaseNo = input.purchaseNo.replace(/[^a-zA-Z0-9]/g, '_');
  const safeSupplier = (input.supplier.legalName || input.supplier.name || 'Supplier').replace(/[^a-zA-Z0-9]/g, '_').substring(0, 30);
  doc.save(`PurchaseRecord_${safePurchaseNo}_${safeSupplier}.pdf`);
}

// ─── Blank working formats (/downloads) ───────────────────────────────────────
// A blank register / form drawn with the SAME helpers as every report (addHeader, autoTable, signatures,
// page numbers), so a downloaded format looks like the app's own output. The society block is left blank to be
// filled by hand. Generic formats only — the footer says so on every page (no statutory claim).
export function generateBlankFormatPDF(spec: BlankPdfSpec): void {
  const doc = new jsPDF({ orientation: spec.orientation, format: spec.pageSize ?? 'a4' });
  const blankSociety = {
    name: 'Name of the Society: ______________________________',
    registrationNo: '____________', financialYear: '20____-____',
  } as unknown as SocietySettings;
  // No reportCode → no "Report ID" line: a blank form has no report identity (and on A5 it collided with the subtitle).
  const { startY, font } = addHeader(doc, spec.title, blankSociety, spec.subtitle);
  const form = Array.isArray(spec.rows);
  const body = form
    ? (spec.rows as string[]).map((label) => [label, ''])
    : Array.from({ length: spec.rows as number }, () => spec.columns.map(() => ''));
  autoTable(doc, {
    startY: startY + 2,
    head: [spec.columns],
    body,
    theme: 'grid',
    styles: { fontSize: spec.pageSize === 'a5' ? 8 : 7.5, minCellHeight: form ? 9 : 7, valign: 'middle' },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    columnStyles: form ? { 0: { cellWidth: spec.pageSize === 'a5' ? 48 : 70, fontStyle: 'bold' } } : {},
  });
  const endY = (doc as any).lastAutoTable.finalY + 6;
  const pageW = doc.internal.pageSize.width;
  doc.setFontSize(6.5);
  doc.setFont(font, 'normal');
  doc.setTextColor(90);
  doc.text(
    doc.splitTextToSize('Generic working format from SahakarLekha (sahakarlekha.com/downloads). Not a statutory form: where your State Act, Rules or bye-laws prescribe a format, that format applies.', pageW - 30),
    15, endY,
  );
  doc.setTextColor(0);
  addDocumentSignatureBlock(doc, font, spec.signatures, endY + 8);
  addPageNumbers(doc, font);
  doc.save(`${spec.file}.pdf`);
}

// ── Group Schedule / समूह अनुसूची (2026-10-16) ─────────────────────────────────────────────────────────────────────
// "LIST OF <GROUP> AS ON <DATE>" — the party-wise list the cooperative audit attaches to the Balance Sheet. One schedule
// per page (the "all schedules" export starts every head on a new page). Rows come from lib/reports/groupSchedule
// (the Trial Balance's own figures); Hindi names print through the Devanagari cell renderer.
export function generateGroupSchedulePDF(schedules: GroupSchedule[], society: SocietySettings, asOnDate: string, fyStart: string, fileStem = 'GroupSchedule') {
  const doc = new jsPDF({ orientation: 'landscape' });
  let font = '';
  const money = (n: number) => (Math.abs(n) >= 0.005 ? `${fmt(Math.abs(n))} ${n > 0 ? 'Dr' : 'Cr'}` : '-');
  const plain = (n: number) => (Math.abs(n) >= 0.005 ? fmt(n) : '-');
  const nameCell = (en: string, hi: string) => (hi && hi.trim() && hi.trim() !== en.trim() ? `${en}\n${hi}` : en);
  schedules.forEach((s, i) => {
    if (i > 0) doc.addPage();
    const head = addHeader(doc, `LIST OF ${s.titleEn.toUpperCase()} AS ON ${fmtDate(asOnDate)}`, society,
      `Period: ${fmtDate(fyStart)} to ${fmtDate(asOnDate)} | ${s.ledgerCount} ledger(s)`, { reportCode: 'GS' });
    font = head.font;
    const body: RowInput[] = [];
    for (const sec of s.sections) {
      body.push([{ content: nameCell(sec.titleEn.toUpperCase(), sec.titleHi), colSpan: 6, styles: { fontStyle: 'bold', fillColor: [232, 240, 254] } }]);
      for (const r of sec.rows) {
        const pad = '   '.repeat(r.depth);
        if (r.kind === 'subhead') {
          body.push([{ content: '', styles: { fillColor: [245, 245, 245] } },
            { content: `${pad}${nameCell(r.nameEn, r.nameHi)} (sub-total)`, styles: { fontStyle: 'bolditalic', fillColor: [245, 245, 245] } },
            ...[money(r.opening), plain(r.debit), plain(r.credit), money(r.closing)].map((c) => ({ content: c, styles: { fontStyle: 'bolditalic' as const, fillColor: [245, 245, 245] as [number, number, number] } }))]);
        } else {
          body.push([String(r.serial ?? ''), `${pad}${nameCell(r.nameEn, r.nameHi)}`, money(r.opening), plain(r.debit), plain(r.credit), money(r.closing)]);
        }
      }
      body.push([{ content: '', styles: { fontStyle: 'bold' } }, { content: `Total - ${sec.titleEn}`, styles: { fontStyle: 'bold' } },
        ...[money(sec.total.opening), plain(sec.total.debit), plain(sec.total.credit), money(sec.total.closing)].map((c) => ({ content: c, styles: { fontStyle: 'bold' as const } }))]);
    }
    const g = s.grand;
    autoTable(doc, {
      startY: head.startY,
      margin: { left: 15, right: 15 },
      head: [['Sr', 'Name (English / Hindi)', 'Opening', 'Debit', 'Credit', 'Closing']],
      body,
      foot: [
        ['', `GRAND TOTAL - ${s.titleEn}`, money(g.opening), plain(g.debit), plain(g.credit), money(g.closing)],
        ['', 'Gross Dr / Gross Cr', `${fmt(g.openingDr)} Dr / ${fmt(g.openingCr)} Cr`, '', '', `${fmt(g.closingDr)} Dr / ${fmt(g.closingCr)} Cr`],
      ],
      showFoot: 'lastPage',
      styles: { fontSize: 8, cellPadding: 1.6, font, overflow: 'linebreak' },
      headStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [41, 82, 163], textColor: 255, fontStyle: 'bold' },
      columnStyles: { 0: { cellWidth: 12 }, 2: { halign: 'right', cellWidth: 38 }, 3: { halign: 'right', cellWidth: 30 }, 4: { halign: 'right', cellWidth: 30 }, 5: { halign: 'right', cellWidth: 38 } },
    });
  });
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName(fileStem, society));
}

/**
 * Member-audit M2 (2026-10-16): the letter that tells a refused applicant why (Haryana Rules r.17: "communicate its
 * decision together with reasons thereof") and when an appeal is due (Act s.114(1)(c), (2): 60 days). Labels are
 * English (helvetica); the reason is the user's own text and may be Hindi — doc.text draws it through pdfDevanagari.
 */
export function generateMemberRefusalLetterPDF(member: Member, society: SocietySettings): void {
  const doc = new jsPDF('p', 'mm', 'a4');
  const font = setupFont(doc);
  const pageW = doc.internal.pageSize.width;
  const cx = pageW / 2;
  const mL = 20;
  const textW = pageW - 40;
  const decided = member.decidedAt || new Date().toISOString().split('T')[0];
  const applied = applicationReceivedOn(member);
  const lastAppeal = appealLastDate(decided);

  doc.setFontSize(12);
  doc.setFont(font, 'bold');
  doc.text(society.name, cx, 18, { align: 'center' });
  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  const addrParts = [society.address, society.district, society.state ? getStateName(society.state) : ''].filter(Boolean);
  if (addrParts.length) doc.text(addrParts.join(', '), cx, 24, { align: 'center' });
  if (society.registrationNo) doc.text(`Reg. No.: ${society.registrationNo}`, cx, 29, { align: 'center' });
  doc.setLineWidth(0.4);
  doc.line(mL, 32, pageW - mL, 32);

  let y = 40;
  doc.setFontSize(10);
  doc.text(`Ref.: ${member.memberId}`, mL, y);
  doc.text(`Date: ${fmtDate(decided)}`, pageW - mL, y, { align: 'right' });
  y += 10;
  doc.text('To,', mL, y); y += 5;
  doc.text(member.name, mL, y); y += 5;
  if (member.fatherName) { doc.text(`S/o, D/o, W/o: ${member.fatherName}`, mL, y); y += 5; }
  if (member.address) { const a = doc.splitTextToSize(member.address, textW); doc.text(a, mL, y); y += a.length * 5; }
  y += 4;
  doc.setFont(font, 'bold');
  doc.text(`Subject: Your application for membership${applied ? ` received on ${fmtDate(applied)}` : ''}.`, mL, y);
  y += 9;
  doc.setFont(font, 'normal');
  const body = doc.splitTextToSize('Your application for membership of the society has been considered and has not been accepted, for the reason(s) stated below:', textW);
  doc.text(body, mL, y); y += body.length * 5 + 3;

  doc.setFont(font, 'bold');
  doc.text('Reason(s):', mL, y); y += 6;
  doc.setFont(font, 'normal');
  const reason = member.rejectionReason || '-';
  const rLines = doc.splitTextToSize(reason, textW - 6);
  doc.text(reason, mL + 6, y, { maxWidth: textW - 6 });
  y += Math.max(rLines.length, 2) * 5 + 6;

  // Stage C: s.114(1)(c) gives the appeal against a refusal for "a co-operative society, other than a producer society"
  // (s.2(p)) — a producer society's letter must not promise a s.114 appeal. Verified record only (migration 125).
  const producer = society.producerSociety === true;
  const appeal = doc.splitTextToSize(
    producer && isHaryana(society.state)
      ? 'If you are aggrieved by this decision, you may seek any remedy available under the bye-laws of the society and the Haryana Co-operative Societies Act, 1984.'
      : `If you are aggrieved by this decision, you may file an appeal within 60 days of the decision${lastAppeal ? ` (on or before ${fmtDate(lastAppeal)})` : ''}`
        + (isHaryana(society.state) ? ' under section 114 of the Haryana Co-operative Societies Act, 1984.' : ' before the authority provided under the Co-operative Societies Act of the State.'),
    textW);
  doc.text(appeal, mL, y); y += appeal.length * 5 + 3;
  const refund = doc.splitTextToSize('Please contact the society office for the return of any amount deposited with the application.', textW);
  doc.text(refund, mL, y); y += refund.length * 5 + 12;

  const sig = getSignatoryNames(society);
  addDocumentSignatureBlock(doc, font, ['Secretary', 'President'], y, undefined, [sig.secretary, sig.president]);
  doc.save(pdfFileName('MembershipRefusal', society));
}

/**
 * Member-audit M3 (2026-10-17): the share certificate (Model Bye-laws PACS cl.8(ii): number of shares and amount
 * paid, signed by the President and the Secretary / CEO). Landscape A5 with a border. Labels English (helvetica);
 * the member's name / father / address may be Hindi — doc.text draws them through pdfDevanagari.
 */
export function generateShareCertificatePDF(member: Member, society: SocietySettings): void {
  const doc = new jsPDF('l', 'mm', 'a5');
  const font = setupFont(doc);
  const W = doc.internal.pageSize.width;
  const H = doc.internal.pageSize.height;
  const cx = W / 2;
  doc.setDrawColor(41, 82, 163);
  doc.setLineWidth(1.2);
  doc.rect(6, 6, W - 12, H - 12);
  doc.setLineWidth(0.3);
  doc.rect(8.5, 8.5, W - 17, H - 17);

  doc.setFont(font, 'bold');
  doc.setFontSize(13);
  doc.text(society.name, cx, 19, { align: 'center', maxWidth: W - 30 });
  doc.setFont(font, 'normal');
  doc.setFontSize(8);
  const addr = [society.address, society.district, society.state ? getStateName(society.state) : ''].filter(Boolean).join(', ');
  if (addr) doc.text(addr, cx, 25, { align: 'center' });
  if (society.registrationNo) doc.text(`Reg. No.: ${society.registrationNo}`, cx, 29.5, { align: 'center' });

  doc.setFont(font, 'bold');
  doc.setFontSize(15);
  doc.setTextColor(41, 82, 163);
  doc.text('SHARE CERTIFICATE', cx, 40, { align: 'center' });
  doc.setTextColor(0);
  if (member.shareCertStatus === 'reissued') {
    doc.setFontSize(8);
    doc.text('(DUPLICATE / RE-ISSUED)', cx, 45, { align: 'center' });
  }

  doc.setFontSize(9);
  doc.setFont(font, 'normal');
  doc.text(`Certificate No.: ${member.shareCertNo || '-'}`, 16, 52);
  doc.text(`Member No.: ${member.memberId}`, W - 16, 52, { align: 'right' });

  const count = member.shareCount || 0;
  const face = member.shareFaceValue || 0;
  const paid = member.shareCapital || 0;
  doc.setFontSize(10);
  let y = 62;
  doc.text('This is to certify that', 16, y); y += 7;
  // A line per wrapped row: a multi-line address (Enter in the form) used to run into the next line (live M925).
  const block = (text: string, gap = 6) => {
    const lines = doc.splitTextToSize(text.replace(/\s*\n\s*/g, ', '), W - 32) as string[];
    doc.text(lines, 16, y);
    y += (lines.length - 1) * 4.6 + gap;
  };
  doc.setFont(font, 'bold');
  block(member.name);
  doc.setFont(font, 'normal');
  if (member.fatherName) block(`S/o, D/o, W/o: ${member.fatherName}`);
  if (member.address) block(`Resident of: ${member.address}`, 7);
  const body = doc.splitTextToSize(
    `is the registered holder of ${count || '-'} share(s) of ${face ? fmt(face) : '-'} each, amount paid ${fmt(paid)}, `
    + 'in the above society, subject to the Act, the Rules and the bye-laws of the society.', W - 32);
  doc.text(body, 16, y); y += body.length * 5 + 3;
  doc.setFontSize(9);
  doc.text(`Issued on: ${member.shareCertIssuedAt ? fmtDate(member.shareCertIssuedAt) : '-'}`, 16, y);

  // Signatures drawn here: addSignatureBlock needs 35 mm and would push them onto a second A5 page.
  const sig = getSignatoryNames(society);
  doc.setLineWidth(0.3);
  doc.setDrawColor(80);
  ([[W * 0.25, 'Secretary', sig.secretary], [W * 0.75, 'President', sig.president]] as const).forEach(([x, label, name]) => {
    doc.line(x - 28, H - 24, x + 28, H - 24);
    doc.setFontSize(8);
    if (name) doc.text(name, x, H - 26, { align: 'center' });
    doc.text(label, x, H - 19, { align: 'center' });
  });
  doc.save(pdfFileName(`ShareCertificate_${member.memberId}`, society));
}

/**
 * Member-audit M5 (2026-10-17): the voters list as on a date (Haryana Rules App. A para 35 — prepared by the Manager
 * and exhibited for objections; Act s.20(d) — defaulters have no vote) and the defaulters list for the general
 * meeting (Act s.25(3)(d)). The rows are built by lib/members/voters (one rule for screen, PDF and Excel).
 */
export function generateVotersListPDF(voters: Member[], society: SocietySettings, asOnDate: string): void {
  const doc = new jsPDF({ orientation: 'portrait' });
  const { startY, font } = addHeader(doc, 'LIST OF VOTERS', society, `As on ${fmtDate(asOnDate)}  |  ${voters.length} voter(s)`, { reportCode: 'VL' });
  autoTable(doc, {
    startY: startY + 2,
    head: [['S.No', 'Member No.', 'Name', 'Father / Husband', 'Address', 'Signature']],
    body: voters.map((m, i) => [String(i + 1), m.memberId, m.name, m.fatherName || '', m.address || '', '']),
    styles: { fontSize: 8, cellPadding: 1.8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 12 }, 1: { cellWidth: 22 }, 5: { cellWidth: 28 } },
  });
  const y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(60);
  doc.text('Members in default of any sum due to the society, nominal members and members who had ceased are not entered (Act s.20).', 15, y, { maxWidth: doc.internal.pageSize.width - 30 });
  doc.text('Objections, if any, may be filed with the Returning Officer within the period notified.', 15, y + 5);
  doc.setTextColor(0);
  addSignatureBlock(doc, font, ['Secretary / Manager\n(with Seal)', 'Returning Officer'], y + 14);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('VotersList', society, asOnDate));
}

export function generateDefaulterListPDF(rows: { member: Member; amount: number; items: string[] }[], society: SocietySettings, asOnDate: string): void {
  const doc = new jsPDF({ orientation: 'portrait' });
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const { startY, font } = addHeader(doc, 'LIST OF DEFAULTERS', society, `As on ${fmtDate(asOnDate)}  |  ${rows.length} member(s)`, { reportCode: 'DL' });
  autoTable(doc, {
    startY: startY + 2,
    head: [['S.No', 'Member No.', 'Name', 'Father / Husband', 'Overdue', 'Amount (Rs.)']],
    body: rows.map((r, i) => [String(i + 1), r.member.memberId, r.member.name, r.member.fatherName || '', r.items.join(', '), fmt(r.amount)]),
    foot: [['', '', '', '', 'Total', fmt(total)]],
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
    footStyles: { fontStyle: 'bold' },
    columnStyles: { 5: { halign: 'right' } },
    didParseCell: rightAlignAmountColumns(5),
  });
  const y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(8);
  doc.setFont(font, 'normal');
  doc.setTextColor(60);
  doc.text('Placed before the annual general meeting (Haryana Co-operative Societies Act, 1984, s.25(3)(d)).', 15, y);
  doc.setTextColor(0);
  addSignatureBlock(doc, font, ['Secretary / Manager', 'President'], y + 8);
  addPageNumbers(doc, font, society?.name);
  doc.save(pdfFileName('DefaulterList', society, asOnDate));
}
