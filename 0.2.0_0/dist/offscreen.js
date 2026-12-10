// MHT patch MhtDecorVideoAnim: offscreen document of the extension (offscreen.html).
// A page of an .mht never starts a <video> by itself (Chrome opens an .mht sandboxed and without scripts: autoplay is off and
// the browser shows its own player controls). An animated picture plays there without scripts, so the worker sends every
// decorative video here: the frames are read from the video (a blob of the extension: nothing is tainted), each frame is
// encoded as a WebP picture by the canvas and the frames are joined into one animated WebP (RIFF: VP8X + ANIM + ANMF).
/* MHT patch MhtTurbo30: native FPS <=30, 15s, 1920px, contiguous GPU decode lanes + Web Worker OffscreenCanvas pool + 200MB Blob URL bridge */
const MHT_ANIM_PER_VIDEO_MS = 180000;

chrome.runtime.onMessage.addListener(function (m, sender, reply) {
    if (!m || m.target !== 'mht-offscreen') return false;
    if (m.type === 'blobUrl') {
        (async function () {
            const cache = await caches.open('mht-xfer');
            const res = await cache.match(m.key);
            await cache.delete(m.key);
            if (!res) throw new Error('missing transfer blob');
            const blob = await res.blob();
            return { url: URL.createObjectURL(blob) };
        })().then(reply, function (e) { reply({ error: String((e && e.message) || e) }); });
        return true;
    }
    if (m.type === 'revokeUrl') {
        try { URL.revokeObjectURL(m.url); } catch (e) { }
        reply({ ok: true });
        return false;
    }
    if (m.type !== 'anim') return false;
    mhtAnim(m.b64, m.mime, m.opts || {}).then(reply, function (e) { reply({ error: String((e && e.message) || e) }); });
    return true;
});

