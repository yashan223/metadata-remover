"use strict";

const isPdfFile = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

const PDF_NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)/y;
const PDF_REFERENCE = /\s+(\d+)\s+R(?![A-Za-z0-9])/y;

const BLANK_XMP =
  '<?xpacket begin="\xEF\xBB\xBF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>\n' +
  '<?xpacket end="w"?>';

const blankXmpStream = () =>
  `<< /Type /Metadata /Subtype /XML /Length ${BLANK_XMP.length} >>\nstream\n${BLANK_XMP}\nendstream`;

async function inflate(bytes) {
  const run = async (format) => {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };

  try {
    return await run("deflate");
  } catch (error) {
    return run("deflate-raw");
  }
}

function pdfSkip(s, index) {
  let i = index;

  for (;;) {
    const ch = s[i];
    if (ch === undefined) return i;
    if (ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\f" || ch === "\0") {
      i++;
      continue;
    }
    if (ch === "%") {
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++;
      continue;
    }
    return i;
  }
}

function pdfName(s, index) {
  let i = index + 1;

  while (i < s.length) {
    const ch = s[i];
    if (
      ch === " " || ch === "\n" || ch === "\r" || ch === "\t" || ch === "\f" || ch === "\0" ||
      ch === "/" || ch === "[" || ch === "]" || ch === "<" || ch === ">" ||
      ch === "(" || ch === ")" || ch === "{" || ch === "}" || ch === "%"
    ) break;
    i++;
  }

  return { name: s.slice(index + 1, i), end: i };
}

function pdfValue(s, index, depth = 0) {
  if (depth > 64) throw new Error("This PDF is nested too deeply.");

  let i = pdfSkip(s, index);
  const ch = s[i];
  if (ch === undefined) throw new Error("This PDF ends unexpectedly.");

  if (ch === "<" && s[i + 1] === "<") {
    i += 2;
    const dict = new Map();

    for (;;) {
      i = pdfSkip(s, i);
      if (s[i] === undefined) throw new Error("This PDF has an unterminated dictionary.");
      if (s[i] === ">" && s[i + 1] === ">") {
        i += 2;
        break;
      }
      if (s[i] !== "/") {
        i++;
        continue;
      }
      const key = pdfName(s, i);
      const value = pdfValue(s, key.end, depth + 1);
      dict.set(key.name, value);
      i = value.end;
    }

    return { t: "dict", v: dict, end: i };
  }

  if (ch === "[") {
    i++;
    const list = [];

    for (;;) {
      i = pdfSkip(s, i);
      if (s[i] === undefined) throw new Error("This PDF has an unterminated array.");
      if (s[i] === "]") {
        i++;
        break;
      }
      const value = pdfValue(s, i, depth + 1);
      list.push(value);
      i = value.end;
    }

    return { t: "array", v: list, end: i };
  }

  if (ch === "(") {
    let j = i + 1;
    let level = 1;

    while (j < s.length && level > 0) {
      const current = s[j];
      if (current === "\\") {
        j += 2;
        continue;
      }
      if (current === "(") level++;
      else if (current === ")") level--;
      j++;
    }

    return { t: "string", v: s.slice(i, j), end: j };
  }

  if (ch === "<") {
    const close = s.indexOf(">", i + 1);
    if (close < 0) throw new Error("This PDF has an unterminated string.");
    return { t: "hex", v: s.slice(i, close + 1), end: close + 1 };
  }

  if (ch === "/") {
    const name = pdfName(s, i);
    return { t: "name", v: name.name, end: name.end };
  }

  if (s.startsWith("true", i)) return { t: "bool", v: true, end: i + 4 };
  if (s.startsWith("false", i)) return { t: "bool", v: false, end: i + 5 };
  if (s.startsWith("null", i)) return { t: "null", v: null, end: i + 4 };

  PDF_NUMBER.lastIndex = i;
  const number = PDF_NUMBER.exec(s);

  if (number) {
    const end = i + number[0].length;
    PDF_REFERENCE.lastIndex = end;
    const reference = PDF_REFERENCE.exec(s);
    if (reference) {
      return { t: "ref", n: Number(number[0]), g: Number(reference[1]), end: end + reference[0].length };
    }
    return { t: "num", v: Number(number[0]), end };
  }

  throw new Error(`This PDF has an unexpected token at ${i}.`);
}

