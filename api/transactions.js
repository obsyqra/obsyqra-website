
/**
 * OBSYQRA Wallet Intelligence v2.5
 * Transaction Analyzer — Dust Detection FIX
 * Solana Mainnet | Read-only
 */

const LAMPORTS_PER_SOL = 1_000_000_000;
const DUST_THRESHOLD = 10_000;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

function send(res, status, body) {
  return res.status(status).json(body);
}

function toKey(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value.pubkey ? String(value.pubkey) : "";
}

function toSOL(value) {
  return Number(value || 0) / LAMPORTS_PER_SOL;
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
  return list;
}

async function rpcCall(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "obsyqra-v25",
      method,
      params
    })
  });

  if (!response.ok) {
    throw new Error("RPC HTTP " + response.status);
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error.message || "RPC error");
  }

  return data.result;
}

async function rpc(method, params, retryNull = false) {
  let lastError = null;

  for (const url of endpoints()) {
    try {
      const result = await rpcCall(url, method, params);

      if (result === null || result === undefined) {
        lastError = new Error("RPC returned empty result");
        if (retryNull) continue;
      }

      return result;
    } catch (error) {
      lastError = error;
    }
  }

  if (retryNull) return null;

  throw lastError || new Error("RPC unavailable");
}

function allInstructions(tx) {
  const message = tx?.transaction?.message || {};
  const outer = message.instructions || [];
  const groups = tx?.meta?.innerInstructions || [];

  const inner = groups.flatMap(group =>
    Array.isArray(group.instructions)
      ? group.instructions
      : []
  );

  return [...outer, ...inner];
}

