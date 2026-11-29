"use strict";

function scanJpeg(bytes, found) {
  let pos = 2;

  while (pos + 4 < bytes.length && bytes[pos] === 0xFF) {
    const marker = bytes[pos + 1];
    if (marker === 0xDA || marker === 0xD9) break;

    const length = (bytes[pos + 2] << 8) | bytes[pos + 3];
    const head = text(bytes, pos + 4, Math.min(pos + 64, pos + 2 + length));

    if (marker === 0xE1 && head.startsWith("Exif")) found.add("EXIF");
    else if (marker === 0xE1 && head.includes("ns.adobe.com/xap")) found.add("XMP");
    else if (marker === 0xE2 && head.startsWith("MPF")) found.add("MPF");
    else if (marker === 0xEB) found.add("Content credentials (C2PA)");
    else if (marker === 0xED) found.add("IPTC/Photoshop");
    else if (marker === 0xFE) found.add("Comment");

    pos += 2 + length;
  }
}

function scanPng(bytes, found) {
  const aiKeywords = /^(parameters|prompt|workflow|Software|Comment)$/i;
  let pos = 8;

  while (pos + 8 < bytes.length) {
    const length = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
    const type = text(bytes, pos + 4, pos + 8);

    if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
      const keyword = text(bytes, pos + 8, Math.min(pos + 32, pos + 8 + length)).split("\0")[0];
      found.add(aiKeywords.test(keyword) ? `AI/text data: ${keyword}` : "Text chunk");
    } else if (type === "eXIf") {
      found.add("EXIF");
    } else if (type === "caBX") {
      found.add("Content credentials (C2PA)");
    } else if (type === "iCCP") {
      found.add("Colour profile");
    }

    if (type === "IDAT" || type === "IEND") break;
    pos += 12 + length;
  }
}

function scanWebp(bytes, found) {
  let pos = 12;

  while (pos + 8 <= bytes.length) {
    const type = text(bytes, pos, pos + 4);
    const length = (bytes[pos + 4] | (bytes[pos + 5] << 8) | (bytes[pos + 6] << 16) | (bytes[pos + 7] << 24)) >>> 0;

    if (type === "EXIF") found.add("EXIF");
    else if (type === "XMP ") found.add("XMP");
    else if (type === "C2PA") found.add("Content credentials (C2PA)");

    pos += 8 + length + (length & 1);
  }
}

function scanMetadata(bytes) {
  const found = new Set();

  try {
    const isJpeg = bytes[0] === 0xFF && bytes[1] === 0xD8;
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
    const isWebp = text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 12) === "WEBP";

    if (isJpeg) scanJpeg(bytes, found);
    else if (isPng) scanPng(bytes, found);
    else if (isWebp) scanWebp(bytes, found);
  } catch (error) {
    return [...found];
  }

  return [...found];
}

async function cleanImage(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const found = scanMetadata(bytes);

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);

  const supported = ["image/jpeg", "image/png", "image/webp"];
  const type = supported.includes(file.type) ? file.type : "image/png";
  const quality = $("#q").value / 100;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const extension = extensions[blob.type] || "png";
  const baseName = file.name.replace(/\.[^.]+$/, "");

  return {
    name: file.name,
    out: `${baseName}-clean.${extension}`,
    blob,
    found,
    before: file.size,
    url: URL.createObjectURL(blob),
    w: bitmap.width,
    h: bitmap.height,
  };
}
