import express from "express";
import archiver from "archiver";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const app = express();
const PORT = Number(process.env.PORT || 10000);

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

const BASE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Referer": "https://www.123pan.com/"
};

const PROVIDERS = [
  { id: "123pan", name: "123Pan", hosts: ["123pan.com", "www.123pan.com", "share.123pan.cn"], mode: "experimental", note: "Đọc danh sách và xin URL tải qua API chia sẻ. API của 123Pan có thể thay đổi hoặc từ chối link." },
  { id: "gdrive", name: "Google Drive", hosts: ["drive.google.com", "docs.google.com"], mode: "public-file", note: "Hỗ trợ link tệp công khai; thư mục và tệp cần quyền đăng nhập không được hỗ trợ." },
  { id: "dropbox", name: "Dropbox", hosts: ["dropbox.com", "www.dropbox.com", "dl.dropboxusercontent.com"], mode: "public-link", note: "Chuyển link chia sẻ công khai sang chế độ tải trực tiếp." },
  { id: "onedrive", name: "OneDrive", hosts: ["onedrive.live.com", "1drv.ms", "sharepoint.com"], mode: "public-link", note: "Thử chuyển link chia sẻ công khai sang endpoint tải của OneDrive." },
  { id: "box", name: "Box", hosts: ["app.box.com", "www.box.com", "box.com"], mode: "public-link", note: "Hỗ trợ link chia sẻ công khai bằng tham số tải." },
  { id: "direct", name: "Link tải trực tiếp", hosts: [], mode: "direct", note: "Mở link HTTPS trực tiếp do người dùng cung cấp." }
];

const DETECT_ONLY = [
  ["mega", "MEGA", ["mega.nz", "mega.co.nz"]],
  ["quark", "Quark", ["pan.quark.cn"]],
  ["aliyun", "Aliyun Drive", ["alipan.com", "aliyundrive.com"]],
  ["baidu", "Baidu Netdisk", ["pan.baidu.com"]],
  ["lanzou", "Lanzou", ["lanzou.com", "lanzoui.com", "lanzoux.com", "lanzn.com"]],
  ["uc", "UC Drive", ["drive.uc.cn"]],
  ["tianyi", "Tianyi Cloud", ["cloud.189.cn", "h5.cloud.189.cn", "open.e.189.cn"]],
  ["weiyun", "Weiyun", ["weiyun.com"]],
  ["pikpak", "PikPak", ["mypikpak.com", "pikpak.com"]],
  ["115", "115 Cloud", ["115.com", "115cdn.com"]],
  ["xunlei", "Xunlei", ["cloud.xunlei.com"]],
  ["mediafire", "MediaFire", ["mediafire.com", "www.mediafire.com"]],
  ["pcloud", "pCloud", ["pcloud.com", "u.pcloud.link"]],
  ["terabox", "TeraBox", ["terabox.com", "1024terabox.com", "4funbox.com"]],
  ["yandex", "Yandex Disk", ["disk.yandex.com", "yadi.sk"]]
];

function jsonError(res, status, message, extra = {}) {
  return res.status(status).json({ success: false, error: message, ...extra });
}

function parseUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").trim()); }
  catch { throw new Error("Link không hợp lệ. Hãy dán URL đầy đủ bắt đầu bằng https://."); }
  if (url.protocol !== "https:") throw new Error("Chỉ chấp nhận link HTTPS an toàn.");
  if (url.username || url.password) throw new Error("Không chấp nhận URL có thông tin đăng nhập nhúng.");
  return url;
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

function detectProvider(url) {
  const host = url.hostname.toLowerCase();
  for (const p of PROVIDERS) {
    if (p.hosts.some(domain => hostMatches(host, domain))) return p;
  }
  for (const item of DETECT_ONLY) {
    const id = item[0], name = item[1], hosts = item[2];
    if (hosts.some(domain => hostMatches(host, domain))) {
      return { id, name, mode: "detected-only", note: "Đã nhận diện link nhưng chưa có bộ giải mã/tải ổn định. Dịch vụ có thể cần API hoặc quyền truy cập riêng." };
    }
  }
  return { ...PROVIDERS.find(p => p.id === "direct"), name: "Link HTTPS khác" };
}

