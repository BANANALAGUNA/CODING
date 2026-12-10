// MHT patch MhtTurbo30: dedicated Web Worker for GPU/OffscreenCanvas WebP encoding + RIFF frame extraction
let c = null, g = null, cw = 0, ch = 0;

function mhtWebpFrame(u8) {
    const tag = function (p) { return String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); };
    if (u8.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('not a webp');
    const parts = [];
    for (let p = 12; p + 8 <= u8.length;) {
        const size = (u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | (u8[p + 7] << 24)) >>> 0;
        const end = p + 8 + size + (size & 1);
        const t = tag(p);
        if (t === 'ALPH' || t === 'VP8 ' || t === 'VP8L') parts.push(u8.subarray(p, Math.min(end, u8.length)));
        p = end;
    }
    if (!parts.length) throw new Error('no frame in the webp');
    const len = parts.reduce(function (n, x) { return n + x.length; }, 0);
    const out = new Uint8Array(len);
    let o = 0;
    parts.forEach(function (x) { out.set(x, o); o += x.length; });
    return out;
}

self.onmessage = async function (e) {
    const m = e.data;
    if (!m) return;
    const bmp = m.bitmap;
    try {
        if (!c || cw !== m.w || ch !== m.h) {
            c = new OffscreenCanvas(m.w, m.h);
            g = c.getContext('2d', { alpha: false });
            cw = m.w;
            ch = m.h;
        }
        if (!g) throw new Error('no offscreen canvas context');
        g.drawImage(bmp, 0, 0, m.w, m.h);
        bmp.close();
        const blob = await c.convertToBlob({ type: 'image/webp', quality: m.quality });
        if (!blob) throw new Error('no webp encoder');
        const data = mhtWebpFrame(new Uint8Array(await blob.arrayBuffer()));
        self.postMessage({ id: m.id, buf: data.buffer, off: data.byteOffset, len: data.byteLength }, [data.buffer]);
    } catch (err) {
        try { if (bmp) bmp.close(); } catch (_) { }
        self.postMessage({ id: m.id, error: String((err && err.message) || err) });
    }
};