'use strict';
// 统一错误 / 慢请求 / 客户端报错日志：写入 data/logs/*.log 并保留最近记录供界面查看
const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(process.env.BOTC_DATA_DIR || path.join(__dirname, 'data'), 'logs');
try { if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) {}
const ERR_FILE = path.join(LOG_DIR, 'error.log');
const SLOW_FILE = path.join(LOG_DIR, 'slow.log');
const MAX_FILE = 1024 * 1024; // 单文件 1MB 后自动轮转为 .1
const recent = [];
let errWrites = 0, slowWrites = 0;

function rotate(file, n) {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_FILE) {
      const old = file + '.1';
      try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch (e) {}
      fs.renameSync(file, old);
    }
  } catch (e) {}
}
function append(file, line, kind) {
  try {
    if (kind === 'err' && (++errWrites % 40 === 0)) rotate(file);
    if (kind === 'slow' && (++slowWrites % 40 === 0)) rotate(file);
    fs.appendFile(file, line + '\n', 'utf8', () => {});
  } catch (e) {}
}
function errInfo(err) {
  if (!err) return { message: '', stack: '' };
  if (typeof err === 'string') return { message: err, stack: '' };
  return { message: err.message || String(err), stack: err.stack || '', code: err.code || '' };
}
function error(scope, err, extra = {}) {
  const info = errInfo(err);
  const entry = { at: new Date().toISOString(), kind: 'error', scope: String(scope || ''), ...info, ...extra };
  recent.push(entry);
  if (recent.length > 400) recent.shift();
  try { console.error(`[error] ${entry.at} ${entry.scope}: ${entry.message}`); } catch (e) {}
  append(ERR_FILE, JSON.stringify(entry), 'err');
  return entry;
}
function access(info = {}) {
  const entry = { at: new Date().toISOString(), kind: 'access', ...info };
  if (entry.status >= 500 || entry.ms > 800) {
    recent.push(entry);
    if (recent.length > 400) recent.shift();
    append(ERR_FILE, JSON.stringify(entry), 'err');
  }
  append(SLOW_FILE, JSON.stringify(entry), 'slow');
  return entry;
}
function client(body = {}, extra = {}) {
  const entry = {
    at: new Date().toISOString(), kind: 'client',
    page: String(body.page || '').slice(0, 200), message: String(body.message || '').slice(0, 400),
    stack: String(body.stack || '').slice(0, 1500), ua: String(body.ua || '').slice(0, 200),
    atClient: String(body.at || '').slice(0, 40), ...extra
  };
  recent.push(entry);
  if (recent.length > 400) recent.shift();
  try { console.error(`[client] ${entry.page}: ${entry.message}`); } catch (e) {}
  append(ERR_FILE, JSON.stringify(entry), 'err');
  return entry;
}
function recentLines(limit = 120) {
  const n = Math.max(1, Math.min(400, Number(limit) || 120));
  return recent.slice(-n).map(e => `${e.at} [${e.kind}] ${e.scope || e.page || ''} ${e.message || ''}${e.code ? ' (' + e.code + ')' : ''}${e.status ? ' HTTP ' + e.status : ''}`.slice(0, 500));
}
function recentEntries(limit = 120) {
  const n = Math.max(1, Math.min(400, Number(limit) || 120));
  return recent.slice(-n);
}
module.exports = { LOG_DIR, ERR_FILE, SLOW_FILE, error, access, client, recentLines, recentEntries };
