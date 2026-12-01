import * as XLSX from 'xlsx';

export interface AnalyticsExportRow {
  Organization: string;
  Inspection_ID: string;
  Centre_Code: string;
  Centre_Name: string;
  District: string;
  State: string;
  Director_Name: string;
  Director_Email: string;
  GPS_Status: string;
  Workflow_Status: string;
  Overall_Score: number;
  Total_Students: string;
  Active_Students: string;
  Total_Machines: string;
  Submitted_At: string;
  Updated_At: string;
}

export function exportReportToCsv(rows: AnalyticsExportRow[], filename: string): void {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]) as (keyof AnalyticsExportRow)[];
  const escape = (val: unknown) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvLines = [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => escape(r[h])).join(',')),
  ];
  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportReportToExcel(
  rows: AnalyticsExportRow[],
  sheetName: string,
  filename: string
): void {
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31));
  XLSX.writeFile(workbook, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}
