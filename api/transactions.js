// OBSYQRA Wallet Dashboard v1.4
// Vercel route: /api/transactions
// Required Environment Variable: SOLSCAN_API_KEY
// Never expose the API key in browser code, GitHub, or chat.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const apiKey = process.env.SOLSCAN_API_KEY;
  if (!apiKey || !String(apiKey).trim()) {
    return res.status(500).json({
      success: false,
      code: "SOLSCAN_KEY_MISSING",
      error: "Runtime Vercel belum menerima SOLSCAN_API_KEY. Periksa project yang melayani domain, Environment Production, lalu buat deployment baru."
    });
  }

  const address = String((req.query && req.query.address) || "");
  const requestedLimit = Number((req.query && req.query.limit) || 10);
  const limit = Math.min(40, Math.max(10, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 10));
  const before = String((req.query && req.query.before) || "");

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return res.status(400).json({ success: false, code: "INVALID_ADDRESS", error: "Alamat wallet Solana tidak valid. Sertakan parameter address." });
  }
  if (before && !/^[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(before)) {
    return res.status(400).json({ success: false, code: "INVALID_CURSOR", error: "Cursor transaksi tidak valid." });
  }

  const params = new URLSearchParams({ address, limit: String(limit) });
  if (before) params.set("before", before);

  try {
    const upstream = await fetch("https://pro-api.solscan.io/v2.0/account/transactions?" + params.toString(), {
      method: "GET",
      cache: "no-store",
      headers: { "accept": "application/json", "token": String(apiKey).trim() }
    });
    const body = await upstream.json().catch(() => ({}));

    if (!upstream.ok || body.success === false) {
      const message = (body && body.errors && body.errors.message) ||
        (body && body.error && body.error.message) ||
        (body && body.message) || "Solscan tidak mengembalikan data transaksi.";
      const status = upstream.status || 502;
      return res.status(status >= 400 && status < 600 ? status : 502).json({
        success: false,
        code: status === 401 || status === 403 ? "SOLSCAN_AUTH_ERROR" : status === 429 ? "SOLSCAN_RATE_LIMIT" : "SOLSCAN_API_ERROR",
        error: String(message)
      });
    }

    const data = Array.isArray(body.data) ? body.data : [];
    const last = data.length ? data[data.length - 1] : null;
    return res.status(200).json({
      success: true,
      data,
      nextBefore: data.length >= limit && last && last.tx_hash ? last.tx_hash : null
    });
  } catch (error) {
    return res.status(502).json({ success: false, code: "SOLSCAN_NETWORK_ERROR", error: "Backend tidak dapat menghubungi Solscan." });
  }
};
