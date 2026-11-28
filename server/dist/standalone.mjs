import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);

// src/standalone.ts
import * as http from "node:http";
import * as fs5 from "node:fs";
import * as path5 from "node:path";
import * as os4 from "node:os";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/web_handlers.ts
import { spawn as spawn2 } from "node:child_process";
import * as fs4 from "node:fs/promises";
import * as path4 from "node:path";
import * as os3 from "node:os";

// src/openscad.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs2 from "node:fs/promises";
import * as path2 from "node:path";
import * as os2 from "node:os";
import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// src/threemf.ts
import * as zlib from "node:zlib";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
function readZipEntries(zipBuf) {
  const entries = /* @__PURE__ */ new Map();
  const minEocd = Math.max(0, zipBuf.length - 65558);
  let eocdOff = -1;
  for (let i = zipBuf.length - 22; i >= minEocd; i--) {
    if (zipBuf.readUInt32LE(i) === 101010256) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff === -1) {
    throw new Error("Invalid 3MF/ZIP archive: End of Central Directory not found.");
  }
  let totalEntries = zipBuf.readUInt16LE(eocdOff + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOff + 16);
  if ((cdOffset === 4294967295 || totalEntries === 65535) && eocdOff >= 20) {
    const locOff = eocdOff - 20;
    if (zipBuf.readUInt32LE(locOff) === 117853008) {
      const z64Off = Number(zipBuf.readBigUInt64LE(locOff + 8));
      if (z64Off >= 0 && z64Off + 56 <= zipBuf.length && zipBuf.readUInt32LE(z64Off) === 101075792) {
        totalEntries = Number(zipBuf.readBigUInt64LE(z64Off + 32));
        cdOffset = Number(zipBuf.readBigUInt64LE(z64Off + 48));
      }
    }
  }
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > zipBuf.length || zipBuf.readUInt32LE(ptr) !== 33639248) {
      break;
    }
    const method = zipBuf.readUInt16LE(ptr + 10);
    let compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    let localHeaderOff = zipBuf.readUInt32LE(ptr + 42);
    const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf-8").replace(/\\/g, "/");
    if (compSize === 4294967295 || localHeaderOff === 4294967295) {
      const extraBuf = zipBuf.subarray(ptr + 46 + nameLen, ptr + 46 + nameLen + extraLen);
      let ep = 0;
      while (ep + 4 <= extraBuf.length) {
        const tag = extraBuf.readUInt16LE(ep);
        const sz = extraBuf.readUInt16LE(ep + 2);
        if (tag === 1) {
          let zp = ep + 4;
          if (uncompSize === 4294967295 && zp + 8 <= ep + 4 + sz) zp += 8;
          if (compSize === 4294967295 && zp + 8 <= ep + 4 + sz) {
            compSize = Number(extraBuf.readBigUInt64LE(zp));
            zp += 8;
          }
          if (localHeaderOff === 4294967295 && zp + 8 <= ep + 4 + sz) {
            localHeaderOff = Number(extraBuf.readBigUInt64LE(zp));
          }
          break;
        }
        ep += 4 + sz;
      }
    }
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (localHeaderOff + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOff) !== 67324752) {
      continue;
    }
    const lNameLen = zipBuf.readUInt16LE(localHeaderOff + 26);
    const lExtraLen = zipBuf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);
    let raw;
    if (method === 0) {
      raw = Buffer.from(compSlice);
    } else if (method === 8) {
      raw = zlib.inflateRawSync(compSlice);
    } else {
      continue;
    }
    entries.set(name.replace(/^\/+/, ""), raw);
  }
  return entries;
}
function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}
function normalize3mfColor(raw) {
  if (!raw) return "#c8a86b";
  const m = raw.trim().match(/^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (!m) return "#c8a86b";
  return `#${m[1].toLowerCase()}`;
}
var IDENTITY_TRANSFORM = [
  1,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  1,
  0,
  0,
  0
];
function parseTransform(raw) {
  if (!raw) return IDENTITY_TRANSFORM;
  const nums = raw.trim().split(/\s+/).map(Number);
  if (nums.length !== 12 || nums.some((n) => !Number.isFinite(n))) {
    return IDENTITY_TRANSFORM;
  }
  return nums;
}
function multiplyTransform(parent, child) {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11] = child;
  const [b0, b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11] = parent;
  return [
    a0 * b0 + a1 * b3 + a2 * b6,
    a0 * b1 + a1 * b4 + a2 * b7,
    a0 * b2 + a1 * b5 + a2 * b8,
    a3 * b0 + a4 * b3 + a5 * b6,
    a3 * b1 + a4 * b4 + a5 * b7,
    a3 * b2 + a4 * b5 + a5 * b8,
    a6 * b0 + a7 * b3 + a8 * b6,
    a6 * b1 + a7 * b4 + a8 * b7,
    a6 * b2 + a7 * b5 + a8 * b8,
    a9 * b0 + a10 * b3 + a11 * b6 + b9,
    a9 * b1 + a10 * b4 + a11 * b7 + b10,
    a9 * b2 + a10 * b5 + a11 * b8 + b11
  ];
}
function applyTransform(m, x, y, z) {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11]
  ];
}
function parseModelXml(xmlText) {
  const colorGroups = /* @__PURE__ */ new Map();
  const objects = /* @__PURE__ */ new Map();
  const buildItems = [];
  const bmRe = /<basematerials\b([^>]*)>([\s\S]*?)<\/basematerials>/gi;
  let bmMatch;
  while ((bmMatch = bmRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(bmMatch[1]);
    const id = attrs.id ?? "";
    const colors = [];
    const baseRe = /<base\b([^>]*)\/?\s*>/gi;
    let bMatch;
    while ((bMatch = baseRe.exec(bmMatch[2])) !== null) {
      const ba = parseXmlAttrs(bMatch[1]);
      colors.push(normalize3mfColor(ba.displaycolor));
    }
    if (id) colorGroups.set(id, colors);
  }
  const cgRe = /<(?:m:)?colorgroup\b([^>]*)>([\s\S]*?)<\/(?:m:)?colorgroup>/gi;
  let cgMatch;
  while ((cgMatch = cgRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(cgMatch[1]);
    const id = attrs.id ?? "";
    const colors = [];
    const cRe = /<(?:m:)?color\b([^>]*)\/?\s*>/gi;
    let cm;
    while ((cm = cRe.exec(cgMatch[2])) !== null) {
      const ca = parseXmlAttrs(cm[1]);
      colors.push(normalize3mfColor(ca.color));
    }
    if (id) colorGroups.set(id, colors);
  }
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let objMatch;
  while ((objMatch = objRe.exec(xmlText)) !== null) {
    const oAttrs = parseXmlAttrs(objMatch[1]);
    const oBody = objMatch[2];
    const id = oAttrs.id ?? "";
    if (!id) continue;
    const vertsList = [];
    const vRe = /<vertex\b([^>]*)\/?\s*>/gi;
    let vm;
    while ((vm = vRe.exec(oBody)) !== null) {
      const va = parseXmlAttrs(vm[1]);
      vertsList.push(Number(va.x) || 0, Number(va.y) || 0, Number(va.z) || 0);
    }
    const tris = [];
    const tRe = /<triangle\b([^>]*)\/?\s*>/gi;
    let tm;
    while ((tm = tRe.exec(oBody)) !== null) {
      const ta = parseXmlAttrs(tm[1]);
      tris.push({
        v1: Number(ta.v1) || 0,
        v2: Number(ta.v2) || 0,
        v3: Number(ta.v3) || 0,
        pid: ta.pid,
        p1: ta.p1 !== void 0 ? Number(ta.p1) : void 0
      });
    }
    const comps = [];
    const cRe = /<component\b([^>]*)\/?\s*>/gi;
    let cm;
    while ((cm = cRe.exec(oBody)) !== null) {
      const ca = parseXmlAttrs(cm[1]);
      if (ca.objectid) {
        comps.push({
          objectId: ca.objectid,
          modelPath: (ca["p:path"] || ca.path)?.replace(/^\/+/, ""),
          transform: parseTransform(ca.transform)
        });
      }
    }
    objects.set(id, {
      id,
      name: oAttrs.name ?? `Object ${id}`,
      pid: oAttrs.pid,
      pindex: oAttrs.pindex !== void 0 ? Number(oAttrs.pindex) : void 0,
      vertices: Float64Array.from(vertsList),
      triangles: tris,
      components: comps
    });
  }
  const buildMatch = xmlText.match(/<build\b[^>]*>([\s\S]*?)<\/build>/i);
  if (buildMatch) {
    const itemRe = /<item\b([^>]*)\/?\s*>/gi;
    let im;
    while ((im = itemRe.exec(buildMatch[1])) !== null) {
      const ia = parseXmlAttrs(im[1]);
      if (ia.objectid) {
        buildItems.push({
          objectId: ia.objectid,
          partNumber: ia.partnumber,
          transform: parseTransform(ia.transform)
        });
      }
    }
  }
  return { colorGroups, objects, buildItems };
}
function buildBinaryStlFromFlatTris(flatCoords) {
  const facets = Math.floor(flatCoords.length / 9);
  const buf = Buffer.allocUnsafe(84 + facets * 50);
  buf.fill(0, 0, 80);
  buf.write("3MF Extracted Binary STL", 0, "ascii");
  buf.writeUInt32LE(facets, 80);
  for (let i = 0; i < facets; i++) {
    const s = i * 9;
    const ax = flatCoords[s], ay = flatCoords[s + 1], az = flatCoords[s + 2];
    const bx = flatCoords[s + 3], by = flatCoords[s + 4], bz = flatCoords[s + 5];
    const cx = flatCoords[s + 6], cy = flatCoords[s + 7], cz = flatCoords[s + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 0;
    }
    const off = 84 + i * 50;
    buf.writeFloatLE(nx, off);
    buf.writeFloatLE(ny, off + 4);
    buf.writeFloatLE(nz, off + 8);
    buf.writeFloatLE(ax, off + 12);
    buf.writeFloatLE(ay, off + 16);
    buf.writeFloatLE(az, off + 20);
    buf.writeFloatLE(bx, off + 24);
    buf.writeFloatLE(by, off + 28);
    buf.writeFloatLE(bz, off + 32);
    buf.writeFloatLE(cx, off + 36);
    buf.writeFloatLE(cy, off + 40);
    buf.writeFloatLE(cz, off + 44);
    buf.writeUInt16LE(0, off + 48);
  }
  return buf;
}
var DEFAULT_FALLBACK_PALETTE = [
  "#c8a86b",
  "#3a404a",
  "#486b8a",
  "#b85d43",
  "#5d6e4e",
  "#d4a74a",
  "#dfd7c4",
  "#8c3b3b"
];
async function extractPartsFrom3mf(threeMfBuf, outDir) {
  await fs.mkdir(outDir, { recursive: true });
  const zip = readZipEntries(threeMfBuf);
  const rootBuf = zip.get("3D/3dmodel.model");
  if (!rootBuf) {
    throw new Error("Invalid 3MF archive: missing 3D/3dmodel.model.");
  }
  const parsedModels = /* @__PURE__ */ new Map();
  const getParsedModel = (modelPath) => {
    const key = modelPath.replace(/^\/+/, "");
    if (parsedModels.has(key)) return parsedModels.get(key);
    const raw = zip.get(key);
    if (!raw) return null;
    const pm = parseModelXml(raw.toString("utf-8"));
    parsedModels.set(key, pm);
    return pm;
  };
  const rootModel = getParsedModel("3D/3dmodel.model");
  const items = rootModel.buildItems.length > 0 ? rootModel.buildItems : Array.from(rootModel.objects.values()).filter((o) => o.triangles.length > 0 || o.components.length > 0).map((o) => ({ objectId: o.id, partNumber: void 0, transform: IDENTITY_TRANSFORM }));
  const results = [];
  const emitObjectParts = (modelPath, obj, xf, labelPrefix) => {
    const m = getParsedModel(modelPath);
    if (!m) return;
    if (obj.triangles.length > 0) {
      const byColor = /* @__PURE__ */ new Map();
      const objDefaultColor = obj.pid && obj.pindex !== void 0 && m.colorGroups.get(obj.pid)?.[obj.pindex] ? m.colorGroups.get(obj.pid)[obj.pindex] : "";
      for (const tri of obj.triangles) {
        const pid = tri.pid ?? obj.pid;
        const pIdx = tri.p1 ?? obj.pindex;
        let col = objDefaultColor;
        if (pid && pIdx !== void 0) {
          const grp = m.colorGroups.get(pid);
          if (grp && grp[pIdx]) {
            col = grp[pIdx];
          }
        }
        if (!col) col = "__default__";
        let arr = byColor.get(col);
        if (!arr) {
          arr = [];
          byColor.set(col, arr);
        }
        const i1 = tri.v1 * 3;
        const i2 = tri.v2 * 3;
        const i3 = tri.v3 * 3;
        const p1 = applyTransform(xf, obj.vertices[i1], obj.vertices[i1 + 1], obj.vertices[i1 + 2]);
        const p2 = applyTransform(xf, obj.vertices[i2], obj.vertices[i2 + 1], obj.vertices[i2 + 2]);
        const p3 = applyTransform(xf, obj.vertices[i3], obj.vertices[i3 + 1], obj.vertices[i3 + 2]);
        arr.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
      }
      const colorEntries = Array.from(byColor.entries());
      colorEntries.forEach(([colKey, coords], subIdx) => {
        const idx = results.length;
        const baseColor = colKey === "__default__" || colKey === "#f9d72c" ? DEFAULT_FALLBACK_PALETTE[idx % DEFAULT_FALLBACK_PALETTE.length] : colKey;
        const facets = Math.floor(coords.length / 9);
        if (facets === 0) return;
        const baseName = labelPrefix || obj.name || `Part ${idx + 1}`;
        const partName = colorEntries.length > 1 ? `${baseName} \xB7 Color ${subIdx + 1}` : baseName;
        results.push({
          id: `part_${idx}`,
          name: partName,
          facets,
          defaultColor: baseColor,
          stlPath: path.join(outDir, `part_${idx}.stl`),
          stlBuffer: buildBinaryStlFromFlatTris(coords)
        });
      });
    }
    for (const comp of obj.components) {
      const targetModelPath = comp.modelPath ?? modelPath;
      const targetModel = getParsedModel(targetModelPath);
      const childObj = targetModel?.objects.get(comp.objectId);
      if (childObj) {
        emitObjectParts(
          targetModelPath,
          childObj,
          multiplyTransform(xf, comp.transform),
          childObj.name || labelPrefix
        );
      }
    }
  };
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const obj = rootModel.objects.get(it.objectId);
    if (!obj) continue;
    const rawName = obj.name && !/^OpenSCAD Model/i.test(obj.name) ? obj.name : it.partNumber || `Part ${i + 1}`;
    emitObjectParts("3D/3dmodel.model", obj, it.transform, rawName);
  }
  for (const part of results) {
    await fs.writeFile(part.stlPath, part.stlBuffer);
  }
  return results;
}
var CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();
function crc32(buf) {
  let c = 4294967295;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 255] ^ c >>> 8;
  }
  return (c ^ 4294967295) >>> 0;
}
function writeZipEntries(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name.replace(/\\/g, "/"), "utf-8");
    const raw = file.data;
    const comp = zlib.deflateRawSync(raw, { level: 6 });
    const crc = crc32(raw);
    const localHdr = Buffer.allocUnsafe(30);
    localHdr.writeUInt32LE(67324752, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(2048, 6);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(comp.length, 18);
    localHdr.writeUInt32LE(raw.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);
    localParts.push(localHdr, nameBuf, comp);
    const cdHdr = Buffer.allocUnsafe(46);
    cdHdr.writeUInt32LE(33639248, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(2048, 8);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt16LE(0, 12);
    cdHdr.writeUInt16LE(0, 14);
    cdHdr.writeUInt32LE(crc, 16);
    cdHdr.writeUInt32LE(comp.length, 20);
    cdHdr.writeUInt32LE(raw.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);
    cdHdr.writeUInt16LE(0, 32);
    cdHdr.writeUInt16LE(0, 34);
    cdHdr.writeUInt16LE(0, 36);
    cdHdr.writeUInt32LE(0, 38);
    cdHdr.writeUInt32LE(offset, 42);
    centralParts.push(cdHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(101010256, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}
function escapeXmlAttr(str) {
  return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function fmtCoord(v) {
  const n = Math.abs(v) < 1e-7 ? 0 : Math.round(v * 1e5) / 1e5;
  return String(n);
}
var DEFAULT_CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>
`;
var DEFAULT_RELS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;
function detectBambuSystemPreset() {
  let machine = "Bambu Lab P2S 0.4 nozzle";
  let processName = "";
  let filamentName = "";
  try {
    const confPath = process.platform === "win32" ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "BambuStudio", "BambuStudio.conf") : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "BambuStudio", "BambuStudio.conf") : path.join(os.homedir(), ".config", "BambuStudio", "BambuStudio.conf");
    if (fsSync.existsSync(confPath)) {
      const txt = fsSync.readFileSync(confPath, "utf-8");
      const mMachine = txt.match(/"machine"\s*:\s*"([^"]+)"/);
      if (mMachine && mMachine[1] && !mMachine[1].startsWith("(")) {
        machine = mMachine[1];
      }
      const mProc = txt.match(/"process"\s*:\s*"([^"]+)"/);
      if (mProc && mProc[1] && !mProc[1].startsWith("(")) {
        processName = mProc[1];
      }
      const mFil = txt.match(/"filaments"\s*:\s*\[\s*"([^"]+)"/);
      if (mFil && mFil[1] && !mFil[1].startsWith("(") && /PLA/i.test(mFil[1])) {
        filamentName = mFil[1];
      }
    }
  } catch {
  }
  const varMatch = machine.match(/^(.*?)\s+([0-9.]+)\s+nozzle$/i);
  const printerModel = varMatch ? varMatch[1].trim() : machine;
  const printerVariant = varMatch ? varMatch[2] : "0.4";
  const shortModel = printerModel.replace(/^Bambu Lab\s+/i, "BBL ");
  if (!processName) {
    processName = printerVariant === "0.2" ? `0.10mm Standard @${shortModel} 0.2 nozzle` : `0.20mm Standard @${shortModel}`;
  }
  if (!filamentName) {
    filamentName = printerVariant === "0.2" ? `Generic PLA @${shortModel} 0.2 nozzle` : `Generic PLA @${shortModel}`;
  }
  return {
    printerSettingsId: machine,
    printerModel,
    printerVariant,
    printSettingsId: processName,
    filamentSettingsId: filamentName
  };
}
function hexToLab(hex) {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) / 1;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const f = (t) => t > 8856e-6 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
function deltaELab(a, b) {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}
function clusterFilamentPalette(partColors, maxDeltaE = 6, maxFilaments = 16) {
  const clusters = [];
  for (let i = 0; i < partColors.length; i++) {
    const hex = partColors[i];
    const lab = hexToLab(hex);
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let c = 0; c < clusters.length; c++) {
      const d = deltaELab(lab, clusters[c].repLab);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = c;
      }
    }
    if (bestIdx >= 0 && bestDist <= maxDeltaE) {
      clusters[bestIdx].members.push(i);
    } else {
      clusters.push({ repHex: hex, repLab: lab, members: [i] });
    }
  }
  while (clusters.length > maxFilaments) {
    let bestA = 0;
    let bestB = 1;
    let bestDist = Infinity;
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        const d = deltaELab(clusters[a].repLab, clusters[b].repLab);
        if (d < bestDist) {
          bestDist = d;
          bestA = a;
          bestB = b;
        }
      }
    }
    clusters[bestA].members.push(...clusters[bestB].members);
    clusters.splice(bestB, 1);
  }
  const palette = clusters.map((c) => c.repHex);
  const partToSlot = new Array(partColors.length).fill(1);
  clusters.forEach((c, slotIdx) => {
    for (const memberIdx of c.members) {
      partToSlot[memberIdx] = slotIdx + 1;
    }
  });
  return { palette, partToSlot };
}
function resolvePrusaHardwarePreset(printerProfile, nozzle, filamentType) {
  const key = (printerProfile ?? "xl-5t").trim().toLowerCase();
  if (key === "xl-2t") {
    return {
      printerSettingsId: `Original Prusa XL - 2T Input Shaper ${nozzle} nozzle`,
      printerModel: "XL",
      printSettingsId: `0.20mm STRUCTURAL @XL ${nozzle}`,
      filamentPreset: `Generic ${filamentType} @XL`,
      bedCx: 180,
      bedCy: 180,
      bedShape: "0x0,360x0,360x360,0x360",
      maxPrintHeight: 360,
      singleExtruderMM: 0,
      defaultToolCount: 2
    };
  }
  if (key === "mk4s-mmu3") {
    return {
      printerSettingsId: `Original Prusa MK4S HF${nozzle} MMU3`,
      printerModel: "MK4SMMU3",
      printSettingsId: `0.20mm STRUCTURAL @MK4IS ${nozzle}`,
      filamentPreset: `Generic ${filamentType} @PGIS`,
      bedCx: 125,
      bedCy: 105,
      bedShape: "0x0,250x0,250x210,0x210",
      maxPrintHeight: 220,
      singleExtruderMM: 1,
      defaultToolCount: 5
    };
  }
  if (key === "coreone-mmu3") {
    return {
      printerSettingsId: `Prusa CORE One HF${nozzle} MMU3`,
      printerModel: "COREONEMMU3",
      printSettingsId: `0.20mm STRUCTURAL @COREONE ${nozzle}`,
      filamentPreset: `Generic ${filamentType} @COREONE`,
      bedCx: 125,
      bedCy: 110,
      bedShape: "0x0,250x0,250x220,0x220",
      maxPrintHeight: 270,
      singleExtruderMM: 1,
      defaultToolCount: 5
    };
  }
  return {
    printerSettingsId: `Original Prusa XL - 5T Input Shaper ${nozzle} nozzle`,
    printerModel: "XL",
    printSettingsId: `0.20mm STRUCTURAL @XL ${nozzle}`,
    filamentPreset: `Generic ${filamentType} @XL`,
    bedCx: 180,
    bedCy: 180,
    bedShape: "0x0,360x0,360x360,0x360",
    maxPrintHeight: 360,
    singleExtruderMM: 0,
    defaultToolCount: 5
  };
}
function partitionIntoPhysicalAssemblies(allTris, baseModelName) {
  const numTris = allTris.length;
  if (numTris === 0) return [];
  const vertMap = /* @__PURE__ */ new Map();
  const verts = [];
  const triV0 = new Int32Array(numTris);
  const triV1 = new Int32Array(numTris);
  const triV2 = new Int32Array(numTris);
  const internV = (x, y, z) => {
    const key = `${Math.round(x * 1e3)},${Math.round(y * 1e3)},${Math.round(z * 1e3)}`;
    const existing = vertMap.get(key);
    if (existing !== void 0) return existing;
    const idx = verts.length / 3;
    vertMap.set(key, idx);
    verts.push(x, y, z);
    return idx;
  };
  for (let t = 0; t < numTris; t++) {
    const tr = allTris[t];
    triV0[t] = internV(tr.ax, tr.ay, tr.az);
    triV1[t] = internV(tr.bx, tr.by, tr.bz);
    triV2[t] = internV(tr.cx, tr.cy, tr.cz);
  }
  const numVerts = verts.length / 3;
  const vParent = new Int32Array(numVerts);
  for (let i = 0; i < numVerts; i++) vParent[i] = i;
  const vFind = (x) => {
    let cur = x;
    while (vParent[cur] !== cur) {
      vParent[cur] = vParent[vParent[cur]];
      cur = vParent[cur];
    }
    return cur;
  };
  const vUnite = (a, b) => {
    const ra = vFind(a);
    const rb = vFind(b);
    if (ra !== rb) vParent[ra] = rb;
  };
  for (let t = 0; t < numTris; t++) {
    vUnite(triV0[t], triV1[t]);
    vUnite(triV1[t], triV2[t]);
  }
  const shellMap = /* @__PURE__ */ new Map();
  const shells = [];
  for (let t = 0; t < numTris; t++) {
    const root = vFind(triV0[t]);
    let sIdx = shellMap.get(root);
    if (sIdx === void 0) {
      sIdx = shells.length;
      shellMap.set(root, sIdx);
      shells.push({
        minX: Infinity,
        maxX: -Infinity,
        minY: Infinity,
        maxY: -Infinity,
        minZ: Infinity,
        maxZ: -Infinity,
        tris: []
      });
    }
    const sh = shells[sIdx];
    sh.tris.push(t);
    const tr = allTris[t];
    const x0 = Math.min(tr.ax, tr.bx, tr.cx), x1 = Math.max(tr.ax, tr.bx, tr.cx);
    const y0 = Math.min(tr.ay, tr.by, tr.cy), y1 = Math.max(tr.ay, tr.by, tr.cy);
    const z0 = Math.min(tr.az, tr.bz, tr.cz), z1 = Math.max(tr.az, tr.bz, tr.cz);
    if (x0 < sh.minX) sh.minX = x0;
    if (x1 > sh.maxX) sh.maxX = x1;
    if (y0 < sh.minY) sh.minY = y0;
    if (y1 > sh.maxY) sh.maxY = y1;
    if (z0 < sh.minZ) sh.minZ = z0;
    if (z1 > sh.maxZ) sh.maxZ = z1;
  }
  const nS = shells.length;
  const sParent = new Int32Array(nS);
  for (let i = 0; i < nS; i++) sParent[i] = i;
  const sFind = (x) => {
    let cur = x;
    while (sParent[cur] !== cur) {
      sParent[cur] = sParent[sParent[cur]];
      cur = sParent[cur];
    }
    return cur;
  };
  const sUnite = (a, b) => {
    const ra = sFind(a);
    const rb = sFind(b);
    if (ra !== rb) sParent[ra] = rb;
  };
  const TOL = 0.3;
  const shellsTouch3D = (a, b) => {
    const ox0 = Math.max(a.minX, b.minX) - TOL, ox1 = Math.min(a.maxX, b.maxX) + TOL;
    const oy0 = Math.max(a.minY, b.minY) - TOL, oy1 = Math.min(a.maxY, b.maxY) + TOL;
    const oz0 = Math.max(a.minZ, b.minZ) - TOL, oz1 = Math.min(a.maxZ, b.maxZ) + TOL;
    if (ox0 > ox1 || oy0 > oy1 || oz0 > oz1) return false;
    const bBoxes = [];
    for (const tIdx of b.tris) {
      const tr = allTris[tIdx];
      const tx0 = Math.min(tr.ax, tr.bx, tr.cx), tx1 = Math.max(tr.ax, tr.bx, tr.cx);
      if (tx1 < ox0 || tx0 > ox1) continue;
      const ty0 = Math.min(tr.ay, tr.by, tr.cy), ty1 = Math.max(tr.ay, tr.by, tr.cy);
      if (ty1 < oy0 || ty0 > oy1) continue;
      const tz0 = Math.min(tr.az, tr.bz, tr.cz), tz1 = Math.max(tr.az, tr.bz, tr.cz);
      if (tz1 < oz0 || tz0 > oz1) continue;
      bBoxes.push([tx0 - TOL, tx1 + TOL, ty0 - TOL, ty1 + TOL, tz0 - TOL, tz1 + TOL]);
    }
    if (bBoxes.length === 0) return false;
    for (const tIdx of a.tris) {
      const tr = allTris[tIdx];
      const tx0 = Math.min(tr.ax, tr.bx, tr.cx), tx1 = Math.max(tr.ax, tr.bx, tr.cx);
      if (tx1 < ox0 || tx0 > ox1) continue;
      const ty0 = Math.min(tr.ay, tr.by, tr.cy), ty1 = Math.max(tr.ay, tr.by, tr.cy);
      if (ty1 < oy0 || ty0 > oy1) continue;
      const tz0 = Math.min(tr.az, tr.bz, tr.cz), tz1 = Math.max(tr.az, tr.bz, tr.cz);
      if (tz1 < oz0 || tz0 > oz1) continue;
      for (let k = 0; k < bBoxes.length; k++) {
        const bb = bBoxes[k];
        if (tx1 >= bb[0] && tx0 <= bb[1] && ty1 >= bb[2] && ty0 <= bb[3] && tz1 >= bb[4] && tz0 <= bb[5]) {
          return true;
        }
      }
    }
    return false;
  };
  for (let i = 0; i < nS; i++) {
    for (let j = i + 1; j < nS; j++) {
      if (sFind(i) === sFind(j)) continue;
      if (shellsTouch3D(shells[i], shells[j])) {
        sUnite(i, j);
      }
    }
  }
  let globalMinZ = Infinity;
  for (const sh of shells) {
    if (sh.minZ < globalMinZ) globalMinZ = sh.minZ;
  }
  const groundTol = globalMinZ + 0.4;
  const islandMap = /* @__PURE__ */ new Map();
  for (let i = 0; i < nS; i++) {
    const r = sFind(i);
    const sh = shells[i];
    let ib = islandMap.get(r);
    if (!ib) {
      ib = {
        root: r,
        minX: sh.minX,
        maxX: sh.maxX,
        minY: sh.minY,
        maxY: sh.maxY,
        minZ: sh.minZ,
        maxZ: sh.maxZ
      };
      islandMap.set(r, ib);
    } else {
      if (sh.minX < ib.minX) ib.minX = sh.minX;
      if (sh.maxX > ib.maxX) ib.maxX = sh.maxX;
      if (sh.minY < ib.minY) ib.minY = sh.minY;
      if (sh.maxY > ib.maxY) ib.maxY = sh.maxY;
      if (sh.minZ < ib.minZ) ib.minZ = sh.minZ;
      if (sh.maxZ > ib.maxZ) ib.maxZ = sh.maxZ;
    }
  }
  const islands = Array.from(islandMap.values());
  const groundedIslands = islands.filter((g) => g.minZ <= groundTol);
  if (groundedIslands.length > 0) {
    for (const g of islands) {
      if (g.minZ > groundTol) {
        let bestRoot = groundedIslands[0].root;
        let bestDist = Infinity;
        for (const base of groundedIslands) {
          const dx = Math.max(0, base.minX - g.maxX, g.minX - base.maxX);
          const dy = Math.max(0, base.minY - g.maxY, g.minY - base.maxY);
          const d = dx * dx + dy * dy;
          if (d < bestDist) {
            bestDist = d;
            bestRoot = base.root;
          }
        }
        sUnite(g.root, bestRoot);
      }
    }
  }
  const asmGroupMap = /* @__PURE__ */ new Map();
  for (let i = 0; i < nS; i++) {
    const r = sFind(i);
    const sh = shells[i];
    let ag = asmGroupMap.get(r);
    if (!ag) {
      ag = {
        minX: sh.minX,
        maxX: sh.maxX,
        minY: sh.minY,
        maxY: sh.maxY,
        minZ: sh.minZ,
        maxZ: sh.maxZ,
        byExtruder: /* @__PURE__ */ new Map()
      };
      asmGroupMap.set(r, ag);
    } else {
      if (sh.minX < ag.minX) ag.minX = sh.minX;
      if (sh.maxX > ag.maxX) ag.maxX = sh.maxX;
      if (sh.minY < ag.minY) ag.minY = sh.minY;
      if (sh.maxY > ag.maxY) ag.maxY = sh.maxY;
      if (sh.minZ < ag.minZ) ag.minZ = sh.minZ;
      if (sh.maxZ > ag.maxZ) ag.maxZ = sh.maxZ;
    }
    for (const tIdx of sh.tris) {
      const tr = allTris[tIdx];
      let pEntry = ag.byExtruder.get(tr.extruder);
      if (!pEntry) {
        pEntry = { hex: tr.hex, coords: [] };
        ag.byExtruder.set(tr.extruder, pEntry);
      }
      pEntry.coords.push(
        tr.ax,
        tr.ay,
        tr.az,
        tr.bx,
        tr.by,
        tr.bz,
        tr.cx,
        tr.cy,
        tr.cz
      );
    }
  }
  const rawList = Array.from(asmGroupMap.values()).map((ag) => ({
    ...ag,
    cx: (ag.minX + ag.maxX) * 0.5,
    cy: (ag.minY + ag.maxY) * 0.5,
    cz: ag.minZ
  }));
  rawList.sort((a, b) => {
    if (Math.abs(b.cy - a.cy) > 10) return b.cy - a.cy;
    return a.cx - b.cx;
  });
  const cleanBase = baseModelName.trim() || "Object";
  return rawList.map((ag, idx) => {
    const parts = Array.from(ag.byExtruder.entries()).sort((a, b) => a[0] - b[0]).map(([extruder, data]) => ({
      extruder,
      hex: data.hex,
      coords: data.coords
    }));
    const rawName = rawList.length === 1 ? cleanBase : `${cleanBase} #${idx + 1}`;
    return {
      index: idx,
      name: escapeXmlAttr(rawName),
      minX: ag.minX,
      maxX: ag.maxX,
      minY: ag.minY,
      maxY: ag.maxY,
      minZ: ag.minZ,
      maxZ: ag.maxZ,
      cx: ag.cx,
      cy: ag.cy,
      cz: ag.cz,
      parts
    };
  });
}
function buildPrusaSlicer3mf(opts) {
  const {
    assemblies,
    palette,
    safeTitle,
    plateCx,
    plateCy,
    plateCz,
    printerProfile,
    maxExtruders,
    nozzle,
    filamentType,
    includeProjectConfig,
    contentTypesBuf,
    relsBuf
  } = opts;
  const prusaPreset = resolvePrusaHardwarePreset(printerProfile, nozzle, filamentType);
  const toolCount = Math.max(
    palette.length,
    Math.min(16, Math.max(1, maxExtruders ?? prusaPreset.defaultToolCount))
  );
  const modelChunks = [
    `<?xml version="1.0" encoding="UTF-8"?>
`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
`,
    `  <metadata name="Application">PrusaSlicer-2.9.0</metadata>
`,
    `  <metadata name="Title">${safeTitle}</metadata>
`,
    `  <resources>
`,
    `    <basematerials id="1000">
`
  ];
  palette.forEach((hex, idx) => {
    modelChunks.push(
      `      <base name="Tool ${idx + 1} (${hex})" displaycolor="${hex}" />
`
    );
  });
  modelChunks.push(`    </basematerials>
`);
  const buildItemLines = [];
  const modelConfigLines = [
    `<?xml version="1.0" encoding="UTF-8"?>
`,
    `<config>
`
  ];
  assemblies.forEach((asm, aIdx) => {
    const objId = aIdx + 1;
    const vertMap = /* @__PURE__ */ new Map();
    const vertLines = [];
    const triLines = [];
    const offX = prusaPreset.bedCx - plateCx;
    const offY = prusaPreset.bedCy - plateCy;
    const offZ = -plateCz;
    const internVertex = (x, y, z) => {
      const sx = fmtCoord(x + offX);
      const sy = fmtCoord(y + offY);
      const sz = fmtCoord(Math.max(0, z + offZ));
      const key = `${sx},${sy},${sz}`;
      const existing = vertMap.get(key);
      if (existing !== void 0) return existing;
      const vIdx = vertLines.length;
      vertMap.set(key, vIdx);
      vertLines.push(`          <vertex x="${sx}" y="${sy}" z="${sz}" />
`);
      return vIdx;
    };
    const mmuSegCode = (ext) => {
      if (ext <= 0) return "";
      if (ext <= 3) return (ext << 2).toString(16).toUpperCase();
      return Math.min(13, ext - 3).toString(16).toUpperCase() + "C";
    };
    const primaryExtruder = asm.parts[0]?.extruder ?? 1;
    const isMultiColor = asm.parts.length > 1;
    asm.parts.forEach((part) => {
      const extruderSlot = part.extruder;
      const seg = isMultiColor ? mmuSegCode(extruderSlot) : "";
      const segAttr = seg ? ` slic3rpe:mmu_segmentation="${seg}"` : "";
      const triCount = Math.floor(part.coords.length / 9);
      for (let t = 0; t < triCount; t++) {
        const s = t * 9;
        const v1 = internVertex(part.coords[s], part.coords[s + 1], part.coords[s + 2]);
        const v2 = internVertex(part.coords[s + 3], part.coords[s + 4], part.coords[s + 5]);
        const v3 = internVertex(part.coords[s + 6], part.coords[s + 7], part.coords[s + 8]);
        if (v1 === v2 || v2 === v3 || v3 === v1) continue;
        triLines.push(
          `          <triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="1000" p1="${extruderSlot - 1}"${segAttr} />
`
        );
      }
    });
    if (triLines.length === 0) return;
    modelChunks.push(
      `    <object id="${objId}" name="${asm.name}" type="model">
`,
      `      <mesh>
`,
      `        <vertices>
`,
      vertLines.join(""),
      `        </vertices>
`,
      `        <triangles>
`,
      triLines.join(""),
      `        </triangles>
`,
      `      </mesh>
`,
      `    </object>
`
    );
    buildItemLines.push(
      `    <item objectid="${objId}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1" />
`
    );
    modelConfigLines.push(
      `  <object id="${objId}" instances_count="1">
`,
      `    <metadata type="object" key="name" value="${asm.name}"/>
`,
      `    <metadata type="object" key="extruder" value="${primaryExtruder}"/>
`,
      `    <volume firstid="0" lastid="${triLines.length - 1}">
`,
      `      <metadata type="volume" key="name" value="${asm.name}"/>
`,
      `      <metadata type="volume" key="volume_type" value="ModelPart"/>
`,
      `      <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
`,
      `      <metadata type="volume" key="source_file" value="${safeTitle}.scad"/>
`,
      `      <metadata type="volume" key="source_object_id" value="${aIdx}"/>
`,
      `      <metadata type="volume" key="source_volume_id" value="0"/>
`,
      `      <metadata type="volume" key="source_offset_x" value="0"/>
`,
      `      <metadata type="volume" key="source_offset_y" value="0"/>
`,
      `      <metadata type="volume" key="source_offset_z" value="0"/>
`,
      `      <metadata type="volume" key="extruder" value="${primaryExtruder}"/>
`,
      `    </volume>
`,
      `  </object>
`
    );
  });
  modelChunks.push(
    `  </resources>
`,
    `  <build>
`,
    buildItemLines.join(""),
    `  </build>
`,
    `</model>
`
  );
  modelConfigLines.push(`</config>
`);
  const zipFiles = [
    { name: "[Content_Types].xml", data: contentTypesBuf },
    { name: "_rels/.rels", data: relsBuf },
    { name: "3D/3dmodel.model", data: Buffer.from(modelChunks.join(""), "utf-8") },
    { name: "Metadata/Slic3r_PE_model.config", data: Buffer.from(modelConfigLines.join(""), "utf-8") }
  ];
  if (includeProjectConfig) {
    const toolColors = [];
    for (let i = 0; i < toolCount; i++) {
      toolColors.push(palette[i] ?? "#808080");
    }
    const iniLines = [
      `# generated by Antigravity OpenSCAD 3D Studio for PrusaSlicer`,
      `bed_shape = ${prusaPreset.bedShape}`,
      `extruder_colour = ${toolColors.join(";")}`,
      `filament_colour = ${toolColors.join(";")}`,
      `filament_settings_id = ${toolColors.map((_, idx) => `"Antigravity ${filamentType} #${idx + 1}"`).join(";")}`,
      `filament_type = ${toolColors.map(() => filamentType).join(";")}`,
      `max_print_height = ${prusaPreset.maxPrintHeight}`,
      `nozzle_diameter = ${toolColors.map(() => nozzle).join(",")}`,
      `print_settings_id = ${prusaPreset.printSettingsId}`,
      `printer_model = ${prusaPreset.printerModel}`,
      `printer_settings_id = ${prusaPreset.printerSettingsId}`,
      `printer_variant = ${nozzle}`,
      `single_extruder_multi_material = ${prusaPreset.singleExtruderMM}`,
      ``
    ];
    zipFiles.push({
      name: "Metadata/Slic3r_PE.config",
      data: Buffer.from(iniLines.join("\n"), "utf-8")
    });
  }
  return writeZipEntries(zipFiles);
}
function repack3mfMultiColorAssembly(threeMfBuf, modelName, options = {}) {
  const slicerTarget = options.slicerTarget === "prusa" ? "prusa" : "bambu";
  const defaultMaxExtruders = slicerTarget === "prusa" ? 5 : 16;
  const maxExtruders = Math.min(
    16,
    Math.max(
      1,
      typeof options.maxExtruders === "number" && Number.isFinite(options.maxExtruders) ? Math.round(options.maxExtruders) : defaultMaxExtruders
    )
  );
  const nozzle = options.nozzleDiameter?.trim() || "0.4";
  const filamentType = options.filamentType?.trim() || "PLA";
  const includeProjectConfig = options.includeProjectConfig !== false;
  const zip = readZipEntries(threeMfBuf);
  const rootXmlBuf = zip.get("3D/3dmodel.model");
  if (!rootXmlBuf) {
    return { buffer: threeMfBuf, repacked: false, colorCount: 0, colors: [] };
  }
  const parsedModels = /* @__PURE__ */ new Map();
  const getParsedModel = (modelPath) => {
    const key = modelPath.replace(/^\/+/, "");
    if (parsedModels.has(key)) return parsedModels.get(key);
    const raw = zip.get(key);
    if (!raw) return null;
    const pm = parseModelXml(raw.toString("utf-8"));
    parsedModels.set(key, pm);
    return pm;
  };
  const rootModel = getParsedModel("3D/3dmodel.model");
  const items = rootModel.buildItems.length > 0 ? rootModel.buildItems : Array.from(rootModel.objects.values()).filter((o) => o.triangles.length > 0 || o.components.length > 0).map((o) => ({ objectId: o.id, transform: IDENTITY_TRANSFORM }));
  const byColor = /* @__PURE__ */ new Map();
  const collectObject = (modelPath, obj, xf) => {
    const m = getParsedModel(modelPath);
    if (!m) return;
    if (obj.triangles.length > 0) {
      const objDefaultColor = obj.pid && obj.pindex !== void 0 && m.colorGroups.get(obj.pid)?.[obj.pindex] ? m.colorGroups.get(obj.pid)[obj.pindex] : "";
      for (const tri of obj.triangles) {
        const pid = tri.pid ?? obj.pid;
        const pIdx = tri.p1 ?? obj.pindex;
        let col = objDefaultColor;
        if (pid && pIdx !== void 0) {
          const grp = m.colorGroups.get(pid);
          if (grp && grp[pIdx]) {
            col = grp[pIdx];
          }
        }
        const normCol = (col ? normalize3mfColor(col) : "#f9d72c").toUpperCase();
        let arr = byColor.get(normCol);
        if (!arr) {
          arr = [];
          byColor.set(normCol, arr);
        }
        const i1 = tri.v1 * 3;
        const i2 = tri.v2 * 3;
        const i3 = tri.v3 * 3;
        const p1 = applyTransform(xf, obj.vertices[i1], obj.vertices[i1 + 1], obj.vertices[i1 + 2]);
        const p2 = applyTransform(xf, obj.vertices[i2], obj.vertices[i2 + 1], obj.vertices[i2 + 2]);
        const p3 = applyTransform(xf, obj.vertices[i3], obj.vertices[i3 + 1], obj.vertices[i3 + 2]);
        arr.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
      }
    }
    for (const comp of obj.components) {
      const targetModelPath = comp.modelPath ?? modelPath;
      const targetModel = getParsedModel(targetModelPath);
      const childObj = targetModel?.objects.get(comp.objectId);
      if (childObj) {
        collectObject(targetModelPath, childObj, multiplyTransform(xf, comp.transform));
      }
    }
  };
  for (const it of items) {
    const obj = rootModel.objects.get(it.objectId);
    if (obj) collectObject("3D/3dmodel.model", obj, it.transform);
  }
  const colorEntries = Array.from(byColor.entries()).filter(([, coords]) => coords.length >= 9).sort((a, b) => b[1].length - a[1].length);
  if (colorEntries.length === 0) {
    return {
      buffer: threeMfBuf,
      repacked: false,
      colorCount: 0,
      colors: []
    };
  }
  const safeTitle = escapeXmlAttr(modelName.trim() || "OpenSCAD Model");
  const makeUuid = (prefixHex, kindHex) => `${prefixHex.toString(16).padStart(8, "0")}-${kindHex.toString(16).padStart(4, "0")}-4c03-9d28-80fed5dfa1dc`;
  const { palette, partToSlot } = clusterFilamentPalette(
    colorEntries.map(([hex]) => hex),
    6,
    maxExtruders
  );
  const allColoredTris = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  colorEntries.forEach(([, coords], idx) => {
    const extruderSlot = partToSlot[idx] ?? 1;
    const slotHex = palette[extruderSlot - 1] ?? palette[0] ?? "#8B5A2B";
    for (let i = 0; i + 8 < coords.length; i += 9) {
      const ax = coords[i], ay = coords[i + 1], az = coords[i + 2];
      const bx = coords[i + 3], by = coords[i + 4], bz = coords[i + 5];
      const cxPt = coords[i + 6], cyPt = coords[i + 7], czPt = coords[i + 8];
      if (ax < minX) minX = ax;
      if (bx < minX) minX = bx;
      if (cxPt < minX) minX = cxPt;
      if (ax > maxX) maxX = ax;
      if (bx > maxX) maxX = bx;
      if (cxPt > maxX) maxX = cxPt;
      if (ay < minY) minY = ay;
      if (by < minY) minY = by;
      if (cyPt < minY) minY = cyPt;
      if (ay > maxY) maxY = ay;
      if (by > maxY) maxY = by;
      if (cyPt > maxY) maxY = cyPt;
      if (az < minZ) minZ = az;
      if (bz < minZ) minZ = bz;
      if (czPt < minZ) minZ = czPt;
      allColoredTris.push({
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        cx: cxPt,
        cy: cyPt,
        cz: czPt,
        extruder: extruderSlot,
        hex: slotHex
      });
    }
  });
  const assemblies = partitionIntoPhysicalAssemblies(allColoredTris, modelName.trim() || "Object");
  if (colorEntries.length < 2 && assemblies.length < 2) {
    return {
      buffer: threeMfBuf,
      repacked: false,
      colorCount: colorEntries.length,
      colors: colorEntries.map(([c]) => c)
    };
  }
  const plateCx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
  const plateCy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
  const plateCz = Number.isFinite(minZ) ? minZ : 0;
  const contentTypesBuf = zip.get("[Content_Types].xml") ?? Buffer.from(DEFAULT_CONTENT_TYPES_XML, "utf-8");
  const relsBuf = zip.get("_rels/.rels") ?? Buffer.from(DEFAULT_RELS_XML, "utf-8");
  if (slicerTarget === "prusa") {
    const prusaBuf = buildPrusaSlicer3mf({
      assemblies,
      palette,
      safeTitle,
      plateCx,
      plateCy,
      plateCz,
      printerProfile: options.printerProfile,
      maxExtruders,
      nozzle,
      filamentType,
      includeProjectConfig,
      contentTypesBuf,
      relsBuf
    });
    return {
      buffer: prusaBuf,
      repacked: true,
      colorCount: palette.length,
      colors: palette
    };
  }
  const subModelChunks = [
    `<?xml version="1.0" encoding="UTF-8"?>
`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
`,
    `  <metadata name="BambuStudio:3mfVersion">1</metadata>
`,
    `  <resources>
`,
    `    <basematerials id="1000">
`
  ];
  palette.forEach((hex, idx) => {
    subModelChunks.push(
      `      <base name="Filament ${idx + 1} (${hex})" displaycolor="${hex}" />
`
    );
  });
  subModelChunks.push(`    </basematerials>
`);
  let nextObjId = 1;
  const rawAssemblySubParts = [];
  const bambuPaintCode = (ext) => {
    if (ext <= 0) return "";
    if (ext <= 3) return (ext << 2).toString(16).toUpperCase();
    return Math.min(13, ext - 3).toString(16).toUpperCase() + "C";
  };
  for (const asm of assemblies) {
    const objId = nextObjId++;
    const primaryExtruder = asm.parts[0]?.extruder ?? 1;
    const primaryHex = asm.parts[0]?.hex ?? "#8B5A2B";
    const isMultiColor = asm.parts.length > 1;
    const vertMap = /* @__PURE__ */ new Map();
    const vertLines = [];
    const triLines = [];
    const internVertex = (x, y, z) => {
      const sx = fmtCoord(x - asm.cx);
      const sy = fmtCoord(y - asm.cy);
      const sz = fmtCoord(z - asm.cz);
      const key = `${sx},${sy},${sz}`;
      const existing = vertMap.get(key);
      if (existing !== void 0) return existing;
      const vIdx = vertLines.length;
      vertMap.set(key, vIdx);
      vertLines.push(`          <vertex x="${sx}" y="${sy}" z="${sz}" />
`);
      return vIdx;
    };
    asm.parts.forEach((part) => {
      const extruderSlot = part.extruder;
      const paint = isMultiColor ? bambuPaintCode(extruderSlot) : "";
      const paintAttr = paint ? ` paint_color="${paint}"` : "";
      const triCount = Math.floor(part.coords.length / 9);
      for (let t = 0; t < triCount; t++) {
        const s = t * 9;
        const v1 = internVertex(part.coords[s], part.coords[s + 1], part.coords[s + 2]);
        const v2 = internVertex(part.coords[s + 3], part.coords[s + 4], part.coords[s + 5]);
        const v3 = internVertex(part.coords[s + 6], part.coords[s + 7], part.coords[s + 8]);
        if (v1 === v2 || v2 === v3 || v3 === v1) continue;
        triLines.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}"${paintAttr} />
`);
      }
    });
    if (triLines.length === 0) continue;
    const partName = escapeXmlAttr(asm.name);
    subModelChunks.push(
      `    <object id="${objId}" p:UUID="${makeUuid(objId, 33227)}" type="model" name="${partName}" pid="1000" pindex="${primaryExtruder - 1}">
`,
      `      <mesh>
`,
      `        <vertices>
`,
      vertLines.join(""),
      `        </vertices>
`,
      `        <triangles>
`,
      triLines.join(""),
      `        </triangles>
`,
      `      </mesh>
`,
      `    </object>
`
    );
    rawAssemblySubParts.push({
      asm,
      subParts: [{
        objId,
        name: partName,
        hex: primaryHex,
        faceCount: triLines.length,
        extruder: primaryExtruder
      }]
    });
  }
  subModelChunks.push(`  </resources>
  <build />
</model>
`);
  const bambuAssemblies = rawAssemblySubParts.map(({ asm, subParts }) => {
    const assemblyId = nextObjId++;
    const totalFaces = subParts.reduce((acc, p) => acc + p.faceCount, 0);
    return {
      assemblyId,
      name: asm.name,
      cx: asm.cx,
      cy: asm.cy,
      cz: asm.cz,
      totalFaces,
      defaultExtruder: subParts[0]?.extruder ?? 1,
      subParts
    };
  });
  let preset = detectBambuSystemPreset();
  const profileOverride = options.printerProfile?.trim();
  if (profileOverride && profileOverride.toLowerCase() !== "auto") {
    const printerModel = profileOverride;
    const shortModel = printerModel.replace(/^Bambu Lab\s+/i, "BBL ");
    preset = {
      printerSettingsId: `${printerModel} ${nozzle} nozzle`,
      printerModel,
      printerVariant: nozzle,
      printSettingsId: nozzle === "0.2" ? `0.10mm Standard @${shortModel} 0.2 nozzle` : `0.20mm Standard @${shortModel}`,
      filamentSettingsId: nozzle === "0.2" ? `Generic ${filamentType} @${shortModel} 0.2 nozzle` : `Generic ${filamentType} @${shortModel}`
    };
  } else {
    preset = {
      ...preset,
      filamentSettingsId: preset.filamentSettingsId.replace(/Generic\s+PLA\b/i, `Generic ${filamentType}`)
    };
  }
  const bedCx = /mini/i.test(preset.printerModel) ? 90 : 128;
  const bedCy = /mini/i.test(preset.printerModel) ? 90 : 128;
  const rootModelChunks = [
    `<?xml version="1.0" encoding="UTF-8"?>
`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
`,
    `  <metadata name="Application">BambuStudio-02.07.01.62</metadata>
`,
    `  <metadata name="BambuStudio:3mfVersion">1</metadata>
`,
    `  <metadata name="Title">${safeTitle}</metadata>
`,
    `  <resources>
`
  ];
  const buildItemChunks = [];
  const modelSettingsLines = [
    `<?xml version="1.0" encoding="UTF-8"?>
`,
    `<config>
`
  ];
  const plateInstanceLines = [];
  bambuAssemblies.forEach((ba, aIdx) => {
    rootModelChunks.push(
      `    <object id="${ba.assemblyId}" p:UUID="${makeUuid(ba.assemblyId, 25035)}" type="model" name="${ba.name}">
`,
      `      <components>
`
    );
    for (const pm of ba.subParts) {
      rootModelChunks.push(
        `        <component p:path="/3D/Objects/object_1.model" objectid="${pm.objId}" p:UUID="${makeUuid(pm.objId, 45574)}" transform="1 0 0 0 1 0 0 0 1 0 0 0" />
`
      );
    }
    rootModelChunks.push(
      `      </components>
`,
      `    </object>
`
    );
    const itemX = fmtCoord(bedCx + (ba.cx - plateCx));
    const itemY = fmtCoord(bedCy + (ba.cy - plateCy));
    const itemZ = fmtCoord(Math.max(0, ba.cz - plateCz));
    buildItemChunks.push(
      `    <item objectid="${ba.assemblyId}" p:UUID="${makeUuid(ba.assemblyId, 45548)}" transform="1 0 0 0 1 0 0 0 1 ${itemX} ${itemY} ${itemZ}" printable="1" />
`
    );
    modelSettingsLines.push(
      `  <object id="${ba.assemblyId}">
`,
      `    <metadata key="name" value="${ba.name}" />
`,
      `    <metadata key="extruder" value="${ba.defaultExtruder}" />
`,
      `    <metadata face_count="${ba.totalFaces}" />
`
    );
    ba.subParts.forEach((pm, pLocalIdx) => {
      modelSettingsLines.push(
        `    <part id="${pm.objId}" subtype="normal_part">
`,
        `      <metadata key="name" value="${pm.name}" />
`,
        `      <metadata key="extruder" value="${pm.extruder}" />
`,
        `      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1" />
`,
        `      <metadata key="source_object_id" value="${aIdx}" />
`,
        `      <metadata key="source_volume_id" value="${pLocalIdx}" />
`,
        `      <metadata key="source_offset_x" value="0" />
`,
        `      <metadata key="source_offset_y" value="0" />
`,
        `      <metadata key="source_offset_z" value="0" />
`,
        `      <mesh_stat face_count="${pm.faceCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0" />
`,
        `    </part>
`
      );
    });
    modelSettingsLines.push(`  </object>
`);
    plateInstanceLines.push(
      `    <model_instance>
`,
      `      <metadata key="object_id" value="${ba.assemblyId}" />
`,
      `      <metadata key="instance_id" value="0" />
`,
      `      <metadata key="identify_id" value="${aIdx + 1}" />
`,
      `    </model_instance>
`
    );
  });
  rootModelChunks.push(
    `  </resources>
`,
    `  <build p:UUID="${makeUuid(11388, 8885)}">
`,
    buildItemChunks.join(""),
    `  </build>
`,
    `</model>
`
  );
  const modelRelsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;
  modelSettingsLines.push(
    `  <plate>
`,
    `    <metadata key="plater_id" value="1" />
`,
    `    <metadata key="plater_name" value="Plate 1" />
`,
    `    <metadata key="locked" value="false" />
`,
    plateInstanceLines.join(""),
    `  </plate>
`,
    `</config>
`
  );
  const projectSettingsJson = JSON.stringify(
    {
      from: "project",
      version: "02.07.01.62",
      printer_settings_id: preset.printerSettingsId,
      printer_model: preset.printerModel,
      printer_variant: preset.printerVariant,
      print_settings_id: preset.printSettingsId,
      filament_colour: palette,
      filament_multi_colour: palette,
      filament_colour_type: palette.map(() => "0"),
      filament_type: palette.map(() => filamentType),
      filament_settings_id: palette.map(() => preset.filamentSettingsId),
      filament_vendor: palette.map(() => "Generic"),
      filament_ids: palette.map(() => "GFL99"),
      different_settings_to_system: ["", ...palette.map(() => ""), ""]
    },
    null,
    2
  );
  const zipFiles = [
    { name: "[Content_Types].xml", data: contentTypesBuf },
    { name: "_rels/.rels", data: relsBuf },
    { name: "3D/3dmodel.model", data: Buffer.from(rootModelChunks.join(""), "utf-8") },
    { name: "3D/_rels/3dmodel.model.rels", data: Buffer.from(modelRelsXml, "utf-8") },
    { name: "3D/Objects/object_1.model", data: Buffer.from(subModelChunks.join(""), "utf-8") },
    { name: "Metadata/model_settings.config", data: Buffer.from(modelSettingsLines.join(""), "utf-8") }
  ];
  if (includeProjectConfig) {
    zipFiles.push({
      name: "Metadata/project_settings.config",
      data: Buffer.from(projectSettingsJson, "utf-8")
    });
  }
  const outZip = writeZipEntries(zipFiles);
  return {
    buffer: outZip,
    repacked: true,
    colorCount: palette.length,
    colors: palette
  };
}

// src/openscad.ts
var execFileAsync = promisify(execFile);
var __openscadModDir = path2.dirname(fileURLToPath(import.meta.url));
var PLUGIN_ROOT_DIR = path2.resolve(__openscadModDir, "..", "..");
var cachedOpenScadInfo = null;
var stlCache = /* @__PURE__ */ new Map();
var MAX_CACHE_ENTRIES = 24;
async function fileExists(p) {
  try {
    await fs2.access(p);
    return true;
  } catch {
    return false;
  }
}
async function findOpenScad() {
  if (cachedOpenScadInfo && await fileExists(cachedOpenScadInfo.binPath)) {
    return cachedOpenScadInfo;
  }
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const candidates = [
    process.env.OPENSCAD_BIN,
    // Prefer development snapshot installs if present alongside 2021.01
    path2.join(programFiles, "OpenSCAD (Nightly)", "openscad.com"),
    path2.join(localAppData, "Programs", "OpenSCAD (Nightly)", "openscad.com"),
    path2.join(localAppData, "Programs", "OpenSCAD", "openscad.com"),
    path2.join(programFiles, "OpenSCAD", "openscad.com"),
    path2.join(programFiles, "OpenSCAD", "openscad.exe"),
    path2.join(programFilesX86, "OpenSCAD", "openscad.com"),
    path2.join(programFilesX86, "OpenSCAD", "openscad.exe"),
    "/Applications/OpenSCAD-Nightly.app/Contents/MacOS/OpenSCAD",
    "/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD",
    "openscad-nightly",
    "openscad.com",
    "openscad"
  ].filter((v) => Boolean(v));
  let resolvedBin = null;
  for (const candidate of candidates) {
    if (path2.isAbsolute(candidate)) {
      if (await fileExists(candidate)) {
        resolvedBin = candidate;
        break;
      }
    } else {
      try {
        await execFileAsync(candidate, ["--version"], { timeout: 5e3 });
        resolvedBin = candidate;
        break;
      } catch {
      }
    }
  }
  if (!resolvedBin) {
    throw new Error(
      "OpenSCAD CLI not found. Install OpenSCAD or set OPENSCAD_BIN to openscad.com / openscad."
    );
  }
  let version = "unknown";
  try {
    const vRes = await execFileAsync(resolvedBin, ["--version"], { timeout: 5e3 });
    const text = `${vRes.stdout}
${vRes.stderr}`.trim();
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    version = m ? m[1] : text || "unknown";
  } catch (err) {
    const e = err;
    const text = `${e.stdout ?? ""}
${e.stderr ?? ""}`;
    const m = text.match(/OpenSCAD version\s+([^\s]+)/i);
    if (m) version = m[1];
  }
  let helpText = "";
  try {
    const hRes = await execFileAsync(resolvedBin, ["--help"], { timeout: 5e3 });
    helpText = `${hRes.stdout}
${hRes.stderr}`;
  } catch (err) {
    const e = err;
    helpText = `${e.stdout ?? ""}
${e.stderr ?? ""}`;
  }
  cachedOpenScadInfo = {
    binPath: resolvedBin,
    version,
    supportsManifold: /--backend\b/i.test(helpText) && /manifold/i.test(helpText),
    supportsLazyUnion: /lazy-union/i.test(helpText)
  };
  return cachedOpenScadInfo;
}
var LIBRARY_SKIP_DIRS = /* @__PURE__ */ new Set([
  "libraries",
  "backups",
  "node_modules",
  ".git",
  ".previews",
  ".agents",
  "dist",
  "build",
  "antigravity-openscad-plugin"
]);
var KNOWN_HELPER_NAMES = /* @__PURE__ */ new Set([
  "angles.scad",
  "base.scad",
  "cutouts.scad",
  "generic-helpers.scad",
  "grid.scad",
  "grid_element.scad",
  "gridfinity-rebuilt-holes.scad",
  "gridfinity-rebuilt-utility.scad",
  "list.scad",
  "shapes.scad",
  "standard.scad",
  "tab.scad",
  "threads.scad",
  "wall.scad",
  "fast_prims.scad"
]);
async function readHeadText(filePath, maxBytes = 16384) {
  let fh = null;
  try {
    fh = await fs2.open(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf-8");
  } catch {
    return "";
  } finally {
    await fh?.close().catch(() => {
    });
  }
}
function classifyScadMetadata(fileName, relPath, fullPath, headText) {
  const dirPart = path2.dirname(relPath).replace(/\\/g, "/");
  const folder = dirPart === "." ? "" : dirPart;
  const topCategory = folder ? folder.split("/")[0] : "Uncategorized";
  const lowerName = fileName.toLowerCase();
  let paramCount = 0;
  let hasCustomizerTabs = false;
  const lines = headText.split(/\r?\n/);
  for (const line of lines) {
    if (/^\s*(module|function)\s+/.test(line)) break;
    if (/\/\*\s*\[[^\]]+\]\s*\*\//.test(line)) hasCustomizerTabs = true;
    if (/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*[^;]+;/.test(line)) {
      paramCount += 1;
    }
  }
  const hasModules = /\b(module|function)\s+[A-Za-z_]/m.test(headText);
  const hasTopLevelPrimitives = /(?:^|\n)\s*(cube|cylinder|sphere|polyhedron|linear_extrude|rotate_extrude|import|surface|polygon|circle|square|text|union|difference|intersection|translate|rotate|scale|mirror|color|fast_rbox|fast_tiered_rbox)\s*\(/m.test(
    headText
  );
  const isHelperByName = KNOWN_HELPER_NAMES.has(lowerName) || /(_core|_helpers?|utility|common)\.scad$/i.test(lowerName);
  const isHelperModule = isHelperByName || hasModules && !hasCustomizerTabs && !hasTopLevelPrimitives;
  const hay = `${fileName} ${folder}`;
  let smartCategory = "General & Household";
  if (/slaughterscape|dungeon|basalt|grass.*tile|blank.*tile/i.test(hay)) {
    smartCategory = "Slaughterscape & Terrain";
  } else if (/ironsworn|impacts\s+surface|meters\s+surface|legacy\s+tray|time\s+tracker/i.test(hay)) {
    smartCategory = "Ironsworn & RPG Trackers";
  } else if (/dice\s*tray|rolling\s*tray|\bd10\b|\bd20\b|emblem.*tray|eric.*tray/i.test(hay)) {
    smartCategory = "Dice & Rolling Trays";
  } else if (isHelperModule) {
    smartCategory = "Shared Modules & Helpers";
  } else if (/gridfinity|baseplate|rebuilt|\bbin\.scad/i.test(hay) || /gridfinity/i.test(headText)) {
    smartCategory = "Gridfinity & Modular";
  } else if (/box|latch|cassette|bento|insert_box|container|case/i.test(hay)) {
    smartCategory = "Boxes & Enclosures";
  } else if (/bleacher|miniature|display|stand|holder|pen\s*tray/i.test(hay)) {
    smartCategory = "Miniatures & Display";
  }
  const tags = [];
  if (/BOSL2/i.test(headText)) tags.push("BOSL2");
  if (/gridfinity/i.test(headText) || /gridfinity/i.test(hay)) tags.push("Gridfinity");
  if (paramCount > 0 && !isHelperModule) tags.push("Parameterized");
  if (isHelperModule) tags.push("Module");
  const thumbKey = crypto.createHash("sha1").update(path2.resolve(fullPath).toLowerCase()).digest("hex").slice(0, 16);
  return {
    folder,
    topCategory,
    smartCategory,
    isHelperModule,
    tags,
    paramCount,
    thumbKey
  };
}
async function buildOpenScadEnv(workspaceDir) {
  const libPaths = [];
  if (workspaceDir) {
    const wsResolved = path2.resolve(workspaceDir);
    const wsLibs = path2.join(wsResolved, "libraries");
    if (await fileExists(wsLibs)) libPaths.push(wsLibs);
    if (!libPaths.includes(wsResolved)) libPaths.push(wsResolved);
    try {
      const entries = await fs2.readdir(wsResolved, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".") || LIBRARY_SKIP_DIRS.has(e.name.toLowerCase())) {
          continue;
        }
        const sub = path2.join(wsResolved, e.name);
        if (!libPaths.includes(sub)) libPaths.push(sub);
      }
    } catch {
    }
  }
  const userDocsLibs = [
    path2.join(os2.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path2.join(os2.homedir(), "Documents", "OpenSCAD", "libraries"),
    path2.join(os2.homedir(), ".local", "share", "OpenSCAD", "libraries")
  ];
  for (const p of userDocsLibs) {
    if (await fileExists(p) && !libPaths.includes(p)) {
      libPaths.push(p);
    }
  }
  if (process.env.OPENSCADPATH) {
    for (const p of process.env.OPENSCADPATH.split(path2.delimiter)) {
      if (p && !libPaths.includes(p)) libPaths.push(p);
    }
  }
  return {
    ...process.env,
    ...libPaths.length > 0 ? { OPENSCADPATH: libPaths.join(path2.delimiter) } : {}
  };
}
async function listScadFiles(workspaceDir) {
  const results = [];
  const wsResolved = path2.resolve(workspaceDir);
  async function walk(dir, depth) {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs2.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path2.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!LIBRARY_SKIP_DIRS.has(entry.name.toLowerCase())) {
          await walk(full, depth + 1);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".scad")) {
        try {
          const st = await fs2.stat(full);
          const relPath = path2.relative(wsResolved, full).replace(/\\/g, "/");
          const head = await readHeadText(full);
          const meta = classifyScadMetadata(entry.name, relPath, full, head);
          results.push({
            name: entry.name,
            relativePath: relPath,
            fullPath: full,
            mtimeMs: st.mtimeMs,
            size: st.size,
            ...meta
          });
        } catch {
        }
      }
    }
  }
  await walk(wsResolved, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}
function parseOpenScadOutput(raw) {
  const errors = [];
  const warnings = [];
  const echos = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(ERROR:|Parser error:)/i.test(line)) {
      errors.push(line);
    } else if (/^WARNING:/i.test(line)) {
      warnings.push(line);
    } else if (/^ECHO:/i.test(line)) {
      echos.push(line);
    }
  }
  return { errors, warnings, echos };
}
function stripQuotes(s) {
  if (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  return s;
}
function parseCustomizerParams(source) {
  const params = [];
  const lines = source.split(/\r?\n/);
  let currentGroup = "Parameters";
  let pendingComment = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(module|function)\s+[A-Za-z_]\w*\s*\(/.test(trimmed) || /^(union|difference|intersection|hull|minkowski|translate|rotate|scale|mirror|linear_extrude|rotate_extrude|cube|sphere|cylinder|polyhedron|cuboid|cyl|diff|attachable)\s*\(/.test(
      trimmed
    ) || trimmed.startsWith("{")) {
      break;
    }
    const tabMatch = trimmed.match(/^\/\*\s*\[([^\]]+)\]\s*\*\/\s*$/);
    if (tabMatch) {
      currentGroup = tabMatch[1].trim();
      pendingComment = "";
      continue;
    }
    if (!trimmed) {
      pendingComment = "";
      continue;
    }
    if (trimmed.startsWith("//")) {
      const text = trimmed.slice(2).trim();
      if (text && !/^[-=]{3,}/.test(text)) {
        pendingComment = pendingComment ? `${pendingComment} ${text}` : text;
      }
      continue;
    }
    const assignMatch = trimmed.match(
      /^([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);\s*(?:\/\/\s*(.*))?$/
    );
    if (!assignMatch) {
      pendingComment = "";
      continue;
    }
    const [, name, rawExpr, inlineCommentRaw] = assignMatch;
    const rawValue = rawExpr.trim();
    const inlineComment = (inlineCommentRaw ?? "").trim();
    if (currentGroup.toLowerCase() === "hidden" || name.startsWith("$")) {
      pendingComment = "";
      continue;
    }
    let value;
    let baseType = null;
    if (rawValue === "true" || rawValue === "false") {
      value = rawValue === "true";
      baseType = "boolean";
    } else if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) {
      value = Number(rawValue);
      baseType = "number";
    } else if (/^"(?:[^"\\]|\\.)*"$/.test(rawValue)) {
      value = stripQuotes(rawValue);
      baseType = "string";
    } else if (/^\[(?:\s*-?\d+(?:\.\d+)?\s*,)*\s*-?\d+(?:\.\d+)?\s*\]$/.test(rawValue)) {
      value = JSON.parse(rawValue);
      baseType = "vector";
    }
    if (!baseType) {
      pendingComment = "";
      continue;
    }
    let description = pendingComment;
    let min;
    let max;
    let step;
    let options;
    let finalType = baseType;
    const specMatch = inlineComment.match(/^\[([^\]]+)\](?:\s*(.*))?$/);
    if (specMatch) {
      const specBody = specMatch[1].trim();
      const trailingDesc = (specMatch[2] ?? "").trim();
      if (trailingDesc) {
        description = description ? `${description} \u2014 ${trailingDesc}` : trailingDesc;
      }
      if (specBody.includes(",") || baseType === "string") {
        const parts = specBody.split(",").map((s) => s.trim()).filter(Boolean);
        options = parts.map((p) => {
          const colonIdx = p.indexOf(":");
          if (colonIdx !== -1) {
            const rawVal = stripQuotes(p.slice(0, colonIdx).trim());
            const label = stripQuotes(p.slice(colonIdx + 1).trim());
            return {
              value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(rawVal) ? Number(rawVal) : rawVal,
              label
            };
          }
          const clean = stripQuotes(p);
          return {
            value: baseType === "number" && /^-?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : clean,
            label: clean
          };
        });
        if (options.length > 0) finalType = "select";
      } else if (specBody.includes(":") && baseType === "number") {
        const nums = specBody.split(":").map((s) => Number(s.trim()));
        if (nums.length === 2 && nums.every((n) => Number.isFinite(n))) {
          [min, max] = nums;
          finalType = "range";
        } else if (nums.length === 3 && nums.every((n) => Number.isFinite(n))) {
          [min, step, max] = nums;
          finalType = "range";
        }
      }
    } else if (inlineComment) {
      description = description ? `${description} \u2014 ${inlineComment}` : inlineComment;
    }
    params.push({
      name,
      type: finalType,
      value,
      rawValue,
      min,
      max,
      step,
      options,
      group: currentGroup,
      description
    });
    pendingComment = "";
  }
  return params;
}
function computeDerivedPrintStats(volumeMm3, surfaceAreaMm2, bedContactMm2, overhangMm2, sizeX, sizeY, sizeZ) {
  const round1 = (n) => Math.round(n * 10) / 10;
  const round2 = (n) => Math.round(n * 100) / 100;
  const shellVolMm3 = Math.min(volumeMm3, surfaceAreaMm2 * 0.9);
  const infillVolMm3 = Math.max(0, volumeMm3 - shellVolMm3) * 0.15;
  const plasticVolMm3 = shellVolMm3 + infillVolMm3;
  const plasticVolCm3 = plasticVolMm3 / 1e3;
  const estPlaGrams = round1(plasticVolCm3 * 1.24);
  const estPetgGrams = round1(plasticVolCm3 * 1.27);
  const solidPlaGrams = round1(volumeMm3 / 1e3 * 1.24);
  const estFilamentMeters = round2(plasticVolMm3 / 2405.28);
  const bboxVolMm3 = Math.max(0, sizeX) * Math.max(0, sizeY) * Math.max(0, sizeZ);
  const fillRatioPct = bboxVolMm3 > 1e-6 ? round1(volumeMm3 / bboxVolMm3 * 100) : 0;
  const overhangPct = surfaceAreaMm2 > 1e-6 ? round1(overhangMm2 / surfaceAreaMm2 * 100) : 0;
  return {
    surfaceAreaCm2: round2(surfaceAreaMm2 / 100),
    bedContactCm2: round2(bedContactMm2 / 100),
    overhangPct,
    fillRatioPct,
    estPlaGrams,
    estPetgGrams,
    solidPlaGrams,
    estFilamentMeters
  };
}
function analyzeBinaryStl(buffer) {
  if (buffer.length < 84) return null;
  const facets = buffer.readUInt32LE(80);
  if (buffer.length < 84 + facets * 50) return null;
  if (facets === 0) {
    return {
      facets: 0,
      bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
      volumeMm3: 0,
      volumeCm3: 0,
      watertight: true,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      invertedNormals: false
    };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let signedVol6 = 0;
  let surfaceAreaMm2 = 0;
  let bedContactMm2 = 0;
  let overhangMm2 = 0;
  let bedZ = Infinity;
  for (let i = 0; i < facets; i++) {
    const off = 84 + i * 50;
    const z0 = buffer.readFloatLE(off + 20);
    const z1 = buffer.readFloatLE(off + 32);
    const z2 = buffer.readFloatLE(off + 44);
    if (z0 < bedZ) bedZ = z0;
    if (z1 < bedZ) bedZ = z1;
    if (z2 < bedZ) bedZ = z2;
  }
  const bedTol = bedZ + 0.15;
  const checkEdges = facets <= 25e4;
  const directedEdges = checkEdges ? /* @__PURE__ */ new Map() : null;
  const q = (v) => Math.round(v * 1e4);
  const addEdge = (ax, ay, az, bx, by, bz) => {
    if (!directedEdges) return;
    const key = `${q(ax)},${q(ay)},${q(az)}->${q(bx)},${q(by)},${q(bz)}`;
    directedEdges.set(key, (directedEdges.get(key) ?? 0) + 1);
  };
  for (let i = 0; i < facets; i++) {
    const off = 84 + i * 50;
    const x0 = buffer.readFloatLE(off + 12);
    const y0 = buffer.readFloatLE(off + 16);
    const z0 = buffer.readFloatLE(off + 20);
    const x1 = buffer.readFloatLE(off + 24);
    const y1 = buffer.readFloatLE(off + 28);
    const z1 = buffer.readFloatLE(off + 32);
    const x2 = buffer.readFloatLE(off + 36);
    const y2 = buffer.readFloatLE(off + 40);
    const z2 = buffer.readFloatLE(off + 44);
    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x2 < minX) minX = x2;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y2 < minY) minY = y2;
    if (z0 < minZ) minZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z2 < minZ) minZ = z2;
    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (x2 > maxX) maxX = x2;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (y2 > maxY) maxY = y2;
    if (z0 > maxZ) maxZ = z0;
    if (z1 > maxZ) maxZ = z1;
    if (z2 > maxZ) maxZ = z2;
    const cx = y1 * z2 - z1 * y2;
    const cy = z1 * x2 - x1 * z2;
    const cz = x1 * y2 - y1 * x2;
    signedVol6 += x0 * cx + y0 * cy + z0 * cz;
    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-9) {
      const triArea = 0.5 * nLen;
      surfaceAreaMm2 += triArea;
      const nzNorm = nz / nLen;
      if (nzNorm < -0.98 && z0 <= bedTol && z1 <= bedTol && z2 <= bedTol) {
        bedContactMm2 += triArea;
      } else if (nzNorm < -0.7071 && (z0 > bedTol || z1 > bedTol || z2 > bedTol)) {
        overhangMm2 += triArea;
      }
    }
    if (directedEdges) {
      addEdge(x0, y0, z0, x1, y1, z1);
      addEdge(x1, y1, z1, x2, y2, z2);
      addEdge(x2, y2, z2, x0, y0, z0);
    }
  }
  let watertight = null;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  if (directedEdges) {
    for (const [edge, count] of directedEdges.entries()) {
      if (count > 1) {
        nonManifoldEdges += count - 1;
      }
      const arrow = edge.indexOf("->");
      const rev = `${edge.slice(arrow + 2)}->${edge.slice(0, arrow)}`;
      const revCount = directedEdges.get(rev) ?? 0;
      if (revCount !== count) {
        boundaryEdges += Math.abs(count - revCount);
      }
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  }
  const rawVol = signedVol6 / 6;
  const absVol = Math.abs(rawVol);
  const round2 = (n) => Math.round(n * 100) / 100;
  const szX = maxX - minX;
  const szY = maxY - minY;
  const szZ = maxZ - minZ;
  return {
    facets,
    bbox: {
      min: [round2(minX), round2(minY), round2(minZ)],
      max: [round2(maxX), round2(maxY), round2(maxZ)],
      size: [round2(szX), round2(szY), round2(szZ)]
    },
    volumeMm3: round2(absVol),
    volumeCm3: Math.round(absVol / 1e3 * 1e3) / 1e3,
    ...computeDerivedPrintStats(absVol, surfaceAreaMm2, bedContactMm2, overhangMm2, szX, szY, szZ),
    watertight,
    boundaryEdges,
    nonManifoldEdges,
    invertedNormals: rawVol < -1e-3
  };
}
function parseOffToColorMesh(offText) {
  const lines = offText.split(/\r?\n/);
  let lineIdx = 0;
  const nextDataTokens = () => {
    while (lineIdx < lines.length) {
      let line = lines[lineIdx++];
      const hashIdx = line.indexOf("#");
      if (hashIdx !== -1) line = line.slice(0, hashIdx);
      const trimmed = line.trim();
      if (!trimmed) continue;
      return trimmed.split(/\s+/);
    }
    return null;
  };
  let header = nextDataTokens();
  if (!header) return null;
  let numVerts = 0;
  let numFaces = 0;
  if (/^[A-Z]*OFF$/i.test(header[0])) {
    if (header.length >= 3) {
      numVerts = Number(header[1]);
      numFaces = Number(header[2]);
    } else {
      const counts = nextDataTokens();
      if (!counts || counts.length < 2) return null;
      numVerts = Number(counts[0]);
      numFaces = Number(counts[1]);
    }
  } else {
    return null;
  }
  if (!Number.isFinite(numVerts) || !Number.isFinite(numFaces) || numVerts <= 0 || numFaces <= 0) {
    return null;
  }
  const verts = new Float32Array(numVerts * 3);
  for (let i = 0; i < numVerts; i++) {
    const t = nextDataTokens();
    if (!t || t.length < 3) return null;
    const base = i * 3;
    verts[base] = Number(t[0]);
    verts[base + 1] = Number(t[1]);
    verts[base + 2] = Number(t[2]);
  }
  const triIndices = [];
  const triColors = [];
  let hasCustomColors = false;
  let hasAlpha = false;
  const clampByte = (rawStr, isFloatNorm) => {
    const val = Number(rawStr);
    if (!Number.isFinite(val)) return 255;
    const scaled = isFloatNorm ? Math.round(val * 255) : Math.round(val);
    return scaled < 0 ? 0 : scaled > 255 ? 255 : scaled;
  };
  for (let f = 0; f < numFaces; f++) {
    const t = nextDataTokens();
    if (!t || t.length < 4) continue;
    const n = parseInt(t[0], 10);
    if (!Number.isFinite(n) || n < 3 || t.length < 1 + n) continue;
    let r = 249;
    let g = 215;
    let b = 44;
    let a = 255;
    const extra = t.length - (1 + n);
    if (extra >= 3) {
      const cOff = 1 + n;
      const rs = t[cOff];
      const gs = t[cOff + 1];
      const bs = t[cOff + 2];
      const hasDot = rs.includes(".") || gs.includes(".") || bs.includes(".");
      const isFloatNorm = hasDot && Number(rs) <= 1 && Number(gs) <= 1 && Number(bs) <= 1;
      r = clampByte(rs, isFloatNorm);
      g = clampByte(gs, isFloatNorm);
      b = clampByte(bs, isFloatNorm);
      if (extra >= 4) {
        const as = t[cOff + 3];
        const aNorm = isFloatNorm || as.includes(".") && Number(as) <= 1;
        a = clampByte(as, aNorm);
      }
      if (r !== 249 || g !== 215 || b !== 44 || a !== 255) {
        hasCustomColors = true;
      }
      if (a < 255) {
        hasAlpha = true;
      }
    }
    const v0 = parseInt(t[1], 10);
    for (let k = 1; k < n - 1; k++) {
      const v1 = parseInt(t[1 + k], 10);
      const v2 = parseInt(t[2 + k], 10);
      triIndices.push(v0, v1, v2);
      triColors.push(r, g, b, a);
    }
  }
  const triCount = triColors.length / 4;
  if (triCount <= 0) return null;
  const outBuf = Buffer.allocUnsafe(12 + triCount * 40);
  outBuf.write("CMSH", 0, 4, "ascii");
  outBuf.writeUInt32LE(triCount, 4);
  const flags = (hasCustomColors ? 1 : 0) | (hasAlpha ? 2 : 0);
  outBuf.writeUInt32LE(flags, 8);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let signedVol6 = 0;
  let surfaceAreaMm2 = 0;
  let bedContactMm2 = 0;
  let overhangMm2 = 0;
  let bedZ = Infinity;
  for (let i = 2; i < verts.length; i += 3) {
    if (verts[i] < bedZ) bedZ = verts[i];
  }
  const bedTol = bedZ + 0.15;
  const checkManifold = triCount <= 2e5;
  const useIntEdgeKey = checkManifold && numVerts < 67e6;
  const intEdges = useIntEdgeKey ? /* @__PURE__ */ new Map() : null;
  const strEdges = checkManifold && !useIntEdgeKey ? /* @__PURE__ */ new Map() : null;
  const EDGE_MUL = 67108864;
  const addEdge = (u, v) => {
    if (intEdges) {
      const key = u * EDGE_MUL + v;
      intEdges.set(key, (intEdges.get(key) ?? 0) + 1);
    } else if (strEdges) {
      const key = `${u}->${v}`;
      strEdges.set(key, (strEdges.get(key) ?? 0) + 1);
    }
  };
  for (let i = 0; i < triCount; i++) {
    const i3 = i * 3;
    const i4 = i * 4;
    const v0 = triIndices[i3];
    const v1 = triIndices[i3 + 1];
    const v2 = triIndices[i3 + 2];
    const p0 = v0 * 3;
    const p1 = v1 * 3;
    const p2 = v2 * 3;
    const x0 = verts[p0];
    const y0 = verts[p0 + 1];
    const z0 = verts[p0 + 2];
    const x1 = verts[p1];
    const y1 = verts[p1 + 1];
    const z1 = verts[p1 + 2];
    const x2 = verts[p2];
    const y2 = verts[p2 + 1];
    const z2 = verts[p2 + 2];
    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x2 < minX) minX = x2;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y2 < minY) minY = y2;
    if (z0 < minZ) minZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z2 < minZ) minZ = z2;
    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (x2 > maxX) maxX = x2;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (y2 > maxY) maxY = y2;
    if (z0 > maxZ) maxZ = z0;
    if (z1 > maxZ) maxZ = z1;
    if (z2 > maxZ) maxZ = z2;
    const cx = y1 * z2 - z1 * y2;
    const cy = z1 * x2 - x1 * z2;
    const cz = x1 * y2 - y1 * x2;
    signedVol6 += x0 * cx + y0 * cy + z0 * cz;
    const ux = x1 - x0;
    const uy = y1 - y0;
    const uz = z1 - z0;
    const vx = x2 - x0;
    const vy = y2 - y0;
    const vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-9) {
      const triArea = 0.5 * nLen;
      surfaceAreaMm2 += triArea;
      const nzNorm = nz / nLen;
      if (nzNorm < -0.98 && z0 <= bedTol && z1 <= bedTol && z2 <= bedTol) {
        bedContactMm2 += triArea;
      } else if (nzNorm < -0.7071 && (z0 > bedTol || z1 > bedTol || z2 > bedTol)) {
        overhangMm2 += triArea;
      }
    }
    if (checkManifold) {
      addEdge(v0, v1);
      addEdge(v1, v2);
      addEdge(v2, v0);
    }
    const off = 12 + i * 40;
    outBuf.writeFloatLE(x0, off);
    outBuf.writeFloatLE(y0, off + 4);
    outBuf.writeFloatLE(z0, off + 8);
    outBuf.writeFloatLE(x1, off + 12);
    outBuf.writeFloatLE(y1, off + 16);
    outBuf.writeFloatLE(z1, off + 20);
    outBuf.writeFloatLE(x2, off + 24);
    outBuf.writeFloatLE(y2, off + 28);
    outBuf.writeFloatLE(z2, off + 32);
    outBuf[off + 36] = triColors[i4];
    outBuf[off + 37] = triColors[i4 + 1];
    outBuf[off + 38] = triColors[i4 + 2];
    outBuf[off + 39] = triColors[i4 + 3];
  }
  let watertight = null;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  if (intEdges) {
    for (const [edge, count] of intEdges.entries()) {
      if (count > 1) nonManifoldEdges += count - 1;
      const u = Math.floor(edge / EDGE_MUL);
      const v = edge - u * EDGE_MUL;
      const rev = v * EDGE_MUL + u;
      const revCount = intEdges.get(rev) ?? 0;
      if (revCount !== count) boundaryEdges += Math.abs(count - revCount);
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  } else if (strEdges) {
    for (const [edge, count] of strEdges.entries()) {
      if (count > 1) nonManifoldEdges += count - 1;
      const arrow = edge.indexOf("->");
      const rev = `${edge.slice(arrow + 2)}->${edge.slice(0, arrow)}`;
      const revCount = strEdges.get(rev) ?? 0;
      if (revCount !== count) boundaryEdges += Math.abs(count - revCount);
    }
    watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  }
  const rawVol = signedVol6 / 6;
  const absVol = Math.abs(rawVol);
  const round2 = (n) => Math.round(n * 100) / 100;
  const szX = maxX - minX;
  const szY = maxY - minY;
  const szZ = maxZ - minZ;
  return {
    buffer: outBuf,
    hasCustomColors,
    hasAlpha,
    stats: {
      facets: triCount,
      bbox: {
        min: [round2(minX), round2(minY), round2(minZ)],
        max: [round2(maxX), round2(maxY), round2(maxZ)],
        size: [round2(szX), round2(szY), round2(szZ)]
      },
      volumeMm3: round2(absVol),
      volumeCm3: Math.round(absVol / 1e3 * 1e3) / 1e3,
      ...computeDerivedPrintStats(absVol, surfaceAreaMm2, bedContactMm2, overhangMm2, szX, szY, szZ),
      watertight,
      boundaryEdges,
      nonManifoldEdges,
      invertedNormals: rawVol < -1e-3
    }
  };
}
function formatOverrideArgs(overrides) {
  if (!overrides) return [];
  const args = [];
  for (const [key, val] of Object.entries(overrides)) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) continue;
    let formatted;
    if (typeof val === "number" && Number.isFinite(val)) {
      formatted = `${key}=${val}`;
    } else if (typeof val === "boolean") {
      formatted = `${key}=${val ? "true" : "false"}`;
    } else if (typeof val === "string") {
      const escaped = val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      formatted = `${key}="${escaped}"`;
    } else if (Array.isArray(val) && val.every((x) => typeof x === "number")) {
      formatted = `${key}=${JSON.stringify(val)}`;
    } else {
      continue;
    }
    args.push("-D", formatted);
  }
  return args;
}
function getCachedStl(modelId) {
  return stlCache.get(modelId);
}
function putCachedStl(modelId, buffer, result) {
  if (stlCache.has(modelId)) stlCache.delete(modelId);
  stlCache.set(modelId, { buffer, result });
  while (stlCache.size > MAX_CACHE_ENTRIES) {
    const oldest = stlCache.keys().next().value;
    if (oldest) stlCache.delete(oldest);
  }
}
var MAX_SOURCE_CHARS = 512e3;
function trimSourceText(src) {
  return src.length <= MAX_SOURCE_CHARS ? src : `${src.slice(0, MAX_SOURCE_CHARS)}
// ... truncated (>512 KB) ...
`;
}
async function findLocalIncludedFiles(sourceText, fileDir, workspaceDir) {
  const results = [];
  const seen = /* @__PURE__ */ new Set();
  const re = /^\s*(?:use|include)\s*<([^>]+)>/gm;
  const searchDirs = [
    fileDir,
    path2.join(workspaceDir, "libraries"),
    path2.join(os2.homedir(), "OneDrive", "Documents", "OpenSCAD", "libraries"),
    path2.join(os2.homedir(), "Documents", "OpenSCAD", "libraries")
  ];
  let m;
  while ((m = re.exec(sourceText)) !== null) {
    const ref = m[1].trim();
    if (!ref || /^bosl2[/\\]/i.test(ref)) continue;
    for (const dir of searchDirs) {
      const candidate = path2.resolve(dir, ref);
      const normKey = candidate.toLowerCase();
      if (seen.has(normKey)) break;
      if (candidate.toLowerCase().endsWith(".scad") && await fileExists(candidate)) {
        seen.add(normKey);
        results.push({ label: ref.replace(/\\/g, "/"), fullPath: candidate });
        break;
      }
    }
  }
  return results;
}
async function readScadSource(filePath, workspaceDir) {
  const abs = path2.resolve(workspaceDir, filePath);
  if (!abs.toLowerCase().endsWith(".scad")) {
    throw new Error("Only .scad source files can be read.");
  }
  const allowedRoots = [
    path2.resolve(workspaceDir),
    path2.dirname(path2.resolve(workspaceDir)),
    path2.join(os2.homedir(), "OneDrive", "Documents", "OpenSCAD"),
    path2.join(os2.homedir(), "Documents", "OpenSCAD")
  ];
  const isAllowed = allowedRoots.some((root) => {
    const rel = path2.relative(root, abs);
    return rel !== "" && !rel.startsWith("..") && !path2.isAbsolute(rel);
  });
  if (!isAllowed) {
    throw new Error("Source path is outside permitted OpenSCAD workspace directories.");
  }
  const raw = await fs2.readFile(abs, "utf-8");
  return {
    filePath: abs,
    fileName: path2.basename(abs),
    sourceCode: trimSourceText(raw)
  };
}
async function saveScadSource(filePath, content, workspaceDir) {
  try {
    const abs = path2.resolve(workspaceDir, filePath);
    if (!abs.toLowerCase().endsWith(".scad")) {
      return { ok: false, filePath: abs, fileName: path2.basename(abs), mtimeMs: 0, bytes: 0, error: "Only .scad source files can be saved." };
    }
    const allowedRoots = [
      path2.resolve(workspaceDir),
      path2.dirname(path2.resolve(workspaceDir)),
      path2.join(os2.homedir(), "OneDrive", "Documents", "OpenSCAD"),
      path2.join(os2.homedir(), "Documents", "OpenSCAD")
    ];
    const isAllowed = allowedRoots.some((root) => {
      const rel = path2.relative(root, abs);
      return rel !== "" && !rel.startsWith("..") && !path2.isAbsolute(rel);
    });
    if (!isAllowed) {
      return { ok: false, filePath: abs, fileName: path2.basename(abs), mtimeMs: 0, bytes: 0, error: "Source path is outside permitted OpenSCAD workspace directories." };
    }
    await fs2.mkdir(path2.dirname(abs), { recursive: true });
    await fs2.writeFile(abs, content, "utf-8");
    const st = await fs2.stat(abs);
    return {
      ok: true,
      filePath: abs,
      fileName: path2.basename(abs),
      mtimeMs: st.mtimeMs,
      bytes: st.size
    };
  } catch (err) {
    return {
      ok: false,
      filePath,
      fileName: path2.basename(filePath),
      mtimeMs: 0,
      bytes: 0,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
async function compileToStl(opts) {
  const info = await findOpenScad();
  await fs2.mkdir(opts.dataDir, { recursive: true });
  let targetFile = opts.filePath;
  let sourceText = "";
  let mtimeMs = Date.now();
  if (opts.scadCode !== void 0) {
    targetFile = path2.join(opts.dataDir, "scratch_preview.scad");
    await fs2.writeFile(targetFile, opts.scadCode, "utf-8");
    sourceText = opts.scadCode;
    const st = await fs2.stat(targetFile);
    mtimeMs = st.mtimeMs;
  } else if (targetFile) {
    targetFile = path2.resolve(opts.workspaceDir, targetFile);
    sourceText = await fs2.readFile(targetFile, "utf-8");
    const st = await fs2.stat(targetFile);
    mtimeMs = st.mtimeMs;
  } else {
    throw new Error("Either filePath or scadCode must be provided.");
  }
  const parameters = parseCustomizerParams(sourceText);
  const wantSource = opts.includeSource !== false;
  const includedFiles = wantSource ? await findLocalIncludedFiles(sourceText, path2.dirname(targetFile), opts.workspaceDir) : void 0;
  let includeMtimeSig = "";
  if (includedFiles && includedFiles.length > 0) {
    const incMtimes = [];
    for (const inc of includedFiles) {
      try {
        const stInc = await fs2.stat(inc.fullPath);
        incMtimes.push(Math.round(stInc.mtimeMs));
      } catch {
        incMtimes.push(0);
      }
    }
    includeMtimeSig = `|inc:${incMtimes.join(",")}`;
  }
  const overrides = opts.overrides ?? {};
  const modelId = crypto.createHash("sha1").update(`${targetFile}|${mtimeMs}${includeMtimeSig}|${JSON.stringify(overrides)}`).digest("hex").slice(0, 14);
  const outOffPath = path2.join(opts.dataDir, `model_${modelId}_${Date.now()}.off`);
  const env = await buildOpenScadEnv(opts.workspaceDir);
  const backendUsed = info.supportsManifold ? "Manifold" : "CGAL";
  const offArgs = [
    "-o",
    outOffPath,
    "--export-format",
    "off",
    ...info.supportsManifold ? ["--backend=Manifold", "--summary=cache"] : [],
    ...formatOverrideArgs(overrides),
    targetFile
  ];
  const t0 = Date.now();
  let rawLog = "";
  let exitOk = true;
  try {
    const res = await execFileAsync(info.binPath, offArgs, {
      cwd: path2.dirname(targetFile),
      env,
      timeout: 12e4,
      maxBuffer: 16 * 1024 * 1024
    });
    rawLog = `${res.stdout ?? ""}
${res.stderr ?? ""}`.trim();
  } catch (err) {
    exitOk = false;
    const e = err;
    rawLog = `${e.stdout ?? ""}
${e.stderr ?? ""}
${e.message ?? ""}`.trim();
  }
  const parsed = parseOpenScadOutput(rawLog);
  const emptyGeometry = /Current top level object is empty/i.test(rawLog);
  const cgalMatch = rawLog.match(/CGAL Polyhedrons in cache:\s*(\d+)/i);
  const cgalPolyhedrons = cgalMatch ? Number(cgalMatch[1]) : void 0;
  let buffer = Buffer.alloc(0);
  let stats = null;
  let isColorMesh = false;
  if (await fileExists(outOffPath)) {
    try {
      const offText = await fs2.readFile(outOffPath, "utf-8");
      const cm = parseOffToColorMesh(offText);
      if (cm) {
        buffer = cm.buffer;
        stats = cm.stats;
        isColorMesh = true;
      }
    } catch {
    }
    await fs2.unlink(outOffPath).catch(() => {
    });
  }
  if (!isColorMesh && exitOk && parsed.errors.length === 0 && !emptyGeometry) {
    const outStlPath = path2.join(opts.dataDir, `model_${modelId}_${Date.now()}.stl`);
    const stlArgs = [
      "-o",
      outStlPath,
      "--export-format",
      "binstl",
      ...info.supportsManifold ? ["--backend=Manifold"] : [],
      ...formatOverrideArgs(overrides),
      targetFile
    ];
    try {
      await execFileAsync(info.binPath, stlArgs, {
        cwd: path2.dirname(targetFile),
        env,
        timeout: 12e4,
        maxBuffer: 16 * 1024 * 1024
      });
      if (await fileExists(outStlPath)) {
        buffer = await fs2.readFile(outStlPath);
        stats = analyzeBinaryStl(buffer);
      }
    } catch {
    } finally {
      await fs2.unlink(outStlPath).catch(() => {
      });
    }
  }
  const compileTimeMs = Date.now() - t0;
  const minValidLen = isColorMesh ? 52 : 84;
  const success = exitOk && parsed.errors.length === 0 && !emptyGeometry && buffer.length >= minValidLen;
  const result = {
    modelId,
    filePath: targetFile,
    fileName: path2.basename(targetFile),
    workspaceDir: opts.workspaceDir,
    mtimeMs,
    compileTimeMs,
    success,
    emptyGeometry,
    errors: parsed.errors,
    warnings: parsed.warnings,
    echos: parsed.echos,
    rawLog,
    stats,
    parameters,
    overrides,
    openscadVersion: info.version,
    backendUsed,
    ...cgalPolyhedrons !== void 0 ? { cgalPolyhedrons } : {},
    stlByteLength: buffer.length,
    ...wantSource ? { sourceCode: trimSourceText(sourceText) } : {},
    ...includedFiles && includedFiles.length > 0 ? { includedFiles } : {}
  };
  if (buffer.length >= minValidLen) {
    putCachedStl(modelId, buffer, result);
  }
  return result;
}
async function pickSaveFileDialog(defaultDir, defaultFileName, format) {
  if (process.platform !== "win32") return null;
  const ext = format === "3mf" ? "3mf" : format === "png" ? "png" : "stl";
  const filterMap = {
    "3mf": "3MF files (*.3mf)|*.3mf|All files (*.*)|*.*",
    stl: "STL files (*.stl)|*.stl|All files (*.*)|*.*",
    png: "PNG image (*.png)|*.png|All files (*.*)|*.*"
  };
  const filter = filterMap[ext];
  const safeDir = defaultDir.replace(/'/g, "''");
  const safeName = defaultFileName.replace(/'/g, "''");
  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "$owner = New-Object System.Windows.Forms.Form;",
    "$owner.TopMost = $true;",
    "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
    "$dlg = New-Object System.Windows.Forms.SaveFileDialog;",
    `$dlg.InitialDirectory = '${safeDir}';`,
    `$dlg.FileName = '${safeName}';`,
    `$dlg.DefaultExt = '${ext}';`,
    `$dlg.Filter = '${filter}';`,
    "$dlg.OverwritePrompt = $true;",
    "$res = $dlg.ShowDialog($owner);",
    "$owner.Dispose();",
    "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }"
  ].join(" ");
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", psScript],
      { timeout: 12e4 }
    );
    const chosen = (stdout ?? "").trim();
    return chosen ? chosen : null;
  } catch {
    return null;
  }
}
async function pickOpenFilesDialog(opts) {
  if (process.platform === "win32") {
    const safeDir = opts.defaultDir.replace(/'/g, "''");
    const safeFilter = opts.filter.replace(/'/g, "''");
    const safeTitle = opts.title.replace(/'/g, "''");
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
      "$dlg = New-Object System.Windows.Forms.OpenFileDialog;",
      `$dlg.InitialDirectory = '${safeDir}';`,
      `$dlg.Filter = '${safeFilter}';`,
      `$dlg.Multiselect = ${opts.multiselect ? "$true" : "$false"};`,
      `$dlg.Title = '${safeTitle}';`,
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { $dlg.FileNames | ForEach-Object { Write-Output $_ } }"
    ].join(" ");
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-STA", "-Command", psScript],
        { timeout: 12e4 }
      );
      const files = (stdout ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      return files.length > 0 ? files : null;
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    const typeClause = opts.macType ? ` of type {"${opts.macType}"}` : "";
    const multiClause = opts.multiselect ? " with multiple selections allowed" : "";
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          `set fs to choose file with prompt "${opts.title}"${typeClause}${multiClause}`,
          "-e",
          opts.multiselect ? `set out to {}
repeat with f in fs
set end of out to POSIX path of f
end repeat
set AppleScript's text item delimiters to "\\n"
out as text` : "POSIX path of fs"
        ],
        { timeout: 12e4 }
      );
      const files = (stdout ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      return files.length > 0 ? files : null;
    } catch {
      return null;
    }
  }
  return null;
}
async function pickOpenScadFilesDialog(defaultDir) {
  return pickOpenFilesDialog({
    defaultDir,
    filter: "OpenSCAD files (*.scad)|*.scad|All files (*.*)|*.*",
    title: "Import .scad file(s) into project",
    multiselect: true,
    macType: "scad"
  });
}
async function pickSingleStlDialog(defaultDir, title = "Select an STL file") {
  const res = await pickOpenFilesDialog({
    defaultDir,
    filter: "STL mesh files (*.stl)|*.stl|All files (*.*)|*.*",
    title,
    multiselect: false,
    macType: "stl"
  });
  return res && res.length > 0 ? res[0] : null;
}
async function pickSingleModelFileDialog(defaultDir, title = "Select a 3D model (.scad, .3mf, .stl)") {
  const res = await pickOpenFilesDialog({
    defaultDir,
    filter: "3D Models (*.scad;*.3mf;*.stl)|*.scad;*.3mf;*.stl|STL (*.stl)|*.stl|3MF (*.3mf)|*.3mf|OpenSCAD (*.scad)|*.scad|All files (*.*)|*.*",
    title,
    multiselect: false
  });
  return res && res.length > 0 ? res[0] : null;
}
async function pickFolderDialog(defaultDir) {
  if (process.platform === "win32") {
    const safeDir = defaultDir.replace(/'/g, "''");
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen;",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;",
      "$dlg.Description = 'Select a folder to recursively import .scad files into the project folder';",
      "$dlg.ShowNewFolderButton = $false;",
      `$dlg.SelectedPath = '${safeDir}';`,
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }"
    ].join(" ");
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-STA", "-Command", psScript],
        { timeout: 12e4 }
      );
      const chosen = (stdout ?? "").trim();
      return chosen ? chosen : null;
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          'POSIX path of (choose folder with prompt "Select folder to recursively import .scad files")'
        ],
        { timeout: 12e4 }
      );
      const chosen = (stdout ?? "").trim();
      return chosen ? chosen : null;
    } catch {
      return null;
    }
  }
  return null;
}
async function collectScadFilesRecursive(rootDir) {
  const found = [];
  const skipDirs = /* @__PURE__ */ new Set([
    "node_modules",
    ".git",
    ".previews",
    "backups"
  ]);
  async function walk(dir) {
    let entries;
    try {
      entries = await fs2.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path2.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name.toLowerCase())) {
          await walk(full);
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".scad")) {
        found.push(full);
      }
    }
  }
  await walk(rootDir);
  return found;
}
async function resolveUniqueDestPath(destDir, fileName) {
  const ext = path2.extname(fileName);
  const stem = path2.basename(fileName, ext);
  let candidate = path2.join(destDir, fileName);
  let idx = 1;
  while (await fileExists(candidate)) {
    candidate = path2.join(destDir, `${stem}_${idx}${ext}`);
    idx += 1;
  }
  return candidate;
}
function resolveInsideWorkspace(wsDir, relFolder) {
  const wsResolved = path2.resolve(wsDir);
  const cleaned = relFolder.replace(/\\/g, "/").split("/").map((seg) => seg.trim().replace(/[<>:"|?*]/g, "")).filter((seg) => seg && seg !== "." && seg !== "..").join(path2.sep);
  const target = cleaned ? path2.resolve(wsResolved, cleaned) : wsResolved;
  if (target.toLowerCase() !== wsResolved.toLowerCase() && !target.toLowerCase().startsWith(wsResolved.toLowerCase() + path2.sep)) {
    throw new Error(`Folder path escapes workspace: ${relFolder}`);
  }
  return target;
}
async function importScadFromDialog(opts) {
  const browseDir = opts.defaultBrowseDir || opts.workspaceDir;
  const wsResolved = path2.resolve(opts.workspaceDir);
  const destDir = opts.targetFolder ? resolveInsideWorkspace(wsResolved, opts.targetFolder) : wsResolved;
  await fs2.mkdir(destDir, { recursive: true });
  let sourceFiles = [];
  if (opts.mode === "folder") {
    const folder = await pickFolderDialog(browseDir);
    if (!folder) {
      return {
        cancelled: true,
        imported: [],
        alreadyPresent: [],
        files: await listScadFiles(wsResolved),
        errors: []
      };
    }
    sourceFiles = await collectScadFilesRecursive(folder);
  } else {
    const picked = await pickOpenScadFilesDialog(browseDir);
    if (!picked || picked.length === 0) {
      return {
        cancelled: true,
        imported: [],
        alreadyPresent: [],
        files: await listScadFiles(wsResolved),
        errors: []
      };
    }
    sourceFiles = picked.filter((f) => f.toLowerCase().endsWith(".scad"));
  }
  const imported = [];
  const alreadyPresent = [];
  const errors = [];
  for (const src of sourceFiles) {
    try {
      const srcResolved = path2.resolve(src);
      const srcParent = path2.dirname(srcResolved);
      let destPath;
      let copied = false;
      if (srcParent.toLowerCase() === destDir.toLowerCase()) {
        destPath = srcResolved;
      } else {
        destPath = await resolveUniqueDestPath(destDir, path2.basename(srcResolved));
        await fs2.copyFile(srcResolved, destPath);
        copied = true;
      }
      const st = await fs2.stat(destPath);
      const relPath = path2.relative(wsResolved, destPath).replace(/\\/g, "/");
      const head = await readHeadText(destPath);
      const meta = classifyScadMetadata(path2.basename(destPath), relPath, destPath, head);
      const entry = {
        name: path2.basename(destPath),
        relativePath: relPath,
        fullPath: destPath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ...meta
      };
      if (copied) {
        imported.push(entry);
      } else {
        alreadyPresent.push(entry);
      }
    } catch (err) {
      errors.push(`${path2.basename(src)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const files = await listScadFiles(wsResolved);
  return {
    cancelled: false,
    imported,
    alreadyPresent,
    files,
    errors
  };
}
async function listLibraryFolders(workspaceDir, precomputedFiles) {
  const wsResolved = path2.resolve(workspaceDir);
  const files = precomputedFiles ?? await listScadFiles(wsResolved);
  const folderPaths = /* @__PURE__ */ new Set();
  async function walkDirs(dir, depth) {
    if (depth > 6) return;
    let entries;
    try {
      entries = await fs2.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (LIBRARY_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      const full = path2.join(dir, entry.name);
      const rel = path2.relative(wsResolved, full).replace(/\\/g, "/");
      folderPaths.add(rel);
      await walkDirs(full, depth + 1);
    }
  }
  await walkDirs(wsResolved, 0);
  const directCounts = /* @__PURE__ */ new Map();
  for (const f of files) {
    const fld = f.folder ?? "";
    if (!fld) continue;
    folderPaths.add(fld);
    directCounts.set(fld, (directCounts.get(fld) ?? 0) + 1);
  }
  const results = [];
  for (const p of Array.from(folderPaths).sort((a, b) => a.localeCompare(b))) {
    const parts = p.split("/");
    const name = parts[parts.length - 1];
    const parent = parts.slice(0, -1).join("/");
    const depth = parts.length - 1;
    const directCount = directCounts.get(p) ?? 0;
    let totalCount = directCount;
    for (const f of files) {
      if ((f.folder ?? "").startsWith(`${p}/`)) {
        totalCount += 1;
      }
    }
    results.push({ path: p, name, parent, depth, directCount, totalCount });
  }
  return results;
}
async function createLibraryFolder(workspaceDir, folderRelPath) {
  try {
    const wsResolved = path2.resolve(workspaceDir);
    const target = resolveInsideWorkspace(wsResolved, folderRelPath);
    if (target.toLowerCase() === wsResolved.toLowerCase()) {
      return { ok: false, folderPath: target, relPath: "", error: "Folder name cannot be empty." };
    }
    await fs2.mkdir(target, { recursive: true });
    const relPath = path2.relative(wsResolved, target).replace(/\\/g, "/");
    return { ok: true, folderPath: target, relPath };
  } catch (err) {
    return {
      ok: false,
      folderPath: "",
      relPath: "",
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
async function createNewScadFile(workspaceDir, fileNameRaw, targetFolderRel = "", initialContent) {
  try {
    const wsResolved = path2.resolve(workspaceDir);
    const destDir = resolveInsideWorkspace(wsResolved, targetFolderRel);
    await fs2.mkdir(destDir, { recursive: true });
    let cleanName = fileNameRaw.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\.+$/, "");
    if (!cleanName) cleanName = "untitled";
    if (!cleanName.toLowerCase().endsWith(".scad")) {
      cleanName += ".scad";
    }
    let destPath = path2.join(destDir, cleanName);
    if (await fileExists(destPath)) {
      const stem = cleanName.slice(0, -5);
      let idx = 2;
      while (await fileExists(path2.join(destDir, `${stem}_${idx}.scad`))) {
        idx++;
      }
      cleanName = `${stem}_${idx}.scad`;
      destPath = path2.join(destDir, cleanName);
    }
    const content = initialContent !== void 0 ? initialContent : `// ${cleanName.slice(0, -5)}
// OpenSCAD Studio \u2014 Edit below and press Ctrl+S (or Save & Render)

`;
    await fs2.writeFile(destPath, content, "utf-8");
    const relPath = path2.relative(wsResolved, destPath).replace(/\\/g, "/");
    return {
      ok: true,
      filePath: destPath,
      fileName: cleanName,
      relPath
    };
  } catch (err) {
    return {
      ok: false,
      filePath: "",
      fileName: "",
      relPath: "",
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
async function moveScadFiles(workspaceDir, filePaths, targetFolderRel) {
  const wsResolved = path2.resolve(workspaceDir);
  const destDir = resolveInsideWorkspace(wsResolved, targetFolderRel);
  await fs2.mkdir(destDir, { recursive: true });
  const moved = [];
  const errors = [];
  for (const rawPath of filePaths) {
    try {
      const src = path2.resolve(wsResolved, rawPath);
      if (path2.dirname(src).toLowerCase() === destDir.toLowerCase()) {
        continue;
      }
      const dest = await resolveUniqueDestPath(destDir, path2.basename(src));
      await fs2.rename(src, dest);
      moved.push({ from: src, to: dest });
      const srcJson = src.replace(/\.scad$/i, ".json");
      if (await fileExists(srcJson)) {
        const destJson = dest.replace(/\.scad$/i, ".json");
        await fs2.rename(srcJson, destJson).catch(() => {
        });
      }
    } catch (err) {
      errors.push(`${path2.basename(rawPath)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { moved, errors };
}
async function moveFileToTrashOrUnlink(absPath) {
  if (process.platform === "win32") {
    try {
      await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:OPENSCAD_TRASH_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')"
        ],
        {
          env: { ...process.env, OPENSCAD_TRASH_PATH: absPath },
          timeout: 15e3
        }
      );
      return "trash";
    } catch {
      await fs2.unlink(absPath);
      return "unlink";
    }
  }
  await fs2.unlink(absPath);
  return "unlink";
}
async function deleteScadFiles(workspaceDir, filePaths) {
  const wsResolved = path2.resolve(workspaceDir);
  const deleted = [];
  let recycledCount = 0;
  const errors = [];
  for (const rawPath of filePaths) {
    try {
      const abs = path2.resolve(wsResolved, rawPath);
      const rel = path2.relative(wsResolved, abs);
      if (!rel || rel.startsWith("..") || path2.isAbsolute(rel)) {
        throw new Error("Refusing to delete file outside workspace");
      }
      if (!abs.toLowerCase().endsWith(".scad")) {
        throw new Error("Only .scad files can be deleted from the library");
      }
      if (!await fileExists(abs)) {
        throw new Error("File not found");
      }
      const method = await moveFileToTrashOrUnlink(abs);
      const siblingJson = abs.replace(/\.scad$/i, ".json");
      if (await fileExists(siblingJson)) {
        await moveFileToTrashOrUnlink(siblingJson).catch(() => {
        });
      }
      deleted.push(abs);
      if (method === "trash") {
        recycledCount += 1;
      }
    } catch (err) {
      errors.push(`${path2.basename(rawPath)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { deleted, recycledCount, errors };
}
async function autoOrganizeScadWorkspace(workspaceDir) {
  const wsResolved = path2.resolve(workspaceDir);
  const files = await listScadFiles(wsResolved);
  const looseRoot = files.filter((f) => !f.folder || f.folder === "");
  const moved = [];
  const errors = [];
  for (const f of looseRoot) {
    const category = f.smartCategory || "General & Household";
    const res = await moveScadFiles(wsResolved, [f.fullPath], category);
    for (const m of res.moved) {
      moved.push({ ...m, category });
    }
    errors.push(...res.errors);
  }
  return { moved, errors };
}
var activeThumbJobs = 0;
var thumbWaitQueue = [];
function acquireThumbSlot() {
  if (activeThumbJobs < 2) {
    activeThumbJobs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve4) => {
    thumbWaitQueue.push(() => {
      activeThumbJobs += 1;
      resolve4();
    });
  });
}
function releaseThumbSlot() {
  activeThumbJobs = Math.max(0, activeThumbJobs - 1);
  const next = thumbWaitQueue.shift();
  if (next) next();
}
var inFlightThumbs = /* @__PURE__ */ new Map();
async function getOrRenderScadThumbnail(opts) {
  const absScad = path2.resolve(opts.workspaceDir, opts.filePath);
  if (!await fileExists(absScad)) {
    return { filePath: absScad, dataUrl: null, error: "File not found" };
  }
  const thumbKey = crypto.createHash("sha1").update(absScad.toLowerCase()).digest("hex").slice(0, 16);
  if (!opts.force && inFlightThumbs.has(thumbKey)) {
    return inFlightThumbs.get(thumbKey);
  }
  const job = (async () => {
    const thumbsDir = path2.join(opts.dataDir, "thumbs");
    await fs2.mkdir(thumbsDir, { recursive: true });
    const pngPath = path2.join(thumbsDir, `${thumbKey}.png`);
    const emptyMarker = path2.join(thumbsDir, `${thumbKey}.empty`);
    const scadStat = await fs2.stat(absScad);
    if (!opts.force) {
      try {
        const pngStat = await fs2.stat(pngPath);
        if (pngStat.mtimeMs >= scadStat.mtimeMs && pngStat.size > 0) {
          const raw = await fs2.readFile(pngPath);
          return {
            filePath: absScad,
            dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
            cached: true
          };
        }
      } catch {
      }
      try {
        const emptyStat = await fs2.stat(emptyMarker);
        if (emptyStat.mtimeMs >= scadStat.mtimeMs) {
          return { filePath: absScad, dataUrl: null, empty: true, cached: true };
        }
      } catch {
      }
    }
    await acquireThumbSlot();
    try {
      const info = await findOpenScad();
      const env = await buildOpenScadEnv(opts.workspaceDir);
      const args = [
        "-o",
        pngPath,
        "--imgsize=420,300",
        "--viewall",
        "--autocenter",
        "--projection=p",
        "--camera=0,0,0,55,0,35,0",
        "--colorscheme=BeforeDawn",
        ...info.supportsManifold ? ["--backend=Manifold"] : [],
        absScad
      ];
      try {
        await execFileAsync(info.binPath, args, {
          cwd: path2.dirname(absScad),
          env,
          timeout: 25e3,
          maxBuffer: 8 * 1024 * 1024
        });
      } catch {
      }
      try {
        const outStat = await fs2.stat(pngPath);
        if (outStat.size > 0) {
          await fs2.unlink(emptyMarker).catch(() => {
          });
          const raw = await fs2.readFile(pngPath);
          return {
            filePath: absScad,
            dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
            cached: false
          };
        }
      } catch {
      }
      await fs2.writeFile(emptyMarker, "empty", "utf-8").catch(() => {
      });
      return { filePath: absScad, dataUrl: null, empty: true, cached: false };
    } catch (err) {
      return {
        filePath: absScad,
        dataUrl: null,
        error: err instanceof Error ? err.message : String(err)
      };
    } finally {
      releaseThumbSlot();
    }
  })();
  inFlightThumbs.set(thumbKey, job);
  try {
    return await job;
  } finally {
    inFlightThumbs.delete(thumbKey);
  }
}
async function exportModelFile(opts) {
  const info = await findOpenScad();
  const absScad = path2.resolve(opts.workspaceDir, opts.filePath);
  const format = opts.format ?? "stl";
  const ext = format === "3mf" ? ".3mf" : ".stl";
  const defaultOut = absScad.replace(/\.scad$/i, "") + ext;
  const absOut = opts.outputPath ? path2.resolve(opts.workspaceDir, opts.outputPath) : defaultOut;
  await fs2.mkdir(path2.dirname(absOut), { recursive: true });
  const args = [
    "-o",
    absOut,
    ...format === "stl" ? ["--export-format", "binstl"] : [],
    ...format === "asciistl" ? ["--export-format", "asciistl"] : [],
    ...info.supportsManifold ? ["--backend=Manifold"] : [],
    ...opts.lazyUnion && info.supportsLazyUnion ? ["--enable=lazy-union"] : [],
    ...formatOverrideArgs(opts.overrides),
    absScad
  ];
  const env = await buildOpenScadEnv(opts.workspaceDir);
  const t0 = Date.now();
  let rawLog = "";
  try {
    const res = await execFileAsync(info.binPath, args, {
      cwd: path2.dirname(absScad),
      env,
      timeout: 12e4,
      maxBuffer: 16 * 1024 * 1024
    });
    rawLog = `${res.stdout ?? ""}
${res.stderr ?? ""}`.trim();
  } catch (err) {
    const e = err;
    rawLog = `${e.stdout ?? ""}
${e.stderr ?? ""}
${e.message ?? ""}`.trim();
  }
  const compileTimeMs = Date.now() - t0;
  const parsed = parseOpenScadOutput(rawLog);
  let bytes = 0;
  let stats = null;
  let colorPartCount;
  let colors;
  if (await fileExists(absOut)) {
    let buf = await fs2.readFile(absOut);
    if (format === "3mf" && opts.groupByColorAssembly !== false && buf.length > 0 && parsed.errors.length === 0) {
      try {
        const stem = path2.basename(absScad, path2.extname(absScad));
        const repacked = repack3mfMultiColorAssembly(buf, stem, {
          slicerTarget: opts.slicerTarget,
          maxExtruders: opts.maxExtruders,
          printerProfile: opts.printerProfile,
          nozzleDiameter: opts.nozzleDiameter,
          filamentType: opts.filamentType,
          includeProjectConfig: opts.includeProjectConfig
        });
        if (repacked.repacked) {
          buf = repacked.buffer;
          await fs2.writeFile(absOut, buf);
        }
        colorPartCount = repacked.colorCount;
        colors = repacked.colors;
      } catch (err) {
        parsed.warnings.push(
          `3MF multi-color repack warning: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    bytes = buf.length;
    if (format === "stl") {
      stats = analyzeBinaryStl(buf);
    }
  }
  return {
    outputPath: absOut,
    format,
    bytes,
    compileTimeMs,
    stats,
    ...colorPartCount !== void 0 ? { colorPartCount } : {},
    ...colors ? { colors } : {},
    ...parsed,
    rawLog
  };
}
async function saveParamsToScad(filePath, overrides) {
  const original = await fs2.readFile(filePath, "utf-8");
  const lines = original.split(/\r?\n/);
  const updatedKeys = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;]+);(.*)$/);
    if (!m) continue;
    const [, indent, name, , rest] = m;
    if (!(name in overrides)) continue;
    const val = overrides[name];
    let serialized;
    if (typeof val === "number" && Number.isFinite(val)) {
      serialized = String(val);
    } else if (typeof val === "boolean") {
      serialized = val ? "true" : "false";
    } else if (typeof val === "string") {
      serialized = JSON.stringify(val);
    } else if (Array.isArray(val)) {
      serialized = JSON.stringify(val);
    } else {
      continue;
    }
    lines[i] = `${indent}${name} = ${serialized};${rest}`;
    updatedKeys.push(name);
  }
  if (updatedKeys.length > 0) {
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    await fs2.writeFile(filePath, lines.join(eol), "utf-8");
  }
  return { updatedKeys };
}
var cachedBlenderBin = null;
async function findBlenderExecutable() {
  if (cachedBlenderBin && await fileExists(cachedBlenderBin)) {
    return cachedBlenderBin;
  }
  const candidates = [];
  if (process.env.BLENDER_BIN) candidates.push(process.env.BLENDER_BIN);
  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] ?? "C:\\Program Files";
    const bfRoot = path2.join(pf, "Blender Foundation");
    try {
      const dirs = await fs2.readdir(bfRoot, { withFileTypes: true });
      const blenderDirs = dirs.filter((d) => d.isDirectory() && /^Blender/i.test(d.name)).map((d) => d.name).sort().reverse();
      for (const d of blenderDirs) {
        candidates.push(path2.join(bfRoot, d, "blender.exe"));
      }
    } catch {
    }
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Blender.app/Contents/MacOS/Blender");
  }
  candidates.push("blender");
  for (const c of candidates) {
    if (path2.isAbsolute(c)) {
      if (await fileExists(c)) {
        cachedBlenderBin = c;
        return c;
      }
    } else {
      try {
        await execFileAsync(c, ["--version"], { timeout: 5e3 });
        cachedBlenderBin = c;
        return c;
      } catch {
      }
    }
  }
  throw new Error(
    "Blender executable not found. Install Blender (e.g. Blender 5.x) or set BLENDER_BIN to blender.exe."
  );
}
async function prepareStudioModel(opts) {
  const studioDir = path2.join(opts.dataDir, "studio_renders");
  await fs2.mkdir(studioDir, { recursive: true });
  const bundledFig = path2.join(PLUGIN_ROOT_DIR, "assets", "scale_figure_32mm.stl");
  const figPath = opts.scaleFigurePath && opts.scaleFigurePath.trim() && await fileExists(opts.scaleFigurePath.trim()) ? opts.scaleFigurePath.trim() : await fileExists(bundledFig) ? bundledFig : void 0;
  let scaleFigureStlBase64;
  if (figPath) {
    try {
      const figBuf = await fs2.readFile(figPath);
      scaleFigureStlBase64 = figBuf.toString("base64");
    } catch {
    }
  }
  if (!opts.filePath || !opts.filePath.trim()) {
    return {
      ok: true,
      filePath: "",
      parts: [],
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path2.basename(figPath) : void 0
    };
  }
  const absInput = path2.resolve(opts.workspaceDir, opts.filePath);
  if (!await fileExists(absInput)) {
    throw new Error(`Input file not found: ${absInput}`);
  }
  const lower = absInput.toLowerCase();
  const hash = crypto.createHash("sha1").update(`${absInput}|${Date.now()}|${Math.random()}`).digest("hex").slice(0, 10);
  const prepDir = path2.join(studioDir, `prep_${hash}`);
  await fs2.mkdir(prepDir, { recursive: true });
  if (lower.endsWith(".stl")) {
    const raw = await fs2.readFile(absInput);
    const stats = analyzeBinaryStl(raw);
    return {
      ok: true,
      filePath: absInput,
      prepDir,
      parts: [
        {
          id: "part_0",
          name: path2.basename(absInput, path2.extname(absInput)),
          facets: stats?.facets ?? 0,
          defaultColor: "#c8a86b",
          stlPath: absInput,
          stlBase64: raw.toString("base64")
        }
      ],
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path2.basename(figPath) : void 0
    };
  }
  if (lower.endsWith(".3mf")) {
    const threeMfBuf = await fs2.readFile(absInput);
    const extracted = await extractPartsFrom3mf(threeMfBuf, prepDir);
    if (extracted.length === 0) {
      throw new Error("No 3D mesh geometry found inside .3mf file.");
    }
    return {
      ok: true,
      filePath: absInput,
      prepDir,
      parts: extracted.map((p) => ({
        id: p.id,
        name: p.name,
        facets: p.facets,
        defaultColor: p.defaultColor,
        stlPath: p.stlPath,
        stlBase64: p.stlBuffer.toString("base64")
      })),
      scaleFigureStlBase64,
      scaleFigureName: figPath ? path2.basename(figPath) : void 0
    };
  }
  const tmp3mf = path2.join(prepDir, "model.3mf");
  const exp3mf = await exportModelFile({
    filePath: absInput,
    outputPath: tmp3mf,
    format: "3mf",
    workspaceDir: path2.dirname(absInput),
    lazyUnion: true,
    groupByColorAssembly: false,
    overrides: opts.overrides
  });
  if (exp3mf.bytes > 0 && exp3mf.errors.length === 0) {
    try {
      const threeMfBuf = await fs2.readFile(tmp3mf);
      const extracted = await extractPartsFrom3mf(threeMfBuf, prepDir);
      await fs2.unlink(tmp3mf).catch(() => {
      });
      if (extracted.length > 0) {
        return {
          ok: true,
          filePath: absInput,
          prepDir,
          parts: extracted.map((p) => ({
            id: p.id,
            name: p.name,
            facets: p.facets,
            defaultColor: p.defaultColor,
            stlPath: p.stlPath,
            stlBase64: p.stlBuffer.toString("base64")
          })),
          scaleFigureStlBase64,
          scaleFigureName: figPath ? path2.basename(figPath) : void 0
        };
      }
    } catch {
    }
  }
  const tmpStl = path2.join(prepDir, "part_0.stl");
  const expStl = await exportModelFile({
    filePath: absInput,
    outputPath: tmpStl,
    format: "stl",
    workspaceDir: path2.dirname(absInput),
    overrides: opts.overrides
  });
  if (expStl.bytes === 0 || expStl.errors.length > 0) {
    throw new Error(
      expStl.errors.length > 0 ? expStl.errors.join("\n") : "OpenSCAD produced empty geometry for Studio Render."
    );
  }
  const rawStl = await fs2.readFile(tmpStl);
  return {
    ok: true,
    filePath: absInput,
    prepDir,
    parts: [
      {
        id: "part_0",
        name: path2.basename(absInput, path2.extname(absInput)),
        facets: expStl.stats?.facets ?? 0,
        defaultColor: "#c8a86b",
        stlPath: tmpStl,
        stlBase64: rawStl.toString("base64")
      }
    ],
    scaleFigureStlBase64,
    scaleFigureName: figPath ? path2.basename(figPath) : void 0
  };
}
async function renderStudioScene(opts) {
  const blenderBin = await findBlenderExecutable();
  const studioDir = path2.join(opts.dataDir, "studio_renders");
  await fs2.mkdir(studioDir, { recursive: true });
  const hash = crypto.createHash("sha1").update(`${opts.filePath ?? "parts"}|${Date.now()}|${Math.random()}`).digest("hex").slice(0, 12);
  let partsToRender = opts.parts?.filter((p) => p.visible !== false && p.stlPath);
  let cleanupPrepDir;
  if (!partsToRender || partsToRender.length === 0) {
    if (!opts.filePath) {
      throw new Error("No input file or parts provided for Studio Render.");
    }
    const prep = await prepareStudioModel({
      filePath: opts.filePath,
      workspaceDir: opts.workspaceDir,
      dataDir: opts.dataDir,
      overrides: opts.overrides,
      scaleFigurePath: opts.scaleFigurePath
    });
    cleanupPrepDir = prep.prepDir;
    partsToRender = prep.parts.map((p, idx) => ({
      id: p.id,
      name: p.name,
      stlPath: p.stlPath,
      color: idx === 0 && opts.modelColor ? opts.modelColor : p.defaultColor,
      finish: opts.modelFinish ?? "matte",
      layerLines: opts.layerLines !== false,
      visible: true
    }));
  }
  const scriptPath = path2.join(PLUGIN_ROOT_DIR, "server", "scripts", "studio_render.py");
  if (!await fileExists(scriptPath)) {
    throw new Error(`Bundled studio_render.py missing at ${scriptPath}`);
  }
  const bundledFig = path2.join(PLUGIN_ROOT_DIR, "assets", "scale_figure_32mm.stl");
  const figPath = opts.scaleFigurePath && opts.scaleFigurePath.trim() && await fileExists(opts.scaleFigurePath.trim()) ? opts.scaleFigurePath.trim() : await fileExists(bundledFig) ? bundledFig : void 0;
  const outPng = opts.outputPath ? path2.resolve(opts.workspaceDir, opts.outputPath) : path2.join(studioDir, `studio_${hash}.png`);
  await fs2.mkdir(path2.dirname(outPng), { recursive: true });
  const cfgPath = path2.join(studioDir, `cfg_${hash}.json`);
  const cfgPayload = {
    parts: partsToRender,
    outPath: outPng,
    modelColor: opts.modelColor ?? "#c8a86b",
    modelFinish: opts.modelFinish ?? "matte",
    layerLines: opts.layerLines !== false,
    tabletop: opts.tabletop ?? "oak",
    includeScaleFigure: opts.includeScaleFigure !== false,
    scaleFigurePath: figPath,
    scaleFigureSide: opts.scaleFigureSide ?? "right",
    scaleFigureColor: opts.scaleFigureColor ?? "#7a828e",
    cameraAngle: opts.cameraAngle ?? "hero",
    ...opts.cameraDir ? { cameraDir: opts.cameraDir } : {},
    ...opts.cameraPos ? { cameraPos: opts.cameraPos } : {},
    ...opts.cameraTarget ? { cameraTarget: opts.cameraTarget } : {},
    aspectRatio: opts.aspectRatio ?? "4:3",
    quality: opts.quality ?? "fast"
  };
  await fs2.writeFile(cfgPath, JSON.stringify(cfgPayload), "utf-8");
  const t0 = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(
      blenderBin,
      ["--background", "--python", scriptPath, "--", cfgPath],
      {
        timeout: 18e4,
        maxBuffer: 16 * 1024 * 1024
      }
    );
    const combined = `${stdout ?? ""}
${stderr ?? ""}`;
    let parsedMeta = {};
    for (const line of combined.split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith("{") && t.endsWith("}")) {
        try {
          parsedMeta = JSON.parse(t);
        } catch {
        }
      }
    }
    if (!await fileExists(outPng)) {
      throw new Error(`Blender exited without creating ${outPng}.
${combined.slice(-800)}`);
    }
    const raw = await fs2.readFile(outPng);
    return {
      ok: true,
      outputPath: outPng,
      dataUrl: `data:image/png;base64,${raw.toString("base64")}`,
      renderTimeMs: parsedMeta.renderTimeMs ?? Date.now() - t0,
      device: parsedMeta.device ?? "GPU",
      samples: parsedMeta.samples ?? (cfgPayload.quality === "high" ? 112 : 36),
      blenderPath: blenderBin
    };
  } finally {
    await fs2.unlink(cfgPath).catch(() => {
    });
    if (cleanupPrepDir) {
      await fs2.rm(cleanupPrepDir, { recursive: true, force: true }).catch(() => {
      });
    }
  }
}

// src/slicer_check.ts
import { spawn } from "node:child_process";
import fs3 from "node:fs/promises";
import path3 from "node:path";
var activeRuns = /* @__PURE__ */ new Map();
async function pathExists(p) {
  try {
    await fs3.access(p);
    return true;
  } catch {
    return false;
  }
}
async function resolveExecutable(candidates) {
  for (const c of candidates) {
    if (!c) continue;
    if (await pathExists(c)) return c;
  }
  return null;
}
function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}
function parseTimeStringToSeconds(text) {
  let total = 0;
  let matched = false;
  const d = text.match(/(\d+)\s*d/i);
  const h = text.match(/(\d+)\s*h/i);
  const m = text.match(/(\d+)\s*m(?!m)/i);
  const s = text.match(/(\d+)\s*s/i);
  if (d) {
    total += Number(d[1]) * 86400;
    matched = true;
  }
  if (h) {
    total += Number(h[1]) * 3600;
    matched = true;
  }
  if (m) {
    total += Number(m[1]) * 60;
    matched = true;
  }
  if (s) {
    total += Number(s[1]);
    matched = true;
  }
  return matched ? total : void 0;
}
function filamentDensityForType(filamentType) {
  const ft = (filamentType || "PLA").toUpperCase();
  if (ft.includes("PETG")) return 1.27;
  if (ft.includes("ABS") || ft.includes("ASA")) return 1.05;
  if (ft.includes("TPU") || ft.includes("TPE")) return 1.21;
  if (ft.includes("PA") || ft.includes("NYLON")) return 1.14;
  return 1.24;
}
async function detectLocalBambuPrinterName() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const confPath = path3.join(appData, "BambuStudio", "BambuStudio.conf");
  try {
    const raw = await fs3.readFile(confPath, "utf-8");
    const parsed = JSON.parse(raw);
    return typeof parsed?.presets?.machine === "string" ? parsed.presets.machine : null;
  } catch {
    return null;
  }
}
async function resolveBedSpec(opts) {
  let rawProfile = (opts.printerProfile ?? "auto").trim();
  if (!rawProfile || rawProfile.toLowerCase() === "auto") {
    const detected = await detectLocalBambuPrinterName();
    rawProfile = detected || "Bambu Lab A1 Mini";
  }
  const key = rawProfile.toLowerCase();
  let widthMm = 180;
  let depthMm = 180;
  let heightMm = 180;
  if (key.includes("a1 mini") || key.includes("a1m") || key.includes("180")) {
    widthMm = 180;
    depthMm = 180;
    heightMm = 180;
  } else if (key.includes("h2d") || key.includes("h2s") || key.includes("h2c")) {
    widthMm = 350;
    depthMm = 320;
    heightMm = 325;
  } else if (key.includes("xl-5t") || key.includes("xl-2t") || key.includes("prusa xl")) {
    widthMm = 360;
    depthMm = 360;
    heightMm = 360;
  } else if (key.includes("mk4") || key.includes("mk3")) {
    widthMm = 250;
    depthMm = 210;
    heightMm = 220;
  } else if (key.includes("coreone") || key.includes("core one")) {
    widthMm = 250;
    depthMm = 220;
    heightMm = 270;
  } else if (key.includes("x1") || key.includes("p1") || key.includes("p2") || key.includes("a1") || key.includes("256")) {
    widthMm = 256;
    depthMm = 256;
    heightMm = 256;
  }
  const nozzleMm = Number.parseFloat(opts.nozzleDiameter || "0.4") || 0.4;
  const filamentType = (opts.filamentType || "PLA").trim() || "PLA";
  const layerHeightMm = typeof opts.layerHeightMm === "number" && Number.isFinite(opts.layerHeightMm) && opts.layerHeightMm > 0 ? opts.layerHeightMm : Math.max(0.08, Math.min(0.32, Number((nozzleMm * 0.5).toFixed(2))));
  return {
    profileName: rawProfile,
    widthMm,
    depthMm,
    heightMm,
    nozzleMm,
    filamentType,
    layerHeightMm
  };
}
function spawnWithTimeout(exe, args, timeoutMs) {
  return new Promise((resolve4) => {
    const child = spawn(exe, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 2e5) stdout += chunk.toString("utf-8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2e5) stderr += chunk.toString("utf-8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore"
        });
        killer.unref();
      } else {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }
    }, timeoutMs);
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve4({ exitCode: code, stdout, stderr, timedOut });
    };
    child.on("error", (err) => {
      stderr += `
Spawn error: ${err.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}
var cachedSlicers = null;
async function discoverSlicers(force = false) {
  if (!force && cachedSlicers && Date.now() - cachedSlicers.at < 3e4) {
    return cachedSlicers.list;
  }
  const pf = process.env["ProgramFiles"] || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localApp = process.env["LOCALAPPDATA"] || "";
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const bambuExe = await resolveExecutable(
    isWin ? [
      path3.join(pf, "Bambu Studio", "bambu-studio.exe"),
      path3.join(localApp, "Programs", "Bambu Studio", "bambu-studio.exe"),
      path3.join(pf86, "Bambu Studio", "bambu-studio.exe")
    ] : isMac ? ["/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"] : ["/usr/bin/bambu-studio", "/usr/local/bin/bambu-studio"]
  );
  const orcaExe = await resolveExecutable(
    isWin ? [
      path3.join(pf, "OrcaSlicer", "orca-slicer.exe"),
      path3.join(localApp, "Programs", "OrcaSlicer", "orca-slicer.exe"),
      path3.join(pf86, "OrcaSlicer", "orca-slicer.exe")
    ] : isMac ? ["/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer"] : ["/usr/bin/orca-slicer", "/usr/local/bin/orca-slicer"]
  );
  const prusaExe = await resolveExecutable(
    isWin ? [
      path3.join(pf, "Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe"),
      path3.join(pf, "Prusa3D", "PrusaSlicer", "prusa-slicer.exe"),
      path3.join(pf86, "Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe")
    ] : isMac ? ["/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer"] : ["/usr/bin/prusa-slicer", "/usr/local/bin/prusa-slicer"]
  );
  let prusaVersion = null;
  if (prusaExe) {
    const res = await spawnWithTimeout(prusaExe, ["--help"], 6e3);
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0] || "";
    const m = firstLine.match(/PrusaSlicer-([\d.]+[^\s]*)/i);
    if (m) prusaVersion = m[1];
  }
  const list = [
    {
      id: "bambu",
      name: "Bambu Studio",
      exe: bambuExe,
      version: bambuExe ? "installed" : null,
      installed: Boolean(bambuExe),
      cliCapable: Boolean(bambuExe)
    },
    {
      id: "orca",
      name: "OrcaSlicer",
      exe: orcaExe,
      version: orcaExe ? "installed" : null,
      installed: Boolean(orcaExe),
      cliCapable: Boolean(orcaExe)
    },
    {
      id: "prusa",
      name: "PrusaSlicer",
      exe: prusaExe,
      version: prusaVersion ?? (prusaExe ? "installed" : null),
      installed: Boolean(prusaExe),
      cliCapable: Boolean(prusaExe)
    }
  ];
  cachedSlicers = { at: Date.now(), list };
  return list;
}
function parseGcodeStats(gcodeText, defaultLayerHeight) {
  const stats = { layerHeightMm: defaultLayerHeight };
  const sample = gcodeText.length <= 28e3 ? gcodeText : `${gcodeText.slice(0, 1e4)}
${gcodeText.slice(-18e3)}`;
  const timeMatch = sample.match(/;\s*estimated printing time(?:\s*\(normal mode\))?\s*[=:]\s*([^\r\n]+)/i);
  if (timeMatch) {
    stats.estimatedTimeText = timeMatch[1].trim();
    stats.estimatedTimeSec = parseTimeStringToSeconds(stats.estimatedTimeText);
  }
  const layersMatch = sample.match(/;\s*total layer(?:s| number)\s*[=:]\s*(\d+)/i);
  if (layersMatch) {
    stats.layerCount = Number.parseInt(layersMatch[1], 10);
  }
  const gramsMatch = sample.match(/;\s*total filament (?:used|weight)\s*\[g\]\s*[=:]\s*([\d.]+)/i) || sample.match(/;\s*filament used\s*\[g\]\s*[=:]\s*([\d.]+)/i);
  if (gramsMatch) {
    const g = Number.parseFloat(gramsMatch[1]);
    if (Number.isFinite(g) && g > 0) stats.filamentGrams = Number(g.toFixed(2));
  }
  const mmMatch = sample.match(/;\s*total filament length\s*\[mm\]\s*[=:]\s*([\d.]+)/i) || sample.match(/;\s*filament used\s*\[mm\]\s*[=:]\s*([\d.]+)/i);
  if (mmMatch) {
    const mm = Number.parseFloat(mmMatch[1]);
    if (Number.isFinite(mm) && mm > 0) stats.filamentMeters = Number((mm / 1e3).toFixed(2));
  }
  const cm3Match = sample.match(/;\s*filament used\s*\[cm3\]\s*[=:]\s*([\d.]+)/i);
  if (cm3Match) {
    const cm3 = Number.parseFloat(cm3Match[1]);
    if (Number.isFinite(cm3) && cm3 > 0) stats.filamentCm3 = Number(cm3.toFixed(2));
  }
  const lhMatch = sample.match(/;\s*layer_height\s*[=:]\s*([\d.]+)/i);
  if (lhMatch) {
    const lh = Number.parseFloat(lhMatch[1]);
    if (Number.isFinite(lh) && lh > 0) stats.layerHeightMm = lh;
  }
  return stats;
}
async function findRecentCrashDump(logDir, sinceMs) {
  try {
    const entries = await fs3.readdir(logDir);
    let newest = null;
    for (const f of entries) {
      if (!f.toLowerCase().endsWith(".dmp")) continue;
      const full = path3.join(logDir, f);
      const st = await fs3.stat(full).catch(() => null);
      if (st && st.mtimeMs >= sinceMs - 2e3) {
        if (!newest || st.mtimeMs > newest.mtime) newest = { file: full, mtime: st.mtimeMs };
      }
    }
    return newest?.file;
  } catch {
    return void 0;
  }
}
async function writeBambuOrcaConfigFiles(cfgDir, bed) {
  await fs3.mkdir(cfgDir, { recursive: true });
  const machineJson = path3.join(cfgDir, "machine.json");
  const processJson = path3.join(cfgDir, "process.json");
  const filamentJson = path3.join(cfgDir, "filament.json");
  const density = filamentDensityForType(bed.filamentType);
  await fs3.writeFile(
    machineJson,
    JSON.stringify(
      {
        type: "machine",
        name: "DryRun Printer",
        from: "system",
        instantiation: "true",
        printable_area: [
          "0x0",
          `${bed.widthMm}x0`,
          `${bed.widthMm}x${bed.depthMm}`,
          `0x${bed.depthMm}`
        ],
        printable_height: String(bed.heightMm),
        nozzle_diameter: [String(bed.nozzleMm)],
        use_relative_e_distances: "0"
      },
      null,
      2
    ),
    "utf-8"
  );
  await fs3.writeFile(
    processJson,
    JSON.stringify(
      {
        type: "process",
        name: "DryRun Process",
        from: "system",
        instantiation: "true",
        compatible_printers: ["DryRun Printer"],
        layer_height: String(bed.layerHeightMm),
        initial_layer_print_height: String(bed.layerHeightMm)
      },
      null,
      2
    ),
    "utf-8"
  );
  await fs3.writeFile(
    filamentJson,
    JSON.stringify(
      {
        type: "filament",
        name: `DryRun ${bed.filamentType}`,
        from: "system",
        instantiation: "true",
        compatible_printers: ["DryRun Printer"],
        filament_type: [bed.filamentType],
        filament_density: [String(density)],
        filament_diameter: ["1.75"]
      },
      null,
      2
    ),
    "utf-8"
  );
  return { machineJson, processJson, filamentJson };
}
async function runPrusaAdapter(info, stlPath, outDir, bed, timeoutMs) {
  const t0 = Date.now();
  if (!info.exe) {
    return {
      id: "prusa",
      name: info.name,
      exe: null,
      status: "unavailable",
      durationMs: 0,
      exitCode: null,
      findings: [
        {
          slicer: "prusa",
          severity: "info",
          code: "NOT_INSTALLED",
          message: "PrusaSlicer CLI was not found on this machine."
        }
      ]
    };
  }
  await fs3.mkdir(outDir, { recursive: true });
  const findings = [];
  const stats = { layerHeightMm: bed.layerHeightMm };
  const infoRes = await spawnWithTimeout(info.exe, ["--info", stlPath], Math.min(3e4, timeoutMs));
  const infoText = `${infoRes.stdout}
${infoRes.stderr}`;
  const mManifold = infoText.match(/manifold\s*=\s*(yes|no)/i);
  const mOpenEdges = infoText.match(/open_edges\s*=\s*(\d+)/i);
  const mParts = infoText.match(/number_of_parts\s*=\s*(\d+)/i);
  if (mManifold) stats.manifold = mManifold[1].toLowerCase() === "yes";
  if (mOpenEdges) stats.openEdges = Number.parseInt(mOpenEdges[1], 10);
  if (mParts) stats.partsCount = Number.parseInt(mParts[1], 10);
  if (stats.manifold === false || (stats.openEdges ?? 0) > 0) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "OPEN_EDGES",
      message: `Mesh reported non-manifold with ${stats.openEdges ?? 0} open edge(s) (${stats.partsCount ?? 1} part(s)).`,
      hint: "Check for coplanar boolean faces or tiny overlaps in the .scad script; use epsilon=0.02mm overlaps in union()/difference()."
    });
  }
  const gcodePath = path3.join(outDir, "plate_1.gcode");
  const density = filamentDensityForType(bed.filamentType);
  const sliceArgs = [
    "--slice",
    "--bed-shape",
    `0x0,${bed.widthMm}x0,${bed.widthMm}x${bed.depthMm},0x${bed.depthMm}`,
    "--center",
    `${(bed.widthMm / 2).toFixed(2)},${(bed.depthMm / 2).toFixed(2)}`,
    "--layer-height",
    String(bed.layerHeightMm),
    "--nozzle-diameter",
    String(bed.nozzleMm),
    "--filament-density",
    String(density),
    "--output",
    gcodePath,
    stlPath
  ];
  const sliceRes = await spawnWithTimeout(info.exe, sliceArgs, timeoutMs);
  const durationMs = Date.now() - t0;
  const combined = `${sliceRes.stdout}
${sliceRes.stderr}`.trim();
  if (sliceRes.timedOut) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "TIMEOUT",
      message: `PrusaSlicer exceeded the ${Math.round(timeoutMs / 1e3)}s dry-run timeout.`,
      hint: "Reduce mesh triangle count ($fn) or slice a single piece instead of a full plate."
    });
    return {
      id: "prusa",
      name: info.name,
      exe: info.exe,
      status: "timeout",
      durationMs,
      exitCode: sliceRes.exitCode,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500)
    };
  }
  if (/outside of the print volume|exceeds the maximum/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "OUTSIDE_BED",
      message: `Model does not fit inside the ${bed.widthMm}\xD7${bed.depthMm}\xD7${bed.heightMm} mm print volume.`,
      hint: "Compact the plate layout or split the model so its X/Y/Z footprint fits within the selected build volume."
    });
  }
  if (/empty layers/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "EMPTY_LAYER",
      message: "PrusaSlicer detected empty layers (floating geometry or vertical gap).",
      hint: "Ensure all parts are grounded on Z=0 or connected cleanly with solid overlap."
    });
  }
  if (/low bed adhesion/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "LOW_BED_ADHESION",
      message: "PrusaSlicer flagged low bed adhesion / stability risk.",
      hint: "Widen the Z=0 base footprint, add a flange, or enable a brim in the slicer."
    });
  }
  if (/consider enabling supports|floating bridge|unsupported/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "SUPPORTS_RECOMMENDED",
      message: "PrusaSlicer recommended supports for overhanging or low-stability regions.",
      hint: "Add 45\xB0 self-supporting chamfers/corbels under overhangs or lower bridge spans."
    });
  }
  if (/auto-?repaired/i.test(combined)) {
    findings.push({
      slicer: "prusa",
      severity: "warn",
      code: "AUTO_REPAIRED",
      message: "PrusaSlicer had to auto-repair mesh errors before slicing.",
      hint: "Inspect boolean intersections and polyhedron winding order in the .scad file."
    });
  }
  const hasGcode = await pathExists(gcodePath);
  if (hasGcode) {
    const gcodeText = await fs3.readFile(gcodePath, "utf-8");
    const parsed = parseGcodeStats(gcodeText, bed.layerHeightMm);
    Object.assign(stats, parsed);
    if (!stats.filamentGrams && stats.filamentCm3) {
      stats.filamentGrams = Number((stats.filamentCm3 * density).toFixed(2));
    }
  } else if (!findings.some((f) => f.severity === "error")) {
    findings.push({
      slicer: "prusa",
      severity: "error",
      code: "SLICE_ERROR",
      message: `PrusaSlicer exited (code ${sliceRes.exitCode}) without producing G-code.`,
      hint: "Check the raw slicer output excerpt for details."
    });
  }
  const hasError = findings.some((f) => f.severity === "error") || !hasGcode;
  const hasWarn = findings.some((f) => f.severity === "warn");
  return {
    id: "prusa",
    name: info.name,
    exe: info.exe,
    status: hasError ? "failed" : hasWarn ? "warn" : "passed",
    durationMs,
    exitCode: sliceRes.exitCode,
    findings,
    stats,
    rawExcerpt: combined.slice(-1500) || void 0
  };
}
async function runBambuOrOrcaAdapter(info, stlPath, outDir, cfgFiles, bed, timeoutMs) {
  const t0 = Date.now();
  if (!info.exe) {
    return {
      id: info.id,
      name: info.name,
      exe: null,
      status: "unavailable",
      durationMs: 0,
      exitCode: null,
      findings: [
        {
          slicer: info.id,
          severity: "info",
          code: "NOT_INSTALLED",
          message: `${info.name} CLI was not found on this machine.`
        }
      ]
    };
  }
  await fs3.mkdir(outDir, { recursive: true });
  const findings = [];
  const stats = { layerHeightMm: bed.layerHeightMm };
  const args = [
    "--debug",
    "2",
    "--load-settings",
    `${cfgFiles.machineJson};${cfgFiles.processJson}`,
    "--load-filaments",
    cfgFiles.filamentJson,
    "--arrange",
    "1",
    "--slice",
    "0",
    "--outputdir",
    outDir,
    stlPath
  ];
  const res = await spawnWithTimeout(info.exe, args, timeoutMs);
  const durationMs = Date.now() - t0;
  const signedExit = res.exitCode !== null ? res.exitCode | 0 : null;
  const combined = `${res.stdout}
${res.stderr}`.trim();
  if (res.timedOut) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "TIMEOUT",
      message: `${info.name} exceeded the ${Math.round(timeoutMs / 1e3)}s dry-run timeout.`,
      hint: "Reduce mesh complexity or slice a single component."
    });
    return {
      id: info.id,
      name: info.name,
      exe: info.exe,
      status: "timeout",
      durationMs,
      exitCode: signedExit,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500) || void 0
    };
  }
  const appData = process.env.APPDATA || "";
  const logDir = info.id === "bambu" ? path3.join(appData, "BambuStudio", "log") : path3.join(appData, "OrcaSlicer", "log");
  const crashDumpPath = await findRecentCrashDump(logDir, t0);
  const resultJsonPath = path3.join(outDir, "result.json");
  let resultJson = null;
  if (await pathExists(resultJsonPath)) {
    try {
      resultJson = JSON.parse(await fs3.readFile(resultJsonPath, "utf-8"));
    } catch {
      resultJson = null;
    }
  }
  const gcodePath = path3.join(outDir, "plate_1.gcode");
  const hasGcode = await pathExists(gcodePath);
  if (hasGcode) {
    const gcodeText = await fs3.readFile(gcodePath, "utf-8");
    Object.assign(stats, parseGcodeStats(gcodeText, bed.layerHeightMm));
  }
  if (resultJson) {
    const plate = resultJson.sliced_plates?.[0];
    if (plate) {
      if (typeof plate.total_predication === "number" && plate.total_predication > 0) {
        stats.estimatedTimeSec = Math.round(plate.total_predication);
        stats.estimatedTimeText = formatDuration(stats.estimatedTimeSec);
      }
      if (Array.isArray(plate.filaments)) {
        const totalG = plate.filaments.reduce(
          (acc, f) => acc + (typeof f.total_used_g === "number" ? f.total_used_g : 0),
          0
        );
        if (totalG > 0) stats.filamentGrams = Number(totalG.toFixed(2));
      }
      if (plate.feature_type_times) {
        const ovh = plate.feature_type_times["Overhang wall"];
        const brg = plate.feature_type_times["Bridge"];
        if (typeof ovh === "number" && ovh > 0) stats.overhangTimeSec = Number(ovh.toFixed(1));
        if (typeof brg === "number" && brg > 0) stats.bridgeTimeSec = Number(brg.toFixed(1));
      }
      if (plate.warning_message && plate.warning_message.trim()) {
        findings.push({
          slicer: info.id,
          severity: "warn",
          code: "SLICER_WARNING",
          message: plate.warning_message.trim(),
          hint: "Review the flagged region in the model geometry."
        });
      }
    }
    if (typeof resultJson.return_code === "number" && resultJson.return_code !== 0) {
      const errStr = resultJson.error_string || `Return code ${resultJson.return_code}`;
      const isOutside = /outside|out of|too large|exceed/i.test(errStr);
      findings.push({
        slicer: info.id,
        severity: "error",
        code: isOutside ? "OUTSIDE_BED" : "SLICE_ERROR",
        message: errStr,
        hint: isOutside ? `Reduce model dimensions to fit within ${bed.widthMm}\xD7${bed.depthMm}\xD7${bed.heightMm} mm.` : "Inspect the model geometry or slicer error details."
      });
    }
  }
  if (/floating|empty layer/i.test(combined)) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "FLOATING_REGION",
      message: `${info.name} detected floating regions or empty layers.`,
      hint: "Ground all disconnected parts to Z=0 or add structural supports/corbels."
    });
  }
  if (/outside|out of printable|too big/i.test(combined) && !findings.some((f) => f.code === "OUTSIDE_BED")) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "OUTSIDE_BED",
      message: `${info.name} reported geometry outside the ${bed.widthMm}\xD7${bed.depthMm}\xD7${bed.heightMm} mm build volume.`,
      hint: "Compact layout or split into smaller print plates."
    });
  }
  const isCrashCode = signedExit !== null && (signedExit === -1073741819 || res.exitCode === 3221225477 || Boolean(crashDumpPath));
  if (isCrashCode && !hasGcode) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "CLI_CRASHED",
      message: `${info.name} CLI crashed during headless slicing (exit ${res.exitCode}).`,
      hint: crashDumpPath ? `Crash dump written to ${crashDumpPath}. Try checking with PrusaSlicer or OrcaSlicer.` : "Check slicer application logs for crash details."
    });
    return {
      id: info.id,
      name: info.name,
      exe: info.exe,
      status: "crashed",
      durationMs,
      exitCode: signedExit,
      findings,
      stats,
      rawExcerpt: combined.slice(-1500) || void 0,
      crashDumpPath
    };
  }
  if (!hasGcode && !findings.some((f) => f.severity === "error")) {
    findings.push({
      slicer: info.id,
      severity: "error",
      code: "SLICE_ERROR",
      message: `${info.name} exited with code ${signedExit} without producing G-code.`,
      hint: combined ? combined.slice(0, 300) : "Check slicer logs for details."
    });
  }
  const hasError = findings.some((f) => f.severity === "error") || !hasGcode;
  const hasWarn = findings.some((f) => f.severity === "warn");
  return {
    id: info.id,
    name: info.name,
    exe: info.exe,
    status: hasError ? "failed" : hasWarn ? "warn" : "passed",
    durationMs,
    exitCode: signedExit,
    findings,
    stats,
    rawExcerpt: combined.slice(-1500) || void 0,
    crashDumpPath
  };
}
function buildMarkdownReport(report) {
  const icon = report.overallStatus === "passed" ? "\u2705" : report.overallStatus === "warn" ? "\u26A0\uFE0F" : "\u274C";
  const ovKeys = Object.keys(report.overrides);
  const ovSummary = ovKeys.length ? ovKeys.map((k) => `${k}=${JSON.stringify(report.overrides[k])}`).join(", ") : "defaults";
  const lines = [];
  lines.push(`# Slice Check Report \u2014 ${report.modelName}`);
  lines.push("");
  lines.push(`- **Timestamp:** ${report.createdAt}`);
  lines.push(`- **Source File:** \`${report.filePath}\``);
  lines.push(`- **Overrides:** \`${ovSummary}\``);
  lines.push(
    `- **Target Printer / Bed:** ${report.bed.profileName} (${report.bed.widthMm} \xD7 ${report.bed.depthMm} \xD7 ${report.bed.heightMm} mm, ${report.bed.nozzleMm} mm nozzle, ${report.bed.layerHeightMm} mm layer, ${report.bed.filamentType})`
  );
  lines.push(
    `- **Overall Verdict:** ${icon} **${report.overallStatus.toUpperCase()}** (${report.errorCount} error(s), ${report.warnCount} warning(s))`
  );
  lines.push("");
  if (report.preflight) {
    const pf = report.preflight;
    lines.push("## Geometry Preflight");
    lines.push(
      `- **Bounding Box:** ${pf.sizeMm[0].toFixed(2)} \xD7 ${pf.sizeMm[1].toFixed(2)} \xD7 ${pf.sizeMm[2].toFixed(2)} mm (Z: ${pf.minZ.toFixed(2)} .. ${pf.maxZ.toFixed(2)} mm)`
    );
    lines.push(
      `- **Mesh:** ${pf.triangles.toLocaleString()} triangles | Volume: ${pf.volumeCm3.toFixed(2)} cm\xB3 | Manifold: ${pf.manifold ? "Yes" : "No"}`
    );
    if (pf.findings.length === 0) {
      lines.push("- \u2705 Preflight checks passed (fits bed, grounded on Z=0, watertight manifold).");
    } else {
      for (const f of pf.findings) {
        lines.push(`- **${f.severity.toUpperCase()} \`${f.code}\`**: ${f.message}`);
        if (f.hint) lines.push(`  - *Hint:* ${f.hint}`);
      }
    }
    lines.push("");
  }
  lines.push("## Slicer Results");
  for (const s of report.slicers) {
    const sIcon = s.status === "passed" ? "\u2705" : s.status === "warn" ? "\u26A0\uFE0F" : s.status === "unavailable" ? "\u2796" : "\u274C";
    const statsParts = [];
    if (s.stats?.estimatedTimeText) statsParts.push(`Est. time: ${s.stats.estimatedTimeText}`);
    if (s.stats?.filamentGrams) statsParts.push(`Filament: ${s.stats.filamentGrams} g`);
    else if (s.stats?.filamentMeters) statsParts.push(`Filament: ${s.stats.filamentMeters} m`);
    if (s.stats?.layerCount) statsParts.push(`Layers: ${s.stats.layerCount}`);
    if (typeof s.stats?.openEdges === "number") statsParts.push(`Open edges: ${s.stats.openEdges}`);
    if (typeof s.stats?.overhangTimeSec === "number" && s.stats.overhangTimeSec > 0) {
      statsParts.push(`Overhang wall time: ${s.stats.overhangTimeSec}s`);
    }
    lines.push(
      `### ${sIcon} ${s.name} \u2014 \`${s.status}\` (${(s.durationMs / 1e3).toFixed(1)}s${s.exitCode !== null ? `, exit ${s.exitCode}` : ""})`
    );
    if (statsParts.length > 0) {
      lines.push(`- **Stats:** ${statsParts.join(" | ")}`);
    }
    if (s.findings.length === 0) {
      lines.push("- Sliced cleanly with 0 errors and 0 warnings.");
    } else {
      for (const f of s.findings) {
        lines.push(`- **${f.severity.toUpperCase()} \`${f.code}\`**: ${f.message}`);
        if (f.hint) lines.push(`  - *Hint:* ${f.hint}`);
      }
    }
    if (s.crashDumpPath) {
      lines.push(`- **Crash dump:** \`${s.crashDumpPath}\``);
    }
    lines.push("");
  }
  const allFindings = [
    ...report.preflight?.findings ?? [],
    ...report.slicers.flatMap((s) => s.findings)
  ].filter((f) => f.severity === "error" || f.severity === "warn");
  if (allFindings.length > 0) {
    lines.push("## Suggested Fixes (Agent Checklist)");
    const seen = /* @__PURE__ */ new Set();
    let idx = 1;
    for (const f of allFindings) {
      const key = `${f.code}:${f.hint || f.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${idx}. **[${f.severity.toUpperCase()} ${f.code}]** ${f.hint || f.message}`);
      idx++;
    }
    lines.push("");
  }
  return lines.join("\n");
}
async function executeSlicerCheckRun(report, opts, installedList) {
  const tmpDir = path3.join(opts.dataDir, "slicer_check_tmp", report.runId);
  const reportsDir = report.reportDir;
  await fs3.mkdir(tmpDir, { recursive: true });
  await fs3.mkdir(reportsDir, { recursive: true });
  try {
    report.stage = "Compiling & exporting STL for slicer dry-run\u2026";
    const stlPath = path3.join(tmpDir, `${report.modelName.replace(/[^a-zA-Z0-9_-]+/g, "_")}.stl`);
    const exp = await exportModelFile({
      filePath: opts.filePath,
      outputPath: stlPath,
      format: "stl",
      workspaceDir: path3.dirname(opts.filePath),
      overrides: opts.overrides ?? {}
    });
    if (exp.bytes === 0 || exp.errors.length > 0) {
      const errMsg = exp.errors.join("; ") || "OpenSCAD produced empty geometry.";
      report.preflight = {
        sizeMm: [0, 0, 0],
        minZ: 0,
        maxZ: 0,
        triangles: 0,
        volumeCm3: 0,
        manifold: false,
        findings: [
          {
            slicer: "preflight",
            severity: "error",
            code: "OPENSCAD_COMPILE_ERROR",
            message: errMsg,
            hint: "Fix the OpenSCAD compile error before slicing."
          }
        ]
      };
      for (const s of report.slicers) {
        s.status = "failed";
        s.findings.push({
          slicer: s.id,
          severity: "error",
          code: "EXPORT_FAILED",
          message: "Skipped because OpenSCAD STL export failed."
        });
      }
      finalizeReportMetrics(report);
      await persistReportFiles(report);
      return;
    }
    const pfFindings = [];
    const st = exp.stats;
    const sizeMm = st?.bbox?.size ?? [0, 0, 0];
    const minZ = st?.bbox?.min?.[2] ?? 0;
    const maxZ = st?.bbox?.max?.[2] ?? sizeMm[2];
    const triangles = st?.facets ?? 0;
    const volumeCm3 = st?.volumeCm3 ?? 0;
    const manifold = st?.manifold ?? true;
    const fitsXY = sizeMm[0] <= report.bed.widthMm + 0.05 && sizeMm[1] <= report.bed.depthMm + 0.05 || sizeMm[1] <= report.bed.widthMm + 0.05 && sizeMm[0] <= report.bed.depthMm + 0.05;
    if (!fitsXY) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "OUTSIDE_BED",
        message: `Footprint ${sizeMm[0].toFixed(1)} \xD7 ${sizeMm[1].toFixed(1)} mm exceeds ${report.bed.profileName} bed (${report.bed.widthMm} \xD7 ${report.bed.depthMm} mm).`,
        hint: "Compact layout spacing, rotate, or split pieces onto multiple plates."
      });
    }
    if (sizeMm[2] > report.bed.heightMm + 0.05) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "EXCEEDS_HEIGHT",
        message: `Model height ${sizeMm[2].toFixed(1)} mm exceeds max Z height (${report.bed.heightMm} mm).`,
        hint: "Lower Z height or split vertically into keyed sections."
      });
    }
    if (minZ > 0.25) {
      pfFindings.push({
        slicer: "preflight",
        severity: "warn",
        code: "FLOATING_MODEL",
        message: `Lowest vertex is at Z = ${minZ.toFixed(2)} mm (above Z=0 build plate).`,
        hint: "Translate the model down so its base rests flat on Z=0."
      });
    } else if (minZ < -0.25) {
      pfFindings.push({
        slicer: "preflight",
        severity: "warn",
        code: "BELOW_BED",
        message: `Lowest vertex dips below Z=0 (min Z = ${minZ.toFixed(2)} mm).`,
        hint: "Check tilted primitives or base transforms so geometry starts cleanly at Z=0."
      });
    }
    if (!manifold) {
      pfFindings.push({
        slicer: "preflight",
        severity: "error",
        code: "NON_MANIFOLD",
        message: "OpenSCAD reported non-manifold geometry.",
        hint: "Ensure all polyhedra have outward winding and booleans have non-zero overlap."
      });
    }
    report.preflight = {
      sizeMm,
      minZ,
      maxZ,
      triangles,
      volumeCm3,
      manifold,
      findings: pfFindings
    };
    const cfgFiles = await writeBambuOrcaConfigFiles(path3.join(tmpDir, "cfg"), report.bed);
    const timeoutMs = Math.max(15, Math.min(600, opts.timeoutSec ?? 120)) * 1e3;
    report.stage = "Running headless slicer dry-runs\u2026";
    await Promise.all(
      report.slicers.map(async (slot, idx) => {
        const info = installedList.find((x) => x.id === slot.id);
        if (!info || !info.installed) {
          report.slicers[idx] = {
            id: slot.id,
            name: slot.name,
            exe: null,
            status: "unavailable",
            durationMs: 0,
            exitCode: null,
            findings: [
              {
                slicer: slot.id,
                severity: "info",
                code: "NOT_INSTALLED",
                message: `${slot.name} is not installed on this machine.`
              }
            ]
          };
          return;
        }
        report.slicers[idx].status = "running";
        const outDir = path3.join(tmpDir, `out_${slot.id}`);
        const result = slot.id === "prusa" ? await runPrusaAdapter(info, stlPath, outDir, report.bed, timeoutMs) : await runBambuOrOrcaAdapter(info, stlPath, outDir, cfgFiles, report.bed, timeoutMs);
        report.slicers[idx] = result;
      })
    );
    finalizeReportMetrics(report);
    await persistReportFiles(report);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    report.stage = `Failed: ${msg}`;
    report.overallStatus = "failed";
    report.status = "done";
    report.errorCount += 1;
    report.summaryText = `Slice check failed: ${msg}`;
  } finally {
    await fs3.rm(tmpDir, { recursive: true, force: true }).catch(() => {
    });
  }
}
function finalizeReportMetrics(report) {
  const allFindings = [
    ...report.preflight?.findings ?? [],
    ...report.slicers.flatMap((s) => s.findings)
  ];
  const errorCount = allFindings.filter((f) => f.severity === "error").length;
  const warnCount = allFindings.filter((f) => f.severity === "warn").length;
  const anyHardFail = errorCount > 0 || report.slicers.some(
    (s) => s.status === "failed" || s.status === "crashed" || s.status === "timeout"
  );
  report.errorCount = errorCount;
  report.warnCount = warnCount;
  report.overallStatus = anyHardFail ? "failed" : warnCount > 0 ? "warn" : "passed";
  report.status = "done";
  report.stage = "Completed";
  const slicerSummaries = report.slicers.map((s) => {
    const time = s.stats?.estimatedTimeText ? ` (${s.stats.estimatedTimeText})` : "";
    const grams = s.stats?.filamentGrams ? `, ${s.stats.filamentGrams}g` : "";
    return `${s.name}: ${s.status}${time}${grams}`;
  }).join(" | ");
  report.summaryText = `Slice Check ${report.overallStatus.toUpperCase()} (${errorCount} error(s), ${warnCount} warning(s)) \u2014 ${slicerSummaries}`;
}
async function persistReportFiles(report) {
  const safeName = report.modelName.replace(/[^a-zA-Z0-9_-]+/g, "_");
  const stamp = report.createdAt.replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  const mdPath = path3.join(report.reportDir, `${safeName}_${stamp}.md`);
  const jsonPath = path3.join(report.reportDir, `${safeName}_${stamp}.json`);
  const latestMd = path3.join(report.reportDir, "latest.md");
  const latestJson = path3.join(report.reportDir, "latest.json");
  report.reportMdPath = mdPath;
  report.reportJsonPath = jsonPath;
  report.latestMdPath = latestMd;
  report.latestJsonPath = latestJson;
  const md = buildMarkdownReport(report);
  const jsonStr = JSON.stringify(report, null, 2);
  await fs3.writeFile(mdPath, md, "utf-8");
  await fs3.writeFile(jsonPath, jsonStr, "utf-8");
  await fs3.writeFile(latestMd, md, "utf-8");
  await fs3.writeFile(latestJson, jsonStr, "utf-8");
}
async function startSlicerCheckRun(opts) {
  const installedList = await discoverSlicers();
  const requestedIds = opts.slicers && opts.slicers.length > 0 ? opts.slicers : installedList.filter((s) => s.installed).map((s) => s.id);
  const finalIds = requestedIds.length > 0 ? requestedIds : ["bambu", "orca", "prusa"];
  const bed = await resolveBedSpec({
    printerProfile: opts.printerProfile,
    nozzleDiameter: opts.nozzleDiameter,
    filamentType: opts.filamentType,
    layerHeightMm: opts.layerHeightMm
  });
  const runId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const modelName = path3.basename(opts.filePath, path3.extname(opts.filePath));
  const reportDir = path3.join(opts.dataDir, "slicer_reports");
  const report = {
    runId,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    status: "running",
    stage: "Queued\u2026",
    filePath: opts.filePath,
    modelName,
    overrides: opts.overrides ?? {},
    bed,
    preflight: null,
    slicers: finalIds.map((id) => {
      const info = installedList.find((x) => x.id === id);
      return {
        id,
        name: info?.name ?? id,
        exe: info?.exe ?? null,
        status: info?.installed ? "queued" : "unavailable",
        durationMs: 0,
        exitCode: null,
        findings: []
      };
    }),
    overallStatus: "running",
    errorCount: 0,
    warnCount: 0,
    reportDir,
    reportMdPath: null,
    reportJsonPath: null,
    latestMdPath: null,
    latestJsonPath: null,
    summaryText: "Running headless slicer dry-run\u2026"
  };
  activeRuns.set(runId, report);
  if (activeRuns.size > 20) {
    const oldestKey = activeRuns.keys().next().value;
    if (oldestKey) activeRuns.delete(oldestKey);
  }
  void executeSlicerCheckRun(report, opts, installedList);
  return report;
}
function getSlicerCheckRun(runId) {
  return activeRuns.get(runId) ?? null;
}
function openFolderInExplorer(folderPath) {
  if (!folderPath) return;
  if (process.platform === "win32") {
    const p = spawn("explorer.exe", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  } else if (process.platform === "darwin") {
    const p = spawn("open", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  } else {
    const p = spawn("xdg-open", [folderPath], { detached: true, stdio: "ignore" });
    p.unref();
  }
}

// src/web_handlers.ts
async function dirExists(p) {
  try {
    return (await fs4.stat(p)).isDirectory();
  } catch {
    return false;
  }
}
async function fileExists2(p) {
  try {
    return (await fs4.stat(p)).isFile();
  } catch {
    return false;
  }
}
function createViewerHandlers(opts) {
  const stateFile = path4.join(opts.dataDir, "state.json");
  const downloadsDir = path4.join(os3.homedir(), "Downloads");
  let latestModel = null;
  const knownWsFiles = /* @__PURE__ */ new Map();
  async function detectNewlyCreatedScadFile(wsDir) {
    const key = path4.resolve(wsDir).toLowerCase();
    let tracker = knownWsFiles.get(key);
    const now = Date.now();
    if (!tracker) {
      const initial = await listScadFiles(wsDir);
      knownWsFiles.set(key, {
        paths: new Set(initial.map((f) => f.fullPath.toLowerCase())),
        initMs: now,
        lastScanMs: now
      });
      return null;
    }
    if (now - tracker.lastScanMs < 1100) return null;
    tracker.lastScanMs = now;
    const current = await listScadFiles(wsDir);
    let newestCreated = null;
    for (const f of current) {
      const norm = f.fullPath.toLowerCase();
      if (!tracker.paths.has(norm)) {
        tracker.paths.add(norm);
        if (f.name !== "scratch_preview.scad" && f.mtimeMs >= tracker.initMs - 2e3) {
          if (!newestCreated || f.mtimeMs > newestCreated.mtimeMs) {
            newestCreated = f;
          }
        }
      }
    }
    return newestCreated;
  }
  function isPathInside(rootDir, targetPath) {
    const rel = path4.relative(path4.resolve(rootDir), path4.resolve(targetPath));
    return rel !== "" && !rel.startsWith("..") && !path4.isAbsolute(rel);
  }
  async function loadState() {
    try {
      return JSON.parse(await fs4.readFile(stateFile, "utf-8"));
    } catch {
      return {};
    }
  }
  async function saveState(patch) {
    try {
      await fs4.mkdir(opts.dataDir, { recursive: true });
      const prev = await loadState();
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await fs4.writeFile(tmp, JSON.stringify({ ...prev, ...patch }, null, 2), "utf-8");
      await fs4.rename(tmp, stateFile);
    } catch {
    }
  }
  async function resolveWorkspaceDir(explicit) {
    if (explicit && await dirExists(explicit)) return path4.resolve(explicit);
    if (opts.defaultWorkspace && await dirExists(opts.defaultWorkspace)) {
      return path4.resolve(opts.defaultWorkspace);
    }
    const st = await loadState();
    if (st.lastWorkspaceDir && await dirExists(st.lastWorkspaceDir)) {
      return st.lastWorkspaceDir;
    }
    const candidates = [
      path4.join(os3.homedir(), "OneDrive", "Documents", "OpenSCAD"),
      path4.join(os3.homedir(), "Documents", "OpenSCAD")
    ];
    for (const c of candidates) {
      if (await dirExists(c)) return c;
    }
    return os3.homedir();
  }
  async function compileAndTrack(args) {
    let wsDir = await resolveWorkspaceDir(args.workspaceDir);
    let targetPath = args.filePath;
    if (targetPath && !path4.isAbsolute(targetPath)) {
      targetPath = path4.resolve(wsDir, targetPath);
    }
    if (targetPath && args.workspaceDir === void 0 && !isPathInside(wsDir, targetPath)) {
      const parent = path4.dirname(targetPath);
      if (await dirExists(parent)) wsDir = parent;
    }
    let availableFiles = await listScadFiles(wsDir);
    if (!targetPath) {
      if (opts.defaultFile && await fileExists2(opts.defaultFile)) {
        targetPath = path4.resolve(opts.defaultFile);
      } else {
        const st = await loadState();
        if (st.lastFilePath && await fileExists2(st.lastFilePath)) {
          targetPath = st.lastFilePath;
        } else if (availableFiles.length > 0) {
          targetPath = availableFiles[0].fullPath;
        }
      }
    }
    if (!targetPath) {
      const folders2 = await listLibraryFolders(wsDir, availableFiles);
      return { model: null, availableFiles, folders: folders2, workspaceDir: wsDir };
    }
    const model = await compileToStl({
      filePath: targetPath,
      workspaceDir: wsDir,
      dataDir: opts.dataDir,
      overrides: args.overrides
    });
    latestModel = model;
    if (!args.skipSaveState) {
      await saveState({
        lastFilePath: model.filePath,
        lastWorkspaceDir: wsDir,
        lastOverrides: args.overrides ?? {}
      });
    }
    if (!availableFiles.some((f) => f.fullPath.toLowerCase() === model.filePath.toLowerCase())) {
      availableFiles = await listScadFiles(wsDir);
    }
    const folders = await listLibraryFolders(wsDir, availableFiles);
    return { model, availableFiles, folders, workspaceDir: wsDir };
  }
  return {
    async getHtml(injectPreload) {
      const raw = await fs4.readFile(opts.previewHtmlPath, "utf-8");
      return injectPreload ? raw.replace("<script>", '<script src="/preload.js"></script><script>') : raw;
    },
    async handleApi(apiName, data) {
      switch (apiName) {
        case "app_get_state": {
          const st = await loadState();
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : void 0;
          const validTabs = [];
          for (const tp of st.openTabs ?? []) {
            if (typeof tp === "string" && await fileExists2(tp)) validTabs.push(tp);
          }
          if (latestModel && (!st.lastFilePath || st.lastFilePath.toLowerCase() === latestModel.filePath.toLowerCase())) {
            const effectiveWs = wsDir ?? latestModel.workspaceDir;
            const availableFiles = await listScadFiles(effectiveWs);
            const folders = await listLibraryFolders(effectiveWs, availableFiles);
            return {
              structuredContent: {
                model: latestModel,
                availableFiles,
                folders,
                workspaceDir: effectiveWs,
                downloadsDir,
                openTabs: validTabs,
                mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
                ...st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {},
                ...st.lastAgentMeta?.cameraPreset ? { cameraPreset: st.lastAgentMeta.cameraPreset } : {}
              }
            };
          }
          const payload = await compileAndTrack({
            workspaceDir: wsDir,
            overrides: st.lastOverrides
          });
          return {
            structuredContent: {
              ...payload,
              downloadsDir,
              openTabs: validTabs,
              mcpUpdateSeq: st.mcpUpdateSeq ?? 0,
              ...st.lastAgentMeta ? { agentMeta: st.lastAgentMeta } : {},
              ...st.lastAgentMeta?.cameraPreset ? { cameraPreset: st.lastAgentMeta.cameraPreset } : {}
            }
          };
        }
        case "app_get_mesh": {
          const modelId = String(data.modelId ?? "");
          const entry = getCachedStl(modelId);
          if (!entry) {
            return { isError: true, structuredContent: { missing: true } };
          }
          const buf = entry.buffer;
          const offset = Number(data.offset ?? 0);
          const maxChunk = 2 * 1024 * 1024;
          const len = Math.min(Number(data.length ?? maxChunk), buf.length - offset);
          const slice = buf.subarray(offset, offset + len);
          return {
            structuredContent: {
              modelId,
              totalBytes: buf.length,
              offset,
              chunkBytes: len,
              hasMore: offset + len < buf.length,
              base64: slice.toString("base64")
            }
          };
        }
        case "app_compile": {
          const payload = await compileAndTrack({
            filePath: typeof data.filePath === "string" ? data.filePath : void 0,
            workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : void 0,
            overrides: data.overrides ?? {}
          });
          return { structuredContent: payload };
        }
        case "app_poll_watch": {
          const filePath = String(data.filePath ?? "");
          const lastMtimeMs = Number(data.lastMtimeMs ?? 0);
          const lastMcpSeq = typeof data.lastMcpSeq === "number" ? data.lastMcpSeq : void 0;
          const watchedIncludes = Array.isArray(data.watchedIncludes) ? data.watchedIncludes.filter((x) => typeof x === "string") : [];
          const lastIncludeMaxMs = Number(data.lastIncludeMaxMs ?? 0);
          const tabs = Array.isArray(data.tabs) ? data.tabs : [];
          const persisted = await loadState();
          const mcpSeq = persisted.mcpUpdateSeq ?? 0;
          if (lastMcpSeq !== void 0 && mcpSeq !== lastMcpSeq && persisted.lastFilePath && await fileExists2(persisted.lastFilePath)) {
            const payload = await compileAndTrack({
              filePath: persisted.lastFilePath,
              workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : persisted.lastWorkspaceDir,
              overrides: persisted.lastOverrides ?? {},
              skipSaveState: true
            });
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                ...persisted.lastAgentMeta ? { agentMeta: persisted.lastAgentMeta } : {},
                ...persisted.lastAgentMeta?.cameraPreset ? { cameraPreset: persisted.lastAgentMeta.cameraPreset } : {},
                ...payload
              }
            };
          }
          const scanWs = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const newlyCreated = await detectNewlyCreatedScadFile(scanWs);
          if (newlyCreated) {
            const payload = await compileAndTrack({
              filePath: newlyCreated.fullPath,
              workspaceDir: scanWs,
              overrides: {}
            });
            const autoMeta = {
              seq: Date.now(),
              timestamp: Date.now(),
              stepSummary: `Opened newly created ${newlyCreated.name}`,
              active: true
            };
            return {
              structuredContent: {
                changed: true,
                mcpSwitched: true,
                mcpUpdateSeq: mcpSeq,
                agentMeta: autoMeta,
                ...payload
              }
            };
          }
          const stalePaths = [];
          for (const t of tabs) {
            if (typeof t.filePath !== "string" || typeof t.lastMtimeMs !== "number") continue;
            if (filePath && t.filePath.toLowerCase() === filePath.toLowerCase()) continue;
            try {
              const stOther = await fs4.stat(t.filePath);
              if (Math.abs(stOther.mtimeMs - t.lastMtimeMs) >= 1) {
                stalePaths.push(t.filePath);
              }
            } catch {
            }
          }
          if (!filePath) {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq }
            };
          }
          try {
            const stFile = await fs4.stat(filePath);
            let curIncMax = 0;
            for (const incPath of watchedIncludes) {
              try {
                const stInc = await fs4.stat(incPath);
                if (stInc.mtimeMs > curIncMax) curIncMax = stInc.mtimeMs;
              } catch {
              }
            }
            const rootChanged = Math.abs(stFile.mtimeMs - lastMtimeMs) >= 1;
            const incChanged = curIncMax > 0 && lastIncludeMaxMs > 0 && Math.abs(curIncMax - lastIncludeMaxMs) >= 1;
            if (!rootChanged && !incChanged) {
              return {
                structuredContent: {
                  changed: false,
                  stalePaths,
                  mcpUpdateSeq: mcpSeq,
                  ...curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {}
                }
              };
            }
            const payload = await compileAndTrack({
              filePath,
              workspaceDir: typeof data.workspaceDir === "string" ? data.workspaceDir : void 0,
              overrides: data.overrides ?? {}
            });
            return {
              structuredContent: {
                changed: true,
                stalePaths,
                mcpUpdateSeq: mcpSeq,
                ...curIncMax > 0 ? { maxIncludeMtimeMs: curIncMax } : {},
                ...payload
              }
            };
          } catch {
            return {
              structuredContent: { changed: false, stalePaths, mcpUpdateSeq: mcpSeq }
            };
          }
        }
        case "app_export": {
          const filePath = String(data.filePath ?? "");
          const format = data.format === "3mf" ? "3mf" : data.format === "asciistl" ? "asciistl" : "stl";
          const ext = format === "3mf" ? "3mf" : "stl";
          const returnBytes = Boolean(data.returnBytes);
          const pickSavePath = Boolean(data.pickSavePath);
          const lazyUnion = typeof data.lazyUnion === "boolean" ? data.lazyUnion : format === "3mf";
          const groupByColorAssembly = typeof data.groupByColorAssembly === "boolean" ? data.groupByColorAssembly : true;
          const slicerTarget = data.slicerTarget === "prusa" ? "prusa" : "bambu";
          const maxExtruders = typeof data.maxExtruders === "number" && Number.isFinite(data.maxExtruders) ? data.maxExtruders : void 0;
          const printerProfile = typeof data.printerProfile === "string" ? data.printerProfile : void 0;
          const nozzleDiameter = typeof data.nozzleDiameter === "string" ? data.nozzleDiameter : void 0;
          const filamentType = typeof data.filamentType === "string" ? data.filamentType : void 0;
          const includeProjectConfig = typeof data.includeProjectConfig === "boolean" ? data.includeProjectConfig : true;
          const rawSuggested = typeof data.suggestedName === "string" && data.suggestedName.trim() ? data.suggestedName.trim().replace(/[<>:"/\\|?*]+/g, "_").replace(/\.(stl|3mf)$/i, "") : path4.basename(filePath, path4.extname(filePath));
          const suggestedFile = `${rawSuggested || "model"}.${ext}`;
          const outputDir = typeof data.outputDir === "string" && data.outputDir.trim() ? data.outputDir.trim() : void 0;
          let targetOut = typeof data.outputPath === "string" && data.outputPath.trim() ? data.outputPath.trim() : void 0;
          if (pickSavePath && !targetOut) {
            const chosen = await pickSaveFileDialog(
              outputDir || downloadsDir,
              suggestedFile,
              ext
            );
            if (!chosen) {
              return { structuredContent: { cancelled: true } };
            }
            targetOut = chosen;
          }
          if (!pickSavePath && !returnBytes && !targetOut) {
            targetOut = path4.join(outputDir || downloadsDir, suggestedFile);
          }
          if (returnBytes && !targetOut) {
            targetOut = path4.join(opts.dataDir, `tmp_export_${Date.now()}.${ext}`);
          }
          const res = await exportModelFile({
            filePath,
            outputPath: targetOut,
            format,
            workspaceDir: path4.dirname(filePath),
            lazyUnion,
            groupByColorAssembly,
            slicerTarget,
            maxExtruders,
            printerProfile,
            nozzleDiameter,
            filamentType,
            includeProjectConfig,
            overrides: data.overrides ?? {}
          });
          if (returnBytes && res.bytes > 0 && res.errors.length === 0) {
            const raw = await fs4.readFile(res.outputPath);
            await fs4.unlink(res.outputPath).catch(() => {
            });
            return {
              structuredContent: {
                ...res,
                base64: raw.toString("base64")
              }
            };
          }
          return {
            isError: res.bytes === 0 || res.errors.length > 0,
            structuredContent: res
          };
        }
        case "app_save_params": {
          const filePath = String(data.filePath ?? "");
          const overrides = data.overrides ?? {};
          const res = await saveParamsToScad(filePath, overrides);
          return { structuredContent: res };
        }
        case "app_get_source": {
          const filePath = String(data.filePath ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const res = await readScadSource(filePath, wsDir);
          return { structuredContent: res };
        }
        case "app_save_source": {
          const filePath = String(data.filePath ?? "");
          const content = String(data.content ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const res = await saveScadSource(filePath, content, wsDir);
          return { isError: !res.ok, structuredContent: res };
        }
        case "app_sync_tabs": {
          const openTabs = Array.isArray(data.openTabs) ? data.openTabs.filter((x) => typeof x === "string") : [];
          const activeFilePath = typeof data.activeFilePath === "string" ? data.activeFilePath : void 0;
          await saveState({
            openTabs,
            ...activeFilePath ? { lastFilePath: activeFilePath } : {}
          });
          return { structuredContent: { ok: true } };
        }
        case "app_import_scad": {
          const mode = data.mode === "folder" ? "folder" : "file";
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const targetFolder = typeof data.targetFolder === "string" && data.targetFolder.trim() ? data.targetFolder.trim() : void 0;
          const res = await importScadFromDialog({
            mode,
            workspaceDir: wsDir,
            targetFolder
          });
          const folders = await listLibraryFolders(wsDir, res.files);
          return { structuredContent: { ...res, folders, workspaceDir: wsDir } };
        }
        case "app_library_action": {
          const action = String(data.action ?? "list");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          if (action === "create_folder") {
            const folderPath = String(data.folderPath ?? "");
            const created = await createLibraryFolder(wsDir, folderPath);
            const files2 = await listScadFiles(wsDir);
            const folders2 = await listLibraryFolders(wsDir, files2);
            return {
              isError: !created.ok,
              structuredContent: {
                ...created,
                files: files2,
                folders: folders2,
                workspaceDir: wsDir
              }
            };
          }
          if (action === "create_file") {
            const fileName = String(data.fileName ?? "untitled.scad");
            const targetFolder = typeof data.targetFolder === "string" ? data.targetFolder : "";
            const initialContent = typeof data.initialContent === "string" ? data.initialContent : void 0;
            const created = await createNewScadFile(wsDir, fileName, targetFolder, initialContent);
            const files2 = await listScadFiles(wsDir);
            const folders2 = await listLibraryFolders(wsDir, files2);
            return {
              isError: !created.ok,
              structuredContent: {
                ...created,
                files: files2,
                folders: folders2,
                workspaceDir: wsDir
              }
            };
          }
          if (action === "move_files") {
            const filePaths = Array.isArray(data.filePaths) ? data.filePaths.filter((x) => typeof x === "string") : [];
            const targetFolder = String(data.targetFolder ?? "");
            const movedRes = await moveScadFiles(wsDir, filePaths, targetFolder);
            const files2 = await listScadFiles(wsDir);
            const folders2 = await listLibraryFolders(wsDir, files2);
            return {
              structuredContent: {
                ...movedRes,
                files: files2,
                folders: folders2,
                workspaceDir: wsDir
              }
            };
          }
          if (action === "delete_files") {
            const filePaths = Array.isArray(data.filePaths) ? data.filePaths.filter((x) => typeof x === "string") : [];
            const delRes = await deleteScadFiles(wsDir, filePaths);
            const files2 = await listScadFiles(wsDir);
            const folders2 = await listLibraryFolders(wsDir, files2);
            return {
              isError: delRes.deleted.length === 0 && delRes.errors.length > 0,
              structuredContent: {
                ...delRes,
                files: files2,
                folders: folders2,
                workspaceDir: wsDir
              }
            };
          }
          if (action === "auto_organize") {
            const orgRes = await autoOrganizeScadWorkspace(wsDir);
            const files2 = await listScadFiles(wsDir);
            const folders2 = await listLibraryFolders(wsDir, files2);
            return {
              structuredContent: {
                ...orgRes,
                files: files2,
                folders: folders2,
                workspaceDir: wsDir
              }
            };
          }
          const files = await listScadFiles(wsDir);
          const folders = await listLibraryFolders(wsDir, files);
          return {
            structuredContent: { files, folders, workspaceDir: wsDir }
          };
        }
        case "app_get_thumbnail": {
          const filePath = String(data.filePath ?? "");
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const force = Boolean(data.force);
          const res = await getOrRenderScadThumbnail({
            filePath,
            workspaceDir: wsDir,
            dataDir: opts.dataDir,
            force
          });
          return { structuredContent: res };
        }
        case "app_open_standalone": {
          const port = 43210;
          const url = `http://127.0.0.1:${port}/`;
          const wsDir = typeof data.workspaceDir === "string" ? data.workspaceDir : void 0;
          const fPath = typeof data.filePath === "string" ? data.filePath : void 0;
          const openTabs = Array.isArray(data.openFiles) ? data.openFiles.filter((x) => typeof x === "string") : void 0;
          if (fPath || wsDir || openTabs) {
            await saveState({
              ...fPath ? { lastFilePath: fPath } : {},
              ...wsDir ? { lastWorkspaceDir: wsDir } : {},
              ...openTabs ? { openTabs } : {}
            });
          }
          const standaloneJs = path4.join(path4.dirname(opts.previewHtmlPath), "standalone.mjs");
          let diskMtimeMs = 0;
          try {
            diskMtimeMs = (await fs4.stat(standaloneJs)).mtimeMs;
          } catch {
            diskMtimeMs = 0;
          }
          let running = false;
          try {
            const r = await fetch(`${url}healthz`, { signal: AbortSignal.timeout(600) });
            if (r.ok) {
              const info = await r.json().catch(() => ({}));
              if (diskMtimeMs > 0 && info.mtimeMs !== diskMtimeMs) {
                await fetch(`${url}__shutdown`, { method: "POST", signal: AbortSignal.timeout(600) }).catch(() => {
                });
                await new Promise((res) => setTimeout(res, 250));
                running = false;
              } else {
                running = true;
              }
            }
          } catch {
            running = false;
          }
          if (!running) {
            const args = [standaloneJs, `--port=${port}`];
            if (wsDir) args.push(`--workspace=${wsDir}`);
            if (fPath) args.push(`--file=${fPath}`);
            const srv = spawn2(process.execPath, args, {
              detached: true,
              windowsHide: true,
              stdio: "ignore"
            });
            srv.unref();
            for (let i = 0; i < 15; i++) {
              await new Promise((r) => setTimeout(r, 150));
              try {
                const r = await fetch(`${url}healthz`, { signal: AbortSignal.timeout(400) });
                if (r.ok) {
                  running = true;
                  break;
                }
              } catch {
              }
            }
          }
          const browserCandidates = [
            path4.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
            path4.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
            path4.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe")
          ];
          let browserBin = null;
          for (const b of browserCandidates) {
            if (await fileExists2(b)) {
              browserBin = b;
              break;
            }
          }
          if (browserBin) {
            const profileDir = path4.join(opts.dataDir, "browser_profile");
            const win = spawn2(
              browserBin,
              [
                `--app=${url}`,
                `--user-data-dir=${profileDir}`,
                "--force-dark-mode",
                "--no-first-run",
                "--no-default-browser-check"
              ],
              {
                detached: true,
                windowsHide: false,
                stdio: "ignore"
              }
            );
            win.unref();
          } else {
            const fallback = spawn2("cmd.exe", ["/c", "start", "", url], {
              detached: true,
              windowsHide: true,
              stdio: "ignore"
            });
            fallback.unref();
          }
          return { structuredContent: { ok: true, url, serverRunning: running } };
        }
        case "app_pick_stl": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const defaultDir = typeof data.defaultDir === "string" && data.defaultDir.trim() ? data.defaultDir.trim() : wsDir;
          const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : "Select an STL file";
          const picked = Boolean(data.allowMultiFormat) ? await pickSingleModelFileDialog(defaultDir, title) : await pickSingleStlDialog(defaultDir, title);
          return {
            structuredContent: picked ? { cancelled: false, filePath: picked, fileName: path4.basename(picked) } : { cancelled: true }
          };
        }
        case "app_studio_prepare": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const filePath = typeof data.filePath === "string" ? data.filePath.trim() : "";
          try {
            const res = await prepareStudioModel({
              filePath: filePath || void 0,
              workspaceDir: wsDir,
              dataDir: opts.dataDir,
              overrides: data.overrides ?? void 0,
              scaleFigurePath: typeof data.scaleFigurePath === "string" ? data.scaleFigurePath : void 0
            });
            return { structuredContent: { ...res } };
          } catch (err) {
            return {
              isError: true,
              error: err instanceof Error ? err.message : String(err),
              structuredContent: {
                ok: false,
                parts: [],
                error: err instanceof Error ? err.message : String(err)
              }
            };
          }
        }
        case "app_studio_render": {
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const filePath = typeof data.filePath === "string" ? data.filePath.trim() : "";
          const parts = Array.isArray(data.parts) ? data.parts.map((p) => ({
            id: typeof p.id === "string" ? p.id : void 0,
            name: typeof p.name === "string" ? p.name : void 0,
            stlPath: String(p.stlPath ?? ""),
            color: typeof p.color === "string" ? p.color : void 0,
            finish: typeof p.finish === "string" ? p.finish : void 0,
            layerLines: p.layerLines !== void 0 ? Boolean(p.layerLines) : void 0,
            visible: p.visible !== void 0 ? Boolean(p.visible) : true
          })) : void 0;
          const parseVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? v : void 0;
          const cameraDir = parseVec3(data.cameraDir);
          const cameraPos = parseVec3(data.cameraPos);
          const cameraTarget = parseVec3(data.cameraTarget);
          if (!filePath && (!parts || parts.length === 0)) {
            return { isError: true, error: "No SCAD/STL/3MF file or parts specified." };
          }
          try {
            const res = await renderStudioScene({
              filePath: filePath || void 0,
              parts,
              workspaceDir: wsDir,
              dataDir: opts.dataDir,
              overrides: data.overrides ?? void 0,
              modelColor: typeof data.modelColor === "string" ? data.modelColor : void 0,
              modelFinish: typeof data.modelFinish === "string" ? data.modelFinish : void 0,
              layerLines: data.layerLines !== void 0 ? Boolean(data.layerLines) : true,
              tabletop: typeof data.tabletop === "string" ? data.tabletop : void 0,
              includeScaleFigure: data.includeScaleFigure !== void 0 ? Boolean(data.includeScaleFigure) : true,
              scaleFigurePath: typeof data.scaleFigurePath === "string" ? data.scaleFigurePath : void 0,
              scaleFigureSide: data.scaleFigureSide === "left" ? "left" : "right",
              scaleFigureColor: typeof data.scaleFigureColor === "string" ? data.scaleFigureColor : void 0,
              cameraAngle: typeof data.cameraAngle === "string" ? data.cameraAngle : void 0,
              cameraDir,
              cameraPos,
              cameraTarget,
              aspectRatio: typeof data.aspectRatio === "string" ? data.aspectRatio : void 0,
              quality: data.quality === "high" ? "high" : "fast"
            });
            return { structuredContent: { ...res } };
          } catch (err) {
            return {
              isError: true,
              error: err instanceof Error ? err.message : String(err),
              structuredContent: {
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              }
            };
          }
        }
        case "app_save_studio_render": {
          const srcPath = String(data.sourcePngPath ?? "").trim();
          if (!srcPath || !await fileExists2(srcPath)) {
            return { isError: true, error: "Rendered image file no longer exists on disk." };
          }
          const wsDir = await resolveWorkspaceDir(
            typeof data.workspaceDir === "string" ? data.workspaceDir : void 0
          );
          const defaultName = typeof data.defaultName === "string" && data.defaultName.trim() ? data.defaultName.trim() : "studio_render.png";
          const chosen = await pickSaveFileDialog(wsDir, defaultName, "png");
          if (!chosen) {
            return { structuredContent: { cancelled: true } };
          }
          await fs4.mkdir(path4.dirname(chosen), { recursive: true });
          await fs4.copyFile(srcPath, chosen);
          return { structuredContent: { cancelled: false, savedPath: chosen } };
        }
        case "app_slicer_list": {
          const force = Boolean(data.force);
          const slicers = await discoverSlicers(force);
          const reportDir = path4.join(opts.dataDir, "slicer_reports");
          return { structuredContent: { slicers, reportDir } };
        }
        case "app_slicer_check": {
          const filePath = String(data.filePath ?? "").trim();
          if (!filePath) {
            return { isError: true, error: "No .scad file specified for Slice Check." };
          }
          const validIds = ["bambu", "orca", "prusa"];
          const slicers = Array.isArray(data.slicers) ? data.slicers.filter(
            (x) => typeof x === "string" && validIds.includes(x)
          ) : void 0;
          const report = await startSlicerCheckRun({
            filePath,
            dataDir: opts.dataDir,
            overrides: data.overrides ?? {},
            slicers,
            printerProfile: typeof data.printerProfile === "string" ? data.printerProfile : void 0,
            nozzleDiameter: typeof data.nozzleDiameter === "string" ? data.nozzleDiameter : void 0,
            filamentType: typeof data.filamentType === "string" ? data.filamentType : void 0,
            layerHeightMm: typeof data.layerHeightMm === "number" && Number.isFinite(data.layerHeightMm) ? data.layerHeightMm : void 0,
            timeoutSec: typeof data.timeoutSec === "number" && Number.isFinite(data.timeoutSec) ? data.timeoutSec : 120
          });
          return { structuredContent: report };
        }
        case "app_slicer_check_status": {
          const runId = String(data.runId ?? "").trim();
          const report = getSlicerCheckRun(runId);
          if (!report) {
            return { isError: true, error: `Unknown slicer check runId: ${runId}` };
          }
          return { structuredContent: report };
        }
        case "app_open_folder": {
          const folderPath = String(data.folderPath ?? "").trim();
          if (!folderPath) {
            return { isError: true, error: "No folderPath specified." };
          }
          await fs4.mkdir(folderPath, { recursive: true }).catch(() => {
          });
          openFolderInExplorer(folderPath);
          return { structuredContent: { ok: true, folderPath } };
        }
        default:
          return { isError: true, error: `Unknown endpoint: ${apiName}` };
      }
    }
  };
}

