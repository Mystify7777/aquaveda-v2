/**
 * A tiny in-memory stand-in for the parts of Cloudinary that `cloudinary-free-proof.mjs` talks to. It exists ONLY to test the proof script's
 * own logic (classification, cleanup); it proves nothing about Cloudinary. Each `mode` is a deliberate misbehaviour the script must handle.
 */
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";

export const MOCK = { cloud: "mockcloud", key: "mock-key", secret: "mock-secret" };
const sha1 = (s) => crypto.createHash("sha1").update(s).digest();
const sign = (p) =>
  sha1(Object.keys(p).filter((k) => !["file", "cloud_name", "resource_type", "api_key", "signature"].includes(k) && p[k] !== "").sort().map((k) => `${k}=${p[k]}`).join("&") + MOCK.secret).toString("hex");
const urlSig = (t) => sha1(t + MOCK.secret).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").slice(0, 8);
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const png = (s) => {
  const ch = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const b = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(s, 0); ih.writeUInt32BE(s, 4); ih[8] = 8; ih[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(s * 3, 0x7a)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch("IHDR", ih), ch("IDAT", zlib.deflateSync(Buffer.concat(Array.from({ length: s }, () => row)))), ch("IEND", Buffer.alloc(0))]);
};

/**
 * modes: enforce | leaky | nonfree | denial-500 | denial-network | denial-redirect | denial-400 | wrong-type | non-json-upload |
 *        tamper-accepted | svg-accepted | cleanup-fails | upload-500-but-created | signed-refused | signed-500 |
 *        eager-missing | eager-wrong-size | eager-reordered | eager-other-transformation
 */
export async function startMock(mode = "enforce") {
  const assets = new Map(); // public_id -> { type, eager, width }
  const calls = [];
  const send = (res, code, body = "", headers = {}) => { res.writeHead(code, headers); res.end(body); };
  const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { "content-type": "application/json" });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    calls.push(`${req.method} ${url.pathname.replace(/s--[^/]+--/, "s--X--")}`);

    if (req.method === "GET" && url.pathname === `/v1_1/${MOCK.cloud}/usage`) {
      return json(res, 200, { plan: mode === "nonfree" ? "Plus" : "Free", credits: { usage: 0, limit: 25 } });
    }

    if (req.method === "POST" && /\/image\/(upload|destroy)$/.test(url.pathname)) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const fd = await new Request("http://x", { method: "POST", headers: req.headers, body: Buffer.concat(chunks) }).formData();
      const p = {};
      for (const [k, v] of fd.entries()) if (k !== "file") p[k] = String(v);
      const fail = (code, message) => json(res, code, { error: { message } });
      const validSig = p.api_key === MOCK.key && sign(p) === p.signature;

      if (url.pathname.endsWith("/destroy")) {
        if (!validSig) return fail(401, "Invalid Signature");
        if (mode === "cleanup-fails") return fail(500, "internal error");
        const a = assets.get(p.public_id);
        if (a && a.type === p.type) { assets.delete(p.public_id); return json(res, 200, { result: "ok" }); }
        return json(res, 200, { result: "not found" });
      }

      // upload
      const tamperedType = p.type === "upload";
      if (!validSig && !(mode === "tamper-accepted" && tamperedType)) return fail(401, "Invalid Signature");
      const file = Buffer.from(await fd.get("file").arrayBuffer());
      const isPng = file.subarray(1, 4).toString() === "PNG";
      if (p.allowed_formats && mode !== "svg-accepted" && !(isPng && p.allowed_formats.split(",").includes("png"))) return fail(400, "Image file format not allowed");
      const storedType = mode === "wrong-type" || mode === "non-json-upload" || tamperedType ? "upload" : p.type;
      const reportedSpelling =
        mode === "eager-reordered" && p.eager ? p.eager.split(",").reverse().join(",") : mode === "eager-other-transformation" ? "c_fill,w_32" : p.eager; // a DIFFERENT derivative than requested
      assets.set(p.public_id, { type: storedType, eager: p.eager, reported: reportedSpelling, width: isPng ? file.readUInt32BE(16) : 8 });
      if (mode === "upload-500-but-created") return fail(500, "internal error"); // created, but the client is told it failed
      if (mode === "non-json-upload") return send(res, 200, "OK", { "content-type": "text/plain" });
      // What Cloudinary reports for a synchronous eager derivative: the (normalized) transformation plus the generated size. The scripted
      // misbehaviours: nothing reported, a derivative of the wrong size, or the same components in another order (a harmless normalization).
      const eagerReport =
        !p.eager || mode === "eager-missing"
          ? []
          : [{ transformation: reportedSpelling, width: mode === "eager-wrong-size" ? 64 : 32, height: 32, bytes: 123, format: "png" }];
      return json(res, 200, { public_id: p.public_id, version: 1700000000, type: storedType, format: isPng ? "png" : "svg", eager: eagerReport });
    }

    const m = url.pathname.match(new RegExp(`^/${MOCK.cloud}/image/(\\w+)/(?:s--([^/]+)--/)?(?:([^/]+)/)?v(\\d+)/(.+)\\.(\\w+)$`));
    if (m) {
      const [, type, sig, trans, , id] = m;
      const a = assets.get(id);
      if (!a) return send(res, 404, "", { "x-cld-error": "Resource not found" });
      // The eager derivative exists under the spelling the provider REPORTED; any other spelling is an on-demand derivative (a different size here).
      const served = () => send(res, 200, png(trans ? (trans === a.reported ? 32 : 16) : a.width), { "content-type": "image/png" });
      if (mode === "leaky") return served();
      const tail = `${trans ? `${trans}/` : ""}${id}.png`;
      const goodSigned = type === "authenticated" && sig === urlSig(tail);
      if (goodSigned) {
        if (mode === "signed-refused") return send(res, 401, "", { "x-cld-error": "Invalid signature" });
        if (mode === "signed-500") return send(res, 500, "", { "x-cld-error": "internal" });
        return served();
      }
      // everything NOT correctly signed on the authenticated type:
      if (mode === "denial-500") return send(res, 500);
      if (mode === "denial-network") return req.socket.destroy();
      if (mode === "denial-redirect") return send(res, 302, "", { location: "https://example.invalid/elsewhere" });
      if (mode === "denial-400") return send(res, 400, "", { "x-cld-error": "Bad request" });
      if (type !== "authenticated") return send(res, 404, "", { "x-cld-error": "Resource not found" });
      return send(res, 401, "", { "x-cld-error": "Invalid signature" });
    }
    send(res, 404);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, assets, calls, close: () => new Promise((r) => server.close(r)) };
}
