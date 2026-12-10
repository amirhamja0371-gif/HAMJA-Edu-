(function (global) {
    'use strict';

    var NOTO_CDN = 'https://fonts.gstatic.com/s/e/notoemoji/latest/';

    var REACTIONS = [
        { key: 'like', emoji: '👍', codepoint: '1f44d', bn: 'লাইক', en: 'Like' },
        { key: 'love', emoji: '❤️', codepoint: '2764_fe0f', bn: 'লাভ', en: 'Love' },
        { key: 'care', emoji: '🥰', codepoint: '1f970', bn: 'কেয়ার', en: 'Care' },
        { key: 'haha', emoji: '😆', codepoint: '1f606', bn: 'হাহা', en: 'Haha' },
        { key: 'wow',  emoji: '😮', codepoint: '1f62e', bn: 'ওয়াও', en: 'Wow' },
        { key: 'sad',  emoji: '😢', codepoint: '1f622', bn: 'স্যাড', en: 'Sad' },
        { key: 'angry', emoji: '😡', codepoint: '1f621', bn: 'অ্যাংরি', en: 'Angry' }
    ];

    var REACTION_MAP = {};
    REACTIONS.forEach(function (r) { REACTION_MAP[r.key] = r; });

    var SPECIAL_CODEPOINTS = {
        '❤️': '2764_fe0f',
        '❣️': '2763_fe0f',
        '👁️‍🗨️': '1f441_fe0f_200d_1f5e8_fe0f'
    };

    function emojiToCodepoint(str) {
        if (!str) return '';
        if (SPECIAL_CODEPOINTS[str]) return SPECIAL_CODEPOINTS[str];
        var points = [];
        for (var ch of str) {
            var cp = ch.codePointAt(0).toString(16);
            if (cp === 'fe0e') continue;
            if (cp === 'fe0f' && points.length > 0 && points[0] !== '2764') continue;
            points.push(cp);
        }
        return points.join('_');
    }

    function getAnimatedUrl(codepoint) {
        if (!codepoint) return '';
        return NOTO_CDN + codepoint + '/512.webp';
    }

    var EMOJI_REGEX = /^(\s*(\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?)*)\s*){1,3}$/u;
    var EMOJI_EXTRACT = /(\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?)*)/gu;

    function parseEmojiOnly(text) {
        if (!text || typeof text !== 'string') return null;
        var trimmed = text.trim();
        if (!EMOJI_REGEX.test(trimmed)) return null;
        var list = trimmed.match(EMOJI_EXTRACT);
        if (!list || list.length < 1 || list.length > 3) return null;
        return list;
    }

    var inlineObserver = null;
    var activeAnimCount = 0;
    var MAX_CONCURRENT_INLINE = 8;
    var PLACEHOLDER_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    var inlineCache = {};
    var inlineCacheSize = 0;

    function swapImgToFallbackText(imgEl, fallbackEmoji) {
        try {
            var txt = fallbackEmoji || imgEl.getAttribute('alt') || '';
            if (imgEl.dataset && imgEl.dataset.animLoaded === '1') {
                activeAnimCount = Math.max(0, activeAnimCount - 1);
                imgEl.dataset.animLoaded = '';
            }
            imgEl.replaceWith(document.createTextNode(txt));
        } catch (e) {}
    }

    function getInlineObserver() {
        if (inlineObserver) return inlineObserver;
        if (typeof IntersectionObserver === 'undefined') return null;
        try {
            inlineObserver = new IntersectionObserver(function (entries) {
                entries.forEach(function (entry) {
                    var el = entry.target;
                    var src = el.getAttribute('data-anim-src');
                    if (!src) return;
                    if (entry.isIntersecting) {
                        if (el.dataset.animLoaded !== '1' && activeAnimCount < MAX_CONCURRENT_INLINE) {
                            el.dataset.animLoaded = '1';
                            activeAnimCount++;
                            el.onerror = function () {
                                this.onerror = null;
                                swapImgToFallbackText(this, this.getAttribute('alt'));
                            };
                            el.src = src;
                        }
                    } else {
                        if (el.dataset.animLoaded === '1') {
                            el.dataset.animLoaded = '';
                            activeAnimCount = Math.max(0, activeAnimCount - 1);
                            el.onerror = null;
                            el.src = PLACEHOLDER_IMG;
                        }
                    }
                });
            }, { rootMargin: '60px 0px' });
        } catch (e) {}
        return inlineObserver;
    }

    function isBasicMode() {
        return !!(global.HamjaDataPolicy && global.HamjaDataPolicy.isBasic());
    }

    function observeInlineEmojis(container) {
        if (isBasicMode() || !container || !container.querySelectorAll) return;
        var obs = getInlineObserver();
        var imgs = container.querySelectorAll('img.sc-inline-emoji[data-anim-src]');
        for (var i = 0; i < imgs.length; i++) {
            var img = imgs[i];
            if (img.dataset.animObserved === '1') continue;
            img.dataset.animObserved = '1';
            if (obs) {
                obs.observe(img);
            } else if (activeAnimCount < MAX_CONCURRENT_INLINE) {
                img.dataset.animLoaded = '1';
                activeAnimCount++;
                img.src = img.getAttribute('data-anim-src');
            }
        }
    }

    function renderInlineEmojis(html) {
        if (!html || typeof html !== 'string' || isBasicMode()) return html;
        if (inlineCache[html] !== undefined) return inlineCache[html];
        var out = html.replace(EMOJI_EXTRACT, function (m) {
            var cp = emojiToCodepoint(m);
            if (!cp) return m;
            var url = getAnimatedUrl(cp);
            return '<img class="sc-inline-emoji" src="' + PLACEHOLDER_IMG + '" data-anim-src="' + url + '" alt="' + m + '" loading="lazy" decoding="async">';
        });
        if (inlineCacheSize > 300) {
            inlineCache = {};
            inlineCacheSize = 0;
        }
        inlineCache[html] = out;
        inlineCacheSize++;
        return out;
    }

    function replayBigEmoji(el) {
        if (isBasicMode() || !el) return;
        var img = el.querySelector('img.sc-big-emoji') || el;
        if (!img || !img.src) return;
        var originalSrc = img.getAttribute('data-original-src') || img.src.split('?')[0];
        img.setAttribute('data-original-src', originalSrc);
        img.src = '';
        setTimeout(function () {
            img.src = originalSrc + '?replay=' + Date.now();
        }, 30);
    }

    global.HamjaEmoji = {
        REACTIONS: REACTIONS,
        REACTION_MAP: REACTION_MAP,
        emojiToCodepoint: emojiToCodepoint,
        getUrl: getAnimatedUrl,
        parseEmojiOnly: parseEmojiOnly,
        renderInlineEmojis: renderInlineEmojis,
        observeInlineEmojis: observeInlineEmojis,
        replayBigEmoji: replayBigEmoji,
        getReaction: function (key) { return REACTION_MAP[key] || null; }
    };
})(typeof window !== 'undefined' ? window : global);
