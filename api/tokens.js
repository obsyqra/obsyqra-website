/**
 * OBSYQRA Wallet Intelligence v2.5
 * Token metadata + authority visibility (read-only)
 *
 * GET /api/tokens?address=SOLANA_PUBLIC_ADDRESS
 * Requires Vercel environment variable: HELIUS_API_KEY
 */

const HELIUS_RPC = "https://mainnet.helius-rpc.com/?api-key=";
const MAX_TOKENS = 100;
const CONCURRENCY = 4;

function validAddress(value) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function cleanText(value) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 120)
    : "";
}

async function helius(method, params) {
  const key = process.env.HELIUS_API_KEY;
  if (!key) throw new Error("HELIUS_NOT_CONFIGURED");

  const response = await fetch(
    HELIUS_RPC + encodeURIComponent(key),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "obsyqra-token-v25",
        method,
        params
      })
    }
  );

  if (!response.ok) throw new Error("Helius HTTP " + response.status);
  const body = await response.json();

  if (body.error) {
    throw new Error(body.error.message || "Helius RPC error");
  }

  return body.result;
}

function formatBalance(raw, decimals) {
  try {
    const n = BigInt(String(raw || "0"));
    if (n < 0n) return "0";
    const places = Math.max(0, Math.min(30, Number(decimals) || 0));
    const divisor = 10n ** BigInt(places);
    const whole = n / divisor;
    const remainder = n % divisor;
    const fraction = places
      ? remainder.toString().padStart(places, "0").replace(/0+$/, "")
      : "";
    return whole.toString() + (fraction ? "." + fraction : "");
  } catch {
    return "0";
  }
}

function readAuthority(asset, scopeName, tokenInfoKey) {
  const tokenInfo = asset?.token_info || {};

  if (Object.prototype.hasOwnProperty.call(tokenInfo, tokenInfoKey)) {
    const value = tokenInfo[tokenInfoKey];
    return value ? String(value) : null;
  }

  const authorities = Array.isArray(asset?.authorities)
    ? asset.authorities
    : [];

  for (const entry of authorities) {
    const scopes = Array.isArray(entry?.scopes) ? entry.scopes : [];
    if (scopes.includes(scopeName)) {
      return entry.address ? String(entry.address) : "PRESENT_ADDRESS_UNAVAILABLE";
    }
  }

  return null;
}

function extractMetadata(asset) {
  const metadata = asset?.content?.metadata || {};
  const tokenInfo = asset?.token_info || {};
  const files = Array.isArray(asset?.content?.files)
    ? asset.content.files
    : [];

  const imageFile = files.find(file =>
    file && typeof file.uri === "string" && file.uri.length
  );

  return {
    name: cleanText(metadata.name || tokenInfo.name || ""),
    symbol: cleanText(metadata.symbol || tokenInfo.symbol || ""),
    logo: asset?.content?.links?.image || imageFile?.uri || null
  };
}

async function getAsset(mint) {
  try {
    return await helius("getAsset", {
      id: mint,
      displayOptions: { showFungible: true }
    });
  } catch {
    return null;
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const output = new Array(items.length);
  let next = 0;

  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, items.length) },
      () => worker()
    )
  );

  return output;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      success: false,
      error: "Method not allowed."
    });
  }

  const address = String(req.query?.address || "").trim();

  if (!validAddress(address)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_ADDRESS",
      error: "Alamat wallet Solana tidak valid."
    });
  }

  if (!process.env.HELIUS_API_KEY) {
    return res.status(503).json({
      success: false,
      code: "HELIUS_NOT_CONFIGURED",
      error: "HELIUS_API_KEY belum tersedia di Vercel."
    });
  }

  try {
    const result = await helius("getAssetsByOwner", {
      ownerAddress: address,
      page: 1,
      limit: MAX_TOKENS,
      displayOptions: {
        showFungible: true,
        showNativeBalance: false
      }
    });

    const items = (Array.isArray(result?.items) ? result.items : [])
      .filter(asset => {
        try {
          return BigInt(String(asset?.token_info?.balance || "0")) > 0n;
        } catch {
          return false;
        }
      });

    const tokens = await mapWithConcurrency(
      items,
      CONCURRENCY,
      async asset => {
        let currentAsset = asset;
        let metadata = extractMetadata(asset);

        // getAsset is used only if name, symbol, or authority data is absent.
        const tokenInfo = asset?.token_info || {};
        const needsDetails =
          !metadata.name ||
          !metadata.symbol ||
          (!Object.prototype.hasOwnProperty.call(tokenInfo, "mint_authority") &&
           !Object.prototype.hasOwnProperty.call(tokenInfo, "freeze_authority") &&
           !Array.isArray(asset?.authorities));

        if (asset.id && needsDetails) {
          const detailed = await getAsset(asset.id);
          if (detailed) {
            currentAsset = detailed;
            const extra = extractMetadata(detailed);
            metadata = {
              name: metadata.name || extra.name,
              symbol: metadata.symbol || extra.symbol,
              logo: metadata.logo || extra.logo
            };
          }
        }

        const info = currentAsset?.token_info || asset?.token_info || {};
        const decimals = Math.max(0, Math.min(30, Number(info.decimals) || 0));
        const rawBalance = String(info.balance ?? asset?.token_info?.balance ?? "0");

        const mintAuthority = readAuthority(
          currentAsset,
          "mint",
          "mint_authority"
        );

        const freezeAuthority = readAuthority(
          currentAsset,
          "freeze",
          "freeze_authority"
        );

        const mint = String(currentAsset?.id || asset.id || "");

        return {
          mint,
          name: metadata.name || "Nama token tidak tersedia",
          symbol: metadata.symbol || "UNKNOWN",
          amount: formatBalance(rawBalance, decimals),
          rawBalance,
          decimals,
          logo: metadata.logo,
          metadataStatus: metadata.name && metadata.symbol
            ? "AVAILABLE"
            : "PARTIAL",
          mintAuthority,
          freezeAuthority,
          authorityStatus: "REPORTED_FIELDS_ONLY",
          authorityNote:
            "Null means the provider did not report the field; it does not prove authority revocation.",
          priceUsd: null
        };
      }
    );

    return res.status(200).json({
      success: true,
      version: "2.5",
      source: "helius-das",
      wallet: address,
      count: tokens.length,
      data: tokens,
      note:
        "Authority fields are shown only when reported by Helius. Missing fields are unknown, not proof that an authority was revoked. Metadata names and symbols do not establish token authenticity. No market price is calculated."
    });

  } catch (error) {
    console.error("OBSYQRA tokens v2.5:", error.message);
    return res.status(502).json({
      success: false,
      version: "2.5",
      code: "TOKEN_DATA_UNAVAILABLE",
      error: "Data token belum berhasil dimuat. Silakan coba lagi."
    });
  }
};
