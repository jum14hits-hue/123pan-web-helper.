
import express from "express";

const app = express();
app.use(express.json());
app.use(express.static("public"));

function parseShareLink(raw) {
  let url;

  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Link không hợp lệ.");
  }

  const host = url.hostname.toLowerCase();

  const validHost =
    host === "www.123pan.com" ||
    host === "123pan.com" ||
    /^(\d+\.)?share\.123pan\.cn$/.test(host);

  if (!validHost) {
    throw new Error("Không phải link 123Pan được hỗ trợ.");
  }

  const match = url.pathname.match(
    /\/(?:s|123pan)\/([A-Za-z0-9_-]+)/
  );

  if (!match) {
    throw new Error("Không tìm thấy mã chia sẻ trong link.");
  }

  return {
    shareKey: match[1],
    password: url.searchParams.get("pwd") || "",
    originalUrl: url.toString()
  };
}

app.post("/api/parse", (req, res) => {
  try {
    const result = parseShareLink(req.body.url || "");
    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => {
  console.log(`Server running on port ${port}`);
});