function parse123Pan(url) {
  const host = url.hostname.toLowerCase();
  const allowed = ["123pan.com", "www.123pan.com", "share.123pan.cn"];
  if (!allowed.some(domain => hostMatches(host, domain))) throw new Error("Domain không phải 123Pan.");
  const match = url.pathname.match(/\/(?:s|123pan)\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error("Không tìm thấy mã chia sẻ 123Pan trong link.");
  const shareKey = match[1];
  const isShareHost = host.endsWith(".share.123pan.cn") || host === "share.123pan.cn";
  return {
    shareKey,
    password: url.searchParams.get("pwd") || "",
    apiOrigin: isShareHost ? url.origin : "https://www.123pan.com",
    referer: isShareHost
      ? url.origin + "/123pan/" + shareKey
      : "https://www.123pan.com/s/" + shareKey
  };
}


function parseTianyiShare(url) {
  const host = url.hostname.toLowerCase();
  if (host !== "cloud.189.cn" && host !== "h5.cloud.189.cn") {
    throw new Error("Đây không phải domain chia sẻ Tianyi được hỗ trợ.");
  }

  // Tianyi có hai dạng link chia sẻ:
  // 1) https://cloud.189.cn/t/CODE
  // 2) https://h5.cloud.189.cn/share.html#/t/CODE
  let match = url.pathname.match(/^\/t\/([A-Za-z0-9_-]+)\/?$/);
  if (!match && host === "h5.cloud.189.cn") {
    match = url.hash.match(/^#\/t\/([A-Za-z0-9_-]+)\/?$/);
  }
  if (!match) {
    throw new Error("Không tìm thấy mã chia sẻ Tianyi. Dùng https://cloud.189.cn/t/MÃ_CHIA_SẺ hoặc https://h5.cloud.189.cn/share.html#/t/MÃ_CHIA_SẺ.");
  }

  return {
    shareCode: match[1],
    accessCode: url.searchParams.get("pwd") || url.searchParams.get("accessCode") || url.searchParams.get("passcode") || "",
    referer: "https://cloud.189.cn/t/" + encodeURIComponent(match[1])
  };
}

function decodeTianyiXmlText(value) {
  return String(value || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&").trim();
}

function parseTianyiXml(xml) {
  const root = {};
  const stack = [{ name: "", value: root, text: "" }];
  const tokens = String(xml || "").match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![^>]*>|<[^>]+>|[^<]+/g) || [];
  const add = (target, key, value) => {
    if (Object.prototype.hasOwnProperty.call(target, key)) {
      if (!Array.isArray(target[key])) target[key] = [target[key]];
      target[key].push(value);
    } else target[key] = value;
  };
  for (const token of tokens) {
    if (token.startsWith("<!--") || token.startsWith("<?") || token.startsWith("<!")) {
      if (token.startsWith("<![CDATA[")) stack[stack.length - 1].text += token.slice(9, -3);
      continue;
    }
    if (token.startsWith("</")) {
      if (stack.length <= 1) continue;
      const frame = stack.pop();
      const value = Object.keys(frame.value).length ? frame.value : decodeTianyiXmlText(frame.text);
      add(stack[stack.length - 1].value, frame.name, value);
    } else if (token.startsWith("<")) {
      const match = token.match(/^<\s*([A-Za-z_][\w:.-]*)/);
      if (!match) continue;
      const name = match[1].split(":").pop();
      if (/\/\s*>$/.test(token)) add(stack[stack.length - 1].value, name, "");
      else stack.push({ name, value: {}, text: "" });
    } else {
      stack[stack.length - 1].text += token;
    }
  }
  while (stack.length > 1) {
    const frame = stack.pop();
    add(stack[stack.length - 1].value, frame.name,
      Object.keys(frame.value).length ? frame.value : decodeTianyiXmlText(frame.text));
  }
  return root;
}

function findTianyiValue(value, names, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return undefined;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(value, name) && value[name] !== "" && value[name] != null) return value[name];
  }
  for (const child of Object.values(value)) {
    const found = findTianyiValue(child, names, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findTianyiObject(value, requiredKey, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return null;
  if (Object.prototype.hasOwnProperty.call(value, requiredKey)) return value;
  for (const child of Object.values(value)) {
    const found = findTianyiObject(child, requiredKey, depth + 1);
    if (found) return found;
  }
  return null;
}

function createTianyiSignature(params) {
  const canonical = Object.keys(params).sort()
    .map(key => key + "=" + String(params[key] ?? ""))
    .join("&");
  return createHash("md5").update(canonical, "utf8").digest("hex");
}

async function requestTianyi(path, params, referer, options = {}) {
  const endpoint = new URL((options.host || "https://cloud.189.cn") + path);
  const method = options.method || "GET";
  const headers = {
    ...BASE_HEADERS,
    "Accept": "application/json, text/plain, */*",
    "Referer": referer || "https://cloud.189.cn/",
    "Origin": "https://cloud.189.cn",
    "Sign-Type": "1",
    ...(options.signed ? {
      "Signature": createTianyiSignature({
        ...(params || {}),
        Timestamp: options.timestamp,
        AppKey: options.appKey
      }),
      "Timestamp": options.timestamp,
      "AppKey": options.appKey
    } : {}),
    ...(options.form ? { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
    ...(options.accessCookie ? { "Cookie": options.accessCookie } : {})
  };
  let body;
  if (method === "GET") {
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && (value !== "" || options.keepEmptyParams)) endpoint.searchParams.set(key, String(value));
    }
  } else if (options.form) {
    body = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && value !== "") body.set(key, String(value));
    }
    body = body.toString();
  } else if (params && Object.keys(params).length) {
    body = JSON.stringify(params);
    headers["Content-Type"] = "application/json;charset=UTF-8";
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method, headers, body,
      signal: AbortSignal.timeout(25000),
      redirect: "follow"
    });
  } catch (error) {
    const info = networkInfo(error);
    throw new Error("Không kết nối được Tianyi Cloud: " + info.code + " — " + info.message);
  }

  const raw = await response.text();
  const contentType = response.headers.get("content-type") || "";
  let data;
  try {
    const trimmed = raw.replace(/^\uFEFF/, "").trim();
    if (trimmed.startsWith("<")) data = parseTianyiXml(trimmed);
    else data = JSON.parse(trimmed);
  } catch {
    const sample = raw.replace(/\s+/g, " ").trim().slice(0, 180);
    const kind = /html/i.test(contentType) || /<!doctype html|<html/i.test(raw)
      ? "trang HTML (có thể là trang xác thực hoặc chống truy cập tự động)"
      : "định dạng không nhận diện";
    throw new Error("Tianyi trả " + kind + " thay vì JSON/XML (HTTP " + response.status + ", Content-Type: " + (contentType || "không có") + "). Phản hồi: " + (sample || "(rỗng)"));
  }
  if (!response.ok) {
    const sample = raw.replace(/\\s+/g, " ").trim().slice(0, 500);
    throw new Error(
      "Tianyi Cloud HTTP " + response.status +
      " tại " + method + " " + path +
      " (Content-Type: " + (contentType || "không có") + "). Phản hồi gốc: " +
      (sample || "(rỗng)")
    );
  }
  const codeValue = findTianyiValue(data, ["res_code", "resCode", "code"]);
  const code = codeValue === undefined ? 0 : Number(codeValue);
  if (Number.isFinite(code) && code !== 0) {
    const message = findTianyiValue(data, ["res_message", "resMessage", "message", "msg"]) || "Yêu cầu bị từ chối.";
    const error = new Error("Tianyi Cloud (" + codeValue + "): " + message);
    error.providerCode = codeValue;
    throw error;
  }
  return data;
}

