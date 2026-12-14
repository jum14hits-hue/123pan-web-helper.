import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const PORT = process.env.PORT || 3000;
const BASE = "https://www.123pan.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

function parseShareUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { throw new Error("Link không hợp lệ."); }
  if (!["123pan.com", "www.123pan.com"].includes(u.hostname.toLowerCase()) || !u.pathname.startsWith("/s/")) {
    throw new Error("Chỉ hỗ trợ link chia sẻ https://www.123pan.com/s/...");
  }
  const key = u.pathname.split("/")[2];
  if (!/^[A-Za-z0-9_-]+$/.test(key || "")) throw new Error("Không đọc được mã chia sẻ.");
  return { key, password: u.searchParams.get("pwd") || u.searchParams.get("password") || "" };
}

function makeHeaders(key) {
  return {
    "User-Agent": UA,
    "Accept": "application/json, text/plain, */*",
    "Referer": BASE + "/s/" + key,
    "Origin": BASE,
    "Content-Type": "application/json;charset=UTF-8"
  };
}

async function apiJson(url, method, body, key) {
  const response = await fetch(url, {
    method,
    headers: makeHeaders(key),
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const raw = await response.text();
  let json;
  try { json = JSON.parse(raw); }
  catch { throw new Error("123Pan trả về HTML thay vì JSON. Có thể phiên chia sẻ đã hết hạn hoặc API đã thay đổi."); }
  if (!response.ok) throw new Error("123Pan HTTP " + response.status);
  if (Number(json?.code) !== 0) {
    const code = String(json?.code ?? "UNKNOWN");
    const msg = String(json?.message || json?.msg || "Không có thông báo");
    if (code === "5112") throw new Error("123Pan báo 5112: gói lưu lượng trích xuất của người chia sẻ không đủ. Website không thể tự tạo quyền tải thay cho 123Pan.");
    if (code === "401" || code === "403") throw new Error("123Pan yêu cầu đăng nhập hoặc từ chối quyền tải (" + code + ").");
    throw new Error("123Pan API " + code + ": " + msg);
  }
  return json;
}

async function listFolder(share, parentId) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const q = new URLSearchParams({
      limit: "100", next: "1", orderBy: "share_id", orderDirection: "desc",
      shareKey: share.key, SharePwd: share.password, ParentFileId: String(parentId), Page: String(page)
    });
    const json = await apiJson(BASE + "/b/api/share/get?" + q, "GET", null, share.key);
    const rows = json?.data?.InfoList;
    if (!Array.isArray(rows)) throw new Error("123Pan không trả về danh sách tệp.");
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

async function collectFiles(share) {
  const files = [], visited = new Set();
  async function walk(parentId, prefix, depth) {
    if (depth > 12 || files.length > 3000) return;
    const id = String(parentId);
    if (visited.has(id)) return;
    visited.add(id);
    const rows = await listFolder(share, parentId);
    for (const item of rows) {
      if (!item?.FileName || item.FileId === undefined) continue;
      const name = prefix ? prefix + "/" + item.FileName : String(item.FileName);
      if (Number(item.Type) === 1) await walk(item.FileId, name, depth + 1);
      else files.push({
        name, size: Number(item.Size || 0), fileId: Number(item.FileId),
        etag: String(item.Etag || ""), s3KeyFlag: String(item.S3KeyFlag || "")
      });
    }
  }
  await walk(0, "", 0);
  return files;
}

app.post("/api/list", async (req, res) => {
  try {
    const share = parseShareUrl(req.body?.url);
    const files = await collectFiles(share);
    if (!files.length) return res.status(404).json({ error: "Không tìm thấy tệp trong link này." });
    res.json({ shareKey: share.key, count: files.length, files });
  } catch (e) {
    res.status(400).json({ error: e.message || "Không xử lý được link." });
  }
});

app.post("/api/download", async (req, res) => {
  try {
    const share = parseShareUrl(req.body?.url);
    const f = req.body?.file;
    if (!f || !Number.isSafeInteger(Number(f.fileId)) || !f.etag) {
      return res.status(400).json({ error: "Thiếu thông tin tệp. Hãy tải lại danh sách." });
    }
    const body = {
      Etag: String(f.etag), FileID: Number(f.fileId), S3keyFlag: String(f.s3KeyFlag || ""),
      ShareKey: share.key, Size: Number(f.size || 0)
    };
    const json = await apiJson(BASE + "/b/api/share/download/info", "POST", body, share.key);
    const data = json?.data || {};
    let direct = data.DownloadURL || data.DownloadUrl || "";
    if (!direct && Array.isArray(data.dispatchList) && typeof data.downloadPath === "string") {
      for (const d of data.dispatchList) {
        if (typeof d?.prefix === "string" && /^https:\/\//i.test(d.prefix)) {
          direct = d.prefix.replace(/\/$/, "") + "/" + data.downloadPath.replace(/^\//, "");
          break;
        }
      }
    }
    if (!direct || !/^https:\/\//i.test(direct)) throw new Error("123Pan không cấp URL tải trực tiếp cho tệp này.");
    const target = new URL(direct);
    if (target.protocol !== "https:") throw new Error("123Pan trả về URL không an toàn.");
    res.json({ downloadUrl: target.toString(), name: String(f.name || "file") });
  } catch (e) {
    res.status(400).json({ error: e.message || "Không lấy được link tải." });
  }
});

app.get("/health", (_req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log("123Pan web helper listening on " + PORT));