// src/standalone.ts
function argVal(prefix) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : void 0;
}
var __dirname = path5.dirname(fileURLToPath2(import.meta.url));
var BUILD_MTIME_MS = (() => {
  try {
    return fs5.statSync(fileURLToPath2(import.meta.url)).mtimeMs;
  } catch {
    return 0;
  }
})();
var PLUGIN_ROOT = path5.resolve(__dirname, "..", "..");
var DATA_DIR = argVal("--data_dir=") ?? process.env.OPENSCAD_DATA_DIR ?? path5.join(os4.homedir(), ".gemini", "antigravity", "plugin_data", "openscad");
var PREVIEW_HTML_PATH = path5.join(PLUGIN_ROOT, "server", "dist", "preview.html");
var ICON_PNG_PATH = path5.join(PLUGIN_ROOT, "server", "assets", "icon-256.png");
var ICON_ICO_PATH = path5.join(PLUGIN_ROOT, "server", "assets", "icon.ico");
var ICON_PNG_BUF = fs5.existsSync(ICON_PNG_PATH) ? fs5.readFileSync(ICON_PNG_PATH) : null;
var ICON_ICO_BUF = fs5.existsSync(ICON_ICO_PATH) ? fs5.readFileSync(ICON_ICO_PATH) : null;
var PORT = Number(argVal("--port=") ?? "43210");
var WORKSPACE = argVal("--workspace=");
var FILE = argVal("--file=");
var handlers = createViewerHandlers({
  dataDir: DATA_DIR,
  previewHtmlPath: PREVIEW_HTML_PATH,
  defaultWorkspace: WORKSPACE,
  defaultFile: FILE
});
var ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="24" fill="#14161a"/>
  <g transform="translate(14,14) scale(0.78125)" fill="none">
    <polygon points="64,8 114,36 114,92 64,120 14,92 14,36" fill="#FACC15" fill-opacity="0.22" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <polyline points="14,36 64,64 114,36" stroke="#EAB308" stroke-width="6" stroke-linejoin="round"/>
    <line x1="64" y1="64" x2="64" y2="120" stroke="#EAB308" stroke-width="6" stroke-linecap="round"/>
    <circle cx="64" cy="64" r="14" fill="#3B82F6" stroke="#FFFFFF" stroke-width="4"/>
  </g>
