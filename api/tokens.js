// OBSYQRA Wallet Intelligence v2.3 — Token metadata API
// Read-only Helius DAS. Public wallet address only; no secrets returned.

const FALLBACK_RPCS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com"
];

function endpoints() {
  const key = process.env.HELIUS_API_KEY;
  return [
    ...(key ? ["https://mainnet.helius-rpc.com/?api-key=" + encodeURIComponent(key)] : []),
    ...FALLBACK_RPCS
  ];
}
async function post(url, body) {
  const r = await fetch(url,{
    method:"POST",
    headers:{"content-type":"application/json","accept":"application/json"},
    body:JSON.stringify(body)
  });
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error("HTTP " + r.status);
  if (data.error) throw new Error(data.error.message || "RPC error");
  return data.result;
}
module.exports = async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow","GET");
    return res.status(405).json({success:false,error:"Method not allowed."});
  }
  const address = String(req.query?.address || "");
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))
    return res.status(400).json({success:false,code:"INVALID_ADDRESS",error:"Alamat wallet Solana tidak valid."});

  const key = process.env.HELIUS_API_KEY;
  if (!key) {
    return res.status(503).json({
      success:false,code:"HELIUS_NOT_CONFIGURED",
      error:"Metadata token memerlukan HELIUS_API_KEY di Vercel Environment Variables."
    });
  }

  const url = "https://mainnet.helius-rpc.com/?api-key=" + encodeURIComponent(key);
  try {
    const result = await post(url,{
      jsonrpc:"2.0",id:"obsyqra-token-v2.3",method:"getAssetsByOwner",
      params:{
        ownerAddress:address,
        page:1,limit:100,
        displayOptions:{showFungible:true,showNativeBalance:false}
      }
    });
    const items = Array.isArray(result?.items) ? result.items : [];
    const tokens = items.filter(x => {
      const t = x.token_info || {};
      const amount = Number(t.balance || 0);
      return t && Number.isFinite(amount) && amount > 0;
    }).map(x => {
      const t = x.token_info || {};
      const meta = x.content?.metadata || {};
      const links = x.content?.links || {};
      const decimals = Number(t.decimals || 0);
      const raw = String(t.balance || "0");
      let amount = "0";
      try {
        const n = BigInt(raw), div = 10n ** BigInt(Math.max(0,decimals));
        const whole = n / div, rem = n % div;
        const frac = decimals ? rem.toString().padStart(decimals,"0").replace(/0+$/,"") : "";
        amount = whole.toString() + (frac ? "." + frac : "");
      } catch (_) {}
      return {
        mint:x.id || "",
        name:meta.name || t.name || "Token tidak bernama",
        symbol:meta.symbol || t.symbol || "UNKNOWN",
        amount,decimals,
        logo:links.image || x.content?.files?.[0]?.uri || null,
        interface:x.interface || "FungibleToken",
        priceUsd:null,
        priceStatus:"Harga tidak disediakan oleh endpoint metadata ini."
      };
    });
    return res.status(200).json({
      success:true,source:"helius-das",data:tokens,
      note:"Metadata dan saldo token bersifat informasional. Harga pasar tidak dihitung dari metadata."
    });
  } catch (_) {
    return res.status(502).json({success:false,code:"TOKEN_METADATA_UNAVAILABLE",error:"Helius token metadata sedang tidak tersedia. Coba Refresh Token."});
  }
};
