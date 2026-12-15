
import express from "express";

const app = express();
const PORT = process.env.PORT || 10000;
const API = "https://www.123pan.com/b/api";

app.use(express.json({ limit: "1mb" }));

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  Referer: "https://www.123pan.com/"
};

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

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

function getNetworkError(error) {
  const cause = error?.cause;

  return {
    message: error?.message || "Unknown error",
    name: error?.name || "Error",
    causeMessage: cause?.message || "",
    causeCode: cause?.code || "",
    causeName: cause?.name || "",
    code:
      cause?.code ||
      error?.code ||
      cause?.name ||
      error?.name ||
      "UNKNOWN"
  };
}

function safePreview(value, link) {
  let output = String(value || "").slice(0, 500);

  if (link?.shareKey) {
    output = output.replaceAll(
      link.shareKey,
      "[REDACTED_SHARE_KEY]"
    );
  }

  if (link?.password) {
    output = output.replaceAll(
      link.password,
      "[REDACTED_PASSWORD]"
    );
  }

  return output;
}

function isTemporaryNetworkError(error) {
  const info = getNetworkError(error);
  const code = String(info.code).toUpperCase();

  return (
    error instanceof TypeError ||
    code.includes("TIMEOUT") ||
    code.includes("ECONNRESET") ||
    code.includes("ECONNREFUSED") ||
    code.includes("EAI_AGAIN") ||
    code.includes("ENOTFOUND") ||
    code.includes("UND_ERR")
  );
}

async function requestAPI(path, options = {}, link = null) {
  const requestUrl = API + path;
  let lastError;

  // Thử tối đa 3 lần, chỉ khi gặp lỗi kết nối.
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response;

    try {
      response = await fetch(requestUrl, {
        ...options,
        headers: {
          ...HEADERS,
          ...(options.headers || {})
        },
        signal: AbortSignal.timeout(30000)
      });
    } catch (error) {
      lastError = error;
      const info = getNetworkError(error);

      console.error("123PAN NETWORK ERROR:", {
        attempt,
        maxAttempts: 3,
        endpoint: path,
        ...info
      });

      if (
        attempt < 3 &&
        isTemporaryNetworkError(error)
      ) {
        await sleep(attempt * 1500);
        continue;
      }

      throw new Error(
        `Không kết nối được 123Pan: ${info.code} - ${info.message}`
      );
    }

    const contentType =
      response.headers.get("content-type") || "(không có)";

    const responseText = await response.text();

    let data;

    try {
      data = JSON.parse(
        responseText.replace(/^\uFEFF/, "")
      );
    } catch {
      console.error("123PAN NON-JSON RESPONSE:", {
        endpoint: path,
        status: response.status,
        statusText: response.statusText,
        contentType,
        finalUrl: (() => {
          try {
            const u = new URL(response.url);
            return u.origin + u.pathname;
          } catch {
            return "(unknown)";
          }
        })(),
        preview: safePreview(responseText, link)
      });

      throw new Error(
        `123Pan trả về dữ liệu không phải JSON (HTTP ${response.status}, ${contentType}).`
      );
    }

    console.log("123PAN API RESPONSE:", {
      endpoint: path,
      status: response.status,
      contentType,
      code: data?.code ?? "(không có)"
    });

    if (!response.ok) {
      throw new Error(
        `HTTP ${response.status} từ 123Pan.`
      );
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
        `123Pan (${data.code}): ${
          data.message ||
          data.msg ||
          "Yêu cầu bị từ chối."
        }`
      );
    }

    return data;
  }

  const info = getNetworkError(lastError);

  throw new Error(
    `Không thể kết nối 123Pan: ${info.code}`
  );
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

  const data = await requestAPI(
    `/share/get?${params.toString()}`,
    {},
    link
  );

  const rawFiles = getInfoList(data);

  console.log("123PAN FILE COUNT:", rawFiles.length);

  console.log(
    "123PAN FILE FIELDS:",
    rawFiles.map(file => Object.keys(file))
  );

  console.log(
    "123PAN FILE DATA:",
    JSON.stringify(
      rawFiles.map(file => ({
        name:
          file.FileName ||
          file.FileNameNew ||
          file.name,
        fileId:
          file.FileId ||
          file.FileID ||
          file.fileId,
        size: file.Size || file.size,
        hasEtag: Boolean(
          file.Etag ||
          file.ETag ||
          file.etag
        ),
        hasS3KeyFlag: Boolean(
          file.S3KeyFlag ||
          file.S3keyFlag
        ),
        type: file.Type || file.type
      })),
      null,
      2
    )
  );

  return rawFiles.map(normalizeFile);
}

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "123Pan Web Helper"
  });
});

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

    return res.json({
      success: true,
      count: files.length,
      files
    });
  } catch (error) {
    console.error("LIST ERROR:", error.message);

    return res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

app.post("/api/download", async (req, res) => {
  try {
    const link = parseShareLink(req.body?.url);
    const file = req.body?.file || {};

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
      throw new Error(
        "123Pan không cung cấp Etag cho tệp. Chưa thể tạo yêu cầu tải hợp lệ."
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
      },
      link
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

    return res.json({
      success: true,
      downloadUrl
    });
  } catch (error) {
    console.error("DOWNLOAD ERROR:", error.message);

    return res.status(400).json({
      success: false,
      error: error.message
    });
  }
});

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