</svg>`;
var lastClientActivityMs = 0;
var server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/") {
    lastClientActivityMs = Date.now();
    try {
      const iconLinks = [
        `<link rel="icon" type="image/png" sizes="256x256" href="/icon-256.png" />`,
        `<link rel="shortcut icon" type="image/x-icon" href="/favicon.ico" />`,
        `<link rel="manifest" href="/manifest.webmanifest" />`
      ].join("\n");
      const rawHtml = await handlers.getHtml(false);
      const html = rawHtml.replace(/<link\s+rel="icon"[^>]*\/>/i, iconLinks).replace("</head>", rawHtml.includes('rel="icon"') ? "</head>" : `${iconLinks}
</head>`);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(err));
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/icon-256.png" && ICON_PNG_BUF) {
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
    res.end(ICON_PNG_BUF);
    return;
  }
  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    if (ICON_ICO_BUF) {
      res.writeHead(200, { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" });
      res.end(ICON_ICO_BUF);
    } else {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end(ICON_SVG);
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/icon.svg") {
    res.writeHead(200, { "Content-Type": "image/svg+xml" });
    res.end(ICON_SVG);
    return;
  }
  if (req.method === "GET" && url.pathname === "/manifest.webmanifest") {
    res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8" });
    res.end(
      JSON.stringify({
        name: "OpenSCAD 3D Live Preview",
        short_name: "OpenSCAD 3D",
        start_url: "/",
        display: "standalone",
        theme_color: "#14161a",
        background_color: "#14161a",
        icons: [
          {
            src: "/icon-256.png",
            sizes: "256x256",
            type: "image/png",
            purpose: "any maskable"
          },
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml"
          }
        ]
      })
    );
    return;
  }
  if (req.method === "GET" && url.pathname === "/healthz") {
    const popoutActive = lastClientActivityMs > 0 && Date.now() - lastClientActivityMs < 8e3;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        mtimeMs: BUILD_MTIME_MS,
        popoutActive,
        lastClientActivityMs
      })
    );
    return;
  }
  if (req.method === "POST" && url.pathname === "/__heartbeat") {
    lastClientActivityMs = Date.now();
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/__popout_closed") {
    lastClientActivityMs = 0;
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/__shutdown") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 200);
    return;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/")) {
    lastClientActivityMs = Date.now();
    const apiName = url.pathname.slice("/api/".length);
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      try {
        const data = body ? JSON.parse(body) : {};
        const result = await handlers.handleApi(apiName, data);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ isError: true, error: String(err) }));
      }
    });
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});
server.listen(PORT, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
  console.log(`OPENSCAD_VIEWER_URL=http://127.0.0.1:${actualPort}/`);
});
