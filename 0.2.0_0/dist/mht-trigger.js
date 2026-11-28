// === MHT view trigger: recorder (patch MhtViewTrigger) ===
// Runs inside every web page (MAIN world, document_start). It changes nothing on the page: it only
// remembers by which rule a site starts the animation of an element:
//  1) IntersectionObserver: the rootMargin / threshold of the observer whose callback changed the class
//     of the element (exact, it does not depend on how the user scrolls);
//  2) scripts that listen to scroll: how many pixels of the element were on the screen when its class changed.
// The worker reads the records right before the capture. If the page was opened before the extension was
// (re)loaded, the worker injects this file late. During the capture the page is also moved in small virtual
// steps (nothing is scrolled), which measures the blocks that have not started yet.
(function () {
    'use strict';
    const W = window;
    const KEY = '__saveAsMhtTrg';
    if (W[KEY]) return;
    const OUT = 'data-save-as-mht-trg';
    const FINE_MS = 12000;
    const early = document.readyState === 'loading';
    const data = new WeakMap(); // element -> { io, late, px }
    const lastHit = new WeakMap(); // observed element -> the last "is intersecting" callback
    let sweepUntil = 0;
    let fine = false;
    let fineSpent = 0;
    let lastScroll = 0;
    let posCount = 0;
    let sweepStep = 0;
    let mo = null;

    const entryOf = function (el) {
        let d = data.get(el);
        if (!d) {
            d = { io: null, late: null, px: null };
            data.set(el, d);
        }
        return d;
    };
    const bottomMargin = function (cfg) {
        const p = String(cfg.m || '0px').trim().split(/\s+/);
        return p.length > 2 ? p[2] : p[0];
    };
    const makeIo = function (cfg, ratio, delay) {
        const list = cfg.t && cfg.t.length ? cfg.t : [0];
        let t = list[0];
        // several thresholds: the one that was crossed when the class changed
        if (list.length > 1 && ratio < 0.95) {
            list.forEach(function (x) { if (x <= ratio + 0.001) t = x; });
        }
        return { b: bottomMargin(cfg), t: t, d: Math.round(delay || 0) };
    };
    // a record of an observer that does not widen the screen wins over a "preload" observer
    const better = function (a, b) {
        return !a || (parseFloat(a.b) > 0 && parseFloat(b.b) <= 0);
    };
    const gained = function (r) {
        const now = r.target.getAttribute(r.attributeName);
        if (now === r.oldValue) return false;
        if (r.attributeName !== 'class') return now !== null;
        const old = ' ' + String(r.oldValue || '').replace(/\s+/g, ' ') + ' ';
        return String(now || '').split(/\s+/).some(function (c) { return c && old.indexOf(' ' + c + ' ') < 0; });
    };
    const byPosition = function (el) {
        const now = performance.now();
        // while the worker moves the page, only its small steps are a valid measurement
        if (now < sweepUntil) {
            if (!fine) return;
        } else if (now - lastScroll > 250) return;
        const d = data.get(el);
        if (d && d.io) return;
        if (posCount > 6000) return;
        posCount++;
        const r = el.getBoundingClientRect();
        if (!(r.height > 0)) return;
        const vh = W.innerHeight;
        const visible = vh - r.top;
        if (visible < -2 || visible > vh * 0.6) return;
        const e = entryOf(el);
        // between two small steps the real start lies somewhere inside the last step: take its middle
        const px = Math.round(Math.max(0, visible - (fine ? sweepStep / 2 : 0)));
        if (e.px === null || px < e.px) e.px = px;
    };
    const handle = function (records, hit) {
        for (let i = 0; i < records.length; i++) {
            const r = records[i];
            const el = r.target;
            if (!el || el.nodeType !== 1 || el === document.documentElement || el === document.body) continue;
            if (!gained(r)) continue;
            if (hit) {
                let found = null;
                for (let k = 0; k < hit.entries.length && !found; k++) {
                    const en = hit.entries[k];
                    if (en.isIntersecting && (en.target === el || en.target.contains(el))) found = en;
                }
                if (found) {
                    // the record belongs to the element that the observer watches: its box starts the animation
                    const subject = found.target;
                    const e = entryOf(subject);
                    const rec = makeIo(hit.cfg, found.intersectionRatio, 0);
                    if (better(e.io, rec)) e.io = rec;
                    continue;
                }
            }
            // the class is changed a moment after the callback (timer, framework re-render)
            let linked = false;
            for (let s = el, k = 0; s && k < 4 && !linked; s = s.parentElement, k++) {
                const h = lastHit.get(s);
                if (!h) continue;
                const age = performance.now() - h.time;
                if (age > 1500 || parseFloat(bottomMargin(h.cfg)) > 0) continue;
                const e = entryOf(s);
                if (!e.late) e.late = makeIo(h.cfg, h.ratio, age > 60 ? age : 0);
                linked = true;
            }
            if (!linked) byPosition(el);
        }
    };
    const flush = function () {
        if (mo) handle(mo.takeRecords(), null);
    };
    try {
        mo = new MutationObserver(function (list) {
            try { handle(list, null); } catch (e) { }
        });
        mo.observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'data-inview', 'data-visible', 'data-animated'] });
    } catch (e) { }
    W.addEventListener('scroll', function () { lastScroll = performance.now(); }, { capture: true, passive: true });

    const Native = W.IntersectionObserver;
    if (Native) {
        const configs = new WeakMap();
        try {
            W.IntersectionObserver = new Proxy(Native, {
                construct: function (target, args, newTarget) {
                    const cb = args[0];
                    if (typeof cb !== 'function') return Reflect.construct(target, args, newTarget);
                    const cfg = { m: '0px', t: [0] };
                    const wrapped = function (entries) {
                        try { flush(); } catch (e) { }
                        try {
                            return cb.apply(this, arguments);
                        } finally {
                            try {
                                const now = performance.now();
                                entries.forEach(function (en) {
                                    if (en.isIntersecting) lastHit.set(en.target, { cfg: cfg, ratio: en.intersectionRatio, time: now });
                                });
                                handle(mo.takeRecords(), { cfg: cfg, entries: entries });
                            } catch (e) { }
                        }
                    };
                    const passed = Array.prototype.slice.call(args);
                    passed[0] = wrapped;
                    const obs = Reflect.construct(target, passed, newTarget);
                    try {
                        cfg.m = obs.rootMargin;
                        cfg.t = Array.prototype.slice.call(obs.thresholds);
                        configs.set(obs, cfg);
                    } catch (e) { }
                    return obs;
                }
            });
        } catch (e) { }
    }

    W[KEY] = {
        early: early,
        // small virtual steps between two positions of the worker's sweep: measures the blocks that no observer record covers (scroll listeners)
        sweep: async function (from, to, vh, move, raf) {
            sweepUntil = performance.now() + 60000;
            fine = false;
            if (fineSpent >= FINE_MS || !(to > from)) return;
            const t0 = performance.now();
            const step = Math.max(24, Math.round(vh * 0.04));
            for (let v = from; v < to && fineSpent + (performance.now() - t0) < FINE_MS;) {
                sweepStep = Math.min(step, to - v);
                v += sweepStep;
                fine = true;
                move(v);
                await raf();
                await raf();
                flush();
                fine = false;
            }
            fineSpent += performance.now() - t0;
        },
        // a reveal made with a CSS transition: the same duration, delay and easing, written as keyframes
        transitions: function (el, props, from, to) {
            try {
                const cs = getComputedStyle(el);
                const split = function (s) {
                    const out = [];
                    let depth = 0, cur = '';
                    for (let i = 0; i < s.length; i++) {
                        const ch = s.charAt(i);
                        if (ch === '(') depth++;
                        else if (ch === ')') depth--;
                        if (ch === ',' && depth === 0) {
                            out.push(cur.trim());
                            cur = '';
                        } else cur += ch;
                    }
                    out.push(cur.trim());
                    return out;
                };
                const sec = function (s) {
                    const v = parseFloat(s);
                    if (!isFinite(v)) return 0;
                    return /ms$/.test(s) ? v / 1000 : v;
                };
                // a block that has its own finite CSS animation below the first screen is replayed by that animation
                const own = split(cs.animationName);
                const its = split(cs.animationIterationCount);
                const finite = own.some(function (n, i) { return n !== 'none' && n.indexOf('__mht_') !== 0 && its[i % its.length] !== 'infinite'; });
                if (finite && el.getBoundingClientRect().top + W.scrollY >= W.innerHeight * 0.95) return [];
                const tp = split(cs.transitionProperty), td = split(cs.transitionDuration), tl = split(cs.transitionDelay), tf = split(cs.transitionTimingFunction);
                const val = function (s, p) {
                    if (p.k === 't') return s.e[p.j] || 'initial';
                    return s.x[p.name] || (s.cx && s.cx[p.name]) || 'unset';
                };
                const groups = new Map();
                const instant = [];
                let covered = 0;
                props.forEach(function (p) {
                    let at = -1;
                    tp.forEach(function (n, i) {
                        if (n === 'all' || n === p.name || (n.length > 2 && p.name.indexOf(n + '-') === 0)) at = i;
                    });
                    const dur = at < 0 ? 0 : sec(td[at % td.length]);
                    if (!(dur > 0)) {
                        instant.push(p);
                        return;
                    }
                    const g = { dur: dur + 's', del: sec(tl[at % tl.length]) + 's', tim: tf[at % tf.length], props: [] };
                    const k = g.dur + '|' + g.del + '|' + g.tim;
                    if (!groups.has(k)) groups.set(k, g);
                    groups.get(k).props.push(p);
                    if (p.name !== 'visibility' && p.name !== 'display' && p.name !== 'z-index') covered++;
                });
                if (!covered) return null;
                const list = Array.from(groups.values());
                if (instant.length) list.push({ dur: '0.001s', del: '0s', tim: 'linear', props: instant });
                return list.map(function (g) {
                    const decl = function (s) {
                        return g.props.map(function (p) { return p.name + ':' + val(s, p) + ';'; }).join('');
                    };
                    return { dur: g.dur, del: g.del, tim: g.tim, body: '/*tt*/0%{' + decl(from) + '}100%{' + decl(to) + '}' };
                });
            } catch (e) {
                return null;
            }
        },
        // writes the records into temporary attributes, the worker's own (isolated) world reads them
        publish: function () {
            flush();
            sweepUntil = 0;
            fine = false;
            fineSpent = 0;
            let io = 0, pos = 0;
            const all = document.getElementsByTagName('*');
            for (let i = 0; i < all.length; i++) {
                const d = data.get(all[i]);
                if (!d) continue;
                const rec = d.io || d.late || (d.px !== null ? { px: d.px } : null);
                if (!rec) continue;
                if (rec.px === undefined) io++; else pos++;
                all[i].setAttribute(OUT, JSON.stringify(rec));
            }
            return { early: early, observer: io, position: pos };
        }
    };
})();