const pdfNumber = (value) => (value && value.t === "num" && Number.isFinite(value.v) ? value.v : null);
const pdfRefNumber = (value) => (value && value.t === "ref" ? value.n : null);
const pdfNameValue = (value) => (value && value.t === "name" ? value.v : null);

function applyPredictor(data, parms, fallbackColumns) {
  const setting = (key, fallback) => {
    const value = parms.get(key);
    return value && value.t === "num" ? value.v : fallback;
  };

  const predictor = setting("Predictor", 1);
  if (predictor < 2) return data;

  const colors = setting("Colors", 1);
  const bits = setting("BitsPerComponent", 8);
  const columns = setting("Columns", fallbackColumns || 1);
  const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
  const rowLength = Math.ceil((colors * bits * columns) / 8);
  if (!rowLength) return data;

  if (predictor === 2) {
    for (let row = 0; row + rowLength <= data.length; row += rowLength) {
      for (let i = bpp; i < rowLength; i++) data[row + i] = (data[row + i] + data[row + i - bpp]) & 0xff;
    }
    return data;
  }

  const out = new Uint8Array(Math.ceil(data.length / (rowLength + 1)) * rowLength);
  let previous = new Uint8Array(rowLength);
  let source = 0;
  let target = 0;

  while (source < data.length) {
    const filter = data[source++];
    const row = data.slice(source, source + rowLength);
    source += rowLength;

    for (let i = 0; i < row.length; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = previous[i] || 0;
      const upLeft = i >= bpp ? previous[i - bpp] || 0 : 0;
      const value = row[i];

      if (filter === 1) row[i] = (value + left) & 0xff;
      else if (filter === 2) row[i] = (value + up) & 0xff;
      else if (filter === 3) row[i] = (value + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        row[i] = (value + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
      }
    }

    previous = row;
    out.set(row, target);
    target += rowLength;
  }

  return out.subarray(0, target);
}

async function decodeStream(bytes, dict, fallbackColumns) {
  const filters = [];
  const collect = (value) => {
    if (!value) return;
    if (value.t === "name") filters.push(value.v);
    else if (value.t === "array") value.v.forEach(collect);
  };

  collect(dict.get("Filter"));
  if (!filters.length) return bytes;

  const params = dict.get("DecodeParms") || dict.get("DP");
  let data = bytes;

  for (let i = 0; i < filters.length; i++) {
    const name = filters[i].replace(/Decode$/, "");

    if (name === "Flate" || name === "Fl") {
      data = await inflate(data);
    } else if (name === "ASCIIHex" || name === "AHx") {
      const hex = latin1.decode(data).split(">")[0].replace(/[^0-9A-Fa-f]/g, "");
      const out = new Uint8Array(hex.length >> 1);
      for (let k = 0; k < out.length; k++) out[k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16);
      data = out;
    } else {
      throw new Error(`This PDF uses an unsupported filter (${filters[i]}).`);
    }

    const parm = params && params.t === "array" ? params.v[i] : params;
    if (parm && parm.t === "dict") data = applyPredictor(data, parm.v, fallbackColumns);
  }

  return data;
}

function pdfObjectAt(s, offset) {
  const header = /(\d+)\s+(\d+)\s+obj\b/y;
  header.lastIndex = pdfSkip(s, offset);
  const match = header.exec(s);
  if (!match) return null;

  const num = Number(match[1]);
  const gen = Number(match[2]);
  const bodyStart = header.lastIndex;

  let value;
  try {
    value = pdfValue(s, bodyStart);
  } catch (error) {
    return null;
  }

  let i = pdfSkip(s, value.end);
  let stream = null;

  if (s.startsWith("stream", i)) {
    i += 6;
    if (s[i] === "\r") i++;
    if (s[i] === "\n") i++;
    stream = { start: i, dict: value };
  }

  return { num, gen, value, bodyStart, stream };
}

function pdfStreamRange(s, object) {
  const start = object.stream.start;
  const declared = pdfNumber(object.stream.dict.v.get("Length"));

  if (declared != null && declared >= 0 && start + declared <= s.length) {
    const end = start + declared;
    if (/^\s*endstream/.test(s.slice(end, end + 24))) return { start, end };
  }

  let at = start;

  while (at < s.length) {
    const found = s.indexOf("endstream", at);
    if (found < 0) return null;
    if (s.startsWith("endobj", pdfSkip(s, found + 9))) {
      let end = found;
      if (s[end - 1] === "\n") end--;
      if (s[end - 1] === "\r") end--;
      return { start, end };
    }
    at = found + 9;
  }

  return null;
}

function pdfObjectEnd(s, object) {
  if (object.stream) {
    const range = pdfStreamRange(s, object);
    if (!range) return -1;
    const endstream = s.indexOf("endstream", range.end);
    if (endstream < 0) return -1;
    return s.indexOf("endobj", endstream + 9);
  }

  const at = pdfSkip(s, object.value.end);
  if (s.startsWith("endobj", at)) return at;
  return s.indexOf("endobj", object.value.end);
}

function findStartXref(s) {
  const at = s.lastIndexOf("startxref");
  if (at < 0) return null;
  const match = /startxref\s+(\d+)/.exec(s.slice(at, at + 40));
  return match ? Number(match[1]) : null;
}

function readXrefTable(s, index) {
  const entries = new Map();
  let trailer = null;
  let i = index;

  for (;;) {
    i = pdfSkip(s, i);

    if (s.startsWith("trailer", i)) {
      try {
        const value = pdfValue(s, i + 7);
        trailer = value.t === "dict" ? value.v : null;
      } catch (error) {
        trailer = null;
      }
      break;
    }

    const head = /(\d+)\s+(\d+)/y;
    head.lastIndex = i;
    const match = head.exec(s);
    if (!match) break;

    const start = Number(match[1]);
    const count = Number(match[2]);
    i = head.lastIndex;

    for (let n = 0; n < count; n++) {
      const line = /(\d+)\s+(\d+)\s+([nf])/y;
      line.lastIndex = pdfSkip(s, i);
      const entry = line.exec(s);
      if (!entry) return { entries, trailer };
      i = line.lastIndex;

      const number = start + n;
      if (entry[3] === "n" && !entries.has(number)) {
        entries.set(number, { type: 1, offset: Number(entry[1]), gen: Number(entry[2]) });
      }
    }
  }

  return { entries, trailer };
}

async function readXrefStream(s, bytes, offset) {
  const object = pdfObjectAt(s, offset);
  if (!object || !object.stream) return null;

  const dict = object.stream.dict.v;
  const widthValue = dict.get("W");
  const widths = (widthValue && widthValue.t === "array" ? widthValue.v : []).map(pdfNumber);
  if (!widths.length || (!widths[0] && !widths[1] && !widths[2])) return null;

  const range = pdfStreamRange(s, object);
  if (!range) return null;

  const columns = widths.reduce((sum, width) => sum + (width || 0), 0);
  if (!columns) return null;

  const data = await decodeStream(bytes.subarray(range.start, range.end), dict, columns);
  const size = pdfNumber(dict.get("Size")) || 0;
  const indexValue = dict.get("Index");
  const pairs = indexValue && indexValue.t === "array" ? indexValue.v.map(pdfNumber) : [0, size];

  const entries = new Map();
  let cursor = 0;

  for (let p = 0; p + 1 < pairs.length; p += 2) {
    const start = pairs[p];
    const count = pairs[p + 1] || 0;

    for (let n = 0; n < count; n++) {
      if (cursor + columns > data.length) return { entries, trailer: dict };

      const field = (width) => {
        let value = 0;
        for (let k = 0; k < width; k++) value = value * 256 + data[cursor++];
        return value;
      };

      const type = widths[0] ? field(widths[0]) : 1;
      const second = widths[1] ? field(widths[1]) : 0;
      const third = widths[2] ? field(widths[2]) : 0;
      const number = start + n;

      if (type === 1) entries.set(number, { type: 1, offset: second, gen: third });
      else if (type === 2) entries.set(number, { type: 2, objstm: second, index: third });
    }
  }

  return { entries, trailer: dict };
}

async function readXrefSection(s, bytes, offset) {
  const at = pdfSkip(s, offset);
  if (s.startsWith("xref", at)) return readXrefTable(s, at + 4);
  return readXrefStream(s, bytes, at);
}

async function readObjectStream(s, bytes, record) {
  if (!record || !record.range || !record.dict) {
    throw new Error("This PDF uses compressed objects that couldn’t be read.");
  }

  const data = await decodeStream(bytes.subarray(record.range.start, record.range.end), record.dict);
  const count = pdfNumber(record.dict.get("N")) || 0;
  const first = pdfNumber(record.dict.get("First")) || 0;
  const header = latin1.decode(data.subarray(0, Math.min(first, data.length)));
  const pairs = [];
  const limit = count > 0 ? count * 2 : Infinity;
  const pairRe = /(\d+)\s+(\d+)/g;

  let match;
  while (pairs.length < limit && (match = pairRe.exec(header))) {
    pairs.push(Number(match[1]), Number(match[2]));
  }

  const bodies = new Map();

  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const start = first + pairs[i + 1];
    const end = i + 3 < pairs.length ? first + pairs[i + 3] : data.length;
    if (start >= data.length) continue;
    bodies.set(pairs[i], latin1.decode(data.subarray(start, Math.min(end, data.length))).trim());
  }

  return bodies;
}