async function getTianyiShareInfo(link) {
  const accessCookie = link.accessCode ? "share_" + link.shareCode + "=" + link.accessCode : "";
  const referer = "https://cloud.189.cn/web/share?code=" + encodeURIComponent(link.shareCode);

  // Tianyi's public-share V2 endpoint expects a form POST containing shareCode.
  // Do not invent a client signature: the share web client uses Sign-Type: 1.
  const raw = await requestTianyi("/api/open/share/getShareInfoByCodeV2.action",
    { shareCode: link.shareCode }, referer, {
      method: "POST",
      form: true,
      accessCookie,
      host: "https://cloud.189.cn"
    });

  const info = raw && raw.data && typeof raw.data === "object" ? raw.data : raw;
  let shareId = findTianyiValue(info, ["shareId", "shareID", "ShareId"]);

  // Some shares only return shareId after access-code validation.
  const needAccessCode = String(
    info && (info.needAccessCode ?? info.need_access_code) ?? ""
  ) === "1" || Boolean(info && info.needAccessCode === true);

  if (!shareId) {
    if (needAccessCode && !link.accessCode) {
      throw new Error("Link Tianyi này yêu cầu mã truy cập. Hãy nhập mã chia sẻ rồi thử lại.");
    }
    const checkUrl = new URL("https://cloud.189.cn/api/open/share/checkAccessCode.action");
    checkUrl.searchParams.set("shareCode", link.shareCode);
    checkUrl.searchParams.set("accessCode", link.accessCode || "");
    const checked = await requestTianyi(checkUrl.pathname, Object.fromEntries(checkUrl.searchParams), referer, {
      method: "GET",
      accessCookie,
      host: "https://cloud.189.cn"
    });
    shareId = findTianyiValue(checked, ["shareId", "shareID", "ShareId"]);
    if (!shareId) {
      throw new Error("Tianyi không trả shareId sau khi kiểm tra link/mã truy cập. Hãy kiểm tra link còn hiệu lực và mã truy cập.");
    }
  }

  const rootFileId = info && (info.fileId ?? info.fileID ?? info.id) ??
    findTianyiValue(raw, ["fileId", "fileID", "rootFileId"]);
  const isFolderValue = info && (info.isFolder ?? info.is_folder);
  const isFolder = isFolderValue === false || String(isFolderValue).toLowerCase() === "false" || String(isFolderValue) === "0"
    ? false : true;
  if (rootFileId === undefined || rootFileId === null || String(rootFileId).trim() === "") {
    if (isFolder) {
      throw new Error("Tianyi trả shareId nhưng không có fileId gốc trong metadata; không thể liệt kê thư mục.");
    }
  }

  const shareMode = info && (info.shareMode ?? info.share_mode) ??
    findTianyiValue(raw, ["shareMode", "share_mode"]);

  return {
    shareId: String(shareId),
    rootFileId: rootFileId == null ? "" : String(rootFileId),
    shareDirFileId: rootFileId == null ? "" : String(rootFileId),
    shareMode: shareMode !== undefined && shareMode !== null && shareMode !== "" ? String(shareMode) : "1",
    verifyCode: info && (info.verifyCode ?? info.verify_code) ??
      findTianyiValue(raw, ["verifyCode", "verify_code"]) ?? "",
    isFolder,
    info
  };
}

function normalizeTianyiList(raw) {
  const root = findTianyiObject(raw, "folderList") ||
    findTianyiObject(raw, "fileList") ||
    raw;
  const foldersValue = root && root.folderList;
  const filesValue = root && root.fileList;
  const folders = Array.isArray(foldersValue) ? foldersValue : foldersValue ? [foldersValue] : [];
  const files = Array.isArray(filesValue) ? filesValue : filesValue ? [filesValue] : [];
  return [
    ...folders.map(item => ({
      name: item.name || item.fileName || "Thư mục",
      size: 0,
      fileId: item.id ?? item.fileId ?? item.fileID ?? null,
      type: 1,
      downloadUrl: ""
    })),
    ...files.map(item => ({
      name: item.name || item.fileName || "Tệp không tên",
      size: Number(item.size ?? item.fileSize ?? 0),
      fileId: item.id ?? item.fileId ?? item.fileID ?? null,
      type: 0,
      downloadUrl: item.downloadUrl || item.fileDownloadUrl || ""
    }))
  ];
}

