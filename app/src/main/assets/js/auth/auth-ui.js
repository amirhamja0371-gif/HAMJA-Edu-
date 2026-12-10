(function (global) {
    'use strict';

    var Core = global.HamjaCore;
    var auth = Core.auth;
    var db = Core.db;
    var FV = Core.FV;
    var $ = Core.$;
    var scStore = Core.scStore;

    var LAST_EMAIL_KEY = 'sc_last_login_email';
    var CLOUDINARY_UPLOAD_URL = 'https://api.cloudinary.com/v1_1/lmpdaaew/image/upload';
    var CLOUDINARY_PRESET = 'hamja-chat';
    var authMode = 'login';
    var authOpts = {};
    var resendSec = 0;
    var resendTimer = null;
    var pendingAvatarBlob = null;
    var pendingAvatarPreview = '';
    var pendingSignupPromise = null;

    function tr(key, params) {
        return typeof global.t === 'function' ? global.t(key, params) : key;
    }

    function isValidEmail(email) {
        return /^\S+@\S+\.\S+$/.test(String(email || '').trim());
    }

    function translateFirebaseError(err) {
        var code = err && err.code ? err.code : '';
        switch (code) {
            case 'auth/email-already-in-use':
                return tr('auth.fb_email_in_use');
            case 'auth/user-not-found':
            case 'auth/wrong-password':
            case 'auth/invalid-credential':
                return tr('auth.fb_invalid_cred');
            case 'auth/weak-password':
                return tr('auth.fb_weak_pass');
            case 'auth/invalid-email':
                return tr('auth.fb_invalid_email');
            case 'auth/too-many-requests':
                return tr('auth.fb_too_many');
            case 'auth/network-request-failed':
                return tr('auth.fb_network');
            case 'auth/user-disabled':
                return tr('auth.fb_disabled');
            case 'auth/popup-closed-by-user':
                return tr('auth.fb_popup_closed');
            default:
                return tr('auth.fb_default', { msg: (err && err.message) || '' });
        }
    }

    function shakeCard() {
        var card = $('scAuthCard') || document.querySelector('.sc-auth-card');
        if (card) {
            card.classList.remove('sc-shake');
            void card.offsetWidth;
            card.classList.add('sc-shake');
        }
    }

    function showAuthError(msg, isSuccess) {
        var e = $('scAuthError');
        if (!e) return;
        e.textContent = msg;
        e.className = 'sc-auth-error show' + (isSuccess ? ' success' : '');
        if (!isSuccess) {
            Core.haptic('error');
            shakeCard();
        } else {
            Core.haptic('success');
        }
    }

    function hideAuthError() {
        var e = $('scAuthError');
        if (e) e.className = 'sc-auth-error';
    }

    function setAuthLoading(loading, doneSuccess) {
        var btn = $('scAuthSubmit');
        var txt = $('scAuthSubmitText');
        var spn = $('scAuthSpinner');
        var chk = $('scAuthSubmitCheck');
        if (btn) {
            btn.disabled = !!loading;
            btn.classList.toggle('is-done', !!doneSuccess);
        }
        if (spn) spn.style.display = loading ? 'inline-block' : 'none';
        if (chk) chk.style.display = doneSuccess ? 'inline-block' : 'none';
        if (txt) {
            txt.textContent = loading
                ? (authMode === 'signup' ? tr('auth.submittingSignup') : tr('auth.submittingLogin'))
                : (authMode === 'signup' ? tr('auth.submitSignup') : tr('auth.submitLogin'));
        }
    }

    function evaluatePasswordStrength(pw) {
        if (!pw) return { level: 0, key: '' };
        var score = 0;
        if (pw.length >= 6) score++;
        if (pw.length >= 9) score++;
        if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
        if (/[0-9]/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score++;
        var level = Math.max(1, Math.min(4, score));
        var keys = ['', 'auth.pwWeak', 'auth.pwFair', 'auth.pwGood', 'auth.pwStrong'];
        return { level: level, key: keys[level] };
    }

    function updatePasswordStrengthUi() {
        var wrap = $('scPwStrengthWrap');
        var lbl = $('scPwStrengthLabel');
        var passInput = $('scAuthPassword');
        if (!wrap || !passInput) return;
        if (authMode !== 'signup' || !passInput.value) {
            wrap.style.display = 'none';
            wrap.removeAttribute('data-level');
            return;
        }
        var res = evaluatePasswordStrength(passInput.value);
        wrap.style.display = 'flex';
        wrap.setAttribute('data-level', String(res.level));
        if (lbl) {
            lbl.textContent = tr('auth.pwStrengthLabel') + ' ' + tr(res.key);
        }
    }

    function setFieldValidation(groupEl, valid, showInvalid) {
        if (!groupEl) return;
        groupEl.classList.toggle('is-valid', !!valid);
        groupEl.classList.toggle('is-invalid', !!showInvalid && !valid);
    }

    function refreshValidationStates(showErrors) {
        var nameInp = $('scAuthName');
        var emailInp = $('scAuthEmail');
        var passInp = $('scAuthPassword');
        if (nameInp && $('scNameField')) {
            var nOk = nameInp.value.trim().length >= 2;
            setFieldValidation($('scNameField'), nOk, showErrors && authMode === 'signup');
        }
        if (emailInp && $('scEmailField')) {
            var eOk = isValidEmail(emailInp.value);
            setFieldValidation($('scEmailField'), eOk, showErrors);
        }
        if (passInp && $('scPassField')) {
            var pOk = passInp.value.length >= 6;
            setFieldValidation($('scPassField'), pOk, showErrors);
        }
        if ($('scForgotPanelEmail') && $('scForgotEmailField')) {
            var feOk = isValidEmail($('scForgotPanelEmail').value);
            setFieldValidation($('scForgotEmailField'), feOk, false);
        }
    }

    function updateResendButtonText() {
        var btn = $('scForgotResendBtn');
        if (!btn) return;
        if (resendSec > 0) {
            btn.disabled = true;
            btn.textContent = tr('auth.forgotResendWait', { sec: resendSec });
        } else {
            btn.disabled = false;
            btn.textContent = tr('auth.forgotResend');
        }
    }

    function startResendCountdown() {
        if (resendTimer) clearInterval(resendTimer);
        resendSec = 60;
        updateResendButtonText();
        resendTimer = setInterval(function () {
            resendSec--;
            if (resendSec <= 0) {
                resendSec = 0;
                clearInterval(resendTimer);
                resendTimer = null;
            }
            updateResendButtonText();
        }, 1000);
    }

    function switchPanel(showForgot) {
        var mainPanel = $('scAuthMainPanel');
        var forgotPanel = $('scForgotPanel');
        if (!mainPanel || !forgotPanel) return;

        if (showForgot) {
            var em = ($('scAuthEmail') ? $('scAuthEmail').value : '').trim();
            if ($('scForgotPanelEmail')) {
                $('scForgotPanelEmail').value = em;
            }
            if ($('scForgotPanelResult')) $('scForgotPanelResult').className = 'sc-auth-error';
            if ($('scForgotPanelForm')) $('scForgotPanelForm').style.display = '';
            if ($('scForgotSuccessBox')) $('scForgotSuccessBox').style.display = 'none';
            if ($('scForgotDesc')) $('scForgotDesc').style.display = '';
            refreshValidationStates(false);

            mainPanel.style.display = 'none';
            forgotPanel.classList.remove('entering-left', 'entering-right');
            void forgotPanel.offsetWidth;
            forgotPanel.classList.add('entering-right');
            forgotPanel.style.display = 'block';
            setTimeout(function () {
                if ($('scForgotPanelEmail')) $('scForgotPanelEmail').focus();
            }, 120);
        } else {
            forgotPanel.style.display = 'none';
            mainPanel.classList.remove('entering-left', 'entering-right');
            void mainPanel.offsetWidth;
            mainPanel.classList.add('entering-left');
            mainPanel.style.display = 'block';
        }
    }

    function uploadAvatarBlobToCloudinary(blob, onProgress) {
        return new Promise(function (resolve, reject) {
            if (!blob) { reject(new Error('No blob')); return; }
            var fd = new FormData();
            fd.append('file', blob, 'avatar.jpg');
            fd.append('upload_preset', CLOUDINARY_PRESET);
            var xhr = new XMLHttpRequest();
            xhr.open('POST', CLOUDINARY_UPLOAD_URL, true);
            xhr.timeout = 22000;
            xhr.upload.onprogress = function (ev) {
                if (ev && ev.lengthComputable && typeof onProgress === 'function') {
                    onProgress(ev.loaded / Math.max(1, ev.total));
                }
            };
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        var json = JSON.parse(xhr.responseText);
                        if (json && json.secure_url) {
                            resolve(json.secure_url);
                            return;
                        }
                    } catch (e) {}
                }
                reject(new Error('Upload HTTP ' + xhr.status));
            };
            xhr.onerror = function () { reject(new Error('Network error')); };
            xhr.ontimeout = function () { reject(new Error('Upload timeout')); };
            xhr.send(fd);
        });
    }

    function setAvatarUploadProgress(pct) {
        var ring = $('scSignupAvatarRing');
        var fg = $('scSignupAvatarRingFg');
        if (!ring || !fg) return;
        if (pct === null || pct === undefined) {
            ring.classList.remove('active');
            fg.style.strokeDashoffset = '276';
            return;
        }
        ring.classList.add('active');
        var ratio = Math.max(0, Math.min(1, Number(pct) || 0));
        fg.style.strokeDashoffset = String(Math.round(276 * (1 - ratio)));
    }

    function updateSignupAvatarUi() {
        var box = $('scSignupAvatarBox');
        var inner = $('scSignupAvatarInner');
        var hint = $('scSignupAvatarHint');
        var rm = $('scAvPickRemove');
        if (box) box.classList.toggle('show', authMode === 'signup');
        if (inner) {
            if (pendingAvatarPreview) {
                inner.innerHTML = '<img src="' + Core.escapeHtml(pendingAvatarPreview) + '" alt="Avatar">';
            } else {
                inner.innerHTML = '<i class="fas fa-user"></i>';
            }
        }
        if (hint) {
            hint.textContent = pendingAvatarPreview ? tr('auth.avatarChange') : tr('auth.avatarTapHint');
        }
        if (rm) {
            rm.style.display = pendingAvatarPreview ? 'flex' : 'none';
        }
    }

    function openAvatarSourceSheet() {
        updateSignupAvatarUi();
        if ($('scAvSheetBg')) $('scAvSheetBg').classList.add('show');
        if ($('scAvSheet')) $('scAvSheet').classList.add('show');
    }

    function closeAvatarSourceSheet() {
        if ($('scAvSheetBg')) $('scAvSheetBg').classList.remove('show');
        if ($('scAvSheet')) $('scAvSheet').classList.remove('show');
    }

    function refreshAuthLabels() {
        if ($('scAuthTitle')) {
            $('scAuthTitle').textContent = authMode === 'signup'
                ? tr(authOpts.signupTitleKey || authOpts.signupKey || 'auth.signupTitle')
                : tr(authOpts.loginTitleKey || authOpts.loginKey || 'auth.welcomeTitle');
        }
        if ($('scAuthSub')) {
            $('scAuthSub').textContent = tr(authOpts.loginSubKey || authOpts.subKey || 'auth.welcomeSub');
        }
        if ($('scAuthSubmitText')) {
            $('scAuthSubmitText').textContent = authMode === 'signup' ? tr('auth.submitSignup') : tr('auth.submitLogin');
        }
        updatePasswordStrengthUi();
        updateResendButtonText();
        updateSignupAvatarUi();
    }

    function ensureUserDoc(u, fallbackName) {
        var waitP = pendingSignupPromise ? pendingSignupPromise.catch(function () {}) : Promise.resolve();
        return waitP.then(function () {
            var ref = db.collection('users').doc(u.uid);
            var currentPref = (global.HamjaI18n && global.HamjaI18n.getPref()) || 'bn';
            return ref.get().then(function (snap) {
                if (!snap.exists) {
                    var nm = fallbackName || u.displayName || (u.email || '').split('@')[0] || 'Student';
                    var photoUrl = (u.photoURL && String(u.photoURL).indexOf('https://') === 0) ? u.photoURL : '';
                    return ref.set({
                        name: nm,
                        email: u.email || '',
                        username: (u.email || '').split('@')[0] || 'student',
                        bio: '',
                        status: 'online',
                        online: true,
                        lastSeenPrivacy: 'everyone',
                        photoData: photoUrl,
                        streak: 0,
                        lastStudyDate: '',
                        totalStudySeconds: 0,
                        language: currentPref,
                        showInFeed: true,
                        createdAt: FV.serverTimestamp(),
                        lastSeen: FV.serverTimestamp()
                    });
                }
            });
        });
    }

    function saveRememberedEmail(email) {
        try {
            if (scStore && typeof scStore.set === 'function' && email) {
                scStore.set(LAST_EMAIL_KEY, email);
            }
        } catch (e) {}
    }

    function init(opts) {
        authOpts = opts || {};

        // Restore last used email (never password)
        try {
            var remembered = scStore && typeof scStore.get === 'function' ? scStore.get(LAST_EMAIL_KEY, '') : '';
            if (remembered && $('scAuthEmail') && !$('scAuthEmail').value) {
                $('scAuthEmail').value = remembered;
            }
        } catch (e) {}

        // Auth Gate Quick Language Toggle (বাং | EN)
        var toggleBox = $('scAuthLangToggle');
        if (toggleBox) {
            toggleBox.addEventListener('click', function (e) {
                var btn = e.target.closest ? e.target.closest('[data-lang-toggle]') : null;
                if (!btn) return;
                Core.haptic('tap');
                var lang = btn.getAttribute('data-lang-toggle');
                if (global.HamjaI18n) {
                    global.HamjaI18n.setLang(lang, { persistCloud: false });
                    refreshAuthLabels();
                }
            });
        }

        // Mobile keyboard-friendly focus scrolling
        ['scAuthName', 'scAuthEmail', 'scAuthPassword', 'scForgotPanelEmail'].forEach(function (id) {
            var el = $(id);
            if (!el) return;
            el.addEventListener('focus', function () {
                setTimeout(function () {
                    try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
                }, 260);
            });
        });

        // Live validation & password strength listeners
        if ($('scAuthName')) {
            $('scAuthName').addEventListener('input', function () {
                setFieldValidation($('scNameField'), this.value.trim().length >= 2, false);
            });
        }
        if ($('scAuthEmail')) {
            $('scAuthEmail').addEventListener('input', function () {
                setFieldValidation($('scEmailField'), isValidEmail(this.value), false);
            });
        }
        if ($('scAuthPassword')) {
            $('scAuthPassword').addEventListener('input', function () {
                setFieldValidation($('scPassField'), this.value.length >= 6, false);
                updatePasswordStrengthUi();
            });
        }
        if ($('scForgotPanelEmail')) {
            $('scForgotPanelEmail').addEventListener('input', function () {
                setFieldValidation($('scForgotEmailField'), isValidEmail(this.value), false);
            });
        }

        // Tabs with sliding pill indicator
        var tabWrap = $('scAuthTabs');
        document.querySelectorAll('.sc-auth-tab').forEach(function (t) {
            t.addEventListener('click', function () {
                Core.haptic('tap');
                authMode = t.getAttribute('data-mode') || 'login';
                document.querySelectorAll('.sc-auth-tab').forEach(function (x) {
                    x.classList.toggle('active', x === t);
                });
                if (tabWrap) tabWrap.classList.toggle('is-signup', authMode === 'signup');
                if ($('scNameField')) $('scNameField').style.display = authMode === 'signup' ? '' : 'none';
                if ($('scForgotRow')) $('scForgotRow').style.display = authMode === 'login' ? '' : 'none';
                if ($('scAuthPassword')) {
                    $('scAuthPassword').setAttribute('autocomplete', authMode === 'signup' ? 'new-password' : 'current-password');
                }
                refreshAuthLabels();
                refreshValidationStates(false);
                hideAuthError();
            });
        });

        // Show / Hide Password toggle
        var passToggle = $('scPassToggleBtn');
        var passInput = $('scAuthPassword');
        if (passToggle && passInput) {
            passToggle.addEventListener('click', function () {
                Core.haptic('tap');
                var showing = passInput.type === 'text';
                passInput.type = showing ? 'password' : 'text';
                var ico = passToggle.querySelector('i');
                if (ico) ico.className = showing ? 'fas fa-eye' : 'fas fa-eye-slash';
            });
        }

        // Signup Avatar Picker & Circular Cropper
        function handlePickedSignupFile(file) {
            if (!file) return;
            var loaderP = (global.HamjaLoadPhotoEditor && typeof global.HamjaLoadPhotoEditor === 'function')
                ? global.HamjaLoadPhotoEditor()
                : Promise.resolve(global.HamjaPhotoEditor);
            loaderP.then(function (editor) {
                if (!editor || typeof editor.openAvatarCrop !== 'function') return;
                editor.openAvatarCrop(file).then(function (res) {
                    if (!res || !res.blob) return;
                    pendingAvatarBlob = res.blob;
                    pendingAvatarPreview = res.dataUrl || '';
                    updateSignupAvatarUi();
                });
            }).catch(function () {});
        }

        if ($('scSignupAvatarBtn')) {
            $('scSignupAvatarBtn').addEventListener('click', function () {
                Core.haptic('tap');
                openAvatarSourceSheet();
            });
        }
        if ($('scAvSheetBg')) $('scAvSheetBg').addEventListener('click', closeAvatarSourceSheet);
        if ($('scAvPickGallery')) {
            $('scAvPickGallery').addEventListener('click', function () {
                closeAvatarSourceSheet();
                var inp = $('scSignupPhotoGalleryInput');
                if (inp) { inp.value = ''; inp.click(); }
            });
        }
        if ($('scAvPickCamera')) {
            $('scAvPickCamera').addEventListener('click', function () {
                closeAvatarSourceSheet();
                var inp = $('scSignupPhotoCameraInput');
                if (inp) { inp.value = ''; inp.click(); }
            });
        }
        if ($('scAvPickRemove')) {
            $('scAvPickRemove').addEventListener('click', function () {
                pendingAvatarBlob = null;
                pendingAvatarPreview = '';
                updateSignupAvatarUi();
                closeAvatarSourceSheet();
            });
        }
        if ($('scSignupPhotoGalleryInput')) {
            $('scSignupPhotoGalleryInput').addEventListener('change', function () {
                var f = this.files && this.files[0];
                handlePickedSignupFile(f);
            });
        }
        if ($('scSignupPhotoCameraInput')) {
            $('scSignupPhotoCameraInput').addEventListener('change', function () {
                var f = this.files && this.files[0];
                handlePickedSignupFile(f);
            });
        }

        // Email / Password Form Submit
        var form = $('scAuthForm');
        if (form) {
            form.addEventListener('submit', function (ev) {
                ev.preventDefault();
                var email = ($('scAuthEmail') ? $('scAuthEmail').value : '').trim();
                var pass = $('scAuthPassword') ? $('scAuthPassword').value : '';
                var name = ($('scAuthName') ? $('scAuthName').value : '').trim();
                hideAuthError();
                refreshValidationStates(true);

                if (authMode === 'signup' && name.length < 2) {
                    showAuthError(tr('auth.errNameShort'));
                    return;
                }
                if (!isValidEmail(email)) {
                    showAuthError(tr('auth.errEmailInvalid'));
                    return;
                }
                if (pass.length < 6) {
                    showAuthError(tr('auth.errPassShort'));
                    return;
                }

                saveRememberedEmail(email);
                setAuthLoading(true, false);
                var currentPref = (global.HamjaI18n && global.HamjaI18n.getPref()) || 'bn';
                var p;
                if (authMode === 'signup') {
                    var blobToUpload = pendingAvatarBlob;
                    var signupTask = auth.createUserWithEmailAndPassword(email, pass).then(function (cred) {
                        var u = cred.user;
                        if (global.AndroidBridge && typeof global.AndroidBridge.syncNativeAuthEmail === 'function') {
                            global.AndroidBridge.syncNativeAuthEmail(email, pass);
                        }
                        var baseDoc = {
                            name: name,
                            email: email,
                            username: email.split('@')[0],
                            bio: '',
                            status: 'online',
                            online: true,
                            lastSeenPrivacy: 'everyone',
                            photoData: '',
                            streak: 0,
                            lastStudyDate: '',
                            totalStudySeconds: 0,
                            language: currentPref,
                            showInFeed: true,
                            createdAt: FV.serverTimestamp(),
                            lastSeen: FV.serverTimestamp()
                        };
                        var baseWriteP = db.collection('users').doc(u.uid).set(baseDoc, { merge: true }).then(function () {
                            if (Core.UserCache) {
                                Core.UserCache.seed(u.uid, Object.assign({}, baseDoc, {
                                    lastSeen: Core.serverNowMs ? Core.serverNowMs() : Date.now()
                                }));
                            }
                        });
                        var authProfP = u.updateProfile({ displayName: name }).catch(function () {});
                        if (!blobToUpload) {
                            return Promise.all([baseWriteP, authProfP]);
                        }
                        if ($('scAuthSubmitText')) $('scAuthSubmitText').textContent = tr('auth.avatarUploading');
                        setAvatarUploadProgress(0.08);
                        return Promise.all([baseWriteP, authProfP]).then(function () {
                            return uploadAvatarBlobToCloudinary(blobToUpload, function (pct) {
                                setAvatarUploadProgress(Math.max(0.1, pct));
                            }).then(function (url) {
                                setAvatarUploadProgress(1);
                                if (Core.UserCache) Core.UserCache.seed(u.uid, { photoData: url });
                                return Promise.all([
                                    u.updateProfile({ displayName: name, photoURL: url }).catch(function () {}),
                                    db.collection('users').doc(u.uid).set({ photoData: url }, { merge: true }).catch(function () {})
                                ]).then(function () {
                                    if (typeof global.onProfilePhotoUpdated === 'function') {
                                        try { global.onProfilePhotoUpdated(url); } catch (e) {}
                                    }
                                });
                            }).catch(function () {
                                // Never block account creation if Cloudinary fails or offline
                                Core.showToast(tr('auth.avatarUploadSkipped'));
                            });
                        });
                    });
                    pendingSignupPromise = signupTask.finally(function () {
                        setAvatarUploadProgress(null);
                        pendingAvatarBlob = null;
                        pendingAvatarPreview = '';
                        updateSignupAvatarUi();
                        pendingSignupPromise = null;
                    });
                    p = pendingSignupPromise.then(function () {
                        setAuthLoading(false, true);
                        showAuthError(tr('auth.signupSuccess'), true);
                    });
                } else {
                    p = auth.signInWithEmailAndPassword(email, pass).then(function () {
                        if (global.AndroidBridge && typeof global.AndroidBridge.syncNativeAuthEmail === 'function') {
                            global.AndroidBridge.syncNativeAuthEmail(email, pass);
                        }
                        setAuthLoading(false, true);
                        showAuthError(tr('auth.loginSuccess'), true);
                    });
                }

                p.catch(function (err) {
                    setAuthLoading(false, false);
                    showAuthError(translateFirebaseError(err));
                });
            });
        }

        // Native Google Sign-In + Web Fallback
        if ($('scGoogleLoginBtn')) {
            $('scGoogleLoginBtn').addEventListener('click', function () {
                Core.haptic('tap');
                hideAuthError();
                if (global.AndroidBridge && typeof global.AndroidBridge.launchGoogleSignIn === 'function') {
                    global.AndroidBridge.launchGoogleSignIn();
                } else {
                    global.triggerWebGoogleSignIn();
                }
            });
        }

        global.triggerWebGoogleSignIn = function () {
            var provider = new firebase.auth.GoogleAuthProvider();
            auth.signInWithPopup(provider).then(function (result) {
                return ensureUserDoc(result.user);
            }).catch(function () {
                return auth.signInWithRedirect(provider);
            }).catch(function (err) {
                showAuthError(translateFirebaseError(err));
            });
        };

        global.onGoogleSignInSuccess = function (idToken) {
            var credential = firebase.auth.GoogleAuthProvider.credential(idToken);
            if (global.AndroidBridge && typeof global.AndroidBridge.syncNativeGoogleToken === 'function') {
                global.AndroidBridge.syncNativeGoogleToken(idToken);
            }
            auth.signInWithCredential(credential).then(function (result) {
                if (result && result.user && result.user.email) {
                    saveRememberedEmail(result.user.email);
                }
                return ensureUserDoc(result.user);
            }).then(function () {
                showAuthError(tr('auth.googleSuccess'), true);
            }).catch(function (err) {
                showAuthError(translateFirebaseError(err));
            });
        };

        // Integrated Forgot Password Panel Flow
        var forgotBtn = $('scForgotBtn');
        var forgotBackBtn = $('scForgotBackBtn');
        var forgotSuccessBackBtn = $('scForgotSuccessBackBtn');
        var forgotPanelForm = $('scForgotPanelForm');
        var forgotResendBtn = $('scForgotResendBtn');
        var forgotOpenEmailBtn = $('scForgotOpenEmailBtn');

        function setForgotLoading(loading) {
            var btn = $('scForgotPanelSubmit');
            var spn = $('scForgotSpinner');
            var ico = $('scForgotSendIco');
            var txt = $('scForgotSubmitText');
            if (btn) btn.disabled = loading;
            if (spn) spn.style.display = loading ? 'inline-block' : 'none';
            if (ico) ico.style.display = loading ? 'none' : 'inline-block';
            if (txt) txt.textContent = loading ? tr('auth.forgotSending') : tr('auth.forgotSend');
        }

        function sendResetForEmail(em, isResend) {
            var resEl = $('scForgotPanelResult');
            if (!isValidEmail(em)) {
                setFieldValidation($('scForgotEmailField'), false, true);
                if (resEl) {
                    resEl.textContent = tr('auth.errEmailInvalid');
                    resEl.className = 'sc-auth-error show';
                }
                Core.haptic('error');
                shakeCard();
                return;
            }
            if (resEl) resEl.className = 'sc-auth-error';
            saveRememberedEmail(em);
            setForgotLoading(true);
            if (isResend && forgotResendBtn) forgotResendBtn.disabled = true;

            auth.sendPasswordResetEmail(em).then(function () {
                Core.haptic('success');
                if ($('scForgotPanelForm')) $('scForgotPanelForm').style.display = 'none';
                if ($('scForgotDesc')) $('scForgotDesc').style.display = 'none';
                if ($('scForgotSuccessBox')) $('scForgotSuccessBox').style.display = 'block';
                startResendCountdown();
            }).catch(function (err) {
                var code = err && err.code ? err.code : '';
                // Privacy-preserving success on user-not-found unless invalid email / rate-limited / network error
                if (code === 'auth/user-not-found') {
                    Core.haptic('success');
                    if ($('scForgotPanelForm')) $('scForgotPanelForm').style.display = 'none';
                    if ($('scForgotDesc')) $('scForgotDesc').style.display = 'none';
                    if ($('scForgotSuccessBox')) $('scForgotSuccessBox').style.display = 'block';
                    startResendCountdown();
                    return;
                }
                Core.haptic('error');
                shakeCard();
                if (resEl) {
                    resEl.textContent = translateFirebaseError(err);
                    resEl.className = 'sc-auth-error show';
                }
            }).then(function () {
                setForgotLoading(false);
                if (isResend && resendSec === 0) updateResendButtonText();
            });
        }

        if (forgotBtn) {
            forgotBtn.addEventListener('click', function () {
                Core.haptic('tap');
                if ($('scForgotPanel')) {
                    switchPanel(true);
                } else if ($('scForgotModal')) {
                    var em = ($('scAuthEmail') ? $('scAuthEmail').value : '').trim();
                    if ($('scForgotEmail')) $('scForgotEmail').value = em;
                    if (typeof global.openModal === 'function') global.openModal('scForgotModal');
                }
            });
        }
        if (forgotBackBtn) {
            forgotBackBtn.addEventListener('click', function () {
                Core.haptic('tap');
                switchPanel(false);
            });
        }
        if (forgotSuccessBackBtn) {
            forgotSuccessBackBtn.addEventListener('click', function () {
                Core.haptic('tap');
                switchPanel(false);
            });
        }
        if (forgotPanelForm) {
            forgotPanelForm.addEventListener('submit', function (ev) {
                ev.preventDefault();
                var em = ($('scForgotPanelEmail') ? $('scForgotPanelEmail').value : '').trim();
                sendResetForEmail(em, false);
            });
        }
        if (forgotResendBtn) {
            forgotResendBtn.addEventListener('click', function () {
                if (resendSec > 0) return;
                Core.haptic('tap');
                var em = ($('scForgotPanelEmail') ? $('scForgotPanelEmail').value : '').trim();
                sendResetForEmail(em, true);
            });
        }
        if (forgotOpenEmailBtn) {
            forgotOpenEmailBtn.addEventListener('click', function () {
                Core.haptic('tap');
                try {
                    global.location.href = 'mailto:';
                } catch (e) {}
            });
        }

        refreshValidationStates(false);
        refreshAuthLabels();
    }

    global.HamjaAuth = {
        init: init,
        refreshAuthLabels: refreshAuthLabels,
        translateFirebaseError: translateFirebaseError,
        showAuthError: showAuthError,
        hideAuthError: hideAuthError,
        ensureUserDoc: ensureUserDoc
    };
})(window);

