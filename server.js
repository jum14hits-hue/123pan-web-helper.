
import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;
const API = "https://www.123pan.com/b/api";

app.use(express.json({ limit: "1mb" }));

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Referer": "https://www.123pan.com/"
};

function parseShareLink(raw) {
  let url;

  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw new Error("Link không hợp lệ.");
  }

  const host = url.hostname.toLowerCase();

  const valid =
    host === "www.123pan.com" ||
    host === "123pan.com" ||
    /^(?:\d+\.)?share\.123pan\.cn$/.test(host);

  if (!valid) {
    throw new Error("Không hỗ trợ domain 123Pan này.");
  }

  const match = url.pathname.match(
    /\/(?:s|123pan)\/([A-Za-z0-9_-]+)/
  );

  if (!match) {
    throw new Error("Không tìm thấy mã chia sẻ.");
  }

  return {
    shareKey: match[1],
    password: url.searchParams.get("pwd") || ""
  };
}

async function requestAPI(path, options = {}) {
  const response = await fetch(API + path, {
    ...options,
    headers: {
      ...HEADERS,
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(30000)
  });

  const text = await response.text();

  let data;

  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      "API 123Pan trả về dữ liệu không hợp lệ."
    );
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} từ 123Pan.`);
  }

  if (
    data.code !== undefined &&
    Number(data.code) !== 0
  ) {
    if (Number(data.code) === 5112) {
      throw new Error(
        "Lỗi 5112: Người chia sẻ không đủ lưu lượng chia sẻ."
      );
    }

    throw new Error(
      `123Pan (${data.code}): ${data.message || "Yêu cầu bị từ chối."}`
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

function normalizeFile(file) {
  return {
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
      null,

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

    type: file.Type ?? file.type ?? 0,

    // Giữ URL nếu API đã trả sẵn
    downloadUrl:
      file.DownloadUrl ||
      file.DownloadURL ||
      file.downloadUrl ||
      ""
  };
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

  // Luôn gọi API chính thức, không gọi API qua domain share phụ.
  const data = await requestAPI(
    `/share/get?${params.toString()}`
  );

  const rawFiles = getInfoList(data);

  console.log(
    "123PAN FILE COUNT:",
    rawFiles.length
  );

  console.log(
    "123PAN FILE FIELDS:",
    rawFiles.map(file => Object.keys(file))
  );

  return rawFiles.map(normalizeFile);
}

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// Lấy danh sách file
app.post("/api/list", async (req, res) => {
  try {
    const link = parseShareLink(req.body?.url);
    const files = await getShareFiles(link);

    if (!files.length) {
      return res.status(404).json({
        success: false,
        error: "Không tìm thấy tệp trong link chia sẻ."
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

// Kiểm tra quyền tải
app.post("/api/download", async (req, res) => {
  try {
    const link = parseShareLink(req.body?.url);
    const file = req.body?.file || {};

    // Nếu API danh sách đã trả URL tải
    if (file.downloadUrl) {
      return res.json({
        success: true,
        downloadUrl: file.downloadUrl
      });
    }

    if (!file.fileId) {
      throw new Error(
        "Thiếu FileID. Hãy tải lại danh sách tệp."
      );
    }

    if (!file.etag) {
      console.log(
        "DOWNLOAD FILE WITHOUT ETAG:",
        JSON.stringify(file, null, 2)
      );

      throw new Error(
        "123Pan không cung cấp Etag cho tệp này. Không thể tạo yêu cầu tải hợp lệ."
      );
    }

    const body = new URLSearchParams({
      Etag: String(file.etag),
      FileID: String(file.fileId),
      S3keyFlag: String(file.s3KeyFlag || ""),
      ShareKey: link.shareKey,
      Size: String(file.size || 0)
    });

    const data = await requestAPI(
      "/share/download/info",
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded"
        },
        body: body.toString()
      }
    );

    const downloadUrl =
      data?.data?.DownloadURL ||
      data?.data?.DownloadUrl ||
      data?.data?.downloadUrl ||
      "";

    if (!downloadUrl) {
      throw new Error(
        "123Pan không cấp URL tải trực tiếp."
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

// API không tồn tại luôn trả JSON
app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    error: "API không tồn tại."
  });
});

app.use(express.static("public"));

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `123Pan Web Helper running on port ${PORT}`
  );
});
