const { apiBaseUrl } = require("../config");

const tokenKey = "chess-wechat-session-v1";
let token;
let pendingLogin;

function call(path, data, authorization) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: apiBaseUrl + path,
      method: data === undefined ? "GET" : "POST",
      header: { "content-type": "application/json", ...(authorization ? { Authorization: "Bearer " + authorization } : {}) },
      ...(data === undefined ? {} : { data }),
      timeout: path === "/v1/agent/runs" ? 150000 : 15000,
      success({ statusCode, data: body }) {
        if (statusCode >= 200 && statusCode < 300) resolve(body);
        else {
          const error = new Error(body?.error?.message || (statusCode === 404 ? "服务暂未配置或数据已失效" : "请求未成功，请重试"));
          error.status = statusCode;
          reject(error);
        }
      },
      fail: () => reject(new Error("网络连接失败，请重试"))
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
      token = session.token;
      wx.setStorage({ key: tokenKey, data: token });
      return token;
    }).finally(() => { pendingLogin = undefined; });
  return pendingLogin;
}

async function api(path, data) {
  if (token === undefined) {
    try { token = wx.getStorageSync(tokenKey) || ""; }
    catch { token = ""; }
  }
  const current = token || await login();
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

module.exports = { api, copy };
