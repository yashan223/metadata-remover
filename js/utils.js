"use strict";

const $ = (selector) => document.querySelector(selector);
const latin1 = {
  decode(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 0x2000) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000));
    }
    return out;
  },
};

const formatSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
};

const text = (bytes, start, end) => latin1.decode(bytes.subarray(start, end));

const latin1ToBytes = (str) => {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
  return bytes;
};

const randomHex = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
};
