// OBSYQRA Dashboard Wallet v1.5
// Vercel route: /api/transactions
// Uses Solana Mainnet JSON-RPC getSignaturesForAddress.
// No Solscan API key is required. Read-only endpoint; no signing or transfers.

const RPC_ENDPOINTS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet.solana.com"
];

async function rpcRequest(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "obsyqra-v1.5", method, params })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error("RPC HTTP " + response.status);
  }
  if (payload.error) {
    throw new Error(payload.error.message || "Solana RPC returned an error.");
  }
  if (!Object.prototype.hasOwnProperty.call(payload, "result")) {
    throw new Error("Respons Solana RPC tidak valid.");
  }
  return payload.result;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      success: false,
      code: "METHOD_NOT_ALLOWED",
      error: "Method not allowed."
    });
  }

  const address = String((req.query && req.query.address) || "");
  const requestedLimit = Number((req.query && req.query.limit) || 10);
  const limit = Math.min(100, Math.max(1, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 10));
  const before = String((req.query && req.query.before) || "");

  // Basic Base58 character/length validation. RPC performs final public-key validation.
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_ADDRESS",
      error: "Alamat wallet Solana tidak valid."
    });
  }

  if (before && !/^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(before)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_CURSOR",
      error: "Cursor transaksi tidak valid."
    });
  }

  const config = { limit, commitment: "confirmed" };
  if (before) config.before = before;

  const errors = [];
  for (const endpoint of RPC_ENDPOINTS) {
    try {
      const signatures = await rpcRequest(endpoint, "getSignaturesForAddress", [address, config]);
      if (!Array.isArray(signatures)) {
        throw new Error("Format daftar transaksi RPC tidak valid.");
      }

      const data = signatures.map((item) => ({
        tx_hash: item.signature,
        block_time: item.blockTime || null,
        status: item.err === null ? "success" : "failed",
        confirmation_status: item.confirmationStatus || "confirmed",
        memo: item.memo || null,
        slot: item.slot || null
      }));

      const nextBefore = signatures.length === limit && signatures.length
        ? signatures[signatures.length - 1].signature
        : null;

      return res.status(200).json({
        success: true,
        source: "solana-mainnet-rpc",
        data,
        nextBefore
      });
    } catch (error) {
      errors.push(String(error && error.message ? error.message : "RPC gagal"));
    }
  }

  return res.status(502).json({
    success: false,
    code: "SOLANA_RPC_UNAVAILABLE",
    error: "Semua endpoint Solana RPC sedang gagal atau membatasi permintaan. Coba Refresh beberapa saat lagi."
  });
};
