// OBSYQRA Wallet Intelligence v2.3
// Read-only Solana transaction API. No signing, transfer, swap, or key handling.

const LAMPORTS_PER_SOL = 1_000_000_000;
const DUST_THRESHOLD_LAMPORTS = 10_000; // 0.00001 SOL
const BASE_RPCS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com"
];

function getRpcEndpoints() {
  const out = [];
  const key = process.env.HELIUS_API_KEY;
  if (key) out.push("https://mainnet.helius-rpc.com/?api-key=" + encodeURIComponent(key));
  return [...out, ...BASE_RPCS];
}

async function rpc(endpoint, method, params) {
  const r = await fetch(endpoint, {
    method: "POST",
    headers: {"content-type":"application/json","accept":"application/json"},
    body: JSON.stringify({jsonrpc:"2.0",id:"obsyqra-v2.3",method,params})
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("RPC HTTP " + r.status);
  if (body.error) throw new Error(body.error.message || "RPC error");
  if (!Object.prototype.hasOwnProperty.call(body,"result")) throw new Error("Respons RPC tidak valid.");
  return body.result;
}

async function callFallback(method, params, preferred) {
  const all = getRpcEndpoints();
  const list = preferred ? [preferred, ...all.filter(x => x !== preferred)] : all;
  let last;
  for (const endpoint of list) {
    try {
      const result = await rpc(endpoint, method, params);
      if (result === null || result === undefined) {
        last = new Error("Detail tidak tersedia pada RPC ini.");
        continue;
      }
      return {result, endpoint};
    } catch (e) { last = e; }
  }
  throw last || new Error("Semua RPC tidak tersedia.");
}

function keyString(k) {
  if (typeof k === "string") return k;
  if (k && typeof k.pubkey === "string") return k.pubkey;
  if (k && k.pubkey && typeof k.pubkey.toString === "function") return k.pubkey.toString();
  return "";
}
function shortAddress(v) {
  return v && v.length > 12 ? v.slice(0,5) + "..." + v.slice(-5) : (v || "");
}
function formatLamports(v) {
  const n = BigInt(String(v)), whole = n / 1000000000n;
  const frac = (n % 1000000000n).toString().padStart(9,"0").replace(/0+$/,"");
  return whole.toString() + (frac ? "." + frac : "");
}
function allInstructions(tx) {
  const msg = tx && tx.transaction && tx.transaction.message;
  const outer = msg && Array.isArray(msg.instructions) ? msg.instructions : [];
  const inner = tx && tx.meta && Array.isArray(tx.meta.innerInstructions) ? tx.meta.innerInstructions : [];
  return outer.concat(...inner.map(g => Array.isArray(g.instructions) ? g.instructions : []));
}
function getSolTransfers(instructions, wallet) {
  const found = [];
  for (const ix of instructions) {
    const p = ix && ix.parsed, i = p && p.info;
    if (!p || !i || String(p.type).toLowerCase() !== "transfer" ||
        !i.source || !i.destination || i.lamports === undefined) continue;
    let n;
    try { n = BigInt(String(i.lamports)); } catch (_) { continue; }
    if (n <= 0n) continue;
    if (i.source === wallet) found.push({direction:"out",lamports:n.toString(),counterparty:i.destination});
    if (i.destination === wallet) found.push({direction:"in",lamports:n.toString(),counterparty:i.source});
  }
  return found;
}
function getTokenChanges(meta, wallet) {
  const map = new Map();
  for (const [field, side] of [["preTokenBalances","pre"],["postTokenBalances","post"]]) {
    const rows = Array.isArray(meta[field]) ? meta[field] : [];
    for (const x of rows) {
      if (x.owner !== wallet) continue;
      const k = String(x.accountIndex) + ":" + String(x.mint);
      const item = map.get(k) || {mint:x.mint,pre:0n,post:0n,decimals:Number(x.uiTokenAmount?.decimals || 0)};
      const raw = String(x.uiTokenAmount?.amount || "0");
      try { item[side] = BigInt(raw); } catch (_) {}
      item.decimals = Number(x.uiTokenAmount?.decimals || item.decimals);
      map.set(k,item);
    }
  }
  return [...map.values()].map(x => {
    const d = x.post - x.pre, dec = Math.max(0,x.decimals), div = 10n ** BigInt(dec);
    const abs = d < 0n ? -d : d, whole = abs / div, rem = abs % div;
    const frac = dec ? rem.toString().padStart(dec,"0").replace(/0+$/,"") : "";
    return {mint:x.mint,deltaRaw:d.toString(),amount:(d < 0n ? "-" : "+") + whole + (frac ? "." + frac : ""),positive:d > 0n};
  }).filter(x => x.deltaRaw !== "0");
}
function enrich(info, tx, wallet) {
  const failed = info.err !== null;
  const out = {
    tx_hash:info.signature, block_time:info.blockTime || null, slot:info.slot || null,
    status:failed ? "failed" : "success",
    confirmation_status:info.confirmationStatus || "confirmed",
    typeLabel:failed ? "Transaksi gagal" : "Transaksi Solana",
    activityLabel:"Aktivitas on-chain", directionLabel:"", amountLabel:"",
    counterparty:"", dustFlag:false, dustDirection:"",
    solChange:null, feeSol:null, walletPaidFee:false,
    solTransferInLamports:"0", solTransferOutLamports:"0", tokenChangeCount:0,
    detailAvailable:false
  };
  if (!tx?.meta || !tx?.transaction?.message) {
    out.activityLabel = "Detail transaksi belum tersedia dari RPC";
    return out;
  }
  out.detailAvailable = true;
  const meta = tx.meta, msg = tx.transaction.message;
  const keys = Array.isArray(msg.accountKeys) ? msg.accountKeys.map(keyString) : [];
  const wi = keys.indexOf(wallet);
  if (wi >= 0 && Number.isFinite(Number(meta.preBalances?.[wi])) && Number.isFinite(Number(meta.postBalances?.[wi]))) {
    out.solChange = (BigInt(String(meta.postBalances[wi])) - BigInt(String(meta.preBalances[wi]))) / 1n;
    out.solChange = Number(out.solChange) / LAMPORTS_PER_SOL;
  }
  if (Number.isFinite(Number(meta.fee))) out.feeSol = Number(meta.fee) / LAMPORTS_PER_SOL;
  out.walletPaidFee = keys[0] === wallet;

  const ix = allInstructions(tx), transfers = getSolTransfers(ix,wallet), tokens = getTokenChanges(meta,wallet);
  out.tokenChangeCount = tokens.length;
  const incoming = transfers.filter(x => x.direction === "in");
  const outgoing = transfers.filter(x => x.direction === "out");
  out.solTransferInLamports = incoming.reduce((s,x) => s + BigInt(x.lamports),0n).toString();
  out.solTransferOutLamports = outgoing.reduce((s,x) => s + BigInt(x.lamports),0n).toString();

  if (transfers.length === 1) {
    const t = transfers[0], n = BigInt(t.lamports);
    out.directionLabel = t.direction === "in" ? "TRANSFER MASUK" : "TRANSFER KELUAR";
    out.amountLabel = formatLamports(t.lamports) + " SOL";
    out.counterparty = shortAddress(t.counterparty);
    out.dustFlag = n <= BigInt(DUST_THRESHOLD_LAMPORTS);
    out.dustDirection = out.dustFlag ? t.direction : "";
    out.typeLabel = out.dustFlag
      ? (t.direction === "in" ? "Transfer SOL masuk · sangat kecil" : "Transfer SOL keluar · sangat kecil")
      : (t.direction === "in" ? "Transfer SOL masuk" : "Transfer SOL keluar");
    out.activityLabel = "System Program";
  } else if (transfers.length > 1) {
    const total = transfers.reduce((s,x) => s + BigInt(x.lamports),0n);
    out.directionLabel = "MULTI-TRANSFER";
    out.amountLabel = formatLamports(total.toString()) + " SOL total";
    out.typeLabel = "Beberapa transfer SOL";
    out.activityLabel = "System Program";
    out.dustFlag = transfers.every(x => BigInt(x.lamports) <= BigInt(DUST_THRESHOLD_LAMPORTS));
    out.dustDirection = out.dustFlag ? (incoming.length && outgoing.length ? "mixed" : incoming.length ? "in" : "out") : "";
  } else if (tokens.length) {
    const t = tokens[0];
    out.directionLabel = t.positive ? "TOKEN MASUK" : "TOKEN KELUAR";
    out.amountLabel = t.amount + " token";
    out.counterparty = shortAddress(t.mint);
    out.typeLabel = tokens.length > 1 ? "Aktivitas beberapa token" : (t.positive ? "Token masuk" : "Token keluar");
    out.activityLabel = "SPL Token";
  } else {
    const ids = ix.map(x => x?.programId || "").join(" ");
    const logs = Array.isArray(meta.logMessages) ? meta.logMessages.join(" ") : "";
    if (/JUP|Jupiter/i.test(ids + " " + logs)) {
      out.typeLabel = "Swap / aktivitas Jupiter"; out.activityLabel = "Jupiter"; out.directionLabel = "SWAP / DEFI";
    } else if (/Tokenkeg|TokenzQd/i.test(ids)) {
      out.typeLabel = "Aktivitas token"; out.activityLabel = "SPL Token";
    }
  }
  if (failed) {
    out.typeLabel = "Transaksi gagal"; out.directionLabel = ""; out.amountLabel = "";
    out.dustFlag = false; out.dustDirection = "";
  }
  return out;
}

module.exports = async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow","GET");
    return res.status(405).json({success:false,code:"METHOD_NOT_ALLOWED",error:"Method not allowed."});
  }
  const address = String(req.query?.address || "");
  const requested = Number(req.query?.limit || 10);
  const limit = Math.min(25,Math.max(1,Number.isFinite(requested) ? Math.floor(requested) : 10));
  const before = String(req.query?.before || "");
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))
    return res.status(400).json({success:false,code:"INVALID_ADDRESS",error:"Alamat wallet Solana tidak valid."});
  if (before && !/^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(before))
    return res.status(400).json({success:false,code:"INVALID_CURSOR",error:"Cursor transaksi tidak valid."});

  try {
    const list = await callFallback("getSignaturesForAddress",[address,{limit,commitment:"confirmed"}]);
    if (!Array.isArray(list.result))
      return res.status(502).json({success:false,code:"INVALID_RPC_DATA",error:"Daftar transaksi dari RPC tidak valid."});
    const signatures = list.result;
    const output = [];
    for (let i=0;i<signatures.length;i+=3) {
      const batch = signatures.slice(i,i+3);
      const rows = await Promise.all(batch.map(async info => {
        try {
          const detail = await callFallback("getTransaction",[
            info.signature,{commitment:"confirmed",encoding:"jsonParsed",maxSupportedTransactionVersion:0}
          ],list.endpoint);
          return enrich(info,detail.result,address);
        } catch (_) { return enrich(info,null,address); }
      }));
      output.push(...rows);
    }
    const last = signatures.length ? signatures[signatures.length-1] : null;
    return res.status(200).json({
      success:true,source:"solana-mainnet-rpc",analyzerVersion:"2.3-helius-first",
      detailLevel:"sol-transfer-token-delta-dust-direction-fee-payer",
      dustThresholdSol:DUST_THRESHOLD_LAMPORTS/LAMPORTS_PER_SOL,
      data:output,nextBefore:signatures.length===limit && last ? last.signature : null
    });
  } catch (_) {
    return res.status(502).json({success:false,code:"SOLANA_RPC_UNAVAILABLE",error:"Solana RPC sedang membatasi permintaan atau tidak tersedia. Coba Refresh beberapa saat lagi."});
  }
};