function mhtWait(el, ev, ms) {
    return new Promise(function (resolve, reject) {
        const t = setTimeout(function () { done(); reject(new Error(ev + ': timeout')); }, ms);
        const ok = function () { done(); resolve(); };
        const bad = function () { done(); reject(new Error('the video can not be read')); };
        const done = function () { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
        el.addEventListener(ev, ok);
        el.addEventListener('error', bad);
    });
}

function mhtProbeVideoFps(u8, mime) {
    const u32 = function (p) { return ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0; };
    const tag = function (p) { return String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); };
    // MP4 / ISO-BMFF: moov -> trak (hdlr == 'vide') -> mdia -> (mdhd timescale + minf/stbl/stts)
    if (u8.length >= 12 && (tag(4) === 'ftyp' || /mp4|quicktime|m4v/i.test(mime || ''))) {
        const walkBoxes = function (start, end, fn) {
            let p = start;
            while (p + 8 <= end) {
                let sz = u32(p), hdr = 8;
                const t = tag(p + 4);
                if (sz === 1) {
                    if (p + 16 > end) break;
                    sz = u32(p + 8) * 4294967296 + u32(p + 12);
                    hdr = 16;
                } else if (sz === 0) {
                    sz = end - p;
                }
                if (sz < hdr || p + sz > end) break;
                const res = fn(t, p + hdr, p + sz);
                if (res !== undefined) return res;
                p += sz;
            }
        };
        const fps = walkBoxes(0, u8.length, function (t, s, e) {
            if (t !== 'moov') return;
            return walkBoxes(s, e, function (t2, s2, e2) {
                if (t2 !== 'trak') return;
                return walkBoxes(s2, e2, function (t3, s3, e3) {
                    if (t3 !== 'mdia') return;
                    let isVideo = false, timescale = 0, samples = 0, totalDelta = 0;
                    walkBoxes(s3, e3, function (t4, s4, e4) {
                        if (t4 === 'hdlr' && s4 + 12 <= e4 && tag(s4 + 8) === 'vide') isVideo = true;
                        else if (t4 === 'mdhd' && s4 + 16 <= e4) {
                            const ver = u8[s4];
                            timescale = ver === 1 ? (s4 + 24 <= e4 ? u32(s4 + 20) : 0) : u32(s4 + 12);
                        } else if (t4 === 'minf') {
                            walkBoxes(s4, e4, function (t5, s5, e5) {
                                if (t5 !== 'stbl') return;
                                walkBoxes(s5, e5, function (t6, s6, e6) {
                                    if (t6 !== 'stts' || s6 + 8 > e6) return;
                                    const cnt = u32(s6 + 4);
                                    for (let i = 0, q = s6 + 8; i < cnt && q + 8 <= e6; i++, q += 8) {
                                        const sc = u32(q), sd = u32(q + 4);
                                        samples += sc;
                                        totalDelta += sc * sd;
                                    }
                                });
                            });
                        }
                    });
                    if (isVideo && timescale > 0 && samples > 0 && totalDelta > 0) {
                        const f = (samples * timescale) / totalDelta;
                        if (f >= 1 && f <= 240) return f;
                    }
                });
            });
        });
        if (fps) return fps;
    }
    // WebM / Matroska: TrackEntry (0xAE) with TrackType=1 (video) and DefaultDuration (0x23E383)
    if (u8.length >= 16 && u8[0] === 0x1A && u8[1] === 0x45 && u8[2] === 0xDF && u8[3] === 0xA3) {
        const readVint = function (pos, maskFirst) {
            if (pos >= u8.length) return null;
            const b = u8[pos];
            if (!b) return null;
            let len = 1, m = 0x80;
            while (len <= 8 && !(b & m)) { m >>= 1; len++; }
            if (len > 8 || pos + len > u8.length) return null;
            let val = maskFirst ? (b & (m - 1)) : b;
            for (let i = 1; i < len; i++) val = val * 256 + u8[pos + i];
            return { val: val, len: len };
        };
        const limit = Math.min(u8.length, 262144);
        for (let p = 0; p + 8 < limit; p++) {
            if (u8[p] !== 0xAE) continue;
            const sz = readVint(p + 1, true);
            if (!sz || sz.val < 8 || p + 1 + sz.len + sz.val > limit) continue;
            let q = p + 1 + sz.len;
            const end = q + sz.val;
            let isVideo = false, defDur = 0;
            while (q < end) {
                const id = readVint(q, false);
                if (!id) break;
                q += id.len;
                const esz = readVint(q, true);
                if (!esz || q + esz.len + esz.val > end) break;
                q += esz.len;
                if (id.val === 0x83 && esz.val === 1 && u8[q] === 1) isVideo = true;
                else if (id.val === 0x23E383 && esz.val >= 1 && esz.val <= 8) {
                    let ns = 0;
                    for (let k = 0; k < esz.val; k++) ns = ns * 256 + u8[q + k];
                    defDur = ns;
                }
                q += esz.val;
            }
            if (isVideo && defDur > 0) {
                const f = 1e9 / defDur;
                if (f >= 1 && f <= 240) return f;
            }
        }
    }
    return null;
}

let mhtWorkerPool = null;
function mhtGetEncoderPool() {
    if (mhtWorkerPool !== null) return mhtWorkerPool;
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
        mhtWorkerPool = false;
        return false;
    }
    try {
        const count = Math.max(2, Math.min(8, Number(navigator.hardwareConcurrency) || 4));
        const url = (chrome && chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL('dist/anim-worker.js') : 'dist/anim-worker.js';
        const workers = [];
        const queue = [];
        const inflight = new Map();
        let seq = 0;
        const pump = function () {
            for (let i = 0; i < workers.length && queue.length; i++) {
                const slot = workers[i];
                if (slot.busy) continue;
                const job = queue.shift();
                slot.busy = true;
                const id = ++seq;
                inflight.set(id, { slot: slot, resolve: job.resolve, reject: job.reject });
                try {
                    slot.w.postMessage({ id: id, bitmap: job.bitmap, w: job.w, h: job.h, quality: job.quality }, [job.bitmap]);
                } catch (err) {
                    inflight.delete(id);
                    slot.busy = false;
                    try { job.bitmap.close(); } catch (_) { }
                    job.reject(err);
                }
            }
        };
        for (let i = 0; i < count; i++) {
            const w = new Worker(url);
            const slot = { w: w, busy: false };
            w.onmessage = function (e) {
                const m = e.data;
                const entry = m && inflight.get(m.id);
                if (!entry) return;
                inflight.delete(m.id);
                entry.slot.busy = false;
                if (m.error) entry.reject(new Error(m.error));
                else entry.resolve(new Uint8Array(m.buf, m.off || 0, m.len));
                pump();
            };
            w.onerror = function (err) {
                slot.busy = false;
                inflight.forEach(function (entry, id) {
                    if (entry.slot === slot) {
                        inflight.delete(id);
                        entry.reject(new Error((err && err.message) || 'worker error'));
                    }
                });
                pump();
            };
            workers.push(slot);
        }
        mhtWorkerPool = {
            size: count,
            encode: function (bitmap, w, h, quality) {
                return new Promise(function (resolve, reject) {
                    queue.push({ bitmap: bitmap, w: w, h: h, quality: quality, resolve: resolve, reject: reject });
                    pump();
                });
            }
        };
        return mhtWorkerPool;
    } catch (e) {
        mhtWorkerPool = false;
        return false;
    }
}

