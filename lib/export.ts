export type ExportCell = string | number | boolean | null | undefined;

export function escapeCsvCell(value: ExportCell): string {
  const str = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildCsv(headers: string[], rows: ExportCell[][]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function escapeXml(value: ExportCell): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export type ExcelSheet = {
  name: string;
  headers: string[];
  rows: ExportCell[][];
};

/**
 * Generates an Excel 2003 XML Spreadsheet (.xls) workbook supporting multiple worksheets
 * without external binary dependencies. Opens natively in Microsoft Excel & LibreOffice.
 */
export function buildExcelWorkbookXml(sheets: ExcelSheet[]): string {
  const sheetXml = sheets.map((sheet) => {
    const safeName = escapeXml(sheet.name.slice(0, 31) || 'Sheet1');
    const headerRow = `<Row>${sheet.headers.map((h) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`).join('')}</Row>`;
    const dataRows = sheet.rows.map((row) => {
      const cells = row.map((cell) => {
        if (typeof cell === 'number' && Number.isFinite(cell)) {
          return `<Cell><Data ss:Type="Number">${cell}</Data></Cell>`;
        }
        return `<Cell><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`;
      }).join('');
      return `<Row>${cells}</Row>`;
    }).join('');
    return `<Worksheet ss:Name="${safeName}"><Table>${headerRow}${dataRows}</Table></Worksheet>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="hdr"><Font ss:Bold="1"/><Interior ss:Color="#EDFBF1" ss:Pattern="Solid"/></Style>
 </Styles>
 ${sheetXml}
</Workbook>`;
}

export function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
