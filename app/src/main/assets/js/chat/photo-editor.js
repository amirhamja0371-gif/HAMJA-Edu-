/* ==========================================================================
   Hamja Edu — Pre-send Chat Image Editor & Circular Avatar Cropper
   Pure HTML5 Canvas (zero external deps, low-RAM safe bitmap downscaling)
   ========================================================================== */
(function (global) {
    'use strict';

    var MAX_PHOTOS = 5;
    var WORK_MAX_DIM = 1600;
    var EXPORT_MAX_DIM = 1200;
    var EXPORT_QUALITY = 0.78;
    var AVATAR_SIZE = 512;

    function tr(key, fallback, vars) {
        if (global.HamjaI18n && typeof global.HamjaI18n.t === 'function') {
            var val = global.HamjaI18n.t(key, vars);
            if (val && val !== key) return val;
        }
        var out = fallback || key;
        if (vars) {
            Object.keys(vars).forEach(function (k) {
                out = out.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
            });
        }
        return out;
    }

    function escapeHtml(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function clamp(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    function showErrToast(msg) {
        if (global.HamjaCore && typeof global.HamjaCore.showToast === 'function') {
            global.HamjaCore.showToast(msg, 'err');
        }
    }

    // Load a File into a bounded offscreen working canvas (max WORK_MAX_DIM px) to protect WebView RAM
    function loadBoundedBitmap(file, maxDim) {
        maxDim = maxDim || WORK_MAX_DIM;
        return new Promise(function (resolve, reject) {
            if (!file) { reject(new Error('No file')); return; }
            var url = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () {
                try {
                    var nw = img.naturalWidth || img.width || 1;
                    var nh = img.naturalHeight || img.height || 1;
                    var scale = Math.min(1, maxDim / Math.max(nw, nh));
                    var w = Math.max(1, Math.round(nw * scale));
                    var h = Math.max(1, Math.round(nh * scale));
                    var c = document.createElement('canvas');
                    c.width = w;
                    c.height = h;
                    var cx = c.getContext('2d');
                    cx.drawImage(img, 0, 0, w, h);
                    URL.revokeObjectURL(url);
                    resolve({ canvas: c, width: w, height: h });
                } catch (err) {
                    URL.revokeObjectURL(url);
                    reject(err);
                }
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                reject(new Error('Decode failed'));
            };
            img.src = url;
        });
    }

    function buildFilterCss(filterKey, brightnessVal) {
        var bPct = clamp(100 + (Number(brightnessVal) || 0), 50, 160);
        if (filterKey === 'bright') {
            return 'brightness(' + Math.round(bPct * 1.16) + '%) saturate(108%)';
        }
        if (filterKey === 'contrast') {
            return 'brightness(' + bPct + '%) contrast(128%) saturate(112%)';
        }
        if (filterKey === 'bw') {
            return 'brightness(' + bPct + '%) grayscale(100%) contrast(110%)';
        }
        if (filterKey === 'warm') {
            return 'brightness(' + bPct + '%) sepia(28%) saturate(122%)';
        }
        return bPct === 100 ? 'none' : ('brightness(' + bPct + '%)');
    }

    // Apply pixel fallback for older Android WebViews if ctx.filter is ignored
    var supportsCtxFilter = (function () {
        try {
            var c = document.createElement('canvas');
            c.width = 2; c.height = 2;
            var cx = c.getContext('2d');
            return typeof cx.filter === 'string';
        } catch (e) {
            return false;
        }
    })();

    function applyPixelFilterFallback(ctx, w, h, filterKey, brightnessVal) {
        var bAdj = (Number(brightnessVal) || 0) * 1.4;
        if (filterKey === 'original' && !bAdj) return;
        try {
            var imgData = ctx.getImageData(0, 0, w, h);
            var d = imgData.data;
            for (var i = 0; i < d.length; i += 4) {
                var r = d[i], g = d[i + 1], b = d[i + 2];
                if (filterKey === 'bright') {
                    r *= 1.15; g *= 1.15; b *= 1.15;
                } else if (filterKey === 'contrast') {
                    r = (r - 128) * 1.25 + 128;
                    g = (g - 128) * 1.25 + 128;
                    b = (b - 128) * 1.25 + 128;
                } else if (filterKey === 'bw') {
                    var lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    r = g = b = lum;
                } else if (filterKey === 'warm') {
                    r = r * 1.08 + 14;
                    g = g * 1.02 + 4;
                    b = b * 0.90;
                }
                if (bAdj) {
                    r += bAdj; g += bAdj; b += bAdj;
                }
                d[i] = clamp(r, 0, 255);
                d[i + 1] = clamp(g, 0, 255);
                d[i + 2] = clamp(b, 0, 255);
            }
            ctx.putImageData(imgData, 0, 0);
        } catch (e) {}
    }

    function getTransformedDims(srcCanvas, rot) {
        var swap = (rot === 90 || rot === 270);
        return {
            w: swap ? srcCanvas.height : srcCanvas.width,
            h: swap ? srcCanvas.width : srcCanvas.height
        };
    }

    function renderTransformedBase(item, targetCanvas) {
        var dims = getTransformedDims(item.sourceCanvas, item.rot);
        targetCanvas.width = dims.w;
        targetCanvas.height = dims.h;
        var ctx = targetCanvas.getContext('2d');
        ctx.save();
        var cssFilter = buildFilterCss(item.filter, item.brightness);
        if (supportsCtxFilter) {
            ctx.filter = cssFilter;
        }
        ctx.translate(dims.w / 2, dims.h / 2);
        if (item.rot) ctx.rotate((item.rot * Math.PI) / 180);
        if (item.flipH) ctx.scale(-1, 1);
        ctx.drawImage(item.sourceCanvas, -item.sourceCanvas.width / 2, -item.sourceCanvas.height / 2);
        ctx.restore();
        if (!supportsCtxFilter) {
            applyPixelFilterFallback(ctx, dims.w, dims.h, item.filter, item.brightness);
        }

        // Draw pen strokes in transformed image coordinates
        if (item.strokes && item.strokes.length) {
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            item.strokes.forEach(function (st) {
                if (!st.points || st.points.length < 1) return;
                ctx.strokeStyle = st.color || '#FF3B30';
                ctx.lineWidth = Math.max(2, (st.size || 6) * (dims.w / 420));
                ctx.beginPath();
                st.points.forEach(function (pt, idx) {
                    var px = pt.x * dims.w;
                    var py = pt.y * dims.h;
                    if (idx === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                });
                if (st.points.length === 1) {
                    ctx.lineTo(st.points[0].x * dims.w + 0.1, st.points[0].y * dims.h + 0.1);
                }
                ctx.stroke();
            });
            ctx.restore();
        }

        // Draw text overlays in transformed image coordinates
        if (item.texts && item.texts.length) {
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            item.texts.forEach(function (tx) {
                if (!tx.text) return;
                var fontPx = Math.max(18, Math.round(dims.w * 0.065 * (tx.scale || 1)));
                ctx.font = '700 ' + fontPx + 'px system-ui, -apple-system, sans-serif';
                var px = tx.x * dims.w;
                var py = tx.y * dims.h;
                ctx.lineJoin = 'round';
                ctx.lineWidth = Math.max(3, fontPx * 0.14);
                ctx.strokeStyle = 'rgba(0,0,0,0.68)';
                ctx.strokeText(tx.text, px, py);
                ctx.fillStyle = tx.color || '#FFFFFF';
                ctx.fillText(tx.text, px, py);
            });
            ctx.restore();
        }
        return dims;
    }

    function exportEditedItem(item) {
        return new Promise(function (resolve, reject) {
            try {
                var full = document.createElement('canvas');
                var dims = renderTransformedBase(item, full);
                var cr = item.crop || { x: 0, y: 0, w: 1, h: 1 };
                var sx = Math.round(clamp(cr.x, 0, 0.95) * dims.w);
                var sy = Math.round(clamp(cr.y, 0, 0.95) * dims.h);
                var sw = Math.max(8, Math.round(clamp(cr.w, 0.05, 1 - cr.x) * dims.w));
                var sh = Math.max(8, Math.round(clamp(cr.h, 0.05, 1 - cr.y) * dims.h));

                var scale = Math.min(1, EXPORT_MAX_DIM / Math.max(sw, sh));
                var outW = Math.max(1, Math.round(sw * scale));
                var outH = Math.max(1, Math.round(sh * scale));

                var out = document.createElement('canvas');
                out.width = outW;
                out.height = outH;
                var octx = out.getContext('2d');
                octx.fillStyle = '#000000';
                octx.fillRect(0, 0, outW, outH);
                octx.drawImage(full, sx, sy, sw, sh, 0, 0, outW, outH);

                // Release intermediate buffer
                full.width = 1;
                full.height = 1;

                out.toBlob(function (blob) {
                    if (!blob) {
                        reject(new Error('toBlob failed'));
                        return;
                    }
                    var previewUrl = URL.createObjectURL(blob);
                    resolve({
                        blob: blob,
                        previewUrl: previewUrl,
                        width: outW,
                        height: outH,
                        caption: (item.caption || '').trim(),
                        viewOnce: !!(peState && peState.viewOnce)
                    });
                }, 'image/jpeg', EXPORT_QUALITY);
            } catch (err) {
                reject(err);
            }
        });
    }

    /* ======================================================================
       PART গ: Multi-Photo Chat Image Editor
       ====================================================================== */
    var peRoot = null;
    var peState = null;

    function ensurePhotoEditorDom() {
        if (peRoot) return peRoot;
        var wrap = document.createElement('div');
        wrap.id = 'scPhotoEditorModal';
        wrap.className = 'sc-pe-modal';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-hidden', 'true');
        wrap.innerHTML =
            '<div class="sc-pe-topbar">' +
                '<button type="button" class="sc-pe-icon-btn" id="scPeCancelBtn" aria-label="Cancel"><i class="fas fa-times"></i></button>' +
                '<div class="sc-pe-title" id="scPeTitle"></div>' +
                '<button type="button" class="sc-pe-send-btn" id="scPeSendBtn"><i class="fas fa-paper-plane"></i> <span id="scPeSendLabel"></span></button>' +
            '</div>' +
            '<div class="sc-pe-stage-wrap" id="scPeStageWrap">' +
                '<canvas id="scPeCanvas" class="sc-pe-canvas"></canvas>' +
                '<div class="sc-pe-text-prompt" id="scPeTextPrompt" style="display:none;">' +
                    '<div class="sc-pe-text-card">' +
                        '<label id="scPeTextPromptLbl"></label>' +
                        '<input type="text" id="scPeTextPromptInput" maxlength="80" autocomplete="off">' +
                        '<div class="sc-pe-color-row" id="scPeTextColorRow"></div>' +
                        '<div class="sc-pe-text-actions">' +
                            '<button type="button" class="sc-pe-btn-ghost" id="scPeTextCancelBtn"></button>' +
                            '<button type="button" class="sc-pe-btn-danger" id="scPeTextDelBtn" style="display:none;"></button>' +
                            '<button type="button" class="sc-pe-btn-primary" id="scPeTextOkBtn"></button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>' +
            '<div class="sc-pe-controls">' +
                '<div class="sc-pe-tool-panel" id="scPePanelCrop">' +
                    '<div class="sc-pe-chip-row" id="scPeRatioRow">' +
                        '<button type="button" class="sc-pe-chip active" data-ratio="free" id="scPeRatioFree"></button>' +
                        '<button type="button" class="sc-pe-chip" data-ratio="1:1">1:1</button>' +
                        '<button type="button" class="sc-pe-chip" data-ratio="4:3">4:3</button>' +
                        '<button type="button" class="sc-pe-chip" data-ratio="16:9">16:9</button>' +
                        '<button type="button" class="sc-pe-chip" data-ratio="3:4">3:4</button>' +
                    '</div>' +
                    '<div class="sc-pe-action-row">' +
                        '<button type="button" class="sc-pe-act-btn" id="scPeRotateBtn"><i class="fas fa-rotate-right"></i> <span id="scPeRotateLbl"></span></button>' +
                        '<button type="button" class="sc-pe-act-btn" id="scPeFlipBtn"><i class="fas fa-left-right"></i> <span id="scPeFlipLbl"></span></button>' +
                        '<button type="button" class="sc-pe-act-btn" id="scPeResetCropBtn"><i class="fas fa-arrows-rotate"></i> <span id="scPeResetLbl"></span></button>' +
                    '</div>' +
                '</div>' +
                '<div class="sc-pe-tool-panel" id="scPePanelFilter" style="display:none;">' +
                    '<div class="sc-pe-filter-strip" id="scPeFilterStrip"></div>' +
                    '<div class="sc-pe-slider-row">' +
                        '<span id="scPeBrightLbl"></span>' +
                        '<input type="range" id="scPeBrightRange" min="-40" max="40" value="0">' +
                    '</div>' +
                '</div>' +
                '<div class="sc-pe-tool-panel" id="scPePanelDraw" style="display:none;">' +
                    '<div class="sc-pe-color-row" id="scPeDrawColorRow"></div>' +
                    '<div class="sc-pe-slider-row">' +
                        '<span id="scPeBrushLbl"></span>' +
                        '<input type="range" id="scPeBrushRange" min="2" max="16" value="6">' +
                        '<button type="button" class="sc-pe-act-btn sm" id="scPeUndoDrawBtn"><i class="fas fa-undo"></i> <span id="scPeUndoLbl"></span></button>' +
                    '</div>' +
                '</div>' +
                '<div class="sc-pe-tool-panel" id="scPePanelText" style="display:none;">' +
                    '<div class="sc-pe-action-row">' +
                        '<button type="button" class="sc-pe-act-btn primary" id="scPeAddTextBtn"><i class="fas fa-font"></i> <span id="scPeAddTextLbl"></span></button>' +
                    '</div>' +
                '</div>' +
                '<div class="sc-pe-bottom-meta">' +
                    '<div class="sc-pe-thumb-strip" id="scPeThumbStrip"></div>' +
                    '<input type="file" id="scPeAddFileInput" accept="image/*" multiple style="display:none;">' +
                    '<div class="sc-pe-caption-row">' +
                        '<input type="text" id="scPeCaptionInput" class="sc-pe-caption-input" autocomplete="off">' +
                        '<button type="button" class="sc-pe-viewonce-btn" id="scPeViewOnceBtn" aria-pressed="false">' +
                            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 0 1 0 18"/><path d="M12 21a9 9 0 0 1 0-18" stroke-dasharray="2.4 3.2"/><path d="M10.5 9.5L12 8.2V16"/></svg>' +
                        '</button>' +
                    '</div>' +
                '</div>' +
                '<div class="sc-pe-tabs" id="scPeToolTabs">' +
                    '<button type="button" class="sc-pe-tab active" data-tool="crop"><i class="fas fa-crop-simple"></i><span id="scPeTabCropLbl"></span></button>' +
                    '<button type="button" class="sc-pe-tab" data-tool="filter"><i class="fas fa-wand-magic-sparkles"></i><span id="scPeTabFilterLbl"></span></button>' +
                    '<button type="button" class="sc-pe-tab" data-tool="draw"><i class="fas fa-pen"></i><span id="scPeTabDrawLbl"></span></button>' +
                    '<button type="button" class="sc-pe-tab" data-tool="text"><i class="fas fa-font"></i><span id="scPeTabTextLbl"></span></button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(wrap);
        peRoot = wrap;
        bindPhotoEditorEvents();
        return peRoot;
    }

    var COLORS = ['#FFFFFF', '#FF3B30', '#FFCC00', '#34C759', '#007AFF', '#AF52DE'];

    function refreshPhotoEditorLabels() {
        if (!peRoot) return;
        document.getElementById('scPeTitle').textContent = tr('photoEditor.title', 'ছবি এডিট করুন');
        document.getElementById('scPeRatioFree').textContent = tr('photoEditor.ratioFree', 'ফ্রি');
        document.getElementById('scPeRotateLbl').textContent = tr('photoEditor.rotate', 'ঘোরান');
        document.getElementById('scPeFlipLbl').textContent = tr('photoEditor.flip', 'উল্টান');
        document.getElementById('scPeResetLbl').textContent = tr('photoEditor.reset', 'রিসেট');
        document.getElementById('scPeBrightLbl').textContent = tr('photoEditor.brightness', 'উজ্জ্বলতা');
        document.getElementById('scPeBrushLbl').textContent = tr('photoEditor.brushSize', 'তুলির মাপ');
        document.getElementById('scPeUndoLbl').textContent = tr('photoEditor.undo', 'পিছনে');
        document.getElementById('scPeAddTextLbl').textContent = tr('photoEditor.addText', 'টেক্সট যোগ করুন');
        document.getElementById('scPeTabCropLbl').textContent = tr('photoEditor.toolCrop', 'ক্রপ');
        document.getElementById('scPeTabFilterLbl').textContent = tr('photoEditor.toolFilter', 'ফিল্টার');
        document.getElementById('scPeTabDrawLbl').textContent = tr('photoEditor.toolDraw', 'আঁকুন');
        document.getElementById('scPeTabTextLbl').textContent = tr('photoEditor.toolText', 'টেক্সট');
        document.getElementById('scPeCaptionInput').placeholder = tr('photoEditor.captionPlaceholder', 'ক্যাপশন লিখুন (ঐচ্ছিক)…');
        document.getElementById('scPeTextPromptLbl').textContent = tr('photoEditor.textPrompt', 'ছবির উপর লেখার জন্য টেক্সট দিন:');
        document.getElementById('scPeTextPromptInput').placeholder = tr('photoEditor.textPlaceholder', 'এখানে লিখুন…');
        document.getElementById('scPeTextCancelBtn').textContent = tr('app.cancel', 'বাতিল');
        document.getElementById('scPeTextDelBtn').textContent = tr('app.delete', 'ডিলিট');
        document.getElementById('scPeTextOkBtn').textContent = tr('app.ok', 'ঠিক আছে');

        var cancelBtn = document.getElementById('scPeCancelBtn');
        cancelBtn.setAttribute('aria-label', tr('app.cancel', 'বাতিল'));
        var voBtn = document.getElementById('scPeViewOnceBtn');
        if (voBtn) {
            var voTitle = tr('chat.viewOnceToggleTitle', 'একবার দেখুন (View once)');
            voBtn.setAttribute('title', voTitle);
            voBtn.setAttribute('aria-label', voTitle);
            var isVo = !!(peState && peState.viewOnce);
            voBtn.classList.toggle('active', isVo);
            voBtn.setAttribute('aria-pressed', isVo ? 'true' : 'false');
        }

        if (peState) {
            var count = peState.items.length;
            document.getElementById('scPeSendLabel').textContent = count > 1
                ? tr('photoEditor.sendCount', 'পাঠান ({n})', { n: count })
                : tr('photoEditor.send', 'পাঠান');
        }
    }

    function activeItem() {
        if (!peState || !peState.items.length) return null;
        return peState.items[peState.activeIdx] || peState.items[0];
    }

    function computeFitRect(imgW, imgH, boxW, boxH, pad) {
        var availW = Math.max(40, boxW - pad * 2);
        var availH = Math.max(40, boxH - pad * 2);
        var sc = Math.min(availW / imgW, availH / imgH);
        var dw = imgW * sc;
        var dh = imgH * sc;
        return {
            x: (boxW - dw) / 2,
            y: (boxH - dh) / 2,
            w: dw,
            h: dh
        };
    }

    function drawStage() {
        if (!peState || !peRoot) return;
        var item = activeItem();
        if (!item) return;
        var canvas = document.getElementById('scPeCanvas');
        var stage = document.getElementById('scPeStageWrap');
        var cw = stage.clientWidth || window.innerWidth || 360;
        var ch = stage.clientHeight || 360;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
            canvas.width = Math.round(cw * dpr);
            canvas.height = Math.round(ch * dpr);
        }

        // Rebuild cached base canvas if dirty (rot/flip/filter/brightness/strokes/texts changed)
        if (!item._baseCanvas || item._dirty) {
            item._baseCanvas = item._baseCanvas || document.createElement('canvas');
            renderTransformedBase(item, item._baseCanvas);
            item._dirty = false;
        }

        var ctx = canvas.getContext('2d');
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cw, ch);

        var imgW = item._baseCanvas.width;
        var imgH = item._baseCanvas.height;
        var rect = computeFitRect(imgW, imgH, cw, ch, 18);
        peState.stageRect = rect;

        ctx.drawImage(item._baseCanvas, rect.x, rect.y, rect.w, rect.h);

        // Draw crop overlay in crop tool OR dimmed preview if cropped in other tools
        var cr = item.crop;
        var cx0 = rect.x + cr.x * rect.w;
        var cy0 = rect.y + cr.y * rect.h;
        var cw0 = cr.w * rect.w;
        var ch0 = cr.h * rect.h;

        ctx.fillStyle = peState.tool === 'crop' ? 'rgba(0,0,0,0.58)' : 'rgba(0,0,0,0.45)';
        // 4 rects around crop box
        ctx.fillRect(rect.x, rect.y, rect.w, Math.max(0, cy0 - rect.y));
        ctx.fillRect(rect.x, cy0 + ch0, rect.w, Math.max(0, rect.y + rect.h - (cy0 + ch0)));
        ctx.fillRect(rect.x, cy0, Math.max(0, cx0 - rect.x), ch0);
        ctx.fillRect(cx0 + cw0, cy0, Math.max(0, rect.x + rect.w - (cx0 + cw0)), ch0);

        if (peState.tool === 'crop') {
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 2;
            ctx.strokeRect(cx0, cy0, cw0, ch0);

            // 3x3 rule of thirds grid
            ctx.strokeStyle = 'rgba(255,255,255,0.38)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx0 + cw0 / 3, cy0); ctx.lineTo(cx0 + cw0 / 3, cy0 + ch0);
            ctx.moveTo(cx0 + (cw0 * 2) / 3, cy0); ctx.lineTo(cx0 + (cw0 * 2) / 3, cy0 + ch0);
            ctx.moveTo(cx0, cy0 + ch0 / 3); ctx.lineTo(cx0 + cw0, cy0 + ch0 / 3);
            ctx.moveTo(cx0, cy0 + (ch0 * 2) / 3); ctx.lineTo(cx0 + cw0, cy0 + (ch0 * 2) / 3);
            ctx.stroke();

            // Corner L-brackets
            var bLen = 16;
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 3.5;
            ctx.beginPath();
            // TL
            ctx.moveTo(cx0, cy0 + bLen); ctx.lineTo(cx0, cy0); ctx.lineTo(cx0 + bLen, cy0);
            // TR
            ctx.moveTo(cx0 + cw0 - bLen, cy0); ctx.lineTo(cx0 + cw0, cy0); ctx.lineTo(cx0 + cw0, cy0 + bLen);
            // BL
            ctx.moveTo(cx0, cy0 + ch0 - bLen); ctx.lineTo(cx0, cy0 + ch0); ctx.lineTo(cx0 + bLen, cy0 + ch0);
            // BR
            ctx.moveTo(cx0 + cw0 - bLen, cy0 + ch0); ctx.lineTo(cx0 + cw0, cy0 + ch0); ctx.lineTo(cx0 + cw0, cy0 + ch0 - bLen);
            ctx.stroke();
        }
        ctx.restore();
    }

    function applyAspectRatio(item, ratioKey) {
        item.aspect = ratioKey || 'free';
        if (ratioKey === 'free') return;
        var dims = getTransformedDims(item.sourceCanvas, item.rot);
        var parts = ratioKey.split(':');
        var targetRatio = Number(parts[0]) / Number(parts[1]);
        if (!targetRatio || !isFinite(targetRatio)) return;
        // Convert visual ratio to normalized crop coordinates (normW * dims.w) / (normH * dims.h) = targetRatio
        var normW = 0.9;
        var normH = (normW * dims.w) / (targetRatio * dims.h);
        if (normH > 0.9) {
            normH = 0.9;
            normW = (normH * dims.h * targetRatio) / dims.w;
        }
        item.crop = {
            x: (1 - normW) / 2,
            y: (1 - normH) / 2,
            w: clamp(normW, 0.15, 1),
            h: clamp(normH, 0.15, 1)
        };
    }

    function renderFilterStrip() {
        var host = document.getElementById('scPeFilterStrip');
        var item = activeItem();
        if (!host || !item) return;
        var filters = [
            { key: 'original', label: tr('photoEditor.filterOriginal', 'আসল') },
            { key: 'bright', label: tr('photoEditor.filterBright', 'উজ্জ্বল') },
            { key: 'contrast', label: tr('photoEditor.filterContrast', 'কনট্রাস্ট') },
            { key: 'bw', label: tr('photoEditor.filterBW', 'সাদা-কালো') },
            { key: 'warm', label: tr('photoEditor.filterWarm', 'উষ্ণ') }
        ];
        // Tiny 48x48 thumbnail canvas
        var thumbSrc = document.createElement('canvas');
        thumbSrc.width = 48;
        thumbSrc.height = 48;
        var tx = thumbSrc.getContext('2d');
        tx.drawImage(item.sourceCanvas, 0, 0, 48, 48);

        host.innerHTML = '';
        filters.forEach(function (f) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sc-pe-filter-item' + (item.filter === f.key ? ' active' : '');
            var c = document.createElement('canvas');
            c.width = 48; c.height = 48;
            var cx = c.getContext('2d');
            if (supportsCtxFilter) cx.filter = buildFilterCss(f.key, 0);
            cx.drawImage(thumbSrc, 0, 0);
            if (!supportsCtxFilter) applyPixelFilterFallback(cx, 48, 48, f.key, 0);
            var span = document.createElement('span');
            span.textContent = f.label;
            btn.appendChild(c);
            btn.appendChild(span);
            btn.addEventListener('click', function () {
                item.filter = f.key;
                item._dirty = true;
                renderFilterStrip();
                drawStage();
            });
            host.appendChild(btn);
        });
    }

    function renderColorRows() {
        var drawRow = document.getElementById('scPeDrawColorRow');
        var textRow = document.getElementById('scPeTextColorRow');
        if (drawRow) {
            drawRow.innerHTML = '';
            COLORS.forEach(function (col) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'sc-pe-color-dot' + (peState.drawColor === col ? ' active' : '');
                b.style.background = col;
                b.setAttribute('aria-label', col);
                b.addEventListener('click', function () {
                    peState.drawColor = col;
                    renderColorRows();
                });
                drawRow.appendChild(b);
            });
        }
        if (textRow) {
            textRow.innerHTML = '';
            COLORS.forEach(function (col) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'sc-pe-color-dot' + (peState.textColor === col ? ' active' : '');
                b.style.background = col;
                b.setAttribute('aria-label', col);
                b.addEventListener('click', function () {
                    peState.textColor = col;
                    renderColorRows();
                });
                textRow.appendChild(b);
            });
        }
    }

    function renderThumbStrip() {
        var strip = document.getElementById('scPeThumbStrip');
        if (!strip || !peState) return;
        strip.innerHTML = '';
        peState.items.forEach(function (it, idx) {
            var wrap = document.createElement('div');
            wrap.className = 'sc-pe-thumb' + (idx === peState.activeIdx ? ' active' : '');
            var c = document.createElement('canvas');
            c.width = 44; c.height = 44;
            var cx = c.getContext('2d');
            cx.drawImage(it.sourceCanvas, 0, 0, 44, 44);
            wrap.appendChild(c);
            wrap.addEventListener('click', function () {
                selectPhotoIdx(idx);
            });
            if (peState.items.length > 1) {
                var del = document.createElement('button');
                del.type = 'button';
                del.className = 'sc-pe-thumb-del';
                del.innerHTML = '<i class="fas fa-times"></i>';
                del.setAttribute('aria-label', tr('photoEditor.deletePhoto', 'ছবি বাদ দিন'));
                del.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    peState.items.splice(idx, 1);
                    if (peState.activeIdx >= peState.items.length) {
                        peState.activeIdx = Math.max(0, peState.items.length - 1);
                    }
                    syncActivePhotoControls();
                });
                wrap.appendChild(del);
            }
            strip.appendChild(wrap);
        });
        if (peState.items.length < MAX_PHOTOS) {
            var addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'sc-pe-thumb-add';
            addBtn.innerHTML = '<i class="fas fa-plus"></i>';
            addBtn.setAttribute('aria-label', tr('photoEditor.addPhoto', 'আরও ছবি'));
            addBtn.addEventListener('click', function () {
                var inp = document.getElementById('scPeAddFileInput');
                if (inp) { inp.value = ''; inp.click(); }
            });
            strip.appendChild(addBtn);
        }
        refreshPhotoEditorLabels();
    }

    function syncActivePhotoControls() {
        var item = activeItem();
        if (!item) return;
        document.getElementById('scPeCaptionInput').value = item.caption || '';
        document.getElementById('scPeBrightRange').value = String(item.brightness || 0);
        document.querySelectorAll('#scPeRatioRow .sc-pe-chip').forEach(function (ch) {
            ch.classList.toggle('active', ch.getAttribute('data-ratio') === (item.aspect || 'free'));
        });
        renderThumbStrip();
        if (peState.tool === 'filter') renderFilterStrip();
        drawStage();
    }

    function selectPhotoIdx(idx) {
        if (!peState || idx < 0 || idx >= peState.items.length) return;
        var prev = activeItem();
        if (prev) {
            prev.caption = document.getElementById('scPeCaptionInput').value || '';
        }
        peState.activeIdx = idx;
        syncActivePhotoControls();
    }

    function setActiveTool(toolKey) {
        if (!peState) return;
        peState.tool = toolKey;
        document.querySelectorAll('#scPeToolTabs .sc-pe-tab').forEach(function (tb) {
            tb.classList.toggle('active', tb.getAttribute('data-tool') === toolKey);
        });
        ['crop', 'filter', 'draw', 'text'].forEach(function (k) {
            var p = document.getElementById('scPePanel' + k.charAt(0).toUpperCase() + k.slice(1));
            if (p) p.style.display = (k === toolKey) ? 'flex' : 'none';
        });
        if (toolKey === 'filter') renderFilterStrip();
        renderColorRows();
        drawStage();
    }

    function openTextPrompt(editingTextObj) {
        var box = document.getElementById('scPeTextPrompt');
        var inp = document.getElementById('scPeTextPromptInput');
        var delBtn = document.getElementById('scPeTextDelBtn');
        peState.editingTextId = editingTextObj ? editingTextObj.id : null;
        peState.textColor = editingTextObj ? editingTextObj.color : peState.textColor;
        inp.value = editingTextObj ? editingTextObj.text : '';
        delBtn.style.display = editingTextObj ? 'inline-flex' : 'none';
        renderColorRows();
        box.style.display = 'flex';
        setTimeout(function () { inp.focus(); }, 30);
    }

    function closeTextPrompt() {
        var box = document.getElementById('scPeTextPrompt');
        if (box) box.style.display = 'none';
        peState.editingTextId = null;
    }

    function bindPhotoEditorEvents() {
        document.getElementById('scPeCancelBtn').addEventListener('click', function () {
            closePhotoEditor(null);
        });
        document.getElementById('scPeSendBtn').addEventListener('click', function () {
            if (!peState || peState.exporting) return;
            var cur = activeItem();
            if (cur) cur.caption = document.getElementById('scPeCaptionInput').value || '';
            peState.exporting = true;
            var sendBtn = document.getElementById('scPeSendBtn');
            sendBtn.disabled = true;
            Promise.all(peState.items.map(exportEditedItem)).then(function (results) {
                peState.exporting = false;
                sendBtn.disabled = false;
                closePhotoEditor(results);
            }).catch(function () {
                peState.exporting = false;
                sendBtn.disabled = false;
                showErrToast(tr('photoEditor.processFailed', 'ছবি প্রসেস করা যায়নি। আবার চেষ্টা করুন।'));
            });
        });

        document.getElementById('scPeCaptionInput').addEventListener('input', function () {
            var cur = activeItem();
            if (cur) cur.caption = this.value;
        });

        var voBtnEl = document.getElementById('scPeViewOnceBtn');
        if (voBtnEl) {
            voBtnEl.addEventListener('click', function () {
                if (!peState) return;
                peState.viewOnce = !peState.viewOnce;
                voBtnEl.classList.toggle('active', peState.viewOnce);
                voBtnEl.setAttribute('aria-pressed', peState.viewOnce ? 'true' : 'false');
                if (global.HamjaCore && typeof global.HamjaCore.haptic === 'function') {
                    global.HamjaCore.haptic('tap');
                }
                if (global.HamjaCore && typeof global.HamjaCore.showToast === 'function') {
                    global.HamjaCore.showToast(
                        peState.viewOnce
                            ? tr('chat.viewOncePhotoOn', 'ছবি একবার দেখার জন্য সেট করা হয়েছে')
                            : tr('chat.viewOnceOff', 'একবার দেখুন বন্ধ করা হয়েছে'),
                        peState.viewOnce ? 'success' : ''
                    );
                }
            });
        }

        document.querySelectorAll('#scPeToolTabs .sc-pe-tab').forEach(function (tb) {
            tb.addEventListener('click', function () {
                setActiveTool(tb.getAttribute('data-tool'));
            });
        });

        document.querySelectorAll('#scPeRatioRow .sc-pe-chip').forEach(function (ch) {
            ch.addEventListener('click', function () {
                var cur = activeItem();
                if (!cur) return;
                applyAspectRatio(cur, ch.getAttribute('data-ratio'));
                document.querySelectorAll('#scPeRatioRow .sc-pe-chip').forEach(function (el) {
                    el.classList.toggle('active', el === ch);
                });
                drawStage();
            });
        });

        document.getElementById('scPeRotateBtn').addEventListener('click', function () {
            var cur = activeItem();
            if (!cur) return;
            cur.rot = (cur.rot + 90) % 360;
            cur.crop = { x: 0, y: 0, w: 1, h: 1 };
            cur.aspect = 'free';
            document.querySelectorAll('#scPeRatioRow .sc-pe-chip').forEach(function (el) {
                el.classList.toggle('active', el.getAttribute('data-ratio') === 'free');
            });
            cur._dirty = true;
            drawStage();
        });

        document.getElementById('scPeFlipBtn').addEventListener('click', function () {
            var cur = activeItem();
            if (!cur) return;
            cur.flipH = !cur.flipH;
            cur._dirty = true;
            drawStage();
        });

        document.getElementById('scPeResetCropBtn').addEventListener('click', function () {
            var cur = activeItem();
            if (!cur) return;
            cur.rot = 0;
            cur.flipH = false;
            cur.crop = { x: 0, y: 0, w: 1, h: 1 };
            cur.aspect = 'free';
            cur.filter = 'original';
            cur.brightness = 0;
            cur.strokes = [];
            cur.texts = [];
            cur._dirty = true;
            syncActivePhotoControls();
        });

        document.getElementById('scPeBrightRange').addEventListener('input', function () {
            var cur = activeItem();
            if (!cur) return;
            cur.brightness = Number(this.value) || 0;
            cur._dirty = true;
            drawStage();
        });

        document.getElementById('scPeBrushRange').addEventListener('input', function () {
            if (!peState) return;
            peState.brushSize = Number(this.value) || 6;
        });

        document.getElementById('scPeUndoDrawBtn').addEventListener('click', function () {
            var cur = activeItem();
            if (!cur || !cur.strokes.length) return;
            cur.strokes.pop();
            cur._dirty = true;
            drawStage();
        });

        document.getElementById('scPeAddTextBtn').addEventListener('click', function () {
            openTextPrompt(null);
        });

        document.getElementById('scPeTextCancelBtn').addEventListener('click', closeTextPrompt);
        document.getElementById('scPeTextDelBtn').addEventListener('click', function () {
            var cur = activeItem();
            if (cur && peState.editingTextId) {
                cur.texts = cur.texts.filter(function (t) { return t.id !== peState.editingTextId; });
                cur._dirty = true;
                drawStage();
            }
            closeTextPrompt();
        });
        document.getElementById('scPeTextOkBtn').addEventListener('click', function () {
            var cur = activeItem();
            var val = (document.getElementById('scPeTextPromptInput').value || '').trim();
            if (cur) {
                if (peState.editingTextId) {
                    cur.texts.forEach(function (t) {
                        if (t.id === peState.editingTextId) {
                            if (val) { t.text = val; t.color = peState.textColor; }
                        }
                    });
                    if (!val) cur.texts = cur.texts.filter(function (t) { return t.id !== peState.editingTextId; });
                } else if (val) {
                    cur.texts.push({
                        id: 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                        text: val,
                        color: peState.textColor,
                        x: 0.5,
                        y: 0.5,
                        scale: 1
                    });
                }
                cur._dirty = true;
                drawStage();
            }
            closeTextPrompt();
        });

        document.getElementById('scPeAddFileInput').addEventListener('change', function () {
            var files = Array.prototype.slice.call(this.files || []).filter(function (f) {
                return f && f.type && f.type.indexOf('image/') === 0;
            });
            if (!files.length || !peState) return;
            var room = Math.max(0, MAX_PHOTOS - peState.items.length);
            var take = files.slice(0, room);
            Promise.all(take.map(function (f) {
                return loadBoundedBitmap(f, WORK_MAX_DIM).then(createEditableItem);
            })).then(function (newItems) {
                peState.items = peState.items.concat(newItems);
                selectPhotoIdx(peState.items.length - 1);
            }).catch(function () {
                showErrToast(tr('photoEditor.processFailed', 'ছবি প্রসেস করা যায়নি।'));
            });
        });

        // Interactive canvas pointer handling (crop handles, draw pen, text drag)
        var canvas = document.getElementById('scPeCanvas');
        var drag = null;

        function getLocalPt(ev) {
            var r = canvas.getBoundingClientRect();
            var src = (ev.touches && ev.touches[0]) ? ev.touches[0] : ev;
            return { x: src.clientX - r.left, y: src.clientY - r.top };
        }

        function onDown(ev) {
            if (!peState || !peState.stageRect) return;
            var item = activeItem();
            if (!item) return;
            var pt = getLocalPt(ev);
            var sr = peState.stageRect;

            if (peState.tool === 'draw') {
                ev.preventDefault();
                var nx = clamp((pt.x - sr.x) / sr.w, 0, 1);
                var ny = clamp((pt.y - sr.y) / sr.h, 0, 1);
                var st = { color: peState.drawColor, size: peState.brushSize || 6, points: [{ x: nx, y: ny }] };
                item.strokes.push(st);
                item._dirty = true;
                drag = { mode: 'draw', stroke: st };
                drawStage();
                return;
            }

            if (peState.tool === 'text') {
                // Find closest text overlay within 40px
                var hit = null;
                for (var i = item.texts.length - 1; i >= 0; i--) {
                    var tx = item.texts[i];
                    var txPx = sr.x + tx.x * sr.w;
                    var tyPx = sr.y + tx.y * sr.h;
                    if (Math.abs(pt.x - txPx) < 70 && Math.abs(pt.y - tyPx) < 34) {
                        hit = tx;
                        break;
                    }
                }
                if (hit) {
                    ev.preventDefault();
                    drag = { mode: 'text', target: hit, startX: pt.x, startY: pt.y, origX: hit.x, origY: hit.y, moved: false };
                }
                return;
            }

            if (peState.tool === 'crop') {
                ev.preventDefault();
                var cr = item.crop;
                var x0 = sr.x + cr.x * sr.w;
                var y0 = sr.y + cr.y * sr.h;
                var x1 = x0 + cr.w * sr.w;
                var y1 = y0 + cr.h * sr.h;
                var tol = 28;
                var nearL = Math.abs(pt.x - x0) <= tol;
                var nearR = Math.abs(pt.x - x1) <= tol;
                var nearT = Math.abs(pt.y - y0) <= tol;
                var nearB = Math.abs(pt.y - y1) <= tol;
                var handle = '';
                if (nearT && nearL) handle = 'tl';
                else if (nearT && nearR) handle = 'tr';
                else if (nearB && nearL) handle = 'bl';
                else if (nearB && nearR) handle = 'br';
                else if (nearL && pt.y > y0 && pt.y < y1) handle = 'l';
                else if (nearR && pt.y > y0 && pt.y < y1) handle = 'r';
                else if (nearT && pt.x > x0 && pt.x < x1) handle = 't';
                else if (nearB && pt.x > x0 && pt.x < x1) handle = 'b';
                else if (pt.x > x0 && pt.x < x1 && pt.y > y0 && pt.y < y1) handle = 'move';
                else return;

                drag = {
                    mode: 'crop',
                    handle: handle,
                    startX: pt.x,
                    startY: pt.y,
                    orig: { x: cr.x, y: cr.y, w: cr.w, h: cr.h }
                };
            }
        }

        function onMove(ev) {
            if (!drag || !peState || !peState.stageRect) return;
            var item = activeItem();
            if (!item) return;
            var pt = getLocalPt(ev);
            var sr = peState.stageRect;

            if (drag.mode === 'draw') {
                ev.preventDefault();
                var nx = clamp((pt.x - sr.x) / sr.w, 0, 1);
                var ny = clamp((pt.y - sr.y) / sr.h, 0, 1);
                drag.stroke.points.push({ x: nx, y: ny });
                item._dirty = true;
                drawStage();
                return;
            }

            if (drag.mode === 'text') {
                ev.preventDefault();
                if (Math.abs(pt.x - drag.startX) > 4 || Math.abs(pt.y - drag.startY) > 4) drag.moved = true;
                drag.target.x = clamp(drag.origX + (pt.x - drag.startX) / sr.w, 0.05, 0.95);
                drag.target.y = clamp(drag.origY + (pt.y - drag.startY) / sr.h, 0.05, 0.95);
                item._dirty = true;
                drawStage();
                return;
            }

            if (drag.mode === 'crop') {
                ev.preventDefault();
                var dx = (pt.x - drag.startX) / sr.w;
                var dy = (pt.y - drag.startY) / sr.h;
                var o = drag.orig;
                var minS = 0.14;
                var nx0 = o.x, ny0 = o.y, nw = o.w, nh = o.h;
                var h = drag.handle;

                if (h === 'move') {
                    nx0 = clamp(o.x + dx, 0, 1 - o.w);
                    ny0 = clamp(o.y + dy, 0, 1 - o.h);
                } else {
                    if (h.indexOf('l') !== -1) {
                        var maxDx = o.w - minS;
                        var adx = clamp(dx, -o.x, maxDx);
                        nx0 = o.x + adx;
                        nw = o.w - adx;
                    }
                    if (h.indexOf('r') !== -1) {
                        nw = clamp(o.w + dx, minS, 1 - o.x);
                    }
                    if (h.indexOf('t') !== -1) {
                        var maxDy = o.h - minS;
                        var ady = clamp(dy, -o.y, maxDy);
                        ny0 = o.y + ady;
                        nh = o.h - ady;
                    }
                    if (h.indexOf('b') !== -1) {
                        nh = clamp(o.h + dy, minS, 1 - o.y);
                    }
                    // Reset fixed ratio pill to free when manually reshaping edge/corner
                    if (item.aspect !== 'free') {
                        item.aspect = 'free';
                        document.querySelectorAll('#scPeRatioRow .sc-pe-chip').forEach(function (el) {
                            el.classList.toggle('active', el.getAttribute('data-ratio') === 'free');
                        });
                    }
                }
                item.crop = { x: nx0, y: ny0, w: nw, h: nh };
                drawStage();
            }
        }

        function onUp() {
            if (drag && drag.mode === 'text' && !drag.moved) {
                openTextPrompt(drag.target);
            }
            drag = null;
        }

        canvas.addEventListener('mousedown', onDown);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        canvas.addEventListener('touchstart', onDown, { passive: false });
        window.addEventListener('touchmove', onMove, { passive: false });
        window.addEventListener('touchend', onUp);
        window.addEventListener('resize', function () {
            if (peState) drawStage();
        });
    }

    function createEditableItem(loaded) {
        return {
            sourceCanvas: loaded.canvas,
            rot: 0,
            flipH: false,
            crop: { x: 0, y: 0, w: 1, h: 1 },
            aspect: 'free',
            filter: 'original',
            brightness: 0,
            strokes: [],
            texts: [],
            caption: '',
            _baseCanvas: null,
            _dirty: true
        };
    }

    function closePhotoEditor(result) {
        if (!peRoot) return;
        peRoot.classList.remove('open');
        peRoot.setAttribute('aria-hidden', 'true');
        closeTextPrompt();
        var resolver = peState && peState.resolve;
        if (peState && peState.items) {
            peState.items.forEach(function (it) {
                if (it.sourceCanvas) { it.sourceCanvas.width = 1; it.sourceCanvas.height = 1; }
                if (it._baseCanvas) { it._baseCanvas.width = 1; it._baseCanvas.height = 1; }
            });
        }
        peState = null;
        if (typeof resolver === 'function') {
            resolver(result);
        }
    }

    function open(files) {
        var list = Array.prototype.slice.call(files || []).filter(function (f) {
            return f && (!f.type || f.type.indexOf('image/') === 0);
        }).slice(0, MAX_PHOTOS);
        if (!list.length) return Promise.resolve(null);

        ensurePhotoEditorDom();
        return Promise.all(list.map(function (f) {
            return loadBoundedBitmap(f, WORK_MAX_DIM).then(createEditableItem);
        })).then(function (items) {
            return new Promise(function (resolve) {
                peState = {
                    items: items,
                    activeIdx: 0,
                    tool: 'crop',
                    drawColor: '#FF3B30',
                    textColor: '#FFFFFF',
                    brushSize: 6,
                    editingTextId: null,
                    exporting: false,
                    viewOnce: false,
                    stageRect: null,
                    resolve: resolve
                };
                refreshPhotoEditorLabels();
                peRoot.classList.add('open');
                peRoot.setAttribute('aria-hidden', 'false');
                setActiveTool('crop');
                syncActivePhotoControls();
                requestAnimationFrame(drawStage);
            });
        }).catch(function () {
            showErrToast(tr('photoEditor.processFailed', 'ছবি প্রসেস করা যায়নি।'));
            return null;
        });
    }

    /* ======================================================================
       PART ঘ: Circular 1:1 Profile Avatar Cropper (512x512 JPEG)
       ====================================================================== */
    var acRoot = null;
    var acState = null;

    function ensureAvatarCropDom() {
        if (acRoot) return acRoot;
        var wrap = document.createElement('div');
        wrap.id = 'scAvatarCropModal';
        wrap.className = 'sc-ac-modal';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-hidden', 'true');
        wrap.innerHTML =
            '<div class="sc-pe-topbar">' +
                '<button type="button" class="sc-pe-icon-btn" id="scAcCancelBtn" aria-label="Cancel"><i class="fas fa-times"></i></button>' +
                '<div class="sc-pe-title" id="scAcTitle"></div>' +
                '<button type="button" class="sc-pe-send-btn" id="scAcDoneBtn"><i class="fas fa-check"></i> <span id="scAcDoneLbl"></span></button>' +
            '</div>' +
            '<div class="sc-ac-stage" id="scAcStage">' +
                '<canvas id="scAcCanvas" class="sc-pe-canvas"></canvas>' +
                '<div class="sc-ac-hint" id="scAcHint"></div>' +
            '</div>' +
            '<div class="sc-ac-footer">' +
                '<i class="fas fa-magnifying-glass-minus" style="color:#CBD5E1;"></i>' +
                '<input type="range" id="scAcZoomRange" min="1" max="3" step="0.02" value="1">' +
                '<i class="fas fa-magnifying-glass-plus" style="color:#CBD5E1;"></i>' +
            '</div>';
        document.body.appendChild(wrap);
        acRoot = wrap;
        bindAvatarCropEvents();
        return acRoot;
    }

    function drawAvatarCrop() {
        if (!acState || !acRoot) return;
        var canvas = document.getElementById('scAcCanvas');
        var stage = document.getElementById('scAcStage');
        var cw = stage.clientWidth || window.innerWidth || 320;
        var ch = stage.clientHeight || 360;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
            canvas.width = Math.round(cw * dpr);
            canvas.height = Math.round(ch * dpr);
        }
        var radius = Math.min(cw, ch) * 0.38;
        acState.circle = { cx: cw / 2, cy: ch / 2, r: radius };

        var ctx = canvas.getContext('2d');
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cw, ch);

        var img = acState.sourceCanvas;
        var baseScale = Math.max((radius * 2) / img.width, (radius * 2) / img.height);
        var scale = baseScale * acState.zoom;
        var dw = img.width * scale;
        var dh = img.height * scale;

        // Clamp pan so circle always covers image
        var maxOx = Math.max(0, (dw - radius * 2) / 2);
        var maxOy = Math.max(0, (dh - radius * 2) / 2);
        acState.offsetX = clamp(acState.offsetX, -maxOx, maxOx);
        acState.offsetY = clamp(acState.offsetY, -maxOy, maxOy);

        var drawX = (cw / 2) - (dw / 2) + acState.offsetX;
        var drawY = (ch / 2) - (dh / 2) + acState.offsetY;
        ctx.drawImage(img, drawX, drawY, dw, dh);

        // Dark circular cutout mask
        ctx.fillStyle = 'rgba(0,0,0,0.62)';
        ctx.beginPath();
        ctx.rect(0, 0, cw, ch);
        ctx.arc(cw / 2, ch / 2, radius, 0, Math.PI * 2, true);
        ctx.fill('evenodd');

        // Crisp circle border
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cw / 2, ch / 2, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    function exportAvatar512() {
        return new Promise(function (resolve, reject) {
            try {
                var img = acState.sourceCanvas;
                var radius = acState.circle.r;
                var baseScale = Math.max((radius * 2) / img.width, (radius * 2) / img.height);
                var scale = baseScale * acState.zoom;
                var dw = img.width * scale;
                var dh = img.height * scale;

                var drawX = acState.circle.cx - dw / 2 + acState.offsetX;
                var drawY = acState.circle.cy - dh / 2 + acState.offsetY;
                var cropLeft = acState.circle.cx - radius;
                var cropTop = acState.circle.cy - radius;

                var sx = clamp((cropLeft - drawX) / scale, 0, img.width);
                var sy = clamp((cropTop - drawY) / scale, 0, img.height);
                var sSize = clamp((radius * 2) / scale, 1, Math.min(img.width, img.height));

                var out = document.createElement('canvas');
                out.width = AVATAR_SIZE;
                out.height = AVATAR_SIZE;
                var octx = out.getContext('2d');
                octx.fillStyle = '#0F172A';
                octx.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
                octx.drawImage(img, sx, sy, sSize, sSize, 0, 0, AVATAR_SIZE, AVATAR_SIZE);

                var dataUrl = out.toDataURL('image/jpeg', 0.85);
                out.toBlob(function (blob) {
                    if (!blob) { reject(new Error('toBlob failed')); return; }
                    resolve({ blob: blob, dataUrl: dataUrl });
                }, 'image/jpeg', 0.85);
            } catch (err) {
                reject(err);
            }
        });
    }

    function closeAvatarCrop(res) {
        if (!acRoot) return;
        acRoot.classList.remove('open');
        acRoot.setAttribute('aria-hidden', 'true');
        var resolver = acState && acState.resolve;
        if (acState && acState.sourceCanvas) {
            acState.sourceCanvas.width = 1;
            acState.sourceCanvas.height = 1;
        }
        acState = null;
        if (typeof resolver === 'function') resolver(res);
    }

    function bindAvatarCropEvents() {
        document.getElementById('scAcCancelBtn').addEventListener('click', function () {
            closeAvatarCrop(null);
        });
        document.getElementById('scAcDoneBtn').addEventListener('click', function () {
            if (!acState) return;
            exportAvatar512().then(function (res) {
                closeAvatarCrop(res);
            }).catch(function () {
                showErrToast(tr('photoEditor.processFailed', 'ছবি প্রসেস করা যায়নি।'));
                closeAvatarCrop(null);
            });
        });
        document.getElementById('scAcZoomRange').addEventListener('input', function () {
            if (!acState) return;
            acState.zoom = Number(this.value) || 1;
            drawAvatarCrop();
        });

        var canvas = document.getElementById('scAcCanvas');
        var dragInfo = null;
        var pinchStartDist = 0;
        var pinchStartZoom = 1;

        function distTouches(t0, t1) {
            return Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        }

        canvas.addEventListener('mousedown', function (e) {
            if (!acState) return;
            dragInfo = { sx: e.clientX, sy: e.clientY, ox: acState.offsetX, oy: acState.offsetY };
        });
        window.addEventListener('mousemove', function (e) {
            if (!dragInfo || !acState) return;
            acState.offsetX = dragInfo.ox + (e.clientX - dragInfo.sx);
            acState.offsetY = dragInfo.oy + (e.clientY - dragInfo.sy);
            drawAvatarCrop();
        });
        window.addEventListener('mouseup', function () { dragInfo = null; });

        canvas.addEventListener('touchstart', function (e) {
            if (!acState) return;
            e.preventDefault();
            if (e.touches.length === 2) {
                dragInfo = null;
                pinchStartDist = distTouches(e.touches[0], e.touches[1]);
                pinchStartZoom = acState.zoom;
            } else if (e.touches.length === 1) {
                dragInfo = {
                    sx: e.touches[0].clientX,
                    sy: e.touches[0].clientY,
                    ox: acState.offsetX,
                    oy: acState.offsetY
                };
            }
        }, { passive: false });
        canvas.addEventListener('touchmove', function (e) {
            if (!acState) return;
            e.preventDefault();
            if (e.touches.length === 2 && pinchStartDist > 0) {
                var ratio = distTouches(e.touches[0], e.touches[1]) / pinchStartDist;
                acState.zoom = clamp(pinchStartZoom * ratio, 1, 3);
                document.getElementById('scAcZoomRange').value = String(acState.zoom);
                drawAvatarCrop();
            } else if (e.touches.length === 1 && dragInfo) {
                acState.offsetX = dragInfo.ox + (e.touches[0].clientX - dragInfo.sx);
                acState.offsetY = dragInfo.oy + (e.touches[0].clientY - dragInfo.sy);
                drawAvatarCrop();
            }
        }, { passive: false });
        canvas.addEventListener('touchend', function () {
            dragInfo = null;
            pinchStartDist = 0;
        });
    }

    function openAvatarCrop(file) {
        if (!file) return Promise.resolve(null);
        ensureAvatarCropDom();
        return loadBoundedBitmap(file, 1400).then(function (loaded) {
            return new Promise(function (resolve) {
                acState = {
                    sourceCanvas: loaded.canvas,
                    zoom: 1,
                    offsetX: 0,
                    offsetY: 0,
                    circle: { cx: 160, cy: 180, r: 120 },
                    resolve: resolve
                };
                document.getElementById('scAcTitle').textContent = tr('photoEditor.avatarCropTitle', 'প্রোফাইল ছবি ক্রপ করুন');
                document.getElementById('scAcDoneLbl').textContent = tr('photoEditor.avatarDone', 'ঠিক আছে');
                document.getElementById('scAcHint').textContent = tr('photoEditor.avatarCropHint', 'টেনে ও জুম করে গোল বৃত্তের ভেতর ঠিক করুন');
                document.getElementById('scAcZoomRange').value = '1';
                document.getElementById('scAcCancelBtn').setAttribute('aria-label', tr('app.cancel', 'বাতিল'));
                acRoot.classList.add('open');
                acRoot.setAttribute('aria-hidden', 'false');
                requestAnimationFrame(drawAvatarCrop);
            });
        }).catch(function () {
            showErrToast(tr('photoEditor.processFailed', 'ছবি প্রসেস করা যায়নি।'));
            return null;
        });
    }

    global.HamjaPhotoEditor = {
        open: open,
        openAvatarCrop: openAvatarCrop,
        isOpen: function () {
            return !!((peRoot && peRoot.classList.contains('open')) || (acRoot && acRoot.classList.contains('open')));
        },
        closeActive: function () {
            if (peRoot && peRoot.classList.contains('open')) { closePhotoEditor(null); return true; }
            if (acRoot && acRoot.classList.contains('open')) { closeAvatarCrop(null); return true; }
            return false;
        }
    };
})(window);