async function mhtAnim(b64, mime, o) {
    const maxFps = Math.max(1, Math.min(30, Number(o.fps) || 30));
    const maxSec = Number(o.maxSec) || 15;
    const maxW = Number(o.maxW) || 1920;
    const parallel = Math.max(1, Math.min(6, Math.floor(Number(o.parallel) || 4)));
    const quality = Number(o.quality) || 0.75;
    const maxBytes = Number(o.maxBytes) || 50 * 1024 * 1024;
    const t0 = Date.now();
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const srcFps = mhtProbeVideoFps(u8, mime);
    const fps = (srcFps && srcFps > 0) ? Math.min(maxFps, srcFps) : maxFps;
    const url = URL.createObjectURL(new Blob([u8], { type: mime || 'video/mp4' }));
    const videos = [];
    const loadVideo = async function () {
        const v = document.createElement('video');
        v.muted = true;
        v.preload = 'auto';
        v.playsInline = true;
        videos.push(v);
        const loaded = mhtWait(v, 'loadeddata', 15000);
        v.src = url;
        await loaded;
        return v;
    };

    try {
        const first = await loadVideo();
        const dur = Math.min(isFinite(first.duration) ? first.duration : 0, maxSec);
        if (!(dur > 0) || !first.videoWidth || !first.videoHeight) throw new Error('no frames');
        const w = Math.min(maxW, first.videoWidth);
        const h = Math.max(1, Math.round(first.videoHeight * w / first.videoWidth));
        const n = Math.max(1, Math.round(dur * fps));
        const lanes = Math.min(parallel, n);
        const step = dur / n;
        const pool = mhtGetEncoderPool();

        for (let i = 1; i < lanes; i++) await loadVideo();

        // Contiguous segments per decoder lane: sequential forward seeks keep H.264/VP9/AV1 hardware decoders fast.
        // GPU createImageBitmap + Web Worker OffscreenCanvas pool encodes WebP frames truly in parallel across CPU threads.
        const batches = await Promise.all(videos.map(async function (v, lane) {
            const startIdx = Math.floor(lane * n / lanes);
            const endIdx = Math.floor((lane + 1) * n / lanes);
            const batch = [];
            let c = null, g = null;
            if (!pool) {
                c = document.createElement('canvas');
                c.width = w;
                c.height = h;
                g = c.getContext('2d', { alpha: false });
                if (!g) throw new Error('no canvas context');
            }
            const pending = [];
            try {
                for (let i = startIdx; i < endIdx; i++) {
                    if (Date.now() - t0 > MHT_ANIM_PER_VIDEO_MS) throw new Error('too slow');
                    const at = Math.min(i * step, Math.max(0, v.duration - 0.001));
                    if (Math.abs(v.currentTime - at) > 0.0005) {
                        const seeked = mhtWait(v, 'seeked', 5000);
                        v.currentTime = at;
                        await seeked;
                    }
                    const ms = Math.round((i + 1) * step * 1000) - Math.round(i * step * 1000);
                    if (pool) {
                        const bmp = await createImageBitmap(v, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
                        const idx = i;
                        pending.push(pool.encode(bmp, w, h, quality).then(function (data) { return { i: idx, data: data, ms: ms }; }));
                        if (pending.length >= 3) batch.push(await pending.shift());
                    } else {
                        g.drawImage(v, 0, 0, w, h);
                        const blob = await new Promise(function (resolve) { c.toBlob(resolve, 'image/webp', quality); });
                        if (!blob) throw new Error('no webp encoder');
                        const data = mhtWebpFrame(new Uint8Array(await blob.arrayBuffer()));
                        batch.push({ i: i, data: data, ms: ms });
                    }
                }
                while (pending.length) batch.push(await pending.shift());
            } finally {
                if (c) { c.width = 1; c.height = 1; }
            }
            return batch;
        }));

        const samples = [].concat.apply([], batches).sort(function (a, b) { return a.i - b.i; });
        const frames = [];
        let bytes = 0;
        for (let i = 0; i < samples.length; i++) {
            const sample = samples[i];
            const last = frames[frames.length - 1];
            if (last && mhtSame(last.data, sample.data)) {
                last.ms += sample.ms;
                continue;
            }
            bytes += sample.data.length;
            if (bytes > maxBytes) throw new Error('too big');
            frames.push({ data: sample.data, ms: sample.ms });
        }

        if (!frames.length) throw new Error('no frames');
        const out = mhtWebpAnim(w, h, frames);
        return {
            b64: mhtToB64(out), w: w, h: h, frames: frames.length, samples: n,
            fps: Math.round(fps * 100) / 100, srcFps: srcFps ? Math.round(srcFps * 100) / 100 : null,
            parallel: lanes, workers: pool ? pool.size : 0, ms: Date.now() - t0
        };
    } finally {
        videos.forEach(function (v) {
            v.removeAttribute('src');
            try { v.load(); } catch (e) { }
        });
        URL.revokeObjectURL(url);
    }
}
function mhtSame(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
function mhtToB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
}
// a still WebP -> the chunks that make one frame (ALPH and VP8 / VP8L, with their headers and padding)
function mhtWebpFrame(u8) {
    const tag = function (p) { return String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); };
    if (u8.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('not a webp');
    const parts = [];
    for (let p = 12; p + 8 <= u8.length;) {
        const size = u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | (u8[p + 7] << 24);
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
// frames [{ data, ms }] of the size w x h -> an animated WebP that loops for ever
function mhtWebpAnim(w, h, frames) {
    const u24 = function (a, p, v) { a[p] = v & 255; a[p + 1] = (v >> 8) & 255; a[p + 2] = (v >> 16) & 255; };
    const u32 = function (a, p, v) { a[p] = v & 255; a[p + 1] = (v >> 8) & 255; a[p + 2] = (v >> 16) & 255; a[p + 3] = (v >>> 24) & 255; };
    const chunk = function (fourcc, payload) {
        const pad = payload.length & 1;
        const c = new Uint8Array(8 + payload.length + pad);
        for (let i = 0; i < 4; i++) c[i] = fourcc.charCodeAt(i);
        u32(c, 4, payload.length);
        c.set(payload, 8);
        return c;
    };
    const alpha = frames.some(function (f) { return f.data[0] === 65 && f.data[1] === 76 && f.data[2] === 80 && f.data[3] === 72; });
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x02 | (alpha ? 0x10 : 0);
    u24(vp8x, 4, w - 1);
    u24(vp8x, 7, h - 1);
    const anim = new Uint8Array(6);   // background 0,0,0,0, loop count 0 = for ever
    const list = [chunk('VP8X', vp8x), chunk('ANIM', anim)];
    frames.forEach(function (f) {
        const head = new Uint8Array(16);
        u24(head, 6, w - 1);
        u24(head, 9, h - 1);
        u24(head, 12, Math.max(1, Math.min(0xFFFFFF, f.ms)));
        head[15] = 0x02;               // no blending, no disposal: every frame covers the whole picture
        const body = new Uint8Array(16 + f.data.length);
        body.set(head, 0);
        body.set(f.data, 16);
        list.push(chunk('ANMF', body));
    });
    const total = 4 + list.reduce(function (n, x) { return n + x.length; }, 0);
    const out = new Uint8Array(8 + total);
    out.set([82, 73, 70, 70], 0);
    u32(out, 4, total);
    out.set([87, 69, 66, 80], 8);
    let o = 12;
    list.forEach(function (x) { out.set(x, o); o += x.length; });
    return out;
}
