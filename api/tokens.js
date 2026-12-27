
/**
 * OBSYQRA Wallet Intelligence v2.4
 * Token Metadata Enhancement
 *
 * Helius DAS:
 * - getAssetsByOwner
 * - getAsset fallback for missing metadata
 *
 * Read-only. No signing or transaction requests.
 */

const HELIUS_RPC =
  "https://mainnet.helius-rpc.com/?api-key=";

const MAX_TOKENS = 100;
const METADATA_CONCURRENCY = 4;

function send(res, status, data) {
  return res.status(status).json(data);
}

function validAddress(value) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function getHeliusUrl() {
  const key = process.env.HELIUS_API_KEY;

  if (!key) {
    throw new Error("HELIUS_NOT_CONFIGURED");
  }

  return HELIUS_RPC + encodeURIComponent(key);
}

async function helius(method, params) {
  const response = await fetch(getHeliusUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "obsyqra-token-v24",
      method,
      params
    })
  });

  if (!response.ok) {
    throw new Error("Helius HTTP " + response.status);
  }

  const body = await response.json();

  if (body.error) {
    throw new Error(
      body.error.message || "Helius RPC error"
    );
  }

  return body.result;
}

function cleanText(value) {
  if (typeof value !== "string") return "";

  return value
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 120);
}

function getMetadata(asset) {
  const content = asset?.content || {};
  const metadata = content.metadata || {};
  const tokenInfo = asset?.token_info || {};
  const links = content.links || {};

  const files = Array.isArray(content.files)
    ? content.files
    : [];

  const imageFile = files.find(file =>
    file &&
    typeof file.uri === "string" &&
    file.uri.length > 0
  );

  const name = cleanText(
    metadata.name ||
    tokenInfo.name ||
    ""
  );

  const symbol = cleanText(
    metadata.symbol ||
    tokenInfo.symbol ||
    ""
  );

  const image =
    links.image ||
    imageFile?.uri ||
    null;

  return {
    name,
    symbol,
    image
  };
}

function formatBalance(rawBalance, decimals) {
  try {
    const raw = BigInt(String(rawBalance || "0"));

    if (raw < 0n) return "0";

    const places = Math.max(
      0,
      Math.min(30, Number(decimals) || 0)
    );

    const divisor = 10n ** BigInt(places);
    const whole = raw / divisor;
    const remainder = raw % divisor;

    if (places === 0) {
      return whole.toString();
    }

    const fraction = remainder
      .toString()
      .padStart(places, "0")
      .replace(/0+$/, "");

    return fraction
      ? whole.toString() + "." + fraction
      : whole.toString();

  } catch {
    return "0";
  }
}

function validPositiveBalance(value) {
  try {
    return BigInt(String(value || "0")) > 0n;
  } catch {
    return false;
  }
}

async function getAssetMetadata(mint) {
  try {
    const asset = await helius("getAsset", {
      id: mint,
      displayOptions: {
        showFungible: true
      }
    });

    return getMetadata(asset);
  } catch {
    return {
      name: "",
      symbol: "",
      image: null
    };
  }
}

async function enrichMetadata(items) {
  const output = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;

      if (index >= items.length) return;

      const asset = items[index];
      const mint = asset.id || "";
      const current = getMetadata(asset);

      let metadata = current;

      // Request additional asset details only when
      // name or symbol is missing.
      if (
        mint &&
        (!current.name || !current.symbol)
      ) {
        const extra = await getAssetMetadata(mint);

        metadata = {
          name: current.name || extra.name,
          symbol: current.symbol || extra.symbol,
          image: current.image || extra.image
        };
      }

      const tokenInfo = asset.token_info || {};

      const decimals = Number.isInteger(
        Number(tokenInfo.decimals)
      )
        ? Math.max(0, Number(tokenInfo.decimals))
        : 0;

      const rawBalance = String(
        tokenInfo.balance || "0"
      );

      const name = metadata.name ||
        "Token tidak bernama";

      const symbol = metadata.symbol ||
        "UNKNOWN";

      output[index] = {
        mint,

        name,
        symbol,

        amount: formatBalance(
          rawBalance,
          decimals
        ),

        rawBalance,
        decimals,

        logo: metadata.image,

        interface:
          asset.interface || "FungibleToken",

        metadataStatus:
          metadata.name && metadata.symbol
            ? "AVAILABLE"
            : "PARTIAL",

        priceUsd: null,

        priceStatus:
          "Harga pasar belum tersedia dari endpoint metadata."
      };
    }
  }

  const workers = Array.from(
    {
      length: Math.min(
        METADATA_CONCURRENCY,
        items.length
      )
    },
    () => worker()
  );

  await Promise.all(workers);

  return output;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return send(res, 405, {
      success: false,
      error: "Method not allowed."
    });
  }

  const address = String(
    req.query?.address || ""
  ).trim();

  if (!validAddress(address)) {
    return send(res, 400, {
      success: false,
      code: "INVALID_ADDRESS",
      error: "Alamat wallet Solana tidak valid."
    });
  }

  if (!process.env.HELIUS_API_KEY) {
    return send(res, 503, {
      success: false,
      code: "HELIUS_NOT_CONFIGURED",
      error:
        "HELIUS_API_KEY belum tersedia di Vercel Environment Variables."
    });
  }

  try {
    const result = await helius(
      "getAssetsByOwner",
      {
        ownerAddress: address,
        page: 1,
        limit: MAX_TOKENS,
        displayOptions: {
          showFungible: true,
          showNativeBalance: false
        }
      }
    );

    const items = Array.isArray(result?.items)
      ? result.items
      : [];

    const fungibleItems = items.filter(asset => {
      const tokenInfo = asset.token_info || {};

      return (
        validPositiveBalance(tokenInfo.balance) &&
        !!asset.id
      );
    });

    const tokens = await enrichMetadata(
      fungibleItems
    );

    const metadataAvailable = tokens.filter(
      token => token.metadataStatus === "AVAILABLE"
    ).length;

    const metadataPartial = tokens.length -
      metadataAvailable;

    return send(res, 200, {
      success: true,
      version: "2.4",
      source: "helius-das",

      wallet: address,

      count: tokens.length,

      metadataSummary: {
        available: metadataAvailable,
        partial: metadataPartial
      },

      data: tokens,

      note:
        "Saldo token berasal dari data on-chain. Nama dan simbol bergantung pada metadata aset. Harga pasar tidak dihitung oleh endpoint ini."
    });

  } catch (error) {
    console.error(
      "OBSYQRA tokens v2.4:",
      error.message
    );

    const missingKey =
      error.message === "HELIUS_NOT_CONFIGURED";

    return send(
      res,
      missingKey ? 503 : 502,
      {
        success: false,

        version: "2.4",

        code: missingKey
          ? "HELIUS_NOT_CONFIGURED"
          : "TOKEN_METADATA_UNAVAILABLE",

        error: missingKey
          ? "Helius API key belum dikonfigurasi."
          : "Data metadata token belum berhasil dimuat. Silakan coba Refresh Token."
      }
    );
  }
};
