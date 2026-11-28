import * as zlib from "node:zlib";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface Extracted3mfPart {
  id: string;
  name: string;
  facets: number;
  defaultColor: string;
  stlPath: string;
  stlBuffer: Buffer;
}

/**
 * Minimal zero-dependency ZIP archive reader supporting Store (0) and Deflate (8).
 */
export function readZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory signature 0x06054b50 from end of buffer
  const minEocd = Math.max(0, zipBuf.length - 65558);
  let eocdOff = -1;
  for (let i = zipBuf.length - 22; i >= minEocd; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff === -1) {
    throw new Error("Invalid 3MF/ZIP archive: End of Central Directory not found.");
  }

  let totalEntries = zipBuf.readUInt16LE(eocdOff + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOff + 16);

  // Handle ZIP64 End of Central Directory Locator (libzip / OpenSCAD .3mf archives)
  if ((cdOffset === 0xffffffff || totalEntries === 0xffff) && eocdOff >= 20) {
    const locOff = eocdOff - 20;
    if (zipBuf.readUInt32LE(locOff) === 0x07064b50) {
      const z64Off = Number(zipBuf.readBigUInt64LE(locOff + 8));
      if (z64Off >= 0 && z64Off + 56 <= zipBuf.length && zipBuf.readUInt32LE(z64Off) === 0x06064b50) {
        totalEntries = Number(zipBuf.readBigUInt64LE(z64Off + 32));
        cdOffset = Number(zipBuf.readBigUInt64LE(z64Off + 48));
      }
    }
  }

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > zipBuf.length || zipBuf.readUInt32LE(ptr) !== 0x02014b50) {
      break;
    }
    const method = zipBuf.readUInt16LE(ptr + 10);
    let compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    let localHeaderOff = zipBuf.readUInt32LE(ptr + 42);
    const name = zipBuf
      .subarray(ptr + 46, ptr + 46 + nameLen)
      .toString("utf-8")
      .replace(/\\/g, "/");

    if (compSize === 0xffffffff || localHeaderOff === 0xffffffff) {
      const extraBuf = zipBuf.subarray(ptr + 46 + nameLen, ptr + 46 + nameLen + extraLen);
      let ep = 0;
      while (ep + 4 <= extraBuf.length) {
        const tag = extraBuf.readUInt16LE(ep);
        const sz = extraBuf.readUInt16LE(ep + 2);
        if (tag === 0x0001) {
          let zp = ep + 4;
          if (uncompSize === 0xffffffff && zp + 8 <= ep + 4 + sz) zp += 8;
          if (compSize === 0xffffffff && zp + 8 <= ep + 4 + sz) {
            compSize = Number(extraBuf.readBigUInt64LE(zp));
            zp += 8;
          }
          if (localHeaderOff === 0xffffffff && zp + 8 <= ep + 4 + sz) {
            localHeaderOff = Number(extraBuf.readBigUInt64LE(zp));
          }
          break;
        }
        ep += 4 + sz;
      }
    }

    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (localHeaderOff + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOff) !== 0x04034b50) {
      continue;
    }
    const lNameLen = zipBuf.readUInt16LE(localHeaderOff + 26);
    const lExtraLen = zipBuf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let raw: Buffer;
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

function parseXmlAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function normalize3mfColor(raw: string | undefined): string {
  if (!raw) return "#c8a86b";
  const m = raw.trim().match(/^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (!m) return "#c8a86b";
  return `#${m[1].toLowerCase()}`;
}

type Mat4x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
  number, number, number
];

const IDENTITY_TRANSFORM: Mat4x3 = [
  1, 0, 0,
  0, 1, 0,
  0, 0, 1,
  0, 0, 0,
];

function parseTransform(raw: string | undefined): Mat4x3 {
  if (!raw) return IDENTITY_TRANSFORM;
  const nums = raw.trim().split(/\s+/).map(Number);
  if (nums.length !== 12 || nums.some((n) => !Number.isFinite(n))) {
    return IDENTITY_TRANSFORM;
  }
  return nums as Mat4x3;
}

// Compose parent * child for 3MF row-vector convention: [x y z 1] * M
function multiplyTransform(parent: Mat4x3, child: Mat4x3): Mat4x3 {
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
    a9 * b2 + a10 * b5 + a11 * b8 + b11,
  ];
}

