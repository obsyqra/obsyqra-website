// Safe deployment diagnostic for OBSYQRA v1.5.
// Confirms the new RPC transaction route is deployed. No secrets are read or returned.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  return res.status(200).json({
    ok: true,
    version: "1.5",
    transactionSource: "solana-mainnet-rpc",
    solscanApiKeyRequired: false,
    vercelEnvironment: process.env.VERCEL_ENV || "unknown",
    deploymentUrl: process.env.VERCEL_URL || null,
    commit: process.env.VERCEL_GIT_COMMIT_SHA
      ? String(process.env.VERCEL_GIT_COMMIT_SHA).slice(0, 12)
      : null
  });
};
