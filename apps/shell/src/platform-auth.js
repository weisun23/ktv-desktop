'use strict';

const fs = require('fs');
const path = require('path');
const {createHash} = require('node:crypto');

const PLATFORM_INFO = Object.freeze({
  netease: { label: '网易云', loginUrl: 'https://music.163.com/', cookieUrl: 'https://music.163.com/', cookies: ['MUSIC_U', '__csrf', 'NMTID', '_ntes_nuid'] },
  qq: { label: 'QQ音乐', loginUrl: 'https://y.qq.com/', cookieUrl: 'https://y.qq.com/', cookies: ['qqmusic_key', 'qm_keyst', 'skey', 'p_skey', 'uin'] },
  kugou: { label: '酷狗', loginUrl: 'https://www.kugou.com/', cookieUrl: 'https://www.kugou.com/', cookies: ['token', 'userid', 'KugooID', 'kugouid'] },
  migu: { label: '咪咕', loginUrl: 'https://music.migu.cn/', cookieUrl: 'https://music.migu.cn/', cookies: ['migu_music_token', 'music_token', 'userid', 'sessionid', 'migu_music_userid'] },
});

function cookieHeader(cookies = []) {
  return cookies
    .filter((c) => c && c.name && c.value !== undefined)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

// Visitor IDs, CSRF tokens and user identifiers alone do not prove sign-in.
const AUTH_COOKIE_NAMES = Object.freeze({
  netease: ['music_u'],
  qq: ['qqmusic_key','qm_keyst','skey','p_skey'],
  kugou: ['token'],
  migu: ['migu_music_token','music_token'],
});
function validCookie(c) {
  return c && String(c.value || '').length > 0 &&
    (!Number.isFinite(c.expirationDate) || c.expirationDate * 1000 > Date.now());
}
function authCookies(platform, cookies = []) {
  const names = new Set(AUTH_COOKIE_NAMES[platform] || []);
  return cookies.filter(c => validCookie(c) && names.has(String(c.name || '').toLowerCase()));
}
function hasAuthCookie(platform, cookies = []) {
  return authCookies(platform, cookies).length > 0;
}
function parseCookieHeader(text) {
  return String(text || '').split(';').flatMap(part => {
    const i=part.indexOf('=');
    return i>0 ? [{name:part.slice(0,i).trim(),value:part.slice(i+1).trim()}] : [];
  });
}
function fingerprint(platform, cookies) {
  // Used solely to detect a fresh credential, without exposing secret values.
  return createHash('sha256').update(cookieHeader(authCookies(platform,cookies))).digest('hex');
}

class PlatformAuthService {
  constructor({ filePath, safeStorage, session, BrowserWindow, parentWindow } = {}) {
    this.filePath = filePath;
    this.safeStorage = safeStorage;
    this.session = session;
    this.BrowserWindow = BrowserWindow;
    this.parentWindow = parentWindow || null;
    this.data = this._load();
    this.loginWindows = new Map();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (raw && raw.version === 1 && raw.platforms && typeof raw.platforms === 'object') return raw;
    } catch { /* 首次运行或文件损坏 */ }
    return { version: 1, platforms: {} };
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  _encrypt(cookie) {
    if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
      throw new Error('系统安全存储不可用，拒绝保存明文 Cookie');
    }
    return this.safeStorage.encryptString(String(cookie)).toString('base64');
  }

  _decrypt(encoded) {
    try {
      if (!this.safeStorage || !encoded || !this.safeStorage.isEncryptionAvailable()) return '';
      return this.safeStorage.decryptString(Buffer.from(String(encoded), 'base64'));
    } catch {
      return '';
    }
  }

  async _readCookies(platform) {
    const ses = this.session?.fromPartition?.('persist:ktv-auth-' + platform);
    if (!ses?.cookies?.get) return [];
    try { return await ses.cookies.get({ url: PLATFORM_INFO[platform]?.cookieUrl }); } catch { return []; }
  }

  async _setSessionCookies(platform, cookie) {
    const info = PLATFORM_INFO[platform];
    const ses = this.session?.fromPartition?.('persist:ktv-auth-' + platform);
    if (!info || !ses?.cookies?.set) return { ok: false, error: '登录会话不可用' };
    let count = 0;
    for (const part of String(cookie || '').split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      if (!name) continue;
      try {
        await ses.cookies.set({ url: info.cookieUrl, name, value, path: '/' });
        count++;
      } catch { /* 单条 Cookie 失败不阻断其他条目 */ }
    }
    return count > 0 ? { ok: true, count } : { ok: false, error: '没有解析出有效 Cookie' };
  }

  _storedCookie(platform) {
    const record = this.data.platforms[platform];
    if (!record?.cookieEnc || (record.expiresAt && Number(record.expiresAt) <= Date.now())) return '';
    const text=this._decrypt(record.cookieEnc);
    return hasAuthCookie(platform,parseCookieHeader(text)) ? text : '';
  }

  async status() {
    const out = {};
    for (const [id, info] of Object.entries(PLATFORM_INFO)) {
      const record = this.data.platforms[id];
      const sessionCookies = await this._readCookies(id);
      const sessionLoggedIn = hasAuthCookie(id, sessionCookies);
      const fileCookie = this._storedCookie(id);
      const expiry = Number(record?.expiresAt || 0);
      out[id] = {
        id,
        label: info.label,
        needsAuth: true,
        loggedIn: sessionLoggedIn || !!fileCookie,
        sessionLoggedIn,
        fileLoggedIn: !!fileCookie,
        needsRelogin: !!record?.cookieEnc && !sessionLoggedIn && !fileCookie,
        credentialState: sessionLoggedIn ? 'present' : fileCookie ? 'stored' : expiry && expiry <= Date.now() ? 'expired' : 'missing',
        updatedAt: record?.updatedAt || 0,
      };
    }
    return out;
  }

  async getCookieHeader(platform) {
    const sessionCookies = await this._readCookies(platform);
    if (hasAuthCookie(platform, sessionCookies)) return cookieHeader(sessionCookies.filter(validCookie));
    return this._storedCookie(platform);
  }

  async importCookie(platform, cookie) {
    if (!PLATFORM_INFO[platform]) return { ok: false, reason: 'PLATFORM_UNAVAILABLE', error: '未知平台: ' + platform };
    const text = String(cookie || '').trim();
    if (!text || !hasAuthCookie(platform, parseCookieHeader(text))) return { ok: false, reason: 'AUTH_REQUIRED', error: '没有有效的登录凭证（访客标识不算登录）' };

    const sessionSaved = await this._setSessionCookies(platform, text);
    let fileSaved = false;
    try {
      this.data.platforms[platform] = { cookieEnc: this._encrypt(text), updatedAt: Date.now() };
      this._save();
      fileSaved = true;
    } catch { /* 安全存储不可用时仍可使用持久化 session */ }

    if (!sessionSaved.ok && !fileSaved) {
      return { ok: false, reason: 'SAFE_STORAGE_UNAVAILABLE', error: 'Cookie 保存失败，请检查系统安全存储' };
    }
    return { ok: true, sessionOnly: !fileSaved, status: (await this.status())[platform] };
  }

  async logout(platform) {
    delete this.data.platforms[platform];
    this._save();
    try {
      const ses = this.session?.fromPartition?.('persist:ktv-auth-' + platform);
      if (ses?.clearStorageData) await ses.clearStorageData();
      if (ses?.cookies?.get && ses?.cookies?.remove) {
        const cookies = await ses.cookies.get({});
        for (const c of cookies) {
          try { await ses.cookies.remove(c.url || PLATFORM_INFO[platform]?.cookieUrl, c.name); } catch { /* 忽略单条失败 */ }
        }
      }
    } catch { /* 清理失败不影响本地凭证删除 */ }
    return { ok: true, status: (await this.status())[platform] };
  }

  async _saveSessionCookies(platform) {
    const cookies = (await this._readCookies(platform)).filter(validCookie);
    const auth=authCookies(platform,cookies);
    if (!auth.length) return { ok: false, reason: 'AUTH_REQUIRED', error: '未检测到登录凭证，请先在平台官网中完成登录' };
    const expiry=auth.map(c=>Number(c.expirationDate)*1000).filter(n=>Number.isFinite(n)&&n>Date.now());
    // Preserve the native cookie's security options/expiry. Never re-create
    // a session cookie in Chromium merely to save it for this application.
    try {
      this.data.platforms[platform] = { cookieEnc: this._encrypt(cookieHeader(cookies)), updatedAt:Date.now(),
        ...(expiry.length ? {expiresAt:Math.min(...expiry)} : {}) };
      this._save();
    } catch { /* the official persisted session can still be used */ }
    return {ok:true,status:(await this.status())[platform]};
  }

  async openLogin(platform) {
    const info = PLATFORM_INFO[platform];
    if (!info) return { ok: false, reason: 'PLATFORM_UNAVAILABLE', error: '未知平台: ' + platform };
    if (!this.BrowserWindow || !this.session?.fromPartition) return { ok: false, reason: 'PLATFORM_UNAVAILABLE', error: '登录窗口不可用' };
    const old = this.loginWindows.get(platform);
    if (old && !old.isDestroyed?.()) { old.focus?.(); return { ok: true, alreadyOpen: true }; }

    const partition = 'persist:ktv-auth-' + platform;
    const loginWin = new this.BrowserWindow({
      width: 980,
      height: 720,
      minWidth: 760,
      minHeight: 560,
      title: info.label + '登录',
      parent: this.parentWindow || undefined,
      modal: false,
      autoHideMenuBar: true,
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    this.loginWindows.set(platform, loginWin);
    // Login uses the official page and its own scanning/confirmation method.
    // No injected credential-capture code or emulated provider protocol.
    const initial = fingerprint(platform, await this._readCookies(platform));
    return new Promise((resolve) => {
      let settled = false, checking = false, failures = 0;
      let timer, deadline;
      const finish = (result, close = false) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);clearTimeout(deadline);
        this.loginWindows.delete(platform);
        resolve(result);
        if (close && !loginWin.isDestroyed?.()) loginWin.close();
      };
      const check = async (onClose = false) => {
        if (settled || (checking && !onClose)) return;
        checking = true;
        try {
          const cookies = await this._readCookies(platform);
          if (settled) return;
          failures = 0;
          // Existing credentials should not auto-close a fresh official login
          // window. Wait for a different credential or for the user to close.
          if (hasAuthCookie(platform,cookies) && (onClose || fingerprint(platform,cookies)!==initial)) {
            const saved=await this._saveSessionCookies(platform);
            if (saved.ok) finish({ok:true,loggedIn:true,status:saved.status},!onClose);
            else if (onClose) finish(saved);
          } else if(onClose) finish({ok:false,reason:'AUTH_REQUIRED',error:'登录窗口已关闭，尚未检测到有效登录凭证。'});
        } catch {
          if (onClose || ++failures > 2) finish({ok:false,reason:'PLATFORM_UNAVAILABLE',error:'读取登录状态失败，请重新打开平台官网。'},!onClose);
        } finally {checking=false}
      };
      timer=setInterval(()=>void check(),2000);
      deadline=setTimeout(()=>finish({ok:false,reason:'AUTH_EXPIRED',error:'登录等待超时；可重新打开平台官网刷新二维码。'},true),180000);
      if(timer.unref)timer.unref();if(deadline.unref)deadline.unref();
      loginWin.on?.('closed',()=>void check(true));
      try {
        Promise.resolve(loginWin.loadURL(info.loginUrl)).catch(()=>finish({ok:false,reason:'PLATFORM_UNAVAILABLE',error:'平台官网未能打开，请检查网络后重试。'},true));
      } catch { finish({ok:false,reason:'PLATFORM_UNAVAILABLE',error:'平台官网未能打开，请检查网络后重试。'},true); }
    });
  }
}

module.exports = { PlatformAuthService, PLATFORM_INFO, cookieHeader, hasAuthCookie };