function applyTransform(m: Mat4x3, x: number, y: number, z: number): [number, number, number] {
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

interface ParsedObject {
  id: string;
  name: string;
  pid?: string;
  pindex?: number;
  vertices: Float64Array; // x,y,z triples
  triangles: Array<{ v1: number; v2: number; v3: number; pid?: string; p1?: number }>;
  components: Array<{ objectId: string; modelPath?: string; transform: Mat4x3 }>;
}

interface ParsedModelFile {
  colorGroups: Map<string, string[]>; // pid -> list of #rrggbb
  objects: Map<string, ParsedObject>;
  buildItems: Array<{ objectId: string; partNumber?: string; transform: Mat4x3 }>;
}

function parseModelXml(xmlText: string): ParsedModelFile {
  const colorGroups = new Map<string, string[]>();
  const objects = new Map<string, ParsedObject>();
  const buildItems: Array<{ objectId: string; partNumber?: string; transform: Mat4x3 }> = [];

  // 1. Parse <basematerials id="...">...</basematerials>
  const bmRe = /<basematerials\b([^>]*)>([\s\S]*?)<\/basematerials>/gi;
  let bmMatch: RegExpExecArray | null;
  while ((bmMatch = bmRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(bmMatch[1]);
    const id = attrs.id ?? "";
    const colors: string[] = [];
    const baseRe = /<base\b([^>]*)\/?\s*>/gi;
    let bMatch: RegExpExecArray | null;
    while ((bMatch = baseRe.exec(bmMatch[2])) !== null) {
      const ba = parseXmlAttrs(bMatch[1]);
      colors.push(normalize3mfColor(ba.displaycolor));
    }
    if (id) colorGroups.set(id, colors);
  }

  // 2. Parse <m:colorgroup id="...">...</m:colorgroup>
  const cgRe = /<(?:m:)?colorgroup\b([^>]*)>([\s\S]*?)<\/(?:m:)?colorgroup>/gi;
  let cgMatch: RegExpExecArray | null;
  while ((cgMatch = cgRe.exec(xmlText)) !== null) {
    const attrs = parseXmlAttrs(cgMatch[1]);
    const id = attrs.id ?? "";
    const colors: string[] = [];
    const cRe = /<(?:m:)?color\b([^>]*)\/?\s*>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = cRe.exec(cgMatch[2])) !== null) {
      const ca = parseXmlAttrs(cm[1]);
      colors.push(normalize3mfColor(ca.color));
    }
    if (id) colorGroups.set(id, colors);
  }

  // 3. Parse <object ...>...</object>
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let objMatch: RegExpExecArray | null;
  while ((objMatch = objRe.exec(xmlText)) !== null) {
    const oAttrs = parseXmlAttrs(objMatch[1]);
    const oBody = objMatch[2];
    const id = oAttrs.id ?? "";
    if (!id) continue;

    const vertsList: number[] = [];
    const vRe = /<vertex\b([^>]*)\/?\s*>/gi;
    let vm: RegExpExecArray | null;
    while ((vm = vRe.exec(oBody)) !== null) {
      const va = parseXmlAttrs(vm[1]);
      vertsList.push(Number(va.x) || 0, Number(va.y) || 0, Number(va.z) || 0);
    }

    const tris: ParsedObject["triangles"] = [];
    const tRe = /<triangle\b([^>]*)\/?\s*>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(oBody)) !== null) {
      const ta = parseXmlAttrs(tm[1]);
      tris.push({
        v1: Number(ta.v1) || 0,
        v2: Number(ta.v2) || 0,
        v3: Number(ta.v3) || 0,
        pid: ta.pid,
        p1: ta.p1 !== undefined ? Number(ta.p1) : undefined,
      });
    }

    const comps: ParsedObject["components"] = [];
    const cRe = /<component\b([^>]*)\/?\s*>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = cRe.exec(oBody)) !== null) {
      const ca = parseXmlAttrs(cm[1]);
      if (ca.objectid) {
        comps.push({
          objectId: ca.objectid,
          modelPath: (ca["p:path"] || ca.path)?.replace(/^\/+/, ""),
          transform: parseTransform(ca.transform),
        });
      }
    }

    objects.set(id, {
      id,
      name: oAttrs.name ?? `Object ${id}`,
      pid: oAttrs.pid,
      pindex: oAttrs.pindex !== undefined ? Number(oAttrs.pindex) : undefined,
      vertices: Float64Array.from(vertsList),
      triangles: tris,
      components: comps,
    });
  }

  // 4. Parse <build>...<item .../></build>
  const buildMatch = xmlText.match(/<build\b[^>]*>([\s\S]*?)<\/build>/i);
  if (buildMatch) {
    const itemRe = /<item\b([^>]*)\/?\s*>/gi;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(buildMatch[1])) !== null) {
      const ia = parseXmlAttrs(im[1]);
      if (ia.objectid) {
        buildItems.push({
          objectId: ia.objectid,
          partNumber: ia.partnumber,
          transform: parseTransform(ia.transform),
        });
      }
    }
  }

  return { colorGroups, objects, buildItems };
}

