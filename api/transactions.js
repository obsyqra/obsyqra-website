// Vercel serverless function: /api/transactions
// Required Environment Variable: SOLSCAN_API_KEY
// Never put the API key in public frontend code or GitHub.

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "Method not allowed." });
  }

  const apiKey = process.env.SOLSCAN_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ success: false, error: "SOLSCAN_API_KEY belum dipasang di Vercel." });
  }

  const address = String((req.query && req.query.address) || "");
  const requestedLimit = Number((req.query && req.query.limit) || 10);
  const limit = Math.min(40, Math.max(10, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 10));
  const before = String((req.query && req.query.before) || "");

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
    return res.status(400).json({ success: false, error: "Alamat wallet Solana tidak valid." });
  }
  if (before && !/^[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(before)) {
    return res.status(400).json({ success: false, error: "Cursor transaksi tidak valid." });
  }

  const params = new URLSearchParams({ address, limit: String(limit) });
  if (before) params.set("before", before);

  try {
    const upstream = await fetch("https://pro-api.solscan.io/v2.0/account/transactions?" + params.toString(), {
      method: "GET",
      headers: { "accept": "application/json", "token": apiKey }
    });
    const body = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      const msg = body && body.errors && body.errors.message ? body.errors.message :
        (body && body.message ? body.message : "Solscan API menolak permintaan.");
      return res.status(upstream.status === 401 ? 502 : upstream.status).json({
        success: false,
        error: upstream.status === 401 ? "API key Solscan tidak valid atau belum aktif." :
          upstream.status === 429 ? "Kuota atau batas permintaan Solscan tercapai." : msg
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
    return res.status(502).json({ success: false, error: "Tidak dapat menghubungi Solscan API." });
  }
};
