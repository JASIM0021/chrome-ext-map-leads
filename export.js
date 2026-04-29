// ===== Lightweight XLSX Builder =====
// Generates valid .xlsx files without external dependencies
// Uses Open XML format (SpreadsheetML)

function buildXLSX(data) {
  // data: 2D array, first row = headers
  const rows = data.map((row, rIdx) =>
    `<row r="${rIdx + 1}">${row.map((cell, cIdx) => {
      const colLetter = colToLetter(cIdx + 1);
      const ref = `${colLetter}${rIdx + 1}`;
      const val = String(cell || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
      const isHeader = rIdx === 0;
      if (isHeader) {
        return `<c r="${ref}" t="inlineStr" s="1"><is><t>${val}</t></is></c>`;
      }
      // Check if number
      if (val !== '' && !isNaN(val) && val.trim() !== '') {
        return `<c r="${ref}"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t>${val}</t></is></c>`;
    }).join('')}</row>`
  ).join('');

  const maxCol = Math.max(...data.map(r => r.length));
  const colDefs = Array.from({length: maxCol}, (_, i) => `<col min="${i+1}" max="${i+1}" width="20" bestFit="1"/>`).join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView tabSelected="1" workbookViewId="0"><selection activeCell="A1"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <cols>${colDefs}</cols>
  <sheetData>${rows}</sheetData>
  <sheetProtection sheet="0"/>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts>
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
  </fonts>
  <fills>
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0077B6"/></patternFill></fill>
  </fills>
  <borders><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const pkgRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  // Build ZIP manually (stored, no compression)
  const files = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: pkgRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
    { name: 'xl/styles.xml', data: stylesXml },
  ];

  const zip = buildZip(files);
  return btoa(zip);
}

function colToLetter(n) {
  let s = '';
  while (n > 0) {
    n--;
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}

// ===== Minimal ZIP builder (store method) =====
function buildZip(files) {
  let centralDir = '';
  let localFiles = '';
  let offset = 0;
  const offsets = [];

  files.forEach(file => {
    offsets.push(offset);
    const name = file.name;
    const data = file.data;
    const nameBytes = encodeString(name);
    const dataBytes = encodeString(data);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader =
      '\x50\x4b\x03\x04' +         // signature
      '\x14\x00' +                   // version needed
      '\x00\x00' +                   // flags
      '\x00\x00' +                   // compression (stored)
      '\x00\x00\x00\x00' +           // mod time/date
      uint32LE(crc) +                // CRC32
      uint32LE(size) +               // compressed size
      uint32LE(size) +               // uncompressed size
      uint16LE(nameBytes.length) +   // name length
      '\x00\x00' +                   // extra length
      nameBytes +
      dataBytes;

    localFiles += localHeader;
    offset += localHeader.length;

    centralDir +=
      '\x50\x4b\x01\x02' +          // central dir signature
      '\x14\x00' +                   // version made by
      '\x14\x00' +                   // version needed
      '\x00\x00' +                   // flags
      '\x00\x00' +                   // compression
      '\x00\x00\x00\x00' +           // mod time/date
      uint32LE(crc) +
      uint32LE(size) +
      uint32LE(size) +
      uint16LE(nameBytes.length) +
      '\x00\x00' +                   // extra len
      '\x00\x00' +                   // comment len
      '\x00\x00' +                   // disk start
      '\x00\x00' +                   // int attribs
      '\x00\x00\x00\x00' +           // ext attribs
      uint32LE(offsets[offsets.length - 1]) +
      nameBytes;
  });

  const centralDirOffset = offset;
  const centralDirSize = centralDir.length;
  const numFiles = files.length;

  const eocd =
    '\x50\x4b\x05\x06' +             // EOCD signature
    '\x00\x00' +                       // disk number
    '\x00\x00' +                       // disk with central dir
    uint16LE(numFiles) +               // entries on disk
    uint16LE(numFiles) +               // total entries
    uint32LE(centralDirSize) +         // central dir size
    uint32LE(centralDirOffset) +       // central dir offset
    '\x00\x00';                        // comment length

  return localFiles + centralDir + eocd;
}

function encodeString(str) {
  // UTF-8 encode
  let result = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 128) {
      result += str[i];
    } else if (code < 2048) {
      result += String.fromCharCode((code >> 6) | 192, (code & 63) | 128);
    } else {
      result += String.fromCharCode((code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128);
    }
  }
  return result;
}

function uint16LE(n) {
  return String.fromCharCode(n & 0xff, (n >> 8) & 0xff);
}

function uint32LE(n) {
  return String.fromCharCode(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
}

function crc32(str) {
  let crc = -1;
  const table = getCRCTable();
  for (let i = 0; i < str.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ str.charCodeAt(i)) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

let _crcTable = null;
function getCRCTable() {
  if (_crcTable) return _crcTable;
  _crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    _crcTable[i] = c;
  }
  return _crcTable;
}
