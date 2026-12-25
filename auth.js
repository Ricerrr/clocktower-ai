'use strict';
// 说书人控制台登录口令与会话（本地局域网使用；口令/会话保存在 data/auth.json，不入库）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.BOTC_DATA_DIR || path.join(__dirname, 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30 天

let cache = null;
let generatedNow = false;

function randPassword(len = 8) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const buf = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += chars[buf[i] % chars.length];
  return s;
}
function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) || {}; } catch (e) { cache = {}; }
  if (!cache.sessions || typeof cache.sessions !== 'object') cache.sessions = {};
  if (process.env.BOTC_ST_PASSWORD) {
    cache.password = String(process.env.BOTC_ST_PASSWORD);
  } else if (!cache.password) {
    cache.password = randPassword(8);
    cache.generated = true;
    generatedNow = true;
    save();
  }
  return cache;
}
function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AUTH_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (e) { console.error('保存 auth.json 失败：' + e.message); }
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function getPassword() { return load().password; }
function usingEnvPassword() { return !!process.env.BOTC_ST_PASSWORD; }
// 是否启用说书人密码保护：默认关闭（打开 /st.html 直接进入控制台，无需密码）；
// 优先级：环境变量 BOTC_REQUIRE_AUTH=1 > data/auth.json 里的 requireAuth 开关 > 默认免密
function authRequired() {
  if (process.env.BOTC_REQUIRE_AUTH === '1') return true;
  if (process.env.BOTC_REQUIRE_AUTH === '0') return false;
  return !!load().requireAuth;
}
function wasGeneratedNow() { load(); return generatedNow; }
function checkPassword(pw) { return typeof pw === 'string' && pw.length > 0 && safeEqual(pw, load().password); }
// 切换「是否需要说书人密码」；开启时会把密码写入缓存供登录使用
function setRequireAuth(on) {
  const c = load();
  c.requireAuth = !!on;
  save();
  return !!c.requireAuth;
}

function prune() {
  const c = load(); const now = Date.now();
  for (const [t, exp] of Object.entries(c.sessions)) if (!(exp > now)) delete c.sessions[t];
}
function createSession() {
  const c = load(); prune();
  const token = 'S' + crypto.randomBytes(24).toString('hex');
  c.sessions[token] = Date.now() + SESSION_TTL;
  save();
  return { token, expiresAt: c.sessions[token] };
}
function checkSession(token) {
  if (!token || typeof token !== 'string') return false;
  const c = load(); prune();
  return !!(c.sessions[token] && c.sessions[token] > Date.now());
}
function destroySession(token) {
  const c = load();
  if (token && c.sessions[token]) { delete c.sessions[token]; save(); }
}
function changePassword(oldPw, newPw) {
  if (usingEnvPassword()) throw new Error('当前密码由环境变量 BOTC_ST_PASSWORD 指定，无法在页面修改');
  if (!checkPassword(oldPw)) throw new Error('原密码不正确');
  const np = String(newPw || '');
  if (np.length < 4 || np.length > 32) throw new Error('新密码长度需为 4-32 位');
  if (/\s/.test(np)) throw new Error('新密码不能包含空格');
  const c = load();
  c.password = np; c.generated = false;
  c.sessions = {}; // 改密后所有旧会话立即失效
  save();
  return true;
}

module.exports = { AUTH_FILE, getPassword, wasGeneratedNow, usingEnvPassword, authRequired, setRequireAuth, checkPassword, createSession, checkSession, destroySession, changePassword };