function buildBinaryStlFromFlatTris(flatCoords: number[]): Buffer {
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

const DEFAULT_FALLBACK_PALETTE = [
  "#c8a86b",
  "#3a404a",
  "#486b8a",
  "#b85d43",
  "#5d6e4e",
  "#d4a74a",
  "#dfd7c4",
  "#8c3b3b",
];

/**
 * Extracts individual objects and per-material color groups from a .3mf buffer
 * into standalone binary STL parts in `outDir`.
 */
export async function extractPartsFrom3mf(
  threeMfBuf: Buffer,
  outDir: string
): Promise<Extracted3mfPart[]> {
  await fs.mkdir(outDir, { recursive: true });
  const zip = readZipEntries(threeMfBuf);
  const rootBuf = zip.get("3D/3dmodel.model");
  if (!rootBuf) {
    throw new Error("Invalid 3MF archive: missing 3D/3dmodel.model.");
  }

  const parsedModels = new Map<string, ParsedModelFile>();
  const getParsedModel = (modelPath: string): ParsedModelFile | null => {
    const key = modelPath.replace(/^\/+/, "");
    if (parsedModels.has(key)) return parsedModels.get(key)!;
    const raw = zip.get(key);
    if (!raw) return null;
    const pm = parseModelXml(raw.toString("utf-8"));
    parsedModels.set(key, pm);
    return pm;
  };

  const rootModel = getParsedModel("3D/3dmodel.model")!;
  const items: Array<{ objectId: string; partNumber?: string; transform: Mat4x3 }> =
    rootModel.buildItems.length > 0
      ? rootModel.buildItems
      : Array.from(rootModel.objects.values())
          .filter((o) => o.triangles.length > 0 || o.components.length > 0)
          .map((o) => ({ objectId: o.id, partNumber: undefined, transform: IDENTITY_TRANSFORM }));

  const results: Extracted3mfPart[] = [];

  const emitObjectParts = (
    modelPath: string,
    obj: ParsedObject,
    xf: Mat4x3,
    labelPrefix: string
  ) => {
    const m = getParsedModel(modelPath);
    if (!m) return;

    if (obj.triangles.length > 0) {
      // Group triangles by resolved hex color so multi-color union objects also split cleanly
      const byColor = new Map<string, number[]>();
      const objDefaultColor =
        obj.pid && obj.pindex !== undefined && m.colorGroups.get(obj.pid)?.[obj.pindex]
          ? m.colorGroups.get(obj.pid)![obj.pindex]
          : "";

      for (const tri of obj.triangles) {
        const pid = tri.pid ?? obj.pid;
        const pIdx = tri.p1 ?? obj.pindex;
        let col = objDefaultColor;
        if (pid && pIdx !== undefined) {
          const grp = m.colorGroups.get(pid);
          if (grp && grp[pIdx]) {
            col = grp[pIdx];
          }
        }
        // Treat OpenSCAD's default yellow (#f9d72c) if unused as explicit default or fallback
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
        const baseColor =
          colKey === "__default__" || colKey === "#f9d72c"
            ? DEFAULT_FALLBACK_PALETTE[idx % DEFAULT_FALLBACK_PALETTE.length]
            : colKey;
        const facets = Math.floor(coords.length / 9);
        if (facets === 0) return;

        const baseName = labelPrefix || obj.name || `Part ${idx + 1}`;
        const partName =
          colorEntries.length > 1 ? `${baseName} · Color ${subIdx + 1}` : baseName;

        results.push({
          id: `part_${idx}`,
          name: partName,
          facets,
          defaultColor: baseColor,
          stlPath: path.join(outDir, `part_${idx}.stl`),
          stlBuffer: buildBinaryStlFromFlatTris(coords),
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
    const rawName =
      obj.name && !/^OpenSCAD Model/i.test(obj.name)
        ? obj.name
        : it.partNumber || `Part ${i + 1}`;
    emitObjectParts("3D/3dmodel.model", obj, it.transform, rawName);
  }

  for (const part of results) {
    await fs.writeFile(part.stlPath, part.stlBuffer);
  }
  return results;
}

// ===== Zero-Dependency ZIP Writer & Multi-Color 3MF Assembly Repacker =====

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function writeZipEntries(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name.replace(/\\/g, "/"), "utf-8");
    const raw = file.data;
    const comp = zlib.deflateRawSync(raw, { level: 6 });
    const crc = crc32(raw);

    const localHdr = Buffer.allocUnsafe(30);
    localHdr.writeUInt32LE(0x04034b50, 0); // local file header sig
    localHdr.writeUInt16LE(20, 4);         // version needed (2.0)
    localHdr.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    localHdr.writeUInt16LE(8, 8);          // deflate
    localHdr.writeUInt16LE(0, 10);         // mod time
    localHdr.writeUInt16LE(0, 12);         // mod date
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(comp.length, 18);
    localHdr.writeUInt32LE(raw.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);         // extra len

    localParts.push(localHdr, nameBuf, comp);

    const cdHdr = Buffer.allocUnsafe(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);    // central dir sig
    cdHdr.writeUInt16LE(20, 4);            // version made by
    cdHdr.writeUInt16LE(20, 6);            // version needed
    cdHdr.writeUInt16LE(0x0800, 8);        // UTF-8 filename flag
    cdHdr.writeUInt16LE(8, 10);            // deflate
    cdHdr.writeUInt16LE(0, 12);
    cdHdr.writeUInt16LE(0, 14);
    cdHdr.writeUInt32LE(crc, 16);
    cdHdr.writeUInt32LE(comp.length, 20);
    cdHdr.writeUInt32LE(raw.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);            // extra len
    cdHdr.writeUInt16LE(0, 32);            // comment len
    cdHdr.writeUInt16LE(0, 34);            // disk start
    cdHdr.writeUInt16LE(0, 36);            // internal attrs
    cdHdr.writeUInt32LE(0, 38);            // external attrs
    cdHdr.writeUInt32LE(offset, 42);       // local header offset

    centralParts.push(cdHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtCoord(v: number): string {
  const n = Math.abs(v) < 1e-7 ? 0 : Math.round(v * 1e5) / 1e5;
  return String(n);
}

const DEFAULT_CONTENT_TYPES_XML =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
  `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />\n` +
  `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />\n` +
  `</Types>\n`;

const DEFAULT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
  `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />\n` +
  `</Relationships>\n`;

function detectBambuSystemPreset(): {
  printerSettingsId: string;
  printerModel: string;
  printerVariant: string;
  printSettingsId: string;
  filamentSettingsId: string;
} {
  let machine = "Bambu Lab P2S 0.4 nozzle";
  let processName = "";
  let filamentName = "";

  try {
    const confPath =
      process.platform === "win32"
        ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "BambuStudio", "BambuStudio.conf")
        : process.platform === "darwin"
          ? path.join(os.homedir(), "Library", "Application Support", "BambuStudio", "BambuStudio.conf")
          : path.join(os.homedir(), ".config", "BambuStudio", "BambuStudio.conf");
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
    // fallback to clean system defaults
  }

  const varMatch = machine.match(/^(.*?)\s+([0-9.]+)\s+nozzle$/i);
  const printerModel = varMatch ? varMatch[1].trim() : machine;
  const printerVariant = varMatch ? varMatch[2] : "0.4";
  const shortModel = printerModel.replace(/^Bambu Lab\s+/i, "BBL ");

  if (!processName) {
    processName =
      printerVariant === "0.2"
        ? `0.10mm Standard @${shortModel} 0.2 nozzle`
        : `0.20mm Standard @${shortModel}`;
  }
  if (!filamentName) {
    filamentName =
      printerVariant === "0.2"
        ? `Generic PLA @${shortModel} 0.2 nozzle`
        : `Generic PLA @${shortModel}`;
  }

  return {
    printerSettingsId: machine,
    printerModel,
    printerVariant,
    printSettingsId: processName,
    filamentSettingsId: filamentName,
  };
}

function hexToLab(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175) / 1.0;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaELab(a: [number, number, number], b: [number, number, number]): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dL * dL + da * da + db * db);
}

/**
 * Clusters perceptually near-identical hex colors (sorted largest-mesh-first) into a compact
 * filament palette so procedural shading variations share the same filament slot instead of
 * spawning dozens of redundant filaments and a huge prime tower.
 */
function clusterFilamentPalette(
  partColors: string[],
  maxDeltaE = 6.0,
  maxFilaments = 16
): { palette: string[]; partToSlot: number[] } {
  const clusters: Array<{ repHex: string; repLab: [number, number, number]; members: number[] }> = [];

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

  // Hard cap at Bambu's 4-AMS maximum (16 filaments) by merging the two closest clusters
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
  const partToSlot = new Array<number>(partColors.length).fill(1);
  clusters.forEach((c, slotIdx) => {
    for (const memberIdx of c.members) {
      partToSlot[memberIdx] = slotIdx + 1; // 1-based extruder index
    }
  });
  return { palette, partToSlot };
}

export type SlicerTarget = "bambu" | "prusa";

export interface Repack3mfOptions {
  slicerTarget?: SlicerTarget;
  maxExtruders?: number;
  printerProfile?: string;
  nozzleDiameter?: string;
  filamentType?: string;
  includeProjectConfig?: boolean;
}

interface PrusaHardwarePreset {
  printerSettingsId: string;
  printerModel: string;
  printSettingsId: string;
  filamentPreset: string;
  bedCx: number;
  bedCy: number;
  bedShape: string;
  maxPrintHeight: number;
  singleExtruderMM: number;
  defaultToolCount: number;
}

function resolvePrusaHardwarePreset(
  printerProfile: string | undefined,
  nozzle: string,
  filamentType: string
): PrusaHardwarePreset {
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
      defaultToolCount: 2,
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
      defaultToolCount: 5,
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
      defaultToolCount: 5,
    };
  }
  // Default: Original Prusa XL (5-Toolhead)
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
    defaultToolCount: 5,
  };
}

