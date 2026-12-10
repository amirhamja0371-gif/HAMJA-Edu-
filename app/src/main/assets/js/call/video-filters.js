/* ============================================================================
   Hamja Edu — Real-time WebGL Video Filter, Beauty, Color & Background Engine
   100% Free, Zero Proprietary Assets, Battery-Safe Bypass, Android WebView Ready
   ============================================================================ */
(function (global) {
    'use strict';

    var STORE_FAVS_KEY = 'sc_vf_favs_v1';
    var STORE_LAST_KEY = 'sc_vf_last_v1';
    var MEDIAPIPE_CACHE = 'hamja-mediapipe-v1';

    var FILTER_DEFS = [
        // None
        { id: 'none', cat: 'none', bn: 'আসল', en: 'Original', shaderMode: 0, badge: '' },

        // Beauty
        { id: 'natural_glow', cat: 'beauty', bn: 'ন্যাচারাল গ্লো', en: 'Natural Glow', shaderMode: 1, smooth: 0.42, glow: 0.35, warm: 0.14, bright: 0.08, previewCss: 'brightness(1.07) contrast(1.03) saturate(1.1) sepia(0.08)' },
        { id: 'smooth_skin', cat: 'beauty', bn: 'স্মুথ স্কিন', en: 'Smooth Skin', shaderMode: 2, smooth: 0.72, glow: 0.20, warm: 0.08, bright: 0.05, previewCss: 'brightness(1.04) contrast(0.98) saturate(1.04) blur(0.4px)' },
        { id: 'soft_focus', cat: 'beauty', bn: 'সফট ফোকাস', en: 'Soft Focus', shaderMode: 3, smooth: 0.55, glow: 0.50, warm: 0.06, bright: 0.06, previewCss: 'brightness(1.08) contrast(0.94) saturate(1.06)' },
        { id: 'bright_face', cat: 'beauty', bn: 'ব্রাইট ফেস', en: 'Bright Face', shaderMode: 4, smooth: 0.25, glow: 0.22, warm: 0.04, bright: 0.18, previewCss: 'brightness(1.16) contrast(1.05) saturate(1.05)' },
        { id: 'low_light', cat: 'beauty', bn: 'লো-লাইট বুস্ট', en: 'Low-Light Boost', shaderMode: 5, smooth: 0.35, glow: 0.15, warm: 0.05, bright: 0.26, previewCss: 'brightness(1.25) contrast(1.08) saturate(1.02)' },

        // Color
        { id: 'warm_sunset', cat: 'color', bn: 'ওয়ার্ম সানসেট', en: 'Warm Sunset', shaderMode: 10, previewCss: 'sepia(0.24) saturate(1.32) brightness(1.05) hue-rotate(-8deg)' },
        { id: 'cool_breeze', cat: 'color', bn: 'কুল ব্রিজ', en: 'Cool Breeze', shaderMode: 11, previewCss: 'saturate(1.12) brightness(1.03) hue-rotate(12deg)' },
        { id: 'vivid', cat: 'color', bn: 'ভিভিড', en: 'Vivid', shaderMode: 12, previewCss: 'saturate(1.48) contrast(1.14) brightness(1.04)' },
        { id: 'pastel_dream', cat: 'color', bn: 'প্যাস্টেল ড্রিম', en: 'Pastel Dream', shaderMode: 13, previewCss: 'saturate(0.88) brightness(1.10) contrast(0.90) sepia(0.10)' },
        { id: 'teal_orange', cat: 'color', bn: 'সিনেমাটিক টিল-অরেঞ্জ', en: 'Teal & Orange', shaderMode: 14, previewCss: 'contrast(1.18) saturate(1.25) sepia(0.16)' },
        { id: 'golden_hour', cat: 'color', bn: 'গোল্ডেন আওয়ার', en: 'Golden Hour', shaderMode: 15, previewCss: 'sepia(0.30) saturate(1.38) brightness(1.07)' },
        { id: 'moody_dark', cat: 'color', bn: 'মুডি ডার্ক', en: 'Moody Dark', shaderMode: 16, previewCss: 'contrast(1.24) brightness(0.88) saturate(0.85)' },

        // Vintage
        { id: 'retro_90s', cat: 'vintage', bn: 'রেট্রো ৯০s', en: 'Retro 90s', shaderMode: 20, previewCss: 'sepia(0.28) contrast(1.08) saturate(0.92) brightness(1.02)' },
        { id: 'sepia', cat: 'vintage', bn: 'সেপিয়া', en: 'Sepia', shaderMode: 21, previewCss: 'sepia(0.75) contrast(1.08) brightness(0.98)' },
        { id: 'film_grain', cat: 'vintage', bn: 'ফিল্ম গ্রেইন', en: 'Film Grain', shaderMode: 22, previewCss: 'contrast(1.14) saturate(0.90) sepia(0.15)' },
        { id: 'polaroid', cat: 'vintage', bn: 'পোলারয়েড', en: 'Polaroid', shaderMode: 23, previewCss: 'contrast(1.10) brightness(1.06) sepia(0.22) saturate(1.12)' },
        { id: 'vignette', cat: 'vintage', bn: 'ভিনেট', en: 'Vignette', shaderMode: 24, previewCss: 'contrast(1.16) brightness(0.95) saturate(1.05)' },

        // B&W
        { id: 'noir', cat: 'bw', bn: 'নোয়ার', en: 'Noir', shaderMode: 30, previewCss: 'grayscale(1) contrast(1.38) brightness(0.95)' },
        { id: 'silver', cat: 'bw', bn: 'সিলভার', en: 'Silver', shaderMode: 31, previewCss: 'grayscale(1) contrast(1.10) brightness(1.07)' },

        // Background (requires Selfie Segmentation)
        { id: 'bg_blur_light', cat: 'background', bn: 'হালকা ব্লার', en: 'Light Blur', bgMode: 'blur_light', previewCss: 'blur(1.5px)' },
        { id: 'bg_blur_deep', cat: 'background', bn: 'গভীর ব্লার', en: 'Deep Blur', bgMode: 'blur_deep', previewCss: 'blur(3px)' },
        { id: 'bg_bookshelf', cat: 'background', bn: 'বইয়ের তাক', en: 'Bookshelf', bgMode: 'bookshelf', previewBg: 'linear-gradient(135deg,#78350F,#451A03)' },
        { id: 'bg_blue_grad', cat: 'background', bn: 'নীল গ্রেডিয়েন্ট', en: 'Blue Gradient', bgMode: 'blue_grad', previewBg: 'linear-gradient(135deg,#2563EB,#1E3A8A)' },
        { id: 'bg_warm_lamp', cat: 'background', bn: 'স্টাডি আলো', en: 'Study Lamp', bgMode: 'warm_lamp', previewBg: 'linear-gradient(135deg,#EA580C,#1E293B)' },
        { id: 'bg_white_desk', cat: 'background', bn: 'সাদা ডেস্ক', en: 'Clean Desk', bgMode: 'white_desk', previewBg: 'linear-gradient(135deg,#F8FAFC,#CBD5E1)' },
        { id: 'bg_solid_dark', cat: 'background', bn: 'ডার্ক স্টুডিও', en: 'Dark Studio', bgMode: 'solid_dark', previewBg: 'linear-gradient(135deg,#0F172A,#1E293B)' }
    ];

    var FILTER_MAP = {};
    FILTER_DEFS.forEach(function (d) { FILTER_MAP[d.id] = d; });

    var DEFAULT_ADJ = { brightness: 0, contrast: 0, warmth: 0, saturation: 0 };

    var state = {
        filterId: 'none',
        intensity: 75,
        adj: Object.assign({}, DEFAULT_ADJ),
        autoApply: true,
        favorites: [],

        attachedStream: null,
        rawTrack: null,
        facingMode: 'user',
        mirrorInput: true,
        paused: false,
        disposed: false,

        srcVideo: null,
        outCanvas: null,
        outStream: null,
        outTrack: null,
        usingProcessedTrack: false,

        gl: null,
        glProgram: null,
        glTex: null,
        glBgTex: null,
        glMaskTex: null,
        glBuf: null,
        glUniforms: null,
        glFailed: false,
        ctx2d: null,

        rafId: 0,
        lastFrameTs: 0,
        targetFps: 24,
        renderWidth: 480,
        renderHeight: 640,

        // Segmentation state
        segStatus: 'idle', // idle | loading | ready | unsupported | offline
        segInstance: null,
        segBusy: false,
        segLastRunTs: 0,
        segMaskCanvas: null,
        segMaskCtx: null,
        segPrevAlpha: null,
        segBlurCanvas: null,
        segBlurCtx: null,
        segBgCanvas: null,
        segLastBgId: '',
        segAvgMs: 0,
        segSamples: 0,

        // Preview thumbnails
        thumbTimer: 0,
        thumbTargets: null,
        thumbTmpCanvas: null,
        thumbTmpCtx: null,

        onTrackChanged: null,
        onStatusNotice: null
    };

    function loadPersistedPrefs() {
        try {
            var favRaw = localStorage.getItem(STORE_FAVS_KEY);
            if (favRaw) {
                var parsed = JSON.parse(favRaw);
                if (Array.isArray(parsed)) state.favorites = parsed.filter(function (id) { return !!FILTER_MAP[id]; });
            }
        } catch (e) {}
        try {
            var lastRaw = localStorage.getItem(STORE_LAST_KEY);
            if (lastRaw) {
                var last = JSON.parse(lastRaw);
                if (last && typeof last === 'object') {
                    if (typeof last.autoApply === 'boolean') state.autoApply = last.autoApply;
                    if (state.autoApply) {
                        if (last.filterId && FILTER_MAP[last.filterId]) {
                            // Never auto-restore heavy background filter at boot to protect battery/startup
                            state.filterId = FILTER_MAP[last.filterId].cat === 'background' ? 'none' : last.filterId;
                        }
                        if (typeof last.intensity === 'number') state.intensity = Math.max(0, Math.min(100, last.intensity));
                        if (last.adj && typeof last.adj === 'object') {
                            state.adj = {
                                brightness: clampAdj(last.adj.brightness),
                                contrast: clampAdj(last.adj.contrast),
                                warmth: clampAdj(last.adj.warmth),
                                saturation: clampAdj(last.adj.saturation)
                            };
                        }
                    }
                }
            }
        } catch (e) {}
    }

    function savePersistedPrefs() {
        try {
            localStorage.setItem(STORE_FAVS_KEY, JSON.stringify(state.favorites || []));
            localStorage.setItem(STORE_LAST_KEY, JSON.stringify({
                filterId: state.filterId,
                intensity: state.intensity,
                adj: state.adj,
                autoApply: state.autoApply
            }));
        } catch (e) {}
    }

    function clampAdj(v) {
        var n = Number(v || 0);
        if (!isFinite(n)) return 0;
        return Math.max(-50, Math.min(50, Math.round(n)));
    }

    function hasManualAdjustments() {
        var a = state.adj;
        return !!(a.brightness || a.contrast || a.warmth || a.saturation);
    }

    function isBypassActive() {
        if (state.paused) return true;
        return state.filterId === 'none' && !hasManualAdjustments();
    }

    function isLowEndDevice() {
        try {
            if (global.HamjaDataPolicy && typeof global.HamjaDataPolicy.isBasic === 'function' && global.HamjaDataPolicy.isBasic()) {
                return true;
            }
            var mem = navigator.deviceMemory || 4;
            var cores = navigator.hardwareConcurrency || 4;
            return mem <= 2 || cores <= 2;
        } catch (e) {
            return false;
        }
    }

    function canRunBackgroundEffects() {
        try {
            if (isLowEndDevice()) return false;
            if (typeof navigator !== 'undefined' && navigator.onLine === false && state.segStatus !== 'ready') {
                return false;
            }
            return typeof WebAssembly === 'object';
        } catch (e) {
            return false;
        }
    }

    // =========================================================================
    // 1. WebGL Shader Setup (Beauty, Color, Vintage, B&W + Manual Sliders)
    // =========================================================================
    var VERT_SRC = [
        'attribute vec2 a_pos;',
        'attribute vec2 a_uv;',
        'varying vec2 v_uv;',
        'uniform float u_mirror;',
        'void main() {',
        '  gl_Position = vec4(a_pos, 0.0, 1.0);',
        '  float ux = u_mirror > 0.5 ? (1.0 - a_uv.x) : a_uv.x;',
        '  v_uv = vec2(ux, a_uv.y);',
        '}'
    ].join('\n');

    var FRAG_SRC = [
        'precision mediump float;',
        'varying vec2 v_uv;',
        'uniform sampler2D u_tex;',
        'uniform vec2 u_texel;',
        'uniform int u_mode;',
        'uniform float u_intensity;',
        'uniform float u_smooth;',
        'uniform float u_glow;',
        'uniform float u_warmPreset;',
        'uniform float u_brightPreset;',
        'uniform float u_adjBright;',
        'uniform float u_adjContrast;',
        'uniform float u_adjWarmth;',
        'uniform float u_adjSat;',
        'uniform float u_time;',
        '',
        'float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }',
        '',
        'vec3 applySaturation(vec3 c, float sat) {',
        '  float l = luma(c);',
        '  return mix(vec3(l), c, sat);',
        '}',
        '',
        'vec3 smartSmooth(vec2 uv, vec3 center, float amt) {',
        '  vec2 o = u_texel * 2.2;',
        '  vec3 c1 = texture2D(u_tex, clamp(uv + vec2( o.x, 0.0), 0.002, 0.998)).rgb;',
        '  vec3 c2 = texture2D(u_tex, clamp(uv + vec2(-o.x, 0.0), 0.002, 0.998)).rgb;',
        '  vec3 c3 = texture2D(u_tex, clamp(uv + vec2(0.0,  o.y), 0.002, 0.998)).rgb;',
        '  vec3 c4 = texture2D(u_tex, clamp(uv + vec2(0.0, -o.y), 0.002, 0.998)).rgb;',
        '  float w1 = exp(-dot(c1 - center, c1 - center) * 32.0);',
        '  float w2 = exp(-dot(c2 - center, c2 - center) * 32.0);',
        '  float w3 = exp(-dot(c3 - center, c3 - center) * 32.0);',
        '  float w4 = exp(-dot(c4 - center, c4 - center) * 32.0);',
        '  float sum = 1.0 + w1 + w2 + w3 + w4;',
        '  vec3 avg = (center + c1*w1 + c2*w2 + c3*w3 + c4*w4) / sum;',
        '  // Slight bias toward skin tones so eyes/hair stay crisp',
        '  float skinWeight = clamp((center.r - center.b) * 3.0 + 0.35, 0.25, 1.0);',
        '  return mix(center, avg, clamp(amt * skinWeight, 0.0, 0.85));',
        '}',
        '',
        'float rand2d(vec2 co) {',
        '  return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);',
        '}',
        '',
        'void main() {',
        '  vec3 orig = texture2D(u_tex, v_uv).rgb;',
        '  vec3 col = orig;',
        '  float distCenter = distance(v_uv, vec2(0.5, 0.48));',
        '',
        '  // Beauty modes 1..5',
        '  if (u_mode >= 1 && u_mode <= 5) {',
        '    if (u_smooth > 0.01) {',
        '      col = smartSmooth(v_uv, col, u_smooth);',
        '    }',
        '    if (u_mode == 5) {',
        '      // Low-light boost: non-linear shadow lift',
        '      col = pow(max(col, 0.0), vec3(0.76));',
        '    }',
        '    if (u_mode == 4) {',
        '      // Radial face brightness lift',
        '      float faceSpot = smoothstep(0.68, 0.12, distCenter);',
        '      col += faceSpot * 0.09;',
        '    }',
        '    col += u_brightPreset * 0.35;',
        '    col.r += u_warmPreset * 0.08;',
        '    col.b -= u_warmPreset * 0.05;',
        '    if (u_glow > 0.01) {',
        '      vec3 soft = pow(max(col, 0.0), vec3(0.92));',
        '      col = mix(col, max(col, soft * 1.05), u_glow * 0.55);',
        '    }',
        '  }',
        '  // Color presets 10..16',
        '  else if (u_mode == 10) { // Warm Sunset',
        '    col.r = min(1.0, col.r * 1.12 + 0.04); col.g = min(1.0, col.g * 1.02); col.b *= 0.86;',
        '    col = applySaturation(col, 1.18);',
        '  } else if (u_mode == 11) { // Cool Breeze',
        '    col.r *= 0.90; col.g = min(1.0, col.g * 1.03); col.b = min(1.0, col.b * 1.14 + 0.03);',
        '    col = applySaturation(col, 1.08);',
        '  } else if (u_mode == 12) { // Vivid',
        '    col = (col - 0.5) * 1.16 + 0.52;',
        '    col = applySaturation(col, 1.42);',
        '  } else if (u_mode == 13) { // Pastel Dream',
        '    col = mix(col, vec3(0.96, 0.91, 0.95), 0.16);',
        '    col = (col - 0.5) * 0.88 + 0.54;',
        '    col = applySaturation(col, 0.92);',
        '  } else if (u_mode == 14) { // Teal & Orange',
        '    float l = luma(col);',
        '    vec3 shadows = vec3(0.0, 0.09, 0.14);',
        '    vec3 highs = vec3(0.14, 0.07, -0.04);',
        '    col += mix(shadows, highs, smoothstep(0.22, 0.78, l));',
        '    col = (col - 0.5) * 1.14 + 0.5;',
        '  } else if (u_mode == 15) { // Golden Hour',
        '    col.r = min(1.0, col.r * 1.15 + 0.05); col.g = min(1.0, col.g * 1.06 + 0.01); col.b *= 0.80;',
        '    col = applySaturation(col, 1.24);',
        '  } else if (u_mode == 16) { // Moody Dark',
        '    col = (col - 0.5) * 1.25 + 0.44;',
        '    col = applySaturation(col, 0.78);',
        '    col *= smoothstep(1.15, 0.32, distCenter);',
        '  }',
        '  // Vintage presets 20..24',
        '  else if (u_mode == 20) { // Retro 90s',
        '    col = col * 0.94 + vec3(0.04, 0.03, 0.06);',
        '    col = applySaturation(col, 0.88);',
        '    col.r += 0.04; col.b -= 0.03;',
        '  } else if (u_mode == 21) { // Sepia',
        '    float l = luma(col);',
        '    vec3 sep = vec3(l * 1.14 + 0.06, l * 0.96 + 0.02, l * 0.74);',
        '    col = mix(col, sep, 0.88);',
        '  } else if (u_mode == 22) { // Film Grain',
        '    float g = (rand2d(v_uv * 420.0 + u_time) - 0.5) * 0.09;',
        '    col = (col - 0.5) * 1.12 + 0.5 + g;',
        '    col = applySaturation(col, 0.88);',
        '  } else if (u_mode == 23) { // Polaroid',
        '    col = (col - 0.5) * 1.08 + 0.53;',
        '    col.r += 0.04; col.g += 0.02; col.b -= 0.05;',
        '    col *= smoothstep(1.18, 0.36, distCenter);',
        '  } else if (u_mode == 24) { // Vignette',
        '    col *= smoothstep(0.95, 0.28, distCenter);',
        '  }',
        '  // B&W presets 30..31',
        '  else if (u_mode == 30) { // Noir',
        '    float l = luma(col);',
        '    l = (l - 0.5) * 1.42 + 0.48;',
        '    col = vec3(l) * smoothstep(1.05, 0.30, distCenter);',
        '  } else if (u_mode == 31) { // Silver',
        '    float l = luma(col);',
        '    l = (l - 0.5) * 1.12 + 0.54;',
        '    col = vec3(l, l * 1.01, l * 1.03);',
        '  }',
        '',
        '  col = mix(orig, clamp(col, 0.0, 1.0), clamp(u_intensity, 0.0, 1.0));',
        '',
        '  // Manual stacked adjustments',
        '  col += u_adjBright * 0.36;',
        '  col = (col - 0.5) * (1.0 + u_adjContrast * 0.65) + 0.5;',
        '  col.r += u_adjWarmth * 0.16;',
        '  col.b -= u_adjWarmth * 0.16;',
        '  col = applySaturation(col, max(0.0, 1.0 + u_adjSat * 0.90));',
        '',
        '  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);',
        '}'
    ].join('\n');

    function compileShader(gl, type, src) {
        var sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            var err = gl.getShaderInfoLog(sh);
            gl.deleteShader(sh);
            throw new Error('Shader compile failed: ' + err);
        }
        return sh;
    }

    function initWebGL(canvas) {
        if (state.glFailed) return false;
        if (state.gl && state.glProgram) return true;
        try {
            var opts = { alpha: false, antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: false };
            var gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
            if (!gl) {
                state.glFailed = true;
                return false;
            }
            var vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
            var fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
            var prog = gl.createProgram();
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
                throw new Error('Program link failed');
            }
            gl.useProgram(prog);

            var quad = new Float32Array([
                -1, -1, 0, 1,
                 1, -1, 1, 1,
                -1,  1, 0, 0,
                 1,  1, 1, 0
            ]);
            var buf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

            var aPos = gl.getAttribLocation(prog, 'a_pos');
            var aUv = gl.getAttribLocation(prog, 'a_uv');
            gl.enableVertexAttribArray(aPos);
            gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
            gl.enableVertexAttribArray(aUv);
            gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

            var tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

            state.gl = gl;
            state.glProgram = prog;
            state.glBuf = buf;
            state.glTex = tex;
            state.glUniforms = {
                texel: gl.getUniformLocation(prog, 'u_texel'),
                mirror: gl.getUniformLocation(prog, 'u_mirror'),
                mode: gl.getUniformLocation(prog, 'u_mode'),
                intensity: gl.getUniformLocation(prog, 'u_intensity'),
                smooth: gl.getUniformLocation(prog, 'u_smooth'),
                glow: gl.getUniformLocation(prog, 'u_glow'),
                warmPreset: gl.getUniformLocation(prog, 'u_warmPreset'),
                brightPreset: gl.getUniformLocation(prog, 'u_brightPreset'),
                adjBright: gl.getUniformLocation(prog, 'u_adjBright'),
                adjContrast: gl.getUniformLocation(prog, 'u_adjContrast'),
                adjWarmth: gl.getUniformLocation(prog, 'u_adjWarmth'),
                adjSat: gl.getUniformLocation(prog, 'u_adjSat'),
                time: gl.getUniformLocation(prog, 'u_time')
            };
            return true;
        } catch (e) {
            state.glFailed = true;
            return false;
        }
    }

    function destroyWebGL() {
        try {
            if (state.gl) {
                var gl = state.gl;
                if (state.glTex) gl.deleteTexture(state.glTex);
                if (state.glBuf) gl.deleteBuffer(state.glBuf);
                if (state.glProgram) gl.deleteProgram(state.glProgram);
                var ext = gl.getExtension('WEBGL_lose_context');
                if (ext && typeof ext.loseContext === 'function') ext.loseContext();
            }
        } catch (e) {}
        state.gl = null;
        state.glProgram = null;
        state.glTex = null;
        state.glBuf = null;
        state.glUniforms = null;
    }

    // =========================================================================
    // 2. Virtual Background & Selfie Segmentation Engine (Lazy + Cached)
    // =========================================================================
    function buildVirtualBgCanvas(bgId, w, h) {
        if (!state.segBgCanvas) {
            state.segBgCanvas = document.createElement('canvas');
        }
        var c = state.segBgCanvas;
        if (c.width !== w || c.height !== h || state.segLastBgId !== bgId) {
            c.width = w;
            c.height = h;
            state.segLastBgId = bgId;
            var ctx = c.getContext('2d');
            if (!ctx) return c;
            if (bgId === 'blue_grad') {
                var g1 = ctx.createLinearGradient(0, 0, w, h);
                g1.addColorStop(0, '#1D4ED8');
                g1.addColorStop(0.55, '#1E3A8A');
                g1.addColorStop(1, '#0F172A');
                ctx.fillStyle = g1;
                ctx.fillRect(0, 0, w, h);
                // Soft bokeh orbs
                ctx.fillStyle = 'rgba(96,165,250,0.18)';
                ctx.beginPath(); ctx.arc(w * 0.2, h * 0.25, w * 0.22, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = 'rgba(249,115,22,0.12)';
                ctx.beginPath(); ctx.arc(w * 0.82, h * 0.78, w * 0.28, 0, Math.PI * 2); ctx.fill();
            } else if (bgId === 'warm_lamp') {
                var g2 = ctx.createRadialGradient(w * 0.75, h * 0.2, 10, w * 0.5, h * 0.5, w * 0.9);
                g2.addColorStop(0, '#FDBA74');
                g2.addColorStop(0.35, '#9A3412');
                g2.addColorStop(1, '#1E293B');
                ctx.fillStyle = g2;
                ctx.fillRect(0, 0, w, h);
            } else if (bgId === 'white_desk') {
                var g3 = ctx.createLinearGradient(0, 0, 0, h);
                g3.addColorStop(0, '#F8FAFC');
                g3.addColorStop(0.68, '#E2E8F0');
                g3.addColorStop(1, '#CBD5E1');
                ctx.fillStyle = g3;
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = 'rgba(37,99,235,0.08)';
                ctx.fillRect(0, h * 0.72, w, 4);
            } else if (bgId === 'bookshelf') {
                ctx.fillStyle = '#3B2314';
                ctx.fillRect(0, 0, w, h);
                var shelfColors = ['#2563EB', '#EA580C', '#0F766E', '#B45309', '#4338CA', '#DC2626', '#D97706'];
                for (var row = 0; row < 4; row++) {
                    var sy = Math.floor(h * (0.18 + row * 0.22));
                    ctx.fillStyle = '#24140B';
                    ctx.fillRect(0, sy - Math.floor(h * 0.16), w, Math.floor(h * 0.16));
                    var bx = 12;
                    var idx = row * 3;
                    while (bx < w - 16) {
                        var bw = 16 + ((idx * 7) % 14);
                        var bh = Math.floor(h * (0.10 + ((idx * 3) % 5) * 0.01));
                        ctx.fillStyle = shelfColors[idx % shelfColors.length];
                        ctx.fillRect(bx, sy - bh, bw, bh);
                        ctx.fillStyle = 'rgba(255,255,255,0.18)';
                        ctx.fillRect(bx + 2, sy - bh + 6, bw - 4, 3);
                        bx += bw + 4;
                        idx++;
                    }
                    ctx.fillStyle = '#5C3A21';
                    ctx.fillRect(0, sy, w, 10);
                }
            } else {
                // solid_dark
                var g4 = ctx.createLinearGradient(0, 0, 0, h);
                g4.addColorStop(0, '#0F172A');
                g4.addColorStop(1, '#1E293B');
                ctx.fillStyle = g4;
                ctx.fillRect(0, 0, w, h);
            }
        }
        return c;
    }

    function ensureSegmentationLoaded() {
        if (state.segStatus === 'ready') return Promise.resolve(true);
        if (state.segStatus === 'unsupported') return Promise.resolve(false);
        if (!canRunBackgroundEffects()) {
            state.segStatus = 'unsupported';
            return Promise.resolve(false);
        }
        if (state.segStatus === 'loading' && state._segPromise) return state._segPromise;

        state.segStatus = 'loading';
        state._segPromise = new Promise(function (resolve) {
            try {
                if (typeof global.SelfieSegmentation === 'function') {
                    setupSelfieSegInstance(resolve);
                    return;
                }
                var scriptUrl = 'https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/selfie_segmentation.js';
                var timer = setTimeout(function () {
                    state.segStatus = 'offline';
                    resolve(false);
                }, 9000);
                var s = document.createElement('script');
                s.async = true;
                s.src = scriptUrl;
                s.onload = function () {
                    clearTimeout(timer);
                    setupSelfieSegInstance(resolve);
                };
                s.onerror = function () {
                    clearTimeout(timer);
                    state.segStatus = 'offline';
                    resolve(false);
                };
                document.head.appendChild(s);
            } catch (e) {
                state.segStatus = 'unsupported';
                resolve(false);
            }
        });
        return state._segPromise;
    }

    function setupSelfieSegInstance(resolve) {
        try {
            if (typeof global.SelfieSegmentation !== 'function') {
                state.segStatus = 'unsupported';
                resolve(false);
                return;
            }
            var seg = new global.SelfieSegmentation({
                locateFile: function (file) {
                    return 'https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation@0.1/' + file;
                }
            });
            seg.setOptions({ modelSelection: 1 });
            seg.onResults(function (results) {
                try {
                    if (!results || !results.segmentationMask) return;
                    if (!state.segMaskCanvas) {
                        state.segMaskCanvas = document.createElement('canvas');
                        state.segMaskCanvas.width = 256;
                        state.segMaskCanvas.height = 256;
                        state.segMaskCtx = state.segMaskCanvas.getContext('2d');
                    }
                    var mc = state.segMaskCtx;
                    mc.clearRect(0, 0, 256, 256);
                    mc.drawImage(results.segmentationMask, 0, 0, 256, 256);
                } catch (e) {}
            });
            state.segInstance = seg;
            state.segStatus = 'ready';
            resolve(true);
        } catch (e) {
            state.segStatus = 'unsupported';
            resolve(false);
        }
    }

    // =========================================================================
    // 3. Render Loop & Stream Management
    // =========================================================================
    function renderFrame(ts) {
        if (state.disposed || state.paused || isBypassActive()) {
            state.rafId = 0;
            return;
        }
        state.rafId = requestAnimationFrame(renderFrame);

        var minDelta = 1000 / Math.max(12, state.targetFps);
        if (ts - state.lastFrameTs < minDelta) return;
        state.lastFrameTs = ts;

        var vid = state.srcVideo;
        var out = state.outCanvas;
        if (!vid || !out || vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return;

        // Match aspect ratio dynamically up to 480x640 (battery-friendly)
        var maxSide = isLowEndDevice() ? 480 : 640;
        var vw = vid.videoWidth;
        var vh = vid.videoHeight;
        var scale = Math.min(1, maxSide / Math.max(vw, vh));
        var rw = Math.max(240, Math.round(vw * scale / 2) * 2);
        var rh = Math.max(240, Math.round(vh * scale / 2) * 2);
        if (out.width !== rw || out.height !== rh) {
            out.width = rw;
            out.height = rh;
            state.renderWidth = rw;
            state.renderHeight = rh;
        }

        var def = FILTER_MAP[state.filterId] || FILTER_MAP.none;

        // Background segmentation composition path (Canvas2D)
        if (def.cat === 'background' && state.segStatus === 'ready' && state.segInstance) {
            renderBackgroundFrame(vid, out, def, rw, rh, ts);
            return;
        }

        // Fast GPU WebGL path for Beauty / Color / Vintage / B&W / Adjustments
        if (!state.glFailed && initWebGL(out)) {
            var gl = state.gl;
            var u = state.glUniforms;
            gl.viewport(0, 0, rw, rh);
            gl.bindTexture(gl.TEXTURE_2D, state.glTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vid);

            gl.uniform2f(u.texel, 1.0 / rw, 1.0 / rh);
            gl.uniform1f(u.mirror, 0.0);
            gl.uniform1i(u.mode, def.shaderMode || 0);
            gl.uniform1f(u.intensity, Math.max(0, Math.min(1, state.intensity / 100)));
            gl.uniform1f(u.smooth, def.smooth || 0);
            gl.uniform1f(u.glow, def.glow || 0);
            gl.uniform1f(u.warmPreset, def.warm || 0);
            gl.uniform1f(u.brightPreset, def.bright || 0);
            gl.uniform1f(u.adjBright, (state.adj.brightness || 0) / 50);
            gl.uniform1f(u.adjContrast, (state.adj.contrast || 0) / 50);
            gl.uniform1f(u.adjWarmth, (state.adj.warmth || 0) / 50);
            gl.uniform1f(u.adjSat, (state.adj.saturation || 0) / 50);
            gl.uniform1f(u.time, (ts * 0.001) % 60.0);

            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            return;
        }

        // Safe Canvas2D fallback if WebGL context unavailable
        if (!state.ctx2d) {
            state.ctx2d = out.getContext('2d');
        }
        var ctx = state.ctx2d;
        if (ctx) {
            try {
                ctx.filter = buildCssFilterString(def);
                ctx.drawImage(vid, 0, 0, rw, rh);
                ctx.filter = 'none';
            } catch (e) {
                ctx.drawImage(vid, 0, 0, rw, rh);
            }
        }
    }

    function renderBackgroundFrame(vid, out, def, rw, rh, ts) {
        if (!state.segBusy && (ts - state.segLastRunTs) > 55) {
            state.segBusy = true;
            state.segLastRunTs = ts;
            var t0 = performance.now();
            Promise.resolve(state.segInstance.send({ image: vid })).then(function () {
                var dt = performance.now() - t0;
                state.segAvgMs = state.segAvgMs ? (state.segAvgMs * 0.8 + dt * 0.2) : dt;
                state.segSamples++;
                if (state.segSamples > 12 && state.segAvgMs > 85) {
                    // Auto-protect FPS on overburdened device
                    setFilter('none');
                    if (typeof state.onStatusNotice === 'function') {
                        state.onStatusNotice('bgSlowFallback');
                    }
                }
            }).catch(function () {}).finally(function () {
                state.segBusy = false;
            });
        }

        if (!state.ctx2d) state.ctx2d = out.getContext('2d');
        var ctx = state.ctx2d;
        if (!ctx) return;

        // 1. Draw background layer
        if (def.bgMode === 'blur_light' || def.bgMode === 'blur_deep') {
            if (!state.segBlurCanvas) state.segBlurCanvas = document.createElement('canvas');
            var bc = state.segBlurCanvas;
            var dw = Math.max(96, Math.round(rw / 4));
            var dh = Math.max(96, Math.round(rh / 4));
            if (bc.width !== dw || bc.height !== dh) { bc.width = dw; bc.height = dh; state.segBlurCtx = bc.getContext('2d'); }
            var bctx = state.segBlurCtx;
            bctx.filter = def.bgMode === 'blur_deep' ? 'blur(12px)' : 'blur(5px)';
            bctx.drawImage(vid, 0, 0, dw, dh);
            bctx.filter = 'none';
            ctx.drawImage(bc, 0, 0, rw, rh);
        } else {
            var bgC = buildVirtualBgCanvas(def.bgMode, rw, rh);
            ctx.drawImage(bgC, 0, 0, rw, rh);
        }

        // 2. Mask and draw sharp foreground subject
        if (state.segMaskCanvas) {
            if (!state.segPrevAlpha) state.segPrevAlpha = document.createElement('canvas');
            var fg = state.segPrevAlpha;
            if (fg.width !== rw || fg.height !== rh) { fg.width = rw; fg.height = rh; }
            var fctx = fg.getContext('2d');
            fctx.clearRect(0, 0, rw, rh);
            fctx.globalCompositeOperation = 'source-over';
            fctx.filter = 'blur(2px)';
            fctx.drawImage(state.segMaskCanvas, 0, 0, rw, rh);
            fctx.filter = 'none';
            fctx.globalCompositeOperation = 'source-in';
            fctx.drawImage(vid, 0, 0, rw, rh);
            fctx.globalCompositeOperation = 'source-over';
            ctx.drawImage(fg, 0, 0, rw, rh);
        } else {
            ctx.drawImage(vid, 0, 0, rw, rh);
        }
    }

    function buildCssFilterString(def) {
        var parts = [];
        if (def && def.previewCss && state.intensity > 0) parts.push(def.previewCss);
        var b = 1 + (state.adj.brightness || 0) / 140;
        var c = 1 + (state.adj.contrast || 0) / 120;
        var s = 1 + (state.adj.saturation || 0) / 100;
        if (Math.abs(b - 1) > 0.01) parts.push('brightness(' + b.toFixed(2) + ')');
        if (Math.abs(c - 1) > 0.01) parts.push('contrast(' + c.toFixed(2) + ')');
        if (Math.abs(s - 1) > 0.01) parts.push('saturate(' + s.toFixed(2) + ')');
        if (state.adj.warmth > 4) parts.push('sepia(' + ((state.adj.warmth / 100) * 0.45).toFixed(2) + ')');
        return parts.length ? parts.join(' ') : 'none';
    }

    function ensureRenderPipeline() {
        if (state.disposed) return;
        if (isBypassActive()) {
            stopRenderLoop();
            if (state.usingProcessedTrack && state.rawTrack && typeof state.onTrackChanged === 'function') {
                state.usingProcessedTrack = false;
                state.onTrackChanged(state.rawTrack, false);
            }
            return;
        }

        if (!state.srcVideo) {
            var v = document.createElement('video');
            v.muted = true;
            v.playsInline = true;
            v.autoplay = true;
            state.srcVideo = v;
        }
        if (state.attachedStream && state.srcVideo.srcObject !== state.attachedStream) {
            state.srcVideo.srcObject = state.attachedStream;
            state.srcVideo.play().catch(function () {});
        }
        if (!state.outCanvas) {
            state.outCanvas = document.createElement('canvas');
            state.outCanvas.width = state.renderWidth;
            state.outCanvas.height = state.renderHeight;
        }

        if (!state.outStream && typeof state.outCanvas.captureStream === 'function') {
            state.outStream = state.outCanvas.captureStream(state.targetFps);
            var tracks = state.outStream.getVideoTracks();
            state.outTrack = tracks && tracks[0] ? tracks[0] : null;
        }

        if (!state.rafId) {
            state.lastFrameTs = 0;
            state.rafId = requestAnimationFrame(renderFrame);
        }

        if (state.outTrack && !state.usingProcessedTrack && typeof state.onTrackChanged === 'function') {
            state.usingProcessedTrack = true;
            state.onTrackChanged(state.outTrack, true);
        }
    }

    function stopRenderLoop() {
        if (state.rafId) {
            cancelAnimationFrame(state.rafId);
            state.rafId = 0;
        }
    }

    // =========================================================================
    // 4. Live Mini Thumbnail Renderer (Runs ONLY when filter drawer open)
    // =========================================================================
    function startThumbPreviews(canvasMap) {
        stopThumbPreviews();
        state.thumbTargets = canvasMap || null;
        if (!state.thumbTargets) return;

        var drawOnce = function () {
            if (!state.thumbTargets || state.paused || state.disposed) return;
            var vid = state.srcVideo;
            if (!vid && state.attachedStream) {
                state.srcVideo = document.createElement('video');
                state.srcVideo.muted = true;
                state.srcVideo.playsInline = true;
                state.srcVideo.srcObject = state.attachedStream;
                state.srcVideo.play().catch(function () {});
                vid = state.srcVideo;
            }
            if (!vid || vid.readyState < 2 || !vid.videoWidth) return;

            if (!state.thumbTmpCanvas) {
                state.thumbTmpCanvas = document.createElement('canvas');
                state.thumbTmpCanvas.width = 64;
                state.thumbTmpCanvas.height = 64;
                state.thumbTmpCtx = state.thumbTmpCanvas.getContext('2d');
            }
            var tctx = state.thumbTmpCtx;
            var vw = vid.videoWidth;
            var vh = vid.videoHeight;
            var sq = Math.min(vw, vh);
            var sx = (vw - sq) * 0.5;
            var sy = (vh - sq) * 0.5;

            tctx.save();
            if (state.facingMode === 'user') {
                tctx.translate(64, 0);
                tctx.scale(-1, 1);
            }
            tctx.drawImage(vid, sx, sy, sq, sq, 0, 0, 64, 64);
            tctx.restore();

            Object.keys(state.thumbTargets).forEach(function (fid) {
                var c = state.thumbTargets[fid];
                if (!c || !c.getContext) return;
                var def = FILTER_MAP[fid];
                var ctx = c.getContext('2d');
                if (!ctx) return;
                ctx.clearRect(0, 0, c.width, c.height);
                if (def && def.previewBg && def.cat === 'background') {
                    var bgC = buildVirtualBgCanvas(def.bgMode, c.width, c.height);
                    ctx.drawImage(bgC, 0, 0, c.width, c.height);
                    ctx.save();
                    ctx.beginPath();
                    ctx.arc(c.width * 0.5, c.height * 0.58, c.width * 0.28, 0, Math.PI * 2);
                    ctx.clip();
                    ctx.drawImage(state.thumbTmpCanvas, 0, 0, c.width, c.height);
                    ctx.restore();
                } else {
                    try {
                        ctx.filter = (def && def.previewCss) ? def.previewCss : 'none';
                        ctx.drawImage(state.thumbTmpCanvas, 0, 0, c.width, c.height);
                        ctx.filter = 'none';
                    } catch (e) {
                        ctx.drawImage(state.thumbTmpCanvas, 0, 0, c.width, c.height);
                    }
                }
            });
        };

        drawOnce();
        state.thumbTimer = setInterval(drawOnce, isLowEndDevice() ? 900 : 500);
    }

    function stopThumbPreviews() {
        if (state.thumbTimer) {
            clearInterval(state.thumbTimer);
            state.thumbTimer = 0;
        }
        state.thumbTargets = null;
    }

    // =========================================================================
    // 5. Public Controls
    // =========================================================================
    function attachStream(stream, facingMode, onTrackChanged, onStatusNotice) {
        state.disposed = false;
        state.paused = false;
        state.attachedStream = stream || null;
        state.rawTrack = stream && stream.getVideoTracks ? (stream.getVideoTracks()[0] || null) : null;
        state.facingMode = facingMode || 'user';
        state.onTrackChanged = onTrackChanged || null;
        state.onStatusNotice = onStatusNotice || null;

        if (!state.srcVideo && stream) {
            state.srcVideo = document.createElement('video');
            state.srcVideo.muted = true;
            state.srcVideo.playsInline = true;
        }
        if (state.srcVideo) {
            state.srcVideo.srcObject = stream || null;
            if (stream) state.srcVideo.play().catch(function () {});
        }
        ensureRenderPipeline();
        return getActiveVideoTrack();
    }

    function getActiveVideoTrack() {
        if (!isBypassActive() && state.outTrack && state.usingProcessedTrack) {
            return state.outTrack;
        }
        return state.rawTrack;
    }

    function setFilter(filterId) {
        if (!FILTER_MAP[filterId]) filterId = 'none';
        var def = FILTER_MAP[filterId];

        if (def.cat === 'background') {
            if (!canRunBackgroundEffects()) {
                if (typeof state.onStatusNotice === 'function') state.onStatusNotice('bgLimited');
                return false;
            }
            ensureSegmentationLoaded().then(function (ok) {
                if (!ok) {
                    if (state.filterId === filterId) {
                        state.filterId = 'none';
                        ensureRenderPipeline();
                    }
                    if (typeof state.onStatusNotice === 'function') state.onStatusNotice('bgLimited');
                }
            });
        }

        state.filterId = filterId;
        savePersistedPrefs();
        ensureRenderPipeline();
        return true;
    }

    function setIntensity(val) {
        state.intensity = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
        savePersistedPrefs();
    }

    function setAdjustment(key, val) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_ADJ, key)) return;
        state.adj[key] = clampAdj(val);
        savePersistedPrefs();
        ensureRenderPipeline();
    }

    function resetAll() {
        state.filterId = 'none';
        state.intensity = 75;
        state.adj = Object.assign({}, DEFAULT_ADJ);
        savePersistedPrefs();
        ensureRenderPipeline();
    }

    function setAutoApply(flag) {
        state.autoApply = !!flag;
        savePersistedPrefs();
    }

    function toggleFavorite(filterId) {
        if (!FILTER_MAP[filterId] || filterId === 'none') return state.favorites;
        var idx = state.favorites.indexOf(filterId);
        if (idx === -1) state.favorites.push(filterId);
        else state.favorites.splice(idx, 1);
        savePersistedPrefs();
        return state.favorites.slice();
    }

    function pause() {
        state.paused = true;
        stopRenderLoop();
        stopThumbPreviews();
    }

    function resume() {
        state.paused = false;
        ensureRenderPipeline();
    }

    function dispose() {
        state.disposed = true;
        state.paused = true;
        stopRenderLoop();
        stopThumbPreviews();
        try {
            if (state.outTrack) state.outTrack.stop();
        } catch (e) {}
        try {
            if (state.srcVideo) {
                state.srcVideo.pause();
                state.srcVideo.srcObject = null;
            }
        } catch (e) {}
        try {
            if (state.segInstance && typeof state.segInstance.close === 'function') {
                state.segInstance.close();
            }
        } catch (e) {}
        destroyWebGL();
        state.attachedStream = null;
        state.rawTrack = null;
        state.outStream = null;
        state.outTrack = null;
        state.outCanvas = null;
        state.ctx2d = null;
        state.usingProcessedTrack = false;
        state.segInstance = null;
        state.segStatus = 'idle';
        state._segPromise = null;
        state.onTrackChanged = null;
        state.onStatusNotice = null;
    }

    function getState() {
        return {
            filterId: state.filterId,
            intensity: state.intensity,
            adj: Object.assign({}, state.adj),
            autoApply: state.autoApply,
            favorites: state.favorites.slice(),
            hasActiveEffect: state.filterId !== 'none' || hasManualAdjustments(),
            canBackground: canRunBackgroundEffects(),
            segStatus: state.segStatus,
            // Fun/AR face landmarks require heavy external MediaPipe FaceLandmarker WASM+model (>8MB, often >50ms/frame in Android WebView)
            // Automatically hidden for stability unless fast native-tier support is added in the future.
            funSupported: false,
            webglSupported: !state.glFailed
        };
    }

    loadPersistedPrefs();

    global.HamjaVideoFilters = {
        FILTERS: FILTER_DEFS,
        FILTER_MAP: FILTER_MAP,
        attachStream: attachStream,
        getActiveVideoTrack: getActiveVideoTrack,
        setFilter: setFilter,
        setIntensity: setIntensity,
        setAdjustment: setAdjustment,
        resetAll: resetAll,
        setAutoApply: setAutoApply,
        toggleFavorite: toggleFavorite,
        startThumbPreviews: startThumbPreviews,
        stopThumbPreviews: stopThumbPreviews,
        ensureSegmentationLoaded: ensureSegmentationLoaded,
        canRunBackgroundEffects: canRunBackgroundEffects,
        pause: pause,
        resume: resume,
        dispose: dispose,
        getState: getState
    };
})(window);
