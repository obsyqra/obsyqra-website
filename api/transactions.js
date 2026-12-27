// OBSYQRA Dashboard Wallet v1.7 — Smart Transaction Analyzer
// Vercel route: /api/transactions
// Read-only Solana Mainnet RPC. No signing, swaps, transfers, or private-key handling.

const RPC_ENDPOINTS = [
  "https://api.mainnet.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com"
];

async function rpcRequest(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "obsyqra-v1.7", method, params })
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
    try { return { result: await rpcRequest(endpoint, method, params), endpoint }; }
    catch (error) { lastError = error; }
  }
  throw lastError || new Error("Semua RPC tidak tersedia.");
}

function keyString(key) {
  if (typeof key === "string") return key;
  if (key && typeof key.pubkey === "string") return key.pubkey;
  if (key && key.pubkey && typeof key.pubkey.toString === "function") return key.pubkey.toString();
  return "";
}

function shortAddress(value) {
  return value && value.length > 12 ? value.slice(0, 5) + "..." + value.slice(-5) : (value || "");
}

function parsedInstructions(tx) {
  const message = tx && tx.transaction && tx.transaction.message;
  const outer = message && Array.isArray(message.instructions) ? message.instructions : [];
  const innerGroups = tx && tx.meta && Array.isArray(tx.meta.innerInstructions) ? tx.meta.innerInstructions : [];
  return outer.concat(...innerGroups.map(group => Array.isArray(group.instructions) ? group.instructions : []));
}

function analyzeSolTransfers(instructions, walletAddress) {
  const transfers = [];
  for (const ix of instructions) {
    const parsed = ix && ix.parsed;
    if (!parsed || !parsed.info) continue;
    const type = String(parsed.type || "").toLowerCase();
    const info = parsed.info;
    if (type === "transfer" && info.source && info.destination && info.lamports !== undefined) {
      const lamports = Number(info.lamports);
      if (!Number.isFinite(lamports) || lamports <= 0) continue;
      if (info.source === walletAddress) {
        transfers.push({ direction: "out", amount: lamports / 1e9, counterparty: info.destination });
      } else if (info.destination === walletAddress) {
        transfers.push({ direction: "in", amount: lamports / 1e9, counterparty: info.source });
      }
    }
  }
  return transfers;
}

function analyzeTokenChanges(meta, walletAddress) {
  const pre = Array.isArray(meta.preTokenBalances) ? meta.preTokenBalances : [];
  const post = Array.isArray(meta.postTokenBalances) ? meta.postTokenBalances : [];
  const byKey = new Map();
  for (const item of pre) {
    if (item.owner !== walletAddress) continue;
    const key = String(item.accountIndex) + ":" + String(item.mint);
    byKey.set(key, { mint: item.mint, decimals: Number(item.uiTokenAmount && item.uiTokenAmount.decimals || 0),
      pre: Number(item.uiTokenAmount && item.uiTokenAmount.uiAmountString || 0), post: 0 });
  }
  for (const item of post) {
    if (item.owner !== walletAddress) continue;
    const key = String(item.accountIndex) + ":" + String(item.mint);
    const existing = byKey.get(key) || { mint: item.mint, decimals: Number(item.uiTokenAmount && item.uiTokenAmount.decimals || 0), pre: 0, post: 0 };
    existing.post = Number(item.uiTokenAmount && item.uiTokenAmount.uiAmountString || 0);
    byKey.set(key, existing);
  }
  return Array.from(byKey.values()).map(x => ({ mint: x.mint, delta: x.post - x.pre })).filter(x => Math.abs(x.delta) > 0);
}

