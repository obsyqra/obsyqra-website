// OBSYQRA Dashboard Wallet v1.6 — Transaction Intelligence
// Vercel route: /api/transactions
// Uses Solana Mainnet JSON-RPC only. Read-only: no signing, transfers, or key handling.

const RPC_ENDPOINTS = [
  "https://api.mainnet.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com"
];

async function rpcRequest(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "obsyqra-v1.6", method, params })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("RPC HTTP " + response.status);
  if (body.error) throw new Error(body.error.message || "RPC error");
  if (!Object.prototype.hasOwnProperty.call(body, "result")) throw new Error("Respons RPC tidak valid.");
  return body.result;
}

async function callWithFallback(method, params, preferredEndpoint) {
  const endpoints = preferredEndpoint
    ? [preferredEndpoint, ...RPC_ENDPOINTS.filter(x => x !== preferredEndpoint)]
    : RPC_ENDPOINTS;
  let lastError;
  for (const endpoint of endpoints) {
    try {
      return { result: await rpcRequest(endpoint, method, params), endpoint };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Semua RPC tidak tersedia.");
}

function accountKeyString(key) {
  if (typeof key === "string") return key;
  if (key && typeof key.pubkey === "string") return key.pubkey;
  if (key && key.pubkey && typeof key.pubkey.toString === "function") return key.pubkey.toString();
  return "";
}

function classifyTransaction(tx, walletAddress) {
  const message = tx && tx.transaction && tx.transaction.message;
  const instructions = message && Array.isArray(message.instructions) ? message.instructions : [];
  const programIds = instructions.map(ix => ix.programId || "").filter(Boolean);
  const logs = tx && tx.meta && Array.isArray(tx.meta.logMessages) ? tx.meta.logMessages.join(" ") : "";
  const tokenChanges = tx && tx.meta ? (
    (tx.meta.preTokenBalances || []).length + (tx.meta.postTokenBalances || []).length
  ) : 0;

  const ids = programIds.join(" ");
  if (/JUP|Jupiter/i.test(ids + " " + logs)) return { typeLabel: "Swap / aktivitas Jupiter", activityLabel: "Jupiter" };
  if (/Tokenkeg|TokenzQd/i.test(ids)) return { typeLabel: "Aktivitas token", activityLabel: "SPL Token" };
  if (tokenChanges > 0) return { typeLabel: "Aktivitas token", activityLabel: "Perubahan saldo token" };
  if (/11111111111111111111111111111111/.test(ids)) return { typeLabel: "Transfer / aktivitas SOL", activityLabel: "System Program" };
  return { typeLabel: "Transaksi Solana", activityLabel: "Aktivitas on-chain" };
}

function enrichTransaction(signatureInfo, tx, walletAddress) {
  const result = {
    tx_hash: signatureInfo.signature,
    block_time: signatureInfo.blockTime || null,
    slot: signatureInfo.slot || null,
    status: signatureInfo.err === null ? "success" : "failed",
    confirmation_status: signatureInfo.confirmationStatus || "confirmed",
    typeLabel: signatureInfo.err === null ? "Transaksi berhasil" : "Transaksi gagal",
    activityLabel: "Aktivitas Solana",
    solChange: null,
    feeSol: null
  };

  if (!tx || !tx.meta || !tx.transaction || !tx.transaction.message) {
    result.activityLabel = "Detail belum tersedia dari RPC";
    return result;
  }

  const message = tx.transaction.message;
  const keys = Array.isArray(message.accountKeys) ? message.accountKeys.map(accountKeyString) : [];
  const walletIndex = keys.indexOf(walletAddress);
  const pre = tx.meta.preBalances || [];
  const post = tx.meta.postBalances || [];

  if (walletIndex >= 0 && Number.isFinite(pre[walletIndex]) && Number.isFinite(post[walletIndex])) {
    // Net balance delta includes network fee if this wallet paid it.
    result.solChange = (Number(post[walletIndex]) - Number(pre[walletIndex])) / 1e9;
  }
  if (Number.isFinite(Number(tx.meta.fee))) result.feeSol = Number(tx.meta.fee) / 1e9;

  const classification = classifyTransaction(tx, walletAddress);
  result.typeLabel = signatureInfo.err === null ? classification.typeLabel : "Transaksi gagal";
  result.activityLabel = classification.activityLabel;
  return result;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed." });
  }

  const address = String((req.query && req.query.address) || "");
  const requestedLimit = Number((req.query && req.query.limit) || 10);
  const limit = Math.min(25, Math.max(1, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 10));
  const before = String((req.query && req.query.before) || "");

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return res.status(400).json({ success: false, code: "INVALID_ADDRESS", error: "Alamat wallet Solana tidak valid." });
  }
  if (before && !/^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(before)) {
    return res.status(400).json({ success: false, code: "INVALID_CURSOR", error: "Cursor transaksi tidak valid." });
  }

  const options = { limit, commitment: "confirmed" };
  if (before) options.before = before;

  try {
    const listResponse = await callWithFallback(
      "getSignaturesForAddress",
      [address, options]
    );
    const signatures = listResponse.result;

    if (!Array.isArray(signatures)) {
      return res.status(502).json({ success: false, code: "INVALID_RPC_DATA", error: "Daftar signature dari RPC tidak valid." });
    }

    // Fetch parsed transaction details with bounded concurrency to reduce public RPC pressure.
    const output = [];
    for (let offset = 0; offset < signatures.length; offset += 4) {
      const batch = signatures.slice(offset, offset + 4);
      const enriched = await Promise.all(batch.map(async (info) => {
        try {
          const detail = await callWithFallback("getTransaction", [
            info.signature,
            { commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }
          ], listResponse.endpoint);
          return enrichTransaction(info, detail.result, address);
        } catch (_) {
          return enrichTransaction(info, null, address);
        }
      }));
      output.push(...enriched);
    }

    const last = signatures.length ? signatures[signatures.length - 1] : null;
    return res.status(200).json({
      success: true,
      source: "solana-mainnet-rpc",
      detailLevel: "parsed-when-available",
      data: output,
      nextBefore: signatures.length === limit && last ? last.signature : null
    });
  } catch (error) {
    return res.status(502).json({
      success: false,
      code: "SOLANA_RPC_UNAVAILABLE",
      error: "Solana RPC sedang tidak tersedia atau membatasi permintaan. Coba Refresh beberapa saat lagi."
    });
  }
};
