// Safe Vercel diagnostic: reports only whether the key exists, never its value.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  return res.status(200).json({
    ok: true,
    solscanKeyConfigured: Boolean(process.env.SOLSCAN_API_KEY && String(process.env.SOLSCAN_API_KEY).trim()),
    vercelEnvironment: process.env.VERCEL_ENV || "unknown",
    deploymentUrl: process.env.VERCEL_URL || null,
    commit: process.env.VERCEL_GIT_COMMIT_SHA ? String(process.env.VERCEL_GIT_COMMIT_SHA).slice(0, 12) : null
  });
};
