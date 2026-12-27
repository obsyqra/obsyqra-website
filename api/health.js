// OBSYQRA API health check — v1.9
module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  return res.status(200).json({
    ok: true,
    version: "1.9",
    transactionSource: "solana-mainnet-rpc",
    analyzer: "wallet-intelligence-sol-transfer-summary-token-activity-dust-filter",
    solscanApiKeyRequired: false,
    readOnly: true
  });
};