async function listTianyiShare(link, parentFileId = null) {
  const share = await getTianyiShareInfo(link);
  if (!share.isFolder) {
    throw new Error("Link Tianyi trỏ tới một tệp đơn, không phải thư mục. Cần dùng metadata của tệp để xin URL tải.");
  }
  const isRoot = parentFileId === null || parentFileId === undefined || parentFileId === "";
  const parent = String(isRoot ? share.rootFileId : parentFileId);
  if (!parent) throw new Error("Thiếu fileId thư mục Tianyi.");
  const output = [];
  for (let pageNum = 1; pageNum <= 500; pageNum++) {
    const params = {
      pageNum,
      pageSize: 100,
      fileId: parent,
      shareDirFileId: parent,
      isFolder: "true",
      shareId: share.shareId,
      shareMode: share.shareMode || "1",
      iconOption: 5,
      orderBy: "lastOpTime",
      descending: "true",
      accessCode: link.accessCode || ""
    };
    const accessCookie = link.accessCode ? "share_" + link.shareCode + "=" + link.accessCode : "";
    let raw;
    try {
      raw = await requestTianyi("/api/open/share/listShareDir.action", params,
        "https://cloud.189.cn/web/share?code=" + encodeURIComponent(link.shareCode), {
          accessCookie,
          host: "https://cloud.189.cn"
        });
    } catch (error) {
      const diagnostic = " [Tianyi params: fileId=" + parent +
        ", shareDirFileId=" + parent +
        ", shareMode=" + share.shareMode +
        ", accessCodeProvided=" + Boolean(link.accessCode) + "]";
      throw new Error(error.message + diagnostic);
    }
    const normalized = normalizeTianyiList(raw);
    output.push(...normalized);
    const pageRoot = findTianyiObject(raw, "folderList") ||
      findTianyiObject(raw, "fileList") || raw;
    const count = Number(pageRoot && (pageRoot.count ?? pageRoot.fileListSize ?? pageRoot.total) || 0);
    if (normalized.length < 100 || (count && output.length >= count)) break;
  }
  return output;
}

async function collectTianyiFiles(link, parentFileId = null, prefix = "", depth = 0, state = { files: [], folders: [], visited: new Set() }) {
  if (depth > 20) throw new Error("Thư mục Tianyi lồng quá sâu; đã dừng để tránh vòng lặp.");
  const key = parentFileId === null || parentFileId === undefined ? "ROOT" : String(parentFileId);
  if (state.visited.has(key)) return state;
  state.visited.add(key);
  const items = await listTianyiShare(link, parentFileId);
  for (const item of items) {
    if (!item.fileId) continue;
    const name = safeArchiveName(item.name);
    const path = prefix ? prefix + "/" + name : name;
    if (Number(item.type) === 1) {
      state.folders.push({ fileId: String(item.fileId), path });
      await collectTianyiFiles(link, String(item.fileId), path, depth + 1, state);
    } else {
      state.files.push({ file: item, path });
      if (state.files.length > 1000) throw new Error("Thư mục Tianyi có hơn 1.000 tệp; vượt giới hạn an toàn của ZIP.");
    }
  }
  return state;
}

async function getTianyiDownloadUrl(link, file) {
  let raw = String(file && file.downloadUrl || file && file.fileDownloadUrl || "").trim();
  if (!raw && file && file.fileId) {
    const share = await getTianyiShareInfo(link);
    const accessCookie = link.accessCode ? "share_" + link.shareCode + "=" + link.accessCode : "";
    const payload = await requestTianyi("/api/open/file/getFileDownloadUrl.action", {
      fileId: String(file.fileId), dt: 1, shareId: share.shareId,
      accessCode: link.accessCode || undefined,
      verifyCode: share.verifyCode || undefined
    }, "https://cloud.189.cn/web/share?code=" + encodeURIComponent(link.shareCode), { accessCookie });
    raw = String(findTianyiValue(payload, ["fileDownloadUrl", "downloadUrl", "DownloadUrl", "downloadURL"]) || "").trim();
  }
  if (!raw) throw new Error("Tianyi không cấp URL tải cho tệp này. Có thể link không cho tải trực tiếp hoặc API yêu cầu quyền truy cập bổ sung.");
  let url;
  try { url = new URL(raw.startsWith("//") ? "https:" + raw : raw); }
  catch { throw new Error("Tianyi trả URL tải không hợp lệ."); }
  if (url.protocol !== "https:" || !hostMatches(url.hostname.toLowerCase(), "189.cn")) {
    throw new Error("Tianyi trả URL tải ngoài domain được phép; đã chặn vì lý do an toàn.");
  }
  return url.toString();
}

function googleDriveFile(url) {
  const patterns = [
    { pattern: /\/file\/d\/([A-Za-z0-9_-]+)/, kind: "file" },
    { pattern: /\/document\/d\/([A-Za-z0-9_-]+)/, kind: "document" },
    { pattern: /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/, kind: "spreadsheet" },
    { pattern: /\/presentation\/d\/([A-Za-z0-9_-]+)/, kind: "presentation" }
  ];
  for (const item of patterns) {
    const match = url.pathname.match(item.pattern);
    if (match) return { id: match[1], kind: item.kind };
  }
  const id = url.searchParams.get("id") || "";
  return id ? { id, kind: "file" } : null;
}