async function preparePdf(bytes) {
  const s = latin1.decode(bytes);
  const entries = new Map();
  const objects = new Map();
  const containers = new Set();
  const trailer = { root: null, info: null, encrypt: false };

  let offset = findStartXref(s);
  const visited = new Set();
  let guard = 0;

  while (offset != null && !visited.has(offset) && guard++ < 64) {
    visited.add(offset);
    const section = await readXrefSection(s, bytes, offset);
    if (!section) break;

    for (const [number, entry] of section.entries) {
      if (!entries.has(number)) entries.set(number, entry);
    }

    const dict = section.trailer;
    if (!dict) break;

    if (!trailer.root && dict.get("Root")) trailer.root = dict.get("Root");
    if (!trailer.info && dict.get("Info")) trailer.info = dict.get("Info");
    if (dict.get("Encrypt")) trailer.encrypt = true;

    const hybrid = pdfNumber(dict.get("XRefStm"));
    if (hybrid != null && !visited.has(hybrid)) {
      visited.add(hybrid);
      const extra = await readXrefStream(s, bytes, hybrid);
      if (extra) {
        for (const [number, entry] of extra.entries) {
          if (!entries.has(number)) entries.set(number, entry);
        }
      }
    }

    offset = pdfNumber(dict.get("Prev"));
  }

  if (!entries.size) {
    const scan = /(\d+)[ \t\r\n]+(\d+)[ \t\r\n]+obj\b/g;
    let match;

    while ((match = scan.exec(s))) {
      const number = Number(match[1]);
      if (!entries.has(number)) entries.set(number, { type: 1, offset: match.index, gen: Number(match[2]) });
    }

    const trailerAt = s.lastIndexOf("trailer");
    if (trailerAt >= 0) {
      try {
        const value = pdfValue(s, trailerAt + 7);
        if (value.t === "dict") {
          trailer.root = value.v.get("Root") || null;
          trailer.info = value.v.get("Info") || null;
          trailer.encrypt = Boolean(value.v.get("Encrypt"));
        }
      } catch (error) {}
    }
  }

  if (trailer.encrypt) throw new Error("This PDF is encrypted, so it can’t be cleaned here.");
  if (!entries.size) throw new Error("This PDF couldn’t be read.");

  for (const [number, entry] of entries) {
    if (entry.type !== 1) continue;

    const object = pdfObjectAt(s, entry.offset);
    if (!object || object.num !== number) continue;

    const end = pdfObjectEnd(s, object);
    if (end < 0) continue;

    const dict = object.value.t === "dict" ? object.value.v : null;
    const record = {
      num: number,
      gen: object.gen,
      body: s.slice(object.bodyStart, end).trim(),
      dict,
      range: null,
    };

    if (object.stream) record.range = pdfStreamRange(s, object);

    if (dict) {
      const type = pdfNameValue(dict.get("Type"));
      if (type === "ObjStm" || type === "XRef" || dict.has("Linearized")) containers.add(number);
    }

    objects.set(number, record);
  }

  const objectStreams = new Map();

  for (const [number, entry] of entries) {
    if (entry.type !== 2) continue;

    if (!objectStreams.has(entry.objstm)) {
      objectStreams.set(entry.objstm, await readObjectStream(s, bytes, objects.get(entry.objstm)));
    }

    const body = objectStreams.get(entry.objstm).get(number);
    if (body != null && !objects.has(number)) {
      objects.set(number, { num: number, gen: 0, body, dict: null, range: null });
    }
  }

  const dictOf = (number) => {
    const record = objects.get(number);
    if (!record) return null;
    if (record.dict) return record.dict;

    try {
      const value = pdfValue(record.body, 0);
      if (value.t !== "dict") return null;
      record.dict = value.v;
      return record.dict;
    } catch (error) {
      return null;
    }
  };

  let rootNum = pdfRefNumber(trailer.root);

  if (rootNum == null || !objects.has(rootNum)) {
    rootNum = null;
    for (const number of objects.keys()) {
      const dict = dictOf(number);
      if (dict && pdfNameValue(dict.get("Type")) === "Catalog") {
        rootNum = number;
        break;
      }
    }
  }

  if (rootNum == null) throw new Error("This PDF has no readable page catalog.");

  const catalog = dictOf(rootNum);
  const metadataNum = catalog ? pdfRefNumber(catalog.get("Metadata")) : null;
  const infoNum = pdfRefNumber(trailer.info);
  const infoDict =
    infoNum != null ? dictOf(infoNum) : trailer.info && trailer.info.t === "dict" ? trailer.info.v : null;

  const found = [];

  if (infoDict) {
    const fields = [];

    for (const [key, value] of infoDict) {
      const filled =
        value.t === "string" ? value.v.slice(1, -1).trim().length > 0 :
        value.t === "hex" ? value.v.slice(1, -1).trim().length > 0 :
        value.t === "name" ? value.v.length > 0 : false;
      if (filled && fields.length < 6) fields.push(key);
    }

    if (fields.length) found.push(`Document info (${fields.join(", ")})`);
  }

  if (metadataNum != null && objects.has(metadataNum)) found.push("XMP metadata");

  if (infoNum != null && objects.has(infoNum)) objects.get(infoNum).body = "<< >>";
  if (metadataNum != null && objects.has(metadataNum)) objects.get(metadataNum).body = blankXmpStream();

  const versionMatch = /%PDF-(\d\.\d)/.exec(s.slice(0, 1024));

  return {
    objects,
    containers,
    rootNum,
    found,
    version: versionMatch ? versionMatch[1] : "1.7",
  };
}

