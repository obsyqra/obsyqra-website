// OBSYQRA API health check — v2.0
module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  return res.status(200).json({
    ok: true,
    version: "2.0",
    transactionSource: "solana-mainnet-rpc",
    analyzer: "multi-rpc-null-fallback-sol-transfer-token-activity-dust-filter",
    solscanApiKeyRequired: false,
    readOnly: true
  });
};