function toBase64Url(value) {
  return Buffer.from(value, "utf8").toString("base64")
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function resolvePublicDownload(url, provider) {
  const out = new URL(url.toString());
  if (provider.id === "gdrive") {
    const file = googleDriveFile(url);
    if (!file) throw new Error("Không tìm thấy mã tệp Google Drive. Link thư mục chưa được hỗ trợ.");
    if (file.kind === "document") return { downloadUrl: "https://docs.google.com/document/d/" + encodeURIComponent(file.id) + "/export?format=pdf", method: "Google Docs public export (PDF)" };
    if (file.kind === "spreadsheet") return { downloadUrl: "https://docs.google.com/spreadsheets/d/" + encodeURIComponent(file.id) + "/export?format=xlsx", method: "Google Sheets public export (XLSX)" };
    if (file.kind === "presentation") return { downloadUrl: "https://docs.google.com/presentation/d/" + encodeURIComponent(file.id) + "/export?format=pptx", method: "Google Slides public export (PPTX)" };
    return { downloadUrl: "https://drive.google.com/uc?export=download&id=" + encodeURIComponent(file.id), method: "Google Drive public file" };
  }
  if (provider.id === "dropbox") {
    out.searchParams.set("dl", "1");
    out.searchParams.delete("raw");
    return { downloadUrl: out.toString(), method: "Dropbox shared link" };
  }
  if (provider.id === "onedrive") {
    const shareToken = "u!" + toBase64Url(url.toString());
    return { downloadUrl: "https://api.onedrive.com/v1.0/shares/" + shareToken + "/root/content", method: "OneDrive public share endpoint" };
  }
  if (provider.id === "box") {
    out.searchParams.set("download", "1");
    return { downloadUrl: out.toString(), method: "Box public shared link" };
  }
  if (provider.id === "direct") {
    return { downloadUrl: url.toString(), method: "HTTPS direct link" };
  }
  throw new Error("Nhà cung cấp này hiện mới nhận diện link, chưa hỗ trợ tạo link tải.");
}

function networkInfo(error) {
  const cause = error && error.cause;
  return {
    name: error && error.name || "Error",
    code: cause && cause.code || error && error.code || cause && cause.name || error && error.name || "UNKNOWN",
    message: error && error.message || "Lỗi mạng không xác định"
  };
}

function safePreview(value, link) {
  let output = String(value || "").slice(0, 350);
  for (const secret of [link && link.shareKey, link && link.password]) {
    if (secret) output = output.replaceAll(secret, "[REDACTED]");
  }
  return output;
}

async function request123Pan(path, options = {}, link = null) {
  let response;
  try {
    const apiOrigin = link && link.apiOrigin ? link.apiOrigin : "https://www.123pan.com";
    const requestHeaders = {
      ...BASE_HEADERS,
      "Origin": apiOrigin,
      "Referer": link && link.referer ? link.referer : "https://www.123pan.com/",
      "platform": "web",
      "app-version": "3",
      ...(options.headers || {})
    };
    response = await fetch(apiOrigin + "/b/api" + path, {
      ...options,
      headers: requestHeaders,
      signal: AbortSignal.timeout(25000)
    });
  } catch (error) {
    const info = networkInfo(error);
    throw new Error("Không kết nối được máy chủ 123Pan: " + info.code + " — " + info.message);
  }

  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  let data;
  try { data = JSON.parse(body.replace(/^\uFEFF/, "")); }
  catch {
    console.error("123PAN NON-JSON", {
      path, status: response.status, contentType,
      preview: safePreview(body, link)
    });
    if (response.status === 404) {
      throw new Error("API danh sách 123Pan trả HTTP 404 (HTML). Endpoint có thể đã đổi hoặc link không còn được phục vụ; chưa thể lấy danh sách bằng API hiện tại.");
    }
    throw new Error("123Pan trả dữ liệu không phải JSON (HTTP " + response.status + ", " + (contentType || "không rõ kiểu dữ liệu") + ").");
  }

  console.log("123PAN RESPONSE", { path, status: response.status, code: data && data.code });
  if (!response.ok) throw new Error("Máy chủ 123Pan trả HTTP " + response.status + ".");
  if (data && data.code !== undefined && Number(data.code) !== 0) {
    if (Number(data.code) === 5112) { const error = new Error("123Pan từ chối link với mã 5112: gói lưu lượng trích xuất/chia sẻ của người chia sẻ không đủ. Đây là giới hạn từ 123Pan; tài khoản người tải hoặc MultiCloud không thể tự tăng hạn mức."); error.providerCode = 5112; throw error; }
    throw new Error("123Pan (" + data.code + "): " + (data.message || data.msg || "Yêu cầu bị từ chối."));
  }
  return data;
}

function getInfoList(data) {
  const list = data && (data.data && (data.data.InfoList || data.data.infoList) || data.InfoList);
  return Array.isArray(list) ? list : [];
}

function normalize123PanFile(file) {
  return {
    name: file.FileName || file.FileNameNew || file.filename || file.name || "Tệp không tên",
    size: Number(file.Size ?? file.size ?? 0),
    fileId: file.FileId ?? file.FileID ?? file.fileId ?? file.fileID ?? null,
    etag: file.Etag ?? file.ETag ?? file.etag ?? "",
    s3KeyFlag: file.S3KeyFlag ?? file.S3keyFlag ?? file.s3KeyFlag ?? "",
    type: file.Type ?? file.type ?? 0,
    downloadUrl: file.DownloadUrl || file.DownloadURL || file.downloadUrl || ""
  };
}

async function list123Pan(link, parentFileId = "0") {
  const safeParentId = String(parentFileId || "0");
  if (!safeParentId.split("").every(ch => ch >= "0" && ch <= "9")) throw new Error("ParentFileId không hợp lệ.");
  const allFiles = [];
  for (let page = 1; page <= 100; page++) {
    const params = new URLSearchParams({
      limit: "100", next: "1", orderBy: "share_id", orderDirection: "desc",
      shareKey: link.shareKey, SharePwd: link.password,
      ParentFileId: safeParentId, Page: String(page)
    });
    const data = await request123Pan("/share/get?" + params.toString(), {}, link);
    const batch = getInfoList(data).map(normalize123PanFile);
    allFiles.push(...batch);
    if (batch.length < 100) break;
  }
  console.log("123PAN FILE COUNT", allFiles.length);
  return allFiles;
}

async function get123PanDownloadUrl(link, file) {
  if (file.downloadUrl) return parseUrl(file.downloadUrl).toString();
  if (!file.fileId) throw new Error("Thiếu FileID của tệp " + (file.name || ""));
  if (!file.etag) throw new Error("123Pan không cung cấp Etag cho tệp " + (file.name || "") + ".");
  const body = new URLSearchParams({
    Etag: String(file.etag), FileID: String(file.fileId),
    S3keyFlag: String(file.s3KeyFlag || ""),
    ShareKey: link.shareKey, Size: String(file.size || 0)
  });
  const data = await request123Pan("/share/download/info", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  }, link);
  const downloadUrl = data && data.data && (data.data.DownloadURL || data.data.DownloadUrl || data.data.downloadUrl) || "";
  if (!downloadUrl) throw new Error("123Pan không cấp URL tải cho " + (file.name || "tệp") + ".");
  return parseUrl(downloadUrl).toString();
}

