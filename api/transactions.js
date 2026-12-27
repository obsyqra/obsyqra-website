
// OBSYQRA Dashboard Wallet v2.2
// Helius-first Multi-RPC Transaction Detail Fallback
// Read-only Solana Mainnet. No signing, transfer, swap, or key handling.

function getRpcEndpoints() {
  const endpoints = [];

  // Helius API key is stored only in Vercel Environment Variables.
  const heliusKey = process.env.HELIUS_API_KEY;

  if (heliusKey) {
    endpoints.push(
      "https://mainnet.helius-rpc.com/?api-key=" +
      encodeURIComponent(heliusKey)
    );
  }

  // Public fallback RPC endpoints.
  endpoints.push(
    "https://api.mainnet-beta.solana.com",
    "https://solana-rpc.publicnode.com"
  );

  return endpoints;
}

const LAMPORTS_PER_SOL = 1000000000;
const DUST_THRESHOLD_LAMPORTS = 10000;

async function rpcRequest(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "obsyqra-v2.2",
      method,
      params
    })
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error("RPC HTTP " + response.status);
  }

  if (body.error) {
    throw new Error(body.error.message || "RPC error");
  }

  if (!Object.prototype.hasOwnProperty.call(body, "result")) {
    throw new Error("Respons RPC tidak valid.");
  }

  return body.result;
}

