
/**
 * OBSYQRA Wallet Intelligence v2.9
 * Transaction Analyzer — RPC Fallback + Dust Precision FIX
 * Solana Mainnet | Read-only
 *
 * GET /api/transactions?address=SOLANA_WALLET&limit=10
 * Optional pagination: &before=SIGNATURE
 *
 * No wallet signing. No private keys.
 */

const LAMPORTS_PER_SOL = 1_000_000_000;
const DUST_THRESHOLD = 10_000; // 0.00001 SOL
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

function send(res, status, body) {
  return res.status(status).json(body);
}

function toKey(value) {
  if (!value) return "";

  if (typeof value === "string") {
    return value;
  }

  if (typeof value.pubkey === "string") {
    return value.pubkey;
  }

  if (value.pubkey && typeof value.pubkey.toString === "function") {
    return value.pubkey.toString();
  }

  if (typeof value.toString === "function") {
    return value.toString();
  }

  return "";
}

function toSOL(value) {
  return Number(value || 0) / LAMPORTS_PER_SOL;
}

function validAddress(value) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function endpoints() {
  const list = [];
  const key = process.env.HELIUS_API_KEY;

  if (key) {
    list.push(
      "https://mainnet.helius-rpc.com/?api-key=" +
      encodeURIComponent(key)
    );
  }

  list.push(PUBLIC_RPC);

  return [...new Set(list)];
}

async function rpcCall(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "obsyqra-v29",
      method,
      params
    })
  });

  if (!response.ok) {
    throw new Error("RPC HTTP " + response.status);
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(
      data.error.message || "RPC error"
    );
  }

  return data.result;
}

/**
 * Try every configured endpoint.
 * For getTransaction, null means try the next RPC.
 */
async function rpc(method, params, retryNull = false) {
  let lastError = null;

  for (const url of endpoints()) {
    try {
      const result = await rpcCall(
        url,
        method,
        params
      );

      if (
        result === null ||
        result === undefined
      ) {
        lastError = new Error(
          "RPC returned empty result"
        );

        if (retryNull) {
          continue;
        }

        throw lastError;
      }

      return result;

    } catch (error) {
      lastError = error;
    }
  }

  if (retryNull) {
    return null;
  }

  throw lastError || new Error("RPC unavailable");
}

function allInstructions(tx) {
  const message =
    tx?.transaction?.message || {};

  const outer =
    Array.isArray(message.instructions)
      ? message.instructions
      : [];

  const groups =
    Array.isArray(tx?.meta?.innerInstructions)
      ? tx.meta.innerInstructions
      : [];

  const inner = groups.flatMap(group =>
    Array.isArray(group.instructions)
      ? group.instructions
      : []
  );

  return [...outer, ...inner];
}

/**
 * Only parsed System Program transfers count as SOL.
 * SPL Token transfers are never counted as SOL transfers.
 */
function parseSOLTransfers(tx, wallet) {
  const output = [];

  for (const ix of allInstructions(tx)) {
    const programId = toKey(ix.programId);

    const isSystem =
      ix.program === "system" ||
      programId === SYSTEM_PROGRAM;

    if (!isSystem) continue;

    const parsed = ix.parsed;

    if (
      !parsed ||
      parsed.type !== "transfer"
    ) {
      continue;
    }

    const info = parsed.info || {};

    if (!info.source || !info.destination) {
      continue;
    }

    let amount;

    try {
      amount = BigInt(String(info.lamports));
    } catch {
      continue;
    }

    if (amount <= 0n) continue;

    // Solana lamport values are safely representable here.
    if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
      continue;
    }

    const lamports = Number(amount);
    const dust = lamports <= DUST_THRESHOLD;

    if (info.source === wallet) {
      output.push({
        direction: "OUT",
        address: info.destination,
        lamports,
        sol: toSOL(lamports),
        dust
      });
    }

    if (info.destination === wallet) {
      output.push({
        direction: "IN",
        address: info.source,
        lamports,
        sol: toSOL(lamports),
        dust
      });
    }
  }

  return output;
}

