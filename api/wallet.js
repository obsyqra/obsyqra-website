
// OBSYQRA Wallet Intelligence v2.2
// Server-side Solana token portfolio reader.
// Read-only. No signing, transfer, swap, or private-key handling.

const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
];

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({
      success: false,
      error: "Method not allowed."
    });
  }

  const address = String((req.query && req.query.address) || "");

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return res.status(400).json({
      success: false,
      error: "Alamat wallet Solana tidak valid."
    });
  }

  const apiKey = process.env.HELIUS_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      success: false,
      error: "HELIUS_API_KEY belum dikonfigurasi di Vercel."
    });
  }

  const endpoint =
    "https://mainnet.helius-rpc.com/?api-key=" +
    encodeURIComponent(apiKey);

  async function rpc(method, params) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "obsyqra-wallet-v22",
        method,
        params
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.error) {
      throw new Error(
        data.error?.message || "Helius RPC HTTP " + response.status
      );
    }

    if (!Object.prototype.hasOwnProperty.call(data, "result")) {
      throw new Error("Respons Helius tidak valid.");
    }

    return data.result;
  }

  try {
    const results = await Promise.all(
      TOKEN_PROGRAMS.map(programId =>
        rpc("getTokenAccountsByOwner", [
          address,
          { programId },
          {
            encoding: "jsonParsed",
            commitment: "confirmed"
          }
        ])
      )
    );

    const balances = new Map();

    for (const result of results) {
      const accounts = Array.isArray(result.value)
        ? result.value
        : [];

      for (const account of accounts) {
        const info =
          account?.account?.data?.parsed?.info;

        if (!info?.mint || !info?.tokenAmount) continue;

        const raw = String(info.tokenAmount.amount || "0");
        let amount;

        try {
          amount = BigInt(raw);
        } catch (_) {
          continue;
        }

        if (amount <= 0n) continue;

        const decimals = Number(
          info.tokenAmount.decimals || 0
        );

        const existing = balances.get(info.mint) || {
          mint: info.mint,
          raw: 0n,
          decimals
        };

        existing.raw += amount;
        balances.set(info.mint, existing);
      }
    }

    const tokens = Array.from(balances.values()).map(token => ({
      mint: token.mint,
      amountRaw: token.raw.toString(),
      decimals: token.decimals
    }));

    return res.status(200).json({
      success: true,
      source: "helius-solana-mainnet",
      count: tokens.length,
      data: tokens
    });

  } catch (error) {
    return res.status(502).json({
      success: false,
      error: "Helius gagal membaca token portfolio. Coba Refresh kembali."
    });
  }
};