async function callWithFallback(method, params, preferredEndpoint) {
  const rpcEndpoints = getRpcEndpoints();

  const endpoints = preferredEndpoint
    ? [
        preferredEndpoint,
        ...rpcEndpoints.filter(x => x !== preferredEndpoint)
      ]
    : rpcEndpoints;

  let lastError;

  for (const endpoint of endpoints) {
    try {
      const result = await rpcRequest(endpoint, method, params);

      if (result === null || result === undefined) {
        lastError = new Error("Detail transaksi tidak tersedia pada RPC ini.");
        continue;
      }

      return { result, endpoint };

    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("Semua RPC tidak tersedia.");
}

function keyString(key) {
  if (typeof key === "string") return key;

  if (key && typeof key.pubkey === "string") {
    return key.pubkey;
  }

  if (key && key.pubkey && typeof key.pubkey.toString === "function") {
    return key.pubkey.toString();
  }

  return "";
}

function shortAddress(value) {
  return value && value.length > 12
    ? value.slice(0, 5) + "..." + value.slice(-5)
    : (value || "");
}

function formatLamports(lamports) {
  const n = BigInt(String(lamports));
  const whole = n / BigInt(LAMPORTS_PER_SOL);

  const fraction = (n % BigInt(LAMPORTS_PER_SOL))
    .toString()
    .padStart(9, "0")
    .replace(/0+$/, "");

  return fraction
    ? whole.toString() + "." + fraction
    : whole.toString();
}

function parsedInstructions(tx) {
  const message = tx && tx.transaction && tx.transaction.message;

  const outer = message && Array.isArray(message.instructions)
    ? message.instructions
    : [];

  const innerGroups = tx && tx.meta &&
    Array.isArray(tx.meta.innerInstructions)
    ? tx.meta.innerInstructions
    : [];

  return outer.concat(
    ...innerGroups.map(group =>
      Array.isArray(group.instructions)
        ? group.instructions
        : []
    )
  );
}

function analyzeSolTransfers(instructions, walletAddress) {
  const transfers = [];

  for (const ix of instructions) {
    const parsed = ix && ix.parsed;

    if (!parsed || !parsed.info) continue;

    const type = String(parsed.type || "").toLowerCase();
    const info = parsed.info;

    if (
      type !== "transfer" ||
      !info.source ||
      !info.destination ||
      info.lamports === undefined
    ) continue;

    let lamports;

    try {
      lamports = BigInt(String(info.lamports));
    } catch (_) {
      continue;
    }

    if (lamports <= 0n) continue;

    if (info.source === walletAddress) {
      transfers.push({
        direction: "out",
        lamports: lamports.toString(),
        counterparty: info.destination
      });
    } else if (info.destination === walletAddress) {
      transfers.push({
        direction: "in",
        lamports: lamports.toString(),
        counterparty: info.source
      });
    }
  }

  return transfers;
}

function analyzeTokenChanges(meta, walletAddress) {
  const pre = Array.isArray(meta.preTokenBalances)
    ? meta.preTokenBalances
    : [];

  const post = Array.isArray(meta.postTokenBalances)
    ? meta.postTokenBalances
    : [];

  const byKey = new Map();

  for (const item of pre) {
    if (item.owner !== walletAddress) continue;

    const key = String(item.accountIndex) + ":" + String(item.mint);

    byKey.set(key, {
      mint: item.mint,
      pre: BigInt(
        String(item.uiTokenAmount && item.uiTokenAmount.amount || "0")
      ),
      post: 0n,
      decimals: Number(
        item.uiTokenAmount && item.uiTokenAmount.decimals || 0
      )
    });
  }

  for (const item of post) {
    if (item.owner !== walletAddress) continue;

    const key = String(item.accountIndex) + ":" + String(item.mint);

    const current = byKey.get(key) || {
      mint: item.mint,
      pre: 0n,
      post: 0n,
      decimals: Number(
        item.uiTokenAmount && item.uiTokenAmount.decimals || 0
      )
    };

    current.post = BigInt(
      String(item.uiTokenAmount && item.uiTokenAmount.amount || "0")
    );

    byKey.set(key, current);
  }

  return Array.from(byKey.values())
    .map(item => {
      const delta = item.post - item.pre;
      const decimals = Math.max(0, item.decimals);
      const divisor = 10n ** BigInt(decimals);
      const whole = delta / divisor;

      const remainder =
        (delta < 0n ? -delta : delta) % divisor;

      const decimalsText = decimals
        ? remainder.toString()
            .padStart(decimals, "0")
            .replace(/0+$/, "")
        : "";

      const sign = delta < 0n ? "-" : "+";

      const amount =
        sign +
        whole.toString().replace("-", "") +
        (decimalsText ? "." + decimalsText : "");

      return {
        mint: item.mint,
        deltaRaw: delta.toString(),
        amount,
        positive: delta > 0n
      };
    })
    .filter(item => item.deltaRaw !== "0");
}

function enrichTransaction(signatureInfo, tx, walletAddress) {
  const result = {
    tx_hash: signatureInfo.signature,
    block_time: signatureInfo.blockTime || null,
    slot: signatureInfo.slot || null,
    status: signatureInfo.err === null ? "success" : "failed",
    confirmation_status: signatureInfo.confirmationStatus || "confirmed",
    typeLabel: signatureInfo.err === null
      ? "Transaksi Solana"
      : "Transaksi gagal",
    activityLabel: "Aktivitas on-chain",
    directionLabel: "",
    amountLabel: "",
    counterparty: "",
    dustFlag: false,
    solChange: null,
    feeSol: null,
    walletPaidFee: false,
    solTransferInLamports: "0",
    solTransferOutLamports: "0",
    tokenChangeCount: 0
  };

  if (!tx || !tx.meta || !tx.transaction || !tx.transaction.message) {
    result.activityLabel = "Detail belum tersedia dari RPC";
    return result;
  }

  const meta = tx.meta;
  const message = tx.transaction.message;

  const keys = Array.isArray(message.accountKeys)
    ? message.accountKeys.map(keyString)
    : [];

  const walletIndex = keys.indexOf(walletAddress);

  if (
    walletIndex >= 0 &&
    meta.preBalances &&
    meta.postBalances &&
    Number.isFinite(Number(meta.preBalances[walletIndex])) &&
    Number.isFinite(Number(meta.postBalances[walletIndex]))
  ) {
    const deltaLamports =
      BigInt(String(meta.postBalances[walletIndex])) -
      BigInt(String(meta.preBalances[walletIndex]));

    result.solChange =
      Number(deltaLamports) / LAMPORTS_PER_SOL;
  }

  if (Number.isFinite(Number(meta.fee))) {
    result.feeSol = Number(meta.fee) / LAMPORTS_PER_SOL;
  }

  result.walletPaidFee =
    keys.length > 0 && keys[0] === walletAddress;

  const instructions = parsedInstructions(tx);
  const solTransfers = analyzeSolTransfers(instructions, walletAddress);
  const tokenChanges = analyzeTokenChanges(meta, walletAddress);

  result.tokenChangeCount = tokenChanges.length;

  result.solTransferInLamports = solTransfers
    .filter(x => x.direction === "in")
    .reduce((sum, x) => sum + BigInt(x.lamports), 0n)
    .toString();

  result.solTransferOutLamports = solTransfers
    .filter(x => x.direction === "out")
    .reduce((sum, x) => sum + BigInt(x.lamports), 0n)
    .toString();

  const logs = Array.isArray(meta.logMessages)
    ? meta.logMessages.join(" ")
    : "";

  const allProgramIds = instructions
    .map(ix => ix && ix.programId || "")
    .join(" ");

  if (solTransfers.length === 1) {
    const transfer = solTransfers[0];
    const amountLamports = BigInt(transfer.lamports);

    result.directionLabel =
      transfer.direction === "in"
        ? "TRANSFER MASUK"
        : "TRANSFER KELUAR";

    result.amountLabel =
      formatLamports(transfer.lamports) + " SOL";

    result.counterparty = shortAddress(transfer.counterparty);

    result.dustFlag =
      amountLamports <= BigInt(DUST_THRESHOLD_LAMPORTS);

    result.typeLabel = result.dustFlag
      ? (
          transfer.direction === "in"
            ? "Transfer SOL masuk · sangat kecil"
            : "Transfer SOL keluar · sangat kecil"
        )
      : (
          transfer.direction === "in"
            ? "Transfer SOL masuk"
            : "Transfer SOL keluar"
        );

    result.activityLabel = "System Program";

  } else if (solTransfers.length > 1) {
    const totalLamports = solTransfers.reduce(
      (sum, item) => sum + BigInt(item.lamports),
      0n
    );

    result.directionLabel = "MULTI-TRANSFER";
    result.amountLabel =
      formatLamports(totalLamports.toString()) + " SOL total";

    result.typeLabel = "Beberapa transfer SOL";
    result.activityLabel = "System Program";

  } else if (tokenChanges.length) {
    const token = tokenChanges[0];

    result.directionLabel =
      token.positive ? "TOKEN MASUK" : "TOKEN KELUAR";

    result.amountLabel = token.amount + " token";
    result.counterparty = shortAddress(token.mint);

    result.typeLabel = tokenChanges.length > 1
      ? "Aktivitas beberapa token"
      : (token.positive ? "Token masuk" : "Token keluar");

    result.activityLabel = "SPL Token";

  } else if (/JUP|Jupiter/i.test(allProgramIds + " " + logs)) {
    result.typeLabel = "Swap / aktivitas Jupiter";
    result.activityLabel = "Jupiter";
    result.directionLabel = "SWAP / DEFI";

  } else if (/Tokenkeg|TokenzQd/i.test(allProgramIds)) {
    result.typeLabel = "Aktivitas token";
    result.activityLabel = "SPL Token";
  }

  if (signatureInfo.err !== null) {
    result.typeLabel = "Transaksi gagal";
    result.directionLabel = "";
    result.amountLabel = "";
    result.dustFlag = false;
  }

  return result;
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

  const address = String(
    (req.query && req.query.address) || ""
  );

  const requestedLimit = Number(
    (req.query && req.query.limit) || 10
  );

  const limit = Math.min(
    25,
    Math.max(
      1,
      Number.isFinite(requestedLimit)
        ? Math.floor(requestedLimit)
        : 10
    )
  );

  const before = String(
    (req.query && req.query.before) || ""
  );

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

  const options = {
    limit,
    commitment: "confirmed"
  };

  if (before) options.before = before;

  try {
    const listResponse = await callWithFallback(
      "getSignaturesForAddress",
      [address, options]
    );

    const signatures = listResponse.result;

    if (!Array.isArray(signatures)) {
      return res.status(502).json({
        success: false,
        code: "INVALID_RPC_DATA",
        error: "Daftar transaksi dari RPC tidak valid."
      });
    }

    const output = [];

    for (let offset = 0; offset < signatures.length; offset += 4) {
      const batch = signatures.slice(offset, offset + 4);

      const enriched = await Promise.all(
        batch.map(async info => {
          try {
            const detail = await callWithFallback(
              "getTransaction",
              [
                info.signature,
                {
                  commitment: "confirmed",
                  encoding: "jsonParsed",
                  maxSupportedTransactionVersion: 0
                }
              ],
              listResponse.endpoint
            );

            return enrichTransaction(
              info,
              detail.result,
              address
            );

          } catch (_) {
            return enrichTransaction(info, null, address);
          }
        })
      );

      output.push(...enriched);
    }

    const last = signatures.length
      ? signatures[signatures.length - 1]
      : null;

    return res.status(200).json({
      success: true,
      source: "solana-mainnet-rpc",
      analyzerVersion: "2.2-helius-first",
      detailLevel:
        "helius-first-multi-rpc-null-fallback-sol-transfer-token-activity-dust-filter",
      dustThresholdSol:
        DUST_THRESHOLD_LAMPORTS / LAMPORTS_PER_SOL,
      data: output,
      nextBefore:
        signatures.length === limit && last
          ? last.signature
          : null
    });

  } catch (_) {
    return res.status(502).json({
      success: false,
      code: "SOLANA_RPC_UNAVAILABLE",
      error:
        "Solana RPC sedang tidak tersedia atau membatasi permintaan. Coba Refresh beberapa saat lagi."
    });
  }
};