function safeArchiveName(value) {
  const name = String(value || "file").split("").map(ch => ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? "_" : ch).join("");
  return (name && !name.split("").every(ch => ch === ".") ? name : "_").slice(0, 180) || "file";
}

async function collect123PanFiles(link, parentFileId = "0", prefix = "", depth = 0, state = { files: [], folders: [], visited: new Set() }) {
  if (depth > 25) throw new Error("Thư mục lồng quá sâu; dừng để tránh vòng lặp.");
  const folderKey = String(parentFileId);
  if (state.visited.has(folderKey)) return state;
  state.visited.add(folderKey);
  const items = await list123Pan(link, folderKey);
  for (const item of items) {
    const name = safeArchiveName(item.name);
    const relativePath = prefix ? prefix + "/" + name : name;
    if (Number(item.type) === 1) {
      if (item.fileId) {
        state.folders.push({ fileId: String(item.fileId), path: relativePath });
        await collect123PanFiles(link, String(item.fileId), relativePath, depth + 1, state);
      }
    } else {
      state.files.push({ file: item, path: relativePath });
      if (state.files.length > 1000) throw new Error("Thư mục có hơn 1.000 tệp; giới hạn an toàn của bản ZIP hiện tại là 1.000 tệp.");
    }
  }
  return state;
}


const aiRequestWindow = new Map();

function getFreeLLMConfig() {
  const baseUrl = String(process.env.FREELLMAPI_BASE_URL || "").trim();
  const apiKey = String(process.env.FREELLMAPI_API_KEY || "").trim();
  const model = String(process.env.FREELLMAPI_MODEL || "auto:fast").trim() || "auto:fast";
  if (!baseUrl || !apiKey) return null;
  const base = new URL(baseUrl);
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) {
    throw new Error("FREELLMAPI_BASE_URL phải dùng HTTPS.");
  }
  if (base.username || base.password || base.search || base.hash) {
    throw new Error("FREELLMAPI_BASE_URL không được chứa thông tin đăng nhập, query hoặc fragment.");
  }
  const basePath = base.pathname.replace(/\/+$/, "");
  const apiPath = basePath.endsWith("/v1") ? basePath + "/chat/completions" : basePath + "/v1/chat/completions";
  return { endpoint: base.origin + apiPath, apiKey, model };
}

function cleanAIInput(value, maxLength = 700) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, maxLength);
}

app.get("/api/ai/status", (_req, res) => {
  try {
    res.json({ success: true, configured: Boolean(getFreeLLMConfig()), model: process.env.FREELLMAPI_MODEL || "auto:fast" });
  } catch {
    res.json({ success: true, configured: false, model: "auto:fast", configurationError: true });
  }
});

