
/**
 * OBSYQRA Wallet Intelligence v2.4
 * Solana Wallet Transaction Intelligence API
 *
 * Environment:
 *   HELIUS_API_KEY = your Helius API key
 *
 * Endpoint:
 *   /api/transactions?address=WALLET_ADDRESS&limit=10
 *
 * Optional:
 *   &before=SIGNATURE
 */

const SOLANA_MAINNET_RPC =
  "https://api.mainnet-beta.solana.com";

const SYSTEM_PROGRAM =
  "11111111111111111111111111111111";

const LAMPORTS_PER_SOL = 1_000_000_000;
const DUST_LAMPORTS = 10_000;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

function json(res, status, data) {
  res.status(status).json(data);
}

function shortAddress(address) {
  if (!address || address.length < 12) return address || "";
  return address.slice(0, 6) + "..." + address.slice(-6);
}

function sol(lamports) {
  return Number(lamports || 0) / LAMPORTS_PER_SOL;
}

function keyString(key) {
  if (!key) return "";
  if (typeof key === "string") return key;
  return key.pubkey || key.toString();
}

function getRpcEndpoints() {
  const key = process.env.HELIUS_API_KEY;

  const endpoints = [];

  if (key) {
    endpoints.push(
      "https://mainnet.helius-rpc.com/?api-key=" +
      encodeURIComponent(key)
    );
  }

  endpoints.push(SOLANA_MAINNET_RPC);

  return endpoints;
}

async function rpcRequest(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params
    })
  });

  if (!response.ok) {
    throw new Error("RPC HTTP " + response.status);
  }

  const result = await response.json();

  if (result.error) {
    throw new Error(
      result.error.message || "RPC request failed"
    );
  }

  return result.result;
}

async function rpc(method, params, allowNull = false) {
  const endpoints = getRpcEndpoints();
  let lastError = null;

  for (const endpoint of endpoints) {
    try {
      const result = await rpcRequest(
        endpoint,
        method,
        params
      );

      if (result !== null && result !== undefined) {
        return result;
      }

      if (allowNull) {
        lastError = new Error("RPC returned empty result");
        continue;
      }

      return result;
    } catch (error) {
      lastError = error;
    }
  }

  if (allowNull && lastError) {
    return null;
  }

  throw lastError || new Error("All RPC endpoints failed");
}

function getAllInstructions(transaction) {
  const message =
    transaction?.transaction?.message || {};

  const outer = message.instructions || [];

  const innerGroups =
    transaction?.meta?.innerInstructions || [];

  const inner = [];

  for (const group of innerGroups) {
    if (Array.isArray(group.instructions)) {
      inner.push(...group.instructions);
    }
  }

  return [...outer, ...inner];
}

/**
 * Only System Program transfers are counted as SOL transfers.
 * SPL Token transfers are deliberately excluded here.
 */
function getSolTransfers(transaction, wallet) {
  const transfers = [];
  const instructions = getAllInstructions(transaction);

  for (const instruction of instructions) {
    const program = instruction.program || "";
    const programId = keyString(instruction.programId);

    const isSystemProgram =
      program === "system" ||
      programId === SYSTEM_PROGRAM;

    if (!isSystemProgram) continue;

    const parsed = instruction.parsed;

    if (!parsed || parsed.type !== "transfer") {
      continue;
    }

    const info = parsed.info || {};
    const amount = Number(info.lamports || 0);

    if (!Number.isFinite(amount) || amount <= 0) {
      continue;
    }

    const source = info.source || "";
    const destination = info.destination || "";

    if (source === wallet) {
      transfers.push({
        direction: "OUT",
        address: destination,
        lamports: amount,
        sol: sol(amount)
      });
    }

    if (destination === wallet) {
      transfers.push({
        direction: "IN",
        address: source,
        lamports: amount,
        sol: sol(amount)
      });
    }
  }

  return transfers;
}

function getTokenChanges(transaction, wallet) {
  const meta = transaction?.meta || {};

  const pre = meta.preTokenBalances || [];
  const post = meta.postTokenBalances || [];

  const balances = new Map();

  function addBalances(items, sign) {
    for (const item of items) {
      // Owner may be absent in some RPC responses.
      // Do not guess ownership when it is unavailable.
      if (item.owner !== wallet) continue;

      const mint = item.mint || "";
      const accountIndex = item.accountIndex;
      const key = String(accountIndex) + ":" + mint;

      const amount = Number(
        item.uiTokenAmount?.uiAmountString ??
        item.uiTokenAmount?.uiAmount ??
        0
      );

      const current = balances.get(key) || {
        mint,
        accountIndex,
        change: 0
      };

      current.change += sign * amount;
      balances.set(key, current);
    }
  }

  addBalances(pre, -1);
  addBalances(post, 1);

  return Array.from(balances.values())
    .filter(item => Math.abs(item.change) > 0)
    .map(item => ({
      mint: item.mint,
      accountIndex: item.accountIndex,
      change: item.change,
      direction: item.change > 0 ? "IN" : "OUT"
    }));
}

function getSolBalanceChange(transaction, wallet) {
  const message =
    transaction?.transaction?.message || {};

  const keys = message.accountKeys || [];

  const index = keys.findIndex(
    key => keyString(key) === wallet
  );

  if (index < 0) return 0;

  const pre = transaction?.meta?.preBalances || [];
  const post = transaction?.meta?.postBalances || [];

  if (
    typeof pre[index] !== "number" ||
    typeof post[index] !== "number"
  ) {
    return 0;
  }

  // This is net account balance change.
  // It may include fees and rent, not only transfers.
  return post[index] - pre[index];
}