export interface PhysicalAssemblyPart {
  extruder: number;
  hex: string;
  coords: number[]; // flat x,y,z triples (9 numbers per triangle)
}

export interface PhysicalAssembly {
  index: number;
  name: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cy: number;
  cz: number;
  parts: PhysicalAssemblyPart[];
}

/**
 * Partitions a flat list of colored world-space triangles into distinct physical object assemblies
 * on the build plate using 3D connected-shell extraction, 0.30 mm 3D surface-contact clustering,
 * and vertical support attachment for elevated sub-components.
 */
function partitionIntoPhysicalAssemblies(
  allTris: Array<{
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    extruder: number;
    hex: string;
  }>,
  baseModelName: string
): PhysicalAssembly[] {
  const numTris = allTris.length;
  if (numTris === 0) return [];

  // 1. Quantize vertices to 1e-3 mm and union triangles sharing vertices into connected mesh shells
  const vertMap = new Map<string, number>();
  const verts: number[] = [];
  const triV0 = new Int32Array(numTris);
  const triV1 = new Int32Array(numTris);
  const triV2 = new Int32Array(numTris);

  const internV = (x: number, y: number, z: number): number => {
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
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
  const vFind = (x: number): number => {
    let cur = x;
    while (vParent[cur] !== cur) {
      vParent[cur] = vParent[vParent[cur]];
      cur = vParent[cur];
    }
    return cur;
  };
  const vUnite = (a: number, b: number): void => {
    const ra = vFind(a);
    const rb = vFind(b);
    if (ra !== rb) vParent[ra] = rb;
  };

  for (let t = 0; t < numTris; t++) {
    vUnite(triV0[t], triV1[t]);
    vUnite(triV1[t], triV2[t]);
  }

  interface ConnectedShell {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
    tris: number[];
  }

  const shellMap = new Map<number, number>();
  const shells: ConnectedShell[] = [];

  for (let t = 0; t < numTris; t++) {
    const root = vFind(triV0[t]);
    let sIdx = shellMap.get(root);
    if (sIdx === undefined) {
      sIdx = shells.length;
      shellMap.set(root, sIdx);
      shells.push({
        minX: Infinity, maxX: -Infinity,
        minY: Infinity, maxY: -Infinity,
        minZ: Infinity, maxZ: -Infinity,
        tris: [],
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
  const sFind = (x: number): number => {
    let cur = x;
    while (sParent[cur] !== cur) {
      sParent[cur] = sParent[sParent[cur]];
      cur = sParent[cur];
    }
    return cur;
  };
  const sUnite = (a: number, b: number): void => {
    const ra = sFind(a);
    const rb = sFind(b);
    if (ra !== rb) sParent[ra] = rb;
  };

  // 2. Unite shells whose 3D triangle surfaces touch or intersect within TOL = 0.30 mm
  const TOL = 0.30;
  const shellsTouch3D = (a: ConnectedShell, b: ConnectedShell): boolean => {
    const ox0 = Math.max(a.minX, b.minX) - TOL, ox1 = Math.min(a.maxX, b.maxX) + TOL;
    const oy0 = Math.max(a.minY, b.minY) - TOL, oy1 = Math.min(a.maxY, b.maxY) + TOL;
    const oz0 = Math.max(a.minZ, b.minZ) - TOL, oz1 = Math.min(a.maxZ, b.maxZ) + TOL;
    if (ox0 > ox1 || oy0 > oy1 || oz0 > oz1) return false;

    const bBoxes: Array<[number, number, number, number, number, number]> = [];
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
        if (
          tx1 >= bb[0] && tx0 <= bb[1] &&
          ty1 >= bb[2] && ty0 <= bb[3] &&
          tz1 >= bb[4] && tz0 <= bb[5]
        ) {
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

  // 3. Attach any elevated sub-assembly (minZ > globalMinZ + 0.40 mm) to its supporting grounded assembly
  let globalMinZ = Infinity;
  for (const sh of shells) {
    if (sh.minZ < globalMinZ) globalMinZ = sh.minZ;
  }
  const groundTol = globalMinZ + 0.40;

  interface IslandBounds {
    root: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  }
  const islandMap = new Map<number, IslandBounds>();
  for (let i = 0; i < nS; i++) {
    const r = sFind(i);
    const sh = shells[i];
    let ib = islandMap.get(r);
    if (!ib) {
      ib = {
        root: r,
        minX: sh.minX, maxX: sh.maxX,
        minY: sh.minY, maxY: sh.maxY,
        minZ: sh.minZ, maxZ: sh.maxZ,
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

  // 4. Materialize final PhysicalAssembly objects and sort in plate reading order
  const asmGroupMap = new Map<
    number,
    {
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
      minZ: number;
      maxZ: number;
      byExtruder: Map<number, { hex: string; coords: number[] }>;
    }
  >();

  for (let i = 0; i < nS; i++) {
    const r = sFind(i);
    const sh = shells[i];
    let ag = asmGroupMap.get(r);
    if (!ag) {
      ag = {
        minX: sh.minX, maxX: sh.maxX,
        minY: sh.minY, maxY: sh.maxY,
        minZ: sh.minZ, maxZ: sh.maxZ,
        byExtruder: new Map(),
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
        tr.ax, tr.ay, tr.az,
        tr.bx, tr.by, tr.bz,
        tr.cx, tr.cy, tr.cz
      );
    }
  }

  const rawList = Array.from(asmGroupMap.values()).map((ag) => ({
    ...ag,
    cx: (ag.minX + ag.maxX) * 0.5,
    cy: (ag.minY + ag.maxY) * 0.5,
    cz: ag.minZ,
  }));

  // Sort top-to-bottom by row (Y descending with 10mm row band), then left-to-right (X ascending)
  rawList.sort((a, b) => {
    if (Math.abs(b.cy - a.cy) > 10) return b.cy - a.cy;
    return a.cx - b.cx;
  });

  const cleanBase = baseModelName.trim() || "Object";
  return rawList.map((ag, idx) => {
    const parts = Array.from(ag.byExtruder.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([extruder, data]) => ({
        extruder,
        hex: data.hex,
        coords: data.coords,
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
      parts,
    };
  });
}

function buildPrusaSlicer3mf(opts: {
  assemblies: PhysicalAssembly[];
  palette: string[];
  safeTitle: string;
  plateCx: number;
  plateCy: number;
  plateCz: number;
  printerProfile?: string;
  maxExtruders?: number;
  nozzle: string;
  filamentType: string;
  includeProjectConfig: boolean;
  contentTypesBuf: Buffer;
  relsBuf: Buffer;
}): Buffer {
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
    relsBuf,
  } = opts;

  const prusaPreset = resolvePrusaHardwarePreset(printerProfile, nozzle, filamentType);
  const toolCount = Math.max(
    palette.length,
    Math.min(16, Math.max(1, maxExtruders ?? prusaPreset.defaultToolCount))
  );

  const modelChunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n`,
    `  <metadata name="Application">PrusaSlicer-2.9.0</metadata>\n`,
    `  <metadata name="Title">${safeTitle}</metadata>\n`,
    `  <resources>\n`,
    `    <basematerials id="1000">\n`,
  ];
  palette.forEach((hex, idx) => {
    modelChunks.push(
      `      <base name="Tool ${idx + 1} (${hex})" displaycolor="${hex}" />\n`
    );
  });
  modelChunks.push(`    </basematerials>\n`);

  const buildItemLines: string[] = [];
  const modelConfigLines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<config>\n`,
  ];

  assemblies.forEach((asm, aIdx) => {
    const objId = aIdx + 1;
    const vertMap = new Map<string, number>();
    const vertLines: string[] = [];
    const triLines: string[] = [];

    const offX = prusaPreset.bedCx - plateCx;
    const offY = prusaPreset.bedCy - plateCy;
    const offZ = -plateCz;

    const internVertex = (x: number, y: number, z: number): number => {
      const sx = fmtCoord(x + offX);
      const sy = fmtCoord(y + offY);
      const sz = fmtCoord(Math.max(0, z + offZ));
      const key = `${sx},${sy},${sz}`;
      const existing = vertMap.get(key);
      if (existing !== undefined) return existing;
      const vIdx = vertLines.length;
      vertMap.set(key, vIdx);
      vertLines.push(`          <vertex x="${sx}" y="${sy}" z="${sz}" />\n`);
      return vIdx;
    };

    // PrusaSlicer TriangleSelector hex code for unpainted single-extruder triangle (extruder 1..16)
    const mmuSegCode = (ext: number): string => {
      if (ext <= 0) return "";
      if (ext <= 3) return (ext << 2).toString(16).toUpperCase(); // 4, 8, C
      return Math.min(13, ext - 3).toString(16).toUpperCase() + "C"; // 1C..DC for extruders 4..16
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
          `          <triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="1000" p1="${extruderSlot - 1}"${segAttr} />\n`
        );
      }
    });

    if (triLines.length === 0) return;

    modelChunks.push(
      `    <object id="${objId}" name="${asm.name}" type="model">\n`,
      `      <mesh>\n`,
      `        <vertices>\n`,
      vertLines.join(""),
      `        </vertices>\n`,
      `        <triangles>\n`,
      triLines.join(""),
      `        </triangles>\n`,
      `      </mesh>\n`,
      `    </object>\n`
    );

    buildItemLines.push(
      `    <item objectid="${objId}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1" />\n`
    );

    modelConfigLines.push(
      `  <object id="${objId}" instances_count="1">\n`,
      `    <metadata type="object" key="name" value="${asm.name}"/>\n`,
      `    <metadata type="object" key="extruder" value="${primaryExtruder}"/>\n`,
      `    <volume firstid="0" lastid="${triLines.length - 1}">\n`,
      `      <metadata type="volume" key="name" value="${asm.name}"/>\n`,
      `      <metadata type="volume" key="volume_type" value="ModelPart"/>\n`,
      `      <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n`,
      `      <metadata type="volume" key="source_file" value="${safeTitle}.scad"/>\n`,
      `      <metadata type="volume" key="source_object_id" value="${aIdx}"/>\n`,
      `      <metadata type="volume" key="source_volume_id" value="0"/>\n`,
      `      <metadata type="volume" key="source_offset_x" value="0"/>\n`,
      `      <metadata type="volume" key="source_offset_y" value="0"/>\n`,
      `      <metadata type="volume" key="source_offset_z" value="0"/>\n`,
      `      <metadata type="volume" key="extruder" value="${primaryExtruder}"/>\n`,
      `    </volume>\n`,
      `  </object>\n`
    );
  });

  modelChunks.push(
    `  </resources>\n`,
    `  <build>\n`,
    buildItemLines.join(""),
    `  </build>\n`,
    `</model>\n`
  );
  modelConfigLines.push(`</config>\n`);

  const zipFiles: Array<{ name: string; data: Buffer }> = [
    { name: "[Content_Types].xml", data: contentTypesBuf },
    { name: "_rels/.rels", data: relsBuf },
    { name: "3D/3dmodel.model", data: Buffer.from(modelChunks.join(""), "utf-8") },
    { name: "Metadata/Slic3r_PE_model.config", data: Buffer.from(modelConfigLines.join(""), "utf-8") },
  ];

  if (includeProjectConfig) {
    const toolColors: string[] = [];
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
      ``,
    ];
    zipFiles.push({
      name: "Metadata/Slic3r_PE.config",
      data: Buffer.from(iniLines.join("\n"), "utf-8"),
    });
  }

  return writeZipEntries(zipFiles);
}

/**
 * Repacks an OpenSCAD-exported .3mf into a Bambu Studio / OrcaSlicer or PrusaSlicer
 * multi-part, multi-color assembly. Leaves single-color 3MFs untouched.
 */
export function repack3mfMultiColorAssembly(
  threeMfBuf: Buffer,
  modelName: string,
  options: Repack3mfOptions = {}
): { buffer: Buffer; repacked: boolean; colorCount: number; colors: string[] } {
  const slicerTarget: SlicerTarget = options.slicerTarget === "prusa" ? "prusa" : "bambu";
  const defaultMaxExtruders = slicerTarget === "prusa" ? 5 : 16;
  const maxExtruders = Math.min(
    16,
    Math.max(
      1,
      typeof options.maxExtruders === "number" && Number.isFinite(options.maxExtruders)
        ? Math.round(options.maxExtruders)
        : defaultMaxExtruders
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

  const parsedModels = new Map<string, ParsedModelFile>();
  const getParsedModel = (modelPath: string): ParsedModelFile | null => {
    const key = modelPath.replace(/^\/+/, "");
    if (parsedModels.has(key)) return parsedModels.get(key)!;
    const raw = zip.get(key);
    if (!raw) return null;
    const pm = parseModelXml(raw.toString("utf-8"));
    parsedModels.set(key, pm);
    return pm;
  };

  const rootModel = getParsedModel("3D/3dmodel.model")!;
  const items: Array<{ objectId: string; transform: Mat4x3 }> =
    rootModel.buildItems.length > 0
      ? rootModel.buildItems
      : Array.from(rootModel.objects.values())
          .filter((o) => o.triangles.length > 0 || o.components.length > 0)
          .map((o) => ({ objectId: o.id, transform: IDENTITY_TRANSFORM }));

  // Collect all triangles across all objects/components grouped by resolved hex color
  const byColor = new Map<string, number[]>();

  const collectObject = (modelPath: string, obj: ParsedObject, xf: Mat4x3) => {
    const m = getParsedModel(modelPath);
    if (!m) return;

    if (obj.triangles.length > 0) {
      const objDefaultColor =
        obj.pid && obj.pindex !== undefined && m.colorGroups.get(obj.pid)?.[obj.pindex]
          ? m.colorGroups.get(obj.pid)![obj.pindex]
          : "";

      for (const tri of obj.triangles) {
        const pid = tri.pid ?? obj.pid;
        const pIdx = tri.p1 ?? obj.pindex;
        let col = objDefaultColor;
        if (pid && pIdx !== undefined) {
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

  const colorEntries = Array.from(byColor.entries())
    .filter(([, coords]) => coords.length >= 9)
    .sort((a, b) => b[1].length - a[1].length); // largest color group = Slot 1

  if (colorEntries.length === 0) {
    return {
      buffer: threeMfBuf,
      repacked: false,
      colorCount: 0,
      colors: [],
    };
  }

  const safeTitle = escapeXmlAttr(modelName.trim() || "OpenSCAD Model");
  const makeUuid = (prefixHex: number, kindHex: number): string =>
    `${prefixHex.toString(16).padStart(8, "0")}-${kindHex.toString(16).padStart(4, "0")}-4c03-9d28-80fed5dfa1dc`;

  // Cluster perceptually near-identical shades into a compact filament palette capped at maxExtruders
  const { palette, partToSlot } = clusterFilamentPalette(
    colorEntries.map(([hex]) => hex),
    6.0,
    maxExtruders
  );

  // Build flat triangle list mapped to resolved extruder slot & palette hex color
  const allColoredTris: Array<{
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    extruder: number;
    hex: string;
  }> = [];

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
        ax, ay, az,
        bx, by, bz,
        cx: cxPt, cy: cyPt, cz: czPt,
        extruder: extruderSlot,
        hex: slotHex,
      });
    }
  });

  const assemblies = partitionIntoPhysicalAssemblies(allColoredTris, modelName.trim() || "Object");
  if (colorEntries.length < 2 && assemblies.length < 2) {
    return {
      buffer: threeMfBuf,
      repacked: false,
      colorCount: colorEntries.length,
      colors: colorEntries.map(([c]) => c),
    };
  }

  const plateCx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
  const plateCy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : 0;
  const plateCz = Number.isFinite(minZ) ? minZ : 0;

  const contentTypesBuf =
    zip.get("[Content_Types].xml") ?? Buffer.from(DEFAULT_CONTENT_TYPES_XML, "utf-8");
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
      relsBuf,
    });
    return {
      buffer: prusaBuf,
      repacked: true,
      colorCount: palette.length,
      colors: palette,
    };
  }

  // Put all per-assembly color mesh objects in 3D/Objects/object_1.model (Bambu Studio Production Extension format)
  // and emit one top-level assembly <object> per distinct physical object on the plate!
  const subModelChunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">\n`,
    `  <metadata name="BambuStudio:3mfVersion">1</metadata>\n`,
    `  <resources>\n`,
    `    <basematerials id="1000">\n`,
  ];
  palette.forEach((hex, idx) => {
    subModelChunks.push(
      `      <base name="Filament ${idx + 1} (${hex})" displaycolor="${hex}" />\n`
    );
  });
  subModelChunks.push(`    </basematerials>\n`);

  interface BambuSubPartMeta {
    objId: number;
    name: string;
    hex: string;
    faceCount: number;
    extruder: number;
  }
  interface BambuAssemblyMeta {
    assemblyId: number;
    name: string;
    cx: number;
    cy: number;
    cz: number;
    totalFaces: number;
    defaultExtruder: number;
    subParts: BambuSubPartMeta[];
  }

  let nextObjId = 1;
  const rawAssemblySubParts: Array<{
    asm: PhysicalAssembly;
    subParts: BambuSubPartMeta[];
  }> = [];

  const bambuPaintCode = (ext: number): string => {
    if (ext <= 0) return "";
    if (ext <= 3) return (ext << 2).toString(16).toUpperCase(); // 4, 8, C
    return Math.min(13, ext - 3).toString(16).toUpperCase() + "C"; // 1C..DC for slots 4..16
  };

  for (const asm of assemblies) {
    const objId = nextObjId++;
    const primaryExtruder = asm.parts[0]?.extruder ?? 1;
    const primaryHex = asm.parts[0]?.hex ?? "#8B5A2B";
    const isMultiColor = asm.parts.length > 1;
    const vertMap = new Map<string, number>();
    const vertLines: string[] = [];
    const triLines: string[] = [];

    const internVertex = (x: number, y: number, z: number): number => {
      const sx = fmtCoord(x - asm.cx);
      const sy = fmtCoord(y - asm.cy);
      const sz = fmtCoord(z - asm.cz);
      const key = `${sx},${sy},${sz}`;
      const existing = vertMap.get(key);
      if (existing !== undefined) return existing;
      const vIdx = vertLines.length;
      vertMap.set(key, vIdx);
      vertLines.push(`          <vertex x="${sx}" y="${sy}" z="${sz}" />\n`);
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
        triLines.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}"${paintAttr} />\n`);
      }
    });

    if (triLines.length === 0) continue;

    const partName = escapeXmlAttr(asm.name);
    subModelChunks.push(
      `    <object id="${objId}" p:UUID="${makeUuid(objId, 0x81cb)}" type="model" name="${partName}" pid="1000" pindex="${primaryExtruder - 1}">\n`,
      `      <mesh>\n`,
      `        <vertices>\n`,
      vertLines.join(""),
      `        </vertices>\n`,
      `        <triangles>\n`,
      triLines.join(""),
      `        </triangles>\n`,
      `      </mesh>\n`,
      `    </object>\n`
    );

    rawAssemblySubParts.push({
      asm,
      subParts: [{
        objId,
        name: partName,
        hex: primaryHex,
        faceCount: triLines.length,
        extruder: primaryExtruder,
      }],
    });
  }

  subModelChunks.push(`  </resources>\n  <build />\n</model>\n`);

  const bambuAssemblies: BambuAssemblyMeta[] = rawAssemblySubParts.map(({ asm, subParts }) => {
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
      subParts,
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
      printSettingsId:
        nozzle === "0.2"
          ? `0.10mm Standard @${shortModel} 0.2 nozzle`
          : `0.20mm Standard @${shortModel}`,
      filamentSettingsId:
        nozzle === "0.2"
          ? `Generic ${filamentType} @${shortModel} 0.2 nozzle`
          : `Generic ${filamentType} @${shortModel}`,
    };
  } else {
    preset = {
      ...preset,
      filamentSettingsId: preset.filamentSettingsId.replace(/Generic\s+PLA\b/i, `Generic ${filamentType}`),
    };
  }

  const bedCx = /mini/i.test(preset.printerModel) ? 90 : 128;
  const bedCy = /mini/i.test(preset.printerModel) ? 90 : 128;

  const rootModelChunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">\n`,
    `  <metadata name="Application">BambuStudio-02.07.01.62</metadata>\n`,
    `  <metadata name="BambuStudio:3mfVersion">1</metadata>\n`,
    `  <metadata name="Title">${safeTitle}</metadata>\n`,
    `  <resources>\n`,
  ];

  const buildItemChunks: string[] = [];
  const modelSettingsLines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>\n`,
    `<config>\n`,
  ];
  const plateInstanceLines: string[] = [];

  bambuAssemblies.forEach((ba, aIdx) => {
    rootModelChunks.push(
      `    <object id="${ba.assemblyId}" p:UUID="${makeUuid(ba.assemblyId, 0x61cb)}" type="model" name="${ba.name}">\n`,
      `      <components>\n`
    );
    for (const pm of ba.subParts) {
      rootModelChunks.push(
        `        <component p:path="/3D/Objects/object_1.model" objectid="${pm.objId}" p:UUID="${makeUuid(pm.objId, 0xb206)}" transform="1 0 0 0 1 0 0 0 1 0 0 0" />\n`
      );
    }
    rootModelChunks.push(
      `      </components>\n`,
      `    </object>\n`
    );

    const itemX = fmtCoord(bedCx + (ba.cx - plateCx));
    const itemY = fmtCoord(bedCy + (ba.cy - plateCy));
    const itemZ = fmtCoord(Math.max(0, ba.cz - plateCz));
    buildItemChunks.push(
      `    <item objectid="${ba.assemblyId}" p:UUID="${makeUuid(ba.assemblyId, 0xb1ec)}" transform="1 0 0 0 1 0 0 0 1 ${itemX} ${itemY} ${itemZ}" printable="1" />\n`
    );

    modelSettingsLines.push(
      `  <object id="${ba.assemblyId}">\n`,
      `    <metadata key="name" value="${ba.name}" />\n`,
      `    <metadata key="extruder" value="${ba.defaultExtruder}" />\n`,
      `    <metadata face_count="${ba.totalFaces}" />\n`
    );
    ba.subParts.forEach((pm, pLocalIdx) => {
      modelSettingsLines.push(
        `    <part id="${pm.objId}" subtype="normal_part">\n`,
        `      <metadata key="name" value="${pm.name}" />\n`,
        `      <metadata key="extruder" value="${pm.extruder}" />\n`,
        `      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1" />\n`,
        `      <metadata key="source_object_id" value="${aIdx}" />\n`,
        `      <metadata key="source_volume_id" value="${pLocalIdx}" />\n`,
        `      <metadata key="source_offset_x" value="0" />\n`,
        `      <metadata key="source_offset_y" value="0" />\n`,
        `      <metadata key="source_offset_z" value="0" />\n`,
        `      <mesh_stat face_count="${pm.faceCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0" />\n`,
        `    </part>\n`
      );
    });
    modelSettingsLines.push(`  </object>\n`);

    plateInstanceLines.push(
      `    <model_instance>\n`,
      `      <metadata key="object_id" value="${ba.assemblyId}" />\n`,
      `      <metadata key="instance_id" value="0" />\n`,
      `      <metadata key="identify_id" value="${aIdx + 1}" />\n`,
      `    </model_instance>\n`
    );
  });

  rootModelChunks.push(
    `  </resources>\n`,
    `  <build p:UUID="${makeUuid(0x2c7c, 0x22b5)}">\n`,
    buildItemChunks.join(""),
    `  </build>\n`,
    `</model>\n`
  );

  const modelRelsXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    `  <Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />\n` +
    `</Relationships>\n`;

  modelSettingsLines.push(
    `  <plate>\n`,
    `    <metadata key="plater_id" value="1" />\n`,
    `    <metadata key="plater_name" value="Plate 1" />\n`,
    `    <metadata key="locked" value="false" />\n`,
    plateInstanceLines.join(""),
    `  </plate>\n`,
    `</config>\n`
  );

  // Bambu Studio / OrcaSlicer Metadata/project_settings.config:
  // References built-in system printer/process/filaments and pre-creates the deduplicated filament palette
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
      different_settings_to_system: ["", ...palette.map(() => ""), ""],
    },
    null,
    2
  );

  const zipFiles: Array<{ name: string; data: Buffer }> = [
    { name: "[Content_Types].xml", data: contentTypesBuf },
    { name: "_rels/.rels", data: relsBuf },
    { name: "3D/3dmodel.model", data: Buffer.from(rootModelChunks.join(""), "utf-8") },
    { name: "3D/_rels/3dmodel.model.rels", data: Buffer.from(modelRelsXml, "utf-8") },
    { name: "3D/Objects/object_1.model", data: Buffer.from(subModelChunks.join(""), "utf-8") },
    { name: "Metadata/model_settings.config", data: Buffer.from(modelSettingsLines.join(""), "utf-8") },
  ];
  if (includeProjectConfig) {
    zipFiles.push({
      name: "Metadata/project_settings.config",
      data: Buffer.from(projectSettingsJson, "utf-8"),
    });
  }

  const outZip = writeZipEntries(zipFiles);

  return {
    buffer: outZip,
    repacked: true,
    colorCount: palette.length,
    colors: palette,
  };
}