app.post("/api/ai/diagnose", async (req, res) => {
  let config;
  try { config = getFreeLLMConfig(); }
  catch (error) { return jsonError(res, 503, error.message); }
  if (!config) return jsonError(res, 503, "AI chưa được cấu hình. Hãy thêm FREELLMAPI_BASE_URL và FREELLMAPI_API_KEY trong Environment của Render.");

  const now = Date.now();
  const clientKey = String(req.ip || req.socket.remoteAddress || "unknown");
  const previous = aiRequestWindow.get(clientKey) || 0;
  if (now - previous < 6000) return jsonError(res, 429, "Vui lòng đợi vài giây trước khi yêu cầu AI phân tích tiếp.");
  aiRequestWindow.set(clientKey, now);
  if (aiRequestWindow.size > 5000) aiRequestWindow.clear();

  const provider = cleanAIInput(req.body && req.body.provider || "unknown", 40);
  const providerCode = Number(req.body && req.body.providerCode) || 0;
  const errorText = cleanAIInput(req.body && req.body.error || "Không có thông tin lỗi.", 900);
  const context = cleanAIInput(req.body && req.body.context || "", 500);
  const systemPrompt = [
    "Bạn là trợ lý chẩn đoán kỹ thuật cho MultiCloud Downloader.",
    "Trả lời bằng tiếng Việt, ngắn gọn, chính xác, có các bước xử lý thực tế.",
    "Chỉ phân tích lỗi và dữ liệu kỹ thuật được cung cấp; không bịa trạng thái máy chủ hoặc khả năng tải.",
    "Mã 123Pan 5112 là giới hạn lưu lượng chia sẻ do nhà cung cấp áp dụng. Không thể sửa bằng AI, đổi tài khoản người tải, retry liên tục, đổi User-Agent hay tạo ZIP.",
    "Không đề xuất vượt CAPTCHA, đăng nhập trái phép, lấy cookie/token, né quota hoặc truy cập nội dung không được cấp quyền.",
    "Nếu là 5112, giải thích chủ link cần khôi phục hạn mức hoặc tạo link chia sẻ hợp lệ khác. Nếu là lỗi tạm thời, đề xuất thử lại có giới hạn.",
    "Phân biệt rõ điều đã biết và điều chưa thể xác minh. Không yêu cầu mật khẩu tài khoản, OTP hoặc cookie."
  ].join(" ");
  const userPrompt = [
    "Nhà cung cấp: " + provider,
    "Mã lỗi nhà cung cấp: " + (providerCode || "không có"),
    "Thông báo lỗi: " + errorText,
    context ? "Bối cảnh bổ sung: " + context : "",
    "Hãy nêu nguyên nhân có khả năng nhất, điều người dùng có thể làm hợp lệ, và liệu AI có thể khắc phục trực tiếp hay không."
  ].filter(Boolean).join("\n");

  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + config.apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        temperature: 0.2,
        max_tokens: 500,
        stream: false
      }),
      signal: AbortSignal.timeout(25000)
    });
    const raw = await response.text();
    let data;
    try { data = JSON.parse(raw); }
    catch { throw new Error("FreeLLMAPI trả dữ liệu không phải JSON (HTTP " + response.status + ")."); }
    if (!response.ok) {
      const message = data && data.error && (data.error.message || data.error) || data.message || ("HTTP " + response.status);
      throw new Error("FreeLLMAPI từ chối yêu cầu: " + cleanAIInput(message, 300));
    }
    const answer = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (typeof answer !== "string" || !answer.trim()) throw new Error("FreeLLMAPI không trả nội dung phân tích.");
    res.json({
      success: true,
      answer: answer.trim().slice(0, 5000),
      model: config.model,
      routedVia: cleanAIInput(response.headers.get("x-routed-via") || "", 120)
    });
  } catch (error) {
    const message = error && error.name === "TimeoutError"
      ? "FreeLLMAPI phản hồi quá thời gian chờ."
      : cleanAIInput(error && error.message || "Không thể kết nối FreeLLMAPI.", 500);
    console.error("AI DIAGNOSE ERROR", message);
    jsonError(res, 502, message);
  }
});

app.get("/health", (_req, res) => res.json({
  status: "ok", service: "MultiCloud Web Helper", version: "2.0.0",
  timestamp: new Date().toISOString()
}));

app.get("/api/providers", (_req, res) => {
  res.json({
    success: true,
    providers: [
      ...PROVIDERS.map(({ id, name, mode, note }) => ({ id, name, mode, note })),
      ...DETECT_ONLY.map(item => ({ id: item[0], name: item[1], mode: "detected-only", note: "Nhận diện link; chưa hỗ trợ tải tự động." }))
    ]
  });
});

app.post("/api/inspect", (req, res) => {
  try {
    const url = parseUrl(req.body && req.body.url);
    const provider = detectProvider(url);
    const result = { id: provider.id, name: provider.name, mode: provider.mode, note: provider.note };
    if (provider.id === "123pan") {
      const parsed = parse123Pan(url);
      result.hasPassword = Boolean(parsed.password);
      result.shareKeyFound = Boolean(parsed.shareKey);
      result.canList = true;
      result.canResolve = true;
    } else if (provider.id === "tianyi") {
      const parsed = parseTianyiShare(url);
      result.hasPassword = Boolean(parsed.accessCode);
      result.shareCodeFound = Boolean(parsed.shareCode);
      result.canList = true;
      result.canResolve = true;
      result.note = "Đã nhận diện link chia sẻ Tianyi. Danh sách và URL tải phụ thuộc quyền chia sẻ công khai của 189 Cloud.";
    } else if (["gdrive", "dropbox", "onedrive", "box", "direct"].includes(provider.id)) {
      try {
        const resolved = resolvePublicDownload(url, provider);
        result.canResolve = true;
        result.method = resolved.method;
        result.downloadUrl = resolved.downloadUrl;
      } catch (error) {
        result.canResolve = false;
        result.note = error.message;
      }
    } else {
      result.canResolve = false;
    }
    res.json({ success: true, provider: result });
  } catch (error) {
    jsonError(res, 400, error.message);
  }
});

app.post("/api/list", async (req, res) => {
  try {
    const url = parseUrl(req.body && req.body.url);
    const provider = detectProvider(url);
    const parentFileId = req.body && req.body.parentFileId != null && req.body.parentFileId !== "" ? String(req.body.parentFileId) : null;
    let files;
    if (provider.id === "123pan") {
      const link = parse123Pan(url);
      files = await list123Pan(link, parentFileId);
    } else if (provider.id === "tianyi") {
      const link = parseTianyiShare(url);
      files = await listTianyiShare(link, parentFileId);
    } else {
      return jsonError(res, 400, "Chức năng liệt kê tệp chưa hỗ trợ " + provider.name + ".");
    }
    if (!files.length) return jsonError(res, 404, "Thư mục này trống hoặc nhà cung cấp không trả danh sách nội dung.");
    res.json({ success: true, provider: provider.name, parentFileId, count: files.length, files });
  } catch (error) {
    console.error("LIST ERROR", error.message);
    jsonError(res, 502, error.message, { providerCode: error.providerCode || null });
  }
});