function writePdf(doc) {
  const parts = [];
  let total = 0;

  const write = (value) => {
    const bytes = typeof value === "string" ? latin1ToBytes(value) : value;
    parts.push(bytes);
    total += bytes.length;
  };

  write(`%PDF-${doc.version}\n`);
  write("%\xE2\xE3\xCF\xD3\n");

  const numbers = [...doc.objects.keys()]
    .filter((number) => !doc.containers.has(number))
    .sort((a, b) => a - b);

  const offsets = new Map();

  for (const number of numbers) {
    const record = doc.objects.get(number);
    offsets.set(number, total);
    write(`${number} ${record.gen} obj\n${record.body}\nendobj\n`);
  }

  const size = numbers.length ? numbers[numbers.length - 1] + 1 : 1;
  const startxref = total;
  const rows = [`xref\n0 ${size}\n0000000000 65535 f \n`];

  for (let number = 1; number < size; number++) {
    const offset = offsets.get(number);
    rows.push(
      offset == null
        ? "0000000000 65535 f \n"
        : `${String(offset).padStart(10, "0")} ${String(doc.objects.get(number).gen).padStart(5, "0")} n \n`
    );
  }

  write(rows.join(""));

  const root = doc.objects.get(doc.rootNum);
  write(
    `trailer\n<< /Size ${size} /Root ${doc.rootNum} ${root.gen} R /ID [<${randomHex()}> <${randomHex()}>] >>\n` +
    `startxref\n${startxref}\n%%EOF\n`
  );

  return new Blob(parts, { type: "application/pdf" });
}

async function cleanPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await preparePdf(bytes);
  const blob = writePdf(doc);

  return {
    name: file.name,
    out: `${file.name.replace(/\.[^.]+$/, "")}-clean.pdf`,
    blob,
    found: doc.found,
    before: file.size,
    url: URL.createObjectURL(blob),
    kind: "pdf",
  };
}
