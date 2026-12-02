function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Persist the client token before redeeming. A lost response or two tabs
// opening the same invitation must both retry with the same token.
export async function browserToken(code) {
  const key = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code))));
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("gloss-web-invitations", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("tokens");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("tokens", "readwrite");
      const tokens = tx.objectStore("tokens");
      const read = tokens.get(key);
      let token;
      read.onsuccess = () => {
        token = read.result;
        if (!token) {
          token = "gls_" + hex(crypto.getRandomValues(new Uint8Array(32)));
          tokens.add(token, key);
        }
      };
      tx.oncomplete = () => { db.close(); resolve(token); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error("无法保存试用登录。")); };
    };
  });
}

export async function redeemInBrowser(code) {
  let token;
  try { token = await browserToken(code); }
  catch { throw new Error("请允许此站点保存试用登录，再用同一浏览器重试。"); }
  let response;
  try {
    response = await fetch("/v1/invites/redeem", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, token }), signal: AbortSignal.timeout(12000),
      redirect: "error", cache: "no-store",
    });
  } catch { throw new Error("暂时连不上邀请服务，请检查网络，然后用本浏览器重试。"); }
  if (!response.ok) {
    const messages = {
      400: "邀请链接不完整，请向邀请方索取完整链接。",
      403: "这份邀请已到期或已被撤销，请联系邀请方。",
      404: "找不到这份邀请，请检查链接。",
      409: "试用登录冲突，请重新打开完整邀请链接。",
    };
    throw new Error(messages[response.status] || "邀请服务暂时不可用，请稍后重试。");
  }
  return { ...await response.json(), token };
}