// Inspect every parsed System Program transfer in the transaction, not only
// transfers directly involving the connected wallet. This detects batch sends.
function parseAllSystemTransfers(tx) {
  const output = [];
  for (const ix of allInstructions(tx)) {
    const programId = toKey(ix.programId);
    const isSystem = ix.program === "system" || programId === SYSTEM_PROGRAM;
    if (!isSystem || !ix.parsed || ix.parsed.type !== "transfer") continue;
    const info = ix.parsed.info || {};
    if (!info.source || !info.destination) continue;
    let amount;
    try { amount = BigInt(String(info.lamports)); } catch { continue; }
    if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) continue;
    const lamports = Number(amount);
    output.push({ source: info.source, destination: info.destination, lamports, dust: lamports <= DUST_THRESHOLD });
  }
  return output;
}

/**
 * Token changes use raw integer amounts.
 * This avoids precision loss from floating-point arithmetic.
 *
 * Ownership is only counted when RPC supplies owner === wallet.
 */
function parseTokenChanges(tx, wallet) {
  const pre =
    tx?.meta?.preTokenBalances || [];

  const post =
    tx?.meta?.postTokenBalances || [];

  const changes = new Map();

  function collect(items, sign) {
    for (const item of items) {
      if (item.owner !== wallet) continue;

      const mint = item.mint || "";
      const index = item.accountIndex;

      const id = String(index) + ":" + mint;

      const amount =
        item.uiTokenAmount?.amount;

      if (amount === undefined) continue;

      let raw;

      try {
        raw = BigInt(String(amount));
      } catch {
        continue;
      }

      const current = changes.get(id) || {
        mint,
        accountIndex: index,
        rawChange: 0n,
        decimals:
          Number(item.uiTokenAmount?.decimals) || 0
      };

      current.rawChange +=
        sign === 1 ? raw : -raw;

      changes.set(id, current);
    }
  }

  collect(pre, -1);
  collect(post, 1);

  return [...changes.values()]
    .filter(item => item.rawChange !== 0n)
    .map(item => {
      const decimals = Math.max(
        0,
        Math.min(30, item.decimals)
      );

      return {
        mint: item.mint,
        accountIndex: item.accountIndex,

        rawChange: item.rawChange.toString(),

        // Compatibility field for existing frontend.
        change: Number(item.rawChange) /
          Math.pow(10, decimals),

        direction:
          item.rawChange > 0n ? "IN" : "OUT"
      };
    });
}

function netSOLChange(tx, wallet) {
  const keys =
    tx?.transaction?.message?.accountKeys || [];

  const index = keys.findIndex(
    item => toKey(item) === wallet
  );

  if (index < 0) return 0;

  const pre = tx?.meta?.preBalances || [];
  const post = tx?.meta?.postBalances || [];

  if (
    typeof pre[index] !== "number" ||
    typeof post[index] !== "number"
  ) {
    return 0;
  }

  return post[index] - pre[index];
}

function sumLamports(items) {
  return items.reduce(
    (sum, item) => sum + item.lamports,
    0
  );
}

function classify(failed, transfers, tokens) {
  if (failed) return "FAILED";

  if (tokens.length > 0) {
    return "TOKEN_ACTIVITY";
  }

  if (transfers.length > 0) {
    const onlyDust = transfers.every(
      item => item.dust
    );

    if (onlyDust) return "DUST";

    const incoming = transfers.some(
      item => item.direction === "IN" && !item.dust
    );

    const outgoing = transfers.some(
      item => item.direction === "OUT" && !item.dust
    );

    if (incoming && outgoing) {
      return "COMPLEX_TRANSFER";
    }

    if (incoming) return "SOL_IN";
    if (outgoing) return "SOL_OUT";

    return "DUST";
  }

  return "OTHER";
}