/**
 * Only count parsed System Program transfers as SOL.
 * SPL Token transfers are excluded.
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
    if (!parsed || parsed.type !== "transfer") continue;

    const info = parsed.info || {};

    if (!info.source || !info.destination) continue;

    let amount;

    try {
      amount = BigInt(String(info.lamports));
    } catch {
      continue;
    }

    if (amount <= 0n) continue;

    const lamports = Number(amount);

    if (!Number.isSafeInteger(lamports)) continue;

    if (info.source === wallet) {
      output.push({
        direction: "OUT",
        address: info.destination,
        lamports,
        sol: toSOL(lamports),
        dust: lamports <= DUST_THRESHOLD
      });
    }

    if (info.destination === wallet) {
      output.push({
        direction: "IN",
        address: info.source,
        lamports,
        sol: toSOL(lamports),
        dust: lamports <= DUST_THRESHOLD
      });
    }
  }

  return output;
}

function parseTokenChanges(tx, wallet) {
  const pre = tx?.meta?.preTokenBalances || [];
  const post = tx?.meta?.postTokenBalances || [];

  const changes = new Map();

  function collect(items, sign) {
    for (const item of items) {
      // Do not guess ownership if RPC omits owner.
      if (item.owner !== wallet) continue;

      const mint = item.mint || "";
      const index = item.accountIndex;
      const id = String(index) + ":" + mint;

      const raw =
        item.uiTokenAmount?.uiAmountString ??
        item.uiTokenAmount?.uiAmount ??
        "0";

      const amount = Number(raw);
      if (!Number.isFinite(amount)) continue;

      const current = changes.get(id) || {
        mint,
        accountIndex: index,
        change: 0
      };

      current.change += sign * amount;
      changes.set(id, current);
    }
  }

  collect(pre, -1);
  collect(post, 1);

  return [...changes.values()]
    .filter(item => Math.abs(item.change) > 0)
    .map(item => ({
      mint: item.mint,
      accountIndex: item.accountIndex,
      change: item.change,
      direction: item.change > 0 ? "IN" : "OUT"
    }));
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

function classify(failed, transfers, tokens) {
  if (failed) return "FAILED";

  if (tokens.length > 0) {
    return "TOKEN_ACTIVITY";
  }

  if (transfers.length > 0) {
    const onlyDust = transfers.every(
      item => item.lamports <= DUST_THRESHOLD
    );

    if (onlyDust) return "DUST";

    const incoming = transfers.some(
      item => item.direction === "IN"
    );

    const outgoing = transfers.some(
      item => item.direction === "OUT"
    );

    if (incoming && outgoing) return "COMPLEX_TRANSFER";
    if (incoming) return "SOL_IN";
    if (outgoing) return "SOL_OUT";
  }

  return "OTHER";
}

function analyze(info, tx, wallet) {
  const failed = info.err !== null;

  const transfers = tx
    ? parseSOLTransfers(tx, wallet)
    : [];

  const tokens = tx
    ? parseTokenChanges(tx, wallet)
    : [];

  const netChange = tx
    ? netSOLChange(tx, wallet)
    : 0;

  const incoming = transfers
    .filter(item => item.direction === "IN");

  const outgoing = transfers
    .filter(item => item.direction === "OUT");

  const dustTransfers = transfers
    .filter(item => item.lamports <= DUST_THRESHOLD);

  const normalIncoming = incoming
    .filter(item => !item.dust);

  const normalOutgoing = outgoing
    .filter(item => !item.dust);

  const category = classify(
    failed,
    transfers,
    tokens
  );

  const inLamports = incoming.reduce(
    (sum, item) => sum + item.lamports,
    0
  );

  const outLamports = outgoing.reduce(
    (sum, item) => sum + item.lamports,
    0
  );

  const dustLamports = dustTransfers.reduce(
    (sum, item) => sum + item.lamports,
    0
  );

  return {
    signature: info.signature,
    shortSignature:
      info.signature.slice(0, 12) + "...",

    slot: info.slot,
    blockTime: info.blockTime || null,

    status: failed ? "FAILED" : "SUCCESS",
    category,

    feeLamports: tx?.meta?.fee || 0,
    feeSOL: toSOL(tx?.meta?.fee || 0),

    solChangeLamports: netChange,
    solChange: toSOL(netChange),

    solTransferInLamports: inLamports,
    solTransferOutLamports: outLamports,

    solTransferIn: toSOL(inLamports),
    solTransferOut: toSOL(outLamports),

    normalTransferIn: toSOL(
      normalIncoming.reduce(
        (sum, item) => sum + item.lamports,
        0
      )
    ),

    normalTransferOut: toSOL(
      normalOutgoing.reduce(
        (sum, item) => sum + item.lamports,
        0
      )
    ),

    dustLamports,
    dustSOL: toSOL(dustLamports),
    dustCount: dustTransfers.length,
    isDust: category === "DUST",

    solTransfers: transfers,
    tokenChanges: tokens,

    transactionLoaded: !!tx,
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

  if (before) options.before = before;

  return rpc(
    "getSignaturesForAddress",
    [wallet, options]
  );
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return send(res, 405, {
      success: false,
      error: "Method not allowed"
    });
  }

  try {
    const wallet = String(
      req.query.address || ""
    ).trim();

    if (wallet.length < 32 || wallet.length > 64) {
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
      signatures.map(async info => {
        try {
          const tx = await getTransaction(info.signature);
          return analyze(info, tx, wallet);
        } catch {
          return analyze(info, null, wallet);
        }
      })
    );

    const dust = transactions.filter(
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

    const incomingDust = transactions.reduce(
      (sum, item) =>
        sum + item.dustLamports,
      0
    );

    const nextBefore = signatures.length
      ? signatures[signatures.length - 1].signature
      : null;

    return send(res, 200, {
      success: true,
      version: "2.5",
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

        incomingSOL: incomingNormal,
        outgoingSOL: outgoingNormal,

        dust: dust.length,
        dustSOL: toSOL(incomingDust),

        tokenActivity: tokenActivity.length,

        unavailableDetails: transactions.filter(
          item => !item.transactionLoaded
        ).length
      },

      transactions,

      disclaimer:
        "Dust is based on individual parsed System Program transfers at or below 0.00001 SOL. Token changes require matching RPC owner data. Net SOL change may include fees and rent. Complex swaps may not be fully classified."
    });

  } catch (error) {
    console.error(
      "OBSYQRA v2.5:",
      error.message
    );

    return send(res, 500, {
      success: false,
      version: "2.5",
      error: "Unable to load transactions",
      details: error.message
    });
  }
}