function enrichTransaction(signatureInfo, tx, walletAddress) {
  const result = {
    tx_hash: signatureInfo.signature,
    block_time: signatureInfo.blockTime || null,
    slot: signatureInfo.slot || null,
    status: signatureInfo.err === null ? "success" : "failed",
    confirmation_status: signatureInfo.confirmationStatus || "confirmed",
    typeLabel: signatureInfo.err === null ? "Transaksi Solana" : "Transaksi gagal",
    activityLabel: "Aktivitas on-chain",
    directionLabel: "",
    amountLabel: "",
    counterparty: "",
    solChange: null,
    feeSol: null
  };

  if (!tx || !tx.meta || !tx.transaction || !tx.transaction.message) {
    result.activityLabel = "Detail belum tersedia dari RPC";
    return result;
  }

  const meta = tx.meta;
  const message = tx.transaction.message;
  const keys = Array.isArray(message.accountKeys) ? message.accountKeys.map(keyString) : [];
  const walletIndex = keys.indexOf(walletAddress);
  const pre = meta.preBalances || [];
  const post = meta.postBalances || [];

  if (walletIndex >= 0 && Number.isFinite(Number(pre[walletIndex])) && Number.isFinite(Number(post[walletIndex]))) {
    result.solChange = (Number(post[walletIndex]) - Number(pre[walletIndex])) / 1e9;
  }
  if (Number.isFinite(Number(meta.fee))) result.feeSol = Number(meta.fee) / 1e9;

  const instructions = parsedInstructions(tx);
  const solTransfers = analyzeSolTransfers(instructions, walletAddress);
  const tokenChanges = analyzeTokenChanges(meta, walletAddress);
  const logs = Array.isArray(meta.logMessages) ? meta.logMessages.join(" ") : "";
  const allProgramIds = instructions.map(ix => ix && ix.programId || "").join(" ");

  if (solTransfers.length === 1) {
    const transfer = solTransfers[0];
    result.directionLabel = transfer.direction === "in" ? "TRANSFER MASUK" : "TRANSFER KELUAR";
    result.amountLabel = transfer.amount.toFixed(9).replace(/0+$/, "").replace(/\.$/, "") + " SOL";
    result.counterparty = shortAddress(transfer.counterparty);
    result.typeLabel = transfer.direction === "in" ? "Transfer SOL masuk" : "Transfer SOL keluar";
    result.activityLabel = "System Program";
  } else if (tokenChanges.length) {
    const token = tokenChanges[0];
    result.directionLabel = token.delta > 0 ? "TOKEN MASUK" : "TOKEN KELUAR";
    result.amountLabel = Math.abs(token.delta).toLocaleString("en-US", { maximumFractionDigits: 9 }) + " token";
    result.counterparty = shortAddress(token.mint);
    result.typeLabel = tokenChanges.length > 1 ? "Aktivitas beberapa token" : (token.delta > 0 ? "Token masuk" : "Token keluar");
    result.activityLabel = "SPL Token";
  } else if (/JUP|Jupiter/i.test(allProgramIds + " " + logs)) {
    result.typeLabel = "Swap / aktivitas Jupiter";
    result.activityLabel = "Jupiter";
    result.directionLabel = "SWAP / DEFI";
  } else if (/Tokenkeg|TokenzQd/i.test(allProgramIds)) {
    result.typeLabel = "Aktivitas token";
    result.activityLabel = "SPL Token";
  } else {
    result.typeLabel = signatureInfo.err === null ? "Transaksi Solana" : "Transaksi gagal";
  }

  // Do not infer transfer amount from net wallet balance: it may include rent, fees, and multiple instructions.
  if (solTransfers.length > 1) {
    result.directionLabel = "MULTI-TRANSFER";
    result.amountLabel = solTransfers.reduce((sum, item) => sum + item.amount, 0).toFixed(9).replace(/0+$/, "").replace(/\.$/, "") + " SOL total";
    result.typeLabel = "Beberapa transfer SOL";
  }
  if (signatureInfo.err !== null) {
    result.typeLabel = "Transaksi gagal";
    result.directionLabel = "";
    result.amountLabel = "";
  }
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
    const listResponse = await callWithFallback("getSignaturesForAddress", [address, options]);
    const signatures = listResponse.result;
    if (!Array.isArray(signatures)) {
      return res.status(502).json({ success: false, code: "INVALID_RPC_DATA", error: "Daftar transaksi dari RPC tidak valid." });
    }

    const output = [];
    for (let offset = 0; offset < signatures.length; offset += 4) {
      const batch = signatures.slice(offset, offset + 4);
      const enriched = await Promise.all(batch.map(async info => {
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
      analyzerVersion: "1.7",
      detailLevel: "parsed-instructions-and-token-balance-deltas",
      data: output,
      nextBefore: signatures.length === limit && last ? last.signature : null
    });
  } catch (_) {
    return res.status(502).json({
      success: false,
      code: "SOLANA_RPC_UNAVAILABLE",
      error: "Solana RPC sedang tidak tersedia atau membatasi permintaan. Coba Refresh beberapa saat lagi."
    });
  }
};