function analyze(info, tx, wallet) {
  const failed = Boolean(info.err);

  // Failed transactions did not execute their instructions.
  const transfers = tx && !failed
    ? parseSOLTransfers(tx, wallet)
    : [];

  const tokens = tx && !failed
    ? parseTokenChanges(tx, wallet)
    : [];

  const netChange = tx
    ? netSOLChange(tx, wallet)
    : 0;

  const accountKeys = tx?.transaction?.message?.accountKeys || [];
  const feePayer = accountKeys.length ? toKey(accountKeys[0]) : "";
  const walletPaidFee = Boolean(feePayer && feePayer === wallet);

  const incoming = transfers.filter(
    item => item.direction === "IN"
  );

  const outgoing = transfers.filter(
    item => item.direction === "OUT"
  );

  const dustIncoming = incoming.filter(
    item => item.dust
  );

  const dustOutgoing = outgoing.filter(
    item => item.dust
  );

  const normalIncoming = incoming.filter(
    item => !item.dust
  );

  const normalOutgoing = outgoing.filter(
    item => !item.dust
  );

  const dustTransfers = [
    ...dustIncoming,
    ...dustOutgoing
  ];

  const allSystemTransfers = tx && !failed ? parseAllSystemTransfers(tx) : [];
  const batchDustTransfers = allSystemTransfers.filter(item => item.dust);
  const batchRecipients = new Set(batchDustTransfers.map(item => item.destination));
  const batchSenders = new Set(batchDustTransfers.map(item => item.source));
  const inboundDustSenders = [...new Set(dustIncoming.map(item => item.address))];
  const outboundDustRecipients = [...new Set(dustOutgoing.map(item => item.address))];
  const isBatchDusting = dustIncoming.length > 0 &&
    (batchDustTransfers.length >= 3 || batchRecipients.size >= 5);

  const inLamports = sumLamports(incoming);
  const outLamports = sumLamports(outgoing);

  const dustInLamports =
    sumLamports(dustIncoming);

  const dustOutLamports =
    sumLamports(dustOutgoing);

  const dustLamports =
    dustInLamports + dustOutLamports;

  const category = classify(
    failed,
    transfers,
    tokens
  );

  return {
    signature: info.signature,

    shortSignature:
      String(info.signature || "").slice(0, 12) + "...",

    slot: info.slot,
    blockTime: info.blockTime || null,

    status: failed ? "FAILED" : "SUCCESS",
    category,

    feeLamports: tx?.meta?.fee || 0,
    feeSOL: toSOL(tx?.meta?.fee || 0),
    feePayer,
    walletPaidFee,
    counterparty: (transfers[0] && transfers[0].address) || "",
    tokenChangeCount: tokens.length,

    // Net account change can include fees and rent.
    solChangeLamports: netChange,
    solChange: toSOL(netChange),

    // All parsed System Program transfers.
    solTransferInLamports: inLamports,
    solTransferOutLamports: outLamports,

    solTransferIn: toSOL(inLamports),
    solTransferOut: toSOL(outLamports),

    // Normal transfers exclude dust.
    normalTransferIn: toSOL(
      sumLamports(normalIncoming)
    ),

    normalTransferOut: toSOL(
      sumLamports(normalOutgoing)
    ),

    // Dust separated by direction.
    dustInLamports,
    dustOutLamports,

    dustInSOL: toSOL(dustInLamports),
    dustOutSOL: toSOL(dustOutLamports),

    dustLamports,
    dustSOL: toSOL(dustLamports),
    dustCount: dustTransfers.length,

    // True only when every parsed SOL transfer is dust.
    isDust:
      transfers.length > 0 &&
      transfers.every(item => item.dust),

    // Batch indicators are screening signals, not a fraud verdict.
    dustSender: inboundDustSenders[0] || "",
    dustSenders: inboundDustSenders,
    dustRecipients: outboundDustRecipients,
    batchTransferCount: allSystemTransfers.length,
    batchDustTransferCount: batchDustTransfers.length,
    batchRecipientCount: batchRecipients.size,
    batchSenderCount: batchSenders.size,
    isBatchDusting,

    solTransfers: transfers,
    tokenChanges: tokens,

    transactionLoaded: Boolean(tx),

    error: info.err || null
  };
}

async function getTransaction(signature) {
  return rpc(
    "getTransaction",
    [
      signature,
      {
        encoding: "jsonParsed",
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0
      }
    ],
    true
  );
}

async function getSignatures(wallet, limit, before) {
  const options = {
    limit,
    commitment: "confirmed"
  };

  if (before) {
    options.before = before;
  }

  const result = await rpc(
    "getSignaturesForAddress",
    [wallet, options]
  );

  if (!Array.isArray(result)) {
    throw new Error(
      "RPC returned invalid signature list"
    );
  }

  return result;
}