function classifyTransaction(
  failed,
  solTransfers,
  tokenChanges,
  solChange
) {
  if (failed) return "FAILED";

  const incoming = solTransfers.some(
    item => item.direction === "IN"
  );

  const outgoing = solTransfers.some(
    item => item.direction === "OUT"
  );

  if (tokenChanges.length > 0) {
    if (incoming && outgoing) return "SWAP_OR_COMPLEX";
    if (incoming) return "TOKEN_ACTIVITY";
    if (outgoing) return "TOKEN_ACTIVITY";
    return "TOKEN_ACTIVITY";
  }

  if (incoming && outgoing) return "COMPLEX_TRANSFER";
  if (incoming) return "SOL_IN";
  if (outgoing) return "SOL_OUT";

  if (Math.abs(solChange) <= DUST_LAMPORTS) {
    return "DUST_OR_NO_NET_CHANGE";
  }

  return solChange > 0 ? "SOL_NET_IN" : "SOL_NET_OUT";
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

async function getSignatures(address, limit, before) {
  const options = {
    limit,
    commitment: "confirmed"
  };

  if (before) {
    options.before = before;
  }

  return rpc(
    "getSignaturesForAddress",
    [address, options]
  );
}

function enrichTransaction(signatureInfo, transaction, wallet) {
  const failed = signatureInfo.err !== null;

  const solTransfers = transaction
    ? getSolTransfers(transaction, wallet)
    : [];

  const tokenChanges = transaction
    ? getTokenChanges(transaction, wallet)
    : [];

  const solChange = transaction
    ? getSolBalanceChange(transaction, wallet)
    : 0;

  const incomingLamports = solTransfers
    .filter(item => item.direction === "IN")
    .reduce((sum, item) => sum + item.lamports, 0);

  const outgoingLamports = solTransfers
    .filter(item => item.direction === "OUT")
    .reduce((sum, item) => sum + item.lamports, 0);

  const category = classifyTransaction(
    failed,
    solTransfers,
    tokenChanges,
    solChange
  );

  return {
    signature: signatureInfo.signature,
    shortSignature:
      signatureInfo.signature.slice(0, 12) + "...",

    slot: signatureInfo.slot,
    blockTime: signatureInfo.blockTime || null,

    status: failed ? "FAILED" : "SUCCESS",
    category,

    feeLamports:
      transaction?.meta?.fee || 0,

    feeSOL: sol(
      transaction?.meta?.fee || 0
    ),

    solChangeLamports: solChange,
    solChange: sol(solChange),

    solTransferInLamports: incomingLamports,
    solTransferOutLamports: outgoingLamports,

    solTransferIn: sol(incomingLamports),
    solTransferOut: sol(outgoingLamports),

    isDust:
      !failed &&
      incomingLamports === 0 &&
      outgoingLamports === 0 &&
      tokenChanges.length === 0 &&
      Math.abs(solChange) <= DUST_LAMPORTS,

    solTransfers,
    tokenChanges,

    error: signatureInfo.err || null,

    transactionLoaded: !!transaction
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return json(res, 405, {
      success: false,
      error: "Method not allowed"
    });
  }

  try {
    const address = String(
      req.query.address || ""
    ).trim();

    if (
      !address ||
      address.length < 32 ||
      address.length > 64
    ) {
      return json(res, 400, {
        success: false,
        error: "Valid Solana wallet address is required"
      });
    }

    const requestedLimit = Number(
      req.query.limit || DEFAULT_LIMIT
    );

    const limit = Math.min(
      MAX_LIMIT,
      Math.max(
        1,
        Number.isFinite(requestedLimit)
          ? Math.floor(requestedLimit)
          : DEFAULT_LIMIT
      )
    );

    const before = req.query.before
      ? String(req.query.before).trim()
      : null;

    const signatures = await getSignatures(
      address,
      limit,
      before
    );

    const results = await Promise.all(
      signatures.map(async signatureInfo => {
        try {
          const transaction = await getTransaction(
            signatureInfo.signature
          );

          return enrichTransaction(
            signatureInfo,
            transaction,
            address
          );
        } catch (error) {
          // Keep the signature visible even if transaction
          // details cannot be retrieved.
          return enrichTransaction(
            signatureInfo,
            null,
            address
          );
        }
      })
    );

    const summary = {
      total: results.length,

      successful: results.filter(
        item => item.status === "SUCCESS"
      ).length,

      failed: results.filter(
        item => item.status === "FAILED"
      ).length,

      incomingSOL: results.reduce(
        (sum, item) => sum + item.solTransferIn,
        0
      ),

      outgoingSOL: results.reduce(
        (sum, item) => sum + item.solTransferOut,
        0
      ),

      tokenActivity: results.filter(
        item => item.tokenChanges.length > 0
      ).length,

      dust: results.filter(
        item => item.isDust
      ).length,

      unavailableDetails: results.filter(
        item => !item.transactionLoaded
      ).length
    };

    const nextBefore =
      signatures.length > 0
        ? signatures[signatures.length - 1].signature
        : null;

    return json(res, 200, {
      success: true,
      version: "2.4",
      wallet: address,
      shortWallet: shortAddress(address),

      provider: process.env.HELIUS_API_KEY
        ? "Helius with public RPC fallback"
        : "Public Solana RPC",

      count: results.length,
      limit,

      pagination: {
        before: before,
        nextBefore,
        hasMore: signatures.length === limit
      },

      summary,
      transactions: results,

      disclaimer:
        "SOL transfer totals include parsed System Program transfers only. Net SOL balance change may include fees and rent. Token changes are reported only when RPC owner data matches the wallet. Complex swaps may not be fully classified."
    });

  } catch (error) {
    console.error(
      "OBSYQRA transactions v2.4 error:",
      error.message
    );

    return json(res, 500, {
      success: false,
      version: "2.4",
      error: "Unable to load wallet transactions",
      details: error.message
    });
  }
}