app.post("/api/download", async (req, res) => {
  try {
    const url = parseUrl(req.body && req.body.url);
    const provider = detectProvider(url);
    const file = req.body && req.body.file || {};
    if (provider.id === "tianyi") {
      const link = parseTianyiShare(url);
      const downloadUrl = await getTianyiDownloadUrl(link, file);
      return res.json({ success: true, provider: "Tianyi Cloud", downloadUrl });
    }
    if (provider.id !== "123pan") {
      const resolved = resolvePublicDownload(url, provider);
      return res.json({ success: true, provider: provider.name, method: resolved.method, downloadUrl: resolved.downloadUrl });
    }
    const link = parse123Pan(url);
    const downloadUrl = await get123PanDownloadUrl(link, file);
    res.json({ success: true, provider: "123Pan", downloadUrl });
  } catch (error) {
    console.error("DOWNLOAD ERROR", error.message);
    jsonError(res, 502, error.message, { providerCode: error.providerCode || null });
  }
});

app.post("/api/archive", async (req, res) => {
  let archive;
  try {
    const url = parseUrl(req.body && req.body.url);
    const provider = detectProvider(url);
    if (!["123pan", "tianyi"].includes(provider.id)) return jsonError(res, 400, "Tạo ZIP hiện hỗ trợ link chia sẻ 123Pan và Tianyi.");
    const isTianyi = provider.id === "tianyi";
    const link = isTianyi ? parseTianyiShare(url) : parse123Pan(url);
    const parentRaw = req.body && req.body.parentFileId;
    const parentFileId = parentRaw == null || parentRaw === "" ? null : String(parentRaw);
    if (parentFileId !== null && !parentFileId.split("").every(ch => ch >= "0" && ch <= "9")) return jsonError(res, 400, "Mã thư mục không hợp lệ.");

    const collected = isTianyi
      ? await collectTianyiFiles(link, parentFileId)
      : await collect123PanFiles(link, parentFileId);
    if (!collected.files.length) return jsonError(res, 404, "Không tìm thấy tệp trong thư mục này.");

    let selectedIds = [];
    try {
      const raw = req.body && req.body.selectedIds;
      selectedIds = Array.isArray(raw) ? raw.map(String) : raw ? JSON.parse(String(raw)).map(String) : [];
    } catch {
      return jsonError(res, 400, "Danh sách mục được chọn không hợp lệ.");
    }
    if (selectedIds.length > 0) {
      if (selectedIds.length > 1000) return jsonError(res, 400, "Chỉ được chọn tối đa 1.000 mục.");
      const selected = new Set(selectedIds);
      const known = new Set([
        ...collected.files.map(entry => String(entry.file.fileId)),
        ...collected.folders.map(folder => String(folder.fileId))
      ]);
      const unknown = selectedIds.filter(id => !known.has(id));
      if (unknown.length) return jsonError(res, 400, "Danh sách chọn có mục không thuộc thư mục chia sẻ hiện tại. Hãy tải lại danh sách.");
      const selectedFolderPaths = collected.folders
        .filter(folder => selected.has(String(folder.fileId)))
        .map(folder => folder.path);
      const isInsideSelectedFolder = path => selectedFolderPaths.some(folderPath => path.startsWith(folderPath + "/"));
      collected.files = collected.files.filter(entry =>
        selected.has(String(entry.file.fileId)) || isInsideSelectedFolder(entry.path)
      );
    }
    if (!collected.files.length) return jsonError(res, 404, "Các mục đã chọn không chứa tệp nào.");

    const prepared = [];
    for (const entry of collected.files) {
      const downloadUrl = isTianyi
        ? await getTianyiDownloadUrl(link, entry.file)
        : await get123PanDownloadUrl(link, entry.file);
      prepared.push({ ...entry, downloadUrl });
    }
    const archiveName = safeArchiveName(req.body && req.body.archiveName || (isTianyi ? "Tianyi-Tep-Da-Chon" : "123Pan-Tep-Da-Chon")) + ".zip";
    res.status(200);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(archiveName));
    res.setHeader("Cache-Control", "no-store");
    archive = archiver("zip", { zlib: { level: 0 } });
    archive.on("warning", error => console.warn("ZIP WARNING", error.message));
    archive.on("error", error => {
      console.error("ZIP ERROR", error.message);
      res.destroy(error);
    });
    archive.pipe(res);
    for (const entry of prepared) {
      const response = await fetch(entry.downloadUrl, {
        headers: {
          "User-Agent": BASE_HEADERS["User-Agent"],
          "Referer": link.referer
        },
        signal: AbortSignal.timeout(30 * 60 * 1000),
        redirect: "follow"
      });
      if (!response.ok || !response.body) {
        const error = new Error("Không tải được nội dung tệp " + entry.path + " (HTTP " + response.status + ").");
        if (response.status === 403 || response.status === 429) error.message += " Nhà cung cấp có thể đang giới hạn quyền hoặc lưu lượng.";
        throw error;
      }
      const source = Readable.fromWeb(response.body);
      const sourceFinished = new Promise((resolve, reject) => {
        source.once("end", resolve);
        source.once("error", reject);
      });
      archive.append(source, { name: entry.path });
      await sourceFinished;
    }
    await archive.finalize();
  } catch (error) {
    console.error("ARCHIVE ERROR", error.message);
    if (archive) { try { archive.abort(); } catch {} }
    if (!res.headersSent) jsonError(res, 502, error.message, { providerCode: error.providerCode || null });
    else res.destroy(error);
  }
});
app.use("/api", (_req, res) => jsonError(res, 404, "API không tồn tại."));
app.use(express.static("public", { extensions: ["html"] }));
app.use((_req, res) => res.status(404).send("Không tìm thấy trang."));

app.listen(PORT, "0.0.0.0", () => {
  console.log("MultiCloud Web Helper v2.0.0 running on port " + PORT);
});