async function loadOneTransaction(info, wallet) {
  try {
    const tx = await getTransaction(info.signature);

    return analyze(info, tx, wallet);

  } catch (error) {
    const item = analyze(info, null, wallet);

    item.detailError =
      error.message || "Transaction details unavailable";

    return item;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return send(res, 405, {
      success: false,
      error: "Method not allowed"
    });
  }

  try {
    const wallet = String(
      req.query.address || ""
    ).trim();

    if (!validAddress(wallet)) {
      return send(res, 400, {
        success: false,
        error: "Invalid Solana wallet address"
      });
    }

    const rawLimit = Number(
      req.query.limit || 10
    );

    const limit = Math.min(
      50,
      Math.max(
        1,
        Number.isFinite(rawLimit)
          ? Math.floor(rawLimit)
          : 10
      )
    );

    const before = req.query.before
      ? String(req.query.before).trim()
      : null;

    const signatures = await getSignatures(
      wallet,
      limit,
      before
    );

    const transactions = await Promise.all(
      signatures.map(info =>
        loadOneTransaction(info, wallet)
      )
    );

    const dustTransactions = transactions.filter(
      item => item.isDust
    );

    const failed = transactions.filter(
      item => item.status === "FAILED"
    );

    const tokenActivity = transactions.filter(
      item => item.tokenChanges.length > 0
    );

    const incomingNormal = transactions.reduce(
      (sum, item) => sum + item.normalTransferIn,
      0
    );

    const outgoingNormal = transactions.reduce(
      (sum, item) => sum + item.normalTransferOut,
      0
    );

    const incomingDustLamports = transactions.reduce(
      (sum, item) => sum + item.dustInLamports,
      0
    );

    const outgoingDustLamports = transactions.reduce(
      (sum, item) => sum + item.dustOutLamports,
      0
    );

    const dustTransferCount = transactions.reduce(
      (sum, item) => sum + item.dustCount,
      0
    );

    const nextBefore = signatures.length
      ? signatures[signatures.length - 1].signature
      : null;

    return send(res, 200, {
      success: true,
      version: "2.9",
      wallet,

      provider: process.env.HELIUS_API_KEY
        ? "Helius with public RPC fallback"
        : "Public Solana RPC",

      count: transactions.length,
      limit,

      pagination: {
        before,
        nextBefore,
        hasMore: signatures.length === limit
      },

      summary: {
        total: transactions.length,

        successful: transactions.filter(
          item => item.status === "SUCCESS"
        ).length,

        failed: failed.length,

        // Normal SOL transfers only.
        incomingSOL: incomingNormal,
        outgoingSOL: outgoingNormal,

        // Dust transactions and transfer totals.
        dust: dustTransactions.length,
        dustTransfers: dustTransferCount,
        batchDustTransactions: transactions.filter(item => item.isBatchDusting).length,
        batchDustTransfers: transactions.reduce((sum, item) => sum + (item.batchDustTransferCount || 0), 0),
        maxBatchRecipients: transactions.reduce((max, item) => Math.max(max, item.batchRecipientCount || 0), 0),

        dustIncomingSOL:
          toSOL(incomingDustLamports),

        dustOutgoingSOL:
          toSOL(outgoingDustLamports),

        dustSOL:
          toSOL(
            incomingDustLamports +
            outgoingDustLamports
          ),

        tokenActivity: tokenActivity.length,

        unavailableDetails: transactions.filter(
          item => !item.transactionLoaded
        ).length
      },

      transactions,

      disclaimer:
        "Dust is based on individual parsed System Program transfers at or below 0.00001 SOL. Batch indicators count parsed transfers and unique destinations in each loaded transaction; they are screening signals, not proof of malicious intent. Normal SOL totals exclude dust; gross transfer lamports are also returned per transaction. Token changes require matching RPC owner data. Net SOL change may include fees and rent. Missing transaction details are not classified as confirmed transfers. Complex swaps may not be fully classified."
    });

  } catch (error) {
    console.error(
      "OBSYQRA v2.9:",
      error.message
    );

    return send(res, 500, {
      success: false,
      version: "2.9",
      error: "Unable to load transactions",
      details: "RPC tidak dapat memuat riwayat saat ini. Coba lagi beberapa saat."
    });
  }
}
