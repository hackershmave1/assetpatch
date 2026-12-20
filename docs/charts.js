/* Tiny dependency-free SVG chart helpers for the AssetPatch dashboard. */
(function (root) {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  const fmtDay = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  /* Smooth path through points (Catmull-Rom converted to cubic Bezier, clamped to avoid overshoot). */
  function smoothPath(pts) {
    if (pts.length < 3) return pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const ys = pts.map((p) => p[1]);
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    const cl = (v) => Math.max(lo, Math.min(hi, v));
    let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, cl(p1[1] + (p2[1] - p0[1]) / 6)];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, cl(p2[1] - (p3[1] - p1[1]) / 6)];
      d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return d;
  }

  function sparkline(points, opts) {
    const o = Object.assign({ w: 120, h: 34, color: css('--accent'), fill: true }, opts);
    if (!points.length) return '';
    const vs = points.map((p) => p.v);
    const min = Math.min(...vs);
    const max = Math.max(...vs);
    const span = max - min || 1;
    const xy = points.map((p, i) => [(i / (points.length - 1 || 1)) * o.w, o.h - 2 - ((p.v - min) / span) * (o.h - 4)]);
    const d = smoothPath(xy);
    const id = 'g' + Math.random().toString(36).slice(2, 8);
    return `<svg class="spark" width="${o.w}" height="${o.h}" viewBox="0 0 ${o.w} ${o.h}" aria-hidden="true">
      <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${o.color}" stop-opacity="0.25"/><stop offset="1" stop-color="${o.color}" stop-opacity="0"/></linearGradient></defs>
      ${o.fill ? `<path d="${d} L ${o.w} ${o.h} L 0 ${o.h} Z" fill="url(#${id})"/>` : ''}
      <path d="${d}" fill="none" stroke="${o.color}" stroke-width="1.6" stroke-linejoin="round"/>
    </svg>`;
  }

  /* Multi-series time chart. series: [{name, color, points:[{t,v}], area, dash, axis:'left'|'right'}] */
  function timeChart(series, opts) {
    const o = Object.assign({ w: 640, h: 220, pad: { l: 44, r: 44, t: 12, b: 26 }, yFmt: (v) => v, y2Fmt: (v) => v, markers: [] }, opts);
    const W = o.w - o.pad.l - o.pad.r;
    const H = o.h - o.pad.t - o.pad.b;
    const all = series.flatMap((s) => s.points);
    if (!all.length) return '<div class="empty">No data yet</div>';
    const t0 = Math.min(...all.map((p) => p.t));
    const t1 = Math.max(...all.map((p) => p.t));
    const left = series.filter((s) => s.axis !== 'right');
    const right = series.filter((s) => s.axis === 'right');
    const maxL = o.yMax || niceMax(Math.max(1, ...left.flatMap((s) => s.points.map((p) => p.v))));
    const maxR = o.y2Max || niceMax(Math.max(1, ...right.flatMap((s) => s.points.map((p) => p.v))));
    const x = (t) => o.pad.l + ((t - t0) / (t1 - t0 || 1)) * W;
    const yL = (v) => o.pad.t + H - (v / maxL) * H;
    const yR = (v) => o.pad.t + H - (v / maxR) * H;
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const yy = o.pad.t + (H * i) / 4;
      g += `<line class="grid-line" x1="${o.pad.l}" x2="${o.pad.l + W}" y1="${yy}" y2="${yy}"/>`;
      g += `<text x="${o.pad.l - 6}" y="${yy + 4}" text-anchor="end">${esc(o.yFmt(maxL * (1 - i / 4)))}</text>`;
      if (right.length) g += `<text x="${o.pad.l + W + 6}" y="${yy + 4}">${esc(o.y2Fmt(maxR * (1 - i / 4)))}</text>`;
    }
    const ticks = 6;
    for (let i = 0; i <= ticks; i++) {
      const t = t0 + ((t1 - t0) * i) / ticks;
      g += `<text x="${x(t)}" y="${o.h - 6}" text-anchor="middle">${esc(fmtDay(t))}</text>`;
    }
    for (const m of o.markers) {
      g += `<line x1="${x(m.t)}" x2="${x(m.t)}" y1="${o.pad.t}" y2="${o.pad.t + H}" stroke="${m.color || css('--muted')}" stroke-dasharray="3 3"/>`;
      g += `<text x="${x(m.t) + 4}" y="${o.pad.t + 10}" class="label-2">${esc(m.label)}</text>`;
    }
    for (const s of series) {
      const y = s.axis === 'right' ? yR : yL;
      const pts = s.points.map((p) => [x(p.t), y(p.v)]);
      const d = s.step ? pts.map((p, i) => (i ? `H${p[0].toFixed(1)} V${p[1].toFixed(1)}` : `M${p[0].toFixed(1)} ${p[1].toFixed(1)}`)).join(' ') : smoothPath(pts);
      if (s.area) {
        const id = 'a' + Math.random().toString(36).slice(2, 8);
        g += `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity="0.18"/><stop offset="1" stop-color="${s.color}" stop-opacity="0.02"/></linearGradient></defs>`;
        g += `<path d="${d} L ${pts[pts.length - 1][0]} ${o.pad.t + H} L ${pts[0][0]} ${o.pad.t + H} Z" fill="url(#${id})"/>`;
      }
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.8" ${s.dash ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round"/>`;
      const last = pts[pts.length - 1];
      g += `<circle cx="${last[0]}" cy="${last[1]}" r="3.5" fill="${s.color}"/>`;
    }
    return `<svg viewBox="0 0 ${o.w} ${o.h}" width="100%" role="img">${g}</svg>`;
  }

  function donut(parts, opts) {
    const o = Object.assign({ size: 160, thickness: 22, center: '', sub: '' }, opts);
    const total = parts.reduce((s, p) => s + p.value, 0) || 1;
    const r = o.size / 2 - o.thickness / 2;
    const c = 2 * Math.PI * r;
    let off = 0;
    let arcs = '';
    for (const p of parts) {
      const len = (p.value / total) * c;
      if (p.value > 0) arcs += `<circle r="${r}" cx="${o.size / 2}" cy="${o.size / 2}" fill="none" stroke="${p.color}" stroke-width="${o.thickness}" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-off}" transform="rotate(-90 ${o.size / 2} ${o.size / 2})"><title>${esc(p.label)}: ${p.value}</title></circle>`;
      off += len;
    }
    return `<svg viewBox="0 0 ${o.size} ${o.size}" width="${o.size}" height="${o.size}">
      <circle r="${r}" cx="${o.size / 2}" cy="${o.size / 2}" fill="none" stroke="${css('--panel-2')}" stroke-width="${o.thickness}"/>
      ${arcs}
      <text x="50%" y="47%" text-anchor="middle" class="label-strong" style="font-size:26px">${esc(o.center)}</text>
      <text x="50%" y="62%" text-anchor="middle">${esc(o.sub)}</text>
    </svg>`;
  }

  /* Horizontal stacked bars. rows: [{label, parts:[{value,color,label}]}] */
  function hStack(rows, opts) {
    const o = Object.assign({ w: 560, rowH: 26, labelW: 150, valueW: 40 }, opts);
    const max = Math.max(1, ...rows.map((r) => r.parts.reduce((s, p) => s + p.value, 0)));
    const W = o.w - o.labelW - o.valueW;
    const h = rows.length * o.rowH + 4;
    let g = '';
    rows.forEach((r, i) => {
      const y = i * o.rowH + 4;
      g += `<text x="${o.labelW - 8}" y="${y + o.rowH / 2 + 2}" text-anchor="end" class="label-2">${esc(r.label)}</text>`;
      let x = o.labelW;
      let total = 0;
      for (const p of r.parts) {
        const w = (p.value / max) * W;
        if (w > 0) g += `<rect x="${x}" y="${y + 4}" width="${Math.max(0, w - 1)}" height="${o.rowH - 10}" rx="3" fill="${p.color}"><title>${esc(r.label)} - ${esc(p.label)}: ${p.value}</title></rect>`;
        x += w;
        total += p.value;
      }
      g += `<text x="${x + 6}" y="${y + o.rowH / 2 + 2}" class="label-strong">${r.valueLabel != null ? esc(r.valueLabel) : total}</text>`;
    });
    return `<svg viewBox="0 0 ${o.w} ${h}" width="100%">${g}</svg>`;
  }

  /* Vertical bars with optional target line. bars: [{label, value, color, target}] */
  function vBars(bars, opts) {
    const o = Object.assign({ w: 460, h: 220, pad: { l: 44, r: 10, t: 18, b: 28 }, yFmt: (v) => v }, opts);
    const W = o.w - o.pad.l - o.pad.r;
    const H = o.h - o.pad.t - o.pad.b;
    const max = o.yMax || niceMax(Math.max(1, ...bars.map((b) => Math.max(b.value || 0, b.target || 0))));
    const bw = W / bars.length;
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const yy = o.pad.t + (H * i) / 4;
      g += `<line class="grid-line" x1="${o.pad.l}" x2="${o.pad.l + W}" y1="${yy}" y2="${yy}"/><text x="${o.pad.l - 6}" y="${yy + 4}" text-anchor="end">${esc(o.yFmt(max * (1 - i / 4)))}</text>`;
    }
    bars.forEach((b, i) => {
      const x = o.pad.l + i * bw + bw * 0.18;
      const w = bw * 0.64;
      const v = b.value || 0;
      const y = o.pad.t + H - (v / max) * H;
      g += `<rect x="${x}" y="${y}" width="${w}" height="${o.pad.t + H - y}" rx="4" fill="${b.color}"><title>${esc(b.label)}: ${esc(b.title || o.yFmt(v))}</title></rect>`;
      if (b.valueLabel !== '') g += `<text x="${x + w / 2}" y="${y - 4}" text-anchor="middle" class="label-strong">${esc(b.valueLabel != null ? b.valueLabel : o.yFmt(v))}</text>`;
      if (b.target != null) {
        const ty = o.pad.t + H - (b.target / max) * H;
        g += `<line x1="${x - 4}" x2="${x + w + 4}" y1="${ty}" y2="${ty}" stroke="${css('--text')}" stroke-width="2" stroke-dasharray="4 3"><title>Target ${esc(o.yFmt(b.target))}</title></line>`;
      }
      g += `<text x="${x + w / 2}" y="${o.h - 8}" text-anchor="middle">${esc(b.label)}</text>`;
    });
    return `<svg viewBox="0 0 ${o.w} ${o.h}" width="100%">${g}</svg>`;
  }

  root.Charts = { esc, css, smoothPath, sparkline, timeChart, donut, hStack, vBars, niceMax, fmtDay };
})(window);
