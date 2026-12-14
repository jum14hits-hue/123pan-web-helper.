
import express from "express";

const app = express();

app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";

function parseShareLink(raw) {
  let url;

  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw new Error("Link không hợp lệ.");
  }

  const host = url.hostname.toLowerCase();

  const validHost =
    host === "www.123pan.com" ||
    host === "123pan.com" ||
    /^(?:\d+\.)?share\.123pan\.cn$/.test(host);

  if (!validHost) {
    throw new Error("Không hỗ trợ domain link này.");
  }

  const match = url.pathname.match(
    /\/(?:s|123pan)\/([A-Za-z0-9_-]+)/
  );

  if (!match) {
    throw new Error("Không tìm thấy mã chia sẻ.");
  }

  return {
    shareKey: match[1],
    password: url.searchParams.get("pwd") || "",
    origin: url.origin,
    originalUrl: url.toString()
  };
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": USER_AGENT,
      "Accept": "application/json, text/plain, */*",
      "Referer": "https://www.123pan.com/",
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(25000)
  });

  const text = await response.text();

  let data;

  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      "123Pan trả về dữ liệu không phải JSON. Có thể API đã thay đổi hoặc từ chối yêu cầu."
    );
  }

  if (!response.ok) {
    throw new Error(
      data.message || `123Pan HTTP ${response.status}`
    );
  }

  return data;
}

function getInfoList(data) {
  return (
    data?.data?.InfoList ||
    data?.data?.infoList ||
    data?.InfoList ||
    []
  );
}

function checkApiError(data) {
  if (Number(data?.code) !== 0) {
    const code = data?.code;
    const message = data?.message || "123Pan từ chối yêu cầu.";

    if (Number(code) === 5112) {
      throw new Error(
        "123Pan báo 5112: người chia sẻ không đủ lưu lượng chia sẻ để tải."
      );
    }

    if ([401, 403].includes(Number(code))) {
      throw new Error(
        "123Pan yêu cầu quyền truy cập hoặc đăng nhập."
      );
    }

    throw new Error(`123Pan (${code}): ${message}`);
  }
}

async function getShareFiles(link) {
  const params = new URLSearchParams({
    limit: "100",
    next: "1",
    orderBy: "share_id",
    orderDirection: "desc",
    shareKey: link.shareKey,
    SharePwd: link.password,
    ParentFileId: "0",
    Page: "1"
  });

  const endpoint =
    `${link.origin}/b/api/share/get?${params.toString()}`;

  const data = await apiRequest(endpoint);

  checkApiError(data);

  const infoList = getInfoList(data);

  return infoList.map(file => ({
  name:
    file.FileName ||
    file.FileNameNew ||
    file.filename ||
    file.name ||
    "Tệp không tên",

  size: Number(file.Size ?? file.size ?? 0),

  fileId:
    file.FileId ??
    file.FileID ??
    file.fileId ??
    file.fileID ??
    "",

  etag:
    file.Etag ??
    file.ETag ??
    file.etag ??
    "",

  s3KeyFlag:
    file.S3KeyFlag ??
    file.S3keyFlag ??
    file.s3KeyFlag ??
    "",

  type: file.Type ?? file.type
     }));
    }
   
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// Đọc danh sách tệp
app.post("/api/list", async (req, res) => {
  try {
    const link = parseShareLink(req.body?.url);
    const files = await getShareFiles(link);
console.log("123PAN FILE DATA:", JSON.stringify(files, null, 2));

    if (!files.length) {
      return res.status(404).json({
        error: "123Pan không trả về tệp nào. Kiểm tra link hoặc mật khẩu chia sẻ."
      });
    }

    res.json({
      success: true,
      count: files.length,
      files
    });
  } catch (error) {
    console.error("LIST ERROR:", error.message);

    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// Kiểm tra quyền cấp URL tải
app.post("/api/download", async (req, res) => {
  try {
    const link = parseShareLink(req.body?.url);
    const file = req.body?.file || {};

    if (!file.fileId || !file.etag) {
      return res.status(400).json({
        error: "Thiếu thông tin tệp. Hãy tải lại danh sách."
      });
    }

    const payload = new URLSearchParams({
      Etag: String(file.etag),
      FileID: String(file.fileId),
      S3keyFlag: String(file.s3KeyFlag || ""),
      ShareKey: link.shareKey,
      Size: String(file.size || 0)
    });

    const endpoint =
      `${link.origin}/b/api/share/download/info`;

    const data = await apiRequest(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: payload.toString()
    });

    checkApiError(data);

    const downloadUrl =
      data?.data?.DownloadURL ||
      data?.data?.DownloadUrl ||
      data?.data?.downloadUrl;

    if (!downloadUrl) {
      throw new Error(
        "123Pan không cấp URL tải trực tiếp cho tệp này."
      );
    }

    res.json({
      success: true,
      downloadUrl
    });
  } catch (error) {
    console.error("DOWNLOAD ERROR:", error.message);

    res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

// API không tồn tại: luôn trả JSON, không trả index.html
app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    error: "API không tồn tại."
  });
});

app.use(express.static("public"));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`123Pan Web Helper running on port ${PORT}`);
});
