// OBSYQRA v1.8 deployment diagnostic.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  return res.status(200).json({
    ok: true,
    version: "1.8",
    transactionSource: "solana-mainnet-rpc",
    analyzer: "lamport-precision-fee-payer-dust-detection",
    dustThresholdSol: 0.00001,
    solscanApiKeyRequired: false,
    vercelEnvironment: process.env.VERCEL_ENV || "unknown",
    deploymentUrl: process.env.VERCEL_URL || null,
    commit: process.env.VERCEL_GIT_COMMIT_SHA ? String(process.env.VERCEL_GIT_COMMIT_SHA).slice(0, 12) : null
  });
};
