const { apiBaseUrl } = require("../config");

const tokenKey = "chess-wechat-session-v2:" + apiBaseUrl;
let token;
let coachTimeoutMs;
let pendingLogin;

function useSession(session) {
  token = session?.token || "";
  // Allow time for the fair-play check, loading review data and the response.
  const timeout = session?.agentTimeoutMs;
  coachTimeoutMs = (Number.isSafeInteger(timeout) && timeout > 0 ? timeout : 300000) + 30000;
}

function call(path, data, authorization) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: apiBaseUrl + path,
      method: data === undefined ? "GET" : "POST",
      header: { "content-type": "application/json", ...(authorization ? { Authorization: "Bearer " + authorization } : {}) },
      ...(data === undefined ? {} : { data }),
      timeout: path === "/v1/agent/runs" ? coachTimeoutMs : 15000,
      success({ statusCode, data: body }) {
        if (statusCode >= 200 && statusCode < 300) resolve(body);
        else {
          const message = body?.error?.code === "TIMEOUT" ? "教练回复超时，请稍后重试" : body?.error?.message;
          const error = new Error(message || (statusCode === 404 ? "服务暂未配置或数据已失效" : "请求未成功，请重试"));
          error.status = statusCode;
          reject(error);
        }
      },
      fail: (error) => reject(new Error(/timeout/i.test(error?.errMsg || "") ? "请求超时，请稍后重试" : "网络连接失败，请重试"))
    });
  });
}

function login() {
  if (pendingLogin) return pendingLogin;
  pendingLogin = new Promise((resolve, reject) => {
    wx.login({
      success: ({ code }) => code ? resolve(code) : reject(new Error("未能取得微信登录凭证")),
      fail: () => reject(new Error("微信登录失败，请重试"))
    });
  }).then((code) => call("/v1/miniprogram/session", { code }))
    .then((session) => {
      if (!session?.token) throw new Error("服务器未返回微信会话");
      useSession(session);
      wx.setStorage({ key: tokenKey, data: { token, agentTimeoutMs: session.agentTimeoutMs } });
      return token;
    }).finally(() => { pendingLogin = undefined; });
  return pendingLogin;
}

function cachedToken() {
  if (token === undefined) {
    try { useSession(wx.getStorageSync(tokenKey)); }
    catch { useSession(null); }
  }
  return token;
}

async function browse(path) {
  const current = cachedToken();
  try { return await call(path, undefined, current); }
  catch (error) {
    if (!current || error.status !== 401) throw error;
    if (token === current) token = "";
    return call(path);
  }
}

async function api(path, data) {
  const current = cachedToken() || await login();
  try {
    return await call(path, data, current);
  } catch (error) {
    if (error.status !== 401) throw error;
    if (token === current) token = "";
    return call(path, data, token || await login());
  }
}

function copy(text, title) {
  wx.setClipboardData({
    data: text,
    success: () => wx.showToast({ title, icon: "none" }),
    fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" })
  });
}

module.exports = { api, browse, copy };
